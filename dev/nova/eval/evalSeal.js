/* NOVA M12 · 评测证据封存与可复验审计轨迹
 * 把 M8 抽样/盲测包、M10 双人分发与盲态回收、M9 标注导入链、M5 校准报告、M6 趋势闸门、
 * M11 交接包绑定成确定性封条，支持跨账号离线复验，拦截「报告改了封条没改」与拼装伪造。
 * 红线：纯函数、确定性、零 io/fetch；不伪造真实人工标注，不冒充真实 LLM Judge。
 */
import { hash128 } from '../src/hash.js';
import { assertPacketIntegrity } from '../src/annotation.js';
import { verifyPlan } from './annotationPlan.js';
import { verifyDispatchPlan, auditBlindness } from './blindDispatch.js';
import { importAnnotations } from './annotationImport.js';
import { verifyCalibrationReport } from './calibration.js';
import { verifyHandoffBundle, packetsDigestOf } from './handoffBundle.js';

export const EVAL_SEAL_VERSION = 'nova-eval-seal-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(EVAL_SEAL_VERSION + '|' + stable(obj));
}

/* 组装评测证据封条：逐阶段复核完整性、盲态与跨阶段版本绑定 */
export function createEvalSeal({
  plan, packets, dispatch, sheets = [], records = [], calibration = null,
  trendGate = null, bundle = null, judgeMode = 'offline-proxy-v1',
  configHash = null, note = '', realLLM = false
} = {}) {
  if (realLLM !== false) throw new Error('FAKE_REAL_LLM_FORBIDDEN');
  const p = verifyPlan(plan);
  if (!p.ok) throw new Error('抽样计划校验失败: ' + p.reason);
  if (!Array.isArray(packets) || !packets.length) throw new Error('盲测包为空');
  for (const packet of packets) assertPacketIntegrity(packet);
  const pd = packetsDigestOf(plan, packets);
  const d = verifyDispatchPlan(dispatch);
  if (!d.ok) throw new Error('分发单校验失败: ' + d.reason);
  if (dispatch.planDigest !== plan.planDigest) throw new Error('分发单与抽样计划版本错配');
  const blind = auditBlindness(dispatch, sheets);
  if (blind.status !== 'PASS') throw new Error('盲态回收审计未通过: ' + blind.reasons.join(','));

  const evidence = [
    { chain: 'M8-plan', digest: plan.planDigest, status: 'PASS' },
    { chain: 'M8-packets', digest: pd, status: 'PASS' },
    { chain: 'M10-dispatch', digest: dispatch.dispatchDigest, status: 'PASS' },
    { chain: 'M10-blind', digest: blind.auditDigest, status: 'PASS' }
  ];

  let importDigest = null, chainTip = null;
  if (records.length) {
    const imp = importAnnotations(records, { plan, packets });
    if (imp.status !== 'IMPORTED') throw new Error('标注链导入失败: ' + imp.reasons.join(','));
    importDigest = imp.importDigest;
    chainTip = imp.tip;
    evidence.push({ chain: 'M9-import', digest: importDigest, status: 'IMPORTED' });
  } else if (calibration) {
    throw new Error('无真实标注链却提供校准报告，拒绝封存');
  }

  if (calibration) {
    if (!verifyCalibrationReport(calibration)) throw new Error('M5 校准报告校验失败');
    if (calibration.realLLM !== false) throw new Error('FAKE_REAL_LLM_FORBIDDEN');
    if (calibration.judgeMode !== judgeMode) throw new Error('校准来源与封条 judgeMode 不一致');
    evidence.push({ chain: 'M5-calibration', digest: calibration.digest, status: calibration.stats.status });
  }
  if (trendGate) {
    if (calibration && trendGate.calibrationDigest !== calibration.digest)
      throw new Error('趋势闸门与校准报告版本错配');
    if (!calibration && trendGate.calibrationStatus !== 'UNCALIBRATED')
      throw new Error('未校准却声明已校准趋势闸门');
    const gateStatus = trendGate.status === 'BLOCK' ? 'BLOCK' : 'PASS';
    evidence.push({ chain: 'M6-trend-gate', digest: digestOf({ status: trendGate.status, calibrationStatus: trendGate.calibrationStatus, trendSuspended: trendGate.trendSuspended }), status: gateStatus });
  }
  if (bundle) {
    const v = verifyHandoffBundle(bundle, { plan, packets, dispatch, sheets });
    if (!v.ok) throw new Error('M11 交接包校验失败: ' + v.reason);
    if (bundle.chainTip !== chainTip) throw new Error('交接包标注链末端与封条不一致');
    evidence.push({ chain: 'M11-bundle', digest: bundle.bundleDigest, status: bundle.status });
  }

  evidence.sort((a, b) => a.chain < b.chain ? -1 : a.chain > b.chain ? 1 : 0);
  const hasBlock = evidence.some(e => e.status === 'BLOCK');
  const calibrated = Boolean(calibration && calibration.stats.status === 'TREND_ONLY');
  const status = hasBlock ? 'BLOCK'
    : !records.length ? 'NO_ANNOTATIONS'
      : !calibration ? 'AWAITING_CALIBRATION'
        : calibrated ? 'CALIBRATED' : 'SUSPEND_TREND_ALERT';
  const attestation = hasBlock ? 'BLOCKED'
    : (calibrated && trendGate && trendGate.status !== 'BLOCK') ? 'ATTESTED' : 'NOT_CALIBRATED';

  const body = {
    version: EVAL_SEAL_VERSION, status, attestation,
    judgeMode, realLLM: false, realHumanData: records.length > 0,
    configHash: configHash || null, note: String(note || '').slice(0, 200),
    planDigest: plan.planDigest, packetsDigest: pd,
    dispatchDigest: dispatch.dispatchDigest, blindDigest: blind.auditDigest,
    importDigest, chainTip, calibrationDigest: calibration ? calibration.digest : null,
    bundleDigest: bundle ? bundle.bundleDigest : null,
    recordCount: records.length,
    evidenceDigest: digestOf(evidence), evidence
  };
  return { ...body, sealDigest: digestOf(body) };
}

