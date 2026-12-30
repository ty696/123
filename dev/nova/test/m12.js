/* NOVA M12 门禁：评测证据封存与可复验审计轨迹 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
import {
  EVAL_SEAL_VERSION, digestOf, createEvalSeal, verifyEvalSeal, renderEvalSealMarkdown
} from '../eval/evalSeal.js';

let passed = 0;
function check(name, fn) {
  assert.ok(typeof name === 'string' && name.length > 0);
  fn();
  passed++;
  console.log('  PASS  ' + name);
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
  judgeMode: 'offline-proxy-v1', configHash: hash128('nova-m12-test'),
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
const invertedScores = Object.fromEntries(plan.selectedIds.map((id, i) =>
  [id, (i % 2 ? 0.2 : 0.7) + (parseInt(hash128(id).slice(0, 8), 16) % 1000) / 20000]));
const suspendCalibration = buildCalibrationReport({ consensus, scores: invertedScores, threshold: 0.5 });
const trendGate = evaluateTrendGate(suite, calibration);
const bundle = createHandoffBundle({ plan, packets, dispatch, sheets, records, calibration, from: 'B', note: '双人标注完成' });
const emptyBundle = createHandoffBundle({ plan, packets, dispatch, sheets, from: 'A', note: '待双人标注' });
const uncalGate = evaluateTrendGate(suite, null);

console.log('NOVA M12 · 评测证据封存与可复验审计轨迹');

check('1. 版本、摘要确定性与真实数据基线', () => {
  assert.equal(EVAL_SEAL_VERSION, 'nova-eval-seal-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(imp.status, 'IMPORTED');
  assert.equal(ci.status, 'READY_FOR_CALIBRATION');
  assert.equal(calibration.stats.status, 'TREND_ONLY');
  assert.equal(trendGate.trendSuspended, false);
  assert.equal(uncalGate.trendSuspended, true);
});

check('2. 无真实标注 → NO_ANNOTATIONS / NOT_CALIBRATED', () => {
  const seal = createEvalSeal({ plan, packets, dispatch, sheets, trendGate: uncalGate, bundle: emptyBundle, note: '未录入人工标注' });
  assert.equal(seal.status, 'NO_ANNOTATIONS');
  assert.equal(seal.attestation, 'NOT_CALIBRATED');
  assert.equal(seal.realHumanData, false);
  assert.equal(seal.realLLM, false);
  assert.equal(seal.recordCount, 0);
  assert.equal(seal.evidence.length, 6);
  assert.equal(verifyEvalSeal(seal).ok, true);
});

check('3. 有标注未校准 → AWAITING_CALIBRATION', () => {
  const seal = createEvalSeal({ plan, packets, dispatch, sheets, records });
  assert.equal(seal.status, 'AWAITING_CALIBRATION');
  assert.equal(seal.attestation, 'NOT_CALIBRATED');
  assert.equal(seal.chainTip, records[records.length - 1].hash);
  assert.equal(verifyEvalSeal(seal).ok, true);
});

check('4. 真实标注 + 校准 + 交接包 → CALIBRATED / ATTESTED', () => {
  const seal = createEvalSeal({
    plan, packets, dispatch, sheets, records, calibration, trendGate, bundle,
    configHash: suite.configHash, note: '双端评测闭环'
  });
  assert.equal(seal.status, 'CALIBRATED');
  assert.equal(seal.attestation, 'ATTESTED');
  assert.equal(seal.realHumanData, true);
  assert.equal(seal.realLLM, false);
  assert.equal(seal.evidence.length, 8);
  assert.equal(verifyEvalSeal(seal).ok, true);
});

check('5. 校准挂起 → SUSPEND_TREND_ALERT，不签发', () => {
  assert.equal(suspendCalibration.stats.status, 'SUSPEND_TREND_ALERT');
  const suspendGate = evaluateTrendGate(suite, suspendCalibration);
  const seal = createEvalSeal({ plan, packets, dispatch, sheets, records, calibration: suspendCalibration, trendGate: suspendGate });
  assert.equal(seal.status, 'SUSPEND_TREND_ALERT');
  assert.equal(seal.attestation, 'NOT_CALIBRATED');
});

check('6. 封条篡改、伪造签发与真实 LLM 冒充拦截', () => {
  const seal = createEvalSeal({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle });
  assert.equal(verifyEvalSeal({ ...seal, attestation: 'ATTESTED', note: '改' }).ok, false);
  assert.equal(verifyEvalSeal({ ...seal, realLLM: true }).ok, false);
  assert.equal(verifyEvalSeal({ ...seal, evidence: [] }).ok, false);
  assert.equal(verifyEvalSeal(null).ok, false);
  const fakeBody = { ...seal, realHumanData: false };
  delete fakeBody.sealDigest;
  assert.equal(verifyEvalSeal({ ...fakeBody, sealDigest: digestOf(fakeBody) }).reason, 'FAKE_ATTESTATION');
  assert.throws(() => createEvalSeal({ plan, packets, dispatch, sheets, realLLM: true }), /FAKE_REAL_LLM_FORBIDDEN/);
});

check('7. 离线全量重放：各阶段逐项比对', () => {
  const seal = createEvalSeal({
    plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, configHash: suite.configHash
  });
  const v = verifyEvalSeal(seal, { plan, packets, dispatch, sheets, records, calibration, trendGate, bundle });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.equal(v.replayed, 8);
  assert.equal(verifyEvalSeal(seal, { plan: { ...plan, targetKappa: 0.8 } }).reason, 'FAIL_REPLAY_M8-plan:FAIL_PLAN_TAMPER');
  assert.equal(verifyEvalSeal(seal, { plan, packets: packets.slice(0, -1) }).reason, 'REPLAY_MISMATCH:M8-packets');
  assert.equal(verifyEvalSeal(seal, { bundle: emptyBundle }).reason, 'REPLAY_MISMATCH:M11-bundle');
});

check('8. 跨阶段错配与无标注伪造校准一律拒绝', () => {
  assert.throws(() => createEvalSeal({ plan, packets, dispatch, sheets, calibration }), /无真实标注链/);
  assert.throws(() => createEvalSeal({ plan, packets, dispatch: { ...dispatch, planDigest: '0'.repeat(32) }, sheets }), /分发单校验失败/);
  assert.throws(() => createEvalSeal({ plan, packets, dispatch, sheets: sheets.slice(0, 1), records }), /盲态回收审计未通过/);
  assert.throws(() => createEvalSeal({ plan, packets, dispatch, sheets, records, calibration, trendGate: uncalGate }), /趋势闸门与校准报告版本错配/);
  assert.throws(() => createEvalSeal({ plan, packets, dispatch, sheets, records, calibration, bundle: emptyBundle }), /交接包标注链末端/);
  assert.throws(() => createEvalSeal({ plan, packets, dispatch, sheets, records, calibration: buildCalibrationReport({ consensus, scores, source: 'real-llm' }) }), /judgeMode 不一致/);
});

check('9. Markdown 渲染与诚实披露', () => {
  const sealed = createEvalSeal({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle });
  const md = renderEvalSealMarkdown(sealed);
  assert.ok(md.includes('**ATTESTED**') && md.includes(sealed.sealDigest) && md.includes('真实 LLM：**否**'));
  const empty = createEvalSeal({ plan, packets, dispatch, sheets });
  const mdEmpty = renderEvalSealMarkdown(empty);
  assert.ok(mdEmpty.includes('**NO_ANNOTATIONS**') && mdEmpty.includes('真实人工数据：**否（未录入）**'));
  assert.throws(() => renderEvalSealMarkdown({ ...sealed, sealDigest: '0'.repeat(32) }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('eval', 'evalSeal.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`NOVA M12: ${passed}/10 全绿`);
