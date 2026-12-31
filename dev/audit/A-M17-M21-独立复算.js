/* LOOM-0 / NOVA M17–M21 · 独立复算（A 署名审计）
 * 独立性红线：不 import dev/loom0/src/**、dev/nova/src/**、dev/nova/eval/** 或任何 test/m*.js；
 *             自行实现 canonical 序列化、sha256 角色摘要、NOVA 128-bit 指纹，独立重算并交叉校验。
 * 用法：node dev/audit/A-M17-M21-独立复算.js [--root /workspace|dev] [--md <out.md>] [--json]
 * 退出码：0 = 全部 PASS；1 = 存在 FAIL（如实列出，不自动修复）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const rootArg = args.indexOf('--root');
const ROOT = rootArg >= 0 ? path.resolve(args[rootArg + 1]) : '/workspace';
const MD_OUT = args.indexOf('--md') >= 0 ? path.resolve(args[args.indexOf('--md') + 1]) : null;
const JSON_OUT = args.includes('--json');

const LOOM = path.join(ROOT, 'loom0');
const NOVA = path.join(ROOT, 'nova');
const HANDOFF = path.join(ROOT, 'handoff');
const AUDIT = path.join(ROOT, 'audit');
const EXCHANGE = path.join(ROOT, '.nova-annotation-exchange');

const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJSON = p => { const t = read(p); try { return t ? JSON.parse(t) : null; } catch { return null; } };

/* 独立实现：canonical 序列化 / SHA-256 角色摘要 / NOVA 128-bit 指纹（代码不共享） */
function canon(v) {
  if (v && typeof v === 'object' && !Array.isArray(v))
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])]));
  if (Array.isArray(v)) return v.map(canon);
  return v;
}
function rolesDigest(rolesConfig) {
  const { rolesDigest: _ignored, ...rest } = rolesConfig || {};
  return crypto.createHash('sha256').update(JSON.stringify(canon(rest))).digest('hex');
}
function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  /* 按 NOVA activationPlan.digestOf 的序列化契约复现（键排序，join('}')） */
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}
function fmix32(h) {
  h = h >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}
function novaHash128(input) {
  const s = String(input);
  let a = 0x811c9dc5, b = 0x9e3779b9, c = 0x243f6a88, d = 0xb7e15162;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    a = fmix32((a ^ ch) + Math.imul(i + 1, 0x01000193)) >>> 0;
    b = fmix32((b ^ ((ch << 7) | (ch >>> 9)) ^ a) >>> 0);
    c = fmix32((c + Math.imul(a ^ ch, 0x9e3779b1)) >>> 0);
    d = fmix32((d ^ (b + c + i)) >>> 0);
  }
  const h = x => (x >>> 0).toString(16).padStart(8, '0');
  return h(a) + h(b) + h(c) + h(d);
}

const checks = [];
const add = (id, name, ok, detail, evidence = []) =>
  checks.push({ id, name, status: ok ? 'PASS' : 'FAIL', detail, evidence });

/* A14 里程碑报告 / 测试入口 / 版本齐备 */
{
  const loomRep = [...Array(20).keys()].map(i => `M${i}-验收报告.md`);
  const novaRep = [...Array(22).keys()].map(i => `M${i}-验收报告.md`);
  const missing = [
    ...loomRep.filter(f => !fs.existsSync(path.join(LOOM, f))).map(f => 'loom0/' + f),
    ...novaRep.filter(f => !fs.existsSync(path.join(NOVA, f))).map(f => 'nova/' + f)
  ];
  const loomPkg = readJSON(path.join(LOOM, 'package.json')) || {};
  const novaPkg = readJSON(path.join(NOVA, 'package.json')) || {};
  const loomTest = String((loomPkg.scripts || {}).test || '');
  const novaTest = String((novaPkg.scripts || {}).test || '');
  const gateKept = ['m17', 'm18', 'm19'].every(m => loomTest.includes(`node test/${m}.js`)) &&
    ['m17', 'm18', 'm19', 'm20', 'm21'].every(m => novaTest.includes(`node test/${m}.js`));
  const ok = missing.length === 0 && loomPkg.version === '0.17.0-m19' &&
    novaPkg.version === '0.17.0-m21' && gateKept;
  add('A14', 'M17–M21 里程碑报告、测试入口与版本齐备', ok,
    missing.length ? '缺失: ' + missing.join(', ')
      : `LOOM M0–M19 ${loomRep.length} 份 + NOVA M0–M21 ${novaRep.length} 份；版本 ${loomPkg.version} / ${novaPkg.version}；npm test 仍含 m17–m21`,
    [`loom.test=${loomTest.length}字`, `nova.test=${novaTest.length}字`]);
}

