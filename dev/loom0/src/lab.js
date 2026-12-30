/* LOOM-0 M4 · myjzl.com 游戏实验室灰度入口与硬边界
 * 纪律：新增入口只写 dev/**；绝不触碰站点根文件（CNAME / index.html / upload/ 等）；门禁不过不发布。
 */
import { hash128 } from './fingerprint.js';
import { stableStringify } from './daily.js';

export const LAB_VERSION = 1;
export const LAB_ENTRY = Object.freeze({
  host: 'myjzl.com',
  basePath: '/games/loom0/',
  entryFile: 'dev/loom0-lab/index.html',
  allowedPrefix: 'dev/'
});
export const PROTECTED_ROOT = Object.freeze(['CNAME', 'index.html', 'upload/', 'README.md']);

function normalize(p) { return String(p || '').replace(/\\/g, '/').replace(/^\/+/, ''); }

export function isProtectedRootFile(p) {
  const f = normalize(p);
  if (!f || f.includes('..')) return true; // 空路径或路径穿越视同禁区
  if (f.startsWith('dev/')) return false;  // dev/** 为唯一允许写入区
  if (PROTECTED_ROOT.some(x => f === x || (x.endsWith('/') && f.startsWith(x)))) return true;
  return !f.includes('/'); // 站点根目录下的任何单文件均受保护
}

/* 仓库硬边界：只允许 dev/**，且不得触碰 myjzl.com 根文件 */
export function checkBoundary(changedFiles) {
  if (!Array.isArray(changedFiles)) return { ok: false, code: 'FAIL_BOUNDARY', files: [] };
  const files = changedFiles.map(normalize);
  const bad = files.filter(f => !f.startsWith(LAB_ENTRY.allowedPrefix) || isProtectedRootFile(f));
  return bad.length ? { ok: false, code: 'FAIL_BOUNDARY', files: bad } : { ok: true, files };
}

/* 灰度发布清单：门禁全绿 + 边界通过才生成；否则按 FAIL_GATE / FAIL_BOUNDARY 中止 */
export function rolloutManifest({ changedFiles, gates, checksums = {} }) {
  const b = checkBoundary(changedFiles);
  if (!b.ok) return { ok: false, code: 'FAIL_BOUNDARY', files: b.files };
  if (!gates || gates.loom0 !== true || gates.nova !== true)
    return { ok: false, code: 'FAIL_GATE', detail: '双项目全量验收门禁未同时通过' };
  const body = {
    version: LAB_VERSION,
    host: LAB_ENTRY.host,
    basePath: LAB_ENTRY.basePath,
    files: b.files.slice().sort(),
    checksums
  };
  const manifestHash = hash128(stableStringify(body));
  return { ok: true, code: 'OK_PUSHED', ...body, manifestHash };
}

export function monthlyRegressionChecklist() {
  return [
    'LOOM-0 npm test 全量（M0–M4）',
    'NOVA npm test 全量（M0–M3）',
    '每日挑战跨月日期样本离线复算一致',
    '排行榜全榜服务端重放 verifyAll 通过',
    '社区分享码全库 verifyAll 通过',
    'sync-loom0-dev.sh --dry-run 返回 DRY_RUN 或 SKIP_NOCHANGE',
    'dev/** 硬边界与 myjzl.com 根文件未变更核验',
    '线上入口 /games/loom0/ 与 https://myjzl.com/ 均返回 200'
  ];
}
