// Тесты логики прилипания: node test/logic.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRoomState, Room, parseJoinUrl, migrateState } from '../src/shared/room-logic.js';
const OLD_CUT_SUM = 124300.56177488825; // контрольная сумма нарезки версии 0.8 (хаос 4)
import { generatePuzzle, rotPoint, rotateGroupAround, chooseGrid } from '../src/shared/geometry.js';
import { tunnelAsset, extractTunnelUrl } from '../src/main/tunnel.js';
import {
  RARITIES, ACH_CATEGORIES, ACHIEVEMENTS, ACH_MAP,
  AVATAR_PRESETS, FRAMES, BANNERS, TITLES, FRAME_MAP, BANNER_MAP, TITLE_MAP,
  CARD_MAX_AVATAR_BYTES,
  xpToNextLevel, levelFromXp, isUnlocked, dateKey, prevDateKey, calcStreak,
  createProfile, migrateProfile, applyProfileEvent, reconcileWithRooms,
  buildProfileCard, sanitizeCard, upsertFriendFromCard,
  encodeFriendCode, decodeFriendCode,
} from '../src/shared/profile-logic.js';
import { ProfileStorage } from '../src/main/profile-storage.js';
import { Storage } from '../src/main/storage.js';
import {
  getProfileExportInfo, exportProfileArchive,
  inspectProfileArchive, importProfileArchive,
} from '../src/main/profile-archive.js';
import {
  ROOM_STATUSES, CONTENT_RATINGS, SORT_FIELDS, GROUP_MODES, SIZE_BUCKETS,
  sanitizeTag, sanitizeTags, sanitizeRoomMeta, sanitizeFolders,
  effectiveRoomStatus, contentVisibility, parseSearchQuery,
  filterAndSortRooms, groupRooms, collectLibraryCounts, collectTagCounts,
  countActiveFilters, folderSubtreeIds, folderDisplayPath, reorderTreeNode, moveTreeNodeStep,
} from '../src/shared/library-logic.js';
import { DICT } from '../src/renderer/js/i18n-dict.js';
import { buildCurveData, pointInPiece } from '../src/renderer/js/curves.js';
import { SpatialHashGrid } from '../src/renderer/js/spatial-grid.js';
import { potpack, munkres, planSpread, planPack, planRepel } from '../src/renderer/js/sorting.js';
import { computeFaceTransform } from '../src/renderer/js/webgl.js';
import { CHEATS, RULE_PRESETS, matchRulePreset } from '../src/renderer/js/rules.js';
import { analyzeImageData, rollSmartPuzzle } from '../src/shared/image-analysis.js';
import { activeHoliday, gregorianEaster, HOLIDAYS } from '../src/shared/holidays.js';
import {
  parseImageMeta, parseSidecarText, parseBooruResponse, parseBooruPosts, parseBooruUrl, parseBooruHtml,
  filterAndSortGallery, collectGalleryCounts, detectMime, isVideoMime, isItemUntagged,
  sanitizeGalleryPacks, packSubtreeIds, packDisplayPath, cleanBooruPackLabel, INBOX_PACK_ID,
} from '../src/shared/gallery-logic.js';
import { GalleryStorage } from '../src/main/gallery-storage.js';
import { RoomHost, BACKPRESSURE_THRESHOLD } from '../src/main/host.js';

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
test('один-два кусочка внахлёст — ещё не куча: прилипает', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  R.place('c', 'A', [putPiece(R, 40, 10, 5)]); // один чужой кусочек поверх кусочка 0
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 1, 'один кусочек сверху склейке не мешает');
});
test('куча из 5 кусочков на соседе — не прилипает', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  for (const [pid, dx] of [[40, 8], [41, 14], [42, 4], [43, 12]]) R.place('c', 'A', [putPiece(R, pid, dx, 6)]); // 4 сверху + сам = 5
  const res = R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true });
  assert.equal(res.snaps, 0, 'в куче прилипать нельзя');
});
test('ставим кусочек на кучу из 5 — не прилипает, на 1 лежащий — прилипает', () => {
  const R = mkRoom();
  R.place('c', 'A', [putPiece(R, 0, 0, 0)]);
  for (const pid of [40, 41, 42, 43]) R.place('c', 'A', [putPiece(R, pid, 105, 0)]); // там, куда хотим положить 1
  assert.equal(R.place('c', 'A', [putPiece(R, 1, 100, 0)], { snap: true }).snaps, 0);
  const R2 = mkRoom();
  R2.place('c', 'A', [putPiece(R2, 0, 0, 0)]);
  R2.place('c', 'A', [putPiece(R2, 40, 105, 0)]);
  assert.equal(R2.place('c', 'A', [putPiece(R2, 1, 100, 0)], { snap: true }).snaps, 1);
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

console.log('Профили, достижения и друзья');
test('каталоги профилей целостны и все ссылки unlock валидны', () => {
  const uniqueIds = (arr) => assert.equal(new Set(arr.map((x) => x.id)).size, arr.length);
  uniqueIds(ACHIEVEMENTS);
  uniqueIds(AVATAR_PRESETS);
  uniqueIds(FRAMES);
  uniqueIds(BANNERS);
  uniqueIds(TITLES);
  for (const a of ACHIEVEMENTS) {
    assert.ok(RARITIES[a.rarity], `неизвестная редкость ${a.rarity} у ${a.id}`);
    assert.ok(ACH_CATEGORIES.some((c) => c.id === a.cat), `неизвестная категория ${a.cat} у ${a.id}`);
  }
  for (const item of [...FRAMES, ...BANNERS, ...TITLES]) {
    if (item.unlock?.type === 'ach') assert.ok(ACH_MAP[item.unlock.value], `битая ссылка ачивки ${item.unlock.value}`);
    if (item.unlock?.type === 'level') assert.ok(item.unlock.value >= 1 && item.unlock.value <= 100);
  }
});

test('XP и уровни: монотонный рост и границы', () => {
  const l1 = levelFromXp(0);
  assert.equal(l1.level, 1);
  assert.equal(l1.current, 0);
  assert.equal(l1.needed, xpToNextLevel(1));
  const l2 = levelFromXp(xpToNextLevel(1));
  assert.equal(l2.level, 2);
  assert.equal(l2.current, 0);
  assert.ok(xpToNextLevel(10) > xpToNextLevel(2));
  const lmax = levelFromXp(1e9);
  assert.equal(lmax.level, 100);
  assert.equal(lmax.progress, 1);
});

test('события snap, tick и секретные ачивки', () => {
  const p = createProfile({ id: 'p_test1', name: 'Тест' });
  const r1 = applyProfileEvent(p, { type: 'snap', n: 1, burst: 20, hour: 2, coop: true });
  const ids = r1.unlocked.map((a) => a.id);
  assert.ok(ids.includes('first_snap'));
  assert.ok(ids.includes('snap_burst_10'));
  assert.ok(ids.includes('snap_burst_20'));
  assert.ok(ids.includes('night_owl'));
  assert.ok(r1.xpGained > 0);
  assert.equal(p.stats.coopSnaps, 1);

  const r2 = applyProfileEvent(p, { type: 'snap', n: 1, hour: 6 });
  assert.ok(r2.unlocked.some((a) => a.id === 'early_bird'));

  // 36 тиков по 5 минут = 3 часа за один день
  let unlockedTick = [];
  for (let i = 0; i < 36; i++) {
    unlockedTick.push(...applyProfileEvent(p, { type: 'tick', ms: 300000 }).unlocked.map((a) => a.id));
  }
  assert.ok(unlockedTick.includes('hours_1'));
  assert.ok(unlockedTick.includes('marathon_day'));
});

test('завершение пазла: ачивки и защита от двойного зачёта комнаты', () => {
  const p = createProfile({ id: 'p_test2' });
  const ev = {
    type: 'complete',
    roomId: 'room-1',
    pieces: 1000,
    rotation: true,
    flip: true,
    style: 'square',
    chaos: 4,
    fairPlay: true,
    coop: true,
    activeMs: 180000,
  };
  const r1 = applyProfileEvent(p, ev);
  const ids = new Set(r1.unlocked.map((a) => a.id));
  for (const expectId of [
    'puzzles_1', 'size_100', 'size_300', 'size_500', 'size_1000',
    'rot_puzzle', 'flip_puzzle', 'fair_play', 'square_puzzle', 'chaos_max',
    'fast_puzzle', 'coop_complete',
  ]) {
    assert.ok(ids.has(expectId), `ожидалась ачивка ${expectId}`);
  }
  assert.equal(p.stats.puzzlesCompleted, 1);
  assert.ok(isUnlocked(TITLE_MAP.thousand, p));

  // Повторный complete для той же комнаты не должен засчитываться второй раз
  const xpBefore = p.xp;
  const r2 = applyProfileEvent(p, ev);
  assert.equal(p.stats.puzzlesCompleted, 1);
  assert.equal(r2.xpGained, 0);
  assert.equal(p.xp, xpBefore);
});

test('мета-ачивки, коробки, столы, видео и комнаты', () => {
  const p = createProfile({ id: 'p_test3' });
  applyProfileEvent(p, { type: 'tableCreate', n: 10 });
  applyProfileEvent(p, { type: 'roomCreate', n: 10 });
  applyProfileEvent(p, { type: 'videoExport' });
  applyProfileEvent(p, { type: 'coopPlayers', count: 4 });
  applyProfileEvent(p, { type: 'boxEmptied', pieces: 150 });
  assert.ok(p.achievements.tables_10);
  assert.ok(p.achievements.rooms_10);
  assert.ok(p.achievements.video_export);
  assert.ok(p.achievements.coop_join);
  assert.ok(p.achievements.full_house);
  assert.ok(p.achievements.box_empty);
});

test('серия дней и календарь активности', () => {
  const today = '2026-12-19';
  const d1 = prevDateKey(today);
  const d2 = prevDateKey(d1);
  const d5 = '2026-12-01';
  const daily = {
    [today]: { snaps: 5, activeMs: 0, puzzles: 0 },
    [d1]: { snaps: 0, activeMs: 90000, puzzles: 0 },
    [d2]: { snaps: 1, activeMs: 0, puzzles: 0 },
    [d5]: { snaps: 3, activeMs: 0, puzzles: 0 },
  };
  assert.deepEqual(calcStreak(daily, today), { current: 3, best: 3 });
  delete daily[today];
  assert.deepEqual(calcStreak(daily, today), { current: 2, best: 2 });
  delete daily[d1];
  assert.deepEqual(calcStreak(daily, today), { current: 0, best: 1 });
});

test('reconcileWithRooms идемпотентно переносит статистику комнат', () => {
  const p = createProfile({ id: 'p_rec' });
  const rooms = [
    { id: 'r1', pieces: 120, snaps: 80, activeMs: 600000, completedAt: Date.now(), rotation: true, style: 'classic', chaos: 2 },
    { id: 'r2', pieces: 60, snaps: 25, activeMs: 120000, completedAt: null },
  ];
  const a = reconcileWithRooms(p, rooms);
  assert.ok(a.changed);
  assert.equal(p.stats.snaps, 105);
  assert.equal(p.stats.puzzlesCompleted, 1);
  assert.equal(p.stats.roomsCreated, 2);
  assert.ok(p.achievements.snaps_100);
  const b = reconcileWithRooms(p, rooms);
  assert.equal(b.changed, false);
  assert.equal(p.stats.snaps, 105);
});

test('визитка, санитизация и коды друзей PR1:', () => {
  const p1 = createProfile({ id: 'p_alice', name: 'Алиса', color: '#4da6ff', avatarPreset: 'fox' });
  p1.bio = 'Люблю пазлы на 1000';
  applyProfileEvent(p1, { type: 'snap', n: 1 });
  p1.showcase = ['first_snap', 'fake_id'];
  const validAv = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
  const card = buildProfileCard(p1, validAv);
  assert.equal(card.avatarKind, 'custom');
  assert.deepEqual(card.showcase, ['first_snap']);

  // Проверка санитизации: плохой аватар и неизвестная рамка отбрасываются
  const bad = sanitizeCard({
    uid: 'p_bob',
    name: '  Боб  ',
    color: 'not-a-color',
    level: 999,
    frame: 'hacked',
    banner: 'hacked',
    title: 'hacked',
    avatarKind: 'custom',
    avatarData: 'data:image/svg+xml;base64,PHN2Zz4=',
    showcase: ['first_snap', 'nope'],
  });
  assert.equal(bad.name, 'Боб');
  assert.equal(bad.level, 100);
  assert.equal(bad.frame, 'none');
  assert.equal(bad.avatarKind, 'preset');
  assert.equal(bad.avatarData, null);
  assert.deepEqual(bad.showcase, ['first_snap']);

  // Слишком большой аватар в визитке отбрасывается
  const huge = sanitizeCard({ uid: 'p_big', avatarKind: 'custom', avatarData: 'data:image/png;base64,' + 'A'.repeat(CARD_MAX_AVATAR_BYTES + 10) });
  assert.equal(huge.avatarData, null);

  // Код визитки round-trip + добавление и обновление друга
  const code = encodeFriendCode(p1, '26.1.2.3:47800');
  assert.ok(code.startsWith('PR1:'));
  const decoded = decodeFriendCode(code);
  assert.equal(decoded.card.uid, 'p_alice');
  assert.equal(decoded.card.name, 'Алиса');
  assert.equal(decoded.address, '26.1.2.3:47800');
  assert.equal(decodeFriendCode('PR1:broken'), null);
  assert.equal(decodeFriendCode('hello'), null);

  const p2 = createProfile({ id: 'p_bob', name: 'Боб' });
  assert.equal(upsertFriendFromCard(p2, buildProfileCard(p2)), null); // самого себя добавить нельзя
  const added = upsertFriendFromCard(p2, decoded.card, { address: decoded.address });
  assert.equal(added.added, true);
  assert.equal(p2.friends.length, 1);
  assert.equal(p2.friends[0].lastAddress, '26.1.2.3:47800');

  p1.name = 'Алиса-2';
  const upd = upsertFriendFromCard(p2, buildProfileCard(p1));
  assert.equal(upd.added, false);
  assert.equal(p2.friends[0].name, 'Алиса-2');
  assert.equal(p2.friends[0].lastAddress, '26.1.2.3:47800');
});

test('ProfileStorage: изоляция комнат, миграция rooms/ и аватары', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puzzle-room-prof-'));
  try {
    // Создаём старую папку rooms/ со старой комнатой — должна мигрировать в первый профиль
    const legacyDir = path.join(tmp, 'rooms', 'old-room');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'state.json'), '{"id":"old-room"}');

    const store = new ProfileStorage(tmp);
    const list1 = store.getState();
    assert.equal(list1.profiles.length, 1);
    const firstId = list1.activeId;
    assert.ok(fs.existsSync(path.join(store.activeRoomsDir(), 'old-room', 'state.json')));
    assert.ok(!fs.existsSync(path.join(tmp, 'rooms')));

    // Нельзя удалить единственный профиль
    assert.throws(() => store.delete(firstId));

    // Создаём второй профиль (сразу становится активным) — его папка комнат изолирована
    const st2 = store.create({ name: 'Второй', color: '#52c480', avatarPreset: 'cat' });
    const p2Id = st2.activeId;
    assert.notEqual(p2Id, firstId);
    assert.notEqual(store.activeRoomsDir(), store.roomsDir(firstId));
    assert.ok(!fs.existsSync(path.join(store.activeRoomsDir(), 'old-room')));

    // Переключение назад и обратно
    store.switchTo(firstId);
    assert.equal(store.getState().activeId, firstId);
    store.switchTo(p2Id);
    assert.equal(store.getState().activeId, p2Id);

    // Сохранение и удаление аватара
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const withAv = store.saveAvatar(p2Id, png);
    assert.equal(withAv.avatar.kind, 'custom');
    assert.ok(withAv.avatarData.startsWith('data:image/png;base64,'));
    const noAv = store.saveAvatar(p2Id, null);
    assert.equal(noAv.avatar.kind, 'preset');

    // Удаление второго профиля возвращает активным первый и удаляет папку второго
    const dir2 = store.roomsDir(p2Id);
    store.delete(p2Id);
    assert.equal(store.getState().activeId, firstId);
    assert.ok(!fs.existsSync(dir2));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('экспорт и импорт профиля (.prprofile): полный, выборочный, merge и валидация', () => {
  const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), 'puzzle-room-exp-'));
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'puzzle-room-imp-'));
  try {
    const srcStore = new ProfileStorage(tmp1);
    const srcId = srcStore.getState().activeId;
    const p = srcStore.activeProfile();
    p.name = 'Мастер';
    p.bio = 'Собираю 1000 кусочков';
    p.color = '#4da6ff';
    p.frame = 'gold';
    p.banner = 'aurora_sky';
    p.title = 'collector';
    applyProfileEvent(p, { type: 'snap', n: 15 });
    p.showcase = ['first_snap'];

    // Друг с аватаром и адресом
    const friendCard = sanitizeCard({
      uid: 'p_friend_1', name: 'Друг', color: '#52c480', level: 5,
      avatarKind: 'custom',
      avatarData: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
    });
    upsertFriendFromCard(p, friendCard, { address: '26.1.2.3:47800', note: 'По пятницам' });
    srcStore.saveProfile(p);

    // Кастомный PNG-аватар
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const pngBuf = Buffer.from(pngBase64, 'base64');
    srcStore.saveAvatar(srcId, 'data:image/png;base64,' + pngBase64);

    // Две комнаты с картинками, обратной стороной, миниатюрой и таймлапсом
    const jpgBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]), Buffer.from('FAKEJPEGDATA123456')]);
    const backBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]), Buffer.from('BACKSIDEDATA789')]);
    // Папки библиотеки и метаданные комнат
    const curP = srcStore.activeProfile();
    curP.folders = [
      { id: 'f_nature', name: 'Природа', color: '#52c480', icon: 'image' },
      { id: 'f_space', name: 'Космос', color: '#4da6ff', icon: 'sparkle' },
    ];
    srcStore.saveProfile(curP);
    const srcRooms = new Storage(srcStore.activeRoomsDir(), { direct: true });
    const r1 = srcRooms.create({
      name: 'Альпы', mime: 'image/png', image: pngBuf, thumb: jpgBuf, backImage: backBuf,
      width: 800, height: 600, cols: 4, rows: 3, chaos: 1, style: 'classic',
      meta: { folderId: 'f_nature', status: 'onhold', tags: ['горы', 'зима'], rating: 'nsfw', pinned: true, note: 'Красивый вид' },
    });
    const r2 = srcRooms.create({
      name: 'Космос', mime: 'image/jpeg', image: jpgBuf, thumb: jpgBuf,
      width: 640, height: 480, cols: 3, rows: 3, chaos: 2, style: 'square',
      meta: { folderId: 'f_space', status: 'planned', tags: ['звёзды'] },
    });
    fs.writeFileSync(srcRooms.timelinePath(r1), '{"t":1,"a":"snap"}\n{"t":2,"a":"snap"}\n');

    // Сводка перед экспортом
    const info = getProfileExportInfo(srcStore, srcId);
    assert.equal(info.profile.name, 'Мастер');
    assert.equal(info.profile.hasCustomAvatar, true);
    assert.equal(info.profile.friendsCount, 1);
    assert.equal(info.rooms.length, 2);
    const infoR1 = info.rooms.find((x) => x.id === r1);
    assert.equal(infoR1.hasTimeline, true);
    assert.ok(infoR1.thumb?.startsWith('data:image/jpeg;base64,'));

    // 1. Полный экспорт
    const fullArchive = path.join(tmp1, 'full.prprofile');
    const expRes = exportProfileArchive(srcStore, srcId, fullArchive, {
      appearance: true, progress: true, friends: true, rooms: true, timelines: true,
    });
    assert.equal(expRes.roomsCount, 2);
    assert.ok(expRes.size > 0);

    // Инспект архива
    const summary = inspectProfileArchive(fullArchive);
    assert.equal(summary.profile.name, 'Мастер');
    assert.equal(summary.profile.friendsCount, 1);
    assert.ok(summary.profile.avatarData?.startsWith('data:image/png;base64,'));
    assert.equal(summary.includes.appearance, true);
    assert.equal(summary.includes.progress, true);
    assert.equal(summary.includes.friends, true);
    assert.equal(summary.includes.rooms, true);
    assert.equal(summary.includes.timelines, true);
    assert.equal(summary.rooms.length, 2);
    assert.ok(summary.rooms[0].thumb?.startsWith('data:image/jpeg;base64,'));

    // 2. Импорт в новое хранилище как новый профиль
    const dstStore = new ProfileStorage(tmp2);
    const impNew = importProfileArchive(dstStore, fullArchive, {
      mode: 'new', name: 'Мастер (перенос)',
      appearance: true, progress: true, friends: true, rooms: true, timelines: true,
    });
    assert.equal(impNew.imported.mode, 'new');
    assert.equal(impNew.imported.roomsCount, 2);
    const importedProf = dstStore.activeProfile();
    assert.equal(importedProf.name, 'Мастер (перенос)');
    assert.equal(importedProf.bio, 'Собираю 1000 кусочков');
    assert.equal(importedProf.frame, 'gold');
    assert.equal(importedProf.banner, 'aurora_sky');
    assert.equal(importedProf.avatar.kind, 'custom');
    assert.equal(dstStore.avatarDataUrl(importedProf), 'data:image/png;base64,' + pngBase64);
    assert.equal(importedProf.stats.snaps, 15);
    assert.ok(importedProf.achievements.first_snap);
    assert.equal(importedProf.friends.length, 1);
    assert.equal(importedProf.friends[0].lastAddress, '26.1.2.3:47800');
    assert.ok(importedProf.friends[0].avatarData?.startsWith('data:image/webp;base64,'));
    assert.equal(importedProf.folders.length, 2);
    assert.equal(importedProf.folders[0].id, 'f_nature');

    // Проверяем байт-в-байт картинки, обратную сторону, метаданные и таймлапс у импортированных комнат
    const dstRooms = new Storage(dstStore.activeRoomsDir(), { direct: true });
    const dstList = dstRooms.list();
    assert.equal(dstList.length, 2);
    const dstR1State = dstRooms.loadState(r1);
    assert.equal(dstR1State.id, r1);
    assert.equal(dstR1State.meta.folderId, 'f_nature');
    assert.equal(dstR1State.meta.status, 'onhold');
    assert.equal(dstR1State.meta.rating, 'nsfw');
    assert.equal(dstR1State.meta.pinned, true);
    assert.deepEqual(dstR1State.meta.tags, ['горы', 'зима']);
    assert.equal(dstR1State.meta.note, 'Красивый вид');
    const dstR1Img = dstRooms.loadImage(dstR1State);
    assert.ok(dstR1Img.data.equals(pngBuf));
    assert.ok(dstR1Img.back.equals(backBuf));
    assert.equal(fs.readFileSync(dstRooms.timelinePath(r1), 'utf8'), '{"t":1,"a":"snap"}\n{"t":2,"a":"snap"}\n');

    // 3. Выборочный экспорт: только 1 комната без таймлапсов и без друзей/прогресса
    const partialArchive = path.join(tmp1, 'partial.prprofile');
    const partExp = exportProfileArchive(srcStore, srcId, partialArchive, {
      appearance: true, progress: false, friends: false, rooms: true, roomIds: [r1], timelines: false,
    });
    assert.equal(partExp.roomsCount, 1);
    const partSum = inspectProfileArchive(partialArchive);
    assert.equal(partSum.includes.appearance, true);
    assert.equal(partSum.includes.progress, false);
    assert.equal(partSum.includes.friends, false);
    assert.equal(partSum.includes.rooms, true);
    assert.equal(partSum.includes.timelines, false);
    assert.equal(partSum.rooms.length, 1);
    assert.equal(partSum.rooms[0].id, r1);

    // 4. Merge в существующий профиль: комнаты с тем же ID не перезаписываются, XP/друзья не дублируются
    const mergeRes = importProfileArchive(dstStore, fullArchive, {
      mode: 'merge', targetProfileId: importedProf.id,
      appearance: false, progress: true, friends: true, rooms: true, roomIds: [r1], timelines: false,
    });
    assert.equal(mergeRes.imported.roomsCount, 1);
    assert.equal(dstRooms.list().length, 3); // r1, r2 и копия r1 с новым ID
    const afterMerge = dstStore.activeProfile();
    assert.equal(afterMerge.stats.snaps, 15); // идемпотентно
    assert.equal(afterMerge.friends.length, 1); // без дубликатов
    assert.equal(afterMerge.folders.length, 2); // папки без дубликатов

    // 5. Битый файл отклоняется
    const badFile = path.join(tmp1, 'broken.prprofile');
    fs.writeFileSync(badFile, 'NOT_AN_ARCHIVE');
    assert.throws(() => inspectProfileArchive(badFile));
  } finally {
    fs.rmSync(tmp1, { recursive: true, force: true });
    fs.rmSync(tmp2, { recursive: true, force: true });
  }
});

