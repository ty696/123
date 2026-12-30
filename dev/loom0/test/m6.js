/* LOOM-0 M6 验收门禁：跨账号快照协议层、与 server 快照互通、合并冲突审计 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import campaign from '../data/campaign.json' with { type: 'json' };
import { createProtocolSnapshot, verifyProtocolSnapshot, mergeProtocolSnapshots,
  checksumOf, SNAPSHOT_VERSION, STORE_VERSION } from '../src/snapshot.js';
import { verifySnapshot as serverVerifySnapshot } from '../server/snapshot.js';
import { STORE_VERSION as SERVER_STORE_VERSION } from '../server/store.js';
import { Leaderboard } from '../src/leaderboard.js';
import { CommunityHub } from '../src/community.js';
import { createCustomLevel, encodeLevelShare } from '../src/editor.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

console.log('LOOM-0 M6 · 跨账号快照协议层验收');

function makeBoardRecord(playerId, levelIndex) {
  const lv = campaign.levels[levelIndex];
  const board = new Leaderboard({ campaign, mode: 'campaign' });
  const r = board.submit({ playerId, levelId: lv.id, level: lv, instrs: lv.proof.reference.instrs });
  assert.equal(r.ok, true);
  return r.record;
}
function makeCommunityRecord(tag) {
  const lv = createCustomLevel({
    n: 4, gateSet: ['H', 'CNOT', 'S'], referenceInstrs: [{ g: 'H', q: 0 }, { g: 'S', q: 0 }],
    slack: { gates: 1, coherence: 2, depth: 1 }, seed: 'm6-' + tag, name: 'M6 样本 ' + tag
  });
  const hub = new CommunityHub();
  const r = hub.publish({ code: encodeLevelShare(lv), author: 'tester', title: 'M6 ' + tag, tags: [tag] });
  assert.equal(r.ok, true);
  return r.record;
}

const recA = makeBoardRecord('player-A', 0);
const recB = makeBoardRecord('player-B', 1);
const pubA = makeCommunityRecord('alpha');
const pubB = makeCommunityRecord('beta');
const snapA = createProtocolSnapshot({ boardRows: [recA], communityRecords: [pubA] });
const snapB = createProtocolSnapshot({ boardRows: [recB], communityRecords: [pubB] });
function resignRow(rec, seq) {
  const { digest, ...body } = rec;
  const next = { ...body, seq };
  return { ...next, digest: checksumOf(next) };
}
// 账号 B 在已有基线上导出（seq 从 2 起），模拟真实跨账号续号场景
const snapB2 = createProtocolSnapshot({
  boardRows: [resignRow(recB, 2)], communityRecords: [{ ...pubB, seq: 2 }]
});

check('快照版本与 server/store 版本一致，导出 checksum 可复算', () => {
  assert.equal(SNAPSHOT_VERSION, 1);
  assert.equal(STORE_VERSION, SERVER_STORE_VERSION);
  const { checksum, ...body } = snapA;
  assert.equal(checksum, checksumOf(body));
  assert.equal(createProtocolSnapshot({ boardRows: [recA], communityRecords: [pubA] }).checksum, checksum);
});

check('合法快照按 M0/M2 内核全量复核通过', () => {
  const v = verifyProtocolSnapshot(snapA, campaign, 'campaign');
  assert.equal(v.ok, true);
  assert.equal(v.boardRows.length, 1);
  assert.equal(v.communityRecords.length, 1);
  assert.equal(verifyProtocolSnapshot(createProtocolSnapshot({}), campaign, 'campaign').ok, true);
});

check('与账号 B 的 server/snapshot.js 格式双向互通', () => {
  const v = serverVerifySnapshot(snapA, campaign, 'campaign');
  assert.equal(v.ok, true, '协议层导出的快照应能被 server.verifySnapshot 接受');
  assert.equal(v.board.rows.length, 1);
  assert.equal(v.hub.records.length, 1);
  const serverSnap = { ...snapB, checksum: checksumOf((({ checksum, ...b }) => b)(snapB)) };
  assert.equal(verifyProtocolSnapshot(serverSnap, campaign, 'campaign').ok, true);
});

check('篡改校验和 / 榜单分数 / 社区码 / schema 一律拦截', () => {
  assert.equal(verifyProtocolSnapshot({ ...snapA, checksum: '0'.repeat(32) }, campaign, 'campaign').reason, 'FAIL_CHECKSUM');
  const badBoard = createProtocolSnapshot({ boardRows: [{ ...recA, score: 999999 }], communityRecords: [pubA] });
  assert.equal(verifyProtocolSnapshot(badBoard, campaign, 'campaign').reason, 'FAIL_BOARD_INTEGRITY');
  const badComm = createProtocolSnapshot({ boardRows: [recA], communityRecords: [{ ...pubA, code: 'bad' }] });
  assert.equal(verifyProtocolSnapshot(badComm, campaign, 'campaign').reason, 'FAIL_COMMUNITY_INTEGRITY');
  const badSchema = { ...snapA, snapshotVersion: 99 };
  badSchema.checksum = checksumOf((({ checksum, ...b }) => b)(badSchema));
  assert.equal(verifyProtocolSnapshot(badSchema, campaign, 'campaign').reason, 'FAIL_SCHEMA');
  assert.equal(verifyProtocolSnapshot(null, campaign, 'campaign').reason, 'BAD_SNAPSHOT');
  const dup = createProtocolSnapshot({ boardRows: [recA, recA], communityRecords: [] });
  assert.equal(verifyProtocolSnapshot(dup, campaign, 'campaign').reason, 'FAIL_DUPLICATE_SEQ');
});

check('两个账号的快照合并：全量保留、按内容去重、seq 连续重签', () => {
  const m = mergeProtocolSnapshots(snapA, snapB2, campaign, 'campaign');
  assert.equal(m.ok, true);
  assert.equal(m.addedBoard, 1);
  assert.equal(m.duplicateBoard, 0);
  assert.equal(m.addedCommunity, 1);
  assert.equal(m.totals.boardRows, 2);
  assert.equal(m.totals.communityRecords, 2);
  assert.deepEqual(m.snapshot.boardRows.map(r => r.seq), [1, 2]);
  assert.deepEqual(m.snapshot.communityRecords.map(r => r.seq), [1, 2]);
  assert.deepEqual(m.conflicts, []);
  assert.equal(verifyProtocolSnapshot(m.snapshot, campaign, 'campaign').ok, true);
});

check('重复导入同一快照不产生重复记录', () => {
  const m = mergeProtocolSnapshots(snapA, snapA, campaign, 'campaign');
  assert.equal(m.ok, true);
  assert.equal(m.addedBoard, 0);
  assert.equal(m.duplicateBoard, 1);
  assert.equal(m.addedCommunity, 0);
  assert.equal(m.duplicateCommunity, 1);
  assert.equal(m.totals.boardRows, 1);
});

check('同 seq 不同内容记入冲突审计并双方保留，不静默覆盖', () => {
  const m = mergeProtocolSnapshots(snapA, createProtocolSnapshot({ boardRows: [recB], communityRecords: [] }), campaign, 'campaign');
  assert.equal(m.ok, true);
  assert.equal(m.conflicts.length, 1);
  assert.equal(m.conflicts[0].kind, 'BOARD_SEQ');
  assert.equal(m.conflicts[0].seq, 1);
  assert.equal(m.conflicts[0].resolution, 'BOTH_KEPT');
  assert.equal(m.snapshot.boardRows.length, 2);
  assert.equal(verifyProtocolSnapshot(m.snapshot, campaign, 'campaign').ok, true);
});

check('合并结果可再次被 server.verifySnapshot 复核并通过', () => {
  const m = mergeProtocolSnapshots(snapA, snapB2, campaign, 'campaign');
  const v = serverVerifySnapshot(m.snapshot, campaign, 'campaign');
  assert.equal(v.ok, true);
  assert.equal(v.board.rows.length, 2);
});

check('任一端快照损坏时合并直接拒绝', () => {
  const broken = { ...snapB, checksum: 'f'.repeat(32) };
  const m = mergeProtocolSnapshots(snapA, broken, campaign, 'campaign');
  assert.equal(m.ok, false);
  assert.equal(m.reason, 'FAIL_INCOMING');
  assert.equal(m.detail, 'FAIL_CHECKSUM');
});

check('M6 协议层静态扫描：零非确定源与 server 依赖', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/snapshot.js'), 'utf8');
  for (const re of [/\bMath\.random\b/, /\bDate\.now\b/, /\bnew Date\(/, /\bfetch\s*\(/, /\bprocess\.env\b/, /from '\.\.\/server\//])
    assert.ok(!re.test(src), `命中禁止模式 ${re}`);
});

console.log(`\n✓ LOOM-0 M6 全部门禁通过：${passed}/${passed}`);
