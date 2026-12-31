/* LOOM-0 M4 · 真实 HTTP API（零外部依赖，node:http）
 * 路由固定、无路径拼接、请求体限长；所有成绩由服务端按 M0 内核重放，绝不采信客户端声称值。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULE_VERSION } from '../src/fingerprint.js';
import { dailyChallenge, verifyDailyChallenge } from '../src/daily.js';
import { BOARD_VERSION } from '../src/leaderboard.js';
import { levelHash } from '../src/level.js';
import { COMMUNITY_VERSION } from '../src/community.js';
import { LAB_VERSION, LAB_ENTRY, PROTECTED_ROOT, checkBoundary, rolloutManifest,
  monthlyRegressionChecklist } from '../src/lab.js';
import { canonicalBoardPayload } from './store.js';
import { createSnapshot, importSnapshot } from './snapshot.js';
import { verifyProtocolSnapshot } from '../src/snapshot.js';
import { collaborationGate, verifyParityReport } from '../src/parity.js';

export const API_VERSION = '1.1.0-m7';
export const MAX_BODY_BYTES = 64 * 1024;
const STATIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'static');
const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png' };

const REASON_STATUS = {
  DUPLICATE: 409,
  FAIL_BOUNDARY: 403,
  FAIL_GATE: 422,
  FAIL_DAILY: 400,
  FAIL_LEVEL_HASH: 400,
  FAIL_SOLUTION: 400,
  CLAIM_MISMATCH: 400,
  FAIL_CODE: 400,
  FAIL_PLAYER: 400
};

function send(res, status, body, extra = {}) {
  const head = res.req && res.req.method === 'HEAD';
  const payload = JSON.stringify(body) + '\n';
  const headers = { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(head ? { 'Content-Length': Buffer.byteLength(payload) } : {}), ...extra };
  res.writeHead(status, headers);
  res.end(head ? undefined : payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let oversize = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        oversize = true;
        chunks.length = 0;
        return; // 继续排空请求流，确保 413 响应能够完整发出
      }
      if (!oversize) chunks.push(c);
    });
    req.on('end', () => {
      if (oversize) return reject(Object.assign(
        new Error('请求体超过 ' + MAX_BODY_BYTES + ' 字节上限'), { code: 'PAYLOAD_TOO_LARGE' }));
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        const v = JSON.parse(raw);
        if (!v || typeof v !== 'object' || Array.isArray(v))
          reject(Object.assign(new Error('请求体须为 JSON 对象'), { code: 'BAD_JSON' }));
        else resolve(v);
      } catch (e) {
        reject(Object.assign(new Error('JSON 解析失败'), { code: 'BAD_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

function stripInstrs(row) {
  const { instrs, ...rest } = row;
  void instrs;
  return rest;
}

function sendFile(res, baseDir, rel, extra) {
  const file = path.resolve(baseDir, rel);
  if (!file.startsWith(baseDir + path.sep) && file !== baseDir) {
    return send(res, 403, { ok: false, code: 'FORBIDDEN' }, extra);
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile())
    return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const buf = fs.readFileSync(file);
  const head = res.req && res.req.method === 'HEAD';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache',
    ...(head ? { 'Content-Length': buf.length } : {}), ...extra });
  res.end(head ? undefined : buf);
}

function serveStatic(res, pathname, extra) {
  /* 可玩客户端：/play/* 从 static/play 提供；/kernel/* 只暴露 src 顶层内核 ES module */
  if (pathname === '/play/' || pathname.startsWith('/play/')) {
    const rel = pathname === '/play/' ? 'index.html' : pathname.slice('/play/'.length);
    return sendFile(res, path.join(STATIC_DIR, 'play'), rel, extra);
  }
  const rel = pathname === '/' || pathname === '/lab' || pathname === '/index.html'
    ? 'index.html' : pathname.replace(/^\/lab\//, '');
  return sendFile(res, STATIC_DIR, rel, extra);
}

