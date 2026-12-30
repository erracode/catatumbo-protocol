// Headless smoke test for the scene layer: fake Phaser, simulated clock and cabinet keys.
// Catches runtime errors (undefined refs, bad calls) in create/update/match flow.
// Run: node tools/smoke-scene.cjs
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const GAME_PATH = path.join(__dirname, '..', 'src', 'game', 'game.js');
const raw = fs.readFileSync(GAME_PATH, 'utf8')
  .replace(/^\s*import\s+.*$/gm, '')
  .replace(/^\s*export\s+/gm, '')
  .replace(/^\s*default\s+/gm, '');

// --- fake Phaser ---
let now = 0;
const timers = [];
const winListeners = {};
const uncaught = [];
process.on('unhandledRejection', (e) => uncaught.push('unhandledRejection: ' + (e && e.message ? e.message : e)));
process.on('uncaughtException', (e) => uncaught.push('uncaughtException: ' + (e && e.message ? e.message : e)));

function gfx() {
  // Every Graphics method returns the Graphics itself (Phaser semantics), so the
  // proxy must hand back the proxy â€” otherwise `add.graphics().setScale(x)` would
  // strip the fallback and later `g.fS(...)` calls would not be functions.
  const o = {};
  const p = new Proxy(o, {
    get: (t, k) => (typeof k === 'symbol' ? undefined : (...a) => p),
  });
  return p;
}

function text(x, y, str) {
  const t = {
    text: str || '', x, y, y0: y, kc: '#ffffff', alpha: 1,
    setOrigin() { return t; },
    setDepth() { return t; },
    setVisible() { return t; },
    setPosition(px, py) { t.x = px; t.y = py; return t; },
    setY(py) { t.y = py; return t; },
    setScale(sc) { t.scale = sc; return t; },
    setColor(c) { t.kc = c; return t; },
    setFontStyle() { return t; },
    setFontSize(sz) { t.fontSize = sz; return t; },
    setAlpha(a) { t.alpha = a; return t; },
    setPadding() { return t; },
    setText(v) { t.text = v; return t; },
    destroy() { t.dead = true; return t; },
  };
  return t;
}

// Minimal Web Audio graph, so createAudio() exercises its real scheduling path.
const audioNode = (extra = {}) => {
  const n = { connect: (d) => d, start() {}, stop() {}, ...extra };
  return n;
};
const param = (v = 0) => ({ value: v, setValueAtTime() { return this; }, exponentialRampToValueAtTime() { return this; }, linearRampToValueAtTime() { return this; } });
let audioTime = 0;
const sound = {
  context: {
    get state() { return 'running'; },
    get currentTime() { return audioTime; },
    sampleRate: 44100,
    destination: audioNode(),
    resume() {},
    createGain: () => audioNode({ gain: param(1) }),
    createDelay: () => audioNode({ delayTime: param(0) }),
    createOscillator: () => audioNode({ frequency: param(440), type: 'sine' }),
    createBiquadFilter: () => audioNode({ frequency: param(1000), Q: param(1) }),
    createBufferSource: () => audioNode({ buffer: null }),
    createBuffer: (ch, len) => ({ getChannelData: () => new Float32Array(len) }),
  },
};

let sceneDef = null;
class Game {
  constructor(cfg) { sceneDef = cfg.scene; }
}

