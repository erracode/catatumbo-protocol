// Catatumbo Protocol
// Simultaneous-turn mecha duel over Lake Maracaibo.
//
// Runs standalone (Astro island) and supports online play via Playroom Kit
// through a pluggable controller seam (see bootGame options.ai).

import Phaser from 'phaser';

// Math members as locals so the minifier can mangle every call site.
const { max: M_max, min: M_min, abs: M_abs, random: M_random, sin: M_sin, floor: M_floor, cos: M_cos, sign: M_sign, round: M_round, hypot: M_hypot } = Math;
// == CONSTANTS ==

// Hot string literals as consts: the minifier gives each a one-letter name.
const S_MOVE = 'move', S_CLASH = 'clash', S_DIR = 'dir', S_GRAB = 'grab', S_IDLE = 'idle', S_PLAY = 'play', S_STANCE = 'stance', S_KNOCK = 'knock', S_BLOCK = 'block', S_TELE = 'tele', S_WAIT = 'wait', S_AIM = 'aim', S_CHOOSE = 'choose', S_ZONE = 'zone';
const Q_NONE = 'none', Q_FLASH = 'flash', Q_SHARDS = 'shards', Q_TILE = 'tile', Q_VENT = 'vent', Q_RAYO = 'rayo', Q_CAT = 'cat', Q_LOCKED = 'locked', Q_DODGE = 'dodge', Q_THROW = 'throw', Q_RESOLVE = 'resolve', Q_JAB = 'jab', Q_HIT = 'hit', Q_ORBE = 'orbe', Q_CHARGE = 'charge', Q_SQUARE = 'square', Q_SAWTOOTH = 'sawtooth';
const A_BURST = 'burst', A_VSLASH = 'vslash', A_LUNGE = 'lunge', A_HSLASH = 'hslash', A_PARRY = 'parry', MD_ATTRACT = 'attract';

// Storage adapter: hosts that run the game inside an arcade shell can inject their own
// via bootGame({ storage }). Standalone we fall back to localStorage.
const makeStorage = () => {
  const ls = (() => { try { return window.localStorage; } catch (e) { return null; } })();
  return {
    async get(key) {
      try {
        const raw = ls ? ls.getItem(key) : null;
        return raw ? { found: true, value: JSON.parse(raw) } : { found: false, value: null };
      } catch (e) { return { found: false, value: null }; }
    },
    async set(key, value) {
      try { if (ls) ls.setItem(key, JSON.stringify(value)); } catch (e) {}
    },
    async remove(key) {
      try { if (ls) ls.removeItem(key); } catch (e) {}
    },
  };
};

// Boot options resolved by bootGame() before Phaser instantiates the scene.
// `ai` is the controller that supplies the second player's decisions (CPU or network).
// `myIndex` is which global unit index the LOCAL human controls (0 in CPU mode; in net
// mode it is the player's seat). The camera and radial menu anchor to this unit, so
// each client sees its own mecha up front without mirroring world coordinates.
const BOOT = { ai: null, storage: makeStorage(), mode: 'cpu', myIndex: 0, net: null, debug: false, onMode: null, onNameEdit: null, onQuit: null, netEnabled: true };

const W = 800;
const H = 600;

// Palette as standalone consts so the minifier can mangle them.
const C_bg = 0x071019;
const C_p1 = 0x35e9f2;
const C_cpu = 0xff315f;
const C_coast = 0xe2c990;
const C_bolt = 0xffe45c;
const C_white = 0xf4f2e7;
const C_ink = 0x050b12;
const C_water = 0x07556a;
const C_waterHi = 0x08788c;
const C_waterLo = 0x042f41;
const C_land = 0x294c35;
const C_landMid = 0x183426;
const C_landDark = 0x0b211a;
const C_concrete = 0xc8c9c3;
const C_wood = 0x75452f;
const C_rust = 0xb65e3d;
const C_grid = 0x2bff7a; // CRT green
const C_gold = 0xffd23c;

// Iso tile size (px) and vertical extrusions.
const TW = 44;
const TH = 22;
const SLAB_H = 14;
const TOWER_H = 64;
const DECK_H = 8;

// Grid directions. Stick → grid is a fixed 45° rotation (SPEC.md §1.1).
const DIRS = {
  N: { dx: 0, dy: -1 },
  E: { dx: 1, dy: 0 },
  S: { dx: 0, dy: 1 },
  W: { dx: -1, dy: 0 },
};
// Screen layout: N = up-left, E = up-right, S = down-right, W = down-left.
// Stick keeps the validated feel: up → up-right, right → down-right, etc.
const STICK_TO_DIR = { U: 'E', R: 'S', D: 'W', L: 'N' };
const DIR_KEYS = ['N', 'E', 'S', 'W'];
const OPPOSITE = { N: 'S', S: 'N', E: 'W', W: 'E' };

// Combat tuning (ROADMAP.md §3–§4).
const HP_MAX = 160;
const STAGE_HP = 25; // each gauntlet stage gives the CPU more max HP
const TOP_KEY = 'catatumbo/top5';
const SLASH_DMG = 22; // ~7 clean frontal hits to KO
const LUNGE_DMG = 18;
const JAB_DMG = 8; // quick poke: never advances stance
const LUNGE_FLANK = 2; // lunge damage multiplier when hitting a side or the back
const TP_RANGE = 5; // teleport reach (Manhattan tiles)
const BLOCK_MAX = 3; // limited shield durability; never refills
const GRAB_DMG = 10;
const THROW_DMG = 15;
const SLAM_DMG = 10; // extra when the throw hits land / the edge
const THROW_DIST = 6; // flying knockback
const CRASH_DMG = 8; // thrown into a palafito or the bridge: it breaks
const OIL_DMG = 10; // thrown over oil: it explodes and is consumed
const GUTS_MAX = 120; // a full meter restores special and escape charges
const GUTS_BONUS = 10; // parry, throw and oil
const BURST_DMG = 15;
const OD_TURNS = 5; // overdrive after a burst, counting the burst step itself
const OD_SPD = 5; // overdrive strikes win trades instead of clashing
// Speed = when an action starts (Mecha Simultactics Speed Guide). Higher lands first.
const PIVOT_PENALTY = 60; // per 90° turn a strike/parry/grab needs first (180° = 2 pivots)
const STAGGER_PENALTY = 10; // staggered units still act, just too slow to clash or trade
const MOVE_SPD = [160, 160, 90, 30]; // by tiles walked: further = slower
const CLASH_WINDOW = 30; // strikes this close in speed clash

// Zone events (P8).
const ZONE_CHANCE = { cat: 0.35, verdin: 0.4 }; // probability per turn
const ZONE_VERDIN_DMG = 8; // slip damage
const ZONE_CAT_DMG = 12; // Catatumbo lightning
// Full GUTS restores special charges. Storm may mark a tile near the fight.
const SPECIALS = [Q_RAYO, Q_ORBE, Q_CHARGE];
const BOLT_DMG = 25;
const ORB_DMG = 20;
const CHARGE_DMG = 30;
const STORM_CHANCE = 0.06;

// Stance ladder: NORMAL→STAGGERED→KNOCKBACK→DOWN
const ST_NORMAL = 0;
const ST_STAGGERED = 1;
const ST_KNOCKBACK = 2;
const ST_DOWN = 3;
const ST_NAME = ['', 'STUNNED', 'STAGGERED', 'DOWN'];

// Timing (ms).
const TURN_MS = 15000;
const CLASH_MS = 4000;
const STEP_MS = 180;
const HIT_PAUSE_MS = 550;
const CLASH_PAUSE_MS = 750;
const STUN_SHOW_MS = 900;
const ATTRACT_TURN_MS = 1200;
const INTRO_MS = 3200; // NEXT ENEMY briefing: input waits and the turn clock starts after it
const CARD_MS = 3500; // attract-mode how-to-play card rotation
const ATTRACT_OVER_MS = 2500;
const OVER_IDLE_MS = 20000;

// Spawns per stage, 6 chars each: P1 x, y, CPU x, y (base 36), P1 facing, CPU facing.
// Coast to coast, southern lake, bridge ends, gulf vs southern tip, mid-lake oil, boss by the
// Catatumbo. Aggressive rivals (odd stages, boss) start closer.
const SPAWNS = '48k8EW6kijEW84g4EWc1clSN9dfcEWec6dWE';

// 0 water · 1 land · 2 bridge · 3 palafito · 4 Catatumbo · 5 void · 6 verdin · 7 oil
// Deterministic 24×24 Maracaibo silhouette: gulf, northern neck, broad body and southern tip.
const LAKE_HALF = [4, 3, 2, 1, 2, 8, 8, 7, 7, 8, 8, 9, 9, 9, 9, 8, 8, 7, 7, 6, 5, 4, 2, 0];
const LAGO_MAP = Array.from({ length: 24 }, (_, y) => Array.from({ length: 24 }, (_, x) => (M_abs(x - 11) <= LAKE_HALF[y] ? 0 : 1)));
for (const [t, ...p] of [
  [2, 10, 4, 11, 4, 12, 4, 13, 4, 14, 4],
  [3, 5, 6, 19, 16, 20, 17],
  [4, 3, 14, 4, 14, 3, 15, 4, 15, 5, 15, 4, 16, 5, 16, 6, 16, 4, 17, 5, 17],
  [5, 1, 10],
  [6, 4, 6, 9, 8, 16, 11, 8, 18, 11, 7, 17, 9, 7, 10],
  [7, 4, 13, 13, 10, 10, 16, 14, 19, 15, 7, 9, 11, 12, 9],
]) for (let i = 0; i < p.length; i += 2) LAGO_MAP[p[i + 1]][p[i]] = t;
// Pristine copy: thrown mechas break tiles, every match starts from this.
const MAP0 = LAGO_MAP.map((r) => [...r]);
const BRIDGE_ROW = MAP0.findIndex((r) => r.includes(2));
const BRIDGE_XS = MAP0[BRIDGE_ROW].flatMap((t, x) => (t === 2 ? [x] : []));
const ROWS = LAGO_MAP.length;
const COLS = LAGO_MAP[0].length;

// Void outside the board is never traversable.
const tileAt = (x, y) => {
  return x < 0 || y < 0 || x >= COLS || y >= ROWS || x % 1 || y % 1 ? 5 : LAGO_MAP[y][x];
};

const isWalkable = (x, y) => {
  const t = tileAt(x, y);
  return t !== 3 && t !== 5;
};

const isLake = (x, y) => {
  const t = tileAt(x, y);
  return t !== 1 && t !== 5;
};

// == INPUT ==

// DO NOT replace existing keys — they match the physical arcade cabinet wiring.
// To add local testing shortcuts, append extra keys to any array.
const CABINET_KEYS = {
  P1_U: ['w'],
  P1_D: ['s'],
  P1_L: ['a'],
  P1_R: ['d'],
  P1_1: ['u'],
  P1_2: ['i'],
  P1_3: ['o'],
  P1_4: ['j'],
  P1_5: ['k'],
  P1_6: ['l'],
  P2_U: ['ArrowUp'],
  P2_D: ['ArrowDown'],
  P2_L: ['ArrowLeft'],
  P2_R: ['ArrowRight'],
  P2_1: ['r'],
  P2_2: ['t'],
  P2_3: ['y'],
  P2_4: ['f'],
  P2_5: ['g'],
  P2_6: ['h'],
  START1: ['Enter'],
  START2: ['2'],
};

const KEYBOARD_TO_ARCADE = {};
for (const [arcadeCode, keys] of Object.entries(CABINET_KEYS)) {
  for (const key of keys) {
    KEYBOARD_TO_ARCADE[normalizeIncomingKey(key)] = arcadeCode;
  }
}

function normalizeIncomingKey(key) {
  if (typeof key !== 'string' || key.length === 0) return '';
  if (key === ' ') return 'space';
  return key.toLowerCase();
}

// held[code] = currently down; pressed[code] = went down since last consume (edge).
const createControls = (scene) => {
  // n counts every press (used or not) so the idle watchdog sees any activity exactly once.
  const controls = { h: Object.create(null), p: Object.create(null), n: 0 };

  // Single-player: the P2 stick also steers P1. The cabinet key table itself is untouched.
  const codeOf = (event) => {
    const code = KEYBOARD_TO_ARCADE[normalizeIncomingKey(event.key)];
    return code && code[1] === '2' && 'UDLR'.includes(code[3]) ? 'P1_' + code[3] : code;
  };
  // Keyboard and the on-screen gamepad each track their own held map, then merge into
  // controls.h. The edge check reads the merged state, so holding a key and pressing
  // the pad with the same code fires exactly one edge; releasing only clears when
  // neither source holds the code anymore.
  const kbHeld = Object.create(null);
  const padHeld = Object.create(null);
  const syncHeld = (code) => {
    controls.h[code] = !!(kbHeld[code] || padHeld[code]);
  };
  // The on-screen pad dispatches real KeyboardEvents on window, so its presses flow
  // through the same key pipeline as a physical keyboard. Mark them as pad-held too,
  // so a held pad button is never wiped by an unrelated keyboard event.
  const markPad = (event) => {
    if (!event || !event.key) return;
    const code = event.key === 'Escape' || event.key === 'Esc' ? 'P1_2' : codeOf(event);
    if (code) padHeld[code] = true;
  };
  const unmarkPad = (event) => {
    if (!event || !event.key) return;
    const code = event.key === 'Escape' || event.key === 'Esc' ? 'P1_2' : codeOf(event);
    if (!code) return;
    padHeld[code] = false;
    syncHeld(code);
  };
  const onMarkPadKey = (event) => markPad(event);
  const onUnmarkPadKey = (event) => unmarkPad(event);
  const onPadConnect = (event) => {
    padEvt = true;
    scene.padOn = true;
    scene.padName = (event && event.gamepad && event.gamepad.id) || '';
  };
  const onPadDisconnect = () => {
    padEvt = false;
    scene.padOn = false;
    scene.padName = '';
  };
  window.addEventListener('keydown', onMarkPadKey, true);
  window.addEventListener('keyup', onUnmarkPadKey, true);
  // Track pad presence for the on-screen legend and the pad-aware HUD hints.
  if (typeof window !== 'undefined') {
    window.addEventListener('gamepadconnected', onPadConnect);
    window.addEventListener('gamepaddisconnected', onPadDisconnect);
  }
  const onKeyDown = (event) => {
    // Escape mirrors the cabinet "back" (P1_2). P1_2 is a pure cancel/back code: it
    // is only ever consumed as "return to the previous menu", never as a combat action
    // (the abilities live on P1_1..P1_6). So reusing it here cannot fire a move.
    const code = event.key === 'Escape' || event.key === 'Esc' ? 'P1_2' : codeOf(event);
    if (!code) return;
    if (!kbHeld[code] && !controls.h[code]) controls.p[code] = true, controls.n++;
    kbHeld[code] = true;
    syncHeld(code);
  };
  const onKeyUp = (event) => {
    const code = event.key === 'Escape' || event.key === 'Esc' ? 'P1_2' : codeOf(event);
    if (!code) return;
    kbHeld[code] = false;
    syncHeld(code);
  };

  // ---- Gamepad layer ----
  // First connected pad, polled once per frame (see pollGamepad below). Standard
  // mapping: axes/stick -> UDLR, A(0) -> P1_1, B(1) -> P1_2, X(2) -> P1_3,
  // Start(9) -> START1, d-pad (12-15) mirrors the stick. Edge detection is per code
  // so keyboard and pad can drive the same pipeline without re-triggering.
  const padBtnMap = [
    [0, 'P1_1'], // A: confirm
    [1, 'P1_2'], // B: back
    [2, 'P1_3'], // X: menu / name editor
    [3, 'P1_4'], // Y: ability 4
    [4, 'P1_5'], // LB: ability 5
    [5, 'P1_6'], // RB: ability 6
    [9, 'START1'], // Start: confirm / continue
    [12, 'P1_U'],
    [13, 'P1_D'],
    [14, 'P1_L'],
    [15, 'P1_R'],
  ];
  const padDown = Object.create(null);
  const PAD_DEAD = 0.35; // ignore stick noise around the neutral zone
  // Set by gamepadconnected, cleared by gamepaddisconnected. Kept separately from
  // scene.padOn so pollGamepad can OR it into the scene state (see below). Declared
  // up here because onPadConnect/onPadDisconnect are hoisted handlers defined above.
  let padEvt = false;

  // Poll the first connected pad once per frame (called from handleInput). A pressed
  // axis or button becomes the code's held state; the edge fires once per press.
  const pollGamepad = () => {
    const list = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = list && list.find((p) => p && p.connected);
    // A synthetic connect event (tests, some browser wrappers) leaves the Gamepad API
    // empty, so the poller would wipe scene.padOn on the very next frame. Keep the
    // event-set flag until a real disconnect clears it: pad presence ORs both sources.
    scene.padOn = !!pad || !!padEvt;
    if (!pad) return;
    const ax = pad.axes || [];
    const btn = pad.buttons || [];
    const now = Object.create(null);
    // Stick up/left are negative: axis0 neg -> L, pos -> R; axis1 neg -> U, pos -> D.
    const axVal = (i) => {
      const v = ax[i] || 0;
      return v <= -PAD_DEAD ? -1 : v >= PAD_DEAD ? 1 : 0;
    };
    const ax0 = axVal(0);
    const ax1 = axVal(1);
    const b = (i) => !!(btn[i] && btn[i].pressed);
    // OR the stick and the d-pad into the same UDLR codes, so pressing either one
    // holds the direction. (A plain assignment would let the d-pad buttons wipe
    // the stick state whenever the d-pad is idle.)
    now.P1_L = ax0 === -1 || b(14);
    now.P1_R = ax0 === 1 || b(15);
    now.P1_U = ax1 === -1 || b(12);
    now.P1_D = ax1 === 1 || b(13);
    for (const [i, code] of padBtnMap) now[code] = !!(now[code] || b(i));
    // Every polled code (stick axes AND d-pad buttons) gets the same edge/held
    // treatment as keyboard keys, so pad activity feeds the idle watchdog too.
    for (const code of Object.keys(now)) {
      const down = !!now[code];
      if (down && !padDown[code]) {
        if (!controls.h[code]) controls.p[code] = true, controls.n++;
        controls.h[code] = true;
        scene.padSeen = scene.time.now; // any press refreshes the legend badge pulse
      } else if (down && controls.h[code]) {
        // Hold: nothing to do, the edge already fired.
      } else if (!down && padDown[code]) {
        controls.h[code] = false;
      }
      padDown[code] = down;
    }
  };
  // Exposed on the scene so handleInput (and tests) can drive the poll every frame.
  scene.__pollGamepad = pollGamepad;

  // Losing focus while a key is held would leave it stuck down (no keyup ever arrives).
  const onBlur = () => {
    for (const k in kbHeld) kbHeld[k] = false;
    for (const k in padHeld) padHeld[k] = false;
    for (const k in controls.h) controls.h[k] = false;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  // Grab keyboard focus at boot: the dev dashboard only forwards keys typed inside the game frame.
  // Detect the common failure once, loudly, and let the rest of the scene boot anyway:
  // the canvas is visible to the player even when a peripheral DOM widget misbehaves.
  try {
    window.focus();
  } catch (err) {
    console.warn('input focus unavailable:', err);
  }

  // ---- On-screen gamepad layer ----
  // The DOM pad (see play.astro) dispatches real KeyboardEvents on window, so its
  // presses flow through the exact same key pipeline as a physical keyboard. The pad
  // tracks its own held map (padHeld) so a held pad button is not wiped by an unrelated
  // keyboard event; releases from the DOM clear padHeld before the merged state is read.
  //
  // Board taps are two-step. A single tap used to move the hover AND fire the confirm
  // edge in the same frame, so the player "lost" a decision they never got to see:
  // tapping a radial category both selected it and opened its column, tapping an aim
  // tile both moved the cursor and locked the plan, tapping a mode row both picked it
  // and started the fight. Now the first tap only parks the finger (hover), the second
  // tap on the same target confirms, exactly like moving the stick then pressing A.
  //
  // The confirm edge is QUEUED and released on the next frame instead of inside the
  // pointer handler: pointerdown fires before update() runs pointerToArcade(), so firing
  // it inline would consume the press against the PREVIOUS hover position.
  const tapTarget = () => {
    const ptr = scene.input.activePointer;
    return ptr ? ptr.x + ',' + ptr.y : '';
  };
  const onTouchDown = (pointer) => {
    if (!pointer.wasTouch) return;
    scene.touch = true; // last device wins: touch copy stays on
    scene.padSeen = scene.time.now; // a finger tap counts as pad activity for the badge
    // In-canvas pad buttons are pressed through the same held map as a physical key, so
    // they never reach the hover/confirm layer below: a press IS the action.
    const btn = touchPadHit(pointer.x, pointer.y);
    if (btn) {
      scene.padDown = btn.c;
      if (!padHeld[btn.c]) {
        padHeld[btn.c] = true;
        if (!controls.h[btn.c]) controls.p[btn.c] = true, controls.n++;
        syncHeld(btn.c);
      }
      return;
    }
    const target = tapTarget();
    // Re-tapping the same spot while the confirm edge from the previous tap is still
    // queued is a double tap on the target we already committed: ignore it, so a fast
    // double tap does not read as "first tap of the next step".
    if (scene.tapQueued && scene.tapQueuedAt === target) return;
    if (!scene.tapArmed || scene.tapArmedAt !== target) {
      // First tap (or a new spot): arm the hover. pointerToArcade() resolves the target
      // later in this frame and plays the tick, so the player sees what they touched.
      scene.tapArmed = true;
      scene.tapArmedAt = target;
      return;
    }
    // Second tap on the same spot: the player has seen the hover, so confirm next frame.
    scene.tapQueued = true;
    scene.tapQueuedAt = target;
  };
  const onTouchUp = (pointer) => {
    if (!pointer.wasTouch) return;
    // Release the in-canvas pad button (if any) before the generic confirm cleanup.
    if (scene.padDown) {
      padHeld[scene.padDown] = false;
      syncHeld(scene.padDown);
      scene.padDown = null;
    }
    padHeld.P1_1 = false;
    syncHeld('P1_1');
  };
  scene.input.on('pointerdown', onTouchDown);
  scene.input.on('pointerup', onTouchUp);
  scene.input.on('pointerupoutside', onTouchUp);

  scene.events.once('shutdown', () => {
    window.removeEventListener('keydown', onMarkPadKey, true);
    window.removeEventListener('keyup', onUnmarkPadKey, true);
    window.removeEventListener('gamepadconnected', onPadConnect);
    window.removeEventListener('gamepaddisconnected', onPadDisconnect);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    scene.input.off('pointerdown', onTouchDown);
    scene.input.off('pointerup', onTouchUp);
    scene.input.off('pointerupoutside', onTouchUp);
  });

  return controls;
};

const consumePressed = (controls, code) => {
  if (!controls.p[code]) return false;
  controls.p[code] = false;
  return true;
};

// == RULES ==
// Pure functions only (no Phaser). Each side picks ONE action per turn. Faster actions land first;
// a unit hit before it acts loses its action. Strikes aimed at each other with close speeds clash.
// A plan is { act, dir } or { act, path }.

const ACTIONS = {
  move: { n: 'MOVE', v: 160, t: Q_TILE, r: 3, i: ['RANGE 3', 'LONG=SLOW'] },
  dodge: { n: 'DODGE', v: 215, t: Q_TILE, r: 1, i: ['JUMP 1', 'EVADE HIT'] },
  tele: { n: 'TELEPORT', v: 215, t: Q_TILE, r: 3, i: ['RANGE 5', '1 CHG'] },
  pivot: { n: 'PIVOT', v: 215, t: S_DIR, i: ['CHANGE FACE', '-SPEED'] },
  vslash: { n: 'V SLASH', v: 150, t: S_DIR, k: true, i: ['FRONT 3:22 DMG', 'X2 FLANK'] },
  hslash: { n: 'H SLASH', v: 150, t: S_DIR, k: true, i: ['AREA 3X2:22 DMG', 'X2 FLANK'] },
  jab: { n: 'JAB', v: 176, t: S_DIR, k: true, i: ['8DMG + KNOCK', 'NO COMBO'] },
  lunge: { n: 'LUNGE', v: 210, t: S_DIR, k: true, i: ['FWD 3:18DMG', 'X2 FLANK'] },
  block: { n: 'BLOCK', v: 215, t: S_DIR, i: ['RANGE 1', '3 USES NO RECHG'] },
  vent: { n: 'REPAIR', v: 165, t: Q_NONE, i: ['HEAL=GUTS/4', 'PUSH'] },
  parry: { n: 'PARRY', v: 215, t: S_DIR, i: ['RANGE 2', 'MISS=OPEN'] },
  grab: { n: 'GRAB', v: 180, t: S_DIR, i: ['THROW 25+', 'ANTI-PARRY'] },
  burst: { n: 'BURST', v: 210, t: Q_NONE, i: ['BREAK STAGGER', 'OVERDRIVE 1 CHG'] },
  wait: { n: 'HOLD', v: 0, t: Q_NONE, i: ['', ''] },
  rayo: { n: 'HIDDEN BOLT', v: 140, t: Q_TILE, i: ['1 CHG HIDDEN', '25 DMG STUN T+1'] },
  orbe: { n: 'BOLT ORB', v: 130, t: Q_NONE, i: ['2 CHG FOLLOW', '20 DMG NO EXPIRE'] },
  charge: { n: 'SOLAR CANNON', v: 120, t: S_DIR, i: ['1 CHG 4/T', 'CHG2T 30 DMG'] },
};
const MOVE_ACTS = [S_MOVE, Q_DODGE, S_TELE, 'pivot'];
const COMBAT_ACTS = [A_VSLASH, A_HSLASH, Q_JAB, A_LUNGE, A_PARRY, S_BLOCK, S_GRAB];
const SPECIAL_ACTS = [...SPECIALS, Q_VENT];
const STRIKE_ACTS = [A_VSLASH, A_HSLASH, Q_JAB, A_LUNGE];
const WAIT_PLAN = { a: S_WAIT };
// Clash picks: parry > thrust > feint > parry; burst beats thrust and feint, loses to parry.
const CLASH_PICKS = ['thrust', A_PARRY, 'feint', A_BURST];
const CLASH_NAMES = ['THRUST', 'PARRY', 'FEINT', 'BURST'];
const CLASH_WINS = { parry: ['thrust', A_BURST], thrust: ['feint'], feint: [A_PARRY], burst: ['thrust', 'feint'] };

const newUnit = (x, y, fc, hp, mx) => {
  return { x, y, fc, hp, mx, g: 0, b: 1, tp: 1, bk: BLOCK_MAX, or: 2, ry: 1, cs: 1, ch: 0, od: 0, m: false, st: ST_NORMAL, o: false };
};

const newState = (stage = 1, hp = HP_MAX) => {
  MAP0.forEach((r, y) => (LAGO_MAP[y] = [...r]));
  const mx = HP_MAX + STAGE_HP * (stage - 1);
  const [a, b, c, d, e, f] = SPAWNS.substr((stage - 1) % 6 * 6, 6), n = (k) => parseInt(k, 36);
  const us = [newUnit(n(a), n(b), e, hp, HP_MAX), newUnit(n(c), n(d), f, mx, mx)];
  if (stage > 5) us[1].g = GUTS_MAX - 1; // the boss starts fully charged
  return { us, t: 1, v: null, k: [], j: stage };
};

const cloneState = (s) => {
  return JSON.parse(JSON.stringify(s));
};

const step = (p, dir) => {
  const d = DIRS[dir];
  return { x: p.x + d.dx, y: p.y + d.dy };
};

const same = (a, b) => {
  return !!a && !!b && a.x === b.x && a.y === b.y;
};

const frontOf = (u) => {
  return step(u, u.fc);
};

// Classify an attacker relative to a defender's facing at any distance.
// Diagonals read as sides; only a dominant forward/back component is front/back.
const relativeSide = (defender, attacker) => {
  const f = DIRS[defender.fc];
  const rx = attacker.x - defender.x;
  const ry = attacker.y - defender.y;
  const dot = rx * f.dx + ry * f.dy;
  const cross = rx * f.dy - ry * f.dx;
  return dot > M_abs(cross) ? 'front' : -dot > M_abs(cross) ? 'back' : 'side';
};

const dist = (a, b) => {
  return M_abs(a.x - b.x) + M_abs(a.y - b.y);
};

// Direction from a to an orthogonally adjacent b, or null.
const dirBetween = (a, b) => {
  return DIR_KEYS.find((k) => same(step(a, k), b)) || null;
};

const canUse = (u, act) => {
  if (act === A_LUNGE) return u.m;
  if (act === S_TELE) return u.tp > 0;
  if (act === S_BLOCK) return u.bk > 0;
  if (act === Q_VENT) return u.g >= 20;
  if (act === Q_RAYO) return u.ry > 0;
  if (act === Q_ORBE) return u.or > 0;
  if (act === Q_CHARGE) return u.cs > 0;
  if (act === A_BURST) return u.st === ST_KNOCKBACK && u.b > 0 && !u.ch;
  return true;
};

// NORMAL and STAGGERED units pick actions; KNOCKBACK/DOWN or an open unit cannot.
const canAct = (u) => {
  return !u.o && !u.ch && u.st < ST_KNOCKBACK;
};

// Each 90° pivot before a strike/parry/grab costs speed; stagger slows everything.
const speedOf = (u, plan) => {
  const a = ACTIONS[plan.a];
  const pivots = a.t !== S_DIR || plan.a === 'pivot' || plan.d === u.fc ? 0 : plan.d === OPPOSITE[u.fc] ? 2 : 1;
  const base = plan.a === S_MOVE ? MOVE_SPD[plan.wp ? plan.wp.length : 1] : a.v;
  return base - pivots * PIVOT_PENALTY - (u.st === ST_STAGGERED ? STAGGER_PENALTY : 0) + (u.od ? OD_SPD : 0);
};

// Straight cardinal reach. MOVE (range 3) uses facing: forward 3, sides 2, back 1.
// DODGE keeps a uniform one-tile cross.
const reach = (s, i, range) => {
  const me = s.us[i];
  const foe = s.us[1 - i];
  const out = new Map();
  for (const k of DIR_KEYS) {
    const wp = [];
    let c = me;
    const max = range === 3 ? (k === me.fc ? 3 : k === OPPOSITE[me.fc] ? 1 : 2) : range;
    for (let n = 0; n < max; n++) {
      const t = step(c, k);
      if (!isWalkable(t.x, t.y) || same(t, foe)) break;
      wp.push(t);
      out.set(t.x + ',' + t.y, [...wp]);
      c = t;
    }
  }
  return out;
};

// TELEPORT targets: any free walkable tile within 3 steps, at any angle.
const tpReach = (s, i, any) => {
  const me = s.us[i];
  const out = new Map();
  for (let dy = -TP_RANGE; dy <= TP_RANGE; dy++) {
    for (let dx = -TP_RANGE; dx <= TP_RANGE; dx++) {
      const t = { x: me.x + dx, y: me.y + dy };
      const d = dist(t, me);
      if (d && d <= TP_RANGE && isWalkable(t.x, t.y) && (any || !same(t, s.us[1 - i]))) out.set(t.x + ',' + t.y, [t]);
    }
  }
  return out;
};

// Dominant grid direction from a toward b.
const faceTo = (a, b) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return M_abs(dx) >= M_abs(dy) ? (dx > 0 ? 'E' : 'W') : dy > 0 ? 'S' : 'N';
};

