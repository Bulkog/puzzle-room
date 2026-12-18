// Тесты логики прилипания: node test/logic.test.js
import assert from 'node:assert/strict';
import { createRoomState, Room } from '../src/shared/room-logic.js';
import { generatePuzzle, rotPoint, rotateGroupAround } from '../src/shared/geometry.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name); throw e; }
}

function mkRoom(o = {}) {
  const s = createRoomState({
    id: 'r', name: 't', image: { file: 'x', width: 1000, height: 800, mime: 'image/jpeg' },
    cols: 10, rows: 8, chaos: 2, style: 'classic', seed: 'abc', rotation: false, flipPercent: 0, ...o,
  });
  return new Room(s);
}
const gOf = (R, pid) => R.s.groups[R.pieceGroup.get(pid)];
function putPiece(R, pid, cx, cy, table = 'main') {
  // ставим кусочек так, чтобы его центр был в (cx,cy)
  const g = gOf(R, pid);
  const c = R.geo.pieces[pid].center;
  const [wx, wy] = rotPoint(g.rot, c.x, c.y);
  return { gid: g.id, table, x: cx - wx, y: cy - wy, rot: g.rot };
}

console.log('Геометрия');
test('все уровни хаоса генерируются, края совпадают', () => {
  for (let chaos = 0; chaos <= 4; chaos++) {
    const geo = generatePuzzle({ cols: 12, rows: 9, width: 1200, height: 900, seed: 's' + chaos, chaos, style: 'classic' });
    assert.equal(geo.pieces.length, 108);
    for (const p of geo.pieces) {
      assert.ok(p.outline.every(Number.isFinite));
      assert.equal((p.outline.length / 2 - 1) % 3, 0);
      // ключ правого края кусочка == ключ левого края соседа (зеркально)
      if (p.c < 11) assert.equal(p.tabs[1], -geo.pieces[p.id + 1].tabs[3]);
      if (p.r < 8) assert.equal(p.tabs[2], -geo.pieces[p.id + 12].tabs[0]);
    }
  }
});
test('одинаковый seed => одинаковая нарезка', () => {
  const a = generatePuzzle({ cols: 5, rows: 5, width: 500, height: 500, seed: 'x', chaos: 3 });
  const b = generatePuzzle({ cols: 5, rows: 5, width: 500, height: 500, seed: 'x', chaos: 3 });
  assert.deepEqual(a.pieces[7].outline, b.pieces[7].outline);
});
test('поворот вокруг точки: 4 поворота возвращают на место', () => {
  let g = { x: 10, y: 20, rot: 0 };
  for (let i = 0; i < 4; i++) g = rotateGroupAround(g, 1, 100, 50);
  assert.ok(Math.abs(g.x - 10) < 1e-9 && Math.abs(g.y - 20) < 1e-9 && g.rot === 0);
});

