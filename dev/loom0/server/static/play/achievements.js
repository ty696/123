/* LOOM-0 可玩客户端 · 成就系统（纯本机 localStorage，不依赖后端，不进内核）
 * 成就状态存 progress.achievements / progress.stats，由 app.js 在关键事件后调用 evaluate。
 */
export const ACHIEVEMENTS = [
  { id: 'first-weave', icon: '🧵', name: '初织成纹', desc: '通关第 1 关' },
  { id: 'three-star', icon: '⭐', name: '星轨初现', desc: '任意一关拿到 3 星' },
  { id: 'par-perfect', icon: '✂️', name: '极简织法', desc: '用与 par 相同的门数三星通关（不用参考解）' },
  { id: 'chapter-1', icon: '🎓', name: '学徒织者', desc: '通关第 1 章全部 5 关' },
  { id: 'halfway', icon: '⛩️', name: '半程织者', desc: '累计通关 15 关' },
  { id: 'chapter-5', icon: '🕸️', name: '织网大师', desc: '通关第 5 章全部 5 关' },
  { id: 'stars-40', icon: '✨', name: '璀璨之织', desc: '累计星数达到 40' },
  { id: 'stars-75', icon: '🌌', name: '星河满载', desc: '累计星数达到 75' },
  { id: 'grand-weave', icon: '👑', name: '织机之主', desc: '通关全部主线关卡' },
  { id: 'daily-1', icon: '🗓️', name: '日织一日', desc: '完成一次每日挑战' },
  { id: 'daily-7', icon: '📅', name: '七日之约', desc: '在 7 个不同日期完成每日挑战' },
  { id: 'workshop-1', icon: '🛠️', name: '造关者', desc: '在玩家工坊生成第一个分享码' },
  { id: 'board-1', icon: '🏆', name: '榜上有名', desc: '首次把成绩写入排行榜' },
  { id: 'rush-500', icon: '⚔️', name: '竞速新星', desc: '单局限时竞速拿到 500 分以上' },
  { id: 'pk-win', icon: '🥊', name: '对决首胜', desc: '在好友对决中赢下一个对手' }
];

function chapterCleared(p, tier) {
  for (let id = (tier - 1) * 5 + 1; id <= tier * 5; id++) {
    const r = p.levels && p.levels[id];
    if (!r || !r.cleared) return false;
  }
  return true;
}

export function evaluateAchievements(p, totalLevels = 30) {
  const unlocked = p.achievements = p.achievements || {};
  const stats = p.stats = p.stats || { shareCodes: 0, boardSubmits: 0, parClears: 0 };
  const levels = Object.values(p.levels || {}).filter((r) => r && r.cleared);
  const stars = levels.reduce((a, r) => a + (r.stars || 0), 0);
  const dailyDates = Object.keys(p.daily || {}).filter((d) => p.daily[d] && p.daily[d].cleared);
  const cond = {
    'first-weave': !!(p.levels && p.levels[1] && p.levels[1].cleared),
    'three-star': levels.some((r) => (r.stars || 0) >= 3),
    'par-perfect': (stats.parClears || 0) >= 1,
    'chapter-1': chapterCleared(p, 1),
    'halfway': levels.length >= 15,
    'chapter-5': chapterCleared(p, 5),
    'stars-40': stars >= 40,
    'stars-75': stars >= 75,
    'grand-weave': totalLevels > 0 && levels.length >= totalLevels,
    'daily-1': dailyDates.length >= 1,
    'daily-7': dailyDates.length >= 7,
    'workshop-1': (stats.shareCodes || 0) >= 1,
    'board-1': (stats.boardSubmits || 0) >= 1,
    'rush-500': !!(p.arena && p.arena.best >= 500),
    'pk-win': (stats.pkWins || 0) >= 1
  };
  const now = new Date().toISOString();
  const newly = [];
  for (const a of ACHIEVEMENTS) {
    if (!unlocked[a.id] && cond[a.id]) {
      unlocked[a.id] = now;
      newly.push(a);
    }
  }
  return newly;
}

/* 全量成就列表（含解锁状态），供成就面板渲染；只读，不落盘 */
export function achievementList(p, totalLevels = 30) {
  evaluateAchievements(p, totalLevels);
  const map = (p.achievements || {});
  return ACHIEVEMENTS.map((a) => ({
    ...a,
    unlocked: !!map[a.id],
    date: map[a.id] || ''
  }));
}
