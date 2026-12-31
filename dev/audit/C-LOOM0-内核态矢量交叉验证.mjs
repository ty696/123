/* C-LOOM0 内核独立交叉验证：态矢量模拟器（与稳定子 tableau 完全不同算法）
 * 对同一批电路分别算 bloch 向量，逐位比对内核 blochAll 输出。
 * 态矢量法：n≤3 直接模拟 2^n 维复矢量；约化密度矩阵取单 qubit Bloch 分量。
 */
import { StabilizerTableau } from '../loom0/src/tableau.js';
import { blochAll, entanglementGraph } from '../loom0/src/visual.js';

const H = [[Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]];
const S = [[1, 0], [0, Complex(0, 1)]];
const SDG = [[1, 0], [0, Complex(0, -1)]];

function Complex(re, im) { return { re, im }; }
const cx = (a) => typeof a === 'number' ? Complex(a, 0) : a;
function cmul(a, b) { a = cx(a); b = cx(b); return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }; }
function cadd(a, b) { a = cx(a); b = cx(b); return { re: a.re + b.re, im: a.im + b.im }; }
function cabs2(a) { return a.re * a.re + a.im * a.im; }

/* 单 qubit 门矩阵作用到 n-qubit 态矢量的第 q 位（列主序小端：bit q = qubit q） */
function apply1(psi, M, q, n) {
  const out = new Array(1 << n);
  const bit = 1 << q;
  for (let i = 0; i < (1 << n); i++) {
    if (i & bit) continue;
    const i0 = i, i1 = i | bit;
    const a = psi[i0], b = psi[i1];
    out[i0] = cadd(cmul(M[0][0], a), cmul(M[0][1], b));
    out[i1] = cadd(cmul(M[1][0], a), cmul(M[1][1], b));
  }
  return out;
}
function applyCNOT(psi, c, t, n) {
  const out = psi.slice();
  for (let i = 0; i < (1 << n); i++) {
    if ((i & (1 << c)) && !(i & (1 << t))) {
      const j = i | (1 << t);
      out[i] = psi[j]; out[j] = psi[i];
    }
  }
  return out;
}
/* 单 qubit 约化密度矩阵的 Bloch 分量 */
function reducedBloch(psi, q, n) {
  const dim = 1 << n;
  const r = [[Complex(0,0),Complex(0,0)],[Complex(0,0),Complex(0,0)]];
  for (let i = 0; i < dim; i++) for (let j = 0; j < dim; j++) {
    if ((i & ~(1 << q)) !== (j & ~(1 << q))) continue;
    const inner = cmul(Complex(psi[i].re, -psi[i].im), psi[j]);
    const a = (i >> q) & 1, b = (j >> q) & 1;
    r[a][b] = cadd(r[a][b], inner);
  }
  const x = 2 * r[0][1].re, xi = 2 * r[0][1].im;
  const z = r[0][0].re - r[1][1].re;
  return { x, y: xi, z };
}

const GATE = { H, S, SDG };
function runSV(instrs, n) {
  let psi = new Array(1 << n).fill(Complex(0, 0));
  psi[0] = Complex(1, 0);
  for (const ins of instrs) {
    if (ins.g === 'CNOT') psi = applyCNOT(psi, ins.c, ins.t, n);
    else psi = apply1(psi, GATE[ins.g], ins.q, n);
  }
  return psi;
}
function runKernel(instrs, n) {
  const tab = new StabilizerTableau(n);
  for (const i of instrs) tab.apply(i);
  return blochAll(tab);
}

let fails = 0, checks = 0;
const cmp = (name, instrs, n) => {
  const sv = runSV(instrs, n);
  const kb = runKernel(instrs, n);
  for (let q = 0; q < n; q++) {
    const ref = reducedBloch(sv, q, n);
    const got = kb[q];
    checks++;
    const ok = Math.abs(ref.x - got.x) < 1e-9 && Math.abs(ref.y - got.y) < 1e-9 && Math.abs(ref.z - got.z) < 1e-9;
    if (!ok) {
      fails++;
      console.log(`FAIL ${name} q${q}: kernel=(${got.x},${got.y},${got.z}) 态矢量=(${ref.x},${ref.y},${ref.z}) circuit=${JSON.stringify(instrs)}`);
    }
  }
};

/* 定向用例：争议现场 */
cmp('H,S,H', [{ g: 'H', q: 0 }, { g: 'S', q: 0 }, { g: 'H', q: 0 }], 1);
cmp('H,S', [{ g: 'H', q: 0 }, { g: 'S', q: 0 }], 1);
cmp('H,SDG,H', [{ g: 'H', q: 0 }, { g: 'SDG', q: 0 }, { g: 'H', q: 0 }], 1);
cmp('H,S,H,S,H', [{ g: 'H', q: 0 }, { g: 'S', q: 0 }, { g: 'H', q: 0 }, { g: 'S', q: 0 }, { g: 'H', q: 0 }], 1);
cmp('Bell', [{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }], 2);
cmp('CNOT00', [{ g: 'CNOT', c: 0, t: 1 }], 2);
cmp('seq6 x2', [{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'H', q: 1 },
  { g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'H', q: 1 }], 2);

/* 随机模糊：门序列与态矢量全量比对（n=1..3，长度 1..10） */
let seed = 987654321;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const gates1 = ['H', 'S', 'SDG'];
for (let trial = 0; trial < 300; trial++) {
  const n = 1 + Math.floor(rnd() * 3);
  const len = 1 + Math.floor(rnd() * 10);
  const instrs = [];
  for (let k = 0; k < len; k++) {
    if (n >= 2 && rnd() < 0.4) instrs.push({ g: 'CNOT', c: Math.floor(rnd() * n), t: Math.floor(rnd() * n) });
    else instrs.push({ g: gates1[Math.floor(rnd() * 3)], q: Math.floor(rnd() * n) });
  }
  if (instrs.some(i => i.g === 'CNOT' && i.c === i.t)) continue;
  const label = 'fuzz#' + trial;
  const before = fails;
  cmp(label, instrs, n);
  if (fails === before) checks++; else break;
}

/* 纠缠图独立复核：纠缠 ⇔ 约化态混合（对 2 qubit 精确等价） */
for (let trial = 0; trial < 60; trial++) {
  const instrs = [];
  for (let k = 0; k < 6; k++) {
    if (rnd() < 0.5) instrs.push({ g: 'CNOT', c: 0, t: 1 });
    else instrs.push({ g: gates1[Math.floor(rnd() * 3)], q: Math.floor(rnd() * 2) });
  }
  const psi = runSV(instrs, 2);
  const r0 = reducedBloch(psi, 0, 2);
  const mixed = Math.abs(r0.x) + Math.abs(r0.y) + Math.abs(r0.z) > 1e-9 ? false : true; // 纯态|bloch|=1
  const len0 = Math.hypot(r0.x, r0.y, r0.z);
  const isMixed = Math.abs(len0 - 1) > 1e-9;
  const g = entanglementGraph(runKernelTab(instrs));
  checks++;
  if ((g.edges.length > 0) !== isMixed) {
    fails++;
    console.log(`FAIL 纠缠图 fuzz#${trial}: kernel.edges=${JSON.stringify(g.edges)} 态矢量判定 mixed=${isMixed} len=${len0} circuit=${JSON.stringify(instrs)}`);
  }
}
function runKernelTab(instrs) { const tab = new StabilizerTableau(2); for (const i of instrs) tab.apply(i); return tab; }

console.log(`\n=== ${checks} 项 Bloch/纠缠分量交叉验证，${fails} 失败 ===`);
process.exit(fails ? 1 : 0);
