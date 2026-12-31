/* LOOM-0 · 可证明下界证书（Proven Lower Bound Certificate）
 *
 * 严格区分「数学可证明的下界」与「启发式找到的上界」。
 * 适用前提：门集 ⊆ {H, S, SDG, CNOT}，且态制备阶段无非确定 Pauli 测量。
 *
 * 两条可证明不变量（均在 GF(2) 上精确计算，零浮点）：
 *
 * 1) X-秩不变量  r_X = dim π_X(S)
 *    初态 |0...0> 的稳定子群 S_0 = <Z_0..Z_{n-1}>，π_X(S_0) = {0}，r_X = 0。
 *    · H_k 仅在 k 位交换 x/z：π_X(H_k S) ⊆ π_X(S) + span{e_k}，故 r_X 每门至多 +1。
 *    · S_k / SDG_k 只改变相位与 z 分量，x 分量不变：r_X 不变。
 *    · CNOT_{c→t} 在 x 向量上诱导 GF(2)^n 的可逆线性变换 (x_t ← x_t ⊕ x_c)：r_X 不变。
 *    ⇒ H 门数 ≥ r_X(目标态)。
 *
 * 2) 二分纠缠熵不变量  E(A:B) = |A| - dim(S_A)
 *    · 初态为直积态，任意二分 E = 0。
 *    · 单比特门与同侧 CNOT 不改变纠缠熵；跨二分 CNOT 每门至多改变 1 ebit。
 *    ⇒ 跨 A|B 的 CNOT 数 ≥ E(A:B)，对所有二分取最大得 CNOT 总数 ≥ max_A E(A:B)。
 *
 * 两类门互不重叠（H 不增纠缠，CNOT 不改 r_X），故可严格相加：
 *    总门数 ≥ r_X + E_max，门成本(H/S=1, CNOT=2) ≥ r_X + 2·E_max。
 */

import { StabilizerTableau } from './tableau.js';

/* GF(2) 行秩：rows 为 BigInt 位向量，bit i 表示第 i 列 */
export function gf2Rank(rows, width) {
  const pivots = new Array(width).fill(null);
  let rank = 0;
  for (const row of rows) {
    let v = row;
    while (v) {
      const hi = highestBit(v);
      if (hi >= width) throw new Error('向量宽度越界');
      if (pivots[hi] === null) { pivots[hi] = v; rank++; break; }
      v ^= pivots[hi];
    }
  }
  return rank;
}

/* 纯位运算求最高置位索引，避免 BigInt→字符串转换 */
function highestBit(v) {
  let h = 0;
  while (v >= 0x100000000n) { v >>= 32n; h += 32; }
  let w = Number(v), k = 0;
  while (w) { w >>>= 1; k++; }
  return h + k - 1;
}

/* X 分量投影的 GF(2) 维数 */
export function xRank(tableau) {
  return gf2Rank(tableau.S.map(s => s.x), tableau.n);
}

/* 给定二分 A（bitmask），纯稳定子态的纠缠熵 E(A:B) */
export function entanglement(tableau, A) {
  const n = tableau.n;
  const full = (1 << n) - 1;
  const B = (~A) & full;
  let bMaskX = 0n, bMaskZ = 0n;
  for (let k = 0; k < n; k++) if ((B >> k) & 1) {
    bMaskX |= 1n << BigInt(k);
    bMaskZ |= 1n << BigInt(k + n);
  }
  const rows = tableau.S.map(s => ((s.x & bMaskX) | ((s.z & bMaskX) << BigInt(n))));
  const rankB = gf2Rank(rows, 2 * n);
  let popA = 0;
  for (let k = 0; k < n; k++) if ((A >> k) & 1) popA++;
  return popA + rankB - n;
}

/* 全二分最大纠缠熵（对称，故只需遍历含 bit0 的子集；n=1 时单独处理） */
export function maxEntanglement(tableau) {
  const n = tableau.n;
  let best = 0, arg = 0;
  for (let A = 1; A < (1 << n); A++) {
    const e = entanglement(tableau, A);
    if (e > best) { best = e; arg = A; }
  }
  return { ebits: best, cut: arg };
}

/* 生成可复算的下界证书 */
export function lowerBound(tableauOrKey, n, opts = {}) {
  const tab = tableauOrKey instanceof StabilizerTableau
    ? tableauOrKey
    : StabilizerTableau.fromCanonicalKey(tableauOrKey, n);
  const rX = xRank(tab);
  const { ebits, cut } = maxEntanglement(tab);
  const costH = opts.costH ?? 1;
  const costCNOT = opts.costCNOT ?? 2;
  const coherenceH = opts.coherenceH ?? 1;
  const coherenceCNOT = opts.coherenceCNOT ?? 2;
  const maxCNOTPerLayer = Math.floor(n / 2);

  return {
    type: 'proven-lower-bound',
    applicableGateSet: ['H', 'S', 'SDG', 'CNOT'],
    noIntermediateMeasurement: true,
    canonicalKey: tab.canonicalKey(),
    rankX: rX,
    maxEntanglement: ebits,
    witnessCut: cut,
    minH: rX,
    minCNOT: ebits,
    minGates: rX + ebits,
    minCost: rX * costH + ebits * costCNOT,
    minCoherence: rX * coherenceH + ebits * coherenceCNOT,
    minCNOTLayers: maxCNOTPerLayer > 0 ? Math.ceil(ebits / maxCNOTPerLayer) : (ebits > 0 ? 1 : 0),
    costH, costCNOT, coherenceH, coherenceCNOT,
    derivations: [
      `H 门数 ≥ rank_X = ${rX}（H 每门最多使 X 投影秩 +1；S/CNOT 保持不变）`,
      `CNOT 数 ≥ max_A E(A:B) = ${ebits}（二分 mask=${cut.toString(2)}；单门至多 1 ebit）`,
      `总门数 ≥ ${rX} + ${ebits} = ${rX + ebits}（两类门互不重叠，可严格相加）`
    ]
  };
}

/* 独立复算证书并做自洽性校验：下界不得超过任何合法参考解 */
export function verifyLowerBound(cert, referenceMetrics) {
  const recomputed = lowerBound(cert.canonicalKey, referenceMetrics.n, {
    costH: cert.costH, costCNOT: cert.costCNOT,
    coherenceH: cert.coherenceH, coherenceCNOT: cert.coherenceCNOT
  });
  for (const k of ['rankX', 'maxEntanglement', 'minGates', 'minCost', 'minCoherence', 'minCNOTLayers']) {
    if (recomputed[k] !== cert[k]) return { ok: false, reason: `证书字段 ${k} 复算不一致` };
  }
  if (referenceMetrics.gates < recomputed.minGates)
    return { ok: false, reason: '下界高于参考解，证书或求解器有误' };
  if (referenceMetrics.h < recomputed.minH)
    return { ok: false, reason: '参考解 H 门数低于下界' };
  if (referenceMetrics.cnot < recomputed.minCNOT)
    return { ok: false, reason: '参考解 CNOT 数低于下界' };
  if (referenceMetrics.cost < recomputed.minCost)
    return { ok: false, reason: '参考解成本低于下界' };
  if (referenceMetrics.coherence < recomputed.minCoherence)
    return { ok: false, reason: '参考解相干消耗低于下界' };
  return { ok: true, recomputed };
}
