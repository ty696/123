/* LOOM-0 可玩客户端 · 应用入口
 * 单页、零构建：内核模块经 /kernel/* 以原生 ES module 加载；关卡与榜单走 /api/*。
 */
import { StabilizerTableau } from '../kernel/tableau.js';
import { gateMetrics } from '../kernel/solver.js';
import { tutorialForLevel, MECHANICS } from '../kernel/tutorial.js';
import { stabilizerLabels } from '../kernel/visual.js';
import { api, STATIC_MODE } from './api.js';
import { loadProgress, saveProgress, ensurePlayerId, isUnlocked, totalStars, clearedCount, recordClear } from './progress.js';
import { renderStage, gateShort } from './stage.js';
import { renderStateView, renderTargetView } from './state-view.js';
import { setSound, playGateCue, playNamed, playAchievement, playCombo, playTick, playVictory } from './audio.js';
import { renderRankScreen } from './rank.js';
import { renderWorkshop, buildShare, parseShare, normalizeDraft, MAX_REF } from './workshop.js';
import { evaluateAchievements, achievementList } from './achievements.js';
import {
  RUSH_SECONDS, RUSH_BONUS_S, RUSH_SKIP_S, RUSH_MAX_S, RUSH_SCORE_GOAL,
  rushPool, rushPoints, pickRushLevel, pkEncode, pkDecode, pkCompare
} from './arena.js';

const TIER_NAMES = {
  1: '教学 · 分束', 2: '教学 · 干涉', 3: '进阶 · 同步',
  4: '进阶 · 相干', 5: '硬核 · 织网', 6: '大师 · 极简相干'
};
const GLYPH = { H: 'H', S: 'S', SDG: 'S†', CNOT: '⊕' };
const MAX_INSTRS = 32;
const THEMES = [
  { id: 'deep', icon: '🌌', label: '深空织机' },
  { id: 'jade', icon: '🌿', label: '翡翠织机' },
  { id: 'paper', icon: '📜', label: '宣纸白' }
];

const S = {
  screen: 'home',
  campaign: [],
  campaignError: null,
  loading: true,
  progress: loadProgress(),
  daily: null,
  dailyLoading: false,
  rank: { tab: 'daily', levelId: 1, date: '', items: [], count: 0, loading: false, error: null, verify: null },
  workshop: {
    tab: 'make', n: 2, name: '', slack: 0, ref: [], draft: { gate: 'H', q: 0, c: 0, t: 1 },
    built: null, buildErr: '', codeIn: '', importErr: '',
    publish: { author: '', title: '', tags: '', busy: false, msg: '', msgKind: '' },
    community: { loading: false, error: null, items: [], loaded: false, playingId: '' }
  },
  cur: null,
  timer: null,
  arenaTick: null,
  arenaUi: { pkCodeIn: '', pkErr: '' },
  navSeq: 0,
  levelCache: new Map()
};

/* ── 小工具 ── */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shortName = (name) => String(name || '').replace(/^L\d+\s*·\s*/, '');
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const mechOf = (g) => MECHANICS[g] || { name: g, oneLine: '', body: '', gesture: '' };
const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

function toast(msg, kind = '') {
  const root = $('#toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  root.appendChild(el);
  while (root.children.length > 3) root.firstElementChild.remove();
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => el.remove(), 3100);
}

function starsText(n) {
  return '★'.repeat(n) + '☆'.repeat(3 - n);
}

/* ── 主题 / 成就 / 分享 ── */
function applyTheme(theme) {
  const t = THEMES.some((x) => x.id === theme) ? theme : 'deep';
  document.body.dataset.theme = t;
  return t;
}

function cycleTheme() {
  const cur = applyTheme(S.progress.theme);
  const next = THEMES[(THEMES.findIndex((t) => t.id === cur) + 1) % THEMES.length];
  S.progress.theme = next.id;
  saveProgress(S.progress);
  applyTheme(next.id);
  refreshCurrentScreen();
  toast('皮肤已切换：' + next.icon + ' ' + next.label, 'ok');
}

function checkAchievements() {
  const newly = evaluateAchievements(S.progress, S.campaign.length || 30);
  if (!newly.length) return;
  saveProgress(S.progress);
  newly.forEach((a, i) => setTimeout(() => {
    toast(a.icon + ' 成就点亮：' + a.name + ' — ' + a.desc, 'ach');
    playAchievement();
  }, i * 950));
  if (S.screen === 'home') renderHome();
}

function bumpStat(key) {
  S.progress.stats = S.progress.stats || { shareCodes: 0, boardSubmits: 0, parClears: 0 };
  S.progress.stats[key] = (S.progress.stats[key] || 0) + 1;
  saveProgress(S.progress);
}

async function doShare(payload) {
  if (navigator.share) {
    try {
      await navigator.share(payload);
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return; /* 用户主动取消 */
    }
  }
  const ok = await copyText(payload.text + ' ' + payload.url);
  toast(ok ? '分享文案已复制，粘贴给好友即可' : '复制失败，请手动复制地址', ok ? 'ok' : 'warn');
}

async function shareGame() {
  await doShare({
    title: 'LOOM-0 · 量子织机',
    text: '我在玩 LOOM-0 量子织机：用 Clifford 门把 |0…0⟩ 织成目标态，30 关 + 每日挑战 + 玩家工坊。来跟我比比谁织得省门数：',
    url: location.href.split('#')[0]
  });
}

async function shareResult() {
  const cur = S.cur;
  if (!cur || !cur.result) { await shareGame(); return; }
  const r = cur.result;
  await doShare({
    title: 'LOOM-0 · 量子织机',
    text: '我在 LOOM-0 织成了「' + shortName(cur.level.name) + '」，' + r.stars + ' 星、' + r.gates + ' 道门（par ' + r.par + '）。你也来试试：',
    url: location.href.split('#')[0]
  });
}

async function shareRush() {
  const a = S.cur && S.cur.arena;
  const score = a ? a.score : (S.progress.arena && S.progress.arena.best) || 0;
  await doShare({
    title: 'LOOM-0 · 量子竞技场',
    text: '我在 LOOM-0 限时竞速拿了 ' + score + ' 分！120 秒连织量子态，连击越高分越狠。敢不敢来比我：',
    url: location.href.split('#')[0]
  });
}

async function sharePk(text) {
  await doShare({
    title: 'LOOM-0 · 好友对决',
    text: String(text || '来 LOOM-0 和我对决一局量子织态，少门者胜：'),
    url: location.href.split('#')[0]
  });
}

