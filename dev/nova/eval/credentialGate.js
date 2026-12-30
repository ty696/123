/* NOVA · M20 生产态 LLM 凭据绑定与披露升级门禁
 * 把宿主 provider 的脱敏配置视图与 M15 准入、M16 对外披露、M17 持续巡检绑定：
 *   - 未配置凭据：禁止任何真实 LLM 宣称，生产态保持 PROXY_ONLY_DISCLOSED；
 *   - 已配置但未经 M15 准入与 M16 签发：UNATTESTED_REAL_LLM_AVAILABLE 阻断，绝不自动升级；
 *   - 已配置且准入/发布/巡检全链一致：CREDENTIALS_ATTESTED。
 * 红线：纯函数、确定性、零 io/fetch、绝不接收或输出 apiKey/Bearer 明文。
 */
import { hash128 } from '../src/hash.js';
import { assertPinnedModel, JUDGE_MODES } from '../src/judge.js';
import { verifyPublishedEvalReport } from './reportPublish.js';
import { verifyJudgeAdmissionReport } from './judgeAdmission.js';
import { verifyPostReleaseWatch } from './postReleaseWatch.js';

export const CREDENTIAL_GATE_VERSION = 'nova-credential-gate-1.0.0';
const SECRET_RE = /(Bearer\s+[A-Za-z0-9._-]+|"apiKey"\s*:|apiKey|accessToken|authorization)/i;

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(CREDENTIAL_GATE_VERSION + '|' + stable(obj));
}

function hasSecret(obj) {
  return SECRET_RE.test(JSON.stringify(obj || {}));
}

/* 只保留 readLlmConfig 的脱敏视图，调用方在传入本门禁前必须经此函数 */
export function redactProvider(config) {
  if (!config || typeof config !== 'object') return null;
  return {
    configured: config.configured === true,
    status: String(config.status || ''),
    missing: Array.isArray(config.missing) ? config.missing.slice() : [],
    endpointHost: config.endpointHost == null ? null : String(config.endpointHost),
    modelId: config.modelId == null ? null : String(config.modelId),
    timeoutMs: Number(config.timeoutMs || 8000),
    mode: config.configured === true ? JUDGE_MODES.PINNED_LLM : JUDGE_MODES.PROXY
  };
}