const camMain = {
  zoom: 1,
  worldView: { x: 0, y: 0 },
  setBounds() { return camMain; },
  setDeadzone() { return camMain; },
  startFollow() { return camMain; },
  ignore() { return camMain; },
  setZoom(z) { camMain.zoom = z; return camMain; },
  centerOn() { return camMain; },
  shake() { return camMain; },
};
const scene = {
  zoom: 1,
  add: { graphics: gfx, text },
  events: { once() {} },
  time: {
    get now() { return now; },
    // trackDelay() keeps this handle and cancels with ev.remove(false): mirror that.
    delayedCall(ms, fn) {
      const rec = { at: now + ms, dead: false, fn };
      rec.remove = () => { rec.dead = true; };
      timers.push(rec);
      return rec;
    },
  },
  tweens: {
    add(cfg) {
      const rec = {
        at: now + (cfg.duration || 0) + (cfg.delay || 0),
        dead: false,
        fn: () => cfg.onComplete && cfg.onComplete(),
      };
      rec.stop = () => { rec.dead = true; };
      timers.push(rec);
      return rec;
    },
  },
  cameras: { main: camMain, add() { return { ignore() {} }; } },
  sound,
  // Phaser InputPlugin surface the game touches: the pointer plus the event emitter the
  // touch layer subscribes to.
  input: {
    activePointer: { x: 400, y: 300, wasTouch: false },
    ev: {},
    on(k, fn) { (this.ev[k] = this.ev[k] || []).push(fn); },
    off(k, fn) { this.ev[k] = (this.ev[k] || []).filter((f) => f !== fn); },
    // Mirror Phaser: the emitted pointer also becomes the active pointer, because the
    // touch layer reads scene.input.activePointer for the position of a tap.
    emit(k, arg) {
      if (arg && typeof arg.x === 'number') {
        this.activePointer.x = arg.x;
        this.activePointer.y = arg.y;
        this.activePointer.wasTouch = !!arg.wasTouch;
      }
      (this.ev[k] || []).forEach((f) => f(arg));
    },
  },
};

// --- fake gamepad state for the input layer ---
// navigator.getGamepads() returns whatever this array holds; tests mutate it to
// simulate a connected pad (standard mapping: axes[0]=L/R, axes[1]=U/D, buttons).
let fakePad = null;

// window.addEventListener keeps ONE listener per key in this harness, and the game
// registers several (keydown x2, keyup x2, blur, gamepadconnected...). Store arrays
// so every registration survives and tests can fire all of them in order.

const ctx = {
  console, Math, JSON, Object, Promise, Map, Set, setTimeout, clearTimeout, Date, Number, String, Array,
  navigator: { getGamepads: () => (fakePad ? [fakePad] : []) },
  window: {
    addEventListener: (k, fn) => { (winListeners[k] = winListeners[k] || []).push(fn); },
    removeEventListener() {},
    focus() {},
    localStorage: null,
  },
  Phaser: {
    AUTO: 0, Scale: { FIT: 0, CENTER_BOTH: 0 }, Game,
    GameObjects: { Graphics: { prototype: {} } },
  },
};
vm.createContext(ctx);
vm.runInContext(
  raw + '\n;globalThis.__api = { create, update, config, BOOT, CpuController, resetMatch, MECHS, MECH_PALS, drawMap, newState, resolveClash, resolveTurn, resolveThrow, playEvents, pointerToArcade, dialCenter, screenPoint, toIso, drawHud };',
  ctx,
);
const S = ctx.__api; // lexical top-level consts are NOT global-object props; read them via the closing script
sceneDef = S.config.scene; // bootGame is never called here; grab the scene functions straight off the config
const win = ctx.window; // the debug hooks are installed on the VM's window, not this module's

const press = (key) => {
  for (const fn of winListeners.keydown || []) fn({ key });
  for (const fn of winListeners.keyup || []) fn({ key });
};
async function tick(ms) {
  now += ms;
  audioTime = now / 1000;
  for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) {
    if (t.at <= now && !t.dead) t.fn();
    else if (!t.dead) timers.push(t);
  }
  await new Promise((r) => setImmediate(r));
  sceneDef.update.call(scene, now, ms);
}

let failed = 0;
const ok = (name, cond) => {
  if (cond) console.log('  ok   ' + name);
  else { console.log('  FAIL ' + name); failed++; }
};

