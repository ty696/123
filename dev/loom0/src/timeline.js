/* LOOM-0 M2 · 时间轴编辑、逐帧诊断与可校验回放链 */
import { StabilizerTableau } from './tableau.js';
import { hash128 } from './fingerprint.js';
import { gateMetrics, instrKey } from './solver.js';

export function cloneInstrs(instrs) { return instrs.map(i => ({ ...i })); }

/* 纯函数时间轴编辑：insert / remove / move / replace */
export function editTimeline(instrs, ops) {
  let arr = cloneInstrs(instrs);
  for (const op of ops) {
    switch (op.op) {
      case 'insert':
        if (op.index < 0 || op.index > arr.length) throw new Error('insert 索引越界');
        arr.splice(op.index, 0, { ...op.instr });
        break;
      case 'remove':
        if (op.index < 0 || op.index >= arr.length) throw new Error('remove 索引越界');
        arr.splice(op.index, 1);
        break;
      case 'move': {
        if (op.from < 0 || op.from >= arr.length || op.to < 0 || op.to >= arr.length)
          throw new Error('move 索引越界');
        const [it] = arr.splice(op.from, 1);
        arr.splice(op.to, 0, it);
        break;
      }
      case 'replace':
        if (op.index < 0 || op.index >= arr.length) throw new Error('replace 索引越界');
        arr[op.index] = { ...op.instr };
        break;
      default:
        throw new Error('未知编辑操作: ' + op.op);
    }
  }
  return arr;
}

function genSet(key) {
  return new Set(String(key).split(';').filter(Boolean));
}

/* 生成元对称差大小：衡量与目标态的“距离”代理指标（单调不保证，但每步确定） */
export function keyDistance(keyA, keyB) {
  const a = genSet(keyA), b = genSet(keyB);
  let d = 0;
  for (const x of a) if (!b.has(x)) d++;
  for (const y of b) if (!a.has(y)) d++;
  return d;
}

export function stepDiagnosis(n, instrs, targetKey) {
  const tab = new StabilizerTableau(n);
  const steps = [{
    step: 0, instr: null, key: tab.canonicalKey(), isTarget: targetKey !== undefined && tab.canonicalKey() === targetKey,
    distance: targetKey !== undefined ? keyDistance(tab.canonicalKey(), targetKey) : 0, metrics: gateMetrics([], n)
  }];
  for (let i = 0; i < instrs.length; i++) {
    tab.apply(instrs[i]);
    const key = tab.canonicalKey();
    const done = instrs.slice(0, i + 1);
    steps.push({
      step: i + 1, instr: { ...instrs[i] }, key,
      isTarget: targetKey !== undefined && key === targetKey,
      distance: targetKey !== undefined ? keyDistance(key, targetKey) : 0,
      metrics: gateMetrics(done, n)
    });
  }
  return steps;
}

/* 回放链：chain_i = H(chain_{i-1} | i | instrKey | canonicalKey) */
export function replayChain(n, instrs) {
  const tab = new StabilizerTableau(n);
  const steps = [];
  let chain = hash128('LOOM0-TIMELINE|' + n);
  steps.push({ step: 0, instr: null, chain });
  for (let i = 0; i < instrs.length; i++) {
    tab.apply(instrs[i]);
    chain = hash128(chain + '|' + i + '|' + instrKey(instrs[i]) + '|' + tab.canonicalKey());
    steps.push({ step: i + 1, instr: cloneInstrs([instrs[i]])[0], chain });
  }
  return { n, count: instrs.length, finalKey: tab.canonicalKey(), steps };
}

export function verifyReplayChain(chainObj, expectedInstrs) {
  const calc = replayChain(chainObj.n, expectedInstrs);
  if (calc.count !== chainObj.count || calc.steps.length !== chainObj.steps.length) {
    return { ok: false, reason: '步数不一致', divergeAt: Math.min(calc.count, chainObj.count) };
  }
  for (let i = 0; i < calc.steps.length; i++) {
    if (calc.steps[i].chain !== chainObj.steps[i].chain) {
      return { ok: false, reason: '第 ' + i + ' 步指纹不一致', divergeAt: i };
    }
  }
  return { ok: true, finalKey: calc.finalKey };
}