function openAchievements() {
  const list = achievementList(S.progress, S.campaign.length || 30);
  const done = list.filter((a) => a.unlocked).length;
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="织者成就">
      <div class="r-kicker">ACHIEVEMENTS</div>
      <h2>织者成就</h2>
      <div class="ach-head">
        <span class="ach-count">${done} / ${list.length} 已点亮</span>
        <p>通关、星数、每日挑战、造关、上榜都会点亮成就。成就与进度一样只保存在本机浏览器。</p>
      </div>
      <div class="ach-grid">${list.map((a) => `<div class="ach-card${a.unlocked ? ' on' : ''}">
        <span class="ach-ico">${a.icon}</span>
        <span class="ach-name">${esc(a.name)}</span>
        <span class="ach-desc">${esc(a.desc)}</span>
        ${a.unlocked ? `<span class="ach-date">${esc(a.date.slice(0, 10))} 点亮</span>` : '<span class="ach-date">尚未点亮</span>'}
      </div>`).join('')}</div>
      <div class="r-actions"><button class="btn primary" data-act="close-modal">继续织造</button></div>
    </div>
  </div>`;
  if (S.cur) S.cur.modalOpen = true;
}

/* ── 内核薄封装 ── */
function tableauAt(n, instrs, step) {
  const tab = new StabilizerTableau(n);
  for (let i = 0; i < step && i < instrs.length; i++) tab.apply(instrs[i]);
  return tab;
}
function withinBudget(m, lv) {
  return m.gates <= lv.budget.maxGates && m.coherence <= lv.budget.coherence && m.depth <= lv.budget.maxDepth;
}
function starCount(gates, par, assisted) {
  if (assisted) return 1;
  if (gates <= par) return 3;
  if (gates <= par + Math.max(1, Math.ceil(par * 0.5))) return 2;
  return 1;
}
function computeIntroduces(levelId) {
  const order = ['H', 'S', 'SDG', 'CNOT'];
  const seen = new Set();
  for (const it of S.campaign) if (it.id < levelId) (it.gateSet || []).forEach((g) => seen.add(g));
  const cur = S.campaign.find((it) => it.id === levelId);
  const gs = cur ? cur.gateSet : [];
  return order.filter((g) => gs.includes(g) && !seen.has(g));
}

/* ── 首页 ── */
function renderHome() {
  clearTimeout(S.timer);
  stopArenaTick();
  S.screen = 'home';
  S.cur = null;
  const home = $('#screen-home');
  const play = $('#screen-play');
  const rank = $('#screen-rank');
  home.hidden = false;
  play.hidden = true;
  if (rank) rank.hidden = true;
  const wsHost = $('#screen-workshop');
  if (wsHost) wsHost.hidden = true;
  /* 注意：这里不清 #modal-root —— loadDaily/主题切换等异步重渲染不能顶掉打开中的弹窗；
     弹窗关闭一律由导航动作显式 closeModal() 负责。 */
  const p = S.progress;
  const cleared = clearedCount(p);
  const stars = totalStars(p);
  const total = S.campaign.length || 30;
  const soundOn = p.sound !== false;
  const theme = THEMES.find((t) => t.id === (p.theme || 'deep')) || THEMES[0];
  let tierHtml = '';
  if (S.campaignError) {
    tierHtml = `<div class="err-box">
      <p>连不上织机服务（${esc(S.campaignError)}）。</p>
      <p>请确认 LOOM-0 服务正在运行，然后重试。</p>
      <button class="btn primary" data-act="reload">重新连接</button>
    </div>`;
  } else if (!S.campaign.length) {
    tierHtml = `<div class="home-state">正在接入织机…</div>`;
  } else {
    for (let tier = 1; tier <= 6; tier++) {
      const items = S.campaign.filter((l) => Math.ceil(l.id / 5) === tier);
      if (!items.length) continue;
      const done = items.filter((l) => p.levels[l.id] && p.levels[l.id].cleared).length;
      tierHtml += `<section class="tier-block">
        <div class="tier-head"><span class="tier-no">第 ${tier} 章</span><h3>${esc(TIER_NAMES[tier] || '')}</h3><span class="tier-prog">${done}/${items.length}</span></div>
        <div class="level-grid">${items.map(levelCardHtml).join('')}</div>
      </section>`;
    }
  }
  let continueId = 1;
  if (S.campaign.length) {
    const next = S.campaign.find((l) => isUnlocked(p, l.id) && !(p.levels[l.id] && p.levels[l.id].cleared));
    continueId = next ? next.id : Math.min(p.lastLevelId || 1, S.campaign.length);
  }
  home.innerHTML = `
    <header class="topbar">
      <div class="brand"><span class="brand-mark">◈</span><span class="brand-name">LOOM-0</span><span class="brand-sub">量子织机</span></div>
      <div class="top-actions">
        <button class="btn ghost" data-act="workshop">✦ 玩家工坊</button>
        <button class="btn ghost rank-btn" data-act="rank" data-tab="daily">★ 排行榜</button>
        <button class="btn ghost" data-act="achievements">🏅 成就</button>
        <button class="btn ghost" data-act="cycle-theme" title="切换皮肤主题">${theme.icon} ${theme.label}</button>
        <button class="btn ghost" data-act="share-game">⤴ 分享</button>
        <button class="btn ghost" data-act="toggle-sound">${soundOn ? '♪ 音效 开' : '♪ 音效 关'}</button>
        <button class="btn ghost" data-act="toggle-unlock">${p.unlockAll ? '试玩模式：已全解锁' : '试玩模式：关'}</button>
      </div>
    </header>
    <section class="hero">
      <div class="hero-copy">
        <div class="kicker">STABILIZER PUZZLE · 30 LEVELS</div>
        <h1>用 Clifford 门，把 |0…0⟩ 织成目标态</h1>
        <p>每一关给出一个目标稳定子态和三项预算：门数、相干、周期。选一道门，再点比特线，一步步把答案织出来。</p>
        <div class="hero-actions">
          <button class="btn primary" data-act="level" data-id="${continueId}">▶ ${cleared ? '继续第 ' + continueId + ' 关' : '从第 1 关开始'}</button>
          <button class="btn arena-btn" data-act="arena">⚔ 竞技场</button>
          <button class="btn ghost" data-act="workshop">✦ 玩家工坊 · 造关</button>
        </div>
        <div class="hero-stats">
          <div class="stat"><b>${cleared}<i>/${total}</i></b><span>已通关</span></div>
          <div class="stat"><b>${stars}<i>/${total * 3}</i></b><span>累计星数</span></div>
          <div class="stat"><b>${(p.arena && p.arena.best) || 0}<i> 分</i></b><span>竞速最佳</span></div>
          <div class="stat"><b>${esc(p.playerId)}</b><span>织者</span></div>
        </div>
      </div>
      <div class="hero-side">
        <div class="daily-card" id="daily-card">${dailyCardHtml()}</div>
      </div>
    </section>
    <main class="tiers" id="tiers">${tierHtml}</main>
    <footer class="home-foot">
      <span>${STATIC_MODE ? '静态托管版：进度、榜单与社区仅存本机浏览器 · 支持离线游玩' : '进度只保存在本机浏览器 · 支持离线游玩'}</span><span>·</span><span>操作：点门 → 点比特线；撤销 Ctrl+Z；Esc 取消</span>
    </footer>`;
}

function levelCardHtml(item) {
  const p = S.progress;
  const rec = p.levels[item.id];
  const unlocked = isUnlocked(p, item.id);
  const name = shortName(item.name);
  const gates = (item.gateSet || []).map((g) => (g === 'CNOT' ? 'CN' : g)).join(' ');
  return `<button class="level-card${rec && rec.cleared ? ' done' : ''}${unlocked ? '' : ' locked'}" data-act="level" data-id="${item.id}" ${unlocked ? '' : 'aria-disabled="true"'}>
    <span class="lc-top"><span class="lc-id">${String(item.id).padStart(2, '0')}</span><span class="lc-stars">${rec && rec.cleared ? starsText(rec.stars || 1) : '···'}</span></span>
    <span class="lc-name">${esc(name)}</span>
    <span class="lc-meta"><span>${item.n} 比特</span><span>par ${item.parGates}</span><span>${esc(gates)}</span></span>
    ${unlocked ? '' : '<span class="lc-lock">先通关上一关</span>'}
  </button>`;
}

function dailyCardHtml() {
  if (S.daily) {
    const meta = S.daily.meta;
    const done = !!(S.progress.daily && S.progress.daily[S.daily.date] && S.progress.daily[S.daily.date].cleared);
    return `<div class="daily-kicker">今日挑战 · ${esc(S.daily.date)}</div>
      <div class="daily-name">${esc(meta.levelName)}</div>
      <div class="daily-meta"><span>${meta.level.n} 比特</span><span>par ${meta.parGates}</span><span>${esc(String(meta.challengeId).slice(-8))}</span></div>
      <div class="daily-actions">
        <button class="btn primary" data-act="daily">${done ? '再战今日' : '开始今日挑战'} →</button>
        ${done ? '<span class="daily-done">今日已通关 ✓</span>' : ''}
      </div>`;
  }
  return `<div class="daily-kicker">今日挑战</div>
    <div class="daily-name">${S.dailyLoading ? '正在选关…' : '每日一题'}</div>
    <div class="daily-meta"><span>每天 0 点按日期确定性换题</span></div>
    <div class="daily-actions"><button class="btn" data-act="daily">${S.dailyLoading ? '载入中…' : '载入今日挑战'}</button></div>`;
}

async function loadDaily(force = false) {
  const date = todayStr();
  if (!force && S.daily && S.daily.date === date) return;
  S.dailyLoading = true;
  if (S.screen === 'home' && !S.campaign.length) renderHome();
  const res = await api('daily?date=' + encodeURIComponent(date));
  S.dailyLoading = false;
  if (res.ok && res.data && res.data.level) {
    S.daily = { date, meta: res.data, level: res.data.level };
  } else if (force) {
    toast('今日挑战载入失败：' + (res.data.code || ('HTTP_' + res.http)), 'err');
  }
  if (S.screen === 'home') renderHome();
}

async function loadCampaign() {
  S.loading = true;
  S.campaignError = null;
  const res = await api('levels');
  S.loading = false;
  if (res.ok && Array.isArray(res.data.items)) {
    S.campaign = res.data.items.slice().sort((a, b) => a.id - b.id);
  } else {
    S.campaign = [];
    S.campaignError = res.data.code || ('HTTP_' + res.http);
  }
  if (S.screen === 'home') renderHome();
}

/* ── 开局 ── */
async function startLevelById(id, dailyCtx = null, arenaCtx = null) {
  const seq = ++S.navSeq;
  let level = null;
  if (dailyCtx && dailyCtx.level && dailyCtx.level.id === id) level = dailyCtx.level;
  else if (S.levelCache.has(id)) level = S.levelCache.get(id);
  else {
    const res = await api('levels/' + id);
    if (seq !== S.navSeq) return;
    if (!res.ok || !res.data.level) { toast('关卡载入失败：' + (res.data.code || ('HTTP_' + res.http)), 'err'); return; }
    level = res.data.level;
    S.levelCache.set(id, level);
  }
  if (seq !== S.navSeq) return;
  startLevel(level, dailyCtx, false, arenaCtx);
}

function instrText(ins) {
  if (!ins) return '';
  return ins.g === 'CNOT' ? `CNOT q${ins.c}→q${ins.t}` : `${ins.g === 'SDG' ? 'S†' : ins.g} q${ins.q}`;
}

/* UGC 关卡没有主线关卡那样的 exactOptimal 字段，单独给一份轻教程（不改内核契约） */
function customTutorial(level) {
  const ref = level.proof.reference.instrs;
  const first = ref[0];
  const par = level.proof.reference.metrics.gates;
  const b = level.budget;
  return {
    levelId: level.id, name: level.name, tier: 'UGC', introduces: [],
    goal: { n: level.n, targetKey: level.targetKey, budget: b },
    steps: [
      { title: '读目标', body: `本关 ${level.n} 个比特，目标稳定子生成元：${level.targetKey.replace(/;/g, ' / ')}。预算：门数 ≤ ${b.maxGates}、相干 ≤ ${b.coherence}、周期 ≤ ${b.maxDepth}。`, check: 'read-goal' },
      { title: '参考解思路', body: `造关者用 ${ref.length} 道门织出了目标态，第一道是 ${instrText(first)}。你不必和它完全一样：门数不超过 par（${par}）就是三星。`, check: 'first-move' },
      { title: '动手试一试', body: '先放下这道门，观察右侧量子态变化；卡住了就点「参考解」填入，再用撤销重做微调。', check: 'first-move' }
    ],
    hints: [
      `预算：门数 ≤ ${b.maxGates}、相干 ≤ ${b.coherence}、周期 ≤ ${b.maxDepth}；参考解 ${ref.length} 道门，par ${par}。`,
      `第一道参考门：${instrText(first)}。`,
      '点「参考解」可以一次填入造关者的路径（本关最多 1 星），再自己改写。'
    ],
    estimatedSeconds: 30
  };
}

function startLevel(level, dailyCtx = null, custom = false, arenaCtx = null) {
  clearTimeout(S.timer);
  stopArenaTick();
  const isCustom = !!custom;
  const firstTime = !isCustom && !(S.progress.levels[level.id] && S.progress.levels[level.id].cleared);
  const introduces = isCustom ? [] : computeIntroduces(level.id);
  const tutorial = isCustom ? customTutorial(level) : tutorialForLevel(level, introduces);
  const target = StabilizerTableau.fromCanonicalKey(level.targetKey, level.n);
  S.cur = {
    level,
    custom: isCustom,
    tutorial,
    daily: dailyCtx ? { date: dailyCtx.date, meta: dailyCtx.meta } : null,
    arena: arenaCtx && arenaCtx.rushState ? arenaCtx.rushState : null,
    pk: arenaCtx && arenaCtx.pk ? arenaCtx.pk : null,
    startedAt: Date.now(),
    instrs: [], undo: [], redo: [], viewStep: 0,
    tool: level.gateSet[0] || null, cnotControl: null,
    hintsShown: 0, assisted: false, solved: false, running: false, modalOpen: false,
    freshStep: null,
    tab: (!isCustom && !arenaCtx && level.tier === 1 && firstTime) ? 'guide' : 'state',
    targetLabels: stabilizerLabels(target),
    overToastAt: -1
  };
  S.screen = 'play';
  renderPlayShell();
  refreshPlay();
  if (S.cur.arena) startArenaTick();
  if (S.cur.pk) toast(S.cur.pk.role === 'challenger' ? `对决中：对手 ${S.cur.pk.opp.name} 用了 ${S.cur.pk.opp.gates} 道门。少门者胜！` : '对决创建中：织成后生成对决码发给好友。', 'hint');
  if (isCustom) toast('自制关卡：目标态由分享码里的参考解决定，通关不计入主线进度。', 'hint');
  else if (!S.cur.pk && level.tier === 1 && firstTime) toast('第一次织态？跟着右侧「引导」走三步，或直接点门开始。', 'hint');
}

function renderPlayShell() {
  const cur = S.cur, lv = cur.level;
  const home = $('#screen-home'), play = $('#screen-play');
  const rank = $('#screen-rank');
  const wsHost = $('#screen-workshop');
  home.hidden = true;
  if (rank) rank.hidden = true;
  if (wsHost) wsHost.hidden = true;
  play.hidden = false;
  const dailyTag = cur.daily ? ` · 每日挑战 ${esc(cur.daily.date)}` : '';
  const soundOn = S.progress.sound !== false;
  const backAct = cur.custom ? 'workshop' : 'home';
  const backLabel = cur.custom ? '← 工坊' : '← 关卡';
  const idText = cur.custom ? 'UGC' : String(lv.id).padStart(2, '0');
  const subText = cur.custom ? '玩家工坊 · 自制关卡（不计入主线进度与排行榜）' : `第 ${lv.tier} 章 · ${esc(lv.tierName || TIER_NAMES[lv.tier])}${dailyTag}`;
  play.innerHTML = `
    <header class="topbar game-top">
      <button class="btn ghost" data-act="${backAct}">${backLabel}</button>
      <div class="level-title">
        <span class="lid">${idText}</span>
        <div><h2>${esc(cur.custom ? lv.name : shortName(lv.name))}</h2><span class="sub">${subText}</span></div>
      </div>
      <div class="top-actions">
        ${cur.arena || cur.pk ? '' : `
        <button class="btn ghost" data-act="hint" id="btn-hint">提示 <b>${cur.hintsShown}/3</b></button>
        <button class="btn ghost" data-act="solution">参考解</button>`}
        <button class="btn ghost" id="btn-sound-play" data-act="toggle-sound">${soundOn ? '♪ 开' : '♪ 关'}</button>
      </div>
    </header>
    ${cur.arena ? `
    <div class="arena-hud" id="arena-hud">
      <div class="hud-time"><div class="hud-time-bar" id="hud-time-bar"></div><span class="hud-time-text" id="hud-time-text">--</span></div>
      <div class="hud-chips">
        <span class="chip hud-chip">分数 <b id="hud-score">0</b></span>
        <span class="chip hud-chip">连击 <b id="hud-streak">×1.0</b></span>
        <span class="chip hud-chip">织成 <b id="hud-solved">0</b></span>
        <button class="btn ghost" data-act="arena-skip">跳过 −${RUSH_SKIP_S}s</button>
        <button class="btn ghost" data-act="arena-quit">结束竞速</button>
      </div>
    </div>` : cur.pk && cur.pk.role === 'challenger' ? `
    <div class="pk-banner">🥊 对决中 · 对手 <b>${esc(cur.pk.opp.name)}</b>：${cur.pk.opp.gates} 门 · ${cur.pk.opp.stars}★ · ${(cur.pk.opp.ms / 1000).toFixed(1)}s — 少门者胜</div>` : ''}
    <div class="game-grid">
      <section class="panel stage-panel">
        <div class="stage-head">
          <div class="goal-line">目标稳定子：<span class="mono" id="goal-labels">${esc(cur.targetLabels.join(' · '))}</span></div>
          <div class="budget-chips" id="budget-chips"></div>
        </div>
        <div class="stage-host" id="stage-host"></div>
        <div class="palette" id="palette"></div>
        <div class="transport">
          <div class="t-group">
            <button class="btn" data-act="undo" id="btn-undo">↶ 撤销</button>
            <button class="btn" data-act="redo" id="btn-redo">↷ 重做</button>
            <button class="btn ghost" data-act="reset">重置</button>
          </div>
          <div class="t-hint" id="tool-tip"></div>
          <button class="btn primary" data-act="run" id="btn-run">▶ 运行</button>
        </div>
        <div class="timeline" id="timeline"></div>
      </section>
      <aside class="panel inspector">
        <div class="tabs" id="insp-tabs"></div>
        <div class="insp-body" id="insp-body"></div>
      </aside>
    </div>`;
}

/* ── 渲染（刷新局部） ── */
function budgetChips(m, lv) {
  const b = lv.budget;
  const chip = (name, val, max) => {
    const over = val > max;
    return `<span class="chip${over ? ' over' : ''}">${name} <b>${val}</b>/${max}</span>`;
  };
  return chip('门数', m.gates, b.maxGates) + chip('相干', m.coherence, b.coherence) +
    chip('周期', m.depth, b.maxDepth) + `<span class="chip">par <b>${lv.proof.reference.metrics.gates}</b></span>`;
}

function paletteHtml(cur) {
  return cur.level.gateSet.map((g, i) => {
    const mech = mechOf(g);
    return `<button class="gate-btn g-${g}${cur.tool === g ? ' on' : ''}" data-act="tool" data-gate="${g}" title="${esc(mech.oneLine + '（快捷键 ' + (i + 1) + '）')}">
      <span class="gb-glyph">${GLYPH[g] || g}</span>
      <span class="gb-name">${esc(mech.name || g)}</span>
    </button>`;
  }).join('');
}

function timelineHtml(cur) {
  const parts = [`<button class="tl-chip${cur.viewStep === 0 ? ' cur' : ''}" data-act="scrub" data-step="0">起点</button>`];
  cur.instrs.forEach((ins, i) => {
    const k = i + 1;
    const cls = k === cur.viewStep ? 'cur' : (k < cur.viewStep ? 'on' : '');
    parts.push(`<button class="tl-chip ${cls}" data-act="scrub" data-step="${k}">${k} ${esc(gateShort(ins))}</button>`);
  });
  return parts.join('');
}

function tabsHtml(cur) {
  const tabs = [['state', '实时量子态'], ['target', '目标态'], ['guide', '引导']];
  return tabs.map(([id, label]) => `<button class="${cur.tab === id ? 'on' : ''}" data-act="tab" data-tab="${id}">${label}</button>`).join('');
}

function guideHtml(cur) {
  const tut = cur.tutorial, lv = cur.level;
  const steps = tut.steps.map((s) => `<li><b>${esc(s.title)}</b><p>${esc(s.body)}</p></li>`).join('');
  const hints = tut.hints.slice(0, cur.hintsShown)
    .map((h, i) => `<div class="hint-item"><b>提示 ${i + 1}</b>：${esc(h)}</div>`).join('');
  const mechs = lv.gateSet.map((g) => {
    const m = mechOf(g);
    return `<div class="mech-card"><div class="mech-head"><b>${esc(m.name)}</b><span>${esc(m.oneLine)}</span></div><p>${esc(m.body)}</p><i>${esc(m.gesture || '')}</i></div>`;
  }).join('');
  const hintBtn = cur.hintsShown >= tut.hints.length
    ? `<button class="btn" disabled>提示已全部展开</button>`
    : `<button class="btn" data-act="hint">${cur.hintsShown === 0 ? '给我一个提示' : '再给一个提示（' + cur.hintsShown + '/3）'}</button>`;
  return `
    <div class="guide-sub">三分钟上手</div>
    <ol class="guide-steps">${steps}</ol>
    ${hints}
    <div class="guide-foot">
      ${hintBtn}
      <button class="btn ghost" data-act="solution">填入参考解</button>
    </div>
    <div class="guide-sub">本关门表</div>
    <div class="mech-list">${mechs}</div>`;
}

function inspectorHtml(cur, m) {
  const lv = cur.level;
  if (cur.tab === 'guide') return guideHtml(cur);
  if (cur.tab === 'target') {
    return renderTargetView(lv, {
      banner: `<div class="status-banner"><span class="dot"></span>关卡目标 · 最短解 par ${lv.proof.reference.metrics.gates} 道门</div>`
    });
  }
  const step = Math.min(cur.viewStep, cur.instrs.length);
  const tab = tableauAt(lv.n, cur.instrs, step);
  const reached = tab.canonicalKey() === lv.targetKey;
  const live = step === cur.instrs.length;
  const okBudget = withinBudget(m, lv);
  let banner;
  if (!live) banner = `<div class="status-banner warn"><span class="dot"></span>回看：第 ${step} 步之后的状态</div>`;
  else if (reached && okBudget) banner = `<div class="status-banner ok"><span class="dot"></span>目标态已达成，预算合规</div>`;
  else if (reached) banner = `<div class="status-banner warn"><span class="dot"></span>已达成目标态，但超出预算</div>`;
  else banner = `<div class="status-banner"><span class="dot"></span>尚未达成目标态</div>`;
  return renderStateView(tab, { banner, note: live ? '' : '点下方步骤条回到最新状态。' });
}

function toolTip(cur) {
  if (cur.running) return '正在运行…';
  if (cur.tool === 'CNOT') {
    return cur.cnotControl === null ? 'CNOT：先点控制位（Esc 取消）' : `已选控制位 q${cur.cnotControl}，再点目标位（Esc 取消）`;
  }
  if (cur.tool) return `已选 ${mechOf(cur.tool).name}：点一条比特线落门`;
  return '从上方选择一道门';
}

function refreshPlay() {
  const cur = S.cur;
  if (!cur) return;
  const lv = cur.level;
  const m = gateMetrics(cur.instrs, lv.n);
  const chips = $('#budget-chips');
  if (!chips) return;
  chips.innerHTML = budgetChips(m, lv);
  $('#palette').innerHTML = paletteHtml(cur);
  $('#stage-host').innerHTML = renderStage({
    n: lv.n, instrs: cur.instrs, viewStep: cur.viewStep,
    tool: cur.tool, cnotControl: cur.cnotControl, maxInstrs: MAX_INSTRS,
    freshIndex: cur.freshStep === undefined ? null : cur.freshStep
  });
  const undoBtn = $('#btn-undo'), redoBtn = $('#btn-redo'), runBtn = $('#btn-run');
  if (undoBtn) undoBtn.disabled = cur.undo.length === 0 || cur.running;
  if (redoBtn) redoBtn.disabled = cur.redo.length === 0 || cur.running;
  if (runBtn) {
    runBtn.disabled = cur.running || cur.instrs.length === 0;
    runBtn.textContent = cur.running ? '运行中…' : '▶ 运行';
  }
  const tip = $('#tool-tip');
  if (tip) tip.textContent = toolTip(cur);
  $('#timeline').innerHTML = timelineHtml(cur);
  $('#insp-tabs').innerHTML = tabsHtml(cur);
  $('#insp-body').innerHTML = inspectorHtml(cur, m);
  const hb = $('#btn-hint');
  if (hb) hb.innerHTML = `提示 <b>${cur.hintsShown}/3</b>`;
  if (cur.arena) updateArenaHud();
}

/* ── 编辑动作 ── */
function selectTool(g) {
  const cur = S.cur;
  if (!cur || cur.running) return;
  if (!cur.level.gateSet.includes(g)) return;
  cur.tool = g;
  cur.cnotControl = null;
  refreshPlay();
}

function appendInstr(instr) {
  const cur = S.cur;
  cur.undo.push(cur.instrs.slice());
  cur.redo = [];
  cur.instrs = [...cur.instrs, instr];
  cur.viewStep = cur.instrs.length;
  cur.solved = false;
  cur.freshStep = cur.instrs.length - 1;
  playGateCue(instr.g);
  refreshPlay();
  cur.freshStep = null;
  afterChange();
}

function onWire(q) {
  const cur = S.cur;
  if (!cur || cur.running) return;
  if (!cur.tool) { toast('先在上方选一道门'); return; }
  if (cur.instrs.length >= MAX_INSTRS) { toast('步骤已达上限'); return; }
  if (cur.tool === 'CNOT') {
    if (cur.cnotControl === null) {
      cur.cnotControl = q;
      refreshPlay();
      return;
    }
    if (cur.cnotControl === q) { toast('控制位与目标位不能是同一个比特', 'err'); return; }
    const c = cur.cnotControl;
    cur.cnotControl = null;
    appendInstr({ g: 'CNOT', c, t: q });
  } else {
    appendInstr({ g: cur.tool, q });
  }
}

function onGateClick(step) {
  const cur = S.cur;
  if (!cur || cur.running) return;
  if (step === cur.instrs.length - 1) { undo(); return; }
  cur.viewStep = Math.max(0, Math.min(cur.instrs.length, step + 1));
  refreshPlay();
}

function afterChange() {
  const cur = S.cur;
  if (!cur) return;
  clearTimeout(S.timer);
  S.timer = setTimeout(() => {
    if (S.cur !== cur || cur.running) return;
    const lv = cur.level;
    const m = gateMetrics(cur.instrs, lv.n);
    const tab = tableauAt(lv.n, cur.instrs, cur.instrs.length);
    const reached = tab.canonicalKey() === lv.targetKey;
    if (reached && withinBudget(m, lv)) {
      finishLevel(m);
    } else if (reached && !withinBudget(m, lv)) {
      if (cur.overToastAt !== cur.instrs.length) {
        cur.overToastAt = cur.instrs.length;
        toast('已织出目标态，但超出预算：删减几步再试', 'warn');
      }
    }
  }, 280);
}

function undo() {
  const cur = S.cur;
  if (!cur || cur.running) return;
  if (!cur.undo.length) { toast('没有可撤销的步骤'); return; }
  cur.redo.push(cur.instrs.slice());
  cur.instrs = cur.undo.pop();
  cur.viewStep = cur.instrs.length;
  cur.cnotControl = null;
  cur.solved = false;
  closeModal();
  refreshPlay();
  afterChange();
}

function redo() {
  const cur = S.cur;
  if (!cur || cur.running) return;
  if (!cur.redo.length) { toast('没有可重做的步骤'); return; }
  cur.undo.push(cur.instrs.slice());
  cur.instrs = cur.redo.pop();
  cur.viewStep = cur.instrs.length;
  cur.cnotControl = null;
  cur.solved = false;
  closeModal();
  cur.freshStep = cur.instrs.length - 1;
  playGateCue(cur.instrs[cur.instrs.length - 1].g);
  refreshPlay();
  cur.freshStep = null;
  afterChange();
}

function resetLevel() {
  const cur = S.cur;
  if (!cur || cur.running) return;
  if (!cur.instrs.length) return;
  cur.undo.push(cur.instrs.slice());
  cur.redo = [];
  cur.instrs = [];
  cur.viewStep = 0;
  cur.cnotControl = null;
  cur.solved = false;
  closeModal();
  refreshPlay();
}

function hint() {
  const cur = S.cur;
  if (!cur) return;
  if (cur.arena || cur.pk) { toast('竞技模式禁用提示，公平比拼', 'warn'); return; }
  cur.tab = 'guide';
  if (cur.hintsShown >= cur.tutorial.hints.length) {
    refreshPlay();
    toast('三档提示已全部展开；仍卡住，可点「参考解」看演示（最多 1 星）。', 'hint');
    return;
  }
  const text = cur.tutorial.hints[cur.hintsShown];
  cur.hintsShown += 1;
  refreshPlay();
  toast(`提示 ${cur.hintsShown}：${text}`, 'hint');
}

function useSolution() {
  const cur = S.cur;
  if (!cur || cur.running) return;
  if (cur.arena || cur.pk) { toast('竞技模式禁用参考解，公平比拼', 'warn'); return; }
  const ref = cur.level.proof.reference.instrs.map((x) => ({ ...x }));
  cur.undo.push(cur.instrs.slice());
  cur.redo = [];
  cur.instrs = ref;
  cur.viewStep = 0;
  cur.cnotControl = null;
  cur.assisted = true;
  cur.solved = false;
  cur.tab = 'state';
  closeModal();
  refreshPlay();
  toast('已填入参考解（本关最多 1 星），点「运行」看它怎么织。', 'hint');
  run();
}

async function run() {
  const cur = S.cur;
  if (!cur || cur.running) return;
  const len = cur.instrs.length;
  if (!len) { toast('先放置至少一道门'); return; }
  closeModal();
  cur.running = true;
  cur.cnotControl = null;
  cur.viewStep = 0;
  const fast = reduceMotion();
  const stepMs = fast ? 0 : Math.max(150, Math.min(380, 1100 / len));
  refreshPlay();
  for (let k = 1; k <= len; k++) {
    if (S.cur !== cur) return;
    cur.viewStep = k;
    refreshPlay();
    playGateCue(cur.instrs[k - 1].g);
    if (stepMs) await sleep(stepMs);
  }
  if (S.cur !== cur) return;
  cur.running = false;
  cur.viewStep = len;
  refreshPlay();
  const lv = cur.level;
  const m = gateMetrics(cur.instrs, lv.n);
  const tab = tableauAt(lv.n, cur.instrs, len);
  const reached = tab.canonicalKey() === lv.targetKey;
  if (reached && withinBudget(m, lv)) {
    finishLevel(m);
  } else {
    playNamed('fail');
    toast(reached ? '已达目标态但超出预算：检查门数/相干/周期' : '运行结束：还没织出目标态', 'warn');
    afterChange();
  }
}

function finishLevel(m) {
  const cur = S.cur;
  if (!cur || cur.solved) return;
  const lv = cur.level;
  cur.solved = true;
  const par = lv.proof.reference.metrics.gates;
  const stars = starCount(m.gates, par, cur.assisted);
  let saved = null;
  if (cur.daily) {
    const prev = (S.progress.daily && S.progress.daily[cur.daily.date]) || {};
    const rec = {
      levelId: lv.id, cleared: true, stars: Math.max(prev.stars || 0, stars),
      bestGates: Math.min(prev.bestGates ?? Infinity, m.gates)
    };
    S.progress.daily[cur.daily.date] = rec;
    saveProgress(S.progress);
    saved = { record: rec, improved: stars > (prev.stars || 0) };
  } else if (cur.custom) {
    /* 自制关卡不计入主线进度/星数，也不写主线榜 */
    saved = null;
  } else {
    saved = recordClear(S.progress, lv.id, { gates: m.gates, coherence: m.coherence, depth: m.depth, stars, assisted: cur.assisted });
  }
  cur.result = { stars, gates: m.gates, par, ms: Math.max(0, Date.now() - (cur.startedAt || Date.now())) };
  cur.metrics = m;
  if (!cur.custom && stars === 3 && !cur.assisted && m.gates === par) bumpStat('parClears');
  if (cur.arena) { rushAdvance(stars); return; }
  if (cur.pk) { showPkResult(m, par, stars, saved); checkAchievements(); return; }
  playNamed('success');
  showResultModal(m, par, stars, saved);
  checkAchievements();
}

function showResultModal(m, par, stars, saved) {
  const cur = S.cur, lv = cur.level;
  cur.modalOpen = true;
  const isCustom = !!cur.custom;
  const nextId = (cur.daily || isCustom) ? null : (lv.id < S.campaign.length ? lv.id + 1 : null);
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal result" role="dialog" aria-modal="true" aria-label="关卡完成">
      <div class="r-kicker">${cur.daily ? '今日挑战完成' : isCustom ? '自制关卡通关' : '目标态已织成'}</div>
      <h2>${esc(lv.name)}</h2>
      <div class="r-stars" aria-label="${stars} 星">${[1, 2, 3].map((i) => `<span class="${i <= stars ? 'on' : ''}">★</span>`).join('')}</div>
      ${cur.assisted ? '<div class="r-assist">已使用参考解 · 本关最多 1 星</div>' : ''}
      <div class="r-grid">
        <div><span>门数</span><b>${m.gates}</b><i>par ${par}</i></div>
        <div><span>相干</span><b>${m.coherence}</b><i>预算 ${lv.budget.coherence}</i></div>
        <div><span>周期</span><b>${m.depth}</b><i>预算 ${lv.budget.maxDepth}</i></div>
      </div>
      ${isCustom
        ? '<div class="r-submit"><span class="submit-out">自制关卡（UGC）不计入主线进度、星数与排行榜</span></div>'
        : `<div class="r-submit">
        <label for="player-name">织者名</label>
        <input id="player-name" maxlength="24" value="${esc(S.progress.playerId)}" autocomplete="off">
        <button class="btn" data-act="submit" id="btn-submit">写入排行榜</button>
        <span id="submit-out" class="submit-out"></span>
      </div>`}
      <div class="r-actions">
        ${isCustom
          ? '<button class="btn primary" data-act="workshop">返回工坊</button>'
          : nextId
            ? `<button class="btn primary" data-act="next">下一关 →</button>`
            : `<button class="btn primary" data-act="home">${cur.daily ? '返回关卡' : '全部通关 · 返回关卡'}</button>`}
        <button class="btn" data-act="retry">再玩一次</button>
        <button class="btn" data-act="share-result">⤴ 分享成绩</button>
        ${isCustom ? '' : `<button class="btn ghost" data-act="rank" data-tab="${cur.daily ? 'daily' : 'level'}" data-level="${cur.daily ? '' : lv.id}">查看排行榜</button>`}
        ${nextId ? '<button class="btn ghost" data-act="home">关卡列表</button>' : ''}
      </div>
    </div>
  </div>`;
  if (saved && saved.improved) toast('刷新本关最佳记录', 'ok');
}

