// Regression test: when the rival leaves mid-match, the survivor must NOT hang.
//
// Before the fix the host sat in waitBothPlans() for 60 s, recoverTurn() dropped it
// back to 'choose', and it waited another 60 s - an endless loop with no way out.
// Now the abandoned client must reach a terminal 'over' phase within seconds.
//
// Run: BASE_URL=http://localhost:4413 node tools/e2e-quit.cjs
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
    page.on('pageerror', (e) => {
      if (!e.message.includes('Framebuffer')) errors.push(`[${label}] PAGEERROR ${e.message}`);
    });
    return { ctx, page };
  };

  log('opening host (creates room)');
  const host = await makePage('host');
  await host.page.goto(`${BASE}/play?mode=net&gameId=${GAME_ID}&debug=1`, { waitUntil: 'commit' });

  let room = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const hm = /[#&?]r=R([A-Za-z0-9]+)/.exec(host.page.url());
    if (hm) { room = hm[1]; break; }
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

  let ready = false;
  for (let i = 0; i < 25; i++) {
    await sleep(800);
    const both = await Promise.all([
      host.page.evaluate(() => typeof window.__sceneInfo === 'function').catch(() => false),
      guest.page.evaluate(() => typeof window.__sceneInfo === 'function').catch(() => false),
    ]);
    if (both[0] && both[1]) { ready = true; break; }
  }
  check('both clients expose the debug hooks', ready);
  if (!ready) { await browser.close(); process.exit(1); }

  const info = async (p) => p.evaluate(() => window.__sceneInfo && window.__sceneInfo()).catch(() => null);

  // Start a real match.
  let started = false;
  for (let i = 0; i < 30; i++) {
    await guest.page.evaluate(() => window.__lobby && window.__lobby(2)).catch(() => {});
    await host.page.evaluate(() => window.__lobby && window.__lobby(0, 2)).catch(() => {});
    const [hi, gi] = await Promise.all([info(host.page), info(guest.page)]);
    if (hi && gi && hi.md === 'play' && gi.md === 'play') { started = true; break; }
    await sleep(500);
  }
  check('the match started', started);
  if (!started) { await browser.close(); process.exit(1); }

  // Put the host into a turn so it is genuinely blocked waiting for the guest's plan.
  await host.page.evaluate(() => window.__forcePlan && window.__forcePlan({ a: 'wait' })).catch(() => {});
  // handleInput() swallows all input for INTRO_MS (3200) after the match starts, so the
  // quit keys must be pressed after the intro or they are silently discarded.
  await sleep(4500);

  const beforeQuit = await info(host.page);
  log('host before the guest leaves:', JSON.stringify(beforeQuit));

  // The guest quits through the real in-game prompt: O arms it, U confirms.
  // createControls() binds keydown/keyup on window, so the events must target window.
  log('guest presses the quit prompt');
  await guest.page.evaluate(() => {
    const fire = (type, key) => window.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true }));
    fire('keydown', 'o'); fire('keyup', 'o');
    setTimeout(() => { fire('keydown', 'u'); fire('keyup', 'u'); }, 150);
  }).catch(() => {});

  // The survivor must resolve out of the wait quickly, not after a 60 s timeout.
  let rescued = false;
  let survivorInfo = null;
  const t0 = Date.now();
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    survivorInfo = await info(host.page);
    if (survivorInfo && (survivorInfo.ph === 'over' || survivorInfo.md !== 'play')) {
      rescued = true;
      break;
    }
  }
  const elapsed = Date.now() - t0;
  log(`survivor state after ${elapsed} ms:`, JSON.stringify(survivorInfo));

  check('the abandoned host left the wait loop', rescued, { ph: survivorInfo && survivorInfo.ph, md: survivorInfo && survivorInfo.md });
  check('it recovered in seconds, not the 60 s timeout', elapsed < 25000, elapsed);
  check('no fatal page errors', errors.length === 0, errors);

  await browser.close();
  if (failures) {
    log(`QUIT E2E FAIL: ${failures} assertion(s) failed`);
    process.exit(1);
  }
  log('all quit e2e checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
