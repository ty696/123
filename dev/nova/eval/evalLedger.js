/* NOVA · M19 评测全链总账与诚实披露状态机
 * 收束 M0–M18 评测证据、M15 裁判准入、M16 对外披露结论、M17 持续巡检、
 * M13/M18 诊断与三方交付缺口；红线：绝不自动升级披露等级、绝不伪造真实人工标注或真实 LLM。
 * 纯函数、确定性、零 io/fetch、不输出凭据。
 */
import crypto from 'node:crypto';
import { hash128 } from '../src/hash.js';
import { JUDGE_MODES } from '../src/judge.js';
import { verifyPublishedEvalReport } from './reportPublish.js';
import { verifyJudgeAdmissionReport } from './judgeAdmission.js';
import { verifyPostReleaseWatch } from './postReleaseWatch.js';
import { verifyEvalDriftReport } from './evalDrift.js';
import { verifyCatchupReport } from './catchupGate.js';

export const LEDGER_VERSION = 'nova-eval-ledger-1.0.0';
export const MILESTONES = Array.from({ length: 19 }, (_, i) => 'M' + i);
const ACTORS = ['A', 'B', 'C', 'D', 'E', 'F'];
const PASS_STATUSES = new Set(['PASS', 'READY', 'RELEASE', 'ATTESTED', 'IN_SYNC', 'OK', 'HEALTHY', 'CALIBRATED_PROXY', 'CALIBRATED_REAL_LLM', 'PROXY_ONLY_DISCLOSED']);
const SECRET_RE = /(Bearer\s+[A-Za-z0-9._-]+|"apiKey"\s*:|"authorization"\s*:|"accessToken"\s*:|NOVA_LLM_API_KEY\s*=\s*\S+)/i;

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(LEDGER_VERSION + '|' + stable(obj));
}

function hasSecret(obj) {
  return SECRET_RE.test(JSON.stringify(obj || {}));
}

function canon(v) {
  if (v && typeof v === 'object' && !Array.isArray(v))
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])]));
  if (Array.isArray(v)) return v.map(canon);
  return v;
}

export function rolesDigestOf(rolesConfig) {
  const { rolesDigest: _ignored, ...rest } = rolesConfig || {};
  return crypto.createHash('sha256').update(JSON.stringify(canon(rest))).digest('hex');
}

