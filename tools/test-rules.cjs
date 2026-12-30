// Rule tests + CPU soak. Run: node tools/test-rules.cjs
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

// game.js is now an ES module (imports Phaser, exports bootGame). For the pure-rule
// tests we strip the import/export lines and run the body in a VM with a Phaser stub,
// exactly like the original single-file harness did.
let src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'src', 'game', 'game.js'), 'utf8');
src = src
  .replace(/^\s*import\s+.*$/gm, '')
  .replace(/^\s*export\s+(function|const|class|\{)/gm, '$1')
  .replace(/^\s*export\s+default\s+/gm, '');
const ctx = {
  console, Math, JSON, Object, Promise, setTimeout, Map, Set,
  window: { addEventListener() {}, localStorage: null },
  Phaser: { AUTO: 0, Scale: { FIT: 0, CENTER_BOTH: 0 }, Game: class {}, GameObjects: { Graphics: { prototype: {} } } },
};
vm.createContext(ctx);
vm.runInContext(
  src + '\n;globalThis.__api = { resolveTurn, resolveClash, resolveThrow, resolveZone, newState, cpuPlan, cpuClashPick, cpuThrowDir, isWalkable, reach, tileAt, gainGuts, advanceStance, ZONE_TILES, ZONE_CHANCE, ZONE_VERDIN_DMG };',
  ctx,
);
const A = ctx.__api;
const { resolveTurn, resolveClash, resolveThrow, resolveZone, newState, cpuPlan, cpuClashPick, cpuThrowDir, isWalkable, reach, tileAt, gainGuts, advanceStance, ZONE_TILES, ZONE_CHANCE, ZONE_VERDIN_DMG } = A;

const S = (a, b) => {
  const s = newState();
  const fix = (u) => ({
    ...u,
    fc: u.facing || u.fc || 'E',
    hp: u.hp == null ? 160 : u.hp,
    g: u.guts == null ? u.g || 0 : u.guts,
    m: u.momentum == null ? !!u.m : u.momentum,
  });
  Object.assign(s.us[0], fix(a));
  Object.assign(s.us[1], fix(b));
  return s;
};
// Turn results carry the next state under `q` (the old suite read `state`).
const U = (r) => r.q.us;
const T = (name, fn) => {
  try {
    fn();
    console.log('ok   ', name);
  } catch (e) {
    console.log('FAIL ', name, '\n', e.message);
    process.exitCode = 1;
  }
};
const has = (r, t) => r.events.some((e) => e.t === t);
const C = (x, y) => ({ x, y });
// Cells used below: row 10 spans x 2..10, all water.

T('front vslash hits for 34 (facing each other, no flank)', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'vslash', d: 'E' },
    { a: 'pivot', d: 'W' },
  ]);
  assert.strictEqual(U(r)[1].hp, 138);
});
T('vsash from behind = flank x2 (44 dmg)', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'E' }), [{ a: 'vslash', d: 'E' }, { a: 'wait' }]);
  assert.strictEqual(U(r)[1].hp, 116);
});
T('DODGE (220) escapes a V-SLASH (150) and keeps facing', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'vslash', d: 'E' },
    { a: 'dodge', wp: [C(6, 9)] },
  ]);
  assert.strictEqual(U(r)[1].hp, 160);
  assert.ok(has(r, 'miss'));
  assert.strictEqual(U(r)[1].fc, 'W');
});
T('MOVE (100) is too slow: hit first and interrupted', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'vslash', d: 'E' },
    { a: 'move', wp: [C(7, 10), C(8, 10)] },
  ]);
  assert.strictEqual(U(r)[1].hp, 138);
  assert.deepStrictEqual([U(r)[1].x, U(r)[1].y], [6, 10]);
  assert.ok(has(r, 'interrupt'));
});
T('PARRY already facing (170) blocks V-SLASH (150) from the front', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'vslash', d: 'E' },
    { a: 'parry', d: 'W' },
  ]);
  assert.strictEqual(U(r)[1].hp, 160);
  assert.strictEqual(U(r)[1].g, 10);
});
T('PARRY that must turn still blocks V-SLASH from the front', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'N' }), [
    { a: 'vslash', d: 'E' },
    { a: 'parry', d: 'W' },
  ]);
  assert.strictEqual(U(r)[1].hp, 160, 'a parry that turns still blocks the front');
  assert.ok(!has(r, 'hit'));
});
T('face-to-face V-SLASH at equal speed → clash', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'vslash', d: 'E' },
    { a: 'vslash', d: 'W' },
  ]);
  assert.ok(r.clash);
  assert.strictEqual(U(r)[0].hp + U(r)[1].hp, 320);
});
T('turning V-SLASH (110) vs ready V-SLASH (150) does NOT clash (outside window 30)', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'N' }), [
    { a: 'vslash', d: 'E' },
    { a: 'vslash', d: 'W' },
  ]);
  assert.ok(!r.clash);
  assert.ok(has(r, 'hit'));
});
T('LUNGE needs momentum (otherwise WAIT)', () => {
  const r = resolveTurn(S({ x: 4, y: 10, facing: 'E' }, { x: 7, y: 10, facing: 'N' }), [{ a: 'lunge', d: 'E' }, { a: 'wait' }]);
  assert.deepStrictEqual([U(r)[0].x, U(r)[1].hp], [4, 160]);
});
T('a two-tile MOVE banks no momentum, so LUNGE is refused', () => {
  let r = resolveTurn(S({ x: 2, y: 10, facing: 'E' }, { x: 7, y: 10, facing: 'N' }), [
    { a: 'move', wp: [C(3, 10), C(4, 10)] },
    { a: 'wait' },
  ]);
  assert.ok(!U(r)[0].m, 'a two-tile move does not bank momentum');
  r = resolveTurn(r.q, [{ a: 'lunge', d: 'E' }, { a: 'wait' }]);
  assert.deepStrictEqual([U(r)[0].x, U(r)[1].hp], [4, 160], 'lunge without momentum is a no-op');
});
T('GRAB ignores PARRY, then the grabber picks the throw (slam into land = +10)', () => {
  const r = resolveTurn(S({ x: 3, y: 10, facing: 'W' }, { x: 2, y: 10, facing: 'E' }), [
    { a: 'grab', d: 'W' },
    { a: 'parry', d: 'E' },
  ]);
  assert.strictEqual(r.grab, 0);
  assert.strictEqual(U(r)[1].hp, 150);
  const t = resolveThrow(r.q, 0, 'W');
  assert.strictEqual(t.q.us[1].hp, 150 - 25, 'thrown into land at x=1 -> slam');
  const o = resolveThrow(r.q, 0, 'S');
  assert.deepStrictEqual([o.q.us[1].x, o.q.us[1].y, o.q.us[1].hp], [3, 16, 111]);
});
T('BURST beats THRUST and FEINT, loses to PARRY, spends guts', () => {
  const s = S({ x: 5, y: 10, facing: 'E', guts: 3 }, { x: 6, y: 10, facing: 'W' });
  let c = resolveClash(s, ['burst', 'thrust']);
  assert.deepStrictEqual([c.q.us[1].hp, c.q.us[1].x, c.q.us[0].g], [138, 7, 25]);
  assert.strictEqual(c.q.us[0].b, 0, 'burst spends its charge');
  c = resolveClash(s, ['burst', 'parry']);
  assert.strictEqual(c.q.us[0].hp, 138, 'parry wins the exchange');
});
T('zoning: a faster DODGE into the vslash tile gets hit', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 7, y: 10, facing: 'W' }), [
    { a: 'vslash', d: 'E' },
    { a: 'dodge', wp: [C(6, 10)] },
  ]);
  assert.strictEqual(U(r)[1].hp, 138);
});
T('MOVE path stops before the other unit', () => {
  const r = resolveTurn(S({ x: 4, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'move', wp: [C(5, 10), C(6, 10)] },
    { a: 'pivot', d: 'N' },
  ]);
  assert.deepStrictEqual([U(r)[0].x, U(r)[0].y], [5, 10]);
});
T('equal-speed MOVEs to the same tile: nobody moves', () => {
  const r = resolveTurn(S({ x: 4, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'move', wp: [C(5, 10)] },
    { a: 'move', wp: [C(5, 10)] },
  ]);
  assert.deepStrictEqual([U(r)[0].x, U(r)[1].x], [4, 6]);
});
T('reach never crosses land or the foe', () => {
  const s = S({ x: 2, y: 10, facing: 'E' }, { x: 3, y: 10, facing: 'W' });
  for (const p of reach(s, 0, 2).values()) {
    for (const c of p) {
      assert.ok(isWalkable(c.x, c.y));
      assert.ok(!(c.x === 3 && c.y === 10));
    }
  }
});
T('clash win: loser takes 34 and enters STAGGERED', () => {
  const c = resolveClash(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), ['parry', 'thrust']);
  assert.deepStrictEqual([c.q.us[1].hp, c.q.us[1].st], [138, 1]);
  const n = resolveTurn(c.q, [{ a: 'vslash', d: 'E' }, { a: 'parry', d: 'W' }]);
  assert.strictEqual(n.q.us[1].hp, 138, 'staggered unit cannot parry');
});
T('mirror clash knocks both back', () => {
  const c = resolveClash(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), ['feint', 'feint']);
  assert.deepStrictEqual([c.q.us[0].x, c.q.us[1].x], [4, 7]);
});
T('GRAB beats PARRY', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'grab', d: 'E' },
    { a: 'parry', d: 'W' },
  ]);
  assert.strictEqual(U(r)[1].hp, 150);
  assert.strictEqual(r.grab, 0);
});
T('GRAB (180) outranks V-SLASH (150): the grab connects, the slash is interrupted', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'grab', d: 'E' },
    { a: 'vslash', d: 'W' },
  ]);
  assert.deepStrictEqual([U(r)[0].hp, U(r)[1].hp], [160, 150]);
  assert.ok(has(r, 'interrupt'));
  assert.strictEqual(r.grab, 0);
});
T('DODGE escapes a GRAB', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'W' }), [
    { a: 'grab', d: 'E' },
    { a: 'dodge', wp: [C(6, 9)] },
  ]);
  assert.strictEqual(U(r)[1].hp, 160);
});
T('KO ends the match', () => {
  const r = resolveTurn(S({ x: 5, y: 10, facing: 'E' }, { x: 6, y: 10, facing: 'N', hp: 20 }), [
    { a: 'vslash', d: 'E' },
    { a: 'wait' },
  ]);
  assert.strictEqual(r.q.v, 'p1');
});

