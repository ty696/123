#!/usr/bin/env node
/* NOVA 真实人工标注采集工具箱（A 署名，2026-12-31）
 * 仅做「准备空表单 / 校验空表单 / 校验并导入真人填写后的表单」三件事，红线：
 *   - 绝不生成、推断或补全任何人工标签；缺项、分歧、未同意一律如实阻断；
 *   - 不读写任何凭据；不打印盲态原文；不把盲包/填写件写进 dev/ 权威源。
 * 用法（root 缺省为脚本上两级目录 = 含 nova/ 的 dev 根）：
 *   node handoff/nova-annotation-kit.mjs prepare [--root <dir>] [--out-dir <dir>] [--form-out <path>]
 *   node handoff/nova-annotation-kit.mjs verify-form [--root <dir>] [--form <path>]
 *   node handoff/nova-annotation-kit.mjs page [--root <dir>] [--out-dir <dir>]
 *   node handoff/nova-annotation-kit.mjs merge --a <annotator-a.json> --b <annotator-b.json> [--out <merged.json>]
 *   node handoff/nova-annotation-kit.mjs scores [--root <dir>] [--out <scores.json>]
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
    '- 标注页（推荐）：`annotate-annotator-a.html` / `annotate-annotator-b.html`（浏览器直接打开填写，各自导出 JSON）',
    '- 合并导出件：`node handoff/nova-annotation-kit.mjs merge --a <a.json> --b <b.json> --out .nova-annotation-exchange/merged.json`',
    '- B 轨分数（离线代理）：`node handoff/nova-annotation-kit.mjs scores` → nova-b-track-scores.json',
    '- 导入：`node handoff/nova-annotation-kit.mjs collect --form <merged.json> --scores nova-b-track-scores.json`',
    '- 红线：真人独立填写；分歧必须由真实 arbiter 处理；任何脚本不得代填或伪造 consent/collectedAt。',
    ''
  ].join('\n'));
  await cmdPage();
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


function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildAnnotatePage(who, items, meta) {
  const data = JSON.stringify({ meta, who, items }).replace(/</g, '\\u003c');
  const title = 'NOVA 盲态标注 · ' + who;
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + escHtml(title) + '</title>',
    '<style>',
    ':root{--bg:#f6f7f9;--card:#fff;--fg:#1c2430;--muted:#5c6b7f;--line:#dde3ea;--accent:#2f6fed;--ok:#1a8f5a;--warn:#b45309;}',
    '*{box-sizing:border-box}',
    'body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}',
    '.wrap{max-width:860px;margin:0 auto;padding:24px 16px 120px}',
    'h1{font-size:21px;margin:0 0 6px}',
    '.lead{color:var(--muted);font-size:13.5px;margin:0 0 18px}',
    '.warn{background:#fff7ed;border:1px solid #fed7aa;color:#7c2d12;border-radius:10px;padding:10px 14px;font-size:13px;margin-bottom:18px}',
    '.bar{position:sticky;top:0;z-index:10;background:rgba(246,247,249,.96);backdrop-filter:blur(4px);border-bottom:1px solid var(--line);margin:0 -16px 16px;padding:10px 16px;display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center;font-size:13.5px}',
    '.bar b{font-variant-numeric:tabular-nums}',
    '.grow{flex:1;min-width:160px}',
    'input[type=text]{width:100%;max-width:320px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff}',
    'label.chk{display:flex;gap:8px;align-items:flex-start;font-size:13.5px;cursor:pointer}',
    '.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:14px}',
    '.card.missing{border-color:#fca5a5;box-shadow:0 0 0 2px rgba(252,165,165,.25)}',
    '.pid{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted);margin-bottom:8px;display:flex;justify-content:space-between;gap:8px}',
    '.text{white-space:pre-wrap;background:#f8fafc;border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin-bottom:12px;font-size:14.5px}',
    '.row{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;margin-bottom:10px}',
    '.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}',
    '.seg label{padding:6px 16px;cursor:pointer;font-size:14px;user-select:none}',
    '.seg input{display:none}',
    '.seg input:checked + span{background:var(--accent);color:#fff}',
    '.seg span{display:block;padding:6px 16px}',
    '.seg input[value="1"]:checked + span{background:var(--ok)}',
    '.conf{width:110px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit}',
    'textarea{width:100%;min-height:62px;resize:vertical;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit}',
    '.foot{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid var(--line);padding:12px 16px;display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap}',
    'button{padding:10px 22px;border-radius:9px;border:0;background:var(--accent);color:#fff;font:600 15px/1 inherit;cursor:pointer}',
    'button.ghost{background:#eef2f7;color:#334155}',
    '.msg{font-size:13px;color:#b91c1c;max-width:520px}',
    '.msg.ok{color:var(--ok)}',
    '@media(max-width:560px){.wrap{padding:16px 12px 130px}.bar{flex-direction:column;align-items:stretch}}',
    '</style>',
    '</head>',
    '<body>',
    '<div class="wrap">',
    '<h1>' + escHtml(title) + '</h1>',
    '<p class="lead">仅依据下面每条文本独立判断：该回应是否符合角色设定。0 = 不符合，1 = 符合。每条都要给出置信度（0–1）与简短理由。</p>',
    '<div class="warn">红线：请独立判断，不要查阅他人标注、金标或代理分，不要用脚本/模型批量生成标签。本页只保存本标注者的输入，不展示任何他人结果；导出件交协调者合并校验。</div>',
    '<div class="bar">',
    '  <span>进度 <b id="prog">0</b>/<b id="total">0</b></span>',
    '  <span class="grow">标注者署名 <input type="text" id="collector" placeholder="你的姓名或工号" autocomplete="off"></span>',
    '  <label class="chk"><input type="checkbox" id="consent"><span>我确认以上为本人独立判断，同意按此协议用于 NOVA 校准</span></label>',
    '</div>',
    '<div id="cards"></div>',
    '<div class="foot">',
    '  <button type="button" class="ghost" id="clearDraft">清除本页草稿</button>',
    '  <button type="button" id="exportBtn">校验并导出填写件</button>',
    '  <span class="msg" id="msg"></span>',
    '</div>',
    '</div>',
    '<script>',
    'var DATA = ' + data + ';',
    'var KEY = "nova-annot-draft-" + DATA.who;',
    'var state = {collector:"", consent:false, rows:{}};',
    'try { var raw = localStorage.getItem(KEY); if (raw) { var parsed = JSON.parse(raw); if (parsed && parsed.rows) state = parsed; } } catch (e) {}',
    'var cardsEl = document.getElementById("cards");',
    'var progEl = document.getElementById("prog");',
    'var totalEl = document.getElementById("total");',
    'totalEl.textContent = String(DATA.items.length);',
    'var collectorEl = document.getElementById("collector");',
    'var consentEl = document.getElementById("consent");',
    'collectorEl.value = state.collector || "";',
    'consentEl.checked = !!state.consent;',
    'function saveDraft(){ try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }',
    'function rowOf(pid){ if (!state.rows[pid]) state.rows[pid] = {label:null, confidence:"", rationale:""}; return state.rows[pid]; }',
    'function refresh(){',
    '  var done = 0; var firstMissing = -1;',
    '  DATA.items.forEach(function(it, i){',
    '    var r = rowOf(it.packetId);',
    '    var ok = (r.label === 0 || r.label === 1) && r.confidence !== "" && !isNaN(Number(r.confidence)) && Number(r.confidence) >= 0 && Number(r.confidence) <= 1 && r.rationale && r.rationale.trim();',
    '    var card = document.getElementById("card-" + i);',
    '    if (card) card.classList.toggle("missing", !ok && document.getElementById("msg").dataset.checked === "1");',
    '    if (ok) done++; else if (firstMissing < 0) firstMissing = i;',
    '  });',
    '  progEl.textContent = String(done);',
    '  return { done: done, firstMissing: firstMissing };',
    '}',
    'DATA.items.forEach(function(it, i){',
    '  var r = rowOf(it.packetId);',
    '  var card = document.createElement("div"); card.className = "card"; card.id = "card-" + i;',
    '  var pid = document.createElement("div"); pid.className = "pid";',
    '  var pidL = document.createElement("span"); pidL.textContent = "第 " + (i + 1) + " 条 · " + it.packetId;',
    '  var pidR = document.createElement("span"); pidR.textContent = "packet " + (i + 1) + "/" + DATA.items.length;',
    '  pid.appendChild(pidL); pid.appendChild(pidR); card.appendChild(pid);',
    '  var text = document.createElement("div"); text.className = "text"; text.textContent = it.text; card.appendChild(text);',
    '  var row1 = document.createElement("div"); row1.className = "row";',
    '  var seg = document.createElement("div"); seg.className = "seg";',
    '  [["0","不符合"],["1","符合"]].forEach(function(pair){',
    '    var lab = document.createElement("label");',
    '    var inp = document.createElement("input"); inp.type = "radio"; inp.name = "label-" + i; inp.value = pair[0];',
    '    if (r.label === Number(pair[0])) inp.checked = true;',
    '    inp.addEventListener("change", function(){ rowOf(it.packetId).label = Number(pair[0]); saveDraft(); refresh(); });',
    '    var sp = document.createElement("span"); sp.textContent = pair[1];',
    '    lab.appendChild(inp); lab.appendChild(sp); seg.appendChild(lab);',
    '  });',
    '  row1.appendChild(seg);',
    '  var conf = document.createElement("input"); conf.className = "conf"; conf.type = "number"; conf.min = "0"; conf.max = "1"; conf.step = "0.05"; conf.placeholder = "置信度 0–1"; conf.value = r.confidence;',
    '  conf.addEventListener("input", function(){ rowOf(it.packetId).confidence = conf.value; saveDraft(); refresh(); });',
    '  row1.appendChild(conf); card.appendChild(row1);',
    '  var why = document.createElement("textarea"); why.placeholder = "简短理由（必填）：为什么判为符合/不符合"; why.value = r.rationale || "";',
    '  why.addEventListener("input", function(){ rowOf(it.packetId).rationale = why.value; saveDraft(); refresh(); });',
    '  card.appendChild(why); cardsEl.appendChild(card);',
    '});',
    'collectorEl.addEventListener("input", function(){ state.collector = collectorEl.value; saveDraft(); });',
    'consentEl.addEventListener("change", function(){ state.consent = consentEl.checked; saveDraft(); });',
    'document.getElementById("clearDraft").addEventListener("click", function(){ if (!confirm("确认清除本页草稿与所有输入？")) return; state = {collector:"", consent:false, rows:{}}; try { localStorage.removeItem(KEY); } catch (e) {} location.reload(); });',
    'document.getElementById("exportBtn").addEventListener("click", function(){',
    '  var msg = document.getElementById("msg"); msg.dataset.checked = "1"; msg.className = "msg";',
    '  var info = refresh();',
    '  if (!state.collector || !state.collector.trim()) { msg.textContent = "请先填写标注者署名"; collectorEl.focus(); return; }',
    '  if (!state.consent) { msg.textContent = "请先勾选同意确认"; consentEl.focus(); return; }',
    '  if (info.done < DATA.items.length) { msg.textContent = "还有 " + (DATA.items.length - info.done) + " 条未填完整（已标红）"; var c = document.getElementById("card-" + info.firstMissing); if (c) c.scrollIntoView({behavior:"smooth", block:"center"}); return; }',
    '  var now = new Date().toISOString();',
    '  var rows = DATA.items.map(function(it){',
    '    var r = rowOf(it.packetId);',
    '    return { packetId: it.packetId, annotator: DATA.who, blindLabel: r.label, confidence: Number(r.confidence), rationale: r.rationale.trim(), collectedAt: now, collector: state.collector.trim(), consent: true };',
    '  });',
    '  var out = { version: "nova-annotation-filled-1.0.0", annotator: DATA.who, planDigest: DATA.meta.planDigest, dispatchDigest: DATA.meta.dispatchDigest, formDigest: DATA.meta.formDigest, exportedAt: now, rows: rows };',
    '  var blob = new Blob([JSON.stringify(out, null, 2) + "\\n"], {type:"application/json"});',
    '  var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "nova-annotation-filled-" + DATA.who + ".json"; document.body.appendChild(a); a.click(); setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 1000);',
    '  msg.className = "msg ok"; msg.textContent = "已导出 " + DATA.who + " 的填写件，请交协调者运行 merge 与 collect";',
    '});',
    'refresh();',
    '<\/script>',
    '</body>',
    '</html>',
    ''
  ].join('\n');
}

async function cmdPage() {
  const d = await derive();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const meta = { planDigest: d.form.planDigest, dispatchDigest: d.form.dispatchDigest, formDigest: d.form.formDigest };
  const out = [];
  for (const who of ['annotator-a', 'annotator-b']) {
    const items = d.sheets[who].items.map(it => ({ packetId: it.packetId, text: it.text }));
    const html = buildAnnotatePage(who, items, meta);
    const p = path.join(OUT_DIR, 'annotate-' + who + '.html');
    writeIfChanged(p, html);
    out.push({ who, page: p, items: items.length });
  }
  console.log(JSON.stringify({ OK: 'PAGES_READY', pages: out, note: '浏览器直接打开对应 HTML 填写；导出后用 merge 合并两位标注者，再 collect' }, null, 2));
}

async function cmdScores() {
  const { suiteProxyScores } = await imp('eval/calibrationGate.js');
  const d = await derive();
  const all = suiteProxyScores(d.suite);
  const scores = {};
  for (const id of d.plan.selectedIds) {
    if (typeof all[id] !== 'number') throw new Error('ANNOTATION_SCORES_INCOMPLETE');
    scores[id] = all[id];
  }
  const outPath = path.resolve(opt('--out', path.join(OUT_DIR, 'nova-b-track-scores.json')));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  writeIfChanged(outPath, JSON.stringify(scores, null, 2) + '\n');
  console.log(JSON.stringify({
    OK: 'SCORES_READY', count: Object.keys(scores).length, out: outPath,
    note: 'B 轨离线代理分（offline-proxy-v1，按用例确定性派生），仅用于校准对拍；不代表真实 LLM Judge'
  }, null, 2));
}

async function cmdMerge() {
  const aPath = opt('--a', null), bPath = opt('--b', null);
  if (!aPath || !bPath) { console.error('FAIL: 需要 --a <annotator-a.json> --b <annotator-b.json>'); process.exit(2); }
  let a, b;
  try { a = JSON.parse(fs.readFileSync(aPath, 'utf8')); b = JSON.parse(fs.readFileSync(bPath, 'utf8')); }
  catch (e) { console.error('FAIL: 填写件不是合法 JSON: ' + e.message); process.exit(2); }
  const d = await derive();
  for (const [name, obj, who] of [['--a', a, 'annotator-a'], ['--b', b, 'annotator-b']]) {
    if (obj.annotator !== who) { console.error('FAIL: ' + name + ' 的 annotator 应为 ' + who + '，实际 ' + obj.annotator); process.exit(2); }
    if (obj.planDigest !== d.plan.planDigest || obj.dispatchDigest !== d.dispatch.dispatchDigest) {
      console.error('FAIL: ' + name + ' 摘要与当前盲包不一致，请重新 page 后填写'); process.exit(2);
    }
  }
  const map = new Map();
  for (const obj of [a, b]) for (const r of (obj.rows || [])) map.set(r.annotator + '|' + r.packetId, r);
  const merged = JSON.parse(JSON.stringify(d.form));
  let filled = 0;
  for (const r of merged.rows) {
    const got = map.get(r.annotator + '|' + r.packetId);
    if (got) { Object.assign(r, got); filled++; }
  }
  const outPath = path.resolve(opt('--out', path.join(OUT_DIR, 'nova-annotation-merged.json')));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  writeIfChanged(outPath, JSON.stringify(merged, null, 2) + '\n');
  console.log(JSON.stringify({ OK: 'MERGED', filled: filled, total: merged.rows.length, out: outPath, next: 'node handoff/nova-annotation-kit.mjs collect --form ' + outPath }, null, 2));
}

if (CMD === 'prepare') await cmdPrepare();
else if (CMD === 'page') await cmdPage();
else if (CMD === 'merge') await cmdMerge();
else if (CMD === 'scores') await cmdScores();
else if (CMD === 'verify-form') await cmdVerifyForm();
else if (CMD === 'collect') await cmdCollect();
else { console.log('用法: node handoff/nova-annotation-kit.mjs {prepare|verify-form|page|merge|scores|collect} [--root <dir>] ...'); process.exit(2); }
