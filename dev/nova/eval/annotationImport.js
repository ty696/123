/* NOVA M9 · 真实人工标注导入与校准闭环
 * 把 M8 盲测包 -> 外部真实标注链 -> M5 校准 / M6 校准闸门之间的「录入接口」补齐：
 *   严格校验来源链、盲测包绑定、去重与仲裁引用；未录入时明确 NO_ANNOTATIONS，绝不伪造人工金标。
 * 红线：纯函数、确定性、零 io/fetch；不接入真实 LLM Judge，不冒充已完成校准。
 */
import { hash128 } from '../src/hash.js';
import { assertPacketIntegrity, verifyAnnotationLog, reconcile } from '../src/annotation.js';
import { auditCoverage, verifyPlan, verifyCoverageReport } from './annotationPlan.js';
import { calibrate, TREND_KAPPA_MIN, TREND_AGREEMENT_MIN } from './calibration.js';

export const IMPORT_VERSION = 'nova-annotation-import-1.0.0';
const ANNOTATORS = new Set(['annotator-a', 'annotator-b', 'arbiter']);

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(IMPORT_VERSION + '|' + stable(obj));
}

function fail(reasons, extra = {}) {
  const body = {
    version: IMPORT_VERSION, status: 'FAIL_INTEGRITY', reasons,
    realHumanData: false, realLLM: false, recordCount: 0, ...extra
  };
  return { ...body, importDigest: digestOf(body) };
}

/* 导入外部人工标注链：只接受完整、未篡改、与 M8 盲测包一一对应的真实记录 */
export function importAnnotations(records, { plan, packets, expectedTip = null } = {}) {
  const p = verifyPlan(plan);
  if (!p.ok) return fail(['PLAN:' + p.reason]);
  if (!Array.isArray(packets) || !packets.length) return fail(['EMPTY_PACKETS']);
  try {
    for (const packet of packets) assertPacketIntegrity(packet);
  } catch (e) {
    return fail(['PACKET:' + e.message]);
  }
  if (!Array.isArray(records) || records.length === 0) {
    const body = {
      version: IMPORT_VERSION, status: 'NO_ANNOTATIONS', reasons: ['NO_HUMAN_RECORDS'],
      realHumanData: false, realLLM: false, recordCount: 0,
      packetCount: packets.length, planDigest: plan.planDigest, tip: null
    };
    return { ...body, importDigest: digestOf(body) };
  }
  const chain = verifyAnnotationLog(records);
  if (!chain.ok) return fail(['CHAIN:' + chain.reason]);
  if (expectedTip !== null && expectedTip !== chain.tip) return fail(['TIP_MISMATCH']);
  const allowed = new Set(packets.map(x => x.packetId));
  const seen = new Set();
  for (const r of records) {
    if (!allowed.has(r.packetId)) return fail(['UNKNOWN_PACKET:' + r.packetId]);
    if (!ANNOTATORS.has(r.annotator)) return fail(['UNKNOWN_ANNOTATOR:' + r.annotator]);
    if (r.role !== 'annotator' && r.role !== 'arbiter') return fail(['UNKNOWN_ROLE:' + r.role]);
    if (r.role === 'arbiter' && r.annotator !== 'arbiter') return fail(['ARBITER_IDENTITY']);
    const key = r.packetId + '|' + r.annotator + '|' + r.role;
    if (seen.has(key)) return fail(['DUPLICATE_RECORD:' + key]);
    seen.add(key);
  }
  const body = {
    version: IMPORT_VERSION, status: 'IMPORTED', reasons: [],
    realHumanData: true, realLLM: false, recordCount: records.length,
    packetCount: packets.length, planDigest: plan.planDigest, tip: chain.tip
  };
  return { ...body, importDigest: digestOf(body), records: records.map(r => ({ ...r, references: r.references.slice() })) };
}

