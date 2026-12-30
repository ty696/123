/* NOVA M16 · 对外评测结论发布门禁与诚实披露
 * 把 M12 评测证据封条、M15 真实 LLM Judge 准入、M14 证据链重放与 M13 漂移检测绑定成
 * 一份可离线复验的对外发布结论；依据「真实人工标注」与「真实模型评分」两项证据分级披露，
 * 严禁把离线代理分数或未校准结果包装成真实 LLM / 已校准结论。
 * 红线：纯函数、确定性、零 io/fetch；绝不读取或输出凭据。
 */
import { hash128 } from '../src/hash.js';
import { JUDGE_MODES } from '../src/judge.js';
import { verifyEvalSeal } from './evalSeal.js';
import { verifyJudgeAdmissionReport } from './judgeAdmission.js';
import { verifyEvalReplayReport } from './evalReplay.js';
import { verifyEvalDriftReport } from './evalDrift.js';

export const REPORT_PUBLISH_VERSION = 'nova-report-publish-1.0.0';

const SECRET_RE = /(Bearer\s+[A-Za-z0-9._-]+|"apiKey"\s*:|"authorization"\s*:|"accessToken"\s*:)/i;

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(REPORT_PUBLISH_VERSION + '|' + stable(obj));
}

function hasSecret(obj) {
  return SECRET_RE.test(JSON.stringify(obj || {}));
}

