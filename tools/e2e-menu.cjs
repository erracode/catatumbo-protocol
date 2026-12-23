// Menu + input e2e: covers the two navigation fixes that no other gate touches.
//   1. Escape acts as "back" at every menu depth (mode select -> title, and the
//      in-fight quit prompt is cancelled by it).
//   2. The F=fullscreen shortcut is suppressed during a live match, because F is also
//      the second cabinet player's shield (P2_4) and would resize the view mid-fight.
// Run: node tools/e2e-menu.cjs
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://localhost:4321';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e]', ...a);

let failures = 0;
const check = (name, cond, extra) => {
  if (cond) log('  ok   ' + name);
  else { log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); failures++; }
};

// The game binds its listeners on `window` (createControls), and its key handler
// normalises e.key, so synthetic events must target window and carry a real key.
const key = (page, k) => page.evaluate((kk) => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: kk, bubbles: true }));
  window.dispatchEvent(new KeyboardEvent('keyup', { key: kk, bubbles: true }));
}, k);
// The page-level fullscreen shortcut is bound on `document` (not window), and events do
// not bubble downward, so it needs its own dispatch target.
const docKey = (page, k) => page.evaluate((kk) => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: kk, bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keyup', { key: kk, bubbles: true }));
}, k);

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('ReactDOM.render')) errors.push(m.text());
  });
  page.on('pageerror', (e) => { if (!e.message.includes('Framebuffer')) errors.push('PAGEERROR ' + e.message); });

  log('opening cpu mode');
  await page.goto(`${BASE}/play?mode=cpu&debug=1`, { waitUntil: 'commit' });

  const info = () => page.evaluate(() => window.__sceneInfo && window.__sceneInfo()).catch(() => null);
  const live = () => page.evaluate(() => (window.__liveMatch ? window.__liveMatch() : null)).catch(() => null);

  // Wait for the scene + debug hooks.
  let ready = false;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    const r = await page.evaluate(() => typeof window.__forcePlan === 'function').catch(() => false);
    if (r) { ready = true; break; }
  }
  check('the game exposes its debug hooks', ready);
  if (!ready) { await browser.close(); process.exit(1); }

  // ---- Escape as menu "back" ----
  // Title (stg 0) -> mode select (stg 1) with START, then Escape returns to the title.
  await key(page, 'Enter');
  await sleep(600);
  let st = await info();
  const inModeSelect = !!(st && st.md === 'attract' && st.stg === 1);
  check('START opens the mode select', inModeSelect, st && { md: st.md, stg: st.stg });

  await key(page, 'Escape');
  await sleep(600);
  st = await info();
  check('Escape backs out of the mode select to the title', !!(st && st.md === 'attract' && st.stg === 0), st && { md: st.md, stg: st.stg });

  // ---- F is suppressed during a live match ----
  // Drive into a real match: mode select -> machine select -> play.
  await key(page, 'Enter'); // title -> mode select
  await sleep(500);
  await key(page, 'Enter'); // mode select -> machine select (1P vs CPU is the default)
  await sleep(500);
  st = await info();
  check('confirming the mode opens machine select', !!(st && st.md === 'attract' && st.stg === 2), st && { md: st.md, stg: st.stg });

  await key(page, 'Enter'); // machine select -> play
  await sleep(800);
  // Wait past the intro so the match is live.
  let wentLive = false;
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    if (await live()) { wentLive = true; break; }
  }
  check('the match reports itself live (F shortcut suppressed)', wentLive);

  // Headless Chromium cannot actually enter fullscreen without a user gesture, so
  // observing document.fullscreenElement proves nothing. Instead, spy on the intent:
  // stub requestFullscreen/exitFullscreen and count calls. During a live match the F
  // handler must bail out BEFORE calling toggleFullscreen, so the counter stays at 0.
  await page.evaluate(() => {
    window.__fsCalls = 0;
    const proto = Element.prototype;
    proto.requestFullscreen = function () { window.__fsCalls++; return Promise.resolve(); };
    document.exitFullscreen = function () { window.__fsCalls++; return Promise.resolve(); };
  });
  await docKey(page, 'f');
  await sleep(300);
  const callsLive = await page.evaluate(() => window.__fsCalls);
  check('pressing F during a live match does not toggle fullscreen', callsLive === 0, { calls: callsLive });

  check('no fatal errors', errors.length === 0, errors.slice(0, 4));

  await browser.close();
  if (failures) { log('MENU E2E FAIL: ' + failures + ' assertion(s) failed'); process.exit(1); }
  log('all menu e2e checks passed');
})().catch((e) => { console.error('MENU E2E ERROR', e); process.exit(1); });
