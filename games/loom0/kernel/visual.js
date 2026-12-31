/* LOOM-0 M3 · 量子态可视化数据层
 * 从稳定子台架直接导出布洛赫向量、两比特纠缠图与逐帧动画协议；全部确定性、可复算。
 * 只读 Tableau，不改变任何模拟状态（表现层零副作用）。
 */
import { StabilizerTableau } from './tableau.js';
import { pauliLabel } from './pauli.js';

const bit = (v, k) => Number((BigInt(v) >> BigInt(k)) & 1n);

/* 单比特布洛赫向量：x=<X>, y=<Y>, z=<Z>（稳定子态上取值为 -1/0/+1） */
export function blochVector(tab, q) {
  const m = 1n << BigInt(q);
  const x = tab.expectation({ x: m, z: 0n, e: 0 });
  const z = tab.expectation({ x: 0n, z: m, e: 0 });
  const y = tab.expectation({ x: m, z: m, e: 0 }); // P(1,1)=Y
  return { q, x, y, z };
}

export function blochAll(tab) {
  return Array.from({ length: tab.n }, (_, q) => blochVector(tab, q));
}

/* GF(2) 秩（行=(x,z) 位） */
function gf2Rank(rows) {
  const arr = rows.map(r => [r.x, r.z]);
  let rank = 0;
  const cols = [];
  for (let c = 0; c < 32; c++) cols.push(c);
  for (const c of cols) {
    let p = -1;
    for (let i = rank; i < arr.length; i++) {
      const v = c < 16 ? bit(arr[i][0], c) : bit(arr[i][1], c - 16);
      if (v) { p = i; break; }
    }
    if (p < 0) continue;
    [arr[rank], arr[p]] = [arr[p], arr[rank]];
    for (let i = 0; i < arr.length; i++) {
      if (i === rank) continue;
      const cur = c < 16 ? bit(arr[i][0], c) : bit(arr[i][1], c - 16);
      if (!cur) continue;
      arr[i] = [arr[i][0] ^ arr[rank][0], arr[i][1] ^ arr[rank][1]];
    }
    rank++;
  }
  return rank;
}

/* 两比特对 (i,j)：返回 'separable' | 'entangled' | 'mixed'（与外部纠缠）
 * 判据：先用「不含 i,j 的生成元秩」判断约化是否纯；纯则看 2-bit 稳定子是否含局域生成元。
 */
export function pairRelation(tab, i, j) {
  const rows = tab.S.map(s => ({ x: Number(s.x), z: Number(s.z) }));
  const outside = rows.filter(s => !bit(s.x, i) && !bit(s.z, i) && !bit(s.x, j) && !bit(s.z, j));
  if (gf2Rank(outside) < tab.n - 2) return 'mixed';
  // 投影到 (i,j) 的 4 个二进制分量：按 (xi,zi,xj,zj) 组合
  const proj = new Set();
  for (const s of rows) {
    const code = bit(s.x, i) | (bit(s.z, i) << 1) | (bit(s.x, j) << 2) | (bit(s.z, j) << 3);
    if (code) proj.add(code);
  }
  // 生成投影的闭包（至多 4 个元素）
  const closure = new Set(proj);
  let changed = true;
  const mul = (a, b) => {
    const ax = a & 1, az = (a >> 1) & 1, bx = b & 1, bz = (b >> 1) & 1;
    return (ax ^ bx) | ((az ^ bz) << 1);
  };
  while (changed) {
    changed = false;
    for (const a of [...closure]) for (const b of [...closure]) {
      const pi = a & 3, pj = (a >> 2) & 3;
      const qi = b & 3, qj = (b >> 2) & 3;
      const ri = mul(pi, qi), rj = mul(pj, qj);
      const code = ri | (rj << 2);
      if (code && !closure.has(code)) { closure.add(code); changed = true; }
    }
  }
  for (const code of closure) {
    const pi = code & 3, pj = (code >> 2) & 3;
    if ((pi !== 0 && pj === 0) || (pi === 0 && pj !== 0)) return 'separable';
  }
  return 'entangled';
}

export function entanglementGraph(tab) {
  const edges = [], mixed = [];
  for (let i = 0; i < tab.n; i++) for (let j = i + 1; j < tab.n; j++) {
    const r = pairRelation(tab, i, j);
    if (r === 'entangled') edges.push([i, j]);
    else if (r === 'mixed') mixed.push([i, j]);
  }
  return { edges, mixed, hasEntanglement: edges.length > 0 || mixed.length > 0 };
}

export function stabilizerLabels(tab) {
  return tab.S.map(s => pauliLabel(s.x, s.z, tab.n) + (s.e ? (s.e === 2 ? ' (−)' : ' (i)') : ''));
}