// Zone event tests.
T('oil zone grants guts', () => {
  const ev = [];
  const s = S({ x: 4, y: 13, facing: 'N', guts: 0 }, { x: 6, y: 10, facing: 'W' });
  // Tile (4,13) is oil=7.
  assert.strictEqual(tileAt(4, 13), 7);
  resolveZone(s, 0, ev, () => 1);
  assert.strictEqual(s.us[0].g, 10);
  assert.ok(ev.some((e) => e.z === 'CRUDE'));
});
T('catatumbo zone damages with 100% rng', () => {
  const ev = [];
  const s = S({ x: 3, y: 15, facing: 'N', hp: 100, st: 0 }, { x: 6, y: 10, facing: 'W' });
  // Tile (3,15) is catatumbo=4.
  assert.strictEqual(tileAt(3, 15), 4);
  resolveZone(s, 0, ev, () => 0.01);
  assert.ok(s.us[0].hp < 100);
  assert.ok(s.us[0].st > 0);
  assert.ok(ev.some((e) => e.z === 'BOLT'));
});
T('catatumbo does not trigger with bad rng', () => {
  const ev = [];
  const s = S({ x: 3, y: 15, facing: 'N', hp: 100 }, { x: 6, y: 10, facing: 'W' });
  resolveZone(s, 0, ev, () => 0.99);
  assert.strictEqual(s.us[0].hp, 100);
  assert.strictEqual(ev.length, 0);
});
T('verdin zone pushes back on slip', () => {
  const ev = [];
  const s = S({ x: 4, y: 6, facing: 'W', hp: 100 }, { x: 6, y: 10, facing: 'W' });
  // Tile (4,6) is verdin=6.
  assert.strictEqual(tileAt(4, 6), 6);
  resolveZone(s, 0, ev, () => 0.01);
  assert.ok(s.us[0].hp <= 100 - ZONE_VERDIN_DMG, 'took verdin damage');
  assert.ok(ev.some((e) => e.t === 'zone' && e.z === 'VERDIN'));
});

