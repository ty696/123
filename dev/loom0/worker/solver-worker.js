/* LOOM-0 · 求解器 / 下界 / 回放校验 Worker 隔离接口
 * 浏览器 ESM Worker：new Worker('worker/solver-worker.js', { type: 'module' })
 * 严禁 import node:*；所有计算与主线程共享同一 M0 内核。
 */

import { solveTarget, exactBFS, beamSolve } from '../src/solver.js';
import { lowerBound } from '../src/invariant.js';
import { replay, parseInstr } from '../src/vm.js';

export function handle(op, payload) {
  switch (op) {
    case 'solve': return solveTarget(payload);
    case 'exactBFS': return exactBFS(payload);
    case 'beamSolve': return beamSolve(payload);
    case 'lowerBound': return lowerBound(payload.key, payload.n, payload.opts || {});
    case 'verifyReplay': return replay(payload.record, payload);
    case 'parseInstr': return parseInstr(payload);
    default: throw new Error('未知操作: ' + op);
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = function (e) {
    const { id, op, payload } = e.data || {};
    try {
      self.postMessage({ id, ok: true, result: handle(op, payload) });
    } catch (err) {
      self.postMessage({ id, ok: false, error: String(err && err.message || err) });
    }
  };
}
