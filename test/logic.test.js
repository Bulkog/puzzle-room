// Тесты логики прилипания: node test/logic.test.js
import assert from 'node:assert/strict';
import { createRoomState, Room, parseJoinUrl } from '../src/shared/room-logic.js';
import { generatePuzzle, rotPoint, rotateGroupAround, chooseGrid } from '../src/shared/geometry.js';
import { tunnelAsset, extractTunnelUrl } from '../src/main/tunnel.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name); throw e; }
}

function mkRoom(o = {}) {
  const s = createRoomState({
    id: 'r', name: 't', image: { file: 'x', width: 1000, height: 800, mime: 'image/jpeg' },
    cols: 10, rows: 8, chaos: 2, style: 'classic', seed: 'abc', ...o, options: { boxMode: true, rotation: !!o.rotation, ...(o.options || {}) },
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
  R.place('c', 'A', [putPiece(R, 0, 600, 500)]);
  const it = putPiece(R, 1, 600 + 100 + 6, 500 + 4); // правый сосед, чуть мимо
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
  const R = mkRoom({ cols: 4, rows: 3, options: { noStacking: false } });
  R.pour(1000, 'main', 0, 0);
  assert.ok(Object.values(R.s.groups).every((g) => g.table === 'main'));
  // собираем по порядку на свободном месте
  let done = false;
  for (let pid = 0; pid < 12; pid++) {
    const r = Math.floor(pid / 4), c = pid % 4;
    const res = R.place('c', 'A', [putPiece(R, pid, -400 + c * 250 + 125, -300 + r * 266.67 + 133.3)], { snap: true });
    done = done || res.completed;
  }
  assert.equal(Object.keys(R.s.groups).length, 1);
  assert.ok(done);
  assert.equal(R.progress(), 1);
});

console.log('Стол и раскладка');
test('кусочки не уезжают за край стола', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 99999, -99999)]);
  const c = R.groupCenterWorld(gOf(R, 0));
  assert.ok(c.x <= R.s.board.x1 && c.y >= R.s.board.y0);
});
test('начальная раскладка: все кусочки на столе, вне зоны сборки, без наложений при 100%', () => {
  const s = createRoomState({ id: 'r', name: 't', image: { file: 'x', width: 1000, height: 800 }, cols: 25, rows: 20, chaos: 1, style: 'classic', seed: 'L', options: { order: 1 } });
  const R = new Room(s);
  const A = s.assembly, B = s.board;
  const cs = Object.values(s.groups).map((g) => R.groupCenterWorld(g));
  assert.equal(cs.length, 500);
  for (const c of cs) {
    assert.ok(c.x > B.x0 && c.x < B.x1 && c.y > B.y0 && c.y < B.y1, 'на столе');
    assert.ok(!(c.x > A.x0 && c.x < A.x1 && c.y > A.y0 && c.y < A.y1), 'не в зоне сборки');
  }
  const minD = Math.min(...cs.slice(0, 200).flatMap((a, i) => cs.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))));
  assert.ok(minD > 40 * 1.05, 'не налезают друг на друга: ' + minD.toFixed(1));
});
test('2500 кусочков тоже помещаются', () => {
  const s = createRoomState({ id: 'r', name: 't', image: { file: 'x', width: 3600, height: 3600 }, cols: 50, rows: 50, chaos: 1, style: 'classic', seed: 'L2', options: { order: 1 } });
  assert.ok(Object.values(s.groups).every((g) => g.table === 'main'));
});
test('без запрета кучи — в куче липнет', () => {
  const R = mkRoom({ options: { noStacking: false } });
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  R.place('c', 'A', [putPiece(R, 40, 10, 5)]);
  assert.equal(R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true }).snaps, 1);
});

