/* LOOM-0 · 求解器：精确最短解证明 与 启发式搜索严格分离
 *
 * 纪律：
 *   - exactBFS 按层展开 canonicalKey 等价类，首次命中目标即为全局最短门数（可证明下界=上界）。
 *   - beamSolve 仅返回上界（heuristicBest），永不冒充下界。
 *   - 所有搜索仅使用 M0 稳定子台架，与回放校验同源。
 */

import { StabilizerTableau } from './tableau.js';
import { lowerBound } from './invariant.js';

export const DEFAULT_GATE_SET = ['H', 'S', 'SDG', 'CNOT'];
export const COST = { H: 1, S: 1, SDG: 1, CNOT: 2 };
export const COHERENCE = { H: 1, S: 1, SDG: 1, CNOT: 2 };

export function allGates(n, gateSet = DEFAULT_GATE_SET) {
  const out = [];
  for (const g of gateSet) {
    if (g === 'CNOT') {
      for (let c = 0; c < n; c++) for (let t = 0; t < n; t++) if (c !== t) out.push({ g, c, t });
    } else if (g === 'H' || g === 'S' || g === 'SDG') {
      for (let q = 0; q < n; q++) out.push({ g, q });
    } else throw new Error('未知门: ' + g);
  }
  return out;
}

export function instrKey(instr) {
  return instr.g === 'CNOT' ? `CNOT:${instr.c}:${instr.t}` : `${instr.g}:${instr.q}`;
}

export function applyInstrs(tab, instrs) {
  const t = tab.clone();
  for (const instr of instrs) t.apply(instr);
  return t;
}

/* 三目标指标：周期(层深度) / 门成本 / 相干预算；深度按贪心合法调度计算 */
export function gateMetrics(instrs, n) {
  let gates = instrs.length, h = 0, s = 0, cnot = 0, cost = 0, coherence = 0;
  const lastLayer = new Array(n).fill(-1);
  let depth = 0;
  for (const instr of instrs) {
    const touched = instr.g === 'CNOT' ? [instr.c, instr.t] : [instr.q];
    let layer = 0;
    for (const q of touched) layer = Math.max(layer, lastLayer[q] + 1);
    for (const q of touched) lastLayer[q] = layer;
    depth = Math.max(depth, layer + 1);
    if (instr.g === 'H') h++;
    else if (instr.g === 'S' || instr.g === 'SDG') s++;
    else if (instr.g === 'CNOT') cnot++;
    cost += COST[instr.g];
    coherence += COHERENCE[instr.g];
  }
  return { gates, h, s, cnot, cost, coherence, depth, n };
}

/* 精确 BFS：在稳定子态的规范等价类图上求最短门序列 */
export function exactBFS({ n, targetKey, gateSet = DEFAULT_GATE_SET, maxStates = 120000, maxDepth = 14 }) {
  const gates = allGates(n, gateSet);
  const init = new StabilizerTableau(n);
  const start = init.canonicalRREF();
  const startKey = start.key;
  const visited = new Map();
  const nodes = [{ key: startKey, rows: start.rows, parent: -1, instr: null, depth: 0, idx: 0 }];
  visited.set(startKey, 0);
  let head = 0;

  if (startKey === targetKey) {
    return { provenOptimal: true, optimalGates: 0, solution: [], explored: 1, exhausted: true };
  }

  while (head < nodes.length && nodes[head].depth < maxDepth) {
    const cur = nodes[head++];
    const nextDepth = cur.depth + 1;
    const base = StabilizerTableau.fromCanonicalRows(cur.rows, n);
    for (const instr of gates) {
      const t = base.clone();
      t.apply(instr);
      const { key, rows } = t.canonicalRREF();
      if (visited.has(key)) continue;
      const idx = nodes.length;
      visited.set(key, idx);
      nodes.push({ key, rows, parent: cur.idx, instr, depth: nextDepth, idx });
      if (key === targetKey) {
        const solution = [];
        let p = idx;
        while (p > 0) { solution.push(nodes[p].instr); p = nodes[p].parent; }
        solution.reverse();
        return { provenOptimal: true, optimalGates: nextDepth, solution, explored: nodes.length, exhausted: false };
      }
      if (nodes.length > maxStates) {
        return { provenOptimal: false, optimalGates: null, solution: null, explored: nodes.length, exhausted: false, reason: 'stateCap' };
      }
    }
  }
  return { provenOptimal: false, optimalGates: null, solution: null, explored: nodes.length, exhausted: head >= nodes.length, reason: 'depthCap' };
}