/* 离线复验：只传封条做自身校验；传入阶段对象时全量重放并比对摘要 */
export function verifyEvalSeal(seal, {
  plan = null, packets = null, dispatch = null, sheets = null, records = null,
  calibration = null, trendGate = null, bundle = null
} = {}) {
  if (!seal || typeof seal !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { sealDigest, ...body } = seal;
  if (digestOf(body) !== sealDigest) return { ok: false, reason: 'FAIL_SEAL_TAMPER' };
  if (body.version !== EVAL_SEAL_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (digestOf(body.evidence) !== body.evidenceDigest) return { ok: false, reason: 'FAIL_EVIDENCE_DIGEST' };
  if (body.realLLM !== false) return { ok: false, reason: 'FAKE_REAL_LLM_FORBIDDEN' };
  if (body.attestation === 'ATTESTED' && (!body.realHumanData || !body.calibrationDigest))
    return { ok: false, reason: 'FAKE_ATTESTATION' };

  const byChain = new Map(body.evidence.map(e => [e.chain, e]));
  let replayed = 0;
  const match = (chain, digest) => {
    const rec = byChain.get(chain);
    if (!rec || rec.digest !== digest) return { ok: false, reason: 'REPLAY_MISMATCH:' + chain };
    replayed++;
    return { ok: true, reason: null };
  };
  if (plan) {
    const v = verifyPlan(plan);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M8-plan:' + v.reason };
    const m = match('M8-plan', plan.planDigest);
    if (!m.ok) return m;
  }
  if (packets && plan) {
    for (const packet of packets) assertPacketIntegrity(packet);
    const m = match('M8-packets', packetsDigestOf(plan, packets));
    if (!m.ok) return m;
  }
  if (dispatch) {
    const v = verifyDispatchPlan(dispatch);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M10-dispatch:' + v.reason };
    const m = match('M10-dispatch', dispatch.dispatchDigest);
    if (!m.ok) return m;
  }
  if (sheets) {
    const blind = auditBlindness(dispatch, sheets);
    if (blind.status !== 'PASS') return { ok: false, reason: 'FAIL_REPLAY_M10-blind:' + blind.reasons.join(',') };
    const m = match('M10-blind', blind.auditDigest);
    if (!m.ok) return m;
  }
  if (records && plan && packets) {
    const imp = importAnnotations(records, { plan, packets });
    if (imp.status !== 'IMPORTED') return { ok: false, reason: 'FAIL_REPLAY_M9-import:' + imp.reasons.join(',') };
    const m = match('M9-import', imp.importDigest);
    if (!m.ok) return m;
    if (body.chainTip !== imp.tip) return { ok: false, reason: 'REPLAY_MISMATCH:M9-chainTip' };
  }
  if (calibration) {
    if (!verifyCalibrationReport(calibration)) return { ok: false, reason: 'FAIL_REPLAY_M5-calibration' };
    const m = match('M5-calibration', calibration.digest);
    if (!m.ok) return m;
  }
  if (trendGate) {
    const digest = digestOf({ status: trendGate.status, calibrationStatus: trendGate.calibrationStatus, trendSuspended: trendGate.trendSuspended });
    const m = match('M6-trend-gate', digest);
    if (!m.ok) return m;
  }
  if (bundle) {
    const v = verifyHandoffBundle(bundle);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M11-bundle:' + v.reason };
    const m = match('M11-bundle', bundle.bundleDigest);
    if (!m.ok) return m;
  }
  return { ok: true, reason: null, replay: replayed ? 'FULL' : 'SELF_ONLY', replayed };
}

export function renderEvalSealMarkdown(seal) {
  const v = verifyEvalSeal(seal);
  if (!v.ok) throw new Error('评测证据封条校验失败: ' + v.reason);
  const lines = [
    '# NOVA M12 · 评测证据封存与离线复验轨迹',
    '',
    '- 封存状态：**' + seal.status + '** ｜ 签发结论：**' + seal.attestation + '**',
    '- 封条摘要：`' + seal.sealDigest + '`',
    '- 裁判来源：`' + seal.judgeMode + '` ｜ 真实 LLM：**否** ｜ 真实人工数据：**' + (seal.realHumanData ? '是' : '否（未录入）') + '**',
    '- 标注链：' + seal.recordCount + ' 条' + (seal.chainTip ? '，末端 `' + seal.chainTip + '`' : ''),
    '- 校准报告：`' + (seal.calibrationDigest || '-') + '`',
    '',
    '| 证据链 | 状态 | 摘要 |',
    '|---|---|---|'
  ];
  for (const e of seal.evidence) lines.push(`| ${e.chain} | ${e.status} | ${e.digest || '-'} |`);
  lines.push('', '## 说明');
  lines.push(seal.attestation === 'ATTESTED'
    ? '- 真实人工标注与校准链完整，趋势告警可用；B 轨仍为离线代理，非真实 LLM 裁判。'
    : '- 未签发评测证明：真实标注或校准尚未就绪，封条仅保留证据链，不视为已校准。');
  if (seal.note) lines.push('- 备注：' + seal.note);
  return lines.join('\n') + '\n';
}
