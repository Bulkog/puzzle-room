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

// держим кусочек ЛКМ; по желанию — ПКМ-перетаскивание стола (dx) или клик ПКМ (dx = 0)
async function holdPieceAndRmb(win, { dx = -220, finalMove = 12 } = {}) {
  const r = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; v.updateBounds();
    for (const g of G.sortedGroups('main')) { if (g.pieces.length!==1 || g.locked || g.flipped) continue;
      const c=C.groupCenter(g), q=v.toScreen(c.x,c.y), X=q.x+v.bounds.left, Y=q.y+v.bounds.top;
      if (X < 420 || X > 1300 || Y < 200 || Y > 800) continue;
      if (document.elementFromPoint(X, Y) === v.canvas) return { gid:g.id, x:X, y:Y, cx:c.x, cy:c.y, cam:{...v.cam}, rot:g.rot }; }
    return null; })()`);
  if (!r) return null;
  const L = { modifiers: ['leftButtonDown'] }, LR = { modifiers: ['leftButtonDown', 'rightButtonDown'] };
  mouse(win, 'mouseMove', r.x, r.y); await sleep(40);
  mouse(win, 'mouseDown', r.x, r.y, 'left', L); await sleep(40);
  for (let i = 1; i <= 4; i++) { mouse(win, 'mouseMove', r.x + i * 5, r.y, 'left', L); await sleep(20); }
  const px = r.x + 20;
  // в куче под курсором может оказаться другой кусочек — берём тот, что реально в руке
  const held = await js(win, `(() => { const G=__pr.game, C=__pr.client; const it=G.drag?.items[0]; if (!it) return null; const g=C.group(it.gid); const c=C.groupCenter(g); return { gid: it.gid, rot: it.rot, cx: c.x, cy: c.y, n: G.drag.items.length }; })()`);
  if (held) Object.assign(r, held);
  mouse(win, 'mouseDown', px, r.y, 'right', LR); await sleep(60);
  for (let i = 1; i <= 10; i++) { mouse(win, 'mouseMove', px + dx * i / 10, r.y, 'right', LR); await sleep(25); }
  mouse(win, 'mouseUp', px + dx, r.y, 'right', L); await sleep(60);
  mouse(win, 'mouseMove', px + dx + finalMove, r.y, 'left', L); await sleep(60);
  const during = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; if (!G.drag) return { holding: false };
    const it=G.drag.items[0], p=G.dragPose(it, v), c=C.groupCenter(C.group(it.gid), p), q=v.toScreen(c.x, c.y);
    const d0 = Math.hypot(q.x + v.bounds.left - ${px + dx + finalMove}, q.y + v.bounds.top - ${r.y});
    return { cam: {...v.cam}, holding: true, underCursor: d0 < 60 }; })()`);
  mouse(win, 'mouseUp', px + dx + finalMove, r.y); await sleep(500);
  const after = await js(win, `(() => { const C=__pr.client, g=C.group('${r.gid}'); const c=C.groupCenter(g); return { cx:c.x, cy:c.y, rot:g.rot, cam:{...__pr.game.mainView.cam} }; })()`);
  return { r, during, after };
}
async function drag(win, from, to, steps = 12) {
  mouse(win, 'mouseMove', from.x, from.y);
  mouse(win, 'mouseDown', from.x, from.y, 'left', { modifiers: ['leftButtonDown'] });
  for (let i = 1; i <= steps; i++) { mouse(win, 'mouseMove', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps, 'left', { modifiers: ['leftButtonDown'] }); await sleep(16); }
  mouse(win, 'mouseUp', to.x, to.y);
  await sleep(250);
}
// колесо мыши: в xvfb sendInputEvent не доставляет wheel, поэтому шлём событие прямо в canvas
function wheel(win, x, y, deltaY, mods = {}) {
  return win.webContents.executeJavaScript(`(() => { const e = document.elementFromPoint(${x}, ${y}); e.dispatchEvent(new WheelEvent('wheel', { clientX: ${x}, clientY: ${y}, deltaY: ${deltaY}, shiftKey: ${!!mods.shift}, ctrlKey: ${!!mods.ctrl}, bubbles: true, cancelable: true })); return e.className; })()`, true);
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
await waitFor(win, `!!document.querySelector('.lib-toolbar')`);
await sleep(300);
check(await js(win, `__pr.getSettings().language === 'en' && document.body.textContent.includes('New puzzle') && !document.body.textContent.includes('Новый пазл')`), 'по умолчанию интерфейс на английском');
await shot(win, '00-lobby-en');
await js(win, `__pr.setSettings({ language: 'uk' })`);
await sleep(200);
check(await js(win, `document.body.textContent.includes('Новий пазл')`), 'украинский язык переключается на лету');
await shot(win, '00-lobby-uk');
await js(win, `__pr.setSettings({ language: 'ru' })`); // дальше тест проверяет русские подписи
await sleep(200);
check(await js(win, `document.body.textContent.includes('Новый пазл')`), 'обратно на русский');
await shot(win, '01-lobby-empty');

const b64 = fs.readFileSync(imgPath).toString('base64');
async function createRoom({ count, box = false, flip = false, rotation = false, chaosIdx = 2, order = 85, name }) {
  await js(win, `__pr.lobby.openCreate()`);
  await sleep(300);
  await js(win, `(async () => {
    const bin = atob('${b64}'); const u = new Uint8Array(bin.length); for (let i=0;i<bin.length;i++) u[i]=bin.charCodeAt(i);
    const f = new File([u], '${name}.jpg', { type: 'image/jpeg' });
    const input = document.querySelector('.modal input[type=file]');
    const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files; input.dispatchEvent(new Event('change'));
  })()`);
  await waitFor(win, `!document.querySelector('.cut-preview').classList.contains('hidden')`);
  await js(win, `(() => { const i=document.querySelector('.count-input'); i.value=${count}; i.dispatchEvent(new Event('input'));
    const r=document.querySelectorAll('.lab-range'); r[0].value=${chaosIdx}; r[0].dispatchEvent(new Event('input')); r[1].value=${order}; r[1].dispatchEvent(new Event('input'));
    const labels=[...document.querySelectorAll('.modal .check')];
    const byText=(t)=>labels.find(l=>l.textContent.includes(t)).querySelector('input');
    if (${box}) byText('Начать с коробки').click();
    if (${flip}) byText('рубашкой вверх').click();
    if (${rotation}) byText('Случайно повернуть').click();
  })()`);
  await sleep(400);
}

// ---- комната 1: обычная, с раскладкой вокруг зоны сборки ----
await createRoom({ count: 300, flip: true, name: 'Горы' });
await shot(win, '02-create-dialog');
log('count:', await js(win, `document.querySelector('.count-main').textContent`));
await js(win, `document.querySelector('.modal .btn.primary.big').click()`);
await waitFor(win, `!!(window.__pr.game && window.__pr.game.art && document.querySelector('.hud'))`, 40000);
await waitFor(win, `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
await sleep(3000);
log('камера:', JSON.stringify(await js(win, `({cam: __pr.game.mainView.cam, w: __pr.game.mainView.w, h: __pr.game.mainView.h, board: __pr.client.board})`)));
await shot(win, '03-room-layout');
const st1 = await js(win, `(() => { const C = __pr.client; return { box: C.boxCount(), n: C.geo.count, onMain: C.groupsOn('main').length, flipped: Object.values(C.state.groups).filter(g=>g.flipped).length }; })()`);
check(st1.box === 0 && st1.onMain === st1.n && st1.n === 300, `ровно 300 кусочков разложены на столе, рубашкой вверх: ${st1.flipped}`);

// клик по кусочку рубашкой вверх переворачивает его
async function screenOfPiece(pid) {
  return js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; v.updateBounds(); const g=C.groupOfPiece(${pid}); const c=C.groupCenter(g); const s=v.toScreen(c.x,c.y); return {x:s.x+v.bounds.left, y:s.y+v.bounds.top}; })()`);
}
{
  const pid = await js(win, `(() => { const C=__pr.client; const g=Object.values(C.state.groups).find(g=>g.flipped); return g.pieces[0]; })()`);
  await js(win, `(() => { const C=__pr.client, g=C.groupOfPiece(${pid}); const b=C.groupWorldBox(g); __pr.game.mainView.fit({x0:b.x0-400,y0:b.y0-300,x1:b.x1+400,y1:b.y1+300}); })()`);
  await sleep(200);
  const p = await screenOfPiece(pid);
  mouse(win, 'mouseMove', p.x, p.y); mouse(win, 'mouseDown', p.x, p.y); await sleep(40); mouse(win, 'mouseUp', p.x, p.y);
  await sleep(400);
  check(await js(win, `!__pr.client.groupOfPiece(${pid}).flipped`), 'клик по рубашке перевернул кусочек');
}
await js(win, `__pr.client.send({t:'options', patch:{flipAllUp:true}})`);
await sleep(400);

