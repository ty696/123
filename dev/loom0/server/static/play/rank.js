/* LOOM-0 可玩客户端 · 排行榜视图（纯渲染，无副作用） */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortName = (name) => String(name || '').replace(/^L\d+\s*·\s*/, '');

function fmtScore(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('zh-CN') : '—';
}

function verifyBoxHtml(verify, local) {
  if (!verify) {
    return `<div class="verify-line"><span class="verify-dot idle"></span><span>全榜复核：尚未运行</span></div>
      <p class="verify-note">${local ? '复核会按 M0 稳定子内核逐条重放本机成绩，检出任何伪造或篡改（只复核本机浏览器里的记录）。' : '复核会由服务端按 M0 稳定子内核逐条重放历史成绩，检出任何伪造或篡改。'}</p>`;
  }
  if (verify.loading) {
    return `<div class="verify-line"><span class="verify-dot loading"></span><span>正在全榜复核…</span></div>`;
  }
  if (verify.ok) {
    const bad = Array.isArray(verify.bad) ? verify.bad : [];
    return `<div class="verify-line ok"><span class="verify-dot ok"></span><span>全榜复核通过 · ${Number(verify.checked) || 0} 条成绩全部可重放</span></div>
      <p class="verify-note">${bad.length ? '异常：' + esc(JSON.stringify(bad).slice(0, 120)) : '全部记录摘要一致，且每条指令序列重放通过。'}</p>`;
  }
  return `<div class="verify-line bad"><span class="verify-dot bad"></span><span>全榜复核失败${verify.error ? '：' + esc(verify.error) : ''}</span></div>
    <p class="verify-note">${Array.isArray(verify.bad) && verify.bad.length ? esc(JSON.stringify(verify.bad).slice(0, 160)) : '请稍后重试；若持续失败，请联系维护者。'}</p>`;
}

function rowsHtml(rank, ctx) {
  const items = Array.isArray(rank.items) ? rank.items : [];
  if (rank.loading) {
    return `<div class="rank-empty"><div class="rank-spinner" aria-hidden="true"></div><p>正在读取榜单…</p></div>`;
  }
  if (rank.error) {
    return `<div class="rank-empty">
      <p class="rank-err">榜单加载失败：${esc(rank.error)}</p>
      <p class="rank-err-sub">${rank.error === 'OFFLINE' ? '当前离线，且还没有缓存过这份榜单。连上网络后即可查看。' : '请确认服务正在运行，然后重试。'}</p>
      <button class="btn primary" data-act="rank-reload">重新加载</button>
    </div>`;
  }
  if (!items.length) {
    const isDaily = rank.tab === 'daily';
    return `<div class="rank-empty">
      <div class="rank-empty-mark">◈</div>
      <p>${isDaily ? `${esc(rank.date)} 的今日挑战还没有成绩。` : `第 ${rank.levelId} 关还没有成绩。`}</p>
      <p class="rank-err-sub">${isDaily ? '第一个完成今日挑战的人，会出现在这里。' : '去挑战一局，把成绩写上榜单吧。'}</p>
      <button class="btn primary" data-act="home">去挑战 →</button>
    </div>`;
  }
  const campaign = ctx.campaign || [];
  const myId = ctx.playerId || '';
  const rows = items.map((r, i) => {
    const m = r.metrics || {};
    const lv = campaign.find((l) => l.id === r.levelId);
    const lvLabel = lv ? `L${String(lv.id).padStart(2, '0')} · ${esc(shortName(lv.name))}` : `L${String(r.levelId).padStart(2, '0')}`;
    const me = myId && r.playerId === myId;
    const medal = i === 0 ? 'top1' : i === 1 ? 'top2' : i === 2 ? 'top3' : '';
    return `<tr class="${me ? 'me' : ''}">
      <td class="col-rank"><span class="rank-no ${medal}">${i + 1}</span></td>
      <td class="col-player"><span class="player-name">${esc(r.playerId)}</span>${me ? '<span class="me-tag">我</span>' : ''}</td>
      <td class="col-score"><b>${fmtScore(r.score)}</b></td>
      <td class="col-num">${m.gates ?? '—'}</td>
      <td class="col-num">${m.coherence ?? '—'}</td>
      <td class="col-num">${m.depth ?? '—'}</td>
      <td class="col-lv">${lvLabel}</td>
      <td class="col-fp" title="${esc(r.fingerprint || '')}">${esc(String(r.fingerprint || '').slice(0, 8))}</td>
      <td class="col-seq">#${r.seq ?? '—'}</td>
    </tr>`;
  }).join('');
  return `<div class="rank-table-wrap">
    <table class="rank-table">
      <thead><tr>
        <th class="col-rank">名次</th>
        <th class="col-player">织者</th>
        <th class="col-score">分数</th>
        <th class="col-num" title="门数">门</th>
        <th class="col-num" title="相干">相干</th>
        <th class="col-num" title="周期">周期</th>
        <th class="col-lv">关卡</th>
        <th class="col-fp" title="服务端重放指纹">指纹</th>
        <th class="col-seq">记录</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <div class="rank-foot">共 ${Number(rank.count) || items.length} 条 · 按分数降序；分数 = 10000 − 门数×120 − 周期×30 − 相干×10</div>`;
}