console.log('Прилипание');
test('соседи слипаются друг с другом где угодно на столе', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 5000, 5000)]);
  const it = putPiece(R, 1, 5000 + 100 + 6, 5000 + 4); // правый сосед, чуть мимо
  const res = R.place('c', 'A', [it], { snap: true });
  assert.equal(res.snaps, 1);
  assert.equal(R.pieceGroup.get(0), R.pieceGroup.get(1));
});
test('не соседи не слипаются', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  const res = R.place('c', 'A', [putPiece(R, 5, 100, 0)], { snap: true });
  assert.equal(res.snaps, 0);
});
test('кусочек, поставленный в «похожее» место далеко от соседа, не прилипает', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  const res = R.place('c', 'A', [putPiece(R, 1, 400, 300)], { snap: true });
  assert.equal(res.snaps, 0);
});
test('куча: если на соседе лежит другой кусочек — не прилипает', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  R.place('c', 'A', [putPiece(R, 40, 10, 5)]); // чужой кусочек поверх кусочка 0
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 0, 'в куче прилипать нельзя');
});
test('куча: если ставим кусочек поверх лежащих — не прилипает', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  R.place('c', 'A', [putPiece(R, 40, 105, 0)]); // лежит там, куда хотим положить 1
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 0);
});
test('кусочек, слегка задевающий краем соседа, не мешает прилипанию', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  R.place('c', 'A', [putPiece(R, 40, 175, 0)]); // задевает место для кусочка 1 на ~20%
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 1);
});
test('кусочки по соседству (не поверх) не мешают прилипанию', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  R.place('c', 'A', [putPiece(R, 40, 100, 170)]); // рядом, но не накрывает
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 1);
});
test('вставка в «дырку» сразу к нескольким группам', () => {
  const R = mkRoom();
  // 0 1 2
  // 10 11 12 — кладём 0,2,10,12 и 1 и 10.. потом 11 в центр
  for (const [pid, x, y] of [[0, 0, 0], [1, 100, 0], [2, 200, 0], [10, 0, 100], [12, 200, 100]]) {
    R.place('c', 'A', [putPiece(R, pid, x, y)], { snap: true });
  }
  const onMain = Object.values(R.s.groups).filter((g) => g.table === 'main');
  assert.equal(onMain.length, 1);
  const res = R.place('c', 'A', [putPiece(R, 11, 103, 98)], { snap: true });
  assert.equal(res.snaps, 1, 'кусочек вставился в «дырку» между тремя соседями');
});
test('разный поворот — не липнет, одинаковый — липнет', () => {
  const R = mkRoom({ rotation: true });
  const g0 = gOf(R, 0), g1 = gOf(R, 1);
  g0.rot = 1; g1.rot = 2;
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  // правый сосед при повороте 90° оказывается снизу
  let res = R.place('c', 'A', [putPiece(R, 1, 0, 100)], { snap: true });
  assert.equal(res.snaps, 0);
  g1.rot = 1;
  res = R.place('c', 'A', [putPiece(R, 1, 0, 100)], { snap: true });
  assert.equal(res.snaps, 1);
});
test('перевёрнутый рубашкой вверх не липнет', () => {
  const R = mkRoom();
  gOf(R, 1).flipped = true;
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 0);
});
test('разные столы не слипаются', () => {
  const R = mkRoom();
  const t = R.tableCreate({ name: 'x' });
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0, t.id)], { snap: true });
  assert.equal(res.snaps, 0);
});
test('закреплённую группу нельзя взять, но к ней можно прилепить', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  R.setLocked('c', [gOf(R, 0).id], true);
  assert.deepEqual(R.grab('c', [gOf(R, 0).id]).ok, []);
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 1);
  assert.equal(gOf(R, 1).locked, true);
});
test('чужой захват блокирует', () => {
  const R = mkRoom();
  const gid = gOf(R, 0).id;
  assert.deepEqual(R.grab('c1', [gid]).ok, [gid]);
  assert.deepEqual(R.grab('c2', [gid]).ok, []);
  R.release('c1');
  assert.deepEqual(R.grab('c2', [gid]).ok, [gid]);
});
test('высыпание и полная сборка', () => {
  const R = mkRoom({ cols: 4, rows: 3 });
  R.pour(1000, 'main', 0, 0);
  assert.ok(Object.values(R.s.groups).every((g) => g.table === 'main'));
  // собираем по порядку на свободном месте
  let done = false;
  for (let pid = 0; pid < 12; pid++) {
    const r = Math.floor(pid / 4), c = pid % 4;
    const res = R.place('c', 'A', [putPiece(R, pid, 10000 + c * 250 + 125, 10000 + r * 266.67 + 133.3)], { snap: true });
    done = done || res.completed;
  }
  assert.equal(Object.keys(R.s.groups).length, 1);
  assert.ok(done);
  assert.equal(R.progress(), 1);
});

console.log(`\nВсе тесты пройдены: ${passed}`);