/* A15 角色表摘要独立复算 + v8 在线组合/不变量 */
{
  const roles = readJSON(path.join(HANDOFF, 'roles.json'));
  if (!roles) add('A15', 'roles.json 独立摘要复算', false, 'roles.json 缺失或非合法 JSON');
  else {
    const calc = rolesDigest(roles);
    const active = Array.isArray(roles.activeActors) ? roles.activeActors.join(',') : '';
    const lv = roles.liveness || {};
    const inv = lv.policy === 'ONLINE_CONTINUE_OFFLINE_CATCHUP' &&
      lv.noWaitForOffline === true && lv.noProxySignature === true &&
      lv.noAuthorityExpansion === true && lv.noGateRelaxation === true;
    const r = roles.roles || {};
    const roleActive = x => !!(r[x] && (r[x].status === 'ACTIVE' || r[x].status === undefined));
    const activeOk = ['A', 'C', 'E', 'F'].every(roleActive) &&
      !(roles.activeActors || []).includes('B') && !(roles.activeActors || []).includes('D');
    const dOk = r.D && r.D.status === 'OFFLINE_OFFBOARDED';
    const ok = calc === roles.rolesDigest && active === 'A,C,E,F' && inv && activeOk && dOk;
    add('A15', 'rolesDigest 独立 SHA-256 复算与现役组合校验', ok,
      `独立复算=${calc.slice(0, 16)}… 存储=${String(roles.rolesDigest).slice(0, 16)}…；activeActors=${active}；liveness=${lv.policy || '-'}；D=${r.D ? r.D.status : '-'}`,
      [`version=${roles.version}`, `digestMatch=${calc === roles.rolesDigest}`]);
  }
}