export function createApiServer({ store, campaign, corsOrigin = '', writeLimit = 120 }) {
  if (!store || !campaign) throw new Error('createApiServer 需要 store 与 campaign');
  /* 公开写入接口的轻量滑动窗口限流（每 IP 每分钟；0 表示不限制） */
  const WINDOW_MS = 60000;
  const hits = new Map();
  function checkLimit(req) {
    if (!(writeLimit > 0)) return true;
    const ip = req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const times = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
    if (times.length >= writeLimit) { hits.set(ip, times); return false; }
    times.push(now);
    hits.set(ip, times);
    return true;
  }
  const extra = corsOrigin ? {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin'
  } : {};

  async function route(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, extra);
      return res.end();
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;
    const q = url.searchParams;
    const method = req.method === 'HEAD' ? 'GET' : (req.method || 'GET');

    /* 静态联调页：默认同源入口；HEAD 供预览探针快速探活 */
    if (p === '/' || p === '/index.html' || p === '/lab' || p.startsWith('/lab/')) {
      if (method !== 'GET') return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' },
        { ...extra, Allow: 'GET, HEAD' });
      return serveStatic(res, p, extra);
    }

    /* 可玩客户端 M4B：/play/ 静态入口（/play 相对重定向，兼容子路径部署）+ /kernel/ 只读内核模块 */
    if (p === '/play') {
      if (method !== 'GET') return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' },
        { ...extra, Allow: 'GET, HEAD' });
      res.writeHead(302, { Location: 'play/', ...extra });
      return res.end();
    }
    if (p === '/play/' || p.startsWith('/play/') || p.startsWith('/kernel/')) {
      if (method !== 'GET') return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' },
        { ...extra, Allow: 'GET, HEAD' });
      if (p.startsWith('/kernel/')) {
        const rel = p.slice('/kernel/'.length);
        if (!/^[A-Za-z0-9_-]+\.js$/.test(rel))
          return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra);
        return sendFile(res, SRC_DIR, rel, extra);
      }
      return serveStatic(res, p, extra);
    }

    /* 常见健康检查别名 */
    if (p === '/health' || p === '/healthz') {
      if (method !== 'GET') return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' },
        { ...extra, Allow: 'GET, HEAD' });
      return route({ method: req.method, url: '/api/health' }, res);
    }

    if (!p.startsWith('/api/'))
      return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra);

    const ROUTES = {
      '/api/health': 'GET', '/api/daily': 'GET', '/api/levels': 'GET',
      '/api/board/top': 'GET', '/api/board/verify': 'GET', '/api/board/submit': 'POST',
      '/api/community': 'GET', '/api/community/verify': 'GET', '/api/community/publish': 'POST',
      '/api/lab/info': 'GET', '/api/lab/check-boundary': 'POST',
      '/api/ops/export': 'GET', '/api/ops/import': 'POST',
      '/api/ops/verify-snapshot': 'POST', '/api/ops/parity': 'POST'
    };
    let allowed = ROUTES[p] || null;
    if (!allowed && (/^\/api\/levels\/\d+$/.test(p) || /^\/api\/board\/record\/\d+$/.test(p) ||
        /^\/api\/community\/[A-Za-z0-9_-]+$/.test(p))) allowed = 'GET';
    if (allowed && method !== allowed)
      return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }, { ...extra, Allow: allowed });

    /* ── GET 接口 ── */
    if (method === 'GET') {
      if (p === '/api/health') {
        return send(res, 200, {
          ok: true,
          service: 'loom0-m4-api',
          apiVersion: API_VERSION,
          ruleVersion: RULE_VERSION,
          versions: { board: BOARD_VERSION, community: COMMUNITY_VERSION, lab: LAB_VERSION },
          capabilities: ['m6-snapshot-verify', 'm7-parity-gate'],
          campaign: { levels: campaign.levels.length, masterSeed: String(campaign.masterSeed || '') },
          lab: { host: LAB_ENTRY.host, basePath: LAB_ENTRY.basePath, allowedPrefix: LAB_ENTRY.allowedPrefix },
          store: store.status({ verify: q.get('verify') !== '0' })
        }, extra);
      }
      if (p === '/api/daily') {
        const date = q.get('date');
        try {
          const c = dailyChallenge(date, campaign);
          const includeLevel = q.get('includeLevel') !== '0';
          const { level, ...meta } = c;
          return send(res, 200, { ok: true, ...meta, ...(includeLevel ? { level } : {}) }, extra);
        } catch (e) {
          return send(res, 400, { ok: false, reason: 'FAIL_DAILY', detail: String(e.message || e) }, extra);
        }
      }
      if (p === '/api/levels') {
        const items = campaign.levels.map(l => ({
          id: l.id, name: l.name, n: l.n, gateSet: [...l.gateSet], budget: l.budget,
          parGates: l.proof.reference.metrics.gates,
          levelHash: levelHash(l)
        }));
        return send(res, 200, { ok: true, total: items.length, items }, extra);
      }
      const levelMatch = /^\/api\/levels\/(\d+)$/.exec(p);
      if (levelMatch) {
        const id = Number(levelMatch[1]);
        const level = campaign.levels.find(l => l.id === id);
        if (!level) return send(res, 404, { ok: false, code: 'NOT_FOUND', reason: 'FAIL_LEVEL_HASH' }, extra);
        return send(res, 200, { ok: true, level, levelHash: levelHash(level) }, extra);
      }
      if (p === '/api/board/top') {
        const date = q.get('date') || null;
        const levelId = q.get('levelId') === null ? null : Number(q.get('levelId'));
        const limit = Math.max(1, Math.min(100, Number(q.get('limit')) || 20));
        const rows = store.board.top(limit, { date, levelId }).map(stripInstrs);
        return send(res, 200, { ok: true, count: rows.length, items: rows }, extra);
      }
      const recordMatch = /^\/api\/board\/record\/(\d+)$/.exec(p);
      if (recordMatch) {
        const seq = Number(recordMatch[1]);
        const r = store.board.rows.find(x => x.seq === seq);
        if (!r) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra);
        return send(res, 200, { ok: true, record: structuredClone(r) }, extra);
      }
      if (p === '/api/board/verify') {
        const check = store.board.verifyAll();
        return send(res, check.ok ? 200 : 409, { ok: check.ok, ...check }, extra);
      }
      if (p === '/api/community/verify') {
        const check = store.hub.verifyAll();
        return send(res, check.ok ? 200 : 409, { ok: check.ok, ...check }, extra);
      }
      if (p === '/api/community') {
        const tag = q.get('tag') || null;
        const author = q.get('author') || null;
        const offset = q.get('offset') || 0;
        const limit = q.get('limit') || 20;
        return send(res, 200, { ok: true, ...store.hub.browse({ tag, author, offset, limit }) }, extra);
      }
      const ugcMatch = /^\/api\/community\/([A-Za-z0-9_-]+)$/.exec(p);
      if (ugcMatch) {
        const r = store.hub.get(ugcMatch[1]);
        if (!r) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra);
        return send(res, 200, { ok: true, record: r }, extra);
      }
      if (p === '/api/ops/export') {
        return send(res, 200, { ok: true, snapshot: createSnapshot(store) }, extra);
      }
      if (p === '/api/lab/info') {
        return send(res, 200, {
          ok: true,
          entry: LAB_ENTRY,
          protectedRoot: PROTECTED_ROOT,
          checklist: monthlyRegressionChecklist()
        }, extra);
      }
      return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra);
    }

    /* ── POST 接口 ── */
    if (method === 'POST') {
      if (!checkLimit(req))
        return send(res, 429, { ok: false, code: 'RATE_LIMITED', detail: '写入过于频繁，请稍后重试' },
          { ...extra, 'Retry-After': '60' });
      const body = await readBody(req);
      if (p === '/api/board/submit') {
        const c = canonicalBoardPayload(body, campaign);
        if (!c.ok) return send(res, REASON_STATUS[c.reason] || 400, { ok: false, ...c }, extra);
        const r = await store.submitBoard(c.payload);
        return send(res, r.ok ? 201 : (REASON_STATUS[r.reason] || 400), r, extra);
      }
      if (p === '/api/community/publish') {
        const r = await store.publishCommunity({
          code: body.code, author: body.author, title: body.title, tags: body.tags
        });
        return send(res, r.ok ? 201 : (REASON_STATUS[r.reason] || 400), r, extra);
      }
      if (p === '/api/ops/import') {
        const r = await importSnapshot(store, body.snapshot || body);
        return send(res, r.ok ? 200 : 400, { ok: r.ok, ...r }, extra);
      }
      /* M6 协议层：离线复核任一端导出的快照，纯计算、不写入本服务存储 */
      if (p === '/api/ops/verify-snapshot') {
        try {
          const v = verifyProtocolSnapshot(body.snapshot || body, campaign, body.mode || 'campaign');
          return send(res, v.ok ? 200 : 400, v.ok
            ? { ok: true, boardRows: v.boardRows.length, communityRecords: v.communityRecords.length,
                checksum: v.checksum }
            : { ok: false, reason: v.reason, ...(v.bad ? { bad: v.bad } : {}) }, extra);
        } catch (e) {
          return send(res, 400, { ok: false, code: 'BAD_REQUEST', detail: String(e.message || e) }, extra);
        }
      }
      /* M7 协议层：双端产物清单对账与协作发布闸门，不读本地文件、不改数据 */
      if (p === '/api/ops/parity') {
        try {
          const report = collaborationGate({
            local: body.local, remote: body.remote, gates: body.gates || {},
            poolDiff: body.poolDiff || null,
            archiveOk: body.archiveOk !== false, boundaryOk: body.boundaryOk !== false
          });
          return send(res, 200, { ok: true, report, verify: verifyParityReport(report).ok }, extra);
        } catch (e) {
          return send(res, 400, { ok: false, code: 'BAD_REQUEST', detail: String(e.message || e) }, extra);
        }
      }
      if (p === '/api/lab/check-boundary') {
        const boundary = checkBoundary(body.files);
        const manifest = rolloutManifest({
          changedFiles: body.files,
          gates: body.gates,
          checksums: body.checksums || {}
        });
        return send(res, boundary.ok ? 200 : 403, { ok: boundary.ok, boundary, manifest, pushed: false }, extra);
      }
      return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra);
    }

    return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }, { ...extra, Allow: 'GET, POST, OPTIONS' });
  }

  return http.createServer((req, res) => {
    route(req, res).catch((e) => {
      if (res.headersSent) return;
      const code = e && e.code;
      if (code === 'PAYLOAD_TOO_LARGE')
        return send(res, 413, { ok: false, code, detail: e.message }, extra);
      if (code === 'BAD_JSON')
        return send(res, 400, { ok: false, code, detail: e.message }, extra);
      send(res, 500, { ok: false, code: 'INTERNAL_ERROR', detail: String(e && e.message || e) }, extra);
    });
  });
}
