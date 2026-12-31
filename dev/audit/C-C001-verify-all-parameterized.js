#!/usr/bin/env node
/* LOOM-0 / NOVA · M19 全链只读核验入口 —— C-001 参数化提案工作副本
 *
 * 本文件是 dev/handoff/verify-all.js 的 C-001 修复提案可运行副本，位于 C 写域（dev/audit/C-*.js），
 * 用于在改动 A 领地正式入口前实测验证。语义与正式版完全一致，仅做两处参数化：
 *   1. onlineActors：默认取 roles.json 的 activeActors（治理声明的现行在线组合），
 *      可用 --online-actors A,C,E,F 覆写；不再硬编码 ['A']。
 *   2. catchupSignedBy：默认从 dev/handoff/上线补同步清单.md 的「署名：X」行动态提取，
 *      可用 --catchup-signed-by B,F,C 覆写；不再硬编码 []。
 * 预留段「署名：待 C 本人确认」不匹配提取正则，不会被误计为签收。
 * 红线不变：纯只读、不推送、不发网络请求、不写凭据；--gates-pass 须由调用方在全部测试通过后显式传入。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const ACTORS = ['A', 'B', 'C', 'D', 'E', 'F'];
const argv = process.argv.slice(2);
const rootArg = argv.includes('--root') ? argv[argv.indexOf('--root') + 1] : null;
const gatesPass = argv.includes('--gates-pass');
function csvArg(name) {
  if (!argv.includes(name)) return null;
  const raw = argv[argv.indexOf(name) + 1] || '';
  return raw.split(/[,，\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
}
const onlineArg = csvArg('--online-actors');
const signedArg = csvArg('--catchup-signed-by');
const start = rootArg || process.cwd();
const ROOT = fs.existsSync(path.join(start, 'dev', 'loom0')) ? path.join(start, 'dev')
  : fs.existsSync(path.join(start, 'loom0')) ? start : null;

function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 12);
}
function readJson(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}
/* C-001：从补同步清单提取补同步签收方（仅匹配「署名：X」直接署名行；预留段不匹配） */
function parseCatchupSignatories(text) {
  const found = new Set();
  for (const m of text.matchAll(/署名[：:]\s*([A-F])\b/g)) found.add(m[1]);
  return ACTORS.filter(a => found.has(a));
}

