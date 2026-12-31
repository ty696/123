/* NOVA M21 门禁 · 真实人工标注空表单与生产态有序激活 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIVATION_VERSION, COLLECTION_PROTOCOL, digestOf,
  createBlankAnnotationForm, verifyBlankAnnotationForm,
  evaluateActivation, verifyActivationReport, renderActivationMarkdown
} from '../eval/activationPlan.js';
import { MILESTONES } from '../eval/evalLedger.js';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { hash128 } from '../src/hash.js';
import { createJudgeAdapter, JUDGE_MODES } from '../src/judge.js';
import { LLM_PROVIDER_VERSION } from '../server/llmProvider.js';
import { buildCaseSet } from '../eval/cases.js';
import { planAnnotations, buildBlindPackets } from '../eval/annotationPlan.js';
import { createDispatchPlan, buildAssignmentSheet, assembleRecords } from '../eval/blindDispatch.js';
import { importAnnotations, buildCalibrationInput, buildImportReport } from '../eval/annotationImport.js';
import { buildCalibrationReport } from '../eval/calibration.js';
import { evaluateTrendGate } from '../eval/calibrationGate.js';
import { createEvalSeal } from '../eval/evalSeal.js';
import { auditJudgeAdmission } from '../eval/judgeAdmission.js';
import { createPublishedEvalReport } from '../eval/reportPublish.js';
import { createPostReleaseWatch } from '../eval/postReleaseWatch.js';
import { redactProvider, evaluateCredentialGate } from '../eval/credentialGate.js';
import { evaluateEvalLedger } from '../eval/evalLedger.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

const cases = buildCaseSet(createPersona(PERSONA_SPEC)).cases;
const plan = planAnnotations(cases, { targetKappa: 0.6, confidence: 0.9 });
const marker = '星澜第七档案室唯一暗号';
const texts = Object.fromEntries(plan.selectedIds.map((id, i) => [id, {
  text: marker + '第 ' + (i + 1) + ' 条记录。', context: { caseId: id, round: i + 1 }
}]));
const { packets } = buildBlindPackets(plan, cases, texts);
const dispatch = createDispatchPlan(plan, packets);
const sheets = ['annotator-a', 'annotator-b'].map(who => buildAssignmentSheet(dispatch, packets, who));
const suite = {
  caseResults: plan.selectedIds.map(caseId => ({ caseId })),
  judgeMode: JUDGE_MODES.PROXY, configHash: hash128('nova-m21-test'),
  failures: [], unstable: [], decay: [],
  main: { IC: 1, EC_lore: 1, RC: 1, recall: 1, ooc: 1, charactereval: {} }
};
const scores = Object.fromEntries(plan.selectedIds.map((id, i) =>
  [id, (i % 2 ? 0.7 : 0.2) + (parseInt(hash128(id).slice(0, 8), 16) % 1000) / 20000]));
const realLabels = {};
for (const who of ['annotator-a', 'annotator-b']) {
  realLabels[who] = {};
  for (const pid of dispatch.assignments[who]) {
    const idx = packets.findIndex(p => p.packetId === pid);
    realLabels[who][pid] = idx % 2;
  }
}
const records = assembleRecords(dispatch, sheets, realLabels).records;
const imp = importAnnotations(records, { plan, packets });
const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
const importReport = buildImportReport(imp, ci);
const consensus = ci.pairs.map(p => ({ caseId: p.caseId, consensus: p.human }));
const calibration = buildCalibrationReport({ consensus, scores, threshold: 0.5 });
const trendGate = evaluateTrendGate(suite, calibration);

const emptySeal = createEvalSeal({ plan, packets, dispatch, sheets, configHash: suite.configHash });
const proxyAdmission = auditJudgeAdmission({ provider: null, results: [] });
const proxyReport = createPublishedEvalReport({
  seal: emptySeal, admission: proxyAdmission,
  title: 'NOVA 生产态代理披露', note: '真实凭据与真实人工标注尚未录入'
});
const liveProxyStatus = {
  ok: true, mode: JUDGE_MODES.PROXY, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: false, mode: JUDGE_MODES.PROXY, modelId: null, endpointHost: null },
  realLLMConfigured: false, disclosure: {}
};
const proxyWatch = createPostReleaseWatch({
  publishedReport: proxyReport, liveJudgeStatus: liveProxyStatus,
  admission: proxyAdmission, observedAt: '2026-12-31T07:05:00+08:00'
});

const MODEL = 'nova-judge-test-2026-12-31';
const configuredProvider = {
  providerVersion: LLM_PROVIDER_VERSION, configured: true, status: 'READY',
  mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL, endpointHost: 'llm.example.test',
  timeoutMs: 8000, describe() { return { ...this }; }
};
const realJudge = createJudgeAdapter({
  mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL,
  callModel: async () => ({ score: 0.73, rationale: 'consistent' })
});
const realResult = await realJudge.assess({ caseId: 'c2', text: '她仍记得灯塔的约定。' });
const realAdmission = auditJudgeAdmission({ provider: configuredProvider, results: [realResult] });
const pinnedCalibration = buildCalibrationReport({
  consensus, scores, threshold: 0.5, source: JUDGE_MODES.PINNED_LLM
});
const pinnedTrendGate = evaluateTrendGate(suite, pinnedCalibration);
const pinnedSeal = createEvalSeal({
  plan, packets, dispatch, sheets, records, calibration: pinnedCalibration, trendGate: pinnedTrendGate,
  judgeMode: JUDGE_MODES.PINNED_LLM, configHash: suite.configHash
});
const realReport = createPublishedEvalReport({
  seal: pinnedSeal, admission: realAdmission, title: 'NOVA 真实模型评测披露'
});
const liveRealStatus = {
  ok: true, mode: JUDGE_MODES.PINNED_LLM, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: true, mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL, endpointHost: 'llm.example.test' },
  realLLMConfigured: true, disclosure: {}
};
const realWatch = createPostReleaseWatch({
  publishedReport: realReport, liveJudgeStatus: liveRealStatus,
  admission: realAdmission, observedAt: '2026-12-31T07:05:00+08:00'
});
const noCred = redactProvider({ configured: false, status: 'NO_CREDENTIALS:NOVA_LLM_API_KEY', modelId: '' });
const withCred = redactProvider(configuredProvider);
const realGate = evaluateCredentialGate({
  provider: withCred, publishedReport: realReport, admission: realAdmission, watch: realWatch
});
const rolesConfig = JSON.parse(fs.readFileSync(path.resolve('../handoff/roles.json'), 'utf8'));
const realLedger = evaluateEvalLedger({
  rolesConfig,
  milestones: MILESTONES.map(id => ({ id, status: 'PASS' })),
  gateResults: { novaTests: true, llmProviderTests: true, independentRecompute: true },
  dDeliverables: ['dev/audit/M0-M15-独立复算报告.md'],
  publishedReport: realReport, admission: realAdmission, watch: realWatch,
  onlineActors: ['A', 'C', 'E', 'F'], catchupSignedBy: ['A', 'B', 'C']
});
const full = {
  provider: withCred, importReport, admission: realAdmission, publishedReport: realReport,
  watch: realWatch, credentialGate: realGate, evalLedger: realLedger
};
const blank = createBlankAnnotationForm({ plan, packets, dispatch });

console.log('NOVA M21 · 真实人工标注空表单与生产态有序激活门禁');

check('1. 版本、摘要确定性与空表单零标签/零原文/零 caseId', () => {
  assert.equal(ACTIVATION_VERSION, 'nova-activation-plan-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(blank.blankCount, dispatch.assignments['annotator-a'].length + dispatch.assignments['annotator-b'].length);
  assert.equal(blank.realHumanData, false);
  assert.equal(blank.filled, 0);
  assert.equal(blank.planDigest, plan.planDigest);
  assert.equal(blank.dispatchDigest, dispatch.dispatchDigest);
  assert.equal(verifyBlankAnnotationForm(blank, { plan, packets, dispatch }).ok, true);
  assert.equal(verifyBlankAnnotationForm(blank, { plan, packets, dispatch }).reason, null);
  const ser = JSON.stringify(blank);
  assert.equal(ser.includes(marker), false);
  assert.equal(ser.includes('chain:'), false);
  assert.equal(COLLECTION_PROTOCOL.allowedStages.length, 6);
});

check('2. 空表单篡改拦截：填标签、泄漏原文、伪 realHumanData、摘要篡改', () => {
  const filled = { ...blank, rows: blank.rows.map((r, i) => i === 0 ? { ...r, blindLabel: 1 } : r) };
  assert.equal(verifyBlankAnnotationForm(filled).reason, 'FAIL_FORM_TAMPER');
  const { formDigest: _fd1, ...filledBody } = filled;
  assert.equal(verifyBlankAnnotationForm({ ...filledBody, formDigest: digestOf(filledBody) }).reason, 'FORM_NOT_BLANK');
  const leaked = { ...blank, note: marker };
  assert.equal(verifyBlankAnnotationForm(leaked).reason, 'FAIL_FORM_TAMPER');
  const { formDigest: _fd2, ...leakedBody } = leaked;
  assert.equal(verifyBlankAnnotationForm({ ...leakedBody, formDigest: digestOf(leakedBody) }, { packets }).reason, 'BLIND_TEXT_LEAK');
  const fake = { ...blank, realHumanData: true };
  const { formDigest: _fd3, ...fakeBody } = fake;
  assert.equal(verifyBlankAnnotationForm({ ...fakeBody, formDigest: digestOf(fakeBody) }).reason, 'FAKE_HUMAN_DATA');
});

check('3. 当前真实态：未配置凭据与未录入人工标注 → NOT_READY', () => {
  const r = evaluateActivation({
    provider: noCred, publishedReport: proxyReport, admission: proxyAdmission, watch: proxyWatch,
    note: '当前生产态'
  });
  assert.equal(r.status, 'NOT_READY');
  assert.equal(r.firstIncompleteStage, 'S01_CREDENTIAL');
  assert.equal(r.checks.length, 6);
  assert.equal(r.checks[0].ok, false);
  assert.equal(r.checks[1].ok, false);
  assert.equal(r.nextSteps.length, 5); // S05 代理态巡检已 HEALTHY，其余五阶段待办
  assert.equal(verifyActivationReport(r, {
    provider: noCred, publishedReport: proxyReport, admission: proxyAdmission, watch: proxyWatch, note: '当前生产态'
  }).ok, true);
});

check('4. 全链自洽：真实凭据 + 真实标注 + M15/M16/M17/M20/M19 → ACTIVATED', () => {
  const r = evaluateActivation(full);
  assert.equal(r.status, 'ACTIVATED');
  assert.equal(r.blockers.length, 0);
  assert.equal(r.checks.every(c => c.ok), true);
  assert.equal(r.firstIncompleteStage, null);
  assert.equal(verifyActivationReport(r, full).ok, true);
  const md = renderActivationMarkdown(r);
  assert.ok(md.includes('**ACTIVATED**'));
});

check('5. 有序性：后置阶段先于前置阶段达成 → STAGE_ORDER_VIOLATION', () => {
  const skip = evaluateActivation({
    provider: withCred, publishedReport: realReport, admission: realAdmission,
    watch: realWatch, credentialGate: realGate, evalLedger: realLedger
  });
  assert.equal(skip.status, 'ACTIVATION_BLOCK');
  assert.ok(skip.blockers.includes('STAGE_ORDER_VIOLATION:S03_JUDGE_ADMISSION'));
});

check('6. 反向断言：未配置宣称真实、已配置未准入、伪造标注、巡检阻断、总账冲突', () => {
  const fakeClaim = evaluateActivation({
    provider: noCred, publishedReport: realReport, admission: realAdmission,
    watch: realWatch, importReport, credentialGate: realGate
  });
  assert.ok(fakeClaim.blockers.includes('UNCONFIGURED_REAL_LLM_CLAIM'));
  const unattested = evaluateActivation({ ...full, admission: null, publishedReport: proxyReport, watch: proxyWatch, credentialGate: null });
  assert.ok(unattested.blockers.includes('UNATTESTED_REAL_LLM_AVAILABLE'));
  const badImport = { ...importReport, realHumanData: false };
  const fakeHuman = evaluateActivation({ ...full, importReport: badImport });
  assert.equal(fakeHuman.status, 'ACTIVATION_BLOCK');
  assert.ok(fakeHuman.blockers.some(b => b.startsWith('INVALID_EVIDENCE:importReport')) || fakeHuman.blockers.includes('STAGE_ORDER_VIOLATION:S03_JUDGE_ADMISSION'));
  const driftWatch = { ...realWatch, status: 'DRIFT_BLOCK' };
  assert.ok(evaluateActivation({ ...full, watch: driftWatch }).blockers.includes('WATCH_DRIFT_BLOCK'));
  const badLedgerBody = { ...realLedger, unattested: ['real-llm-credentials'] };
  delete badLedgerBody.ledgerDigest;
  const badLedger = { ...badLedgerBody, ledgerDigest: digestOf(badLedgerBody) };
  assert.ok(evaluateActivation({ ...full, evalLedger: badLedger }).blockers.includes('S06_LEDGER_UNATTESTED_CONFLICT'));
});

check('7. 明文凭据与伪造激活报告拦截', () => {
  assert.throws(() => evaluateActivation({ ...full, note: 'Authorization: Bearer sk-abc123456789' }), /CREDENTIAL_LEAK/);
  const r = evaluateActivation(full);
  const { activationDigest, ...body } = r;
  const forged = { ...body, status: 'NOT_READY', blockers: [] };
  assert.equal(verifyActivationReport({ ...forged, activationDigest }).reason, 'FAIL_ACTIVATION_TAMPER');
  const fakeReady = { ...body, status: 'ACTIVATED', blockers: [], checks: body.checks.slice(0, 5) };
  assert.equal(verifyActivationReport({ ...fakeReady, activationDigest: digestOf(fakeReady) }).reason, 'FAKE_ACTIVATION');
  assert.equal(verifyActivationReport({ ...r, activationDigest: 'bad' }).reason, 'FAIL_ACTIVATION_TAMPER');
});

console.log('NOVA M21 · 全部 ' + passed + ' 项通过');
