/* LOOM-0 · M19 全链协作总账与三方在线状态机
 * 把 M0–M18 的门禁证据、15 条真实回执、roles.json、issues.json、M16 发布包、
 * M17 持续巡检、M13/M18 诊断与上线补同步签收收束成可离线复验的总账。
 * 红线：纯函数、确定性、零 io/fetch、不输出凭据；
 *       绝不代签 D / 绝不把 A 补位复算表述为 D 的独立验收 / 绝不伪造三方签收。
 */
import crypto from 'node:crypto';
import { hash128 } from './fingerprint.js';
import { verifyReceiptChain } from './collab.js';
import { verifyPublishBundle } from './releasePublish.js';
import { verifyPostReleaseWatch } from './postReleaseWatch.js';
import { verifyDriftReport } from './collabDrift.js';
import { verifyCatchupReport } from './catchupGate.js';

export const LEDGER_VERSION = 'loom0-collab-ledger-1.0.0';
export const MILESTONES = Array.from({ length: 19 }, (_, i) => 'M' + i);
const ACTORS = ['A', 'B', 'C', 'D', 'E', 'F'];
const RECEIPT_ACTORS = new Set(['A', 'B']);
const PASS_STATUSES = new Set(['PASS', 'READY', 'RELEASE', 'ATTESTED', 'IN_SYNC', 'OK', 'PUBLISHED', 'HEALTHY']);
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

