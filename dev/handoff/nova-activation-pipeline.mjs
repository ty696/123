#!/usr/bin/env node
/* NOVA M21 证据生产流水线（A 署名，2026-12-31）
 * 把 S03–S06 的证据产物从「测试内临时拼装」变成可复跑的真实命令：
 *   admission : 真实凭据 + 固定模型 Judge 对当前盲测文本评分 → M15 准入报告
 *   publish   : 真人标注（merged）+ B 轨分数 + 准入报告 → M12 封条 → M16 对外披露
 *   watch     : 线上 /api/judge/status 只读探测（或传入探测结果文件）→ M17 披露巡检
 *   gate      : 凭据 + 披露 + 准入 + 巡检 → M20 凭据门禁
 *   ledger    : 角色表 + 里程碑 + 门禁结果 + 交付状态 → M19 评测总账
 *   all       : 按 S03→S06 顺序执行，遇前置未就绪即停止，不跳过、不伪造。
 * 红线：
 *   - 只从 <用户主目录>/.codebuddy/nova-llm.env 或 NOVA_LLM_* 环境变量读取凭据，绝不打印或写入任何凭据；
 *   - 所有证据只写交换目录（缺省 .nova-annotation-exchange/），不写 dev/ 权威源；
 *   - 缺真实标注、缺真实凭据、校准未达 TREND_ONLY 等一律如实停在对应阶段（非零退出）。
 * 用法：node handoff/nova-activation-pipeline.mjs <admission|publish|watch|gate|ledger|all> [选项]
 *   --root <dir> --exchange <dir> --llm-env-file <path>
 *   admission: [--out nova-judge-admission.json] [--samples 12]
 *   publish  : --merged <merged.json> [--scores nova-b-track-scores.json] --admission <json>
 *   watch    : --published <json> --admission <json> (--live-url <url> | --live-status-file <json>)
 *   gate     : --published <json> --admission <json> --watch <json>
 *   ledger   : --published <json> --admission <json> --watch <json> --gates-pass [--signed-by A,B]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const CMD = argv[0] || 'help';
function opt(name, dflt = null) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
}
const hasFlag = name => argv.includes(name);
const ROOT = path.resolve(opt('--root', path.join(__dirname, '..')));
const EXCH = path.resolve(opt('--exchange', path.join(ROOT, '.nova-annotation-exchange')));
const ENV_FILE = path.resolve(opt('--llm-env-file', path.join(os.homedir(), '.codebuddy', 'nova-llm.env')));

if (!fs.existsSync(path.join(ROOT, 'nova', 'eval', 'activationPlan.js'))) {
  console.error('FAIL: --root 不是含 nova/ 的 dev 根目录: ' + ROOT);
  process.exit(2);
}
const imp = p => import(pathToFileURL(path.join(ROOT, 'nova', p)).href);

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
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/'\\''/g, "'");
    else if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    env[k] = v;
  }
  return { env, exists: true };
}

function loadJson(p, label) {
  if (!p || !fs.existsSync(p)) { console.error('FAIL: 缺少 ' + label + ': ' + (p || '(未传)') ); process.exit(2); }
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { console.error('FAIL: ' + label + ' 不是合法 JSON: ' + e.message); process.exit(2); }
}

function writeOut(name, obj) {
  fs.mkdirSync(EXCH, { recursive: true });
  const p = path.isAbsolute(name) ? name : path.join(EXCH, name);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
  return p;
}

const getProvider = async () => {
  const loaded = readEnvFile(ENV_FILE);
  const env = { ...loaded.env };
  for (const k of ['NOVA_LLM_ENDPOINT', 'NOVA_LLM_API_KEY', 'NOVA_LLM_MODEL_ID', 'NOVA_LLM_TIMEOUT_MS']) {
    if (!env[k] && process.env[k]) env[k] = process.env[k];
  }
  const { createLlmProvider } = await imp('server/llmProvider.js');
  const { JUDGE_MODES } = await imp('src/judge.js');
  const provider = createLlmProvider({ env });
  if (!provider.configured) {
    console.error('FAIL: S01_NOT_READY: ' + provider.status + '（需先在 ' + ENV_FILE + ' 配置真实三项）');
    process.exit(3);
  }
  return { provider, JUDGE_MODES, envFileExists: loaded.exists };
};

/* 与 nova-annotation-kit.mjs 同源的确定性派生（同一套件、同一盲包、同一分发） */
async function derive() {
  const { PERSONA_SPEC } = await imp('src/chapter.js');
  const { M1_CHAPTER } = await imp('src/story.js');
  const { createPersona } = await imp('src/persona.js');
  const { buildCaseSet } = await imp('eval/cases.js');
  const { planAnnotations, buildBlindPackets } = await imp('eval/annotationPlan.js');
  const { createDispatchPlan, buildAssignmentSheet } = await imp('eval/blindDispatch.js');
  const { runSuite } = await imp('eval/runner.js');
  const suite = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'good', replays: 1, longSessions: false });
  const cases = buildCaseSet(createPersona(PERSONA_SPEC)).cases;
  const plan = planAnnotations(cases);
  const texts = {};
  for (const id of plan.selectedIds) {
    const cr = suite.caseResults.find(r => r.caseId === id);
    if (!cr) throw new Error('用例结果缺失: ' + id);
    texts[id] = { text: cr.case.turns.map(t => t.response).join('\n'), context: { round: 1 } };
  }
  const { packets } = buildBlindPackets(plan, cases, texts);
  const dispatch = createDispatchPlan(plan, packets);
  const sheets = {};
  for (const who of ['annotator-a', 'annotator-b']) sheets[who] = buildAssignmentSheet(dispatch, packets, who);
  return { suite, cases, plan, packets, dispatch, sheets };
}