export function evaluateCredentialGate({
  provider = null, publishedReport = null, admission = null, watch = null, note = ''
} = {}) {
  const inputs = { provider, publishedReport, admission, watch, note };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含明文凭据的门禁报告');
  if (!publishedReport || !verifyPublishedEvalReport(publishedReport).ok)
    throw new Error('M16 对外评测结论缺失或校验失败，拒绝凭据门禁');
  if (admission !== null && !verifyJudgeAdmissionReport(admission).ok)
    throw new Error('M15 准入报告校验失败，拒绝凭据门禁');
  if (watch !== null && !verifyPostReleaseWatch(watch).ok)
    throw new Error('M17 披露巡检校验失败，拒绝凭据门禁');

  const blockers = [], warnings = [], checks = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };

  const p = provider || redactProvider({ configured: false, status: 'NO_CREDENTIALS' });
  const configured = p.configured === true;
  let modelOk = !configured;
  if (configured) {
    try { assertPinnedModel(p.modelId); modelOk = true; }
    catch { modelOk = false; }
  }
  const statusOk = configured ? p.status === 'READY' : String(p.status || '').startsWith('NO_CREDENTIALS');
  add('G01', '宿主配置脱敏且固定版本 modelId 合法', modelOk && statusOk,
    `configured=${configured} status=${p.status || '-'} modelId=${p.modelId || '-'}`);
  if (!modelOk) block('MODEL_ID_NOT_PINNED');
  if (!statusOk) block('PROVIDER_STATUS_INVALID');

  const modeOk = configured ? p.mode === JUDGE_MODES.PINNED_LLM : p.mode === JUDGE_MODES.PROXY;
  const hostOk = !configured || Boolean(p.endpointHost);
  add('G02', '裁判模式与端点主机自洽', modeOk && hostOk,
    `mode=${p.mode || '-'} endpointHost=${p.endpointHost || '-'}`);
  if (!modeOk) block('PROVIDER_MODE_MISMATCH');
  if (!hostOk) block('ENDPOINT_HOST_MISSING');

  const d = publishedReport.disclosure;
  const realLlmAttested = Boolean(admission && admission.status === 'PASS' &&
    admission.provider && admission.provider.configured === true &&
    admission.counts && admission.counts.realLLM > 0);
  const watchBound = watch !== null && watch.publishDigest === publishedReport.publishDigest;
  const attested = configured && d.realLLM === true &&
    publishedReport.status === 'CALIBRATED_REAL_LLM' &&
    Boolean(realLlmAttested) && watchBound && watch.status === 'HEALTHY';
  const unconfiguredClaim = !configured && (d.realLLM === true ||
    publishedReport.status === 'CALIBRATED_REAL_LLM' ||
    (admission && admission.counts && admission.counts.realLLM > 0));
  const unattestedLive = configured && !attested;

  add('G03', '凭据配置与 M15/M16/M17 披露链一致', !unconfiguredClaim && !unattestedLive,
    `configured=${configured} published=${publishedReport.status} admission=${admission ? admission.status : '-'} watch=${watch ? watch.status : '-'} attested=${attested}`);
  if (unconfiguredClaim) block('UNCONFIGURED_REAL_LLM_CLAIM');
  if (unattestedLive) block('UNATTESTED_REAL_LLM_AVAILABLE');

  if (watch !== null && watch.status === 'DRIFT_BLOCK') block('WATCH_DRIFT_BLOCK');
  if (watch !== null && watch.status === 'WATCH_WITH_WARNINGS') warn('WATCH_WARNINGS');

  const status = blockers.length ? 'CREDENTIAL_GATE_BLOCK'
    : attested ? 'CREDENTIALS_ATTESTED' : 'NO_CREDENTIALS';
  const body = {
    version: CREDENTIAL_GATE_VERSION, status,
    configured, publishedStatus: publishedReport.status,
    publishedDigest: publishedReport.publishDigest,
    judgeMode: d.judgeMode, modelId: p.modelId || null,
    endpointHost: p.endpointHost || null, attested,
    checks, blockers, warnings,
    note: String(note || '').slice(0, 200)
  };
  return { ...body, gateDigest: digestOf(body) };
}

export function verifyCredentialGate(report, opts = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(report)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { gateDigest, ...body } = report;
  if (digestOf(body) !== gateDigest) return { ok: false, reason: 'FAIL_GATE_TAMPER' };
  if (body.version !== CREDENTIAL_GATE_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'CREDENTIAL_GATE_BLOCK' && !body.blockers.length)
    return { ok: false, reason: 'FAKE_GATE_BLOCK' };
  if (body.status !== 'CREDENTIAL_GATE_BLOCK' && body.blockers.length)
    return { ok: false, reason: 'FAKE_GATE_READY' };
  if (body.status === 'CREDENTIALS_ATTESTED' && !body.attested)
    return { ok: false, reason: 'FAKE_ATTESTATION' };
  if (Object.keys(opts).length) {
    const rebuilt = evaluateCredentialGate(opts);
    if (rebuilt.gateDigest !== gateDigest) return { ok: false, reason: 'REPLAY_MISMATCH:CREDENTIAL' };
  }
  return { ok: true, reason: null };
}

export function renderCredentialGateMarkdown(report) {
  const v = verifyCredentialGate(report);
  if (!v.ok) throw new Error('凭据门禁报告校验失败: ' + v.reason);
  const lines = [
    '# NOVA M20 · 生产态 LLM 凭据绑定与披露升级门禁',
    '',
    '- 结论：**' + report.status + '** ｜ 摘要：`' + report.gateDigest + '`',
    '- 宿主配置：' + (report.configured ? '已配置' : '未配置') +
      ' ｜ 端点主机：' + (report.endpointHost || '-') + ' ｜ 固定模型：' + (report.modelId || '-'),
    '- 对外披露：`' + report.publishedStatus + '` ｜ 全链准入：' + (report.attested ? 'ATTESTED' : '未达成'),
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