function closeModal() {
  const root = $('#modal-root');
  if (root) root.innerHTML = '';
  if (S.cur) S.cur.modalOpen = false;
}

async function retryLevel() {
  const cur = S.cur;
  if (!cur) return;
  const lv = cur.level;
  const daily = cur.daily ? { date: cur.daily.date, meta: cur.daily.meta, level: lv } : null;
  const pk = cur.pk ? { ...cur.pk } : null;
  closeModal();
  startLevel(lv, daily, false, pk ? { pk } : null);
}

async function nextLevel() {
  const cur = S.cur;
  if (!cur) { renderHome(); return; }
  const lv = cur.level;
  const daily = cur.daily;
  closeModal();
  if (cur.custom) { openWorkshop(); return; }
  if (daily) { renderHome(); return; }
  if (lv.id >= S.campaign.length) { renderHome(); return; }
  await startLevelById(lv.id + 1);
}

async function submitScore() {
  const cur = S.cur;
  if (!cur || !cur.solved || cur.custom) return;
  const out = $('#submit-out');
  const btn = $('#btn-submit');
  const input = $('#player-name');
  const name = (input && input.value || '').trim().slice(0, 24);
  if (name) { S.progress.playerId = name; saveProgress(S.progress); }
  if (navigator.onLine === false) {
    if (out) { out.textContent = '当前离线：成绩已保存在本机，联网后可再次点击写入排行榜'; out.className = 'submit-out err-text'; }
    if (btn) btn.disabled = false;
    toast('离线中，暂未写入排行榜', 'warn');
    return;
  }
  if (btn) btn.disabled = true;
  if (out) { out.textContent = '提交中…'; out.className = 'submit-out'; }
  const body = { playerId: ensurePlayerId(S.progress), levelId: cur.level.id, instrs: cur.instrs };
  if (cur.daily) body.date = cur.daily.date;
  const res = await api('board/submit', { method: 'POST', body });
  if (res.ok) {
    const seq = res.data.record && res.data.record.seq;
    if (out) {
      out.textContent = (STATIC_MODE ? '已写入本机榜单' : '已写入榜单') + (seq ? ' · 第 ' + seq + ' 条' : '') + (STATIC_MODE ? ' · 内核重放校验通过' : ' · 服务端重放校验通过');
      out.className = 'submit-out ok-text';
    }
    bumpStat('boardSubmits');
    toast('成绩已上榜', 'ok');
    checkAchievements();
  } else {
    if (out) {
      out.textContent = '提交失败：' + (res.data.detail || res.data.code || ('HTTP_' + res.http));
      out.className = 'submit-out err-text';
    }
    if (btn) btn.disabled = false;
  }
}

