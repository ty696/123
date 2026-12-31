/* LOOM-0 可玩客户端 · 玩家工坊（自制关卡 / 分享码 / 社区）
 * 复用内核 M2 编辑器（createCustomLevel / encodeLevelShare / decodeLevelShare），
 * 分享码的校验位、规则版本、下界证书复核全部由内核完成，客户端不自行放宽。
 */
import { createCustomLevel, encodeLevelShare, decodeLevelShare } from '../kernel/editor.js';

export const GATE_LABELS = { H: 'H · 阿达玛', S: 'S · 相位', SDG: 'S† · 逆相位', CNOT: 'CNOT · 受控非' };
export const MAX_REF = 24;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const gateText = (g) => (g === 'SDG' ? 'S†' : g);

export function instrLabel(ins) {
  if (!ins) return '';
  return ins.g === 'CNOT' ? `CNOT q${ins.c}→q${ins.t}` : `${gateText(ins.g)} q${ins.q}`;
}

export function normalizeDraft(ws) {
  const n = Math.max(2, Math.min(4, Number(ws.n) || 2));
  const d = ws.draft || {};
  const gate = Object.prototype.hasOwnProperty.call(GATE_LABELS, d.gate) ? d.gate : 'H';
  const clampQ = (v) => Math.max(0, Math.min(n - 1, Number(v) || 0));
  const q = clampQ(d.q);
  const c = clampQ(d.c);
  let t = clampQ(d.t);
  if (n > 1 && t === c) t = (c + 1) % n;
  ws.n = n;
  ws.draft = { gate, q, c, t };
  return ws.draft;
}

const SAFE_NAME_RE = /^[^\u0000-\u001f\u007f<>]*$/;

export function buildShare(ws) {
  const ref = Array.isArray(ws.ref) ? ws.ref : [];
  if (!ref.length) return { ok: false, error: '先往参考解里加至少一道门：目标态由参考解正向决定。' };
  const name = String(ws.name || '').trim().slice(0, 40) || '未命名关卡';
  if (!SAFE_NAME_RE.test(name)) return { ok: false, error: '关卡名称不能含尖括号或控制字符。' };
  const slack = Math.max(0, Math.min(8, Math.floor(Number(ws.slack) || 0)));
  try {
    const level = createCustomLevel({
      n: Math.max(2, Math.min(4, Number(ws.n) || 2)),
      gateSet: [...new Set(ref.map((i) => i.g))],
      referenceInstrs: ref.map((i) => ({ ...i })),
      slack: { gates: slack, coherence: slack, depth: slack },
      name,
      seed: 'ugc'
    });
    const code = encodeLevelShare(level);
    return { ok: true, code, level };
  } catch (e) {
    return { ok: false, error: '生成失败：' + String((e && e.message) || e) };
  }
}

