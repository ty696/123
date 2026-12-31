/* NOVA M18 门禁 · 掉线不停工与对外披露补同步 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { hash128 } from '../src/hash.js';
import { JUDGE_MODES } from '../src/judge.js';
import { buildCaseSet } from '../eval/cases.js';
import { planAnnotations, buildBlindPackets } from '../eval/annotationPlan.js';
import { createDispatchPlan, buildAssignmentSheet, assembleRecords } from '../eval/blindDispatch.js';
import { importAnnotations, buildCalibrationInput } from '../eval/annotationImport.js';
import { buildCalibrationReport } from '../eval/calibration.js';
import { evaluateTrendGate } from '../eval/calibrationGate.js';
import { createHandoffBundle } from '../eval/handoffBundle.js';
import { createEvalSeal } from '../eval/evalSeal.js';
import { auditJudgeAdmission } from '../eval/judgeAdmission.js';
import { detectEvalDrift } from '../eval/evalDrift.js';
import { createPublishedEvalReport, digestOf as reportDigestOf } from '../eval/reportPublish.js';
import { createPostReleaseWatch, digestOf as watchDigestOf } from '../eval/postReleaseWatch.js';
import {
  CATCHUP_VERSION, digestOf, evaluateCatchup,
  verifyCatchupReport, renderCatchupMarkdown
} from '../eval/catchupGate.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

const rolesConfig = JSON.parse(fs.readFileSync(path.resolve('../handoff/roles.json'), 'utf8'));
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
  judgeMode: JUDGE_MODES.PROXY, configHash: hash128('nova-m18-test'),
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
const fullDrift = detectEvalDrift({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, seal: fullSeal });
const production = createPublishedEvalReport({
  seal: emptySeal, admission: proxyAdmission,
  title: 'NOVA 生产态评测披露', note: '未录入真实人工标注'
});
const calibratedProxy = createPublishedEvalReport({
  seal: fullSeal, admission: proxyAdmission, drift: fullDrift,
  title: 'NOVA 已校准代理评测'
});
const liveProxyStatus = {
  ok: true, mode: JUDGE_MODES.PROXY, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: false, mode: JUDGE_MODES.PROXY, modelId: null, endpointHost: null },
  realLLMConfigured: false, disclosure: {}
};
const watch = createPostReleaseWatch({ publishedReport: production, liveJudgeStatus: liveProxyStatus });
const gates = { novaTests: true, llmProviderTests: true, independentRecompute: true };
const base = {
  rolesConfig, publishedReport: production, watch,
  baselinePublishDigest: production.publishDigest,
  onlineActors: ['A'],
  evaluations: [{ actor: 'A', path: 'dev/nova/eval/catchupGate.js', judgeMode: JUDGE_MODES.PROXY }],
  gateResults: gates, catchupSignedBy: []
};

console.log('NOVA M18 · 掉线不停工与对外披露补同步门禁');

check('1. 版本、摘要确定性与真实 liveness 策略', () => {
  assert.equal(CATCHUP_VERSION, 'nova-catchup-gate-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(rolesConfig.version, 'loom0-roles-8.0.0');
  assert.equal(rolesConfig.liveness.policy, 'ONLINE_CONTINUE_OFFLINE_CATCHUP');
  assert.equal(production.status, 'PROXY_ONLY_DISCLOSED');
});

check('2. A 单独在线推进（C/E/F 掉线）→ OFFLINE_CONTINUE', () => {
  const r = evaluateCatchup(base);
  assert.equal(r.status, 'OFFLINE_CONTINUE', JSON.stringify(r.blockers));
  assert.deepEqual(r.offlineActors, ['C', 'E', 'F']);
  assert.ok(r.warnings.includes('OFFLINE_CATCHUP_PENDING:C,E,F'));
  assert.equal(r.checks.length, 7);
  assert.ok(r.checks.every(c => c.ok));
  const v = verifyCatchupReport(r, base);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.ok(renderCatchupMarkdown(r).includes('OFFLINE_CONTINUE'));
});

check('3. 现行在线组合签收 → CATCHUP_READY，已校准代理态同样通过', () => {
  const r1 = evaluateCatchup({ ...base, onlineActors: ['A', 'C', 'E', 'F'], catchupSignedBy: ['A', 'B', 'C'] });
  assert.equal(r1.status, 'CATCHUP_READY', JSON.stringify(r1.blockers));
  assert.deepEqual(r1.warnings, []);
  const r2 = evaluateCatchup({
    ...base, publishedReport: calibratedProxy,
    watch: createPostReleaseWatch({ publishedReport: calibratedProxy, liveJudgeStatus: liveProxyStatus }),
    baselinePublishDigest: calibratedProxy.publishDigest,
    onlineActors: ['A', 'C', 'E', 'F'], catchupSignedBy: ['A', 'B', 'C']
  });
  assert.equal(r2.status, 'CATCHUP_READY', JSON.stringify(r2.blockers));
});

check('4. 对外披露摘要漂移与裁判模式漂移阻断', () => {
  const { publishDigest, ...pbody } = production;
  const changed = { ...pbody, note: '掉线期间被改写' };
  const tampered = { ...changed, publishDigest: reportDigestOf(changed) };
  assert.ok(evaluateCatchup({ ...base, publishedReport: tampered }).blockers.includes('PUBLISH_DIGEST_DRIFT'));
  assert.ok(evaluateCatchup({
    ...base, evaluations: [{ actor: 'A', judgeMode: JUDGE_MODES.PINNED_LLM }]
  }).blockers.includes('JUDGE_MODE_DRIFT:pinned-llm-v1'));
});

check('5. 伪造真实 LLM / 真实人工标注 / 触碰凭据 / 代签一律阻断', () => {
  assert.ok(evaluateCatchup({
    ...base, evaluations: [{ actor: 'A', realLLM: true }]
  }).blockers.includes('UNATTESTED_REAL_LLM_CLAIM'));
  assert.ok(evaluateCatchup({
    ...base, evaluations: [{ actor: 'A', realHumanData: true }]
  }).blockers.includes('UNATTESTED_HUMAN_DATA_CLAIM'));
  assert.ok(evaluateCatchup({
    ...base, evaluations: [{ actor: 'A', credentialsTouched: true }]
  }).blockers.includes('CREDENTIAL_TOUCHED:-'));
  assert.ok(evaluateCatchup({
    ...base, onlineActors: ['A', 'C'], evaluations: [{ actor: 'A', signedBy: 'E' }]
  }).blockers.includes('PROXY_SIGNATURE:-'));
});

check('6. 掉线端产出与 M17 巡检联动阻断', () => {
  assert.ok(evaluateCatchup({
    ...base, evaluations: [{ actor: 'C', path: 'dev/audit/C-评测复核.md' }]
  }).blockers.includes('OFFLINE_ACTOR_EVALUATION:C'));
  const mkWatch = patch => {
    const { watchDigest: _ignore, ...wbody } = { ...watch, ...patch };
    return { ...wbody, watchDigest: watchDigestOf(wbody) };
  };
  assert.ok(evaluateCatchup({
    ...base, watch: mkWatch({ status: 'DRIFT_BLOCK', blockers: ['LIVE_JUDGE_MODE_DRIFT'] })
  }).blockers.includes('WATCH_DRIFT_BLOCK'));
  assert.ok(evaluateCatchup({
    ...base, watch: mkWatch({ publishDigest: calibratedProxy.publishDigest })
  }).blockers.includes('WATCH_PUBLISH_DRIFT'));
});

check('7. 门禁降级与 liveness 策略篡改阻断', () => {
  assert.ok(evaluateCatchup({ ...base, gateResults: { ...gates, llmProviderTests: false } }).blockers.includes('GATE_RELAXED'));
  const bad = { ...rolesConfig, liveness: { ...rolesConfig.liveness, noGateRelaxation: false } };
  assert.ok(evaluateCatchup({ ...base, rolesConfig: bad }).blockers.includes('LIVENESS_POLICY_INVALID'));
});

check('8. 篡改、伪造状态与凭据泄露拦截', () => {
  const r = evaluateCatchup(base);
  const { catchupDigest, ...body } = r;
  assert.equal(verifyCatchupReport({ ...body, catchupDigest: '0'.repeat(32) }).reason, 'FAIL_CATCHUP_TAMPER');
  const fake = { ...body, status: 'CATCHUP_BLOCK', blockers: [] };
  assert.equal(verifyCatchupReport({ ...fake, catchupDigest: digestOf(fake) }).reason, 'FAKE_CATCHUP_BLOCK');
  assert.throws(() => evaluateCatchup({ ...base, note: 'Authorization: Bearer sk-abc123' }), /CREDENTIAL_LEAK/);
});

console.log('NOVA M18 ' + passed + '/8');
