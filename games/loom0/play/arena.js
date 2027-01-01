/* LOOM-0 可玩客户端 · 竞技场（限时竞速 Puzzle Rush + 好友对决码 PK）
 * 纯本机、零服务器；只消费已解锁关卡，不改动内核、不伪造任何校验。
 * 对决码是「约定挑战」而非证明：胜负由对方本机重放同一关卡得出，不需要内核签名。
 */

export const RUSH_SECONDS = 120;      /* 一局竞速基础时长 */
export const RUSH_BONUS_S = 6;        /* 每织成一关加时 */
export const RUSH_SKIP_S = 15;        /* 跳过一关扣时 */
export const RUSH_MAX_S = 180;        /* 加时上限 */
export const RUSH_SCORE_GOAL = 500;   /* 成就「竞速新星」门槛 */

const COMBO_MULT = [1, 1.5, 2, 2.5, 3]; /* 连击倍数：连对 0..4+ 次 */

/* 竞速关卡池：只取本机已解锁的主线关卡 */
export function rushPool(progress, campaign, isUnlockedFn) {
  return campaign.filter((l) => isUnlockedFn(progress, l.id));
}

/* 连击计分：星数给基础分，连击给倍数 */
export function rushPoints({ stars, streak }) {
  const base = stars >= 3 ? 100 : stars === 2 ? 60 : 35;
  const mult = COMBO_MULT[Math.min(Math.max(streak, 0), COMBO_MULT.length - 1)];
  return { points: Math.round(base * mult), mult, base };
}

/* 随机挑下一关，尽量避开刚玩过的 */
export function pickRushLevel(pool, excludeId) {
  if (!pool.length) return null;
  const rest = pool.filter((l) => l.id !== excludeId);
  const from = rest.length ? rest : pool;
  return from[Math.floor(Math.random() * from.length)];
}

/* ── 对决码 ──
 * 格式：LOOM-PK1.<base64url(JSON)>；JSON 字段 v/lv/by/g/s/ms。
 * 中文昵称经 encodeURIComponent 后再 base64，微信/QQ 粘贴安全（点分隔）。
 */
const PK_PREFIX = 'LOOM-PK1.';
const PK_RE = /^LOOM-PK1\.([A-Za-z0-9_-]+)$/;

function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  let t = s.replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  const bin = atob(t);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function pkEncode({ levelId, name, gates, stars, ms }) {
  const payload = {
    v: 1,
    lv: Math.max(1, Math.min(99, Number(levelId) || 1)),
    by: String(name || '织者').slice(0, 24),
    g: Math.max(1, Math.min(64, Number(gates) || 1)),
    s: Math.max(1, Math.min(3, Number(stars) || 1)),
    ms: Math.max(0, Math.min(3600000, Math.round(Number(ms) || 0)))
  };
  return PK_PREFIX + b64urlEncode(JSON.stringify(payload));
}

export function pkDecode(code) {
  const c = String(code || '').trim().replace(/\s+/g, '');
  const m = PK_RE.exec(c);
  if (!m) return { ok: false, error: '不是 LOOM-0 对决码（应以 LOOM-PK1. 开头）。' };
  let d;
  try { d = JSON.parse(b64urlDecode(m[1])); } catch { return { ok: false, error: '对决码已损坏，请让对方重新生成。' }; }
  if (!d || d.v !== 1 || !Number.isInteger(d.lv) || d.lv < 1) return { ok: false, error: '对决码内容无效。' };
  return {
    ok: true,
    opp: {
      levelId: d.lv,
      name: String(d.by || '对手').slice(0, 24),
      gates: Number(d.g) || 1,
      stars: Math.min(3, Math.max(1, Number(d.s) || 1)),
      ms: Math.max(0, Number(d.ms) || 0)
    }
  };
}

/* 胜负：门数少者胜；平门数比用时；再平判和 */
export function pkCompare(mine, opp) {
  if (!mine) return 'lose';
  if (mine.gates !== opp.gates) return mine.gates < opp.gates ? 'win' : 'lose';
  if (mine.ms !== opp.ms) return mine.ms < opp.ms ? 'win' : 'lose';
  return 'draw';
}
