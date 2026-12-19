// Скачивает официальный бинарник cloudflared в build/bin/ перед сборкой electron-builder.
// Использование: node scripts/fetch-cloudflared.mjs [win32|linux|darwin] [x64|arm64|ia32]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tunnelAsset, downloadCloudflared, CLOUDFLARED_VERSION, sha256File, expectedSha256 } from '../src/main/tunnel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const destDir = path.join(__dirname, '../build/bin');
const platform = process.argv[2] || process.platform;
const arch = process.argv[3] || process.arch;

const info = tunnelAsset(platform, arch);
if (!info) {
  console.error(`Unsupported platform/arch for cloudflared: ${platform}/${arch}`);
  process.exit(1);
}

const targetKey = `${platform}-${arch}-${CLOUDFLARED_VERSION}`;
const markerPath = path.join(destDir, '.cloudflared-target');
const binPath = path.join(destDir, info.binName);

if (fs.existsSync(binPath) && fs.existsSync(markerPath) && fs.readFileSync(markerPath, 'utf8').trim() === targetKey
  && (await sha256File(binPath)) === expectedSha256(info.asset)) {
  console.log(`cloudflared (${targetKey}) already present and verified at ${binPath}`);
  process.exit(0);
}

console.log(`Downloading ${info.asset} for ${targetKey}...`);
let lastPct = -1;
await downloadCloudflared({
  destDir,
  platform,
  arch,
  onProgress: (p) => {
    const pct = Math.floor(p * 10) * 10;
    if (pct !== lastPct) {
      lastPct = pct;
      process.stdout.write(`  ${pct}%\n`);
    }
  },
});
fs.writeFileSync(markerPath, targetKey + '\n');
console.log(`Saved to ${binPath}`);
