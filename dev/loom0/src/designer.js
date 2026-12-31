/* LOOM-0 · 约束关卡生成器（Designer Agent 内核）
 *
 * 纪律：
 *   1. 任何关卡必须经过「精确最短解证明 + 解析下界证书 + M0 VM 回放校验」三道门才产出；
 *   2. 未通过者一律丢弃，不进入关卡池；
 *   3. 全流程由分流 PRNG 驱动，给定 seed + 规格必然复现同一批关卡。
 */

import { StreamPRNG } from './prng.js';
import { StabilizerTableau } from './tableau.js';
import { LoomVM, replay } from './vm.js';
import { lowerBound, verifyLowerBound } from './invariant.js';
import { exactBFS, gateMetrics, allGates } from './solver.js';
import { LEVEL_SCHEMA_VERSION, levelHash, validateLevel, judgeSolution } from './level.js';

export const TIERS = [
  { id: 1, name: '教学 · 分束', n: 2, gateSet: ['H', 'CNOT'], minOpt: 1, maxOpt: 3, minRankX: 1, minE: 0, hCount: [1, 1], mix: 4, slackG: 3, slackC: 4, slackD: 2 },
  { id: 2, name: '教学 · 干涉', n: 3, gateSet: ['H', 'S', 'CNOT'], minOpt: 3, maxOpt: 4, minRankX: 1, minE: 1, hCount: [1, 2], mix: 6, slackG: 3, slackC: 4, slackD: 2 },
  { id: 3, name: '进阶 · 同步', n: 3, gateSet: ['H', 'S', 'SDG', 'CNOT'], minOpt: 4, maxOpt: 5, minRankX: 1, minE: 1, hCount: [1, 2], mix: 9, slackG: 3, slackC: 4, slackD: 2 },
  { id: 4, name: '进阶 · 相干', n: 4, gateSet: ['H', 'S', 'SDG', 'CNOT'], minOpt: 4, maxOpt: 6, minRankX: 1, minE: 1, hCount: [1, 3], mix: 10, slackG: 3, slackC: 3, slackD: 2 },
  { id: 5, name: '硬核 · 织网', n: 4, gateSet: ['H', 'S', 'SDG', 'CNOT'], minOpt: 6, maxOpt: 8, minRankX: 2, minE: 2, hCount: [2, 3], mix: 14, slackG: 2, slackC: 2, slackD: 1 },
  { id: 6, name: '大师 · 极简相干', n: 4, gateSet: ['H', 'S', 'SDG', 'CNOT'], minOpt: 7, maxOpt: 9, minRankX: 2, minE: 2, hCount: [2, 3], mix: 18, slackG: 2, slackC: 1, slackD: 1 }
];

const WORK_ORDER = {
  /* 每章 5 关、5 个互不重名的工作单（避免同章重名） */
  1: ['初光入纬', '双丝分束', '叠影初生', '并蒂双缝', '分岔成林'],
  2: ['对称回廊', '相位校准', '三丝合流', '镜像干涉', '涟漪相消'],
  3: ['纠缠同步', '双端回响', '相位锁', '跨距耦合', '三拍共振'],
  4: ['相干边界', '零冗余制备', '四丝经纬', '紧凑窗口', '四面回声'],
  5: ['窗口对齐', '深度纠缠', '多产物配平', '张量织网', '稳定子编织'],
  6: ['极限相干', '最短周期', '五丝共振', '边界压缩', '大师工单']
};

function pickName(tier, idx, rnd) {
  const pool = WORK_ORDER[tier.id] || ['未知工单'];
  /* 保持每关恰好消耗一次 nextInt（与旧版随机流一致，不改变关卡目标态）；
   * 再按章内序号错位取池，使同章 5 关拿到互不重名的 5 个工作单。 */
  rnd.nextInt(pool.length);
  const slot = pool.length >= 5 ? (idx - 1) % pool.length : 0;
  return `L${String(idx).padStart(2, '0')} · ${pool[slot]}`;
}

