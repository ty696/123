/* LOOM-0 M3 · 平衡性机器人
 * 四档玩家模拟：乱按 / 新手提示级（窄束搜索）/ 熟练（宽束搜索）/ 最优解。
 * 机器人只读关卡、只走公开规则（judgeSolution 校验），不修改关卡、不写成绩。
 */

import { StabilizerTableau } from './tableau.js';
import { beamSolve, allGates, gateMetrics } from './solver.js';
import { judgeSolution } from './level.js';
import { LoomVM } from './vm.js';
import { StreamPRNG } from './prng.js';

export const BOT_PROFILES = {
  random: { label: '乱按新手', note: '在预算内均匀随机落门' },
  novice: { label: '照提示新手', note: '窄束启发式（beamWidth=4）' },
  skilled: { label: '熟练玩家', note: '宽束启发式（beamWidth=32）' },
  expert: { label: '最优玩家', note: '参考最短解（已证最优）' }
};

const vmFactory = (o) => new LoomVM(o);

/* 随机乱按：在门数预算内随机落门，命中目标且预算合法才算通关 */
export function randomPlay(level, { attempts = 16, seed = 20261230 } = {}) {
  const gates = allGates(level.n, level.gateSet);
  let wins = 0;
  for (let a = 0; a < attempts; a++) {
    const rng = new StreamPRNG(BigInt(seed) + BigInt(level.id) * 7919n + BigInt(a), `bot:random:${level.id}`);
    const tab = new StabilizerTableau(level.n);
    const instrs = [];
    let win = false;
    for (let s = 0; s < level.budget.maxGates; s++) {
      const instr = gates[rng.nextInt(gates.length)];
      tab.apply(instr);
      instrs.push(instr);
      if (tab.canonicalKey() === level.targetKey) {
        if (judgeSolution(level, instrs, vmFactory).ok) { win = true; break; }
      }
    }
    if (win) wins++;
  }
  return { win: wins > 0, wins, attempts, winRate: +(wins / attempts).toFixed(4) };
}

/* 束搜索玩家：只在预算内搜索，解出后必须通过 judgeSolution 才算通关 */
export function beamPlay(level, beamWidth, lbCache = new Map()) {
  const res = beamSolve({
    n: level.n, targetKey: level.targetKey, gateSet: level.gateSet,
    beamWidth, maxGates: level.budget.maxGates, lbCache
  });
  if (!res.solution) return { win: false, explored: res.explored, gates: null, reason: res.reason || 'noSolution' };
  const judged = judgeSolution(level, res.solution, vmFactory);
  return {
    win: judged.ok, explored: res.explored, gates: res.solution.length,
    metrics: judged.metrics || null, reason: judged.ok ? 'solved' : judged.reason
  };
}

/* 最优玩家：直接走已证参考解（用于确定性基线） */
export function optimalPlay(level) {
  const ref = level.proof.reference.instrs;
  const judged = judgeSolution(level, ref, vmFactory);
  return {
    win: judged.ok, gates: ref.length,
    metrics: gateMetrics(ref, level.n),
    optimalGates: level.proof.exactOptimal.optimalGates
  };
}

export function evaluateLevel(level, { attempts = 16, skilledBeam = 32 } = {}) {
  const lbCache = new Map();
  const random = randomPlay(level, { attempts });
  const novice = beamPlay(level, 4, lbCache);
  const skilled = beamPlay(level, skilledBeam, lbCache);
  const expert = optimalPlay(level);
  return {
    id: level.id, tier: level.tier, name: level.name,
    n: level.n,
    opt: level.proof.exactOptimal.optimalGates,
    budgetGates: level.budget.maxGates,
    headroom: level.budget.maxGates - level.proof.exactOptimal.optimalGates,
    difficulty: level.difficulty,
    random, novice, skilled, expert
  };
}

const avg = (xs) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : 0);

