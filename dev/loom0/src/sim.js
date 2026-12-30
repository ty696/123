/* LOOM-0 · 独立朴素状态向量参考实现（仅用于交叉验证，严禁进入游戏运行时）
 * 2^n 复振幅直接施加 2×2 / 4×4 矩阵，与稳定子台架共享第一性原理但实现路径完全独立。
 */

import { MATRICES } from './pauli.js';

function popcount(v) {
  if (typeof v === 'bigint') { let c = 0; while (v) { c++; v &= v - 1n; } return c; }
  let c = 0;
  while (v) { c++; v &= v - 1; }
  return c;
}

export class StateVectorSim {
  constructor(n) {
    this.n = n;
    this.dim = 1 << n;
    this.re = new Float64Array(this.dim);
    this.im = new Float64Array(this.dim);
    this.re[0] = 1; // |0...0>
  }
  clone() {
    const s = new StateVectorSim(this.n);
    s.re.set(this.re); s.im.set(this.im);
    return s;
  }
  gate1(kind, k) {
    const U = MATRICES[kind];
    const bit = 1 << k;
    for (let base = 0; base < this.dim; base++) {
      if (base & bit) continue;
      const i0 = base, i1 = base | bit;
      const a0r = this.re[i0], a0i = this.im[i0];
      const a1r = this.re[i1], a1i = this.im[i1];
      const u00 = U[0][0], u01 = U[0][1], u10 = U[1][0], u11 = U[1][1];
      this.re[i0] = u00[0]*a0r - u00[1]*a0i + u01[0]*a1r - u01[1]*a1i;
      this.im[i0] = u00[0]*a0i + u00[1]*a0r + u01[0]*a1i + u01[1]*a1r;
      this.re[i1] = u10[0]*a0r - u10[1]*a0i + u11[0]*a1r - u11[1]*a1i;
      this.im[i1] = u10[0]*a0i + u10[1]*a0r + u11[0]*a1i + u11[1]*a1r;
    }
  }
  cnot(c, t) {
    const bc = 1 << c, bt = 1 << t;
    for (let b = 0; b < this.dim; b++) {
      if ((b & bc) && !(b & bt)) {
        const b2 = b | bt;
        const tr = this.re[b], ti = this.im[b];
        this.re[b] = this.re[b2]; this.im[b] = this.im[b2];
        this.re[b2] = tr; this.im[b2] = ti;
      }
    }
  }
  /* P(x,z,e)|ψ>：返回新振幅向量 */
  applyPauli(x, z, e) {
    x = Number(x); z = Number(z);
    const outR = new Float64Array(this.dim), outI = new Float64Array(this.dim);
    const phasePow = (e + popcount(x & z)) & 3;
    const pr = [1, 0, -1, 0][phasePow], pi = [0, 1, 0, -1][phasePow];
    for (let b = 0; b < this.dim; b++) {
      const sign = (popcount(z & b) & 1) ? -1 : 1;
      const t = b ^ x;
      const ar = this.re[b] * sign, ai = this.im[b] * sign;
      outR[t] += pr * ar - pi * ai;
      outI[t] += pr * ai + pi * ar;
    }
    return { re: outR, im: outI };
  }
  expectation(x, z, e = 0) {
    const p = this.applyPauli(x, z, e);
    let sum = 0;
    for (let b = 0; b < this.dim; b++) sum += this.re[b] * p.re[b] + this.im[b] * p.im[b];
    return sum;
  }
  /* 强制测量结果 r ∈ {+1,-1}（交叉验证保证与稳定子同一分支） */
  measureForced(x, z, e, r) {
    const p = this.applyPauli(x, z, e);
    let norm = 0;
    for (let b = 0; b < this.dim; b++) {
      this.re[b] = (this.re[b] + r * p.re[b]) * 0.5;
      this.im[b] = (this.im[b] + r * p.im[b]) * 0.5;
      norm += this.re[b] * this.re[b] + this.im[b] * this.im[b];
    }
    if (norm < 1e-12) throw new Error('零概率分支');
    const inv = 1 / Math.sqrt(norm);
    for (let b = 0; b < this.dim; b++) { this.re[b] *= inv; this.im[b] *= inv; }
  }
  fidelity(other) {
    let sum = 0;
    for (let b = 0; b < this.dim; b++)
      sum += this.re[b] * other.re[b] + this.im[b] * other.im[b];
    return sum;
  }
}