/* 组装 M0–M18 全链协作总账 */
export function evaluateCollabLedger({
  rolesConfig = null, milestones = [], receiptChain = null, baselineReceiptTip = null,
  issues = [], baselineIssueIds = [], publishBundle = null, postReleaseWatch = null,
  driftReport = null, catchupReport = null, gateResults = null,
  onlineActors = [], dDeliverables = [], catchupSignedBy = [], note = ''
} = {}) {
  const inputs = {
    rolesConfig, milestones, receiptChain, baselineReceiptTip, issues, baselineIssueIds,
    publishBundle, postReleaseWatch, driftReport, catchupReport, gateResults,
    onlineActors, dDeliverables, catchupSignedBy, note
  };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含凭据的全链协作总账');
  if (!rolesConfig || typeof rolesConfig !== 'object') throw new Error('roles.json 缺失，拒绝组装总账');
  if (!Array.isArray(milestones)) throw new Error('milestones 必须为数组');
  if (!Array.isArray(issues)) throw new Error('issues 必须为数组');
  if (!Array.isArray(dDeliverables)) throw new Error('dDeliverables 必须为数组');

  const blockers = [], warnings = [], checks = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };

  /* L01 M0–M18 里程碑证据齐全且无阻断 */
  const byId = new Map();
  for (const m of milestones) {
    if (m && m.id) byId.set(m.id, m);
  }
  const missing = MILESTONES.filter(id => !byId.has(id));
  const failed = milestones.filter(m => m && m.status && !PASS_STATUSES.has(m.status)).map(m => m.id + ':' + m.status);
  add('L01', 'M0–M18 全链里程碑证据齐全且无 FAIL/BLOCK', missing.length === 0 && failed.length === 0,
    `covered=${MILESTONES.length - missing.length}/${MILESTONES.length} missing=${missing.join(',') || '-'} failed=${failed.join(',') || '-'}`);
  if (missing.length) block('MILESTONES_MISSING:' + missing.join(','));
  if (failed.length) block('MILESTONES_FAILED:' + failed.join(','));

  /* L02 角色表摘要自洽与 liveness 策略 */
  const computedRolesDigest = rolesDigestOf(rolesConfig);
  const activeList = Array.isArray(rolesConfig.activeActors) ? rolesConfig.activeActors : [];
  const activeOk = activeList.length > 0 && new Set(activeList).size === activeList.length &&
    activeList.every(a => rolesConfig.roles && rolesConfig.roles[a]);
  const rolesOk = rolesConfig.rolesDigest === computedRolesDigest &&
    rolesConfig.liveness && rolesConfig.liveness.policy === 'ONLINE_CONTINUE_OFFLINE_CATCHUP' &&
    rolesConfig.liveness.noProxySignature === true && rolesConfig.liveness.noGateRelaxation === true &&
    activeOk;
  add('L02', '角色表版本/摘要与 liveness 不变量自洽', rolesOk,
    `version=${rolesConfig.version || '-'} digest=${computedRolesDigest.slice(0, 12)}… active=${(rolesConfig.activeActors || []).join(',')}`);
  if (!rolesOk) block('ROLES_DIGEST_DRIFT');

  /* L03 M9 回执链 */
  if (receiptChain !== null) {
    const bd = receiptChain.length && receiptChain[0].boardDigest;
    const v = verifyReceiptChain(receiptChain, bd);
    const actorsOk = receiptChain.every(r => r && RECEIPT_ACTORS.has(r.actor));
    const tip = receiptChain.length ? receiptChain[receiptChain.length - 1].hash : null;
    const ok = v.ok && actorsOk && receiptChain.length === 15 &&
      (!baselineReceiptTip || tip === baselineReceiptTip);
    add('L03', 'M9 15 条真实回执、无代签、末端未改写', ok,
      `count=${receiptChain.length} tip=${tip || '-'} verify=${v.ok}`);
    if (!v.ok || !actorsOk || receiptChain.length !== 15) block('RECEIPT_CHAIN_INVALID');
    if (baselineReceiptTip && tip !== baselineReceiptTip) block('RECEIPT_TIP_DRIFT');
  }

  /* L04 缺陷清单只追加、署名合规、阻断项闭环 */
  const ids = new Set(issues.map(i => i && i.id));
  const gone = baselineIssueIds.filter(id => !ids.has(id));
  const badReporters = issues.filter(i => i && !ACTORS.includes(i.reporter)).length;
  const openBlock = issues.filter(i => i && i.severity === 'block' && i.status !== 'closed' && i.status !== 'resolved').length;
  add('L04', '缺陷清单只追加、署名合规、阻断项闭环', gone.length === 0 && badReporters === 0 && openBlock === 0,
    `issues=${issues.length} deleted=${gone.length} badReporters=${badReporters} openBlock=${openBlock}`);
  if (gone.length) block('ISSUES_DELETED');
  if (badReporters) block('ISSUES_UNKNOWN_REPORTER');
  if (openBlock) block('OPEN_BLOCK_ISSUES');

  /* L05 M16 正式发布包 */
  if (publishBundle !== null) {
    const v = verifyPublishBundle(publishBundle);
    const ok = v.ok && publishBundle.status === 'PUBLISHED';
    add('L05', 'M16 正式发布包自洽且已签发', ok, `status=${publishBundle.status} verify=${v.ok} reason=${v.reason || '-'}`);
    if (!ok) block('PUBLISH_BUNDLE_INVALID:' + (v.reason || 'NOT_PUBLISHED'));
  }

  /* L06 M17 发布后持续巡检 */
  if (postReleaseWatch !== null) {
    const v = verifyPostReleaseWatch(postReleaseWatch);
    const bound = !publishBundle || postReleaseWatch.publishDigest === publishBundle.publishDigest;
    const ok = v.ok && bound && postReleaseWatch.status !== 'DRIFT_BLOCK';
    add('L06', 'M17 发布后线上只读取证巡检绑定有效', ok,
      `status=${postReleaseWatch.status} verify=${v.ok} bound=${bound} reason=${v.reason || '-'}`);
    if (!v.ok) block('POST_RELEASE_WATCH_INVALID:' + v.reason);
    else if (!bound) block('POST_RELEASE_WATCH_PUBLISH_DRIFT');
    else if (postReleaseWatch.status === 'WATCH_WITH_WARNINGS') warn('POST_RELEASE_WATCH_WARNINGS');
  }

  /* L07 M13 协作漂移报告 */
  if (driftReport !== null) {
    const v = verifyDriftReport(driftReport);
    const ok = v.ok && driftReport.status !== 'DRIFT_BLOCK';
    add('L07', 'M13 协作漂移报告未阻断', ok, `status=${driftReport.status} verify=${v.ok}`);
    if (!v.ok) block('DRIFT_REPORT_INVALID:' + v.reason);
    else if (driftReport.status === 'STALE') warn('DRIFT_STALE');
  }

  /* L08 M18 补同步门禁 */
  if (catchupReport !== null) {
    const v = verifyCatchupReport(catchupReport);
    const ok = v.ok && catchupReport.status !== 'CATCHUP_BLOCK' &&
      catchupReport.rolesDigest === rolesConfig.rolesDigest;
    add('L08', 'M18 补同步门禁有效且绑定当前角色表', ok,
      `status=${catchupReport.status} verify=${v.ok} reason=${v.reason || '-'}`);
    if (!ok) block('CATCHUP_GATE_INVALID:' + (v.reason || 'ROLES_DRIFT'));
  }

  /* L09 全量门禁未降级 */
  const g = gateResults || {};
  const gatesOk = g.loomTests === true && g.novaTests === true &&
    g.llmProviderTests === true && g.independentRecompute === true;
  add('L09', 'M0–M19 全量门禁与 A 补位独立复算全绿', gatesOk,
    `loom=${g.loomTests === true} nova=${g.novaTests === true} llm=${g.llmProviderTests === true} audit=${g.independentRecompute === true}`);
  if (!gatesOk) block('GATE_RELAXED');

  /* L10 在线状态与 D 署名交付缺口（如实列出，绝不伪造） */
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
  add('L10', '在线端合法、C 署名交付与补同步签收如实记账', onlineOk && signedOk,
    `online=${online.join(',') || '-'} signedBy=${signed.join(',') || '-'} pending=${pendingDeliverables.join(' | ') || '无'}`);
  if (!onlineOk) block('ONLINE_ACTORS_INVALID');
  if (!signedOk) block('CATCHUP_SIGNATURE_INVALID');

  const offline = (rolesConfig.activeActors || []).filter(a => !online.includes(a));
  const status = blockers.length ? 'LEDGER_BLOCK'
    : pendingDeliverables.length === 0 && offline.length === 0 ? 'CATCHUP_READY'
    : pendingDeliverables.length === 0 ? 'ONLINE_CONTINUE' : 'CATCHUP_PENDING';
  if (status === 'CATCHUP_PENDING') warn('C_DELIVERABLES_PENDING:' + pendingDeliverables.join('|'));
  if (offline.length) warn('OFFLINE_ACTORS:' + offline.join(','));

  const body = {
    version: LEDGER_VERSION, status,
    rolesVersion: rolesConfig.version || null,
    rolesDigest: computedRolesDigest,
    milestoneCount: MILESTONES.length - missing.length,
    onlineActors: online, offlineActors: offline,
    catchupSignedBy: signed, pendingDeliverables,
    blockers, warnings, checks,
    note: String(note || '').slice(0, 200)
  };
  return { ...body, ledgerDigest: digestOf(body) };
}

