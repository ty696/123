/* NOVA M13 · 评测证据链漂移检测与待办编排
 * 在 M12 评测封条基础上持续比较「抽样 / 盲测 / 分发 / 标注链 / 校准 / 趋势闸门 / 交接包」的实时摘要，
 * 检出封条过期、链前进、校准挂起与闸门阻断，并输出按真实状态编排的待办建议。
 * 红线：纯函数、确定性、零 io/fetch；绝不伪造人工标注，绝不冒充真实 LLM Judge。
 */
import { hash128 } from '../src/hash.js';
import { assertPacketIntegrity } from '../src/annotation.js';
import { verifyPlan } from './annotationPlan.js';
import { verifyDispatchPlan, auditBlindness } from './blindDispatch.js';
import { importAnnotations } from './annotationImport.js';
import { verifyCalibrationReport } from './calibration.js';
import { verifyHandoffBundle, packetsDigestOf } from './handoffBundle.js';
import { digestOf as sealDigestOf, verifyEvalSeal } from './evalSeal.js';

export const EVAL_DRIFT_VERSION = 'nova-eval-drift-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(EVAL_DRIFT_VERSION + '|' + stable(obj));
}

function gateDigest(gate) {
  return sealDigestOf({ status: gate.status, calibrationStatus: gate.calibrationStatus, trendSuspended: gate.trendSuspended });
}

/* 漂移诊断：逐阶段复核摘要与语义状态，按真实缺失输出待办；不生成伪标注 */
export function detectEvalDrift({
  seal = null, plan = null, packets = null, dispatch = null, sheets = null,
  records = null, calibration = null, trendGate = null, bundle = null
} = {}) {
  const checks = [], drifts = [], blockers = [], todos = [], actions = [];
  const record = (chain, status, detail = '') => checks.push({ chain, status, detail });
  const compare = (chain, expected, actual) => {
    if (seal && expected !== undefined && expected !== actual) {
      drifts.push('STALE_SEAL');
      record(chain, 'STALE', '实时摘要与封条记录不一致');
      return false;
    }
    record(chain, 'PASS', actual || '');
    return true;
  };

  if (seal) {
    const v = verifyEvalSeal(seal);
    if (!v.ok) {
      blockers.push('M12:SEAL_INVALID:' + v.reason);
      record('M12-seal', 'FAIL', v.reason);
    } else {
      record('M12-seal', 'PASS', 'attestation=' + seal.attestation + ' status=' + seal.status);
    }
  } else {
    record('M12-seal', 'SKIPPED', '未提供封条');
  }

  if (plan) {
    const p = verifyPlan(plan);
    if (!p.ok) { blockers.push('M8:PLAN_TAMPER'); record('M8-plan', 'FAIL', p.reason); }
    else compare('M8-plan', seal && seal.planDigest, plan.planDigest);
  }
  if (packets && plan) {
    try {
      for (const pkt of packets) assertPacketIntegrity(pkt);
      compare('M8-packets', seal && seal.packetsDigest, packetsDigestOf(plan, packets));
    } catch (e) {
      blockers.push('M8:PACKET_INTEGRITY');
      record('M8-packets', 'FAIL', String(e.message || e));
    }
  }
  if (dispatch) {
    const d = verifyDispatchPlan(dispatch);
    if (!d.ok) { blockers.push('M10:DISPATCH_TAMPER'); record('M10-dispatch', 'FAIL', d.reason); }
    else compare('M10-dispatch', seal && seal.dispatchDigest, dispatch.dispatchDigest);
  }
  if (sheets && dispatch) {
    const blind = auditBlindness(dispatch, sheets);
    if (blind.status !== 'PASS') {
      blockers.push('M10:BLIND_LEAK');
      record('M10-blind', 'FAIL', blind.reasons.join(','));
    } else compare('M10-blind', seal && seal.blindDigest, blind.auditDigest);
  }
  if (records && plan && packets) {
    const imp = importAnnotations(records, { plan, packets });
    if (imp.status !== 'IMPORTED') {
      blockers.push('M9:CHAIN_INVALID');
      record('M9-import', 'FAIL', imp.reasons.join(','));
    } else {
      compare('M9-import', seal && seal.importDigest, imp.importDigest);
      if (seal && seal.chainTip && imp.tip !== seal.chainTip) {
        drifts.push('CHAIN_AHEAD');
        record('M9-chainTip', 'STALE', '实时标注链末端已越过封条记录');
      }
    }
  }
  if (calibration) {
    if (!verifyCalibrationReport(calibration)) {
      blockers.push('M5:CALIBRATION_TAMPER');
      record('M5-calibration', 'FAIL', '报告校验位不匹配');
    } else {
      compare('M5-calibration', seal && seal.calibrationDigest, calibration.digest);
      if (calibration.stats.status !== 'TREND_ONLY') {
        drifts.push('CALIBRATION_SUSPENDED');
        record('M5-status', 'STALE', '校准状态 ' + calibration.stats.status);
      }
    }
  }
  if (trendGate) {
    if (trendGate.status === 'BLOCK') {
      blockers.push('M6:GATE_BLOCK');
      record('M6-trend-gate', 'FAIL', '硬门槛阻断');
    } else {
      compare('M6-trend-gate', seal && seal.evidence.find(e => e.chain === 'M6-trend-gate')?.digest, gateDigest(trendGate));
      if (trendGate.trendSuspended) drifts.push('TREND_SUSPENDED');
    }
  }
  if (bundle) {
    const v = verifyHandoffBundle(bundle);
    if (!v.ok) { blockers.push('M11:BUNDLE_INVALID'); record('M11-bundle', 'FAIL', v.reason); }
    else compare('M11-bundle', seal && seal.bundleDigest, bundle.bundleDigest);
  }
  const readyToAttest = Boolean(records && records.length) && calibration &&
    verifyCalibrationReport(calibration) && calibration.stats.status === 'TREND_ONLY' &&
    trendGate && trendGate.status !== 'BLOCK';
  if (seal && readyToAttest && seal.attestation !== 'ATTESTED' && !drifts.includes('STALE_SEAL')) {
    drifts.push('ATTESTATION_STALE');
    record('M12-attestation', 'STALE', '校准与闸门已就绪但封条未签发 ATTESTED');
  }

  const hasRecords = Boolean(records && records.length) || Boolean(seal && seal.realHumanData);
  if (!hasRecords) {
    todos.push({ stage: 'M9', action: 'COLLECT_HUMAN_LABELS', hint: '录入双人独立盲测标注并组装真实标注链（当前无真实人工数据，禁止伪造）' });
  } else if (!calibration && !(seal && seal.calibrationDigest)) {
    todos.push({ stage: 'M5', action: 'BUILD_CALIBRATION', hint: '基于共识标注生成 M5 校准报告并与 B 轨评分对拍' });
  }
  if (drifts.includes('CALIBRATION_SUSPENDED')) {
    todos.push({ stage: 'M5', action: 'IMPROVE_CALIBRATION', hint: '提升标注一致性或代理评分区分度，使 κ ≥ 0.6 且一致率 ≥ 0.8 后启用趋势告警' });
  }
  if (!seal || drifts.includes('STALE_SEAL') || drifts.includes('CHAIN_AHEAD') || drifts.includes('ATTESTATION_STALE')) {
    todos.push({ stage: 'M12', action: 'RESEAL', hint: '以当前阶段产物重新生成 M12 评测证据封条并离线复验' });
  }
  for (const t of todos) actions.push(t.stage + ': ' + t.hint);
  for (const d of drifts) if (!actions.some(a => a.includes(d)))
    actions.push('DRIFT:' + d + ' → 复核阶段产物后重新封存');

  const status = blockers.length ? 'DRIFT_BLOCK'
    : drifts.length ? 'STALE'
      : !hasRecords ? 'AWAITING_ANNOTATION'
        : todos.length ? 'AWAITING' : 'IN_SYNC';
  const body = {
    version: EVAL_DRIFT_VERSION, status, drifts, blockers, checks, todos, actions,
    counts: { checks: checks.length, drifts: drifts.length, blockers: blockers.length, todos: todos.length },
    realHumanData: hasRecords, realLLM: false,
    sealDigest: seal ? seal.sealDigest : null,
    chainTip: records && records.length ? records[records.length - 1].hash : (seal ? seal.chainTip : null)
  };
  return { ...body, driftDigest: digestOf(body) };
}

