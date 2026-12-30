/* LOOM-0 · M11 双端并发变更归属仲裁与契约同步义务检查
 * 背景：账号 A / 账号 B 共用 dev/ 权威源，FAIL_REMOTE_AHEAD 之后需要判断「谁改了什么、能否自动合并、
 *       是否触发分工协议 §12 规则 1 的契约同步义务」，避免人工逐文件比对与静默覆盖。
 * 职责：按 M9 归属边界仲裁双侧变更、检出越权与同路径对撞、核对 HTTP 契约同步义务。
 * 红线：纯函数、确定性、不读写文件、不执行合并或推送、不触碰 server/。
 */
import { hash128 } from './fingerprint.js';
import { ownerOfPath, normalizePath } from './collab.js';

export const MERGE_VERSION = 'loom0-collab-merge-1.0.0';
const SERVER_CONTRACT_SOURCES = ['server/http.js', 'server/store.js', 'server/snapshot.js'];
const CONTRACT_SYNC_TARGETS = ['src/contract.js', 'test/m8.js', 'test/api.js'];

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(MERGE_VERSION + '|' + stable(obj));
}

function changeSet(input) {
  const map = new Map();
  const items = Array.isArray(input) ? input.map(p => [p, null]) : Object.entries(input || {});
  for (const [p, sha] of items) {
    const key = normalizePath(p);
    if (map.has(key) && sha !== null && map.get(key) !== null && map.get(key) !== sha)
      throw new Error('变更集内同路径哈希冲突: ' + key);
    if (sha !== null) map.set(key, String(sha).toLowerCase());
    else if (!map.has(key)) map.set(key, null);
  }
  return map;
}

/* 双侧变更归属仲裁：单端按归属自动放行；双边同路径对撞/越权访问一律阻断，不静默覆盖 */
export function planMerge({ localChanged = [], remoteChanged = [], localSha = null, remoteSha = null } = {}) {
  const L = changeSet(localChanged), R = changeSet(remoteChanged);
  const autoMerge = [], conflicts = [], violations = [], obligations = [], exceptions = [];
  const all = [...new Set([...L.keys(), ...R.keys()])].sort();
  for (const p of all) {
    const inL = L.has(p), inR = R.has(p);
    const owner = ownerOfPath(p);
    if (inL && inR) {
      const same = L.get(p) !== null && R.get(p) !== null && L.get(p) === R.get(p);
      if (same) { autoMerge.push({ path: p, owner, via: 'IDENTICAL' }); continue; }
      if (owner === 'shared') conflicts.push({ path: p, kind: 'CONFLICT_SHARED', owner, suggestedOwner: 'A' });
      else conflicts.push({ path: p, kind: 'CONFLICT_BOTH_MODIFIED', owner, suggestedOwner: owner });
    } else {
      const actor = inL ? 'A' : 'B';
      // §12 规则 1 授权例外：账号 B 可按契约同步义务更新 A 归属的契约登记与断言（需 A 复核）
      if (actor === 'B' && owner === 'A' && CONTRACT_SYNC_TARGETS.includes(p)) {
        autoMerge.push({ path: p, owner, via: 'CONTRACT_SYNC_EXCEPTION', actor });
        exceptions.push({ path: p, kind: 'CONTRACT_SYNC_BY_B', reviewBy: 'A' });
      } else if (owner !== 'shared' && owner !== actor) {
        violations.push({ path: p, kind: 'OWNERSHIP_VIOLATION', owner, actor });
      } else {
        autoMerge.push({ path: p, owner, via: 'SINGLE_SIDE', actor });
      }
    }
  }
  // §12 规则 1：服务端契约源变更必须同步登记契约与断言
  const remoteServer = SERVER_CONTRACT_SOURCES.filter(p => R.has(p));
  const localServer = SERVER_CONTRACT_SOURCES.filter(p => L.has(p));
  if (remoteServer.length && !CONTRACT_SYNC_TARGETS.some(p => L.has(p) || R.has(p))) {
    obligations.push({ kind: 'CONTRACT_SYNC_REQUIRED', side: 'B', sources: remoteServer, targets: CONTRACT_SYNC_TARGETS });
  }
  if (localServer.length && !CONTRACT_SYNC_TARGETS.every(p => L.has(p) || R.has(p))) {
    obligations.push({ kind: 'CONTRACT_SYNC_REQUIRED', side: 'A', sources: localServer, targets: CONTRACT_SYNC_TARGETS });
  }
  const blockers = [
    ...violations.map(v => v.kind + ':' + v.actor + ':' + v.path),
    ...conflicts.map(c => c.kind + ':' + c.path),
    ...obligations.map(o => o.kind + ':' + o.side)
  ];
  const status = blockers.length ? 'BLOCK' : 'CLEAN';
  const body = {
    version: MERGE_VERSION, status, blockers, localSha: localSha || null, remoteSha: remoteSha || null,
    autoMerge, conflicts, violations, obligations, exceptions,
    counts: { autoMerge: autoMerge.length, conflicts: conflicts.length, violations: violations.length, obligations: obligations.length, exceptions: exceptions.length }
  };
  return { ...body, mergeDigest: digestOf(body) };
}

export function verifyMergeReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { mergeDigest, ...body } = report;
  return digestOf(body) === mergeDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_MERGE_TAMPER' };
}

export function renderMergeMarkdown(report) {
  const v = verifyMergeReport(report);
  if (!v.ok) throw new Error('合并仲裁报告校验位不匹配');
  const lines = [
    '# LOOM-0 M11 · 双端并发变更归属仲裁',
    '',
    '- 结论：**' + report.status + '**',
    '- 报告摘要：`' + report.mergeDigest + '`',
    '- 自动放行：' + report.counts.autoMerge + '，同路径对撞：' + report.counts.conflicts +
      '，越权访问：' + report.counts.violations + '，契约同步义务：' + report.counts.obligations,
    '',
    '| 路径 | 判定 | 归属 | 建议 |',
    '|---|---|---|---|'
  ];
  for (const x of report.autoMerge) lines.push(`| ${x.path} | AUTO_MERGE(${x.via}) | ${x.owner} | - |`);
  for (const x of report.conflicts) lines.push(`| ${x.path} | ${x.kind} | ${x.owner} | 由 ${x.suggestedOwner} 裁决 |`);
  for (const x of report.violations) lines.push(`| ${x.path} | ${x.kind} | ${x.owner} | 撤销 ${x.actor} 侧改动 |`);
  if (report.exceptions && report.exceptions.length) {
    lines.push('', '## 契约同步例外（需账号 A 复核）');
    for (const x of report.exceptions) lines.push(`- ${x.kind}: ${x.path}（交由 ${x.reviewBy} 复核）`);
  }
  lines.push('', '## 阻断项');
  if (!report.blockers.length) lines.push('- 无');
  for (const b of report.blockers) lines.push('- ' + b);
  return lines.join('\n') + '\n';
}