// сборка в зоне сборки перетаскиванием
async function dragPieceTo(pid, wx, wy) {
  const r = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView;
    const g=C.groupOfPiece(${pid}); const c=C.groupCenter(g);
    // держим и кусочек, и цель в видимой части (не под панелями)
    v.fit({ x0: Math.min(c.x, ${wx}) - 300, y0: Math.min(c.y, ${wy}) - 300, x1: Math.max(c.x, ${wx}) + 300, y1: Math.max(c.y, ${wy}) + 300 }, 0.05);
    v.render(performance.now()); v.updateBounds();
    const s1=v.toScreen(c.x,c.y), s2=v.toScreen(${wx},${wy});
    return {from:{x:s1.x+v.bounds.left,y:s1.y+v.bounds.top}, to:{x:s2.x+v.bounds.left,y:s2.y+v.bounds.top}}; })()`);
  await drag(win, r.from, r.to);
}
async function dragPieceToNeighbor(a, b) {
  const t = await js(win, `(() => { const C=__pr.client; const ga=C.groupOfPiece(${a}); const c=C.groupCenter({pieces:[${b}]}, {x:ga.x,y:ga.y,rot:ga.rot}); return {x:c.x+3, y:c.y+2}; })()`);
  await dragPieceTo(b, t.x, t.y);
  await sleep(250);
  return js(win, `__pr.client.pieceGroup.get(${a}) === __pr.client.pieceGroup.get(${b})`);
}
await js(win, `__pr.game.mainView.fitBoard()`);
await sleep(200);
const cols = await js(win, `__pr.client.geo.cols`);
await dragPieceTo(0, -50, -50);
check(await dragPieceToNeighbor(0, 1), 'кусочек 1 прилип к кусочку 0 в зоне сборки');
check(await dragPieceToNeighbor(0, cols), 'кусочек снизу прилип к группе');
check(await dragPieceToNeighbor(1, cols + 1), 'кусочек в «угол» прилип');
// Ctrl+Z
await dragPieceTo(5, 200, 150);
const before = await js(win, `__pr.client.groupOfPiece(5).x`);
win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Z', modifiers: ['control'] });
win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Z', modifiers: ['control'] });
await sleep(400);
check(Math.abs(await js(win, `__pr.client.groupOfPiece(5).x`) - before) > 10, 'Ctrl+Z вернул кусочек на место');
await js(win, `(() => { const C=__pr.client, b=C.groupWorldBox(C.groupOfPiece(0)); __pr.game.mainView.fit({x0:b.x0-500,y0:b.y0-350,x1:b.x1+500,y1:b.y1+350}); })()`);
await sleep(300);
await shot(win, '04-snapped');
{
  const pts = await js(win, `(() => { const C=__pr.client; const p=C.state.stats.points||{}; return { mine: p[__pr.getSettings().nickname]||0, hud: (document.querySelector('.hud-points')||{}).textContent||'' }; })()`);
  check(pts.mine >= 10 && pts.hud.includes(String(pts.mine)), `очки за соединения начисляются и видны на панели: ${pts.hud}`);
  const mus = await js(win, `(async () => { const m = await import('./js/music.js'); return m.music.style; })()`);
  check(mus === 'piano', 'фоновая музыка играет (стиль: ' + mus + ')');
  const ok = await js(win, `(async () => { const s = await import('./js/sound.js'); const m = await import('./js/music.js');
    for (const k of Object.keys(s.VOICES)) s.sfx.preview('voice', k);
    for (const k of Object.keys(s.CHIMES)) s.sfx.preview('chat', k);
    for (const k of Object.keys(s.FANFARES)) s.sfx.preview('complete', k);
    for (const st of Object.keys(m.MUSIC_STYLES)) { __pr.setSettings({ music: st }); await new Promise(r => setTimeout(r, 400)); }
    __pr.setSettings({ music: 'piano' });
    return Object.keys(s.VOICES).length; })()`);
  check(ok >= 18, `все ${ok} звуков и все стили музыки проигрываются без ошибок`);
}

// зум колесом во время переноса
await js(win, `__pr.game.mainView.fitBoard()`);
await sleep(200);
{
  const p = await screenOfPiece(10);
  const z0 = await js(win, `__pr.game.mainView.cam.zoom`);
  mouse(win, 'mouseMove', p.x, p.y); mouse(win, 'mouseDown', p.x, p.y); mouse(win, 'mouseMove', p.x + 20, p.y + 10);
  await wheel(win, Math.round(p.x + 20), Math.round(p.y + 10), 300);
  await sleep(200);
  const z1 = await js(win, `__pr.game.mainView.cam.zoom`);
  mouse(win, 'mouseUp', p.x + 20, p.y + 10);
  await sleep(200);
  check(z1 !== z0, 'зум работает, пока держишь кусочек');
}

// рамка выделения по ЛКМ на пустом месте
await js(win, `__pr.game.mainView.fitBoard()`);
await sleep(200);
const sel = await js(win, `(() => { const v=__pr.game.mainView, C=__pr.client; v.updateBounds(); const B=C.board, A=C.assembly; const a=v.toScreen(B.x0+20, A.y0), b=v.toScreen(A.x0-5, A.y1); return {a:{x:a.x+v.bounds.left,y:a.y+v.bounds.top}, b:{x:b.x+v.bounds.left,y:b.y+v.bounds.top}}; })()`);
await drag(win, sel.a, sel.b, 10);
const selCount = await js(win, `__pr.game.selection.size`);
check(selCount > 5, `рамка ЛКМ выделила: ${selCount}`);
await shot(win, '05-rect-selection');
// Shift+колесо — распластать
{
  const c = sel.b;
  const spread0 = await js(win, `(() => { const C=__pr.client; const ids=[...__pr.game.selection]; const cs=ids.map(id=>C.groupCenter(C.group(id))); const cx=cs.reduce((a,c)=>a+c.x,0)/cs.length; return cs.reduce((a,c)=>a+Math.abs(c.x-cx),0); })()`);
  mouse(win, 'mouseMove', c.x - 30, c.y - 30);
  const spreadNow = () => js(win, `(() => { const C=__pr.client; const ids=[...__pr.game.selection]; const cs=ids.map(id=>C.groupCenter(C.group(id))); const cx=cs.reduce((a,c)=>a+c.x,0)/cs.length; return cs.reduce((a,c)=>a+Math.abs(c.x-cx),0); })()`);
  for (let i = 0; i < 3; i++) { await wheel(win, Math.round(c.x - 30), Math.round(c.y - 30), -120, { shift: true }); await sleep(40); }
  const mid = await spreadNow();
  check(await js(win, `!!__pr.game.spreadSim`), 'Shift+колесо: кусочки расползаются плавно, а не прыгают');
  await waitFor(win, `!__pr.game.spreadSim`, 10000);
  await sleep(400);
  const spread1 = await spreadNow();
  check(spread1 > spread0 * 1.1 && spread1 > mid, `Shift+колесо раздвинуло выделенные (${spread0.toFixed(0)} → ${mid.toFixed(0)} → ${spread1.toFixed(0)})`);
  const synced = await js(win, `(async () => { const C=__pr.client; await new Promise(r=>setTimeout(r,300)); return [...__pr.game.selection].every(id => { const g=C.group(id); return g && Math.abs(g.x - C.state.groups[id].x) < 1; }); })()`);
  check(synced, 'после расползания позиции ушли на сервер');
}
// Пробел — ровная раскладка, но плавно: кусочки по очереди едут на места
{
  await js(win, `__pr.game.spread([...__pr.game.selection])`);
  await sleep(120);
  const r = await js(win, `__pr.game.anims.size`);
  check(r > 3, `ровная раскладка анимируется (в движении ${r} кусочков)`);
  await sleep(2200);
  check(await js(win, `__pr.game.anims.size === 0`), 'ровная раскладка доехала до конца');
}
// кусочки упираются в край стола, а не уезжают за него и не сбиваются в кучу
{
  await js(win, `__pr.game.mainView.fitBoard()`);
  await sleep(300);
  const r = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; v.updateBounds(); G.selection.clear();
    const gs = G.sortedGroups('main').filter(g => g.pieces.length===1 && !g.locked).slice(0, 3);
    gs.forEach(g => G.selection.add(g.id));
    const c = C.groupCenter(gs[0]); const s = v.toScreen(c.x, c.y);
    const e = v.toScreen(C.board.x1, c.y);
    return { ids: gs.map(g=>g.id), from: {x: s.x+v.bounds.left, y: s.y+v.bounds.top}, edgeX: e.x + v.bounds.left }; })()`);
  const to = { x: Math.min(1590, r.edgeX + 160), y: r.from.y };
  mouse(win, 'mouseMove', r.from.x, r.from.y); await sleep(50);
  mouse(win, 'mouseDown', r.from.x, r.from.y); await sleep(50);
  for (let i = 1; i <= 14; i++) { mouse(win, 'mouseMove', r.from.x + (to.x - r.from.x) * i / 14, to.y, 'left', { modifiers: ['leftButtonDown'] }); await sleep(30); }
  await sleep(200);
  const held = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; return G.drag.items.map(it => { const p=G.dragPose(it, v); return C.groupCenter(C.group(it.gid), p); }); })()`);
  mouse(win, 'mouseUp', to.x, to.y);
  await sleep(700);
  const after = await js(win, `(() => { const C=__pr.client; return ${JSON.stringify(r.ids)}.map(id => C.groupCenter(C.group(id))); })()`);
  const B = await js(win, `__pr.client.board`);
  const inside = held.every(c => c.x <= B.x1 && c.x >= B.x0);
  const same = after.every((c, i) => Math.hypot(c.x - held[i].x, c.y - held[i].y) < 2);
  const spreadKept = Math.abs((after[0].x - after[1].x)) + Math.abs(after[0].y - after[1].y) > 10;
  if (!(inside && same && spreadKept)) log('край стола:', JSON.stringify({ inside, same, spreadKept, held, after, B }));
  check(inside && same && spreadKept, 'за краем стола кусочки прижимаются к краю и остаются там же после отпускания');
  await shot(win, '05b-edge');
}
// держим кусочек ЛКМ и тянем ПКМ — стол едет, кусочек переезжает вместе с видом
{
  await js(win, `__pr.game.selection.clear(); __pr.game.mainView.fitBoard()`);
  await sleep(400);
  const res = await holdPieceAndRmb(win, { dx: -220, finalMove: 12 });
  if (!res) check(false, 'нашёлся кусочек для проверки ПКМ-перетаскивания');
  else {
    const z = res.r.cam.zoom, camShift = (res.after.cam.x - res.r.cam.x) * z, pieceShift = (res.after.cx - res.r.cx) * z;
    // стол уехал на 220 px, а кусочек всё время был под курсором: по столу он сдвинулся только на 20 + 12 px
    check(res.during.holding && Math.abs(camShift - 220) < 25 && Math.abs(pieceShift - 32) < 12 && res.during.underCursor,
      `ЛКМ держит кусочек, ПКМ тянет стол: стол уехал на ${camShift.toFixed(0)} px, кусочек летит с курсором (по столу ${pieceShift.toFixed(0)} px)`);
  }
  await shot(win, '05c-rmb-pan');
}
// держим 6 кусочков: Пробел — плавно расползаются ровной сеткой вокруг курсора, Shift+Пробел — обратно
{
  await js(win, `__pr.game.mainView.fitBoard()`); await sleep(300);
  const r = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; v.updateBounds(); G.selection.clear();
    const gs = G.sortedGroups('main').filter(g => g.pieces.length===1 && !g.locked && !g.flipped).slice(0, 6);
    gs.forEach(g => G.selection.add(g.id));
    for (const g of gs) { const c=C.groupCenter(g), q=v.toScreen(c.x,c.y), X=q.x+v.bounds.left, Y=q.y+v.bounds.top;
      const w=v.toWorld(X,Y), h=v.hitTest(w.x,w.y); if (h && h.g.id===g.id && document.elementFromPoint(X,Y)===v.canvas && X>420 && X<1300 && Y>150 && Y<850) return { x:X, y:Y, n: gs.length }; }
    return null; })()`);
  if (!r) check(false, 'нашлись кусочки для раскладки в руке');
  else {
    const L = { modifiers: ['leftButtonDown'] };
    mouse(win, 'mouseMove', r.x, r.y); await sleep(30);
    mouse(win, 'mouseDown', r.x, r.y, 'left', L); await sleep(40);
    for (let i = 1; i <= 5; i++) { mouse(win, 'mouseMove', r.x + i * 6, r.y + i * 4, 'left', L); await sleep(20); }
    const home = await js(win, `__pr.game.drag.items.map(it => [it.offX, it.offY])`);
    key(win, 'Space'); await sleep(120);
    const moving = await js(win, `!!__pr.game.drag?.layoutAnim`);
    await sleep(1200);
    const grid = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; const bs = G.drag.items.map(it => C.groupWorldBox(C.group(it.gid), G.dragPose(it, v)));
      let ov = 0; for (let i=0;i<bs.length;i++) for (let j=i+1;j<bs.length;j++) { const a=bs[i], b=bs[j]; if (Math.min(a.x1,b.x1)-Math.max(a.x0,b.x0) > 2 && Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0) > 2) ov++; }
      return { ov, n: bs.length, anim: !!G.drag.layoutAnim }; })()`);
    await shot(win, '05d-held-grid');
    key(win, 'Space', ['shift']); await sleep(1200);
    const back = await js(win, `__pr.game.drag.items.map(it => [it.offX, it.offY])`);
    const dist = Math.max(...back.map((b, i) => Math.hypot(b[0] - home[i][0], b[1] - home[i][1])));
    mouse(win, 'mouseUp', r.x + 30, r.y + 20); await sleep(600);
    check(moving && !grid.anim && grid.ov === 0 && grid.n === r.n, `Пробел с ${grid.n} кусочками в руке: плавно разложились сеткой, без наложений`);
    check(dist < 1, 'Shift+Пробел: кусочки в руке съёжились обратно, как были');
  }
}
// Ctrl+клик — закрепить
{
  await js(win, `__pr.game.selection.clear()`);
  const p = await screenOfPiece(0);
  mouse(win, 'mouseMove', p.x, p.y);
  win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1, modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1, modifiers: ['control'] });
  await sleep(400);
  check(await js(win, `__pr.client.groupOfPiece(0).locked`), 'Ctrl+клик закрепил группу');
}

// ---- авто-сортировка в мини-столы ----
await js(win, `__pr.game.autoSort('edges')`);
await sleep(1500);
const tables = await js(win, `__pr.client.state.tables.map(t => t.name + ':' + __pr.client.tablePieceCount(t.id))`);
log('столы:', tables.join(', '));
check(tables.length === 3, 'созданы мини-столы «края» и «середина»');
// перевёрнутые остались на главном — переворачиваем их и сортируем ещё раз: должны лечь на те же столы
{
  // возвращаем часть кусочков с мини-столов на главный (как будто остались несортированными)
  const flipped = await js(win, `(() => { const C=__pr.client; const ids = Object.values(C.state.groups).filter(g => g.table!=='main' && g.pieces.length===1).slice(0, 12); C.send({t:'place', items: ids.map(g => ({gid:g.id, table:'main', x: g.x, y: g.y}))}); return ids.length; })()`);
  await sleep(700);
  await js(win, `__pr.game.autoSort('edges')`);
  await sleep(1500);
  const t2 = await js(win, `(() => { const C=__pr.client; return { n: C.state.tables.length, left: Object.values(C.state.groups).filter(g => g.table==='main' && g.pieces.length===1 && !g.locked).length }; })()`);
  check(flipped > 0 && t2.n === 3 && t2.left <= 2, `повторная авто-сортировка (${flipped} шт.) легла на старые столы: столов ${t2.n}, осталось ${t2.left}`);
}
await js(win, `__pr.game.panel.open(true)`);
await sleep(500);
await shot(win, '06-sorted-windows');

// перенос из окна мини-стола на главный стол
const moveRes = await js(win, `(() => {
  const G=__pr.game, C=__pr.client;
  const w = [...G.windows.values()][0]; const v = w.view; v.updateBounds();
  const g = G.sortedGroups(v.table)[0]; const c = C.groupCenter(g); const s = v.toScreen(c.x, c.y);
  const mv = G.mainView; mv.updateBounds();
  return { gid: g.id, from: {x: s.x+v.bounds.left, y: s.y+v.bounds.top}, to: {x: mv.bounds.left + 420, y: mv.bounds.top + mv.h - 140} };
})()`);
await drag(win, moveRes.from, moveRes.to, 20);
await sleep(300);
check(await js(win, `__pr.client.group('${moveRes.gid}')?.table === 'main'`), 'кусочек перенесён из окна мини-стола на главный стол');
// окно растягивается за левый край
const wbefore = await js(win, `(() => { const r=document.querySelector('.twin:not(.preview)').getBoundingClientRect(); return r.width; })()`);
const edge = await js(win, `(() => { const r=document.querySelector('.twin:not(.preview) .rs-w').getBoundingClientRect(); const x=r.left+r.width/2, y=r.top+r.height/2; return {x, y, under: document.elementFromPoint(x,y)?.className}; })()`);
log('под краем окна:', edge.under);
await js(win, `(() => { const h=document.querySelector('.twin:not(.preview) .rs-w'); window.__ev=[]; for (const t of ['pointerdown','pointermove','pointerup','lostpointercapture','gotpointercapture']) h.addEventListener(t, (e)=>window.__ev.push(t+':'+e.buttons)); })()`);
await drag(win, edge, { x: edge.x - 120, y: edge.y }, 8);
const wafter = await js(win, `document.querySelector('.twin:not(.preview)').getBoundingClientRect().width`);
log('события ручки:', (await js(win, 'window.__ev.slice(0,12).join(" ")')));
check(wafter > wbefore + 80, `окно мини-стола растянулось за левый край: ${Math.round(wbefore)} → ${Math.round(wafter)}`);

// ---- настройки ----
await js(win, `document.querySelector('.hud-btn[data-tip="Внешний вид и настройки"]').click()`);
await sleep(500);
await shot(win, '07-settings-themes');
await js(win, `document.querySelectorAll('.theme-card')[2].click()`);
await sleep(300);
await js(win, `[...document.querySelectorAll('.set-tab')].find(b=>b.textContent.includes('Кусочки')).click()`);
await sleep(400);
await shot(win, '08-settings-pieces');
await js(win, `[...document.querySelectorAll('.set-tab')].find(b=>b.textContent.includes('Стол')).click()`);
await sleep(600);
await shot(win, '09-settings-table');
await js(win, `document.querySelector('.modal-head .icon-btn').click()`);
await sleep(1500);
await shot(win, '10-theme-forest');
await js(win, `(() => { const s = JSON.parse(localStorage.getItem('puzzleroom.settings.v2')); return s.theme; })()`).then((t) => check(t === 'forest', 'тема применилась и сохранилась'));

// ---- панели, правила, карман, мини-карта, лупа, клавиши ----
{
  const grip = await js(win, `(() => { const g=document.querySelector('.hud-right .hud-grip'); const r=g.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2, left: g.parentElement.getBoundingClientRect().left}; })()`);
  await drag(win, grip, { x: grip.x - 300, y: grip.y + 200 }, 10);
  const moved = await js(win, `(() => { const p=document.querySelector('.hud-right').getBoundingClientRect(); return { left: p.left, saved: !!__pr.getSettings().hudPos.right }; })()`);
  check(moved.saved && moved.left < grip.left - 200, 'правую панель перетащили, положение сохранилось');
  await shot(win, '10b-hud-moved');
  await js(win, `__pr.setSettings({ hudPos: {} })`);
}
await js(win, `__pr.client.send({t:'options', patch:{ noEdgeHighlight: true, noAutoColor: true }})`);
await sleep(500);
check(await js(win, `__pr.game.btnEdges.style.display === 'none' && !__pr.game.sortItems().some(i => i && i.label && /colou?r/i.test(i.label))`), 'читы выключаются правилами: кнопка краёв скрыта, сортировки по цвету нет в меню');
await js(win, `__pr.client.send({t:'options', patch:{ noEdgeHighlight: false, noAutoColor: false }})`);
await js(win, `__pr.game.pocket.toggle(true)`);
await sleep(800);
const pocketOk = await js(win, `(() => { const G=__pr.game, C=__pr.client; const t=C.pocketTable(__pr.getSettings().nickname); return !!t && !document.querySelector('.pocket').classList.contains('hidden') && !G.panel.content.textContent.includes('Карман ·'); })()`);
check(pocketOk, 'карман открыт, это личный стол, в списке столов его нет');
{
  await js(win, `(() => { const G=__pr.game, C=__pr.client; const ids = Object.values(C.state.groups).filter(g => g.table!=='main' && !g.flipped && g.pieces.length===1 && !C.table(g.table)?.pocket).slice(0, 6); const A=C.assembly; C.send({t:'place', items: ids.map((g,i)=>({gid:g.id, table:'main', x: A.x0 - C.geo.pw*(1.5+i*1.3) - C.groupImageBox(g).x0 + C.board.x0*0 , y: A.y0 + C.geo.ph*2 - C.groupImageBox(g).y0 })), snap:false}); })()`);
  await sleep(600);
  const r = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; v.fitBoard(); v.render(performance.now()); v.updateBounds();
    let g, s;
    for (const x of G.sortedGroups('main')) { if (x.pieces.length!==1 || x.locked || x.flipped) continue;
      const c = C.groupCenter(x); const q = v.toScreen(c.x, c.y);
      if (document.elementFromPoint(q.x+v.bounds.left, q.y+v.bounds.top) === v.canvas) { g = x; s = q; break; } }
    if (!g) { const c = G.sortedGroups('main')[0]; const cc=C.groupCenter(c); const q=v.toScreen(cc.x,cc.y); const e=document.elementFromPoint(q.x+v.bounds.left,q.y+v.bounds.top); return { err: (e && (e.className||e.tagName)) + ' ' + JSON.stringify(q) + ' ' + JSON.stringify(v.bounds) + ' n=' + G.sortedGroups('main').length }; }
    const pv = G.pocket.view; pv.updateBounds();
    return { gid: g.id, from: {x:s.x+v.bounds.left, y:s.y+v.bounds.top}, to: {x: pv.bounds.left + pv.w/2, y: pv.bounds.top + pv.h/2} }; })()`);
  if (r.err) log('DBG ' + r.err);
  await drag(win, r.from, r.to, 16);
  await sleep(400);
  check(await js(win, `__pr.client.group('${r.gid}')?.table === __pr.client.pocketTable(__pr.getSettings().nickname).id`), 'кусочек перенесён в карман перетаскиванием');
}
await js(win, `__pr.setSettings({ showMinimap: true })`);
await sleep(600);
check(await js(win, `getComputedStyle(document.querySelector('.minimap')).display !== 'none' && document.querySelector('.minimap canvas').width > 50`), 'мини-карта показана');
await js(win, `(() => { const G=__pr.game; G.lastPointer = {x: 800, y: 500}; G.magnifier.show(); })()`);
await sleep(300);
await shot(win, '10c-pocket-minimap-lens');
check(await js(win, `!document.querySelector('.magnifier').classList.contains('hidden')`), 'лупа показывается');
await js(win, `__pr.game.magnifier.hide(); __pr.game.pocket.toggle(false); __pr.setSettings({ showMinimap: false })`);
{
  const keys = await import('../src/renderer/js/keys.js').catch(() => null);
  await js(win, `(async () => { const k = await import('./js/keys.js'); k.setBinding('preview', 0, 'KeyY'); })()`);
  const before = await js(win, `__pr.game.preview.isOpen()`);
  key(win, 'Y');
  await sleep(200);
  check(await js(win, `__pr.game.preview.isOpen()`) !== before, 'переназначенная клавиша (Y → картинка) работает');
  await js(win, `(async () => { const k = await import('./js/keys.js'); k.resetKeymap(); if (__pr.game.preview.isOpen()) __pr.game.preview.toggle(); })()`);
}
// видео сборки
{
  const v = await js(win, `(async () => {
    const m = await import('./js/video.js');
    const text = await window.api.timeline();
    const lines = text.split('\\n').filter(Boolean).map(JSON.parse);
    const S = { ...__pr.getSettings(), videoSeconds: 2, videoHold: 1, videoRes: 720, videoFps: 24, videoFormat: 'mp4', videoCamera: 'follow' };
    const r = await m.renderVideo(__pr.game, lines, S, () => {}, { v: false });
    return { lines: lines.length, bytes: r.buffer.byteLength, ext: r.ext };
  })()`);
  check(v.lines > 3 && v.bytes > 10000, `видео сборки собрано: ${v.ext}, ${(v.bytes / 1024).toFixed(0)} КБ, записей ходов ${v.lines}`);
}

