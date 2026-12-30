/* LOOM-0 M15 · 跨端能力清单与契约同步义务核销
 * 在 §12 分工协议下，对端新增 HTTP 能力（如 NOVA 1.2.0-llm1 的 pinned-llm-v1 Judge）
 * 必须由本端合并代码并核销契约同步义务后，才允许登记为「已同步」。
 * 红线：纯函数、确定性；区分「代码能力已接入」与「真实模型凭据已配置」，不把未配置当已接入。
 */
import { hash128 } from './fingerprint.js';
import { verifyContractReport } from './contract.js';
import { verifyAuditReport } from './collab.js';

export const CAPABILITY_VERSION = 'loom0-capability-ledger-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(CAPABILITY_VERSION + '|' + stable(obj));
}

function strArray(v, name) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x.trim()))
    throw new Error(name + ' 必须为字符串数组');
  return v.map(x => x.trim());
}

/* 核销能力清单：路由可观测性、代码/测试同步、契约与协作报告一致性 */
export function auditCapabilityLedger({
  capabilities = [], contractReport = null, collabReport = null,
  syncedPaths = [], observedRoutes = null, gates = {}
} = {}) {
  const blockers = [], warnings = [], obligations = [];
  const synced = new Set(strArray(syncedPaths, 'syncedPaths'));
  const observed = observedRoutes ? new Set(strArray(observedRoutes, 'observedRoutes')) : null;
  if (!Array.isArray(capabilities)) throw new Error('capabilities 必须为数组');

  if (contractReport) {
    const v = verifyContractReport(contractReport);
    if (!v.ok) blockers.push('CONTRACT_INVALID:' + v.reason);
    else if (contractReport.status === 'BLOCK') blockers.push('CONTRACT_BLOCK:' + contractReport.reasons.join(','));
    else if (contractReport.status !== 'PASS') warnings.push('CONTRACT_WARN:' + contractReport.warnings.join(','));
  }
  if (collabReport) {
    const v = verifyAuditReport(collabReport);
    if (!v.ok) blockers.push('COLLAB_INVALID:' + v.reason);
    else if (collabReport.status === 'BLOCK') blockers.push('COLLAB_BLOCK:' + collabReport.reasons.join(','));
  }
  for (const [k, v] of Object.entries(gates)) if (v !== 'PASS') blockers.push('FAIL_GATE:' + k);

  const ids = new Set(), items = [], capabilitiesByOwner = { A: 0, B: 0, BOTH: 0 };
  let routeCount = 0;
  for (const cap of capabilities) {
    const blockerMark = blockers.length;
    if (!cap || typeof cap !== 'object') { blockers.push('INVALID_CAPABILITY'); continue; }
    const id = String(cap.id || '').trim();
    if (!/^[A-Za-z0-9._:-]{2,64}$/.test(id)) { blockers.push('INVALID_CAPABILITY_ID:' + id); continue; }
    if (ids.has(id)) { blockers.push('DUPLICATE_CAPABILITY:' + id); continue; }
    ids.add(id);
    const owner = String(cap.owner || '');
    if (!['A', 'B', 'BOTH'].includes(owner)) { blockers.push('INVALID_OWNER:' + id + ':' + owner); continue; }
    capabilitiesByOwner[owner]++;
    const routes = strArray(cap.routes || [], id + '.routes');
    const codePaths = strArray(cap.codePaths || [], id + '.codePaths');
    const testPaths = strArray(cap.testPaths || [], id + '.testPaths');
    const evidence = strArray(cap.evidence || [], id + '.evidence');
    const realLLM = cap.realLLM === true;
    routeCount += routes.length;

    for (const r of routes) {
      if (!r.startsWith('/api/')) blockers.push('INVALID_ROUTE:' + id + ':' + r);
      if (observed && !observed.has(r)) blockers.push('ROUTE_NOT_OBSERVED:' + id + ':' + r);
    }
    for (const p of [...codePaths, ...testPaths]) {
      if (!synced.has(p)) {
        obligations.push({ capability: id, path: p, kind: 'SYNC_PATH', owner });
        blockers.push('UNSYNCED_PATH:' + id + ':' + p);
      }
    }
    if (realLLM && evidence.length === 0)
      blockers.push('FAKE_REAL_LLM_CAPABILITY:' + id);
    if (contractReport && contractReport.status !== 'PASS' && routes.length)
      obligations.push({ capability: id, kind: 'CONTRACT_SYNC', owner: 'A' });

    items.push({
      id, owner, apiVersion: String(cap.apiVersion || ''), routes,
      codePaths, testPaths, evidence, realLLM,
      status: blockers.length > blockerMark ? 'PENDING' : 'SYNCED'
    });
  }

  const status = blockers.length ? 'BLOCK' : obligations.length ? 'AWAITING_SYNC' : 'IN_SYNC';
  const body = {
    version: CAPABILITY_VERSION, status,
    capabilityCount: items.length, routeCount, capabilitiesByOwner,
    contractDigest: contractReport ? contractReport.reportDigest : null,
    collabDigest: collabReport ? collabReport.auditDigest : null,
    items, obligations, blockers, warnings
  };
  return { ...body, ledgerDigest: digestOf(body) };
}

export function verifyCapabilityLedgerReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { ledgerDigest, ...body } = report;
  if (digestOf(body) !== ledgerDigest) return { ok: false, reason: 'FAIL_LEDGER_TAMPER' };
  if (body.version !== CAPABILITY_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.items.length !== body.capabilityCount) return { ok: false, reason: 'COUNT_MISMATCH' };
  if (!['IN_SYNC', 'AWAITING_SYNC', 'BLOCK'].includes(body.status)) return { ok: false, reason: 'UNKNOWN_STATUS' };
  return { ok: true, reason: null };
}

export function renderCapabilityLedgerMarkdown(report) {
  const v = verifyCapabilityLedgerReport(report);
  if (!v.ok) throw new Error('能力清单报告校验失败: ' + v.reason);
  const lines = [
    '# LOOM-0 M15 · 跨端能力清单与同步义务核销',
    '',
    `- 结论：**${report.status}**（能力 ${report.capabilityCount} 项，对外路由 ${report.routeCount} 条）`,
    `- 归属分布：A ${report.capabilitiesByOwner.A} · B ${report.capabilitiesByOwner.B} · BOTH ${report.capabilitiesByOwner.BOTH}`,
    `- 报告指纹：\`${report.ledgerDigest}\``,
    '',
    '| 能力 | 归属 | 版本 | 路由 | 真实 LLM 声明 | 状态 |',
    '|---|---|---|---|---|---|'
  ];
  for (const c of report.items)
    lines.push(`| ${c.id} | ${c.owner} | ${c.apiVersion || '-'} | ${c.routes.join(', ') || '-'} | ${c.realLLM ? '是' : '否'} | ${c.status} |`);
  if (report.obligations.length) {
    lines.push('', '## 待核销义务', '');
    for (const o of report.obligations) lines.push(`- [${o.capability}] ${o.kind}${o.path ? ':' + o.path : ''}（归属 ${o.owner}）`);
  }
  if (report.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const b of report.blockers) lines.push('- ' + b);
  }
  return lines.join('\n') + '\n';
}
