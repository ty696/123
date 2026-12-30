/* NOVA M13 门禁：评测证据链漂移检测与待办编排 */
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
import { createEvalSeal, digestOf as sealDigestOf } from '../eval/evalSeal.js';
import {
  EVAL_DRIFT_VERSION, digestOf, detectEvalDrift, verifyEvalDriftReport, renderEvalDriftMarkdown
} from '../eval/evalDrift.js';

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
  judgeMode: 'offline-proxy-v1', configHash: hash128('nova-m13-test'),
  failures: [], unstable: [], decay: [],
  main: { IC: 1, EC_lore: 1, RC: 1, recall: 1, ooc: 1, charactereval: {} }
};
const scores = Object.fromEntries(plan.selectedIds.map((id, i) =>
  [id, (i % 2 ? 0.7 : 0.2) + (parseInt(hash128(id).slice(0, 8), 16) % 1000) / 20000]));
const invertedScores = Object.fromEntries(plan.selectedIds.map((id, i) =>
  [id, (i % 2 ? 0.2 : 0.7) + (parseInt(hash128(id).slice(0, 8), 16) % 1000) / 20000]));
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
const consensus = buildCalibrationInput(imp, { plan, cases, packets, scores }).pairs
  .map(p => ({ caseId: p.caseId, consensus: p.human }));
const calibration = buildCalibrationReport({ consensus, scores, threshold: 0.5 });
const suspendCalibration = buildCalibrationReport({ consensus, scores: invertedScores, threshold: 0.5 });
const trendGate = evaluateTrendGate(suite, calibration);
const suspendGate = evaluateTrendGate(suite, suspendCalibration);
const bundle = createHandoffBundle({ plan, packets, dispatch, sheets, records, calibration, from: 'B' });
const emptyBundle = createHandoffBundle({ plan, packets, dispatch, sheets, from: 'A' });
const seal = createEvalSeal({ plan, packets, dispatch, sheets, records, calibration, trendGate, bundle });
const emptySeal = createEvalSeal({ plan, packets, dispatch, sheets, trendGate: evaluateTrendGate(suite, null), bundle: emptyBundle });
const base = { plan, packets, dispatch, sheets, records, calibration, trendGate, bundle, seal };

console.log('NOVA M13 · 评测证据链漂移检测与待办编排');

check('1. 版本与摘要确定性', () => {
  assert.equal(EVAL_DRIFT_VERSION, 'nova-eval-drift-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
});

check('2. 生产未标注态 → AWAITING_ANNOTATION，不伪造标注', () => {
  const r = detectEvalDrift({ plan, packets, dispatch, sheets, seal: emptySeal });
  assert.equal(r.status, 'AWAITING_ANNOTATION', JSON.stringify(r.blockers.concat(r.drifts)));
  assert.equal(r.realHumanData, false);
  assert.equal(r.realLLM, false);
  assert.ok(r.todos.some(t => t.action === 'COLLECT_HUMAN_LABELS'));
  assert.equal(verifyEvalDriftReport(r).ok, true);
});

check('3. 全链同步且已校准 → IN_SYNC', () => {
  const r = detectEvalDrift(base);
  assert.equal(r.status, 'IN_SYNC', JSON.stringify(r.blockers.concat(r.drifts)));
  assert.equal(r.todos.length, 0);
  assert.equal(r.realHumanData, true);
});

check('4. 封条过期 → STALE / STALE_SEAL；封条篡改 → DRIFT_BLOCK', () => {
  const oldSeal = createEvalSeal({
    plan, packets, dispatch, sheets, records: records.slice(0, -1),
    trendGate: evaluateTrendGate(suite, null), note: '历史封条'
  });
  const r = detectEvalDrift({ ...base, seal: oldSeal });
  assert.equal(r.status, 'STALE', JSON.stringify(r.blockers.concat(r.drifts)));
  assert.ok(r.drifts.includes('STALE_SEAL'));
  assert.ok(r.actions.some(a => a.includes('重新生成 M12 评测证据封条')));
  const tampered = detectEvalDrift({ ...base, seal: { ...seal, note: '改写' } });
  assert.equal(tampered.status, 'DRIFT_BLOCK');
  assert.ok(tampered.blockers.includes('M12:SEAL_INVALID:FAIL_SEAL_TAMPER'));
});

check('5. 标注链末端前进 → CHAIN_AHEAD', () => {
  const r = detectEvalDrift({ ...base, records: records.slice(0, -1) });
  assert.ok(r.drifts.includes('CHAIN_AHEAD'), JSON.stringify(r.drifts));
  assert.equal(r.status, 'STALE');
});

check('6. 校准挂起与趋势闸门挂起 → CALIBRATION_SUSPENDED / TREND_SUSPENDED', () => {
  const r = detectEvalDrift({ ...base, calibration: suspendCalibration, trendGate: suspendGate });
  assert.equal(r.status, 'STALE');
  assert.ok(r.drifts.includes('CALIBRATION_SUSPENDED'), JSON.stringify(r.drifts));
  assert.ok(r.drifts.includes('TREND_SUSPENDED'), JSON.stringify(r.drifts));
  assert.ok(r.todos.some(t => t.action === 'IMPROVE_CALIBRATION'));
});

check('7. 校准已就绪但封条未签发 → ATTESTATION_STALE', () => {
  const body = { ...seal, attestation: 'NOT_CALIBRATED' };
  delete body.sealDigest;
  const staleSeal = { ...body, sealDigest: sealDigestOf(body) };
  const r = detectEvalDrift({ ...base, seal: staleSeal });
  assert.ok(r.drifts.includes('ATTESTATION_STALE'), JSON.stringify(r.drifts));
});

check('8. 报告篡改与盲态泄漏阻断', () => {
  const r = detectEvalDrift(base);
  assert.equal(verifyEvalDriftReport({ ...r, status: 'DRIFT_BLOCK' }).ok, false);
  assert.equal(verifyEvalDriftReport(null).ok, false);
  const leakySheets = sheets.slice(0, 1);
  assert.equal(detectEvalDrift({ ...base, sheets: leakySheets }).status, 'DRIFT_BLOCK');
  assert.equal(detectEvalDrift({ ...base, plan: { ...plan, targetKappa: 0.8 } }).status, 'DRIFT_BLOCK');
  assert.equal(detectEvalDrift({ ...base, bundle: { ...bundle, bundleDigest: '0'.repeat(32) } }).status, 'DRIFT_BLOCK');
});

check('9. Markdown 渲染与诚实披露', () => {
  const md = renderEvalDriftMarkdown(detectEvalDrift({ plan, packets, dispatch, sheets, seal: emptySeal }));
  assert.ok(md.includes('**AWAITING_ANNOTATION**') && md.includes('真实人工数据：**否（未录入）**') && md.includes('真实 LLM：**否**'));
  const full = renderEvalDriftMarkdown(detectEvalDrift(base));
  assert.ok(full.includes('**IN_SYNC**'));
  assert.throws(() => renderEvalDriftMarkdown({ ...detectEvalDrift(base), driftDigest: '0'.repeat(32) }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('eval', 'evalDrift.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`NOVA M13: ${passed}/10 全绿`);
