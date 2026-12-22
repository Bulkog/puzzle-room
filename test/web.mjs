// Версия без Electron (та же, что внутри Android): страница открывается как обычный сайт,
// всё хранится в браузере. Запуск: electron test/web.mjs [картинка] [папка для снимков]
import { app, BrowserWindow, session } from 'electron';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.filter((a) => !a.startsWith('--')).slice(2);
const imgPath = args[0], outDir = args[1] || 'e2e-web';
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');
fs.mkdirSync(outDir, { recursive: true });
fs.rmSync(path.join(outDir, 'data'), { recursive: true, force: true });
app.setPath('userData', path.join(outDir, 'data'));
let errors = 0;
const check = (ok, text) => { if (!ok) errors++; console.log(`[web] ${ok ? '✓' : '✗'} ${text}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// не через await на верхнем уровне: Electron не запустится, пока файл не выполнится до конца
app.whenReady().then(async () => {
const srv = http.createServer((q, r) => {
  const f = path.join(src, decodeURIComponent(new URL(q.url, 'http://x').pathname));
  if (!f.startsWith(src) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/renderer/index.html`;
const phone = process.argv.includes('--phone');
const win = new BrowserWindow({ width: phone ? 412 : 1280, height: phone ? 860 : 800, show: true, webPreferences: { sandbox: true, contextIsolation: true, session: session.fromPartition('web-test') } });
win.webContents.on('console-message', (e) => { if (e.level === 'error') { errors++; console.log('[web] console:', e.message, e.sourceId, e.lineNumber); } });
const js = (code) => win.webContents.executeJavaScript(code, true);
const shot = async (n) => fs.writeFileSync(path.join(outDir, n + '.png'), (await win.webContents.capturePage()).toPNG());
const until = async (code, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(code)) return true; await sleep(100); } throw new Error('не дождались: ' + code); };

try {
  await win.loadURL(url);
  await until(`!!window.__pr && !!document.querySelector('.lobby')`);
  check(await js(`!window.api`), 'страница работает без Electron');
  await shot('w1-lobby');

  // создаём комнату через окно создания
  const b64 = fs.readFileSync(imgPath).toString('base64');
  await js(`__pr.lobby.openCreate()`);
  await sleep(300);
  await js(`(async () => { const u = Uint8Array.from(atob('${b64}'), (c) => c.charCodeAt(0));
    const input = document.querySelector('.modal input[type=file]'); const dt = new DataTransfer();
    dt.items.add(new File([u], 'Горы.jpg', { type: 'image/jpeg' })); input.files = dt.files; input.dispatchEvent(new Event('change')); })()`);
  await until(`!document.querySelector('.cut-preview').classList.contains('hidden')`);
  await js(`(() => { const i = document.querySelector('.count-input'); i.value = 48; i.dispatchEvent(new Event('input')); })()`);
  await sleep(300);
  await shot('w2-create');
  await js(`document.querySelector('.modal .btn.primary.big').click()`);
  await until(`!!(window.__pr.game && window.__pr.game.art && document.querySelector('.hud-pill'))`, 40000);
  await sleep(1200);
  await shot('w3-room');
  const n = await js(`Object.keys(__pr.client.state.groups).length`);
  check(n === 48, `комната открыта, кусочков ${n}`);
  check(await js(`__pr.client.isHost && !!__pr.client.localSession`), 'игра идёт без сервера');

  // соединяем два соседних кусочка и проверяем повороты, столы, карман и отмену
  await js(`(() => { const C = __pr.client, a = C.groupOfPiece(0), b = C.groupOfPiece(1);
    C.send({ t: 'place', items: [{ gid: b.id, table: 'main', x: a.x + 3, y: a.y + 2, rot: a.rot }], snap: true, release: true }); })()`);
  await until(`__pr.client.pieceGroup.get(0) === __pr.client.pieceGroup.get(1)`);
  check(true, 'кусочки соединяются');
  check(await js(`Object.values(__pr.client.state.stats.points || {}).reduce((a, b) => a + b, 0) >= 0 && !document.querySelector('.toast.error')`), 'без ошибок на экране');
  const made = await js(`__pr.client.request({ t: 'tableCreate', table: { name: 'Небо' } }, 'tableCreated')`);
  check(!!made?.id && await js(`__pr.client.state.tables.length === 2`), 'мини-стол создаётся');
  await js(`__pr.client.send({ t: 'options', patch: { rotation: true, flip: true } })`);
  await until(`__pr.client.options.rotation && __pr.client.options.flip`);
  const g5 = await js(`__pr.client.groupOfPiece(5).id`);
  await js(`__pr.game.rotate(['${g5}'], 1)`);
  await js(`__pr.game.flip(['${g5}'])`);
  await sleep(700);
  check(await js(`(() => { const g = __pr.client.group('${g5}'); return g.rot === 1 && g.flipped; })()`), 'поворот и переворот работают');
  await js(`__pr.game.undo()`);
  await sleep(500);
  check(await js(`!__pr.client.group('${g5}').flipped`), 'отмена работает');
  await js(`__pr.game.exit(true)`);
  await until(`!!document.querySelector('.room-card')`);
  await sleep(300);
  await shot('w4-lobby-after');

  // после перезагрузки страницы всё на месте
  await win.webContents.reload();
  await until(`!!window.__pr && !!document.querySelector('.room-card')`);
  await js(`document.querySelector('.room-card').click()`);
  await until(`!!(window.__pr.game && window.__pr.game.art)`, 40000);
  check(await js(`Object.keys(__pr.client.state.groups).length === 47 && __pr.client.state.tables.length === 2`), 'после перезапуска сборка на месте');
  await js(`__pr.game.exit(true)`);
  await until(`!!document.querySelector('.room-card')`);

  // галерея: картинка из комнаты уже там, повтор не добавляется
  await js(`[...document.querySelectorAll('.lobby-mode-seg button')].at(-1).click()`);
  await until(`!!document.querySelector('.gal-empty button, .gal-card')`);
  await js(`document.querySelector('.gal-empty button')?.click()`); // уже собранные картинки галерея сначала прячет
  await until(`!!document.querySelector('.gal-card')`);
  await sleep(300);
  await shot('w5-gallery');
  const dup = await js(`(async () => { const { platform } = await import('./js/platform.js'); const u = Uint8Array.from(atob('${b64}'), (c) => c.charCodeAt(0)); return platform.galleryImportBuffers([{ name: 'ещё раз.jpg', data: u.buffer }]); })()`);
  check(dup.duplicates === 1 && dup.added === 0, 'повтор картинки не добавляется');
} catch (e) { errors++; console.log('[web] FATAL', e); }
console.log(errors ? `[web] ОШИБОК: ${errors}` : '[web] ВСЁ ОК');
srv.close();
app.exit(errors ? 1 : 0);
});
