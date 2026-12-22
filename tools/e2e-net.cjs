// Integration test: host creates a room, guest joins, both lock a machine, and they
// play several turns. Verifies the net protocol end to end: lobby handshake, match
// start on BOTH clients, per-turn HP/position parity, and no fatal errors.
//
// Run: BASE_URL=http://localhost:4413 node tools/e2e-net.cjs
const { chromium } = require('playwright');

const GAME_ID = process.env.GAME_ID || '9zfQpYpu1MrPWjldLTfD';
const BASE = process.env.BASE_URL || 'http://localhost:4321';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e]', ...a);

let failures = 0;
const check = (name, cond, extra) => {
  if (cond) log('  ok   ' + name);
  else {
    failures++;
    log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''));
  }
};

(async () => {
  const browser = await chromium.launch();
  const errors = [];

  const makePage = async (label) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('console', (m) => {
      const t = m.text();
      if (t.startsWith('[net]')) console.log(`  [${label}] ${t}`);
      if (m.type() === 'error' && !t.includes('ReactDOM.render')) errors.push(`[${label}] ${t}`);
    });
    page.on('pageerror', (e) => {
      if (!e.message.includes('Framebuffer')) errors.push(`[${label}] PAGEERROR ${e.message}`);
    });
    return { ctx, page };
  };

  log('opening host (creates room)');
  const host = await makePage('host');
  await host.page.goto(`${BASE}/play?mode=net&gameId=${GAME_ID}&debug=1`, { waitUntil: 'commit' });
  // Playroom writes the room code into the URL hash as `#r=R<code>`; the leading `R`
  // is a display prefix, so the canonical code (what `?r=` must carry) excludes it.
  let room = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const hm = /[#&?]r=R([A-Za-z0-9]+)/.exec(host.page.url());
    if (hm) {
      room = hm[1];
      break;
    }
  }
  if (!room) {
    log('FAILED: no room code', host.page.url());
    await browser.close();
    process.exit(1);
  }
  log('room:', room);

  log('opening guest (joins room)');
  const guest = await makePage('guest');
  await guest.page.goto(`${BASE}/play?mode=net&gameId=${GAME_ID}&r=${room}&debug=1`, { waitUntil: 'commit' });

  // Wait for both canvases + debug hooks.
  let ready = false;
  for (let i = 0; i < 25; i++) {
    await sleep(800);
    const both = await Promise.all([
      host.page.evaluate(() => typeof window.__forcePlan === 'function').catch(() => false),
      guest.page.evaluate(() => typeof window.__forcePlan === 'function').catch(() => false),
    ]);
    if (both[0] && both[1]) {
      ready = true;
      break;
    }
  }
  check('both clients expose the debug hooks', ready);
  if (!ready) {
    await browser.close();
    process.exit(1);
  }

  const info = async (p) => p.evaluate(() => window.__sceneInfo && window.__sceneInfo()).catch(() => null);

  // Lobby: both seats lock a machine; the host fires the start signal automatically.
  // The host also seeds the guest's seat so a single-context run cannot deadlock. The
  // seed is local, so the 250 ms lobby poll can overwrite it before the guest's own
  // confirmMech propagates - re-nudge on every poll instead of relying on one shot.
  log('lobby: confirming machines');
  let started = false;
  let hi = null;
  let gi = null;
  for (let i = 0; i < 30; i++) {
    await guest.page.evaluate(() => window.__lobby && window.__lobby(2)).catch(() => {});
    await host.page.evaluate(() => window.__lobby && window.__lobby(0, 2)).catch(() => {});
    await sleep(700);
    hi = await info(host.page);
    gi = await info(guest.page);
    if (hi && gi && hi.md === 'play' && gi.md === 'play') {
      started = true;
      break;
    }
  }
  check('the match started on both clients', started, { host: hi && hi.md, guest: gi && gi.md });
  if (!started) {
    if (errors.length) errors.forEach((e) => log('   ' + e));
    await browser.close();
    process.exit(1);
  }

  // Play several turns with a deterministic wait plan on both seats.
  const turns = [];
  for (let t = 0; t < 4; t++) {
    await host.page.evaluate(() => window.__forcePlan && window.__forcePlan({ a: 'wait' })).catch(() => {});
    await guest.page.evaluate(() => window.__forcePlan && window.__forcePlan({ a: 'wait' })).catch(() => {});
    // Let the host resolve + broadcast, then the guest replay.
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      const a = await info(host.page);
      const b = await info(guest.page);
      if (a && b && a.rt > t && b.rt > t) break;
    }
    const a = await info(host.page);
    const b = await info(guest.page);
    turns.push({ host: a, guest: b });
    log(`after turn ${t}: host rt=${a && a.rt} hp=${a && a.hp} | guest rt=${b && b.rt} hp=${b && b.hp}`);
  }

  const last = turns[turns.length - 1];
  check(
    'both clients advanced their turn counter',
    !!(last && last.host && last.guest && last.host.rt > 0 && last.host.rt === last.guest.rt),
    { host: last && last.host && last.host.rt, guest: last && last.guest && last.guest.rt }
  );
  check(
    'HP stays in sync across every resolved turn',
    turns.every((s) => s.host && s.guest && JSON.stringify(s.host.hp) === JSON.stringify(s.guest.hp)),
    turns.map((s) => ({ h: s.host && s.host.hp, g: s.guest && s.guest.hp }))
  );
  check(
    'unit positions stay in sync',
    turns.every(
      (s) =>
        s.host &&
        s.guest &&
        JSON.stringify(s.host.us.map((u) => [u.x, u.y, u.fc])) ===
          JSON.stringify(s.guest.us.map((u) => [u.x, u.y, u.fc]))
    )
  );
  check('no fatal errors', errors.length === 0, errors);

  // Idle guard in net must auto-pass, never reset the scene. A local resetMatch() would
  // drop only THIS client to attract while the rival keeps playing, desyncing the room.
  log('idle: forcing the guard on the guest');
  const beforeIdle = await info(guest.page);
  await guest.page.evaluate(() => window.__forceIdle && window.__forceIdle()).catch(() => {});
  // The guard fires on the next update and submits a wait plan. The host must also plan
  // for the turn to resolve, so drive it too - the point is that the idle guest still
  // contributes a plan and stays in the room instead of dropping to attract.
  let idleOk = false;
  let afterIdle = null;
  for (let i = 0; i < 24; i++) {
    await host.page.evaluate(() => window.__forcePlan && window.__forcePlan({ a: 'wait' })).catch(() => {});
    await sleep(500);
    afterIdle = await info(guest.page);
    // Still in play (not dropped to attract) and the turn advanced.
    if (afterIdle && afterIdle.md === 'play' && beforeIdle && afterIdle.rt > beforeIdle.rt) {
      idleOk = true;
      break;
    }
  }
  check(
    'an idle online player auto-passes instead of dropping the room',
    idleOk,
    { before: beforeIdle && { md: beforeIdle.md, rt: beforeIdle.rt }, after: afterIdle && { md: afterIdle.md, rt: afterIdle.rt } }
  );

  // Lobby machine picks must survive into the fight. Each client locks a DIFFERENT
  // machine; resetMatch() used to overwrite the rival's palette with the CPU roster,
  // so every online opponent was repainted as the first machine.
  // MECH_PALS is indexed by GLOBAL unit index, so both clients must agree on the pair
  // in the same order (perspective is handled by myIndex, not by reordering palettes).
  const hostPals = await host.page.evaluate(() => window.__sceneInfo().pals).catch(() => null);
  const guestPals = await guest.page.evaluate(() => window.__sceneInfo().pals).catch(() => null);
  log('host pals:', JSON.stringify(hostPals), 'guest pals:', JSON.stringify(guestPals));
  check(
    'the two machines are distinct (rival is not the CPU roster default)',
    !!(hostPals && guestPals) && hostPals[0] !== hostPals[1] && guestPals[0] !== guestPals[1],
    { host: hostPals, guest: guestPals }
  );
  check(
    'both clients agree on the pair of machines',
    !!(hostPals && guestPals) && hostPals[0] === guestPals[0] && hostPals[1] === guestPals[1],
    { host: hostPals, guest: guestPals }
  );

  // Rematch: ending an online match must return to the lobby, not a dead title screen.
  // Drive it through the real end-of-match path by forcing a win and confirming.
  log('rematch: ending the match');
  await host.page.evaluate(() => window.__forceEnd && window.__forceEnd()).catch(() => {});
  await guest.page.evaluate(() => window.__forceEnd && window.__forceEnd()).catch(() => {});
  await sleep(1200);
  // Both clients must reach the 'over' screen, then confirming returns to the lobby.
  await host.page.evaluate(() => {
    const fire = (t, k) => window.dispatchEvent(new KeyboardEvent(t, { key: k, bubbles: true }));
    fire('keydown', 'u'); fire('keyup', 'u');
  }).catch(() => {});
  await guest.page.evaluate(() => {
    const fire = (t, k) => window.dispatchEvent(new KeyboardEvent(t, { key: k, bubbles: true }));
    fire('keydown', 'u'); fire('keyup', 'u');
  }).catch(() => {});

  let backToLobby = false;
  let hLobby = null;
  let gLobby = null;
  for (let i = 0; i < 20; i++) {
    await sleep(600);
    hLobby = await host.page.evaluate(() => window.__sceneInfo && window.__sceneInfo()).catch(() => null);
    gLobby = await guest.page.evaluate(() => window.__sceneInfo && window.__sceneInfo()).catch(() => null);
    // stg 3 is the online machine-select lobby.
    if (hLobby && gLobby && hLobby.md === 'attract' && gLobby.md === 'attract' && hLobby.stg === 3 && gLobby.stg === 3) {
      backToLobby = true;
      break;
    }
  }
  log('after rematch confirm: host', hLobby && hLobby.md + '/stg' + hLobby.stg, 'guest', gLobby && gLobby.md + '/stg' + gLobby.stg);
  check('both clients returned to the lobby for a rematch', backToLobby, {
    host: hLobby && hLobby.md + '/stg' + hLobby.stg,
    guest: gLobby && gLobby.md + '/stg' + gLobby.stg,
  });

  await browser.close();
  if (failures) {
    log(`NET E2E FAIL: ${failures} assertion(s) failed`);
    process.exit(1);
  }
  log('all net e2e checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
