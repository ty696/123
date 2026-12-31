/* C-LOOM0 内核语义已知答案测试（修订版）：以手推/态矢量双重确认的量子力学结果为基准
 * 澄清记录：M 门确定性路径返回本征值 ±1；H·S·H|0⟩ = |−i⟩（布洛赫 (0,-1,0)）。
 * 全量独立交叉验证见 C-LOOM0-内核态矢量交叉验证.mjs（591/591）。
 */
import { StabilizerTableau } from '../loom0/src/tableau.js';
import { blochAll, entanglementGraph, stabilizerLabels } from '../loom0/src/visual.js';

let fails = 0;
const t = (name, cond, got = '') => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' | got=' + JSON.stringify(got)));
  if (!cond) fails++;
};
const run = (instrs, n = 2) => { const tab = new StabilizerTableau(n); for (const i of instrs) tab.apply(i); return tab; };
const b = (tab, q) => { const { x, y, z } = blochAll(tab)[q]; return { x, y, z }; };
const eq = (a, e) => a.x === e[0] && a.y === e[1] && a.z === e[2];

/* 1：|0⟩ + H → |+⟩ (1,0,0) */
t('H|0⟩=|+⟩', eq(b(run([{ g: 'H', q: 0 }]), 0), [1, 0, 0]), b(run([{ g: 'H', q: 0 }]), 0));
/* 2/3：相位门对 |0⟩ 不变 */
t('S|0⟩=|0⟩', eq(b(run([{ g: 'S', q: 0 }]), 0), [0, 0, 1]), b(run([{ g: 'S', q: 0 }]), 0));
t('SDG|0⟩=|0⟩', eq(b(run([{ g: 'SDG', q: 0 }]), 0), [0, 0, 1]), b(run([{ g: 'SDG', q: 0 }]), 0));
/* 4：CNOT|00⟩=|00⟩ 直积无纠缠 */
let g = entanglementGraph(run([{ g: 'CNOT', c: 0, t: 1 }]));
t('CNOT|00⟩ 无纠缠', g.edges.length === 0, g);
/* 5：Bell 态混合 + 纠缠边 + 稳定子 XX/ZZ */
let tab = run([{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }]);
g = entanglementGraph(tab);
t('Bell 两 qubit 混合', eq(b(tab, 0), [0, 0, 0]) && eq(b(tab, 1), [0, 0, 0]), blochAll(tab));
t('Bell 纠缠边 (0,1)', JSON.stringify(g.edges) === '[[0,1]]', g.edges);
t('Bell 稳定子含 XX/ZZ', ['XX', 'ZZ'].every(s => stabilizerLabels(tab).some(l => l.includes(s))), stabilizerLabels(tab));
/* 6：H0,CNOT(0→1),H1 序列平方 → |+⟩|+⟩（态矢量法确认） */
tab = run([{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'H', q: 1 },
  { g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'H', q: 1 }]);
t('序列平方 → |+⟩|+⟩', eq(b(tab, 0), [1, 0, 0]) && eq(b(tab, 1), [1, 0, 0]), blochAll(tab));
/* 7：H·S·H|0⟩ = |−i⟩ (0,-1,0)；HS|0⟩=|+i⟩ (0,1,0) */
t('H,S → |+i⟩', eq(b(run([{ g: 'H', q: 0 }, { g: 'S', q: 0 }]), 0), [0, 1, 0]), b(run([{ g: 'H', q: 0 }, { g: 'S', q: 0 }]), 0));
t('H,S,H → |−i⟩', eq(b(run([{ g: 'H', q: 0 }, { g: 'S', q: 0 }, { g: 'H', q: 0 }]), 0), [0, -1, 0]),
  b(run([{ g: 'H', q: 0 }, { g: 'S', q: 0 }, { g: 'H', q: 0 }]), 0));
/* 8：|0⟩ 测 Z 本征值确定 +1（M 返回本征值 ±1，非比特） */
tab = new StabilizerTableau(1);
const out = tab.apply({ g: 'M', p: { x: 0n, z: 1n, e: 0 } });
t('|0⟩ 测 Z 本征值 +1', out === 1, out);

console.log(fails === 0 ? '\n=== 语义已知答案全部通过 ===' : `\n=== ${fails} 项失败 ===`);
process.exit(fails === 0 ? 0 : 1);
