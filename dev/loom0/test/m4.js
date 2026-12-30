/* LOOM-0 M4 验收门禁：每日挑战 / 排行榜服务端回放校验 / 社区关卡 / 灰度边界 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import campaign from '../data/campaign.json' with { type: 'json' };
import { stableStringify, dailyChallenge, verifyDailyChallenge, dateSeed } from '../src/daily.js';
import { Leaderboard, scoreOf, verifyReplay } from '../src/leaderboard.js';
import { CommunityHub, validateSubmission, MAX_CODE_LENGTH } from '../src/community.js';
import { checkBoundary, rolloutManifest, monthlyRegressionChecklist, LAB_ENTRY } from '../src/lab.js';
import { encodeLevelShare, createCustomLevel, decodeLevelShare } from '../src/editor.js';
import { levelHash } from '../src/level.js';
import { hash128 } from '../src/fingerprint.js';

let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

console.log('LOOM-0 M4 · 灰度上线与长期维护验收');

/* ── 1. 每日挑战 ── */
check('同一日期确定性复算 + 30 天样本种子互异', () => {
  const a = dailyChallenge('2026-12-30', campaign);
  const b = dailyChallenge('2026-12-30', campaign);
  assert.equal(a.checksum, b.checksum);
  assert.equal(a.challengeId, b.challengeId);
  assert.equal(a.dailySeed, b.dailySeed);
  assert.equal(a.levelHash, levelHash(a.level));
  const seen = new Set();
  for (let d = 1; d <= 30; d++) {
    const day = '2027-01-' + String(d).padStart(2, '0');
    const c = dailyChallenge(day, campaign);
    seen.add(c.dailySeed);
    assert.equal(verifyDailyChallenge(c, campaign).ok, true);
  }
  assert.equal(seen.size, 30);
});

check('日期校验与篡改拦截：非法日期 / 伪挑战一律拒绝', () => {
  for (const bad of ['2026-13-01', '2026-02-30', '20261230', '2026-12-32'])
    assert.throws(() => dateSeed(bad), /日期/);
  const c = dailyChallenge('2026-12-30', campaign);
  const tampered = { ...c, levelId: c.levelId === 1 ? 2 : 1, checksum: c.checksum };
  assert.equal(verifyDailyChallenge(tampered, campaign).code || verifyDailyChallenge(tampered, campaign).reason, 'FAIL_DAILY');
  assert.equal(verifyDailyChallenge({ ...c, checksum: '0'.repeat(32) }, campaign).reason, 'FAIL_DAILY');
});