// Where a plan would leave a unit if nothing interfered (ghost preview).
const previewPlan = (u, plan, other) => {
  const a = ACTIONS[plan.a];
  if (a.t === Q_TILE && plan.a !== Q_RAYO && plan.wp && plan.wp.length) {
    const last = plan.wp[plan.wp.length - 1];
    const prev = plan.wp.length > 1 ? plan.wp[plan.wp.length - 2] : u;
    return { x: last.x, y: last.y, fc: plan.a === Q_DODGE ? u.fc : plan.a === S_TELE ? faceTo(last, u) : dirBetween(prev, last) };
  }
  if (plan.a === A_LUNGE) {
    const wp = lungePath(u, plan.d, other);
    const end = wp.length ? wp[wp.length - 1] : u;
    return { x: end.x, y: end.y, fc: plan.d };
  }
  return { x: u.x, y: u.y, fc: a.t === S_DIR ? plan.d : u.fc };
};

// A full meter resets and refreshes special, BURST and TELEPORT charges.
const gainGuts = (u, n, events, who) => {
  u.g = M_min(GUTS_MAX, u.g + n);
  if (u.g < GUTS_MAX) return;
  u.g = 0;
  u.b = u.tp = u.ry = u.cs = 1;
  u.or = 2;
  events.push({ t: 'refresh', w:who });
};

// Advance stance when hit: N→S→K→D. Parry also sets the attacker to STAGGERED.
const advanceStance = (u) => {
  u.st = M_min(ST_DOWN, u.st + 1);
};

// Beginning of a turn: DOWN wakes into STAGGERED. Recovery is completed only
// after that unit has spent the turn unable to act and has not been hit again.
const resolveStanceRecovery = (u) => {
  if (u.st === ST_DOWN) u.st = ST_STAGGERED;
};

// Zone event tiles: 4=Catatumbo, 6=verdin, 7=oil.
const ZONE_TILES = { '4': Q_CAT, '6': 'verdin', '7': 'oil' };
const ZONE_COLOR = { cat: 0xffff00, verdin: 0x00ff88, oil: 0xff8800 };

// Check a unit's tile, trigger the zone effect. Mutates the unit.
const resolveZone = (s, i, events, rnd = M_random) => {
  const u = s.us[i];
  const t = tileAt(u.x, u.y);
  const zone = ZONE_TILES[t];
  if (!zone) return;
  const tag = zone === Q_CAT ? 'BOLT' : zone === 'oil' ? 'CRUDE' : 'VERDIN';
  const color = ZONE_COLOR[zone];
  if (zone === Q_CAT && rnd() < ZONE_CHANCE.cat) {
    u.hp = M_max(0, u.hp - ZONE_CAT_DMG);
    advanceStance(u);
    events.push({ t: S_ZONE, w: i, z: tag, dm: ZONE_CAT_DMG, st: u.st, color });
    return;
  }
  if (zone === 'verdin' && rnd() < ZONE_CHANCE.verdin) {
    u.hp = M_max(0, u.hp - ZONE_VERDIN_DMG);
    // Push back 1 tile if possible.
    const back = step(u, OPPOSITE[u.fc]);
    let wp = [];
    if (isWalkable(back.x, back.y) && !same(back, s.us[1 - i])) {
      u.x = back.x;
      u.y = back.y;
      wp = [back];
    }
    events.push({ t: S_ZONE, w: i, z: tag, dm: ZONE_VERDIN_DMG, push: wp.length > 0, wp, color });
    return;
  }
  if (zone === 'oil') {
    // Collected: the slick is gone for the rest of the match.
    gainGuts(u, GUTS_BONUS, events, i);
    LAGO_MAP[u.y][u.x] = 0;
    events.push({ t: S_ZONE, w: i, z: tag, dm: 0, g: true, color }, { t: 'break', w: i, x: u.x, y: u.y, k: t });
  }
};

// V-SLASH: up to 3 tiles in a straight line in facing direction.
const vslashTiles = (u) => {
  const out = [];
  let c = u;
  for (let n = 0; n < 3; n++) {
    c = step(c, u.fc);
    if (!isWalkable(c.x, c.y)) break;
    out.push(c);
  }
  return out;
};

// LUNGE charges the 3-tile lane straight through the foe; it can't end on the foe's tile.
const lungePath = (u, dir, other) => {
  const wp = vslashTiles({ x: u.x, y: u.y, fc: dir });
  if (same(wp[wp.length - 1], other)) wp.pop();
  return wp;
};

// H-SLASH: three independent lanes, each stopping at its first solid tile.
const hslashTiles = (u) => {
  const d = DIRS[u.fc];
  const side = u.fc === 'N' || u.fc === 'S' ? DIRS.E : DIRS.N;
  const out = [];
  for (let lane = -1; lane <= 1; lane++) {
    for (let depth = 1; depth <= 2; depth++) {
      const c = { x: u.x + side.dx * lane + d.dx * depth, y: u.y + side.dy * lane + d.dy * depth };
      if (!isWalkable(c.x, c.y)) break;
      out.push(c);
    }
  }
  return out;
};

// Check if a position is in a list of tiles (within bounds).
const inTiles = (pos, tiles) => {
  return tiles.some(t => t.x === pos.x && t.y === pos.y);
};

const resolveTurn = (state, plans) => {
  const s = cloneState(state);
  const U = s.us;
  const start = U.map((u) => ({ x: u.x, y: u.y, fc: u.fc }));
  const trail = start.map((u) => [u]);
  const events = [];
  const enteredSt = U.map((u) => u.st);
  U.forEach((u, i) => {
    if (u.st === ST_DOWN) {
      resolveStanceRecovery(u);
      events.push({ t: S_STANCE, w: i, st: u.st });
    }
  });
  const turnSt = U.map((u) => u.st);
  const recovering = enteredSt.map((st) => st !== ST_NORMAL && st !== ST_DOWN);
  const p = plans.map((plan, i) => {
    plan = plan || WAIT_PLAN;
    const burstEscape = plan.a === A_BURST && canUse(U[i], A_BURST);
    const ok = (canAct(U[i]) || burstEscape) && canUse(U[i], plan.a);
    U[i].o = false; // an open unit spends exactly this turn recovering
    return ok ? plan : WAIT_PLAN;
  });
  const spd = p.map((plan, i) => (plan.a === S_WAIT ? 0 : speedOf(U[i], plan)));
  const momentum = [false, false];
  U.forEach((u, i) => p[i].a === A_LUNGE && (u.m = false));
  events.push({ t: 'order', a: p.map((x) => x.a), v:spd });

  // Clash: equal-speed strikes that reach each other, decided before anyone moves.
  if (STRIKE_ACTS.includes(p[0].a) && STRIKE_ACTS.includes(p[1].a) && M_abs(spd[0] - spd[1]) <= CLASH_WINDOW) {
    const hitTiles = (i) => {
      const src = { x: U[i].x, y: U[i].y, fc: p[i].d };
      if (p[i].a === A_VSLASH || p[i].a === A_LUNGE) return vslashTiles(src);
      if (p[i].a === A_HSLASH) return hslashTiles(src);
      return [step(src, src.fc)];
    };
    if (inTiles(U[1], hitTiles(0)) && inTiles(U[0], hitTiles(1))) {
      U.forEach((u, i) => {
        u.fc = p[i].d;
        events.push({ t: 'face', w: i, fc: u.fc });
      });
      events.push({ t: S_CLASH });
      U.forEach((u, i) => (u.m = momentum[i]));
      s.rec = U.map((u, i) => (recovering[i] ? u.st : -1));
      return { q: s, events, clash: true };
    }
  }

  const groups = spd[0] === spd[1] ? [[0, 1]] : spd[0] > spd[1] ? [[0], [1]] : [[1], [0]];
  const cancelled = [false, false];
  const guard = [false, false];
  const done = [false, false];
  let grab = null;

  const parried = [false, false];
  const blinked = [false, false]; // teleported this turn: an incoming strike launches it
  let launched = -1;
  const inv = [false, false]; // bursting units cannot be hit for the whole turn (reference rule)
  const hurt = [false, false];
  const cast = [];
  const strike = (i, dmg, flankMult, combo = true, from = U[i]) => {
    const foe = U[1 - i];
    hurt[1 - i] = true;
    const relation = relativeSide(foe, from);
    const flank = relation !== 'front';
    const total = M_round(dmg * (flank ? flankMult : 1));
    foe.hp = M_max(0, foe.hp - total);
    const prevSt = foe.st;
    if (combo) advanceStance(foe);
    if (prevSt !== foe.st) events.push({ t: S_STANCE, w: 1 - i, st: foe.st });
    events.push({ t: Q_HIT, w: 1 - i, dm: total, f: flank && flankMult > 1, r:relation, p:prevSt, c:combo });
    gainGuts(U[i], total, events, i);
    if (blinked[1 - i] && p[i].a !== S_GRAB) {
      // Teleported into an attack: launched along the attacker's facing like a throw (a grab just catches).
      blinked[1 - i] = false;
      launched = 1 - i;
      const f = flightOf(foe, faceTo(U[i], foe), U[i], 1 - i);
      f.b.forEach((b) => (LAGO_MAP[b.y][b.x] = 0));
      const last = f.wp[f.wp.length - 1] || foe;
      foe.x = last.x;
      foe.y = last.y;
      foe.hp = M_max(0, foe.hp - (f.dm - THROW_DMG));
      foe.st = ST_DOWN;
      events.push({ t: 'launch', w: 1 - i }, ...f.events);
      events.push({ t: S_STANCE, w: 1 - i, st: ST_DOWN });
      if (f.s) events.push({ t: Q_HIT, w: 1 - i, dm: SLAM_DMG, s: true, c: false });
    }
    if (!done[1 - i] && !groups.find((g) => g.includes(i)).includes(1 - i) && p[1 - i].a !== S_WAIT && !cancelled[1 - i]) {
      cancelled[1 - i] = true;
      events.push({ t: 'interrupt', w: 1 - i, a: p[1 - i].a });
    }
  };

  for (const g of groups) {
    const acting = g.filter((i) => !cancelled[i] && p[i].a !== S_WAIT);
    if (acting.length) events.push({ t: 'beat', w: acting });

    for (const i of acting) {
      if (ACTIONS[p[i].a].t === S_DIR && U[i].fc !== p[i].d) {
        U[i].fc = p[i].d;
        events.push({ t: 'face', w: i, fc: U[i].fc });
      }
    }

    // Movement (walks, hops and lunge dashes). Paths stop before the other unit;
    // equal final tiles or a swap → nobody moves.
    const walk = {};
    for (const i of acting) {
      const a = p[i].a;
      if (a === A_LUNGE) walk[i] = lungePath(U[i], p[i].d, U[1 - i]);
      if (a === S_TELE) {
        const t = (p[i].wp || [])[0];
        U[i].tp = 0;
        walk[i] = t && dist(t, U[i]) <= TP_RANGE && isWalkable(t.x, t.y) && !same(t, U[1 - i]) ? [t] : [];
        continue;
      }
      if (ACTIONS[a].t !== Q_TILE || a === Q_RAYO) continue;
      const wp = [], cells = p[i].wp || [], dir = dirBetween(U[i], cells[0]);
      const max = a === S_MOVE ? (dir === start[i].fc ? 3 : dir === OPPOSITE[start[i].fc] ? 1 : 2) : 1;
      let c = U[i];
      for (const t of cells) {
        if (!dir || wp.length >= max || !same(t, step(c, dir)) || same(t, U[1 - i]) || !isWalkable(t.x, t.y)) break;
        wp.push(t);
        c = t;
      }
      walk[i] = wp;
    }
    if (walk[0] && walk[1]) {
      const a = walk[0][walk[0].length - 1];
      const b = walk[1][walk[1].length - 1];
      if (same(a, b) || (same(a, U[1]) && same(b, U[0]))) walk[0] = walk[1] = [];
    }
    for (const i of acting) {
      if (!walk[i]) continue;
      const wp = walk[i];
      trail[i].push(...wp);
      if (!wp.length) {
        if (p[i].a !== A_LUNGE) events.push({ t: 'bump', w: i });
        continue;
      }
      const last = wp[wp.length - 1];
      if (p[i].a === S_TELE) {
        U[i].fc = faceTo(last, U[i]);
        blinked[i] = true;
      } else if (p[i].a !== Q_DODGE) U[i].fc = dirBetween(U[i], wp[0]);
      U[i].x = last.x;
      U[i].y = last.y;
      if (p[i].a === S_MOVE && wp.length === 3) {
        let c = start[i];
        momentum[i] = wp.every((t) => same(t, (c = step(c, start[i].fc))));
      }
      events.push({ t: S_MOVE, w: i, wp, fc: U[i].fc, a: p[i].a });
    }

    acting.forEach((i) => p[i].a === A_BURST && (inv[i] = true));
    for (const i of acting) {
      if (p[i].a === A_PARRY || p[i].a === S_BLOCK) {
        guard[i] = p[i].a === A_PARRY ? 1 : 2;
        events.push({ t: 'guard', w: i, a: p[i].a });
      }
      const me = U[i];
      const foe = U[1 - i];
      if (p[i].a === A_BURST) {
        me.b = 0;
        me.st = ST_NORMAL;
        me.od = OD_TURNS;
        inv[i] = true;
        events.push({ t: A_BURST, w: i });
      }
      if (SPECIALS.includes(p[i].a)) {
        me[p[i].a === Q_ORBE ? 'or' : p[i].a === Q_RAYO ? 'ry' : 'cs']--;
        if (p[i].a === Q_CHARGE) me.ch = 2;
        cast.push(i);
      }
      if (p[i].a === Q_VENT) {
        const heal = M_min(me.mx - me.hp, M_floor(me.g / 4));
        me.hp += heal;
        me.g = 0;
        events.push({ t: Q_VENT, w: i, h:heal });
      }
      // Shockwave (BURST hurts, VENT only shoves): an adjacent foe is pushed away and loses its action.
      const reachS = p[i].a === Q_VENT ? 2 : p[i].a === A_BURST ? 1 : 0;
      if (!inv[1 - i] && M_abs(foe.x - me.x) <= reachS && M_abs(foe.y - me.y) <= reachS) {
        if (p[i].a === A_BURST) {
          foe.hp = M_max(0, foe.hp - BURST_DMG);
          hurt[1 - i] = true;
          events.push({ t: Q_HIT, w: 1 - i, dm: BURST_DMG, c: false });
          gainGuts(me, BURST_DMG, events, i);
        }
        const to = { x: foe.x + M_sign(foe.x - me.x), y: foe.y + M_sign(foe.y - me.y) };
        if (isWalkable(to.x, to.y)) {
          foe.x = to.x;
          foe.y = to.y;
          events.push({ t: S_KNOCK, w: 1 - i, wp: [to] });
        }
        if (!g.includes(1 - i) && !done[1 - i] && p[1 - i].a !== S_WAIT && !cancelled[1 - i]) {
          cancelled[1 - i] = true;
          events.push({ t: 'interrupt', w: 1 - i, a: p[1 - i].a });
        }
      }
    }

    // Strikes: hitbox depends on the attack type. V-SLASH = 3 forward, H-SLASH = 3×2 block.
    for (const i of acting) {
      if (!ACTIONS[p[i].a].k) continue;
      const u = U[i];
      const foe = U[1 - i];
      const tiles = p[i].a === A_VSLASH ? vslashTiles(u) : p[i].a === A_HSLASH ? hslashTiles(u) : p[i].a === A_LUNGE ? vslashTiles({ ...start[i], fc: p[i].d }) : [frontOf(u)];
      const f = tiles[0] || frontOf(u);
      const at = p[i].a === A_LUNGE ? start[i] : u;
      events.push({ t: p[i].a, w: i, x: f.x, y: f.y, l:tiles });
      if (!inTiles(foe, tiles) || inv[1 - i]) {
        events.push({ t: 'miss', w: i });
        continue;
      }
      const gd = guard[1 - i], front = relativeSide(foe, at) === 'front', gdist = dist(foe, at);
      if (gd === 2 && front && gdist <= 1) {
        foe.bk--;
        events.push({ t: S_BLOCK, w: 1 - i });
        continue;
      }
      if (gd === 1 && front && gdist <= 2) {
        gainGuts(foe, GUTS_BONUS, events, 1 - i);
        parried[1 - i] = true;
        advanceStance(u); // parried → staggered
        events.push({ t: S_STANCE, w: i, st: u.st });
        events.push({ t: A_PARRY, w: 1 - i });
        continue;
      }
      if (p[i].a === A_VSLASH || p[i].a === A_HSLASH) strike(i, SLASH_DMG, 2);
      else if (p[i].a === Q_JAB) {
        strike(i, JAB_DMG, 1, false);
        const to = step(foe, u.fc);
        if (launched !== 1 - i && isWalkable(to.x, to.y)) {
          foe.x = to.x; foe.y = to.y;
          events.push({ t: S_KNOCK, w: 1 - i, wp: [to] });
        }
      } else {
        strike(i, LUNGE_DMG, LUNGE_FLANK, true, at);
        const to = step(foe, u.fc);
        // Only a charge that stopped in front of the foe shoves it onward.
        if (launched !== 1 - i && same(frontOf(u), foe) && isWalkable(to.x, to.y)) {
          foe.x = to.x;
          foe.y = to.y;
          events.push({ t: S_KNOCK, w: 1 - i, wp: [to] });
        }
      }
    }

    // Equal-speed mutual GRAB has no player-order bias: both collide and fail.
    const mutualGrab = acting.length === 2 && acting.every((i) => p[i].a === S_GRAB) && same(frontOf(U[0]), U[1]) && same(frontOf(U[1]), U[0]);
    if (mutualGrab) {
      acting.forEach((i) => {
        const f = frontOf(U[i]);
        events.push({ t: S_GRAB, w: i, x: f.x, y: f.y });
        events.push({ t: 'bump', w: i });
      });
    } else {
      // Grab ignores parry; the throw direction is chosen next (resolveThrow).
      for (const i of acting) {
        if (p[i].a !== S_GRAB || cancelled[i]) continue;
        const f = frontOf(U[i]);
        events.push({ t: S_GRAB, w: i, x: f.x, y: f.y });
        if (!same(f, U[1 - i]) || inv[1 - i]) {
          events.push({ t: 'miss', w: i });
          U[i].o = true;
          events.push({ t: 'open', w: i });
          continue;
        }
        strike(i, GRAB_DMG, 1);
        grab = i;
        events.push({ t: 'caught', w: 1 - i });
        break;
      }
    }

    g.forEach((i) => (done[i] = true));
    if (grab !== null || U.some((u) => u.hp <= 0)) break;
  }

  U.forEach((u, i) => {
    // A parry that blocked nothing leaves the unit open, unless it was already punished this turn.
    if (guard[i] === 1 && !parried[i] && !hurt[i]) {
      u.o = true;
      events.push({ t: 'open', w: i });
    }
    // Only a stance carried into this turn may recover, and only if no new hit
    // advanced it. Newly applied stance always survives this resolve.
    if (recovering[i] && u.st === turnSt[i] && p[i].a !== A_BURST) {
      u.st = ST_NORMAL;
      events.push({ t: S_STANCE, w: i, st: ST_NORMAL });
    }
    if (p[i].a !== A_LUNGE) u.m = momentum[i];
    trail[i].push(u);
    if (u.ch) u.ch--;
    if (momentum[i]) events.push({ t: 'momentum', w: i });
  });
  // Hazards: hidden bolts (shown only to their owner), the chasing orb and the
  // storm's announced bolts (owner 2, they hit anyone).
  const zap = (j, dm, z, ns) => {
    const u = U[j];
    u.hp = M_max(0, u.hp - dm);
    if (!ns) advanceStance(u);
    events.push({ t: S_ZONE, w: j, z, dm, st: u.st, color: ZONE_COLOR.cat });
  };
  const boom = (h, dm = ORB_DMG, sq) => {
    events.push({ t: 'bolt', x: h.x, y: h.y });
    U.forEach((u, j) => (sq ? trail[j].some((u) => M_max(M_abs(u.x - h.x), M_abs(u.y - h.y)) < 2) : dist(u, h) < 2) && zap(j, dm, 'BOOM!', 1));
  };
  const hz = [];
  for (const h of s.k) {
    const f = U[1 - h.w];
    if (h.k === Q_RAYO) {
      if (h.n--) { hz.push(h); continue; }
      events.push({ t: 'bolt', x: h.x, y: h.y });
      U.forEach((u, j) => same(u, h) && zap(j, BOLT_DMG, 'CATATUMBO!'));
    } else if (h.k === Q_CHARGE) {
      const d = DIRS[h.d], path = [{ x: h.x, y: h.y }];
      for (let k = 4; k--;) {
        h.x += d.dx; h.y += d.dy;
        path.push({ x: h.x, y: h.y });
      }
      h.p = path;
      hz.push(h);
    } else {
      let hit = 0;
      for (let k = 0; k < 2 && !hit; k++) {
        if (M_abs(f.x - h.x) >= M_abs(f.y - h.y)) h.x += M_sign(f.x - h.x);
        else h.y += M_sign(f.y - h.y);
        const t = tileAt(h.x, h.y);
        hit = same(h, f) ? 1 : t === 2 || t === 3 ? 2 : 0;
      }
      if (hit === 1) boom(h);
      else if (!hit) {
        const c = hz.findIndex((o) => o.k === Q_ORBE && same(o, h));
        if (~c) {
          hz.splice(c, 1);
          boom(h);
        } else hz.push(h);
      }
    }
  }
  const shots = hz.filter((h) => h.k === Q_CHARGE && h.p), blasts = [];
  shots.forEach((h) => {
    const q = h.p.find((q) => trail.some((p) => inTiles(q, p)));
    if (q) { h.p.length = h.p.indexOf(q) + 1; h.x = q.x; h.y = q.y; h.h = q; }
  });
  const meet = (a, b) => a.p.find((t, k) => same(t, b.p[k]) || k && same(t, b.p[k - 1]) && same(a.p[k - 1], b.p[k]));
  for (let i = 0; i < shots.length; i++) {
    const a = shots[i];
    if (a.c) continue;
    const b = shots.find((b, j) => j > i && !b.c && meet(a, b));
    if (b) {
      const q = meet(a, b);
      a.x = b.x = q.x; a.y = b.y = q.y;
      a.c = b.c = 1; blasts.push(q);
    }
  }
  shots.forEach((h) => {
    if (h.h && !h.c) { h.c = 1; blasts.push(h.h); }
    events.push({ t: Q_CHARGE, w: h.w, x: h.x, y: h.y });
  });
  blasts.forEach((q) => boom(q, CHARGE_DMG, 1));
  shots.forEach((h) => { delete h.p; if (h.c || tileAt(h.x, h.y) === 5) hz.splice(hz.indexOf(h), 1); });
  cast.forEach((i) => {
    const a = p[i].a, o = a === Q_RAYO ? (p[i].wp || [U[1 - i]])[0] : a === Q_CHARGE ? frontOf(U[i]) : U[i];
    hz.push({ k: a, x: o.x, y: o.y, w: i, n: 0, d: U[i].fc });
  });
  const boss = s.j > 5, near = (v, r) => v + M_round((M_random() * 2 - 1) * r);
  if (M_random() < (boss ? 0.12 : STORM_CHANCE)) {
    const o = U[boss || M_random() < 0.5 ? 0 : 1], r = boss ? 2 : 4;
    hz.push({ k: Q_RAYO, x: near(o.x, r), y: near(o.y, r), w: 2, n: 0 });
  }
  if (boss && M_random() < 0.08) hz.push({ k: Q_ORBE, x: U[1].x, y: U[1].y, w: 1, n: 0 });
  s.k = hz;
  if (grab === null) finishTurn(s);
  return { q: s, events, clash: false, grab, j:launched };
};

