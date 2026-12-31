/* NOVA M18 · 掉线不停工与对外披露一致性补同步门禁
 * 在评测侧把 liveness 策略落成可离线复验的门禁：在线端继续推进不得改变已签发披露等级、
 * 不得伪造真实 LLM / 人工标注、不得冒充掉线端署名或触碰凭据；上线端按补同步清单对齐后恢复三方。
 * 红线：纯函数、确定性、零 io/fetch、绝不读取或输出凭据。
 */
import { hash128 } from '../src/hash.js';
import { verifyPublishedEvalReport } from './reportPublish.js';
import { verifyPostReleaseWatch } from './postReleaseWatch.js';

export const CATCHUP_VERSION = 'nova-catchup-gate-1.0.0';
const ACTORS = ['A', 'B', 'C', 'D', 'E', 'F'];
const SECRET_RE = /(Bearer\s+[A-Za-z0-9._-]+|"apiKey"\s*:|"authorization"\s*:|"accessToken"\s*:|NOVA_LLM_API_KEY\s*=\s*\S+)/i;

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(CATCHUP_VERSION + '|' + stable(obj));
}

function hasSecret(obj) {
  return SECRET_RE.test(JSON.stringify(obj || {}));
}

/* 组装评测侧掉线续作 / 上线补同步门禁报告 */
export function evaluateCatchup({
  rolesConfig = null, publishedReport = null, watch = null,
  baselinePublishDigest = null, onlineActors = [], evaluations = [],
  gateResults = null, catchupSignedBy = [], note = ''
} = {}) {
  const inputs = { rolesConfig, publishedReport, watch, baselinePublishDigest, onlineActors, evaluations, gateResults, catchupSignedBy, note };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含凭据的评测补同步报告');
  if (!rolesConfig || typeof rolesConfig !== 'object') throw new Error('roles.json 缺失，拒绝评测补同步门禁');
  if (!publishedReport || !verifyPublishedEvalReport(publishedReport).ok)
    throw new Error('M16 对外评测发布结论缺失或校验失败，拒绝评测补同步门禁');
  if (!Array.isArray(evaluations)) throw new Error('evaluations 必须为数组');

  const liveness = rolesConfig.liveness || {};
  const active = Array.isArray(rolesConfig.activeActors) ? rolesConfig.activeActors : [];
  const blockers = [], warnings = [], checks = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };

  const policyOk = liveness.policy === 'ONLINE_CONTINUE_OFFLINE_CATCHUP' &&
    liveness.noWaitForOffline === true && liveness.noProxySignature === true &&
    liveness.noAuthorityExpansion === true && liveness.noGateRelaxation === true;
  add('N01', '角色表 liveness 策略与三条不变量', policyOk,
    `policy=${liveness.policy || '-'} rolesVersion=${rolesConfig.version || '-'}`);
  if (!policyOk) block('LIVENESS_POLICY_INVALID');

  const online = Array.from(new Set(onlineActors));
  const onlineOk = online.length > 0 && online.every(a => ACTORS.includes(a) && active.includes(a));
  add('N02', '在线端均为现役角色且至少一端在线', onlineOk, `online=${online.join(',') || '-'} active=${active.join(',')}`);
  if (!onlineOk) block('ONLINE_ACTORS_INVALID');
  const offline = active.filter(a => !online.includes(a));

  const digestBound = !baselinePublishDigest || baselinePublishDigest === publishedReport.publishDigest;
  add('N03', '掉线期间对外披露结论未被改写', digestBound,
    `publishDigest=${publishedReport.publishDigest} baseline=${baselinePublishDigest || '-'}`);
  if (!digestBound) block('PUBLISH_DIGEST_DRIFT');

  const d = publishedReport.disclosure;
  let evalViolations = 0;
  for (const e of evaluations) {
    if (!e || typeof e !== 'object') { block('EVALUATION_INVALID'); evalViolations++; continue; }
    if (!online.includes(e.actor)) { block('OFFLINE_ACTOR_EVALUATION:' + String(e.actor)); evalViolations++; continue; }
    if (e.signedBy && e.signedBy !== e.actor) { block('PROXY_SIGNATURE:' + String(e.path || '-')); evalViolations++; }
    if (e.credentialsTouched === true) { block('CREDENTIAL_TOUCHED:' + String(e.path || '-')); evalViolations++; }
    if (e.judgeMode && e.judgeMode !== d.judgeMode) { block('JUDGE_MODE_DRIFT:' + e.judgeMode); evalViolations++; }
    if (e.realLLM === true && (d.realLLM !== true || publishedReport.status !== 'CALIBRATED_REAL_LLM')) {
      block('UNATTESTED_REAL_LLM_CLAIM'); evalViolations++;
    }
    if (e.realHumanData === true && d.realHumanData !== true) {
      block('UNATTESTED_HUMAN_DATA_CLAIM'); evalViolations++;
    }
  }
  add('N04', '在线端评测产出未伪造真实模型/标注、未触碰凭据', evalViolations === 0,
    `evaluations=${evaluations.length} violations=${evalViolations} judgeMode=${d.judgeMode}`);

  if (watch !== null) {
    const v = verifyPostReleaseWatch(watch);
    const bound = v.ok && watch.publishDigest === publishedReport.publishDigest;
    add('N05', 'M17 披露一致性巡检与发布结论绑定', bound && watch.status !== 'DRIFT_BLOCK',
      `status=${watch && watch.status} verify=${v.ok}`);
    if (!v.ok) block('WATCH_INVALID:' + v.reason);
    else if (!bound) block('WATCH_PUBLISH_DRIFT');
    else if (watch.status === 'DRIFT_BLOCK') block('WATCH_DRIFT_BLOCK');
    else if (watch.status === 'WATCH_WITH_WARNINGS') warn('WATCH_WARNINGS');
  }

  const g = gateResults || {};
  const gatesOk = g.novaTests === true && g.llmProviderTests === true && g.independentRecompute === true;
  add('N06', '评测门禁未因掉线而降级', gatesOk,
    `nova=${g.novaTests === true} llm=${g.llmProviderTests === true} audit=${g.independentRecompute === true}`);
  if (!gatesOk) block('GATE_RELAXED');

  const signed = Array.from(new Set(catchupSignedBy));
  add('N07', '上线补同步签收署名合法', signed.every(a => ACTORS.includes(a)),
    `signedBy=${signed.join(',') || '-'}`);
  if (!signed.every(a => ACTORS.includes(a))) block('CATCHUP_SIGNATURE_INVALID');
  if (offline.length && signed.length < offline.length)
    warn('OFFLINE_CATCHUP_PENDING:' + offline.filter(a => !signed.includes(a)).join(','));

  const status = blockers.length ? 'CATCHUP_BLOCK'
    : offline.length === 0 ? 'CATCHUP_READY' : 'OFFLINE_CONTINUE';
  const body = {
    version: CATCHUP_VERSION, status,
    rolesVersion: rolesConfig.version || null,
    rolesDigest: rolesConfig.rolesDigest || null,
    onlineActors: online, offlineActors: offline,
    publishedStatus: publishedReport.status,
    publishedDigest: publishedReport.publishDigest,
    judgeMode: d.judgeMode, realLLM: d.realLLM === true,
    evaluationCount: evaluations.length,
    catchupSignedBy: signed,
    checks, blockers, warnings,
    note: String(note || '').slice(0, 200)
  };
  return { ...body, catchupDigest: digestOf(body) };
}

