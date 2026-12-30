/* NOVA M9 门禁：真实人工标注导入与校准闭环 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { hash128 } from '../src/hash.js';
import { createAnnotationLog } from '../src/annotation.js';
import { buildCaseSet } from '../eval/cases.js';
import { planAnnotations, buildBlindPackets } from '../eval/annotationPlan.js';
import { buildCalibrationReport, verifyCalibrationReport } from '../eval/calibration.js';
import { suiteProxyScores, evaluateTrendGate } from '../eval/calibrationGate.js';
import {
  IMPORT_VERSION, digestOf, importAnnotations, buildCalibrationInput,
  buildImportReport, verifyImportReport, renderImportMarkdown
} from '../eval/annotationImport.js';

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
const { packets, packetsDigest } = buildBlindPackets(plan, cases, texts);
const suite = {
  caseResults: plan.selectedIds.map(caseId => ({ caseId })),
  judgeMode: 'offline-proxy-v1', configHash: hash128('nova-m9-test'),
  failures: [], unstable: [], decay: [],
  main: { IC: 1, EC_lore: 1, RC: 1, recall: 1, ooc: 1, charactereval: {} }
};
/* 确定性对齐分数（模拟已通过校准的 B 轨输出；不使用随机数，正负样本均有） */
const scores = Object.fromEntries(plan.selectedIds.map((id, i) =>
  [id, (i % 2 ? 0.7 : 0.2) + (parseInt(hash128(id).slice(0, 8), 16) % 1000) / 20000]));
const proxyScores = suiteProxyScores(suite);

function annotate({ agree = true, oneAnnotator = false, arbitrate = false } = {}) {
  const log = createAnnotationLog();
  const byCase = new Map(plan.selectedIds.map((id, i) => [id, i % 2]));
  for (const p of packets) {
    const label = byCase.get(p.caseId);
    const r1 = log.append(p, { annotator: 'annotator-a', label, note: '符合锚点' });
    if (oneAnnotator) continue;
    const r2 = log.append(p, { annotator: 'annotator-b', label: agree ? label : 1 - label });
    if (!agree && arbitrate) {
      log.append(p, { annotator: 'arbiter', label, role: 'arbiter', references: [r1.hash, r2.hash] });
    }
  }
  return log;
}

console.log('NOVA M9 · 真实人工标注导入与校准闭环');

