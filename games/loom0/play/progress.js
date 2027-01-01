/* LOOM-0 可玩客户端 · 本地进度（localStorage，不可用时降级为内存） */
const KEY = 'loom0-play-progress-v1';
const MEM = new Map();

function rawGet(k) {
  try { return localStorage.getItem(k); } catch { return MEM.has(k) ? MEM.get(k) : null; }
}
function rawSet(k, v) {
  try { localStorage.setItem(k, v); } catch { MEM.set(k, v); }
}

export function defaultProgress() {
  return {
    version: 1, playerId: '', sound: true, unlockAll: false, theme: 'deep', lastLevelId: 1,
    levels: {}, daily: {}, achievements: {},
    arena: { best: 0, games: 0, bestCombo: 0 },
    stats: { shareCodes: 0, boardSubmits: 0, parClears: 0, arenaGames: 0, pkGames: 0, pkWins: 0 }
  };
}

export function loadProgress() {
  try {
    const d = JSON.parse(rawGet(KEY) || 'null');
    if (!d || typeof d !== 'object') return defaultProgress();
    const base = defaultProgress();
    return {
      ...base, ...d,
      levels: { ...(d.levels || {}) },
      daily: { ...(d.daily || {}) },
      achievements: { ...(d.achievements || {}) },
      arena: { ...base.arena, ...(d.arena || {}) },
      stats: { ...base.stats, ...(d.stats || {}) }
    };
  } catch {
    return defaultProgress();
  }
}

export function saveProgress(p) {
  p.updatedAt = new Date().toISOString();
  rawSet(KEY, JSON.stringify(p));
}

export function ensurePlayerId(p) {
  if (!p.playerId || typeof p.playerId !== 'string') {
    const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
    p.playerId = '织者-' + rnd;
    saveProgress(p);
  }
  return p.playerId;
}

export function isUnlocked(p, id) {
  return p.unlockAll || id === 1 || !!(p.levels[id - 1] && p.levels[id - 1].cleared);
}

export function totalStars(p) {
  return Object.values(p.levels).reduce((a, r) => a + (r.stars || 0), 0);
}

export function clearedCount(p) {
  return Object.values(p.levels).filter(r => r && r.cleared).length;
}

export function recordClear(p, levelId, stats) {
  const prev = p.levels[levelId] || { cleared: false, stars: 0 };
  const prevGates = prev.bestGates ?? Infinity;
  const improved = !prev.cleared || stats.gates < prevGates ||
    (stats.gates === prevGates && stats.coherence < (prev.bestCoherence ?? Infinity));
  const stars = Math.max(prev.stars || 0, stats.stars);
  const assisted = stats.stars > (prev.stars || 0) ? !!stats.assisted : (prev.cleared ? !!prev.assisted : !!stats.assisted);
  p.levels[levelId] = {
    cleared: true,
    stars,
    bestGates: Math.min(prevGates, stats.gates),
    bestCoherence: Math.min(prev.bestCoherence ?? Infinity, stats.coherence),
    bestDepth: Math.min(prev.bestDepth ?? Infinity, stats.depth),
    assisted,
    clearedAt: prev.clearedAt || new Date().toISOString()
  };
  p.lastLevelId = Math.max(p.lastLevelId || 1, levelId);
  saveProgress(p);
  return { record: p.levels[levelId], improved };
}