/* 覆盖审计 -> 人工共识 -> 与 B 轨分数对拍 -> 校准统计（仅在覆盖就绪时产生 pairs） */
export function buildCalibrationInput(imported, { plan, cases, packets, scores = {}, threshold = 0.5 }) {
  if (!imported || imported.status !== 'IMPORTED') {
    const status = !imported ? 'NO_ANNOTATIONS' : imported.status;
    const body = {
      version: IMPORT_VERSION, status, realHumanData: false, realLLM: false,
      pairs: [], coverage: null, calibration: null, reasons: imported ? imported.reasons : ['NO_HUMAN_RECORDS']
    };
    return { ...body, importDigest: digestOf(body) };
  }
  const coverage = auditCoverage(plan, cases, packets, imported.records);
  if (!verifyCoverageReport(coverage).ok) return fail(['COVERAGE_REPORT_TAMPER']);
  if (coverage.status === 'FAIL_INTEGRITY') return fail(coverage.reasons);
  const body = {
    version: IMPORT_VERSION,
    status: coverage.status === 'READY_FOR_CALIBRATION' ? 'READY_FOR_CALIBRATION' : 'NOT_READY',
    realHumanData: coverage.realHumanData, realLLM: false,
    pairs: [], coverage, calibration: null, reasons: coverage.reasons, warnings: coverage.warnings || []
  };
  if (body.status === 'READY_FOR_CALIBRATION') {
    const byCase = new Map(packets.map(p => [p.caseId, p]));
    for (const id of plan.selectedIds) {
      const rec = reconcile(byCase.get(id), imported.records);
      const score = scores[id];
      if (rec.consensus !== null && rec.consensus !== undefined && typeof score === 'number')
        body.pairs.push({ caseId: id, human: rec.consensus, score });
    }
    body.calibration = body.pairs.length >= 2 ? calibrate(body.pairs, { threshold }) : null;
  }
  return { ...body, importDigest: digestOf(body) };
}

/* 汇总导入与校准结论为可复核报告（双摘要：导入链 + 校准输入） */
export function buildImportReport(imported, calibrationInput) {
  const status = imported.status === 'FAIL_INTEGRITY' || calibrationInput.status === 'FAIL_INTEGRITY'
    ? 'FAIL_INTEGRITY'
    : calibrationInput.status === 'READY_FOR_CALIBRATION' && calibrationInput.calibration &&
        calibrationInput.calibration.status === 'TREND_ONLY'
      ? 'CALIBRATION_READY'
      : calibrationInput.status;
  const body = {
    version: IMPORT_VERSION, status,
    importDigest: imported.importDigest,
    calibrationDigest: calibrationInput.importDigest,
    recordCount: imported.recordCount,
    pairCount: calibrationInput.pairs.length,
    realHumanData: imported.realHumanData,
    realLLM: false,
    reasons: [...(imported.reasons || []), ...(calibrationInput.reasons || [])],
    warnings: calibrationInput.warnings || [],
    kappa: calibrationInput.calibration ? calibrationInput.calibration.kappa : null,
    agreement: calibrationInput.calibration ? calibrationInput.calibration.agreement : null,
    targetKappa: TREND_KAPPA_MIN, targetAgreement: TREND_AGREEMENT_MIN,
    disclosure: 'B 轨为 offline-proxy-v1；真实人工标注尚未录入时永不生成伪金标或声称已校准'
  };
  return { ...body, reportDigest: digestOf(body) };
}

export function verifyImportReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { reportDigest, ...body } = report;
  return digestOf(body) === reportDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_REPORT_TAMPER' };
}

export function renderImportMarkdown(report) {
  const v = verifyImportReport(report);
  if (!v.ok) throw new Error('导入报告校验位不匹配');
  const lines = [
    '# NOVA M9 · 真实人工标注导入与校准闭环',
    '',
    '- 结论：**' + report.status + '**',
    '- 导入链摘要：`' + report.importDigest + '`',
    '- 校准输入摘要：`' + report.calibrationDigest + '`',
    '- 真实人工标注记录：' + report.recordCount + '，对拍样本：' + report.pairCount,
    '- 一致率：' + report.agreement + '，κ：' + report.kappa + '（目标 ' + report.targetKappa + ' / ' + report.targetAgreement + '）',
    '- 真实人工数据：' + (report.realHumanData ? '是' : '否（未录入，不视为已校准）'),
    '- 真实 LLM Judge：否（offline-proxy-v1）',
    '',
    '## 阻断与告警'
  ];
  if (!report.reasons.length && !report.warnings.length) lines.push('- 无');
  for (const x of report.reasons) lines.push('- BLOCK: ' + x);
  for (const x of report.warnings) lines.push('- WARN: ' + x);
  return lines.join('\n') + '\n';
}
