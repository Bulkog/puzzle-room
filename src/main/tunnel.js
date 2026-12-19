// Встроенный запуск Cloudflare Quick Tunnel (cloudflared) для игры через интернет без VPN.
// Ищет cloudflared рядом с приложением (resources/bin), в PATH (в т.ч. Nix) или в userData/bin;
// если не найден — скачивает официальный бинарник с GitHub Releases один раз.

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

// Версия закреплена, а скачанный файл сверяется с контрольной суммой из официальных release notes:
// подменённый или повреждённый файл не запустится.
export const CLOUDFLARED_VERSION = '2026.12.2';
const RELEASE_BASE = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}`;
// для macOS — сумма самого бинарника внутри .tgz (так их публикует Cloudflare)
const SHA256 = {
  'cloudflared-windows-amd64.exe': '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264',
  'cloudflared-windows-386.exe': '017709a6d7e6bebb1e6691a0e856002a78ba1431531a31495ce85a04c69305b1',
  'cloudflared-linux-amd64': '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2',
  'cloudflared-linux-arm64': '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947',
  'cloudflared-darwin-amd64.tgz': '9baf2bba0c2d8e7cf4e78e7a452cd69a045d4c02d4b46e2267d2bb8e5230bbe7',
  'cloudflared-darwin-arm64.tgz': 'fc141a98e7ea45a691b9c5b72fde614b1e5f17bf4ae3e499084a8da6d6595082',
};

export const expectedSha256 = (asset) => SHA256[asset] || null;

export function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}
const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

export function tunnelAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') {
    const asset = arch === 'ia32' ? 'cloudflared-windows-386.exe' : 'cloudflared-windows-amd64.exe';
    return { asset, binName: 'cloudflared.exe', isTarGz: false };
  }
  if (platform === 'linux') {
    if (arch === 'arm64') return { asset: 'cloudflared-linux-arm64', binName: 'cloudflared', isTarGz: false };
    if (arch === 'x64') return { asset: 'cloudflared-linux-amd64', binName: 'cloudflared', isTarGz: false };
    return null;
  }
  if (platform === 'darwin') {
    if (arch === 'arm64') return { asset: 'cloudflared-darwin-arm64.tgz', binName: 'cloudflared', isTarGz: true };
    if (arch === 'x64') return { asset: 'cloudflared-darwin-amd64.tgz', binName: 'cloudflared', isTarGz: true };
    return null;
  }
  return null;
}

export function extractTunnelUrl(text) {
  const m = URL_RE.exec(String(text || ''));
  return m ? m[0].toLowerCase() : null;
}

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size === 0) return false;
    if (process.platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findInPath(binName) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const rawDir of dirs) {
    const dir = rawDir.replace(/^"+|"+$/g, '');
    if (!dir) continue;
    const p = path.join(dir, binName);
    if (isExecutableFile(p)) return p;
  }
  return null;
}

export function findCloudflared({ resourcesPath, appDir, userDataDir, platform = process.platform, arch = process.arch } = {}) {
  const info = tunnelAsset(platform, arch);
  const binName = info ? info.binName : (platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  const candidates = [];
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'bin', binName));
  if (appDir) candidates.push(path.join(appDir, 'build', 'bin', binName));
  for (const p of candidates) if (isExecutableFile(p)) return p;
  const fromPath = findInPath(binName);
  if (fromPath) return fromPath;
  if (userDataDir) {
    const cached = path.join(userDataDir, 'bin', binName);
    if (isExecutableFile(cached)) return cached;
  }
  return null;
}

function extractTarGz(archivePath, destDir) {
  return new Promise((resolve, reject) => {
    execFile('tar', ['-xzf', archivePath, '-C', destDir], (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export async function downloadCloudflared({ destDir, platform = process.platform, arch = process.arch, onProgress, signal } = {}) {
  const info = tunnelAsset(platform, arch);
  if (!info) throw new Error(`Неподдерживаемая платформа: ${platform}/${arch}`);
  fs.mkdirSync(destDir, { recursive: true });
  const destPath = path.join(destDir, info.binName);
  const tmpPath = path.join(destDir, `${info.asset}.tmp.${process.pid}`);
  const url = `${RELEASE_BASE}/${info.asset}`;
  try {
    const res = await fetch(url, { redirect: 'follow', signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0);
    let loaded = 0;
    let lastEmit = 0;
    const out = fs.createWriteStream(tmpPath);
    const reader = Readable.fromWeb(res.body);
    reader.on('data', (chunk) => {
      loaded += chunk.length;
      if (onProgress && total > 0) {
        const now = Date.now();
        if (now - lastEmit >= 120 || loaded >= total) {
          lastEmit = now;
          onProgress(Math.min(1, loaded / total));
        }
      }
    });
    await pipeline(reader, out, { signal });
    const want = SHA256[info.asset];
    if (info.isTarGz) {
      // распаковываем во временную папку, проверяем и только потом кладём на место
      const tmpDir = path.join(destDir, `.extract.${process.pid}`);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.mkdirSync(tmpDir, { recursive: true });
      try {
        await extractTarGz(tmpPath, tmpDir);
        const inner = path.join(tmpDir, info.binName);
        if (!want || (await sha256File(inner)) !== want) throw new Error('Контрольная сумма cloudflared не совпала — файл не будет запущен');
        try { fs.unlinkSync(destPath); } catch {}
        fs.renameSync(inner, destPath);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        try { fs.unlinkSync(tmpPath); } catch {}
      }
    } else {
      if (!want || (await sha256File(tmpPath)) !== want) throw new Error('Контрольная сумма cloudflared не совпала — файл не будет запущен');
      try { fs.unlinkSync(destPath); } catch {}
      fs.renameSync(tmpPath, destPath);
    }
    if (process.platform !== 'win32' && platform !== 'win32') fs.chmodSync(destPath, 0o755);
    const st = fs.statSync(destPath);
    if (!st.isFile() || st.size === 0) throw new Error('Скачанный файл не найден или повреждён');
    return destPath;
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw e;
  }
}

export class CloudflareTunnel {
  constructor({ resourcesPath, appDir, userDataDir, onStatus } = {}) {
    this.resourcesPath = resourcesPath || null;
    this.appDir = appDir || null;
    this.userDataDir = userDataDir || null;
    this.onStatus = onStatus || (() => {});
    this.proc = null;
    this.port = null;
    this.gen = 0;
    this.abort = null;
    this.pending = null;
    this._status = { state: 'idle' };
  }

  status() {
    return { ...this._status };
  }

  _emit(st) {
    this._status = st;
    try { this.onStatus(this.status()); } catch {}
  }

  start(port) {
    if (this._status.state === 'open' && this.port === port && this.proc) {
      return Promise.resolve(this.status());
    }
    if (this.pending && this.port === port) {
      return this.pending;
    }
    this.stop();
    this.port = port;
    const gen = ++this.gen;
    const p = this._run(port, gen).finally(() => {
      if (this.pending === p) this.pending = null;
    });
    this.pending = p;
    return p;
  }

  async _run(port, gen) {
    let bin = findCloudflared({
      resourcesPath: this.resourcesPath,
      appDir: this.appDir,
      userDataDir: this.userDataDir,
    });
    if (!bin) {
      if (!this.userDataDir) {
        this._emit({ state: 'error', error: 'cloudflared не найден' });
        return this.status();
      }
      this.abort = new AbortController();
      this._emit({ state: 'downloading', progress: 0 });
      try {
        bin = await downloadCloudflared({
          destDir: path.join(this.userDataDir, 'bin'),
          signal: this.abort.signal,
          onProgress: (progress) => {
            if (this.gen === gen) this._emit({ state: 'downloading', progress });
          },
        });
      } catch (e) {
        if (this.gen !== gen) return this.status();
        this._emit({ state: 'error', error: String(e?.message || e) });
        return this.status();
      } finally {
        this.abort = null;
      }
      if (this.gen !== gen) return this.status();
    }

    this._emit({ state: 'starting' });
    const args = ['tunnel', '--url', `http://127.0.0.1:${port}`, '--protocol', 'http2', '--no-autoupdate'];
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;

    return await new Promise((resolve) => {
      let url = null;
      let registered = false;
      let settled = false;
      let fallbackTimer = null;
      const errLines = [];

      const finish = (st) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(fallbackTimer);
        if (this.gen === gen) this._emit(st);
        resolve(this.status());
      };

      const timeout = setTimeout(() => {
        if (this.gen !== gen) return finish(this.status());
        this._killProc(proc);
        if (this.proc === proc) this.proc = null;
        finish({ state: 'error', error: 'Таймаут запуска туннеля' });
      }, 30000);

      const onChunk = (buf) => {
        if (this.gen !== gen) return;
        const text = buf.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          const t = line.trim();
          if (t && /\bERR\b|\bFTL\b|failed|error/i.test(t)) {
            errLines.push(t);
            if (errLines.length > 5) errLines.shift();
          }
        }
        if (!url) {
          const found = extractTunnelUrl(text);
          if (found) {
            url = found;
            // если строка регистрации не придёт за 4с (например, изменится формат лога), всё равно отдаём ссылку
            fallbackTimer = setTimeout(() => {
              if (!settled && this.gen === gen && url) finish({ state: 'open', url });
            }, 4000);
          }
        }
        if (text.includes('Registered tunnel connection')) registered = true;
        if (url && registered) finish({ state: 'open', url });
      };

      proc.stdout.on('data', onChunk);
      proc.stderr.on('data', onChunk);

      proc.on('error', (e) => {
        if (this.proc === proc) this.proc = null;
        if (this.gen !== gen) return finish(this.status());
        finish({ state: 'error', error: String(e?.message || e) });
      });

      proc.on('exit', (code) => {
        if (this.proc === proc) this.proc = null;
        if (this.gen !== gen) return finish(this.status());
        const detail = errLines[errLines.length - 1] || (code ? `код ${code}` : 'процесс остановлен');
        if (!settled) {
          finish({ state: 'error', error: detail });
        } else if (this._status.state === 'open') {
          this._emit({ state: 'error', error: `Туннель закрылся (${detail})` });
        }
      });
    });
  }

  _killProc(proc) {
    if (!proc || proc.killed) return;
    try {
      proc.kill('SIGTERM');
    } catch {
      try { proc.kill(); } catch {}
    }
    const t = setTimeout(() => {
      try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch {}
    }, 1500);
    t.unref?.();
  }

  stop() {
    this.gen++;
    if (this.abort) {
      try { this.abort.abort(); } catch {}
      this.abort = null;
    }
    if (this.proc) {
      this._killProc(this.proc);
      this.proc = null;
    }
    this.port = null;
    if (this._status.state !== 'idle') this._emit({ state: 'idle' });
  }
}