/* ── 2. 排行榜服务端校验 ── */
check('服务端重放接受合法参考解并计算确定性分数', () => {
  const level = campaign.levels[0];
  const instrs = level.proof.reference.instrs;
  const v = verifyReplay(level, instrs);
  assert.equal(v.ok, true);
  assert.equal(v.metrics.gates, instrs.length);
  assert.equal(v.score, scoreOf(v.metrics));
  const board = new Leaderboard({ campaign });
  const r = board.submit({ playerId: 'alice', levelId: level.id, level, instrs, seq: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.record.fingerprint, v.fingerprint);
  assert.equal(r.record.digest, hash128(stableStringify(
    Object.fromEntries(Object.entries(r.record).filter(([k]) => k !== 'digest'))
  )));
  assert.equal(board.verifyAll().ok, true);
});

check('拒绝伪造成绩：虚报分数 / 指纹 / 指标 / 空解 / 越预算 / 错关卡', () => {
  const level = campaign.levels[0];
  const instrs = level.proof.reference.instrs;
  const v = verifyReplay(level, instrs);
  const board = new Leaderboard({ campaign });
  const base = { playerId: 'mallory', levelId: level.id, level, instrs };
  assert.equal(board.submit({ ...base, claimed: { score: 99999 } }).reason, 'CLAIM_MISMATCH');
  assert.equal(board.submit({ ...base, claimed: { fingerprint: 'f'.repeat(32) } }).reason, 'CLAIM_MISMATCH');
  assert.equal(board.submit({ ...base, claimed: { gates: 999 } }).reason, 'CLAIM_MISMATCH');
  assert.equal(board.submit({ ...base, instrs: [] }).reason, 'FAIL_SOLUTION');
  assert.equal(board.submit({ ...base, levelId: level.id + 1 }).reason, 'FAIL_LEVEL_HASH');
  assert.equal(board.submit({ ...base, level: { ...level, targetKey: 'tampered' } }).reason, 'FAIL_LEVEL_HASH');
  assert.equal(board.rows.length, 0);
  void v;
});

check('每日榜绑定日期挑战；排序确定性且 verifyAll 检出落库篡改', () => {
  const date = '2026-12-30';
  const c = dailyChallenge(date, campaign);
  const board = new Leaderboard({ campaign, mode: 'daily' });
  const instrs = c.level.proof.reference.instrs;
  const ok = board.submit({ playerId: 'bob', date, levelId: c.levelId, level: c.level,
    instrs, challenge: c, seq: 1 });
  assert.equal(ok.ok, true);
  assert.equal(board.submit({ playerId: 'eve', date, levelId: c.levelId, level: c.level,
    instrs, challenge: { ...c, checksum: '0' }, seq: 2 }).reason, 'FAIL_DAILY');
  const second = board.submit({ playerId: 'carol', date, levelId: c.levelId, level: c.level,
    instrs, challenge: c, seq: 2 });
  assert.equal(second.ok, true);
  const top = board.top(10, { date });
  assert.equal(top.length, 2);
  assert.deepEqual(top.map(r => r.playerId), ['bob', 'carol']);
  assert.equal(board.verifyAll().ok, true);
  board.rows[0].score = 99999;
  const check = board.verifyAll();
  assert.equal(check.ok, false);
  assert.equal(check.bad[0].reason, 'FAIL_DIGEST');
});

/* ── 3. 社区关卡 ── */
function makeCode(seed, name) {
  const instrs = [
    { g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'S', q: 1 }, { g: 'H', q: 1 }
  ];
  const lv = createCustomLevel({ n: 2, gateSet: ['H', 'S', 'CNOT'], referenceInstrs: instrs, name, seed });
  return { code: encodeLevelShare(lv), level: lv };
}

check('分享码入库校验 + 浏览过滤 + 全库复核', () => {
  const hub = new CommunityHub();
  const a = makeCode('101', '晨光织机');
  const b = makeCode('202', '潮汐回路');
  const p1 = hub.publish({ code: a.code, author: 'lin', title: '晨光织机', tags: ['入门', 'H'] });
  const p2 = hub.publish({ code: b.code, author: 'chen', title: '潮汐回路', tags: ['进阶'] });
  assert.equal(p1.ok, true);
  assert.equal(p2.ok, true);
  assert.equal(hub.publish({ code: a.code, author: 'lin', title: '晨光织机', tags: ['入门', 'H'] }).reason, 'DUPLICATE');
  const browse = hub.browse({ tag: 'H' });
  assert.equal(browse.total, 1);
  assert.equal(browse.items[0].author, 'lin');
  assert.equal('code' in browse.items[0], false);
  assert.equal(hub.get(p1.record.publishId).code, a.code);
  assert.equal(hub.verifyAll().ok, true);
  hub.records[1].code = a.code;
  assert.equal(hub.verifyAll().ok, false);
});

check('社区拒绝超长 / 篡改 / 非法字符 / 违规字段分享码', () => {
  const { code } = makeCode('303', '样本');
  const hub = new CommunityHub();
  assert.equal(hub.publish({ code: 'A'.repeat(MAX_CODE_LENGTH + 1), author: 'x', title: 't' }).reason, 'FAIL_CODE');
  assert.equal(hub.publish({ code: code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A'), author: 'x', title: 't' }).reason, 'FAIL_CODE');
  assert.equal(hub.publish({ code: code + '!', author: 'x', title: 't' }).reason, 'FAIL_CODE');
  assert.equal(hub.publish({ code, author: 'x', title: '<script>' }).reason, 'FAIL_CODE');
  assert.equal(hub.publish({ code, author: 'x', title: 't', tags: ['1', '2', '3', '4', '5', '6'] }).reason, 'FAIL_CODE');
  assert.equal(hub.records.length, 0);
  assert.throws(() => validateSubmission({ code: '', author: 'x', title: 't' }), /长度/);
  assert.equal(decodeLevelShare(code).id, makeCode('303', '样本').level.id);
});

/* ── 4. 灰度入口与硬边界 ── */
check('硬边界：只写 dev/**，CNAME / index.html / upload/ 与根文件一律中止', () => {
  assert.equal(checkBoundary(['dev/loom0/src/daily.js', 'dev/handoff/交接说明.md']).ok, true);
  const bad = checkBoundary(['CNAME', 'index.html', 'upload/a.jpg', 'loose.js', 'dev/../index.html']);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'FAIL_BOUNDARY');
  assert.ok(bad.files.includes('CNAME'));
  assert.ok(bad.files.includes('index.html'));
  assert.ok(bad.files.includes('upload/a.jpg'));
});

check('发布清单：门禁不过 FAIL_GATE，边界越界 FAIL_BOUNDARY，双绿才 OK_PUSHED', () => {
  const files = ['dev/loom0-lab/index.html', 'dev/loom0/src/daily.js'];
  assert.equal(rolloutManifest({ changedFiles: files, gates: { loom0: true, nova: false } }).code, 'FAIL_GATE');
  assert.equal(rolloutManifest({ changedFiles: ['index.html'], gates: { loom0: true, nova: true } }).code, 'FAIL_BOUNDARY');
  const ok = rolloutManifest({ changedFiles: files, gates: { loom0: true, nova: true }, checksums: { 'dev/loom0/src/daily.js': 'abc' } });
  assert.equal(ok.code, 'OK_PUSHED');
  assert.equal(ok.host, 'myjzl.com');
  assert.equal(ok.basePath, LAB_ENTRY.basePath);
  assert.equal(ok.manifestHash.length, 32);
  const list = monthlyRegressionChecklist();
  assert.ok(list.length >= 7 && list.every(x => typeof x === 'string' && x.length > 0));
});

check('M4 新模块静态扫描：零非确定性源与宿主耦合', () => {
  const dir = path.resolve('src');
  const banned = [/Math\.random/, /Date\.now/, /new Date\(/, /performance\.now/, /\bconsole\.log\b/,
    /from\s+['"]node:/, /\bprocess\./, /\bfetch\s*\(/];
  for (const f of ['daily.js', 'leaderboard.js', 'community.js', 'lab.js']) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
});

console.log(`\n✓ LOOM-0 M4 全部门禁通过：${passed}/${passed}`);