console.log('Точное число кусочков');
test('ровно N для обычных чисел', () => {
  for (const [n, w, h] of [[100, 1600, 1000], [250, 1920, 1080], [1000, 800, 600], [72, 1000, 1000], [300, 1920, 1080], [2500, 400, 300], [500, 300, 2000]]) {
    const g = chooseGrid(n, w, h);
    assert.equal(g.cols * g.rows, g.count);
    assert.ok(g.exact, `${n} -> ${g.cols}x${g.rows}`);
    const pa = g.aspect / (g.cols / g.rows);
    assert.ok(pa >= 0.79 && pa <= 1.26);
  }
});
test('простое число — ближайшее с подсказкой', () => {
  const g = chooseGrid(997, 1600, 1000);
  assert.ok(!g.exact && Math.abs(g.count - 997) <= 60 && g.loss <= 0.15);
});

console.log('Адреса подключения');
test('IP и порт по умолчанию', () => {
  assert.equal(parseJoinUrl('26.12.34.56:47800'), 'ws://26.12.34.56:47800');
  assert.equal(parseJoinUrl('26.12.34.56', 47800), 'ws://26.12.34.56:47800');
  assert.equal(parseJoinUrl('192.168.1.5', 48000), 'ws://192.168.1.5:48000');
  assert.equal(parseJoinUrl('[::1]:47800'), 'ws://[::1]:47800');
  assert.equal(parseJoinUrl('[::1]', 47800), 'ws://[::1]:47800');
});
test('https:// и wss:// ссылки (туннели)', () => {
  assert.equal(parseJoinUrl('https://foo-bar.trycloudflare.com'), 'wss://foo-bar.trycloudflare.com');
  assert.equal(parseJoinUrl('https://foo-bar.trycloudflare.com/'), 'wss://foo-bar.trycloudflare.com');
  assert.equal(parseJoinUrl('wss://foo-bar.trycloudflare.com'), 'wss://foo-bar.trycloudflare.com');
  assert.equal(parseJoinUrl('wss://example.com:8443/room?k=1'), 'wss://example.com:8443/room?k=1');
  assert.equal(parseJoinUrl('http://example.com/ws'), 'ws://example.com/ws');
  assert.equal(parseJoinUrl('ws://26.12.34.56:47800'), 'ws://26.12.34.56:47800');
});
test('некорректные адреса отклоняются', () => {
  assert.equal(parseJoinUrl(''), null);
  assert.equal(parseJoinUrl('   '), null);
  assert.equal(parseJoinUrl('https://'), null);
  assert.equal(parseJoinUrl('foo bar'), null);
  assert.equal(parseJoinUrl('26.12.34.56:99999'), null);
});

console.log('Cloudflare Tunnel');
test('tunnelAsset подбирает бинарник по платформе и архитектуре', () => {
  assert.deepEqual(tunnelAsset('win32', 'x64'), { asset: 'cloudflared-windows-amd64.exe', binName: 'cloudflared.exe', isTarGz: false });
  assert.deepEqual(tunnelAsset('win32', 'ia32'), { asset: 'cloudflared-windows-386.exe', binName: 'cloudflared.exe', isTarGz: false });
  assert.deepEqual(tunnelAsset('linux', 'x64'), { asset: 'cloudflared-linux-amd64', binName: 'cloudflared', isTarGz: false });
  assert.deepEqual(tunnelAsset('linux', 'arm64'), { asset: 'cloudflared-linux-arm64', binName: 'cloudflared', isTarGz: false });
  assert.deepEqual(tunnelAsset('darwin', 'arm64'), { asset: 'cloudflared-darwin-arm64.tgz', binName: 'cloudflared', isTarGz: true });
  assert.deepEqual(tunnelAsset('darwin', 'x64'), { asset: 'cloudflared-darwin-amd64.tgz', binName: 'cloudflared', isTarGz: true });
  assert.equal(tunnelAsset('freebsd', 'x64'), null);
});
test('extractTunnelUrl находит trycloudflare.com в выводе cloudflared', () => {
  const log = '2026-12-19T14:00:00Z INF |  https://Alpha-Beta-Gamma-42.trycloudflare.com  |';
  assert.equal(extractTunnelUrl(log), 'https://alpha-beta-gamma-42.trycloudflare.com');
  assert.equal(extractTunnelUrl('no url here'), null);
});

console.log(`\nВсе тесты пройдены: ${passed}`);