test('library-logic: санитизация метаданных, тегов (Gelbooru), папок и эффективный статус', () => {
  assert.equal(sanitizeTag('  ##Night   Sky\n'), 'night_sky');
  assert.equal(sanitizeTag('__blue___eyes__'), 'blue_eyes');
  assert.deepEqual(sanitizeTags('1girl blue_eyes  night_sky, 1girl'), ['1girl', 'blue_eyes', 'night_sky']);
  assert.deepEqual(sanitizeTags(['#Природа', 'природа', '  ', 'космос', 'КОСМОС']), ['природа', 'космос']);
  assert.equal(sanitizeTags(Array.from({ length: 40 }, (_, i) => `tag${i}`)).length, 30);

  const meta = sanitizeRoomMeta({
    status: 'invalid', rating: 'bad', folderId: 'bad id with spaces!',
    tags: ['#One', 'two words', 'one'], pinned: true, note: '  привет  ',
  });
  assert.equal(meta.status, 'auto');
  assert.equal(meta.rating, 'sfw');
  assert.equal(meta.folderId, null);
  assert.deepEqual(meta.tags, ['one', 'two_words']);
  assert.equal(meta.pinned, true);
  assert.equal(meta.note, 'привет');
  assert.equal('favorite' in meta, false);

  const folders = sanitizeFolders([
    { id: 'f1', name: 'Природа', color: '#52c480', icon: 'image' },
    { id: 'f1', name: 'Дубль', color: '#000000', icon: 'star' },
    { id: 'f2', name: '   ', color: '#111111' },
    { id: 'f3', name: 'Арт', color: 'not-hex', icon: 'unknown' },
  ]);
  assert.equal(folders.length, 2);
  assert.equal(folders[0].name, 'Природа');
  assert.equal(folders[1].color, '#e9a84c');
  assert.equal(folders[1].icon, 'folder');

  assert.equal(effectiveRoomStatus({ meta: { status: 'auto' }, progress: 0, snaps: 0, activeMs: 0 }), 'planned');
  assert.equal(effectiveRoomStatus({ meta: { status: 'auto' }, progress: 0.2 }), 'playing');
  assert.equal(effectiveRoomStatus({ meta: { status: 'auto' }, completedAt: 12345 }), 'completed');
  assert.equal(effectiveRoomStatus({ meta: { status: 'onhold' }, completedAt: 12345 }), 'onhold');
  assert.equal(effectiveRoomStatus({ meta: { status: 'dropped' }, progress: 0.5 }), 'dropped');
});

