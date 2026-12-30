/* LOOM-0 · M10 双端协作发布就绪综合闸门
 * 把 M5 维护 / M6 快照 / M7 清单对账 / M8 HTTP 契约 / M9 协作回执五条链聚合成单一发布决策，
 * 并离线校验账号 B 新增的 /api/ops/verify-snapshot 与 /api/ops/parity 响应结构（不发网络请求）。
 * 红线：纯函数、确定性、不读写文件、不触碰 server/ 与线上服务；协作未验收即 HOLD，不放行。
 */
import { hash128 } from './fingerprint.js';
import { releaseReadiness } from './maintenance.js';
import { verifyProtocolSnapshot } from './snapshot.js';
import { collaborationGate, verifyParityReport } from './parity.js';
import { verifyContractReport } from './contract.js';
import { verifyAuditReport } from './collab.js';

export const RELEASE_VERSION = 'loom0-release-gate-1.0.0';

/* 账号 B 在 1.1.0-m7 新增的两条只读运维端点响应契约（离线对照，不发起请求） */
export const OPS_ENDPOINT_CONTRACT = Object.freeze({
  '/api/ops/verify-snapshot': Object.freeze({
    method: 'POST',
    okResponse: ['ok', 'boardRows', 'communityRecords', 'checksum'],
    failResponse: ['ok', 'reason']
  }),
  '/api/ops/parity': Object.freeze({
    method: 'POST',
    okResponse: ['ok', 'report', 'verify']
  })
});

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(RELEASE_VERSION + '|' + stable(obj));
}

/* 离线校验对端 HTTP 响应字段：ok:true 走 okResponse，ok:false 走 failResponse（若已登记） */
export function verifyOpsResponse(endpoint, response) {
  const spec = OPS_ENDPOINT_CONTRACT[endpoint];
  if (!spec) return { ok: false, endpoint, reasons: ['ENDPOINT_UNLISTED:' + endpoint] };
  if (!response || typeof response !== 'object') return { ok: false, endpoint, reasons: ['INVALID_RESPONSE:' + endpoint] };
  const fields = response.ok === true ? spec.okResponse
    : response.ok === false && spec.failResponse ? spec.failResponse : null;
  if (!fields) return { ok: false, endpoint, reasons: ['UNKNOWN_OK_FLAG:' + endpoint] };
  const missing = fields.filter(k => !Object.prototype.hasOwnProperty.call(response, k));
  return { ok: missing.length === 0, endpoint,
    reasons: missing.map(k => 'FIELD_MISSING:' + endpoint + ':' + k) };
}

