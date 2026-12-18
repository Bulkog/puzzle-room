// Сквозной тест интерфейса: запускать через
//   xvfb-run -s "-screen 0 1600x1000x24" npx electron test/e2e.mjs <картинка.jpg> <папка-для-скриншотов>
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [imgPath, outDir] = process.argv.slice(-2);
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pr-e2e-')));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
await import('../src/main/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => { const s = '[e2e] ' + a.join(' '); console.log(s); fs.appendFileSync(path.join(outDir, 'log.txt'), s + '\n'); };
let failures = 0;
const check = (cond, msg) => { if (cond) log('✓', msg); else { failures++; log('✗', msg); } };

async function shot(win, name) {
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
}
const js = (win, code) => win.webContents.executeJavaScript(code, true);
async function waitFor(win, code, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await js(win, code).catch(() => false)) return true; await sleep(100); }
  throw new Error('timeout: ' + code);
}
function mouse(win, type, x, y, button = 'left', extra = {}) {
  win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button, clickCount: 1, ...extra });
}
async function drag(win, from, to, steps = 12) {
  mouse(win, 'mouseMove', from.x, from.y);
  mouse(win, 'mouseDown', from.x, from.y);
  for (let i = 1; i <= steps; i++) { mouse(win, 'mouseMove', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); await sleep(16); }
  mouse(win, 'mouseUp', to.x, to.y);
  await sleep(250);
}
function key(win, keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

app.whenReady().then(() => run().catch((e) => { log("FATAL", e.stack || e); app.exit(2); }));
async function run() {
log("ready");
await sleep(500);
let win = BrowserWindow.getAllWindows()[0]; for (let i=0;!win && i<50;i++){ await sleep(100); win = BrowserWindow.getAllWindows()[0]; } log("win", !!win);
win.setSize(1600, 1000);
win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) log('console:', msg); });
await waitFor(win, `!!document.querySelector('.room-grid')`);
await sleep(300);
await shot(win, '01-lobby-empty');

// ---- создание комнаты через интерфейс ----
const b64 = fs.readFileSync(imgPath).toString('base64');
await js(win, `document.querySelector('.room-card.new').click()`);
await sleep(300);
await js(win, `(async () => {
  const bin = atob('${b64}'); const u = new Uint8Array(bin.length); for (let i=0;i<bin.length;i++) u[i]=bin.charCodeAt(i);
  const f = new File([u], 'Горы.jpg', { type: 'image/jpeg' });
  const input = document.querySelector('.modal input[type=file]');
  const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files; input.dispatchEvent(new Event('change'));
})()`);
await waitFor(win, `!document.querySelector('.cut-preview').classList.contains('hidden')`);
await js(win, `[...document.querySelectorAll('.chip')].find(b=>b.textContent==='200').click()`);
await js(win, `document.querySelectorAll('.cut-style')[2].click()`);
await js(win, `document.querySelector('.modal .check input').click()`); // — квадраты? нет: первый чекбокс — квадраты
await js(win, `document.querySelector('.modal .check input').click()`); // вернули обратно
await js(win, `(() => { const r = document.querySelectorAll('.modal input[type=range]')[1]; r.value = 20; r.dispatchEvent(new Event('input')); })()`);
await sleep(400);
await shot(win, '02-create-dialog');
const countText = await js(win, `document.querySelector('.count-label').textContent`);
log('count:', countText);
await js(win, `document.querySelector('.modal .btn.primary.big').click()`);

// ---- коробка ----
await waitFor(win, `!!document.querySelector('.box-overlay:not(.hidden)')`, 30000);
await sleep(500);
await shot(win, '03-box-closed');
await js(win, `document.querySelector('.box-actions .btn.primary').click()`);
await sleep(900);
await shot(win, '04-box-open');
await js(win, `document.querySelector('.box-actions .btn.primary').click()`);
await sleep(1600);
await shot(win, '05-poured-pile');
const st1 = await js(win, `(() => { const C = __pr.client; return { box: C.boxCount(), n: C.geo.count, flipped: Object.values(C.state.groups).filter(g=>g.flipped).length }; })()`);
check(st1.box === 0 && st1.n > 150, `высыпано всё: ${st1.n} шт., рубашкой вверх: ${st1.flipped}`);