// Pure flight of a thrown unit (index fw) in `dir`, tile by tile. Palafitos and the bridge stop
// it and break; Catatumbo strikes, oil explodes (and is consumed), verdin slides it one tile further;
// the board edge or the thrower is a hard slam. Returns path, total damage, events and broken tiles.
const flightOf = (foe, dir, me, fw) => {
  const wp = [];
  const events = [];
  const breaks = [];
  let c = foe;
  let left = THROW_DIST;
  let dmg = THROW_DMG;
  let slam = false;
  while (left-- > 0) {
    const t = step(c, dir);
    const k = tileAt(t.x, t.y);
    if (k === 5 || same(t, me)) {
      slam = true;
      break;
    }
    wp.push(t);
    events.push({ t: S_KNOCK, w: fw, wp: [t], y: true });
    c = t;
    if (k === 2 || k === 3) {
      dmg += CRASH_DMG;
      breaks.push(t);
      events.push({ t: 'break', w: fw, x: t.x, y: t.y, k, dm: CRASH_DMG });
      break;
    }
    if (k === 4) {
      dmg += ZONE_CAT_DMG;
      events.push({ t: S_ZONE, w: fw, z: 'BOLT', dm: ZONE_CAT_DMG, color: ZONE_COLOR.cat });
    } else if (k === 7) {
      dmg += OIL_DMG;
      breaks.push(t);
      events.push({ t: S_ZONE, w: fw, z: 'CRUDE!', dm: OIL_DMG, color: ZONE_COLOR.oil }, { t: 'break', w: fw, x: t.x, y: t.y, k });
    } else if (k === 6) {
      left++;
      events.push({ t: S_ZONE, w: fw, z: 'VERDIN', push: true, color: ZONE_COLOR.verdin });
    }
  }
  if (slam) dmg += SLAM_DMG;
  return { wp, events, b:breaks, dm:dmg, s:slam };
};

// Grabber `who` throws the foe in `dir`. Broken tiles turn into open water for the rest of the match.
const resolveThrow = (state, who, dir) => {
  const s = cloneState(state);
  const me = s.us[who];
  const foe = s.us[1 - who];
  const f = flightOf(me, dir, {}, 1 - who);
  f.b.forEach((b) => (LAGO_MAP[b.y][b.x] = 0));
  const last = f.wp[f.wp.length - 1] || foe;
  foe.x = last.x;
  foe.y = last.y;
  foe.hp = M_max(0, foe.hp - f.dm);
  const prevSt = foe.st;
  foe.st = ST_DOWN;
  // Zone and break events carry their own damage; the final hit carries the rest.
  const extra = f.events.reduce((n, e) => n + (e.dm || 0), 0);
  const events = [
    { t: Q_THROW, w:who, d:dir },
    // The foe is swung through the thrower's tile, then flies from there.
    { t: S_KNOCK, w: 1 - who, wp: [{ x: me.x, y: me.y }], y: true },
    ...f.events,
    { t: S_STANCE, w: 1 - who, st: ST_DOWN },
    { t: Q_HIT, w: 1 - who, dm: f.dm - extra, s: f.s, p:prevSt },
  ];
  gainGuts(me, GUTS_BONUS, events, who);
  finishTurn(s);
  return { q: s, events };
};

const resolveClash = (state, picks) => {
  const s = cloneState(state);
  const events = [];
  picks.forEach((pk, i) => pk === A_BURST && (s.us[i].b = 0));
  const [pa, pb] = picks;
  if (pa === pb) {
    events.push({ t: 'mirror', k:picks });
    s.us.forEach((u, i) => {
      const to = step(u, OPPOSITE[u.fc]);
      if (isWalkable(to.x, to.y) && !same(to, s.us[1 - i])) {
        u.x = to.x;
        u.y = to.y;
        events.push({ t: S_KNOCK, w: i, wp: [to] });
      }
    });
  } else {
    const winner = CLASH_WINS[pa].includes(pb) ? 0 : 1;
    const w = s.us[winner];
    const loser = s.us[1 - winner];
    loser.hp = M_max(0, loser.hp - SLASH_DMG);
    const prevSt = loser.st;
    advanceStance(loser);
    if (prevSt !== loser.st) events.push({ t: S_STANCE, w: 1 - winner, st: loser.st });
    events.push({ t: 'clashWin', w: winner, k:picks });
    events.push({ t: Q_HIT, w: 1 - winner, dm: SLASH_DMG });
    gainGuts(w, SLASH_DMG, events, winner);
    if (picks[winner] === A_BURST) {
      const to = step(loser, w.fc);
      if (isWalkable(to.x, to.y)) {
        loser.x = to.x;
        loser.y = to.y;
        events.push({ t: S_KNOCK, w: 1 - winner, wp: [to] });
      }
    }
  }
  // Stances carried into the clash recover unless the clash itself advanced them.
  s.us.forEach((u, i) => {
    if (u.st === (s.rec || [])[i]) {
      u.st = ST_NORMAL;
      events.push({ t: S_STANCE, w: i, st: ST_NORMAL });
    }
  });
  delete s.rec;
  finishTurn(s);
  return { q: s, events };
};

const checkOutcome = (s) => {
  const [a, b] = s.us;
  if (a.hp <= 0 && b.hp <= 0) s.v = 'draw';
  else if (a.hp <= 0) s.v = 'cpu';
  else if (b.hp <= 0) s.v = 'p1';
};

const finishTurn = (s) => {
  checkOutcome(s);
  s.us.forEach((u) => u.od && u.od--);
  s.t++;
};

// == CONTROLLERS ==
// The CPU only sees the state, never the opponent's plan.

const aggro = (j) => j & 1 || j > 5;
const cpuPlan = (s, i, rnd = M_random) => {
  const me = s.us[i];
  const foe = s.us[1 - i];
  // BURST escape when knocked back with a full bar.
  if (canUse(me, A_BURST) && rnd() < 0.8) return { a: A_BURST };
  if (!canAct(me)) return WAIT_PLAN;
  // Aggressive rivals roll low (strike branches), defensive ones high (guard branches).
  const r = (aggro(s.j) ? 0 : 0.2) + rnd() * 0.8;
  const pick = (arr) => arr[M_floor(rnd() * arr.length)];
  const toFoe = dirBetween(me, foe);
  const outs = () => [...reach(s, i, 1).values()].filter((wp) => !same(wp[0], frontOf(foe)));

  // Staggered: too slow to trade, so step out or guard.
  if (me.st === ST_STAGGERED && dist(me, foe) <= 3 && rnd() < 0.8) {
    const o = outs();
    if (o.length && r < 0.7) return { a: Q_DODGE, wp: pick(o) };
    if (toFoe) return { a: r < 0.8 ? A_PARRY : Q_JAB, d: toFoe };
  }

  // Step off an announced storm mark (hidden bolts stay unseen).
  if (s.k.some((h) => h.w > 1 && same(h, me)) && rnd() < 0.95) {
    const o = outs();
    if (o.length) return { a: Q_DODGE, wp: pick(o) };
  }

  // Blink behind a foe that is squaring up, to flank it next turn.
  if (canUse(me, S_TELE) && same(frontOf(foe), me) && rnd() < 0.2) {
    const back = step(foe, OPPOSITE[foe.fc]);
    if (tpReach(s, i).has(back.x + ',' + back.y)) return { a: S_TELE, wp: [back] };
  }

  if (canUse(me, Q_VENT) && me.g >= 40 && me.hp < me.mx * 0.6 && rnd() < 0.5) return { a: Q_VENT };
  // Use charged specials more often deeper in the gauntlet.
  const fd = dist(me, foe);
  if (rnd() < (s.j > 5 ? 0.3 : 0.1 + s.j * 0.04)) {
    if (canUse(me, Q_RAYO) && fd < 6) return { a: Q_RAYO, wp: [rnd() < 0.5 ? foe : step(foe, pick(DIR_KEYS))] };
    if (canUse(me, Q_CHARGE) && fd > 3 && (me.x === foe.x || me.y === foe.y)) return { a: Q_CHARGE, d: faceTo(me, foe) };
    if (canUse(me, Q_ORBE) && fd > 2) return { a: Q_ORBE };
  }

  // Chain the combo: if the foe is staggered/knocked/down/open and in vslash range, press it.
  if (foe.st !== ST_NORMAL || foe.o) {
    const lane = DIR_KEYS.find((k) => {
      const hit = step(me, k);
      return inTiles(foe, [hit, step(hit, k), step(step(hit, k), k)]);
    });
    if (lane && rnd() < 0.85) return { a: A_VSLASH, d: lane };
    if (toFoe && rnd() < 0.7) return { a: A_HSLASH, d: toFoe };
  }

  if (toFoe) {
    const threatened = same(frontOf(foe), me);
    if (!threatened) return { a: r < 0.45 ? A_VSLASH : r < 0.65 ? Q_JAB : r < 0.85 ? S_GRAB : A_PARRY, d: toFoe };
    if (r < 0.2) return { a: A_VSLASH, d: toFoe };
    if (r < 0.4) return { a: Q_JAB, d: toFoe };
    if (r < 0.6) return { a: r < 0.5 || !canUse(me, S_BLOCK) ? A_PARRY : S_BLOCK, d: toFoe };
    if (r < 0.65) return { a: S_GRAB, d: toFoe };
    const o = outs();
    if (o.length) return { a: Q_DODGE, wp: pick(o) };
    return { a: A_PARRY, d: toFoe };
  }

  // Momentum: lunge whenever the foe sits in a 3-tile lane.
  const line = DIR_KEYS.find((k) => same(step(step(me, k), k), foe));
  if (canUse(me, A_LUNGE)) {
    const lane = DIR_KEYS.find((k) => inTiles(foe, vslashTiles({ x: me.x, y: me.y, fc: k })));
    if (lane && r < 0.75) return { a: A_LUNGE, d: lane };
  }

  // Two apart in a line: zone the middle tile or guard it.
  if (line && r < 0.4) return { a: A_VSLASH, d: line };
  if (line && r < 0.55) return { a: A_PARRY, d: line };

  // Diagonal neighbours: wait on one of the two tiles the foe can step into.
  if (M_abs(me.x - foe.x) === 1 && M_abs(me.y - foe.y) === 1 && r < 0.6) {
    const k = pick(DIR_KEYS.filter((d) => dist(step(me, d), foe) === 1));
    return { a: r < 0.4 ? A_VSLASH : A_PARRY, d: k };
  }

  // Approach: closest reachable tile, avoiding the foe's front tile and tiles the foe can also
  // reach this turn (both walking into the same tile bumps forever). Vary among the best few.
  const paths = [...reach(s, i, 3).values()];
  if (!paths.length) return { a: 'pivot', d: me.fc };
  const foeReach = reach(s, 1 - i, 3);
  const scored = paths.map((wp) => {
    const t = wp[wp.length - 1];
    const contested = foeReach.has(t.x + ',' + t.y) ? 8 : 0;
    const zoneBonus = tileAt(t.x, t.y) === 7 ? -10 : tileAt(t.x, t.y) === 4 ? 8 : tileAt(t.x, t.y) === 6 ? 6 : 0;
    return { wp, z: dist(t, foe) * 10 + (same(t, frontOf(foe)) ? 15 : 0) + contested + zoneBonus + rnd() * 10 };
  });
  scored.sort((a, b) => a.z - b.z);
  const pickIndex = rnd() < 0.7 ? 0 : M_min(scored.length - 1, 1 + M_floor(rnd() * 2));
  return { a: S_MOVE, wp: scored[pickIndex].wp };
};

// Throw where the flight hurts most (crashes, lightning, oil), random among ties.
const cpuThrowDir = (s, i, rnd = M_random) => {
  const me = s.us[i];
  const dmg = (k) => flightOf(me, k, {}, 1 - i).dm;
  const best = M_max(...DIR_KEYS.map(dmg));
  const pool = DIR_KEYS.filter((k) => dmg(k) === best);
  return pool[M_floor(rnd() * pool.length)];
};

// Light weighting: often counter the opponent's last clash pick; burst when a charge is left.
const cpuClashPick = (lastFoePick, canBurst, rnd = M_random) => {
  if (canBurst && rnd() < 0.4) return A_BURST;
  if (lastFoePick && rnd() < 0.5) return CLASH_PICKS.find((k) => k !== A_BURST && CLASH_WINS[k].includes(lastFoePick));
  return CLASH_PICKS[M_floor(rnd() * 3)];
};

// == AI CONTROLLER SEAM ==
// The scene never calls cpuPlan/cpuThrowDir/cpuClashPick directly: it asks BOOT.ai.
// CpuController wraps the pure functions above with the same artificial delay the
// single-player build used, so pacing/animations are unchanged. NetController (in
// net.js) implements the same interface over Playroom Kit.
const CpuController = {
  async plan(state, i) {
    await new Promise((r) => setTimeout(r, 0));
    return cpuPlan(state, i);
  },
  async throwDir(state, i) {
    await new Promise((r) => setTimeout(r, 400));
    return cpuThrowDir(state, i);
  },
  async clashPick(lastFoePick, canBurst) {
    await new Promise((r) => setTimeout(r, 600));
    return cpuClashPick(lastFoePick, canBurst);
  },
};

// Local-view helpers. The rules engine always speaks in global unit indices; the
// camera, radial menu and input operate on the LOCAL pilot. In CPU mode the local
// pilot is seat 0. In net mode it is BOOT.myIndex. `foe` is the "other" pilot for
// 2-player framing (the rival the menu points at).
const meIdx = () => BOOT.myIndex;
const foeIdx = () => (meIdx() === 0 ? 1 : 0);
const me = (s) => s.q.us[meIdx()];
const foe = (s) => s.q.us[foeIdx()];

// == RENDER ==

// Positive world coordinates leave room for the 25×25 plate, pylons and mechas.
const WORLD_W = 1200;
const WORLD_H = 740;
const ISO_OX = WORLD_W / 2 - ((COLS + ROWS - 2) * TW) / 4;
const ISO_OY = 340;

// Grid cell → screen centre of its rhombus.
const toIso = (x, y) => {
  return { x: ISO_OX + ((x + y) * TW) / 2, y: ISO_OY + ((y - x) * TH) / 2 };
};

// Vertices in order: top, right, bottom, left.
const rhombus = (cx, cy, hw, hh) => {
  return [
    { x: cx, y: cy - hh },
    { x: cx + hw, y: cy },
    { x: cx, y: cy + hh },
    { x: cx - hw, y: cy },
  ];
};

const cellPts = (x, y) => {
  const c = toIso(x, y);
  return rhombus(c.x, c.y, TW / 2, TH / 2);
};

// Rhombus edge shared with the neighbour in each grid direction.
const EDGE = { N: [3, 0], E: [0, 1], S: [1, 2], W: [2, 3] };

// Solid extruded rhombus with a fixed upper-left key light.
const drawPrism = (g, cx, cy, hw, hh, h, color, mid = C_landMid, dark = C_landDark) => {
  const top = rhombus(cx, cy - h, hw, hh);
  const left = [top[3], top[2], { x: cx, y: cy + hh }, { x: cx - hw, y: cy }];
  const right = [top[2], top[1], { x: cx + hw, y: cy }, { x: cx, y: cy + hh }];
  [[left, mid], [right, dark], [top, color]].forEach(([face, fill]) => {
    g.fS(fill, 1);
    g.fP(face, true);
    g.lS(1, C_ink, 0.9);
    g.sP(face, true);
  });
};

// Front faces of the board slab: west column (down-left side) and south row (down-right side).
const drawSlab = (g) => {
  const edges = [];
  for (let y = 0; y < ROWS; y++) {
    const p = cellPts(0, y);
    edges.push([p[EDGE.W[0]], p[EDGE.W[1]]]);
  }
  for (let x = 0; x < COLS; x++) {
    const p = cellPts(x, ROWS - 1);
    edges.push([p[EDGE.S[0]], p[EDGE.S[1]]]);
  }
  for (const [a, b] of edges) {
    const quad = [a, b, { x: b.x, y: b.y + SLAB_H }, { x: a.x, y: a.y + SLAB_H }];
    g.fS(a.x < b.x ? 0x102b25 : 0x081a1d, 1);
    g.fP(quad, true);
    g.lS(1.5, C_ink, 1);
    g.sP(quad, true);
    g.lS(1, 0x376153, 0.42);
    g.lB(a.x, a.y + 4, b.x, b.y + 4);
  }
};

const drawTiles = (g) => {
  const landTones = [C_land, 0x31583b, 0x3a5235, 0x24442f];
  const waterTones = [C_water, 0x075f72, 0x08687a, C_waterHi];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const t = tileAt(x, y);
      const pts = cellPts(x, y);
      const c = toIso(x, y);
      const water = t !== 1;
      const hash = (x * 37 + y * 61 + x * y * 7) & 15;
      let color = water ? waterTones[hash & 3] : landTones[hash & 3];
      if (t === 4) color = 0x164957;
      if (t === 6) color = 0x22664a;
      if (t === 7) color = 0x174956;
      g.fS(color, 1);
      g.fP(pts, true);
      g.lS(1, water ? C_waterLo : C_landDark, water ? 0.48 : 0.72);
      g.sP(pts, true);

      if (t === 4) {
        g.fS(0x1c2638, 0.38);
        g.fC(c.x - 3, c.y - 2, 5);
      } else if (t === 6) {
        g.fS(0x5b9d59, 0.66);
        g.fC(c.x - 5, c.y, 4);
        g.fC(c.x + 5, c.y - 2, 3);
      } else if (t === 7) {
        g.fS(0xd58339, 0.92);
        g.fC(c.x, c.y, 3);
        g.lS(1, C_bolt, 0.55);
        g.strokeCircle(c.x, c.y, 5);
      }
    }
  }
};

// Carved shoreline: charcoal cut with a restrained sunlit rim.
const drawShore = (g) => {
  for (let pass = 0; pass < 2; pass++) {
    g.lS(pass ? 2.5 : 5, pass ? C_coast : C_ink, 1);
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (!isLake(x, y)) continue;
        const pts = cellPts(x, y);
        for (const [key, d] of Object.entries(DIRS)) {
          const nx = x + d.dx;
          const ny = y + d.dy;
          if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS || isLake(nx, ny)) continue;
          const [i, j] = EDGE[key];
          g.lB(pts[i].x, pts[i].y, pts[j].x, pts[j].y);
        }
      }
    }
  }
};

const drawHut = (g, cx, cy) => {
  const hut = (x, y, scale) => {
    const hw = 8 * scale;
    const hh = 4 * scale;
    g.lS(3 * scale, 0x2a1713, 1);
    for (const p of rhombus(x, y, hw, hh)) g.lB(p.x, p.y, p.x, p.y - 10 * scale);
    const base = y - 10 * scale;
    drawPrism(g, x, base, hw, hh, 8 * scale, C_rust, C_wood, 0x3d241f);
    const roof = rhombus(x, base - 8 * scale, hw + 4, hh + 3);
    const apex = { x: x - 2, y: base - 21 * scale };
    g.fS(0xd4774a, 1);
    g.fP([roof[3], roof[2], apex], true);
    g.fS(0x783c32, 1);
    g.fP([roof[2], roof[1], apex], true);
    g.lS(1.5, C_ink, 1);
    g.sP([roof[3], apex, roof[1], roof[2]], true);
  };
  hut(cx - 6, cy, 1);
  hut(cx + 13, cy + 2, 0.72);
};

// Solid cable-stayed Puente General Rafael Urdaneta across the northern strait.
const drawBridge = (g) => {
  const y = BRIDGE_ROW, xs = BRIDGE_XS;
  for (const x of xs) if (tileAt(x, y) === 2) {
    const t = toIso(x, y);
    g.fS(C_concrete, 1); g.fP(cellPts(x, y), true);
    g.lS(5, 0x26363d, 1); g.lB(t.x, t.y, t.x, t.y + 22);
  }
  for (const x of [xs[0], xs[xs.length - 1]]) if (tileAt(x, y) === 2) {
    const t = toIso(x, y), top = t.y - 60;
    g.lS(4, C_concrete, 1); g.lB(t.x - 8, t.y, t.x, top); g.lB(t.x + 8, t.y, t.x, top);
    g.lS(1.4, 0xf7f2db, 0.92); g.lB(t.x, top, t.x - 45, t.y); g.lB(t.x, top, t.x + 45, t.y);
  }
};

// Static layer: drawn once.
const drawMap = (g) => {
  drawSlab(g);
  drawTiles(g);
  drawShore(g);
  drawBridge(g);
  const huts = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) if (tileAt(x, y) === 3) huts.push({ x, y });
  }
  // Back-to-front = ascending screen y.
  huts.sort((a, b) => a.y - a.x - (b.y - b.x));
  for (const h of huts) {
    const c = toIso(h.x, h.y);
    drawHut(g, c.x, c.y);
  }
};

const drawBackground = (g) => {
  g.fS(C_bg, 1); g.fR(0, 0, WORLD_W, WORLD_H);
  g.fS(0x0b1b27, 1); g.fR(0, 0, WORLD_W, 390);
};

// Screen vector from a cell centre to its neighbour in a grid direction.
const dirVec = (dir) => {
  const d = DIRS[dir];
  return { x: ((d.dx + d.dy) * TW) / 2, y: ((d.dy - d.dx) * TH) / 2 };
};

const drawCell = (g, x, y, color, fillAlpha, lineAlpha) => {
  const pts = cellPts(x, y);
  g.fS(color, fillAlpha);
  g.fP(pts, true);
  g.lS(2, color, lineAlpha);
  g.sP(pts, true);
};

// Shared 28-piece volumetric model: x=lateral, y=height, z=front.
// Piece = centre xyz, width/height/depth, top x/z scale, material.
// Temjin-like silhouette: big angular shoulders, slim waist, white limbs, heavy boots, V antennae.
// Materials: 0 dark joint, 1 team armour, 2 white, 3 energy, 4 orange trim.
const MECH_MODEL = [
  [-8, 4, 3, 12, 8, 20, 0.7, 0.6, 1], [8, 4, 3, 12, 8, 20, 0.7, 0.6, 1],
  [-8, 19, 0, 11, 22, 12, 0.72, 0.75, 2], [8, 19, 0, 11, 22, 12, 0.72, 0.75, 2],
  [-7, 39, 0, 10, 18, 11, 1.1, 1, 2], [7, 39, 0, 10, 18, 11, 1.1, 1, 2],
  [0, 51, 0, 13, 7, 9, 0.85, 0.8, 1],
  [0, 63, 1, 22, 16, 13, 1.15, 0.8, 1], [0, 49, 5.5, 5, 5, 2, 1, 1, 4],
  [0, 63, -8, 16, 16, 6, 0.8, 0.8, 0],
  [-21, 66, 0, 14, 11, 15, 0.85, 0.8, 1], [21, 66, 0, 14, 11, 15, 0.85, 0.8, 1],
  [-23, 58, 0, 6, 10, 6, 0.8, 0.8, 0], [23, 58, 0, 6, 10, 6, 0.8, 0.8, 0],
  [-23, 47, 1, 9, 13, 9, 0.8, 0.85, 2], [23, 47, 1, 9, 13, 9, 0.8, 0.85, 2],
  [0, 80, 1.5, 11, 10, 11, 0.75, 0.75, 2],
  [23, 38, 22, 2, 3, 40, 0.5, 0.9, 2],
  [-29.5, 66, 0, 4, 10, 13, 0.6, 0.8, 4], [29.5, 66, 0, 4, 10, 13, 0.6, 0.8, 4],
  [-3, 89, 0, 1.5, 9, 1.5, 0.2, 0.3, 2], [3, 89, 0, 1.5, 9, 1.5, 0.2, 0.3, 2],
  [-7, 40, 5.6, 3, 4, 1, 1, 1, 3], [7, 40, 5.6, 3, 4, 1, 1, 1, 3],
  [-23, 38, 2, 6, 6, 6, 0.9, 0.9, 0], [23, 38, 2, 6, 6, 6, 0.9, 0.9, 0],
  [-8, 2.5, 16, 11, 5, 7, 0.5, 0.2, 1], [8, 2.5, 16, 11, 5, 7, 0.5, 0.2, 1],
  [-8, 30, 6, 10, 7, 4, 0.8, 0.6, 1], [8, 30, 6, 10, 7, 4, 0.8, 0.6, 1],
];
const MECH_FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
// Gauntlet rivals: one lakeside municipality per stage, each with its own armour colour; the
// sixth is the Catatumbo boss and beating it ends the run.
const MECH_PALS = [[0x1d3a42, 0x3046d0, 0xe6dcc0, 0x4ff3ff, 0xff8a1e], [0x1d3a3a, 0xd8232f, 0xe6dcc0, 0x4ff3ff, 0xff8a1e]];

// Machine roster: the palette IS the machine. Every entry keeps MECH_PALS' five slots
// ([dark, accent, cream, glow, hot]) and carries an arcade code plus a callsign.
// Callsigns are protocol-style designations: the home unit plus the five rivals, in
// arcade stage order and as the online lobby picks. The prefix names the program
// (PROTOCOL // MARACAIBO) so a callsign reads like a serial, not a city.
const MECHS = [
  { c: 'MB-01', n: 'PROTOCOL-01', p: [0x1d3a42, 0x3046d0, 0xe6dcc0, 0x4ff3ff, 0xff8a1e] },
  { c: 'MB-02', n: 'PROTOCOL-02', p: [0x2a1a18, 0xd8232f, 0xe6dcc0, 0xffd23c, 0xff8a1e] },
  { c: 'MB-03', n: 'PROTOCOL-03', p: [0x13241a, 0x23a04a, 0xe6dcc0, 0x2bff7a, 0xffd23c] },
  { c: 'MB-04', n: 'PROTOCOL-04', p: [0x1a1a24, 0x5a6270, 0xe6dcc0, 0x35e9f2, 0xff8a1e] },
  { c: 'MB-05', n: 'PROTOCOL-05', p: [0x241320, 0xd02f9a, 0xe6dcc0, 0xffd23c, 0x35e9f2] },
  { c: 'MB-06', n: 'PROTOCOL-06', p: [0x141a2e, 0x7a2fd0, 0xe6dcc0, 0x4ff3ff, 0xffd23c] },
];