export function verifyCollabLedger(report, opts = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(report)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { ledgerDigest, ...body } = report;
  if (digestOf(body) !== ledgerDigest) return { ok: false, reason: 'FAIL_LEDGER_TAMPER' };
  if (body.version !== LEDGER_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'LEDGER_BLOCK' && !body.blockers.length) return { ok: false, reason: 'FAKE_LEDGER_BLOCK' };
  if (body.status !== 'LEDGER_BLOCK' && body.blockers.length) return { ok: false, reason: 'FAKE_LEDGER_READY' };
  if (body.status === 'CATCHUP_READY' && body.pendingDeliverables.length)
    return { ok: false, reason: 'FAKE_CATCHUP_READY' };
  if (body.milestoneCount !== MILESTONES.length) return { ok: false, reason: 'INCOMPLETE_MILESTONES' };
  if (Object.keys(opts).length) {
    const rebuilt = evaluateCollabLedger(opts);
    if (rebuilt.ledgerDigest !== ledgerDigest) return { ok: false, reason: 'REPLAY_MISMATCH:LEDGER' };
  }
  return { ok: true, reason: null };
}

export function renderLedgerMarkdown(report) {
  const v = verifyCollabLedger(report);
  if (!v.ok) throw new Error('全链协作总账校验失败: ' + v.reason);
  const lines = [
    '# LOOM-0 M19 · 全链协作总账与三方在线状态机',
    '',
    '- 结论：**' + report.status + '** ｜ 总账摘要：`' + report.ledgerDigest + '`',
    '- 角色表：`' + (report.rolesVersion || '-') + '`（`' + (report.rolesDigest || '-') + '`） ｜ 里程碑：' + report.milestoneCount + '/' + MILESTONES.length,
    '- 在线端：' + (report.onlineActors.join(' / ') || '-') + ' ｜ 离线端：' + (report.offlineActors.join(' / ') || '无'),
    '- 补同步签收：' + (report.catchupSignedBy.join(' / ') || '待补齐'),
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
