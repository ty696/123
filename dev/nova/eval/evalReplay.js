/* NOVA M14 · 评测证据链分阶段重放与最小解锁路径
 * 按 M8→M10→M9→M5→M6→M11→M12 的真实依赖顺序逐阶段复核摘要与状态迁移，
 * 检出顺序违规、封条回放不一致与跨阶段摘要漂移，并给出补齐真实材料的最小路径。
 * 红线：纯函数、确定性、零 io/fetch；realLLM 恒为 false；绝不伪造真实人工标注。
 */
import { hash128 } from '../src/hash.js';
import { assertPacketIntegrity } from '../src/annotation.js';
import { verifyPlan } from './annotationPlan.js';
import { packetsDigestOf } from './handoffBundle.js';
import { verifyDispatchPlan, auditBlindness } from './blindDispatch.js';
import { importAnnotations } from './annotationImport.js';
import { verifyCalibrationReport } from './calibration.js';
import { verifyHandoffBundle } from './handoffBundle.js';
import { EVAL_SEAL_VERSION, digestOf as sealDigestOf, verifyEvalSeal } from './evalSeal.js';

export const EVAL_REPLAY_VERSION = 'nova-eval-replay-1.0.0';

const STAGES = [
  'M8-plan', 'M8-packets', 'M10-dispatch', 'M10-blind',
  'M9-import', 'M5-calibration', 'M6-trend-gate', 'M11-bundle', 'M12-seal'
];

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(EVAL_REPLAY_VERSION + '|' + stable(obj));
}

