/* M0 性能基准：稳定子台架在不同 qubit 规模下的门吞吐 */

import { LoomVM } from '../src/vm.js';
import { StreamPRNG } from '../src/prng.js';

const GATES = Number(process.env.BENCH_GATES || 1000);
const SIZES = [8, 16, 32, 64];

console.log(`=== LOOM-0 稳定子台架性能基准（每档 ${GATES} 门）===`);
for (const n of SIZES) {
  const rnd = new StreamPRNG(4242, `bench-${n}`);
  const instrs = [];
  for (let i = 0; i < GATES; i++) {
    const op = rnd.nextInt(10);
    if (op < 4) instrs.push({ g: 'H', q: rnd.nextInt(n) });
    else if (op < 6) instrs.push({ g: 'S', q: rnd.nextInt(n) });
    else if (op < 8) instrs.push({ g: 'SDG', q: rnd.nextInt(n) });
    else if (op < 9) {
      const c = rnd.nextInt(n);
      let t = rnd.nextInt(n - 1);
      if (t >= c) t++;
      instrs.push({ g: 'CNOT', c, t });
    } else {
      const x = rnd.nextU64(), z = rnd.nextU64();
      instrs.push({ g: 'M', p: { x, z, e: rnd.nextBit() ? 2 : 0 } });
    }
  }
  const vm = new LoomVM({ seed: 12345, n });
  const t0 = performance.now();
  vm.run(instrs);
  const ms = performance.now() - t0;
  vm.tableau.assertValid();
  console.log(`  n=${String(n).padStart(2)} | ${GATES} 门 | ${ms.toFixed(1).padStart(7)} ms | ${(GATES / (ms / 1000)).toFixed(0).padStart(7)} 门/秒 | 指纹 ${vm.fingerprint().slice(0, 16)}…`);
}
