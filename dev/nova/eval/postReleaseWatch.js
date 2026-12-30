/* NOVA M17 · 对外评测披露一致性持续巡检
 * 在 M16 对外评测结论基础上，把后续每一轮 /api/judge/status 只读探测、M15 准入报告与
 * M13 漂移报告对照已发布披露等级逐项复验，拦截「线上已具备真实模型但未重新准入却仍沿用旧披露」
 * 「发布后模型或裁判模式漂移」「证据链失效仍对外宣称已校准」。
 * 红线：纯函数、确定性、零 io/fetch、绝不读取或输出凭据；只做一致性巡检，不自动升级披露等级。
 */
import { hash128 } from '../src/hash.js';
import { JUDGE_MODES } from '../src/judge.js';
import { verifyPublishedEvalReport } from './reportPublish.js';
import { verifyJudgeAdmissionReport } from './judgeAdmission.js';
import { verifyEvalDriftReport } from './evalDrift.js';

export const WATCH_VERSION = 'nova-post-release-watch-1.0.0';

const SECRET_RE = /(Bearer\s+[A-Za-z0-9._-]+|"apiKey"\s*:|"authorization"\s*:|"accessToken"\s*:|NOVA_LLM_API_KEY\s*=\s*\S+)/i;
const LEGAL_STATUS = ['CALIBRATED_REAL_LLM', 'CALIBRATED_PROXY', 'PROXY_ONLY_DISCLOSED'];

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(WATCH_VERSION + '|' + stable(obj));
}

function hasSecret(obj) {
  return SECRET_RE.test(JSON.stringify(obj || {}));
}

function statusView(s) {
  if (!s || typeof s !== 'object') return null;
  const p = s.provider || null;
  return {
    ok: s.ok === true,
    mode: s.mode == null ? null : String(s.mode),
    judgeVersion: s.judgeVersion == null ? null : String(s.judgeVersion),
    realLLMConfigured: s.realLLMConfigured === true,
    provider: p ? {
      configured: p.configured === true,
      mode: p.mode == null ? null : String(p.mode),
      modelId: p.modelId == null ? null : String(p.modelId),
      endpointHost: p.endpointHost == null ? null : String(p.endpointHost)
    } : null
  };
}

/* 组装一次对外披露一致性巡检报告；publishedReport 缺失或阻断直接拒绝 */
export function createPostReleaseWatch({
  publishedReport = null, liveJudgeStatus = null, admission = null, drift = null,
  observedAt = null, note = ''
} = {}) {
  const inputs = { publishedReport, liveJudgeStatus, admission, drift, note };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含凭据的披露巡检报告');
  if (!publishedReport || !verifyPublishedEvalReport(publishedReport).ok)
    throw new Error('M16 对外评测发布结论缺失或校验失败，拒绝披露巡检');
  if (!LEGAL_STATUS.includes(publishedReport.status))
    throw new Error('未知披露等级，拒绝披露巡检');

  const d = publishedReport.disclosure;
  const checks = [], blockers = [], warnings = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };

  add('N01', 'M16 对外发布结论与签发链复验', true,
    `publishDigest=${publishedReport.publishDigest} status=${publishedReport.status}`);

  const realLlmDeclared = d.realLLM === true;
  const calibrated = d.calibrationStatus === 'ATTESTED';
  const claims = Array.isArray(publishedReport.prohibitedClaims) ? publishedReport.prohibitedClaims : [];
  const claimsOk = realLlmDeclared || claims.some(c => String(c).includes('真实 LLM'));
  const selfConsistent = realLlmDeclared === (publishedReport.status === 'CALIBRATED_REAL_LLM') &&
    (!calibrated || d.realHumanData === true) &&
    d.scoreProvenance === (realLlmDeclared ? 'pinned-llm' : 'offline-proxy-v1') && claimsOk;
  add('N02', '披露等级、评分来源与禁止宣称自洽', selfConsistent,
    `status=${publishedReport.status} judgeMode=${d.judgeMode} provenance=${d.scoreProvenance}`);
  if (!selfConsistent) block('DISCLOSURE_INCONSISTENT');

  if (admission !== null) {
    const v = verifyJudgeAdmissionReport(admission);
    const bound = v.ok && admission.admissionDigest === publishedReport.admissionDigest;
    add('N03', 'M15 准入报告与已发布结论绑定', bound,
      `admissionDigest=${admission && admission.admissionDigest} status=${admission && admission.status}`);
    if (!v.ok) block('ADMISSION_INVALID:' + v.reason);
    else if (!bound) block('ADMISSION_DIGEST_DRIFT');
    else if (admission.status === 'BLOCK') block('ADMISSION_BLOCK');
    else if (admission.status === 'DEGRADED') warn('ADMISSION_DEGRADED');
    else if (realLlmDeclared && admission.status !== 'PASS') block('REAL_LLM_WITHOUT_PASS_ADMISSION');
  }

  if (drift !== null) {
    const v = verifyEvalDriftReport(drift);
    add('N04', 'M13 评测漂移报告复验', v.ok && drift.status !== 'DRIFT_BLOCK',
      `status=${drift && drift.status} verify=${v.ok}`);
    if (!v.ok) block('EVAL_DRIFT_INVALID:' + v.reason);
    else if (drift.status === 'DRIFT_BLOCK') block('EVAL_DRIFT_BLOCK');
    else if (drift.status === 'STALE') warn('EVAL_DRIFT_STALE');
  }

  const live = statusView(liveJudgeStatus);
  if (!live) {
    add('N05', '线上 /api/judge/status 只读探测一致', false, 'LIVE_JUDGE_STATUS_MISSING');
    block('LIVE_JUDGE_STATUS_MISSING');
  } else {
    const modeOk = Boolean(live.mode) && live.mode === d.judgeMode &&
      (!live.provider || !live.provider.mode || live.provider.mode === d.judgeMode);
    add('N05', '线上 /api/judge/status 只读探测一致', live.ok && modeOk,
      `ok=${live.ok} mode=${live.mode} judgeVersion=${live.judgeVersion}`);
    if (!live.ok) block('LIVE_JUDGE_STATUS_FAIL');
    if (!modeOk) block('LIVE_JUDGE_MODE_DRIFT');

    const configured = live.realLLMConfigured === true || Boolean(live.provider && live.provider.configured);
    let configOk = true;
    if (configured && !realLlmDeclared) {
      configOk = false;
      block('UNATTESTED_REAL_LLM_AVAILABLE');
    }
    if (!configured && realLlmDeclared) {
      configOk = false;
      block('LIVE_REAL_LLM_LOST');
    }
    const model = live.provider && live.provider.modelId ? live.provider.modelId : null;
    if (realLlmDeclared && live.mode === JUDGE_MODES.PINNED_LLM && !model) {
      configOk = false;
      block('LIVE_MODEL_UNPINNED');
    }
    if (realLlmDeclared && d.modelId && model && model !== d.modelId) {
      configOk = false;
      block('LIVE_MODEL_DRIFT');
    }
    if (configured && !d.providerConfigured && !realLlmDeclared) warn('CONFIG_CHANGED_REATTEST_REQUIRED');
    add('N06', '线上真实 LLM 配置与已披露等级一致', configOk,
      `configured=${configured} declaredRealLLM=${realLlmDeclared} modelId=${model || d.modelId || '-'}`);
  }

  const status = blockers.length ? 'DRIFT_BLOCK' : warnings.length ? 'WATCH_WITH_WARNINGS' : 'HEALTHY';
  const body = {
    version: WATCH_VERSION, status,
    publishDigest: publishedReport.publishDigest,
    publishedStatus: publishedReport.status,
    liveJudgeDigest: live ? digestOf(live) : null,
    admissionDigest: admission ? admission.admissionDigest : publishedReport.admissionDigest,
    driftDigest: drift ? drift.driftDigest : publishedReport.driftDigest,
    judgeMode: d.judgeMode, realLLM: realLlmDeclared,
    calibrationStatus: d.calibrationStatus,
    checks, blockers, warnings,
    observedAt: observedAt == null ? null : String(observedAt),
    note: String(note || '').slice(0, 200)
  };
  return { ...body, watchDigest: digestOf(body) };
}

