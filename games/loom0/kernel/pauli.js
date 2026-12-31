/* LOOM-0 · Pauli 群精确运算与 Clifford 共轭表
 *
 * 约定：单 qubit 基 P(a,b) = i^(a·b) · X^a Z^b
 *   P(0,0)=I, P(1,0)=X, P(0,1)=Z, P(1,1)=Y   （厄米，无浮点、无近似）
 * n-qubit Pauli 用 (x: BigInt, z: BigInt, e: 0..3) 表示 i^e ⊗ P(x_k, z_k)。
 *
 * 关键工程决策：共轭表不是手推公式，而是模块初始化时用 2×2 / 4×4 复矩阵
 * 从第一性原理计算 U·P·U† 生成，杜绝手推符号错误。
 */

const C = {
  ZERO: [0, 0], ONE: [1, 0], I: [0, 1], NEG_ONE: [-1, 0], NEG_I: [0, -1]
};
const cAdd = (a, b) => [a[0] + b[0], a[1] + b[1]];
const cSub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cMul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cConj = a => [a[0], -a[1]];

function matMul(A, B) {
  const n = A.length, m = B[0].length, k = B.length;
  const out = Array.from({ length: n }, () => Array.from({ length: m }, () => C.ZERO));
  for (let i = 0; i < n; i++)
    for (let j = 0; j < m; j++) {
      let s = C.ZERO;
      for (let t = 0; t < k; t++) s = cAdd(s, cMul(A[i][t], B[t][j]));
      out[i][j] = s;
    }
  return out;
}
function dagger(A) {
  const n = A.length;
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => cConj(A[j][i])));
}
function kron(A, B) {
  const na = A.length, nb = B.length;
  const out = Array.from({ length: na * nb }, () => Array.from({ length: na * nb }, () => C.ZERO));
  for (let i = 0; i < na; i++) for (let j = 0; j < na; j++)
    for (let p = 0; p < nb; p++) for (let q = 0; q < nb; q++)
      out[i * nb + p][j * nb + q] = cMul(A[i][j], B[p][q]);
  return out;
}
const eqMat = (A, B, eps = 1e-12) =>
  A.every((row, i) => row.every((v, j) =>
    Math.abs(v[0] - B[i][j][0]) < eps && Math.abs(v[1] - B[i][j][1]) < eps));

const S2 = 1 / Math.SQRT2;
const I2 = [[C.ONE, C.ZERO], [C.ZERO, C.ONE]];
const X2 = [[C.ZERO, C.ONE], [C.ONE, C.ZERO]];
const Z2 = [[C.ONE, C.ZERO], [C.ZERO, C.NEG_ONE]];
const pidx = (a, b) => (a << 1) | b; // 0:I(0,0) 1:Z(0,1) 2:X(1,0) 3:Y(1,1)
const PAULI2 = [I2, Z2, X2, [[C.ZERO, C.NEG_I], [C.I, C.ZERO]]]; // 按 pidx 顺序排列

const H2 = [[[S2, 0], [S2, 0]], [[S2, 0], [-S2, 0]]];
const S2GATE = [[C.ONE, C.ZERO], [C.ZERO, C.I]];
const SDG2 = [[C.ONE, C.ZERO], [C.ZERO, C.NEG_I]];
const CNOT4 = [
  [C.ONE, C.ZERO, C.ZERO, C.ZERO],
  [C.ZERO, C.ONE, C.ZERO, C.ZERO],
  [C.ZERO, C.ZERO, C.ZERO, C.ONE],
  [C.ZERO, C.ZERO, C.ONE, C.ZERO]
];
const POW_I = [C.ONE, C.I, C.NEG_ONE, C.NEG_I].map(s => [[s, C.ZERO], [C.ZERO, s]]);
const POW4_I = [C.ONE, C.I, C.NEG_ONE, C.NEG_I].map(s =>
  Array.from({ length: 4 }, (_, i) =>
    Array.from({ length: 4 }, (_, j) => (i === j ? s : C.ZERO))));