/* 启发式束搜索：以解析下界 h 作为 A* 优先度，仅给上界 */
export function beamSolve({ n, targetKey, gateSet = DEFAULT_GATE_SET, beamWidth = 400, maxGates = 16, lbCache = new Map() }) {
  const gates = allGates(n, gateSet);
  const init = new StabilizerTableau(n);
  const start = init.canonicalRREF();
  const startKey = start.key;
  const hOf = key => {
    if (!lbCache.has(key)) lbCache.set(key, lowerBound(key, n).minGates);
    return lbCache.get(key);
  };
  let beam = [{ key: startKey, rows: start.rows, parent: -1, instr: null, g: 0, f: hOf(startKey), idx: 0 }];
  const visited = new Map([[startKey, 0]]);
  const nodes = beam.slice();
  let explored = 0;

  if (startKey === targetKey) return { provenOptimal: false, solution: [], explored: 1, heuristicBest: 0 };

  for (let depth = 1; depth <= maxGates; depth++) {
    const candidates = [];
    for (const cur of beam) {
      const base = StabilizerTableau.fromCanonicalRows(cur.rows, n);
      for (const instr of gates) {
        const t = base.clone();
        t.apply(instr);
        const { key, rows } = t.canonicalRREF();
        explored++;
        if (key === targetKey) {
          const solution = [];
          const idx = nodes.length;
          nodes.push({ key, rows, parent: cur.idx, instr, idx });
          let p = idx;
          while (p > 0) { solution.push(nodes[p].instr); p = nodes[p].parent; }
          solution.reverse();
          return { provenOptimal: false, solution, explored, heuristicBest: depth, beamDepth: depth };
        }
        if (visited.has(key) && visited.get(key) <= depth) continue;
        visited.set(key, depth);
        const h = hOf(key);
        candidates.push({ key, rows, parent: cur.idx, instr, g: depth, f: depth + h });
      }
    }
    candidates.sort((a, b) => a.f - b.f || a.key.localeCompare(b.key));
    beam = candidates.slice(0, beamWidth);
    for (const c of beam) { c.idx = nodes.length; nodes.push(c); }
    if (!beam.length) break;
  }
  return { provenOptimal: false, solution: null, explored, heuristicBest: null, reason: 'noSolution' };
}

/* 统一求解入口：证明与启发式显式分离 */
export function solveTarget({ n, targetKey, gateSet = DEFAULT_GATE_SET, exactMaxStates = 120000, exactMaxDepth = 12, beamWidth = 400 }) {
  const exact = exactBFS({ n, targetKey, gateSet, maxStates: exactMaxStates, maxDepth: exactMaxDepth });
  if (exact.provenOptimal) {
    return {
      provenOptimal: true,
      provenLowerBound: exact.optimalGates,
      heuristicBest: exact.optimalGates,
      solution: exact.solution,
      explored: exact.explored,
      engine: 'exact-bfs'
    };
  }
  const heur = beamSolve({ n, targetKey, gateSet, beamWidth, maxGates: exactMaxDepth + 6 });
  return {
    provenOptimal: false,
    provenLowerBound: null,
    heuristicBest: heur.heuristicBest,
    solution: heur.solution,
    explored: exact.explored + heur.explored,
    engine: 'beam-astar',
    exactReason: exact.reason
  };
}
