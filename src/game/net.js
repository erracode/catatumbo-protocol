// net.js — Playroom Kit adapter for Catatumbo Protocol (host-authoritative).
//
// Model A: the HOST is the single source of truth. Each turn:
//   1. Both clients pick their plan locally, then call net.submit(plan).
//   2. Guest's submit RPCs 'cp:submitPlan' to the host; the host buffers the plan.
//   3. The HOST's own lockTurnNet, once it has both plans, runs the FULL resolution
//      (resolveTurn + throw + clash + zone, its own RNG) with access to its scene.
//      During resolution, sub-rounds for the guest are requested via RPC.
//   4. The host broadcasts { seq, segments } via setState('cp:result').
//   5. Both clients replay the identical segments (playEvents is deterministic).
//
// Why the host resolves OUTSIDE the RPC handler: resolution needs the live scene
// (throw/clash UI for the host's own seat). The RPC handler only transports plans.
//
// Contract the scene uses (see game.js lockTurnNet):
//   net.setSeq(n)
//   net.bindTurn({ run, localThrow, localClash })   // host: how to run a turn
//   net.onThrowRequest = (seq) => Promise<dir>      // guest answers host mid-resolution
//   net.onClashRequest = (seq) => Promise<pick>
//   net.submit(plan) -> Promise<void>               // publish our plan
//   net.waitBothPlans() -> Promise<[p0, p1]>        // host: both plans for this seq
//   net.broadcast(segments)                         // host: publish result
//   net.awaitResult(seq) -> Promise<segments>       // guest: wait for result
//
// Verified against docs.joinplayroom.com (MCP):
//   RPC.register(name, async (data, sender) => value)
//   RPC.call(name, data, mode) -> Promise<value>
//   setState(key, value, reliable = true)
//   waitForState(key, onSet?) -> Promise<value>

import {
  insertCoin,
  isHost,
  getRoomCode,
  getState,
  setState,
  waitForState,
  myPlayer,
  RPC,
} from 'playroomkit';

const RPC_SUBMIT = 'cp:submitPlan';
const RPC_THROW = 'cp:throwDir';
const RPC_CLASH = 'cp:clashPick';
const RPC_READY = 'cp:ready';
const STATE_RESULT = 'cp:result';
const STATE_LOBBY = 'cp:lobby';
const STATE_START = 'cp:start';

// Neutral clash pick used when the guest never answers. Mirrors CLASH_PICKS[0] in
// game.js ('thrust'), which is what the local UI commits on its own timeout.
const CLASH_PICKS_FALLBACK = 'thrust';

// Default Playroom gameId for this game. ?gameId= still wins if present.
const DEFAULT_GAME_ID = '9zfQpYpu1MrPWjldLTfD';

