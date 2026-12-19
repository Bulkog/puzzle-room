// Замер скорости отрисовки: electron test/bench.mjs <картинка>
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const imgPath = process.argv[process.argv.length - 1];
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pr-bench-')));
await import('../src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const L = (...a) => fs.appendFileSync('/tmp/bench.log', a.join(' ') + '\n');
app.whenReady().then(async () => {
  await sleep(1200);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1600, 1000);
  const js = (c) => win.webContents.executeJavaScript(c, true);
  const b64 = fs.readFileSync(imgPath).toString('base64');
  const id = await js(`(async () => {
    const bin = atob('${b64}'); const u = new Uint8Array(bin.length); for (let i=0;i<bin.length;i++) u[i]=bin.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([u]));
    const c = document.createElement('canvas'); c.width = 3200; c.height = 2200; c.getContext('2d').drawImage(bmp, 0, 0, 3200, 2200);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
    return window.api.createRoom({ name: 'bench', image: await blob.arrayBuffer(), thumb: await blob.arrayBuffer(), mime: 'image/jpeg', width: 3200, height: 2200, cols: 40, rows: 25, chaos: 2, style: 'classic', options: { flip: true, order: 0.6 } });
  })()`);
  L('created', id); await js(`window.__pr.lobby.onOpen('${id}')`); L('opening');
  for (let i = 0; i < 200; i++) { if (await js(`!!(window.__pr.game && window.__pr.game.art && window.__pr.game.mainView)`)) break; await sleep(200); }
  L('opened'); await sleep(2500);
  const res = await js(`(() => {
    const G = __pr.game, v = G.mainView;
    const flush = () => v.ctx.getImageData(0, 0, 1, 1);
    const t = (fn, n) => { fn(0); flush(); const t0 = performance.now(); for (let i = 0; i < n; i++) { fn(i); flush(); } return ((performance.now() - t0) / n).toFixed(1); };
    v.fitBoard();
    const out = {};
    out.flipped = Object.values(__pr.client.state.groups).filter(g => g.flipped).length;
    out.panFull = t(() => { v.cam.x += 3; v.render(performance.now()); }, 5);
    out.still = t(() => v.render(performance.now()), 5);
    G.selection = new Set(Object.keys(__pr.client.state.groups).slice(0, 50));
    out.selPulse = t(() => v.render(performance.now()), 5);
    v.cam.zoom *= 3; out.panZoomed = t(() => { v.cam.x += 3; v.render(performance.now()); }, 5);
    return out;
  })()`);
  L('BENCH ms/frame', JSON.stringify(res));
  app.exit(0);
});