// ---- сеть: открываем для LAN, второй игрок заходит из другого окна ----
const lan = await js(win, `window.api.lanStart(47811)`);
check(lan.port === 47811, 'комната открыта для сети на порту 47811, адресов: ' + lan.addresses.length);
// защита: без секретного ключа на локальный вход (права хозяина) не пустит; флуд по сети обрывается
{
  const r = await js(win, `(async () => {
    const { PROTOCOL_VERSION } = await import('../shared/room-logic.js');
    const u = new URL(__pr.client.url); u.search = '';
    const noKey = await new Promise((res) => { const w = new WebSocket(u.toString()); w.onclose = (e) => res(e.code); w.onopen = () => {}; setTimeout(() => res('open'), 3000); });
    const flood = await new Promise((res) => {
      const w = new WebSocket('ws://127.0.0.1:47811');
      w.onopen = () => { w.send(JSON.stringify({ t: 'hello', proto: PROTOCOL_VERSION, name: 'Флудер' })); const big = JSON.stringify({ t: 'cursor', x: 1, y: 1 }); const iv = setInterval(() => { if (w.readyState === 1) for (let i = 0; i < 400; i++) w.send(big); }, 50); setTimeout(() => clearInterval(iv), 9000); };
      w.onclose = (e) => res(e.code);
      setTimeout(() => res('still open'), 10000);
    });
    return { noKey, flood };
  })()`);
  check(r.noKey === 1008, 'локальный вход без ключа отклонён: ' + r.noKey);
  check(r.flood === 1008, 'флуд по сети обрывается: ' + r.flood);
  await sleep(500);
}
const guest = new BrowserWindow({
  width: 1200, height: 800, show: true,
  webPreferences: { preload: path.join(path.dirname(new URL(import.meta.url).pathname), '../src/main/preload.cjs'), contextIsolation: true, sandbox: false, partition: 'persist:guest' },
});
guest.loadFile(path.join(path.dirname(new URL(import.meta.url).pathname), '../src/renderer/index.html'));
await waitFor(guest, `!!document.querySelector('.lib-toolbar')`);
await js(guest, `localStorage.setItem('puzzleroom.settings.v2', JSON.stringify({nickname:'Друг', color:'#3fa3d8', language:'ru'}))`);
await guest.webContents.reload();
await waitFor(guest, `!!document.querySelector('.lib-toolbar')`);
await js(guest, `(() => { const p = __pr.getProfile(); if (p) { p.name = 'Друг'; p.color = '#3fa3d8'; } })()`); // в тесте у гостя тот же профиль — даём ему своё имя
await js(guest, `[...document.querySelectorAll('.lobby-head .btn')].find(b=>b.textContent.includes('К другу')).click()`);
await sleep(200);
await js(guest, `(() => { const i=document.querySelector('.modal input'); i.value='http://127.0.0.1:47811/'; i.dispatchEvent(new Event('input')); [...document.querySelectorAll('.modal .btn')].find(b=>b.textContent==='Подключиться').click(); })()`);
await waitFor(guest, `!!(window.__pr.game && document.querySelector('.hud'))`, 30000);
await sleep(800);
check(await js(win, `__pr.client.players.length`) === 2, 'у хозяина 2 игрока в комнате');
check(await js(guest, `__pr.client.geo.count === ${st1.n} && !__pr.client.isHost`), 'гость получил ту же комнату');