(async () => {
  if (!ROOT) {
    console.error('FAIL_ROOT: 未找到 loom0/ 与 dev/loom0/，请用 --root 指向 dev 目录或其父目录');
    process.exit(2);
  }
  const loom = path.join(ROOT, 'loom0');
  const nova = path.join(ROOT, 'nova');
  const handoff = path.join(ROOT, 'handoff');
  const rows = [];
  const blockers = [];
  const add = (id, ok, detail) => {
    rows.push({ id, ok, detail });
    if (!ok) blockers.push(id + ':' + detail);
  };

  const M = Array.from({ length: 19 }, (_, i) => 'M' + i);
  const loomReports = M.map(id => ({ id, file: path.join(loom, id + '-验收报告.md') }));
  const novaReports = M.map(id => ({ id, file: path.join(nova, id + '-验收报告.md') }));
  const missLoom = loomReports.filter(r => !fs.existsSync(r.file)).map(r => r.id);
  const missNova = novaReports.filter(r => !fs.existsSync(r.file)).map(r => r.id);
  add('V01_LOOM_MILESTONES', missLoom.length === 0,
    `M0–M18 报告 ${19 - missLoom.length}/19 缺失=${missLoom.join(',') || '无'}`);
  add('V02_NOVA_MILESTONES', missNova.length === 0,
    `M0–M18 报告 ${19 - missNova.length}/19 缺失=${missNova.join(',') || '无'}`);

  const roles = readJson(path.join(handoff, 'roles.json'));
  const receipts = readJson(path.join(handoff, 'receipts.json'), []);
  const issues = readJson(path.join(handoff, 'issues.json'), []);
  const loomLedger = await import(pathToFileURL(path.join(loom, 'src', 'collabLedger.js')).href);
  const novaLedger = await import(pathToFileURL(path.join(nova, 'eval', 'evalLedger.js')).href);
  const { verifyReceiptChain } = await import(pathToFileURL(path.join(loom, 'src', 'collab.js')).href);

  const loomRolesDigest = roles ? loomLedger.rolesDigestOf(roles) : null;
  const novaRolesDigest = roles ? novaLedger.rolesDigestOf(roles) : null;
  const rolesOk = Boolean(roles) && roles.rolesDigest === loomRolesDigest && loomRolesDigest === novaRolesDigest;
  add('V03_ROLES_DIGEST', rolesOk,
    `version=${roles ? roles.version : '-'} digest=${loomRolesDigest ? loomRolesDigest.slice(0, 12) + '…' : '-'} 双端一致=${loomRolesDigest === novaRolesDigest}`);

  const tip = receipts.length ? receipts[receipts.length - 1].hash : null;
  const chainOk = receipts.length === 15 &&
    verifyReceiptChain(receipts, receipts[0] && receipts[0].boardDigest).ok &&
    receipts.every(r => r && (r.actor === 'A' || r.actor === 'B'));
  add('V04_RECEIPT_CHAIN', chainOk, `count=${receipts.length} tip=${tip || '-'}`);
  add('V05_ISSUES', Array.isArray(issues), `issues=${issues.length}`);

  const cAudit = path.join(ROOT, 'audit', 'M0-M15-独立复算报告.md');
  const cCatchup = path.join(handoff, '上线补同步清单.md');
  const cCatchupText = readText(cCatchup);
  const cReport = fs.existsSync(cAudit);
  const cSigned = /署名[：:]\s*C\b|`C`\s*签收|catchupSignedBy.*"C"/.test(cCatchupText);
  const pending = [];
  if (!cReport) pending.push('dev/audit/M0-M15-独立复算报告.md');
  if (!cSigned) pending.push('dev/handoff/上线补同步清单.md:C');
  const cAuditText = readText(cAudit);
  const cAuthOk = (!cReport || /\bC\b/.test(cAuditText)) && (!cSigned || /\bC\b/.test(cCatchupText));
  const fKeep = fs.existsSync(path.join(ROOT, 'tooling', 'F-A上线无缝核验.js')) ||
    fs.existsSync(path.join(ROOT, 'audit', 'F-A上线补同步总账.md'));
  add('V06_C_DELIVERABLES', cAuthOk && fKeep,
    `C 署名合规=${cAuthOk} 独立复算报告=${cReport} C 补同步签收=${cSigned} F 留档保留=${fKeep} 缺口=${pending.join(' | ') || '无'}`);

  /* C-001 参数化：onlineActors 默认取 roles.activeActors，catchupSignedBy 默认从清单提取，均可 CLI 覆写 */
  const catchupSignedBy = (signedArg || parseCatchupSignatories(cCatchupText)).filter(a => ACTORS.includes(a));
  const onlineActors = Array.from(new Set(
    (onlineArg || (roles && Array.isArray(roles.activeActors) ? roles.activeActors : []))
      .filter(a => ACTORS.includes(a))
  ));

  const gates = {
    loomTests: gatesPass, novaTests: gatesPass,
    llmProviderTests: gatesPass, independentRecompute: gatesPass
  };
  const milestones = M.map(id => ({
    id,
    status: fs.existsSync(path.join(loom, id + '-验收报告.md')) &&
      fs.existsSync(path.join(nova, id + '-验收报告.md')) ? 'PASS' : 'MISSING'
  }));
  const ledgerOpts = {
    rolesConfig: roles || {}, milestones, receiptChain: receipts,
    baselineReceiptTip: tip, issues, baselineIssueIds: [],
    gateResults: gates, onlineActors,
    dDeliverables: cReport ? ['dev/audit/M0-M15-独立复算报告.md'] : [],
    catchupSignedBy
  };
  const loomLedgerReport = loomLedger.evaluateCollabLedger(ledgerOpts);
  const loomVerify = loomLedger.verifyCollabLedger(loomLedgerReport);
  add('V07_LEDGER_SELF_VERIFY', loomVerify.ok, `verify=${loomVerify.ok} reason=${loomVerify.reason || '-'}`);
  add('V08_LEDGER_STATUS', loomLedgerReport.status !== 'LEDGER_BLOCK',
    `status=${loomLedgerReport.status} blockers=${loomLedgerReport.blockers.join(',') || '无'} online=${onlineActors.join(',') || '-'} signedBy=${catchupSignedBy.join(',') || '-'}`);

  const m16Text = readText(path.join(nova, 'M16-验收报告.md'));
  const m17Text = readText(path.join(nova, 'M17-验收报告.md'));
  const m18Text = readText(path.join(nova, 'M18-验收报告.md'));
  const disclosureOk = (m16Text + m17Text + m18Text).includes('PROXY_ONLY_DISCLOSED') &&
    m16Text.includes('当前生产态为 `PROXY_ONLY_DISCLOSED`') &&
    !m16Text.includes('当前生产态为 `CALIBRATED_REAL_LLM`');
  add('V09_NOVA_DISCLOSURE', disclosureOk,
    '生产态如实披露 PROXY_ONLY_DISCLOSED，未冒充真实 LLM 校准结论');

  const secretRe = /(Bearer\s+[A-Za-z0-9._-]+|NOVA_LLM_API_KEY\s*=\s*\S+)/i;
  const handoffTexts = fs.readdirSync(handoff).filter(f => f.endsWith('.json') || f.endsWith('.md'))
    .map(f => readText(path.join(handoff, f))).join('\n');
  add('V10_NO_SECRETS', !secretRe.test(handoffTexts), '交接目录无明文凭据');

  console.log('=== LOOM-0 / NOVA M19 全链只读核验（C-001 参数化提案副本） ===');
  console.log('ROOT=' + ROOT + ' gatesPass=' + gatesPass);
  console.log('ONLINE_ACTORS=' + onlineActors.join(',') + ' CATCHUP_SIGNED_BY=' + catchupSignedBy.join(','));
  for (const r of rows) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.id + ' | ' + r.detail);
  console.log('--- 总账状态 ---');
  console.log('LOOM_LEDGER=' + loomLedgerReport.status + ' digest=' + loomLedgerReport.ledgerDigest);
  console.log('PENDING_C=' + (pending.join(' | ') || '无'));
  console.log('WARNINGS=' + (loomLedgerReport.warnings.join(' | ') || '无'));
  if (gateResultsPassiveHint()) console.log('HINT=先跑双端 npm test 与独立复算，再传 --gates-pass');
  console.log(blockers.length ? 'LEDGER_SUMMARY=BLOCK' : pending.length ? 'LEDGER_SUMMARY=OK_WITH_PENDING' : 'LEDGER_SUMMARY=OK');
  process.exit(blockers.length ? 1 : 0);

  function gateResultsPassiveHint() { return !gatesPass; }
})().catch(e => {
  console.error('FAIL_RUNTIME: ' + e.message);
  process.exit(2);
});