export function renderRankScreen(rank, ctx) {
  const campaign = ctx.campaign || [];
  const isDaily = rank.tab === 'daily';
  const local = !!ctx.local;
  const options = campaign.map((l) =>
    `<option value="${l.id}"${l.id === rank.levelId ? ' selected' : ''}>L${String(l.id).padStart(2, '0')} · ${esc(shortName(l.name))}（par ${l.parGates}）</option>`).join('');
  return `
    <header class="topbar">
      <div class="brand"><span class="brand-mark">◈</span><span class="brand-name">LOOM-0</span><span class="brand-sub">排行榜</span></div>
      <div class="top-actions">
        <button class="btn ghost" data-act="home">← 返回关卡</button>
      </div>
    </header>
    <section class="rank-hero">
      <div class="rank-hero-copy">
        <div class="kicker">LEADERBOARD · 全榜可复验</div>
        <h1>织机排行榜</h1>
        <p>每一条成绩都经过${local ? '本机内核' : '服务端'}按 M0 稳定子内核重放校验：客户端声称的门数、相干、周期一律不采信。</p>
        ${local ? '<div class="rank-local-note">静态托管版 · 榜单只保存在本机浏览器，不上传服务器，也不代表全站排名</div>' : ''}
      </div>
      <div class="verify-box" id="verify-box">
        ${verifyBoxHtml(rank.verify, local)}
        <button class="btn" data-act="verify-board" ${rank.verify && rank.verify.loading ? 'disabled' : ''}>全榜复核</button>
      </div>
    </section>
    <div class="rank-tabs" role="tablist" aria-label="榜单类型">
      <button class="rank-tab${isDaily ? ' on' : ''}" role="tab" aria-selected="${isDaily}" data-act="rank-tab" data-tab="daily">
        今日挑战榜 <i>${esc(rank.date)}</i>
      </button>
      <button class="rank-tab${!isDaily ? ' on' : ''}" role="tab" aria-selected="${!isDaily}" data-act="rank-tab" data-tab="level">
        关卡榜
      </button>
    </div>
    <div class="rank-controls">
      ${isDaily
        ? `<span class="rank-hint">每日 0 点按日期确定性换题；只收录当日挑战绑定且重放通过的记录。</span>`
        : `<label class="rank-select-label" for="rank-level">选择关卡</label>
           <select id="rank-level" class="rank-select" aria-label="选择关卡">${options}</select>`}
    </div>
    <section class="rank-panel" id="rank-panel">${rowsHtml(rank, ctx)}</section>
  `;
}