/* 分阶段重放评测证据链，返回步骤轨迹、阻断项与最小解锁待办 */
export function replayEvalChain({
  plan = null, packets = null, dispatch = null, sheets = null, records = [],
  calibration = null, trendGate = null, bundle = null, seal = null, realLLM = false
} = {}) {
  if (realLLM !== false) throw new Error('FAKE_REAL_LLM_FORBIDDEN');
  const steps = [], blockers = [], warnings = [], pendingActions = [];
  const byChain = new Map();
  const present = new Set();
  const has = key => present.has(key);
  const add = (chain, status, digest, reason = '') => {
    const step = { chain, status, digest: digest || null, reason };
    steps.push(step);
    byChain.set(chain, step);
    if (status === 'PASS') present.add(chain);
    return step;
  };
  const requireBefore = (chain, ...deps) => {
    for (const d of deps) if (!has(d)) blockers.push('ORDER_VIOLATION:' + chain + '<-' + d);
  };
  const sealEvidence = seal && typeof seal === 'object' && Array.isArray(seal.evidence)
    ? new Map(seal.evidence.map(e => [e.chain, e])) : null;

  // M8-plan
  if (plan) {
    const v = verifyPlan(plan);
    if (!v.ok) add('M8-plan', 'FAIL', null, v.reason);
    else add('M8-plan', 'PASS', plan.planDigest);
  } else add('M8-plan', 'MISSING', null, '缺少抽样计划');

  // M8-packets
  if (packets) {
    if (!plan) add('M8-packets', 'FAIL', null, '缺少抽样计划，无法校验盲测包');
    else {
      try {
        for (const p of packets) assertPacketIntegrity(p);
        add('M8-packets', 'PASS', packetsDigestOf(plan, packets));
      } catch (e) { add('M8-packets', 'FAIL', null, String(e.message)); }
    }
  } else add('M8-packets', 'MISSING', null, '缺少盲测包');

  // M10-dispatch
  if (dispatch) {
    requireBefore('M10-dispatch', 'M8-plan', 'M8-packets');
    const v = verifyDispatchPlan(dispatch);
    if (!v.ok) add('M10-dispatch', 'FAIL', null, v.reason);
    else if (plan && dispatch.planDigest !== plan.planDigest) add('M10-dispatch', 'FAIL', null, 'PLAN_DIGEST_MISMATCH');
    else add('M10-dispatch', 'PASS', dispatch.dispatchDigest);
  } else add('M10-dispatch', 'MISSING', null, '缺少双人分发单');

  // M10-blind
  if (sheets) {
    if (!has('M10-dispatch')) add('M10-blind', 'FAIL', null, '缺少分发单，无法审计盲态');
    else {
      const blind = auditBlindness(dispatch, sheets);
      add('M10-blind', blind.status === 'PASS' ? 'PASS' : 'FAIL', blind.auditDigest || null, blind.reasons.join(','));
    }
  } else add('M10-blind', 'MISSING', null, '缺少双人盲态回收表');

  // M9-import
  const hasRecords = Array.isArray(records) && records.length > 0;
  if (hasRecords) {
    requireBefore('M9-import', 'M8-plan', 'M8-packets');
    const imp = importAnnotations(records, { plan, packets });
    if (imp.status !== 'IMPORTED') add('M9-import', 'FAIL', null, imp.reasons.join(','));
    else add('M9-import', 'PASS', imp.importDigest, 'tip=' + imp.tip);
  } else add('M9-import', 'MISSING', null, '未录入真实人工标注');

  // M5-calibration
  if (calibration) {
    requireBefore('M5-calibration', 'M9-import');
    if (!verifyCalibrationReport(calibration)) add('M5-calibration', 'FAIL', null, 'FAIL_CALIBRATION_TAMPER');
    else if (calibration.realLLM !== false) add('M5-calibration', 'FAIL', null, 'FAKE_REAL_LLM_FORBIDDEN');
    else add('M5-calibration', 'PASS', calibration.digest, 'status=' + calibration.stats.status);
  } else add('M5-calibration', 'MISSING', null, '缺少真实标注校准报告');

  // M6-trend-gate
  if (trendGate) {
    requireBefore('M6-trend-gate', 'M8-plan');
    if (has('M5-calibration') && trendGate.calibrationDigest !== calibration.digest)
      add('M6-trend-gate', 'FAIL', null, 'CALIBRATION_DIGEST_MISMATCH');
    else if (!has('M5-calibration') && trendGate.calibrationStatus !== 'UNCALIBRATED')
      add('M6-trend-gate', 'FAIL', null, 'UNCALIBRATED_GATE_CLAIM');
    else add('M6-trend-gate', 'PASS', sealDigestOf({ status: trendGate.status, calibrationStatus: trendGate.calibrationStatus, trendSuspended: trendGate.trendSuspended }),
      'trendSuspended=' + trendGate.trendSuspended);
  } else add('M6-trend-gate', 'MISSING', null, '缺少趋势闸门判定');

  // M11-bundle
  if (bundle) {
    requireBefore('M11-bundle', 'M10-dispatch', 'M10-blind');
    const v = verifyHandoffBundle(bundle);
    if (!v.ok) add('M11-bundle', 'FAIL', null, v.reason);
    else add('M11-bundle', 'PASS', bundle.bundleDigest, 'status=' + bundle.status);
  } else add('M11-bundle', 'MISSING', null, '缺少交接包');

  // 与封条逐阶段比对
  if (sealEvidence) {
    for (const s of steps) {
      const ref = sealEvidence.get(s.chain);
      if (!ref) continue;
      if (s.status === 'PASS' && s.digest !== ref.digest)
        blockers.push('SEAL_REPLAY_MISMATCH:' + s.chain);
      else if (s.status === 'FAIL')
        warnings.push('SEAL_STEP_FAILED:' + s.chain);
    }
  }

  // M12-seal
  if (seal) {
    const v = verifyEvalSeal(seal, { plan, packets, dispatch, sheets, records, calibration, trendGate, bundle });
    if (!v.ok) add('M12-seal', 'FAIL', seal.sealDigest || null, v.reason);
    else add('M12-seal', 'PASS', seal.sealDigest, 'attestation=' + seal.attestation);
  } else add('M12-seal', 'MISSING', null, '缺少评测证据封条');

  for (const s of steps) {
    if (s.status === 'FAIL') blockers.push('FAIL_STAGE:' + s.chain + ':' + s.reason);
    if (s.status === 'MISSING' && s.chain !== 'M12-seal') warnings.push('MISSING_STAGE:' + s.chain);
  }

  // 最小解锁待办：按真实缺口顺序给出，绝不伪造材料或代签
  const todo = [
    ['M8-plan', '生成 M8 分层标注抽样计划'],
    ['M8-packets', '生成 M8 盲测包并校验完整性'],
    ['M10-dispatch', '生成 M10 双人独立分发单'],
    ['M10-blind', '回收双人盲态表并通过盲态审计'],
    ['M9-import', '录入真实双人人工标注并形成 M9 标注链'],
    ['M5-calibration', '基于真实标注计算 M5 校准报告'],
    ['M6-trend-gate', '用校准报告更新 M6 趋势闸门'],
    ['M11-bundle', '生成 M11 双端评测交接包'],
    ['M12-seal', '重新生成 M12 评测证据封条']
  ];
  for (const [chain, action] of todo) {
    const s = byChain.get(chain);
    if (s && s.status !== 'PASS') pendingActions.push({ chain, action, status: s.status });
  }

  const status = blockers.length ? 'BLOCK'
    : !hasRecords ? 'AWAITING_ANNOTATION'
      : !has('M5-calibration') ? 'AWAITING_CALIBRATION'
        : (calibration.stats.status !== 'TREND_ONLY' || (trendGate && trendGate.trendSuspended)) ? 'SUSPEND_TREND_ALERT'
          : seal && seal.attestation === 'ATTESTED' && has('M12-seal') ? 'PASS' : 'INCOMPLETE';

  const body = {
    version: EVAL_REPLAY_VERSION, sealVersion: EVAL_SEAL_VERSION, status,
    realLLM: false, realHumanData: hasRecords,
    stageCount: STAGES.length, stepCount: steps.length,
    steps, blockers, warnings, pendingActions,
    sealDigest: seal ? seal.sealDigest || null : null,
    sealAttestation: seal ? seal.attestation || null : null,
    byStatus: steps.reduce((acc, s) => { acc[s.status] = (acc[s.status] || 0) + 1; return acc; }, {})
  };
  return { ...body, replayDigest: digestOf(body) };
}