check('1. 版本、摘要与盲测包基线', () => {
  assert.equal(IMPORT_VERSION, 'nova-annotation-import-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(packets.length, plan.sampleSize);
  assert.equal(Object.keys(scores).length, plan.sampleSize);
  assert.ok(Object.values(scores).every(s => typeof s === 'number' && s >= 0 && s <= 1));
});

check('2. 未录入人工标注 → NO_ANNOTATIONS，绝不伪金标', () => {
  const imp = importAnnotations([], { plan, packets });
  assert.equal(imp.status, 'NO_ANNOTATIONS');
  assert.equal(imp.realHumanData, false);
  assert.equal(imp.realLLM, false);
  const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
  assert.equal(ci.status, 'NO_ANNOTATIONS');
  assert.deepEqual(ci.pairs, []);
  assert.equal(ci.calibration, null);
  const rep = buildImportReport(imp, ci);
  assert.equal(rep.status, 'NO_ANNOTATIONS');
  assert.equal(rep.realHumanData, false);
});

check('3. 标注链导入成功且绑定链末端', () => {
  const log = annotate();
  const imp = importAnnotations(log.records(), { plan, packets, expectedTip: log.tip() });
  assert.equal(imp.status, 'IMPORTED');
  assert.equal(imp.realHumanData, true);
  assert.equal(imp.recordCount, log.records().length);
  assert.equal(imp.tip, log.tip());
  assert.equal(imp.planDigest, plan.planDigest);
  assert.equal(importAnnotations(log.records(), { plan, packets, expectedTip: '0'.repeat(32) }).status, 'FAIL_INTEGRITY');
});

check('4. 篡改、未知盲测包、重复与身份越权一律拦截', () => {
  const log = annotate();
  const good = log.records();
  assert.ok(importAnnotations(good.map((r, i) => i === 0 ? { ...r, label: r.label === 0 ? 1 : 0 } : r), { plan, packets }).reasons.some(x => x.startsWith('CHAIN:')));
  assert.ok(importAnnotations([{ ...good[0], packetId: '0'.repeat(32) }, ...good.slice(1)], { plan, packets }).reasons.some(x => x.startsWith('CHAIN:')));
  assert.ok(importAnnotations([...good, { ...good[0] }], { plan, packets }).reasons.some(x => x.startsWith('CHAIN:')));
  // 重放另一套盲测包但保持自身哈希链合法 → 越界包被检出
  const other = buildBlindPackets(plan, cases, Object.fromEntries(plan.selectedIds.map((id, i) =>
    [id, { text: '星澜在第七档案室留下了另一条记录 ' + i, context: { caseId: id, round: i + 1 } }]))).packets;
  const foreign = createAnnotationLog();
  foreign.append(other[0], { annotator: 'annotator-a', label: 1 });
  foreign.append(other[0], { annotator: 'annotator-b', label: 1 });
  assert.equal(importAnnotations(foreign.records(), { plan, packets }).reasons[0], 'UNKNOWN_PACKET:' + other[0].packetId);
  assert.equal(importAnnotations([], { plan, packets: packets.map((p, i) => i === 0 ? { ...p, text: '篡改' } : p) }).status, 'FAIL_INTEGRITY');
  assert.equal(importAnnotations([], { plan: { ...plan, targetKappa: 0.9 }, packets }).status, 'FAIL_INTEGRITY');
});

check('5. 单人标注与分歧未仲裁 → NOT_READY 且无校准对拍', () => {
  for (const opt of [{ oneAnnotator: true }, { agree: false }]) {
    const imp = importAnnotations(annotate(opt).records(), { plan, packets });
    assert.equal(imp.status, 'IMPORTED');
    const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
    assert.equal(ci.status, 'NOT_READY');
    assert.deepEqual(ci.pairs, []);
    assert.equal(ci.calibration, null);
  }
});

check('6. 双人一致 → 导入、覆盖与校准输入闭环', () => {
  const imp = importAnnotations(annotate().records(), { plan, packets });
  const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
  assert.equal(ci.status, 'READY_FOR_CALIBRATION');
  assert.equal(ci.coverage.status, 'READY_FOR_CALIBRATION');
  assert.equal(ci.pairs.length, plan.sampleSize);
  assert.equal(ci.calibration.samples, plan.sampleSize);
  assert.equal(ci.calibration.kappa, 1);
  assert.equal(ci.calibration.agreement, 1);
  assert.equal(ci.calibration.realLLM, false);
  const rep = buildImportReport(imp, ci);
  assert.equal(rep.status, 'CALIBRATION_READY');
  assert.equal(rep.pairCount, plan.sampleSize);
  assert.equal(rep.kappa, 1);
  assert.equal(verifyImportReport(rep).ok, true);
});

check('7. 分歧经仲裁：个别分歧可校准，系统性分歧被质量门槛阻断', () => {
  const log = createAnnotationLog();
  const byCase = new Map(plan.selectedIds.map((id, i) => [id, i % 2]));
  packets.forEach((p, i) => {
    const label = byCase.get(p.caseId);
    const r1 = log.append(p, { annotator: 'annotator-a', label });
    const r2 = log.append(p, { annotator: 'annotator-b', label: i === 0 ? 1 - label : label });
    if (i === 0) log.append(p, { annotator: 'arbiter', label, role: 'arbiter', references: [r1.hash, r2.hash] });
  });
  const imp = importAnnotations(log.records(), { plan, packets });
  assert.equal(imp.status, 'IMPORTED');
  const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
  assert.equal(ci.status, 'READY_FOR_CALIBRATION');
  assert.equal(ci.coverage.tally.ARBITRATED, 1);
  assert.equal(ci.pairs.length, plan.sampleSize);
  assert.equal(ci.calibration.samples, plan.sampleSize);
  const sys = importAnnotations(annotate({ agree: false, arbitrate: true }).records(), { plan, packets });
  const sysCi = buildCalibrationInput(sys, { plan, cases, packets, scores });
  assert.equal(sysCi.status, 'NOT_READY');
  assert.equal(sysCi.coverage.status, 'FAIL_QUALITY');
});

check('8. 与 M5 校准报告及 M6 趋势闸门联动', () => {
  const imp = importAnnotations(annotate().records(), { plan, packets });
  const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
  const consensus = ci.pairs.map(p => ({ caseId: p.caseId, consensus: p.human }));
  const m5 = buildCalibrationReport({ consensus, scores, threshold: 0.5 });
  assert.equal(verifyCalibrationReport(m5), true);
  assert.equal(m5.stats.kappa, ci.calibration.kappa);
  assert.equal(m5.stats.agreement, ci.calibration.agreement);
  assert.equal(m5.stats.status, 'TREND_ONLY');
  const gate = evaluateTrendGate(suite, m5);
  assert.equal(gate.calibrationStatus, 'TREND_ONLY');
  assert.equal(gate.trendSuspended, false);
  const ungated = evaluateTrendGate(suite, null);
  assert.equal(ungated.calibrationStatus, 'UNCALIBRATED');
  assert.equal(ungated.trendSuspended, true);
  // 用真实 B 轨离线代理分对拍：不假定吻合，只读复算并验证 M6 挂起规则
  const proxyCi = buildCalibrationInput(imp, { plan, cases, packets, scores: proxyScores });
  const proxyM5 = buildCalibrationReport({
    consensus, scores: proxyScores, threshold: 0.5
  });
  assert.equal(proxyM5.stats.kappa, proxyCi.calibration.kappa);
  assert.equal(proxyM5.stats.agreement, proxyCi.calibration.agreement);
  const proxyGate = evaluateTrendGate(suite, proxyM5);
  assert.equal(proxyGate.calibrationStatus, proxyM5.stats.status);
  assert.equal(proxyGate.trendSuspended, proxyM5.stats.status !== 'TREND_ONLY');
});

check('9. 报告篡改拦截与 Markdown 渲染', () => {
  const imp = importAnnotations(annotate().records(), { plan, packets });
  const ci = buildCalibrationInput(imp, { plan, cases, packets, scores });
  const rep = buildImportReport(imp, ci);
  assert.equal(verifyImportReport({ ...rep, pairCount: 0 }).ok, false);
  assert.equal(verifyImportReport(null).ok, false);
  const md = renderImportMarkdown(rep);
  assert.ok(md.includes('**CALIBRATION_READY**') && md.includes(rep.importDigest) && md.includes('offline-proxy-v1'));
  assert.throws(() => renderImportMarkdown({ ...rep, reportDigest: '0'.repeat(32) }));
  const emptyMd = renderImportMarkdown(buildImportReport(
    importAnnotations([], { plan, packets }),
    buildCalibrationInput(importAnnotations([], { plan, packets }), { plan, cases, packets, scores })
  ));
  assert.ok(emptyMd.includes('否（未录入，不视为已校准）'));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('eval', 'annotationImport.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`NOVA M9: ${passed}/10 全绿`);
