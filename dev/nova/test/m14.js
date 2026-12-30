/* NOVA M14 门禁 · 评测证据链分阶段重放与最小解锁路径 */
import assert from 'node:assert/strict';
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
import {
  EVAL_REPLAY_VERSION, digestOf, replayEvalChain, verifyEvalReplayReport, renderEvalReplayMarkdown
} from '../eval/evalReplay.js';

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
  judgeMode: 'offline-proxy-v1', configHash: hash128('nova-m14-test'),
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
const seal = createEvalSeal({
  plan, packets, dispatch, sheets, records, calibration, trendGate, bundle,
  configHash: suite.configHash, note: '端到端回放基线'
});
const full = { plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, seal };

check('1. 全链端到端回放 → PASS 且封条全量复验', () => {
  const r = replayEvalChain(full);
  assert.equal(r.version, EVAL_REPLAY_VERSION);
  assert.equal(r.status, 'PASS', JSON.stringify(r.blockers));
  assert.equal(r.stepCount, 9);
  assert.ok(r.steps.every(s => s.status === 'PASS'), JSON.stringify(r.steps));
  assert.equal(r.pendingActions.length, 0);
  assert.equal(r.sealAttestation, 'ATTESTED');
  assert.equal(r.realHumanData, true);
  assert.equal(r.realLLM, false);
  assert.equal(verifyEvalReplayReport(r).ok, true);
  assert.ok(renderEvalReplayMarkdown(r).includes('全链完整'));
});

check('2. 生产未标注态 → AWAITING_ANNOTATION，最小待办按序且不伪造', () => {
  const r = replayEvalChain({});
  assert.equal(r.status, 'AWAITING_ANNOTATION', JSON.stringify(r.blockers));
  assert.equal(r.realHumanData, false);
  assert.equal(r.pendingActions.length, 9);
  assert.deepEqual(r.pendingActions.map(a => a.chain), [
    'M8-plan', 'M8-packets', 'M10-dispatch', 'M10-blind', 'M9-import',
    'M5-calibration', 'M6-trend-gate', 'M11-bundle', 'M12-seal'
  ]);
  assert.ok(r.pendingActions.some(a => a.action.includes('真实双人人工标注')));
});

check('3. 前四阶段就绪但无标注 → AWAITING_ANNOTATION，仅剩五条待办', () => {
  const r = replayEvalChain({ plan, packets, dispatch, sheets });
  assert.equal(r.status, 'AWAITING_ANNOTATION', JSON.stringify(r.blockers));
  assert.equal(r.pendingActions.length, 5);
  assert.deepEqual(r.pendingActions.map(a => a.chain), [
    'M9-import', 'M5-calibration', 'M6-trend-gate', 'M11-bundle', 'M12-seal'
  ]);
});

check('4. 有真实标注未校准 → AWAITING_CALIBRATION', () => {
  const r = replayEvalChain({ plan, packets, dispatch, sheets, records });
  assert.equal(r.status, 'AWAITING_CALIBRATION', JSON.stringify(r.blockers));
  assert.equal(r.pendingActions.length, 4);
  assert.equal(r.pendingActions[0].chain, 'M5-calibration');
});

check('5. 顺序违规：无标注链却提供校准报告 → ORDER_VIOLATION 阻断', () => {
  const r = replayEvalChain({ plan, packets, dispatch, sheets, calibration });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('ORDER_VIOLATION:M5-calibration<-M9-import'), JSON.stringify(r.blockers));
});

check('6. 封条回放摘要漂移 → SEAL_REPLAY_MISMATCH 阻断', () => {
  const plan2 = planAnnotations(cases, { targetKappa: 0.65, confidence: 0.9 });
  const r = replayEvalChain({ ...full, plan: plan2 });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.some(x => x.startsWith('SEAL_REPLAY_MISMATCH:M8-plan')), JSON.stringify(r.blockers));
});

check('7. 报告防篡改、确定性与禁止伪造真实 LLM', () => {
  const r1 = replayEvalChain(full);
  const r2 = replayEvalChain(full);
  assert.equal(r1.replayDigest, r2.replayDigest);
  assert.equal(verifyEvalReplayReport({ ...r1, status: 'PASS', realHumanData: false }).reason, 'FAIL_REPLAY_TAMPER');
  assert.equal(verifyEvalReplayReport({ ...r1, stepCount: 8 }).reason, 'FAIL_REPLAY_TAMPER');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.throws(() => replayEvalChain({ ...full, realLLM: true }), /FAKE_REAL_LLM_FORBIDDEN/);
});

console.log('M14 NOVA ' + passed + '/7');
