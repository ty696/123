/* LOOM-0 · 固定 tick 确定性虚拟机与回放校验
 * 纯 step(state, input) 语义；规则版本、分流 PRNG、128-bit 指纹链共同构成防篡改成绩基础。
 * 与 LOOM-0 / NOVA 共享的「可验证智能体引擎」底座同源。
 */

import { PRNGHub } from './prng.js';
import { FingerprintChain, hash128, RULE_VERSION } from './fingerprint.js';
import { StabilizerTableau } from './tableau.js';

export function canonInstr(instr) {
  if (instr.g === 'CNOT') return `CNOT:${instr.c}:${instr.t}`;
  if (instr.g === 'M') return `M:${instr.p.x.toString(16)}:${instr.p.z.toString(16)}:${instr.p.e}`;
  return `${instr.g}:${instr.q}`;
}

/* 只有显式登记在 SIM_STREAMS 中的流才参与模拟与指纹；
 * 表现层 / 视觉噪声等装饰流即使大量抽取随机数，也必须零影响。 */
export const SIM_STREAMS = ['measure'];

export class LoomVM {
  constructor({ seed, n }) {
    this.ruleVersion = RULE_VERSION;
    this.seed = BigInt(seed);
    this.n = n;
    this.prng = new PRNGHub(this.seed);
    this.tableau = new StabilizerTableau(n);
    this.tick = 0;
    this.chain = new FingerprintChain();
    this.trace = [];
  }
  step(instr) {
    const inputHash = hash128(canonInstr(instr));
    const outcome = this.tableau.apply({ ...instr, prng: this.prng.stream('measure') });
    this.tick++;
    const simState = SIM_STREAMS.map(k => `${k}=${this.prng.stream(k).snapshot()}`).join('|');
    const stateHash = hash128(this.tick + '|' + this.tableau.serialize() + '|' + simState);
    const digest = this.chain.append(this.tick, stateHash, inputHash);
    this.trace.push(digest);
    return { tick: this.tick, outcome, digest };
  }
  run(instrs) {
    const outcomes = [];
    for (const instr of instrs) outcomes.push(this.step(instr).outcome);
    return outcomes;
  }
  fingerprint() { return this.chain.digest; }
  exportRecord(instrs) {
    return {
      ruleVersion: this.ruleVersion, seed: this.seed.toString(), n: this.n,
      instrs: instrs.map(canonInstr), expected: this.fingerprint(), ticks: this.tick
    };
  }
}

/* 从规范化指令串还原为可执行指令 */
export function parseInstr(s) {
  const [g, a, b, c] = s.split(':');
  if (g === 'CNOT') return { g, c: +a, t: +b };
  if (g === 'M') return { g, p: { x: BigInt('0x' + a), z: BigInt('0x' + b), e: +c } };
  return { g, q: +a };
}

export function replay(record, { verifyTrace = false } = {}) {
  if (record.ruleVersion !== RULE_VERSION) return { ok: false, reason: 'ruleVersion' };
  const vm = new LoomVM({ seed: record.seed, n: record.n });
  const instrs = record.instrs.map(parseInstr);
  vm.run(instrs);
  if (vm.fingerprint() !== record.expected) return { ok: false, reason: 'fingerprint' };
  if (verifyTrace && record.trace && (record.trace.length !== vm.trace.length ||
      record.trace.some((v, i) => v !== vm.trace[i]))) return { ok: false, reason: 'trace' };
  return { ok: true, ticks: vm.tick, fingerprint: vm.fingerprint() };
}
