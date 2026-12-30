/* M0 验收门 2：10,000 次重放零分叉 + 篡改拦截 + 分流 PRNG 隔离 */

import { LoomVM, canonInstr, replay } from '../src/vm.js';
import { StreamPRNG } from '../src/prng.js';

const REPLAY_COUNT = Number(process.env.REPLAY_COUNT || 10000);

function makeCircuit(n, len, seed) {
  const rnd = new StreamPRNG(seed, 'circuit');
  const instrs = [];
  for (let i = 0; i < len; i++) {
    const op = rnd.nextInt(10);
    if (op < 3) instrs.push({ g: 'H', q: rnd.nextInt(n) });
    else if (op < 5) instrs.push({ g: 'S', q: rnd.nextInt(n) });
    else if (op < 6) instrs.push({ g: 'SDG', q: rnd.nextInt(n) });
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
  return instrs;
}

console.log(`=== M0 确定性验证：${REPLAY_COUNT} 次重放 ===`);

// 1) 录制一条含 300 tick、8 qubits、大量测量的复杂录像
const instrs = makeCircuit(8, 300, 20261230);
const vm = new LoomVM({ seed: '0xdecafbad12345678', n: 8 });
vm.run(instrs);
const record = vm.exportRecord(instrs);
record.trace = [...vm.trace];
console.log(`  录像: ${record.ticks} ticks, ${record.n} qubits, 指纹 ${record.expected}`);

// 2) 10,000 次独立重放，逐 tick 比对指纹链
const t0 = Date.now();
for (let i = 0; i < REPLAY_COUNT; i++) {
  const r = replay(record, { verifyTrace: true });
  if (!r.ok) throw new Error(`第 ${i} 次重放分叉: ${r.reason}`);
}
const ms = Date.now() - t0;
console.log(`  [OK] ${REPLAY_COUNT}/${REPLAY_COUNT} 次重放零分叉（含逐 tick 指纹链，${(ms / 1000).toFixed(2)}s）`);

// 3) 篡改检测：单点改动必须被指纹链拦截
let blocked = 0;
for (let i = 0; i < 100; i++) {
  const bad = { ...record, instrs: [...record.instrs] };
  const pos = (i * 7 + 3) % bad.instrs.length;
  const s = bad.instrs[pos];
  if (s.startsWith('M:')) {
    const [g, x, z, e] = s.split(':');
    bad.instrs[pos] = `${g}:${x}:${z}:${(+e + 2) & 3}`;
  } else if (s.startsWith('CNOT:')) {
    const [g, c, t] = s.split(':');
    bad.instrs[pos] = `${g}:${t}:${c}`;
  } else {
    const [g, q] = s.split(':');
    bad.instrs[pos] = g === 'H' ? `S:${q}` : `H:${q}`;
  }
  if (!replay(bad).ok) blocked++;
}
if (blocked !== 100) throw new Error(`篡改拦截不足: ${blocked}/100`);
console.log('  [OK] 100/100 处单点篡改被指纹链拦截');

// 4) 分流 PRNG 隔离：表现层流抽随机数不影响模拟指纹
const vm2 = new LoomVM({ seed: record.seed, n: record.n });
const cosmetic = vm2.prng.stream('cosmetic');
for (let i = 0; i < 100000; i++) cosmetic.nextU64();
vm2.run(record.instrs.map(s => {
  const [g, a, b, c] = s.split(':');
  if (g === 'CNOT') return { g, c: +a, t: +b };
  if (g === 'M') return { g, p: { x: BigInt('0x' + a), z: BigInt('0x' + b), e: +c } };
  return { g, q: +a };
}));
if (vm2.fingerprint() !== record.expected) throw new Error('分流 PRNG 隔离失效');
console.log('  [OK] 表现层 PRNG 流抽 100,000 次，模拟指纹零分叉');

// 5) 规则版本绑定
if (replay({ ...record, ruleVersion: 'loom0-m0.0.9' }).ok) throw new Error('规则版本未绑定');
console.log('  [OK] 规则版本不匹配被拒绝');
