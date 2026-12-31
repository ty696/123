/* LOOM-0 · 稳定子台架（Stabilizer Tableau）
 * Aaronson–Gottesman 框架的精确位运算实现：显式维护 n 个厄米 Pauli 生成元，
 * 所有 Clifford 门与 Pauli 测量均以整数位运算完成，无浮点近似、无状态向量指数爆炸。
 *
 * 与朴素状态向量交叉验证是 M0 的硬性验收门（见 test/crosscheck.js）。
 */

import { CONJ, pauliMul, anticommutes, bitAt, setBit } from './pauli.js';

const pidx = (a, b) => (a << 1) | b;

function bitOf(row, col, n) {
  return col < n ? bitAt(row.x, col) : bitAt(row.z, col - n);
}
function mul4(A, B) {
  const m = pauliMul(A.x, A.z, A.e, B.x, B.z, B.e);
  return { x: m.x, z: m.z, e: m.e, comb: A.comb ^ B.comb };
}

export class StabilizerTableau {
  constructor(n) {
    if (!Number.isInteger(n) || n < 1 || n > 512) throw new Error('qubit 数越界');
    this.n = n;
    // 初态 |0...0>：稳定子生成元 Z_0..Z_{n-1}
    this.S = Array.from({ length: n }, (_, i) => ({ x: 0n, z: 1n << BigInt(i), e: 0 }));
  }

  clone() {
    const t = new StabilizerTableau(this.n);
    t.S = this.S.map(s => ({ x: s.x, z: s.z, e: s.e }));
    return t;
  }

  /* 从 RREF 规范键还原一个等价的稳定子态（规范键各行本身即独立厄米生成元） */
  static fromCanonicalKey(key, n) {
    const t = new StabilizerTableau(n);
    const parts = key ? key.split(';').filter(Boolean) : [];
    if (parts.length !== n) throw new Error('规范键行数与 qubit 数不符');
    t.S = parts.map(p => {
      const [x, z, e] = p.split(',');
      return { x: BigInt('0x' + x), z: BigInt('0x' + z), e: +e };
    });
    return t;
  }
  serialize() {
    return this.S.map(s => `${s.x.toString(16)},${s.z.toString(16)},${s.e}`).join(';');
  }

  applyGate1(kind, k) {
    const tab = CONJ[kind];
    if (!tab || k < 0 || k >= this.n) throw new Error('非法单比特门');
    for (const s of this.S) {
      const idx = pidx(bitAt(s.x, k), bitAt(s.z, k));
      const r = tab[idx];
      s.x = setBit(s.x, k, r.a);
      s.z = setBit(s.z, k, r.b);
      s.e = (s.e + r.e) & 3;
    }
  }
  applyH(k) { this.applyGate1('H', k); }
  applyS(k) { this.applyGate1('S', k); }
  applySDG(k) { this.applyGate1('SDG', k); }

  applyCNOT(c, t) {
    if (c === t || c < 0 || t < 0 || c >= this.n || t >= this.n) throw new Error('非法 CNOT');
    const tab = CONJ.CNOT;
    for (const s of this.S) {
      const idx = (bitAt(s.x, c) << 3) | (bitAt(s.z, c) << 2) |
                  (bitAt(s.x, t) << 1) | bitAt(s.z, t);
      const r = tab[idx];
      s.x = setBit(setBit(s.x, c, r.xc), t, r.xt);
      s.z = setBit(setBit(s.z, c, r.zc), t, r.zt);
      s.e = (s.e + r.e) & 3;
    }
  }

  apply(instr) {
    switch (instr.g) {
      case 'H': this.applyH(instr.q); break;
      case 'S': this.applyS(instr.q); break;
      case 'SDG': this.applySDG(instr.q); break;
      case 'CNOT': this.applyCNOT(instr.c, instr.t); break;
      case 'M': return this.measure(instr.p, instr.prng);
      default: throw new Error('未知指令: ' + instr.g);
    }
    return null;
  }

  /* GF(2) 分解：把 Q 写成生成元的乘积，返回 {comb, e}；不在行空间则返回 null */
  decompose(Q) {
    const n = this.n;
    const rows = this.S.map((s, i) => ({ x: s.x, z: s.z, e: s.e, comb: 1n << BigInt(i) }));
    let target = { x: Q.x, z: Q.z, e: Q.e, comb: 0n };
    let r = 0;
    for (let col = 0; col < 2 * n; col++) {
      let p = -1;
      for (let i = r; i < n; i++) if (bitOf(rows[i], col, n)) { p = i; break; }
      if (p < 0) continue;
      [rows[r], rows[p]] = [rows[p], rows[r]];
      if (bitOf(target, col, n)) target = mul4(target, rows[r]);
      for (let i = r + 1; i < n; i++)
        if (bitOf(rows[i], col, n)) rows[i] = mul4(rows[i], rows[r]);
      r++;
    }
    return (target.x === 0n && target.z === 0n) ? target : null;
  }