// CPU vs CPU soak: every match must end; units never overlap or leave the water.
const turns = [];
const outcomes = { p1: 0, cpu: 0, draw: 0, timeout: 0 };
for (let m = 0; m < 500; m++) {
  let s = newState();
  let t = 0;
  while (!s.v && t < 200) {
    const r = resolveTurn(s, [cpuPlan(s, 0), cpuPlan(s, 1)]);
    s = r.q;
    if (r.clash) s = resolveClash(s, [cpuClashPick(null, s.us[0].g), cpuClashPick(null, s.us[1].g)]).q;
    if (r.grab !== null && r.grab !== undefined && !s.v) s = resolveThrow(s, r.grab, cpuThrowDir(s, r.grab)).q;
    for (const u of s.us) assert.ok(isWalkable(u.x, u.y), 'unit on non-walkable cell');
    assert.ok(!(s.us[0].x === s.us[1].x && s.us[0].y === s.us[1].y), 'units overlap');
    for (const u of s.us) assert.ok(u.hp >= 0 && u.g <= 120);
    t++;
  }
  outcomes[s.v || 'timeout']++;
  turns.push(t);
}
turns.sort((a, b) => a - b);
console.log('soak 500:', JSON.stringify(outcomes), 'turns median', turns[250], 'p90', turns[450], 'max', turns[499]);
if (outcomes.timeout) process.exitCode = 1;