// гость двигает кусочек — хозяин видит
const gMove = await js(guest, `(() => { const C=__pr.client; const g=Object.values(C.state.groups).find(g=>g.pieces.length===1 && !g.locked && g.table==='main'); C.send({t:'place', items:[{gid:g.id, x:g.x+33, y:g.y+11}], snap:false}); return {gid:g.id, x:g.x+33}; })()`);
await sleep(500);
check(Math.abs(await js(win, `__pr.client.group('${gMove.gid}').x`) - gMove.x) < 0.01, 'движение гостя видно у хозяина');
// проигрыватель комнаты: хозяин ставит свой файл за очки, гость слышит тот же трек
{
  await js(win, `__pr.client.send({ t: 'options', patch: { musicPrice: 10 } })`);
  await sleep(300);
  const before = await js(win, `__pr.game.jukebox.balance()`);
  await js(win, `(async () => {
    // 3 секунды тихого синуса в WAV
    const sr = 22050, n = sr * 3, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / sr * 2 * Math.PI * 440) * 3000, true);
    __pr.game.jukebox.toggle(true);
    await __pr.game.jukebox.addFile(new File([buf], 'Тестовый трек.wav', { type: 'audio/wav' }));
  })()`);
  await waitFor(win, `!!__pr.client.state.jukebox.current`, 10000);
  await sleep(2500);
  const h = await js(win, `(() => { const J=__pr.game.jukebox; return { title: J.cur.title, playing: !J.audio.paused, bal: J.balance(), src: (J.audio.src||'').slice(0,5) }; })()`);
  check(h.title === 'Тестовый трек' && h.playing && h.bal === before - 10, `хозяин поставил трек за 10 очков и он играет (${before} → ${h.bal})`);
  await waitFor(guest, `!!(__pr.game.jukebox.cur && __pr.game.jukebox.blobs.has(__pr.game.jukebox.cur.mid))`, 15000);
  await sleep(800);
  const g = await js(guest, `(() => { const J=__pr.game.jukebox; return { playing: !J.audio.paused, t: J.audio.currentTime }; })()`);
  check(g.playing, 'гость получил файл и слышит тот же трек');
  await shot(win, '13b-jukebox');
  const denied = await js(guest, `(() => { const J=__pr.game.jukebox; const ok = J.addUrl('https://example.com/a.mp3'); return { ok, bal: J.balance() }; })()`);
  check(!denied.ok, 'без очков гость не может поставить трек (у него ★ ' + denied.bal + ')');
  await waitFor(win, `!__pr.client.state.jukebox.current`, 15000); // трек доиграл — очередь пуста
  check(true, 'трек доиграл, проигрыватель остановился сам');
  await js(win, `__pr.game.jukebox.toggle(false)`);
}
// курсор гостя
await js(guest, `__pr.client.send({t:'cursor', table:'main', x: __pr.client.groupOfPiece(0).x + 200, y: __pr.client.groupOfPiece(0).y + 200})`);
// чат
await js(guest, `__pr.client.send({t:'chat', text:'Привет! Я собираю небо 🙂'})`);
await sleep(500);
await shot(win, '11-host-with-guest');
await shot(guest, '12-guest-view');

