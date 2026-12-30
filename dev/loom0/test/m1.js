/* M1 验收门：约束关卡生成、可解性证明、下界证书、Worker 隔离
 * 通过条件：30 关全部具备精确最短解证明 + 可复算下界证书 + M0 VM 回放验证 + 篡改拦截；
 *           生成总耗时 ≤ 15s，单关精确求解 ≤ 2000ms。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCampaign, generateLevel, TIERS } from '../src/designer.js';
import { validateLevel, judgeSolution, levelHash } from '../src/level.js';
import { lowerBound, verifyLowerBound } from '../src/invariant.js';
import { LoomVM, replay } from '../src/vm.js';
import { exactBFS, gateMetrics } from '../src/solver.js';
import { handle } from '../worker/solver-worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MASTER = 20261230;
const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };

console.log('=== LOOM-0 M1 验收门 ===');
const t0 = Date.now();
const levels = generateCampaign({ count: 30, masterSeed: MASTER });
const genMs = Date.now() - t0;
console.log(`  批生成 30 关: ${genMs} ms`);
check(levels.length === 30, '关卡数不等于 30');
check(genMs <= 15000, `生成耗时 ${genMs}ms 超出 15s 预算`);

const perTier = new Map();
let maxSolveMs = 0, maxStates = 0, tamperBlocked = 0, tamperTotal = 0;
let strictTamperBlocked = 0, strictTamperTotal = 0;

for (const lv of levels) {
  const v = validateLevel(lv);
  check(v.ok, `L${lv.id} schema 非法: ${v.errs.join(',')}`);
  check(lv.hash === levelHash(lv), `L${lv.id} 哈希不匹配`);

  // 1) 解析下界证书可复算且不与参考解矛盾
  const cert = lv.proof.analytic;
  const metrics = lv.proof.reference.metrics;
  const cv = verifyLowerBound(cert, { ...metrics, n: lv.n });
  check(cv.ok, `L${lv.id} 下界证书失败: ${cv.reason || ''}`);
  check(cert.minGates <= lv.proof.exactOptimal.optimalGates, `L${lv.id} 下界高于最优解`);

  // 2) 精确最短解证明（独立复跑一次 BFS）
  const ts = Date.now();
  const bfs = exactBFS({ n: lv.n, targetKey: lv.targetKey, gateSet: lv.gateSet, maxDepth: lv.budget.maxGates });
  const solveMs = Date.now() - ts;
  maxSolveMs = Math.max(maxSolveMs, solveMs);
  maxStates = Math.max(maxStates, bfs.explored);
  check(bfs.provenOptimal, `L${lv.id} 精确搜索未能证明最优`);
  check(bfs.optimalGates === lv.proof.exactOptimal.optimalGates, `L${lv.id} 最优门数复算不一致`);
  check(solveMs <= 2000, `L${lv.id} 单关求解 ${solveMs}ms 超出 2s 预算`);

  // 3) 参考解经 M0 VM 回放校验
  const ref = lv.proof.reference.instrs;
  const vm = new LoomVM({ seed: lv.seed, n: lv.n });
  vm.run(ref);
  const record = vm.exportRecord(ref);
  check(vm.tableau.canonicalKey() === lv.targetKey, `L${lv.id} 参考解末态不等于目标态`);
  check(record.expected === lv.proof.reference.vmFingerprint, `L${lv.id} 指纹与记录不符`);
  check(replay(record).ok, `L${lv.id} 回放校验失败`);
  check(gateMetrics(ref, lv.n).gates === bfs.optimalGates, `L${lv.id} 参考解不是最短解`);

  // 4) 判定器接受参考解，拒绝单点篡改
  const judged = judgeSolution(lv, ref, o => new LoomVM(o));
  check(judged.ok, `L${lv.id} 判定器拒绝合法参考解: ${judged.reason}`);
  const mutated = ref.map(x => ({ ...x }));
  if (mutated.length) {
    const last = mutated[mutated.length - 1];
    if (last.g === 'CNOT') last.t = (last.t + 1) % lv.n === last.c ? (last.t + 2) % lv.n : (last.t + 1) % lv.n;
    else last.q = (last.q + 1) % lv.n;
    tamperTotal++;
    if (!judgeSolution(lv, mutated, o => new LoomVM(o)).ok) tamperBlocked++;
  }
  // 严格篡改：注入额外 H 门（必然改变态或超出预算），要求 100% 拦截
  strictTamperTotal++;
  const injected = [...ref, { g: 'H', q: 0 }];
  if (!judgeSolution(lv, injected, o => new LoomVM(o)).ok) strictTamperBlocked++;

  // 5) Worker 协议同源调用
  const wLb = handle('lowerBound', { key: lv.targetKey, n: lv.n });
  check(wLb.minGates === cert.minGates, `L${lv.id} Worker 下界与证书不一致`);
  const wReplay = handle('verifyReplay', { record });
  check(wReplay.ok, `L${lv.id} Worker 回放校验失败`);

  const list = perTier.get(lv.tier) || [];
  list.push(bfs.optimalGates);
  perTier.set(lv.tier, list);
}

// 6) 难度曲线按层非递减
const tierMeans = [...perTier.entries()].sort((a, b) => a[0] - b[0])
  .map(([t, arr]) => ({ tier: t, mean: arr.reduce((a, b) => a + b, 0) / arr.length }));
for (let i = 1; i < tierMeans.length; i++)
  check(tierMeans[i].mean >= tierMeans[i - 1].mean,
    `难度曲线倒挂: tier ${tierMeans[i - 1].tier}(${tierMeans[i - 1].mean.toFixed(2)}) -> ${tierMeans[i].tier}(${tierMeans[i].mean.toFixed(2)})`);

// 7) 确定性复现：同 seed 同规格必得同关卡
const spec = TIERS[4];
const a = generateLevel(spec, 23, MASTER);
const b = generateLevel(spec, 23, MASTER);
check(a.hash === b.hash && a.targetKey === b.targetKey, '关卡生成不可复现');

// 8) Worker 隔离静态检查
const workerSrc = fs.readFileSync(path.join(ROOT, 'worker', 'solver-worker.js'), 'utf8');
check(!/from\s+['"]node:|require\s*\(/.test(workerSrc), 'Worker 存在 Node I/O 耦合');
check(!/\bMath\.random\b|\bDate\.now\b/.test(workerSrc), 'Worker 存在非确定性源');

// 固化关卡池
const dir = path.join(ROOT, 'data');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'campaign.json'), JSON.stringify({
  masterSeed: MASTER, generatedBy: 'loom0-m1', count: levels.length, levels
}, null, 1));

console.log(`  单关精确求解峰值: ${maxSolveMs} ms | 最大探索状态: ${maxStates}`);
console.log(`  单点变异拦截: ${tamperBlocked}/${tamperTotal}（其余为等价线路变异）`);
console.log(`  严格注入拦截: ${strictTamperBlocked}/${strictTamperTotal}`);
check(strictTamperBlocked === strictTamperTotal, '严格篡改未 100% 拦截');
console.log('  难度曲线(各层平均最优门数):', tierMeans.map(x => `T${x.tier}=${x.mean.toFixed(1)}`).join(' '));
console.log(`  关卡池已固化: data/campaign.json`);
if (fails.length) {
  console.log(`  [FAIL] ${fails.length} 项未通过:`);
  fails.forEach(f => console.log('    ' + f));
  process.exit(1);
}
console.log('  [PASS] 30/30 关具备可证明最优解 + 可复算下界 + 回放校验 + Worker 同源');
