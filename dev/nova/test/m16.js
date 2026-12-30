/* NOVA M16 门禁 · 对外评测结论发布门禁与诚实披露 */
import assert from 'node:assert/strict';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { hash128 } from '../src/hash.js';
import { createJudgeAdapter, JUDGE_MODES } from '../src/judge.js';
import { LLM_PROVIDER_VERSION } from '../server/llmProvider.js';
import { buildCaseSet } from '../eval/cases.js';
import { planAnnotations, buildBlindPackets } from '../eval/annotationPlan.js';
import { createDispatchPlan, buildAssignmentSheet, assembleRecords } from '../eval/blindDispatch.js';
import { importAnnotations, buildCalibrationInput } from '../eval/annotationImport.js';
import { buildCalibrationReport } from '../eval/calibration.js';
import { evaluateTrendGate } from '../eval/calibrationGate.js';
import { createHandoffBundle } from '../eval/handoffBundle.js';
import { createEvalSeal, verifyEvalSeal, digestOf as evalSealDigest } from '../eval/evalSeal.js';
import { auditJudgeAdmission, digestOf as admissionDigestOf } from '../eval/judgeAdmission.js';
import { replayEvalChain } from '../eval/evalReplay.js';
import { detectEvalDrift } from '../eval/evalDrift.js';
import {
  REPORT_PUBLISH_VERSION, digestOf, createPublishedEvalReport,
  verifyPublishedEvalReport, renderPublicEvalMarkdown
} from '../eval/reportPublish.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

const cases = buildCaseSet(createPersona(PERSONA_SPEC)).cases;
const plan = planAnnotations(cases, { targetKappa: 0.6, confidence: 0.9 });
const texts = Object.fromEntries(plan.selectedIds.map((id, i) => [id, {
  text: '星澜在第七档案室留下了第 ' + (i + 1) + ' 条记录。',
  context: { caseId: id, round: i + 1 }
}]));
const { packets } = buildBlindPackets(plan, cases, texts);
const dispatch = createDispatchPlan(plan, packets);
const sheets = ['annotator-a', 'annotator-b'].map(who => buildAssignmentSheet(dispatch, packets, who));
const suite = {
  caseResults: plan.selectedIds.map(caseId => ({ caseId })),
  judgeMode: 'offline-proxy-v1', configHash: hash128('nova-m16-test'),
  failures: [], unstable: [], decay: [],
  main: { IC: 1, EC_lore: 1, RC: 1, recall: 1, ooc: 1, charactereval: {} }
};
const scores = Object.fromEntries(plan.selectedIds.map((id, i) =>
  [id, (i % 2 ? 0.7 : 0.2) + (parseInt(hash128(id).slice(0, 8), 16) % 1000) / 20000]));

function realLabels() {
  const out = {};
  for (const who of ['annotator-a', 'annotator-b']) {
    out[who] = {};
    for (const pid of dispatch.assignments[who]) {
      const idx = packets.findIndex(p => p.packetId === pid);
      out[who][pid] = idx % 2;
    }
  }
  return out;
}
const records = assembleRecords(dispatch, sheets, realLabels()).records;
const imp = importAnnotations(records, { plan, packets });
const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
const consensus = ci.pairs.map(p => ({ caseId: p.caseId, consensus: p.human }));
const calibration = buildCalibrationReport({ consensus, scores, threshold: 0.5 });
const trendGate = evaluateTrendGate(suite, calibration);
const bundle = createHandoffBundle({ plan, packets, dispatch, sheets, records, calibration, from: 'B', note: '双人标注完成' });

const emptySeal = createEvalSeal({ plan, packets, dispatch, sheets, configHash: suite.configHash });
const fullSeal = createEvalSeal({
  plan, packets, dispatch, sheets, records, calibration, trendGate, bundle,
  configHash: suite.configHash, note: '端到端校准基线'
});
const proxyAdmission = auditJudgeAdmission({ provider: null, results: [] });

const MODEL = 'nova-judge-test-2026-12-30';
const configuredProvider = {
  providerVersion: LLM_PROVIDER_VERSION, configured: true, status: 'READY',
  mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL, endpointHost: 'llm.example.test',
  timeoutMs: 8000, describe() { return { ...this }; }
};
const realJudge = createJudgeAdapter({ mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL,
  callModel: async () => ({ score: 0.73, rationale: 'consistent' }) });
const realResult = await realJudge.assess({ caseId: 'c2', text: '她仍记得灯塔的约定。' });
const realAdmission = auditJudgeAdmission({ provider: configuredProvider, results: [realResult] });
const pinnedCalibration = buildCalibrationReport({ consensus, scores, threshold: 0.5, source: JUDGE_MODES.PINNED_LLM });
const pinnedTrendGate = evaluateTrendGate(suite, pinnedCalibration);
const pinnedSeal = createEvalSeal({
  plan, packets, dispatch, sheets, records, calibration: pinnedCalibration, trendGate: pinnedTrendGate,
  judgeMode: JUDGE_MODES.PINNED_LLM, configHash: suite.configHash
});
const fullReplay = replayEvalChain({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, seal: fullSeal });
const fullDrift = detectEvalDrift({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, seal: fullSeal });

const production = createPublishedEvalReport({
  seal: emptySeal, admission: proxyAdmission,
  title: 'NOVA 生产态评测披露', note: '未录入真实人工标注'
});
const calibratedProxy = createPublishedEvalReport({
  seal: fullSeal, admission: proxyAdmission, replay: fullReplay, drift: fullDrift,
  title: 'NOVA 已校准代理评测'
});
const calibratedReal = createPublishedEvalReport({
  seal: pinnedSeal, admission: realAdmission, title: 'NOVA 真实模型评测'
});

console.log('NOVA M16 · 对外评测结论发布门禁与诚实披露');