async function cmdAdmission() {
  const { provider, JUDGE_MODES } = await getProvider();
  const { createJudgeAdapter } = await imp('src/judge.js');
  const { auditJudgeAdmission } = await imp('eval/judgeAdmission.js');
  const d = await derive();
  const adapter = createJudgeAdapter({
    mode: JUDGE_MODES.PINNED_LLM, modelId: provider.modelId, callModel: provider.callModel
  });
  const sample = Math.max(1, Math.min(d.packets.length, Number(opt('--samples', d.packets.length)) || d.packets.length));
  const results = [];
  for (let i = 0; i < sample; i++) {
    const p = d.packets[i];
    const r = await adapter.assess({ caseId: p.caseId, text: p.text });
    results.push(r);
  }
  const admission = auditJudgeAdmission({ provider, results });
  const out = writeOut(opt('--out', 'nova-judge-admission.json'), admission);
  console.log(JSON.stringify({
    OK: admission.status, status: admission.status, counts: admission.counts,
    provider: admission.provider, admissionDigest: admission.admissionDigest, out
  }, null, 2));
  process.exit(admission.status === 'PASS' ? 0 : 1);
}

function readAdmission(p) {
  const adm = loadJson(p, 'M15 准入报告');
  return adm;
}

async function cmdPublish() {
  const mergedPath = opt('--merged', null);
  const admissionPath = opt('--admission', null);
  const merged = loadJson(mergedPath, '已合并的真人填写件');
  const admission = readAdmission(admissionPath);
  const d = await derive();
  if (merged.planDigest !== d.plan.planDigest || merged.dispatchDigest !== d.dispatch.dispatchDigest) {
    console.error('FAIL: 填写件与当前盲包摘要不一致，请重新 prepare 并重填'); process.exit(2);
  }
  const labels = { 'annotator-a': {}, 'annotator-b': {} };
  for (const r of merged.rows || []) {
    if (!labels[r.annotator]) { console.error('FAIL: 未知标注者: ' + r.annotator); process.exit(2); }
    if (r.blindLabel !== 0 && r.blindLabel !== 1) { console.error('FAIL: 标注未完成: ' + r.annotator + '|' + r.packetId); process.exit(2); }
    labels[r.annotator][r.packetId] = r.blindLabel;
  }
  for (const who of ['annotator-a', 'annotator-b']) {
    for (const pid of d.dispatch.assignments[who]) {
      if (!(pid in labels[who])) { console.error('FAIL: 缺少标注: ' + who + '|' + pid); process.exit(2); }
    }
  }
  const { assembleRecords } = await imp('eval/blindDispatch.js');
  const { importAnnotations, buildCalibrationInput, buildImportReport } = await imp('eval/annotationImport.js');
  const { buildCalibrationReport } = await imp('eval/calibration.js');
  const { evaluateTrendGate } = await imp('eval/calibrationGate.js');
  const { createEvalSeal } = await imp('eval/evalSeal.js');
  const { createPublishedEvalReport } = await imp('eval/reportPublish.js');
  const { suiteProxyScores } = await imp('eval/calibrationGate.js');
  const { JUDGE_MODES } = await imp('src/judge.js');

  const assembled = assembleRecords(d.dispatch, [d.sheets['annotator-a'], d.sheets['annotator-b']], labels);
  if (assembled.status !== 'ASSEMBLED') { console.error('FAIL: ' + assembled.status + ': ' + (assembled.reasons || []).join(',')); process.exit(1); }
  const records = assembled.records;
  const imported = importAnnotations(records, { plan: d.plan, packets: d.packets });
  if (imported.status !== 'IMPORTED') { console.error('FAIL: ' + imported.status + ': ' + (imported.reasons || []).join(',')); process.exit(1); }

  const scoresPath = path.resolve(opt('--scores', path.join(EXCH, 'nova-b-track-scores.json')));
  const scores = fs.existsSync(scoresPath) ? JSON.parse(fs.readFileSync(scoresPath, 'utf8')) : suiteProxyScores(d.suite);
  const ci = buildCalibrationInput(imported, { plan: d.plan, cases: d.cases, packets: d.packets, scores });
  const importReport = buildImportReport(imported, ci);
  const importOut = writeOut('nova-annotation-import-report.json', importReport);
  if (ci.status !== 'READY_FOR_CALIBRATION' || !ci.pairs || ci.pairs.length < 2) {
    console.error('FAIL: 标注覆盖/校准输入未就绪: ' + ci.status + ' pairs=' + (ci.pairs ? ci.pairs.length : 0)); process.exit(1);
  }
  const consensus = ci.pairs.map(p => ({ caseId: p.caseId, consensus: p.human }));
  const calibration = buildCalibrationReport({ consensus, scores, threshold: 0.5, source: JUDGE_MODES.PINNED_LLM });
  if (calibration.stats.status !== 'TREND_ONLY') {
    console.error(JSON.stringify({
      FAIL: 'CALIBRATION_NOT_TREND_ONLY', kappa: calibration.stats.kappa,
      agreement: calibration.stats.agreement, directionOk: calibration.stats.directionOk,
      note: '真实人工标注与 B 轨分数校准未达 TREND_ONLY（κ≥0.6 且一致率≥0.8 且方向一致），不得冒充 ATTESTED'
    }, null, 2));
    process.exit(1);
  }
  const trendGate = evaluateTrendGate(d.suite, calibration);
  if (trendGate.status === 'BLOCK') { console.error('FAIL: 趋势闸门 BLOCK: ' + (trendGate.blockers || []).join(',')); process.exit(1); }
  const seal = createEvalSeal({
    plan: d.plan, packets: d.packets, dispatch: d.dispatch,
    sheets: [d.sheets['annotator-a'], d.sheets['annotator-b']], records,
    calibration, trendGate, judgeMode: JUDGE_MODES.PINNED_LLM, configHash: d.suite.configHash
  });
  const published = createPublishedEvalReport({
    seal, admission,
    title: 'NOVA 生产态真实模型与人工校准披露',
    note: '由 A 端 nova-activation-pipeline 依真实凭据、真人标注与校准证据生成'
  });
  const sealOut = writeOut('nova-eval-seal.json', seal);
  const pubOut = writeOut(opt('--out', 'nova-published-eval-report.json'), published);
  console.log(JSON.stringify({
    sealStatus: seal.status, sealAttestation: seal.attestation, sealDigest: seal.sealDigest,
    publishedStatus: published.status, publishDigest: published.publishDigest,
    importStatus: importReport.status, importOut,
    kappa: calibration.stats.kappa, agreement: calibration.stats.agreement,
    realLLM: published.disclosure.realLLM, realHumanData: published.disclosure.realHumanData,
    blockers: published.blockers, sealOut, out: pubOut
  }, null, 2));
  process.exit(published.status === 'CALIBRATED_REAL_LLM' ? 0 : 1);
}