export function buildBalanceReport(campaign, { attempts = 16, skilledBeam = 32 } = {}) {
  const levels = campaign.map(lv => evaluateLevel(lv, { attempts, skilledBeam }));
  const tierIds = [...new Set(levels.map(l => l.tier))].sort((a, b) => a - b);
  const tiers = tierIds.map(t => {
    const ls = levels.filter(l => l.tier === t);
    return {
      tier: t,
      count: ls.length,
      avgDifficulty: avg(ls.map(l => l.difficulty)),
      avgOpt: avg(ls.map(l => l.opt)),
      avgHeadroom: avg(ls.map(l => l.headroom)),
      randomWinRate: avg(ls.map(l => (l.random.win ? 1 : 0))),
      noviceWinRate: avg(ls.map(l => (l.novice.win ? 1 : 0))),
      skilledWinRate: avg(ls.map(l => (l.skilled.win ? 1 : 0))),
      expertWinRate: avg(ls.map(l => (l.expert.win ? 1 : 0))),
      avgNoviceExplored: avg(ls.map(l => l.novice.explored)),
      avgSkilledExplored: avg(ls.map(l => l.skilled.explored))
    };
  });

  const monotonicDifficulty = tiers.every((t, i) => i === 0 || t.avgDifficulty > tiers[i - 1].avgDifficulty);
  const monotonicOpt = tiers.every((t, i) => i === 0 || t.avgOpt > tiers[i - 1].avgOpt);
  const expertAllPass = levels.every(l => l.expert.win);
  const skilledDominatesNovice = levels.every(l => !l.novice.win || l.skilled.win);
  const firstTier = tiers[0], lastTier = tiers[tiers.length - 1];
  const onboarding = firstTier.noviceWinRate >= 0.8;
  const endgameDemanding = lastTier.noviceWinRate <= 0.4;
  const curve = {
    monotonicDifficulty, monotonicOpt, expertAllPass, skilledDominatesNovice,
    onboarding, endgameDemanding
  };

  // 同层离群检查：难度偏离层均值超过 0.8 倍层标准差且绝对偏差 > 25
  const outliers = [];
  for (const t of tiers) {
    const ls = levels.filter(l => l.tier === t.tier);
    const mean = ls.reduce((a, l) => a + l.difficulty, 0) / ls.length;
    const std = Math.sqrt(ls.reduce((a, l) => a + (l.difficulty - mean) ** 2, 0) / ls.length);
    for (const l of ls) {
      if (Math.abs(l.difficulty - mean) > 25 && Math.abs(l.difficulty - mean) > 0.8 * std) {
        outliers.push({ id: l.id, tier: l.tier, difficulty: l.difficulty, tierMean: +mean.toFixed(1) });
      }
    }
  }

  return { levels, tiers, curve, outliers, generatedBy: 'loom0-m3-balance-bot', attempts, skilledBeam };
}

export function renderBalanceMarkdown(report) {
  const L = [];
  L.push('# LOOM-0 M3 · 难度曲线与平衡性报告');
  L.push('');
  L.push(`- 机器人配置：随机尝试 ${report.attempts} 次 / 关；新手束宽 4；熟练束宽 ${report.skilledBeam}；最优走已证参考解`);
  L.push(`- 曲线校验：${Object.entries(report.curve).map(([k, v]) => `${k}=${v ? '✓' : '✗'}`).join('  ')}`);
  L.push(`- 同层离群关：${report.outliers.length ? report.outliers.map(o => `L${o.id}(diff=${o.difficulty}, 层均=${o.tierMean})`).join('、') : '无'}`);
  L.push('');
  L.push('## 分层汇总');
  L.push('');
  L.push('| 层 | 关数 | 均难度 | 均最优门数 | 预算余量 | 乱按通关 | 新手指引通关 | 熟练通关 | 最优通关 | 新手平均探索 | 熟练平均探索 |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const t of report.tiers) {
    L.push(`| T${t.tier} | ${t.count} | ${t.avgDifficulty} | ${t.avgOpt} | ${t.avgHeadroom} | ${t.randomWinRate} | ${t.noviceWinRate} | ${t.skilledWinRate} | ${t.expertWinRate} | ${Math.round(t.avgNoviceExplored)} | ${Math.round(t.avgSkilledExplored)} |`);
  }
  L.push('');
  L.push('## 逐关明细');
  L.push('');
  L.push('| 关卡 | 层 | n | 最优门数 | 门数预算 | 余量 | 难度 | 乱按 | 新手 | 熟练 | 最优 |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const l of report.levels) {
    L.push(`| ${l.id} | T${l.tier} | ${l.n} | ${l.opt} | ${l.budgetGates} | ${l.headroom} | ${l.difficulty} | ${l.random.win ? '✓' : '—'} | ${l.novice.win ? '✓' : '—'} | ${l.skilled.win ? '✓' : '—'} | ${l.expert.win ? '✓' : '—'} |`);
  }
  L.push('');
  L.push('## 解读');
  L.push('');
  L.push('- 「新手指引通关」按窄束搜索判断：只靠逐层试错与下界提示能否在预算内摸到目标，近似真实新手的探索能力。');
  L.push('- 「熟练通关」用 8 倍束宽；若新手失败而熟练成功，说明该关需要组合规划而非蛮力。');
  L.push('- 预算余量（maxGates − 最优门数）逐层收窄，意味着容错窗口随进度收紧，终盘必须做深度优化。');
  L.push('- 本报告只评估可证明的搜索难度，不替代真人手感与节奏试玩。');
  L.push('');
  return L.join('\n');
}
