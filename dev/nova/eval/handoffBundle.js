/* NOVA M11 · 双端评测协作交接包与批次合并
 * 把 M8 抽样计划 + 盲测包 + M10 双人分发单 + M9 标注链 + M5 校准报告绑定成可机读交接包，
 * 支持账号 A / 账号 B 之间互传与批次合并，防止跨阶段版本错配与分叉静默覆盖。
 * 红线：纯函数、确定性、零 io/fetch；不伪造人工标注，链分叉一律保留双方并标 FORK_DIVERGENCE。
 */
import { hash128 } from '../src/hash.js';
import { assertPacketIntegrity } from '../src/annotation.js';
import { verifyPlan } from './annotationPlan.js';
import { importAnnotations } from './annotationImport.js';
import { verifyDispatchPlan, auditBlindness, verifyAssignmentSheet } from './blindDispatch.js';

export const BUNDLE_VERSION = 'nova-handoff-bundle-1.0.0';
const SIDES = ['A', 'B'];

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(BUNDLE_VERSION + '|' + stable(obj));
}

export function packetsDigestOf(plan, packets) {
  return hash128(stable({ planDigest: plan.planDigest, packets: packets.map(p => p.packetId).sort() }));
}

/* 组装交接包：全部阶段指纹强绑定；无标注链时明确 AWAITING_ANNOTATION */
export function createHandoffBundle({ plan, packets, dispatch, sheets = [], records = [],
  calibration = null, from = 'A', note = '' } = {}) {
  const p = verifyPlan(plan);
  if (!p.ok) throw new Error('抽样计划校验失败: ' + p.reason);
  if (!SIDES.includes(from)) throw new Error('交接方只能为 A 或 B');
  if (!Array.isArray(packets) || !packets.length) throw new Error('盲测包为空');
  for (const packet of packets) assertPacketIntegrity(packet);
  const d = verifyDispatchPlan(dispatch);
  if (!d.ok) throw new Error('分发单校验失败: ' + d.reason);
  if (dispatch.planDigest !== plan.planDigest) throw new Error('分发单与抽样计划版本错配');
  const blind = auditBlindness(dispatch, sheets);
  if (blind.status !== 'PASS') throw new Error('盲态回收审计未通过: ' + blind.reasons.join(','));
  const sheetDigests = sheets.map(s => s.sheetDigest).sort();
  const pd = packetsDigestOf(plan, packets);
  let importReport = null, importDigest = null, chainTip = null, status = 'AWAITING_ANNOTATION';
  if (records.length) {
    importReport = importAnnotations(records, { plan, packets });
    if (importReport.status !== 'IMPORTED') throw new Error('标注链导入失败: ' + importReport.reasons.join(','));
    importDigest = importReport.importDigest;
    chainTip = importReport.tip;
    status = 'READY_FOR_EXCHANGE';
  }
  const body = {
    version: BUNDLE_VERSION, status, from,
    note: String(note || '').slice(0, 200),
    planDigest: plan.planDigest, packetsDigest: pd,
    dispatchDigest: dispatch.dispatchDigest, sheetDigests, blindDigest: blind.auditDigest,
    importDigest, chainTip,
    calibrationDigest: calibration ? (calibration.digest || calibration.calibrationDigest || null) : null,
    recordCount: records.length, realHumanData: records.length > 0, realLLM: false
  };
  return { ...body, bundleDigest: digestOf(body), records: records.map(r => ({ ...r, references: r.references.slice() })) };
}

