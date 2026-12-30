/* LOOM-0 M6 · 跨账号快照协议层（纯 src 内核，与 server/snapshot.js 格式互通）
 * 负责：规范化导出、按 M0/M2 内核全量复核、双快照合并去重与冲突审计、连续 seq 重签。
 * 不依赖 server/、不触碰线上存储；任一端均可用本模块离线校验对方导出的快照。
 */
import { hash128, RULE_VERSION } from './fingerprint.js';
import { stableStringify } from './daily.js';
import { Leaderboard } from './leaderboard.js';
import { CommunityHub } from './community.js';

export const SNAPSHOT_VERSION = 1;
export const STORE_VERSION = 1;

export function checksumOf(body) {
  return hash128(stableStringify(body));
}

export function createProtocolSnapshot({ boardRows = [], communityRecords = [], mode = 'campaign' }) {
  const body = {
    snapshotVersion: SNAPSHOT_VERSION,
    version: STORE_VERSION,
    ruleVersion: RULE_VERSION,
    mode,
    boardRows: boardRows.map(r => structuredClone(r)),
    communityRecords: communityRecords.map(r => structuredClone(r))
  };
  return { ...body, checksum: checksumOf(body) };
}

export function verifyProtocolSnapshot(snap, campaign, mode) {
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return { ok: false, reason: 'BAD_SNAPSHOT' };
  const { checksum, ...body } = snap;
  if (snap.snapshotVersion !== SNAPSHOT_VERSION || snap.version !== STORE_VERSION ||
      snap.ruleVersion !== RULE_VERSION || snap.mode !== mode ||
      !Array.isArray(snap.boardRows) || !Array.isArray(snap.communityRecords))
    return { ok: false, reason: 'FAIL_SCHEMA' };
  if (checksumOf(body) !== checksum) return { ok: false, reason: 'FAIL_CHECKSUM' };

  const board = new Leaderboard({ campaign, mode, store: snap.boardRows });
  const bc = board.verifyAll();
  if (!bc.ok) return { ok: false, reason: 'FAIL_BOARD_INTEGRITY', bad: bc.bad };
  const hub = new CommunityHub({ store: snap.communityRecords });
  const cc = hub.verifyAll();
  if (!cc.ok) return { ok: false, reason: 'FAIL_COMMUNITY_INTEGRITY', bad: cc.bad };
  const seqs = new Set(snap.boardRows.map(r => r.seq));
  if (seqs.size !== snap.boardRows.length) return { ok: false, reason: 'FAIL_DUPLICATE_SEQ' };
  return { ok: true, boardRows: board.rows, communityRecords: hub.records, checksum };
}

function resignBoard(rows) {
  return rows.map((r, i) => {
    const { digest, ...body } = r;
    void digest;
    const next = { ...body, seq: i + 1 };
    return { ...next, digest: checksumOf(next) };
  });
}

function resignCommunity(records) {
  return records.map((r, i) => ({ ...structuredClone(r), seq: i + 1 }));
}

/* 合并两份快照：按内容 digest / publishId 去重；同 seq 不同内容记入冲突审计并双方保留，重签连续 seq */
export function mergeProtocolSnapshots(baseSnap, incomingSnap, campaign, mode = 'campaign') {
  const a = verifyProtocolSnapshot(baseSnap, campaign, mode);
  const b = verifyProtocolSnapshot(incomingSnap, campaign, mode);
  if (!a.ok) return { ok: false, reason: 'FAIL_BASE', detail: a.reason, bad: a.bad };
  if (!b.ok) return { ok: false, reason: 'FAIL_INCOMING', detail: b.reason, bad: b.bad };

  const bySeq = new Map(a.boardRows.map(r => [r.seq, r]));
  const seenDigest = new Set(a.boardRows.map(r => r.digest));
  const conflicts = [];
  const mergedBoard = a.boardRows.map(r => structuredClone(r));
  let addedBoard = 0;
  for (const r of b.boardRows) {
    const other = bySeq.get(r.seq);
    if (other && other.digest !== r.digest)
      conflicts.push({ kind: 'BOARD_SEQ', seq: r.seq, baseDigest: other.digest, incomingDigest: r.digest, resolution: 'BOTH_KEPT' });
    if (seenDigest.has(r.digest)) continue;
    mergedBoard.push(structuredClone(r));
    seenDigest.add(r.digest);
    addedBoard++;
  }
  const boardRows = resignBoard(mergedBoard);

  const seenPid = new Set(a.communityRecords.map(r => r.publishId));
  const mergedCommunity = a.communityRecords.map(r => structuredClone(r));
  let addedCommunity = 0;
  for (const r of b.communityRecords) {
    if (seenPid.has(r.publishId)) continue;
    mergedCommunity.push(structuredClone(r));
    seenPid.add(r.publishId);
    addedCommunity++;
  }
  const communityRecords = resignCommunity(mergedCommunity);
  const snapshot = createProtocolSnapshot({ boardRows, communityRecords, mode });
  const check = verifyProtocolSnapshot(snapshot, campaign, mode);
  if (!check.ok) return { ok: false, reason: 'FAIL_MERGED', detail: check.reason, bad: check.bad };
  return {
    ok: true, snapshot, conflicts,
    addedBoard, duplicateBoard: b.boardRows.length - addedBoard,
    addedCommunity, duplicateCommunity: b.communityRecords.length - addedCommunity,
    totals: { boardRows: boardRows.length, communityRecords: communityRecords.length }
  };
}
