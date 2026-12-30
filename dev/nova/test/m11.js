/* NOVA M11 门禁：双端评测协作交接包与批次合并 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPersona } from '../src/persona.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { buildCaseSet } from '../eval/cases.js';
import { planAnnotations, buildBlindPackets } from '../eval/annotationPlan.js';
import {
  BUNDLE_VERSION, digestOf, packetsDigestOf, createHandoffBundle,
  verifyHandoffBundle, mergeHandoffBundles, auditBundleReadiness, renderBundleMarkdown
} from '../eval/handoffBundle.js';
import { createDispatchPlan, buildAssignmentSheet, assembleRecords } from '../eval/blindDispatch.js';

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

function labels(flipB = false) {
  const out = {};
  for (const who of ['annotator-a', 'annotator-b']) {
    out[who] = {};
    for (const pid of dispatch.assignments[who]) {
      const idx = packets.findIndex(p => p.packetId === pid);
      out[who][pid] = (idx % 2) ^ (flipB && who === 'annotator-b' ? 1 : 0);
    }
  }
  return out;
}
const fullRecords = assembleRecords(dispatch, sheets, labels()).records;
const emptyBundle = createHandoffBundle({ plan, packets, dispatch, sheets, from: 'A', note: '待双人标注' });
const fullBundle = createHandoffBundle({ plan, packets, dispatch, sheets, records: fullRecords, from: 'B', note: '双人标注完成' });

console.log('NOVA M11 · 双端评测协作交接包与批次合并');

check('1. 版本、摘要与盲测包指纹', () => {
  assert.equal(BUNDLE_VERSION, 'nova-handoff-bundle-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(packetsDigestOf(plan, packets), packetsDigestOf(plan, [...packets].reverse()));
  assert.equal(fullBundle.packetsDigest, packetsDigestOf(plan, packets));
});

check('2. 无标注链 → AWAITING_ANNOTATION / PENDING', () => {
  assert.equal(emptyBundle.status, 'AWAITING_ANNOTATION');
  assert.equal(emptyBundle.realHumanData, false);
  assert.equal(emptyBundle.recordCount, 0);
  assert.equal(auditBundleReadiness(emptyBundle).status, 'PENDING');
  assert.equal(verifyHandoffBundle(emptyBundle, { plan, packets, dispatch, sheets }).ok, true);
});

check('3. 真实标注链 → READY_FOR_EXCHANGE / READY', () => {
  assert.equal(fullBundle.status, 'READY_FOR_EXCHANGE');
  assert.equal(fullBundle.realHumanData, true);
  assert.equal(fullBundle.recordCount, fullRecords.length);
  assert.equal(fullBundle.chainTip, fullRecords[fullRecords.length - 1].hash);
  assert.equal(auditBundleReadiness(fullBundle).status, 'READY');
  assert.equal(verifyHandoffBundle(fullBundle, { plan, packets, dispatch, sheets }).ok, true);
});

check('4. 交接包篡改拦截', () => {
  assert.equal(verifyHandoffBundle({ ...fullBundle, bundleDigest: '0'.repeat(32) }).ok, false);
  assert.equal(verifyHandoffBundle({ ...fullBundle, from: 'C' }).ok, false);
  assert.equal(verifyHandoffBundle({ ...fullBundle, note: '改写' }).ok, false);
  assert.equal(verifyHandoffBundle({ ...fullBundle, recordCount: 0 }).ok, false);
  assert.equal(verifyHandoffBundle(null).ok, false);
  assert.throws(() => createHandoffBundle({ plan, packets, dispatch, sheets, from: 'C' }));
});

check('5. 跨阶段版本错配拦截', () => {
  assert.equal(verifyHandoffBundle(fullBundle, { plan: { ...plan, targetKappa: 0.8 } }).reason, 'PLAN_MISMATCH');
  assert.equal(verifyHandoffBundle(fullBundle, { plan, packets: packets.slice(0, -1) }).reason, 'PACKETS_MISMATCH');
  assert.equal(verifyHandoffBundle(fullBundle, { dispatch: { ...dispatch, dispatchDigest: '0'.repeat(32) } }).reason, 'DISPATCH_MISMATCH');
  assert.equal(verifyHandoffBundle(fullBundle, { sheets: [sheets[0]] }).reason, 'SHEETS_MISMATCH');
  assert.throws(() => createHandoffBundle({ plan: { ...plan, planDigest: '0'.repeat(32) }, packets, dispatch, sheets }));
  assert.throws(() => createHandoffBundle({ plan, packets, dispatch, sheets, records: fullRecords.map((r, i) => i === 0 ? { ...r, label: 1 - r.label } : r) }));
});

check('6. 同源批次合并：取更长链', () => {
  const shorter = createHandoffBundle({ plan, packets, dispatch, sheets, records: fullRecords.slice(0, 10), from: 'A' });
  const merged = mergeHandoffBundles(shorter, fullBundle);
  assert.equal(merged.status, 'MERGED');
  assert.equal(merged.records.length, fullRecords.length);
  assert.equal(merged.chainTip, fullBundle.chainTip);
  const reversed = mergeHandoffBundles(fullBundle, emptyBundle);
  assert.equal(reversed.status, 'MERGED');
  assert.equal(reversed.records.length, fullRecords.length);
});

check('7. 链分叉保留双方，不静默覆盖', () => {
  const forkRecords = assembleRecords(dispatch, sheets, labels(true)).records;
  const fork = createHandoffBundle({ plan, packets, dispatch, sheets, records: forkRecords, from: 'B' });
  const r = mergeHandoffBundles(fullBundle, fork);
  assert.equal(r.status, 'FORK_DIVERGENCE');
  assert.ok(r.reasons.includes('CHAIN_FORK_REQUIRES_ARBITRATION'));
  assert.equal(r.records.length, fullRecords.length);
  assert.equal(r.conflictingRecords.length, forkRecords.length);
  assert.notEqual(r.records[r.records.length - 1].hash, r.conflictingRecords[r.conflictingRecords.length - 1].hash);
});

check('8. 不同版本交接包拒绝合并', () => {
  const plan2 = planAnnotations(cases, { targetKappa: 0.65, confidence: 0.9 });
  const texts2 = Object.fromEntries(plan2.selectedIds.map((id, i) => [id, {
    text: '星澜在第七档案室留下了第 ' + (i + 1) + ' 条版本二记录。',
    context: { caseId: id, round: i + 1 }
  }]));
  const packets2 = buildBlindPackets(plan2, cases, texts2).packets;
  const dispatch2 = createDispatchPlan(plan2, packets2);
  const sheets2 = ['annotator-a', 'annotator-b'].map(who => buildAssignmentSheet(dispatch2, packets2, who));
  const b2 = createHandoffBundle({ plan: plan2, packets: packets2, dispatch: dispatch2, sheets: sheets2, from: 'B' });
  assert.equal(mergeHandoffBundles(fullBundle, b2).status, 'VERSION_MISMATCH');
  assert.equal(mergeHandoffBundles({ ...fullBundle, bundleDigest: '0'.repeat(32) }, emptyBundle).status, 'FAIL_INTEGRITY');
});

check('9. Markdown 渲染与就绪判定完整性', () => {
  const md = renderBundleMarkdown(fullBundle, auditBundleReadiness(fullBundle));
  assert.ok(md.includes('**READY**') && md.includes(fullBundle.bundleDigest) && md.includes('真实人工数据：是'));
  const mdEmpty = renderBundleMarkdown(emptyBundle);
  assert.ok(mdEmpty.includes('**PENDING**') && mdEmpty.includes('否（未录入，不视为已校准）'));
  assert.throws(() => renderBundleMarkdown({ ...fullBundle, bundleDigest: '0'.repeat(32) }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('eval', 'handoffBundle.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`NOVA M11: ${passed}/10 全绿`);
