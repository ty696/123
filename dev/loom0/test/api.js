/* LOOM-0 M4 · 真实 HTTP 接口端到端验收（TCP 级，不 mock 传输层） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import campaign from '../data/campaign.json' with { type: 'json' };
import { dailyChallenge } from '../src/daily.js';
import { scoreOf, verifyReplay } from '../src/leaderboard.js';
import { createCustomLevel, encodeLevelShare } from '../src/editor.js';
import { startServer } from '../server/index.js';
import { API_VERSION, MAX_BODY_BYTES } from '../server/http.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom0-m4-api-'));
let passed = 0;
async function check(name, fn) {
  const t0 = Date.now();
  await fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}
async function req(base, p, opts = {}) {
  const r = await fetch(base + p, {
    ...opts,
    headers: { 'Connection': 'close',
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) }
  });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { data = { raw: text }; }
  return { status: r.status, data, headers: r.headers };
}
async function stop(inst) {
  await new Promise(resolve => {
    inst.server.closeAllConnections();
    inst.server.close(resolve);
  });
}
function start(port = 0) {
  return startServer({ host: '127.0.0.1', port, dataDir, quiet: true });
}

console.log('LOOM-0 M4 · 真实 HTTP 接口端到端验收');
let inst = await start();
const fixedPort = inst.port;
const base = 'http://127.0.0.1:' + fixedPort;
const restart = () => start(fixedPort);

try {
  await check('健康检查返回版本、规则版本与存储完整性', async () => {
    const { status, data } = await req(base, '/api/health');
    assert.equal(status, 200);
    assert.equal(data.apiVersion, API_VERSION);
    assert.equal(data.store.ok, true);
    assert.equal(data.campaign.levels, campaign.levels.length);
  });

  await check('每日挑战接口确定性复算与非法日期拦截', async () => {
    const a = await req(base, '/api/daily?date=2026-12-30');
    const b = await req(base, '/api/daily?date=2026-12-30');
    assert.equal(a.status, 200);
    assert.deepEqual(a.data, b.data);
    assert.ok(a.data.level);
    const slim = await req(base, '/api/daily?date=2026-12-30&includeLevel=0');
    assert.equal('level' in slim.data, false);
    const bad = await req(base, '/api/daily?date=2026-02-30');
    assert.equal(bad.status, 400);
    assert.equal(bad.data.reason, 'FAIL_DAILY');
  });

  await check('关卡查询接口返回权威关卡与哈希', async () => {
    const list = await req(base, '/api/levels');
    assert.equal(list.data.total, campaign.levels.length);
    const one = await req(base, '/api/levels/1');
    assert.equal(one.status, 200);
    assert.equal(one.data.level.id, 1);
    assert.equal(one.data.levelHash.length, 32);
    assert.equal((await req(base, '/api/levels/9999')).status, 404);
  });

  await check('战役榜提交：服务端重放、声称值核对、Top 与审计详情', async () => {
    const level = campaign.levels[0];
    const instrs = level.proof.reference.instrs;
    const v = verifyReplay(level, instrs);
    const r = await req(base, '/api/board/submit', {
      method: 'POST',
      body: JSON.stringify({ playerId: 'alice', levelId: level.id, level, instrs,
        claimed: { score: v.score, fingerprint: v.fingerprint, gates: v.metrics.gates, depth: v.metrics.depth } })
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.ok, true);
    assert.equal(r.data.record.score, scoreOf(v.metrics));
    assert.equal(r.data.record.digest.length, 32);
    const top = await req(base, '/api/board/top');
    assert.equal(top.data.count, 1);
    assert.equal('instrs' in top.data.items[0], false);
    const rec = await req(base, '/api/board/record/' + r.data.record.seq);
    assert.deepEqual(rec.data.record.instrs, instrs);
    assert.equal((await req(base, '/api/board/verify')).data.ok, true);
  });

  await check('HTTP 层拒绝虚报分数 / 篡改关卡 / 空解，伪造记录不落库', async () => {
    const level = campaign.levels[0];
    const instrs = level.proof.reference.instrs;
    const post = (body) => req(base, '/api/board/submit', { method: 'POST', body: JSON.stringify(body) });
    assert.equal((await post({ playerId: 'mallory', levelId: 1, instrs, claimed: { score: 99999 } })).data.reason, 'CLAIM_MISMATCH');
    assert.equal((await post({ playerId: 'mallory', levelId: 1, level: { ...level, targetKey: 'bad' }, instrs })).data.reason, 'FAIL_LEVEL_HASH');
    assert.equal((await post({ playerId: 'mallory', levelId: 1, instrs: [] })).data.reason, 'FAIL_SOLUTION');
    assert.equal((await post({ playerId: 'mallory', levelId: 9999, instrs })).data.reason, 'FAIL_LEVEL_HASH');
    assert.equal((await req(base, '/api/board/top')).data.count, 1);
  });

  await check('每日榜：服务端权威复算挑战，客户端伪挑战被拒', async () => {
    const date = '2026-12-30';
    const c = dailyChallenge(date, campaign);
    const instrs = c.level.proof.reference.instrs;
    const ok = await req(base, '/api/board/submit', {
      method: 'POST', body: JSON.stringify({ playerId: 'bob', date, levelId: c.levelId, instrs })
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.record.challengeChecksum, c.checksum);
    const bad = await req(base, '/api/board/submit', {
      method: 'POST', body: JSON.stringify({ playerId: 'eve', date, levelId: c.levelId, instrs,
        challenge: { ...c, checksum: '0'.repeat(32) } })
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.reason, 'FAIL_DAILY');
    const top = await req(base, '/api/board/top?date=' + date);
    assert.equal(top.data.count, 1);
    assert.equal(top.data.items[0].playerId, 'bob');
  });

  await check('并发提交串行化：seq 唯一、全榜复核通过', async () => {
    const level = campaign.levels[1];
    const instrs = level.proof.reference.instrs;
    const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => req(base, '/api/board/submit', {
      method: 'POST', body: JSON.stringify({ playerId: 'p' + i, levelId: level.id, instrs })
    })));
    assert.ok(rs.every(r => r.status === 201));
    assert.equal(new Set(rs.map(r => r.data.record.seq)).size, 5);
    assert.equal((await req(base, '/api/board/verify')).data.ok, true);
  });

  const share = encodeLevelShare(createCustomLevel({
    n: 2, gateSet: ['H', 'S', 'CNOT'],
    referenceInstrs: [{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'S', q: 1 }, { g: 'H', q: 1 }],
    name: '晨光织机', seed: '101'
  }));
  await check('社区接口：发布校验、去重、浏览隐藏原码、详情可取与全库复核', async () => {
    const body = { code: share, author: 'lin', title: '晨光织机', tags: ['入门', 'H'] };
    const p = await req(base, '/api/community/publish', { method: 'POST', body: JSON.stringify(body) });
    assert.equal(p.status, 201);
    const dup = await req(base, '/api/community/publish', { method: 'POST', body: JSON.stringify(body) });
    assert.equal(dup.status, 409);
    assert.equal(dup.data.reason, 'DUPLICATE');
    const bad = await req(base, '/api/community/publish', { method: 'POST',
      body: JSON.stringify({ ...body, code: share.slice(0, -1) + (share.endsWith('A') ? 'B' : 'A') }) });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.reason, 'FAIL_CODE');
    const browse = await req(base, '/api/community?tag=H');
    assert.equal(browse.data.total, 1);
    assert.equal('code' in browse.data.items[0], false);
    const detail = await req(base, '/api/community/' + p.data.record.publishId);
    assert.equal(detail.data.record.code, share);
    assert.equal((await req(base, '/api/community/verify')).data.ok, true);
  });

  await check('实验室灰度接口：入口清单与 dev/** 硬边界', async () => {
    const info = await req(base, '/api/lab/info');
    assert.equal(info.data.entry.host, 'myjzl.com');
    assert.ok(info.data.checklist.length >= 7);
    const ok = await req(base, '/api/lab/check-boundary', { method: 'POST',
      body: JSON.stringify({ files: ['dev/loom0-lab/index.html'], gates: { loom0: true, nova: true } }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.manifest.code, 'OK_PUSHED');
    assert.equal(ok.data.pushed, false);
    const bad = await req(base, '/api/lab/check-boundary', { method: 'POST',
      body: JSON.stringify({ files: ['CNAME', 'dev/a.js'], gates: { loom0: true, nova: true } }) });
    assert.equal(bad.status, 403);
    assert.equal(bad.data.boundary.code, 'FAIL_BOUNDARY');
    const gate = await req(base, '/api/lab/check-boundary', { method: 'POST',
      body: JSON.stringify({ files: ['dev/a.js'], gates: { loom0: true, nova: false } }) });
    assert.equal(gate.data.manifest.code, 'FAIL_GATE');
  });

  await check('传输与协议错误：静态页、坏 JSON、超长请求体、404/405', async () => {
    const html = await fetch(base + '/');
    assert.equal(html.status, 200);
    assert.match(await html.text(), /LOOM-0/);
    const badJson = await req(base, '/api/board/submit', { method: 'POST', body: '{bad' });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.data.code, 'BAD_JSON');
    const big = await req(base, '/api/board/submit', { method: 'POST', body: 'x'.repeat(MAX_BODY_BYTES + 10) });
    assert.equal(big.status, 413);
    assert.equal(big.data.code, 'PAYLOAD_TOO_LARGE');
    assert.equal((await req(base, '/api/unknown')).status, 404);
    assert.equal((await req(base, '/api/health', { method: 'POST', body: '{}' })).status, 405);
  });

  await check('服务重启后持久化保持、全榜与全库复核仍通过', async () => {
    await stop(inst);
    inst = await restart();
    const health = await req(base, '/api/health');
    assert.equal(health.data.store.board.rows, 7); // 1 战役 + 1 每日 + 5 并发
    assert.equal(health.data.store.community.records, 1);
    assert.equal((await req(base, '/api/board/verify')).data.ok, true);
    assert.equal((await req(base, '/api/community/verify')).data.ok, true);
  });

  await check('跨账号数据快照：导出/导入、去重与篡改拦截', async () => {
    const exp = await req(base, '/api/ops/export');
    assert.equal(exp.status, 200);
    assert.equal(exp.data.snapshot.boardRows.length, 7);
    assert.equal(exp.data.snapshot.communityRecords.length, 1);
    const snap = exp.data.snapshot;

    const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom0-m4-snap-'));
    let fresh = await startServer({ host: '127.0.0.1', port: 0, dataDir: freshDir, quiet: true });
    const fb = 'http://127.0.0.1:' + fresh.port;
    try {
      const bad = await req(fb, '/api/ops/import', { method: 'POST',
        body: JSON.stringify({ snapshot: { ...snap, checksum: '0'.repeat(32) } }) });
      assert.equal(bad.status, 400);
      assert.equal(bad.data.reason, 'FAIL_CHECKSUM');
      assert.equal((await req(fb, '/api/health')).data.store.board.rows, 0);

      const ok = await req(fb, '/api/ops/import', { method: 'POST', body: JSON.stringify({ snapshot: snap }) });
      assert.equal(ok.status, 200);
      assert.equal(ok.data.importedBoard, 7);
      assert.equal(ok.data.importedCommunity, 1);
      assert.equal((await req(fb, '/api/board/verify')).data.ok, true);
      assert.equal((await req(fb, '/api/community/verify')).data.ok, true);

      const again = await req(fb, '/api/ops/import', { method: 'POST', body: JSON.stringify({ snapshot: snap }) });
      assert.equal(again.data.importedBoard, 0);
      assert.equal(again.data.skippedBoard, 7);
      assert.equal(again.data.boardRows, 7);
    } finally {
      await stop(fresh);
      fs.rmSync(freshDir, { recursive: true, force: true });
    }
  });

  await check('M6 快照复核 / M7 双端对账：只读端点与三态闸门', async () => {
    const exp = await req(base, '/api/ops/export');
    const snap = exp.data.snapshot;
    const v = await req(base, '/api/ops/verify-snapshot', { method: 'POST', body: JSON.stringify({ snapshot: snap }) });
    assert.equal(v.status, 200);
    assert.equal(v.data.ok, true);
    assert.equal(v.data.boardRows, snap.boardRows.length);
    assert.equal(v.data.communityRecords, snap.communityRecords.length);
    assert.equal(v.data.checksum, snap.checksum);
    const bad = await req(base, '/api/ops/verify-snapshot', { method: 'POST',
      body: JSON.stringify({ snapshot: { ...snap, checksum: '0'.repeat(32) } }) });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.reason, 'FAIL_CHECKSUM');
    assert.equal((await req(base, '/api/health')).data.store.board.rows, 7); // 只读端点不得落盘

    const sha = s => createHash('sha256').update(s).digest('hex');
    const required = ['server/http.js', 'server/store.js', 'server/snapshot.js', 'data/campaign.json',
      'src/tableau.js', 'src/vm.js', 'src/snapshot.js', 'src/maintenance.js',
      'test/archscan.js', 'test/crosscheck.js', 'test/determinism.js', 'test/m6.js', 'test/api.js',
      'M6-验收报告.md'];
    const files = required.map(p => ({ path: p, sha256: sha(p) }));
    const parity = (local, remote, more = {}) => req(base, '/api/ops/parity', { method: 'POST',
      body: JSON.stringify({ local, remote, ...more }) });

    const same = await parity(files, files);
    assert.equal(same.status, 200);
    assert.equal(same.data.report.status, 'PASS');
    assert.equal(same.data.verify, true);
    const drift = files.map(f => f.path === 'server/http.js' ? { ...f, sha256: sha('changed') } : f);
    const blocked = await parity(drift, files);
    assert.equal(blocked.data.report.status, 'BLOCK');
    assert.ok(blocked.data.report.reasons.some(r => /DRIFT:server:server\/http\.js/.test(r)));
    const gateFail = await parity(files, files, { gates: { 'npm-test': false } });
    assert.equal(gateFail.data.report.status, 'BLOCK');
    assert.ok(gateFail.data.report.reasons.includes('FAIL_GATE:npm-test'));
    const badPath = await parity([{ path: '../outside', sha256: sha('x') }], files);
    assert.equal(badPath.status, 400);
  });

  await check('落盘篡改在重启时被全量重放复核检出并隔离', async () => {
    const file = path.join(dataDir, 'board.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.rows[0].score = 999999;
    fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
    await stop(inst);
    inst = await restart();
    const health = await req(base, '/api/health');
    assert.equal(health.data.store.board.rows, 0);
    assert.equal(health.data.store.community.records, 1);
    assert.ok(health.data.store.recovery.some(r => r.file === 'board.json' && /FAIL_BOARD_INTEGRITY/.test(r.reason)));
    assert.ok(fs.readdirSync(dataDir).some(f => f.startsWith('board.quarantine-')));
    assert.equal((await req(base, '/api/board/verify')).data.ok, true);
  });
} finally {
  await stop(inst);
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n✓ LOOM-0 M4 真实 HTTP 接口验收通过：${passed}/${passed}`);