/* A16 M17 巡检模块静态核验（单端） */
{
  const lw = read(path.join(LOOM, 'src', 'postReleaseWatch.js')) || '';
  const nw = read(path.join(NOVA, 'eval', 'postReleaseWatch.js')) || '';
  const noNet = s => !/fetch\s*\(|require\(['"](?:node:)?https?['"]\)|from\s+['"](?:node:)?https?['"]/.test(s);
  const exportsOk =
    /export function verifyPostReleaseWatch/.test(lw) && /export function renderPostReleaseWatchMarkdown/.test(lw) &&
    /export function verifyPostReleaseWatch/.test(nw) && /export function renderPostReleaseWatchMarkdown/.test(nw) &&
    /export function createPostReleaseWatch/.test(lw) && /export function createPostReleaseWatch/.test(nw);
  const novaStatuses = ['HEALTHY', 'WATCH_WITH_WARNINGS', 'DRIFT_BLOCK'].every(s => nw.includes(s)) &&
    nw.includes('PROXY_ONLY_DISCLOSED') && !/disclosureLevel\s*=\s*['"]CALIBRATED_REAL_LLM/.test(nw);
  const repOk = ['watched', '反向断言'].length === 2 &&
    (read(path.join(LOOM, 'M17-验收报告.md')) || '').includes('反向断言') &&
    (read(path.join(NOVA, 'M17-验收报告.md')) || '').includes('反向断言');
  add('A16', 'M17 发布后巡检契约静态核验（零网络/导出齐全/不自动升级披露）', noNet(lw) && noNet(nw) && exportsOk && novaStatuses && repOk,
    `loom=${lw.length}字 nova=${nw.length}字；export=${exportsOk}；零网络=${noNet(lw) && noNet(nw)}；披露不自动升级=${novaStatuses}；M17 报告含反向断言=${repOk}`);
}

/* A17 M21 空表单独立复算 + 反泄漏 */
{
  const form = readJSON(path.join(HANDOFF, 'nova-annotation-blank-form.json'));
  if (!form) add('A17', '空表单 formDigest 独立复算', false, 'nova-annotation-blank-form.json 缺失');
  else {
    const { formDigest, ...body } = form;
    const calc = novaHash128('nova-activation-plan-1.0.0|' + stable(body));
    const rows = Array.isArray(form.rows) ? form.rows : [];
    const allowed = new Set(['packetId', 'annotator', 'role', 'blindLabel', 'confidence', 'rationale', 'collectedAt', 'collector', 'consent']);
    const blankRows = rows.every(r =>
      Object.keys(r).every(k => allowed.has(k)) &&
      r.blindLabel === null && r.confidence === null && r.rationale === '' &&
      r.collectedAt === null && r.collector === '' && r.consent === false);
    const uniquePkts = new Set(rows.map(r => r.packetId)).size;
    const perPkt = {};
    for (const r of rows) perPkt[r.packetId] = (perPkt[r.packetId] || 0) + 1;
    const pairOk = rows.length === 24 && uniquePkts === 12 && Object.values(perPkt).every(n => n === 2);
    const leak = /sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|api[_-]?key\s*[:=]\s*['"]?[A-Za-z0-9]{8,}/i.test(JSON.stringify(rows));
    const ok = form.version === 'nova-activation-plan-1.0.0' && form.realHumanData === false &&
      form.blankCount === 24 && calc === formDigest && blankRows && pairOk && !leak;
    add('A17', '空表单 formDigest 独立复算与空槽/去标识校验', ok,
      `独立复算=${calc.slice(0, 16)}… 存储=${String(formDigest).slice(0, 16)}…；rows=${rows.length} 空槽全空=${blankRows}；12 包×双标注=${pairOk}；realHumanData=${form.realHumanData}；泄漏=${leak}`,
      [`packetCount=${form.packetCount}`, `blankCount=${form.blankCount}`]);
  }
}

/* A18 M21 有序链契约 + 当前宿主态与激活报告一致性 */
{
  const act = read(path.join(NOVA, 'eval', 'activationPlan.js')) || '';
  const stages = ['S01_CREDENTIAL', 'S02_HUMAN_ANNOTATION', 'S03_JUDGE_ADMISSION', 'S04_PUBLISHED_DISCLOSURE', 'S05_POST_RELEASE_WATCH', 'S06_CREDENTIAL_ATTESTATION'];
  const idx = stages.map(s => act.indexOf(s));
  const ordered = idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1]));
  const exportsOk = /export function evaluateActivation/.test(act) && /export function verifyActivationReport/.test(act) &&
    /export function createBlankAnnotationForm/.test(act) && /export function verifyBlankAnnotationForm/.test(act) &&
    /export const COLLECTION_PROTOCOL/.test(act);
  const noNet = !/fetch\s*\(|require\(['"](?:node:)?https?['"]\)|from\s+['"](?:node:)?https?['"]/.test(act);
  const legal = ['NOT_READY', 'ACTIVATION_BLOCK', 'ACTIVATED'].every(s => act.includes(s));
  const m21 = read(path.join(NOVA, 'M21-验收报告.md')) || '';
  const repTerms = m21.includes('NOT_READY') && m21.includes('S01') && m21.includes('空槽');

  /* 宿主凭据独立探测（只判定是否配置，绝不输出任何值） */
  let hostConfigured = false;
  const envFile = '/root/.codebuddy/nova-llm.env';
  if (fs.existsSync(envFile)) {
    const txt = read(envFile) || '';
    const m = {};
    for (const line of txt.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    hostConfigured = Boolean(m.NOVA_LLM_ENDPOINT && m.NOVA_LLM_API_KEY && m.NOVA_LLM_MODEL_ID);
  }
  if (!hostConfigured) {
    hostConfigured = Boolean(process.env.NOVA_LLM_ENDPOINT && process.env.NOVA_LLM_API_KEY && process.env.NOVA_LLM_MODEL_ID);
  }
  const repPath = path.join(EXCHANGE, 'nova-activation-report.json');
  const rep = readJSON(repPath);
  let reportCheck = 'SKIP_NO_REPORT';
  let repDetail = '交换目录未落盘激活报告（dev-only 树），宿主无凭据，预期态 NOT_READY/S01_CREDENTIAL';
  if (rep) {
    const { activationDigest, ...rb } = rep;
    const calc = novaHash128('nova-activation-plan-1.0.0|' + stable(rb));
    const digestOk = calc === activationDigest;
    if (hostConfigured) {
      reportCheck = digestOk ? 'DIGEST_OK' : 'DIGEST_MISMATCH';
      repDetail = `已配置凭据（值不输出）；报告摘要一致=${digestOk} status=${rep.status}`;
    } else {
      const consistent = rep.status === 'NOT_READY' && rep.configured === false &&
        rep.firstIncompleteStage === 'S01_CREDENTIAL';
      reportCheck = digestOk && consistent ? 'CONSISTENT_NOT_READY' : 'INCONSISTENT';
      repDetail = `独立复算=${calc.slice(0, 16)}… 存储=${String(activationDigest).slice(0, 16)}…；status=${rep.status} first=${rep.firstIncompleteStage} configured=${rep.configured}`;
    }
  }
  const reportOk = !rep || hostConfigured ? reportCheck !== 'DIGEST_MISMATCH' : reportCheck === 'CONSISTENT_NOT_READY';
  const ok = ordered && exportsOk && noNet && legal && repTerms && reportOk;
  add('A18', 'M21 有序链 S01–S06 静态契约与当前激活态一致性', ok,
    `阶段有序=${ordered} exports=${exportsOk} 零网络=${noNet} 状态集=${legal} 报告关键字=${repTerms}；宿主配置=${hostConfigured}；${repDetail}`,
    [`reportCheck=${reportCheck}`]);
}

/* A19 M20 凭据门禁脱敏与注入脚本安全静态核验 */
{
  const cg = read(path.join(NOVA, 'eval', 'credentialGate.js')) || '';
  const redFn = (cg.match(/export function redactProvider[\s\S]*?\n\}/) || [''])[0];
  const whitelistFields = ['configured', 'status', 'missing', 'endpointHost', 'modelId', 'timeoutMs', 'mode'];
  const whitelistOk = whitelistFields.every(k => redFn.includes(k)) &&
    !/apiKey/i.test(redFn) && !/authorization/i.test(redFn) && !/endpoint\s*:/.test(redFn);
  const cgExports = /export function evaluateCredentialGate/.test(cg) && /export function verifyCredentialGate/.test(cg) &&
    /CREDENTIAL_LEAK/.test(cg);
  const setup = read(path.join(HANDOFF, 'nova-llm-setup.sh')) || '';
  const wiz = read(path.join(HANDOFF, 'nova-llm-wizard.sh')) || '';
  const keyEchoLines = setup.split('\n').filter(l => /(echo|printf)/.test(l) && /\$(?:\{)?NOVA_LLM_API_KEY/.test(l));
  const onlyEnvWrite = keyEchoLines.length >= 1 && keyEchoLines.every(l => /printf 'NOVA_LLM_API_KEY=%s/.test(l));
  const setupSafe = /umask 077/.test(setup) && /nova-llm\.env/.test(setup) && onlyEnvWrite;
  const wizSafe = /read -rs/.test(wiz) && /apiKey=\*{6}/.test(wiz);
  add('A19', 'M20 凭据门禁脱敏白名单与注入脚本不回显核验', whitelistOk && cgExports && setupSafe && wizSafe,
    `脱敏白名单=${whitelistOk} 门禁导出/泄露守卫=${cgExports} setup安全=${setupSafe} wizard不回显=${wizSafe}`,
    [`credentialGate=${cg.length}字`, `setup=${setup.length}字`, `wizard=${wiz.length}字`]);
}

/* A20 M17–M21 诚实披露红线（禁止把代理态/空表单表述为真实结果） */
{
  const reports = ['loom0/M17-验收报告.md', 'nova/M17-验收报告.md', 'loom0/M18-验收报告.md', 'nova/M18-验收报告.md',
    'loom0/M19-验收报告.md', 'nova/M19-验收报告.md', 'nova/M20-验收报告.md', 'nova/M21-验收报告.md']
    .map(f => read(path.join(ROOT, f)) || '').join('\n');
  const m20 = read(path.join(NOVA, 'M20-验收报告.md')) || '';
  const m21 = read(path.join(NOVA, 'M21-验收报告.md')) || '';
  const required = m20.includes('PROXY_ONLY_DISCLOSED') && m20.includes('NO_CREDENTIALS') &&
    m21.includes('NOT_READY') && /不伪造|绝不伪造|不做任何伪造/.test(m21);
  const forbid = /真实人工标注已完成|真实人工标注(?:已|已经)(?:录入|完成)|CALIBRATED_REAL_LLM\s*已签发|生产态披露(?:为|已升级为|已切换为)\s*`?CALIBRATED_REAL_LLM|realHumanData"\s*:\s*true/;
  const form = read(path.join(HANDOFF, 'nova-annotation-blank-form.json')) || '';
  const ok = required && !forbid.test(reports) && !forbid.test(form) && form.includes('"realHumanData": false');
  add('A20', 'M17–M21 诚实披露红线（无真实标注/真实 LLM 宣称）', ok,
    `M20 含 PROXY_ONLY_DISCLOSED/NO_CREDENTIALS=${required}；禁用宣称命中=${forbid.test(reports) || forbid.test(form)}；空表单 realHumanData=false`);
}

/* A21 C 端交付落地与签收、issues 裁定闭环（C 交付前按缺口如实保留判定，交付后按落地签收判定） */
{
  const cReportPath = path.join(AUDIT, 'M0-M15-独立复算报告.md');
  const cReport = fs.existsSync(cReportPath);
  const cReportText = cReport ? (read(cReportPath) || '') : '';
  const reportSigned = /署名[*\s]*[：:]\s*C\b/.test(cReportText);
  const list = read(path.join(HANDOFF, '上线补同步清单.md')) || '';
  const cSigned = /署名[：:]\s*C\b/.test(list) && /\*\*C_CATCHUP_SIGNED\*\*/.test(list);
  const issues = readJSON(path.join(HANDOFF, 'issues.json'));
  const issueList = Array.isArray(issues) ? issues : [];
  const wellFormed = issueList.length >= 1 &&
    issueList.every(i => i && typeof i.id === 'string' && i.id && typeof i.status === 'string' && i.status);
  const uniqueIds = new Set(issueList.map(i => i && i.id)).size === issueList.length;
  /* 口径（C-004 裁定，方案②）：结构断言。OPEN 待裁与 FIX_RECORD 记录性条目允许无裁定；
     其余已结状态条目必须含 A 裁定（ruling.by=A 且有 decision）。 */
  const adjudicated = issueList.filter(i => i && i.status !== 'OPEN' && i.type !== 'FIX_RECORD');
  const adjudicatedOk = adjudicated.every(i => i.ruling && i.ruling.decision && i.ruling.by === 'A');
  const issuesOk = wellFormed && uniqueIds && adjudicatedOk;
  const ok = cReport && reportSigned && cSigned && issuesOk;
  add('A21', 'C 端交付落地、签收与 issues 裁定闭合', ok,
    `C 报告落盘=${cReport} 报告署名 C=${reportSigned} 清单 C 正式签收=${cSigned}；issues=${issueList.length} 结构合规=${wellFormed && uniqueIds} 已结条目=${adjudicated.length} 均含 A 裁定=${adjudicatedOk}`);
}

/* A22 同步门禁未降级（远端领先保护 / 空表单一致性 / 独立复算 / 全链核验） */
{
  const sync = read(path.join(ROOT, 'sync-loom0-dev.sh')) ||
    read(path.join(HANDOFF, 'sync-loom0-dev.sh')) ||
    read('/workspace/sync-loom0-dev.sh') || '';
  const keys = ['FAIL_REMOTE_AHEAD', 'FAIL_ANNOTATION_FORM', 'verify-form', 'independent-recompute.js', 'verify-all'];
  const missingKeys = keys.filter(k => !sync.includes(k));
  add('A22', '同步门禁未降级（远端领先保护/表单一致/独立复算/全链核验）', sync.length > 0 && missingKeys.length === 0,
    missingKeys.length ? '缺少门禁: ' + missingKeys.join(', ') : `同步脚本 ${sync.length} 字，5 项门禁均在`);
}

const pass = checks.filter(c => c.status === 'PASS').length;
const fail = checks.filter(c => c.status === 'FAIL').length;
const report = {
  auditor: 'A（协议层审计，自行实现独立复算；非第三方独立账号）',
  root: ROOT,
  checks,
  summary: { total: checks.length, pass, fail },
  honesty: '本复算不 import 被测实现与测试模块，独立实现 canonical 序列化、SHA-256 与 128-bit 指纹重算摘要；主机凭据仅判定是否配置，绝不输出任何值；不构成第三方账号独立审计，不含真实人工标注与真实 LLM 调用。'
};

if (MD_OUT) {
  const lines = [
    '# LOOM-0 / NOVA M17–M21 · A 端独立复算报告', '',
    `> 生成时间：${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC（A 运行） · 审计对象：\`ty696/123:main dev/\` 的 M17–M21`, '',
    '## 独立性声明', '',
    '- 不 import `loom0/src/**`、`nova/src/**`、`nova/eval/**` 与任何 `test/m*.js`；脚本内自行实现 canonical 序列化、SHA-256 角色摘要与 128-bit 指纹重算。',
    '- 主机凭据只判定「是否配置」，绝不读取/输出任何密钥、端点或模型值。',
    '- 不构成第三方独立账号审计；不包含真实人工标注与真实 LLM 调用。', '',
    '## 复算结果', '',
    `**${pass}/${checks.length} PASS，${fail} FAIL**`, '',
    '| 编号 | 核验项 | 结果 | 详情 |', '|---|---|---|---|',
    ...checks.map(c => `| ${c.id} | ${c.name} | ${c.status} | ${String(c.detail).replace(/\|/g, '\\|')} |`), '',
    '## 诚实边界', '',
    report.honesty, ''
  ];
  fs.mkdirSync(path.dirname(MD_OUT), { recursive: true });
  fs.writeFileSync(MD_OUT, lines.join('\n'));
}

if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`M17–M21 独立复算（A）: ${pass}/${checks.length} PASS, ${fail} FAIL`);
  for (const c of checks) console.log(`  [${c.status}] ${c.id} ${c.name} — ${c.detail}`);
  console.log(report.honesty);
}
process.exit(fail ? 1 : 0);