export function verifyCatchupReport(report, opts = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(report)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { catchupDigest, ...body } = report;
  if (digestOf(body) !== catchupDigest) return { ok: false, reason: 'FAIL_CATCHUP_TAMPER' };
  if (body.version !== CATCHUP_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'CATCHUP_BLOCK' && !body.blockers.length) return { ok: false, reason: 'FAKE_CATCHUP_BLOCK' };
  if (body.status !== 'CATCHUP_BLOCK' && body.blockers.length) return { ok: false, reason: 'FAKE_CATCHUP_READY' };
  if (body.realLLM === true && body.publishedStatus !== 'CALIBRATED_REAL_LLM')
    return { ok: false, reason: 'FAKE_REAL_LLM_CLAIM' };
  let replayed = 0;
  if (Object.keys(opts).length) {
    const rebuilt = evaluateCatchup(opts);
    replayed++;
    if (rebuilt.catchupDigest !== catchupDigest) return { ok: false, reason: 'REPLAY_MISMATCH:CATCHUP' };
  }
  return { ok: true, reason: null, replay: replayed ? 'FULL' : 'SELF_ONLY', replayed };
}

export function renderCatchupMarkdown(report) {
  const v = verifyCatchupReport(report);
  if (!v.ok) throw new Error('评测补同步门禁报告校验失败: ' + v.reason);
  const lines = [
    '# NOVA M18 · 掉线不停工与对外披露补同步门禁',
    '',
    '- 结论：**' + report.status + '** ｜ 摘要：`' + report.catchupDigest + '`',
    '- 在线端：' + (report.onlineActors.join(' / ') || '-') + ' ｜ 离线端：' + (report.offlineActors.join(' / ') || '无'),
    '- 对外披露：`' + report.publishedStatus + '`（`' + report.publishedDigest + '`） ｜ 裁判：`' + report.judgeMode + '`',
    '- 上线补同步签收：' + (report.catchupSignedBy.join(' / ') || '待补齐'),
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
    lines.push('', '## 待补同步', '');
    for (const w of report.warnings) lines.push('- ' + w);
  }
  if (report.note) lines.push('', '备注：' + report.note);
  return lines.join('\n') + '\n';
}
