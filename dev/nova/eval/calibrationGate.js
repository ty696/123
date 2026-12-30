/* NOVA M6 · 把 M5 人工标注校准接入 M2 评测与报告链路
 * 纪律：B 轨代理评分永不进入 P0/P1 硬门槛；未校准或偏差超限时挂起 P2 趋势告警，避免误报。
 */
import { proxyScore, JUDGE_DISCLOSURE } from '../src/judge.js';
import { buildCalibrationReport, verifyCalibrationReport } from './calibration.js';
import { computeGate } from './report.js';
import { publicContinuityReport } from '../src/release.js';
import { hash128 } from '../src/hash.js';
import { canonicalStringify } from '../src/card.js';

export const CALIBRATION_GATE_VERSION = 'nova-calibration-gate-1.0.0';

/* 从 suite 逐用例确定性派生 B 轨代理分，供真实人工标注对拍 */
export function suiteProxyScores(suite, { threshold = 0.5 } = {}) {
  if (!suite || !Array.isArray(suite.caseResults)) throw new Error('缺少 suite.caseResults');
  const scores = {};
  for (const cr of suite.caseResults) {
    const p = proxyScore({
      caseId: cr.caseId, judgeMode: suite.judgeMode, configHash: suite.configHash, threshold
    });
    scores[cr.caseId] = p.score;
  }
  return scores;
}

export function buildSuiteCalibration(suite, consensus, { threshold = 0.5 } = {}) {
  return buildCalibrationReport({
    consensus, scores: suiteProxyScores(suite), threshold,
    source: suite.judgeMode || 'offline-proxy-v1'
  });
}

export function attachCalibrationToSuite(suite, calibration) {
  return { ...suite, calibration };
}

/* 校准门禁：P0/P1 与校准无关；未校准或 SUSPEND_TREND_ALERT 时挂起 P2 趋势告警 */
export function evaluateTrendGate(suite, calibration = null, baseline = null) {
  const base = computeGate(suite, baseline);
  const status = calibration ? (verifyCalibrationReport(calibration) ? calibration.stats.status : 'INVALID') : 'UNCALIBRATED';
  const trendSuspended = status !== 'TREND_ONLY';
  const p2 = trendSuspended ? [] : base.p2;
  return {
    status: (base.p0.length || base.p1.length) ? 'BLOCK' : p2.length ? 'WARN' : 'PASS',
    p0: base.p0, p1: base.p1, p2,
    p2Raw: base.p2,
    blockers: base.blockers,
    decayInfo: base.decayInfo,
    calibrationStatus: status,
    trendSuspended,
    calibrationDigest: calibration ? calibration.digest : null,
    disclosure: JUDGE_DISCLOSURE.statement
  };
}

export function renderCalibrationSection(calibration, gate = null) {
  const L = ['## 7. 人工标注校准与 B 轨门禁'];
  if (!calibration) {
    L.push('', '- 校准状态：**UNCALIBRATED**（尚未录入双人共识人工标注）',
      '- P0/P1 硬门槛不变；P2 趋势告警已挂起，避免未校准代理误报。',
      `- ${JUDGE_DISCLOSURE.statement}`);
    return L.join('\n');
  }
  if (!verifyCalibrationReport(calibration)) throw new Error('校准报告校验失败，拒绝渲染');
  const s = calibration.stats;
  L.push('', `- 校准来源：\`${calibration.judgeMode}\` ｜ 共识样本 ${calibration.consensusCases} ｜ 分歧排除 ${calibration.excludedDisputed}`);
  L.push(`- 矩阵 TP=${s.matrix.tp} FP=${s.matrix.fp} FN=${s.matrix.fn} TN=${s.matrix.tn} ｜ 一致率 ${s.agreement} ｜ κ=${s.kappa} ｜ ρ=${s.rho ?? '—'} ｜ 方向一致 ${s.directionOk}`);
  L.push(`- 校准状态：**${s.status}** ｜ P2 趋势告警：${gate && gate.trendSuspended ? '已挂起' : '启用'} ｜ 报告指纹 \`${calibration.digest}\``);
  L.push(`- ${calibration.disclosure}`);
  return L.join('\n');
}

/* 公开连续性报告附加校准摘要并重算校验和 */
export function publicCalibrationReport({ baseline, report, calibration = null, rating, calibrationGate = null }) {
  const base = publicContinuityReport({ baseline, report, rating });
  const body = {
    ...base,
    calibration: calibration ? {
      status: calibration.stats.status,
      source: calibration.judgeMode,
      consensusCases: calibration.consensusCases,
      kappa: calibration.stats.kappa,
      rho: calibration.stats.rho,
      digest: calibration.digest,
      trendSuspended: calibrationGate ? calibrationGate.trendSuspended : calibration.stats.status !== 'TREND_ONLY'
    } : { status: 'UNCALIBRATED', trendSuspended: true },
    realLLM: false
  };
  delete body.checksum;
  const checksum = hash128(canonicalStringify(body));
  return { ...body, checksum, public: true, calibrationGateVersion: CALIBRATION_GATE_VERSION };
}