export function verifyEvalDriftReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { driftDigest, ...body } = report;
  return digestOf(body) === driftDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_DRIFT_TAMPER' };
}

export function renderEvalDriftMarkdown(report) {
  const v = verifyEvalDriftReport(report);
  if (!v.ok) throw new Error('评测漂移诊断报告校验位不匹配');
  const lines = [
    '# NOVA M13 · 评测证据链漂移检测与待办编排',
    '',
    '- 结论：**' + report.status + '** ｜ 报告摘要：`' + report.driftDigest + '`',
    '- 真实人工数据：**' + (report.realHumanData ? '是' : '否（未录入）') + '** ｜ 真实 LLM：**否**',
    '- 检查 ' + report.counts.checks + ' 项，漂移 ' + report.counts.drifts + ' 项，阻断 ' +
      report.counts.blockers + ' 项，待办 ' + report.counts.todos + ' 项',
    '',
    '| 阶段 | 状态 | 说明 |',
    '|---|---|---|'
  ];
  for (const c of report.checks) lines.push(`| ${c.chain} | ${c.status} | ${c.detail || '-'} |`);
  lines.push('', '## 待办与建议动作');
  if (!report.actions.length) lines.push('- 无（评测证据链同步且已校准）');
  for (const a of report.actions) lines.push('- ' + a);
  lines.push('', '## 阻断项');
  if (!report.blockers.length) lines.push('- 无');
  for (const b of report.blockers) lines.push('- ' + b);
  return lines.join('\n') + '\n';
}
