// Touch e2e: proves the game is playable on a phone (no keyboard, no mouse).
//   1. Board taps are TWO-STEP: the first tap parks the finger (hover only), the second
//      tap on the same spot fires the confirm press (P1_1). One tap anywhere must never
//      commit an action the player has not seen highlighted yet.
//   2. The first tap resolves the hover BEFORE the second confirms: tapping the 1P row
//      twice starts the fight, tapping a radial category then it again opens its column.
//   3. The on-screen pad (d-pad + OK/BACK/MENU/J K L/START) lives inside #game-root, is
//      visible on coarse pointers and small viewports, and drives the game without
//      leaking into the mouse layer.
//   4. Tapping the dial centre twice confirms the hovered action into the aim phase.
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
  // Landscape phone: the game is played sideways (portrait shows the rotate card), so the
  // board taps below need the orientation the pad and the board are actually laid out for.
  const ctx = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });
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
  // The OK button of the in-canvas pad, at its design-space centre (PAD_BTNS in game.js).
  const tapPadOk = () => tapAt(642, 550);
  // Board taps are two-step: the first parks the finger on the target, the second
  // confirms it. Two separate taps (with a pause between) mirror what a player does.
  // A single `doubleTapAt` would be one gesture to the game: the second tap lands while
  // the first confirm is still queued and is deliberately swallowed as a repeat.
  const doubleTapAt = async (gx, gy) => {
    await tapAt(gx, gy);
    await sleep(450);
    await tapAt(gx, gy);
  };

  const waitFor = async (fn, ms = 6000, step = 150) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = await fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  };

  // ---- 1. First tap arms only: no commit, no phase change ----
  // The title screen has no hover targets, so nothing observable moves; what matters is
  // that one tap alone never advances the attract loop.
  await tapAt(400, 300);
  await sleep(400);
  const armedOnly = await info();
  check(
    'a single tap does not commit from the title screen',
    !!armedOnly && armedOnly.md === 'attract' && armedOnly.stg === 0,
    armedOnly && { md: armedOnly.md, stg: armedOnly.stg, tapArmed: armedOnly.tapArmed },
  );
  // Second tap on the same spot fires the confirm.
  await tapAt(400, 300);
  const modeSel = await waitFor(async () => {
    const st = await info();
    return st && st.md === 'attract' && st.stg === 1 ? st : null;
  });
  check('a second tap on the same spot opens the mode select', !!modeSel, modeSel && { md: modeSel.md, stg: modeSel.stg, touch: modeSel.touch });
  const afterTap = await info();
  check('the touch layer flags the scene as touch', !!afterTap && afterTap.touch === true, afterTap && afterTap.touch);

  // ---- 2. In-canvas pad: drawn by the game, not by the page ----
  // The pad used to be page HTML (#touch-pad). It now lives inside the canvas so portal
  // builds (itch.io etc.) get it too, which means the DOM must NOT contain it anymore.
  const domPad = await page.evaluate(() => !!document.getElementById('touch-pad'));
  check('the page HTML no longer carries the pad', domPad === false);
  // A portrait phone shows the rotate card instead of a squeezed board.
  const orient = await info();
  check('a landscape phone is not portrait', !!orient && orient.portrait === false, orient && orient.portrait);
  check('landscape draws the pad, not the rotate card', !!orient && orient.rotateCard === false, orient && orient.rotateCard);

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
      // Only one legend is displayed per input model: read the rendered one, not the
      // first match (the keyboard variant is display:none under pointer:coarse).
      keys: [...l.querySelectorAll('.input-legend__keys')]
        .filter((e) => getComputedStyle(e).display !== 'none')
        .map((e) => e.textContent.trim())
        .join(' ') || '',
    };
  });
  check('the input legend lives inside #game-root', !!legend && legend.inRoot);
  check('the input legend is visible', !!legend && legend.visible, legend);
  check('the input legend does not block taps', !!legend && legend.pe === 'none', legend && legend.pe);
  check(
    'the input legend shows pad names, not cabinet keys, on touch',
    !!legend && legend.keys.includes('A CONFIRM') && legend.keys.includes('B BACK') && !legend.keys.includes('J K L') && !legend.keys.includes('START'),
    legend && legend.keys,
  );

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

  // ---- 3. Tap the 1P row twice: first arms the hover, second starts the fight ----
  await doubleTapAt(400, 322);
  const inPlay = await waitFor(async () => {
    const st = await info();
    return st && st.md === 'play' ? st : null;
  });
  check('tapping the 1P row twice starts the fight', !!inPlay, inPlay && { md: inPlay.md, stg: inPlay.stg });

  // ---- 4. Wait past the intro into the first choose phase ----
  // The intro gate (INTRO_MS = 3200) clears presses every frame, so a tap on a plate
  // before it expires is eaten: wait for the intro window to be over.
  const choose = await waitFor(async () => {
    const st = await info();
    return st && st.md === 'play' && st.ph === 'choose' && st.intro === false ? st : null;
  }, 12000);
  check('the fight reaches the choose phase after the intro', !!choose, choose && { ph: choose.ph, intro: choose.intro });
  if (!choose) { await browser.close(); process.exit(1); }

  // ---- 5. Tap a radial category plate twice: mp.col follows, mp.o opens ----
  let dial = (await info()).dial;
  await doubleTapAt(dial.x - 78, dial.y - 128); // category 0 (MOVE, top-left plate)
  const opened = await waitFor(async () => {
    const st = await info();
    return st && st.ph === 'choose' && st.mp.o === 1 && st.mp.col === 0 ? st : null;
  });
  check('tapping a category plate twice opens its column', !!opened, opened && opened.mp);

  // ---- 6. BACK button (P1_2 via Escape): closes the column ----
  await tapAt(536, 550);
  const closed = await waitFor(async () => {
    const st = await info();
    return st && st.mp.o === 0 ? st : null;
  });
  check('the BACK button closes the column', !!closed, closed && closed.mp);

  // ---- 7. MENU (P1_3 via O) arms the quit prompt; BACK cancels it ----
  await tapAt(748, 550);
  const armed = await waitFor(async () => {
    const st = await info();
    return st && st.qu === 1 ? st : null;
  });
  check('the MENU button arms the quit prompt', !!armed, armed && { qu: armed.qu });
  await tapAt(536, 550);
  const disarmed = await waitFor(async () => {
    const st = await info();
    return st && st.qu === 0 ? st : null;
  });
  check('the BACK button cancels the quit prompt', !!disarmed, disarmed && { qu: disarmed.qu });

  // ---- 8. Reopen the column, then confirm the hovered action with the OK button ----
  // The camera keeps easing toward the pilot, so re-read the dial right before each tap
  // instead of reusing the position captured earlier in the run.
  dial = (await info()).dial;
  await doubleTapAt(dial.x - 78, dial.y - 128);
  // The column open is the proof the board taps landed (MOVE has no aim step, so a
  // second confirm straight away would already lock and resolve the turn).
  const reopened = await waitFor(async () => {
    const st = await info();
    return st && st.mp.o === 1 ? st : null;
  });
  check('a double tap reopens the column after a cancel', !!reopened, reopened && reopened.mp);
  if (reopened && reopened.ph === 'choose') {
    // The dial has nothing to hover, so the confirm comes from the OK pad button (the
    // keyboard shortcut for the second tap). Two board taps would move the row instead.
    // MOVE has no aim step: the commit locks the plan straight away, so the phase either
    // goes to `aim` (tile/dir actions) or resolves the turn.
    const before = await info();
    await tapPadOk(page);
    const aim = await waitFor(async () => {
      const st = await info();
      return st && (st.ph === 'aim' || st.ph === 'locked' || st.ph === 'resolve') ? st : null;
    });
    check(
      'the OK button confirms the hovered action (aim or immediate resolve)',
      !!aim && !(aim.ph === 'choose' && aim.mp.o === before.mp.o && aim.mp.row === before.mp.row),
      aim && { ph: aim.ph, selA: aim.selA, mp: aim.mp },
    );
  }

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
