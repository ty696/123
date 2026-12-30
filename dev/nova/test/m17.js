/* NOVA M17 门禁 · 对外评测披露一致性持续巡检 */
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
import { createEvalSeal } from '../eval/evalSeal.js';
import { auditJudgeAdmission, digestOf as admissionDigestOf } from '../eval/judgeAdmission.js';
import { replayEvalChain } from '../eval/evalReplay.js';
import { detectEvalDrift, digestOf as driftDigestOf } from '../eval/evalDrift.js';
import { createPublishedEvalReport, verifyPublishedEvalReport, digestOf as reportDigestOf } from '../eval/reportPublish.js';
import {
  WATCH_VERSION, digestOf, createPostReleaseWatch,
  verifyPostReleaseWatch, renderPostReleaseWatchMarkdown
} from '../eval/postReleaseWatch.js';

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
  judgeMode: 'offline-proxy-v1', configHash: hash128('nova-m17-test'),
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
const fullReplay = replayEvalChain({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, seal: fullSeal });
const fullDrift = detectEvalDrift({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, seal: fullSeal });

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
const liveProxyStatus = {
  ok: true, mode: JUDGE_MODES.PROXY, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: false, mode: JUDGE_MODES.PROXY, modelId: null, endpointHost: null },
  realLLMConfigured: false, disclosure: {}
};
const liveRealStatus = {
  ok: true, mode: JUDGE_MODES.PINNED_LLM, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: true, mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL, endpointHost: 'llm.example.test' },
  realLLMConfigured: true, disclosure: {}
};
const base = { publishedReport: production, liveJudgeStatus: liveProxyStatus, observedAt: '2026-12-30T22:40:00+08:00' };

console.log('NOVA M17 · 对外评测披露一致性持续巡检');