test('library-logic: NSFW/NSFL, safeMode, скрытие счётчиков и тегов', () => {
  const folders = [{ id: 'f_art', name: 'Арт', color: '#e9a84c', icon: 'star' }];
  const rooms = [
    { id: 'r1', name: 'Горы', pieces: 200, progress: 0.4, lastPlayedAt: 100, meta: { rating: 'sfw', folderId: 'f_art', tags: ['горы', 'арт'] } },
    { id: 'r2', name: 'Эротика', pieces: 500, progress: 0, lastPlayedAt: 200, meta: { rating: 'nsfw', folderId: 'f_art', tags: ['арт', 'секрет18'] } },
    { id: 'r3', name: 'Жесть', pieces: 1200, progress: 1, completedAt: 300, lastPlayedAt: 300, meta: { rating: 'nsfl', tags: ['хоррор'] } },
  ];

  assert.equal(contentVisibility(rooms[0], { safeMode: true }), 'show');
  assert.equal(contentVisibility(rooms[1], { nsfwMode: 'blur' }), 'blur');
  assert.equal(contentVisibility(rooms[1], { nsfwMode: 'hide' }), 'hide');
  assert.equal(contentVisibility(rooms[1], { nsfwMode: 'show', safeMode: true }), 'hide');
  assert.equal(contentVisibility(rooms[2], { nsflMode: 'show', safeMode: false }), 'show');

  // При скрытии NSFW/NSFL или safeMode счётчики и облако тегов не «светят» скрытые комнаты
  const safeCounts = collectLibraryCounts(rooms, { safeMode: true }, folders);
  assert.equal(safeCounts.status.all, 1);
  assert.equal(safeCounts.folder.f_art, 1);
  assert.equal(safeCounts.hiddenSensitive, 2);
  assert.equal(safeCounts.totalNsfw, 1);
  assert.equal(safeCounts.totalNsfl, 1);

  const safeTags = collectTagCounts(rooms, { safeMode: true }).map((x) => x.tag);
  assert.deepEqual(safeTags, ['арт', 'горы']);

  // Раздельный режим: NSFW размыт (виден в списке с _vis = 'blur'), NSFL скрыт
  const mixed = filterAndSortRooms(rooms, { nsfwMode: 'blur', nsflMode: 'hide', safeMode: false }, folders);
  assert.equal(mixed.length, 2);
  assert.equal(mixed.find((r) => r.id === 'r2')._vis, 'blur');
  assert.equal(mixed.find((r) => r.id === 'r1')._vis, 'show');
});