/* 组装对外评测发布结论 */
export function createPublishedEvalReport({
  seal = null, admission = null, replay = null, drift = null,
  title = 'NOVA 连续性评测结论', note = ''
} = {}) {
  const blockers = [], warnings = [];
  if (!seal || !verifyEvalSeal(seal).ok) throw new Error('M12 评测证据封条缺失或校验失败，拒绝发布');
  if (!admission || !verifyJudgeAdmissionReport(admission).ok) throw new Error('M15 Judge 准入报告缺失或校验失败，拒绝发布');
  if (hasSecret(seal) || hasSecret(admission)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含凭据的发布报告');

  if (seal.realLLM === true) blockers.push('FAKE_SEAL_REAL_LLM');
  if (seal.attestation === 'ATTESTED' && !seal.realHumanData) blockers.push('FAKE_HUMAN_ATTESTATION');
  if (admission.status === 'BLOCK') blockers.push('ADMISSION_BLOCK:' + admission.blockers.join(','));
  if (admission.status === 'DEGRADED') warnings.push('JUDGE_DEGRADED:' + admission.warnings.join(','));

  const realLLM = admission.status === 'PASS' && admission.counts.realLLM > 0;
  if (realLLM) {
    if (seal.judgeMode !== JUDGE_MODES.PINNED_LLM)
      blockers.push('SEAL_JUDGE_MODE_MISMATCH:' + seal.judgeMode);
    if (!admission.provider || admission.provider.configured !== true)
      blockers.push('REAL_LLM_WITHOUT_PROVIDER');
    if (admission.provider && admission.provider.mode !== JUDGE_MODES.PINNED_LLM)
      blockers.push('PROVIDER_MODE_MISMATCH:' + admission.provider.mode);
    if (admission.provider && !admission.provider.modelId)
      blockers.push('REAL_LLM_MODEL_UNPINNED');
  }
  if (!realLLM && admission.counts.realLLM > 0) blockers.push('REAL_LLM_UNDERCLAIM');

  if (replay) {
    const v = verifyEvalReplayReport(replay);
    if (!v.ok) blockers.push('REPLAY_INVALID:' + v.reason);
    else {
      if (replay.status === 'BLOCK') blockers.push('REPLAY_BLOCK');
      if (replay.sealDigest !== seal.sealDigest && replay.status === 'PASS')
        warnings.push('REPLAY_SEAL_DIGEST_UNBOUND');
    }
  }
  if (drift) {
    const v = verifyEvalDriftReport(drift);
    if (!v.ok) blockers.push('DRIFT_INVALID:' + v.reason);
    else {
      if (drift.status === 'DRIFT_BLOCK') blockers.push('DRIFT_BLOCK');
      if (drift.status === 'STALE') warnings.push('DRIFT_STALE:' + drift.drifts.join(','));
    }
  }

  const calibrated = seal.attestation === 'ATTESTED';
  const status = blockers.length ? 'BLOCK'
    : calibrated && realLLM ? 'CALIBRATED_REAL_LLM'
      : calibrated ? 'CALIBRATED_PROXY'
        : 'PROXY_ONLY_DISCLOSED';

  const prohibitedClaims = [];
  if (!realLLM) prohibitedClaims.push('不得声称本结论由真实 LLM 裁判给出');
  if (!calibrated) prohibitedClaims.push('不得声称已完成真实人工标注校准或趋势告警已激活');
  if (!seal.realHumanData) prohibitedClaims.push('不得声称存在真实人工标注数据');
  if (admission.status === 'DEGRADED') prohibitedClaims.push('不得将降级代理评分表述为稳定模型能力');

  const disclosure = {
    judgeMode: seal.judgeMode,
    realLLM,
    realHumanData: seal.realHumanData,
    calibrationStatus: calibrated ? 'ATTESTED' : seal.attestation,
    providerConfigured: Boolean(admission.provider && admission.provider.configured),
    modelId: admission.provider && admission.provider.modelId ? admission.provider.modelId : null,
    recordCount: seal.recordCount,
    scoreProvenance: realLLM ? 'pinned-llm' : 'offline-proxy-v1'
  };

  const body = {
    version: REPORT_PUBLISH_VERSION, status, title: String(title || '').slice(0, 120),
    sealDigest: seal.sealDigest, sealStatus: seal.status, sealAttestation: seal.attestation,
    admissionDigest: admission.admissionDigest, admissionStatus: admission.status,
    replayDigest: replay ? replay.replayDigest : null,
    driftDigest: drift ? drift.driftDigest : null,
    disclosure, prohibitedClaims,
    note: String(note || '').slice(0, 200),
    blockers, warnings
  };
  return { ...body, publishDigest: digestOf(body) };
}

/* 离线复验：自身摘要 + 伪造宣称拦截 + 可选全量重放 */
export function verifyPublishedEvalReport(report, {
  seal = null, admission = null, replay = null, drift = null
} = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { publishDigest, ...body } = report;
  if (digestOf(body) !== publishDigest) return { ok: false, reason: 'FAIL_PUBLISH_TAMPER' };
  if (body.version !== REPORT_PUBLISH_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (hasSecret(body)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  if (body.status === 'BLOCK' || body.blockers.length)
    return { ok: false, reason: 'PUBLISH_BLOCKED' };
  if (body.disclosure.realLLM === true && body.status !== 'CALIBRATED_REAL_LLM')
    return { ok: false, reason: 'FAKE_REAL_LLM_CLAIM' };
  if (body.disclosure.calibrationStatus === 'ATTESTED' && body.disclosure.realHumanData !== true)
    return { ok: false, reason: 'FAKE_HUMAN_ATTESTATION' };

  let replayed = 0;
  const match = (label, got, want) => {
    replayed++;
    if (got !== want) return { ok: false, reason: 'REPLAY_MISMATCH:' + label };
    return { ok: true };
  };
  if (seal) {
    const v = verifyEvalSeal(seal);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M12:' + v.reason };
    const m = match('M12-seal', body.sealDigest, seal.sealDigest);
    if (!m.ok) return m;
    if (body.sealAttestation !== seal.attestation) return { ok: false, reason: 'REPLAY_MISMATCH:M12-attestation' };
  }
  if (admission) {
    const v = verifyJudgeAdmissionReport(admission);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M15:' + v.reason };
    const m = match('M15-admission', body.admissionDigest, admission.admissionDigest);
    if (!m.ok) return m;
  }
  if (replay) {
    const v = verifyEvalReplayReport(replay);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M14:' + v.reason };
    const m = match('M14-replay', body.replayDigest, replay.replayDigest);
    if (!m.ok) return m;
  }
  if (drift) {
    const v = verifyEvalDriftReport(drift);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M13:' + v.reason };
    const m = match('M13-drift', body.driftDigest, drift.driftDigest);
    if (!m.ok) return m;
  }
  return { ok: true, reason: null, replay: replayed ? 'FULL' : 'SELF_ONLY', replayed };
}

export function renderPublicEvalMarkdown(report) {
  const v = verifyPublishedEvalReport(report);
  if (!v.ok) throw new Error('对外评测发布报告校验失败: ' + v.reason);
  const d = report.disclosure;
  const lines = [
    '# ' + (report.title || 'NOVA 评测结论'),
    '',
    '- 发布等级：**' + report.status + '** ｜ 发布摘要：`' + report.publishDigest + '`',
    '- 裁判来源：`' + d.judgeMode + '` ｜ 真实 LLM：**' + (d.realLLM ? '是（' + d.modelId + '）' : '否') + '**',
    '- 真实人工数据：**' + (d.realHumanData ? '是（' + d.recordCount + ' 条）' : '否（未录入）') + '**',
    '- 校准状态：**' + d.calibrationStatus + '** ｜ 分数来源：`' + d.scoreProvenance + '`',
    '- M12 封条：`' + report.sealDigest + '` ｜ M15 准入：`' + report.admissionDigest + '`',
    '',
    '## 对外披露边界',
    ''
  ];
  for (const c of report.prohibitedClaims) lines.push('- ' + c);
  if (report.warnings.length) {
    lines.push('', '## 告警', '');
    for (const w of report.warnings) lines.push('- ' + w);
  }
  if (report.note) lines.push('', '备注：' + report.note);
  return lines.join('\n') + '\n';
}
