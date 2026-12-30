/* NOVA M10 门禁：双人盲测分发、盲态回收与标注链组装 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { buildAnnotationPacket, verifyAnnotationLog } from '../src/annotation.js';
import { buildCaseSet } from '../eval/cases.js';
import { planAnnotations, buildBlindPackets } from '../eval/annotationPlan.js';
import { importAnnotations } from '../eval/annotationImport.js';
import {
  DISPATCH_VERSION, ANNOTATORS, digestOf, createDispatchPlan, verifyDispatchPlan,
  buildAssignmentSheet, verifyAssignmentSheet, auditBlindness, verifyBlindAudit,
  assembleRecords, renderDispatchMarkdown
} from '../eval/blindDispatch.js';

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
const sheets = ANNOTATORS.map(who => buildAssignmentSheet(dispatch, packets, who));

function humanLabels({ flip = false } = {}) {
  const out = {};
  for (const who of ANNOTATORS) {
    out[who] = {};
    for (const pid of dispatch.assignments[who]) {
      const idx = packets.findIndex(p => p.packetId === pid);
      out[who][pid] = (idx % 2) ^ (flip && who === 'annotator-b' ? 1 : 0);
    }
  }
  return out;
}

console.log('NOVA M10 · 双人盲测分发、盲态回收与标注链组装');

check('1. 版本、摘要与标注者白名单', () => {
  assert.equal(DISPATCH_VERSION, 'nova-blind-dispatch-1.0.0');
  assert.deepEqual([...ANNOTATORS], ['annotator-a', 'annotator-b']);
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
});

check('2. 分发计划：双人独立顺序、集合一致', () => {
  assert.equal(verifyDispatchPlan(dispatch).ok, true);
  assert.equal(dispatch.packetCount, plan.sampleSize);
  assert.equal(dispatch.assignments['annotator-a'].length, plan.sampleSize);
  assert.equal(dispatch.assignments['annotator-b'].length, plan.sampleSize);
  assert.notDeepEqual(dispatch.assignments['annotator-a'], dispatch.assignments['annotator-b']);
  assert.deepEqual([...dispatch.assignments['annotator-a']].sort(), [...dispatch.assignments['annotator-b']].sort());
  assert.deepEqual([...dispatch.assignments['annotator-a']].sort(), dispatch.packetIds);
  assert.equal(createDispatchPlan(plan, [...packets].reverse()).dispatchDigest, dispatch.dispatchDigest);
});

check('3. 分发计划与盲测包篡改拦截', () => {
  assert.equal(verifyDispatchPlan({ ...dispatch, dispatchDigest: '0'.repeat(32) }).ok, false);
  assert.throws(() => createDispatchPlan({ ...plan, targetKappa: 0.8 }, packets));
  assert.throws(() => createDispatchPlan(plan, packets.slice(0, -1)));
  assert.throws(() => createDispatchPlan(plan, packets.map((p, i) => i === 0 ? { ...p, text: '改写' } : p)));
  const leaky = buildAnnotationPacket({ caseId: plan.selectedIds[0], text: '{"expected":1}', context: {} });
  assert.throws(() => createDispatchPlan(plan, [leaky, ...packets.slice(1)]));
});

check('4. 单人分配单与盲态声明', () => {
  for (const s of sheets) {
    assert.equal(verifyAssignmentSheet(s).ok, true);
    assert.equal(s.blind, true);
    assert.equal(s.realLLM, false);
    assert.ok(s.instruction.includes('禁止查阅他人标注、代理分或金标'));
    assert.equal(s.items.length, plan.sampleSize);
    assert.ok(s.items.every(x => !/星港第七记录官|expected|gold|score/.test(JSON.stringify(x))));
  }
  assert.equal(verifyAssignmentSheet({ ...sheets[0], sheetDigest: '0'.repeat(32) }).ok, false);
  assert.throws(() => buildAssignmentSheet(dispatch, packets, 'arbiter'));
});

check('5. 盲态回收审计 PASS', () => {
  const a = auditBlindness(dispatch, sheets);
  assert.equal(a.status, 'PASS', JSON.stringify(a.reasons));
  assert.equal(a.sheetCount, 2);
  assert.equal(verifyBlindAudit(a).ok, true);
  assert.equal(verifyBlindAudit({ ...a, status: 'FAIL_INTEGRITY' }).ok, false);
});

check('6. 分配单篡改、顺序失调、盲态泄漏与他人标记拦截', () => {
  assert.ok(auditBlindness(dispatch, sheets.slice(0, 1)).reasons.includes('SHEET_COUNT_MISMATCH'));
  assert.ok(auditBlindness(dispatch, [sheets[0], { ...sheets[1], sheetDigest: '0'.repeat(32) }])
    .reasons.includes('FAIL_SHEET_TAMPER'));
  assert.ok(auditBlindness(dispatch, [sheets[0], sheets[0]])
    .reasons.includes('DUPLICATE_SHEET:annotator-a'));
  const reordered = { ...sheets[1], items: [...sheets[1].items].reverse() };
  assert.ok(auditBlindness(dispatch, [sheets[0], { ...reordered, sheetDigest: digestOf((({ sheetDigest, ...b }) => b)(reordered)) }])
    .reasons.includes('ORDER_MISMATCH:annotator-b'));
  const leaked = { ...sheets[1], items: sheets[1].items.map((x, i) => i === 0 ? { ...x, expected: 1 } : x) };
  assert.ok(auditBlindness(dispatch, [sheets[0], { ...leaked, sheetDigest: digestOf((({ sheetDigest, ...b }) => b)(leaked)) }])
    .reasons.some(r => r === 'BLIND_LEAK:annotator-b' || r === 'FAIL_SHEET_TAMPER'));
  const foreign = { ...sheets[1], items: sheets[1].items.map((x, i) => i === 0 ? { ...x, note: '由 annotator-a 提供' } : x) };
  assert.ok(auditBlindness(dispatch, [sheets[0], { ...foreign, sheetDigest: digestOf((({ sheetDigest, ...b }) => b)(foreign)) }])
    .reasons.includes('FOREIGN_MARKER:annotator-b'));
});

check('7. 无真实标签 → NO_LABELS，绝不伪造标注', () => {
  const partial = humanLabels();
  delete partial['annotator-b'];
  for (const labels of [null, {}, { 'annotator-a': {} }, partial]) {
    const r = assembleRecords(dispatch, sheets, labels);
    assert.equal(r.status, 'NO_LABELS');
    assert.deepEqual(r.records, []);
  }
  assert.equal(assembleRecords(dispatch, sheets.slice(0, 1), humanLabels()).status, 'FAIL_INTEGRITY');
});

check('8. 真实标签组装 → M5 标注链 + M9 导入闭环', () => {
  const assembled = assembleRecords(dispatch, sheets, humanLabels());
  assert.equal(assembled.status, 'ASSEMBLED');
  assert.equal(assembled.records.length, plan.sampleSize * 2);
  assert.equal(verifyAnnotationLog(assembled.records).ok, true);
  const imported = importAnnotations(assembled.records, { plan, packets, expectedTip: assembled.tip });
  assert.equal(imported.status, 'IMPORTED');
  assert.equal(imported.realHumanData, true);
  const badLabel = humanLabels();
  badLabel['annotator-b'][dispatch.assignments['annotator-b'][0]] = 2;
  assert.equal(assembleRecords(dispatch, sheets, badLabel).status, 'FAIL_LABEL');
});

check('9. Markdown 渲染与报告校验', () => {
  const a = auditBlindness(dispatch, sheets);
  const md = renderDispatchMarkdown(dispatch, a);
  assert.ok(md.includes('**PASS**') && md.includes(dispatch.dispatchDigest) && md.includes('annotator-b'));
  assert.throws(() => renderDispatchMarkdown({ ...dispatch, dispatchDigest: '0'.repeat(32) }, a));
  assert.throws(() => renderDispatchMarkdown(dispatch, { ...a, auditDigest: '0'.repeat(32) }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('eval', 'blindDispatch.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`NOVA M10: ${passed}/10 全绿`);
