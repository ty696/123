/* LOOM-0 M4 · 跨实例/跨账号数据快照导出与导入
 * 快照按规范化 JSON + hash128 校验；导入端必须按 M0/M2 内核全量重放复核，
 * 只追加去重后的新记录并重新签发连续 seq，绝不采信快照中的权威声明。
 */
import { hash128, RULE_VERSION } from '../src/fingerprint.js';
import { stableStringify } from '../src/daily.js';
import { Leaderboard } from '../src/leaderboard.js';
import { CommunityHub } from '../src/community.js';
import { STORE_VERSION } from './store.js';

export const SNAPSHOT_VERSION = 1;

export function createSnapshot(store) {
  const body = {
    snapshotVersion: SNAPSHOT_VERSION,
    version: STORE_VERSION,
    ruleVersion: RULE_VERSION,
    mode: store.boardMode,
    boardRows: store.board.rows.map(r => structuredClone(r)),
    communityRecords: store.hub.records.map(r => structuredClone(r))
  };
  return { ...body, checksum: hash128(stableStringify(body)) };
}

export function verifySnapshot(snap, campaign, mode) {
  if (!snap || typeof snap !== 'object' || Array.isArray(snap))
    return { ok: false, reason: 'BAD_SNAPSHOT' };
  const { checksum, ...body } = snap;
  if (snap.snapshotVersion !== SNAPSHOT_VERSION || snap.version !== STORE_VERSION ||
      snap.mode !== mode || !Array.isArray(snap.boardRows) || !Array.isArray(snap.communityRecords))
    return { ok: false, reason: 'FAIL_SCHEMA' };
  if (hash128(stableStringify(body)) !== checksum) return { ok: false, reason: 'FAIL_CHECKSUM' };
  const board = new Leaderboard({ campaign, mode, store: snap.boardRows });
  const bc = board.verifyAll();
  if (!bc.ok) return { ok: false, reason: 'FAIL_BOARD_INTEGRITY', bad: bc.bad };
  const hub = new CommunityHub({ store: snap.communityRecords });
  const cc = hub.verifyAll();
  if (!cc.ok) return { ok: false, reason: 'FAIL_COMMUNITY_INTEGRITY', bad: cc.bad };
  const seqs = new Set(snap.boardRows.map(r => r.seq));
  if (seqs.size !== snap.boardRows.length) return { ok: false, reason: 'FAIL_DUPLICATE_SEQ' };
  return { ok: true, board, hub, checksum };
}

export function importSnapshot(store, snap) {
  return store.withLock(async () => {
    const v = verifySnapshot(snap, store.campaign, store.boardMode);
    if (!v.ok) return { ok: false, ...v };

    /* 先在内存中构造合并候选并做全量复核，通过后才原子落盘 */
    const rows = store.board.rows.map(r => structuredClone(r));
    const seenDigest = new Set(rows.map(r => r.digest));
    let importedBoard = 0;
    for (const src of v.board.rows) {
      if (seenDigest.has(src.digest)) continue;
      const { digest, ...body } = src;
      void digest;
      const next = { ...body, seq: rows.length + 1 };
      const record = { ...next, digest: hash128(stableStringify(next)) };
      rows.push(record);
      seenDigest.add(record.digest);
      importedBoard++;
    }
    const board = new Leaderboard({ campaign: store.campaign, mode: store.boardMode, store: rows });
    const bc = board.verifyAll();
    if (!bc.ok) return { ok: false, reason: 'FAIL_BOARD_INTEGRITY', bad: bc.bad };

    const records = store.hub.records.map(r => structuredClone(r));
    const seenPid = new Set(records.map(r => r.publishId));
    let importedCommunity = 0;
    for (const src of v.hub.records) {
      if (seenPid.has(src.publishId)) continue;
      const next = { ...src, seq: records.length + 1 };
      records.push(next);
      seenPid.add(next.publishId);
      importedCommunity++;
    }
    const hub = new CommunityHub({ store: records });
    const cc = hub.verifyAll();
    if (!cc.ok) return { ok: false, reason: 'FAIL_COMMUNITY_INTEGRITY', bad: cc.bad };

    const oldBoard = store.board, oldHub = store.hub;
    store.board = board; store.hub = hub;
    try {
      store._saveBoard();
      store._saveCommunity();
    } catch (e) {
      store.board = oldBoard; store.hub = oldHub;
      throw e;
    }
    return { ok: true, importedBoard, importedCommunity,
      skippedBoard: v.board.rows.length - importedBoard,
      skippedCommunity: v.hub.records.length - importedCommunity,
      boardRows: store.board.rows.length, communityRecords: store.hub.records.length };
  });
}
