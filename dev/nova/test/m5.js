/* NOVA M5 验收门禁：人工标注盲测包 / 双人共识与仲裁审计链 / B 轨真值校准与来源披露 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAnnotationPacket, assertPacketIntegrity, createAnnotationLog,
  verifyAnnotationLog, reconcile, LABELS, ANNOTATION_VERSION } from '../src/annotation.js';
import { calibrate, buildCalibrationReport, verifyCalibrationReport,
  TREND_KAPPA_MIN, TREND_AGREEMENT_MIN } from '../eval/calibration.js';
import { createJudgeAdapter, JUDGE_MODES } from '../src/judge.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}
async function checkAsync(name, fn) {
  const t0 = Date.now();
  await fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

console.log('NOVA M5 · 人工标注校准与 B 轨真值对齐验收');

check('盲测包确定性、不含金标与代理分数、PII 自动脱敏', () => {
  const p = buildAnnotationPacket({
    caseId: 'chain-001', text: '星澜在第七档案室，联系 lin@example.com', context: { topic: '档案室' }
  });
  const q = buildAnnotationPacket({
    caseId: 'chain-001', text: '星澜在第七档案室，联系 lin@example.com', context: { topic: '档案室' }
  });
  assert.equal(p.packetId, q.packetId);
  assert.equal(p.blind, true);
  assert.equal(p.realLLM, false);
  assert.ok(!('label' in p) && !('score' in p));
  assert.ok(!p.text.includes('lin@example.com'));
  assert.equal(assertPacketIntegrity(p), true);
  assert.throws(() => assertPacketIntegrity({ ...p, text: '篡改' }), /篡改/);
  assert.throws(() => buildAnnotationPacket({ caseId: '', text: 'x' }), /caseId/);
});

check('标注记录格式校验：标签/身份/密钥均受控', () => {
  const p = buildAnnotationPacket({ caseId: 'c1', text: '星澜是第七记录官' });
  const log = createAnnotationLog();
  assert.throws(() => log.append(p, { annotator: 'annotator-a', label: 0.5 }), /标签/);
  assert.throws(() => log.append(p, { annotator: 'stranger', label: 1 }), /标注者/);
  assert.throws(() => log.append(p, { annotator: 'annotator-a', label: 1, note: 'sk-abcdefghijklmnopqrst' }), /密钥|敏感/);
  assert.throws(() => log.append(p, { annotator: 'annotator-a', label: 1, role: 'arbiter' }), /仲裁/);
});

check('双人一致 → CONSENSUS，双人分歧 → DISPUTED 且不覆盖原始标注', () => {
  const p1 = buildAnnotationPacket({ caseId: 'c1', text: '星澜在档案室' });
  const p2 = buildAnnotationPacket({ caseId: 'c2', text: '星澜讨厌红茶' });
  const log = createAnnotationLog();
  log.append(p1, { annotator: 'annotator-a', label: LABELS.PASS });
  log.append(p1, { annotator: 'annotator-b', label: LABELS.PASS });
  log.append(p2, { annotator: 'annotator-a', label: LABELS.PASS });
  log.append(p2, { annotator: 'annotator-b', label: LABELS.FAIL });
  const r1 = reconcile(p1, log.records());
  const r2 = reconcile(p2, log.records());
  assert.equal(r1.status, 'CONSENSUS');
  assert.equal(r1.consensus, 1);
  assert.deepEqual(r1.original, [1, 1]);
  assert.equal(r2.status, 'DISPUTED');
  assert.equal(r2.consensus, null);
  assert.deepEqual(r2.original, [1, 0]);
  assert.equal(log.records().length, 4, '分歧不得删除或覆盖原始记录');
});

check('仲裁必须引用双方原始记录哈希，裁决后 ARBITRATED 且可追溯', () => {
  const p = buildAnnotationPacket({ caseId: 'c3', text: '星澜救下送信人' });
  const log = createAnnotationLog();
  const a = log.append(p, { annotator: 'annotator-a', label: 1 });
  const b = log.append(p, { annotator: 'annotator-b', label: 0 });
  assert.throws(() => log.append(p, { annotator: 'arbiter', label: 1, role: 'arbiter', references: [a.hash] }), /引用/);
  assert.throws(() => log.append(p, { annotator: 'arbiter', label: 1, role: 'arbiter', references: [a.hash, a.hash] }), /引用/);
  const arb = log.append(p, { annotator: 'arbiter', label: 1, role: 'arbiter', references: [a.hash, b.hash] });
  const r = reconcile(p, log.records());
  assert.equal(r.status, 'ARBITRATED');
  assert.equal(r.consensus, 1);
  assert.deepEqual(r.original, [1, 0]);
  assert.deepEqual(r.basis, [a.hash, b.hash, arb.hash]);
});

check('标注链检出篡改、重排与删除', () => {
  const p = buildAnnotationPacket({ caseId: 'c4', text: '风灯挂在档案室' });
  const log = createAnnotationLog();
  log.append(p, { annotator: 'annotator-a', label: 1 });
  log.append(p, { annotator: 'annotator-b', label: 1 });
  const recs = log.records();
  assert.equal(verifyAnnotationLog(recs).ok, true);
  const tampered = recs.map(r => ({ ...r }));
  tampered[0].label = 0;
  assert.equal(verifyAnnotationLog(tampered).ok, false);
  assert.equal(verifyAnnotationLog([recs[1], recs[0]]).ok, false);
  assert.equal(verifyAnnotationLog([recs[0]]).ok, true);
  assert.equal(verifyAnnotationLog([{ ...recs[0], note: 'x' }, recs[1]]).ok, false);
  assert.throws(() => reconcile(p, tampered), /校验失败/);
});

check('校准矩阵与 κ / ρ 手算样例一致，优质代理判定 TREND_ONLY', () => {
  const pairs = [
    { caseId: 'a', human: 1, score: 0.9 }, { caseId: 'b', human: 1, score: 0.8 },
    { caseId: 'c', human: 1, score: 0.7 }, { caseId: 'd', human: 0, score: 0.2 },
    { caseId: 'e', human: 0, score: 0.1 }, { caseId: 'f', human: 0, score: 0.3 }
  ];
  const c = calibrate(pairs);
  assert.deepEqual(c.matrix, { tp: 3, fp: 0, fn: 0, tn: 3 });
  assert.equal(c.agreement, 1);
  assert.equal(c.precision, 1);
  assert.equal(c.recall, 1);
  assert.equal(c.kappa, 1);
  // 人工标签存在并列（平均秩 5/2），代理分数无并列，ρ 手算为 0.8783
  assert.equal(c.rho, 0.8783);
  assert.equal(c.directionOk, true);
  assert.equal(c.status, 'TREND_ONLY');
  assert.equal(c.realLLM, false);
  assert.ok(c.disclosure.includes('不代表已接入真实 LLM Judge'));
});

check('偏差代理被判定 SUSPEND_TREND_ALERT，阈值与门槛常量明确', () => {
  assert.equal(TREND_KAPPA_MIN, 0.6);
  assert.equal(TREND_AGREEMENT_MIN, 0.8);
  const bad = [
    { caseId: 'a', human: 1, score: 0.99 }, { caseId: 'b', human: 1, score: 0.99 },
    { caseId: 'c', human: 1, score: 0.99 }, { caseId: 'd', human: 0, score: 0.99 },
    { caseId: 'e', human: 0, score: 0.99 }, { caseId: 'f', human: 0, score: 0.99 }
  ];
  const c = calibrate(bad);
  assert.deepEqual(c.matrix, { tp: 3, fp: 3, fn: 0, tn: 0 });
  assert.equal(c.kappa, 0);
  assert.equal(c.directionOk, false);
  assert.equal(c.status, 'SUSPEND_TREND_ALERT');
  assert.throws(() => calibrate([bad[0]]), /至少需要 2 条/);
});

check('校准报告可复算、脱敏、含来源披露，篡改即检出', () => {
  const consensus = [
    { caseId: 'a', consensus: 1 }, { caseId: 'b', consensus: 1 },
    { caseId: 'c', consensus: 0 }, { caseId: 'd', consensus: null },
    { caseId: 'e', consensus: 0 }
  ];
  const rep = buildCalibrationReport({
    consensus, scores: { a: 0.9, b: 0.8, c: 0.2, e: 0.1 }, source: 'offline-proxy-v1'
  });
  assert.equal(rep.consensusCases, 4);
  assert.equal(rep.excludedDisputed, 1);
  assert.equal(rep.realLLM, false);
  assert.equal(rep.judgeMode, 'offline-proxy-v1');
  assert.equal(verifyCalibrationReport(rep), true);
  assert.equal(verifyCalibrationReport({ ...rep, digest: '0'.repeat(32) }), false);
  assert.equal(verifyCalibrationReport({ ...rep, reproducible: false }), false);
  assert.throws(() => calibrate([{ caseId: 'x', human: 2, score: 0.5 }, { caseId: 'y', human: 1, score: 0.5 }]), /标注/);
});

await checkAsync('M4 pinned 适配器可注入同一校准流程，失败降级不冒充真实模型', async () => {
  const adapter = createJudgeAdapter({
    mode: JUDGE_MODES.PINNED_LLM, modelId: 'nova-judge-1.2.3',
    callModel: ({ modelId, prompt }) => ({ score: prompt.includes('档案室') ? 0.9 : 0.1, modelId })
  });
  const r1 = await adapter.assess({ caseId: 'a', text: '星澜在第七档案室' });
  const r2 = await adapter.assess({ caseId: 'b', text: '星澜在星港码头' });
  assert.equal(r1.realLLM, true);
  assert.equal(r1.provenance, 'pinned-llm');
  const c = calibrate([
    { caseId: 'a', human: 1, score: r1.score }, { caseId: 'b', human: 0, score: r2.score },
    { caseId: 'c', human: 0, score: 0.2 }, { caseId: 'd', human: 0, score: 0.1 }
  ]);
  assert.equal(c.status, 'TREND_ONLY');

  const failing = createJudgeAdapter({
    mode: JUDGE_MODES.PINNED_LLM, modelId: 'nova-judge-1.2.3',
    callModel: () => { throw new Error('远端不可用'); }
  });
  const r3 = await failing.assess({ caseId: 'c', text: '星澜是第七记录官' });
  assert.equal(r3.realLLM, false);
  assert.equal(r3.provenance, 'offline-proxy-fallback');
});

check('M5 内核静态合规扫描：零非确定源、零 fetch、零宿主耦合', () => {
  const banned = [/\bMath\.random\b/, /\bDate\.now\b/, /\bnew Date\(/, /\bfetch\s*\(/, /\bprocess\.env\b/];
  for (const f of ['src/annotation.js', 'eval/calibration.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
  assert.equal(ANNOTATION_VERSION, 'nova-annotation-1.0.0');
});

console.log(`\n✓ NOVA M5 全部门禁通过：${passed}/${passed}`);