/* 五链聚合：任一阻断 → BLOCK；无阻断但有未完成协作或告警 → HOLD；全部就绪 → RELEASE */
export function evaluateRelease({
  poolDiff = null, archiveOk = true, boundaryOk = true,
  snapshot = null, campaign = null, snapshotMode = 'campaign',
  localFiles = null, remoteFiles = null,
  contractReport = null, collabReport = null, opsResponses = {}
} = {}) {
  const blockers = [], warnings = [], evidence = [];
  const push = (chain, status, digest, detail = '') => {
    evidence.push({ chain, status, digest: digest || null, detail });
  };

  // 1. M5 维护与边界
  const m5 = releaseReadiness({ gates: {}, poolDiff, archiveOk });
  const m5Status = !boundaryOk ? 'FAIL_BOUNDARY' : m5.status;
  push('M5-maintenance', m5Status, null, m5.reasons.join(','));
  if (!boundaryOk) blockers.push('M5:FAIL_BOUNDARY');
  for (const r of m5.reasons) blockers.push('M5:' + r);

  // 2. M6 跨账号快照协议校验（未提供时记为 SKIPPED，不误判为通过）
  if (snapshot) {
    const v = verifyProtocolSnapshot(snapshot, campaign, snapshotMode);
    push('M6-snapshot', v.ok ? 'PASS' : 'FAIL', v.checksum || null, v.reason || '');
    if (!v.ok) blockers.push('M6:SNAPSHOT_INVALID:' + v.reason);
  } else {
    push('M6-snapshot', 'SKIPPED', null, '未提供快照');
  }

  // 3. M7 双端清单对账
  let parity = null;
  if (localFiles && remoteFiles) {
    parity = collaborationGate({ local: localFiles, remote: remoteFiles, gates: { boundary: boundaryOk }, poolDiff, archiveOk });
    if (!verifyParityReport(parity).ok) blockers.push('M7:PARITY_REPORT_TAMPER');
    push('M7-parity', parity.status, parity.reportDigest, parity.reasons.concat(parity.warnings).join(','));
    for (const r of parity.reasons) blockers.push('M7:' + r);
    for (const w of parity.warnings) warnings.push('M7:' + w);
  } else {
    push('M7-parity', 'SKIPPED', null, '未提供双端清单');
  }

  // 4. M8 HTTP 契约审计
  if (contractReport) {
    if (!verifyContractReport(contractReport).ok) blockers.push('M8:CONTRACT_REPORT_TAMPER');
    push('M8-contract', contractReport.status, contractReport.reportDigest, (contractReport.reasons || []).join(','));
    if (contractReport.status !== 'PASS') blockers.push('M8:CONTRACT_' + contractReport.status);
    for (const w of (contractReport.warnings || [])) warnings.push('M8:' + w);
  } else {
    push('M8-contract', 'SKIPPED', null, '未提供契约报告');
  }

  // 5. M9 协作回执与任务单
  let collabPending = false;
  if (collabReport) {
    if (!verifyAuditReport(collabReport).ok) blockers.push('M9:COLLAB_REPORT_TAMPER');
    push('M9-collab', collabReport.status, collabReport.auditDigest, (collabReport.reasons || []).join(','));
    for (const r of (collabReport.reasons || [])) blockers.push('M9:' + r);
    for (const w of (collabReport.warnings || [])) warnings.push('M9:' + w);
    if (collabReport.status === 'PENDING' || collabReport.status === 'FAIL_INTEGRITY') collabPending = true;
  } else {
    push('M9-collab', 'SKIPPED', null, '未提供协作报告');
    collabPending = true;
  }

  // 6. 账号 B 新增只读运维端点响应契约（离线对照）
  for (const [endpoint, response] of Object.entries(opsResponses || {})) {
    const v = verifyOpsResponse(endpoint, response);
    push('OPS:' + endpoint, v.ok ? 'PASS' : 'FAIL', null, v.reasons.join(','));
    for (const r of v.reasons) blockers.push(r);
  }

  const status = blockers.length ? 'BLOCK'
    : (collabPending || warnings.length) ? 'HOLD' : 'RELEASE';
  const body = {
    version: RELEASE_VERSION, status, blockers, warnings,
    apiVersion: '1.1.0-m7', opsEndpoints: Object.keys(OPS_ENDPOINT_CONTRACT),
    evidence, parityDigest: parity ? parity.reportDigest : null
  };
  return { ...body, releaseDigest: digestOf(body) };
}

export function verifyReleaseReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { releaseDigest, ...body } = report;
  return digestOf(body) === releaseDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_RELEASE_TAMPER' };
}

export function renderReleaseMarkdown(report) {
  const v = verifyReleaseReport(report);
  if (!v.ok) throw new Error('发布就绪报告校验位不匹配');
  const lines = [
    '# LOOM-0 M10 · 双端协作发布就绪闸门',
    '',
    '- 结论：**' + report.status + '**',
    '- 服务端契约版本：`' + report.apiVersion + '`',
    '- 报告摘要：`' + report.releaseDigest + '`',
    '',
    '| 链路 | 状态 | 摘要 | 说明 |',
    '|---|---|---|---|'
  ];
  for (const e of report.evidence) lines.push(`| ${e.chain} | ${e.status} | ${e.digest || '-'} | ${e.detail || '-'} |`);
  lines.push('', '## 阻断项');
  if (!report.blockers.length) lines.push('- 无');
  for (const x of report.blockers) lines.push('- ' + x);
  lines.push('', '## 告警项');
  if (!report.warnings.length) lines.push('- 无');
  for (const x of report.warnings) lines.push('- ' + x);
  return lines.join('\n') + '\n';
}
