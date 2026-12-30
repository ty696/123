/* NOVA M15 · 真实 LLM Judge 准入审计与评测证据真实性核销
 * 对端 0b22143 在 server/ 接入 pinned-llm-v1 宿主适配器后，本端评测层负责核销：
 * 只有固定版本 modelId + 已配置凭据 + 真实模型返回的结果，才允许声明 realLLM=true；
 * 离线代理、测试替身、失败降级一律如实标注，不得升格为真实模型评分或真实人工标注。
 * 红线：纯函数、确定性、零 io/fetch；绝不读取或输出凭据。
 */
import { hash128 } from '../src/hash.js';
import { assertPinnedModel, JUDGE_MODES, JUDGE_VERSION } from '../src/judge.js';

export const JUDGE_ADMISSION_VERSION = 'nova-judge-admission-1.0.0';

const PROVENANCES = Object.freeze(['pinned-llm', 'offline-proxy', 'offline-proxy-fallback']);
const SECRET_KEYS = Object.freeze(['apikey', 'x-api-key', 'authorization', 'bearer', 'accesstoken', 'token', 'secret']);

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(JUDGE_ADMISSION_VERSION + '|' + stable(obj));
}

function providerView(provider) {
  if (!provider || typeof provider !== 'object') return null;
  const desc = typeof provider.describe === 'function' ? provider.describe() : provider;
  return {
    configured: desc.configured === true,
    status: String(desc.status || ''),
    mode: String(desc.mode || ''),
    modelId: desc.modelId == null ? null : String(desc.modelId),
    endpointHost: desc.endpointHost == null ? null : String(desc.endpointHost),
    providerVersion: desc.providerVersion == null ? null : String(desc.providerVersion)
  };
}

function hasSecretField(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Object.keys(obj).some(k => SECRET_KEYS.includes(k.toLowerCase()));
}

/* 核销真实 LLM Judge 准入与逐条评分来源 */
export function auditJudgeAdmission({ provider = null, results = [], seal = null, calibration = null } = {}) {
  const blockers = [], warnings = [];
  const p = providerView(provider);
  const counts = { total: 0, realLLM: 0, proxy: 0, fallback: 0, blocked: 0 };

  if (provider && hasSecretField(provider)) blockers.push('CREDENTIAL_FIELD_EXPOSED:provider');
  if (p && p.configured) {
    if (p.status !== 'READY') blockers.push('PROVIDER_STATUS_NOT_READY:' + p.status);
    try { assertPinnedModel(p.modelId); }
    catch { blockers.push('MODEL_ID_NOT_PINNED:' + p.modelId); }
    if (!p.endpointHost) blockers.push('ENDPOINT_HOST_MISSING');
    if (p.mode !== JUDGE_MODES.PINNED_LLM) blockers.push('PROVIDER_MODE_MISMATCH:' + p.mode);
  }

  let pinnedModel = null;
  try { pinnedModel = p && p.configured ? assertPinnedModel(p.modelId) : null; }
  catch { pinnedModel = null; }

  const resultDigests = [];
  if (!Array.isArray(results)) return report('FAIL_RESULTS_INPUT', blockers, warnings, counts, p, resultDigests);

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const tag = 'RESULT@' + i;
    if (!r || typeof r !== 'object') { blockers.push('INVALID_RESULT:' + tag); continue; }
    counts.total++;
    if (hasSecretField(r) || /Bearer\s+[A-Za-z0-9._-]+/i.test(JSON.stringify(r)))
      blockers.push('CREDENTIAL_LEAK:' + tag);
    if (r.blocked === true || r.ok === false) { counts.blocked++; continue; }
    if (typeof r.score !== 'number' || !Number.isFinite(r.score) || r.score < 0 || r.score > 1)
      blockers.push('INVALID_SCORE:' + tag);
    if (!/^[0-9a-f]{32}$/.test(String(r.inputHash || '')))
      blockers.push('INVALID_INPUT_HASH:' + tag);
    const prov = String(r.provenance || '');
    if (!PROVENANCES.includes(prov)) blockers.push('UNKNOWN_PROVENANCE:' + tag + ':' + prov);
    if (r.realLLM === true) {
      if (prov !== 'pinned-llm') blockers.push('FAKE_REAL_LLM_CLAIM:' + tag + ':' + prov);
      if (r.mode !== JUDGE_MODES.PINNED_LLM) blockers.push('REAL_LLM_MODE_MISMATCH:' + tag);
      if (!p || !p.configured) blockers.push('REAL_LLM_WITHOUT_CREDENTIALS:' + tag);
      if (pinnedModel && r.modelId !== pinnedModel)
        blockers.push('REAL_LLM_MODEL_DRIFT:' + tag + ':' + r.modelId);
      counts.realLLM++;
    } else if (prov === 'pinned-llm') {
      blockers.push('REAL_LLM_UNDERCLAIM:' + tag);
    } else if (prov === 'offline-proxy-fallback') {
      if (r.realLLM !== false) blockers.push('FALLBACK_MISLABELED:' + tag);
      if (!r.fallbackReason) blockers.push('FALLBACK_REASON_MISSING:' + tag);
      counts.fallback++;
      warnings.push('DEGRADED:' + tag + ':' + String(r.fallbackReason).slice(0, 80));
    } else {
      if (r.realLLM !== false) blockers.push('PROXY_MISLABELED:' + tag);
      counts.proxy++;
    }
    resultDigests.push(hash128(JUDGE_ADMISSION_VERSION + '|' + stable({
      score: r.score, inputHash: r.inputHash, provenance: prov, realLLM: r.realLLM === true,
      modelId: r.modelId == null ? null : String(r.modelId)
    })));
  }

  if (seal && typeof seal === 'object') {
    if (seal.realLLM === true && counts.realLLM === 0) blockers.push('FAKE_SEAL_REAL_LLM');
    if (seal.judgeMode && seal.judgeMode !== JUDGE_MODES.PINNED_LLM && counts.realLLM > 0)
      blockers.push('SEAL_JUDGE_MODE_MISMATCH:' + seal.judgeMode);
    if (seal.realLLM === true && (!p || !p.configured)) blockers.push('SEAL_REAL_LLM_NO_PROVIDER');
  }
  if (calibration && typeof calibration === 'object') {
    if (calibration.realLLM === true && counts.realLLM === 0) blockers.push('FAKE_CALIBRATION_REAL_LLM');
    if (calibration.realLLM === true && (!p || !p.configured)) blockers.push('CALIBRATION_REAL_LLM_NO_PROVIDER');
  }
  if (counts.realLLM > 0 && (!p || !p.configured)) blockers.push('REAL_LLM_NO_PROVIDER');

  const status = blockers.length ? 'BLOCK'
    : counts.fallback ? 'DEGRADED'
      : counts.realLLM ? 'PASS' : 'PROXY_ONLY';
  return report(status, blockers, warnings, counts, p, resultDigests);
}