// ---- разложить (Shift+S) и собрать пару перетаскиванием ----
mouse(win, 'mouseMove', 800, 500);
key(win, 'S', ['shift']);
await sleep(700);
await js(win, `__pr.game.mainView.fitAll()`);
key(win, 'F', []); // ничего не выделено — ничего не должно сломаться
await js(win, `(() => { const C=__pr.client; C.send({t:'options', patch:{flipAllUp:true}}); })()`);
await sleep(600);
await shot(win, '06-spread');

// перетаскиваем кусочек 1 к кусочку 0 так, чтобы встал точно рядом
async function dragPieceToNeighbor(a, b) {
  const r = await js(win, `(() => {
    const G = __pr.game, C = __pr.client, v = G.mainView;
    const ga = C.groupOfPiece(${a}), gb = C.groupOfPiece(${b});
    const pb = C.geo.pieces[${b}];
    // где сейчас центр b, и где он должен быть, если поставить в систему координат группы a
    const cur = C.groupCenter({pieces:[${b}]}, gb);
    const want = C.groupCenter({pieces:[${b}]}, {x: ga.x, y: ga.y, rot: ga.rot});
    v.updateBounds();
    const s1 = v.toScreen(cur.x, cur.y), s2 = v.toScreen(want.x, want.y);
    return { from: {x: s1.x + v.bounds.left, y: s1.y + v.bounds.top}, to: {x: s2.x + v.bounds.left + 4, y: s2.y + v.bounds.top + 3}, rotA: ga.rot, rotB: gb.rot };
  })()`);
  await drag(win, r.from, r.to);
  await sleep(300);
  return js(win, `__pr.client.pieceGroup.get(${a}) === __pr.client.pieceGroup.get(${b})`);
}
const cols = await js(win, `__pr.client.geo.cols`);
// как человек: сначала выносим кусочек 0 на свободное место под раскладкой
{
  const r = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView;
    const b = C.tableBounds('main'); const W = b.x1 - b.x0;
    v.fit({x0: b.x0 - W * 0.8, y0: b.y0, x1: b.x1, y1: b.y1}, 0.02); v.updateBounds();
    const g=C.groupOfPiece(0); const c=C.groupCenter(g); const s=v.toScreen(c.x,c.y);
    const t = v.toScreen(b.x0 - W * 0.5, (b.y0 + b.y1) / 2);
    return { from:{x:s.x+v.bounds.left, y:s.y+v.bounds.top}, to:{x:t.x+v.bounds.left, y:t.y+v.bounds.top} }; })()`);
  await drag(win, r.from, r.to);
}
check(await dragPieceToNeighbor(0, 1), 'перетаскивание: кусочек 1 прилип к кусочку 0');
check(await dragPieceToNeighbor(0, cols), 'кусочек снизу прилип к группе');
check(await dragPieceToNeighbor(1, cols + 1), 'кусочек в «угол» между двумя соседями прилип');
await js(win, `(() => { const C=__pr.client, g=C.groupOfPiece(0); const b=C.groupWorldBox(g); __pr.game.mainView.fit({x0:b.x0-600,y0:b.y0-400,x1:b.x1+600,y1:b.y1+400}); })()`);
await sleep(300);
await shot(win, '07-snapped');

// ---- выделение рамкой (Shift+тянуть) и поворот выключен ----
const sel = await js(win, `(() => { const v=__pr.game.mainView, C=__pr.client; v.updateBounds(); const c=C.groupCenter(C.groupOfPiece(0)); const s=v.toScreen(c.x, c.y); return {l: v.bounds.left + s.x - 160, t: v.bounds.top + s.y - 140}; })()`);
mouse(win, 'mouseMove', sel.l + 30, sel.t + 30);
win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' });
mouse(win, 'mouseDown', sel.l + 30, sel.t + 30, 'left', { modifiers: ['shift'] });
for (let i = 1; i <= 10; i++) { mouse(win, 'mouseMove', sel.l + 30 + i * 30, sel.t + 30 + i * 25, 'left', { modifiers: ['shift'] }); await sleep(16); }
mouse(win, 'mouseUp', sel.l + 330, sel.t + 280, 'left', { modifiers: ['shift'] });
win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' });
await sleep(200);
const selCount = await js(win, `__pr.game.selection.size`);
check(selCount > 0, `рамка выделила групп: ${selCount}`);
await shot(win, '08-selection');

// ---- закрепление ----
const lockRes = await js(win, `(async () => { const G=__pr.game, C=__pr.client; const gid=C.groupOfPiece(0).id; G.toggleLock([gid]); await new Promise(r=>setTimeout(r,300)); const ok = C.group(gid).locked; const grab = await C.request({t:'grab', gids:[gid]}, 'grabbed'); G.toggleLock([gid]); await new Promise(r=>setTimeout(r,300)); return { ok, denied: grab.denied.length, unlocked: !C.group(gid).locked }; })()`);
check(lockRes.ok && lockRes.denied === 1 && lockRes.unlocked, 'закрепление: нельзя взять, потом открепилось');
await js(win, `__pr.game.selection.clear()`);

// ---- авто-сортировка по цвету в мини-столы ----
await js(win, `__pr.game.autoSort('color', 4)`);
await sleep(1500);
const tables = await js(win, `__pr.client.state.tables.map(t => t.name + ':' + __pr.client.tablePieceCount(t.id))`);
log('столы:', tables.join(', '));
check(tables.length === 5, 'создано 4 мини-стола по цвету');
await js(win, `__pr.game.panel.open(true)`);
await sleep(400);
await shot(win, '09-sorted-windows');

// ---- перенос кусочка из окна мини-стола на главный стол перетаскиванием ----
const moveRes = await js(win, `(() => {
  const G=__pr.game, C=__pr.client;
  const w = [...G.windows.values()][0]; const v = w.view; v.updateBounds();
  const g = G.sortedGroups(v.table)[0]; const c = C.groupCenter(g); const s = v.toScreen(c.x, c.y);
  const mv = G.mainView; mv.updateBounds();
  return { gid: g.id, from: {x: s.x+v.bounds.left, y: s.y+v.bounds.top}, to: {x: mv.bounds.left + 420, y: mv.bounds.top + mv.h - 120} };
})()`);
await drag(win, moveRes.from, moveRes.to, 20);
await sleep(300);
check(await js(win, `__pr.client.group('${moveRes.gid}')?.table === 'main'`), 'кусочек перенесён из окна мини-стола на главный стол');

// ---- под-стол внутри мини-стола ----
const sub = await js(win, `(async () => { const C=__pr.client; const parent=C.state.tables[1].id; const r = await C.request({t:'tableCreate', table:{name:'Небо', parent, color:'#3fa3d8', marker:'sky'}}, 'tableCreated'); return C.table(r.id)?.parent === parent; })()`);
check(sub, 'под-стол внутри мини-стола');
await sleep(300);
await shot(win, '10-panel-tree');

// ---- сеть: открываем для LAN, второй игрок заходит из другого окна ----
const lan = await js(win, `window.api.lanStart(47811)`);
check(lan.port === 47811, 'комната открыта для сети на порту 47811, адресов: ' + lan.addresses.length);
const guest = new BrowserWindow({
  width: 1200, height: 800, show: true,
  webPreferences: { preload: path.join(path.dirname(new URL(import.meta.url).pathname), '../src/main/preload.cjs'), contextIsolation: true, sandbox: false, partition: 'persist:guest' },
});
guest.loadFile(path.join(path.dirname(new URL(import.meta.url).pathname), '../src/renderer/index.html'));
await waitFor(guest, `!!document.querySelector('.room-grid')`);
await js(guest, `localStorage.setItem('puzzleroom.settings.v1', JSON.stringify({nickname:'Друг', color:'#3fa3d8'}))`);
await guest.webContents.reload();
await waitFor(guest, `!!document.querySelector('.room-grid')`);
await js(guest, `[...document.querySelectorAll('.lobby-head .btn')].find(b=>b.textContent.includes('Подключиться')).click()`);
await sleep(200);
await js(guest, `(() => { const i=document.querySelector('.modal input'); i.value='127.0.0.1:47811'; i.dispatchEvent(new Event('input')); [...document.querySelectorAll('.modal .btn')].find(b=>b.textContent==='Подключиться').click(); })()`);
await waitFor(guest, `!!(window.__pr.game && document.querySelector('.topbar'))`, 30000);
await sleep(800);
check(await js(win, `__pr.client.players.length`) === 2, 'у хозяина 2 игрока в комнате');
check(await js(guest, `__pr.client.geo.count === ${st1.n} && !__pr.client.isHost`), 'гость получил ту же комнату');

// гость двигает кусочек — хозяин видит
const gMove = await js(guest, `(() => { const C=__pr.client; const g=Object.values(C.state.groups).find(g=>g.pieces.length===1 && !g.locked && g.table!=='box'); C.send({t:'place', items:[{gid:g.id, x:g.x+333, y:g.y+111}], snap:false}); return {gid:g.id, x:g.x+333}; })()`);
await sleep(500);
check(Math.abs(await js(win, `__pr.client.group('${gMove.gid}').x`) - gMove.x) < 0.01, 'движение гостя видно у хозяина');
// курсор гостя
await js(guest, `__pr.client.send({t:'cursor', table:'main', x: __pr.client.groupOfPiece(0).x + 200, y: __pr.client.groupOfPiece(0).y + 200})`);
// чат
await js(guest, `__pr.client.send({t:'chat', text:'Привет! Я собираю небо 🙂'})`);
await sleep(500);
await shot(win, '11-host-with-guest');
await shot(guest, '12-guest-view');

// гость не может взять кусочек, который держит хозяин
const holdRes = await js(win, `(async()=>{ const C=__pr.client; const g=Object.values(C.state.groups).find(g=>g.pieces.length===1 && g.table!=='box'); const r=await C.request({t:'grab', gids:[g.id]}, 'grabbed'); return g.id; })()`);
const gDenied = await js(guest, `(async()=>{ const r=await __pr.client.request({t:'grab', gids:['${holdRes}']}, 'grabbed'); return r.denied.length; })()`);
check(gDenied === 1, 'кусочек, который держит хозяин, гость взять не может');
await js(win, `__pr.client.send({t:'release', gids:['${holdRes}']})`);

// ---- хоткеи помощи, статистика ----
key(win, 'F1');
await sleep(300);
await shot(win, '13-help');
await js(win, `document.querySelector('.modal-head .icon-btn').click()`);
await js(win, `document.querySelector('.topbar .tb-btn[title="Статистика"]').click()`);
await sleep(300);
await shot(win, '14-stats');
await js(win, `document.querySelector('.modal-head .icon-btn').click()`);

// ---- выход: сохранение и список комнат ----
await js(guest, `__pr.game.exit(true)`);
await sleep(300);
await js(win, `__pr.game.exit(true)`);
await waitFor(win, `document.querySelectorAll('.room-card:not(.new)').length === 1`);
await sleep(400);
await shot(win, '15-lobby-after');

log(failures ? `ОШИБОК: ${failures}` : 'ВСЁ ОК');
app.exit(failures ? 1 : 0);
}
