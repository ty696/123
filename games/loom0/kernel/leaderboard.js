/* LOOM-0 M4 · 排行榜服务端校验（提交回放由服务端按同一内核重放，拒绝伪造成绩）
 * 纪律：客户端声称的门数/预算/分数一律不采信，只采信服务端重放结果；不依赖系统时钟。
 */
import { judgeSolution, levelHash } from './level.js';
import { hash128, RULE_VERSION } from './fingerprint.js';
import { LoomVM } from './vm.js';
import { stableStringify, dailyChallenge, verifyDailyChallenge } from './daily.js';

export const BOARD_VERSION = 1;
export const vmFactory = (o) => new LoomVM(o);

export function scoreOf(metrics) {
  return Math.max(0, 10000 - metrics.gates * 120 - metrics.depth * 30 - metrics.coherence * 10);
}

/* 服务端按 M0 稳定子内核重放玩家提交，并核对客户端声称值 */
export function verifyReplay(level, instrs, claimed = null) {
  if (!Array.isArray(instrs) || instrs.length === 0 || instrs.length > 256)
    return { ok: false, reason: 'FAIL_SOLUTION', detail: '指令序列为空或超长' };
  const j = judgeSolution(level, instrs, vmFactory);
  if (!j.ok) return { ok: false, reason: 'FAIL_SOLUTION', detail: j.reason };
  if (claimed) {
    if (claimed.fingerprint && claimed.fingerprint !== j.fingerprint)
      return { ok: false, reason: 'CLAIM_MISMATCH', detail: '指纹与服务端重放不一致' };
    for (const k of ['gates', 'coherence', 'depth']) {
      if (claimed[k] !== undefined && claimed[k] !== j.metrics[k])
        return { ok: false, reason: 'CLAIM_MISMATCH', detail: '指标 ' + k + ' 与重放不一致' };
    }
    if (claimed.score !== undefined && claimed.score !== scoreOf(j.metrics))
      return { ok: false, reason: 'CLAIM_MISMATCH', detail: '分数与重放不一致' };
  }
  return { ok: true, fingerprint: j.fingerprint, metrics: j.metrics, score: scoreOf(j.metrics) };
}

function compareRows(a, b) {
  return b.score - a.score || a.metrics.gates - b.metrics.gates || a.metrics.depth - b.metrics.depth ||
    a.fingerprint.localeCompare(b.fingerprint) || String(a.playerId).localeCompare(String(b.playerId)) ||
    a.seq - b.seq;
}

export class Leaderboard {
  constructor({ campaign = null, mode = 'campaign', store = [] } = {}) {
    this.campaign = campaign;
    this.mode = mode; // 'campaign' | 'daily'
    this.rows = store.map(r => structuredClone(r));
  }

  /* 提交校验链：每日挑战绑定 -> 关卡哈希绑定 -> 内核重放 -> 声称值核对 -> 落库 */
  submit({ playerId, date = null, levelId, level, instrs, claimed = null, challenge = null, seq = null }) {
    if (!playerId || typeof playerId !== 'string' || playerId.length > 40)
      return { ok: false, reason: 'FAIL_PLAYER' };
    let expectedLevel = level;
    if (this.mode === 'daily') {
      const dc = verifyDailyChallenge(challenge, this.campaign);
      if (!dc.ok) return dc;
      if (date !== challenge.date) return { ok: false, reason: 'FAIL_DAILY', detail: '日期与挑战不一致' };
      expectedLevel = dc.challenge.level;
    } else if (date) {
      // 指定日期的成绩同样受每日挑战绑定
      const dc = verifyDailyChallenge(challenge, this.campaign);
      if (!dc.ok) return dc;
      expectedLevel = dc.challenge.level;
    }
    if (levelId !== expectedLevel.id || levelHash(level) !== levelHash(expectedLevel))
      return { ok: false, reason: 'FAIL_LEVEL_HASH' };
    const campaignLevel = this.campaign && (this.campaign.levels || []).find(l => l.id === levelId);
    if (campaignLevel && levelHash(campaignLevel) !== levelHash(level))
      return { ok: false, reason: 'FAIL_LEVEL_HASH' };

    const v = verifyReplay(level, instrs, claimed);
    if (!v.ok) return v;
    const body = {
      version: BOARD_VERSION,
      ruleVersion: RULE_VERSION,
      seq: seq === null ? this.rows.length + 1 : seq,
      playerId,
      date,
      levelId,
      challengeChecksum: challenge ? challenge.checksum : null,
      levelHash: levelHash(level),
      fingerprint: v.fingerprint,
      metrics: v.metrics,
      score: v.score,
      instrs
    };
    const record = { ...body, digest: hash128(stableStringify(body)) };
    this.rows.push(structuredClone(record));
    return { ok: true, record };
  }

  top(n = 10, { date = null, levelId = null } = {}) {
    return this.rows
      .filter(r => (date === null || r.date === date) && (levelId === null || r.levelId === levelId))
      .slice().sort(compareRows).slice(0, n).map(r => structuredClone(r));
  }

  /* 全榜复核：逐条按 M0 内核重放，任何伪造或篡改均被检出 */
  verifyAll() {
    const bad = [];
    for (const r of this.rows) {
      const { digest, ...body } = r;
      if (hash128(stableStringify(body)) !== digest) { bad.push({ seq: r.seq, reason: 'FAIL_DIGEST' }); continue; }
      const level = this.campaign && (this.campaign.levels || []).find(l => l.id === r.levelId);
      if (!level) { bad.push({ seq: r.seq, reason: 'FAIL_LEVEL_HASH' }); continue; }
      if (levelHash(level) !== r.levelHash) { bad.push({ seq: r.seq, reason: 'FAIL_LEVEL_HASH' }); continue; }
      if (r.date && this.mode === 'daily') {
        const want = dailyChallenge(r.date, this.campaign);
        if (want.levelId !== r.levelId || want.checksum !== r.challengeChecksum) {
          bad.push({ seq: r.seq, reason: 'FAIL_DAILY' }); continue;
        }
      }
      const v = verifyReplay(level, r.instrs, { fingerprint: r.fingerprint, ...r.metrics, score: r.score });
      if (!v.ok) bad.push({ seq: r.seq, reason: v.reason });
    }
    return { ok: bad.length === 0, checked: this.rows.length, bad };
  }
}