/* ── 竞技场：限时竞速（Puzzle Rush）+ 好友对决 ── */
function stopArenaTick() {
  if (S.arenaTick) { clearInterval(S.arenaTick); S.arenaTick = null; }
}

function updateArenaHud() {
  const a = S.cur && S.cur.arena;
  if (!a) return;
  const remainS = Math.max(0, Math.ceil((a.endsAt - Date.now()) / 1000));
  const bar = $('#hud-time-bar'), txt = $('#hud-time-text');
  if (bar) {
    bar.style.width = Math.min(100, (remainS / RUSH_SECONDS) * 100) + '%';
    bar.classList.toggle('low', remainS <= 10);
  }
  if (txt) txt.textContent = remainS + 's';
  const score = $('#hud-score');
  if (score) score.textContent = a.score;
  const streak = $('#hud-streak');
  if (streak) streak.textContent = '×' + rushPoints({ stars: 3, streak: a.streak }).mult.toFixed(1);
  const solved = $('#hud-solved');
  if (solved) solved.textContent = a.solved;
}

function startArenaTick() {
  stopArenaTick();
  S.arenaTick = setInterval(() => {
    const cur = S.cur;
    if (!cur || !cur.arena || cur.arena.over || S.screen !== 'play') { stopArenaTick(); return; }
    updateArenaHud();
    const a = cur.arena;
    const remainS = Math.ceil((a.endsAt - Date.now()) / 1000);
    if (remainS <= 10 && remainS >= 1 && remainS !== a.lastTick) {
      a.lastTick = remainS;
      playTick();
    }
    if (remainS <= 0) endRush('time');
  }, 250);
}

