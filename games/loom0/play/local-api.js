/* LOOM-0 可玩客户端 · 静态托管的浏览器内接口（local-api）
 * 仅在静态站点（GitHub Pages 等没有 Node 后端的托管）下由 api.js 启用，接口形状与 server/http.js 对齐。
 * 纪律：所有校验复用同一套内核（不另写规则）——
 *  - 关卡：随站点打包的 data/campaign.json（构建时由 loom0/data/campaign.json 生成）
 *  - 每日挑战：dailyChallenge(date, campaign) 确定性选关，与服务端同算法
 *  - 榜单：Leaderboard（campaign 模式）逐条重放校验后写入本机；全榜复核逐条重放
 *  - 社区：CommunityHub 重新解码分享码并核对摘要与下界
 * 边界：数据只保存在本机浏览器 localStorage，不跨设备、不跨浏览器共享，也不冒充线上全站榜。
 */
import { dailyChallenge } from '../kernel/daily.js';
import { Leaderboard, BOARD_VERSION } from '../kernel/leaderboard.js';
import { CommunityHub, COMMUNITY_VERSION } from '../kernel/community.js';
import { levelHash } from '../kernel/level.js';
import { RULE_VERSION } from '../kernel/fingerprint.js';

const BOARD_KEY = 'loom0.static.board.v1';
const COMMUNITY_KEY = 'loom0.static.community.v1';
const REASON_STATUS = {
  DUPLICATE: 409, FAIL_BOUNDARY: 403, FAIL_GATE: 422, FAIL_DAILY: 400,
  FAIL_LEVEL_HASH: 400, FAIL_SOLUTION: 400, CLAIM_MISMATCH: 400, FAIL_CODE: 400, FAIL_PLAYER: 400
};

let campaignPromise = null;

function loadCampaign() {
  if (!campaignPromise) {
    const url = new URL('../data/campaign.json', import.meta.url).href;
    campaignPromise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error('关卡数据载入失败（HTTP ' + res.status + '）');
        return res.json();
      })
      .then((c) => {
        if (!c || !Array.isArray(c.levels) || !c.levels.length) throw new Error('关卡数据为空或格式不符');
        return c;
      });
    campaignPromise.catch(() => { campaignPromise = null; });
  }
  return campaignPromise;
}