/* 组装 NOVA M0–M18 评测全链总账 */
export function evaluateEvalLedger({
  rolesConfig = null, milestones = [], publishedReport = null, baselinePublishDigest = null,
  admission = null, watch = null, drift = null, catchupReport = null,
  gateResults = null, onlineActors = [], dDeliverables = [], catchupSignedBy = [], note = ''
} = {}) {
  const inputs = {
    rolesConfig, milestones, publishedReport, baselinePublishDigest, admission, watch,
    drift, catchupReport, gateResults, onlineActors, dDeliverables, catchupSignedBy, note
  };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含凭据的评测总账');
  if (!rolesConfig || typeof rolesConfig !== 'object') throw new Error('roles.json 缺失，拒绝组装评测总账');
  if (!publishedReport || !verifyPublishedEvalReport(publishedReport).ok)
    throw new Error('M16 对外评测结论缺失或校验失败，拒绝组装评测总账');
  if (!Array.isArray(milestones)) throw new Error('milestones 必须为数组');
  if (!Array.isArray(dDeliverables)) throw new Error('dDeliverables 必须为数组');

  const blockers = [], warnings = [], checks = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };

  /* N01 M0–M18 评测里程碑齐全 */
  const byId = new Map();
  for (const m of milestones) if (m && m.id) byId.set(m.id, m);
  const missing = MILESTONES.filter(id => !byId.has(id));
  const failed = milestones.filter(m => m && m.status && !PASS_STATUSES.has(m.status)).map(m => m.id + ':' + m.status);
  add('N01', 'M0–M18 评测里程碑证据齐全且无 FAIL/BLOCK', missing.length === 0 && failed.length === 0,
    `covered=${MILESTONES.length - missing.length}/${MILESTONES.length} missing=${missing.join(',') || '-'} failed=${failed.join(',') || '-'}`);
  if (missing.length) block('MILESTONES_MISSING:' + missing.join(','));
  if (failed.length) block('MILESTONES_FAILED:' + failed.join(','));

  /* N02 角色表摘要与 liveness 策略 */
  const computedRolesDigest = rolesDigestOf(rolesConfig);
  const rolesOk = rolesConfig.rolesDigest === computedRolesDigest &&
    rolesConfig.liveness && rolesConfig.liveness.policy === 'ONLINE_CONTINUE_OFFLINE_CATCHUP' &&
    rolesConfig.liveness.noProxySignature === true && rolesConfig.liveness.noGateRelaxation === true &&
    (() => {
      const active = Array.isArray(rolesConfig.activeActors) ? rolesConfig.activeActors : [];
      return active.length > 0 && new Set(active).size === active.length &&
        active.every(a => rolesConfig.roles && rolesConfig.roles[a]);
    })();
  add('N02', '角色表版本/摘要与 liveness 不变量自洽', rolesOk,
    `version=${rolesConfig.version || '-'} digest=${computedRolesDigest.slice(0, 12)}…`);
  if (!rolesOk) block('ROLES_DIGEST_DRIFT');

  /* N03 M16 对外披露结论与基线绑定 */
  const digestBound = !baselinePublishDigest || baselinePublishDigest === publishedReport.publishDigest;
  add('N03', 'M16 对外披露结论自洽且未被掉线期间改写', digestBound,
    `status=${publishedReport.status} publishDigest=${publishedReport.publishDigest}`);
  if (!digestBound) block('PUBLISH_DIGEST_DRIFT');

  /* N04 M15 裁判准入 */
  if (admission !== null) {
    const v = verifyJudgeAdmissionReport(admission);
    const modeOk = !admission.judgeMode || admission.judgeMode === publishedReport.disclosure.judgeMode;
    const ok = v.ok && modeOk && admission.status !== 'BLOCK';
    add('N04', 'M15 真实 LLM 裁判准入与对外披露模式一致', ok,
      `status=${admission.status} mode=${admission.judgeMode} verify=${v.ok} reason=${v.reason || '-'}`);
    if (!v.ok) block('ADMISSION_INVALID:' + v.reason);
    else if (!modeOk) block('ADMISSION_MODE_DRIFT');
    else if (admission.status === 'BLOCK') block('ADMISSION_BLOCK');
  }

  /* N05 M17 披露一致性巡检 */
  if (watch !== null) {
    const v = verifyPostReleaseWatch(watch);
    const bound = watch.publishDigest === publishedReport.publishDigest;
    const ok = v.ok && bound && watch.status !== 'DRIFT_BLOCK';
    add('N05', 'M17 对外披露一致性巡检绑定有效', ok,
      `status=${watch.status} verify=${v.ok} bound=${bound} reason=${v.reason || '-'}`);
    if (!v.ok) block('POST_RELEASE_WATCH_INVALID:' + v.reason);
    else if (!bound) block('POST_RELEASE_WATCH_PUBLISH_DRIFT');
    else if (watch.status === 'WATCH_WITH_WARNINGS') warn('POST_RELEASE_WATCH_WARNINGS');
  }

  /* N06 M13 评测漂移报告 */
  if (drift !== null) {
    const v = verifyEvalDriftReport(drift);
    const ok = v.ok && drift.status !== 'DRIFT_BLOCK';
    add('N06', 'M13 评测证据链漂移未阻断', ok, `status=${drift.status} verify=${v.ok}`);
    if (!v.ok) block('EVAL_DRIFT_INVALID:' + v.reason);
    else if (drift.status === 'STALE') warn('EVAL_DRIFT_STALE');
  }

  /* N07 M18 评测补同步门禁 */
  if (catchupReport !== null) {
    const v = verifyCatchupReport(catchupReport);
    const ok = v.ok && catchupReport.status !== 'CATCHUP_BLOCK' &&
      catchupReport.rolesDigest === rolesConfig.rolesDigest &&
      catchupReport.publishedDigest === publishedReport.publishDigest;
    add('N07', 'M18 评测补同步门禁与角色表/发布结论绑定', ok,
      `status=${catchupReport.status} verify=${v.ok} reason=${v.reason || '-'}`);
    if (!ok) block('CATCHUP_GATE_INVALID:' + (v.reason || 'DRIFT'));
  }

  /* N08 真实数据缺口诚实披露，绝不自动升级 */
  const d = publishedReport.disclosure;
  const unattested = [];
  if (d.realHumanData !== true) unattested.push('real-human-annotations');
  if (d.realLLM !== true) unattested.push('real-llm-credentials');
  const admissionMode = admission ? (admission.judgeMode || (admission.provider && admission.provider.mode)) : null;
  const modeConsistent = !admission || !admission.judgeMode || !admission.provider ||
    admission.judgeMode === admission.provider.mode;
  const realLlmAttested = admission && admission.status === 'PASS' &&
    admission.provider && admission.provider.configured === true &&
    admissionMode === JUDGE_MODES.PINNED_LLM && modeConsistent;
  const upgradeAttempt = (d.realLLM === true && (publishedReport.status !== 'CALIBRATED_REAL_LLM' || !realLlmAttested)) ||
    (d.calibrationStatus === 'ATTESTED' && d.realHumanData !== true);
  add('N08', '真实数据缺口如实记账且无未授权披露升级', !upgradeAttempt,
    `publishedStatus=${publishedReport.status} judgeMode=${d.judgeMode} unattested=${unattested.join(',') || '无'}`);
  if (upgradeAttempt) block('UNATTESTED_DISCLOSURE_UPGRADE');
  if (unattested.length) warn('UNATTESTED_REAL_EVIDENCE:' + unattested.join(','));

  /* N09 评测门禁未降级 */
  const g = gateResults || {};
  const gatesOk = g.novaTests === true && g.llmProviderTests === true && g.independentRecompute === true;
  add('N09', '评测全量门禁与独立复算全绿', gatesOk,
    `nova=${g.novaTests === true} llm=${g.llmProviderTests === true} audit=${g.independentRecompute === true}`);
  if (!gatesOk) block('GATE_RELAXED');

  /* N10 在线状态与 C 署名交付缺口 */
  const online = Array.from(new Set(onlineActors));
  const onlineOk = online.length > 0 && online.every(a => ACTORS.includes(a) && (rolesConfig.activeActors || []).includes(a));
  const delivered = new Set(dDeliverables.map(d => String(d || '')));
  const REQUIRED_C = ['dev/audit/M0-M15-独立复算报告.md', 'dev/handoff/上线补同步清单.md:C'];
  const pendingDeliverables = REQUIRED_C.filter(p => {
    const key = p.split(':')[0];
    if (p.includes(':C')) return !catchupSignedBy.includes('C');
    return !delivered.has(key);
  });
  const signed = Array.from(new Set(catchupSignedBy));
  const signedOk = signed.every(a => ACTORS.includes(a));
  add('N10', '在线端合法、C 署名交付与补同步签收如实记账', onlineOk && signedOk,
    `online=${online.join(',') || '-'} signedBy=${signed.join(',') || '-'} pending=${pendingDeliverables.join(' | ') || '无'}`);
  if (!onlineOk) block('ONLINE_ACTORS_INVALID');
  if (!signedOk) block('CATCHUP_SIGNATURE_INVALID');

  const offline = (rolesConfig.activeActors || []).filter(a => !online.includes(a));
  const status = blockers.length ? 'EVAL_LEDGER_BLOCK'
    : pendingDeliverables.length === 0 && offline.length === 0 ? 'EVAL_CATCHUP_READY'
    : pendingDeliverables.length === 0 ? 'EVAL_ONLINE_CONTINUE' : 'EVAL_CATCHUP_PENDING';
  if (status === 'EVAL_CATCHUP_PENDING') warn('C_DELIVERABLES_PENDING:' + pendingDeliverables.join('|'));
  if (offline.length) warn('OFFLINE_ACTORS:' + offline.join(','));

  const body = {
    version: LEDGER_VERSION, status,
    rolesVersion: rolesConfig.version || null,
    rolesDigest: computedRolesDigest,
    milestoneCount: MILESTONES.length - missing.length,
    onlineActors: online, offlineActors: offline,
    publishedStatus: publishedReport.status,
    publishedDigest: publishedReport.publishDigest,
    judgeMode: d.judgeMode, realLLM: d.realLLM === true,
    unattested, catchupSignedBy: signed, pendingDeliverables,
    blockers, warnings, checks,
    note: String(note || '').slice(0, 200)
  };
  return { ...body, ledgerDigest: digestOf(body) };
}