function buildConj1(U) {
  const Ud = dagger(U);
  const tab = new Array(4);
  for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
    const out = matMul(matMul(U, PAULI2[pidx(a, b)]), Ud);
    let found = null;
    for (let na = 0; na < 2 && !found; na++) for (let nb = 0; nb < 2 && !found; nb++)
      for (let e = 0; e < 4; e++) {
        if (eqMat(out, matMul(POW_I[e], PAULI2[pidx(na, nb)]))) {
          found = { a: na, b: nb, e }; break;
        }
      }
    if (!found) throw new Error('共轭表生成失败');
    tab[pidx(a, b)] = found;
  }
  return tab;
}

function buildConjCNOT() {
  const Ud = dagger(CNOT4);
  const tab = new Array(16);
  for (let xc = 0; xc < 2; xc++) for (let zc = 0; zc < 2; zc++)
    for (let xt = 0; xt < 2; xt++) for (let zt = 0; zt < 2; zt++) {
      const P = kron(PAULI2[pidx(xc, zc)], PAULI2[pidx(xt, zt)]);
      const out = matMul(matMul(CNOT4, P), Ud);
      let found = null;
      for (let nc = 0; nc < 2 && !found; nc++) for (let nzc = 0; nzc < 2 && !found; nzc++)
        for (let nt = 0; nt < 2 && !found; nt++) for (let nzt = 0; nzt < 2 && !found; nzt++)
          for (let e = 0; e < 4; e++) {
            const cand = kron(PAULI2[pidx(nc, nzc)], PAULI2[pidx(nt, nzt)]);
            if (eqMat(out, matMul(POW4_I[e], cand))) {
              found = { xc: nc, zc: nzc, xt: nt, zt: nzt, e }; break;
            }
          }
      if (!found) throw new Error('CNOT 共轭表生成失败');
      tab[(xc << 3) | (zc << 2) | (xt << 1) | zt] = found;
    }
  return tab;
}

export const CONJ = {
  H: buildConj1(H2),
  S: buildConj1(S2GATE),
  SDG: buildConj1(SDG2),
  CNOT: buildConjCNOT()
};

export const MATRICES = { H: H2, S: S2GATE, SDG: SDG2, CNOT: CNOT4, PAULI2, POW_I };

/* n-qubit Pauli 乘法：返回 i^e · P(x1^x2, z1^z2)
 * ≤31 qubit 走原生 Number 位运算快路径，语义与 BigInt 路径逐比特一致；大 n 退回 BigInt。
 */
const FAST_MASK_LIMIT = 0x7fffffffn;
export function pauliMul(x1, z1, e1, x2, z2, e2) {
  let e = (e1 + e2) & 3;
  let x = x1 ^ x2, z = z1 ^ z2;
  if (x1 <= FAST_MASK_LIMIT && z1 <= FAST_MASK_LIMIT &&
      x2 <= FAST_MASK_LIMIT && z2 <= FAST_MASK_LIMIT) {
    let a = Number(x1), b = Number(z1), c = Number(x2), d = Number(z2);
    while (a || b || c || d) {
      const A = a & 1, B = b & 1, Cc = c & 1, D = d & 1;
      e = (e + A * B + Cc * D - ((A ^ Cc) * (B ^ D)) + 2 * B * Cc) & 3;
      a >>>= 1; b >>>= 1; c >>>= 1; d >>>= 1;
    }
    return { x, z, e };
  }
  let a = x1, b = z1, c = x2, d = z2;
  while (a || b || c || d) {
    const A = Number(a & 1n), B = Number(b & 1n), Cc = Number(c & 1n), D = Number(d & 1n);
    e = (e + A * B + Cc * D - ((A ^ Cc) * (B ^ D)) + 2 * B * Cc) & 3;
    a >>= 1n; b >>= 1n; c >>= 1n; d >>= 1n;
  }
  return { x, z, e };
}

/* symplectic 内积：0 对易，1 反对易 */
export function anticommutes(x1, z1, x2, z2) {
  let v = (x1 & z2) ^ (z1 & x2);
  let parity = 0;
  while (v) { parity ^= 1; v &= v - 1n; }
  return parity;
}

export function bitAt(v, k) { return Number((v >> BigInt(k)) & 1n); }
export function setBit(v, k, val) {
  const m = 1n << BigInt(k);
  return val ? (v | m) : (v & ~m);
}

export function pauliLabel(x, z, n) {
  let s = '';
  for (let k = 0; k < n; k++) {
    const a = bitAt(x, k), b = bitAt(z, k);
    s += a ? (b ? 'Y' : 'X') : (b ? 'Z' : 'I');
  }
  return s;
}
