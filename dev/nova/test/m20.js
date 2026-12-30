/* NOVA M20 门禁 · 生产态 LLM 凭据绑定与披露升级 */
import assert from 'node:assert/strict';
import {
  CREDENTIAL_GATE_VERSION, digestOf, redactProvider,
  evaluateCredentialGate, verifyCredentialGate, renderCredentialGateMarkdown
} from '../eval/credentialGate.js';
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
import { createEvalSeal } from '../eval/evalSeal.js';
import { auditJudgeAdmission } from '../eval/judgeAdmission.js';
import { createPublishedEvalReport } from '../eval/reportPublish.js';
import { createPostReleaseWatch, digestOf as watchDigestOf } from '../eval/postReleaseWatch.js';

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
  judgeMode: JUDGE_MODES.PROXY, configHash: hash128('nova-m20-test'),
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

const emptySeal = createEvalSeal({ plan, packets, dispatch, sheets, configHash: suite.configHash });
const proxyAdmission = auditJudgeAdmission({ provider: null, results: [] });
const proxyReport = createPublishedEvalReport({
  seal: emptySeal, admission: proxyAdmission,
  title: 'NOVA 生产态评测披露', note: '未录入真实人工标注'
});
const liveProxyStatus = {
  ok: true, mode: JUDGE_MODES.PROXY, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: false, mode: JUDGE_MODES.PROXY, modelId: null, endpointHost: null },
  realLLMConfigured: false, disclosure: {}
};
const proxyWatch = createPostReleaseWatch({
  publishedReport: proxyReport, liveJudgeStatus: liveProxyStatus,
  admission: proxyAdmission, observedAt: '2026-12-31T07:00:00+08:00'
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
  seal: pinnedSeal, admission: realAdmission,
  title: 'NOVA 真实模型评测披露'
});
const liveRealStatus = {
  ok: true, mode: JUDGE_MODES.PINNED_LLM, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: true, mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL, endpointHost: 'llm.example.test' },
  realLLMConfigured: true, disclosure: {}
};
const realWatch = createPostReleaseWatch({
  publishedReport: realReport, liveJudgeStatus: liveRealStatus,
  admission: realAdmission, observedAt: '2026-12-31T07:00:00+08:00'
});

const noCred = redactProvider({ configured: false, status: 'NO_CREDENTIALS:NOVA_LLM_API_KEY', modelId: '' });
const withCred = redactProvider(configuredProvider);
const base = { provider: noCred, publishedReport: proxyReport, admission: proxyAdmission, watch: proxyWatch };

console.log('NOVA M20 · 生产态 LLM 凭据绑定与披露升级门禁');

check('1. 版本、摘要确定性与 redactProvider 永不保留 apiKey', () => {
  assert.equal(CREDENTIAL_GATE_VERSION, 'nova-credential-gate-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  const red = redactProvider({ ...configuredProvider, apiKey: 'sk-secret', endpoint: 'https://x/v1' });
  assert.equal(red.apiKey, undefined);
  assert.equal(red.endpoint, undefined);
  assert.equal(red.endpointHost, 'llm.example.test');
  assert.equal(proxyReport.status, 'PROXY_ONLY_DISCLOSED');
  assert.equal(realReport.status, 'CALIBRATED_REAL_LLM');
});

check('2. 未配置凭据 + 代理披露 → NO_CREDENTIALS 且全量重放', () => {
  const r = evaluateCredentialGate(base);
  assert.equal(r.status, 'NO_CREDENTIALS', JSON.stringify(r.blockers));
  assert.deepEqual(r.blockers, []);
  assert.equal(r.checks.length, 3);
  assert.ok(r.checks.every(c => c.ok));
  assert.equal(verifyCredentialGate(r, base).ok, true);
  assert.ok(renderCredentialGateMarkdown(r).includes('NO_CREDENTIALS'));
});

check('3. 未配置凭据却伪造真实 LLM 披露 → 阻断', () => {
  const r = evaluateCredentialGate({ ...base, publishedReport: realReport });
  assert.equal(r.status, 'CREDENTIAL_GATE_BLOCK');
  assert.ok(r.blockers.includes('UNCONFIGURED_REAL_LLM_CLAIM'));
});

check('4. 凭据已配置但未经 M15/M16 签发 → UNATTESTED_REAL_LLM_AVAILABLE 阻断', () => {
  const r = evaluateCredentialGate({ ...base, provider: withCred });
  assert.equal(r.status, 'CREDENTIAL_GATE_BLOCK');
  assert.ok(r.blockers.includes('UNATTESTED_REAL_LLM_AVAILABLE'));
  const half = evaluateCredentialGate({ ...base, provider: withCred, publishedReport: realReport, admission: realAdmission });
  assert.ok(half.blockers.includes('UNATTESTED_REAL_LLM_AVAILABLE'));
});

check('5. 已配置 + M15 PASS + M16 CALIBRATED_REAL_LLM + M17 HEALTHY → CREDENTIALS_ATTESTED', () => {
  const opts = {
    provider: withCred, publishedReport: realReport,
    admission: realAdmission, watch: realWatch
  };
  const r = evaluateCredentialGate(opts);
  assert.equal(r.status, 'CREDENTIALS_ATTESTED', JSON.stringify(r.blockers));
  assert.equal(r.attested, true);
  assert.equal(r.modelId, MODEL);
  const v = verifyCredentialGate(r, opts);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.ok(renderCredentialGateMarkdown(r).includes('CREDENTIALS_ATTESTED'));
});

check('6. 模型别名、模式错配、主机缺失、巡检阻断与泄露/伪造拦截', () => {
  const alias = evaluateCredentialGate({
    ...base, provider: { ...withCred, modelId: 'latest', status: 'READY' }
  });
  assert.ok(alias.blockers.includes('MODEL_ID_NOT_PINNED'));
  const mode = evaluateCredentialGate({ ...base, provider: { ...withCred, mode: JUDGE_MODES.PROXY } });
  assert.ok(mode.blockers.includes('PROVIDER_MODE_MISMATCH'));
  const host = evaluateCredentialGate({ ...base, provider: { ...withCred, endpointHost: null } });
  assert.ok(host.blockers.includes('ENDPOINT_HOST_MISSING'));
  const { watchDigest: _wd, ...driftBody } = realWatch;
  const driftWatch = { ...driftBody, status: 'DRIFT_BLOCK', blockers: ['LIVE_JUDGE_MODE_DRIFT'] };
  const drift = evaluateCredentialGate({
    provider: withCred, publishedReport: realReport, admission: realAdmission,
    watch: { ...driftWatch, watchDigest: watchDigestOf(driftWatch) }
  });
  assert.ok(drift.blockers.includes('WATCH_DRIFT_BLOCK'));
  assert.throws(() => evaluateCredentialGate({ ...base, note: 'Authorization: Bearer sk-abc123' }), /CREDENTIAL_LEAK/);
  const ok = evaluateCredentialGate({
    provider: withCred, publishedReport: realReport, admission: realAdmission, watch: realWatch
  });
  const { gateDigest: _gd, ...fbody } = ok;
  const forged = { ...fbody, status: 'CREDENTIALS_ATTESTED', attested: false };
  assert.equal(verifyCredentialGate({ ...forged, gateDigest: digestOf(forged) }).reason, 'FAKE_ATTESTATION');
  assert.equal(verifyCredentialGate({ ...ok, note: '篡改' }).reason, 'FAIL_GATE_TAMPER');
});

console.log('NOVA M20 通过 ' + passed + '/6');