// права: хозяин запрещает гостю двигать кусочки
{
  await js(win, `__pr.client.send({ t: 'perms', name: 'Друг', rights: { move: false } })`);
  await sleep(500);
  const r = await js(guest, `(async () => { const C=__pr.client; const g=Object.values(C.state.groups).find(g=>g.pieces.length===1 && g.table==='main' && !g.locked); const x0 = g.x; const res = await C.request({t:'grab', gids:[g.id]}, 'grabbed'); return { denied: res.denied.length, can: C.can('move') }; })()`);
  check(r.denied === 1 && r.can === false, 'хозяин запретил гостю двигать кусочки — сервер не даёт');
  await js(win, `__pr.client.send({ t: 'perms', name: 'Друг', rights: { move: true } })`);
  await sleep(300);
}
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
await js(win, `document.querySelector('.hud-btn[data-tip="Статистика"]').click()`);
await sleep(300);
await shot(win, '14-stats');
await js(win, `document.querySelector('.modal-head .icon-btn').click()`);

// ---- выход ----
await js(guest, `__pr.game.exit(true)`);
await sleep(300);
guest.close();
win.focus();
await js(win, `__pr.game.exit(true)`);
await waitFor(win, `document.querySelectorAll('.room-card').length === 1`);
{
  await sleep(500);
  const p = await js(win, `(() => { const b=document.querySelector('.room-card .room-qactions .room-qbtn:last-child'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
  mouse(win, 'mouseMove', p.x, p.y); await sleep(300);
  mouse(win, 'mouseDown', p.x, p.y); await sleep(50); mouse(win, 'mouseUp', p.x, p.y);
  await sleep(300);
  check(await js(win, `!!document.querySelector('.ctx-menu') && !!document.querySelector('.lobby')`), 'кнопка ⋯ на карточке комнаты открывает меню');
  await shot(win, '14b-room-menu');
  key(win, 'Escape'); await js(win, `document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}))`);
  await sleep(200);
}

// ---- комната 2: с коробкой ----
await createRoom({ count: 1000, box: true, flip: true, rotation: true, chaosIdx: 3, name: 'Коробка' });
await js(win, `document.querySelector('.modal .btn.primary.big').click()`);
await waitFor(win, `!!document.querySelector('.box-overlay:not(.hidden)')`, 40000);
await sleep(600);
await shot(win, '15-box-closed');
const clickAt = async (sel) => {
  const p = await js(win, `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  mouse(win, 'mouseMove', p.x, p.y); await sleep(60);
  mouse(win, 'mouseDown', p.x, p.y); await sleep(60);
  mouse(win, 'mouseUp', p.x, p.y);
};
check(!(await js(win, `!!document.querySelector('.box-actions')`)), 'у коробки нет кнопок снизу');
await clickAt('.box-lid');
await sleep(1500);
check(await js(win, `__pr.game.box.opened`), 'коробка открылась кликом по крышке');
await shot(win, '16-box-open');
{
  const r = await js(win, `(() => { const B=__pr.game.box; return { n: B.bagZoom > 0, z: __pr.game.mainView.cam.zoom.toFixed(4), bz: B.bagZoom.toFixed(4) }; })()`);
  check(r.n && r.z === r.bz, 'кусочки в пакете нарисованы в масштабе стола');
  await js(win, `__pr.game.mainView.cam.zoom *= 1.6; __pr.game.dirty()`);
  await sleep(500);
  check(await js(win, `Math.abs(__pr.game.box.bagZoom / __pr.game.mainView.cam.zoom - 1) < 0.01`), 'при зуме пакет перерисовался с новым размером кусочков');
  await shot(win, '16b-bag-zoomed');
}
await clickAt('.bag');
await sleep(2200);
await shot(win, '17-poured');
check(await js(win, `__pr.client.boxCount() === 0`), 'пакет высыпан кликом по пакету');
{
  await sleep(1500);
  await js(win, `__pr.game.selection.clear(); __pr.game.mainView.fitAll()`);
  await sleep(500);
  const res = await holdPieceAndRmb(win, { dx: 0, finalMove: 0, keepMenu: true });
  const menu = await js(win, `(() => ({ menu: !!document.querySelector('.ctx-menu'), holding: !!__pr.game.drag, sel: __pr.game.selection.size }))()`);
  check(res && menu.menu && !menu.holding && menu.sel >= 1, 'клик ПКМ, пока держишь кусочек: кусочек положен и открылось меню для него');
  await shot(win, '17b-held-rmb-menu');
  key(win, 'Escape'); await js(win, `document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}))`); await sleep(200);
  // повороты кликом: ЛКМ — влево, ПКМ — вправо, плавно
  const pc = await js(win, `(() => { const G=__pr.game, C=__pr.client, v=G.mainView; v.updateBounds(); G.selection.clear();
    for (const g of G.sortedGroups('main').slice().reverse()) { if (g.pieces.length!==1 || g.locked || g.flipped) continue;
      const c=C.groupCenter(g), q=v.toScreen(c.x,c.y), X=q.x+v.bounds.left, Y=q.y+v.bounds.top;
      if (X < 420 || X > 1300 || Y < 200 || Y > 800) continue;
      const w=v.toWorld(X, Y), h=v.hitTest(w.x, w.y); if (h && h.g.id === g.id && document.elementFromPoint(X, Y) === v.canvas) return { gid:g.id, x:X, y:Y, rot:g.rot }; }
    return null; })()`);
  const clickPiece = async (button) => { mouse(win, 'mouseMove', pc.x, pc.y); await sleep(30); mouse(win, 'mouseDown', pc.x, pc.y, button, { modifiers: [button + 'ButtonDown'] }); await sleep(40); mouse(win, 'mouseUp', pc.x, pc.y, button); };
  await clickPiece('left'); await sleep(80);
  const anim = await js(win, `!!__pr.game.anims.get('${pc.gid}')?.spin`);
  await sleep(500);
  const r1 = await js(win, `__pr.client.group('${pc.gid}')?.rot`);
  await clickPiece('right'); await sleep(500);
  await clickPiece('right'); await sleep(500);
  const r2 = await js(win, `__pr.client.group('${pc.gid}')?.rot`);
  check(pc && anim && r1 === (pc.rot + 3) % 4 && r2 === (pc.rot + 1) % 4, `клик ЛКМ поворачивает влево, ПКМ вправо, плавно (${pc && pc.rot} → ${r1} → ${r2})`);
  // переворот — плавный
  await js(win, `__pr.game.flip(['${pc.gid}'])`); await sleep(60);
  check(await js(win, `__pr.game.flipAnims.has('${pc.gid}')`), 'переворот кусочка анимируется');
  await sleep(250); await shot(win, '17c-flip-mid'); await sleep(400);
  await js(win, `__pr.game.flip(['${pc.gid}'])`); await sleep(500);
}
check(await js(win, `(() => { const C=__pr.client, B=C.board, A=C.assembly; return (B.x1-B.x0) >= (A.x1-A.x0)*3.5; })()`), 'стол больше зоны сборки в 3.5 раза');
await js(win, `__pr.game.mainView.fit({x0:-300,y0:-220,x1:300,y1:220})`);
await sleep(300);
await shot(win, '18-poured-zoom');
await js(win, `__pr.game.exit(true)`);
await waitFor(win, `document.querySelectorAll('.room-card').length === 2`);
await sleep(400);
await shot(win, '19-lobby-after');

