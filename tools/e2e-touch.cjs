// Touch e2e: proves the game is playable on a phone (no keyboard, no mouse).
//   1. A tap on the canvas injects the confirm press (P1_1) on the same pipeline as keys.
//   2. A tap resolves the hover position BEFORE confirming: tapping the 1P row starts the
//      fight, tapping a radial category opens its column.
//   3. The in-game BACK button (P1_2 via Escape) and MENU button (P1_3 via O) live inside
//      #game-root, are visible on coarse pointers and drive the game without leaking into
//      the mouse layer.
//   4. Tapping the dial centre confirms the hovered action into the aim phase.
// Run: node tools/e2e-touch.cjs
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://localhost:4321';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[touch]', ...a);

let failures = 0;
const check = (name, cond, extra) => {
  if (cond) log('  ok   ' + name);
  else { log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); failures++; }
};

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  // Phone-shaped viewport with touch enabled: Phaser picks Device.input.touch from here and
  // the page shows its touch overlay on (pointer: coarse).
  const ctx = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('ReactDOM.render')) errors.push(m.text());
  });
  page.on('pageerror', (e) => { if (!e.message.includes('Framebuffer')) errors.push('PAGEERROR ' + e.message); });

  log('opening cpu mode on a touch device');
  await page.goto(`${BASE}/play?mode=cpu&debug=1`, { waitUntil: 'commit' });

  const info = () => page.evaluate(() => window.__sceneInfo && window.__sceneInfo()).catch(() => null);

  let ready = false;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    const r = await page.evaluate(() => typeof window.__forcePlan === 'function').catch(() => false);
    if (r) { ready = true; break; }
  }
  check('the game exposes its debug hooks', ready);
  if (!ready) { await browser.close(); process.exit(1); }

  // The Phaser canvas is letterboxed inside #game-root: tap positions are game-space
  // coordinates (800x600) mapped onto the canvas' rendered box.
  const box = await page.locator('#game-root canvas').boundingBox();
  check('the canvas is on screen', !!box && box.width > 100 && box.height > 100, box);
  if (!box) { await browser.close(); process.exit(1); }
  const tapAt = (gx, gy) => page.touchscreen.tap(box.x + (gx / 800) * box.width, box.y + (gy / 600) * box.height);

  const waitFor = async (fn, ms = 6000, step = 150) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = await fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  };

  // ---- 1. Tap on the title = confirm (P1_1): title -> mode select ----
  await tapAt(400, 300);
  const modeSel = await waitFor(async () => {
    const st = await info();
    return st && st.md === 'attract' && st.stg === 1 ? st : null;
  });
  check('a tap on the title opens the mode select', !!modeSel, modeSel && { md: modeSel.md, stg: modeSel.stg, touch: modeSel.touch });
  const afterTap = await info();
  check('the touch layer flags the scene as touch', !!afterTap && afterTap.touch === true, afterTap && afterTap.touch);

  // ---- 2. Touch overlay: inside #game-root and visible on a coarse pointer ----
  const padInRoot = await page.evaluate(() => {
    const p = document.getElementById('touch-pad');
    const r = document.getElementById('game-root');
    return !!(p && r && r.contains(p));
  });
  check('the touch pad lives inside #game-root', padInRoot);
  const padShown = await page.locator('#touch-pad').isVisible();
  check('the touch pad is visible on a touch device', padShown);

  // ---- 2b. Input legend overlay: inside #game-root, visible, and non-invasive ----
  const legend = await page.evaluate(() => {
    const l = document.getElementById('input-legend');
    const r = document.getElementById('game-root');
    if (!l || !r) return null;
    const cs = getComputedStyle(l);
    return {
      inRoot: r.contains(l),
      pe: cs.pointerEvents,
      z: cs.zIndex,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden',
      keys: l.querySelector('.input-legend__keys')?.textContent || '',
    };
  });
  check('the input legend lives inside #game-root', !!legend && legend.inRoot);
  check('the input legend is visible', !!legend && legend.visible, legend);
  check('the input legend does not block taps', !!legend && legend.pe === 'none', legend && legend.pe);
  check('the input legend lists the cabinet keys', !!legend && legend.keys.includes('WASD') && legend.keys.includes('ENTER'), legend && legend.keys);

  // ---- 2c. Pad badge: hidden by default, lights up when a gamepad connects ----
  const badgeBefore = await page.evaluate(() => {
    const b = document.getElementById('pad-badge');
    return b ? { hidden: b.hidden } : null;
  });
  check('the pad badge starts hidden', !!badgeBefore && badgeBefore.hidden === true, badgeBefore);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('gamepadconnected'));
  });
  const badgeAfter = await page.evaluate(() => {
    const b = document.getElementById('pad-badge');
    return b ? { hidden: b.hidden, text: b.textContent } : null;
  });
  check('the pad badge shows when a pad connects', !!badgeAfter && badgeAfter.hidden === false && badgeAfter.text.includes('PAD'), badgeAfter);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('gamepaddisconnected'));
  });
  const badgeOff = await page.evaluate(() => {
    const b = document.getElementById('pad-badge');
    return b ? { hidden: b.hidden } : null;
  });
  check('the pad badge hides when a pad disconnects', !!badgeOff && badgeOff.hidden === true, badgeOff);

  // ---- 3. Tap the 1P row: hover + confirm in one tap -> fight starts ----
  await tapAt(400, 322);
  const inPlay = await waitFor(async () => {
    const st = await info();
    return st && st.md === 'play' ? st : null;
  });
  check('tapping the 1P row starts the fight', !!inPlay, inPlay && { md: inPlay.md, stg: inPlay.stg });

  // ---- 4. Wait past the intro into the first choose phase ----
  // The intro gate (INTRO_MS = 3200) clears presses every frame, so a tap on a plate
  // before it expires is eaten: wait for the intro window to be over.
  const choose = await waitFor(async () => {
    const st = await info();
    return st && st.md === 'play' && st.ph === 'choose' && st.intro === false ? st : null;
  }, 12000);
  check('the fight reaches the choose phase after the intro', !!choose, choose && { ph: choose.ph, intro: choose.intro });
  if (!choose) { await browser.close(); process.exit(1); }

  // ---- 5. Tap a radial category plate: mp.col follows the tap, mp.o opens ----
  let dial = (await info()).dial;
  await tapAt(dial.x - 78, dial.y - 128); // category 0 (MOVE, top-left plate)
  const opened = await waitFor(async () => {
    const st = await info();
    return st && st.ph === 'choose' && st.mp.o === 1 && st.mp.col === 0 ? st : null;
  });
  check('tapping a category plate opens its column', !!opened, opened && opened.mp);

  // ---- 6. BACK button (P1_2 via Escape): closes the column ----
  await page.locator('#touch-back').tap();
  const closed = await waitFor(async () => {
    const st = await info();
    return st && st.mp.o === 0 ? st : null;
  });
  check('the BACK button closes the column', !!closed, closed && closed.mp);

  // ---- 7. MENU (P1_3 via O) arms the quit prompt; BACK cancels it ----
  await page.locator('#touch-menu').tap();
  const armed = await waitFor(async () => {
    const st = await info();
    return st && st.qu === 1 ? st : null;
  });
  check('the MENU button arms the quit prompt', !!armed, armed && { qu: armed.qu });
  await page.locator('#touch-back').tap();
  const disarmed = await waitFor(async () => {
    const st = await info();
    return st && st.qu === 0 ? st : null;
  });
  check('the BACK button cancels the quit prompt', !!disarmed, disarmed && { qu: disarmed.qu });

  // ---- 8. Reopen the column and confirm by tapping the dial centre -> aim ----
  dial = (await info()).dial;
  await tapAt(dial.x - 78, dial.y - 128);
  const reopened = await waitFor(async () => {
    const st = await info();
    return st && st.ph === 'choose' && st.mp.o === 1 ? st : null;
  });
  check('a tap reopens the column after a cancel', !!reopened, reopened && reopened.mp);

  dial = (await info()).dial;
  await tapAt(dial.x, dial.y); // dial centre keeps the hovered row (outside option radius)
  const aim = await waitFor(async () => {
    const st = await info();
    return st && st.ph === 'aim' ? st : null;
  });
  check('tapping the dial centre confirms the hovered action into aim', !!aim, aim && { ph: aim.ph, selA: aim.selA });

  // ---- 9. scene.padOn tracks the gamepad connection (drives the pad-aware hints) ----
  await page.evaluate(() => {
    window.dispatchEvent(new Event('gamepadconnected'));
  });
  const padOnAfterConnect = await waitFor(async () => {
    const st = await info();
    return st && st.pad === true ? st : null;
  });
  check('scene.padOn flips true on gamepadconnected', !!padOnAfterConnect, padOnAfterConnect && padOnAfterConnect.pad);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('gamepaddisconnected'));
  });
  const padOnAfterDisconnect = await waitFor(async () => {
    const st = await info();
    return st && st.pad === false ? st : null;
  });
  check('scene.padOn flips false on gamepaddisconnected', !!padOnAfterDisconnect, padOnAfterDisconnect && padOnAfterDisconnect.pad);

  check('no fatal errors', errors.length === 0, errors.slice(0, 4));

  await browser.close();
  if (failures) { log('TOUCH E2E FAIL: ' + failures + ' assertion(s) failed'); process.exit(1); }
  log('all touch e2e checks passed');
})().catch((e) => { console.error('TOUCH E2E ERROR', e); process.exit(1); });
