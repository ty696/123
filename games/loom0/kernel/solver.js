/* LOOM-0 · 求解器：精确最短解证明 与 启发式搜索严格分离
 *
 * 纪律：
 *   - exactBFS 按层展开 canonicalKey 等价类，首次命中目标即为全局最短门数（可证明下界=上界）。
 *   - beamSolve 仅返回上界（heuristicBest），永不冒充下界。
 *   - 所有搜索仅使用 M0 稳定子台架，与回放校验同源。
 */

import { StabilizerTableau } from './tableau.js';
import { lowerBound } from './invariant.js';
import { CONJ } from './pauli.js';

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

/* ≤30 qubit 的纯 Number 行共轭与行最简形：与 StabilizerTableau 逐比特逐符号等价，
 * 供搜索热路径复用，消除 BigInt 与字符串反复解析。
 */
function fastGateRows(rows, instr, n) {
  const out = new Array(n);
  if (instr.g === 'CNOT') {
    const tab = CONJ.CNOT;
    const mc = 1 << instr.c, mt = 1 << instr.t;
    const clear = ~(mc | mt);
    for (let i = 0; i < n; i++) {
      const s = rows[i], x = s.x, z = s.z;
      const idx = ((x >>> instr.c) & 1) << 3 | ((z >>> instr.c) & 1) << 2 |
                  ((x >>> instr.t) & 1) << 1 | ((z >>> instr.t) & 1);
      const r = tab[idx];
      out[i] = {
        x: (x & clear) | (r.xc ? mc : 0) | (r.xt ? mt : 0),
        z: (z & clear) | (r.zc ? mc : 0) | (r.zt ? mt : 0),
        e: (s.e + r.e) & 3
      };
    }
    return out;
  }
  const tab = CONJ[instr.g];
  const q = instr.q, mq = 1 << q, clear = ~mq;
  for (let i = 0; i < n; i++) {
    const s = rows[i], x = s.x, z = s.z;
    const idx = ((x >>> q) & 1) << 1 | ((z >>> q) & 1);
    const r = tab[idx];
    out[i] = {
      x: (x & clear) | (r.a ? mq : 0),
      z: (z & clear) | (r.b ? mq : 0),
      e: (s.e + r.e) & 3
    };
  }
  return out;
}

function fastRREF(rows, n) {
  let r = 0;
  for (let col = 0; col < 2 * n; col++) {
    const shift = col < n ? col : col - n;
    let p = -1;
    for (let i = r; i < n; i++)
      if (((col < n ? rows[i].x : rows[i].z) >>> shift) & 1) { p = i; break; }
    if (p < 0) continue;
    [rows[r], rows[p]] = [rows[p], rows[r]];
    const br = rows[r], px = br.x, pz = br.z;
    for (let i = 0; i < n; i++) {
      if (i === r) continue;
      const bi = rows[i];
      if (!(((col < n ? bi.x : bi.z) >>> shift) & 1)) continue;
      let e = (bi.e + br.e) & 3;
      let a = bi.x, b = bi.z, c = px, d = pz;
      while (a || b || c || d) {
        const A = a & 1, B = b & 1, C = c & 1, D = d & 1;
        e = (e + A * B + C * D - ((A ^ C) * (B ^ D)) + 2 * B * C) & 3;
        a >>>= 1; b >>>= 1; c >>>= 1; d >>>= 1;
      }
      bi.x ^= px; bi.z ^= pz; bi.e = e;
    }
    r++;
  }
  const keyRows = rows.slice(0, r);
  return {
    key: keyRows.map(s => `${s.x.toString(16)},${s.z.toString(16)},${s.e}`).join(';'),
    rows: keyRows
  };
}

function fastStep(n, rows, instr) {
  return fastRREF(fastGateRows(rows, instr, n), n);
}

function tableauStep(n, rows, instr) {
  const base = rows === null ? new StabilizerTableau(n)
    : StabilizerTableau.fromCanonicalRows(rows, n);
  const t = base.clone();
  t.apply(instr);
  return t.canonicalRREF();
}

/* 精确 BFS：在稳定子态的规范等价类图上求最短门序列 */
export function exactBFS({ n, targetKey, gateSet = DEFAULT_GATE_SET, maxStates = 120000, maxDepth = 14 }) {
  const gates = allGates(n, gateSet);
  const fast = n <= 30;
  const step = fast ? (rows, instr) => fastStep(n, rows, instr)
                    : (rows, instr) => tableauStep(n, rows, instr);
  const start = fast
    ? fastRREF(Array.from({ length: n }, (_, i) => ({ x: 0, z: 1 << i, e: 0 })), n)
    : new StabilizerTableau(n).canonicalRREF();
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
    for (const instr of gates) {
      const { key, rows } = step(cur.rows, instr);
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