test('library-logic: поиск в стиле Gelbooru (tag, -exclude, ~or, *), фильтры, сортировка и группировка', () => {
  const q = parseSearchQuery('  night_sky -winter ~cat* ~dog альпы  ');
  assert.deepEqual(q, { incTerms: ['night_sky', 'альпы'], orTerms: ['cat*', 'dog'], excTerms: ['winter'] });

  const folders = [
    { id: 'f1', name: 'Пейзажи', color: '#52c480', icon: 'image' },
    { id: 'f2', name: 'Аниме', color: '#b47cff', icon: 'sparkle' },
  ];
  const rooms = [
    { id: 'a', name: 'Альпы', pieces: 80, progress: 0.5, lastPlayedAt: 100, createdAt: 10, activeMs: 5000, rotation: true, meta: { folderId: 'f1', tags: ['nature', 'high_mountains'], pinned: false, note: 'Швейцария' } },
    { id: 'b', name: 'Берег', pieces: 300, progress: 1, completedAt: 500, lastPlayedAt: 300, createdAt: 30, activeMs: 9000, flip: true, meta: { folderId: 'f1', tags: ['nature', 'winter'], pinned: true } },
    { id: 'c', name: 'Сакура', pieces: 1200, progress: 0, lastPlayedAt: 200, createdAt: 20, activeMs: 0, boxMode: true, meta: { folderId: 'f2', tags: ['anime', 'cat_ears'], status: 'planned' } },
  ];

  // Поиск по заметке + тег + -исключение
  const resSearch = filterAndSortRooms(rooms, { search: 'швейцария nature -winter' }, folders);
  assert.deepEqual(resSearch.map((r) => r.id), ['a']);

  // Wildcard * и OR (~tag1 ~tag2)
  const resWild = filterAndSortRooms(rooms, { search: 'cat*' }, folders);
  assert.deepEqual(resWild.map((r) => r.id), ['c']);
  const resOrSearch = filterAndSortRooms(rooms, { search: '~winter ~cat*' }, folders);
  assert.deepEqual(resOrSearch.map((r) => r.id), ['b', 'c']);
  const resWildExc = filterAndSortRooms(rooms, { search: '-high_* -cat*' }, folders);
  assert.deepEqual(resWildExc.map((r) => r.id), ['b']);

  // Теги AND vs OR
  const resAnd = filterAndSortRooms(rooms, { includeTags: ['nature', 'high_mountains'], tagMode: 'and' }, folders);
  assert.deepEqual(resAnd.map((r) => r.id), ['a']);
  const resOr = filterAndSortRooms(rooms, { includeTags: ['high_mountains', 'anime'], tagMode: 'or' }, folders);
  assert.deepEqual(resOr.map((r) => r.id), ['c', 'a']);

  // Сортировка по имени (asc): закреплённый 'b' всё равно выше 'a' и 'c'
  const sortedName = filterAndSortRooms(rooms, { sortBy: 'name', sortDir: 'asc' }, folders);
  assert.deepEqual(sortedName.map((r) => r.id), ['b', 'a', 'c']);

  // Фильтр по размеру и режимам + countActiveFilters
  const viewFilt = { sizeBucket: 'l', onlyBox: true };
  assert.equal(countActiveFilters(viewFilt), 2);
  const resSize = filterAndSortRooms(rooms, viewFilt, folders);
  assert.deepEqual(resSize.map((r) => r.id), ['c']);

  // Группировка по папке и по размеру
  const byFolder = groupRooms(sortedName, 'folder', folders);
  assert.deepEqual(byFolder.map((g) => g.key), ['f1', 'f2']);
  const bySize = groupRooms(sortedName, 'size', folders);
  assert.deepEqual(bySize.map((g) => g.key), ['l', 's', 'xs']);
});

test('Storage: метаданные, batchUpdateMeta, clearFolder и сохранение meta при reset', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puzzle-room-lib-'));
  try {
    const st = new Storage(tmp, { direct: true });
    const img = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const id1 = st.create({
      name: 'Пазл 1', mime: 'image/jpeg', image: img, thumb: img,
      width: 400, height: 300, cols: 2, rows: 2, chaos: 0, style: 'classic',
      meta: { folderId: 'f_a', tags: ['лес'], rating: 'nsfw', status: 'planned', pinned: true, note: 'Позже' },
    });
    const id2 = st.create({
      name: 'Пазл 2', mime: 'image/jpeg', image: img, thumb: img,
      width: 400, height: 300, cols: 2, rows: 2, chaos: 0, style: 'classic',
      meta: { folderId: 'f_a', tags: ['море'] },
    });

    // updateMeta с addTags / removeTags
    const upd = st.updateMeta(id1, { addTags: ['горы', 'ЛЕС'], removeTags: ['лес'], pinned: true });
    assert.deepEqual(upd.tags, ['горы']);
    assert.equal(upd.pinned, true);
    assert.equal(upd.rating, 'nsfw');

    // batchUpdateMeta
    const n = st.batchUpdateMeta([id1, id2], { addTags: ['коллекция'], status: 'onhold' });
    assert.equal(n, 2);
    assert.ok(st.loadState(id2).meta.tags.includes('коллекция'));
    assert.equal(st.loadState(id2).meta.status, 'onhold');

    // reset сохраняет метаданные (папку, теги, рейтинг, заметку)
    st.reset(id1);
    const afterReset = st.loadState(id1);
    assert.equal(afterReset.meta.folderId, 'f_a');
    assert.equal(afterReset.meta.rating, 'nsfw');
    assert.equal(afterReset.meta.pinned, true);
    assert.equal(afterReset.meta.note, 'Позже');
    assert.deepEqual(afterReset.meta.tags, ['горы', 'коллекция']);

    // clearFolder сбрасывает folderId у всех комнат папки
    const cleared = st.clearFolder('f_a');
    assert.equal(cleared, 2);
    assert.equal(st.loadState(id1).meta.folderId, null);
    assert.equal(st.loadState(id2).meta.folderId, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('i18n dictionary: all entries [en, uk, ru], all achievements, cosmetics, and library labels translated', () => {
  const seen = new Set();
  for (const row of DICT) {
    assert.equal(row.length, 3, `invalid dictionary row: ${JSON.stringify(row)}`);
    assert.ok(row.every((s) => typeof s === 'string' && s.length > 0), `empty translation: ${JSON.stringify(row)}`);
    seen.add(row[0]);
  }
  const mustHave = [
    ...Object.values(RARITIES).map((x) => x.name),
    ...ACH_CATEGORIES.map((x) => x.name),
    ...ACHIEVEMENTS.flatMap((x) => [x.name, x.desc]),
    ...AVATAR_PRESETS.map((x) => x.name),
    ...FRAMES.map((x) => x.name),
    ...BANNERS.map((x) => x.name),
    ...TITLES.map((x) => x.name),
    ...ROOM_STATUSES.flatMap((x) => [x.name, x.short]),
    ...CONTENT_RATINGS.flatMap((x) => [x.name, x.desc]),
    ...SORT_FIELDS.map((x) => x.name),
    ...GROUP_MODES.map((x) => x.name),
    ...SIZE_BUCKETS.map((x) => x.name),
  ];
  for (const s of mustHave) {
    assert.ok(seen.has(s), `missing translation in DICT: "${s}"`);
  }
});

// ---------- нарезка: на любом уровне хаоса ключи соседей не налезают друг на друга ----------
function rasterOverlap(g, W, H) {
  const cnt = new Uint8Array(W * H);
  for (const pc of g.pieces) {
    const o = pc.outline, P = [[o[0], o[1]]];
    for (let i = 2; i + 5 < o.length + 0; i += 6) {
      const p0 = P[P.length - 1];
      for (let k = 1; k <= 12; k++) { const t = k / 12, u = 1 - t;
        P.push([u*u*u*p0[0] + 3*u*u*t*o[i] + 3*u*t*t*o[i+2] + t*t*t*o[i+4], u*u*u*p0[1] + 3*u*u*t*o[i+1] + 3*u*t*t*o[i+3] + t*t*t*o[i+5]]); }
    }
    for (let y = Math.max(0, Math.floor(pc.bbox.y0)); y <= Math.min(H - 1, Math.ceil(pc.bbox.y1)); y++) {
      const yy = y + 0.5, xs = [];
      for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; if ((a[1] <= yy) !== (b[1] <= yy)) xs.push(a[0] + (yy - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(W - 1, Math.floor(xs[k + 1] - 0.5)); x++) cnt[y * W + x]++;
    }
  }
  let over = 0; for (const v of cnt) if (v > 1) over++;
  return over;
}
test('нарезка: дробный хаос до 6, ключи не налезают друг на друга', () => {
  for (const chaos of [0, 2.5, 4, 5.3, 6]) for (const seed of ['a', 'b', 'c']) {
    const g = generatePuzzle({ cols: 10, rows: 8, width: 600, height: 480, seed, chaos, cutV: 2 });
    assert.equal(rasterOverlap(g, 600, 480), 0, `хаос ${chaos}, нарезка ${seed}: кусочки налезают`);
  }
});
test('нарезка: старые комнаты (без cutV) режутся как раньше', () => {
  const g = generatePuzzle({ cols: 4, rows: 3, width: 400, height: 300, seed: 'old', chaos: 4 });
  const sum = g.pieces.reduce((a, p) => a + p.outline.reduce((x, v) => x + v, 0), 0);
  assert.ok(Math.abs(sum - OLD_CUT_SUM) < 1e-6, 'нарезка старой комнаты изменилась: ' + sum);
});

console.log('Curves, SpatialHashGrid, Sorting, FaceTransform & Host Networking');

test('curves: buildCurveData + pointInPiece matches polygon interior across chaos levels 0..6', () => {
  for (const chaos of [0, 2, 4, 6]) {
    const geo = generatePuzzle({ cols: 5, rows: 4, width: 500, height: 400, seed: 'curve-' + chaos, chaos, cutV: 2 });
    const cd = buildCurveData(geo);
    assert.equal(cd.pieceCount, 20);
    assert.ok(cd.curveCount > 20 * 4 && cd.curveCount <= 20 * 24);
    for (const p of geo.pieces) {
      // Piece core center must be inside
      assert.equal(pointInPiece(cd, p.id, p.center.x, p.center.y), true, `center outside for chaos=${chaos} pid=${p.id}`);
      // Far outside point must be false
      assert.equal(pointInPiece(cd, p.id, p.bbox.x0 - 10, p.bbox.y0 - 10), false);
    }
    // Every interior image pixel (away from border seams) must hit exactly 1 piece
    let exactHits = 0, totalSamples = 0;
    for (let y = 17; y < 390; y += 23) {
      for (let x = 19; x < 490; x += 29) {
        let hits = 0;
        for (let pid = 0; pid < geo.pieces.length; pid++) {
          if (pointInPiece(cd, pid, x, y)) hits++;
        }
        totalSamples++;
        if (hits === 1) exactHits++;
      }
    }
    assert.ok(exactHits / totalSamples > 0.98, `chaos=${chaos}: ${exactHits}/${totalSamples} exact single-piece hits`);
  }
});

test('SpatialHashGrid: O(1) point and rect queries with negative coordinates and Z ordering', () => {
  const grid = new SpatialHashGrid(100);
  const groups = [
    { id: 'g1', z: 1, box: { x0: -250, y0: -180, x1: -120, y1: -80 } },
    { id: 'g2', z: 2, box: { x0: -160, y0: -130, x1: -40, y1: -30 } },
    { id: 'g3', z: 3, box: { x0: 400, y0: 400, x1: 520, y1: 520 } },
  ];
  grid.rebuild(groups, (g) => g.box, 1);
  const pt = grid.queryPoint(-150, -100);
  assert.ok(pt && pt.length === 2);
  assert.equal(pt[0].id, 'g1');
  assert.equal(pt[1].id, 'g2');
  assert.equal(grid.queryPoint(200, 200), null);
  const rect = grid.queryRect(-300, -200, 0, 0);
  assert.equal(rect.size, 2);
  assert.ok(rect.has(groups[0]) && rect.has(groups[1]) && !rect.has(groups[2]));
});

test('sorting: potpack packs mixed rectangles without overlap', () => {
  const boxes = [
    { w: 3, h: 2 }, { w: 2, h: 3 }, { w: 2, h: 2 },
    { w: 1, h: 1 }, { w: 1, h: 1 }, { w: 1, h: 1 }, { w: 1, h: 1 },
  ];
  const res = potpack(boxes, 5);
  assert.ok(res.w >= 3 && res.h >= 3 && res.fill > 0.5);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const ovY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      assert.ok(ovX <= 0 || ovY <= 0, `potpack overlap between ${i} and ${j}`);
    }
  }
});

test('sorting: munkres solves exact minimum-weight assignment', () => {
  const cost = [
    [10, 2, 8, 9],
    [3, 9, 7, 1],
    [4, 8, 1, 6],
  ];
  const assign = munkres(cost);
  assert.deepEqual([...assign], [1, 3, 2]); // total cost = 2 + 1 + 1 = 4 (global optimum)
});

test('sorting: planSpread, planPack, and planRepel produce valid non-overlapping board positions', () => {
  const R = mkRoom({ cols: 6, rows: 5 });
  R.pour(30, 'main', 0, 0);
  const C = {
    geo: R.geo,
    board: R.s.board,
    state: R.s,
    groupWorldBox: (g) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const pid of g.pieces) {
        const b = R.geo.pieces[pid].bbox;
        if (b.x0 < x0) x0 = b.x0; if (b.y0 < y0) y0 = b.y0;
        if (b.x1 > x1) x1 = b.x1; if (b.y1 > y1) y1 = b.y1;
      }
      return { x0: g.x + x0, y0: g.y + y0, x1: g.x + x1, y1: g.y + y1 };
    },
    groupCenter: (g) => R.groupCenterWorld(g),
  };
  const gs = Object.values(R.s.groups).slice(0, 12);
  const spread = planSpread(C, gs);
  assert.equal(spread.length, 12);
  assert.ok(spread.every((it) => Number.isFinite(it.x) && Number.isFinite(it.y)));
  const packed = planPack(C, gs);
  assert.equal(packed.length, 12);
  const repelled = planRepel(C, gs, 'test-repel');
  assert.equal(repelled.length, 12);
});

