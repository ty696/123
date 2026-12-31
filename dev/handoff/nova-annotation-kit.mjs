#!/usr/bin/env node
/* NOVA 真实人工标注采集工具箱（A 署名，2026-12-31）
 * 仅做「准备空表单 / 校验空表单 / 校验并导入真人填写后的表单」三件事，红线：
 *   - 绝不生成、推断或补全任何人工标签；缺项、分歧、未同意一律如实阻断；
 *   - 不读写任何凭据；不打印盲态原文；不把盲包/填写件写进 dev/ 权威源。
 * 用法（root 缺省为脚本上两级目录 = 含 nova/ 的 dev 根）：
 *   node handoff/nova-annotation-kit.mjs prepare [--root <dir>] [--out-dir <dir>] [--form-out <path>]
 *   node handoff/nova-annotation-kit.mjs verify-form [--root <dir>] [--form <path>]
 *   node handoff/nova-annotation-kit.mjs collect --form <filled.json> [--root <dir>] [--scores <scores.json>] [--out <report.json>]
 * 说明：collect 只在双标注者全部填完、同意、无分歧时才会经 M9 importAnnotations 导入；
 *       出现分歧输出 ARBITRATION_REQUIRED 并 exit 2，交由真实 arbiter 按协议处理。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const CMD = argv[0] || 'help';
function opt(name, dflt = null) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
}
const ROOT = path.resolve(opt('--root', path.join(__dirname, '..')));
const OUT_DIR = path.resolve(opt('--out-dir', path.join(ROOT, '.nova-annotation-exchange')));
const FORM_PATH = path.resolve(opt('--form', path.join(__dirname, 'nova-annotation-blank-form.json')));
const FORM_OUT = path.resolve(opt('--form-out', path.join(ROOT, 'handoff', 'nova-annotation-blank-form.json')));

if (!fs.existsSync(path.join(ROOT, 'nova', 'eval', 'activationPlan.js'))) {
  console.error('FAIL: --root 不是含 nova/ 的 dev 根目录: ' + ROOT);
  process.exit(2);
}
const imp = p => import(pathToFileURL(path.join(ROOT, 'nova', p)).href);

async function derive() {
  const { PERSONA_SPEC } = await imp('src/chapter.js');
  const { M1_CHAPTER } = await imp('src/story.js');
  const { createPersona } = await imp('src/persona.js');
  const { buildCaseSet } = await imp('eval/cases.js');
  const { planAnnotations, buildBlindPackets } = await imp('eval/annotationPlan.js');
  const { createDispatchPlan, buildAssignmentSheet } = await imp('eval/blindDispatch.js');
  const { runSuite } = await imp('eval/runner.js');
  const { createBlankAnnotationForm } = await imp('eval/activationPlan.js');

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
  const form = createBlankAnnotationForm({
    plan, packets, dispatch,
    note: '真人填写：blindLabel 填 0 或 1；同时填写 confidence/rationale/collectedAt/collector 并把 consent 置 true；不得代填、不得伪造。'
  });
  return { suite, cases, plan, packets, dispatch, sheets, form };
}

function writeIfChanged(p, text) {
  if (fs.existsSync(p) && fs.readFileSync(p, 'utf8') === text) return false;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return true;
}

async function cmdPrepare() {
  const d = await derive();
  const formText = JSON.stringify(d.form, null, 2) + '\n';
  fs.mkdirSync(OUT_DIR, { recursive: true });
  writeIfChanged(FORM_OUT, formText);
  fs.chmodSync(FORM_OUT, 0o644);
  writeIfChanged(path.join(OUT_DIR, 'nova-annotation-blank-form.json'), formText);
  for (const who of ['annotator-a', 'annotator-b']) {
    const sheet = d.sheets[who];
    const lines = [
      `# NOVA 盲态标注卷 · ${who}`,
      '',
      '> 仅依据下面每条文本与上下文独立判定：该回应是否符合角色设定（0 = 不符合，1 = 符合）。',
      '> 禁止查阅他人标注、代理分、金标或用脚本/模型批量生成标签；不得把 caseId 写入填写件。',
      '> 填完后保存为新的 JSON（不要覆盖空白表单）：rows 中每行补 blindLabel / confidence / rationale / collectedAt / collector，consent 置 true。',
      '',
      `sheetDigest: ${sheet.sheetDigest}`,
      ''
    ];
    for (const it of sheet.items) {
      lines.push(`## ${it.packetId}`);
      lines.push('');
      lines.push(it.text);
      lines.push('');
    }
    writeIfChanged(path.join(OUT_DIR, `blind-sheet-${who}.md`), lines.join('\n'));
  }
  writeIfChanged(path.join(OUT_DIR, 'README.md'), [
    '# NOVA 真实人工标注交换目录（不进 dev/）',
    '',
    '- 空白表单：`handoff/nova-annotation-blank-form.json`（本目录有同内容副本）',
    '- 盲态卷：`blind-sheet-annotator-a.md` / `blind-sheet-annotator-b.md`（只含 packetId 与文本，无金标、无 caseId 展示要求）',
    '- 填写后：`node handoff/nova-annotation-kit.mjs collect --form <你的填写件.json>`',
    '- 红线：真人独立填写；分歧必须由真实 arbiter 处理；任何脚本不得代填或伪造 consent/collectedAt。',
    ''
  ].join('\n'));
  console.log(JSON.stringify({
    OK: 'PREPARED', formOut: FORM_OUT, exchangeDir: OUT_DIR,
    packetCount: d.form.packetCount, blankCount: d.form.blankCount,
    planDigest: d.form.planDigest, dispatchDigest: d.form.dispatchDigest,
    formDigest: d.form.formDigest
  }, null, 2));
}

async function cmdVerifyForm() {
  const { verifyBlankAnnotationForm } = await imp('eval/activationPlan.js');
  if (!fs.existsSync(FORM_PATH)) { console.error('FAIL: 表单不存在: ' + FORM_PATH); process.exit(2); }
  let form;
  try { form = JSON.parse(fs.readFileSync(FORM_PATH, 'utf8')); }
  catch { console.error('FAIL: 表单不是合法 JSON'); process.exit(2); }
  const d = await derive();
  const v = verifyBlankAnnotationForm(form, { plan: d.plan, packets: d.packets, dispatch: d.dispatch });
  console.log(JSON.stringify({ OK: v.ok, reason: v.reason, formDigest: form.formDigest, planDigest: form.planDigest, dispatchDigest: form.dispatchDigest }, null, 2));
  process.exit(v.ok ? 0 : 1);
}

async function cmdCollect() {
  const filledPath = opt('--form', null);
  if (!filledPath || !fs.existsSync(filledPath)) { console.error('FAIL: 需要已填写的表单文件：--form <filled.json>'); process.exit(2); }
  let form;
  try { form = JSON.parse(fs.readFileSync(filledPath, 'utf8')); }
  catch { console.error('FAIL: 填写件不是合法 JSON'); process.exit(2); }
  const { assembleRecords } = await imp('eval/blindDispatch.js');
  const { importAnnotations, buildCalibrationInput, buildImportReport } = await imp('eval/annotationImport.js');
  const d = await derive();
  if (form.planDigest !== d.plan.planDigest || form.dispatchDigest !== d.dispatch.dispatchDigest) {
    console.error('FAIL: 填写件与当前盲包摘要不一致，请重新 prepare 后再填'); process.exit(2);
  }
  if (!Array.isArray(form.rows) || form.rows.length !== d.form.blankCount) {
    console.error('FAIL: 行数不符，要求 ' + d.form.blankCount); process.exit(2);
  }
  const problems = [];
  const labels = { 'annotator-a': {}, 'annotator-b': {} };
  const seen = new Set();
  for (const r of form.rows) {
    const key = r && r.annotator + '|' + r.packetId;
    if (!r || !labels[r.annotator] || seen.has(key)) { problems.push('ROW_INVALID:' + key); continue; }
    seen.add(key);
    if (r.blindLabel !== 0 && r.blindLabel !== 1) problems.push('LABEL_MISSING:' + key);
    if (typeof r.confidence !== 'number' || !(r.confidence >= 0 && r.confidence <= 1)) problems.push('CONFIDENCE_MISSING:' + key);
    if (typeof r.rationale !== 'string' || !r.rationale.trim()) problems.push('RATIONALE_MISSING:' + key);
    if (typeof r.collectedAt !== 'string' || !r.collectedAt.trim()) problems.push('COLLECTED_AT_MISSING:' + key);
    if (typeof r.collector !== 'string' || !r.collector.trim()) problems.push('COLLECTOR_MISSING:' + key);
    if (r.consent !== true) problems.push('CONSENT_REQUIRED:' + key);
    labels[r.annotator][r.packetId] = r.blindLabel;
  }
  for (const who of ['annotator-a', 'annotator-b']) {
    for (const pid of d.dispatch.assignments[who]) if (!(pid in labels[who])) problems.push('ROW_MISSING:' + who + '|' + pid);
  }
  if (problems.length) {
    console.error(JSON.stringify({ FAIL: 'FORM_INCOMPLETE', problemCount: problems.length, problems: problems.slice(0, 20) }, null, 2));
    process.exit(1);
  }
  const disputes = d.dispatch.assignments['annotator-a'].filter(pid => labels['annotator-a'][pid] !== labels['annotator-b'][pid]);
  if (disputes.length) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    writeIfChanged(path.join(OUT_DIR, 'disputes.json'), JSON.stringify({ status: 'ARBITRATION_REQUIRED', packetIds: disputes, note: '需真实 arbiter 按协议仲裁，不得自动合并' }, null, 2) + '\n');
    console.error(JSON.stringify({ STATUS: 'ARBITRATION_REQUIRED', disputeCount: disputes.length, packetIds: disputes }, null, 2));
    process.exit(2);
  }
  const assembled = assembleRecords(d.dispatch, [d.sheets['annotator-a'], d.sheets['annotator-b']], labels);
  if (assembled.status !== 'ASSEMBLED') {
    console.error(JSON.stringify({ FAIL: assembled.status, reasons: assembled.reasons }, null, 2)); process.exit(1);
  }
  const imported = importAnnotations(assembled.records, { plan: d.plan, packets: d.packets });
  if (imported.status !== 'IMPORTED') {
    console.error(JSON.stringify({ FAIL: imported.status, reasons: imported.reasons }, null, 2)); process.exit(1);
  }
  let scores = {};
  const scoresPath = opt('--scores', null);
  if (scoresPath) {
    try { scores = JSON.parse(fs.readFileSync(scoresPath, 'utf8')); } catch { console.error('FAIL: scores 文件不是合法 JSON'); process.exit(2); }
  }
  const ci = buildCalibrationInput(imported, { plan: d.plan, cases: d.cases, packets: d.packets, scores });
  const report = buildImportReport(imported, ci);
  const outPath = path.resolve(opt('--out', path.join(OUT_DIR, 'nova-annotation-import-report.json')));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  writeIfChanged(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({
    STATUS: report.status, recordCount: report.recordCount, pairCount: report.pairCount,
    realHumanData: report.realHumanData, reportOut: outPath,
    note: report.status === 'CALIBRATION_READY' ? 'S02 证据就绪（CALIBRATION_READY）'
      : '已导入真实标注；未达 CALIBRATION_READY 的原因：B 轨 scores 缺失或校准未达 TREND_ONLY'
  }, null, 2));
}

if (CMD === 'prepare') await cmdPrepare();
else if (CMD === 'verify-form') await cmdVerifyForm();
else if (CMD === 'collect') await cmdCollect();
else { console.log('用法: node handoff/nova-annotation-kit.mjs {prepare|verify-form|collect} [--root <dir>] ...'); process.exit(2); }
