/* LOOM-0 可玩客户端 · 量子态视图（布洛赫表盘 + 纠缠关系 + 稳定子标签）
 * 数据全部来自内核 visual.js，视图层零副作用、纯函数拼装 HTML/SVG 字符串。
 */
import { StabilizerTableau } from '../kernel/tableau.js';
import { blochAll, entanglementGraph, stabilizerLabels } from '../kernel/visual.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function blochName(b) {
  if (b.x === 0 && b.y === 0 && b.z === 0) return '混合';
  if (b.z === 1) return '|0⟩';
  if (b.z === -1) return '|1⟩';
  if (b.x === 1) return '|+⟩';
  if (b.x === -1) return '|−⟩';
  if (b.y === 1) return '|+i⟩';
  if (b.y === -1) return '|−i⟩';
  return '混合';
}

function dialSvg(b) {
  const R = 30;
  const mixed = b.x === 0 && b.y === 0 && b.z === 0;
  const ax = 0.866 * R * 0.72, ay = 0.5 * R * 0.72;
  const lx = 0.866 * R, ly = 0.5 * R;
  const px = 0.866 * (b.x - b.y) * R * 0.74;
  const py = (0.5 * (b.x + b.y) - b.z) * R * 0.74;
  return `<svg class="dial" viewBox="-46 -46 92 92" role="img" aria-label="布洛赫向量">
    <circle class="dial-ring" cx="0" cy="0" r="${R}"/>
    <line class="dial-axis" x1="${-ax}" y1="${-ay}" x2="${ax}" y2="${ay}"/>
    <line class="dial-axis" x1="${-ax}" y1="${ay}" x2="${ax}" y2="${-ay}"/>
    <line class="dial-axis" x1="0" y1="${-R * 0.8}" x2="0" y2="${R * 0.8}"/>
    <text class="dial-axlabel" x="${lx + 3}" y="${ly + 6}">X</text>
    <text class="dial-axlabel" x="${-lx - 3}" y="${ly + 6}">Y</text>
    <text class="dial-axlabel" x="0" y="${-R - 3}">Z</text>
    ${mixed
      ? '<circle class="dial-mixed" cx="0" cy="0" r="11"/><text class="dial-mixed-label" x="0" y="3.5">混合</text>'
      : `<line class="dial-vec" x1="0" y1="0" x2="${px.toFixed(2)}" y2="${py.toFixed(2)}"/><circle class="dial-dot" cx="${px.toFixed(2)}" cy="${py.toFixed(2)}" r="3.6"/>`}
  </svg>`;
}

/* opts: { banner, note, title } */
export function renderStateView(tab, opts = {}) {
  const bloch = blochAll(tab);
  const graph = entanglementGraph(tab);
  const labels = stabilizerLabels(tab);
  const cards = bloch.map((b) => {
    const name = blochName(b);
    const mixed = name === '混合';
    return `<div class="qcard${mixed ? ' mixed' : ''}">
      <div class="qcard-head"><span class="qname">q${b.q}</span><span class="qstate">${name}</span></div>
      ${dialSvg(b)}
      <div class="qvec">(${b.x}, ${b.y}, ${b.z})</div>
    </div>`;
  }).join('');
  const edges = graph.edges.map(([a, b]) => `<span class="ent-chip">q${a} ⇄ q${b} 纠缠</span>`).join('');
  const soft = (graph.mixed || []).map(([a, b]) => `<span class="ent-chip soft">q${a} · q${b} 关联</span>`).join('');
  const title = opts.title || '当前稳定子生成元';
  return `
    ${opts.banner || ''}
    <div class="qgrid">${cards}</div>
    ${edges || soft ? `<div class="ent-row">${edges}${soft}</div>` : ''}
    <div class="stab-block">
      <div class="stab-title">${esc(title)}</div>
      <div class="stab-list">${labels.map((s) => `<span class="stab-chip">${esc(s)}</span>`).join('')}</div>
    </div>
    ${opts.note ? `<div class="state-note">${opts.note}</div>` : ''}
  `;
}

export function renderTargetView(level, opts = {}) {
  const target = StabilizerTableau.fromCanonicalKey(level.targetKey, level.n);
  const body = renderStateView(target, {
    title: '目标态 · 稳定子生成元',
    banner: opts.banner || '',
    note: `预算：门数 ≤ ${level.budget.maxGates} · 相干 ≤ ${level.budget.coherence} · 周期 ≤ ${level.budget.maxDepth}。`
  });
  return body.replace('class="stab-block"', 'class="stab-block target"');
}
