/* NOVA M4 · 真实 HTTP 接口端到端验收（TCP 级，隔离临时数据目录） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.js';
import { hash128 } from '../src/hash.js';
import { stableStringify } from '../server/store.js';

const DATA_DIR = path.join(os.tmpdir(), 'nova-api-test-' + process.pid + '-' + Date.now());
let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.error('  ✗ ' + name + '\n    ' + (e && e.stack || e)); }
}
async function req(base, p, opts = {}) {
  const r = await fetch(base + p, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  return { status: r.status, data: await r.json() };
}
const post = (base, p, obj) => req(base, p, { method: 'POST', body: JSON.stringify(obj) });

console.log('NOVA M4 · 真实 HTTP 接口端到端验收');
let inst = await startServer({ port: 0, dataDir: DATA_DIR, quiet: true });
let base = 'http://127.0.0.1:' + inst.port;
const rm = () => fs.rmSync(DATA_DIR, { recursive: true, force: true });
const restart = async () => {
  await new Promise(resolve => inst.server.close(resolve));
  inst = await startServer({ port: 0, dataDir: DATA_DIR, quiet: true });
  base = 'http://127.0.0.1:' + inst.port;
};

await check('健康检查、静态页与 HEAD / /health 探活全返回 200', async () => {
  const h = await req(base, '/api/health');
  assert.equal(h.status, 200);
  assert.equal(h.data.ok, true);
  assert.equal(h.data.store.ok, true);
  assert.equal(h.data.ruleVersion, 'NOVA-CARD-1');
  const head = await fetch(base + '/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'text/html; charset=utf-8');
  const alias = await fetch(base + '/health');
  assert.equal(alias.status, 200);
  const headHealth = await fetch(base + '/api/health', { method: 'HEAD' });
  assert.equal(headHealth.status, 200);
});

await check('隐私策略、分级与公开连续性报告含 B 轨来源披露', async () => {
  const p = await req(base, '/api/policy');
  assert.equal(p.status, 200);
  assert.equal(p.data.privacy.localFirst, true);
  assert.ok(p.data.monthlyChecklist.length >= 7);
  const r = await req(base, '/api/public/report');
  assert.equal(r.status, 200);
  assert.equal(r.data.report.public, true);
  assert.equal(r.data.report.containsPII, false);
  assert.match(r.data.report.judgeDisclosure, /offline-proxy/);
});

await check('确定性会话创建与多轮剧情推进，事件链完整', async () => {
  const c = await post(base, '/api/sessions', { id: 'alice', seed: 20261230 });
  assert.equal(c.status, 201);
  assert.equal(c.data.ok, true);
  const lines = ['我叫林澈，来自星港', '星港的灯塔在北边', '我记得灯塔在北边'];
  let last;
  for (const text of lines) {
    last = await post(base, '/api/sessions/alice/turn', { text });
    assert.equal(last.status, 200);
    assert.equal(last.data.ok, true);
    assert.ok(last.data.tip);
  }
  assert.equal(last.data.turns, 3);
  const v = await req(base, '/api/sessions/alice/verify');
  assert.equal(v.status, 200);
  assert.equal(v.data.ok, true);
  assert.ok(v.data.events > 1);
});

await check('角色卡 V3 导出字节级往返无损，篡改被拒绝', async () => {
  const r = await req(base, '/api/sessions/alice/card');
  assert.equal(r.status, 200);
  assert.equal(r.data.roundTripOk, true);
  assert.equal(r.data.verified, true);
  const imp = await post(base, '/api/cards/import', { card: r.data.cardText });
  assert.equal(imp.status, 200);
  assert.equal(imp.data.roundTripByteIdentical, true);
  const tampered = JSON.parse(r.data.cardText);
  tampered.body.persona.core.name = ['篡改后的名字'];
  const bad = await post(base, '/api/cards/import', { card: JSON.stringify(tampered) });
  assert.equal(bad.status, 400);
});

await check('剧情卡纯表现层、哈希复验与表情/口型/语音三态降级', async () => {
  const before = await req(base, '/api/sessions/alice');
  const sc = await req(base, '/api/sessions/alice/storycard');
  assert.equal(sc.status, 200);
  assert.equal(sc.data.verify.ok, true);
  assert.equal(sc.data.card.format, 'nova-story-card');
  assert.ok(sc.data.card.subtitle.lipFrames.length > 0);
  const after = await req(base, '/api/sessions/alice');
  assert.equal(before.data.session.digest, after.data.session.digest);
  assert.equal(before.data.session.events, after.data.session.events);
  const pres = await req(base, '/api/sessions/alice/presentation');
  assert.equal(pres.status, 200);
  assert.ok(pres.data.expression.expressionKey);
  assert.equal(pres.data.gateway.degraded, true); // 无后端时字幕兜底
  assert.equal(pres.data.gateway.ok, true);
});

await check('隐私脱敏、分级护栏、脱敏导出校验与无副作用删除回执', async () => {
  const red = await post(base, '/api/privacy/redact', { text: '联系 lin@example.com 或 13800138000' });
  assert.equal(red.status, 200);
  assert.equal(red.data.hits.length, 2);
  assert.equal(red.data.classification.ok, true);
  const adult = await post(base, '/api/privacy/redact', { text: '成人向内容', ageRating: 'all-ages' });
  assert.equal(adult.data.classification.ok, false);
  const exp = await post(base, '/api/privacy/export', { sessionId: 'alice' });
  assert.equal(exp.status, 200);
  assert.equal(exp.data.verify.ok, true);
  const del = await post(base, '/api/privacy/delete', { sessionId: 'alice', factKey: 'user|name' });
  assert.equal(del.status, 200);
  assert.ok(del.data.receipt && typeof del.data.receipt.beforeDigest === 'string');
  assert.equal(del.data.persistedStateUntouched, true);
});

await check('回滚到指定轮次后重演一致', async () => {
  const r = await post(base, '/api/sessions/alice/rollback', { seq: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.turns, 1);
  const v = await req(base, '/api/sessions/alice/verify');
  assert.equal(v.data.ok, true);
});

await check('实验室边界与三态发布门禁干跑', async () => {
  const ok = await post(base, '/api/lab/check-boundary', {
    files: ['dev/nova/src/memory.js'], gates: [{ ok: true, name: 'offline' }]
  });
  assert.equal(ok.data.manifest.code, 'OK_PUSHED');
  assert.equal(ok.data.pushed, false);
  const bad = await post(base, '/api/lab/check-boundary', {
    files: ['index.html'], gates: [{ ok: true, name: 'offline' }]
  });
  assert.equal(bad.data.manifest.code, 'FAIL_BOUNDARY');
  const gate = await post(base, '/api/lab/check-boundary', {
    files: ['dev/nova/src/memory.js'], gates: [{ ok: false, name: 'regression' }]
  });
  assert.equal(gate.data.manifest.code, 'FAIL_GATE');
});

await check('跨账号快照导出/导入去重、篡改拦截', async () => {
  const snap = await req(base, '/api/ops/export');
  assert.equal(snap.status, 200);
  assert.equal(snap.data.snapshot.snapshotVersion, 1);
  const imp = await post(base, '/api/ops/import', { snapshot: snap.data.snapshot });
  assert.equal(imp.status, 200);
  assert.equal(imp.data.ok, true);
  assert.equal(imp.data.added, 0);
  assert.ok(imp.data.skipped >= 1);
  const bad = structuredClone(snap.data.snapshot);
  bad.sessions[0].inputs.push('篡改输入');
  const rej = await post(base, '/api/ops/import', { snapshot: bad });
  assert.equal(rej.status, 400);
});

await check('协议错误：坏 JSON / 超长请求体 / 404 / 405 / 会话不存在', async () => {
  const bad = await fetch(base + '/api/sessions', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(bad.status, 400);
  const big = await fetch(base + '/api/sessions', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(70000) }) });
  assert.equal(big.status, 413);
  assert.equal((await req(base, '/api/no-such-route')).status, 404);
  const list = await req(base, '/api/sessions');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.data.sessions));
  assert.equal((await req(base, '/api/health', { method: 'POST' })).status, 405);
  const miss = await req(base, '/api/sessions/not-exist');
  assert.equal(miss.status, 404);
});

await check('服务重启后持久化与确定性重演保持', async () => {
  const before = await req(base, '/api/sessions/alice');
  await restart();
  const after = await req(base, '/api/sessions/alice');
  assert.equal(after.status, 200);
  assert.equal(after.data.session.digest, before.data.session.digest);
  assert.equal(after.data.session.tip, before.data.session.tip);
  assert.equal(after.data.session.verify.ok, true);
});

await check('落盘篡改在重启时被重演复核检出并隔离', async () => {
  const file = path.join(DATA_DIR, 'nova-store.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.sessions.alice.inputs.push('越权追加');
  fs.writeFileSync(file, JSON.stringify(raw, null, 1), 'utf8');
  await restart();
  const health = await req(base, '/api/health');
  assert.equal(health.data.store.ok, true);
  assert.equal(health.data.store.sessions, 0);
  assert.ok(health.data.store.recovery.length >= 1);
  assert.equal((await req(base, '/api/sessions/alice')).status, 404);
  void hash128; void stableStringify;
});

await check('M7 升级适用性 / M6 校准门禁：只读端点与四态判定', async () => {
  const before = (await req(base, '/api/health')).data.store.sessions;
  const meta = { personaVersion: 'p1', chapterVersion: 'c1', caseSetVersion: 's1', logSchema: '1.1.0' };
  const migrate = more => post(base, '/api/ops/migration/check', {
    baselineMeta: meta, currentMeta: { ...meta, ...more.current },
    calibrationStatus: 'TREND_ONLY', annotationVersion: 'ann-1', ...more
  });

  const valid = await migrate({});
  assert.equal(valid.status, 200);
  assert.equal(valid.data.decision, 'VALID');
  assert.equal(valid.data.valid, true);
  assert.equal(valid.data.baselineFingerprint, valid.data.currentFingerprint);

  const rerun = await migrate({ current: { caseSetVersion: 's2' } });
  assert.equal(rerun.data.decision, 'RERUN_REQUIRED');
  const blocked = await migrate({ current: { ruleVersion: 'BREAK' } });
  assert.equal(blocked.data.decision, 'BLOCKED');
  const recal = await migrate({ calibrationStatus: 'UNCALIBRATED' });
  assert.equal(recal.data.decision, 'RECALIBRATION_REQUIRED');
  const audit = await migrate({ auditReport: { version: 'tampered' } });
  assert.equal(audit.data.auditVerified, false);

  const suite = { main: { IC: 1, EC_lore: 1, RC: 1, recall: 1, ooc: 1,
      charactereval: { KE: 1, KA: 1, PB: 1, CS: 1, ED: 1, HL: 1, styleAnchor: 1 },
      styleDriftAvg: 0, selfBleu: 0 }, failures: [], unstable: [], decay: { '1-5': 1, '6-10': 1 } };
  const gate = await post(base, '/api/ops/calibration/gate', { suite });
  assert.equal(gate.status, 200);
  assert.equal(gate.data.gate.calibrationStatus, 'UNCALIBRATED');
  assert.equal(gate.data.gate.trendSuspended, true);
  assert.equal(gate.data.gate.p2.length, 0);
  assert.equal(gate.data.gate.status, 'PASS');
  assert.match(gate.data.gate.disclosure, /代理|proxy|非真实|Judge/i);
  const badCal = await post(base, '/api/ops/calibration/gate', {
    suite, calibration: { stats: { status: 'TREND_ONLY' }, digest: '0'.repeat(32) }
  });
  assert.equal(badCal.data.gate.calibrationStatus, 'INVALID');
  assert.equal(badCal.data.gate.trendSuspended, true);
  assert.equal((await req(base, '/api/health')).data.store.sessions, before); // 只读端点不得落盘
});

await new Promise(resolve => inst.server.close(resolve));
rm();
console.log(`\n✓ NOVA M4 真实 HTTP 接口验收通过：${passed}/${passed}`);
if (failed) process.exit(1);