function report(status, blockers, warnings, counts, provider, resultDigests) {
  const body = {
    version: JUDGE_ADMISSION_VERSION, judgeVersion: JUDGE_VERSION,
    status, counts, provider,
    resultBatchDigest: hash128(JUDGE_ADMISSION_VERSION + '|' + stable(resultDigests)),
    blockers, warnings
  };
  return { ...body, admissionDigest: digestOf(body) };
}

export function verifyJudgeAdmissionReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { admissionDigest, ...body } = report;
  if (digestOf(body) !== admissionDigest) return { ok: false, reason: 'FAIL_ADMISSION_TAMPER' };
  if (body.version !== JUDGE_ADMISSION_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  const legal = ['PASS', 'PROXY_ONLY', 'DEGRADED', 'BLOCK'];
  if (!legal.includes(body.status)) return { ok: false, reason: 'UNKNOWN_STATUS' };
  return { ok: true, reason: null };
}

export function renderJudgeAdmissionMarkdown(report) {
  const v = verifyJudgeAdmissionReport(report);
  if (!v.ok) throw new Error('Judge 准入报告校验失败: ' + v.reason);
  const p = report.provider;
  const lines = [
    '# NOVA M15 · 真实 LLM Judge 准入审计报告',
    '',
    `- 结论：**${report.status}**（judgeMode：${p ? p.mode || '未提供' : '未提供'}；modelId：${p && p.modelId || '未配置'}）`,
    `- 凭据配置：${p && p.configured ? '已配置（仅状态，不含凭据）' : '未配置'}`,
    `- 评分统计：总 ${report.counts.total} · 真实模型 ${report.counts.realLLM} · 离线代理 ${report.counts.proxy} · 降级 ${report.counts.fallback} · 分级拦截 ${report.counts.blocked}`,
    `- 报告指纹：\`${report.admissionDigest}\``
  ];
  if (report.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const b of report.blockers) lines.push('- ' + b);
  }
  if (report.warnings.length) {
    lines.push('', '## 降级告警', '');
    for (const w of report.warnings) lines.push('- ' + w);
  }
  return lines.join('\n') + '\n';
}
