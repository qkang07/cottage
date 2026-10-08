/** Prepare self-hosted runtime assets; never called implicitly by app startup or build. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm, copyFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = fileURLToPath(new URL('../public/office-wasm/runtime/', import.meta.url));
const lockFile = fileURLToPath(new URL('./office-wasm-assets.json', import.meta.url));
const refresh = process.argv.includes('--refresh-lock');
const arg = process.argv.find(value => value.startsWith('--base-url='));
const base = arg ? new URL(arg.slice('--base-url='.length)) : new URL('https://cdn.zetaoffice.net/zetaoffice_latest/');
if (!base.pathname.endsWith('/') || base.protocol !== 'https:') throw new Error('--base-url 必须为以 / 结尾的 HTTPS 资源目录');
let lock;
try { lock = JSON.parse(await readFile(lockFile, 'utf8')); } catch (error) { if (!refresh) throw new Error('缺少资源锁定清单；首次维护接入时使用 --refresh-lock', { cause: error }); }
const assets = [
  ...['soffice.js', 'soffice.wasm', 'soffice.data', 'soffice.data.js.metadata'].map(name => ({ name, url: new URL(name, base).href })),
  { name: 'zeta.js', url: 'https://cdn.jsdelivr.net/npm/zetajs@1.2.0/source/zeta.js' },
  { name: 'ZetaJS-LICENSE.txt', url: 'https://cdn.jsdelivr.net/npm/zetajs@1.2.0/LICENSE' },
];
await mkdir(root, { recursive: true });
const recorded = [];
for (const asset of assets) {
  const expected = lock?.assets.find(entry => entry.name === asset.name);
  if (!refresh && !expected) throw new Error(`资源锁定清单缺少 ${asset.name}`);
  const target = join(root, asset.name);
  const digest = buffer => createHash('sha256').update(buffer).digest('hex');
  if (!refresh) {
    try {
      const existing = await readFile(target);
      if (digest(existing) === expected.sha256) { recorded.push(expected); console.log(`已存在 ${asset.name}`); continue; }
    } catch { /* absent or invalid: fetch the pinned asset */ }
  }
  const url = (!refresh && !arg) ? expected.url : asset.url;
  console.log(`下载 ${asset.name}`);
  const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!response.ok || !response.body) throw new Error(`${asset.name}: HTTP ${response.status}`);
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({ transform(chunk, _encoding, callback) {
    size += chunk.length;
    if (size > 512 * 1024 * 1024) { callback(new Error('单个资源超过 512 MiB')); return; }
    hash.update(chunk); callback(null, chunk);
  } });
  const temp = `${target}.download`;
  try {
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(temp));
    const sha256 = hash.digest('hex');
    if (!refresh && sha256 !== expected.sha256) throw new Error(`${asset.name} SHA-256 不匹配：上游资源已变化，请使用已锁定版本的镜像；升级需维护者显式 --refresh-lock`);
    await rename(temp, target);
    recorded.push({ name: asset.name, url, sha256, size });
    console.log(`已保存 ${asset.name} (${(size / 1024 / 1024).toFixed(1)} MiB)`);
  } finally { await rm(temp, { force: true }); }
}
// Reuse the project's existing licensed CJK font; deployers may add their own licensed fonts.
const fonts = [];
const font = fileURLToPath(new URL('../public/fonts/NotoSansSC-Regular.otf', import.meta.url));
try {
  await mkdir(join(root, 'fonts'), { recursive: true });
  await copyFile(font, join(root, 'fonts/NotoSansSC-Regular.otf'));
  fonts.push('NotoSansSC-Regular.otf');
} catch (error) {
  throw new Error('缺少中文字体，请先执行 pnpm fonts:pdf，再运行 pnpm office:wasm', { cause: error });
}
if (refresh) {
  await mkdir(dirname(lockFile), { recursive: true });
  await writeFile(lockFile, JSON.stringify({ schema: 1, zetaVersion: '1.2.0', assets: recorded }, null, 2) + '\n');
}
await writeFile(join(root, 'manifest.json'), JSON.stringify({ schema: 1, fonts, assets: recorded }, null, 2) + '\n');
console.log('Office WASM 静态资源准备完成；随站点部署 office-wasm/，并配置 COOP / COEP 响应头。');
