/* LOOM-0 M5 验收门禁：关卡池指纹与变更审计 / 回放与分享码档案复核 / 月度维护门禁 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import campaign from '../data/campaign.json' with { type: 'json' };
import { poolManifest, diffPool, assertNoSilentPoolChange, verifyReplayArchive,
  verifyShareArchive, monthlyMaintenanceChecklist, releaseReadiness } from '../src/maintenance.js';
import { levelHash } from '../src/level.js';
import { verifyReplay } from '../src/leaderboard.js';
import { dailyChallenge } from '../src/daily.js';
import { createCustomLevel, encodeLevelShare } from '../src/editor.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const levels = campaign.levels;
let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

console.log('LOOM-0 M5 · 关卡池与回放档案长期维护验收');

check('池清单确定性、30 关全覆盖、逐关哈希与权威数据一致', () => {
  const a = poolManifest(levels), b = poolManifest(levels);
  assert.equal(a.poolHash, b.poolHash);
  assert.equal(a.count, 30);
  assert.equal(new Set(a.entries.map(e => e.id)).size, 30);
  for (const e of a.entries) {
    const lv = levels.find(l => l.id === e.id);
    assert.equal(e.hash, levelHash(lv));
    assert.equal(e.hash, lv.hash, '关卡自带哈希应与内核复算一致');
  }
});

check('仅顺序重排不视为内容变更', () => {
  const diff = diffPool(levels, [...levels].reverse());
  assert.equal(diff.contentChanged, false);
  assert.equal(diff.reordered, true);
  assert.equal(diff.poolHashBefore, diff.poolHashAfter);
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.changed, []);
});

check('差异审计准确分类新增 / 删除 / 字段级变更', () => {
  const base = levels.slice(0, 5);
  const next = [
    ...base.slice(0, 3),
    { ...base[4], budget: { ...base[4].budget, maxGates: base[4].budget.maxGates + 1 } },
    { ...base[0], id: 'L-UGC-NEW', name: '新增关', hash: levelHash({ ...base[0], name: '新增关' }) }
  ];
  const diff = diffPool(base, next);
  assert.equal(diff.contentChanged, true);
  assert.deepEqual(diff.added, ['L-UGC-NEW']);
  assert.deepEqual(diff.removed, [base[3].id]);
  assert.equal(diff.changed.length, 1);
  assert.ok(diff.changed[0].fields.includes('budget'));
  assert.ok(diff.changed[0].fields.includes('hash'));
});

check('未授权修改关卡池一律拒绝，显式 allowChanges 才放行', () => {
  const mutated = levels.map((l, i) => i === 0 ? { ...l, difficulty: l.difficulty + 1 } : l);
  assert.throws(() => assertNoSilentPoolChange(levels, mutated), /未授权变更/);
  const diff = assertNoSilentPoolChange(levels, mutated, { allowChanges: true });
  assert.equal(diff.contentChanged, true);
  assert.equal(assertNoSilentPoolChange(levels, [...levels]).contentChanged, false);
});

check('30 关参考解回放档案全量按 M0 内核复核通过', () => {
  const archive = levels.map(l => {
    const instrs = l.proof.reference.instrs;
    const r = verifyReplay(l, instrs);
    assert.equal(r.ok, true);
    return { levelId: l.id, levelHash: l.hash, instrs, claimed: { fingerprint: r.fingerprint, score: r.score } };
  });
  const res = verifyReplayArchive(archive, levels);
  assert.equal(res.ok, true);
  assert.equal(res.total, 30);
  assert.equal(res.passed, 30);
  assert.deepEqual(res.failures, []);
});

check('篡改指令 / 关卡哈希 / 虚报分数被逐条定位且整体不通过', () => {
  const good = levels.slice(0, 4).map(l => ({
    levelId: l.id, levelHash: l.hash, instrs: l.proof.reference.instrs
  }));
  const bad = [
    ...good,
    { ...good[0], instrs: [{ g: 'H', q: 999 }] },
    { ...good[1], levelHash: '0'.repeat(32) },
    { levelId: 'L-NO-SUCH', instrs: [{ g: 'H', q: 0 }] },
    { ...good[2], claimed: { score: 999999 } }
  ];
  const res = verifyReplayArchive(bad, levels);
  assert.equal(res.ok, false);
  assert.equal(res.passed, 4);
  assert.equal(res.failures.length, 4);
  assert.deepEqual(res.failures.map(f => f.reason),
    ['FAIL_SOLUTION', 'FAIL_LEVEL_HASH', 'FAIL_LEVEL', 'CLAIM_MISMATCH']);
  assert.deepEqual(res.failures.map(f => f.index), [4, 5, 6, 7]);
});

check('UGC 分享码档案批量复核通过，篡改码逐条检出', () => {
  const codes = [];
  for (let i = 0; i < 6; i++) {
    const lv = createCustomLevel({
      n: 4, gateSet: ['H', 'CNOT', 'S'],
      referenceInstrs: [{ g: 'H', q: 0 }, { g: 'S', q: 0 }],
      slack: { gates: 1, coherence: 2, depth: 1 },
      seed: String(5000 + i), name: 'M5 维护样本 ' + i
    });
    codes.push(encodeLevelShare(lv));
  }
  const ok = verifyShareArchive(codes, levels);
  assert.equal(ok.ok, true);
  assert.equal(ok.passed, 6);
  const tampered = [...codes, codes[0].slice(0, -1) + (codes[0].endsWith('a') ? 'b' : 'a'), 'not-a-code'];
  const bad = verifyShareArchive(tampered, levels);
  assert.equal(bad.ok, false);
  assert.equal(bad.passed, 6);
  assert.equal(bad.failures.length, 2);
  assert.deepEqual(bad.failures.map(f => f.index), [6, 7]);
});

check('每日挑战 30 天样本与回放档案联合复核一致', () => {
  const archive = [];
  for (let d = 1; d <= 30; d++) {
    const c = dailyChallenge('2027-03-' + String(d).padStart(2, '0'), campaign);
    archive.push({ levelId: c.level.id, levelHash: c.levelHash, instrs: c.level.proof.reference.instrs });
  }
  const res = verifyReplayArchive(archive, levels);
  assert.equal(res.ok, true);
  assert.equal(res.passed, 30);
});

check('月度维护清单覆盖 M0–M5 与协作保护', () => {
  const list = monthlyMaintenanceChecklist();
  assert.ok(list.some(x => x.includes('M0–M4')));
  assert.ok(list.some(x => x.includes('poolHash')));
  assert.ok(list.some(x => x.includes('FAIL_REMOTE_AHEAD')));
  assert.equal(new Set(list).size, list.length);
});

check('三态发布门禁：FAIL_BOUNDARY / FAIL_GATE / OK_PUSHED', () => {
  assert.equal(releaseReadiness({ changedFiles: ['CNAME'] }).status, 'FAIL_BOUNDARY');
  assert.equal(releaseReadiness({ changedFiles: ['dev/loom0/src/maintenance.js'], gates: { m5: false } }).status, 'FAIL_GATE');
  assert.equal(releaseReadiness({ changedFiles: ['dev/loom0/src/maintenance.js'], poolDiff: { contentChanged: true } }).status, 'FAIL_GATE');
  assert.equal(releaseReadiness({ changedFiles: ['dev/loom0/src/maintenance.js'], archiveOk: false }).status, 'FAIL_GATE');
  const ok = releaseReadiness({ changedFiles: ['dev/loom0/src/maintenance.js'], gates: { m5: true }, archiveOk: true });
  assert.equal(ok.status, 'OK_PUSHED');
});

check('M5 维护模块静态扫描：零非确定源与宿主耦合', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/maintenance.js'), 'utf8');
  for (const re of [/\bMath\.random\b/, /\bDate\.now\b/, /\bnew Date\(/, /\bfetch\s*\(/, /\bprocess\.env\b/])
    assert.ok(!re.test(src), `命中禁止模式 ${re}`);
});

console.log(`\n✓ LOOM-0 M5 全部门禁通过：${passed}/${passed}`);