export function verifyHandoffBundle(bundle, { plan = null, packets = null, dispatch = null, sheets = null } = {}) {
  if (!bundle || typeof bundle !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { bundleDigest, records, ...body } = bundle;
  if (digestOf(body) !== bundleDigest) return { ok: false, reason: 'FAIL_BUNDLE_TAMPER' };
  if (!SIDES.includes(body.from)) return { ok: false, reason: 'UNKNOWN_SIDE' };
  if (plan) {
    const v = verifyPlan(plan);
    if (!v.ok || body.planDigest !== plan.planDigest) return { ok: false, reason: 'PLAN_MISMATCH' };
  }
  if (packets && plan && body.packetsDigest !== packetsDigestOf(plan, packets))
    return { ok: false, reason: 'PACKETS_MISMATCH' };
  if (dispatch && (body.dispatchDigest !== dispatch.dispatchDigest || body.planDigest !== dispatch.planDigest))
    return { ok: false, reason: 'DISPATCH_MISMATCH' };
  if (sheets) {
    const digests = sheets.map(s => verifyAssignmentSheet(s).ok ? s.sheetDigest : null).sort();
    if (stable(digests) !== stable(body.sheetDigests)) return { ok: false, reason: 'SHEETS_MISMATCH' };
  }
  return { ok: true, reason: null };
}

/* 合并两端交接包：要求同计划与分发单；同源链取更长，分页链 FORK_DIVERGENCE 双方保留 */
export function mergeHandoffBundles(a, b) {
  const va = verifyHandoffBundle(a), vb = verifyHandoffBundle(b);
  if (!va.ok || !vb.ok) return { status: 'FAIL_INTEGRITY', reasons: [va.reason, vb.reason].filter(Boolean), records: [] };
  if (a.planDigest !== b.planDigest || a.dispatchDigest !== b.dispatchDigest)
    return { status: 'VERSION_MISMATCH', reasons: ['PLAN_OR_DISPATCH_MISMATCH'], records: [] };
  const A = a.records || [], B = b.records || [];
  if (!A.length) return { status: 'MERGED', reasons: [], records: B.slice(), chainTip: b.chainTip, from: a.from === b.from ? a.from : 'BOTH' };
  if (!B.length) return { status: 'MERGED', reasons: [], records: A.slice(), chainTip: a.chainTip, from: a.from === b.from ? a.from : 'BOTH' };
  const prefix = (short, long) => short.length <= long.length &&
    short.every((r, i) => r.hash === long[i].hash && r.seq === long[i].seq && r.prev === long[i].prev);
  if (prefix(A, B)) return { status: 'MERGED', reasons: [], records: B.slice(), chainTip: b.chainTip, from: 'BOTH' };
  if (prefix(B, A)) return { status: 'MERGED', reasons: [], records: A.slice(), chainTip: a.chainTip, from: 'BOTH' };
  return { status: 'FORK_DIVERGENCE', reasons: ['CHAIN_FORK_REQUIRES_ARBITRATION'],
    records: A.slice(), conflictingRecords: B.slice(), from: 'BOTH' };
}

export function auditBundleReadiness(bundle) {
  const v = verifyHandoffBundle(bundle);
  if (!v.ok) return { status: 'BLOCK', reasons: [v.reason], realHumanData: false };
  if (bundle.status === 'AWAITING_ANNOTATION')
    return { status: 'PENDING', reasons: ['AWAITING_ANNOTATION'], realHumanData: false };
  return { status: 'READY', reasons: [], realHumanData: true, recordCount: bundle.recordCount, chainTip: bundle.chainTip };
}

export function renderBundleMarkdown(bundle, readiness) {
  const v = verifyHandoffBundle(bundle), r = readiness || auditBundleReadiness(bundle);
  if (!v.ok) throw new Error('交接包校验失败: ' + v.reason);
  const lines = [
    '# NOVA M11 · 双端评测协作交接包',
    '',
    '- 交接方：' + bundle.from,
    '- 就绪结论：**' + r.status + '**',
    '- 交接包摘要：`' + bundle.bundleDigest + '`',
    '- 抽样计划：`' + bundle.planDigest + '`，盲测包：`' + bundle.packetsDigest + '`',
    '- 分发单：`' + bundle.dispatchDigest + '`，盲态：`' + bundle.blindDigest + '`',
    '- 标注链：' + bundle.recordCount + ' 条，末端 `' + (bundle.chainTip || '-') + '`',
    '- 真实人工数据：' + (bundle.realHumanData ? '是' : '否（未录入，不视为已校准）'),
    '',
    '## 阻断与待办'
  ];
  if (!r.reasons.length) lines.push('- 无');
  for (const x of r.reasons) lines.push('- ' + x);
  return lines.join('\n') + '\n';
}