async function openArenaRush() {
  if (!S.campaign.length) await loadCampaign();
  const pool = rushPool(S.progress, S.campaign, isUnlocked);
  if (!pool.length) { toast('关卡还没载入好，稍等一下再试', 'warn'); return; }
  if (pool.length <= 2) toast('竞速池里只有 ' + pool.length + ' 关：多通关几关主线，竞速会越来越刺激', 'hint');
  const now = Date.now();
  const st = {
    pool, score: 0, streak: 0, solved: 0, bestCombo: 0,
    endsAt: now + RUSH_SECONDS * 1000, capAt: now + RUSH_MAX_S * 1000, lastTick: -1
  };
  const lv = pickRushLevel(pool, 0);
  if (!lv) { toast('竞速关卡池为空', 'err'); return; }
  return startLevelById(lv.id, null, { rushState: st });
}

function rushAdvance(stars) {
  const cur = S.cur;
  const a = cur.arena;
  const { points, mult } = rushPoints({ stars, streak: a.streak });
  a.streak += 1;
  a.solved += 1;
  a.bestCombo = Math.max(a.bestCombo, a.streak);
  a.score += points;
  a.endsAt = Math.min(a.endsAt + RUSH_BONUS_S * 1000, a.capAt);
  playCombo(a.streak);
  toast('✓ 织成 +' + points + '（连击 ×' + mult.toFixed(1) + '）· 加时 +' + RUSH_BONUS_S + 's', 'ok');
  const next = pickRushLevel(a.pool, cur.level.id);
  if (!next) { endRush('empty'); return; }
  return startLevelById(next.id, null, { rushState: a });
}

