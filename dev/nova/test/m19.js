/* NOVA M19 门禁 · 评测全链总账与诚实披露状态机 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LEDGER_VERSION, MILESTONES, digestOf, rolesDigestOf,
  evaluateEvalLedger, verifyEvalLedger, renderEvalLedgerMarkdown
} from '../eval/evalLedger.js';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { hash128 } from '../src/hash.js';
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
import { detectEvalDrift } from '../eval/evalDrift.js';
import { createPublishedEvalReport, digestOf as reportDigestOf } from '../eval/reportPublish.js';
import { createPostReleaseWatch, digestOf as watchDigestOf } from '../eval/postReleaseWatch.js';
import { evaluateCatchup } from '../eval/catchupGate.js';
import { JUDGE_MODES } from '../src/judge.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

const rolesConfig = JSON.parse(fs.readFileSync(path.resolve('../handoff/roles.json'), 'utf8'));
const gates = { novaTests: true, llmProviderTests: true, independentRecompute: true };
const milestones = MILESTONES.map(id => ({ id, status: 'PASS' }));
const dDeliverables = ['dev/audit/M0-M15-独立复算报告.md'];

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
  judgeMode: 'offline-proxy-v1', configHash: hash128('nova-m19-test'),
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
const publishedReport = createPublishedEvalReport({
  seal: emptySeal, admission: proxyAdmission,
  title: 'NOVA 生产态评测披露', note: '未录入真实人工标注'
});
const liveProxyStatus = {
  ok: true, mode: JUDGE_MODES.PROXY, judgeVersion: 'nova-judge-1.0.0',
  provider: { configured: false, mode: JUDGE_MODES.PROXY, modelId: null, endpointHost: null },
  realLLMConfigured: false, disclosure: {}
};
const watch = createPostReleaseWatch({
  publishedReport, liveJudgeStatus: liveProxyStatus,
  admission: proxyAdmission,
  observedAt: '2026-12-31T06:50:00+08:00'
});
const catchup = evaluateCatchup({
  rolesConfig, publishedReport, watch, baselinePublishDigest: publishedReport.publishDigest,
  onlineActors: ['A'], evaluations: [], gateResults: gates, catchupSignedBy: []
});
const base = {
  rolesConfig, milestones, publishedReport, baselinePublishDigest: publishedReport.publishDigest,
  admission: proxyAdmission, watch, drift: fullDrift, catchupReport: catchup,
  gateResults: gates, onlineActors: ['A'], dDeliverables: [], catchupSignedBy: []
};

console.log('NOVA M19 · 评测全链总账与诚实披露状态机');

check('1. 版本、摘要确定性与真实 rolesDigest 复算', () => {
  assert.equal(LEDGER_VERSION, 'nova-eval-ledger-1.0.0');
  assert.equal(MILESTONES.length, 19);
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(rolesDigestOf(rolesConfig), rolesConfig.rolesDigest);
  assert.equal(publishedReport.status, 'PROXY_ONLY_DISCLOSED');
  assert.equal(watch.status, 'HEALTHY');
});

check('2. 真实评测链 + A 单独在线 → EVAL_CATCHUP_PENDING，缺口如实记账', () => {
  const r = evaluateEvalLedger(base);
  assert.equal(r.status, 'EVAL_CATCHUP_PENDING', JSON.stringify(r.blockers));
  assert.deepEqual(r.blockers, []);
  assert.deepEqual(r.unattested, ['real-human-annotations', 'real-llm-credentials']);
  assert.deepEqual(r.pendingDeliverables, [
    'dev/audit/M0-M15-独立复算报告.md', 'dev/handoff/上线补同步清单.md:C'
  ]);
  assert.equal(r.checks.length, 10);
  assert.ok(r.checks.every(c => c.ok));
  const v = verifyEvalLedger(r, base);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.ok(renderEvalLedgerMarkdown(r).includes('EVAL_CATCHUP_PENDING'));
});

check('3. 现行在线组合与 C 签收 → EVAL_CATCHUP_READY，披露等级不自动升级', () => {
  const fullCatchup = evaluateCatchup({
    rolesConfig, publishedReport, watch, baselinePublishDigest: publishedReport.publishDigest,
    onlineActors: ['A', 'C', 'E', 'F'], evaluations: [], gateResults: gates, catchupSignedBy: ['A', 'B', 'C']
  });
  const opts = {
    ...base, catchupReport: fullCatchup, onlineActors: ['A', 'C', 'E', 'F'],
    dDeliverables, catchupSignedBy: ['A', 'B', 'C']
  };
  const r = evaluateEvalLedger(opts);
  assert.equal(r.status, 'EVAL_CATCHUP_READY', JSON.stringify(r.blockers));
  assert.equal(r.publishedStatus, 'PROXY_ONLY_DISCLOSED');
  assert.equal(r.realLLM, false);
  assert.deepEqual(r.pendingDeliverables, []);
  assert.equal(verifyEvalLedger(r, opts).ok, true);
});

check('4. 里程碑缺失、角色摘要篡改、发布/准入/巡检漂移一律阻断', () => {
  assert.ok(evaluateEvalLedger({ ...base, milestones: milestones.slice(1) }).blockers.includes('MILESTONES_MISSING:M0'));
  assert.ok(evaluateEvalLedger({ ...base, rolesConfig: { ...rolesConfig, version: 'loom0-roles-9.9.9' } })
    .blockers.includes('ROLES_DIGEST_DRIFT'));
  assert.ok(evaluateEvalLedger({ ...base, baselinePublishDigest: '0'.repeat(32) }).blockers.includes('PUBLISH_DIGEST_DRIFT'));
  const { admissionDigest: _ad, ...admissionBody } = proxyAdmission;
  const badAdmission = { ...admissionBody, judgeMode: JUDGE_MODES.PINNED_LLM };
  assert.ok(evaluateEvalLedger({ ...base, admission: { ...badAdmission, admissionDigest: admissionDigestOf(badAdmission) } })
    .blockers.includes('ADMISSION_MODE_DRIFT'));
  const { watchDigest: _wd, ...watchBody } = watch;
  const driftedWatch = { ...watchBody, publishDigest: '0'.repeat(32) };
  assert.ok(evaluateEvalLedger({ ...base, watch: { ...driftedWatch, watchDigest: watchDigestOf(driftedWatch) } })
    .blockers.includes('POST_RELEASE_WATCH_PUBLISH_DRIFT'));
  assert.ok(evaluateEvalLedger({ ...base, catchupReport: { ...catchup, status: 'CATCHUP_BLOCK' } })
    .blockers.some(b => b.startsWith('CATCHUP_GATE_INVALID')));
});

check('5. 未授权真实 LLM 披露升级与凭据泄露拦截', () => {
  const { publishDigest: _d, ...body } = publishedReport;
  const forged = {
    ...body,
    status: 'CALIBRATED_REAL_LLM',
    disclosure: { ...body.disclosure, realLLM: true, judgeMode: 'pinned-llm-v1', scoreProvenance: 'pinned-llm' }
  };
  const tampered = { ...forged, publishDigest: reportDigestOf(forged) };
  assert.ok(evaluateEvalLedger({ ...base, publishedReport: tampered }).blockers.includes('UNATTESTED_DISCLOSURE_UPGRADE'));
  assert.throws(() => evaluateEvalLedger({ ...base, note: 'NOVA_LLM_API_KEY=sk-abc123' }), /CREDENTIAL_LEAK/);
});

check('6. 门禁降级与伪造 CATCHUP_READY 拦截', () => {
  assert.ok(evaluateEvalLedger({ ...base, gateResults: { ...gates, llmProviderTests: false } })
    .blockers.includes('GATE_RELAXED'));
  const fake = evaluateEvalLedger(base);
  const { ledgerDigest: _ld, ...fbody } = fake;
  const forgedStatus = { ...fbody, status: 'EVAL_CATCHUP_READY' };
  assert.equal(verifyEvalLedger({ ...forgedStatus, ledgerDigest: digestOf(forgedStatus) }).reason, 'FAKE_CATCHUP_READY');
  assert.equal(verifyEvalLedger({ ...fake, note: '篡改' }).reason, 'FAIL_LEDGER_TAMPER');
});

console.log('NOVA M19 通过 ' + passed + '/6');