  /* 厄米 Pauli 的期望值：+1 / -1 / 0 */
  expectation(Q) {
    if ((Q.e & 1) !== 0) throw new Error('期望值只接受厄米 Pauli (e ∈ {0,2})');
    for (const s of this.S)
      if (anticommutes(s.x, s.z, Q.x, Q.z)) return 0;
    const d = this.decompose(Q);
    if (!d) return 0;
    return d.e === 0 ? 1 : -1;
  }

  /* 测量厄米 Pauli；结果由注入的确定性 PRNG 决定，支持回放 */
  measure(Q, prng) {
    if ((Q.e & 1) !== 0) throw new Error('测量只接受厄米 Pauli (e ∈ {0,2})');
    const anti = [];
    for (let i = 0; i < this.n; i++)
      if (anticommutes(this.S[i].x, this.S[i].z, Q.x, Q.z)) anti.push(i);
    if (anti.length === 0) return this.expectation(Q); // 确定结果，态不变

    const result = prng.nextBit() ? 1 : -1;
    const j = anti[0];
    for (let k = 1; k < anti.length; k++) {
      const i = anti[k];
      this.S[i] = pauliMul(this.S[i].x, this.S[i].z, this.S[i].e,
                           this.S[j].x, this.S[j].z, this.S[j].e);
    }
    this.S[j] = { x: Q.x, z: Q.z, e: (Q.e + (result === -1 ? 2 : 0)) & 3 };
    return result;
  }

  /* 行最简形：态等价判定的唯一规范键（含符号）。
   * n ≤ 31 时用 Number 位运算快路径，与主路径逐比特逐符号等价；返回 {key, rows} 供搜索复用。
   */
  canonicalRREF() {
    const n = this.n;
    let r = 0, keyRows;
    if (n <= 31) {
      const rows = this.S.map(s => ({ x: Number(s.x), z: Number(s.z), e: s.e }));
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
      keyRows = rows.slice(0, r);
      return {
        key: keyRows.map(s => `${s.x.toString(16)},${s.z.toString(16)},${s.e}`).join(';'),
        rows: keyRows.map(s => ({ x: BigInt(s.x), z: BigInt(s.z), e: s.e }))
      };
    }
    const rows = this.S.map(s => ({ x: s.x, z: s.z, e: s.e }));
    for (let col = 0; col < 2 * n; col++) {
      let p = -1;
      for (let i = r; i < n; i++) if (bitOf(rows[i], col, n)) { p = i; break; }
      if (p < 0) continue;
      [rows[r], rows[p]] = [rows[p], rows[r]];
      for (let i = 0; i < n; i++)
        if (i !== r && bitOf(rows[i], col, n))
          rows[i] = pauliMul(rows[i].x, rows[i].z, rows[i].e, rows[r].x, rows[r].z, rows[r].e);
      r++;
    }
    keyRows = rows.slice(0, r);
    return {
      key: keyRows.map(s => `${s.x.toString(16)},${s.z.toString(16)},${s.e}`).join(';'),
      rows: keyRows.map(s => ({ x: s.x, z: s.z, e: s.e }))
    };
  }

  canonicalKey() { return this.canonicalRREF().key; }

  /* 由规范行直接还原台架，避免搜索时反复解析键字符串 */
  static fromCanonicalRows(rows, n) {
    const t = new StabilizerTableau(n);
    t.S = rows.map(s => ({ x: s.x, z: s.z, e: s.e }));
    return t;
  }

  /* 不变量自检：厄米、两两对易、秩为 n */
  assertValid() {
    for (let i = 0; i < this.n; i++) {
      if ((this.S[i].e & 1) !== 0) throw new Error('生成元非厄米');
      for (let j = 0; j < i; j++)
        if (anticommutes(this.S[i].x, this.S[i].z, this.S[j].x, this.S[j].z))
          throw new Error('生成元不对易');
    }
    if (this.canonicalKey().split(';').filter(Boolean).length !== this.n)
      throw new Error('生成元不独立');
  }
}