test('webgl: computeFaceTransform handles mirror, fit modes, and 90-deg rotations', () => {
  const def = computeFaceTransform(1000, 800, 1000, 800, { fit: 'stretch', rot: 0, mirror: true });
  assert.equal(def.pad, 0);
  // (0, 0) -> (1, 0) when mirrored
  const [a, b, c, d, e, f] = def.xf;
  assert.ok(Math.abs(a * 0 + b * 0 + c - 1) < 1e-6);
  assert.ok(Math.abs(d * 0 + e * 0 + f - 0) < 1e-6);
  const padXf = computeFaceTransform(1000, 500, 500, 500, { fit: 'pad', rot: 1, mirror: true });
  assert.equal(padXf.pad, 1);
  // Center (0.5, 0.5) always maps to (0.5, 0.5)
  const cx = padXf.xf[0] * 0.5 + padXf.xf[1] * 0.5 + padXf.xf[2];
  const cy = padXf.xf[3] * 0.5 + padXf.xf[4] * 0.5 + padXf.xf[5];
  assert.ok(Math.abs(cx - 0.5) < 1e-6 && Math.abs(cy - 0.5) < 1e-6);
});

test('room-logic: vertical-axis mirror flip swaps 90/270 deg rotations and preserves 0/180', () => {
  const R = mkRoom({ rotation: true, options: { flip: true } });
  R.pour(4, 'main', 0, 0);
  const gs = Object.values(R.s.groups).filter((g) => g.table === 'main');
  gs[0].rot = 0; gs[0].flipped = false;
  gs[1].rot = 1; gs[1].flipped = false;
  gs[2].rot = 2; gs[2].flipped = false;
  gs[3].rot = 3; gs[3].flipped = false;
  R.flip('c1', gs.map((g) => g.id), { mirror: true });
  assert.equal(gs[0].rot, 0);
  assert.equal(gs[1].rot, 3);
  assert.equal(gs[2].rot, 2);
  assert.equal(gs[3].rot, 1);
  assert.ok(gs.every((g) => g.flipped));
});

test('room-logic: migrateState normalizes legacy Russian default table names to English', () => {
  const s = createRoomState({
    id: 'mig', name: 'M', image: { file: 'x.jpg', width: 400, height: 300, mime: 'image/jpeg' },
    cols: 2, rows: 2, chaos: 0, style: 'classic', seed: 'm',
  });
  s.tables[0].name = 'Главный стол';
  s.tables.push(
    { id: 't1', parent: 'main', name: 'Мини-стол 1', color: '#4a7bd0', marker: 'none' },
    { id: 't2', parent: 'main', name: 'Мини стол 2', color: '#4a7bd0', marker: 'none' },
    { id: 't3', parent: 'main', name: 'Края и углы', color: '#e0a030', marker: 'edge' },
    { id: 't4', parent: 'main', name: 'Карман · Alice', color: '#a68836', marker: 'none', pocket: 'Alice' },
  );
  migrateState(s);
  assert.equal(s.tables[0].name, 'Main table');
  assert.equal(s.tables[1].name, 'Mini-table 1');
  assert.equal(s.tables[2].name, 'Mini-table 2');
  assert.equal(s.tables[3].name, 'Edges and corners');
  assert.equal(s.tables[4].name, 'Pocket · Alice');
});

test('RoomHost: 50Hz coalescing, backpressure queueing, targeted position_correction, and revertClient', () => {
  const state = createRoomState({
    id: 'net-test', name: 'Net', image: { file: 'x.jpg', width: 600, height: 400, mime: 'image/jpeg' },
    cols: 3, rows: 2, chaos: 1, style: 'classic', seed: 'net', options: { order: 1 },
  });
  const host = new RoomHost({ state, image: { mime: 'image/jpeg', data: Buffer.from([1, 2, 3]) } });
  try {
    const mkClient = (id, local, bufferedAmount = 0) => {
      const sent = [];
      const ws = { readyState: 1, bufferedAmount, send: (s) => sent.push(JSON.parse(s)), close: () => {}, ping: () => {}, terminate: () => {} };
      const c = { id, ws, local, name: id, color: '#ffffff', alive: true, ready: true, pendingDrags: new Map(), pendingCursors: new Map() };
      host.clients.set(id, c);
      return { c, sent };
    };
    const a = mkClient('c1', true, 0);
    const b = mkClient('c2', false, 0);
    const slow = mkClient('c3', false, BACKPRESSURE_THRESHOLD + 1024);

    const g0 = Object.values(host.room.s.groups)[0];
    const origX = g0.x;

    // Coalescing: 5 drags overwrite to latest single broadcast on flush
    for (let i = 1; i <= 5; i++) {
      host.handle(a.c, { t: 'drag', table: 'main', poses: [[g0.id, i * 10, 20, 0]] });
    }
    assert.equal(b.sent.length, 0);
    host.flushCoalesced();
    assert.equal(b.sent.length, 1);
    assert.equal(b.sent[0].t, 'drag');
    assert.equal(b.sent[0].poses[0][1], 50);
    // Slow client queued instead of pushing to congested socket
    assert.equal(slow.sent.length, 0);
    assert.equal(slow.c.pendingDrags.size, 1);
    // Once buffer drains, drainBackpressure delivers latest pose
    slow.c.ws.bufferedAmount = 0;
    host.drainBackpressure();
    assert.equal(slow.sent.length, 1);
    assert.equal(slow.sent[0].poses[0][1], 50);

    // Targeted position_correction when client tries to move a group held by another player
    host.room.grab('c1', [g0.id]);
    b.sent.length = 0;
    host.handle(b.c, { t: 'place', items: [{ gid: g0.id, x: origX + 999, y: g0.y }] });
    const corr = b.sent.find((m) => m.t === 'position_correction');
    assert.ok(corr && corr.groups.length === 1 && corr.groups[0].id === g0.id);
    host.room.release('c1');

    // Guest moves piece, then host reverts recent guest moves
    host.handle(b.c, { t: 'place', items: [{ gid: g0.id, x: origX + 123, y: g0.y }] });
    assert.ok(Math.abs(host.room.s.groups[g0.id].x - (origX + 123)) < 1);
    const reverted = host.revertClient('c2');
    assert.equal(reverted.length, 1);
    assert.ok(Math.abs(host.room.s.groups[g0.id].x - origX) < 1);
  } finally {
    host.close();
  }
});

test('Rule presets cover all cheats and round-trip via matchRulePreset', () => {
  assert.equal(RULE_PRESETS.length, 4);
  for (const p of RULE_PRESETS) {
    assert.equal(Object.keys(p.patch).length, CHEATS.length);
    assert.equal(matchRulePreset(p.patch), p.id);
  }
  const fair = RULE_PRESETS.find((p) => p.id === 'fair');
  assert.ok(CHEATS.every(([k]) => fair.patch[k] === true));
  const all = RULE_PRESETS.find((p) => p.id === 'all');
  assert.ok(CHEATS.every(([k]) => all.patch[k] === false));
  const normal = RULE_PRESETS.find((p) => p.id === 'normal');
  assert.equal(normal.patch.noPreview, false);
  assert.equal(normal.patch.noGhost, true);
  assert.equal(normal.patch.noEdgeHighlight, true);
  assert.equal(normal.patch.noAutoEdges, true);
  assert.equal(matchRulePreset({ ...normal.patch, noGhost: false }), null);
});