export function parseShare(code) {
  const c = String(code || '').trim();
  if (!c) return { ok: false, error: '先粘贴分享码。' };
  try {
    return { ok: true, code: c, level: decodeLevelShare(c) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ── 渲染 ── */
export function renderWorkshop(ws, { playerId = '' } = {}) {
  const tabs = [['make', '① 造关'], ['import', '② 分享码'], ['community', '③ 社区']];
  const tabHtml = tabs.map(([id, label]) =>
    `<button class="${ws.tab === id ? 'on' : ''}" data-act="ws-tab" data-tab="${id}">${label}</button>`).join('');
  const body = ws.tab === 'make' ? makeHtml(ws) : ws.tab === 'import' ? importHtml(ws) : communityHtml(ws);
  return `<header class="topbar">
      <button class="btn ghost" data-act="home">← 首页</button>
      <div class="level-title">
        <span class="lid">UGC</span>
        <div><h2>玩家工坊</h2><span class="sub">用参考解造一关 · 生成分享码 · 发布/试玩社区关卡</span></div>
      </div>
      <div class="top-actions"><span class="ws-player">织者 ${esc(playerId)}</span></div>
    </header>
    <div class="ws-shell">
      <div class="tabs ws-tabs">${tabHtml}</div>
      <div class="ws-body">${body}</div>
    </div>`;
}

function makeHtml(ws) {
  const d = normalizeDraft(ws);
  const n = ws.n;
  const opt = (v, cur, label) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${esc(label)}</option>`;
  const range = Array.from({ length: n }, (_, i) => i);
  const qOpts = range.map((i) => opt(i, d.q, 'q' + i)).join('');
  const cOpts = range.map((i) => opt(i, d.c, 'q' + i)).join('');
  const tOpts = range.map((i) => opt(i, d.t, 'q' + i)).join('');
  const gateOpts = Object.keys(GATE_LABELS).map((g) => opt(g, d.gate, GATE_LABELS[g])).join('');
  const refHtml = ws.ref.length
    ? ws.ref.map((ins, i) => `<span class="ws-chip"><i>${i + 1}</i>${esc(instrLabel(ins))}</span>`).join('')
    : '<span class="ws-empty">还没有参考解：加一道门，目标态就由它决定。</span>';
  const b = ws.built;
  const builtHtml = b
    ? `<div class="ws-result">
        <div class="ws-result-head">分享码已生成 <span class="mono">${b.code.length} 字符</span></div>
        <textarea id="ws-code-out" class="ws-code mono" readonly rows="3" aria-label="分享码">${esc(b.code)}</textarea>
        <div class="ws-meta">
          <span>par <b>${b.level.proof.reference.metrics.gates}</b> 门</span>
          <span>预算：门 ${b.level.budget.maxGates} / 相干 ${b.level.budget.coherence} / 周期 ${b.level.budget.maxDepth}</span>
          <span>${b.level.n} 比特 · ${b.level.gateSet.map(gateText).join(' ')}</span>
        </div>
        <div class="ws-actions">
          <button class="btn" data-act="ws-copy">复制分享码</button>
          <button class="btn primary" data-act="ws-play-built">▶ 试玩这一关</button>
        </div>
        <div class="ws-publish">
          <div class="ws-subhead">发布到社区（可选，需要联网）</div>
          <div class="ws-row">
            <label>作者 <input id="ws-author" maxlength="24" value="${esc(ws.publish.author || '')}" placeholder="你的昵称" autocomplete="off"></label>
            <label>标题（可选，默认用关卡名） <input id="ws-title" maxlength="40" value="${esc(ws.publish.title || '')}" placeholder="留空则用关卡名称" autocomplete="off"></label>
            <label>标签（逗号分隔，最多 5 个） <input id="ws-tags" maxlength="80" value="${esc(ws.publish.tags || '')}" placeholder="如：入门,对称" autocomplete="off"></label>
          </div>
          <div class="ws-actions">
            <button class="btn" data-act="ws-publish"${ws.publish.busy ? ' disabled' : ''}>${ws.publish.busy ? '发布中…' : '发布到社区'}</button>
            <span class="ws-msg ${ws.publish.msgKind || ''}">${esc(ws.publish.msg || '')}</span>
          </div>
        </div>
      </div>`
    : (ws.buildErr ? `<div class="ws-err">${esc(ws.buildErr)}</div>` : '');
  return `<section class="ws-card">
      <div class="ws-subhead">1 · 起名、选比特数与余量</div>
      <div class="ws-row">
        <label>关卡名称 <input id="ws-name" maxlength="40" value="${esc(ws.name)}" placeholder="如：双比特钟摆" autocomplete="off"></label>
        <label>比特数 <select id="ws-n">${[2, 3, 4].map((v) => opt(v, n, v + ' 比特')).join('')}</select></label>
        <label>预算余量 <select id="ws-slack">${[0, 1, 2, 3, 5].map((v) =>
          opt(v, ws.slack, v === 0 ? '刚好（par）' : '+' + v + ' 门 / 相干 / 周期')).join('')}</select></label>
      </div>
      <div class="ws-note">参考解本身就是一条合法通关路径；余量越大，玩家越有自由发挥的空间，但星数门槛按 par 计算。</div>
    </section>
    <section class="ws-card">
      <div class="ws-subhead">2 · 用参考解定下目标态（你先做一遍，这就是玩家要复现的目标）</div>
      <div class="ws-row ws-builder${d.gate === 'CNOT' ? ' is-cnot' : ''}">
        <label>门 <select id="ws-gate">${gateOpts}</select></label>
        <label class="ws-q-when-single">作用比特 <select id="ws-q">${qOpts}</select></label>
        <label class="ws-when-cnot">控制位 <select id="ws-c">${cOpts}</select></label>
        <label class="ws-when-cnot">目标位 <select id="ws-t">${tOpts}</select></label>
        <button class="btn" data-act="ws-add-ref"${ws.ref.length >= MAX_REF ? ' disabled' : ''}>＋ 加入参考解</button>
        <button class="btn ghost" data-act="ws-undo-ref"${ws.ref.length ? '' : ' disabled'}>撤销上一道</button>
      </div>
      <div class="ws-ref">${refHtml}</div>
      <div class="ws-note">最多 ${MAX_REF} 道门。当前 ${ws.ref.length} 道。</div>
    </section>
    <section class="ws-card">
      <div class="ws-subhead">3 · 生成分享码 → 试玩 → 发布</div>
      <div class="ws-actions">
        <button class="btn primary" data-act="ws-build">生成分享码</button>
        <span class="ws-note">生成只在本机完成；发布与社区浏览才需要联网。</span>
      </div>
      ${builtHtml}
    </section>`;
}

function importHtml(ws) {
  return `<section class="ws-card">
      <div class="ws-subhead">粘贴好友的分享码</div>
      <textarea id="ws-code-in" class="ws-code mono" rows="3" placeholder="分享码由字母、数字、点与短横线组成，以 . 分隔正文与校验位" aria-label="输入分享码">${esc(ws.codeIn)}</textarea>
      <div class="ws-actions">
        <button class="btn primary" data-act="ws-import">解码并试玩</button>
        <span class="ws-note">解码时会复核校验位、规则版本、关卡结构与下界证书；被改过会明确报错。</span>
      </div>
      ${ws.importErr ? `<div class="ws-err">${esc(ws.importErr)}</div>` : ''}
    </section>`;
}

function communityHtml(ws) {
  const c = ws.community;
  const items = c.items.map((it) => `<article class="ws-item">
      <div class="ws-item-head"><b>${esc(it.title)}</b><span class="ws-tag">${esc(it.n)} 比特</span></div>
      <div class="ws-item-meta">
        <span>作者 ${esc(it.author)}</span>
        <span>${esc((it.gateSet || []).map(gateText).join(' '))}</span>
        ${(it.tags || []).length ? `<span>${esc(it.tags.map((t) => '#' + t).join(' '))}</span>` : ''}
        <span>#${esc(it.seq)}</span>
      </div>
      <div class="ws-item-foot">
        <span class="ws-pid mono">${esc(it.publishId)}</span>
        <button class="btn" data-act="ws-community-play" data-id="${esc(it.publishId)}"${c.playingId === it.publishId ? ' disabled' : ''}>${c.playingId === it.publishId ? '载入中…' : '▶ 试玩'}</button>
      </div>
    </article>`).join('');
  return `<section class="ws-card">
      <div class="ws-actions">
        <button class="btn" data-act="ws-community-refresh"${c.loading ? ' disabled' : ''}>${c.loading ? '加载中…' : '刷新社区关卡'}</button>
        <span class="ws-note">列表来自服务端 /api/community；试玩时会取回分享码并重新解码校验。</span>
      </div>
      ${c.error ? `<div class="ws-err">${esc(c.error)}</div>` : ''}
      ${!c.loading && !c.error && !c.items.length ? '<div class="ws-empty">社区还没有关卡：去「造关」造一关并发布，成为第一个。</div>' : ''}
      ${c.items.length ? `<div class="ws-cards">${items}</div>` : ''}
    </section>`;
}
