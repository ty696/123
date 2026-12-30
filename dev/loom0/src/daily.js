/* LOOM-0 M4 · 每日挑战（按 ISO 日期确定性选关与种子，离线可复算）
 * 纪律：不读取系统时钟；同一日期字符串 + 同一关卡池必然得到完全相同的挑战。
 */
import { fnv1a64, mixSeed, StreamPRNG } from './prng.js';
import { hash128, RULE_VERSION } from './fingerprint.js';
import { levelHash } from './level.js';

export const DAILY_VERSION = 1;

const MASK64 = 0xffffffffffffffffn;

export function dateSeed(dateStr) {
  const s = String(dateStr || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('每日挑战日期须为 YYYY-MM-DD');
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error('日期字段越界');
  // 纯算术闰年校验，避免依赖宿主 Date
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (d > days[m - 1]) throw new Error('非法日历日期: ' + s);
  return mixSeed(fnv1a64(s), 'loom0-daily');
}

/* 规范化 JSON（键排序），用于挑战指纹与集中式校验 */
export function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

export function dailyChallenge(dateStr, campaign) {
  const levels = campaign && Array.isArray(campaign.levels) ? campaign.levels : null;
  if (!levels || !levels.length) throw new Error('关卡池缺失或为空');
  const seed = dateSeed(dateStr);
  const pick = new StreamPRNG(seed, 'daily-level');
  const idx = pick.nextInt(levels.length);
  const level = levels[idx];
  const lh = levelHash(level);
  const dailySeed = (mixSeed(seed, 'daily-seed') & MASK64).toString(16).padStart(16, '0');
  const body = {
    version: DAILY_VERSION,
    ruleVersion: RULE_VERSION,
    date: String(dateStr),
    levelId: level.id,
    levelHash: lh,
    levelName: level.name,
    campaignCount: levels.length,
    masterSeed: String(campaign.masterSeed || ''),
    dailySeed,
    parGates: level.proof.reference.metrics.gates
  };
  const checksum = hash128(stableStringify(body));
  return {
    ...body,
    challengeId: 'daily-' + String(dateStr) + '-' + checksum.slice(0, 10),
    checksum,
    level
  };
}

/* 服务端复算挑战并校验提交方携带的挑战摘要 */
export function verifyDailyChallenge(challenge, campaign) {
  try {
    const want = dailyChallenge(challenge.date, campaign);
    if (challenge.checksum !== want.checksum ||
        challenge.levelId !== want.levelId ||
        challenge.levelHash !== want.levelHash ||
        challenge.dailySeed !== want.dailySeed) {
      return { ok: false, reason: 'FAIL_DAILY', expected: want.challengeId };
    }
    return { ok: true, challenge: want };
  } catch (e) {
    return { ok: false, reason: 'FAIL_DAILY', detail: String(e.message || e) };
  }
}