check('1. 版本与摘要确定性', () => {
  assert.equal(WATCH_VERSION, 'nova-post-release-watch-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(production.status, 'PROXY_ONLY_DISCLOSED');
  assert.equal(calibratedProxy.status, 'CALIBRATED_PROXY');
  assert.equal(calibratedReal.status, 'CALIBRATED_REAL_LLM');
});

check('2. 生产代理披露 + 线上只读探测一致 → HEALTHY 且全量重放', () => {
  const r = createPostReleaseWatch(base);
  assert.equal(r.status, 'HEALTHY', JSON.stringify(r.blockers));
  assert.deepEqual(r.blockers, []);
  assert.equal(r.checks.length, 4);
  assert.ok(r.checks.every(c => c.ok));
  const v = verifyPostReleaseWatch(r, base);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.ok(renderPostReleaseWatchMarkdown(r).includes('HEALTHY'));
});

check('3. 已校准代理态与真实模型态各自 HEALTHY', () => {
  const proxy = createPostReleaseWatch({
    publishedReport: calibratedProxy, liveJudgeStatus: liveProxyStatus,
    admission: proxyAdmission, drift: fullDrift
  });
  assert.equal(proxy.status, 'HEALTHY', JSON.stringify(proxy.blockers));
  const real = createPostReleaseWatch({
    publishedReport: calibratedReal, liveJudgeStatus: liveRealStatus,
    admission: realAdmission
  });
  assert.equal(real.status, 'HEALTHY', JSON.stringify(real.blockers));
  assert.equal(real.realLLM, true);
});

check('4. 线上裁判模式漂移与未准入真实 LLM 一律阻断', () => {
  const drift = createPostReleaseWatch({
    ...base,
    liveJudgeStatus: { ...liveRealStatus, mode: JUDGE_MODES.PINNED_LLM }
  });
  assert.equal(drift.status, 'DRIFT_BLOCK');
  assert.ok(drift.blockers.includes('LIVE_JUDGE_MODE_DRIFT'));
  assert.ok(drift.blockers.includes('UNATTESTED_REAL_LLM_AVAILABLE'));
  const missing = createPostReleaseWatch({ ...base, liveJudgeStatus: null });
  assert.ok(missing.blockers.includes('LIVE_JUDGE_STATUS_MISSING'));
  const fail = createPostReleaseWatch({ ...base, liveJudgeStatus: { ...liveProxyStatus, ok: false } });
  assert.ok(fail.blockers.includes('LIVE_JUDGE_STATUS_FAIL'));
});

check('5. 真实 LLM 披露后线上配置丢失 / 模型漂移 / 未固定版本阻断', () => {
  const rbase = { publishedReport: calibratedReal, liveJudgeStatus: liveRealStatus, admission: realAdmission };
  const lost = createPostReleaseWatch({ ...rbase, liveJudgeStatus: liveProxyStatus });
  assert.ok(lost.blockers.includes('LIVE_JUDGE_MODE_DRIFT'));
  assert.ok(lost.blockers.includes('LIVE_REAL_LLM_LOST'));
  const model = createPostReleaseWatch({
    ...rbase,
    liveJudgeStatus: { ...liveRealStatus, provider: { ...liveRealStatus.provider, modelId: 'nova-judge-other-2026' } }
  });
  assert.ok(model.blockers.includes('LIVE_MODEL_DRIFT'));
  const unpinned = createPostReleaseWatch({
    ...rbase,
    liveJudgeStatus: { ...liveRealStatus, provider: { ...liveRealStatus.provider, modelId: null } }
  });
  assert.ok(unpinned.blockers.includes('LIVE_MODEL_UNPINNED'));
});

check('6. M15 准入与 M13 漂移联动阻断', () => {
  const unbound = createPostReleaseWatch({ ...base, admission: realAdmission });
  assert.ok(unbound.blockers.includes('ADMISSION_DIGEST_DRIFT'));
  const badAdmission = { ...proxyAdmission, status: 'BLOCK' };
  delete badAdmission.admissionDigest;
  const blocked = createPostReleaseWatch({
    ...base, admission: { ...badAdmission, admissionDigest: admissionDigestOf(badAdmission) }
  });
  assert.ok(blocked.blockers.includes('ADMISSION_DIGEST_DRIFT'));
  const invalid = createPostReleaseWatch({ ...base, admission: { ...proxyAdmission, note: '改写' } });
  assert.ok(invalid.blockers.some(x => x.startsWith('ADMISSION_INVALID:')));
  const mkDrift = status => {
    const { driftDigest: _ignore, ...body } = { ...fullDrift, status };
    return { ...body, driftDigest: driftDigestOf(body) };
  };
  const driftBlock = createPostReleaseWatch({ ...base, drift: mkDrift('DRIFT_BLOCK') });
  assert.ok(driftBlock.blockers.includes('EVAL_DRIFT_BLOCK'));
  const driftStale = createPostReleaseWatch({ ...base, drift: mkDrift('STALE') });
  assert.ok(driftStale.warnings.includes('EVAL_DRIFT_STALE'));
});

check('7. 篡改、伪造健康态与凭据泄露拦截', () => {
  const r = createPostReleaseWatch(base);
  const { watchDigest, ...body } = r;
  assert.equal(verifyPostReleaseWatch({ ...body, watchDigest: '0'.repeat(32) }).reason, 'FAIL_WATCH_TAMPER');
  const fake = { ...body, status: 'HEALTHY', blockers: ['LIVE_JUDGE_MODE_DRIFT'] };
  assert.equal(verifyPostReleaseWatch({ ...fake, watchDigest: digestOf(fake) }).reason, 'FAKE_HEALTHY');
  assert.throws(() => createPostReleaseWatch({
    ...base, note: 'Authorization: Bearer sk-abc123'
  }), /CREDENTIAL_LEAK/);
  assert.equal(verifyPostReleaseWatch({ ...r, note: 'Bearer sk-abc123', watchDigest: digestOf({ ...body, note: 'Bearer sk-abc123' }) }).reason, 'CREDENTIAL_LEAK');
});

check('8. 披露自洽篡改拦截', () => {
  const { publishDigest, ...pbody } = production;
  const forged = {
    ...pbody,
    disclosure: { ...pbody.disclosure, scoreProvenance: 'pinned-llm' }
  };
  const tamperedPublished = { ...forged, publishDigest: reportDigestOf(forged) };
  assert.equal(verifyPublishedEvalReport(tamperedPublished).ok, true);
  const r = createPostReleaseWatch({ ...base, publishedReport: tamperedPublished });
  assert.equal(r.status, 'DRIFT_BLOCK');
  assert.ok(r.blockers.includes('DISCLOSURE_INCONSISTENT'));
});

console.log('NOVA M17 ' + passed + '/8');