export async function createNetSession({ gameId, roomCode } = {}) {
  const params = new URLSearchParams(location.search);
  // Playroom writes the room code into the URL hash (`#r=RCODE`); accept both
  // query (?r=) and hash (#r=), stripping Playroom's display prefix `R`.
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  const id = gameId || params.get('gameId') || hash.get('gameId') || DEFAULT_GAME_ID;
  const code = roomCode || params.get('r') || hash.get('r') || undefined;
  // The share URL carries the display prefix (`#r=R<code>`); strip it only when it is
  // actually there, so a room code that legitimately starts with R survives.
  const codeClean = code ? code.replace(/^R(?=[A-Za-z0-9]{3,}$)/, '') : undefined;

  // skipLobby: we run our own minimal flow (no profile needed for a duel).
  await insertCoin({ gameId: id, roomCode: codeClean, skipLobby: true, maxPlayersPerRoom: 2 });

  const host = isHost();
  const seat = host ? 0 : 1;

  let seq = 0;
  let turn = null; // { run } set by bindTurn (host only)

  // Plans are buffered per (seq, seat) so a plan that arrives "early" (guest advanced
  // to turn N before the host did) is not lost. waitBothPlans() polls this buffer.
  const planBuf = {}; // seq -> { 0: plan, 1: plan }
  const deliverPlan = (sq, s, plan) => {
    (planBuf[sq] = planBuf[sq] || {})[s] = plan;
  };

  // --- RPC handlers ---
  // Plan transport only: buffer the plan under its seq; the host's lockTurnNet resolves.
  RPC.register(RPC_SUBMIT, async (data) => {
    if (!host) return null;
    deliverPlan(data.seq, data.seat, data.plan);
    return true;
  });

  // Guest answers the host's mid-resolution sub-round requests.
  RPC.register(RPC_THROW, async (data) => {
    if (host) return null;
    return api.onThrowRequest ? api.onThrowRequest(data.seq) : null;
  });
  RPC.register(RPC_CLASH, async (data) => {
    if (host) return null;
    return api.onClashRequest ? api.onClashRequest(data.seq) : null;
  });

  // Lobby handshake: each client RPCs its lobby slot to the host, which mirrors it
  // into shared state so BOTH clients observe the same lobby. Playroom can drop
  // RPCs sent during coin insert, so we also mirror via setState as a fallback.
  RPC.register(RPC_READY, async (data) => {
    if (!host) return null;
    setState(STATE_LOBBY, { ...getState(STATE_LOBBY), [data.slotKey]: data.value });
    return true;
  });

  // Merge one slot into the shared lobby. Read-modify-write on a shared key races
  // when both seats publish at once, so re-read right before writing and keep the
  // other slot intact.
  const mergeLobby = (slotKey, value) => {
    const cur = getState(STATE_LOBBY) || {};
    setState(STATE_LOBBY, { ...cur, [slotKey]: value });
  };

  const publishLobby = (slotKey, value) => {
    if (host) {
      mergeLobby(slotKey, value);
    } else {
      // Playroom can drop RPCs during coin insert: fall back to writing the slot
      // ourselves, but only for OUR slot so the host's mirror is never clobbered.
      RPC.call(RPC_READY, { slotKey, value }, RPC.Mode.HOST).catch(() => {
        mergeLobby(slotKey, value);
      });
    }
  };

  const api = {
    seat,
    roomCode: getRoomCode(),
    isHost: host,
    onThrowRequest: null,
    onClashRequest: null,

    setSeq(n) {
      seq = n;
      // Do NOT clear planBuf: a plan for this seq may already have arrived early.
      // Prune only seqs older than the current one.
      for (const k of Object.keys(planBuf)) {
        if (Number(k) < n) delete planBuf[k];
      }
    },
    bindTurn(t) {
      turn = t;
    },

    // --- Lobby protocol ---
    // Each seat publishes { joined, mech } under seat-0 / seat-1. The HOST mirrors
    // both slots into shared state (STATE_LOBBY), so every client sees the same
    // lobby and the match can only start when BOTH seats selected a machine.

    // Read the current lobby snapshot (or null).
    readLobby() {
      return getState(STATE_LOBBY) || null;
    },

    // Observe lobby changes (for lobby UI). Returns an unsubscribe fn.
    whenLobby(fn) {
      let last = '';
      const t = setInterval(() => {
        const l = getState(STATE_LOBBY);
        const sig = l ? JSON.stringify(l) : '';
        if (sig !== last) {
          last = sig;
          fn(l || {});
        }
        // keep polling; caller unsubscribes when the lobby closes
      }, 250);
      return () => clearInterval(t);
    },

    // Confirm our machine pick in the lobby and (as host) decide when to start.
    async confirmMech(mechIdx) {
      publishLobby('seat-' + seat, { joined: true, mech: mechIdx, name: api.myName });
    },

    // Leave the lobby slot (used by the in-fight quit prompt so the rival sees us go).
    leaveLobby() {
      publishLobby('seat-' + seat, { joined: false, mech: -1, name: api.myName });
    },

    // --- Usernames ---
    // Playroom stores the profile in each player's own state (`profile` key).
    // We publish our name into the lobby slot too (works regardless of host
    // mirroring timing) and keep the raw PlayerState for live re-reads.
    myName: '',

    // Set our display name (1-12 chars, sanitized) and re-publish the lobby slot.
    setName(raw) {
      const v = String(raw || '').toUpperCase().replace(/[^A-Z0-9 _.-]/g, '').slice(0, 12);
      api.myName = v || 'PILOTO';
      try {
        myPlayer().setState('profile', { name: api.myName });
      } catch (e) {}
      publishLobby('seat-' + seat, {
        joined: true,
        mech: (getState(STATE_LOBBY) || {})['seat-' + seat]?.mech ?? -1,
        name: api.myName,
      });
      return api.myName;
    },

    // Display name for a seat: lobby slot (host-mirrored) first, fallback P1/P2.
    nameOf(idx) {
      const slot = (getState(STATE_LOBBY) || {})['seat-' + idx];
      if (slot && slot.name) return slot.name;
      return ['P1', 'P2'][idx] || 'PILOTO';
    },

    // Host: bump the shared start signal once both seats confirmed.
    tryStart() {
      if (!host) return;
      const l = getState(STATE_LOBBY);
      if (l && l['seat-0'] && l['seat-1'] && l['seat-0'].mech >= 0 && l['seat-1'].mech >= 0) {
        setState(STATE_START, { n: (getState(STATE_START) || { n: 0 }).n + 1 });
      }
    },

    // Both seats: wait for the host's start signal (resolves with { n }).
    // STATE_START is never cleared, so a stale value from a previous match would
    // resolve instantly: only accept a signal bumped after this call started.
    waitStart(timeoutMs = 0) {
      const start = Date.now();
      const base = (getState(STATE_START) || { n: 0 }).n;
      return new Promise((resolve) => {
        const tick = () => {
          const st = getState(STATE_START);
          if (st && st.n > base) return resolve(st);
          if (timeoutMs && Date.now() - start > timeoutMs) return resolve(null);
          setTimeout(tick, 80);
        };
        tick();
      });
    },

    // Publish our plan for the current seq. Host buffers locally; guest RPCs to host.
    async submit(plan) {
      if (host) {
        deliverPlan(seq, seat, plan);
        return;
      }
      await RPC.call(RPC_SUBMIT, { seq, seat, plan }, RPC.Mode.HOST);
    },

    // True once the rival's lobby slot reports joined:false. Both seats publish that
    // flag, so it doubles as a disconnect signal without needing transport-level events.
    rivalLeft() {
      const l = getState(STATE_LOBBY);
      if (!l) return false;
      const slot = l['seat-' + (1 - seat)];
      return !!(slot && slot.joined === false);
    },

    // Host: wait for both plans for the current seq (with a safety timeout).
    // Aborts early if the rival leaves instead of burning the full timeout.
    // Polled rather than raced so there is no interval to leak on any outcome.
    async waitBothPlans(timeoutMs = 60000) {
      const sq = seq;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const got = planBuf[sq] || {};
        if (got[0] !== undefined && got[1] !== undefined) return [got[0], got[1]];
        if (api.rivalLeft()) throw new Error('rival left');
        if (Date.now() > deadline) throw new Error('waitBothPlans timeout seq ' + sq);
        await new Promise((res) => setTimeout(res, 60));
      }
    },

    // Host: broadcast the resolved segments for the current seq.
    broadcast(segments) {
      setState(STATE_RESULT, { seq, segments });
    },

    // Guest: wait for the host's result for the current seq (poll getState to avoid
    // waitForState edge cases when the value changes across consecutive turns).
    // A result for a LATER seq also satisfies us: the host may have advanced before
    // we read, and waiting for an exact match would then time out after 60 s.
    async awaitResult(timeoutMs = 60000) {
      const deadline = Date.now() + timeoutMs;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const r = getState(STATE_RESULT);
        if (r && r.seq >= seq) return r.segments;
        if (api.rivalLeft()) throw new Error('rival left');
        if (Date.now() > deadline) throw new Error('awaitResult timeout for seq ' + seq);
        await new Promise((res) => setTimeout(res, 50));
      }
    },

    // Host: run the full turn with scene access. The `run` callback (from game.js)
    // handles the host's OWN sub-rounds locally; these hooks only source the GUEST's
    // (seat 1) throw direction and clash pick over RPC.
    async runHostTurn() {
      const plans = await api.waitBothPlans();
      // RPC.call() has no built-in timeout. Without one, a guest that dropped mid-turn
      // (or whose scene left S_CLASH on its own clock) leaves the host awaiting forever,
      // and the host's own sub-round clock has already stopped. Fall back to a neutral
      // answer so the turn always resolves. A null throw direction is NOT safe: the
      // resolver indexes DIRS[dir], so fall back to the thrower's own facing instead.
      const rpcWithFallback = (name, fallback, ms = 8000) =>
        Promise.race([
          RPC.call(name, { seq }, RPC.Mode.OTHERS),
          new Promise((res) => setTimeout(() => res(fallback), ms)),
        ]).catch(() => fallback);
      const hooks = {
        // The thrower is always the guest (seat 1) here, so 'E' is its default facing.
        guestThrowDir: () => rpcWithFallback(RPC_THROW, 'E'),
        guestClashPick: () => rpcWithFallback(RPC_CLASH, CLASH_PICKS_FALLBACK),
      };
      const result = await turn.run(plans, hooks);
      api.broadcast(result.segments);
      return result;
    },
  };

  // Announce our seat with any callsign the player saved previously (localStorage,
  // set by the name editor).
  let savedName = '';
  try {
    savedName = localStorage.getItem('cp:callsign') || '';
  } catch (e) {}
  api.setName(savedName);
  publishLobby('seat-' + seat, { joined: true, mech: -1, name: api.myName });

  return api;
}
