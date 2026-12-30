/* LOOM-0 M2 · Pareto 三目标（周期 depth / 门成本 cost / 相干消耗 coherence）
 * 全部最小化；提供非支配前沿、非支配分层 rank 与参考解直方图
 */

export function objVector(metrics) {
  return [metrics.depth, metrics.cost, metrics.coherence];
}

export function dominates(a, b) {
  const x = Array.isArray(a) ? a : objVector(a);
  const y = Array.isArray(b) ? b : objVector(b);
  let strict = false;
  for (let i = 0; i < x.length; i++) {
    if (x[i] > y[i]) return false;
    if (x[i] < y[i]) strict = true;
  }
  return strict;
}

/* 返回 { front: 索引数组, rank: 每项非支配层, layers: [ [索引...], ... ] } */
export function paretoFront(items) {
  const vecs = items.map(it => objVector(it.metrics || it));
  const n = vecs.length;
  const dominatedBy = Array.from({ length: n }, () => []);
  const domCount = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      if (dominates(vecs[i], vecs[j])) {
        dominatedBy[i].push(j);
        domCount[j]++;
      }
    }
  }
  const layers = [];
  const rank = new Array(n).fill(0);
  let current = [];
  for (let i = 0; i < n; i++) if (domCount[i] === 0) { current.push(i); rank[i] = 0; }
  while (current.length) {
    layers.push(current.slice());
    const next = [];
    for (const i of current) {
      for (const j of dominatedBy[i]) {
        if (--domCount[j] === 0) { next.push(j); rank[j] = layers.length; }
      }
    }
    current = next;
  }
  const front = layers.length ? layers[0].slice() : [];
  front.sort((a, b) => vecs[a][0] - vecs[b][0] || vecs[a][1] - vecs[b][1] || vecs[a][2] - vecs[b][2]);
  return { front, rank, layers };
}

/* 评估一组候选解（玩家解集合）：只统计合法解的 metrics 前沿与相对参考解的占优比例 */
export function paretoReport(candidateMetrics, referenceMetrics) {
  const items = candidateMetrics.map(m => ({ metrics: m }));
  const { front, layers } = paretoFront(items);
  let dominatedByReference = 0;
  for (const m of candidateMetrics) {
    if (dominates(referenceMetrics, m)) dominatedByReference++;
  }
  const bounds = [0, 1, 2].map(i => {
    const vals = candidateMetrics.map(m => objVector(m)[i]);
    if (!vals.length) return { min: 0, max: 0, hist: [] };
    const min = Math.min(...vals), max = Math.max(...vals);
    const bins = Math.max(1, Math.min(10, max - min + 1));
    const width = (max - min + 1) / bins;
    const hist = new Array(bins).fill(0);
    for (const v of vals) hist[Math.min(bins - 1, Math.floor((v - min) / width))]++;
    return { min, max, hist };
  });
  return {
    total: candidateMetrics.length,
    paretoCount: front.length,
    paretoIndexes: front,
    layers: layers.length,
    dominatedByReference,
    histogram: { depth: bounds[0], cost: bounds[1], coherence: bounds[2] }
  };
}
