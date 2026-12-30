// End-to-end: the in-canvas pad must drive a real match on a landscape phone.
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:4413';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (ok, msg, extra) => {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}${extra ? ' -> ' + extra : ''}`);
};

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(BASE + '/play?debug=1', { waitUntil: 'load' });
  await page.waitForTimeout(2000);

  const rect = await page.evaluate(() => {
    const c = document.querySelector('#game-root canvas');
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const at = (dx, dy) => ({
    x: rect.x + dx * (rect.w / 800),
    y: rect.y + dy * (rect.h / 600),
  });
  const st = () => page.evaluate(() => window.__sceneInfo());
  const tap = async (dx, dy, wait = 450) => {
    const p = at(dx, dy);
    await page.touchscreen.tap(p.x, p.y);
    await sleep(wait);
  };

  const px = (80 * rect.w) / 800;
  check(px >= 44, `touch targets >= 44 CSS px`, `${px.toFixed(1)}px`);

  const s0 = await st();
  check(s0.touch === true, 'device is detected as touch');
  check(s0.md === 'attract' && s0.stg === 0, 'starts on the title', `${s0.md}/${s0.stg}`);

  await tap(674, 518); // OK
  const s1 = await st();
  check(s1.stg === 1, 'OK opens mode select', `stg=${s1.stg}`);

  await tap(674, 518); // OK again: pick 1P vs CPU
  await sleep(900);
  const s2 = await st();
  check(s2.md === 'play', 'OK starts the match', `md=${s2.md}`);

  // The stage intro swallows input until it finishes: wait it out before driving the dial.
  for (let i = 0; i < 40; i++) {
    if (!(await st()).intro) break;
    await sleep(200);
  }
  const ready = await st();
  check(ready.intro === false, 'stage intro finished', `ph=${ready.ph}`);

  // In S_CHOOSE with the column closed, U/L and R/D switch CATEGORY (not row), and OK
  // opens the highlighted column. Then U/D walks the rows and OK aims.
  const before = await st();
  await tap(180, 490, 600); // d-pad right -> next category
  const after = await st();
  check(
    after.mp.col !== before.mp.col,
    'd-pad changes the radial menu category',
    `col ${before.mp.col} -> ${after.mp.col}`,
  );

  await tap(674, 518, 800); // OK opens the column
  const opened = await st();
  check(!!opened.mp.o === true, 'OK opens the action column', `o=${opened.mp.o}`);

  await tap(118, 434, 700); // d-pad up walks the row
  const rowed = await st();
  check(
    rowed.mp.row !== opened.mp.row || rowed.selA !== opened.selA,
    'd-pad moves inside the column',
    `row ${opened.mp.row} -> ${rowed.mp.row}`,
  );

  await tap(674, 518, 900); // OK confirms -> aim
  const s3 = await st();
  check(
    ['aim', 'locked', 'resolve'].includes(s3.ph),
    'OK confirms the selected action',
    `ph=${s3.ph}`,
  );

  check(errs.length === 0, 'no page errors', errs.join(' | ') || 'none');
  await ctx.close();

  // Portrait must show the rotate card and NOT the pad.
  const pctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const ppage = await pctx.newPage();
  await ppage.goto(BASE + '/play', { waitUntil: 'load' });
  await ppage.waitForTimeout(1800);
  await ppage.screenshot({ path: 'C:\\Users\\Jesus\\AppData\\Local\\Temp\\opencode\\rotate-card.png' });
  await pctx.close();

  // Desktop must have no pad at all.
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const dpage = await dctx.newPage();
  await dpage.goto(BASE + '/play?debug=1', { waitUntil: 'load' });
  await dpage.waitForTimeout(1800);
  const ds = await dpage.evaluate(() => window.__sceneInfo());
  check(ds.touch === false, 'desktop is not treated as touch');
  await dctx.close();

  await browser.close();
  console.log(fails ? `\n${fails} check(s) failed` : '\nall pad checks passed');
  process.exit(fails ? 1 : 0);
})();