function skipRushLevel() {
  const cur = S.cur;
  if (!cur || !cur.arena || cur.arena.over) return;
  cur.arena.streak = 0;
  cur.arena.endsAt -= RUSH_SKIP_S * 1000;
  if (cur.arena.endsAt <= Date.now()) { endRush('time'); return; }
  toast('已跳过：连击清零，−' + RUSH_SKIP_S + ' 秒', 'warn');
  const next = pickRushLevel(cur.arena.pool, cur.level.id);
  if (next) return startLevelById(next.id, null, { rushState: cur.arena });
}

function endRush(reason) {
  stopArenaTick();
  const cur = S.cur;
  if (!cur || !cur.arena || cur.arena.over) return;
  const a = cur.arena;
  a.over = true;
  const p = S.progress;
  p.arena = p.arena || { best: 0, games: 0, bestCombo: 0 };
  const prevBest = p.arena.best || 0;
  const isRecord = a.score > prevBest;
  p.arena.best = Math.max(prevBest, a.score);
  p.arena.games = (p.arena.games || 0) + 1;
  p.arena.bestCombo = Math.max(p.arena.bestCombo || 0, a.bestCombo);
  bumpStat('arenaGames');
  saveProgress(S.progress);
  if (isRecord && a.score > 0) playVictory();
  else playNamed(reason === 'quit' ? 'fail' : 'success');
  showRushEndModal(a, reason, isRecord, prevBest);
  checkAchievements();
}

function showRushEndModal(a, reason, isRecord, prevBest) {
  const cur = S.cur;
  if (!cur) return;
  cur.modalOpen = true;
  $('#modal-root').innerHTML = `<div class="modal-backdrop">
    <div class="modal result arena-end" role="dialog" aria-modal="true" aria-label="竞速结束">
      <div class="r-kicker">${reason === 'time' ? 'TIME UP · 时间到' : reason === 'quit' ? '竞速结束' : '竞速池已织完'}</div>
      <h2>${a.score} 分${isRecord && a.score > 0 ? ' 🎉 新纪录！' : ''}</h2>
      <div class="r-grid arena-grid">
        <div><span>织成关卡</span><b>${a.solved}</b><i>关</i></div>
        <div><span>最高连击</span><b>×${a.bestCombo}</b><i>连击</i></div>
        <div><span>本机最佳</span><b>${Math.max(prevBest, a.score)}</b><i>分</i></div>
      </div>
      ${a.score >= RUSH_SCORE_GOAL ? `<div class="r-assist ok">突破 ${RUSH_SCORE_GOAL} 分大关！</div>` : ''}
      ${a.solved === 0 ? '<div class="r-assist">竞速池取自已解锁关卡：多通关几关主线，竞速会更刺激。</div>' : ''}
      <div class="r-actions">
        <button class="btn primary" data-act="arena-again">再来一局</button>
        <button class="btn" data-act="arena-share">⤴ 分享战绩</button>
        <button class="btn ghost" data-act="home">回首页</button>
      </div>
    </div>
  </div>`;
}

async function openArenaMenu() {
  if (!S.campaign.length) await loadCampaign();
  const p = S.progress;
  const root = $('#modal-root');
  if (!root) return;
  const pool = S.campaign.filter((l) => isUnlocked(p, l.id));
  const opts = pool.map((l) => `<option value="${l.id}">${String(l.id).padStart(2, '0')} ${esc(shortName(l.name))}</option>`).join('');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="量子竞技场">
      <div class="r-kicker">ARENA</div>
      <h2>⚔ 量子竞技场</h2>
      <section class="arena-block">
        <div class="arena-head">⚡ 限时竞速</div>
        <p>${RUSH_SECONDS} 秒内连续织态：织成一关 +${RUSH_BONUS_S} 秒，连击越高分越狠（最高 ×3）；跳过 −${RUSH_SKIP_S} 秒并清空连击。提示与参考解在竞技中禁用。</p>
        <div class="arena-best">本机最佳 <b>${(p.arena && p.arena.best) || 0}</b> 分 · 已竞速 ${(p.arena && p.arena.games) || 0} 局</div>
        <div class="arena-actions"><button class="btn primary" data-act="arena-rush">开始竞速</button></div>
      </section>
      <section class="arena-block">
        <div class="arena-head">🥊 好友对决</div>
        <p>同一关卡比门数：把对决码发给好友，好友应战后同题对战，门数少者胜（平门数比用时）。选你已通关的关更公平。</p>
        <div class="arena-actions">
          <label class="pk-select">选关 <select id="pk-level">${opts || '<option value="">（先解锁关卡）</option>'}</select></label>
          <button class="btn" data-act="pk-create"${pool.length ? '' : ' disabled'}>创建对决码</button>
        </div>
        <textarea id="pk-code-in" class="ws-code mono" rows="2" placeholder="粘贴好友的对决码（LOOM-PK1. 开头）" aria-label="对决码输入框">${esc(S.arenaUi.pkCodeIn)}</textarea>
        <div class="arena-actions"><button class="btn primary" data-act="pk-accept"${pool.length ? '' : ' disabled'}>应战</button></div>
        ${S.arenaUi.pkErr ? `<div class="ws-err">${esc(S.arenaUi.pkErr)}</div>` : ''}
      </section>
      <div class="r-actions"><button class="btn ghost" data-act="close-modal">返回</button></div>
    </div>
  </div>`;
}

async function createPkChallenge() {
  const sel = $('#pk-level');
  const id = Number(sel && sel.value) || 0;
  if (!id) { toast('先选一关', 'warn'); return; }
  closeModal();
  await startLevelById(id, null, { pk: { role: 'issuer' } });
}

async function acceptPk() {
  const ta = $('#pk-code-in');
  const r = pkDecode(ta ? ta.value : '');
  if (!r.ok) { S.arenaUi.pkErr = r.error; openArenaMenu(); return; }
  if (!S.campaign.length) await loadCampaign();
  if (!S.campaign.some((l) => l.id === r.opp.levelId)) {
    S.arenaUi.pkErr = '对手挑战的关卡不在主线 30 关内，码可能被改过。';
    openArenaMenu();
    return;
  }
  S.arenaUi.pkCodeIn = '';
  S.arenaUi.pkErr = '';
  closeModal();
  await startLevelById(r.opp.levelId, null, { pk: { role: 'challenger', opp: r.opp } });
}

function showPkResult(m, par, stars, saved) {
  const cur = S.cur, lv = cur.level;
  cur.modalOpen = true;
  const r = cur.result;
  const root = $('#modal-root');
  const isIssuer = cur.pk.role === 'issuer';
  let verdictHtml = '';
  let codeHtml = '';
  if (isIssuer) {
    const code = pkEncode({ levelId: lv.id, name: S.progress.playerId, gates: r.gates, stars: r.stars, ms: r.ms });
    cur.pk.code = code;
    codeHtml = `
      <div class="pk-code-head">对决码已生成 · 发给好友，让他在「⚔ 竞技场 → 应战」粘贴：</div>
      <textarea id="pk-code-out" class="ws-code mono" readonly rows="2" aria-label="对决码">${esc(code)}</textarea>
      <div class="r-actions pk-actions">
        <button class="btn" data-act="pk-copy">复制对决码</button>
        <button class="btn" data-act="pk-share">⤴ 发给好友</button>
      </div>`;
  } else {
    const verdict = pkCompare({ gates: r.gates, ms: r.ms }, cur.pk.opp);
    const p = S.progress;
    p.stats = p.stats || {};
    p.stats.pkGames = (p.stats.pkGames || 0) + 1;
    if (verdict === 'win') p.stats.pkWins = (p.stats.pkWins || 0) + 1;
    saveProgress(p);
    if (verdict === 'win') playVictory(); else playNamed('fail');
    verdictHtml = `<div class="pk-verdict ${verdict}">${verdict === 'win' ? '🏆 你赢了！' : verdict === 'lose' ? '💪 惜败，回敬一码再战？' : '🤝 平手'}</div>
      <div class="pk-vs">
        <div class="pk-side me"><span>${esc(S.progress.playerId)}</span><b>${r.gates} 门</b><i>${(r.ms / 1000).toFixed(1)}s · ${r.stars}★</i></div>
        <div class="pk-vs-x">VS</div>
        <div class="pk-side opp"><span>${esc(cur.pk.opp.name)}</span><b>${cur.pk.opp.gates} 门</b><i>${(cur.pk.opp.ms / 1000).toFixed(1)}s · ${cur.pk.opp.stars}★</i></div>
      </div>
      <div class="r-actions pk-actions"><button class="btn" data-act="pk-rematch">⤴ 回敬一码</button></div>`;
  }
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal result pk-end" role="dialog" aria-modal="true" aria-label="对决结果">
      <div class="r-kicker">PK · ${esc(shortName(lv.name))}</div>
      <h2>${r.stars} 星 · ${r.gates} 道门</h2>
      <div class="r-grid">
        <div><span>门数</span><b>${m.gates}</b><i>par ${par}</i></div>
        <div><span>用时</span><b>${(r.ms / 1000).toFixed(1)}s</b><i>自开局</i></div>
        <div><span>相干</span><b>${m.coherence}</b><i>预算 ${lv.budget.coherence}</i></div>
      </div>
      ${saved && saved.improved ? '<div class="r-assist">刷新本关最佳记录</div>' : ''}
      ${verdictHtml}
      ${codeHtml}
      <div class="r-actions">
        <button class="btn primary" data-act="retry">再玩一次</button>
        <button class="btn ghost" data-act="home">回首页</button>
      </div>
    </div>
  </div>`;
}