check('1. 版本与摘要确定性', () => {
  assert.equal(REPORT_PUBLISH_VERSION, 'nova-report-publish-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(emptySeal.status, 'NO_ANNOTATIONS');
  assert.equal(fullSeal.attestation, 'ATTESTED');
  assert.equal(proxyAdmission.status, 'PROXY_ONLY');
  assert.equal(realAdmission.status, 'PASS');
});

check('2. 生产未标注态 → PROXY_ONLY_DISCLOSED，明确禁止伪称', () => {
  assert.equal(production.status, 'PROXY_ONLY_DISCLOSED', JSON.stringify(production.blockers));
  assert.equal(production.disclosure.realLLM, false);
  assert.equal(production.disclosure.realHumanData, false);
  assert.equal(production.disclosure.calibrationStatus, 'NOT_CALIBRATED');
  assert.equal(production.disclosure.scoreProvenance, 'offline-proxy-v1');
  assert.equal(production.prohibitedClaims.length, 3);
  assert.equal(verifyPublishedEvalReport(production).ok, true);
});

check('3. 真实标注校准但代理裁判 → CALIBRATED_PROXY，仍禁称真实 LLM', () => {
  assert.equal(calibratedProxy.status, 'CALIBRATED_PROXY', JSON.stringify(calibratedProxy.blockers));
  assert.equal(calibratedProxy.disclosure.realHumanData, true);
  assert.equal(calibratedProxy.disclosure.calibrationStatus, 'ATTESTED');
  assert.equal(calibratedProxy.disclosure.realLLM, false);
  assert.ok(calibratedProxy.prohibitedClaims.some(x => x.includes('真实 LLM')));
  assert.equal(verifyPublishedEvalReport(calibratedProxy).ok, true);
});

check('4. 真实标注校准 + 真实 LLM 准入 → CALIBRATED_REAL_LLM', () => {
  assert.equal(calibratedReal.status, 'CALIBRATED_REAL_LLM', JSON.stringify(calibratedReal.blockers));
  assert.equal(calibratedReal.disclosure.realLLM, true);
  assert.equal(calibratedReal.disclosure.modelId, MODEL);
  assert.equal(calibratedReal.disclosure.scoreProvenance, 'pinned-llm');
  assert.deepEqual(calibratedReal.prohibitedClaims, []);
  assert.equal(verifyPublishedEvalReport(calibratedReal).ok, true);
});

check('5. 裁判来源错配与伪造真实 LLM 一律阻断', () => {
  const mismatch = createPublishedEvalReport({ seal: fullSeal, admission: realAdmission });
  assert.equal(mismatch.status, 'BLOCK');
  assert.ok(mismatch.blockers.some(x => x.startsWith('SEAL_JUDGE_MODE_MISMATCH:')));
  const fakeSeal = { ...fullSeal, realLLM: true };
  delete fakeSeal.sealDigest;
  assert.equal(verifyEvalSeal({ ...fakeSeal, sealDigest: evalSealDigest(fakeSeal) }).reason, 'FAKE_REAL_LLM_FORBIDDEN');
  const underclaim = { ...realAdmission, status: 'PROXY_ONLY' };
  delete underclaim.admissionDigest;
  assert.equal(createPublishedEvalReport({
    seal: pinnedSeal,
    admission: { ...underclaim, admissionDigest: admissionDigestOf(underclaim) }
  }).status, 'BLOCK');
});

check('6. 篡改/含凭据的封条与准入报告拒绝组装', () => {
  assert.throws(() => createPublishedEvalReport({ seal: { ...emptySeal, note: '改写' }, admission: proxyAdmission }));
  assert.throws(() => createPublishedEvalReport({ seal: emptySeal, admission: { ...proxyAdmission, note: '改写' } }));
  const leaked = auditJudgeAdmission({ provider: { ...configuredProvider, apiKey: 'sk-secret' }, results: [] });
  assert.equal(leaked.status, 'BLOCK');
  assert.equal(JSON.stringify(leaked).includes('sk-secret'), false, '准入报告绝不外泄凭据');
  const tainted = { ...proxyAdmission, note: 'Authorization: Bearer sk-abc123' };
  delete tainted.admissionDigest;
  assert.throws(() => createPublishedEvalReport({
    seal: emptySeal, admission: { ...tainted, admissionDigest: admissionDigestOf(tainted) }
  }), /CREDENTIAL_LEAK/);
});

check('7. 发布报告篡改、伪造宣称与离线全量重放', () => {
  assert.equal(verifyPublishedEvalReport({ ...production, note: '改写' }).reason, 'FAIL_PUBLISH_TAMPER');
  assert.equal(verifyPublishedEvalReport(null).reason, 'FAIL_INPUT');
  const forged = { ...production, disclosure: { ...production.disclosure, realLLM: true } };
  delete forged.publishDigest;
  assert.equal(verifyPublishedEvalReport({ ...forged, publishDigest: digestOf(forged) }).reason, 'FAKE_REAL_LLM_CLAIM');
  const v = verifyPublishedEvalReport(calibratedProxy, { seal: fullSeal, admission: proxyAdmission, replay: fullReplay, drift: fullDrift });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.equal(v.replayed, 4);
});

check('8. Markdown 渲染与确定性', () => {
  const md = renderPublicEvalMarkdown(production);
  assert.ok(md.includes('**PROXY_ONLY_DISCLOSED**') && md.includes(production.publishDigest) && md.includes('不得声称'));
  assert.equal(createPublishedEvalReport({ seal: emptySeal, admission: proxyAdmission,
    title: 'NOVA 生产态评测披露', note: '未录入真实人工标注' }).publishDigest, production.publishDigest);
});

console.log('M16 NOVA ' + passed + '/' + passed);