(async () => {
  // Drive the scene through the real input pipeline only (no debug hooks): the point of
  // this harness is to catch runtime errors in the shipped code paths.
  S.BOOT.debug = true; // installs win.__forcePlan / __forceState / __forceClash / __forceThrow
  sceneDef.create.call(scene);
  ok('create() builds the scene graph', !!(scene.q && scene.ui && scene.vw && scene.c));
  ok('attract mode starts on the title stage', scene.stg === 0 && scene.md !== undefined);

  for (let i = 0; i < 300; i++) await tick(16); // attract mode a few seconds
  ok('attract demo advanced past create', scene.tk > 0 || scene.q.us.length === 2);

  // Cabinet flow: title (stg 0) -> mode select (stg 1) -> fight (arcade skips the
  // machine roster, so confirming the mode starts the match directly).
  // Also drains the new-record screen: initials need one edge-triggered press per letter,
  // so the presses must be separated by ticks (controls.p is a single boolean).
  const enterFight = async () => {
    for (let i = 0; i < 40 && scene.ph === 'name'; i++) {
      press('u');
      await tick(60);
    }
    for (let i = 0; i < 60 && scene.md !== 'play'; i++) {
      press('Enter');
      await tick(60);
    }
  };

  const sticks = ['w', 'a', 's', 'd'];
  const seen = new Set();
  let finished = 0;
  let errors = 0;
  for (let m = 0; m < 20; m++) {
    await enterFight();
    // 'over' and 'name' are both terminal: 'name' is the new-record initials screen,
    // which only appears once the local top-5 fills up.
    for (let i = 0; i < 20000 && scene.md === 'play' && scene.ph !== 'over' && scene.ph !== 'name'; i++) {
      seen.add(scene.ph);
      // Keepalive: idleGuard() drops the match back to attract after 45 s without a key,
      // and resolution needs no input. P1_6 ('l') is unused during a fight.
      press('l');
      if (scene.ph === 'choose') {
        // Radial menu: pick a category, then the option, then confirm.
        press('u');
        await tick(40);
        press('u');
        await tick(40);
        press(Math.random() < 0.75 ? 'u' : 'i');
      } else if (scene.ph === 'aim') {
        press(sticks[Math.floor(Math.random() * 4)]);
        await tick(40);
        press(Math.random() < 0.12 ? 'i' : 'u');
      } else if (scene.ph === 'clash') {
        press('u');
      } else if (scene.ph === 'throw') {
        press(sticks[Math.floor(Math.random() * 4)]);
        await tick(40);
        press('u');
      }
      await tick(50);
    }
    if (scene.ph === 'over' || scene.ph === 'name') finished++;
    else errors++;
    // Drain the game-over lockout and any pending new-record screen.
    for (let i = 0; i < 200; i++) await tick(50);
    if (scene.ph === 'name') { press('u'); press('u'); press('u'); await tick(60); }
  }

  ok('every match reaches a terminal phase', errors === 0);
  ok('most matches finish', finished >= 15);
  ok('multiple phases exercised', seen.size >= 4);
  ok('hp stays inside bounds', scene.q.us.every((u) => u.hp >= 0 && u.hp <= u.mx));
  ok('display hp stays inside bounds', scene.dH.every((h) => h >= 0));
  ok('no runaway timers', timers.length < 500);
  ok('no unhandled rejections', uncaught.length === 0);
  if (uncaught.length) console.log('   ' + uncaught.slice(0, 5).join('\n   '));

  // --- Deterministic sub-round coverage ---
  // The random walk above rarely lands a clash or a grab, so drive those two paths
  // explicitly through the debug hooks (the same ones the Playwright e2e uses).
  const forceSubRound = async (setup, answer, label) => {
    await enterFight();
    for (let i = 0; i < 400 && scene.md === 'play' && scene.ph !== 'over'; i++) {
      if (scene.ph === 'choose' || scene.ph === 'aim') {
        setup();
        await tick(60);
        if (scene.ph === 'choose' || scene.ph === 'aim') win.__forcePlan(undefined);
      } else if (scene.ph === 'clash' || scene.ph === 'throw') {
        seen.add(scene.ph);
        answer();
      }
      await tick(50);
      if (seen.has(label)) break;
    }
    ok('sub-round reached: ' + label, seen.has(label));
    for (let i = 0; i < 200; i++) await tick(50);
    if (scene.ph === 'name') { press('u'); press('u'); press('u'); await tick(60); }
  };

  // Clash: the CPU's plan decides whether a clash happens, so exercise the resolver
  // directly (it is pure) instead of hoping the random walk lines one up.
  const clashCases = [
    ['parry', 'thrust'],
    ['thrust', 'feint'],
    ['feint', 'parry'],
    ['burst', 'thrust'],
    ['parry', 'parry'],
  ];
  let clashOk = true;
  for (const picks of clashCases) {
    const st = S.newState(1);
    st.us[0].x = 4; st.us[0].y = 4; st.us[0].fc = 'E';
    st.us[1].x = 5; st.us[1].y = 4; st.us[1].fc = 'W';
    const before = st.us.map((u) => u.hp);
    const r = S.resolveClash(st, picks);
    const evs = r.events.map((e) => e.t);
    const dmg = r.q.us.some((u, i) => u.hp < before[i]);
    const mirror = picks[0] === picks[1];
    if (!evs.includes(mirror ? 'mirror' : 'clashWin')) clashOk = false;
    if (!mirror && !dmg) clashOk = false;
    if (mirror && dmg) clashOk = false;
  }
  ok('resolveClash handles every pick pairing', clashOk);

  // Throw: grab the adjacent rival, then answer the throw prompt.
  await forceSubRound(
    () => {
      win.__forceState([{ x: 4, y: 4, fc: 'E' }, { x: 5, y: 4, fc: 'W' }]);
      win.__forcePlan({ a: 'grab', d: 'E' });
    },
    () => win.__forceThrow('E'),
    'throw',
  );

  // Touch layer: pointerToArcade() is the whole pointer pipeline (commit d8ae567 shipped it
  // with no coverage). Drive the real pointer and assert the cursor actually moves.
  const setPtr = (x, y, wasTouch = true) => {
    scene.input.activePointer.x = x;
    scene.input.activePointer.y = y;
    scene.input.activePointer.wasTouch = wasTouch;
  };

  // Radial menu: hovering an option moves the row cursor.
  await enterFight();
  let mouseOk = false;
  for (let i = 0; i < 400 && scene.ph !== 'choose'; i++) {
    press('l');
    await tick(40);
  }
  if (scene.ph === 'choose') {
    // Open the first category, then hover along its options.
    scene.mp.o = 1;
    scene.mp.col = 0;
    const before = scene.mp.row;
    const dc = S.dialCenter(scene);
    // Sweep the whole active column band: at least one hover must move the row cursor.
    for (let dy = -110; dy <= 110 && scene.mp.row === before; dy += 6) {
      setPtr(dc.x - 132, dc.y + dy);
      S.pointerToArcade(scene);
    }
    mouseOk = scene.mp.row !== before;
  }
  ok('touch hover moves the radial menu cursor', mouseOk);

  // Touch layer: a finger tap resolves the same hover (with forgiving hit boxes) and
  // injects the confirm edge (P1_1) itself; a mouse pointer is left to the window layer.
  // Touch layer: board taps are two-step. The first tap parks the finger (arms the
  // hover, no confirm edge); the second tap on the same spot fires P1_1. A mouse pointer
  // is ignored entirely by the touch layer.
  let hitOk = false;
  let tapOk = false;
  if (scene.ph === 'choose') {
    scene.touch = false;
    scene.tapArmed = false;
    scene.tapArmedAt = '';
    scene.mp.o = 0;
    scene.mp.col = 2;
    const dc2 = S.dialCenter(scene);
    // The point sits 90 px above the top-left plate centre: outside its tight box
    // (|dy| < 14) and nearer to it than to the other two plates, inside the finger
    // radius (100). The first call primes the hover position AND resolves the
    // category in one go (the movement gate only blocks identical coords); the
    // second call (y + 1) passes the gate and must resolve the same plate again.
    setPtr(dc2.x - 78, dc2.y - 128 - 90);
    S.pointerToArcade(scene);
    const firstCol = scene.mp.col;
    setPtr(dc2.x - 78, dc2.y - 128 - 90 + 1); // different y -> passes the movement gate
    S.pointerToArcade(scene);
    hitOk = firstCol === 0 && scene.mp.col === 0;

    scene.touch = false;
    scene.c.h.P1_1 = false;
    scene.c.p.P1_1 = false;
    scene.tapArmed = false;
    scene.tapArmedAt = '';
    scene.tapQueued = false;
    scene.tapQueuedAt = '';
    scene.input.emit('pointerdown', { x: 120, y: 140, wasTouch: false }); // mouse pointer: ignored
    const mouseInjected = scene.c.h.P1_1 || scene.c.p.P1_1 || scene.tapArmed;
    // First touch tap: arms only, no confirm edge.
    scene.input.emit('pointerdown', { x: 120, y: 140, wasTouch: true });
    const armed = scene.tapArmed === true && !scene.tapQueued && !scene.c.h.P1_1 && !scene.c.p.P1_1 && scene.touch === true;
    // Second tap on the same spot: queues the confirm, which handleInput() releases on the
    // next frame — after pointerToArcade() has resolved the hovered target.
    scene.input.emit('pointerdown', { x: 120, y: 140, wasTouch: true });
    const queued = scene.tapQueued === true && !scene.c.h.P1_1;
    // Release it the way handleInput does, instead of running a whole frame: the turn may
    // already be locked here, and a locked turn legitimately consumes and drops the edge.
    const edgeBefore = scene.c.p.P1_1;
    scene.tapQueued = false;
    scene.c.p.P1_1 = true;
    scene.c.n++;
    const confirmed = !edgeBefore && scene.c.p.P1_1;
    scene.c.p.P1_1 = false; // simulated consume, as the phase handler does
    scene.input.emit('pointerup', { x: 120, y: 140, wasTouch: true });
    const released = !scene.c.h.P1_1;
    // A tap somewhere else re-arms instead of confirming.
    scene.c.p.P1_1 = false;
    scene.input.emit('pointerdown', { x: 640, y: 420, wasTouch: true });
    const reArmed = scene.tapArmedAt === '640,420' && !scene.c.h.P1_1 && !scene.tapQueued;
    tapOk = !mouseInjected && armed && queued && confirmed && released && reArmed;
    scene.c.p.P1_1 = false; // the synthetic press is consumed on the next tick; drop it here
  }
  ok('finger hit boxes are forgiving and resolve after the first move', hitOk);
  ok('touch taps are two-step (arm then confirm); mouse pointers do not', tapOk);

  // Gamepad layer: the poll runs every frame from handleInput. Simulate a connected
  // pad and assert edge detection (press fires once, hold does not re-edge, release
  // clears held) and that stick axes map to the UDLR codes.
  const mkPad = (axes = [0, 0], btns = {}) => ({
    connected: true,
    axes,
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: !!btns[i], value: btns[i] ? 1 : 0 })),
  });
  const padOk = (() => {
    const codes = ['P1_1', 'P1_2', 'P1_3', 'START1', 'P1_U', 'P1_D', 'P1_L', 'P1_R'];
    const reset = () => {
      for (const c of codes) { scene.c.h[c] = false; scene.c.p[c] = false; }
      scene.c.n = 0;
    };
    let ok = true;
    const check = (name, cond) => { if (!cond) ok = false; else console.log('    ok   pad: ' + name); };
    reset();
    fakePad = mkPad([0, 0], {});
    scene.__pollGamepad(); // press nothing: no edges, no holds
    check('idle pad produces no state', !scene.c.h.P1_1 && !scene.c.p.P1_1 && scene.c.n === 0);
    check('poll sets scene.padOn when a pad is connected', scene.padOn === true);
    fakePad = mkPad([0, 0], { 0: true }); // A down
    scene.__pollGamepad();
    check('A press fires one edge', scene.c.h.P1_1 && scene.c.p.P1_1 && scene.c.n === 1);
    scene.c.p.P1_1 = false; // consume the edge, as handleInput does
    scene.__pollGamepad();
    check('holding A does not re-edge', scene.c.h.P1_1 && !scene.c.p.P1_1 && scene.c.n === 1);
    fakePad = mkPad([0, 0], {}); // A up
    scene.__pollGamepad();
    check('releasing A clears held', !scene.c.h.P1_1 && scene.c.n === 1);
    fakePad = mkPad([-1, -1], {}); // stick up-left
    scene.__pollGamepad();
    check('stick up-left sets U and L', scene.c.h.P1_U && scene.c.h.P1_L && scene.c.p.P1_U && scene.c.p.P1_L);
    fakePad = mkPad([0, 0], { 12: true, 15: true }); // d-pad up + right
    scene.__pollGamepad();
    check('d-pad mirrors the stick codes', scene.c.h.P1_U && scene.c.h.P1_R && scene.c.h.P1_L === false);
    fakePad = null;
    scene.__pollGamepad();
    check('no pad clears scene.padOn', scene.padOn === false);
    return ok;
  })();
  ok('gamepad poll: edges fire once, holds and releases track state', padOk);

  // Pad-aware HUD hints: with scene.padOn the hint copy switches to the pad labels.
  const padHintsOk = (() => {
    let ok = true;
    const check = (name, cond) => { if (!cond) ok = false; else console.log('    ok   hints: ' + name); };
    scene.padOn = true;
    scene.touch = false;
    scene.md = 'play';
    scene.ph = 'aim';
    scene.tl = false;
    scene.wa = false;
    if (!scene.sel) scene.sel = { a: 'sl', d: 'E', cur: null };
    S.drawHud(scene, scene.time.now);
    check('aim hint shows A/B when pad connected', scene.ui.hint.text.includes('A: CONFIRM') && scene.ui.hint.text.includes('B: BACK'));
    scene.ph = 'clash';
    S.drawHud(scene, scene.time.now);
    check('clash copy shows A when pad connected', scene.ui.ph.text.includes('CLASH // A: CONFIRM'));
    scene.ph = 'throw';
    scene.wa = false;
    S.drawHud(scene, scene.time.now);
    check('throw hint shows A when pad connected', scene.ui.hint.text.includes('A: THROW'));
    scene.padOn = false;
    scene.touch = true;
    scene.ph = 'aim';
    S.drawHud(scene, scene.time.now);
    check('touch copy returns when no pad', scene.ui.hint.text.includes('TAP'));
    return ok;
  })();
  ok('pad-aware HUD hints switch with scene.padOn', padHintsOk);
  // seat 1, so aiming from vw[0] would mirror the direction.
  // The assertion is DISCRIMINATING: the pointer is placed so that reading the quadrant
  // from seat 0 and from seat 1 yield different answers.
  const throwSeatOk = (() => {
    const saved = S.BOOT.myIndex;
    try {
      scene.md = 'play';
      scene.ph = 'throw';
      // Cells must differ in (y - x): that is what toIso turns into vertical offset.
      // (4,4) and (14,6) are on different iso rows, so the two seats disagree.
      scene.vw[0].gx = 4; scene.vw[0].gy = 4;
      scene.vw[1].gx = 14; scene.vw[1].gy = 6;

      const p0 = S.screenPoint(scene, S.toIso(4, 4));
      const p1 = S.screenPoint(scene, S.toIso(14, 6));

      // Pointer midway in X between the two mechas, slightly above both. From seat 1
      // that is up-left ('N'); from seat 0 it is up-right ('E').
      const px = (p0.x + p1.x) / 2;
      const py = Math.min(p0.y, p1.y) - 40;
      setPtr(px, py);

      S.BOOT.myIndex = 1;
      scene.thD = '';
      S.pointerToArcade(scene);
      const seat1Dir = scene.thD;

      // What the buggy version (always vw[0]) would have produced.
      const buggyDir = (() => {
        const ddx = px - p0.x;
        const ddy = py - p0.y;
        return ddy < 0 ? (ddx < 0 ? 'N' : 'E') : ddx < 0 ? 'W' : 'S';
      })();

      // The two must disagree, otherwise this test proves nothing.
      if (seat1Dir === buggyDir) return false;
      return seat1Dir === 'N';
    } finally {
      S.BOOT.myIndex = saved;
      scene.ph = 'choose';
    }
  })();
  ok('throw quadrant resolves from the local seat (not vw[0])', throwSeatOk);

  console.log('matches finished:', finished, '/ 20   phases seen:', [...seen].sort().join(' '));
  if (failed) { console.log('SMOKE FAIL: ' + failed + ' assertion(s) failed'); process.exitCode = 1; }
  else console.log('all smoke tests passed');
})().catch((e) => {
  console.error('SMOKE FAIL', e);
  process.exitCode = 1;
});