function pkRematch() {
  const cur = S.cur;
  if (!cur || !cur.result) return;
  const r = cur.result;
  cur.pk = { role: 'issuer' };
  showPkResult(cur.metrics || { gates: r.gates, coherence: 0, depth: 0 }, r.par, r.stars, null);
}

/* ── 玩家工坊（自制关卡 / 分享码 / 社区） ── */
function openWorkshop() {
  clearTimeout(S.timer);
  stopArenaTick();
  S.screen = 'workshop';
  S.cur = null;
  $('#screen-home').hidden = true;
  $('#screen-play').hidden = true;
  const rank = $('#screen-rank');
  if (rank) rank.hidden = true;
  const host = $('#screen-workshop');
  if (host) host.hidden = false;
  $('#modal-root').innerHTML = '';
  if (!S.progress.playerId) ensurePlayerId(S.progress);
  if (!S.workshop.publish.author) S.workshop.publish.author = S.progress.playerId;
  renderWorkshopScreen();
  if (S.workshop.tab === 'community') loadCommunity(false);
}

function renderWorkshopScreen() {
  if (S.screen !== 'workshop') return;
  const host = $('#screen-workshop');
  if (!host) return;
  host.innerHTML = renderWorkshop(S.workshop, { playerId: S.progress.playerId || '' });
}

async function loadCommunity(force = false) {
  const c = S.workshop.community;
  if (c.loading) return;
  if (!force && c.loaded) { renderWorkshopScreen(); return; }
  c.loading = true;
  c.error = null;
  renderWorkshopScreen();
  const res = await api('community?limit=30');
  c.loading = false;
  if (res.ok && Array.isArray(res.data.items)) {
    c.items = res.data.items;
    c.loaded = true;
  } else if (res.data && res.data.code === 'NETWORK') {
    c.error = '离线：社区列表需要联网；联网后点「刷新社区关卡」。';
  } else {
    c.error = '社区列表载入失败：' + ((res.data && (res.data.detail || res.data.code)) || ('HTTP_' + res.http));
  }
  if (S.screen === 'workshop') renderWorkshopScreen();
}

function addRefInstr() {
  const w = S.workshop;
  if (w.ref.length >= MAX_REF) { toast('参考解最多 ' + MAX_REF + ' 道门', 'warn'); return; }
  const d = normalizeDraft(w);
  w.ref.push(d.gate === 'CNOT' ? { g: 'CNOT', c: d.c, t: d.t } : { g: d.gate, q: d.q });
  w.built = null;
  w.buildErr = '';
  renderWorkshopScreen();
}

function runBuild() {
  const w = S.workshop;
  const r = buildShare(w);
  if (r.ok) {
    w.built = { code: r.code, level: r.level };
    w.buildErr = '';
    w.publish.msg = '';
    w.publish.msgKind = '';
    bumpStat('shareCodes');
    toast('分享码已生成', 'ok');
    checkAchievements();
  } else {
    w.built = null;
    w.buildErr = r.error;
    toast(r.error, 'warn');
  }
  if (S.screen === 'workshop') renderWorkshopScreen();
}

function playShareCode(code, onError = null) {
  const r = parseShare(code);
  if (!r.ok) {
    if (onError) onError(r.error);
    else toast('分享码无效：' + r.error, 'err');
    return false;
  }
  startLevel(r.level, null, true);
  return true;
}

function runImport() {
  const w = S.workshop;
  const r = parseShare(w.codeIn);
  if (!r.ok) {
    w.importErr = r.error;
    if (S.screen === 'workshop') renderWorkshopScreen();
    toast('分享码无效：' + r.error, 'err');
    return;
  }
  w.importErr = '';
  startLevel(r.level, null, true);
}

async function playCommunity(publishId) {
  const c = S.workshop.community;
  if (!publishId || c.playingId) return;
  c.playingId = publishId;
  c.error = null;
  renderWorkshopScreen();
  const res = await api('community/' + encodeURIComponent(publishId));
  c.playingId = '';
  if (S.screen === 'workshop') renderWorkshopScreen();
  if (!res.ok || !res.data.record || !res.data.record.code) {
    toast('社区关卡载入失败：' + ((res.data && (res.data.detail || res.data.code)) || ('HTTP_' + res.http)), 'err');
    return;
  }
  playShareCode(res.data.record.code);
}

