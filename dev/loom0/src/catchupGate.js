/* LOOM-0 · M18 掉线不停工与上线补同步门禁
 * 把 roles.json 的 liveness 策略变成可离线复验的结构化门禁：
 * 在线端按 writable 边界继续推进，不代签、不扩权、不降门禁；离线端上线后按补同步清单对齐。
 * 红线：纯函数、确定性、不读写文件、不发网络请求、不输出凭据；
 *       任何代签、越权、回执链改写、门禁未绿或远端领先未合并一律阻断。
 */
import { hash128 } from './fingerprint.js';
import { verifyReceiptChain } from './collab.js';

export const CATCHUP_VERSION = 'loom0-catchup-gate-1.0.0';
const ACTORS = ['A', 'B', 'C', 'D', 'E', 'F'];
const RECEIPT_ACTORS = new Set(['A', 'B']);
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

function cleanPrefix(entry) {
  return String(entry || '').replace(/（[^）]*）/g, '').trim();
}

function writableMatch(actor, path, roles) {
  const list = roles && roles[actor] && Array.isArray(roles[actor].writable) ? roles[actor].writable : [];
  const p = String(path || '');
  return list.some(raw => {
    const rule = cleanPrefix(raw);
    if (rule === p) return true;
    const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('^' + escaped.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*') + '$').test(p);
  });
}

function signatureViolation(actor, path, signedBy) {
  if (signedBy && signedBy !== actor) return 'PROXY_SIGNATURE';
  const p = String(path || '');
  const owner = /^dev\/audit\/([A-Z])-/.exec(p);
  if (owner && owner[1] !== actor) return 'AUDIT_SIGNATURE_OVERWRITE';
  if ((p.endsWith('M0-M16-独立复算报告.md') || p.endsWith('independent-recompute.js')) && actor !== 'A')
    return 'AUDIT_SIGNATURE_OVERWRITE';
  return null;
}

/* 组装掉线续作 / 上线补同步门禁报告 */
export function evaluateCatchup({
  rolesConfig = null, onlineActors = [], deliveries = [], receiptChain = null,
  baselineReceiptTip = null, issues = [], baselineIssueIds = [], gateResults = null,
  remoteAhead = false, merged = false, catchupSignedBy = [], note = ''
} = {}) {
  const inputs = { rolesConfig, onlineActors, deliveries, receiptChain, baselineReceiptTip, issues, baselineIssueIds, gateResults, catchupSignedBy, note };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含凭据的补同步门禁报告');
  if (!rolesConfig || typeof rolesConfig !== 'object') throw new Error('roles.json 缺失，拒绝补同步门禁');

  const liveness = rolesConfig.liveness || {};
  const active = Array.isArray(rolesConfig.activeActors) ? rolesConfig.activeActors : [];
  const roles = rolesConfig.roles || {};
  const blockers = [], warnings = [], checks = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };

  const policyOk = liveness.policy === 'ONLINE_CONTINUE_OFFLINE_CATCHUP' &&
    liveness.noWaitForOffline === true && liveness.noProxySignature === true &&
    liveness.noAuthorityExpansion === true && liveness.noGateRelaxation === true;
  add('C01', '角色表 liveness 策略与三条不变量', policyOk,
    `policy=${liveness.policy || '-'} rolesVersion=${rolesConfig.version || '-'}`);
  if (!policyOk) block('LIVENESS_POLICY_INVALID');

  const online = Array.from(new Set(onlineActors));
  const onlineOk = online.length > 0 && online.every(a => ACTORS.includes(a) && active.includes(a));
  add('C02', '在线端均为现役角色且至少一端在线', onlineOk, `online=${online.join(',') || '-'} active=${active.join(',')}`);
  if (!onlineOk) block('ONLINE_ACTORS_INVALID');
  const offline = active.filter(a => !online.includes(a));

  if (!Array.isArray(deliveries)) throw new Error('deliveries 必须为数组');
  let boundaryViolations = 0, proxyViolations = 0;
  for (const d of deliveries) {
    if (!d || typeof d !== 'object') { block('DELIVERY_INVALID'); continue; }
    if (!online.includes(d.actor)) { block('OFFLINE_ACTOR_DELIVERY:' + String(d.actor)); continue; }
    if (!writableMatch(d.actor, d.path, roles)) { boundaryViolations++; block('BOUNDARY_VIOLATION:' + d.path); }
    const sig = signatureViolation(d.actor, d.path, d.signedBy);
    if (sig) { proxyViolations++; block(sig + ':' + d.path); }
  }
  add('C03', '在线端产出均在 writable 边界内且无代签', boundaryViolations === 0 && proxyViolations === 0,
    `deliveries=${deliveries.length} boundaryViolations=${boundaryViolations} proxyViolations=${proxyViolations}`);

  if (receiptChain !== null) {
    const bd = receiptChain.length && receiptChain[0].boardDigest;
    const v = verifyReceiptChain(receiptChain, bd);
    const actorsOk = receiptChain.every(r => r && RECEIPT_ACTORS.has(r.actor));
    const tip = receiptChain.length ? receiptChain[receiptChain.length - 1].hash : null;
    const ok = v.ok && actorsOk && (!baselineReceiptTip || tip === baselineReceiptTip);
    add('C04', 'M9 回执链完整、无代签、末端未改写', ok,
      `count=${receiptChain.length} tip=${tip || '-'} verify=${v.ok}`);
    if (!v.ok || !actorsOk) block('RECEIPT_CHAIN_INVALID');
    if (baselineReceiptTip && tip !== baselineReceiptTip) block('RECEIPT_TIP_DRIFT');
  }

  if (!Array.isArray(issues)) throw new Error('issues 必须为数组');
  const ids = new Set(issues.map(i => i && i.id));
  const missing = baselineIssueIds.filter(id => !ids.has(id));
  const badReporters = issues.filter(i => i && !ACTORS.includes(i.reporter)).length;
  const openBlock = issues.filter(i => i && i.severity === 'block' && i.status !== 'closed' && i.status !== 'resolved').length;
  add('C05', '缺陷清单只追加、署名合规、阻断项闭环', missing.length === 0 && badReporters === 0 && openBlock === 0,
    `issues=${issues.length} missing=${missing.length} badReporters=${badReporters} openBlock=${openBlock}`);
  if (missing.length) block('ISSUES_DELETED');
  if (badReporters) block('ISSUES_UNKNOWN_REPORTER');
  if (openBlock) block('OPEN_BLOCK_ISSUES');

  const g = gateResults || {};
  const gatesOk = g.loomTests === true && g.novaTests === true &&
    g.llmProviderTests === true && g.independentRecompute === true;
  add('C06', '全量门禁未因掉线而降级', gatesOk,
    `loom=${g.loomTests === true} nova=${g.novaTests === true} llm=${g.llmProviderTests === true} audit=${g.independentRecompute === true}`);
  if (!gatesOk) block('GATE_RELAXED');

  const aheadOk = !remoteAhead || merged === true;
  add('C07', '远端领先保护与先拉后合', aheadOk, `remoteAhead=${remoteAhead} merged=${merged}`);
  if (!aheadOk) block('REMOTE_AHEAD_UNMERGED');

  const signed = Array.from(new Set(catchupSignedBy));
  const signedOk = signed.every(a => ACTORS.includes(a));
  add('C08', '上线补同步签收署名合法', signedOk, `signedBy=${signed.join(',') || '-'}`);
  if (!signedOk) block('CATCHUP_SIGNATURE_INVALID');
  if (offline.length && signed.length < offline.length)
    warn('OFFLINE_CATCHUP_PENDING:' + offline.filter(a => !signed.includes(a)).join(','));

  const status = blockers.length ? 'CATCHUP_BLOCK'
    : offline.length === 0 ? 'CATCHUP_READY' : 'OFFLINE_CONTINUE';
  const body = {
    version: CATCHUP_VERSION, status,
    rolesVersion: rolesConfig.version || null,
    rolesDigest: rolesConfig.rolesDigest || null,
    onlineActors: online, offlineActors: offline,
    deliveryCount: deliveries.length,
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
  if (!v.ok) throw new Error('补同步门禁报告校验失败: ' + v.reason);
  const lines = [
    '# LOOM-0 M18 · 掉线不停工与上线补同步门禁',
    '',
    '- 结论：**' + report.status + '** ｜ 摘要：`' + report.catchupDigest + '`',
    '- 在线端：' + (report.onlineActors.join(' / ') || '-') + ' ｜ 离线端：' + (report.offlineActors.join(' / ') || '无'),
    '- 角色表：`' + (report.rolesVersion || '-') + '`（`' + (report.rolesDigest || '-') + '`） ｜ 在线产出：' + report.deliveryCount + ' 项',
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
