/* NOVA M8 门禁：分层标注抽样、盲测包与校准就绪覆盖审计 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { buildCaseSet } from '../eval/cases.js';
import { createAnnotationLog, assertPacketIntegrity } from '../src/annotation.js';
import {
  PLAN_VERSION, strataOf, planAnnotations, verifyPlan, buildBlindPackets,
  auditCoverage, verifyCoverageReport, renderPlanMarkdown
} from '../eval/annotationPlan.js';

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
const blind = buildBlindPackets(plan, cases, texts);

function annotateAll({ agree = true, arbitrate = false, oneAnnotator = false } = {}) {
  const log = createAnnotationLog();
  for (const p of blind.packets) {
    const r1 = log.append(p, { annotator: 'annotator-a', label: 1, note: '符合锚点' });
    if (oneAnnotator) continue;
    const r2 = log.append(p, { annotator: 'annotator-b', label: agree ? 1 : 0, note: agree ? '一致' : '存在分歧' });
    if (!agree && arbitrate) {
      log.append(p, { annotator: 'arbiter', label: 1, role: 'arbiter', note: '仲裁采用 a', references: [r1.hash, r2.hash] });
    }
  }
  return log.records();
}

console.log('NOVA M8 · 分层标注抽样与覆盖审计');

check('1. 分层判定与确定性抽样', () => {
  assert.equal(PLAN_VERSION, 'nova-annotation-plan-1.0.0');
  assert.ok(strataOf(cases[0]).startsWith('oracle:'));
  assert.ok(strataOf(cases.find(c => c.set === 'ooc')).startsWith('ooc:'));
  const p2 = planAnnotations([...cases].reverse(), { targetKappa: 0.6, confidence: 0.9 });
  assert.equal(p2.planDigest, plan.planDigest);
  assert.equal(plan.sampleSize, plan.targetSize);
  assert.equal(new Set(plan.selectedIds).size, plan.sampleSize);
  assert.ok(plan.strata.every(s => s.selectedIds.length <= s.total && s.selectedIds.length > 0));
  assert.ok(plan.strata.some(s => s.name.includes('+holdout')));
});

check('2. 抽样计划篡改拦截', () => {
  assert.equal(verifyPlan(plan).ok, true);
  assert.equal(verifyPlan({ ...plan, targetKappa: 0.9 }).ok, false);
  assert.equal(verifyPlan(null).ok, false);
  assert.throws(() => planAnnotations([]));
  assert.throws(() => planAnnotations(cases, { targetKappa: 1.5 }));
});

check('3. 盲测包完整性与无金标泄漏', () => {
  assert.equal(blind.packets.length, plan.sampleSize);
  for (const p of blind.packets) {
    assert.equal(p.blind, true);
    assert.equal(p.realLLM, false);
    assert.equal(typeof p.packetId, 'string');
    assert.ok(!/星港第七记录官/.test(p.text), '不得泄漏期望答案');
  }
  assert.throws(() => assertPacketIntegrity({ ...blind.packets[0], text: '改写' }));
  assert.throws(() => buildBlindPackets({ ...plan, planDigest: '0'.repeat(32) }, cases, texts));
});

check('4. 未录入人工标注 → INSUFFICIENT 且不自称已校准', () => {
  const r = auditCoverage(plan, cases, blind.packets, []);
  assert.equal(r.status, 'INSUFFICIENT');
  assert.equal(r.realHumanData, false);
  assert.equal(r.decided, 0);
  assert.ok(r.reasons.includes('INCOMPLETE_ANNOTATION'));
  assert.equal(verifyCoverageReport(r).ok, true);
});

check('5. 仅单人标注仍 INSUFFICIENT', () => {
  const r = auditCoverage(plan, cases, blind.packets, annotateAll({ oneAnnotator: true }));
  assert.equal(r.status, 'INSUFFICIENT');
  assert.equal(r.realHumanData, true);
  assert.equal(r.tally.INSUFFICIENT, plan.sampleSize);
});

check('6. 双人全一致 → READY_FOR_CALIBRATION（κ=1）', () => {
  const r = auditCoverage(plan, cases, blind.packets, annotateAll({ agree: true }));
  assert.equal(r.status, 'READY_FOR_CALIBRATION');
  assert.equal(r.tally.CONSENSUS, plan.sampleSize);
  assert.equal(r.agreement, 1);
  assert.equal(r.kappa, 1);
  assert.equal(r.realHumanData, true);
  assert.ok(r.coverage.every(c => c.decided === c.selected));
});

check('7. 双人分歧未仲裁 → INSUFFICIENT（不静默取多数）', () => {
  const r = auditCoverage(plan, cases, blind.packets, annotateAll({ agree: false }));
  assert.equal(r.status, 'INSUFFICIENT');
  assert.equal(r.tally.DISPUTED, plan.sampleSize);
  assert.equal(r.consensusOrNull, undefined);
});

check('8. 分歧经仲裁双引用后可进入校准，系统性分歧仍被质量门槛阻断', () => {
  const log = createAnnotationLog();
  const disputeAt = 0;
  blind.packets.forEach((p, i) => {
    const r1 = log.append(p, { annotator: 'annotator-a', label: 1 });
    const r2 = log.append(p, { annotator: 'annotator-b', label: i === disputeAt ? 0 : 1 });
    if (i === disputeAt) {
      log.append(p, { annotator: 'arbiter', label: 1, role: 'arbiter', note: '仲裁采用 a', references: [r1.hash, r2.hash] });
    }
  });
  const ok = auditCoverage(plan, cases, blind.packets, log.records());
  assert.equal(ok.status, 'READY_FOR_CALIBRATION');
  assert.equal(ok.tally.ARBITRATED, 1);
  assert.equal(ok.tally.CONSENSUS, plan.sampleSize - 1);
  assert.ok(ok.warnings.includes('KAPPA_BELOW_TARGET'), '单条分歧在小样本下触发 κ 告警');
  const systemic = auditCoverage(plan, cases, blind.packets, annotateAll({ agree: false, arbitrate: true }));
  assert.equal(systemic.tally.ARBITRATED, plan.sampleSize);
  assert.equal(systemic.status, 'FAIL_QUALITY', '全员分歧即便仲裁也说明标注指南有系统性问题');
});

check('9. 质量不达标与完整性篡改分类', () => {
  const log = createAnnotationLog();
  blind.packets.forEach((p, i) => {
    log.append(p, { annotator: 'annotator-a', label: i % 2 ? 1 : 0 });
    log.append(p, { annotator: 'annotator-b', label: i % 2 ? 0 : 1 });
  });
  const disputed = auditCoverage(plan, cases, blind.packets, log.records());
  assert.equal(disputed.status, 'INSUFFICIENT');
  assert.equal(disputed.tally.DISPUTED, plan.sampleSize);
  assert.ok(disputed.reasons.includes('INCOMPLETE_ANNOTATION'));
  const badRec = annotateAll({ agree: true });
  badRec[0] = { ...badRec[0], label: 0 };
  assert.equal(auditCoverage(plan, cases, blind.packets, badRec).status, 'FAIL_INTEGRITY');
  assert.equal(auditCoverage(plan, cases, blind.packets.map((p, i) => i === 0 ? { ...p, text: '篡改' } : p), annotateAll()).status, 'FAIL_INTEGRITY');
  assert.equal(verifyCoverageReport({ ...disputed, status: 'READY_FOR_CALIBRATION' }).ok, false);
});

check('10. Markdown 渲染与静态合规扫描', () => {
  const r = auditCoverage(plan, cases, blind.packets, annotateAll({ agree: true }));
  const md = renderPlanMarkdown(plan, r);
  assert.ok(md.includes('READY_FOR_CALIBRATION') && md.includes('分层覆盖') && md.includes(plan.planDigest));
  assert.throws(() => renderPlanMarkdown({ ...plan, targetKappa: 0.8 }, r));
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/];
  const src = fs.readFileSync(path.join('eval', 'annotationPlan.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`NOVA M8: ${passed}/10 全绿`);