function sampleTarget(spec, rnd) {
  const n = spec.n;
  const tab = new StabilizerTableau(n);
  // 先用 H 打破计算基稳定子群（S / CNOT 对 |0...0> 均为空操作）
  const hs = spec.hCount[0] + rnd.nextInt(spec.hCount[1] - spec.hCount[0] + 1);
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = rnd.nextInt(i + 1); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < hs; i++) tab.apply({ g: 'H', q: perm[i] });

  const gates = allGates(n, spec.gateSet);
  for (let step = 0; step < spec.mix; step++) {
    const before = tab.canonicalKey();
    const g = gates[rnd.nextInt(gates.length)];
    tab.apply(g);
    if (tab.canonicalKey() !== before) continue;
    // 空操作不累积，重抽一步
    step--;
  }
  return tab;
}

export function generateLevel(spec, id, masterSeed = 20261230) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const seed = BigInt(masterSeed) + BigInt(id) * 1000003n + BigInt(attempt) * 7919n;
    const rnd = new StreamPRNG(seed, `designer:${id}:${attempt}`);
    const tab = sampleTarget(spec, rnd);
    const targetKey = tab.canonicalKey();
    const cert = lowerBound(tab, spec.n);
    if (cert.rankX < spec.minRankX || cert.maxEntanglement < spec.minE) continue;

    // 只搜索到 spec.maxOpt 层：合格目标必在此深度内命中，超界候选立即淘汰，避免指数级无效扩展
    const bfs = exactBFS({ n: spec.n, targetKey, gateSet: spec.gateSet, maxStates: 150000, maxDepth: spec.maxOpt });
    if (!bfs.provenOptimal) continue;
    if (bfs.optimalGates < spec.minOpt || bfs.optimalGates > spec.maxOpt) continue;

    const ref = bfs.solution;
    const metrics = gateMetrics(ref, spec.n);
    const certCheck = verifyLowerBound(cert, { ...metrics, n: spec.n });
    if (!certCheck.ok) continue;

    // M0 VM 回放校验（与成绩校验同源）
    const vm = new LoomVM({ seed, n: spec.n });
    vm.run(ref);
    if (vm.tableau.canonicalKey() !== targetKey) continue;
    const record = vm.exportRecord(ref);
    if (!replay(record).ok) continue;

    const budget = {
      maxGates: bfs.optimalGates + spec.slackG,
      coherence: metrics.coherence + spec.slackC,
      maxDepth: metrics.depth + spec.slackD
    };
    const level = {
      schemaVersion: LEVEL_SCHEMA_VERSION,
      id,
      name: pickName(spec, id, rnd),
      tier: spec.id,
      tierName: spec.name,
      seed: seed.toString(),
      n: spec.n,
      gateSet: [...spec.gateSet],
      targetKey,
      targetGenerators: tab.S.map(s => ({ x: s.x.toString(16), z: s.z.toString(16), e: s.e })),
      budget,
      proof: {
        type: 'proven-lower-bound',
        analytic: cert,
        exactOptimal: { proven: true, optimalGates: bfs.optimalGates, exploredStates: bfs.explored },
        reference: { instrs: ref, metrics, vmFingerprint: record.expected, replayVerified: true }
      },
      difficulty: Math.round(
        bfs.optimalGates * 12 + cert.rankX * 8 + cert.maxEntanglement * 10 + spec.n * 3 +
        (bfs.optimalGates - cert.minGates) * 5
      )
    };
    level.hash = levelHash(level);
    const v = validateLevel(level);
    if (!v.ok) continue;
    const judged = judgeSolution(level, ref, o => new LoomVM(o));
    if (!judged.ok) continue;
    return level;
  }
  throw new Error(`关卡 ${id} (tier ${spec.id}) 生成失败：400 次尝试均无法通过证明门`);
}

/* 批生成 30 关：每 5 关一个难度层，从教学到大师递进 */
export function generateCampaign({ count = 30, masterSeed = 20261230 } = {}) {
  const levels = [];
  for (let i = 1; i <= count; i++) {
    const spec = TIERS[Math.min(TIERS.length - 1, Math.floor((i - 1) / 5))];
    levels.push(generateLevel(spec, i, masterSeed));
  }
  return levels;
}
