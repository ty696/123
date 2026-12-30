/* NOVA M2 · 评测基础设施：统计量（Cohen κ / Spearman ρ）、稳定哈希、分桶 */

export function mean(xs) {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function clamp01(x) { return Math.max(0, Math.min(1, x)); }

/* Cohen's κ：两个标注者分类一致度（对角线为一致） */
export function cohenKappa(a, b) {
  const n = Math.min(a.length, b.length);
  if (!n) return { kappa: 0, po: 0, pe: 0, n: 0 };
  const labels = [...new Set([...a, ...b])];
  const idx = new Map(labels.map((l, i) => [l, i]));
  const m = labels.length;
  const cm = Array.from({ length: m }, () => new Array(m).fill(0));
  for (let i = 0; i < n; i++) cm[idx.get(a[i])][idx.get(b[i])]++;
  let agree = 0;
  for (let i = 0; i < m; i++) agree += cm[i][i];
  const po = agree / n;
  let pe = 0;
  for (let i = 0; i < m; i++) {
    const row = cm[i].reduce((x, y) => x + y, 0) / n;
    let col = 0;
    for (let j = 0; j < m; j++) col += cm[j][i];
    pe += row * (col / n);
  }
  const kappa = pe === 1 ? 1 : (po - pe) / (1 - pe);
  return { kappa: +kappa.toFixed(4), po: +po.toFixed(4), pe: +pe.toFixed(4), n };
}

/* 平均秩（处理并列） */
export function ranks(xs) {
  const idx = xs.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]);
  const r = new Array(xs.length).fill(0);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
    i = j + 1;
  }
  return r;
}

/* Spearman ρ：秩的 Pearson 相关 */
export function spearmanRho(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;
  const rx = ranks(xs.slice(0, n)), ry = ranks(ys.slice(0, n));
  const mx = mean(rx), my = mean(ry);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  if (dx === 0 || dy === 0) return 0;
  return +(num / Math.sqrt(dx * dy)).toFixed(4);
}

/* 稳定字符串哈希（FNV-1a 双通道，用于用例分桶与配置指纹） */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function bucketOf(id, mod = 5) { return fnv1a(String(id)) % mod; }

export function hash32(s) { return fnv1a(String(s)).toString(16).padStart(8, '0'); }

export function round(x, d = 4) {
  const p = 10 ** d;
  return Math.round((Number(x) + Number.EPSILON) * p) / p;
}
