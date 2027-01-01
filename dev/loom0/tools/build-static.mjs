#!/usr/bin/env node
/* LOOM-0 · 静态托管构建（GitHub Pages 等没有 Node 后端的站点）
 * 用法：node tools/build-static.mjs --out <目录> [--report]
 * 产出：<目录>/play/**（可玩客户端）、<目录>/kernel/*.js（用到的内核模块闭包）、<目录>/data/campaign.json
 * 注入：play/index.html 里置 window.__LOOM0_STATIC__ = true；play/sw.js 换成静态预缓存清单与独立缓存版本。
 * 纪律：不改内核与关卡数据本身，只做打包与两处注入；静态版榜单/社区存本机（见 play/local-api.js）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLAY_SRC = path.join(ROOT, 'server', 'static', 'play');
const KERNEL_SRC = path.join(ROOT, 'src');
const CAMPAIGN = path.join(ROOT, 'data', 'campaign.json');
const STATIC_CACHE_VERSION = 'loom0-play-static-v3';

function fail(msg) { console.error('build-static: ' + msg); process.exit(2); }

function argValue(name) {
  const i = process.argv.indexOf(name);
  if (i === -1) return null;
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) fail(name + ' 缺少取值');
  return v;
}

const outArg = argValue('--out');
if (!outArg) fail('必须指定 --out <目录>（例如 --out ../../myjzl-v2/games/loom0）');
const OUT = path.resolve(process.cwd(), outArg);
if (OUT === ROOT || OUT === path.dirname(ROOT) || OUT === path.parse(OUT).root) fail('--out 不能指向项目根或更上层目录');
if (!fs.existsSync(CAMPAIGN)) fail('缺少关卡数据 ' + CAMPAIGN);
if (!fs.existsSync(path.join(PLAY_SRC, 'index.html'))) fail('缺少客户端源目录 ' + PLAY_SRC);

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function listFiles(dir, base = dir, acc = []) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) listFiles(full, base, acc);
    else acc.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return acc;
}

/* 1. 清空并复制客户端静态文件 */
for (const sub of ['play', 'kernel', 'data']) rmrf(path.join(OUT, sub));
fs.mkdirSync(path.join(OUT, 'play'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'kernel'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
for (const rel of listFiles(PLAY_SRC)) {
  const dst = path.join(OUT, 'play', rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(path.join(PLAY_SRC, rel), dst);
}

/* 2. 算内核模块闭包：从 play/ 下的模块导入出发，沿 ./ 依赖递归 */
const kernelFiles = new Set();
const queue = [];
function scanImports(filePath, text, dirPrefix) {
  const re = /from\s+['"](?:\.\.\/kernel\/|\.\/)([A-Za-z0-9_-]+\.js)['"]/g;
  let m;
  while ((m = re.exec(text))) {
    if (dirPrefix === 'play' && !/\.\.\/kernel\//.test(m[0])) continue;
    queue.push(m[1]);
  }
}
for (const rel of listFiles(path.join(OUT, 'play'))) {
  if (!rel.endsWith('.js')) continue;
  scanImports(rel, fs.readFileSync(path.join(OUT, 'play', rel), 'utf8'), 'play');
}
while (queue.length) {
  const name = queue.shift();
  if (kernelFiles.has(name)) continue;
  const src = path.join(KERNEL_SRC, name);
  if (!fs.existsSync(src)) fail('内核依赖缺失：src/' + name);
  kernelFiles.add(name);
  const text = fs.readFileSync(src, 'utf8');
  if (/from\s+['"]node:/.test(text)) fail('浏览器不可用的内核模块被引入：' + name);
  const re = /from\s+['"]\.\/([A-Za-z0-9_-]+\.js)['"]/g;
  let m;
  while ((m = re.exec(text))) if (!kernelFiles.has(m[1])) queue.push(m[1]);
}
for (const name of [...kernelFiles].sort()) {
  fs.copyFileSync(path.join(KERNEL_SRC, name), path.join(OUT, 'kernel', name));
}

/* 3. 关卡数据快照 */
fs.copyFileSync(CAMPAIGN, path.join(OUT, 'data', 'campaign.json'));
const campaign = JSON.parse(fs.readFileSync(CAMPAIGN, 'utf8'));
const levelCount = Array.isArray(campaign.levels) ? campaign.levels.length : 0;
if (!levelCount) fail('campaign.json 里没有关卡');

/* 4. index.html 注入静态标记 */
const indexPath = path.join(OUT, 'play', 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
const appTag = '<script type="module" src="./app.js"></script>';
if (!html.includes(appTag)) fail('index.html 里找不到 app.js 入口标签');
if (!html.includes('__LOOM0_STATIC__')) {
  html = html.replace(appTag, '<script>window.__LOOM0_STATIC__ = true;</script>\n' + appTag);
  fs.writeFileSync(indexPath, html, 'utf8');
}

/* 5. sw.js 换成静态预缓存清单 */
const swPath = path.join(OUT, 'play', 'sw.js');
let sw = fs.readFileSync(swPath, 'utf8');
const playFiles = listFiles(path.join(OUT, 'play')).filter((f) => f !== 'sw.js');
const precache = [
  './',
  ...playFiles.map((f) => './' + f),
  ...[...kernelFiles].sort().map((f) => '../kernel/' + f),
  '../data/campaign.json'
];
const precacheLiteral = 'const PRECACHE = [\n' + precache.map((p) => "  '" + p + "'").join(',\n') + '\n].map((p) => new URL(p, SCOPE).href);';
sw = sw.replace(/const CACHE_VERSION = '[^']*';/, "const CACHE_VERSION = '" + STATIC_CACHE_VERSION + "';");
if (!/const PRECACHE = \[[\s\S]*?\]\.map\(\(p\) => new URL\(p, SCOPE\)\.href\);/.test(sw)) fail('sw.js 里找不到 PRECACHE 清单结构');
sw = sw.replace(/const PRECACHE = \[[\s\S]*?\]\.map\(\(p\) => new URL\(p, SCOPE\)\.href\);/, precacheLiteral);
fs.writeFileSync(swPath, sw, 'utf8');

if (process.argv.includes('--report')) {
  console.log(JSON.stringify({ out: OUT, levels: levelCount, kernel: [...kernelFiles].sort(), precache: precache.length }, null, 2));
} else {
  console.log('build-static: OK -> ' + OUT + '（关卡 ' + levelCount + '，内核模块 ' + kernelFiles.size + '，预缓存 ' + precache.length + ' 项）');
}