const mechTone = (c, k, flash) => {
  let r = M_min(255, (c >> 16) * k), q = M_min(255, ((c >> 8) & 255) * k), b = M_min(255, (c & 255) * k);
  flash = M_min(1, flash * 1.5);
  r = (r + (255 - r) * flash) & 248;
  q = (q + (255 - q) * flash) & 248;
  b = (b + (255 - b) * flash) & 248;
  return (r << 16) | (q << 8) | b;
};

// Tiny orthographic software renderer: transform, pose, back-face cull, light and painter-sort.
const drawMecha = (g, gx, gy, fc, color, alpha, flash, stance, pose = S_IDLE, frame = 0, wire = 0, palOverride) => {
  const c = toIso(gx, gy), d = DIRS[fc], pal = palOverride || MECH_PALS[color === C_cpu ? 1 : 0];
  const st = stance || 0, tilt = st === ST_STAGGERED ? -0.15 : st === ST_KNOCKBACK ? 0.17 : st === ST_DOWN ? -1.5 : 0;
  const sn = M_sin(tilt), co = M_cos(tilt), down = st === ST_DOWN;
  if (down) pose = S_IDLE;
  const lift = pose === S_MOVE ? [4, 12, 3][frame] : 0;
  // Attack poses swing the whole right arm (upper arm, forearm, fist, blade) about the shoulder,
  // per frame: [raise forward, raise sideways, yaw, blade pitch in the fist].
  const swing = pose === A_VSLASH ? [[2.7, 0, 0, -0.9], [1.5, 0, 0, -0.9], [0.5, 0, 0, -0.9]][frame]
    : pose === A_HSLASH ? [[0, 1.5, 0.3, 0], [0, 1.5, -0.5, 0], [0, 1.5, -2.1, 0]][frame]
    : null;
  const rot = (u, v, a) => [u * M_cos(a) + v * M_sin(a), v * M_cos(a) - u * M_sin(a)];
  const part = (i, x, y, z) => {
    if (pose === S_MOVE) {
      const leg = i < 6 || i === 22 || i === 23 || i > 25, arm = (i > 11 && i < 16) || i === 17 || i === 24 || i === 25;
      const pivot = leg ? 50 : arm ? 67 : 50;
      const a = leg ? [0.16, 0.42, 0.2][frame] + (i & 1) * 0.04 : arm ? 0.52 : [0.12, 0.3, 0.16][frame];
      const yy = y - pivot, si = M_sin(a), cs = M_cos(a);
      y = pivot + yy * cs - z * si + lift;
      z = yy * si + z * cs;
    } else if (pose === Q_CHARGE && (i > 11 && i < 16 || i > 23 && i < 26)) {
      [y, z] = [63 + z, 63 - y];
    } else if (swing && (i === 13 || i === 15 || i === 17 || i === 25)) {
      if (i === 17) [y, z] = rot(y - 38, z - 2, swing[3]), y += 38, z += 2;
      let u = x - 23, v = y - 63;
      [v, z] = rot(v, z, swing[0]);
      [u, v] = rot(u, v, -swing[1]);
      [u, z] = rot(u, z, swing[2]);
      x = 23 + u;
      y = 63 + v;
    }
    return [x, y, z];
  };
  const snap = pose === S_IDLE ? 2 : 3;
  const project = (x, y, z) => {
    // DOWN lies on its back: lifted off the floor and slid forward so it stays on its tile.
    [y, z] = [y * co - z * sn + (down ? 9 : 0), y * sn + z * co + (down ? 42 : 0)];
    const wx = z * d.dx - x * d.dy, wz = z * d.dy + x * d.dx;
    const sx = c.x + (wx + wz) * 0.82, sy = c.y + (wz - wx) * 0.42 - y * 1.06;
    return [wx, y, wz, M_round(sx / snap) * snap, M_round(sy / snap) * snap];
  };
  const P = (i, x, y, z) => project(...part(i, x, y, z));
  g.fS(0x010509, 0.7 * alpha);
  g.fillEllipse(c.x + 4, c.y + 5, pose === S_MOVE ? 34 : 48, pose === S_MOVE ? 8 : 14);
  const faces = [];
  for (let pi = 0; pi < MECH_MODEL.length; pi++) {
    if (pi === 17 && !swing) continue;
    const p = MECH_MODEL[pi], [x, y, z, w, h, depth, tx, tz, mat] = p, verts = [];
    for (let i = 0; i < 8; i++) {
      const top = i > 3, j = i & 3;
      verts.push(P(pi, x + (j === 0 || j === 3 ? -1 : 1) * w * (top ? tx : 1) / 2, y + (top ? h : -h) / 2, z + (j < 2 ? -1 : 1) * depth * (top ? tz : 1) / 2));
    }
    for (const f of MECH_FACES) {
      const a = verts[f[0]], b = verts[f[1]], e = verts[f[2]];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = e[0] - a[0], vy = e[1] - a[1], vz = e[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (-nx + ny * 0.75 + nz <= 0) continue;
      const len = M_hypot(nx, ny, nz), light = M_max(0, (-nx * 0.45 + ny * 0.85 + nz * 0.65) / len);
      const grain = (pi + f[0]) & 1 ? -0.06 : 0.04;
      faces.push({ d: f.reduce((s, i) => s - verts[i][0] + verts[i][1] * 0.75 + verts[i][2], 0) / 4, p: f.map((i) => ({ x: verts[i][3], y: verts[i][4] })), c: mechTone(pal[mat], 0.38 + light * 0.68 + grain, flash) });
    }
  }
  faces.sort((a, b) => a.d - b.d);
  for (const f of faces) {
    g.fS(wire ? 0x041820 : f.c, alpha); g.fP(f.p, true);
    g.lS(wire ? 0.6 : 1.35, wire ? C_p1 : C_ink, alpha * 0.9); g.sP(f.p, true);
  }
  const energy = flash ? C_white : pal[3];
  if (pose === S_MOVE) for (const x of [-7, 7]) {
    const a = P(9, x, 63, -11), b = P(9, x, 60, -34 - frame * 6);
    g.lS(10, C_ink, alpha); g.lB(a[3], a[4], b[3], b[4]);
    g.lS(6, energy, alpha); g.lB(a[3], a[4], b[3], b[4]);
    g.lS(2, C_white, alpha); g.lB(a[3], a[4], b[3], b[4]);
  }
  // Visor is permanent; the energy blade exists only during an attack pose.
  const va = P(16, -3.5, 81, 7.2), vb = P(16, 3.5, 81, 7.2);
  g.lS(4, C_ink, alpha); g.lB(va[3], va[4], vb[3], vb[4]);
  g.lS(2.5, energy, alpha); g.lB(va[3], va[4], vb[3], vb[4]);
  if (swing) {
    const sa = P(17, 23, 38, 3), sb = P(17, 23, 38, 42);
    g.lS(3, energy, alpha); g.lB(sa[3], sa[4], sb[3], sb[4]);
    g.lS(1, C_white, alpha); g.lB(sa[3], sa[4], sb[3], sb[4]);
  }
};

// Angular tactical plate with opposing cuts and a functional accent rail.
const drawLabelSlab = (g, x, y, w, h, color, selected) => {
  g.fS(selected ? 0x142d38 : 0x0d1720, 0.96); g.fR(x, y, w, h);
  g.lS(selected ? 4 : 2, color, 1); g.lB(x, y, x + w, y);
};

// CRT grid over the whole screen.
const crtGrid = (g, color) => {
  g.lS(1, color, 0.13);
  for (let k = 0; k <= 25; k++) {
    g.lB(k * 32, 0, k * 32, H);
    g.lB(0, k * 32, W, k * 32);
  }
};

// Virtual-On style arrow plate pointing toward the centre (dir 1 = right, -1 = left).
const drawChevron = (g, x, y, w, h, color, dir) => {
  const t = dir > 0 ? x + w : x;
  const pts = [{ x: t - dir * w, y }, { x: t - (dir * h) / 2, y }, { x: t, y: y + h / 2 }, { x: t - (dir * h) / 2, y: y + h }, { x: t - dir * w, y: y + h }];
  g.fS(0x020805, 0.92);
  g.fP(pts, true);
  g.lS(3, color, 1);
  g.sP(pts, true);
};

const drawBolt = (g, fx) => {
  const a = (fx.u - fx.now) / fx.dur;
  g.lS(7, C_bolt, a); g.sP(fx.pts, false);
  g.lS(2, C_white, a); g.sP(fx.pts, false);
};

const makeBoltPoints = (x, y) => [{ x: x - 25, y: 0 }, { x: x + 15, y: y * 0.35 }, { x: x - 12, y: y * 0.7 }, { x, y }];

const unitColor = (i) => (i ? C_cpu : C_p1);

// HUD callsign: online seats are P1/P2, the CPU gauntlet shows the chosen machine.
const pilotName = (s, i) => (BOOT.mode === 'net' ? ['P1', 'P2'][i] : i === 0 ? MECHS[0].n : 'CPU');

// Arcade-style machine label for the HUD name panels: code + protocol callsign
// (e.g. "MB-01 PROTOCOL-01"). Online reads each seat's locked pick from the lobby
// snapshot, falling back to the start-handshake mj snapshot; arcade seat 0 is always
// the home machine and seat 1 climbs the roster with the stage.
const mechLabel = (s, i) => {
  let idx;
  if (BOOT.mode === 'net') {
    idx = s.mj && s.mj[i] >= 0 ? s.mj[i] : lobbyMechOf(BOOT.net, i);
    if (idx < 0) idx = 0;
  } else {
    idx = i === 0 ? 0 : s.j % MECHS.length;
  }
  const m = MECHS[idx] || MECHS[0];
  return m.c + ' ' + m.n;
};

// Lobby palette for a seat: the machine that seat locked, falling back to defaults.
// Machine index a seat locked in the lobby (-1 when unknown).
const lobbyMechOf = (net, seat) => {
  const l = net.readLobby && net.readLobby();
  const v = l && l['seat-' + seat];
  return v && v.mech != null ? v.mech : -1;
};

// Small HP bar under a unit.
const drawMiniBar = (g, x, y, frac, color) => {
  g.fS(0x000000, 0.8);
  g.fR(x - 21, y, 42, 5);
  g.fS(color, 1);
  g.fR(x - 20, y + 1, 40 * M_max(0, frac), 3);
};

// The two vertices of the front tile that run across the facing direction (blade streak / shield).
const frontEdge = (gx, gy, fc, at) => {
  const c = toIso(gx, gy);
  const v = dirVec(fc);
  const n = M_hypot(v.x, v.y);
  const px = (-v.y / n) * TW * 0.32;
  const py = (v.x / n) * TW * 0.32;
  const m = { x: c.x + v.x * at, y: c.y + v.y * at };
  return [
    { x: m.x + px, y: m.y + py * 0.5 },
    { x: m.x - px, y: m.y - py * 0.5 },
  ];
};

// Z-saber style crescent: a vertical arc for V-SLASH, a wide horizontal arc for H-SLASH.
const drawSweep = (g, gx, gy, fc, color, a, kd) => {
  const c = toIso(gx, gy), v = dirVec(fc), m = { x: c.x + v.x * 1.3, y: c.y + v.y * 1.3 - 30 };
  const p = kd === A_HSLASH
    ? [{ x: m.x + v.y * 2, y: m.y - v.x * 2 }, { x: m.x + v.x * 0.4, y: m.y + v.y * 0.4 - 12 }, { x: m.x - v.y * 2, y: m.y + v.x * 2 }]
    : [{ x: m.x - 6, y: m.y - 50 }, { x: m.x + v.x * 0.3, y: m.y - 8 }, { x: m.x + 6, y: m.y + 38 }];
  g.lS(16, color, 0.22 * a); g.sP(p, false);
  g.lS(7, color, 0.85 * a); g.sP(p, false);
  g.lS(2, C_white, a); g.sP(p, false);
};

const drawGuard = (g, gx, gy, fc, a) => {
  const [p, q] = frontEdge(gx, gy, fc, 0.52);
  const s = [{ x: p.x, y: p.y - 5 }, { x: q.x, y: q.y - 5 }, { x: q.x, y: q.y - 42 }, { x: p.x, y: p.y - 42 }];
  g.fS(C_p1, 0.22 * a); g.fP(s, true);
  g.lS(8, C_ink, 0.7 * a); g.sP(s, true);
  g.lS(3, C_p1, a); g.sP(s, true);
  g.lS(1, C_white, a); g.lB(s[0].x, s[0].y, s[2].x, s[2].y);
};

const drawShards = (g, x, y, color, a) => {
  g.lS(2, color, a);
  for (let k = 0; k < 6; k++) g.lB(x, y, x + M_cos(k) * 28, y + M_sin(k) * 18);
};

// == AUDIO ==
// Web Audio synth: oscillators + noise. SFX are silent in attract mode; music is not.

const createAudio = (scene) => {
  const ctx = scene.sound && scene.sound.context;
  const ready = () => {
    if (!ctx || scene.md !== S_PLAY) return false;
    // Phaser closes the AudioContext on destroy; a scene torn down mid-turn would
    // otherwise throw on every later sfx call. resume() rejects once the context is
    // closed, so swallow it instead of leaving an unhandled rejection.
    if (ctx.state === 'suspended') {
      const p = ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
    return ctx.state !== 'closed';
  };
  // Music bus sits under the SFX, which go straight to the destination.
  // mel feeds the bus dry and through a 0-3 ms delay swept by a 0.6 Hz LFO: a phaser/flanger sheen
  // on the arpeggio and cuatro only, so drums and bass stay dry.
  const bus = ctx && ctx.createGain(), mel = ctx && ctx.createGain();
  if (bus) {
    bus.gain.value = 0.6;
    bus.connect(ctx.destination);
    const dl = ctx.createDelay(), lfo = ctx.createOscillator(), dep = ctx.createGain();
    dep.gain.value = 0.003;
    lfo.frequency.value = 0.6;
    lfo.connect(dep).connect(dl.delayTime);
    mel.connect(bus);
    mel.connect(dl).connect(bus);
    lfo.start();
  }
  let nb;
  const TRI = 'triangle', xr = (p, v, t) => p.exponentialRampToValueAtTime(v, t);
  const env = (vol, when, dur, d) => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    xr(g.gain, vol, when + 0.006);
    xr(g.gain, 0.0001, when + dur);
    g.connect(d);
    return g;
  };
  // cut > 0 routes the oscillator through a resonant low-pass sweeping down from cut (acid squelch).
  const voice = (f, dur, type, vol, when, f2, cut, d = bus) => {
    const o = ctx.createOscillator();
    let n = env(vol, when, dur, d);
    o.type = type;
    o.frequency.setValueAtTime(f, when);
    if (f2) xr(o.frequency, f2, when + dur);
    if (cut) {
      const q = ctx.createBiquadFilter();
      q.Q.value = 14;
      q.frequency.setValueAtTime(cut, when);
      xr(q.frequency, 160, when + dur);
      q.connect(n);
      n = q;
    }
    o.connect(n);
    o.start(when);
    o.stop(when + dur + 0.02);
  };
  // One shared second of white noise, sliced per hit (no per-note buffer allocation).
  const perc = (dur, vol, when, d = bus) => {
    if (!nb) {
      nb = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const a = nb.getChannelData(0);
      for (let i = 0; i < a.length; i++) a[i] = M_random() * 2 - 1;
    }
    const src = ctx.createBufferSource();
    src.buffer = nb;
    src.connect(env(vol, when, dur, d));
    src.start(when, M_random() * 0.5, dur + 0.02);
  };
  function tone(f, dur, type, vol, f2) {
    if (ready()) voice(f, dur, type, vol, ctx.currentTime, f2, 0, ctx.destination);
  }
  function noise(dur, vol) {
    if (ready()) perc(dur, vol, ctx.currentTime, ctx.destination);
  }
  const arp = (notes) => notes.forEach((f, i) => trackDelay(scene, i * 130, () => tone(f, 0.16, Q_SQUARE, 0.05)));

  // --- Music: "Coquivacoa Steel" (Coquivacoa: the ancestral name of Lake Maracaibo).
  // Gaita-techno at 185 BPM on a 12-step triplet grid, so the 6/8 gaita (tambora,
  // charrasca, cuatro strum) rides over a four-on-the-floor kick: the 3-against-2 polyrhythm.
  // A triplet arpeggio climbs the chord on every step and drives the whole loop. Attract and
  // briefing: gaita vamp. Combat: 8-bar cycle 0 intro (gaita + bass riff, no drums), 1-2 verse
  // (kick, snare, dark octave bass), 3-4 chorus (open bass, rave stabs), 5 battle break (jungle
  // roll), 6 build, 7 chorus.
  const STEP = 60 / 185 / 3; // triplet eighth (~108 ms)
  const ROOTS = [110, 146.83, 164.81, 110]; // i - iv - V - i in A minor (gaita cadence)
  let mStep = 0, mBar = 0, mNext = 0, mInt = 0;
  const schedStep = (i, when) => {
    const root = ROOTS[mBar & 3], bar = mInt ? mBar : -1, beat = i % 3 === 0, six = i % 6, third = mBar % 4 === 2 ? 1.26 : 1.19;
    const chorus = bar === 3 || bar === 4 || bar === 7, brk = bar === 5, kick = bar > 0 && !brk;
    // Furruco: a moaning friction-drum drone on each 6/8 pulse.
    if (!six) voice(root / 2, STEP * 5.5, TRI, 0.22, when, root * 0.53);
    // Tambora 6/8 pattern (X . X X . X) and charrasca scraping every step, accented per beat.
    if (six % 3 !== 1) voice(six % 3 ? 180 : 95, 0.09, 'sine', 0.2, when, 60);
    perc(0.03, beat ? 0.06 : 0.025, when);
    // Cuatro rasgueo: open strum on the beat, muted chas on the offbeat; minor third except on V.
    if (i % 3 !== 1) [1, third, 1.5].forEach((r, k) => voice(root * 2 * r, beat ? 0.2 : 0.05, TRI, 0.035, when + k * 0.012, 0, 0, mel));
    // Driving arpeggio: root, third, fifth on every step, an octave higher in the second half-beat pair.
    voice(root * 4 * [1, third, 1.5][i % 3] * (six > 2 ? 2 : 1), STEP * 1.1, mInt ? Q_SAWTOOTH : TRI, 0.04, when, 0, 0, mel);
    if (!mInt) return;
    // Four-on-the-floor kick, snare on the backbeats, jungle roll in the break.
    if (kick && beat) voice(170, 0.18, 'sine', 0.7, when, 40), perc(0.015, 0.2, when);
    if (kick && (i === 3 || i === 9 || (bar === 6 && i > 7))) perc(0.14, 0.2, when);
    if (brk) perc(0.04, 0.1, when), perc(0.04, 0.07, when + STEP / 2);
    // Bass jumping octaves (root on the beat, octave on the other steps) through the resonant
    // low-pass squelch, darker in verses, wide open in choruses.
    voice(beat ? root / 2 : root, STEP * 0.9, Q_SAWTOOTH, 0.1, when, 0, chorus || brk ? 3500 : 1500);
    // Rave stab with the gang response on the chorus backbeat.
    if (chorus && (i === 3 || i === 9)) voice(root * 4, STEP, Q_SAWTOOTH, 0.05, when, 0, 3500);
  };
  const music = (intensity) => {
    if (!ctx || ctx.state !== 'running') return;
    if (intensity !== mInt) mBar = 0; // restart the section cycle on every mode change
    mInt = intensity;
    const now = ctx.currentTime;
    // Re-sync if the loop stalled (tab backgrounded): never flush a backlog of notes at once.
    if (mNext < now) mNext = now + 0.1;
    // Look-ahead: schedule anything due within the next 150 ms, then let update() poll again.
    while (mNext < now + 0.15) {
      schedStep(mStep, mNext);
      if (++mStep === 12) mStep = 0, mBar = (mBar + 1) % 8;
      mNext += STEP;
    }
  };

  return {
    music,
    tick: () => tone(440, 0.04, Q_SQUARE, 0.03),
    blip: () => tone(660, 0.07, Q_SQUARE, 0.04, 990),
    lock: () => tone(880, 0.12, TRI, 0.06, 1320),
    move: () => tone(160, 0.12, TRI, 0.05, 90),
    swing: () => noise(0.08, 0.05),
    hit: () => {
      noise(0.18, 0.15);
      tone(140, 0.2, Q_SAWTOOTH, 0.06, 50);
    },
    parry: () => tone(1500, 0.15, Q_SQUARE, 0.05, 2200),
    clash: () => {
      noise(0.35, 0.2);
      tone(90, 0.4, Q_SAWTOOTH, 0.08, 40);
    },
    win: () => arp([523, 659, 784, 1047]),
    start: () => arp([392, 587, 784, 1175]),
    lose: () => arp([392, 311, 233, 175]),
  };
};

// == SCENE ==

// Touch devices get an extra strip under the play field for the in-canvas pad, so the
// buttons never overlap the board. Desktop keeps the original 800x600 frame.
// == IN-CANVAS TOUCH PAD ==
// The pad is built from Phaser objects on the HUD camera, NOT from page HTML. Portal
// builds (itch.io and friends) ship only the canvas, so a DOM pad simply does not
// exist there; anything the player must press has to be drawn by the game.
//
// Layout follows the mobile fighting-game convention: the game is played in landscape,
// and the virtual controls are translucent overlays in the bottom corners (d-pad on the
// left, actions on the right), sitting on top of the board rather than stealing a band
// from it. Portrait devices get a "rotate" card instead of a squeezed game.
//
// Coordinate note: the canvas is W design units wide and FIT scales it to the device
// width, so one design unit is (deviceWidth / 800) CSS px. On a 844x390 landscape phone
// the canvas lands at 520x390 (0.65x), so an 80-unit button is ~52 CSS px: above the
// 44px touch minimum.
const IS_TOUCH = !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
const IS_PORTRAIT = () =>
  typeof window !== 'undefined' && window.innerHeight > window.innerWidth;

// The game is turn-based and the board is already direct-touch: tapping a radial
// category picks it, tapping a reachable cell aims there, tapping a clash card picks it.
// So the pad only needs the three cabinet codes a finger cannot produce on the board:
// confirm, back and menu. J/K/L were never consumed by the rules and START duplicates
// P1_1 (see start()), so both were dead weight taking up the screen.
// The three buttons own a reserved strip along the bottom of the frame, not a floating
// corner: the radial dial reaches x 63..737 / y 96..528, so any button drawn over the
// board would fight the aim. PAD_STRIP_TOP is therefore also the touch-only ceiling for
// dialCenter, which keeps the whole dial above the buttons at every zoom level.
const PAD_ARM = 88;
const PAD_STRIP_TOP = 498;
const PAD_CY = 550;
const PAD_BTNS = [
  // Right-to-left with 10-unit gutters: OK is the anchor, BACK sits inboard, MENU hugs
  // the frame edge. 88u reads as ~51 CSS px at the 844x390 fit scale (44px minimum), and
  // every box stays inside 506..594 so nothing bleeds off the 600-unit frame.
  { c: 'P1_2', l: 'BACK', x: 536, y: PAD_CY, w: PAD_ARM, h: PAD_ARM, s: 14 },
  { c: 'P1_1', l: 'OK', x: 642, y: PAD_CY, w: 96, h: 96, s: 28 },
  { c: 'P1_3', l: 'MENU', x: 748, y: PAD_CY, w: PAD_ARM, h: PAD_ARM, s: 13 },
];

// Design-space hit test: Phaser already maps DOM touches into canvas coordinates, so
// the same numbers the renderer draws are the numbers the finger has to land on.
const touchPadHit = (px, py) => {
  if (px == null || py == null || !IS_TOUCH || IS_PORTRAIT()) return null;
  for (let i = 0; i < PAD_BTNS.length; i++) {
    const b = PAD_BTNS[i];
    if (px >= b.x - b.w / 2 && px <= b.x + b.w / 2 && py >= b.y - b.h / 2 && py <= b.y + b.h / 2) return b;
  }
  return null;
};

// Rail geometry. The in-game footer owns the bottom strip, so a touch device splits it:
// phase/hint copy takes the free width left of the buttons, the clock takes the narrow
// lane between them, and nothing is drawn on top of a button.
const railLeft = (touch) => (touch && !IS_PORTRAIT() ? PAD_BTNS[0].x - PAD_BTNS[0].w / 2 - 12 : 0);
const railW = (touch) => (touch && !IS_PORTRAIT() ? railLeft(touch) : W);

const drawTouchPad = (s) => {
  const g = s.ui.padG;
  g.clear();
  if (!s.touch || IS_PORTRAIT()) {
    s.ui.padT.forEach((t) => setT(t, ''));
    return;
  }
  // A deck plate behind the buttons only: painting the full width buried the phase rail
  // and the hint line, which live in the free lane to the left of the pad.
  const deckL = PAD_BTNS[0].x - PAD_BTNS[0].w / 2 - 12;
  g.fS(0x03080e, 0.9);
  g.fR(deckL, PAD_STRIP_TOP, W - deckL, H - PAD_STRIP_TOP);
  g.lS(2, 0x00f0ff, 0.4);
  g.lB(deckL, PAD_STRIP_TOP, W, PAD_STRIP_TOP);
  PAD_BTNS.forEach((b, i) => {
    const on = s.padDown === b.c;
    const x = b.x - b.w / 2;
    const y = b.y - b.h / 2;
    // Translucent glass so the board reads through the overlay, inverting to solid cyan
    // while held: the press has to be obvious under a thumb on a bright phone screen.
    g.fS(on ? 0x00f0ff : 0x05131c, on ? 0.82 : 0.42);
    g.fillRoundedRect(x, y, b.w, b.h, 12);
    g.lS(b.c === 'P1_1' ? 3 : 2, on ? C_gold : 0x00f0ff, on ? 1 : 0.55);
    g.strokeRoundedRect(x, y, b.w, b.h, 12);
    const t = s.ui.padT[i];
    t.setPosition(b.x, b.y);
    t.setFontSize(b.s);
    t.setAlpha(on ? 1 : 0.85);
    tint(t, on ? 0x05070a : 0x00f0ff);
    setT(t, b.l);
  });
  for (let i = PAD_BTNS.length; i < s.ui.padT.length; i++) setT(s.ui.padT[i], '');
};

// Portrait card: a mobile fighting game is played sideways, so a squeezed 4:3 board is
// worse than asking for the rotation. Drawn in-canvas so portal builds get it too.
const drawRotateCard = (s) => {
  const g = s.ui.padG;
  g.fS(0x02070c, 0.94);
  g.fR(0, 0, W, H);
  // Phone outline tipping from portrait to landscape.
  g.lS(4, 0x00f0ff, 0.9);
  g.strokeRoundedRect(W / 2 - 30, H / 2 - 92, 60, 100, 10);
  g.lS(3, C_gold, 0.9);
  g.beginPath();
  g.arc(W / 2, H / 2 - 128, 22, 0.6, 5.4, false);
  g.strokePath();
  const arrow = [
    { x: W / 2 + 16, y: H / 2 - 146 },
    { x: W / 2 + 26, y: H / 2 - 132 },
    { x: W / 2 + 8, y: H / 2 - 130 },
  ];
  g.fS(C_gold, 1);
  g.fillPoints(arrow, true);
  const labels = s.ui.padT;
  labels.forEach((t, i) => {
    t.setFontSize(i === 0 ? 26 : 14);
    t.setAlpha(1);
    tint(t, i === 0 ? C_gold : 0x00f0ff);
    t.setPosition(W / 2, H / 2 + 40 + i * 30);
  });
  setT(labels[0], 'ROTATE YOUR DEVICE');
  setT(labels[1], 'CATATUMBO PROTOCOL IS PLAYED IN LANDSCAPE');
  setT(labels[2], 'TURN THE PHONE SIDEWAYS TO CONTINUE');
  for (let i = 3; i < labels.length; i++) setT(labels[i], '');
};

// Desktop keeps the original 800x600 frame; the pad overlays the board, so no extra
// canvas height is needed on any device.
const config = {
  type: Phaser.AUTO,
  width: W,
  height: H,
  parent: 'game-root',
  backgroundColor: '#071019',
  pixelArt: true,
  antialias: false,
  roundPixels: true,
  scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
  scene: { create, update },
};

// Short aliases for hot Graphics methods: property names survive minification (~1.4KB saved).
const GP = Phaser.GameObjects.Graphics.prototype;
// Non-minified build: sR is a hand-written alias, not part of the loop above.
// It was missing here, so g.sR(...) threw "H.sR is not a function" in the mode
// select / machine select rendering pass and killed the whole update loop
// (the reported "se traba todo" freeze on /play when pressing start).
GP.sR = Phaser.GameObjects.Graphics.prototype.strokeRect;
for (const [k, v] of Object.entries({ fillStyle: 'fS', lineStyle: 'lS', lineBetween: 'lB', strokePoints: 'sP', fillPoints: 'fP', fillRect: 'fR', fillCircle: 'fC' })) GP[v] = GP[k];


// Accepts a packed 0xRRGGBB number or an already-formatted CSS string.
const hex = (n) => (typeof n === 'string' ? n : '#' + n.toString(16).padStart(6, '0'));
const MENU_TITLES = ['MOVE', 'ATTACK', 'SPECIAL'];
const MENU_COLS = [C_p1, C_cpu, C_bolt];

// Recovery exposes BURST/PASS from any category; normal play has three focused groups.
const buildMenu = (u) => {
  if (!canAct(u)) return [[A_BURST, S_WAIT], [A_BURST, S_WAIT], [A_BURST, S_WAIT]];
  return [MOVE_ACTS, COMBAT_ACTS, SPECIAL_ACTS];
};

const txt = (scene, x, y, size, color, originX = 0) => {  return scene.add
    .text(x, y, '', { fontFamily: 'Arial Black, Impact, monospace', fontSize: size + 'px', fontStyle: 'bold', color, align: 'center', stroke: '#050b12', strokeThickness: size > 15 ? 2 : 1 })
    .setOrigin(originX, 0.5)
    .setDepth(10);
};

const tint = (t, c) => t.kc !== c && t.setColor(hex((t.kc = c)));

const setT = (t, s) => {
  if (t.text !== s) t.setText(s);
};

const createUi = (scene) => {
  const BI = 'bold italic';
  return {
    names: [txt(scene, 30, 24, 14, hex(C_p1)), txt(scene, W - 30, 24, 14, hex(C_cpu), 1)],
    status: [txt(scene, 100, 58, 11, '#fff'), txt(scene, W - 100, 58, 11, '#fff', 1)],
    tags: [txt(scene, 0, 0, 10, hex(C_p1), 0.5), txt(scene, 0, 0, 10, hex(C_cpu), 0.5)],
    i: [txt(scene, W / 2, 22, 13, '#fff', 0.5), txt(scene, W / 2, 42, 10, '#c8ccd8', 0.5), txt(scene, W / 2, 56, 10, '#c8ccd8', 0.5)],
    ph: txt(scene, W / 2, H - 56, 16, '#fff', 0.5),
    hint: txt(scene, W / 2, H - 34, 11, '#9aa0b0', 0.5),
    menu: Array.from({ length: 11 }, () => txt(scene, 0, 0, 12, '#fff', 0.5)),
    title: txt(scene, W / 2, 140, 26, '#fff', 0.5).setDepth(11),
    sub: txt(scene, W / 2, 196, 13, '#fff', 0.5).setDepth(11),
    // Title screen / stage intro lettering (italic, Virtual-On style).
    big: txt(scene, W / 2, 0, 64, hex(C_gold), 0.5).setFontStyle(BI).setPadding(48, 0),
    big2: txt(scene, W / 2, 0, 36, hex(C_p1), 0.5).setFontStyle(BI).setPadding(32, 0),
    // Attract-only texts: the VS line, the event tag under the title bar and the soundtrack corner.
    vs: [txt(scene, W / 2, 54, 12, '#02140a', 0.5)],
    card: txt(scene, W / 2, 410, 15, hex(C_grid), 0.5),
    press: txt(scene, W / 2, 520, 30, hex(C_gold), 0.5).setFontStyle(BI),
    // NEXT ENEMY briefing column: code, weapons, arena, mission.
    ne: [txt(scene, 560, 150, 20, hex(C_grid), 0.5), txt(scene, 560, 470, 26, hex(C_grid), 0.5).setFontStyle(BI).setPadding(24, 0)],
    // In-game mode / machine select: two mode labels, six roster codes, six roster names.
    sel: [txt(scene, W / 2, 0, 20, '#fff', 0.5), txt(scene, W / 2, 0, 20, '#fff', 0.5)],
    roC: Array.from({ length: 6 }, () => txt(scene, 0, 0, 12, hex(C_grid), 0)),
    roN: Array.from({ length: 6 }, () => txt(scene, 0, 0, 14, '#fff', 0)),
    wait: txt(scene, W / 2, 300, 20, hex(C_gold), 0.5).setFontStyle(BI).setDepth(11),
    // Big italic turn clock, seconds plus small hundredths (Virtual-On style).
    tm: txt(scene, 690, 555, 40, hex(C_grid), 1).setFontStyle(BI).setPadding(16, 0),
    tc: txt(scene, 676, 545, 17, hex(C_grid), 0).setFontStyle(BI),
    // In-canvas touch pad: one graphics layer plus a label pool. Depth above every other
    // HUD element so the pads stay readable over the dial and the footer rail.
    padG: scene.add.graphics().setDepth(12),
    padT: Array.from({ length: 6 }, () => txt(scene, 0, 0, 14, '#00f0ff', 0.5).setDepth(13)),
  };
};

const setupCameras = (s) => {
  const main = s.cameras.main;
  s.cf = { x: WORLD_W / 2, y: ISO_OY };
  s.hc = s.cameras.add(0, 0, W, H);
  main.setBounds(0, 0, WORLD_W, WORLD_H).setDeadzone(64, 44).startFollow(s.cf, false, 0.09, 0.09);
  const fixed = Object.values(s.ui).flat().filter((o) => !s.ui.tags.includes(o));
  main.ignore([s.gUi, s.gWire, s.gWire2, ...fixed]);
  s.hc.ignore([s.gBg, s.gMap, s.gFx, s.gUnits, s.gTop, ...s.ui.tags]);
};

const updateCamera = (s, snap) => {
  const cam = s.cameras.main;
  let p, zoom;
  if (s.md === MD_ATTRACT || s.ph === S_CLASH) {
    p = toIso((s.vw[0].gx + s.vw[1].gx) / 2, (s.vw[0].gy + s.vw[1].gy) / 2);
    zoom = s.md === MD_ATTRACT ? 1.1 : 1.5;
  } else {
    // Follow the LOCAL pilot so each client sees its own mecha up front.
    const u = s.vw[meIdx()], d = dirVec(u.fc);
    p = toIso(u.gx, u.gy);
    p.x += d.x * 2;
    p.y += d.y * 2 - 32;
    zoom = 1.42;
  }
  s.cf.x = p.x;
  s.cf.y = p.y;
  cam.setZoom(snap ? zoom : cam.zoom + (zoom - cam.zoom) * 0.08);
  if (snap) cam.centerOn(p.x, p.y);
};

const screenPoint = (s, p) => {
  const c = s.cameras.main;
  return { x: (p.x - c.worldView.x) * c.zoom, y: (p.y - c.worldView.y) * c.zoom };
};

// Screen point → world point (inverse of screenPoint).
const worldPoint = (s, p) => {
  const c = s.cameras.main;
  return { x: p.x / c.zoom + c.worldView.x, y: p.y / c.zoom + c.worldView.y };
};

// World (screen-space) point → grid cell, inverse of toIso: x' = (px - OX)/TW*2 ...
const isoToCell = (wx, wy) => {
  const dx = wx - ISO_OX;
  const dy = wy - ISO_OY;
  return { x: Math.round((dx / TW) * 2 - dy / TH), y: Math.round((dx / TW) * 2 + dy / TH) };
};

function create() {
  this.c = createControls(this);
  this.gBg = this.add.graphics();
  drawBackground(this.gBg);
  this.gMap = this.add.graphics();
  drawMap(this.gMap);
  this.gFx = this.add.graphics();
  this.gUnits = this.add.graphics();
  this.gTop = this.add.graphics();
  this.gUi = this.add.graphics();
  this.gWire = this.add.graphics().setScale(3.2).setDepth(9);
  this.gWire2 = this.add.graphics().setDepth(9); // second lobby wireframe (seat 1)
  this.ui = createUi(this);
  setupCameras(this);
  this.oTi = [];
  this.oTw = [];
  this.flt = [];
  this.sfx = createAudio(this);
  this.tk = 0;
  this.as = 0;
  this.top = [];
  // Attract-menu state: 0 = title, 1 = mode select, 3 = net lobby.
  this.stg = 0;
  this.mo = 0; // 0 = 1P vs CPU, 1 = 2P online
  this.mi = 0; // machine cursor in MECHS (net lobby)
  this.mj = [-1, -1]; // lobby: machine index chosen per seat (net mode)
  this.lPx = -1; // last pointer coords seen by pointerToArcade (hover only on movement)
  this.lPy = -1;
  // Two-step board taps: the first tap arms (hover only), the second confirms one frame
  // later, after pointerToArcade() has resolved the hovered target.
  this.tapArmed = false;
  this.tapArmedAt = ''; // pointer coords of the arming tap, so a new spot re-arms
  this.tapQueued = false; // confirm edge waiting for the next frame
  this.tapQueuedAt = '';
  // In-canvas touch pad: which button the finger is currently holding (arcade code) or
  // null. Held state drives both the highlight and the held map, so a pad button behaves
  // exactly like a physical key (movement can be held, confirm is an edge).
  this.padDown = null;
  // True when the last pointer device was a finger (or the device only has a coarse
  // pointer): switches hover hit boxes to finger-sized and the on-screen copy to touch.
  this.touch = !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  this.padOn = false; // true while a gamepad is connected (set by pollGamepad / pad events)
  this.padName = ''; // last connected pad id, shown in the legend badge
  this.padSeen = 0; // timestamp of the last pad press, for the badge pulse
  this.lbOff = null; // lobby subscription cancel fn
  this.wt = ''; // net wait banner text
  this.wtS = 0;
  this.netNo = 0; // "online unavailable" notice deadline
  // Storage persists across releases and may be missing or slow: validate entries, merge with
  // anything saved meanwhile, and never let it break the scene.
  try {
    Promise.resolve(BOOT.storage.get(TOP_KEY)).then((r) => {
      const ok = r && r.found && Array.isArray(r.value) ? r.value.filter((e) => e && /^[A-Z]{3}$/.test(e.n) && Number.isFinite(e.s) && e.s >= 0) : [];
      this.top = [...this.top, ...ok].sort((a, b) => b.s - a.s).slice(0, 5);
    }).catch(() => {});
  } catch (e) {}
  // Net mode enters the VS lobby (stg=3) over a frozen attract duel; CPU keeps the loop.
  resetMatch(this, BOOT.mode === 'net' ? MD_ATTRACT : MD_ATTRACT);
  if (BOOT.mode === 'net' && BOOT.net) {
    this.stg = 3;
    this.mj = [-1, -1];
    const scene = this;
    this.lbOff = BOOT.net.whenLobby((l) => {
      scene.mj = [l['seat-0'] && l['seat-0'].mech != null ? l['seat-0'].mech : -1, l['seat-1'] && l['seat-1'].mech != null ? l['seat-1'].mech : -1];
    });
    // The lobby subscription is a 250 ms interval: without this it outlives the scene
    // (game.destroy(), Astro view swaps) and keeps writing into a dead object.
    this.events.once('shutdown', () => {
      if (scene.lbOff) scene.lbOff();
      scene.lbOff = null;
    });
  }
  // Debug hook (only with ?debug=1): force-lock a plan so e2e tests don't depend on
  // fragile menu input. Exposed on window for Playwright.
  if (BOOT.debug) {
    const scene = this;
    window.__forcePlan = (plan) => {
      if (scene.ph === S_CHOOSE || scene.ph === S_AIM) lockP1(scene, plan || WAIT_PLAN);
    };
    window.__sceneInfo = () => ({ md: scene.md, ph: scene.ph, stg: scene.stg, qu: scene.qu, rt: scene.rt, hp: scene.q.us.map((u) => u.hp), us: scene.q.us.map((u) => ({ x: u.x, y: u.y, fc: u.fc })), mp: { col: scene.mp.col, row: scene.mp.row, o: scene.mp.o },     selA: scene.sel && scene.sel.a, chg: [scene.q.us[0].ry, scene.q.us[0].or, scene.q.us[0].cs, scene.q.us[0].g], dial: dialCenter(scene), pals: [MECH_PALS[0][1], MECH_PALS[1][1]], touch: !!scene.touch, portrait: IS_PORTRAIT(), rotateCard: !!(scene.touch && IS_PORTRAIT()), tapArmed: !!scene.tapArmed, pad: !!scene.padOn, padName: scene.padName || '', padSeen: scene.padSeen || 0, intro: scene.ms != null && scene.time.now - scene.ms < INTRO_MS });
    // Reposition both mechas for deterministic grab/clash tests. Only in debug.
    window.__forceState = (units) => {
      units.forEach((u, i) => Object.assign(scene.q.us[i], u));
      scene.vw.forEach((v, i) => Object.assign(v, { gx: scene.q.us[i].x, gy: scene.q.us[i].y, fc: scene.q.us[i].fc }));
      scene.dH = scene.q.us.map((u) => u.hp);
    };
    // Answer sub-round UIs deterministically (throw direction / clash pick).
    window.__forceThrow = (dir) => { if (scene.thR) scene.thR(dir); };
    window.__forceClash = (pick) => { if (scene.clR) scene.clR(pick); };
    // Force the idle guard to fire on the next update (net auto-pass test).
    window.__forceIdle = () => { scene.id = 0; scene.wa = 1; };
    // End the current match immediately (rematch / disconnect tests).
    window.__forceEnd = () => {
      if (scene.q) {
        scene.q = { ...scene.q, v: BOOT.myIndex === 0 ? 'p1' : 'cpu' };
        scene.ph = 'over';
        scene.phS = scene.time.now;
        scene.dl = scene.time.now + 400;
      }
    };
    // Lobby helper: confirm our machine (or force both seats) for deterministic e2e.
    window.__lobby = (mine, theirs) => {
      const net = BOOT.net;
      if (net) net.confirmMech(mine);
      if (theirs !== undefined) {
        scene.mj[1 - net.seat] = theirs;
        net.tryStart();
      }
      scene.mi = mine;
    };
  }
}

function update(time, delta) {
  handleInput(this, time);
  // Net lobby: once both seats locked a machine, host fires the shared start signal
  // and each client applies the paired seats before entering the fight.
  if (this.stg === 3 && BOOT.mode === 'net' && BOOT.net) {
    const net = BOOT.net;
    if (this.mj[0] >= 0 && this.mj[1] >= 0) {
      if (!this.lbWait) {
        this.lbWait = true;
        // Capture the start baseline BEFORE bumping it: waitStart only accepts a
        // signal strictly newer than the one present when it was created.
        const started = net.waitStart(15000);
        net.tryStart();
        started.then((st) => {
          const scene = this;
          scene.lbWait = false;
          if (!st) return;
          if (scene.lbOff) scene.lbOff();
          scene.lbOff = null;
          // resetMatch() assigns both palettes from the lobby picks, so there is no
          // need to duplicate that here (and duplicating it is how the rival ended up
          // painted as the CPU roster machine).
          scene.stg = 0;
          resetMatch(scene, S_PLAY);
        });
      }
    }
  }
  updateCamera(this);
  drawWorld(this, time, delta);
  drawHud(this, time);
  // Adaptive BGM: full intensity during live combat, calmer in attract / briefing / game over.
  const combat = this.md === S_PLAY && this.ph !== 'over' && time - this.ms >= INTRO_MS;
  this.sfx.music(combat ? 1 : 0);
}

// --- Match flow ---

const clearPressed = (controls) => {
  for (const k in controls.p) controls.p[k] = false;
};

const trackDelay = (s, ms, fn, onCancel) => {
  const entry = { done: false, ev: null };
  const remove = () => {
    const i = s.oTi.indexOf(entry);
    if (i >= 0) s.oTi.splice(i, 1);
  };
  entry.run = () => {
    if (entry.done) return;
    entry.done = true;
    remove();
    fn();
  };
  entry.cancel = () => {
    if (entry.done) return;
    entry.done = true;
    entry.ev.remove(false);
    remove();
    if (onCancel) onCancel();
  };
  entry.ev = s.time.delayedCall(ms, entry.run);
  s.oTi.push(entry);
  return entry;
};

const wait = (s, ms) => {
  return new Promise((res) => trackDelay(s, ms, res, res));
};

const clearAsync = (s) => {
  [...s.oTi, ...s.oTw].forEach((e) => e.cancel());
  s.flt.forEach((t) => t.destroy());
  s.oTi = [];
  s.oTw = [];
  s.flt = [];
};

// next = continue the gauntlet: same run, next stage, P1 keeps its HP (topped up to 20% if lower).
const resetMatch = (s, mode, next) => {
  clearAsync(s);
  s.tk++;
  s.md = mode;
  // Carry the LOCAL pilot's HP into the next stage (net seat 1 must not read seat 0).
  const hp = next ? M_max(HP_MAX / 5, s.q.us[meIdx()].hp) : HP_MAX;
  if (!next) {
    s.j = 1;
    s.z = s.rt = 0;
  }
  // The rival pilots the stage's machine: full five-slot palette from the roster.
  // Online there is no stage roster - both pilots are humans whose machines were locked
  // in the lobby, so refresh both palettes from those picks instead of repainting the
  // rival as the CPU's first machine.
  if (BOOT.mode === 'net' && BOOT.net) {
    const net = BOOT.net;
    // Prefer the live lobby snapshot, but fall back to the mj snapshot the start
    // handshake required (both seats >= 0): the start signal can land a beat before
    // the guest's shared-state cache reflects the last lobby write, which used to
    // leave the rival painted with the default palette.
    const pick = (seat) => {
      const idx = lobbyMechOf(net, seat);
      if (idx >= 0) return idx;
      return s.mj && s.mj[seat] != null && s.mj[seat] >= 0 ? s.mj[seat] : -1;
    };
    const i0 = pick(0), i1 = pick(1);
    if (i0 >= 0) MECH_PALS[0] = [...MECHS[i0].p];
    if (i1 >= 0) MECH_PALS[1] = [...MECHS[i1].p];
  } else {
    // Arcade: the pilot always flies the home machine (MB-01 MARACAIBO); the rival
    // climbs the roster from the second entry, so stage 1 is not a mirror match and
    // the final stage (s.j > 5) wraps back to the home palette as the true mirror.
    MECH_PALS[0] = [...MECHS[0].p];
    MECH_PALS[1] = [...MECHS[s.j % MECHS.length].p];
  }
  s.q = newState(s.j, hp);
  s.gMap.clear();
  drawMap(s.gMap);
  s.vw = s.q.us.map((u) => ({ gx: u.x, gy: u.y, fc: u.fc, st: 0, f: 0, p: S_IDLE, r: 0 }));
  s.dH = s.q.us.map((u) => u.hp);
  s.fx = [];
  s.lp = null;
  s.clR = null;
  s.thR = null;
  s.locking = false;
  s.mp = { col: 0, row: 0, o: 0 };
  // Reset the hover memory per turn so the first touch after a reset re-resolves.
  s.lPx = -1;
  s.lPy = -1;
  // A new turn means a new target: the next tap arms the hover instead of confirming
  // whatever the finger was resting on when the previous plan locked.
  s.tapArmed = false;
  s.tapArmedAt = '';
  s.tapQueued = false;
  s.tapQueuedAt = '';
  s.padDown = null;
  s.wa = 0;
  if (mode === MD_ATTRACT) s.as = s.time.now;
  if (mode === MD_ATTRACT) s.stg = 0;
  s.ms = s.time.now;
  beginTurn(s);
  if (mode === S_PLAY) {
    s.dl += INTRO_MS;
    s.cRdy += INTRO_MS;
    if (!s.tl) s.id += INTRO_MS;
  }
  updateCamera(s, true);
};

const turnMs = (s) => (s.rt > 4 ? TURN_MS : 0);

const idleGuard = (s, time) => {
  const active = s.c.n !== s.ln;
  s.ln = s.c.n;
  if (active) {
    s.id = time + 45000;
    if (s.wa) {
      s.wa = 0;
      clearPressed(s.c);
      return true;
    }
  }
  if (time <= s.id) return false;
  // Online, resetting the scene here would desync the room: only THIS client would
  // drop to attract while the rival keeps playing, and the host would then wait forever
  // for a plan from a client that already left the match. Instead, auto-pass: submit a
  // wait plan so the turn resolves and the present player keeps playing. The 45 s
  // warning still shows, so an idle player sees what is happening.
  if (BOOT.mode === 'net') {
    if (s.wa) {
      s.wa = 0;
      s.id = time + 45000;
      if (s.ph === S_CHOOSE || s.ph === S_AIM) lockP1(s, WAIT_PLAN);
      return true;
    }
    s.wa = 1;
    s.id = time + 10000;
    return true;
  }
  if (s.wa) resetMatch(s, MD_ATTRACT);
  else {
    s.wa = 1;
    s.id = time + 10000;
  }
  return true;
};

const beginTurn = (s) => {
  clearPressed(s.c);
  const now = s.time.now;
  s.phS = now;
  s.bn = '';
  s.wa = s.tl = 0;
  s.fx = s.fx.filter((f) => f.kd !== 'guard');
  if (s.q.v) {
    s.ph = 'over';
    s.dl = now + (s.md === S_PLAY ? OVER_IDLE_MS : ATTRACT_OVER_MS);
    const [a, b] = s.q.us;
    const won = s.q.v === 'p1';
    if (s.md === S_PLAY) {
      const pts = (b.mx - b.hp) * 10 + (won ? 1000 * s.j + a.hp * 10 + (s.j > 5 ? 5000 : 0) : 0);
      s.z += pts;
    }
    if (won) s.sfx.win();
    else s.sfx.lose();
    return;
  }
  const play = s.md === S_PLAY;
  s.tl = play ? turnMs(s) : TURN_MS;
  // In CPU mode the rival's plan is computed up-front (as before). In net mode it
  // arrives over the wire, so we leave it null and lockTurn() awaits it — except for
  // the attract demo, which is always a local CPU duel even inside a net session.
  s.cp = BOOT.mode === 'net' && s.md !== MD_ATTRACT ? null : cpuPlan(s.q, 1);
  s.cRdy = now + (play ? 700 + M_random() * 1800 : ATTRACT_TURN_MS);
  s.pp = play ? null : cpuPlan(s.q, 0);
  s.ph = s.pp ? Q_LOCKED : S_CHOOSE;
  s.dl = s.tl ? now + s.tl + 0 : Infinity;
  if (play && !s.tl) s.id = now + 45000;
  const menu = buildMenu(me(s));
  s.mp.col = M_max(0, M_min(2, s.mp.col));
  s.mp.row = M_max(0, M_min(menu[s.mp.col].length - 1, s.mp.row));
  s.mp.o = !canAct(me(s));
  s.sel = { a: menu[s.mp.col][s.mp.row], d: me(s).fc, cur: null };
};

const lockP1 = (s, plan) => {
  s.pp = plan;
  s.ph = Q_LOCKED;
  s.sfx.lock();
};

// Start aiming the highlighted action.
const startAim = (s) => {
  const u = me(s);
  const a = ACTIONS[s.sel.a];
  if (!a || (!canAct(u) && a.t !== Q_NONE) || !canUse(u, s.sel.a)) return s.sfx.tick();
  // BURST / PASS have no aim step — lock immediately.
  if (a.t === Q_NONE) return lockP1(s, { a: s.sel.a });
  s.sel.d = u.fc;
  s.sel.cur = null;
  if (a.t === Q_TILE) {
    const mi = meIdx();
    s.sel.v = s.sel.a === S_TELE ? tpReach(s.q, mi) : s.sel.a === Q_RAYO ? tpReach(s.q, mi, 1) : reach(s.q, mi, a.r);
    const f = foe(s);
    let best = null;
    for (const wp of s.sel.v.values()) {
      const t = wp[wp.length - 1];
      if (!best || dist(t, f) < dist(best, f)) best = t;
    }
    if (!best) return s.sfx.tick();
    s.sel.cur = { x: best.x, y: best.y };
  }
  s.ph = S_AIM;
  s.sfx.blip();
};

// The plan the current selection describes (also drives the ghost preview).
const selPlan = (s) => {
  const a = ACTIONS[s.sel.a];
  if (a.t === Q_TILE) {
    const wp = s.sel.cur && s.sel.v.get(s.sel.cur.x + ',' + s.sel.cur.y);
    return wp ? { a: s.sel.a, wp } : null;
  }
  return { a: s.sel.a, d: s.sel.d };
};

// ---- Touch pointer support ----
// Touch is the only pointer device that drives the hover layer: the desktop mouse
// no longer hijacks menus (keyboard and gamepad own the stick codes instead).
// Hover resolution per phase:
//
//   attract menus (mode/machine select)  → nearest row plate under the finger
//   S_CHOOSE (radial menu)               → hovered category/option highlights+selects
//   S_AIM (strike/teleport/rayo)         → hovered reachable cell becomes sel.cur
//   S_AIM directional                    → direction from mecha toward the finger
//   clash cards / throw                  → click-through (confirm is enough)
//
// Hit boxes are finger-sized everywhere: plates get a generous radius, cells the
// full tile. Only hover→direction is synthesized here; taps are wired in createControls.
// Radial menu centre in screen space, shared by the renderer, the touch layer and tests.
const dialCenter = (s) => {
  const u = s.vw[meIdx()];
  const p = screenPoint(s, toIso(u.gx, u.gy));
  // Touch reserves the bottom strip for the pad, and the dial is 128 units tall from its
  // centre, so the ceiling drops on touch to keep every plate above the buttons.
  const top = s.touch && !IS_PORTRAIT() ? PAD_STRIP_TOP - 256 : 400;
  return { x: M_max(195, M_min(W - 195, p.x)), y: M_max(206, M_min(top, p.y - 30)) };
};

const pointerToArcade = (s) => {
  const ptr = s.input.activePointer;
  // Only touch pointers drive the hover layer: on desktop the cursor no longer
  // hijacks the menu (keyboard and gamepad own the stick codes instead).
  if (!ptr || !ptr.wasTouch) return;
  // A finger on the in-canvas pad is a button press, not a board hover: let the pad own
  // that region of the screen so tapping OK never also moves the aim cursor.
  if (touchPadHit(ptr.x, ptr.y)) return;
  const px = ptr.x;
  const py = ptr.y;
  if (px == null || py == null) return;
  // The finger only wins when it actually moves: pointerToArcade runs every frame, so
  // a resting pointer used to overwrite the keyboard cursor (and the aim) each frame,
  // making keys unusable. Now the last device the player touched takes over.
  if (px === s.lPx && py === s.lPy) return;
  s.lPx = px;
  s.lPy = py;

  // --- Attract menus: mode rows (stg 1) ---
  if (s.md === MD_ATTRACT && s.stg === 1) {
    // Row layout mirrors the draw pass: one row when online is disabled.
    const modes = BOOT.netEnabled ? [0, 1] : [0];
    // Nearest row plate inside a forgiving radius (a tap on the footer card stays
    // outside it, so it never silently starts the online mode).
    let best = -1;
    let bd = 1e9;
    modes.forEach((k, row) => {
      const d = (px - 400) * (px - 400) + (py - (296 + row * 66 + 26)) * (py - (296 + row * 66 + 26));
      if (d < bd) bd = d, best = k;
    });
    if (best >= 0 && px >= 160 && px <= 640 && bd < 48 * 48 && s.mo !== best) {
      s.mo = best;
      s.sfx.tick();
    }
    return;
  }

  // --- Net lobby (stg 3): hover halves of MY panel cycle the machine cursor ---
  if (s.md === MD_ATTRACT && s.stg === 3 && BOOT.mode === 'net' && BOOT.net && s.mj[BOOT.net.seat] < 0) {
    const net = BOOT.net;
    const cx = net.seat ? 590 : 210;
    const inPanel = px >= cx - 150 && px <= cx + 150 && py >= 160 && py <= 370;
    if (inPanel) {
      const dir = px < cx ? -1 : 1;
      const n = MECHS.length;
      const next = (s.mi + dir + n) % n;
      if (s.mi !== next) {
        s.mi = next;
        s.sfx.tick();
      }
    }
    return;
  }

  // --- Sub-rounds: clash cards (hover a card) and grab-throw (quadrant) ---
  if (s.md === S_PLAY && s.ph === S_CLASH) {
    const n = me(s).b ? 4 : 3;
    const opts = CLASH_NAMES.slice(0, n);
    const p = screenPoint(s, toIso((s.vw[0].gx + s.vw[1].gx) / 2, (s.vw[0].gy + s.vw[1].gy) / 2));
    const cx = M_max(120, M_min(W - 120, p.x));
    const cy = M_max(150, M_min(H - 170, p.y - 26));
    const side = cx < 530 ? 1 : -1;
    const cardX = side > 0 ? M_min(W - 174, cx + 88) : M_max(14, cx - 262);
    const cardY = M_max(100, M_min(H - 170 - opts.length * 43, cy - 83));
    // Finger: nearest card inside a forgiving radius (cards are 43 px apart).
    let best = -1;
    let bd = 1e9;
    opts.forEach((_, k) => {
      const d = (px - (cardX + 76)) * (px - (cardX + 76)) + (py - (cardY + k * 43 + 18)) * (py - (cardY + k * 43 + 18));
      if (d < bd) bd = d, best = k;
    });
    if (best >= 0 && bd < 110 * 110 && s.ci !== best) {
      s.ci = best;
      s.sfx.tick();
    }
    return;
  }
  if (s.md === S_PLAY && s.ph === Q_THROW) {
    // The thrower is the LOCAL pilot, so the quadrant must be measured from our own
    // mecha: online the guest is seat 1 and vw[0] is the rival's position.
    const m = s.vw[meIdx()];
    const p = screenPoint(s, toIso(m.gx, m.gy));
    const ddx = px - p.x;
    const ddy = py - p.y;
    const dir = ddy < 0 ? (ddx < 0 ? 'N' : 'E') : ddx < 0 ? 'W' : 'S';
    if (s.thD !== dir) {
      s.thD = dir;
      s.sfx.tick();
    }
    return;
  }

  // --- In-fight radial menu (S_CHOOSE) ---
  if (s.md === S_PLAY && s.ph === S_CHOOSE) {
    const u = me(s);
    const dc = dialCenter(s);
    const cx = dc.x;
    const cy = dc.y;
    const dx = px - cx;
    const dy = py - cy;
    if (!s.mp.o) {
      // Categories: three plates; hovering one opens its column (single-level shortcut).
      const cats = [[-78, -128], [78, -128], [0, 128]];
      // Nearest plate inside a generous radius (the thin boxes are too small for a finger).
      let best = -1;
      let bd = 1e9;
      for (let k = 0; k < 3; k++) {
        const d = (px - cx - cats[k][0]) * (px - cx - cats[k][0]) + (py - cy - cats[k][1]) * (py - cy - cats[k][1]);
        if (d < bd) bd = d, best = k;
      }
      if (best >= 0 && bd < 100 * 100 && s.mp.col !== best) {
        s.mp.col = best;
        s.mp.row = M_min(s.mp.row, buildMenu(u)[best].length - 1);
        s.sfx.tick();
      }
      return;
    }
    // Options along the active side: hover moves the row cursor.
    const col = buildMenu(u)[s.mp.col];
    const side = s.mp.col === 0 ? -1 : 1;
    const stepA = M_min(0.42, 2.5 / col.length);
    const optAt = (ri) => {
      const a = 0.25 + (ri - (col.length - 1) / 2) * stepA;
      return [cx + side * M_cos(a) * 132, cy + M_sin(a) * 110];
    };
    // Nearest option plate (the dial centre stays outside the radius, so a tap
    // on the centre keeps the current row instead of snapping to a random option).
    let best = -1;
    let bd = 1e9;
    col.forEach((_, ri) => {
      const [ox, oy] = optAt(ri);
      const d = (px - ox) * (px - ox) + (py - oy) * (py - oy);
      if (d < bd) bd = d, best = ri;
    });
    if (best >= 0 && bd < 90 * 90 && s.mp.row !== best) {
      s.mp.row = best;
      s.sfx.tick();
    }
    return;
  }

  // --- Aiming: hover a reachable cell (tile actions: move/dodge/teleport/rayo) ---
  if (s.md === S_PLAY && s.ph === S_AIM) {
    const act = ACTIONS[s.sel.a];
    const w = worldPoint(s, { x: px, y: py });
    const cell = isoToCell(w.x, w.y);
    const key = cell.x + ',' + cell.y;
    if (act.t === Q_TILE) {
      if (!s.sel.v) return;
      if (s.sel.v.has(key)) {
        const cur = s.sel.cur;
        if (!cur || cur.x !== cell.x || cur.y !== cell.y) {
          s.sel.cur = cell;
          s.sfx.tick();
        }
      }
      return;
    }
    // Directional actions: the cursor quadrant picks the facing. Screen layout:
    // N = up-left, E = up-right, S = down-right, W = down-left.
    if (act.t === S_DIR) {
      const u = me(s);
      const p = screenPoint(s, toIso(u.gx, u.gy));
      const ddx = px - p.x;
      const ddy = py - p.y;
      const dir = ddy < 0 ? (ddx < 0 ? 'N' : 'E') : ddx < 0 ? 'W' : 'S';
      if (s.sel.d !== dir) {
        s.sel.d = dir;
        s.sfx.tick();
      }
    }
  }
};

const handleInput = (s, time) => {
  const c = s.c;
  if (s.__pollGamepad) s.__pollGamepad();
  pointerToArcade(s);
  // Touch confirm arrives one frame late, AFTER the hover above resolved the target the
  // finger touched. Releasing it here (and consuming it below, in the phase handlers)
  // keeps the tap on the same edge-triggered path the keyboard and pad use.
  if (s.tapQueued) {
    s.tapQueued = false;
    s.c.p.P1_1 = true;
    s.c.n++;
  }
  const start = () => consumePressed(c, 'START1') || consumePressed(c, 'P1_1');

  if (s.md === MD_ATTRACT) {
    const L = consumePressed(c, 'P1_L') || consumePressed(c, 'P1_U');
    const R = consumePressed(c, 'P1_R') || consumePressed(c, 'P1_D');
    const ok = start();
    const back = consumePressed(c, 'P1_2');
    // Mode select: the demo duel stays frozen behind the panel until a mode is locked in.
    if (s.stg === 1) {
      // With online disabled there is a single row, so L/R must not toggle to it.
      if ((L || R) && BOOT.netEnabled) s.mo ^= 1;
      if (L || R) s.sfx.start();
      if (back) {
        s.stg = 0;
        s.sfx.start();
      } else if (ok) {
        s.sfx.start();
        if (s.mo === 1 && BOOT.netEnabled) {
          // Online needs a Phaser reboot: the net session owns the boot options.
          if (BOOT.onMode) return BOOT.onMode('net');
          s.netNo = s.time.now + 2400;
          return clearPressed(c);
        }
        // Arcade has no machine select: the roster entries are palette recolours of one
        // chassis, so there is nothing to choose. The pilot flies the home machine.
        s.stg = 0;
        resetMatch(s, S_PLAY);
      }
      return clearPressed(c);
    }
    // Net lobby: pick machine, confirm locks it in for our seat; start is automatic.
    if (s.stg === 3) {
      const net = BOOT.net;
      if (!net) {
        s.stg = 0;
        return clearPressed(c);
      }
      const confirmed = s.mj[net.seat] >= 0;
      const n = MECHS.length;
      // O (P1_3) opens the DOM name editor; the page wires BOOT.onNameEdit.
      if (consumePressed(c, 'P1_3') && BOOT.onNameEdit) {
        BOOT.onNameEdit();
        return clearPressed(c);
      }
      if (!confirmed) {
        if (R) s.mi = (s.mi + 1) % n;
        if (L) s.mi = (s.mi + n - 1) % n;
        if (L || R) s.sfx.start();
        if (back) {
          if (BOOT.onMode) return BOOT.onMode('cpu');
          s.stg = 0;
          return clearPressed(c);
        }
        if (ok) {
          net.confirmMech(s.mi);
          s.sfx.start();
        }
      } else if (ok && s.mj[0] >= 0 && s.mj[1] >= 0 && s.mj[0] !== s.mj[1]) {
        // Both locked but the host hasn't fired the start signal yet: nudge it.
        net.tryStart();
      }
      return clearPressed(c);
    }
    if (ok) {
      s.stg = 1;
      return s.sfx.start();
    }
    if (s.ph === Q_LOCKED && time > s.cRdy) lockTurn(s);
    if (s.ph === 'over' && time > s.dl) resetMatch(s, MD_ATTRACT);
    return;
  }
  if (time - s.ms < INTRO_MS) return clearPressed(c);
  if (s.ph === 'over') {
    if (time < s.phS + ATTRACT_OVER_MS) return clearPressed(c);
    if (!start() && time < s.dl) return;
    // Online is a single duel, not a gauntlet: whoever wins, the match is over.
    if (BOOT.mode === 'net') return endRun(s);
    // CPU gauntlet: only a win advances; a loss ends the run.
    if (s.q.v !== 'p1' || s.j > 5) return endRun(s);
    s.j++;
    return resetMatch(s, S_PLAY, true);
  }
  if (s.ph === 'name') {
    const k = s.ini;
    if (consumePressed(c, 'P1_U')) k[s.ip] = (k[s.ip] + 1) % 26;
    if (consumePressed(c, 'P1_D')) k[s.ip] = (k[s.ip] + 25) % 26;
    if ((consumePressed(c, 'P1_1') && ++s.ip > 2) || time > s.dl) saveScore(s);
    return;
  }
  // Quit prompt (fight only): O arms it, U confirms back to the title, anything else cancels.
  // Online it marks our lobby slot as left (so the rival's turn loop ends immediately
  // instead of waiting out a 60 s timeout) and asks the page to drop the net session.
  if (s.qu && s.ph !== S_CLASH && s.ph !== Q_THROW) {
    if (start()) {
      s.qu = 0;
      if (BOOT.net && BOOT.net.leaveLobby) {
        try {
          BOOT.net.leaveLobby();
        } catch (e) {}
      }
      if (BOOT.mode === 'net' && BOOT.onQuit) {
        BOOT.onQuit();
        return;
      }
      return resetMatch(s, MD_ATTRACT);
    }
    if (consumePressed(c, 'P1_2') || consumePressed(c, 'P1_3') || time > s.quDl) {
      s.qu = 0;
      s.sfx.tick();
    }
    return clearPressed(c);
  }
  // Arm the quit prompt BEFORE the per-phase handlers: those return early (S_CHOOSE,
  // S_CLASH, Q_THROW all end with a bare `return`), so an arm placed after them was
  // unreachable for the whole decision window - the quit prompt could never be opened
  // during normal play, only during the brief locked/resolve beat. O (P1_3) is not used
  // by any phase handler, so consuming it here steals nothing.
  if (consumePressed(c, 'P1_3') && s.md === S_PLAY && s.ph !== 'over' && s.ph !== S_CLASH && s.ph !== Q_THROW) {
    s.qu = 1;
    s.quDl = time + 5000;
    s.sfx.blip();
    return clearPressed(c);
  }
  // Clash: the stick moves through the cards like the menu; U (or the clock) commits.
  if (s.ph === S_CLASH) {
    const n = me(s).b ? 4 : 3;
    if (consumePressed(c, 'P1_U')) s.ci = (s.ci + n - 1) % n;
    if (consumePressed(c, 'P1_D')) s.ci = (s.ci + 1) % n;
    if (consumePressed(c, 'P1_1') || time > s.dl) {
      s.sfx.blip();
      s.clR(CLASH_PICKS[s.ci]);
    }
    return;
  }
  if (s.ph === Q_THROW) {
    for (const [stick, dir] of Object.entries(STICK_TO_DIR)) {
      if (consumePressed(c, 'P1_' + stick)) {
        s.thD = dir;
        s.sfx.tick();
      }
    }
    if (consumePressed(c, 'P1_1') || time > s.dl) s.thR(s.thD);
    return;
  }
  if (s.ph === Q_LOCKED) {
    if (!s.locking && time > s.cRdy + 300) lockTurn(s);
    return;
  }
  if (s.ph !== S_CHOOSE && s.ph !== S_AIM) return;
  if (!s.tl && idleGuard(s, time)) return;

  const canBurst = me(s).st === ST_KNOCKBACK && canUse(me(s), A_BURST);
  if (!canAct(me(s)) && !canBurst) {
    if (time > s.phS + STUN_SHOW_MS) lockP1(s, WAIT_PLAN);
    return;
  }
  if (time > s.dl) return lockP1(s, WAIT_PLAN);

  const sel = s.sel;
  if (s.ph === S_CHOOSE) {
    const u = me(s);
    const m = s.mp;
    const fullMenu = buildMenu(u);
    const col = fullMenu[m.col];
    if (!m.o) {
      if (consumePressed(c, 'P1_L') || consumePressed(c, 'P1_U')) m.col = (m.col + 2) % 3;
      else if (consumePressed(c, 'P1_R') || consumePressed(c, 'P1_D')) m.col = (m.col + 1) % 3;
      else if (consumePressed(c, 'P1_1')) m.o = 1;
      else return;
    } else {
      if (consumePressed(c, 'P1_2')) { m.o = 0; s.sfx.tick(); return; }
      if (consumePressed(c, 'P1_U')) m.row = (m.row + col.length - 1) % col.length;
      else if (consumePressed(c, 'P1_D')) m.row = (m.row + 1) % col.length;
      else if (consumePressed(c, 'P1_1')) return startAim(s);
      else return;
    }
    m.row = M_min(m.row, fullMenu[m.col].length - 1);
    sel.a = fullMenu[m.col][m.row];
    s.sfx.tick();
    return;
  }

  // Aiming.
  if (consumePressed(c, 'P1_2')) {
    s.ph = S_CHOOSE;
    s.sfx.tick();
    return;
  }
  for (const [stick, dir] of Object.entries(STICK_TO_DIR)) {
    if (!consumePressed(c, 'P1_' + stick)) continue;
    s.sfx.tick();
    if (ACTIONS[sel.a].t === S_DIR) {
      sel.d = dir;
    } else {
      const n = step(sel.cur, dir);
      const u = me(s);
      if (sel.v.has(n.x + ',' + n.y) || same(n, u)) sel.cur = n;
    }
  }
  if (consumePressed(c, 'P1_1')) {
    const plan = selPlan(s);
    if (plan) lockP1(s, plan);
    else s.sfx.tick();
  }
};

// Run over: enter initials if the score makes the top 5, otherwise back to attract.
// Online there is no gauntlet leaderboard - a duel is one match - so it returns to the
// lobby instead of asking a two-player room for arcade initials.
const endRun = (s) => {
  if (BOOT.mode === 'net') return backToLobby(s);
  if (s.z > 0 && (s.top.length < 5 || s.z > s.top[4].s)) {
    s.ph = 'name';
    s.ini = [0, 0, 0];
    s.ip = 0;
    s.dl = s.time.now + OVER_IDLE_MS; // an abandoned cabinet still saves and returns to attract
    clearPressed(s.c);
  } else resetMatch(s, MD_ATTRACT);
};

// Online: return to the machine-select lobby with both picks cleared, so the same room
// can play a rematch without a page reload. The lobby subscription is re-armed because
// the one created in create() is cancelled when the match starts.
const backToLobby = (s) => {
  const net = BOOT.net;
  resetMatch(s, MD_ATTRACT);
  if (!net) return;
  s.stg = 3;
  s.mj = [-1, -1];
  s.mi = 0;
  s.lbWait = false;
  if (s.lbOff) s.lbOff();
  s.lbOff = net.whenLobby((l) => {
    s.mj = [
      l['seat-0'] && l['seat-0'].mech != null ? l['seat-0'].mech : -1,
      l['seat-1'] && l['seat-1'].mech != null ? l['seat-1'].mech : -1,
    ];
  });
  // Clear our own pick so the lobby shows the roster again rather than a stale lock.
  net.confirmMech(-1);
  clearPressed(s.c);
};

const initials = (k) => k.map((n) => String.fromCharCode(65 + n)).join('');

const saveScore = (s) => {
  s.top = [...s.top, { n: initials(s.ini), s: s.z }].sort((a, b) => b.s - a.s).slice(0, 5);
  resetMatch(s, MD_ATTRACT);
  try {
    Promise.resolve(BOOT.storage.set(TOP_KEY, s.top)).catch(() => {});
  } catch (e) {}
};

// Pure turn resolution: given the state and both plans, produce the ordered list of
// animation segments plus the final state. Sub-rounds (throw direction, clash picks)
// are supplied by async `hooks` so the HOST can source them over the network while the
// CPU build resolves them locally. This function NEVER touches the scene — it is safe
// to run on the host and broadcast the result.
//
// Returns { state, segments } where segments = [{ events, state }] in play order.
// The final state is segments[last].state (or the input state if nothing happened).
const resolveFullTurn = async (q, plans, hooks) => {
  const segments = [];
  let thrown = -1;
  let state = q;

  const r = resolveTurn(state, plans);
  state = r.q;
  if (r.j >= 0) thrown = r.j;
  segments.push({ events: r.events, state });

  if (r.grab !== null && r.grab !== undefined && !state.v) {
    const dir = await hooks.throwDir(r.grab);
    const t = resolveThrow(state, r.grab, dir);
    thrown = 1 - r.grab;
    state = t.q;
    segments.push({ events: t.events, state });
  }

  if (r.clash) {
    const picks = await hooks.clashPicks();
    const c = resolveClash(state, picks);
    state = c.q;
    segments.push({ events: c.events, state, clashPicks: picks });
  }

  // Zone events: check both final tiles, then adjudicate without advancing twice.
  if (!state.v) {
    const zEvents = [];
    [0, 1].forEach((i) => i !== thrown && resolveZone(state, i, zEvents));
    checkOutcome(state);
    if (zEvents.length) segments.push({ events: zEvents, state });
  }

  return { state, segments };
};

// A rejected turn (net timeout, dropped RPC, bad hook) must never strand the scene in
// Q_RESOLVE: handleInput() fires this without awaiting, so an unhandled rejection used
// to freeze the match forever. Recover by dropping back to a lockable phase.
const recoverTurn = (s, token, err) => {
  if (token !== s.tk) return;
  if (BOOT.debug) console.error('[turn] resolution failed', err);
  s.locking = false;
  s.wt = '';
  s.thR = null;
  s.clR = null;
  // A rival who left cannot resolve another turn: retrying would strand the survivor in
  // an endless choose -> wait -> recover loop. End the match instead, awarding it to
  // whoever is still here ('p1' is seat 0, 'cpu' is seat 1).
  if (BOOT.mode === 'net' && BOOT.net && /rival left/.test(String(err && err.message))) {
    s.q = { ...s.q, v: meIdx() === 0 ? 'p1' : 'cpu' };
    s.ph = 'over';
    s.phS = s.time.now;
    s.dl = s.time.now + OVER_IDLE_MS;
    return;
  }
  s.ph = S_CHOOSE;
  s.cRdy = s.time.now;
  s.dl = s.tl ? s.time.now + s.tl : Infinity;
  s.id = s.time.now + 45000;
};

const lockTurn = async (s) => {
  const token = s.tk;
  s.locking = true;
  s.ph = Q_RESOLVE;

  // Net mode: host-authoritative. The host resolves the whole turn (incl. RNG and
  // sub-rounds) and broadcasts the segments; the guest just replays them.
  // EXCEPTION: the attract demo behind the lobby panel is a local-only duel — running
  // it through the net protocol would have both clients resolving a throwaway match
  // and stealing seqs from the real fight.
  if (BOOT.mode === 'net' && BOOT.net && s.md !== MD_ATTRACT) {
    try {
      await lockTurnNet(s, token);
    } catch (err) {
      recoverTurn(s, token, err);
    } finally {
      s.locking = false;
    }
    return;
  }

  // CPU mode: resolve locally. The rival's plan is s.cp (computed in beginTurn).
  try {
    const { state, segments } = await resolveFullTurn(s.q, [s.pp, s.cp], {
      throwDir: (who) => askThrowLocal(s, who),
      clashPicks: () => askClashLocal(s),
    });
    if (token !== s.tk) return;
    await playSegments(s, segments, token);
    if (token !== s.tk) return;
    s.q = state;
    await finishTurnView(s);
  } catch (err) {
    recoverTurn(s, token, err);
  } finally {
    s.locking = false;
  }
};

// Net turn: publish our plan. Host resolves + broadcasts; guest waits + replays.
const lockTurnNet = async (s, token) => {
  const net = BOOT.net;
  const dbg = BOOT.debug ? (...a) => console.log('[net]', ...a) : () => {};
  net.setSeq(s.rt);
  dbg('turn', s.rt, 'seat', net.seat, 'host', net.isHost, 'plan', JSON.stringify(s.pp));
  // Host: how to run a turn. The host resolves its OWN sub-rounds with local UI
  // (askThrowLocal / askClashPick) and sources the guest's (seat 1) via net hooks.
  net.bindTurn({
    run: (plans, hooks) => resolveFullTurn(s.q, plans, {
      throwDir: (who) => (who === 0 ? askThrowLocal(s, 0) : hooks.guestThrowDir()),
      clashPicks: async () => {
        const hostPick = await askClashPick(s);
        const guestPick = await hooks.guestClashPick();
        return [hostPick, guestPick];
      },
    }),
  });
  // Guest: answer the host's mid-resolution sub-round requests with local UI.
  net.onThrowRequest = () => askThrowLocal(s, meIdx());
  net.onClashRequest = () => askClashPick(s);

  // Publish our plan.
  await net.submit(s.pp);
  dbg('plan submitted');
  if (token !== s.tk) return;

  let segments;
  try {
    if (net.isHost) {
      // Host: we have (or will get) the guest's plan via RPC; run the turn ourselves.
      s.wt = 'WAITING FOR RIVAL';
      s.wtS = s.time.now;
      const result = await net.runHostTurn();
      segments = result.segments;
      dbg('host resolved', segments.length, 'segments');
    } else {
      // Guest: wait for the host's broadcast.
      s.wt = 'WAITING FOR HOST';
      s.wtS = s.time.now;
      segments = await net.awaitResult();
      dbg('guest got', segments.length, 'segments');
    }
    if (token !== s.tk) return;
    s.wt = '';
    await playSegments(s, segments, token);
    if (token !== s.tk) return;
    s.q = segments.length ? segments[segments.length - 1].state : s.q;
    dbg('turn applied, hp', s.q.us.map((u) => u.hp).join('/'));
    await finishTurnView(s);
  } finally {
    s.wt = '';
  }
};

// Replays the host's resolved segments in order, applying each segment's state.
const playSegments = async (s, segments, token) => {
  for (const seg of segments) {
    if (seg.clashPicks) {
      s.lp = seg.clashPicks[0];
      s.bn = seg.clashPicks.map((p) => CLASH_NAMES[CLASH_PICKS.indexOf(p)]).join('  VS  ');
    }
    if (!(await playEvents(s, seg.events, token))) return;
    s.q = seg.state;
  }
};

// Shared post-turn bookkeeping for CPU and net modes.
const finishTurnView = async (s) => {
  s.dH = s.q.us.map((u) => u.hp);
  s.vw.forEach((v, i) => {
    const u = s.q.us[i];
    Object.assign(v, { gx: u.x, gy: u.y, fc: u.fc, st: u.st });
  });
  await wait(s, 450);
  if (s.md === S_PLAY) s.rt++;
  beginTurn(s);
};

// Local sub-round pickers (used by CPU mode and by the host/guest for their own seat).
// `who` is the seat that must choose the throw direction.
const askThrowLocal = (s, who) => {
  if (who !== meIdx()) {
    // Not our seat: CPU or the remote peer (net handles remote via RPC hooks).
    if (BOOT.ai) return BOOT.ai.throwDir(s.q, who);
    return wait(s, 400).then(() => cpuThrowDir(s.q, who));
  }
  s.thD = me(s).fc;
  s.ph = Q_THROW;
  s.dl = s.time.now + CLASH_MS;
  clearPressed(s.c);
  return new Promise((res) => {
    s.thR = (dir) => {
      s.ph = Q_RESOLVE;
      res(dir);
    };
  });
};

// Local clash picker: shows the UI and returns ONLY the local human's pick (a string).
// The caller combines it with the rival's pick (CPU in cpu mode, RPC in net mode).
const askClashPick = (s) => {
  s.ph = S_CLASH;
  s.ci = 0;
  s.phS = s.time.now;
  s.dl = s.time.now + CLASH_MS;
  clearPressed(s.c);
  return new Promise((res) => {
    s.clR = (pick) => {
      s.clR = null;
      s.ph = Q_RESOLVE;
      res(pick);
    };
  });
};

// CPU-mode clash: local pick + CPU pick as a pair.
const askClashLocal = async (s) => {
  const pick = await askClashPick(s);
  const foe = BOOT.ai ? await BOOT.ai.clashPick(s.lp, s.q.us[1].b) : cpuClashPick(s.lp, s.q.us[1].b);
  return [pick, foe];
};

const tweenTo = (s, o, x, y, ms) => {
  return new Promise((res) => {
    const entry = { done: false, tw: null };
    const finish = () => {
      if (entry.done) return;
      entry.done = true;
      const i = s.oTw.indexOf(entry);
      if (i >= 0) s.oTw.splice(i, 1);
      res();
    };
    entry.cancel = () => {
      entry.tw.stop();
      finish();
    };
    const k = o.k ? '' : 'g';
    entry.tw = s.tweens.add({ targets: o, [k + 'x']: x, [k + 'y']: y, duration: ms, ease: 'Sine.easeInOut', onComplete: finish });
    s.oTw.push(entry);
  });
};

const addFx = (s, fx) => {
  fx.u = s.time.now + fx.dur;
  s.fx.push(fx);
};

// Iso shockwave ring at a unit (r = start radius; it eases out to twice that while fading).
const ring = (s, o, color, r, dur) => {
  const p = toIso(o.gx, o.gy);
  addFx(s, { kd: 'ring', x: p.x, y: p.y - 26, color, r, dur });
};

const floatText = (s, o, str, color, size = 15, life = 1000) => {
  const p = toIso(o.gx, o.gy);
  const t = s.add
    .text(p.x, p.y - 62, str, {
      fontFamily: 'monospace',
      fontSize: size + 'px',
      fontStyle: 'bold',
      color: hex(color),
      stroke: '#000000',
      strokeThickness: 4,
    })
    .setOrigin(0.5)
    .setDepth(12);
  s.hc.ignore(t);
  s.flt.push(t);
  const entry = { done: false, tw: null };
  const finish = () => {
    if (entry.done) return;
    entry.done = true;
    let i = s.oTw.indexOf(entry);
    if (i >= 0) s.oTw.splice(i, 1);
    i = s.flt.indexOf(t);
    if (i >= 0) s.flt.splice(i, 1);
    t.destroy();
  };
  entry.cancel = () => {
    entry.tw.stop();
    finish();
  };
  entry.tw = s.tweens.add({ targets: t, y: t.y - 26, alpha: 0, delay: life * 0.4, duration: life * 0.6, onComplete: finish });
  s.oTw.push(entry);
};

// Seat label for the turn banner: online both seats are humans, so use P1/P2.
const actLabel = (i) => (BOOT.mode === 'net' ? (i ? 'P2 ' : 'P1 ') : i ? 'CPU ' : 'P1 ');

// Play one resolution step by step so the order of actions reads clearly.
const playEvents = async (s, events, token) => {
  const v = s.vw;
  // Broken tiles reappear until their impact plays (the rules already applied them).
  events.forEach((e) => e.t === 'break' && (LAGO_MAP[e.y][e.x] = MAP0[e.y][e.x]));
  const shake = (ms, k) => s.cameras.main.shake(ms, k);
  for (let ei = 0; ei < events.length; ei++) {
    const e = events[ei];
    if (token !== s.tk) return false;
    const u = v[e.w];
    if (e.t === 'order') {
      // Both actions are revealed together; speed decides what lands first. Held poses drop here.
      v.forEach((x) => (x.p = S_IDLE));
      const nm = (a, i) => (i && a === Q_RAYO ? '???' : ACTIONS[a].n);
      s.bn = e.a.map((a, i) => actLabel(i) + nm(a, i) + (a === S_WAIT || (i && a === Q_RAYO) ? '' : ' ' + e.v[i])).join('  VS  ');
      e.a.forEach((a, i) => floatText(s, v[i], nm(a, i), unitColor(i), 18, 1100));
      s.sfx.tick();
      await wait(s, 650);
    } else if (e.t === 'beat') {
      await wait(s, 80);
    } else if (e.t === 'face') {
      u.fc = e.fc;
      await wait(s, 120);
    } else if (e.t === Q_CHARGE) {
      let end = ei;
      while (end < events.length && events[end].t === Q_CHARGE) end++;
      await Promise.all(events.slice(ei, end).map((m) => {
        const h = s.q.k.find((h) => h.k === Q_CHARGE && h.w === m.w);
        return h && tweenTo(s, h, m.x, m.y, STEP_MS * 2);
      }));
      ei = end - 1;
    } else if (e.t === S_MOVE) {
      // Consecutive moves in a beat animate together.
      let end = ei;
      while (end < events.length && events[end].t === S_MOVE) end++;
      const batch = events.slice(ei, end);
      batch.forEach(() => s.sfx.move());
      await Promise.all(batch.map(async (m) => {
        const mover = v[m.w], thrust = m.a === S_MOVE || m.a === A_LUNGE;
        if (m.a === S_TELE) {
          const from = toIso(mover.gx, mover.gy);
          addFx(s, { kd: Q_SHARDS, x: from.x, y: from.y - 30, color: unitColor(m.w), dur: 300 });
          Object.assign(mover, { gx: m.wp[0].x, gy: m.wp[0].y, fc: m.fc, f: 1 });
          s.sfx.parry();
          return wait(s, 250);
        }
        const steps = m.wp.length * 3;
        let n = 0;
        mover.p = thrust ? S_MOVE : S_IDLE;
        if (thrust) mover.fc = m.fc;
        for (const c of m.wp) {
          const x = mover.gx, y = mover.gy;
          for (let f = 0; f < 3; f++, n++) {
            if (thrust) mover.r = n === 0 ? 0 : n === steps - 1 ? 2 : 1;
            await tweenTo(s, mover, x + (c.x - x) * (f + 1) / 3, y + (c.y - y) * (f + 1) / 3, STEP_MS / 3);
          }
        }
        mover.fc = m.fc;
        mover.p = S_IDLE; mover.r = 0;
      }));
      ei = end - 1;
    } else if (e.t === 'bump') {
      floatText(s, u, 'BLOCKED', C_white, 12);
      await wait(s, 300);
    } else if (e.t === S_BLOCK) {
      floatText(s, u, 'BLOCK!', C_p1, 17);
      ring(s, u, C_p1, 20, 340);
      s.sfx.parry();
      await wait(s, 300);
    } else if (e.t === Q_VENT) {
      s.dH[e.w] += e.h;
      floatText(s, u, 'REPAIR +' + e.h + ' HP', C_grid, 17);
      ring(s, u, C_grid, 26, 480);
      s.sfx.lock();
      await wait(s, 400);
    } else if (e.t === 'guard') {
      addFx(s, { kd: 'guard', w: e.w, dur: 4000 });
      u.p = e.a === S_BLOCK ? Q_CHARGE : A_HSLASH;
      u.r = 0;
      s.sfx.blip();
      await wait(s, 250);
    } else if (STRIKE_ACTS.includes(e.t) || e.t === S_GRAB) {
      (e.l && e.l.length ? e.l : [{ x: e.x, y: e.y }]).forEach((t) =>
        addFx(s, { kd: 'cell', x: t.x, y: t.y, color: unitColor(e.w), dur: 450 }),
      );
      const slash = e.t === A_VSLASH || e.t === A_HSLASH, attack = e.t !== S_GRAB;
      if (attack) {
        u.p = slash ? e.t : A_VSLASH; u.r = 0;
        await wait(s, slash ? 140 : 90);
        u.r = 1;
        addFx(s, { kd: 'sweep', w: e.w, a: e.t, dur: slash ? 220 : 200 });
        s.sfx.swing();
        await wait(s, 90);
        u.r = 2;
        await wait(s, slash ? 110 : 70);
      } else {
        u.p = Q_CHARGE;
        await wait(s, 260);
      }
    } else if (e.t === 'miss') {
      floatText(s, u, 'MISS', 0x9aa0b0, 14);
      await wait(s, 350);
    } else if (e.t === Q_HIT) {
      u.f = 1;
      u.p = S_IDLE;
      const hitAt = toIso(u.gx, u.gy);
      addFx(s, { kd: Q_SHARDS, x: hitAt.x, y: hitAt.y - 30, color: e.w ? C_cpu : C_p1, dur: 380 });
      s.dH[e.w] = M_max(0, s.dH[e.w] - e.dm);
      const dmgText = 'HIT! -' + e.dm + (e.f ? ' FLANK!' : '') + (e.s ? ' IMPACT!' : '');
      floatText(s, u, dmgText, C_white, 17);
      // Combo bonus: if the target was in a non-normal stance, shout it.
      const targetSt = e.p || ST_NORMAL;
      if (targetSt > ST_NORMAL && e.c !== false) floatText(s, u, 'COMBO!', C_bolt, 14);
      const ko = !s.dH[e.w];
      ring(s, u, ko ? C_white : unitColor(e.w), ko ? 40 : 18, ko ? 900 : 320);
      shake(ko ? 600 : 140, ko ? 0.02 : 0.008);
      s.sfx.hit();
      await wait(s, ko ? HIT_PAUSE_MS * 2 : HIT_PAUSE_MS);
    } else if (e.t === A_PARRY) {
      floatText(s, u, 'PARRY! +' + GUTS_BONUS, C_coast, 17);
      addFx(s, { kd: Q_FLASH, dur: 120 });
      ring(s, u, C_p1, 22, 380);
      s.sfx.parry();
      await wait(s, HIT_PAUSE_MS);
    } else if (e.t === 'interrupt') {
      floatText(s, u, ACTIONS[e.a].n + ' LOST', C_bolt, 13, 1300);
      await wait(s, 450);
    } else if (e.t === S_KNOCK) {
      u.p = S_IDLE;
      for (const c of e.wp) await tweenTo(s, u, c.x, c.y, STEP_MS * (e.y ? 0.45 : 0.7));
    } else if (e.t === 'break') {
      LAGO_MAP[e.y][e.x] = 0;
      s.gMap.clear();
      drawMap(s.gMap);
      const p = toIso(e.x, e.y);
      addFx(s, { kd: Q_SHARDS, x: p.x, y: p.y - 12, color: e.k === 3 ? C_rust : C_concrete, dur: 520 });
      if (e.dm) {
        s.dH[e.w] = M_max(0, s.dH[e.w] - e.dm);
        u.f = 1;
        floatText(s, u, (e.k === 2 ? 'BRIDGE DOWN! -' : 'PALAFITO DESTROYED! -') + e.dm, C_white, 16, 1300);
        shake(240, 0.014);
        s.sfx.clash();
        await wait(s, 500);
      }
    } else if (e.t === 'caught') {
      floatText(s, u, 'CAUGHT!', C_bolt, 17);
      s.sfx.hit();
      await wait(s, 400);
    } else if (e.t === Q_THROW) {
      floatText(s, u, 'THROW!', unitColor(e.w), 17);
      await wait(s, 200);
    } else if (e.t === 'launch') {
      floatText(s, u, 'THROWN!', C_bolt, 17);
      shake(160, 0.01);
      await wait(s, 250);
    } else if (e.t === 'refresh') {
      floatText(s, u, 'CHARGES READY', C_bolt, 14, 1300);
      s.sfx.lock();
      await wait(s, 300);
    } else if (e.t === 'open') {
      floatText(s, u, 'MISS! OPEN', C_cpu, 15, 1200);
      await wait(s, 350);
    } else if (e.t === 'momentum') {
      floatText(s, u, 'MOMENTUM', C_bolt, 13);
    } else if (e.t === A_BURST) {
      u.st = ST_NORMAL;
      floatText(s, u, 'BURST!', C_bolt, 17);
      addFx(s, { kd: Q_FLASH, dur: 120 });
      ring(s, u, C_bolt, 34, 520);
      s.sfx.clash();
      await wait(s, 300);
    } else if (e.t === S_STANCE) {
      u.st = e.st;
      const stColors = [C_coast, C_bolt, C_cpu, C_white];
      const stLabel = ['RECOVERED', 'STUNNED', 'STAGGERED', 'DOWN'][e.st];
      addFx(s, { kd: Q_FLASH, color: stColors[e.st] || C_white, dur: 180 });
      if (stLabel) floatText(s, u, stLabel, stColors[e.st] || C_white, 16);
      await wait(s, 250);
    } else if (e.t === 'bolt') {
      const b = toIso(e.x, e.y);
      addFx(s, { kd: 'bolt', pts: makeBoltPoints(b.x, b.y - 10), dur: 650 });
      addFx(s, { kd: Q_SHARDS, x: b.x, y: b.y - 8, color: C_bolt, dur: 500 });
      addFx(s, { kd: Q_FLASH, color: C_bolt, dur: 140 });
      shake(160, 0.01);
      s.sfx.clash();
      await wait(s, 350);
    } else if (e.t === S_ZONE) {
      const zLabel = e.z + (e.dm ? ' -' + e.dm : '') + (e.g ? ' +' + GUTS_BONUS + ' GUTS' : '') + (e.push ? ' RESBALA!' : '') + (e.st ? ' ' + ST_NAME[e.st] : '');
      if (e.z === 'BOLT') {
        const strike = toIso(u.gx, u.gy);
        addFx(s, { kd: 'bolt', pts: makeBoltPoints(strike.x, strike.y - 22), dur: 500 });
        addFx(s, { kd: Q_SHARDS, x: strike.x, y: strike.y - 20, color: C_bolt, dur: 420 });
      }
      floatText(s, u, zLabel, e.color || C_bolt, 14);
      if (e.dm) {
        s.dH[e.w] = M_max(0, s.dH[e.w] - e.dm);
        u.f = 0.6;
        shake(100, 0.006);
        s.sfx.hit();
      }
      if (e.st !== undefined) u.st = e.st;
      if (e.wp && e.wp.length) {
        for (const c of e.wp) await tweenTo(s, u, c.x, c.y, STEP_MS * 0.7);
      }
      if (e.g) s.sfx.blip();
      addFx(s, { kd: Q_FLASH, color: e.color || C_bolt, dur: 100 });
      await wait(s, 400);
    } else if (e.t === S_CLASH || e.t === 'mirror') {
      const m = toIso((v[0].gx + v[1].gx) / 2, (v[0].gy + v[1].gy) / 2);
      addFx(s, { kd: 'bolt', pts: makeBoltPoints(m.x, m.y - 24), dur: 550 });
      addFx(s, { kd: Q_SHARDS, x: m.x, y: m.y - 24, color: C_cpu, dur: 520 });
      const mid = { gx: (v[0].gx + v[1].gx) / 2, gy: (v[0].gy + v[1].gy) / 2 };
      ring(s, mid, C_white, 30, 520);
      ring(s, mid, C_cpu, 16, 420);
      addFx(s, { kd: Q_FLASH, dur: 180 });
      shake(220, 0.012);
      s.sfx.clash();
      s.bn = e.t === S_CLASH ? 'CLASH!!' : 'MIRROR! BOTH STAGGER';
      await wait(s, CLASH_PAUSE_MS);
    } else if (e.t === 'clashWin') {
      floatText(s, u, 'CLASH WINNER', unitColor(e.w), 17);
      await wait(s, 300);
    }
  }
  return token === s.tk;
};

// --- Drawing ---

const drawWorld = (s, time, delta) => {
  const g = s.gFx;
  g.clear();
  const flicker = M_random() < 0.06 ? 0.35 : 0.08 + 0.05 * M_sin(time / 300);
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const zone = ZONE_TILES[tileAt(x, y)];
      if (!zone) continue;
      const pulse = zone === Q_CAT ? flicker : 0.07 + 0.06 * M_sin(time / 250 + x + y);
      g.fS(ZONE_COLOR[zone], pulse);
      g.fP(cellPts(x, y), true);
    }
  }

  // Live specials: own bolt marks and traps, storm marks, and the orb.
  for (const h of s.q.k) {
    if (h.k === Q_CHARGE) {
      const o = toIso(h.x, h.y);
      g.fS(unitColor(h.w), 0.45);
      g.fC(o.x, o.y - 18, 24 + 3 * M_sin(time / 70));
      g.fS(C_white, 0.9); g.fC(o.x, o.y - 18, 11);
    } else if (h.k === Q_ORBE) {
      const o = toIso(h.x, h.y);
      g.fS(0x258cff, 0.45);
      g.fC(o.x, o.y - 18, 13 + 3 * M_sin(time / 80));
      g.fS(C_white, 0.9);
      g.fC(o.x, o.y - 18, 6);
    } else if (h.w !== 1) drawCell(g, h.x, h.y, C_bolt, flicker * 3, 0.9);
  }

  // Planning previews: reachable tiles, aim arrows, ghost, attack tile.
  let ghost = null;
  const me = s.q.us[meIdx()];
  const play = s.md === S_PLAY;
  const blink = 0.5 + 0.5 * M_sin(time / 90);
  const planning = canAct(me) || canUse(me, A_BURST);
  if (play && (s.ph === S_CHOOSE || s.ph === S_AIM) && planning) {
    const sel = s.sel;
    const a = ACTIONS[sel.a];
    if (s.ph === S_AIM && a.t === Q_TILE) {
      for (const wp of sel.v.values()) {
        const t = wp[wp.length - 1];
        drawCell(g, t.x, t.y, 0x43f08a, 0.14, 0.65);
      }
      const wp = sel.v.get(sel.cur.x + ',' + sel.cur.y);
      if (wp) {
        g.lS(2, C_white, 0.8);
        g.sP([me, ...wp].map((c) => toIso(c.x, c.y)), false);
      }
      drawCell(g, sel.cur.x, sel.cur.y, C_white, 0.15 + 0.15 * blink, 1);
      // Touch: a gold ring means the tap parked the cursor here, the next tap locks it.
      if (s.touch && s.tapArmed) {
        const c = toIso(sel.cur.x, sel.cur.y);
        g.lS(3, C_gold, 0.9);
        g.strokeEllipse(c.x, c.y, TW + 10, TH + 8);
      }
    }
    if (s.ph === S_AIM && a.t === S_DIR) {
      if (sel.a !== 'pivot') {
        const end = previewPlan(me, { a: sel.a, d: sel.d }, s.q.us[1]);
        const col = ACTIONS[sel.a].k ? C_cpu : C_white;
        const atkTiles =
          sel.a === A_VSLASH || sel.a === A_LUNGE
            ? vslashTiles(sel.a === A_LUNGE ? { x: me.x, y: me.y, fc: sel.d } : { x: end.x, y: end.y, fc: sel.d })
            : sel.a === A_HSLASH
            ? hslashTiles({ x: end.x, y: end.y, fc: sel.d })
            : [step(end, sel.d)];
        atkTiles.forEach((c) => drawCell(g, c.x, c.y, col, 0.15 + 0.2 * blink, 0.5 + 0.5 * blink));
      }
    }
    if (s.ph === S_AIM) {
      const plan = selPlan(s);
      if (plan && !(a.k && plan.a !== A_LUNGE)) ghost = previewPlan(me, plan, s.q.us[1]);
    }
  }
  if (play && s.ph === Q_THROW) {
    const f = flightOf(me, s.thD, {}, 1);
    f.wp.forEach((c, k) => drawCell(g, c.x, c.y, k === f.wp.length - 1 && f.b.length ? C_cpu : C_bolt, 0.15 + 0.15 * blink, 0.8));
  }

  const gu = s.gUnits;
  gu.clear();
  const order = s.vw.map((v, i) => ({ v, i })).sort((a, b) => a.v.gy - a.v.gx - (b.v.gy - b.v.gx));
  for (const { v, i } of order) {
    v.f = M_max(0, v.f - delta / 250);
    if (i === 0 && ghost) drawMecha(gu, ghost.x, ghost.y, ghost.fc, C_p1, 0.35, 0, 0, S_IDLE, 0);
    const pl = s.ph === S_AIM ? s.sel : s.ph === Q_LOCKED && s.pp;
    const guard = !i && play && pl && STRIKE_ACTS.includes(pl.a) && (pl.a === A_HSLASH ? A_HSLASH : A_VSLASH);
    const stance = guard || (s.ph === S_CLASH && A_VSLASH);
    drawMecha(gu, v.gx, v.gy, guard ? pl.d : v.fc, unitColor(i), 1, v.f, v.st, s.q.us[i].ch ? Q_CHARGE : stance || v.p, stance ? 0 : v.r);
    const p = toIso(v.gx, v.gy);
    const n = s.vw[1 - i];
    const near = M_abs(v.gx - n.gx) + M_abs(v.gy - n.gy) < 3;
    const off = near ? M_sign(v.gx + v.gy - n.gx - n.gy || i * 2 - 1) * 22 : 0;
    drawMiniBar(gu, p.x + off, p.y + 12, s.dH[i] / s.q.us[i].mx, unitColor(i));
    s.ui.tags[i].setPosition(p.x + off, p.y + 25);
    const stName = pilotName(s, i) + (v.st ? '  ' + ST_NAME[v.st] : '') + (s.q.us[i].o ? '  OPEN' : '');
    setT(s.ui.tags[i], stName);
  }

  const gt = s.gTop;
  gt.clear();
  s.fx = s.fx.filter((f) => f.u > time);
  for (const f of s.fx) {
    const a = M_min(1, (f.u - time) / M_min(f.dur, 400));
    if (f.kd === 'bolt') drawBolt(gt, { pts: f.pts, u: f.u, now: time, dur: f.dur });
    else if (f.kd === 'cell') drawCell(gt, f.x, f.y, f.color, 0.4 * a, a);
    else if (f.kd === 'sweep') drawSweep(gt, s.vw[f.w].gx, s.vw[f.w].gy, s.vw[f.w].fc, 0x3dff9c, a, f.a);
    else if (f.kd === 'guard') drawGuard(gt, s.vw[f.w].gx, s.vw[f.w].gy, s.vw[f.w].fc, a);
    else if (f.kd === Q_SHARDS) drawShards(gt, f.x, f.y, f.color, a);
    else if (f.kd === 'ring') {
      const q = (f.u - time) / f.dur; // continuous over the whole ring life
      const k = f.r * (2 - q * q);
      gt.lS(1 + 5 * q, f.color, q);
      gt.strokeEllipse(f.x, f.y, k * 2, k);
    }
    else if (f.kd === Q_FLASH) {
      gt.fS(f.color || C_white, 0.35 * a);
      gt.fR(0, 0, W, H);
    }
  }
};