export function stateDigest(tab) {
  return tab.canonicalKey() + '|' + blochAll(tab).map(b => `${b.x},${b.y},${b.z}`).join(';');
}

/* 静态 SVG：每个 qubit 一个布洛赫球（等轴测投影）+ 纠缠边；确定性输出 */
export function renderStateSVG(tab, opts = {}) {
  const width = opts.width || 720;
  const R = opts.radius || 46;
  const cell = R * 2 + (opts.gap ?? 46);
  const height = opts.height || R * 2 + 92;
  const bloch = blochAll(tab);
  const graph = entanglementGraph(tab);
  const cx0 = cell / 2 + 16;
  const cy = R + 44;
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="量子态稳定子布洛赫与纠缠视图">`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" rx="14" fill="#0b1220"/>`);
  parts.push(`<text x="18" y="24" fill="#cbd5e1" font-family="monospace" font-size="13">LOOM-0 · 布洛赫与纠缠视图 · n=${tab.n}</text>`);
  const positions = [];
  const proj = (b) => {
    const px = 0.866 * (b.x - b.y);
    const py = 0.5 * (b.x + b.y) - b.z;
    return [px, py];
  };
  for (const b of bloch) {
    const cx = cx0 + b.q * cell;
    positions.push([cx, cy]);
    const g = [];
    g.push(`<circle cx="${cx}" cy="${cy}" r="${R}" fill="#111c31" stroke="#2b4d7a" stroke-width="1.5"/>`);
    g.push(`<ellipse cx="${cx}" cy="${cy}" rx="${R}" ry="${(R * 0.38).toFixed(1)}" fill="none" stroke="#24405f" stroke-width="1"/>`);
    g.push(`<line x1="${cx - R}" y1="${cy}" x2="${cx + R}" y2="${cy}" stroke="#1e3350" stroke-width="1"/>`);
    g.push(`<text x="${cx}" y="${cy - R - 8}" fill="#7dd3fc" font-size="10" text-anchor="middle">|+⟩</text>`);
    g.push(`<text x="${cx}" y="${cy + R + 14}" fill="#7dd3fc" font-size="10" text-anchor="middle">|−⟩</text>`);
    const [dx, dy] = proj(b);
    if (Math.abs(b.x) + Math.abs(b.y) + Math.abs(b.z) > 0) {
      g.push(`<line x1="${cx}" y1="${cy}" x2="${(cx + dx * R * 0.92).toFixed(2)}" y2="${(cy + dy * R * 0.92).toFixed(2)}" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>`);
      g.push(`<circle cx="${(cx + dx * R * 0.92).toFixed(2)}" cy="${(cy + dy * R * 0.92).toFixed(2)}" r="4" fill="#fbbf24"/>`);
    } else {
      g.push(`<circle cx="${cx}" cy="${cy}" r="3.5" fill="#64748b"/>`);
    }
    g.push(`<text x="${cx}" y="${cy + R + 32}" fill="#e2e8f0" font-size="11" text-anchor="middle">q${b.q} (${b.x},${b.y},${b.z})</text>`);
    parts.push(g.join(''));
  }
  // 纠缠边
  for (const [a, b] of graph.edges) {
    const [x1, y1] = positions[a], [x2, y2] = positions[b];
    parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#34d399" stroke-width="2" stroke-dasharray="6 5" opacity="0.9"/>`);
    parts.push(`<text x="${((x1 + x2) / 2).toFixed(1)}" y="${(Math.min(y1, y2) - R - 18).toFixed(1)}" fill="#34d399" font-size="10" text-anchor="middle">entangled</text>`);
  }
  for (const [a, b] of graph.mixed) {
    const [x1, y1] = positions[a], [x2, y2] = positions[b];
    parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#64748b" stroke-width="1" stroke-dasharray="3 6" opacity="0.7"/>`);
  }
  parts.push(`<text x="18" y="${height - 12}" fill="#64748b" font-size="10" font-family="monospace">${stabilizerLabels(tab).join('  ')}</text>`);
  parts.push('</svg>');
  return parts.join('');
}

/* 逐帧动画协议：初始帧 + 每道门后的布洛赫/纠缠变化（供 Canvas/SVG 播放） */
export function framesFor(instrs, n) {
  let tab = new StabilizerTableau(n);
  const snap = () => ({
    bloch: blochAll(tab),
    graph: entanglementGraph(tab),
    labels: stabilizerLabels(tab)
  });
  const frames = [{ tick: 0, gate: null, state: snap() }];
  for (let i = 0; i < instrs.length; i++) {
    tab.apply(instrs[i]);
    frames.push({ tick: i + 1, gate: instrs[i], state: snap() });
  }
  return frames;
}