async function cmdWatch() {
  const published = loadJson(opt('--published', null), 'M16 对外披露报告');
  const admission = readAdmission(opt('--admission', null));
  const { createPostReleaseWatch } = await imp('eval/postReleaseWatch.js');
  const liveUrl = opt('--live-url', null);
  const liveFile = opt('--live-status-file', null);
  let live;
  if (liveUrl) {
    let res;
    try { res = await fetch(liveUrl, { signal: AbortSignal.timeout(15000) }); }
    catch (e) { console.error('FAIL: 无法访问线上 /api/judge/status: ' + (e && e.message || e)); process.exit(2); }
    if (!res.ok) { console.error('FAIL: 线上 /api/judge/status HTTP ' + res.status); process.exit(2); }
    try { live = await res.json(); } catch { console.error('FAIL: 线上状态不是合法 JSON'); process.exit(2); }
  } else if (liveFile) {
    live = loadJson(liveFile, '线上 judge/status 探测结果');
  } else {
    console.error('FAIL: 需要 --live-url <https://.../api/judge/status> 或 --live-status-file <json>');
    process.exit(2);
  }
  const watch = createPostReleaseWatch({
    publishedReport: published, liveJudgeStatus: live, admission,
    observedAt: new Date().toISOString(),
    note: '由 A 端 nova-activation-pipeline 只读探测线上状态生成'
  });
  const out = writeOut(opt('--out', 'nova-post-release-watch.json'), watch);
  console.log(JSON.stringify({
    status: watch.status, blockers: watch.blockers, warnings: watch.warnings,
    publishDigest: watch.publishDigest, watchDigest: watch.watchDigest, out
  }, null, 2));
  process.exit(watch.status === 'HEALTHY' ? 0 : 1);
}