const drawHud = (s, time) => {
  const g = s.gUi;
  const ui = s.ui;
  g.clear();
  // Menu cursor pulse: the selection triangle breathes instead of sitting static.
  const pulse = 0.62 + M_sin(time / 130) * 0.3;
  const us = s.q.us;
  const play = s.md === S_PLAY;
  const tch = !!s.touch; // touch copy: the keyboard hints are useless on a phone
  const pad = !!s.padOn; // gamepad connected: pad hints take precedence over touch copy
  const arc = (x, y, r, a, b, color, width, alpha = 1) => {
    g.lS(width, color, alpha);
    g.beginPath();
    g.arc(x, y, r, a, b, false);
    g.strokePath();
  };

  // Compact opposing pilot panels with one thick, legible HP rail.
  [0, 1].forEach((i) => {
    if (!play || time - s.ms < INTRO_MS) {
      setT(ui.names[i], '');
      setT(ui.status[i], '');
      return;
    }
    const color = unitColor(i);
    const x0 = i ? W - 234 : 12;
    const u = us[i];
    drawLabelSlab(g, x0, 9, 222, 56, color, false);
    const bx = x0 + 12;
    const bw = 198;
    const hp = M_max(0, s.dH[i]) / u.mx;
    g.fS(0x02070c, 1);
    g.fR(bx, 34, bw, 11);
    g.fS(color, 0.95);
    if (i) g.fR(bx + bw * (1 - hp), 35, bw * hp, 9);
    else g.fR(bx, 35, bw * hp, 9);
    g.lS(1, C_ink, 0.9);
    for (let k = 1; k < 10; k++) g.lB(bx + (bw * k) / 10, 35, bx + (bw * k) / 10, 44);
    // GUTS meter, filling toward the centre like the HP rail.
    const gx = i ? x0 + 150 : x0 + 12;
    const gw = (60 * u.g) / GUTS_MAX;
    g.fS(0x02070c, 1);
    g.fR(gx, 52, 60, 7);
    g.fS(C_bolt, 1);
    g.fR(i ? gx + 60 - gw : gx, 53, gw, 5);
    ui.names[i].setPosition(i ? W - 28 : 28, 21);
    ui.status[i].setPosition(i ? W - 84 : 84, 57);
    setT(ui.names[i], (BOOT.mode === 'net' ? pilotName(s, i) + ' // ' + mechLabel(s, i) : mechLabel(s, i) + (i ? ' // LV ' + s.j : '')) + ' // HP ' + M_max(0, s.dH[i]));
    const stLabel = ST_NAME[u.st] || '';
    setT(ui.status[i], [stLabel, u.ch && 'CHG ' + u.ch, u.o && 'OPEN', u.od && 'OVERDRIVE ' + u.od, u.m && 'MOMENTUM', canUse(u, A_BURST) && 'BURST READY'].filter(Boolean).join(' // '));
  });

  // Reserved top-centre action telemetry, clear of both HP panels.
  let info = ['', '', ''];
  const me = us[meIdx()];
  const intro = play && time - s.ms < INTRO_MS;
  const aiming = play && !intro && (s.ph === S_CHOOSE || s.ph === S_AIM) && (canAct(me) || canUse(me, A_BURST));
  if (aiming && (s.ph !== S_CHOOSE || s.mp.o)) {
    const a = ACTIONS[s.sel.a];
    const plan = selPlan(s) || { a: s.sel.a, d: me.fc };
    const available = (canAct(me) || a.t === Q_NONE) && canUse(me, s.sel.a);
    info = available
      ? [a.n + ' SPD ' + speedOf(me, plan) + (s.sel.a === S_BLOCK ? '  ' + me.bk + '/' + BLOCK_MAX : ''), a.i[0], a.i[1]]
      : [a.n + ' BLOCKED', s.sel.a === A_LUNGE ? 'NEEDS MOMENTUM' : 'NO CHARGE', ''];
    drawLabelSlab(g, 244, 9, 312, 56, C_p1, false);
  }
  info.forEach((t, k) => setT(ui.i[k], t));

  // Phase/hint copy remains input-accurate; the rail keeps it off the board.
  let ph = '';
  let hint = '';
  if (play && aiming && s.ph === S_CHOOSE) {
    ph = s.mp.o ? 'PICK ACTION' : 'PICK MENU';
    // Disabled special: explain the missing charge instead of a silent tick.
    if (s.mp.o && SPECIAL_ACTS.includes(s.sel.a) && !canUse(me, s.sel.a)) {
      hint = s.sel.a === Q_VENT ? 'NEEDS 20 GUTS' : 'NO CHARGES - USE REPAIR WITH FULL GUTS';
    }
  } else if (play && aiming) {
    ph = 'AIM ' + ACTIONS[s.sel.a].n;
    hint = pad ? 'A: CONFIRM   B: BACK' : tch ? 'TAP: AIM   A: CONFIRM   B: BACK' : 'U: CONFIRM   I: BACK';
  } else if (play && s.ph === S_CHOOSE && !canAct(me)) {
    ph = me.o ? 'OPEN' : ST_NAME[me.st];
    hint = 'NO ACTION';
  } else if (play && s.ph === Q_LOCKED) {
    ph = 'ORDER LOCKED';
    hint = time > s.cRdy ? 'READY' : 'CPU ENCRYPTING...';
  } else if (play && s.ph === S_CLASH) {
    ph = pad ? 'CLASH // A: CONFIRM' : tch ? 'CLASH // A: CONFIRM' : 'CLASH // U: CONFIRM';
    hint = 'PARRY>THRUST>FEINT>PARRY  BURST>THRUST/FEINT';
  } else if (play && s.ph === Q_THROW) {
    ph = 'CAUGHT // THROW';
    hint = pad ? 'A: THROW' : tch ? 'A: THROW' : 'U: THROW';
  } else if (s.ph === Q_RESOLVE) ph = s.bn;
  if (play && !s.tl && s.wa) {
    ph = 'STAY HERE?';
    hint = pad ? 'A' : tch ? 'TAP' : 'PRESS';
  } else if (play && aiming) {
    const a = s.sel.a;
    hint = s.ph === S_CHOOSE
      ? s.mp.o ? (pad ? 'A: PICK   B: BACK' : tch ? 'TAP: PICK   A: CONFIRM   B: BACK' : 'U: PICK   I: BACK') : (pad ? 'A: VIEW OPTIONS' : tch ? 'TAP: PICK   TAP AGAIN: OPEN' : 'U: VIEW OPTIONS')
      : STRIKE_ACTS.includes(a) ? 'RED = RANGE'
      : a === A_PARRY ? 'PARRY: FRONT'
      : a === S_GRAB ? 'SCENE = WEAPON' : hint;
  }
  setT(ui.ph, play ? ph : '');
  setT(ui.hint, hint);
  // Drawn last so the pads sit on top of the dial, the footer rail and the quit banner.
  // Portrait touch devices get the rotate card instead: a 4:3 board in a tall viewport
  // is unplayable, and every mobile fighting game asks for landscape here.
  if (s.touch && IS_PORTRAIT()) drawRotateCard(s);
  else drawTouchPad(s);

  const items = [];
  if (play && aiming && s.ph === S_CHOOSE) {
    const dc = dialCenter(s);
    const cx = dc.x;
    const cy = dc.y;
    // Radial dial: categories sit on the upper ring; actions spread along the active side,
    // ~32px apart so every plate breathes. The mecha stays visible in the centre.
    const fullMenu = buildMenu(me);
    const col = fullMenu[s.mp.col];
    const side = s.mp.col === 0 ? -1 : 1;
    const mc = MENU_COLS[s.mp.col];
    g.fS(0x02070c, 0.35);
    g.fC(cx, cy, 104);
    arc(cx, cy, 104, 0, 7, mc, 1.5, 0.3);
    arc(cx, cy, 116, side > 0 ? -1.2 : 1.6, side > 0 ? 1.55 : 4.35, mc, 4, 0.55);
    if (canAct(me)) {
      [[-78, -128], [78, -128], [0, 128]].forEach((p, k) => items.push({ kd: Q_CAT, x: cx + p[0], y: cy + p[1], l: MENU_TITLES[k], n: s.mp.col === k, c: MENU_COLS[k] }));
    }
    if (s.mp.o) {
      const stepA = M_min(0.42, 2.5 / col.length);
      col.forEach((act, ri) => {
        const a = 0.25 + (ri - (col.length - 1) / 2) * stepA;
        items.push({ kd: 'act', x: cx + side * M_cos(a) * 132, y: cy + M_sin(a) * 110, l: ACTIONS[act].n, n: s.mp.row === ri, o: !canUse(me, act) });
      });
    }
    // Touch feedback: the armed plate gets a gold bracket, so the player can see that
    // the next tap confirms instead of just moving the highlight again.
    if (s.touch && s.tapArmed) {
      let ax = cx;
      let ay = cy;
      if (s.mp.o) {
        const stepA = M_min(0.42, 2.5 / col.length);
        const a = 0.25 + (s.mp.row - (col.length - 1) / 2) * stepA;
        ax = cx + side * M_cos(a) * 132;
        ay = cy + M_sin(a) * 110;
      } else {
        const p = [[-78, -128], [78, -128], [0, 128]][s.mp.col];
        ax = cx + p[0];
        ay = cy + p[1];
      }
      arc(ax, ay, 46, 0, 7, C_gold, 2, 0.75);
    }
  } else if (play && s.ph === S_CLASH) {
    const p = screenPoint(s, toIso((s.vw[0].gx + s.vw[1].gx) / 2, (s.vw[0].gy + s.vw[1].gy) / 2));
    const cx = M_max(120, M_min(W - 120, p.x));
    const cy = M_max(150, M_min(H - 170, p.y - 26));
    arc(cx, cy, 62, -2.8, 0.35, 0x2d0713, 16, 0.82);
    arc(cx, cy, 62, -2.8, 0.35, C_cpu, 4, 1);
    arc(cx, cy, 79, -0.15, 2.65, C_cpu, 3, 0.65);
    drawShards(g, cx, cy, C_cpu, 0.9);
    const opts = CLASH_NAMES.slice(0, me.b ? 4 : 3);
    const side = cx < 530 ? 1 : -1;
    const cardX = side > 0 ? M_min(W - 174, cx + 88) : M_max(14, cx - 262);
    const cardY = M_max(100, M_min(H - 170 - opts.length * 43, cy - 83));
    opts.forEach((name, k) => {
      const x = cardX + (k % 2 ? 13 : 0) * side;
      const y = cardY + k * 43;
      const w = 160;
      const cut = 17 + (k % 2) * 8;
      const card = side > 0
        ? [{ x: x + cut, y }, { x: x + w, y: y + 4 }, { x: x + w - 12, y: y + 38 }, { x, y: y + 34 }]
        : [{ x, y: y + 4 }, { x: x + w - cut, y }, { x: x + w, y: y + 34 }, { x: x + 12, y: y + 38 }];
      g.fS(k === s.ci ? 0x8a1430 : 0x010308, 0.97);
      g.fP(card, true);
      g.lS(4, k === s.ci ? C_white : C_cpu, 1);
      g.sP(card, true);
      g.lS(1.5, 0xff91a9, 0.8);
      g.lB(x + 15, y + 32, x + 113, y + 35);
      items.push({ kd: S_CLASH, x: x + 76, y: y + 18, l: name });
    });
  }

  ui.menu.forEach((t, k) => {
    const it = items[k];
    t.setVisible(!!it);
    if (!it) return;
    // Pool objects stay API-minimal for the cabinet harness; geometry carries hierarchy.
    const color = it.c || MENU_COLS[s.mp.col];
    if (it.kd === Q_CAT) drawLabelSlab(g, it.x - 54, it.y - 11, 108, 22, color, it.n);
    if (it.kd === 'act') drawLabelSlab(g, it.x - (it.n ? 59 : 52), it.y - 10, it.n ? 118 : 104, 20, color, it.n);
    t.setColor(it.n || it.kd === S_CLASH ? '#fff' : it.o ? '#53616a' : it.kd === Q_CAT ? hex(color) : '#dce5e5');
    t.setPosition(it.x, it.y);
    setT(t, it.l);
  });

  // Cohesive lower phase rail and time pressure meter. On touch the rail stops at the pad
  // deck: the clock moves into the lane between BACK and OK, so the buttons stay clear.
  const railTouch = tch && !IS_PORTRAIT();
  const rw = railW(tch);
  if (play && ph) {
    g.fS(0x03080e, 0.9);
    g.fP([{ x: 0, y: 530 }, { x: 145, y: 530 }, { x: 165, y: 538 }, { x: rw - 165, y: 538 }, { x: rw - 145, y: 530 }, { x: rw, y: 530 }, { x: rw, y: H }, { x: 0, y: H }], true);
    g.lS(2, s.ph === S_CLASH ? C_cpu : C_p1, 0.75);
    g.lB(145, 530, rw - 145, 530);
  }
  let clock = '';
  let cs = '';
  if (play && !intro && (s.ph === S_CLASH || s.ph === Q_THROW || (s.tl && (s.ph === S_CHOOSE || s.ph === S_AIM)))) {
    const total = s.ph === S_CLASH || s.ph === Q_THROW ? CLASH_MS : s.tl;
    const ms = M_min(total, M_max(0, s.dl - time));
    const left = ms / total;
    clock = '' + M_floor(ms / 1000);
    cs = ('0' + M_floor((ms % 1000) / 10)).slice(-2);
    [ui.tm, ui.tc].forEach((t) => tint(t, left > 0.5 ? C_grid : left > 0.25 ? C_gold : C_cpu));
    // The bar spans the same lane the footer does, so it never hides behind a button.
    const barW = railTouch ? 92 : 430;
    const barX = railTouch ? 14 : W / 2 - barW / 2;
    const barColor = left > 0.5 ? C_p1 : left > 0.25 ? C_bolt : C_cpu;
    g.fS(0x17232c, 1);
    g.fR(barX, H - 11, barW, 5);
    g.fS(barColor, 1);
    g.fR(barX, H - 11, barW * left, 5);
  }
  setT(ui.tm, clock);
  setT(ui.tc, cs);
  // The footer texts follow the split rail: centred in the free lane when the pad is up,
  // flush against the frame otherwise. On touch the clock is compact and takes the lane's
  // left end, so the copy is centred in the remaining width and never meets a button.
  const laneX = railTouch ? (110 + rw) / 2 : W / 2;
  ui.ph.setPosition(laneX, H - 56);
  ui.hint.setPosition(laneX, H - 34);
  ui.tm.setFontSize(railTouch ? 24 : 40).setPosition(railTouch ? 14 : 690, 550).setOrigin(railTouch ? 0 : 1, 0.5);
  ui.tc.setFontSize(railTouch ? 13 : 17).setPosition(railTouch ? 62 : 676, railTouch ? 542 : 545).setOrigin(0, 0.5);

  // Attract/game-over title treatment: one decisive plate, no generic modal stack.
  let title = '';
  let sub = '';
  let titleColor = C_p1;
  const blinkOn = M_floor(time / 450) % 2 === 0;
  let big = '';
  let big2 = '';
  let card = '';
  let ne = ['', ''];
  let press = '';
  // The prompt line sits just above the pad deck on touch: at 520 it was covered by BACK.
  const pressY = tch && !IS_PORTRAIT() ? 470 : 520;
  ui.press.setPosition(W / 2, pressY);
  ui.sel.forEach((t) => setT(t, ''));
  ui.roC.forEach((t) => setT(t, ''));
  ui.roN.forEach((t) => setT(t, ''));
  ui.card.setY(410);
  s.gWire.clear();
  if (!(s.stg === 3 && !play)) s.gWire2.clear();
  if (!play && s.stg === 0) {
    // Title screen: the demo duel runs dimmed behind a CRT grid (arcade VS screen homage).
    g.fS(0x010806, 0.7);
    g.fR(0, 0, W, H);
    crtGrid(g, C_grid);
    g.fS(C_grid, 1);
    g.fR(255, 45, 290, 19);
    card = (pad ? 'STICK: MOVE AND PICK\nA: CONFIRM' : tch ? 'TAP: PICK\nA: CONFIRM' : 'WASD: MOVE AND PICK\nU: CONFIRM') + (s.top.length ? '\n\nTOP 5\n' + s.top.map((e, k) => k + 1 + '. ' + e.n + '  ' + e.s).join('\n') : '');
    big = 'CATATUMBO';
    big2 = 'PROTOCOL';
    tint(ui.big, C_gold);
    ui.big.setY(122).setScale(1);
    ui.big2.setPosition(W / 2, 184);
    press = blinkOn ? 'PRESS START' : '';
  } else if (!play && s.stg === 1) {
    // Mode select: the demo is frozen behind a full CRT plate.
    g.fS(0x01060a, 0.96);
    g.fR(0, 0, W, H);
    crtGrid(g, C_p1);
    big = 'GAME';
    big2 = 'MODE';
    tint(ui.big, C_p1);
    ui.big.setY(104).setScale(0.9);
    ui.big2.setPosition(W / 2, 168);
    // Builds shipped to portals that forbid cross-player networking set netEnabled=false:
    // the online row is dropped entirely (not just disabled), so the only choice is CPU.
    const modes = BOOT.netEnabled ? [0, 1] : [0];
    modes.forEach((k, row) => {
      const y = 296 + row * 66;
      const on = s.mo === k;
      g.fS(on ? 0x0b2430 : 0x040b11, on ? 0.95 : 0.8);
      g.fR(180, y, 440, 52);
      g.lS(on ? 3 : 1, on ? C_gold : C_p1, on ? 1 : 0.35);
      g.sR(180, y, 440, 52);
      if (on) {
        g.fS(C_gold, pulse);
        g.fillTriangle(150, y + 16, 150, y + 36, 168, y + 26);
      }
      setT(ui.sel[row], k ? '2P  ONLINE' : '1P  VS CPU');
      tint(ui.sel[row], on ? C_gold : 0xc8ccd8);
      ui.sel[row].setPosition(W / 2, y + 26);
    });
    card = pad ? 'A: CONFIRM   B: BACK' : tch ? 'TAP: PICK   A: CONFIRM   B: BACK' : (BOOT.netEnabled ? 'A/D: MODE' : '') + '   U: CONFIRM   I: BACK';
    ui.card.setY(478);
    if (s.netNo > time) {
      card = 'ONLINE UNAVAILABLE';
      ui.card.setY(478);
      tint(ui.card, C_cpu);
    } else tint(ui.card, C_grid);
  } else if (!play && s.stg === 3 && BOOT.mode === 'net' && BOOT.net) {
    // VS lobby (M.S.B.S. homage): two seat panels over a green/red CRT grid.
    // Each panel shows the seat's wireframe + callsign once joined, and the
    // chosen machine once locked. Start fires automatically when both lock.
    const net = BOOT.net;
    const l = net.readLobby();
    g.fS(0x01060a, 0.97);
    g.fR(0, 0, W, H);
    // Split screen: my seat's grid fills the full width; the rival half is a red overlay.
    g.fS(0x02070c, 0.55);
    g.fR(0, 0, W / 2, H);
    crtGrid(g, net.seat ? C_cpu : C_p1);
    g.fS(0x12030a, 0.55);
    g.fR(W / 2, 0, W / 2, H);
    big = 'ROOM';
    big2 = 'VS';
    tint(ui.big, C_gold);
    ui.big.setY(64).setScale(0.72);
    ui.big2.setPosition(W / 2, 118);
    const my = net.seat;
    [0, 1].forEach((k) => {
      const joined = l && l['seat-' + k] && l['seat-' + k].joined;
      const mech = s.mj[k];
      const cx = k ? 590 : 210;
      const col = k ? C_cpu : C_p1;
      const gw = k ? s.gWire2 : s.gWire;
      // Seat panel frame with arcade corner brackets.
      g.lS(2, mech >= 0 ? C_gold : col, joined ? 1 : 0.35);
      g.sR(cx - 150, 160, 300, 210);
      g.lS(1, col, 0.3);
      g.sR(cx - 142, 168, 284, 194);
      g.lS(4, mech >= 0 ? C_gold : col, joined ? 1 : 0.6);
      [[-150, -8, 26, 0], [150, -8, -26, 0], [-150, 8, 26, 0], [150, 8, -26, 0]].forEach((b) => {
        g.lB(cx + b[0], 160 + b[1], cx + b[0] + b[2], 160 + b[1]);
      });
      gw.clear();
      if (mech >= 0) {
        // Locked-in: colored wireframe of the chosen machine.
        gw.setScale(1.7);
        const c = toIso(0, 0);
        gw.setPosition(cx - c.x * 1.7, 320 - c.y * 1.7);
        drawMecha(gw, 0, 0, DIR_KEYS[M_floor(time / 520) % 4], col, 1, 0, 0, S_IDLE, 0, 1, MECHS[mech].p);
      } else if (joined) {
        // Joined but still choosing: dim scanning wireframe of the cursor.
        gw.setScale(1.7);
        const c = toIso(0, 0);
        gw.setPosition(cx - c.x * 1.7, 320 - c.y * 1.7);
        drawMecha(gw, 0, 0, DIR_KEYS[M_floor(time / 520) % 4], col, 0.35, 0, 0, S_IDLE, 0, 1, MECHS[s.mi].p);
      }
      setT(ui.sel[k], mech >= 0 ? MECHS[mech].c + ' ' + MECHS[mech].n : joined ? MECHS[s.mi].c + ' ' + MECHS[s.mi].n + '  ‹ ›' : 'WAITING...');
      tint(ui.sel[k], mech >= 0 ? hex(MECHS[mech].p[1]) : '#c8ccd8');
      ui.sel[k].setPosition(cx, 386);
      // Pilot tag on a slab, M.S.B.S. header style: live usernames.
      drawLabelSlab(g, cx - 86, 137, 172, 20, col, k === my);
      setT(ui.roC[k], (k === my ? net.nameOf(k) + ' (YOU)' : net.nameOf(k)).slice(0, 14));
      tint(ui.roC[k], '#ffffff');
      ui.roC[k].setPosition(cx, 147);
    });
    // Room code, big and gold: the share moment of the lobby.
    press = 'ROOM ' + (net.roomCode || '----');
    ui.press.setPosition(W / 2, 448);
    const both = s.mj[0] >= 0 && s.mj[1] >= 0;
    const oppJoined = l && l['seat-' + (1 - my)] && l['seat-' + (1 - my)].joined;
    if (both) card = 'PREPARING BATTLE...';
    else if (!oppJoined) card = blinkOn ? 'SHARE THE LINK TO INVITE' : '';
    else card = pad ? 'A: PICK AND READY   X: NAME   B: EXIT' : tch ? 'TAP TWICE: READY   ≡: NAME   ↩: EXIT' : 'A/D: MACHINE   U: READY   O: NAME   I: EXIT';
    ui.card.setY(505);
    tint(ui.card, both ? C_gold : C_grid);
    tint(ui.press, C_gold);
  } else if (intro) {
    // Briefing (M.S.B.S. style): arcade shows a solo rival dossier centred on the CRT
    // grid; online keeps the VS split with both human machines.
    g.fS(0x01060a, 0.97);
    g.fR(0, 0, W, H);
    // Opposing half-plates: cyan wash left, rival-tinted wash right.
    g.fS(0x020e12, 0.5);
    g.fR(0, 0, W / 2, H);
    g.fS(0x12030a, 0.5);
    g.fR(W / 2, 0, W / 2, H);
    crtGrid(g, C_p1);
    const c = toIso(0, 0);
    const n = s.j;
    // The briefing must show the machines that are actually fighting. Online both seats
    // are humans whose machines were locked in the lobby, so the roster index is wrong
    // there - it would paint the rival as the CPU's first machine and my machine as the
    // local roster cursor. Read the live palettes (MECH_PALS), which resetMatch() keeps
    // in sync for both modes. The display name follows the palette's accent colour.
    const online = BOOT.mode === 'net';
    const myPal = MECH_PALS[meIdx()];
    const rivalPal = MECH_PALS[1 - meIdx()];
    const nameOfPal = (p) => {
      const hit = MECHS.find((m) => m.p[1] === p[1]);
      return hit ? hit.c + ' ' + hit.n : '';
    };
    const myName = nameOfPal(myPal) || MECHS[0].c + ' ' + MECHS[0].n;
    const rivalName = nameOfPal(rivalPal) || MECHS[s.j % MECHS.length].c + ' ' + MECHS[s.j % MECHS.length].n;
    // The arcade briefing is the rival's dossier: every machine is a recolour of the
    // same chassis, so a "your machine" side was noise. Online both seats are humans
    // and the VS split stays.
    if (online) {
      // Left wireframe: the player's machine, cyan-tinted panel.
      s.gWire.setScale(1.7);
      s.gWire.setPosition(200 - c.x * 1.7, 380 - c.y * 1.7);
      drawMecha(s.gWire, 0, 0, DIR_KEYS[M_floor(time / 520) % 4], C_p1, 1, 0, 0, S_IDLE, 0, 1, myPal);
      setT(ui.sel[0], myName);
      tint(ui.sel[0], C_p1);
      ui.sel[0].setPosition(200, 425);
    }
    // Rival wireframe: right panel online, centred as a solo dossier in the arcade.
    const rx = online ? 600 : 400;
    s.gWire2.clear();
    s.gWire2.setScale(1.7);
    s.gWire2.setPosition(rx - c.x * 1.7, 380 - c.y * 1.7);
    drawMecha(s.gWire2, 0, 0, DIR_KEYS[M_floor(time / 450) % 4], C_cpu, 1, 0, 0, S_IDLE, 0, 1, rivalPal);
    // Online there is no stage ladder, so the "Nth mission" line is meaningless there.
    big = online ? 'RIVAL ONLINE' : 'NEXT RIVAL';
    big2 = online ? 'VS' : '';
    tint(ui.big, C_gold);
    ui.big.setY(52).setScale(0.72);
    ui.big2.setPosition(W / 2, 205);
    tint(ui.big2, C_gold);
    setT(ui.sel[1], rivalName);
    tint(ui.sel[1], hex(rivalPal[1]));
    ui.sel[1].setPosition(rx, 425);
    ne = online ? ['', ''] : ['', n > 5 ? 'FINAL MISSION' : n + 'TH MISSION'];
    ui.ne[0].setPosition(W / 2, 470);
    tint(ui.ne[0], C_grid);
    ui.ne[1].setPosition(W / 2, 505);
    tint(ui.ne[1], C_gold);
  } else if (s.ph === 'over') {
    // Winner is stored as a seat ('p1'/'cpu'); online it must be compared against my seat.
    const o = s.q.v;
    const win = o === 'p1' ? 0 : o === 'cpu' ? 1 : -1;
    const won = win === (BOOT.mode === 'net' ? BOOT.myIndex : 0);
    title = win < 0 ? 'DRAW' : !won ? 'DEFEAT' : BOOT.mode === 'net' ? 'VICTORIA' : s.j > 5 ? 'PROTOCOL COMPLETE' : 'STAGE ' + s.j + ' CLEARED';
    titleColor = win < 0 ? C_bolt : won ? C_p1 : C_cpu;
    sub = 'SCORE ' + s.z + '\n' + (time > s.phS + ATTRACT_OVER_MS && blinkOn ? (won && s.j < 6 && BOOT.mode !== 'net' ? 'NEXT' : pad ? 'PRESS START' : tch ? 'TAP TWICE TO CONTINUE' : 'PRESS START') : ' ');
  } else if (s.ph === 'name') {
    title = 'NEW RECORD';
    titleColor = C_bolt;
    sub = 'SCORE ' + s.z + '\n' + initials(s.ini).split('').map((ch, k) => (k === s.ip ? '[' + ch + ']' : ' ' + ch + ' ')).join(' ') + '\n' + (pad ? 'A: NEXT' : tch ? 'TAP: NEXT' : 'W/S: LETTER  U: NEXT');
  }
  if (title) {
    drawLabelSlab(g, W / 2 - 222, 112, 444, 52, titleColor, true);
    const lines = sub.split('\n').length;
    g.fS(0x03070d, 0.88);
    g.fP([{ x: 215, y: 174 }, { x: 585, y: 174 }, { x: 568, y: 186 + lines * 16 }, { x: 232, y: 186 + lines * 16 }], true);
    g.lS(2, titleColor, 0.55);
    g.lB(250, 174, 550, 174);
    ui.sub.setY(180 + (lines * 16) / 2);
  }
  setT(ui.title, title);
  setT(ui.sub, title ? sub : '');
  setT(ui.big, big);
  setT(ui.big2, big2);
  setT(ui.vs[0], !play && s.stg === 0 ? 'PROTOCOL // ERRACODE // LAKE MARACAIBO' : '');
  ne.forEach((t, k) => setT(ui.ne[k], t));
  setT(ui.card, card);
  setT(ui.press, press);
  // Delay the wait banner so a turn that resolves in under 250 ms never flashes it.
  setT(ui.wait, play && s.wt && s.time.now - s.wtS > 250 ? s.wt : '');
  // Quit prompt overlays the wait banner slot when armed.
  if (s.qu) setT(ui.wait, pad ? 'QUIT TO MENU?  A = YES   B = NO' : tch ? 'QUIT TO MENU?  TAP TWICE = YES   ↩ = NO' : 'QUIT TO MENU?  U = YES   I = NO');
};