export function verifyEvalLedger(report, opts = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(report)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { ledgerDigest, ...body } = report;
  if (digestOf(body) !== ledgerDigest) return { ok: false, reason: 'FAIL_LEDGER_TAMPER' };
  if (body.version !== LEDGER_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'EVAL_LEDGER_BLOCK' && !body.blockers.length) return { ok: false, reason: 'FAKE_LEDGER_BLOCK' };
  if (body.status !== 'EVAL_LEDGER_BLOCK' && body.blockers.length) return { ok: false, reason: 'FAKE_LEDGER_READY' };
  if (body.status === 'EVAL_CATCHUP_READY' && body.pendingDeliverables.length)
    return { ok: false, reason: 'FAKE_CATCHUP_READY' };
  if (body.realLLM === true && body.publishedStatus !== 'CALIBRATED_REAL_LLM')
    return { ok: false, reason: 'FAKE_REAL_LLM_CLAIM' };
  if (body.milestoneCount !== MILESTONES.length) return { ok: false, reason: 'INCOMPLETE_MILESTONES' };
  if (Object.keys(opts).length) {
    const rebuilt = evaluateEvalLedger(opts);
    if (rebuilt.ledgerDigest !== ledgerDigest) return { ok: false, reason: 'REPLAY_MISMATCH:LEDGER' };
  }
  return { ok: true, reason: null };
}

