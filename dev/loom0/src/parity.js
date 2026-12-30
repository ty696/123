/* LOOM-0 · M7 双端产物清单对账与协作发布闸门
 * 背景：账号 A / 账号 B 共用 GitHub dev/ 作为权威源，任何一端漏同步某类文件都会造成静默漂移。
 * 职责：按类别（kernel/server/data/test/report/handoff/docs）对账两端清单，
 *       关键类别漂移即阻断发布，非关键类别仅告警；与 M5 poolDiff / M6 快照校验衔接。
 * 红线：纯函数、确定性、不读写文件、不触碰 server/ 与线上数据。
 */
import { hash128 } from './fingerprint.js';

export const PARITY_VERSION = 'loom0-parity-1.0.0';

export const CATEGORY_RULES = Object.freeze({
  server:  { owner: 'B', critical: true,  required: ['server/http.js', 'server/store.js', 'server/snapshot.js'] },
  data:    { owner: 'shared', critical: true,  required: ['data/campaign.json'] },
  kernel:  { owner: 'shared', critical: true,  required: ['src/tableau.js', 'src/vm.js', 'src/snapshot.js', 'src/maintenance.js'] },
  test:    { owner: 'A', critical: false, required: ['test/archscan.js', 'test/crosscheck.js', 'test/determinism.js', 'test/m6.js', 'test/api.js'] },
  report:  { owner: 'A', critical: false, required: ['M6-验收报告.md'] },
  handoff: { owner: 'A', critical: false, required: [] },
  docs:    { owner: 'shared', critical: false, required: [] },
  other:   { owner: 'shared', critical: false, required: [] }
});

export function normalizePath(p) {
  const s = String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!s || s.startsWith('/') || s.split('/').includes('..')) throw new Error('非法路径: ' + p);
  return s;
}

export function categoryOf(p) {
  const s = normalizePath(p);
  const top = s.split('/')[0];
  if (top === 'server') return 'server';
  if (top === 'data') return 'data';
  if (top === 'test') return 'test';
  if (top === 'handoff') return 'handoff';
  if (top === 'src') return 'kernel';
  if (s.endsWith('.md') && !s.includes('/')) return /报告/.test(s) ? 'report' : 'docs';
  return 'other';
}

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