// Boot last: every helper above is initialised before Phaser can call create().
//
// bootGame(opts):
//   opts.parent   — DOM element id to mount into (default 'game-root')
//   opts.mode     — 'cpu' (single-player vs CPU) or 'net' (online via Playroom)
//   opts.net      — the net session from createNetSession() (net mode)
//   opts.myIndex  — which global unit index the local human controls (net seat)
//   opts.storage  — { get, set, remove } adapter (defaults to localStorage)
// Returns the Phaser.Game instance.
export function bootGame(opts = {}) {
  if (opts.storage) BOOT.storage = opts.storage;
  if (opts.mode) BOOT.mode = opts.mode;
  if (opts.net) BOOT.net = opts.net;
  if (opts.myIndex !== undefined) BOOT.myIndex = opts.myIndex;
  if (opts.debug !== undefined) BOOT.debug = opts.debug;
  if (opts.onMode) BOOT.onMode = opts.onMode;
  if (opts.onNameEdit) BOOT.onNameEdit = opts.onNameEdit;
  if (opts.onQuit) BOOT.onQuit = opts.onQuit;
  if (opts.netEnabled !== undefined) BOOT.netEnabled = opts.netEnabled;
  BOOT.ai = opts.ai || (BOOT.mode === 'net' ? null : CpuController);
  if (opts.parent) config.parent = opts.parent;
  return new Phaser.Game(config);
}

export { config };