export function verifyEvalReplayReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { replayDigest, ...body } = report;
  if (digestOf(body) !== replayDigest) return { ok: false, reason: 'FAIL_REPLAY_TAMPER' };
  if (body.version !== EVAL_REPLAY_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.realLLM !== false) return { ok: false, reason: 'FAKE_REAL_LLM_FORBIDDEN' };
  if (body.stepCount !== body.stageCount || body.steps.length !== body.stageCount)
    return { ok: false, reason: 'STEP_COUNT_MISMATCH' };
  const legal = ['PASS', 'AWAITING_ANNOTATION', 'AWAITING_CALIBRATION', 'SUSPEND_TREND_ALERT', 'INCOMPLETE', 'BLOCK'];
  if (!legal.includes(body.status)) return { ok: false, reason: 'UNKNOWN_STATUS' };
  return { ok: true, reason: null };
}

export function renderEvalReplayMarkdown(report) {
  const v = verifyEvalReplayReport(report);
  if (!v.ok) throw new Error('评测回放报告校验失败: ' + v.reason);
  const lines = [
    '# NOVA M14 · 评测证据链回放报告',
    '',
    `- 结论：**${report.status}**（真实人工标注：${report.realHumanData ? '已录入' : '未录入'}；真实 LLM：否）`,
    `- 回放报告指纹：\`${report.replayDigest}\``,
    '',
    '## 阶段轨迹',
    '',
    '| 阶段 | 状态 | 摘要 | 说明 |',
    '|---|---|---|---|'
  ];
  for (const s of report.steps) lines.push(`| ${s.chain} | ${s.status} | ${s.digest || '-'} | ${s.reason || '-'} |`);
  lines.push('', '## 最小解锁待办', '');
  if (!report.pendingActions.length) lines.push('- 全链完整，无待办。');
  else for (const a of report.pendingActions) lines.push(`- [${a.chain}] ${a.action}（${a.status}）`);
  if (report.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const x of report.blockers) lines.push('- ' + x);
  }
  return lines.join('\n') + '\n';
}
