// Smoke the landing page: scroll through the story, assert the zone overlays and HUD
// label actually advance (guards the cached-DOM optimisation in updateScrollStory).
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://localhost:4413';
let failures = 0;
const check = (n, c, x) => {
  if (c) console.log('  ok   ' + n);
  else {
    failures++;
    console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + JSON.stringify(x) : ''));
  }
};

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('ReactDOM.render')) errors.push(m.text());
  });

  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForTimeout(3500);

  const sample = async () => {
    return page.evaluate(() => ({
      label: (document.getElementById('hud-stage-label') || {}).textContent,
      active: Array.from(document.querySelectorAll('.zone-copy'))
        .filter((e) => e.classList.contains('is-active'))
        .map((e) => e.dataset.stop),
      bar: (document.getElementById('scroll-progress-bar') || {}).style?.width,
      scrollable: document.documentElement.scrollHeight - window.innerHeight,
    }));
  };

  const top = await sample();
  check('landing has scrollable height', top.scrollable > 1000, top.scrollable);
  check('a HUD stage label is rendered', !!top.label, top.label);
  check('exactly one zone overlay is active at rest', top.active.length === 1, top.active);

  const seen = new Set();
  const labels = [];
  const zoneCounts = [];
  const max = top.scrollable;
  for (let f = 0; f <= 10; f++) {
    await page.evaluate((y) => window.scrollTo(0, y), Math.round((max * f) / 10));
    await page.waitForTimeout(650);
    const s = await sample();
    labels.push(s.label);
    zoneCounts.push(s.active.length);
    s.active.forEach((a) => seen.add(a));
    if (s.bar) {
      const pct = parseFloat(s.bar);
      const expect = (f / 10) * 100;
      if (Math.abs(pct - expect) > 12) {
        failures++;
        console.log(`  FAIL progress bar at step ${f}: ${pct}% vs expected ~${expect}%`);
      }
    }
  }

  check('zone overlays advanced through several stops', seen.size >= 3, [...seen]);
  check('HUD label changed while scrolling', new Set(labels).size >= 3, labels);
  check('exactly one zone active at every step', zoneCounts.every((n) => n === 1), zoneCounts);
  check('no page errors', errors.length === 0, errors);

  await browser.close();
  if (failures) {
    console.log('LANDING FAIL: ' + failures);
    process.exit(1);
  }
  console.log('all landing checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