test('Image complexity analysis detects solid/white backgrounds and caps random rolls smartly', () => {
  const W = 120, H = 120;
  // 1. Rich colourful noisy texture everywhere
  const rich = new Uint8ClampedArray(W * H * 4);
  let seed = 1337;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  for (let i = 0; i < W * H; i++) {
    rich[i * 4] = Math.floor(rnd() * 256);
    rich[i * 4 + 1] = Math.floor(rnd() * 256);
    rich[i * 4 + 2] = Math.floor(rnd() * 256);
    rich[i * 4 + 3] = 255;
  }
  const aRich = analyzeImageData(rich, W, H);
  assert.ok(aRich.flatPct < 10, `expected low flatPct for rich texture, got ${aRich.flatPct}`);
  assert.ok(aRich.recommendedMax >= 1500, `expected high recommendedMax for rich image, got ${aRich.recommendedMax}`);

  // 2. Half pure white + half colourful subject
  const halfWhite = new Uint8ClampedArray(rich);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W / 2; x++) {
      const idx = (y * W + x) * 4;
      halfWhite[idx] = 255; halfWhite[idx + 1] = 255; halfWhite[idx + 2] = 255;
    }
  }
  const aHalf = analyzeImageData(halfWhite, W, H);
  assert.ok(aHalf.flatPct >= 45, `expected >=45% flat on half-white image, got ${aHalf.flatPct}`);
  assert.equal(aHalf.rating, 'warn');
  assert.ok(aHalf.recommendedMax <= 450, `expected capped recommendedMax on half-white image, got ${aHalf.recommendedMax}`);

  // 3. Smart randomizer respects cap and avoids square no-tabs on flat images
  for (let i = 0; i < 40; i++) {
    const r = rollSmartPuzzle({
      intensity: 'spicy', min: 150, max: 1200, smartBalance: true,
      rollCount: true, rollCut: true, rollRotation: true, rollFlip: true, rollLayout: true, rollRules: true,
    }, aHalf, rnd);
    assert.ok(r.target >= 150 && r.target <= aHalf.recommendedMax, `expected smart-capped target <= ${aHalf.recommendedMax}, got ${r.target}`);
    assert.equal(r.square, false, 'should never roll square no-tabs on high-flatness image');
    assert.ok(r.chaos >= 0.5 && r.chaos <= 2.25);
    assert.ok(typeof r.rotation === 'boolean' && typeof r.flip === 'boolean' && typeof r.box === 'boolean');
    assert.ok(['fair', 'normal', 'assisted', 'all'].includes(r.rulePreset));
  }
});

test('Seasonal holiday calendar, Easter math, XP boost, and new achievements', () => {
  assert.equal(HOLIDAYS.length, 8);
  assert.deepEqual(gregorianEaster(2026), { month: 4, day: 5 });
  assert.deepEqual(gregorianEaster(2027), { month: 3, day: 28 });

  assert.equal(activeHoliday(new Date(2026, 11, 22).getTime())?.id, 'winter');
  assert.equal(activeHoliday(new Date(2026, 0, 29).getTime())?.id, 'puzzle_day');
  assert.equal(activeHoliday(new Date(2026, 1, 14).getTime())?.id, 'valentine');
  assert.equal(activeHoliday(new Date(2026, 3, 1).getTime())?.id, 'fools');
  assert.equal(activeHoliday(new Date(2026, 3, 5).getTime())?.id, 'spring');
  assert.equal(activeHoliday(new Date(2026, 9, 31).getTime())?.id, 'halloween');
  assert.equal(activeHoliday(new Date(2026, 1, 13).getTime())?.id, 'valentine'); // Feb 13 2026 is Fri 13 + Valentine
  assert.equal(activeHoliday(new Date(2026, 10, 13).getTime())?.id, 'friday13'); // Nov 13 2026 is Friday the 13th
  assert.equal(activeHoliday(new Date(2026, 7, 10).getTime()), null);

  // Holiday snap grants XP boost + unlocks winter achievement + Frost Crystal frame
  const p = createProfile({ name: 'Tester' });
  const winterTs = new Date(2026, 11, 22, 15, 0).getTime();
  const r1 = applyProfileEvent(p, { type: 'snap', n: 10, burst: 35, hour: 15, ts: winterTs });
  assert.ok(p.achievements.holiday_winter, 'winter holiday achievement unlocked');
  assert.ok(p.achievements.snap_burst_35, '35 snap burst achievement unlocked');
  assert.equal(r1.holiday?.id, 'winter');
  assert.ok(isUnlocked(FRAME_MAP.frost, p), 'Frost Crystal frame unlocked by holiday_winter');

  // Complete a 500pc Fair Play + Mystery + Double-sided + Rot + Flip puzzle on Halloween (Saturday Oct 31 2026)
  const halloweenTs = new Date(2026, 9, 31, 20, 0).getTime();
  applyProfileEvent(p, {
    type: 'complete', roomId: 'r1', pieces: 500, fairPlay: true, lockRules: true, boxMode: true, zen: true,
    mystery: true, doubleSided: true, rotation: true, flip: true, chaos: 3.5, activeMs: 600000, ts: halloweenTs,
  });
  assert.ok(p.achievements.fair_play_500, '500pc Fair play unlocked');
  assert.ok(p.achievements.fair_play_locked, 'Iron will unlocked');
  assert.ok(p.achievements.fair_play_rot, 'True purist unlocked');
  assert.ok(p.achievements.box_complete, 'Fresh out of the box unlocked');
  assert.ok(p.achievements.zen_complete, 'Pure zen unlocked');
  assert.ok(p.achievements.chaos_wild_rot, 'Whirlwind unlocked');
  assert.ok(p.achievements.mystery_1, 'Mystery Randomizer unlocked');
  assert.ok(p.achievements.double_sided, 'Double-sided unlocked');
  assert.ok(p.achievements.rot_flip_combo, 'Full chaos rot+flip unlocked');
  assert.ok(p.achievements.weekend_warrior, 'Cozy weekend unlocked');
  assert.ok(p.achievements.holiday_halloween, 'Halloween unlocked');
  assert.ok(isUnlocked(FRAME_MAP.pumpkin_flame, p), 'Jack-o-Lantern frame unlocked');

  // Room.setOptions enforces lockRules strictly (cannot re-enable cheats or weaken challenge rules)
  const fairPatch = RULE_PRESETS.find((x) => x.id === 'fair').patch;
  const lockedState = createRoomState({
    id: 'lock-test', name: 'Locked', image: { file: 'x.jpg', width: 400, height: 300, mime: 'image/jpeg' },
    cols: 3, rows: 2, chaos: 1, style: 'classic', seed: 'lk',
    options: { ...fairPatch, lockRules: true, rotation: true, flip: true, noStacking: true, fairLight: true, snap: 0.2 },
  });
  const lockedRoom = new Room(lockedState);
  lockedRoom.setOptions({ lockRules: false, noPreview: false, noGhost: false, rotation: false, flip: false, noStacking: false, fairLight: false, snap: 0.4, flipAllUp: true, musicPrice: 120 });
  assert.equal(lockedRoom.s.options.lockRules, true, 'lockRules cannot be unlocked');
  assert.equal(lockedRoom.s.options.noPreview, true, 'disabled cheat cannot be re-enabled');
  assert.equal(lockedRoom.s.options.noGhost, true, 'disabled ghost cannot be re-enabled');
  assert.equal(lockedRoom.s.options.rotation, true, 'rotation cannot be turned off when locked');
  assert.equal(lockedRoom.s.options.flip, true, 'flip cannot be turned off when locked');
  assert.equal(lockedRoom.s.options.noStacking, true, 'noStacking cannot be turned off when locked');
  assert.equal(lockedRoom.s.options.fairLight, true, 'fairLight cannot be turned off when locked');
  assert.equal(lockedRoom.s.options.snap, 0.2, 'snap cannot be loosened when locked');
  assert.equal(lockedRoom.s.options.musicPrice, 120, 'harmless options can still be updated');
  lockedRoom.setOptions({ snap: 0.14 });
  assert.equal(lockedRoom.s.options.snap, 0.14, 'stricter snap is still allowed');

  // 3rd holiday unlocks holiday_collector
  applyProfileEvent(p, { type: 'snap', n: 1, hour: 12, ts: new Date(2026, 0, 29, 12, 0).getTime() });
  assert.ok(p.achievements.holiday_puzzle_day);
  assert.ok(p.achievements.holiday_collector, 'Festival spirit unlocked after 3 holidays');
});