// английский в игре и меню
await js(win, `__pr.setSettings({ language: 'en' })`);
await sleep(300);
await shot(win, '20-lobby-en');
{
  const leftovers = await js(win, `(() => { const out=[]; const tw=document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while((n=tw.nextNode())) { if (/[А-Яа-яЁё]/.test(n.data) && !n.parentElement.closest('[data-notr]')) out.push(n.data.trim()); } return out; })()`);
  log('непереведённое в лобби:', JSON.stringify(leftovers));
}
{
  const left = `(() => { const out=new Set(); const tw=document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT); let n; while((n=tw.nextNode())) { if (n.nodeType===3) { if (/[А-Яа-яЁё]/.test(n.data) && !n.parentElement.closest('[data-notr]')) out.add(n.data.trim()); } else for (const a of ['data-tip','placeholder','title']) { const v=n.getAttribute(a); if (v && /[А-Яа-яЁё]/.test(v)) out.add('@'+v); } } return [...out]; })()`;
  await js(win, `document.querySelector('.room-card').click()`);
  await waitFor(win, `!!(__pr.game && document.querySelector('.hud'))`, 30000);
  await sleep(1500);
  const all = new Set(await js(win, left));
  await shot(win, '21-game-en');
  await js(win, `__pr.game.sortMenu(document.querySelector('.hud-btn'))`); await sleep(200);
  (await js(win, left)).forEach((x) => all.add(x));
  await js(win, `document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}))`);
  for (const tab of ['theme','table','pieces','controls','sound','ui','keys','perf']) {
    await js(win, `(async () => { const m = await import('./js/settings-ui.js'); document.querySelectorAll('.modal-back').forEach(e=>e.remove()); m.openSettings(__pr.game, '${tab}'); })()`);
    await sleep(250);
    (await js(win, left)).forEach((x) => all.add(x));
    if (tab === 'pieces') await shot(win, '22-settings-en');
  }
  for (const f of ['openRoomSettings', 'openHelp', 'openStats', 'openInvite']) {
    await js(win, `(async () => { const m = await import('./js/dialogs.js'); document.querySelectorAll('.modal-back').forEach(e=>e.remove()); m.${f}(__pr.game); })()`);
    await sleep(300);
    (await js(win, left)).forEach((x) => all.add(x));
    if (f === 'openRoomSettings') await shot(win, '23-rules-en');
  }
  await js(win, `document.querySelectorAll('.modal-back').forEach(e=>e.remove())`);
  log('непереведённое в игре:', JSON.stringify([...all]));
  await js(win, `__pr.game.exit(true)`);
  await sleep(800);
}
log(failures ? `ОШИБОК: ${failures}` : 'ВСЁ ОК');
app.exit(failures ? 1 : 0);
}