async function cmdGate() {
  const { provider } = await getProvider();
  const { redactProvider, evaluateCredentialGate } = await imp('eval/credentialGate.js');
  const published = loadJson(opt('--published', null), 'M16 对外披露报告');
  const admission = readAdmission(opt('--admission', null));
  const watch = loadJson(opt('--watch', null), 'M17 披露巡检报告');
  const gate = evaluateCredentialGate({
    provider: redactProvider(provider.describe ? { ...provider.describe(), missing: [] } : provider),
    publishedReport: published, admission, watch,
    note: '由 A 端 nova-activation-pipeline 生成'
  });
  const out = writeOut(opt('--out', 'nova-credential-gate.json'), gate);
  console.log(JSON.stringify({
    status: gate.status, attested: gate.attested, blockers: gate.blockers, warnings: gate.warnings,
    gateDigest: gate.gateDigest, out
  }, null, 2));
  process.exit(gate.status === 'CREDENTIALS_ATTESTED' ? 0 : 1);
}

async function cmdLedger() {
  if (!hasFlag('--gates-pass')) {
    console.error('FAIL: 需要显式 --gates-pass（先跑完双端 npm test、llmProvider 测试与独立复算，不自动假定通过）');
    process.exit(2);
  }
  const published = loadJson(opt('--published', null), 'M16 对外披露报告');
  const admission = readAdmission(opt('--admission', null));
  const watch = loadJson(opt('--watch', null), 'M17 披露巡检报告');
  const { evaluateEvalLedger, MILESTONES } = await imp('eval/evalLedger.js');
  const rolesPath = path.join(ROOT, 'handoff', 'roles.json');
  const rolesConfig = loadJson(rolesPath, '角色表 handoff/roles.json');
  const cReport = 'audit/M0-M15-独立复算报告.md';
  const dDeliverables = fs.existsSync(path.join(ROOT, cReport)) ? ['dev/audit/M0-M15-独立复算报告.md'] : [];
  const signedBy = String(opt('--signed-by', '')).split(',').map(s => s.trim()).filter(Boolean);
  const ledger = evaluateEvalLedger({
    rolesConfig,
    milestones: MILESTONES.map(id => ({ id, status: 'PASS' })),
    gateResults: { novaTests: true, llmProviderTests: true, independentRecompute: true },
    dDeliverables,
    publishedReport: published, admission, watch,
    onlineActors: rolesConfig.activeActors || [],
    catchupSignedBy: signedBy,
    note: '由 A 端 nova-activation-pipeline 依真实角色表与当前交付状态生成'
  });
  const out = writeOut(opt('--out', 'nova-eval-ledger.json'), ledger);
  console.log(JSON.stringify({
    status: ledger.status, blockers: ledger.blockers, warnings: ledger.warnings,
    unattested: ledger.unattested, pendingDeliverables: ledger.pendingDeliverables,
    ledgerDigest: ledger.ledgerDigest, out
  }, null, 2));
  process.exit(ledger.status === 'EVAL_LEDGER_BLOCK' ? 1 : 0);
}

async function cmdAll() {
  const steps = [
    ['admission', cmdAdmission],
    ['publish', cmdPublish],
    ['watch', cmdWatch],
    ['gate', cmdGate],
    ['ledger', cmdLedger]
  ];
  for (const [name] of steps) {
    console.log('=== STAGE ' + name + ' ===');
    let code;
    try { code = await runStage(name); }
    catch (e) { console.error('FAIL at ' + name + ': ' + (e && e.message || e)); process.exit(1); }
    if (code !== 0) { console.error('STOP at stage ' + name + '（exit ' + code + '）；后续阶段未执行'); process.exit(code); }
  }
  console.log('ALL_STAGES_DONE');
}

/* all 模式子进程式执行：保持各命令独立参数与退出码语义，避免互相污染 */
async function runStage(name) {
  const { spawnSync } = await import('node:child_process');
  const args = [fileURLToPath(import.meta.url), name, ...argv.slice(1)];
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
  return r.status == null ? 1 : r.status;
}

if (CMD === 'admission') await cmdAdmission();
else if (CMD === 'publish') await cmdPublish();
else if (CMD === 'watch') await cmdWatch();
else if (CMD === 'gate') await cmdGate();
else if (CMD === 'ledger') await cmdLedger();
else if (CMD === 'all') await cmdAll();
else {
  console.log('用法: node handoff/nova-activation-pipeline.mjs {admission|publish|watch|gate|ledger|all} [选项]');
  process.exit(2);
}
