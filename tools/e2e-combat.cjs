// Combat integration test: starts a real online match, forces grab and clash
// scenarios, and asserts both clients stay in sync (HP + positions) after resolution.
// Run: node tools/e2e-combat.cjs
const { chromium } = require('playwright');

const GAME_ID = process.env.GAME_ID || '9zfQpYpu1MrPWjldLTfD';
const BASE = process.env.BASE_URL || 'http://localhost:4321';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e]', ...a);

let failures = 0;
const check = (name, cond, extra) => {
  if (cond) log('  ok   ' + name);
  else { log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); failures++; }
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
    page.on('pageerror', (e) => { if (!e.message.includes('Framebuffer')) errors.push(`[${label}] PAGEERROR ${e.message}`); });
    return { ctx, page };
  };

  log('opening host');
  const host = await makePage('host');
  await host.page.goto(`${BASE}/play?mode=net&gameId=${GAME_ID}&debug=1`, { waitUntil: 'commit' });
  // Room code lives in the URL hash as `#r=R<code>`; the leading `R` is a
  // display prefix and must be stripped before passing it as `?r=`.
  let room = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const hm = /[#&?]r=R([A-Za-z0-9]+)/.exec(host.page.url());
    if (hm) { room = hm[1]; break; }
  }
  if (!room) { log('FAILED no room', host.page.url()); await browser.close(); process.exit(1); }
  log('room:', room);

  const guest = await makePage('guest');
  await guest.page.goto(`${BASE}/play?mode=net&gameId=${GAME_ID}&r=${room}&debug=1`, { waitUntil: 'commit' });
  await sleep(5000);

  const info = async (p) => p.evaluate(() => window.__sceneInfo && window.__sceneInfo()).catch(() => null);

  // Wait for the debug hooks (they only exist once create() ran with ?debug=1).
  let ready = false;
  for (let i = 0; i < 20; i++) {
    const r = await Promise.all([
      host.page.evaluate(() => typeof window.__forcePlan === 'function').catch(() => false),
      guest.page.evaluate(() => typeof window.__forcePlan === 'function').catch(() => false),
    ]);
    if (r[0] && r[1]) { ready = true; break; }
    await sleep(800);
  }
  check('both clients expose the debug hooks', ready);
  if (!ready) { await browser.close(); process.exit(1); }

  // --- Start the match for real: both seats lock a machine, host fires the start ---
  // __lobby(mine, theirs) confirms our machine and, on the host, seeds the rival seat
  // and nudges tryStart(). The seeding is local, so the lobby subscription (250 ms)
  // can overwrite mj[1] before the guest's own confirmMech propagates through the
  // shared state - re-nudge every iteration instead of betting on one shot.
  let started = false;
  for (let i = 0; i < 60; i++) {
    await guest.page.evaluate(() => window.__lobby && window.__lobby(1)).catch(() => {});
    await host.page.evaluate(() => window.__lobby && window.__lobby(0, 1)).catch(() => {});
    const [hi, gi] = await Promise.all([info(host.page), info(guest.page)]);
    if (hi && gi && hi.md === 'play' && gi.md === 'play') { started = true; break; }
    await sleep(500);
  }
  check('both clients entered the fight', started, JSON.stringify(await info(host.page)));
  if (!started) { await browser.close(); process.exit(1); }

  const force = async (p, units, plan) => {
    await p.evaluate(({ units, plan }) => {
      if (window.__forceState) window.__forceState(units);
      if (window.__forcePlan) window.__forcePlan(plan);
    }, { units, plan }).catch(() => {});
  };

  // Wait until both clients can accept a plan. In net mode the first turns have no
  // turn clock (turnMs() is 0 while rt <= 4), so the guest sits in 'resolve' waiting
  // for the host instead of reaching 'choose' — both states are lockable.
  const waitChoose = async (maxMs = 20000) => {
    const lockable = (i) => i && (i.ph === 'choose' || i.ph === 'resolve');
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const [hi, gi] = await Promise.all([info(host.page), info(guest.page)]);
      if (lockable(hi) && lockable(gi)) return true;
      await sleep(200);
    }
    return false;
  };

  // Poll both pages; answer whichever sub-round UI is up, per seat.
  const answerSubRounds = async (rounds, opts = {}) => {
    const { hostThrow = 'E', guestThrow = 'E', hostClash = 'thrust', guestClash = 'feint' } = opts;
    for (let k = 0; k < rounds; k++) {
      const [hi, gi] = await Promise.all([info(host.page), info(guest.page)]);
      if (hi && hi.ph === 'throw') await host.page.evaluate((d) => window.__forceThrow && window.__forceThrow(d), hostThrow).catch(() => {});
      if (gi && gi.ph === 'throw') await guest.page.evaluate((d) => window.__forceThrow && window.__forceThrow(d), guestThrow).catch(() => {});
      if (hi && hi.ph === 'clash') await host.page.evaluate((p) => window.__forceClash && window.__forceClash(p), hostClash).catch(() => {});
      if (gi && gi.ph === 'clash') await guest.page.evaluate((p) => window.__forceClash && window.__forceClash(p), guestClash).catch(() => {});
      await sleep(300);
    }
  };

  // --- Scenario 1: GRAB (host grabs guest; host must pick the throw direction) ---
  log('=== GRAB scenario ===');
  check('grab: both clients reached the choose phase', await waitChoose());
  await force(host.page, [{ x: 5, y: 10, fc: 'E' }, { x: 6, y: 10, fc: 'W' }], { a: 'grab', d: 'E' });
  await force(guest.page, [{ x: 5, y: 10, fc: 'E' }, { x: 6, y: 10, fc: 'W' }], { a: 'wait' });
  await answerSubRounds(30, { hostThrow: 'E' });
  await sleep(2500);
  let hi = await info(host.page), gi = await info(guest.page);
  log('after grab: host', JSON.stringify(hi), '| guest', JSON.stringify(gi));
  check('grab: HP in sync', !!hi && !!gi && JSON.stringify(hi.hp) === JSON.stringify(gi.hp), `${hi && hi.hp} vs ${gi && gi.hp}`);
  check('grab: positions in sync', !!hi && !!gi && JSON.stringify(hi.us) === JSON.stringify(gi.us), `${JSON.stringify(hi && hi.us)} vs ${JSON.stringify(gi && gi.us)}`);
  check('grab: the throw actually damaged the rival', !!hi && hi.hp[1] < 160, hi && JSON.stringify(hi.hp));

  // --- Scenario 2: CLASH (both vslash toward each other, different picks) ---
  log('=== CLASH scenario ===');
  check('clash: both clients reached the choose phase', await waitChoose());
  await force(host.page, [{ x: 4, y: 10, fc: 'E' }, { x: 6, y: 10, fc: 'W' }], { a: 'vslash', d: 'E' });
  await force(guest.page, [{ x: 4, y: 10, fc: 'E' }, { x: 6, y: 10, fc: 'W' }], { a: 'vslash', d: 'W' });
  await answerSubRounds(30, { hostClash: 'thrust', guestClash: 'feint' });
  await sleep(2500);
  hi = await info(host.page); gi = await info(guest.page);
  log('after clash: host', JSON.stringify(hi), '| guest', JSON.stringify(gi));
  check('clash: HP in sync', !!hi && !!gi && JSON.stringify(hi.hp) === JSON.stringify(gi.hp), `${hi && hi.hp} vs ${gi && gi.hp}`);
  check('clash: positions in sync', !!hi && !!gi && JSON.stringify(hi.us) === JSON.stringify(gi.us), `${JSON.stringify(hi && hi.us)} vs ${JSON.stringify(gi && gi.us)}`);
  check('clash: the loser took damage', !!hi && (hi.hp[0] < 160 || hi.hp[1] < 160), hi && JSON.stringify(hi.hp));

  check('no fatal page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  await browser.close();
  if (failures) { log('E2E FAIL: ' + failures + ' assertion(s) failed'); process.exit(1); }
  log('all combat e2e assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });
