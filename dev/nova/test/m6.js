/* NOVA M6 验收门禁：校准闭环接入 M2 评测与公开报告链路 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERSONA_SPEC } from '../src/chapter.js';
import { M1_CHAPTER } from '../src/story.js';
import { runSuite } from '../eval/runner.js';
import { computeGate } from '../eval/report.js';
import { createAnnotationLog, buildAnnotationPacket, reconcile } from '../src/annotation.js';
import { suiteProxyScores, buildSuiteCalibration, attachCalibrationToSuite,
  evaluateTrendGate, renderCalibrationSection, publicCalibrationReport } from '../eval/calibrationGate.js';
import { verifyCalibrationReport } from '../eval/calibration.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

console.log('NOVA M6 · 校准闭环接入评测与报告链路验收');

const suite = runSuite(PERSONA_SPEC, M1_CHAPTER, {
  responderKind: 'good', replays: 1, includeHoldout: false, longSessions: false
});
const proxy = suiteProxyScores(suite);

check('逐用例代理分确定性、覆盖全量 caseResults 且位于 [0,1]', () => {
  assert.deepEqual(suiteProxyScores(suite), proxy);
  assert.equal(Object.keys(proxy).length, suite.caseResults.length);
  for (const v of Object.values(proxy)) assert.ok(v >= 0 && v <= 1);
  assert.ok(suite.caseResults.length > 20);
});

check('M5 双人标注链 → 共识 → M6 套件校准（TREND_ONLY）', () => {
  const log = createAnnotationLog();
  const ids = suite.caseResults.slice(0, 12).map(c => c.caseId);
  for (const id of ids) {
    const pkt = buildAnnotationPacket({ caseId: id, text: '星澜在第七档案室核对记录' });
    const label = proxy[id] >= 0.5 ? 1 : 0;
    log.append(pkt, { annotator: 'annotator-a', label });
    log.append(pkt, { annotator: 'annotator-b', label });
  }
  const consensus = ids.map(id => {
    const pkt = buildAnnotationPacket({ caseId: id, text: '星澜在第七档案室核对记录' });
    return { caseId: id, ...reconcile(pkt, log.records()) };
  });
  assert.equal(consensus.every(c => c.status === 'CONSENSUS'), true);
  const cal = buildSuiteCalibration(suite, consensus);
  assert.equal(cal.consensusCases, 12);
  assert.equal(cal.stats.status, 'TREND_ONLY');
  assert.equal(cal.realLLM, false);
  assert.equal(verifyCalibrationReport(cal), true);
});

check('分歧标注被排除，不进入校准样本', () => {
  const ids = suite.caseResults.slice(0, 8).map(c => c.caseId);
  const consensus = ids.map((id, i) => ({
    caseId: id, consensus: i === 0 ? null : (proxy[id] >= 0.5 ? 1 : 0)
  }));
  const cal = buildSuiteCalibration(suite, consensus);
  assert.equal(cal.consensusCases, 7);
  assert.equal(cal.excludedDisputed, 1);
});

check('未校准时 P2 趋势告警挂起，P0/P1 硬门槛不变', () => {
  const raw = computeGate(suite, null);
  const g = evaluateTrendGate(suite, null, null);
  assert.equal(g.calibrationStatus, 'UNCALIBRATED');
  assert.equal(g.trendSuspended, true);
  assert.deepEqual(g.p2, []);
  assert.deepEqual(g.p0, raw.p0);
  assert.deepEqual(g.p1, raw.p1);
  assert.equal(g.status, raw.status);
});

check('偏差校准触发 SUSPEND_TREND_ALERT 并抑制 P2；TREND_ONLY 保留 P2', () => {
  const ids = suite.caseResults.slice(0, 12).map(c => c.caseId);
  const bad = buildSuiteCalibration(suite, ids.map(id => ({ caseId: id, consensus: 1 })));
  const gBad = evaluateTrendGate(suite, bad, null);
  assert.equal(gBad.calibrationStatus, 'SUSPEND_TREND_ALERT');
  assert.equal(gBad.trendSuspended, true);
  assert.deepEqual(gBad.p2, []);

  const good = buildSuiteCalibration(suite, ids.map(id => ({ caseId: id, consensus: proxy[id] >= 0.5 ? 1 : 0 })));
  const fakeBaseline = {
    ...suite.main,
    styleDriftAvg: 0,
    selfBleu: 0,
    charactereval: Object.fromEntries(Object.keys(suite.main.charactereval).map(k => [k, 1]))
  };
  const gGood = evaluateTrendGate(suite, good, fakeBaseline);
  assert.equal(gGood.calibrationStatus, 'TREND_ONLY');
  assert.equal(gGood.trendSuspended, false);
  assert.ok(gGood.p2.length > 0, '校准通过且相对基线劣化时应出现 P2 告警');
});

check('B 轨代理评分永不进入 P0/P1 阻断项', () => {
  const ids = suite.caseResults.slice(0, 10).map(c => c.caseId);
  const bad = buildSuiteCalibration(suite, ids.map(id => ({ caseId: id, consensus: 1 })));
  const g = evaluateTrendGate(suite, bad, null);
  assert.equal(g.blockers.length, g.p0.length + g.p1.length);
  assert.ok(!g.blockers.some(b => /CALIB|PROXY|TREND/.test(b.code)));
});

check('校准挂载为不可变操作，报告篡改被拒绝', () => {
  const wrapped = attachCalibrationToSuite(suite, { digest: 'test' });
  assert.equal('calibration' in suite, false);
  assert.equal(wrapped.calibration.digest, 'test');
  assert.equal(wrapped.caseResults.length, suite.caseResults.length);
  const ids = suite.caseResults.slice(0, 6).map(c => c.caseId);
  const cal = buildSuiteCalibration(suite, ids.map(id => ({ caseId: id, consensus: proxy[id] >= 0.5 ? 1 : 0 })));
  assert.throws(() => renderCalibrationSection({ ...cal, digest: '0'.repeat(32) }), /校验失败/);
});

check('Markdown 校准段落含来源披露与 κ/ρ，未校准态明确挂起', () => {
  const none = renderCalibrationSection(null);
  assert.ok(none.includes('UNCALIBRATED') && none.includes('已挂起'));
  const ids = suite.caseResults.slice(0, 8).map(c => c.caseId);
  const cal = buildSuiteCalibration(suite, ids.map(id => ({ caseId: id, consensus: proxy[id] >= 0.5 ? 1 : 0 })));
  const md = renderCalibrationSection(cal, evaluateTrendGate(suite, cal));
  assert.ok(md.includes('κ=') && md.includes('ρ=') && md.includes('不代表已接入真实 LLM Judge'));
  assert.ok(!md.includes('@'));
});

check('公开连续性报告附校准摘要且校验和可复算，篡改即拦截', () => {
  const ids = suite.caseResults.slice(0, 8).map(c => c.caseId);
  const cal = buildSuiteCalibration(suite, ids.map(id => ({ caseId: id, consensus: proxy[id] >= 0.5 ? 1 : 0 })));
  const gate = evaluateTrendGate(suite, cal);
  const pub = publicCalibrationReport({ baseline: suite.main, report: null, calibration: cal, calibrationGate: gate });
  assert.equal(pub.realLLM, false);
  assert.equal(pub.calibration.status, 'TREND_ONLY');
  assert.equal(pub.calibration.trendSuspended, false);
  assert.equal(pub.public, true);
  const bare = publicCalibrationReport({ baseline: suite.main, report: null });
  assert.equal(bare.calibration.status, 'UNCALIBRATED');
  assert.equal(bare.calibration.trendSuspended, true);
  assert.notEqual(pub.checksum, bare.checksum);
});

check('M6 模块静态合规扫描：零非确定源与宿主耦合', () => {
  const src = fs.readFileSync(path.join(ROOT, 'eval/calibrationGate.js'), 'utf8');
  for (const re of [/\bMath\.random\b/, /\bDate\.now\b/, /\bnew Date\(/, /\bfetch\s*\(/, /\bprocess\.env\b/])
    assert.ok(!re.test(src), `命中禁止模式 ${re}`);
});

console.log(`\n✓ NOVA M6 全部门禁通过：${passed}/${passed}`);
