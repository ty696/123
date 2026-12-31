/* LOOM-0 可玩客户端 · 量子线路舞台（纯 SVG 字符串渲染，事件委托由 app.js 处理）
 * 步骤按全局时间列排布：第 i 道门占第 i 列；CNOT 跨控制位/目标位两行。
 */
export const STAGE = { padL: 74, padR: 26, padT: 32, rowH: 56, colW: 56, padB: 28 };
const GLYPH = { H: 'H', S: 'S', SDG: 'S†' };

export function gateShort(ins) {
  if (!ins) return '';
  return ins.g === 'CNOT' ? `CNOT ${ins.c}→${ins.t}` : `${ins.g} q${ins.q}`;
}

export function renderStage({ n, instrs, viewStep, tool, cnotControl, maxInstrs = 32, freshIndex = null }) {
  const { padL, padR, padT, rowH, colW, padB } = STAGE;
  const cols = Math.max(6, instrs.length + 2);
  const W = padL + cols * colW + padR;
  const H = padT + n * rowH + padB;
  const yOf = (q) => padT + q * rowH + rowH / 2;
  const xOf = (i) => padL + i * colW + colW / 2;
  const last = instrs.length - 1;

  let rows = '';
  for (let q = 0; q < n; q++) {
    const y = yOf(q);
    rows += `<rect class="wire-hit" data-q="${q}" x="0" y="${(y - rowH / 2).toFixed(1)}" width="${W}" height="${rowH}" fill="transparent"/>`;
  }
  if (cnotControl !== null && cnotControl !== undefined) {
    const y = yOf(cnotControl);
    rows += `<rect class="ctl-row" x="8" y="${(y - rowH / 2 + 5).toFixed(1)}" width="${W - 16}" height="${rowH - 10}" rx="12"/>`;
  }

  let wires = '';
  for (let q = 0; q < n; q++) {
    const y = yOf(q);
    wires += `<line class="wire" x1="${padL - 22}" y1="${y}" x2="${W - 12}" y2="${y}"/>`;
    wires += `<text class="qlabel${cnotControl === q ? ' ctl' : ''}" x="14" y="${y + 5}">q${q}</text>`;
  }

  let slot = '';
  if (tool && instrs.length < maxInstrs) {
    const cx = xOf(instrs.length);
    slot = `<rect class="slot-col" x="${(cx - 18).toFixed(1)}" y="${padT + 6}" width="36" height="${n * rowH - 12}" rx="11"/>` +
      `<text class="slot-plus" x="${cx}" y="${padT + rowH / 2 + 5}">+</text>`;
  }

  let gates = '';
  instrs.forEach((ins, i) => {
    const cx = xOf(i);
    const dim = i >= viewStep ? ' dim' : '';
    const fresh = i === freshIndex ? ' fresh' : '';
    const title = i === last ? '点击撤下最后一道门' : `第 ${i + 1} 步：点击回看`;
    if (ins.g === 'CNOT') {
      const y1 = yOf(ins.c), y2 = yOf(ins.t);
      const top = Math.min(y1, y2), bot = Math.max(y1, y2);
      gates += `<g class="gate gate-CNOT${dim}${fresh}" data-step="${i}">
        <title>${title}</title>
        <line class="cnot-line" x1="${cx}" y1="${y1}" x2="${cx}" y2="${y2}"/>
        <circle class="cnot-ctl" cx="${cx}" cy="${y1}" r="5.5"/>
        <circle class="cnot-tgt" cx="${cx}" cy="${y2}" r="13"/>
        <line class="cnot-plus" x1="${cx - 13}" y1="${y2}" x2="${cx + 13}" y2="${y2}"/>
        <line class="cnot-plus" x1="${cx}" y1="${y2 - 13}" x2="${cx}" y2="${y2 + 13}"/>
        <rect class="gate-hit" x="${cx - 20}" y="${top - 20}" width="40" height="${bot - top + 40}"/>
      </g>`;
    } else {
      const y = yOf(ins.q);
      gates += `<g class="gate gate-${ins.g}${dim}${fresh}" data-step="${i}">
        <title>${title}</title>
        <rect class="gate-box" x="${cx - 18}" y="${y - 17}" width="36" height="34" rx="10"/>
        <text class="gate-text" x="${cx}" y="${y + 5}">${GLYPH[ins.g] || ins.g}</text>
      </g>`;
    }
  });

  let nums = '';
  instrs.forEach((_, i) => { nums += `<text class="stepno" x="${xOf(i)}" y="${H - 8}">${i + 1}</text>`; });

  let cursor = '';
  if (viewStep < instrs.length) {
    const x = padL + viewStep * colW;
    cursor = `<line class="view-cursor" x1="${x}" y1="${padT - 8}" x2="${x}" y2="${H - 18}"/>` +
      `<text class="view-label" x="${Math.min(x, W - 54)}" y="${padT - 15}">回看 · 第 ${viewStep} 步后</text>`;
  }

  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="量子线路舞台：${n} 个比特，${instrs.length} 步">
    ${rows}${wires}${slot}${gates}${nums}${cursor}
  </svg>`;
}