function toEntries(files) {
  const input = Array.isArray(files)
    ? files.map(x => [x.path, x.sha256])
    : Object.entries(files || {});
  const map = new Map();
  for (const [p, h] of input) {
    const key = normalizePath(p);
    const sha = String(h || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('sha256 格式非法: ' + key);
    if (map.has(key) && map.get(key) !== sha) throw new Error('清单内同路径哈希冲突: ' + key);
    map.set(key, sha);
  }
  return [...map.entries()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

export function manifestOf(files) {
  const entries = toEntries(files);
  const byCategory = {};
  for (const k of Object.keys(CATEGORY_RULES)) byCategory[k] = 0;
  for (const [p] of entries) byCategory[categoryOf(p)]++;
  const canonical = entries.map(([p, h]) => p + ':' + h).join('\n');
  return {
    version: PARITY_VERSION,
    files: entries.length,
    byCategory,
    entries: entries.map(([path, sha256]) => ({ path, sha256, category: categoryOf(path) })),
    manifestHash: hash128(PARITY_VERSION + '|' + canonical)
  };
}

export function compareManifests(localFiles, remoteFiles) {
  const L = manifestOf(localFiles);
  const R = manifestOf(remoteFiles);
  const lm = new Map(L.entries.map(e => [e.path, e.sha256]));
  const rm = new Map(R.entries.map(e => [e.path, e.sha256]));
  const onlyLocal = [], onlyRemote = [], contentDrift = [];
  for (const [p, h] of lm) {
    if (!rm.has(p)) onlyLocal.push(p);
    else if (rm.get(p) !== h) contentDrift.push({ path: p, category: categoryOf(p), local: h, remote: rm.get(p) });
  }
  for (const [p] of rm) if (!lm.has(p)) onlyRemote.push(p);
  onlyLocal.sort(); onlyRemote.sort();
  const missingRequired = [];
  for (const [cat, rule] of Object.entries(CATEGORY_RULES)) {
    for (const req of rule.required) {
      if (!lm.has(req) || !rm.has(req)) missingRequired.push({ path: req, category: cat });
    }
  }
  const byCategory = {};
  for (const k of Object.keys(CATEGORY_RULES)) byCategory[k] = { local: L.byCategory[k], remote: R.byCategory[k] };
  return {
    localHash: L.manifestHash, remoteHash: R.manifestHash,
    identical: L.manifestHash === R.manifestHash,
    onlyLocal, onlyRemote, contentDrift, missingRequired, byCategory,
    localFiles: L.files, remoteFiles: R.files
  };
}

/* 协作发布闸门：关键类别任何漂移/缺失阻断；非关键告警；门禁/池/档案失败阻断 */
export function collaborationGate({ local, remote, gates = {}, poolDiff = null, archiveOk = true, boundaryOk = true } = {}) {
  const cmp = compareManifests(local, remote);
  const reasons = [], warnings = [];
  if (!boundaryOk) reasons.push('FAIL_BOUNDARY');
  for (const [k, v] of Object.entries(gates)) if (v !== true) reasons.push('FAIL_GATE:' + k);
  if (poolDiff && poolDiff.contentChanged) reasons.push('POOL_CONTENT_CHANGED');
  if (!archiveOk) reasons.push('ARCHIVE_VERIFY_FAILED');

  const driftItems = [
    ...cmp.contentDrift.map(x => ({ path: x.path, category: x.category, kind: 'DRIFT' })),
    ...cmp.onlyLocal.map(p => ({ path: p, category: categoryOf(p), kind: 'ONLY_LOCAL' })),
    ...cmp.onlyRemote.map(p => ({ path: p, category: categoryOf(p), kind: 'ONLY_REMOTE' })),
    ...cmp.missingRequired.map(x => ({ path: x.path, category: x.category, kind: 'MISSING_REQUIRED' }))
  ];
  for (const item of driftItems) {
    const rule = CATEGORY_RULES[item.category] || CATEGORY_RULES.other;
    const line = item.kind + ':' + item.category + ':' + item.path;
    if (rule.critical) reasons.push(line);
    else warnings.push(line);
  }
  const status = reasons.length ? 'BLOCK' : warnings.length ? 'WARN' : 'PASS';
  const report = {
    version: PARITY_VERSION, status, reasons, warnings,
    identical: cmp.identical, localHash: cmp.localHash, remoteHash: cmp.remoteHash,
    localFiles: cmp.localFiles, remoteFiles: cmp.remoteFiles,
    driftCount: cmp.contentDrift.length,
    onlyLocalCount: cmp.onlyLocal.length,
    onlyRemoteCount: cmp.onlyRemote.length,
    criticalCategories: Object.entries(CATEGORY_RULES)
      .filter(([, r]) => r.critical)
      .map(([k]) => ({ category: k, owner: CATEGORY_RULES[k].owner, local: cmp.byCategory[k].local, remote: cmp.byCategory[k].remote }))
  };
  return { ...report, reportDigest: hash128(stable(report)) };
}

export function verifyParityReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { reportDigest, ...body } = report;
  const ok = hash128(stable(body)) === reportDigest;
  return { ok, reason: ok ? null : 'FAIL_REPORT_TAMPER' };
}

export function renderParityMarkdown(report) {
  const check = verifyParityReport(report);
  if (!check.ok) throw new Error('对账报告校验位不匹配');
  const lines = [
    '# LOOM-0 双端产物对账报告',
    '',
    '- 版本：' + report.version,
    '- 结论：**' + report.status + '**',
    '- 本端文件数：' + report.localFiles + '，远端文件数：' + report.remoteFiles,
    '- 本端清单指纹：`' + report.localHash + '`',
    '- 远端清单指纹：`' + report.remoteHash + '`',
    '- 报告校验位：`' + report.reportDigest + '`',
    '',
    '## 阻断项（' + report.reasons.length + '）'
  ];
  for (const r of report.reasons) lines.push('- ' + r);
  lines.push('', '## 告警项（' + report.warnings.length + '）');
  for (const w of report.warnings) lines.push('- ' + w);
  lines.push('', '## 关键类别', '', '| 类别 | 归属 | 本端 | 远端 |', '|---|---|---:|---:|');
  for (const c of report.criticalCategories) {
    lines.push(`| ${c.category} | ${c.owner} | ${c.local} | ${c.remote} |`);
  }
  return lines.join('\n') + '\n';
}