async function publishBuilt() {
  const w = S.workshop;
  if (!w.built) { toast('先点「生成分享码」', 'warn'); return; }
  if (w.publish.busy) return;
  if (navigator.onLine === false) {
    w.publish.msg = '当前离线：联网后再发布。';
    w.publish.msgKind = 'err';
    renderWorkshopScreen();
    return;
  }
  const author = String(w.publish.author || S.progress.playerId || '').trim().slice(0, 24);
  const title = (String(w.publish.title || '').trim() || String(w.name || '').trim() || '未命名关卡').slice(0, 40);
  const tags = [...new Set(String(w.publish.tags || '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean))]
    .slice(0, 5).map((s) => s.slice(0, 12));
  if (!author) { w.publish.msg = '请填写作者名'; w.publish.msgKind = 'err'; renderWorkshopScreen(); return; }
  w.publish.busy = true;
  w.publish.msg = '';
  renderWorkshopScreen();
  const res = await api('community/publish', { method: 'POST', body: { code: w.built.code, author, title, tags } });
  w.publish.busy = false;
  if (res.ok) {
    const pid = res.data.record && res.data.record.publishId;
    w.publish.msg = '已发布到社区' + (pid ? ' · ' + pid : '') + '（可到「社区」页查看）';
    w.publish.msgKind = 'ok';
    w.community.loaded = false;
    toast('已发布到社区', 'ok');
  } else {
    w.publish.msg = '发布失败：' + ((res.data && (res.data.detail || res.data.reason || res.data.code)) || ('HTTP_' + res.http));
    w.publish.msgKind = 'err';
    toast('发布失败', 'err');
  }
  if (S.screen === 'workshop') renderWorkshopScreen();
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(() => true, () => false);
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    return Promise.resolve(!!ok);
  } catch (e) {
    return Promise.resolve(false);
  }
}

/* ── 排行榜 ── */
async function openRank(tab = 'daily', levelId = 0) {
  clearTimeout(S.timer);
  stopArenaTick();
  S.screen = 'rank';
  S.cur = null;
  S.rank.tab = tab === 'level' ? 'level' : 'daily';
  S.rank.date = todayStr();
  if (levelId && levelId > 0) S.rank.levelId = levelId;
  $('#screen-home').hidden = true;
  $('#screen-play').hidden = true;
  $('#screen-rank').hidden = false;
  const wsHost = $('#screen-workshop');
  if (wsHost) wsHost.hidden = true;
  $('#modal-root').innerHTML = '';
  if (!S.campaign.length) await loadCampaign();
  await loadRank();
}

function renderRank() {
  if (S.screen !== 'rank') return;
  const host = $('#screen-rank');
  host.innerHTML = renderRankScreen(S.rank, { campaign: S.campaign, playerId: S.progress.playerId, local: STATIC_MODE });
}

async function loadRank() {
  const r = S.rank;
  r.loading = true;
  r.error = null;
  renderRank();
  const q = r.tab === 'daily'
    ? 'board/top?date=' + encodeURIComponent(r.date) + '&limit=50'
    : 'board/top?levelId=' + encodeURIComponent(r.levelId) + '&limit=50';
  const res = await api(q);
  if (S.screen !== 'rank') return;
  r.loading = false;
  if (res.ok && Array.isArray(res.data.items)) {
    r.items = res.data.items;
    r.count = Number(res.data.count) || res.data.items.length;
  } else {
    r.items = [];
    r.count = 0;
    r.error = (res.data && (res.data.code || res.data.reason)) || ('HTTP_' + res.http);
  }
  renderRank();
}

async function verifyBoard() {
  const r = S.rank;
  r.verify = { loading: true };
  renderRank();
  const res = await api('board/verify');
  if (S.screen !== 'rank') return;
  if (res.ok) {
    r.verify = { ok: true, checked: Number(res.data.checked) || 0, bad: Array.isArray(res.data.bad) ? res.data.bad : [] };
  } else {
    r.verify = { ok: false, error: (res.data && (res.data.code || res.data.reason)) || ('HTTP_' + res.http), bad: res.data && res.data.bad };
  }
  renderRank();
}

/* ── 全局事件 ── */
function refreshCurrentScreen() {
  if (S.screen === 'home') renderHome();
  else if (S.screen === 'rank') renderRank();
  else if (S.screen === 'workshop') renderWorkshopScreen();
  else refreshPlay();
}

async function onGlobalClick(e) {
  if (e.target instanceof Element && e.target.classList.contains('modal-backdrop')) {
    closeModal();
    return;
  }
  const el = e.target instanceof Element ? e.target.closest('[data-act],[data-step],[data-q]') : null;
  if (!el) return;
  const act = el.getAttribute('data-act');
  if (act) {
    switch (act) {
      case 'home': closeModal(); renderHome(); break;
      case 'workshop': closeModal(); openWorkshop(); break;
      case 'ws-tab': {
        const tab = el.getAttribute('data-tab');
        S.workshop.tab = ['make', 'import', 'community'].includes(tab) ? tab : 'make';
        renderWorkshopScreen();
        if (S.workshop.tab === 'community') loadCommunity(false);
        break;
      }
      case 'ws-add-ref': addRefInstr(); break;
      case 'ws-undo-ref': {
        if (S.workshop.ref.length) S.workshop.ref.pop();
        S.workshop.built = null;
        S.workshop.buildErr = '';
        renderWorkshopScreen();
        break;
      }
      case 'ws-build': runBuild(); break;
      case 'ws-copy': {
        if (S.workshop.built) {
          copyText(S.workshop.built.code).then((ok) => toast(ok ? '分享码已复制' : '复制失败：请长按/手动复制', ok ? 'ok' : 'warn'));
        }
        break;
      }
      case 'ws-play-built': {
        if (S.workshop.built) startLevel(S.workshop.built.level, null, true);
        break;
      }
      case 'ws-import': runImport(); break;
      case 'ws-community-refresh': loadCommunity(true); break;
      case 'ws-community-play': await playCommunity(el.getAttribute('data-id')); break;
      case 'ws-publish': await publishBuilt(); break;
      case 'rank': {
        const tab = el.getAttribute('data-tab') || 'daily';
        const lv = Number(el.getAttribute('data-level')) || 0;
        closeModal();
        await openRank(tab, lv);
        break;
      }
      case 'rank-tab': {
        const tab = el.getAttribute('data-tab') === 'level' ? 'level' : 'daily';
        if (S.rank.tab !== tab) { S.rank.tab = tab; await loadRank(); }
        break;
      }
      case 'rank-reload': await loadRank(); break;
      case 'verify-board': await verifyBoard(); break;
      case 'reload': await loadCampaign(); await loadDaily(true); break;
      case 'level': {
        const id = Number(el.getAttribute('data-id'));
        if (!id) return;
        if (!isUnlocked(S.progress, id)) { toast('先通关上一关（或开启首页的试玩模式）', 'warn'); return; }
        await startLevelById(id);
        break;
      }
      case 'daily': {
        if (S.daily) await startLevelById(S.daily.meta.levelId, { date: S.daily.date, meta: S.daily.meta, level: S.daily.level });
        else await loadDaily(true);
        break;
      }
      case 'toggle-sound': {
        const on = !(S.progress.sound !== false);
        S.progress.sound = on;
        saveProgress(S.progress);
        setSound(on);
        refreshCurrentScreen();
        toast(on ? '音效已开启' : '音效已关闭');
        break;
      }
      case 'toggle-unlock': {
        S.progress.unlockAll = !S.progress.unlockAll;
        saveProgress(S.progress);
        renderHome();
        toast(S.progress.unlockAll ? '试玩模式：全部关卡已解锁' : '试玩模式已关闭');
        break;
      }
      case 'tool': selectTool(el.getAttribute('data-gate')); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'reset': resetLevel(); break;
      case 'run': await run(); break;
      case 'hint': hint(); break;
      case 'solution': useSolution(); break;
      case 'tab': if (S.cur) { S.cur.tab = el.getAttribute('data-tab'); refreshPlay(); } break;
      case 'scrub': {
        if (!S.cur) return;
        const k = Number(el.getAttribute('data-step')) || 0;
        S.cur.viewStep = Math.max(0, Math.min(S.cur.instrs.length, k));
        refreshPlay();
        break;
      }
      case 'next': await nextLevel(); break;
      case 'retry': await retryLevel(); break;
      case 'submit': await submitScore(); break;
      case 'achievements': closeModal(); openAchievements(); break;
      case 'close-modal': closeModal(); break;
      case 'cycle-theme': cycleTheme(); break;
      case 'share-game': await shareGame(); break;
      case 'share-result': await shareResult(); break;
      case 'arena': closeModal(); openArenaMenu(); break;
      case 'arena-rush': closeModal(); openArenaRush(); break;
      case 'arena-again': closeModal(); openArenaRush(); break;
      case 'arena-skip': skipRushLevel(); break;
      case 'arena-quit': endRush('quit'); break;
      case 'arena-share': await shareRush(); break;
      case 'pk-create': await createPkChallenge(); break;
      case 'pk-accept': await acceptPk(); break;
      case 'pk-rematch': pkRematch(); break;
      case 'pk-copy': {
        const c = S.cur;
        if (c && c.pk && c.pk.code) {
          copyText(c.pk.code).then((ok) => toast(ok ? '对决码已复制' : '复制失败：请长按/手动复制', ok ? 'ok' : 'warn'));
        }
        break;
      }
      case 'pk-share': {
        const c = S.cur;
        if (c && c.pk && c.pk.code) {
          await sharePk('我发起了 LOOM-0 量子对决！把这条对决码粘贴进游戏首页「⚔ 竞技场 → 好友对决 → 应战」： ' + c.pk.code);
        }
        break;
      }
      default: break;
    }
    return;
  }
  const cur = S.cur;
  if (!cur || S.screen !== 'play') return;
  if (el.classList.contains('gate') && el.hasAttribute('data-step')) {
    onGateClick(Number(el.getAttribute('data-step')));
    return;
  }
  if (el.classList.contains('wire-hit') && el.hasAttribute('data-q')) {
    onWire(Number(el.getAttribute('data-q')));
  }
}

function onGlobalKey(e) {
  if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (S.screen !== 'play' || !S.cur) return;
  const cur = S.cur;
  if (e.key === 'Escape') {
    if (cur.cnotControl !== null) { cur.cnotControl = null; refreshPlay(); }
    else if (cur.modalOpen) closeModal();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (cur.modalOpen || cur.running) return;
  const idx = Number(e.key) - 1;
  if (Number.isInteger(idx) && idx >= 0 && idx < cur.level.gateSet.length) {
    e.preventDefault();
    selectTool(cur.level.gateSet[idx]);
  }
}

/* ── PWA / 离线 ── */
function setupOffline() {
  const badge = $('#net-badge');
  const sync = () => { if (badge) badge.hidden = navigator.onLine !== false; };
  window.addEventListener('online', () => { sync(); toast('网络已恢复', 'ok'); });
  window.addEventListener('offline', () => { sync(); toast('已离线 · 已缓存的关卡仍可继续游玩', 'warn'); });
  sync();
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
    });
  }
}

/* ── 启动 ── */
function boot() {
  S.progress = loadProgress();
  ensurePlayerId(S.progress);
  setSound(S.progress.sound !== false);
  applyTheme(S.progress.theme);
  renderHome();
  document.addEventListener('click', (e) => { onGlobalClick(e); });
  document.addEventListener('keydown', onGlobalKey);
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || !t.id) return;
    if (t.id === 'rank-level') {
      S.rank.levelId = Math.max(1, Number(t.value) || 1);
      loadRank();
      return;
    }
    if (S.screen !== 'workshop') return;
    const w = S.workshop;
    if (t.id === 'ws-n') {
      w.n = Math.max(2, Math.min(4, Number(t.value) || 2));
      normalizeDraft(w);
      w.built = null;
      w.buildErr = '';
      renderWorkshopScreen();
    } else if (t.id === 'ws-gate') {
      w.draft.gate = t.value;
      normalizeDraft(w);
      renderWorkshopScreen();
    } else if (t.id === 'ws-q') {
      w.draft.q = Number(t.value) || 0;
      normalizeDraft(w);
      renderWorkshopScreen();
    } else if (t.id === 'ws-c') {
      w.draft.c = Number(t.value) || 0;
      normalizeDraft(w);
      renderWorkshopScreen();
    } else if (t.id === 'ws-t') {
      w.draft.t = Number(t.value) || 0;
      normalizeDraft(w);
      renderWorkshopScreen();
    } else if (t.id === 'ws-slack') {
      w.slack = Math.max(0, Number(t.value) || 0);
      w.built = null;
      w.buildErr = '';
      renderWorkshopScreen();
    }
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (!t || !t.id) return;
    const w = S.workshop;
    if (t.id === 'ws-name') w.name = t.value.slice(0, 40);
    else if (t.id === 'ws-code-in') { w.codeIn = t.value; w.importErr = ''; }
    else if (t.id === 'pk-code-in') { S.arenaUi.pkCodeIn = t.value; S.arenaUi.pkErr = ''; }
    else if (t.id === 'ws-author') w.publish.author = t.value.slice(0, 24);
    else if (t.id === 'ws-title') w.publish.title = t.value.slice(0, 40);
    else if (t.id === 'ws-tags') w.publish.tags = t.value.slice(0, 80);
  });
  setupOffline();
  loadCampaign().then(() => { loadDaily(); checkAchievements(); });
  // 首次交互时刷新一次 daily（如果先前失败）
  const retryDaily = () => {
    if (!S.daily && !S.dailyLoading) loadDaily();
  };
  window.addEventListener('focus', retryDaily);
}

boot();