test('Gallery logic & storage: SHA-256 dedup, meta:animated, Booru/sidecar tags, packs, and hideCompleted', () => {
  // 1. Minimal animated WebP (RIFF + WEBP + VP8X with anim bit + 2400x1200 dims)
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0); webp.writeUInt32LE(22, 4); webp.write('WEBP', 8);
  webp.write('VP8X', 12); webp.writeUInt32LE(10, 16);
  webp[20] = 0x02; // animation flag
  const wMinus1 = 2399, hMinus1 = 1199;
  webp[24] = wMinus1 & 0xff; webp[25] = (wMinus1 >> 8) & 0xff; webp[26] = (wMinus1 >> 16) & 0xff;
  webp[27] = hMinus1 & 0xff; webp[28] = (hMinus1 >> 8) & 0xff; webp[29] = (hMinus1 >> 16) & 0xff;
  const meta = parseImageMeta(webp, 'Konachan.com - 12345 blue_sky clouds.webp');
  assert.equal(meta.width, 2400);
  assert.equal(meta.height, 1200);
  assert.equal(meta.animated, true);
  assert.ok(meta.tags.includes('meta:animated'));
  assert.ok(meta.tags.includes('meta:highres'));
  assert.ok(meta.tags.includes('meta:wide'));
  assert.ok(meta.tags.includes('blue_sky'));

  // 2. Booru response & sidecar parsing
  const booru = parseBooruResponse('danbooru', [{
    tag_string_general: 'blue_hair star_sky',
    tag_string_meta: 'highres animated',
    rating: 'q',
    source: 'https://example.com/art',
  }]);
  assert.equal(booru.rating, 'nsfw');
  assert.ok(booru.tags.includes('meta:animated'));
  assert.ok(booru.tags.includes('blue_hair'));
  const sidecar = parseSidecarText('forest, sunset, cabin', 'txt');
  assert.deepEqual(sidecar.tags.map((s) => s.trim()), ['forest', 'sunset', 'cabin']);

  // 3. Disk GalleryStorage: folder -> pack, sidecar tags, SHA-256 dedup, hide-used filter
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-gal-'));
  const srcPack = path.join(tmp, 'FriendPack');
  const galDir = path.join(tmp, 'gallery');
  fs.mkdirSync(srcPack, { recursive: true });
  try {
    fs.writeFileSync(path.join(srcPack, 'a.webp'), webp);
    fs.writeFileSync(path.join(srcPack, 'a.txt'), 'night_sky, neon_lights');
    fs.writeFileSync(path.join(srcPack, 'a_dup.webp'), webp); // exact duplicate bytes!

    const gs = new GalleryStorage(galDir);
    const imp1 = gs.importPaths([srcPack]);
    assert.equal(imp1.added, 1, 'should import 1 unique image');
    assert.equal(imp1.duplicates, 1, 'should skip exact SHA-256 duplicate');
    const listed = gs.list();
    assert.equal(listed.packs.length, 1);
    assert.equal(listed.packs[0].name, 'FriendPack');
    assert.equal(listed.items.length, 1);
    assert.ok(listed.items[0].tags.includes('meta:animated'));
    assert.ok(listed.items[0].tags.includes('night_sky'));

    // Search by meta:animated works
    const foundAnim = filterAndSortGallery(listed.items, { search: 'meta:animated' }, listed.packs);
    assert.equal(foundAnim.length, 1);
    const exclAnim = filterAndSortGallery(listed.items, { search: '-meta:animated' }, listed.packs);
    assert.equal(exclAnim.length, 0);

    // Marking item used hides it by default (showUsed: false) and shows when showUsed: true
    gs.markUsed(listed.items[0].id, 'room_1');
    const afterUsed = gs.list([{ id: 'room_1', progress: 0.2, completedAt: null, meta: {} }]);
    assert.equal(afterUsed.items[0].usageState, 'in_progress');
    assert.equal(filterAndSortGallery(afterUsed.items, { showUsed: false }, afterUsed.packs).length, 0);
    assert.equal(filterAndSortGallery(afterUsed.items, { showUsed: true }, afterUsed.packs).length, 1);
    assert.equal(collectGalleryCounts(afterUsed.items, { showUsed: false }, afterUsed.packs).usedCount, 1);

    // Completed room sets usageState = 'completed'
    const afterDone = gs.list([{ id: 'room_1', progress: 1, completedAt: 5000, meta: {} }]);
    assert.equal(afterDone.items[0].usageState, 'completed');

    // Deleting / unlinking room clears usedRoomIds and restores item to unused
    gs.unlinkRoom('room_1');
    const afterUnlink = gs.list([]);
    assert.equal(afterUnlink.items[0].usageState, 'unused');
    assert.equal(afterUnlink.items[0].usedRoomIds.length, 0);
    assert.equal(filterAndSortGallery(afterUnlink.items, { showUsed: false }, afterUnlink.packs).length, 1);

    // importBuffers returns itemIds even for duplicate images
    const dupImp = gs.importBuffers([{ name: 'dup.webp', data: webp }]);
    assert.equal(dupImp.duplicates, 1);
    assert.deepEqual(dupImp.itemIds, [listed.items[0].id]);

    // parseBooruUrl & parseBooruHtml for Gelbooru / Danbooru / direct MD5 URLs
    const gPost = parseBooruUrl('https://gelbooru.com/index.php?page=post&s=view&id=9876543');
    assert.equal(gPost.site, 'gelbooru');
    assert.equal(gPost.postId, '9876543');
    const gImg = parseBooruUrl('https://img3.gelbooru.com/images/aa/bb/0123456789abcdef0123456789abcdef.jpg');
    assert.equal(gImg.md5, '0123456789abcdef0123456789abcdef');
    assert.equal(gImg.isDirectImage, true);
    const dPost = parseBooruUrl('https://danbooru.donmai.us/posts/123456');
    assert.equal(dPost.site, 'danbooru');
    assert.equal(dPost.postId, '123456');
    const ePost = parseBooruUrl('https://e621.net/posts/4567890');
    assert.equal(ePost.site, 'e621');
    assert.equal(ePost.postId, '4567890');
    const eParsed = parseBooruPosts('e621', {
      posts: [{
        id: 4567890,
        rating: 's',
        file: { url: 'https://static1.e621.net/data/aa/bb/0123456789abcdef0123456789abcdef.webm', md5: '0123456789abcdef0123456789abcdef', ext: 'webm' },
        tags: { general: ['forest', 'night'], species: ['wolf'], artist: ['cool_artist'], meta: ['animated', 'highres'] },
        sources: ['https://example.com/src'],
      }],
    });
    assert.equal(eParsed.length, 1);
    assert.equal(eParsed[0].isVideo, true);
    assert.equal(eParsed[0].rating, 'sfw');
    assert.ok(eParsed[0].tags.includes('wolf') && eParsed[0].tags.includes('cool_artist') && eParsed[0].tags.includes('meta:animated'));
    // New e621 v2 schema: top-level array, files: { original, meta }, array tags
    const eV2 = parseBooruPosts('e621', [{
      id: 6943347,
      rating: 'e',
      files: {
        meta: { md5: 'ee5a88fed98e38e29f96a276bd1d84d9', ext: 'jpg' },
        original: { width: 1500, height: 2100, url: 'https://static1.e621.net/data/ee/5a/ee5a88fed98e38e29f96a276bd1d84d9.jpg' },
      },
      tags: ['anthro', 'antlers', 'seraziel'],
      sources: ['https://x.com/Seraziel/status/1'],
    }]);
    assert.equal(eV2.length, 1);
    assert.equal(eV2[0].imageUrl, 'https://static1.e621.net/data/ee/5a/ee5a88fed98e38e29f96a276bd1d84d9.jpg');
    assert.equal(eV2[0].md5, 'ee5a88fed98e38e29f96a276bd1d84d9');
    assert.equal(eV2[0].rating, 'nsfw');
    assert.ok(eV2[0].tags.includes('seraziel'));
    const eSearchUrl = parseBooruUrl('https://e621.net/posts?tags=seraziel+-male');
    assert.equal(eSearchUrl.site, 'e621');
    assert.equal(eSearchUrl.searchTags, 'seraziel -male');
    assert.equal(isItemUntagged({ tags: ['meta:mp4', 'meta:video'] }), true);
    assert.equal(isItemUntagged({ tags: ['meta:mp4', 'wolf'] }), false);
    const htmlParsed = parseBooruHtml('gelbooru', `
      <li class="tag-type-general"><a href="index.php?page=post&amp;s=list&amp;tags=starry_sky">starry sky</a></li>
      <li class="tag-type-meta"><a href="index.php?page=post&amp;s=list&amp;tags=animated">animated</a></li>
      <li>Rating: Safe</li>
      <a href="https://img3.gelbooru.com/images/aa/bb/test.png">Original image</a>
    `);
    assert.ok(htmlParsed.tags.includes('starry_sky'));
    assert.ok(htmlParsed.tags.includes('meta:animated'));
    assert.equal(htmlParsed.rating, 'sfw');
    assert.equal(htmlParsed.imageUrl, 'https://img3.gelbooru.com/images/aa/bb/test.png');

    // Room.tickActive advances activeMs smoothly when active
    const R = mkRoom({ cols: 2, rows: 2 });
    R.pour(4, 'main', 0, 0);
    const g0 = Object.values(R.s.groups)[0];
    R.grab('c1', [g0.id]);
    const t0 = R.lastTick;
    R.tickActive(t0 + 2500);
    assert.equal(R.s.stats.activeMs, 2500);

    // Video MIME sniffing + meta:video & meta:animated auto-tags
    const mp4Buf = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]);
    const webmBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81]);
    assert.equal(detectMime(mp4Buf, 'clip.mp4'), 'video/mp4');
    assert.equal(detectMime(webmBuf, 'loop.webm'), 'video/webm');
    assert.equal(isVideoMime('video/mp4'), true);
    const vidMeta = parseImageMeta(mp4Buf, 'clip.mp4');
    assert.equal(vidMeta.isVideo, true);
    assert.equal(vidMeta.animated, true);
    assert.ok(vidMeta.tags.includes('meta:video'));
    assert.ok(vidMeta.tags.includes('meta:animated'));
    assert.ok(vidMeta.tags.includes('meta:mp4'));

    // Gallery as single source of truth: room references galleryId with ZERO duplicate image file on disk,
    // and deleting from gallery materializes the file into the room so it never breaks!
    const roomsDir = path.join(tmp, 'ref-rooms');
    const roomStore = new Storage(roomsDir, { direct: true, gallery: gs });
    const gItemId = listed.items[0].id;
    const refRoomId = roomStore.create({
      name: 'RefRoom', galleryId: gItemId, image: null, mime: 'image/webp',
      width: 400, height: 200, cols: 2, rows: 2, chaos: 0, style: 'classic',
    });
    const refState = roomStore.loadState(refRoomId);
    assert.equal(refState.image.galleryId, gItemId);
    assert.equal(refState.image.file, null, 'no duplicate image file written in room folder');
    const loadedRef = roomStore.loadImage(refState);
    assert.ok(loadedRef.data.equals(webp), 'loads image bytes directly from gallery');
    // Materialize before gallery deletion -> room keeps working independently
    assert.equal(roomStore.materializeGalleryItems([gItemId], gs), 1);
    gs.remove([gItemId]);
    const afterMatState = roomStore.loadState(refRoomId);
    assert.equal(afterMatState.image.galleryId, undefined);
    assert.ok(afterMatState.image.file && fs.existsSync(path.join(roomStore.roomDir(refRoomId), afterMatState.image.file)));
    assert.ok(roomStore.loadImage(afterMatState).data.equals(webp));

    // hideCompleted in library-logic filters completed rooms out of 'all'
    const rooms = [
      { id: 'r1', name: 'Open', pieces: 100, progress: 0.3, meta: {} },
      { id: 'r2', name: 'Done', pieces: 100, progress: 1, completedAt: 1000, meta: {} },
    ];
    assert.equal(filterAndSortRooms(rooms, { status: 'all', hideCompleted: true }).length, 1);
    assert.equal(filterAndSortRooms(rooms, { status: 'completed', hideCompleted: true }).length, 1);

    // 4. Profile archive (.prprofile) exports and imports Gallery & Packs with SHA-256 dedup on merge
    const ud = path.join(tmp, 'userdata');
    const ps = new ProfileStorage(ud);
    const activeId = ps.data.activeId;
    const profGal = new GalleryStorage(ps.galleryDir(activeId));
    profGal.importPaths([srcPack]);
    const expInfo = getProfileExportInfo(ps, activeId);
    assert.equal(expInfo.gallery.count, 1);
    assert.equal(expInfo.gallery.packsCount, 1);

    const archFile = path.join(tmp, 'backup.prprofile');
    const expRes = exportProfileArchive(ps, activeId, archFile, { gallery: true });
    assert.equal(expRes.galleryCount, 1);
    assert.equal(expRes.includes.gallery, true);

    const insp = inspectProfileArchive(archFile);
    assert.equal(insp.includes.gallery, true);
    assert.equal(insp.gallery.count, 1);

    // Import as new profile -> gallery transferred completely
    const impNew = importProfileArchive(ps, archFile, { mode: 'new', name: 'Clone', gallery: true });
    assert.equal(impNew.imported.galleryCount, 1);
    const cloneGal = new GalleryStorage(ps.galleryDir(impNew.imported.profileId)).list();
    assert.equal(cloneGal.items.length, 1);
    assert.equal(cloneGal.packs.length, 1);
    assert.equal(cloneGal.packs[0].name, 'FriendPack');

    // Merge same archive into clone -> SHA-256 skips duplicate gallery item
    const impMerge = importProfileArchive(ps, archFile, { mode: 'merge', targetProfileId: impNew.imported.profileId, gallery: true });
    assert.equal(impMerge.imported.galleryCount, 0);
    assert.equal(new GalleryStorage(ps.galleryDir(impNew.imported.profileId)).list().items.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Gallery Inbox nested packs, rollup counts, clean labels & skip already-tagged in bulk auto-tag', () => {
  // 1. Hierarchical pack sanitization + cycle protection
  const packs = sanitizeGalleryPacks([
    { id: INBOX_PACK_ID, name: 'Inbox', color: '#4da6ff', icon: 'download', parentId: null, system: true },
    { id: 'pk_a1', name: 'seraziel', color: '#52c480', icon: 'folder', parentId: INBOX_PACK_ID },
    { id: 'pk_a2', name: 'artist_two', color: '#e9a84c', icon: 'folder', parentId: INBOX_PACK_ID },
    { id: 'pk_cyc1', name: 'Cyc1', parentId: 'pk_cyc2' },
    { id: 'pk_cyc2', name: 'Cyc2', parentId: 'pk_cyc1' },
  ]);
  assert.equal(packs.find((p) => p.id === 'pk_a1').parentId, INBOX_PACK_ID);
  assert.equal(packs.find((p) => p.id === 'pk_cyc1').parentId, null, 'cycle broken');
  assert.equal(packDisplayPath(packs, 'pk_a1'), 'Inbox / seraziel');
  assert.equal(packSubtreeIds(packs, INBOX_PACK_ID).size, 3);

  // Clean author/query pack label strips excludes & rating qualifiers
  assert.equal(cleanBooruPackLabel('https://e621.net/posts?tags=seraziel+-male+rating:e', 'e621'), 'seraziel');
  assert.equal(cleanBooruPackLabel('wolf forest -monochrome', 'danbooru'), 'wolf forest');

  // Filtering by Inbox includes items from all child author packs, and counts roll up into Inbox
  const items = [
    { id: 'g1', name: 'a', packId: 'pk_a1', rating: 'sfw', tags: ['wolf'], addedAt: 1 },
    { id: 'g2', name: 'b', packId: 'pk_a2', rating: 'sfw', tags: ['fox'], addedAt: 2 },
    { id: 'g3', name: 'c', packId: null, rating: 'sfw', tags: ['meta:png'], addedAt: 3 },
  ];
  assert.equal(filterAndSortGallery(items, { packId: INBOX_PACK_ID }, packs).length, 2);
  assert.equal(filterAndSortGallery(items, { packId: 'pk_a1' }, packs).length, 1);
  const cnts = collectGalleryCounts(items, {}, packs);
  assert.equal(cnts.pack[INBOX_PACK_ID], 2);
  assert.equal(cnts.pack.pk_a1, 1);
  assert.equal(cnts.pack.pk_a2, 1);
  assert.equal(cnts.pack.none, 1);

  // 2. GalleryStorage Inbox creation + bulk auto-tag skipping already-tagged items + queue pause/resume/persistence
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puzzle-room-inbox-'));
  try {
    const gs = new GalleryStorage(tmp);
    const authorPack = gs._ensurePackByName('seraziel', { parentId: INBOX_PACK_ID });
    assert.ok(gs.data.packs.some((p) => p.id === INBOX_PACK_ID && p.system));
    assert.equal(gs.data.packs.find((p) => p.id === authorPack).parentId, INBOX_PACK_ID);

    const buf1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x11]);
    const buf2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x22]);
    const imp = gs.importBuffers([
      { name: 'tagged.png', data: buf1, tags: ['seraziel', 'wolf'], packId: authorPack },
      { name: 'untagged.png', data: buf2, tags: [], packId: authorPack },
    ]);
    assert.equal(imp.added, 2);
    const [idTagged, idUntagged] = imp.addedIds;

    // Selecting ONLY already-tagged items -> 0 queued, skippedAlreadyTagged = 1
    const allTaggedCheck = gs.enqueueBooruTag([idTagged], { skipTagged: true });
    assert.equal(allTaggedCheck.toScan, 0);
    assert.equal(allTaggedCheck.skippedAlreadyTagged, 1);
    assert.equal(allTaggedCheck.job, null);

    // Selecting ALL items (1 tagged + 1 untagged) -> skips tagged item automatically
    gs._queueRunning = true; // hold runner to inspect queued job synchronously
    const bulkRes = gs.enqueueBooruTag([idTagged, idUntagged]);
    assert.equal(bulkRes.toScan, 1);
    assert.equal(bulkRes.skippedAlreadyTagged, 1);
    assert.equal(bulkRes.job.status, 'queued');

    // Pause, resume, persist & reload (queued/running jobs load as paused)
    assert.equal(gs.pauseBooruJob(bulkRes.job.id), true);
    assert.equal(gs.getBooruQueueState().jobs[0].status, 'paused');
    assert.equal(gs.resumeBooruJob(bulkRes.job.id), true);
    assert.equal(gs.getBooruQueueState().jobs[0].status, 'queued');

    const gs2 = new GalleryStorage(tmp);
    assert.equal(gs2.getBooruQueueState().jobs.length, 1);
    assert.equal(gs2.getBooruQueueState().jobs[0].status, 'paused');
    assert.equal(gs2.removeBooruJob(bulkRes.job.id), true);
    assert.equal(gs2.getBooruQueueState().jobs.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Nested Puzzles folders, rollup counts, tree drag-reorder & step move', () => {
  const rawFolders = [
    { id: 'f_root', name: 'Art', color: '#4da6ff', icon: 'folder', parentId: null },
    { id: 'f_sub1', name: 'Landscapes', color: '#52c480', icon: 'folder', parentId: 'f_root' },
    { id: 'f_sub2', name: 'Portraits', color: '#e9a84c', icon: 'folder', parentId: 'f_root' },
    { id: 'f_other', name: 'Animals', color: '#b47cff', icon: 'star', parentId: null },
    { id: 'f_cyc', name: 'Cyc', color: '#e9a84c', icon: 'folder', parentId: 'f_cyc' },
  ];
  const folders = sanitizeFolders(rawFolders);
  assert.equal(folders.find((f) => f.id === 'f_sub1').parentId, 'f_root');
  assert.equal(folders.find((f) => f.id === 'f_cyc').parentId, null, 'self-parent cleared');
  assert.equal(folderDisplayPath(folders, 'f_sub1'), 'Art / Landscapes');
  assert.equal(folderSubtreeIds(folders, 'f_root').size, 3);

  const rooms = [
    { id: 'r1', name: 'Mountain', pieces: 200, meta: { folderId: 'f_sub1', rating: 'sfw', tags: [] } },
    { id: 'r2', name: 'Face', pieces: 200, meta: { folderId: 'f_sub2', rating: 'sfw', tags: [] } },
    { id: 'r3', name: 'Cat', pieces: 200, meta: { folderId: 'f_other', rating: 'sfw', tags: [] } },
  ];
  assert.equal(filterAndSortRooms(rooms, { folderId: 'f_root' }, folders).length, 2);
  assert.equal(filterAndSortRooms(rooms, { folderId: 'f_sub1' }, folders).length, 1);
  const counts = collectLibraryCounts(rooms, {}, folders);
  assert.equal(counts.folder.f_root, 2);
  assert.equal(counts.folder.f_sub1, 1);
  assert.equal(counts.folder.f_other, 1);

  // Move sibling up / down
  const movedUp = moveTreeNodeStep(folders, 'f_sub2', -1);
  const subOrder = movedUp.filter((f) => f.parentId === 'f_root').map((f) => f.id);
  assert.deepEqual(subOrder, ['f_sub2', 'f_sub1']);

  // Drag reorder: nest f_other inside f_root, then promote back to root
  const nested = reorderTreeNode(folders, 'f_other', 'f_root', 'inside');
  assert.equal(nested.find((f) => f.id === 'f_other').parentId, 'f_root');
  // Prevent cycle: dragging f_root inside its own child f_sub1 is a no-op
  assert.equal(reorderTreeNode(nested, 'f_root', 'f_sub1', 'inside'), nested);
  // Promote f_sub1 to top level before f_root
  const promoted = reorderTreeNode(folders, 'f_sub1', 'f_root', 'before');
  assert.equal(promoted.find((f) => f.id === 'f_sub1').parentId, null);
  assert.equal(promoted[0].id, 'f_sub1');
});

console.log(`\nВсе тесты пройдены: ${passed}`);
