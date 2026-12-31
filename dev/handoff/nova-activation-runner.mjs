#!/usr/bin/env node
/* NOVA M21 生产态激活推进器（A 署名，2026-12-31）
 * 只做一件事：按有序链 S01→S06 读取当前真实证据（凭据脱敏视图 + 交换目录中的各阶段产物），
 * 调用 M21 evaluateActivation 生成并可复核激活报告（JSON + Markdown），输出卡点与下一步。
 * 红线：
 *   - 不发起网络请求、不写凭据、不打印密钥；只读取 <用户主目录>/.codebuddy/nova-llm.env 或现成环境变量；
 *   - 不伪造、不补齐任何证据；缺失阶段如实报 PENDING（报告为 NOT_READY / ACTIVATION_BLOCK）；
 *   - 产物只写交换目录（缺省 .nova-annotation-exchange/），不写入 dev/ 权威源。
 * 用法（root 缺省为脚本上两级目录 = 含 nova/ 的 dev 根）：
 *   node handoff/nova-activation-runner.mjs [--root <dir>] [--exchange <dir>]
 *        [--llm-env-file <path>] [--import-report <json>] [--admission <json>]
 *        [--published <json>] [--watch <json>] [--credential-gate <json>] [--eval-ledger <json>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
function opt(name, dflt = null) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
}
const ROOT = path.resolve(opt('--root', path.join(__dirname, '..')));
const EXCH = path.resolve(opt('--exchange', path.join(ROOT, '.nova-annotation-exchange')));
const ENV_FILE = path.resolve(opt('--llm-env-file', path.join(os.homedir(), '.codebuddy', 'nova-llm.env')));

if (!fs.existsSync(path.join(ROOT, 'nova', 'eval', 'activationPlan.js'))) {
  console.error('FAIL: --root 不是含 nova/ 的 dev 根目录: ' + ROOT);
  process.exit(2);
}
const imp = p => import(pathToFileURL(path.join(ROOT, 'nova', p)).href);

/* 解析 KEY='VALUE' 形式的凭据文件；只接受 NOVA_LLM_* 键，值不回显 */
function readEnvFile(p) {
  const env = {};
  if (!fs.existsSync(p)) return { env, exists: false };
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    if (!/^NOVA_LLM_[A-Z0-9_]+$/.test(k)) continue;
    let v = t.slice(i + 1).trim();
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
      v = v.slice(1, -1).replace(/'\\''/g, "'");
    } else if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
      v = v.slice(1, -1);
    }
    env[k] = v;
  }
  return { env, exists: true };
}

function readJsonIfExists(p) {
  if (!p || !fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { return { __parseError: e.message }; }
}

const { readLlmConfig } = await imp('server/llmProvider.js');
const { redactProvider } = await imp('eval/credentialGate.js');
const { evaluateActivation, verifyActivationReport, renderActivationMarkdown } = await imp('eval/activationPlan.js');

const loaded = readEnvFile(ENV_FILE);
const env = { ...loaded.env };
for (const k of ['NOVA_LLM_ENDPOINT', 'NOVA_LLM_API_KEY', 'NOVA_LLM_MODEL_ID', 'NOVA_LLM_TIMEOUT_MS']) {
  if (!env[k] && process.env[k]) env[k] = process.env[k];
}
const config = readLlmConfig(env);
const provider = redactProvider(config);

const evidenceSpec = [
  ['importReport', '--import-report', 'nova-annotation-import-report.json'],
  ['admission', '--admission', 'nova-judge-admission.json'],
  ['publishedReport', '--published', 'nova-published-eval-report.json'],
  ['watch', '--watch', 'nova-post-release-watch.json'],
  ['credentialGate', '--credential-gate', 'nova-credential-gate.json'],
  ['evalLedger', '--eval-ledger', 'nova-eval-ledger.json']
];
const evidence = {};
const evidenceState = {};
const parseErrors = [];
for (const [key, flag, defName] of evidenceSpec) {
  const p = path.resolve(opt(flag, path.join(EXCH, defName)));
  const obj = readJsonIfExists(p);
  if (obj && obj.__parseError) parseErrors.push(p + ': ' + obj.__parseError);
  evidence[key] = obj && !obj.__parseError ? obj : null;
  evidenceState[key] = { path: p, present: Boolean(obj && !obj.__parseError) };
}

const report = evaluateActivation({ provider, ...evidence, note: 'A 端激活推进器读取当前真实证据' });
const verified = verifyActivationReport(report);

const hints = {
  S01_CREDENTIAL: '运行 bash handoff/nova-llm-wizard.sh 录入真实三项（或 --from-file 导入 600 文件）；随后 bash handoff/nova-llm-setup.sh probe 验证',
  S02_HUMAN_ANNOTATION: '两位真实标注者用 .nova-annotation-exchange/annotate-annotator-{a,b}.html 填写并导出 → merge → collect（可 --scores 补 B 轨）',
  S03_JUDGE_ADMISSION: '用真实 createLlmProvider() 跑评审并经 M15 auditJudgeAdmission 产出 nova-judge-admission.json',
  S04_PUBLISHED_DISCLOSURE: '经 M16 createPublishedEvalReport 重签 CALIBRATED_REAL_LLM 产出 nova-published-eval-report.json',
  S05_POST_RELEASE_WATCH: '经 M17 createPostReleaseWatch 绑定最新发布摘要巡检，产出 nova-post-release-watch.json',
  S06_CREDENTIAL_ATTESTATION: '经 M20 evaluateCredentialGate 与 M19 evaluateEvalLedger 产出一致性证据（nova-credential-gate.json / nova-eval-ledger.json）'
};
const pendingStages = report.checks.filter(c => !c.ok).map(c => c.id);
const hintsForPending = Object.fromEntries(
  Object.entries(hints).filter(([stage]) => report.checks.some(c => !c.ok && stage.startsWith(c.id)))
);

fs.mkdirSync(EXCH, { recursive: true });
const outJson = path.join(EXCH, 'nova-activation-report.json');
const outMd = path.join(EXCH, 'nova-activation-report.md');
fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n');
const md = renderActivationMarkdown(report).trimEnd() + '\n\n## 推进器读取的证据与提示\n\n'
  + '- 凭据文件：' + (loaded.exists ? '存在（已脱敏读取）' : '不存在') + ' ｜ configured=' + provider.configured + ' ｜ status=' + provider.status + '\n'
  + evidenceSpec.map(([key]) => '- ' + key + '：' + (evidenceState[key].present ? evidenceState[key].path : '缺失（' + evidenceState[key].path + '）')).join('\n') + '\n'
  + '\n### 待办阶段提示\n\n'
  + Object.entries(hintsForPending).map(([k, v]) => '- **' + k + '**：' + v).join('\n') + '\n';
fs.writeFileSync(outMd, md);

console.log(JSON.stringify({
  status: report.status,
  configured: report.configured,
  firstIncompleteStage: report.firstIncompleteStage,
  pendingStages,
  blockers: report.blockers,
  nextSteps: report.nextSteps,
  activationDigest: report.activationDigest,
  reportVerified: verified.ok,
  evidence: evidenceState,
  hints: hintsForPending,
  reportJson: outJson,
  reportMd: outMd
}, null, 2));
process.exit(verified.ok && parseErrors.length === 0 ? 0 : 1);