/* 离线复验：自身摘要 + 伪造健康态拦截 + 可选全量重放 */
export function verifyPostReleaseWatch(report, opts = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(report)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { watchDigest, ...body } = report;
  if (digestOf(body) !== watchDigest) return { ok: false, reason: 'FAIL_WATCH_TAMPER' };
  if (body.version !== WATCH_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'HEALTHY' && body.blockers.length) return { ok: false, reason: 'FAKE_HEALTHY' };
  if (body.status === 'DRIFT_BLOCK' && !body.blockers.length) return { ok: false, reason: 'FAKE_DRIFT_BLOCK' };
  if (opts.publishedReport && body.publishDigest !== opts.publishedReport.publishDigest)
    return { ok: false, reason: 'REPLAY_MISMATCH:M16-publish' };
  let replayed = 0;
  if (Object.keys(opts).length) {
    const rebuilt = createPostReleaseWatch(opts);
    replayed++;
    if (rebuilt.watchDigest !== watchDigest) return { ok: false, reason: 'REPLAY_MISMATCH:WATCH' };
  }
  return { ok: true, reason: null, replay: replayed ? 'FULL' : 'SELF_ONLY', replayed };
}

export function renderPostReleaseWatchMarkdown(report) {
  const v = verifyPostReleaseWatch(report);
  if (!v.ok) throw new Error('对外披露巡检报告校验失败: ' + v.reason);
  const lines = [
    '# NOVA M17 · 对外评测披露一致性持续巡检',
    '',
    '- 巡检结论：**' + report.status + '** ｜ 巡检摘要：`' + report.watchDigest + '`',
    '- M16 对外结论：`' + report.publishDigest + '`（' + report.publishedStatus + '）',
    '- 裁判模式：`' + report.judgeMode + '` ｜ 真实 LLM：**' + (report.realLLM ? '是' : '否') + '** ｜ 校准：**' + report.calibrationStatus + '**',
    '- M15 准入：`' + report.admissionDigest + '` ｜ M13 漂移：`' + (report.driftDigest || '-') + '`',
    '',
    '| 核验项 | 结果 | 详情 |',
    '|---|---|---|'
  ];
  for (const c of report.checks)
    lines.push('| ' + c.id + ' ' + c.label + ' | ' + (c.ok ? 'PASS' : 'FAIL') + ' | ' + c.detail.replace(/\|/g, '\\|') + ' |');
  if (report.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const b of report.blockers) lines.push('- ' + b);
  }
  if (report.warnings.length) {
    lines.push('', '## 告警', '');
    for (const w of report.warnings) lines.push('- ' + w);
  }
  if (report.note) lines.push('', '备注：' + report.note);
  return lines.join('\n') + '\n';
}
