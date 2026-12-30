/* M0 验收门 1：稳定子台架 vs 独立状态向量，10,000 组随机 Clifford 线路交叉验证 */

import { StreamPRNG } from '../src/prng.js';
import { StabilizerTableau } from '../src/tableau.js';
import { StateVectorSim } from '../src/sim.js';
import { MATRICES, pauliMul } from '../src/pauli.js';

const N_CASES = Number(process.env.N_CASES || 10000);
const EPS = 1e-9;

function matMul(A, B) {
  const n = A.length, m = B[0].length, k = B.length;
  const out = Array.from({ length: n }, () => Array.from({ length: m }, () => [0, 0]));
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    let r = 0, im = 0;
    for (let t = 0; t < k; t++) {
      const a = A[i][t], b = B[t][j];
      r += a[0] * b[0] - a[1] * b[1];
      im += a[0] * b[1] + a[1] * b[0];
    }
    out[i][j] = [r, im];
  }
  return out;
}
function assertPauliMulTable() {
  const P = MATRICES.PAULI2, W = MATRICES.POW_I;
  const pidx = (a, b) => (a << 1) | b;
  for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++)
    for (let c = 0; c < 2; c++) for (let d = 0; d < 2; d++) {
      const got = pauliMul(BigInt(a), BigInt(b), 0, BigInt(c), BigInt(d), 0);
      const want = matMul(W[got.e], P[pidx(Number(got.x), Number(got.z))]);
      const exact = matMul(P[pidx(a, b)], P[pidx(c, d)]);
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++)
        if (Math.abs(exact[i][j][0] - want[i][j][0]) > 1e-12 ||
            Math.abs(exact[i][j][1] - want[i][j][1]) > 1e-12)
          throw new Error(`Pauli 乘法表错误 @ ${a}${b}*${c}${d}`);
    }
  console.log('  [OK] Pauli 乘法表 16/16 与矩阵一致');
}

function assertGroupIdentities() {
  const rnd = new StreamPRNG(90125, 'group');
  for (let i = 0; i < 200; i++) {
    const n = 4, t = new StabilizerTableau(n);
    const q = rnd.nextInt(n), c = rnd.nextInt(n);
    let t2 = rnd.nextInt(n - 1);
    if (t2 >= c) t2++;
    const key0 = t.canonicalKey();
    t.applyH(q); t.applyH(q);
    if (t.canonicalKey() !== key0) throw new Error('H² ≠ I');
    for (let k = 0; k < 4; k++) t.applyS(q);
    if (t.canonicalKey() !== key0) throw new Error('S⁴ ≠ I');
    t.applyCNOT(c, t2); t.applyCNOT(c, t2);
    if (t.canonicalKey() !== key0) throw new Error('CNOT² ≠ I');
    t.assertValid();
  }
  console.log('  [OK] H²=I / S⁴=I / CNOT²=I / 不变量 200 组');
}

function randomCircuit(rnd) {
  const n = 1 + rnd.nextInt(6);      // 1..6 qubits
  const len = 1 + rnd.nextInt(36);   // 1..36 门
  const instrs = [];
  for (let i = 0; i < len; i++) {
    const op = rnd.nextInt(10);
    if (op < 3) instrs.push({ g: 'H', q: rnd.nextInt(n) });
    else if (op < 5) instrs.push({ g: 'S', q: rnd.nextInt(n) });
    else if (op < 6) instrs.push({ g: 'SDG', q: rnd.nextInt(n) });
    else if (op < 9 && n > 1) {
      const c = rnd.nextInt(n);
      let t = rnd.nextInt(n - 1);
      if (t >= c) t++;
      instrs.push({ g: 'CNOT', c, t });
    } else {
      const mask = (1n << BigInt(n)) - 1n;
      const x = rnd.nextU64() & mask, z = rnd.nextU64() & mask;
      instrs.push({ g: 'M', p: { x, z, e: rnd.nextBit() ? 2 : 0 } });
    }
  }
  return { n, instrs };
}

function runCase(caseIdx, rnd) {
  const { n, instrs } = randomCircuit(rnd);
  const tab = new StabilizerTableau(n);
  const sv = new StateVectorSim(n);
  const shotRnd = new StreamPRNG(caseIdx, 'shots');

  for (const instr of instrs) {
    if (instr.g === 'H') { tab.applyH(instr.q); sv.gate1('H', instr.q); }
    else if (instr.g === 'S') { tab.applyS(instr.q); sv.gate1('S', instr.q); }
    else if (instr.g === 'SDG') { tab.applySDG(instr.q); sv.gate1('SDG', instr.q); }
    else if (instr.g === 'CNOT') { tab.applyCNOT(instr.c, instr.t); sv.cnot(instr.c, instr.t); }
    else if (instr.g === 'M') {
      const r = tab.measure(instr.p, shotRnd);
      sv.measureForced(instr.p.x, instr.p.z, instr.p.e, r);
    }
  }
  tab.assertValid();

  // 枚举全部 4^n 个厄米 Pauli，逐项比对期望值
  const total = 1 << (2 * n);
  for (let idx = 0; idx < total; idx++) {
    const x = idx & ((1 << n) - 1);
    const z = idx >> n;
    const got = tab.expectation({ x: BigInt(x), z: BigInt(z), e: 0 });
    const want = sv.expectation(x, z, 0);
    if (Math.abs(want) > 1e-12 && Math.abs(want) < 1 - 1e-12)
      throw new Error(`状态向量期望值非 ±1/0: ${want}`);
    if (Math.abs(got - want) > EPS) {
      throw new Error(`期望值分叉 case=${caseIdx} n=${n} P(x=${x},z=${z}) tab=${got} sv=${want}`);
    }
  }

  // 态等价判定：同一线路重跑，规范键必须完全一致
  const tab2 = new StabilizerTableau(n);
  const shotRnd2 = new StreamPRNG(caseIdx, 'shots');
  for (const instr of instrs) tab2.apply({ ...instr, prng: shotRnd2 });
  if (tab.canonicalKey() !== tab2.canonicalKey()) throw new Error('规范键不一致');

  return n;
}

console.log(`=== M0 交叉验证：${N_CASES} 组随机 Clifford 线路 ===`);
assertPauliMulTable();
assertGroupIdentities();
const t0 = Date.now();
const rnd = new StreamPRNG(20261230, 'crosscheck');
const histogram = {};
let maxPaulis = 0;
for (let i = 0; i < N_CASES; i++) {
  const n = runCase(i, rnd);
  histogram[n] = (histogram[n] || 0) + 1;
  maxPaulis = Math.max(maxPaulis, 1 << (2 * n));
}
const ms = Date.now() - t0;
console.log(`  [OK] ${N_CASES}/${N_CASES} 组线路全部一致（最大枚举 ${maxPaulis} 个 Pauli）`);
console.log('  qubit 分布:', JSON.stringify(histogram));
console.log(`  耗时: ${(ms / 1000).toFixed(2)}s (${(N_CASES / (ms / 1000)).toFixed(0)} 组/秒)`);