function readRows(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function writeRows(key, rows) {
  try {
    localStorage.setItem(key, JSON.stringify(rows));
    return true;
  } catch (e) {
    return false;
  }
}

function stripInstrs(row) {
  const { instrs, ...rest } = row;
  void instrs;
  return rest;
}

const okRes = (data, http = 200) => ({ http, ok: true, data: { ok: true, ...data } });
const failRes = (code, http = 400, extra = {}) => ({ http, ok: false, data: { ok: false, code, ...extra } });

export async function localApi(path, { method = 'GET', body } = {}) {
  const [rawPath, rawQuery = ''] = String(path).replace(/^\//, '').split('?');
  const q = new URLSearchParams(rawQuery);
  const p = rawPath;

  let campaign;
  try {
    campaign = await loadCampaign();
  } catch (e) {
    return failRes('STATIC_DATA', 500, { detail: String(e.message || e) });
  }

  if (p === 'health' && method === 'GET') {
    return okRes({
      service: 'loom0-static-api',
      static: true,
      apiVersion: '1.1.0-static',
      ruleVersion: RULE_VERSION,
      versions: { board: BOARD_VERSION, community: COMMUNITY_VERSION },
      campaign: { levels: campaign.levels.length, masterSeed: String(campaign.masterSeed || '') }
    });
  }

  if (p === 'levels' && method === 'GET') {
    const items = campaign.levels.map((l) => ({
      id: l.id, name: l.name, n: l.n, gateSet: [...l.gateSet], budget: l.budget,
      parGates: l.proof.reference.metrics.gates, levelHash: levelHash(l)
    }));
    return okRes({ total: items.length, items });
  }

  const levelMatch = /^levels\/(\d+)$/.exec(p);
  if (levelMatch && method === 'GET') {
    const level = campaign.levels.find((l) => l.id === Number(levelMatch[1]));
    if (!level) return failRes('NOT_FOUND', 404, { reason: 'FAIL_LEVEL_HASH' });
    return okRes({ level, levelHash: levelHash(level) });
  }

  if (p === 'daily' && method === 'GET') {
    try {
      const c = dailyChallenge(q.get('date'), campaign);
      const { level, ...meta } = c;
      return okRes(q.get('includeLevel') === '0' ? { ...meta } : { ...meta, level });
    } catch (e) {
      return failRes('FAIL_DAILY', 400, { reason: 'FAIL_DAILY', detail: String(e.message || e) });
    }
  }

  if (p === 'board/top' && method === 'GET') {
    const date = q.get('date') || null;
    const levelId = q.get('levelId') === null ? null : Number(q.get('levelId'));
    const limit = Math.max(1, Math.min(100, Number(q.get('limit')) || 20));
    const board = new Leaderboard({ campaign, mode: 'campaign', store: readRows(BOARD_KEY) });
    const rows = board.top(limit, { date, levelId }).map(stripInstrs);
    return okRes({ count: rows.length, items: rows });
  }

  if (p === 'board/submit' && method === 'POST') {
    const b = body && typeof body === 'object' ? body : {};
    const pid = String(b.playerId || '');
    if (!pid || pid.trim() !== pid || /[\u0000-\u001f\u007f<>]/.test(pid))
      return failRes('FAIL_PLAYER', 400, { reason: 'FAIL_PLAYER', detail: 'playerId 含非法字符' });
    const levelId = Number(b.levelId);
    const canonical = campaign.levels.find((l) => l.id === levelId);
    if (!canonical)
      return failRes('FAIL_LEVEL_HASH', 400, { reason: 'FAIL_LEVEL_HASH', detail: '关卡不在权威关卡池中' });
    const date = b.date === undefined ? null : b.date;
    let challenge = null;
    if (date !== null) {
      try { challenge = dailyChallenge(date, campaign); }
      catch (e) { return failRes('FAIL_DAILY', 400, { reason: 'FAIL_DAILY', detail: String(e.message || e) }); }
    }
    const board = new Leaderboard({ campaign, mode: 'campaign', store: readRows(BOARD_KEY) });
    const len = board.rows.length;
    const r = board.submit({ playerId: pid, date, levelId, level: canonical, instrs: b.instrs, challenge });
    if (!r.ok) return { http: REASON_STATUS[r.reason] || 400, ok: false, data: { ok: false, code: r.reason, ...r } };
    if (!writeRows(BOARD_KEY, board.rows)) {
      board.rows.length = len;
      return failRes('STORAGE_FULL', 507, { detail: '本机存储不可用或已满，无法写入榜单' });
    }
    return okRes({ record: r.record }, 201);
  }

  if (p === 'board/verify' && method === 'GET') {
    const board = new Leaderboard({ campaign, mode: 'campaign', store: readRows(BOARD_KEY) });
    const check = board.verifyAll();
    return { http: check.ok ? 200 : 409, ok: check.ok, data: { ok: check.ok, ...check } };
  }

  if (p === 'community' && method === 'GET') {
    const hub = new CommunityHub({ store: readRows(COMMUNITY_KEY) });
    const out = hub.browse({
      tag: q.get('tag') || null,
      author: q.get('author') || null,
      offset: Number(q.get('offset')) || 0,
      limit: q.get('limit') || 20
    });
    return okRes(out);
  }

  if (p === 'community/publish' && method === 'POST') {
    const b = body && typeof body === 'object' ? body : {};
    const hub = new CommunityHub({ store: readRows(COMMUNITY_KEY) });
    const len = hub.records.length;
    const r = hub.publish({ code: b.code, author: b.author, title: b.title, tags: b.tags });
    if (!r.ok) return { http: REASON_STATUS[r.reason] || 400, ok: false, data: { ok: false, code: r.reason, ...r } };
    if (!writeRows(COMMUNITY_KEY, hub.records)) {
      hub.records.length = len;
      return failRes('STORAGE_FULL', 507, { detail: '本机存储不可用或已满，无法保存社区关卡' });
    }
    return okRes({ record: r.record }, 201);
  }

  if (p === 'community/verify' && method === 'GET') {
    const hub = new CommunityHub({ store: readRows(COMMUNITY_KEY) });
    const check = hub.verifyAll();
    return { http: check.ok ? 200 : 409, ok: check.ok, data: { ok: check.ok, ...check } };
  }

  const ugcMatch = /^community\/([A-Za-z0-9_-]+)$/.exec(p);
  if (ugcMatch && method === 'GET') {
    const hub = new CommunityHub({ store: readRows(COMMUNITY_KEY) });
    const r = hub.get(ugcMatch[1]);
    if (!r) return failRes('NOT_FOUND', 404);
    return okRes({ record: r });
  }

  return failRes('NOT_FOUND', 404, { detail: '静态版不支持该接口：' + p });
}
