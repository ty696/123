/* LOOM-0 M5 · 关卡池与回放档案长期维护（纯协议层，不依赖 server/ 与线上存储）
 * 职责：关卡池内容指纹、变更差异审计、回放与分享码档案批量复核、月度维护门禁。
 */
import { hash128 } from './fingerprint.js';
import { stableStringify } from './daily.js';
import { levelHash, validateLevel } from './level.js';
import { verifyReplay } from './leaderboard.js';
import { decodeLevelShare } from './editor.js';
import { checkBoundary, monthlyRegressionChecklist as baseChecklist } from './lab.js';

export const MAINTENANCE_VERSION = 'loom0-maintenance-1.0.0';

function contentOf(lv) {
  return {
    id: lv.id, name: lv.name, tier: lv.tier, n: lv.n,
    gateSet: [...lv.gateSet].sort(), targetKey: lv.targetKey,
    budget: { ...lv.budget }, difficulty: lv.difficulty,
    hash: levelHash(lv),
    referenceInstrs: lv.proof?.reference?.instrs ?? null,
    optimalGates: lv.proof?.exactOptimal?.optimalGates ?? null
  };
}

/* 内容指纹与顺序无关：仅重排不算关卡池变更 */
export function poolManifest(campaign) {
  if (!Array.isArray(campaign) || campaign.length === 0) throw new Error('关卡池为空');
  const entries = campaign.map((lv, index) => {
    const content = contentOf(lv);
    return { id: lv.id, index, hash: content.hash, contentHash: hash128(stableStringify(content)), content };
  });
  const poolHash = hash128(stableStringify(entries.map(e => e.contentHash).sort()));
  return { version: MAINTENANCE_VERSION, count: entries.length, poolHash, entries };
}

export function diffPool(baseline, current) {
  const a = poolManifest(baseline), b = poolManifest(current);
  const mapA = new Map(a.entries.map(e => [e.id, e]));
  const mapB = new Map(b.entries.map(e => [e.id, e]));
  const added = b.entries.filter(e => !mapA.has(e.id)).map(e => e.id);
  const removed = a.entries.filter(e => !mapB.has(e.id)).map(e => e.id);
  const changed = [];
  for (const [id, ea] of mapA) {
    const eb = mapB.get(id);
    if (!eb || ea.contentHash === eb.contentHash) continue;
    const fields = Object.keys(ea.content).filter(k => stableStringify(ea.content[k]) !== stableStringify(eb.content[k]));
    changed.push({ id, fields });
  }
  const reordered = added.length === 0 && removed.length === 0 && changed.length === 0 &&
    a.entries.some((e, i) => b.entries[i].id !== e.id);
  return {
    version: MAINTENANCE_VERSION,
    poolHashBefore: a.poolHash, poolHashAfter: b.poolHash,
    contentChanged: added.length > 0 || removed.length > 0 || changed.length > 0,
    reordered, added, removed, changed
  };
}

export function assertNoSilentPoolChange(baseline, current, { allowChanges = false } = {}) {
  const diff = diffPool(baseline, current);
  if (diff.contentChanged && !allowChanges)
    throw new Error('关卡池内容发生未授权变更（需显式 allowChanges 并附下界证书）');
  return diff;
}

/* 批量按 M0 同一 LoomVM + judgeSolution 重放档案；单条失败即整体不通过并给出定位 */
export function verifyReplayArchive(entries, campaign) {
  if (!Array.isArray(entries)) throw new Error('回放档案格式非法');
  const byId = new Map(campaign.map(l => [l.id, l]));
  const failures = [];
  let passed = 0;
  entries.forEach((rec, index) => {
    const level = byId.get(rec.levelId);
    if (!level) {
      failures.push({ index, levelId: rec.levelId, reason: 'FAIL_LEVEL', detail: '关卡不在权威池中' });
      return;
    }
    if (rec.levelHash && rec.levelHash !== levelHash(level)) {
      failures.push({ index, levelId: rec.levelId, reason: 'FAIL_LEVEL_HASH', detail: '关卡哈希与权威池不一致' });
      return;
    }
    const r = verifyReplay(level, rec.instrs, rec.claimed || null);
    if (!r.ok) failures.push({ index, levelId: rec.levelId, reason: r.reason, detail: r.detail });
    else passed++;
  });
  return { version: MAINTENANCE_VERSION, ok: failures.length === 0, total: entries.length, passed, failures };
}

/* 批量复核 M2 分享码档案：解码校验位 / 规则版本 / 下界证书 + 参考解可解 */
export function verifyShareArchive(codes, campaign = null) {
  if (!Array.isArray(codes)) throw new Error('分享码档案格式非法');
  const known = new Set(campaign ? campaign.map(l => levelHash(l)) : []);
  const failures = [];
  let passed = 0;
  codes.forEach((item, index) => {
    const code = typeof item === 'string' ? item : item?.code;
    const expectedHash = typeof item === 'object' ? item?.expectedHash : null;
    try {
      const level = decodeLevelShare(code);
      validateLevel(level);
      const h = levelHash(level);
      if (expectedHash && expectedHash !== h) throw new Error('分享码还原关卡哈希不匹配');
      if (known.size && known.has(h)) throw new Error('分享码重复了战役池关卡');
      const ref = verifyReplay(level, level.proof.reference.instrs);
      if (!ref.ok) throw new Error('参考解重放失败：' + ref.reason);
      passed++;
    } catch (e) {
      failures.push({ index, reason: 'FAIL_SHARE', detail: String(e && e.message || e) });
    }
  });
  return { version: MAINTENANCE_VERSION, ok: failures.length === 0, total: codes.length, passed, failures };
}

export function monthlyMaintenanceChecklist() {
  return [...baseChecklist(),
    '关卡池内容指纹 poolHash 与上月基线逐关比对，无未授权变更',
    '回放档案与分享码档案全量按 M0 内核复核',
    'sync-loom0-dev.sh 远端领先保护生效（FAIL_REMOTE_AHEAD 不触发）'
  ];
}

/* 三态发布门禁：边界越界 FAIL_BOUNDARY / 门禁或池变更未授权 FAIL_GATE / 全绿 OK_PUSHED */
export function releaseReadiness({ gates = {}, changedFiles = [], poolDiff = null, archiveOk = true } = {}) {
  const boundary = checkBoundary(changedFiles);
  if (!boundary.ok) return { status: 'FAIL_BOUNDARY', reasons: boundary.reasons };
  const failedGates = Object.entries(gates).filter(([, v]) => v !== true).map(([k]) => k);
  const reasons = [...failedGates];
  if (poolDiff && poolDiff.contentChanged) reasons.push('POOL_CONTENT_CHANGED');
  if (!archiveOk) reasons.push('ARCHIVE_VERIFY_FAILED');
  return reasons.length ? { status: 'FAIL_GATE', reasons } : { status: 'OK_PUSHED', reasons: [] };
}
