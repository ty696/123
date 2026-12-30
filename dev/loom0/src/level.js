/* LOOM-0 · 关卡 Schema、规范化与哈希
 * 关卡哈希绑定规则版本、比特数、目标态、门集与预算，供回放校验与成绩榜使用。
 */

import { hash128, RULE_VERSION } from './fingerprint.js';
import { gateMetrics } from './solver.js';

export const LEVEL_SCHEMA_VERSION = 1;

export function levelHash(level) {
  return hash128([
    RULE_VERSION,
    LEVEL_SCHEMA_VERSION,
    level.n,
    level.targetKey,
    [...level.gateSet].sort().join(','),
    level.budget.maxGates,
    level.budget.coherence,
    level.budget.maxDepth
  ].join('|'));
}

export function validateLevel(level) {
  const errs = [];
  if (level.schemaVersion !== LEVEL_SCHEMA_VERSION) errs.push('schemaVersion 不匹配');
  if (!Number.isInteger(level.n) || level.n < 2 || level.n > 8) errs.push('n 越界');
  if (!level.targetKey || typeof level.targetKey !== 'string') errs.push('缺少 targetKey');
  if (!Array.isArray(level.gateSet) || !level.gateSet.length) errs.push('缺少 gateSet');
  const b = level.budget || {};
  if (!Number.isInteger(b.maxGates) || b.maxGates < 1) errs.push('maxGates 非法');
  if (!Number.isInteger(b.coherence) || b.coherence < 1) errs.push('coherence 非法');
  if (!Number.isInteger(b.maxDepth) || b.maxDepth < 1) errs.push('maxDepth 非法');
  if (!level.proof || level.proof.type !== 'proven-lower-bound') errs.push('缺少下界证书');
  if (!level.proof.reference || !Array.isArray(level.proof.reference.instrs)) errs.push('缺少参考解');
  return { ok: errs.length === 0, errs };
}

/* 校验任意玩家解：门集合法、预算合规、末态规范键等价、VM 指纹可复算 */
export function judgeSolution(level, instrs, vmFactory) {
  const allowed = new Set(level.gateSet);
  for (const instr of instrs) {
    if (!allowed.has(instr.g)) return { ok: false, reason: '非法门: ' + instr.g };
    if (instr.g === 'CNOT') {
      if (instr.c < 0 || instr.t < 0 || instr.c >= level.n || instr.t >= level.n || instr.c === instr.t)
        return { ok: false, reason: '非法 CNOT' };
    } else if (instr.q < 0 || instr.q >= level.n) return { ok: false, reason: '非法 qubit' };
  }
  const vm = vmFactory({ seed: level.seed, n: level.n });
  vm.run(instrs);
  const finalKey = vm.tableau.canonicalKey();
  if (finalKey !== level.targetKey) return { ok: false, reason: '目标态未达成', finalKey };
  const record = vm.exportRecord(instrs);
  const m = gateMetrics(instrs, level.n);
  if (m.gates > level.budget.maxGates) return { ok: false, reason: '超出门数预算' };
  if (m.coherence > level.budget.coherence) return { ok: false, reason: '超出相干预算' };
  if (m.depth > level.budget.maxDepth) return { ok: false, reason: '超出周期(深度)预算' };
  return { ok: true, fingerprint: record.expected, metrics: m };
}