export function renderEvalLedgerMarkdown(report) {
  const v = verifyEvalLedger(report);
  if (!v.ok) throw new Error('评测全链总账校验失败: ' + v.reason);
  const lines = [
    '# NOVA M19 · 评测全链总账与诚实披露状态机',
    '',
    '- 结论：**' + report.status + '** ｜ 总账摘要：`' + report.ledgerDigest + '`',
    '- 角色表：`' + (report.rolesVersion || '-') + '`（`' + (report.rolesDigest || '-') + '`） ｜ 里程碑：' + report.milestoneCount + '/' + MILESTONES.length,
    '- 对外披露：`' + report.publishedStatus + '`（`' + report.publishedDigest + '`） ｜ 裁判：`' + report.judgeMode + '`',
    '- 未就绪真实证据：' + (report.unattested.join(', ') || '无'),
    '- 在线端：' + (report.onlineActors.join(' / ') || '-') + ' ｜ 离线端：' + (report.offlineActors.join(' / ') || '无'),
    '- 真实缺口：' + (report.pendingDeliverables.join(' | ') || '无'),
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
    lines.push('', '## 待补同步 / 告警', '');
    for (const w of report.warnings) lines.push('- ' + w);
  }
  if (report.note) lines.push('', '备注：' + report.note);
  return lines.join('\n') + '\n';
}
