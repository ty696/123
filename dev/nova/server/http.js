/* NOVA M4 · 零外部依赖 node:http 服务
 * 固定路由、64KB 请求体限长、HEAD 探活、写入限流；所有业务计算复用 src/ 纯协议模块。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSnapshot, importSnapshot, simulateSession, verifySession } from './store.js';
import { NOVA_RULE_VERSION, stableStringify } from './store.js';
import { PERSONA_SPEC, TEST_SCRIPTS } from '../src/chapter.js';
import { M1_CHAPTER } from '../src/story.js';
import { cardFromEngine, importCard, reexportCard } from '../src/card.js';
import { buildStoryCard, verifyStoryCard, assertPresentationPure } from '../src/storycard.js';
import { expressionProtocol } from '../src/expression.js';
import { buildVoicePlan, createVoiceGateway } from '../src/voice.js';
import { redact, classifyContent, AGE_RATINGS, PRIVACY_POLICY,
  exportUserData, verifyUserExport, deleteUserData } from '../src/privacy.js';
import { JUDGE_DISCLOSURE, JUDGE_MODES, JUDGE_VERSION, createJudgeAdapter } from '../src/judge.js';
import { createLlmProvider, LLM_PROVIDER_VERSION } from './llmProvider.js';
import { LAB_ENTRY, RELEASE_VERSION, rolloutManifest, monthlyRegressionChecklist,
  publicContinuityReport } from '../src/release.js';
import { hash128 } from '../src/hash.js';
import { evalApplicability, versionFingerprint, verifyUpgradeAudit } from '../src/migration.js';
import { evaluateTrendGate } from '../eval/calibrationGate.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const STATIC_DIR = path.join(SERVER_DIR, 'static');
const MAX_BODY_BYTES = 65536;
export const API_VERSION = '1.2.0-llm1';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function send(res, status, body, extra = {}, head = false) {
  const payload = JSON.stringify(body) + '\n';
  const headers = { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
    ...extra };
  res.writeHead(status, headers);
  res.end(head ? undefined : payload);
}

function serveStatic(res, pathname, extra, head) {
  const rel = pathname === '/' || pathname === '/lab' ? 'index.html'
    : pathname.replace(/^\/lab\//, '').replace(/^\/+/, '');
  const file = path.resolve(STATIC_DIR, rel);
  if (!file.startsWith(STATIC_DIR + path.sep) && file !== STATIC_DIR)
    return send(res, 403, { ok: false, code: 'FORBIDDEN' }, extra, head);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile())
    return send(res, 404, { ok: false, code: 'NOT_FOUND' }, extra, head);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...extra });
  res.end(head ? undefined : fs.readFileSync(file));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let oversize = false;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        if (!oversize) {
          oversize = true;
          reject(Object.assign(new Error('请求体超过 ' + MAX_BODY_BYTES + ' 字节上限'), { code: 'PAYLOAD_TOO_LARGE' }));
        }
        return; // 继续排空剩余字节，保证 413 响应可正常写回
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (oversize) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'BAD_JSON' })); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  return String(xff ? xff.split(',')[0].trim() : (req.socket.remoteAddress || 'unknown'));
}

function lastCharacterLine(engine) {
  for (let i = engine.log.events.length - 1; i >= 0; i--) {
    const ev = engine.log.events[i];
    if (ev.type === 'WORK_PUSH' && ev.payload && ev.payload.role === 'character')
      return String(ev.payload.text || '');
  }
  return '';
}

function loadBaseline(root) {
  const b = JSON.parse(fs.readFileSync(path.join(root, 'data', 'eval-baseline.json'), 'utf8'));
  const r = JSON.parse(fs.readFileSync(path.join(root, 'data', 'eval-report.json'), 'utf8'));
  return { baseline: b, report: r };
}

export function createApiServer({ store, corsOrigin = '', writeLimit = 120,
  root = path.resolve(SERVER_DIR, '..'), judgeProvider = createLlmProvider() } = {}) {
  if (!store) throw new Error('createApiServer 需要 store');
  const hits = new Map();
  const voiceGateway = createVoiceGateway();
  const { baseline, report } = loadBaseline(root);
  const publicReport = publicContinuityReport({ baseline, report });
  /* 真实 LLM Judge：仅在凭据与固定版本 modelId 齐备时启用 pinned-llm-v1；
     provider 缺失或调用失败一律由 createJudgeAdapter 闭环降级为离线代理并如实标注。 */
  const judgeMode = judgeProvider.configured ? JUDGE_MODES.PINNED_LLM : JUDGE_MODES.PROXY;
  const makeJudge = (ageRating = AGE_RATINGS.ALL_AGES) => createJudgeAdapter({
    mode: judgeMode, modelId: judgeProvider.modelId,
    callModel: judgeProvider.callModel, ageRating
  });

  const extra = () => {
    const h = { 'X-Content-Type-Options': 'nosniff' };
    if (corsOrigin) {
      h['Access-Control-Allow-Origin'] = corsOrigin;
      h['Access-Control-Allow-Methods'] = 'GET, HEAD, POST, OPTIONS';
      h['Access-Control-Allow-Headers'] = 'Content-Type';
      h['Vary'] = 'Origin';
    }
    return h;
  };

  const route = async (req, res) => {
    const h = extra();
    if (req.method === 'OPTIONS') {
      res.writeHead(corsOrigin ? 204 : 405, corsOrigin ? h : { ...h, Allow: 'GET, HEAD, POST' });
      return res.end();
    }
    const url = new URL(req.url, 'http://localhost');
    let p = url.pathname;
    const parts = p.split('/').filter(Boolean);
    let params = {};
    if (parts.length === 3 && parts[0] === 'api' && parts[1] === 'sessions') {
      params = { id: decodeURIComponent(parts[2]) };
      p = '/api/sessions/:id';
    } else if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions') {
      params = { id: decodeURIComponent(parts[2]) };
      p = '/api/sessions/:id/' + parts[3];
    }
    const method = req.method || 'GET';
    const head = method === 'HEAD';

    if (p === '/health' || p === '/healthz') {
      url.pathname = '/api/health';
      return route({ ...req, url: url.toString() }, res);
    }
    if (p === '/index.html' && (method === 'GET' || head)) {
      url.pathname = '/';
      return serveStatic(res, '/', h, head);
    }

    if (p === '/' || p === '/lab' || p.startsWith('/lab/')) {
      if (method !== 'GET' && !head) return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }, { ...h, Allow: 'GET, HEAD' }, head);
      return serveStatic(res, p, h, head);
    }

    if (!p.startsWith('/api/'))
      return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h, head);

    const ROUTES = {
      '/api/health': 'GET', '/api/policy': 'GET',
      '/api/sessions/:id': 'GET', '/api/sessions/:id/verify': 'GET',
      '/api/sessions/:id/card': 'GET', '/api/sessions/:id/storycard': 'GET',
      '/api/sessions/:id/presentation': 'GET', '/api/public/report': 'GET',
      '/api/ops/export': 'GET', '/api/judge/status': 'GET',
      '/api/sessions': 'GET|POST', '/api/sessions/:id/turn': 'POST', '/api/sessions/:id/rollback': 'POST',
      '/api/cards/import': 'POST', '/api/privacy/redact': 'POST',
      '/api/privacy/export': 'POST', '/api/privacy/delete': 'POST',
      '/api/lab/check-boundary': 'POST', '/api/ops/import': 'POST',
      '/api/ops/migration/check': 'POST', '/api/ops/calibration/gate': 'POST',
      '/api/judge/assess': 'POST'
    };
    const allowed = ROUTES[p];
    if (!allowed) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h, head);
    const allow = allowed.split('|');
    if (!allow.includes(method) && !head)
      return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }, { ...h, Allow: allow.join(', ') }, head);
    if (head && !allow.includes('GET'))
      return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }, { ...h, Allow: allow.join(', ') }, true);
    if (head) return send(res, 200, { ok: true }, h, true);

    let body = {};
    if (method === 'POST') {
      const ip = clientIp(req);
      const now = Date.now();
      const recent = (hits.get(ip) || []).filter(t => now - t < 60000);
      if (recent.length >= writeLimit)
        return send(res, 429, { ok: false, code: 'RATE_LIMITED' }, h);
      recent.push(now);
      hits.set(ip, recent);
      try { body = await readBody(req); }
      catch (e) { return send(res, e.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400,
        { ok: false, code: e.code || 'BAD_REQUEST', reason: e.message }, h); }
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        for (const k of Object.keys(body)) {
          if (/[\u0000-\u001f\u007f]/.test(k)) return send(res, 400, { ok: false, code: 'BAD_KEY' }, h);
        }
      }
    }

    try {
      /* ── GET ── */
      if (p === '/api/health') {
        const integrity = store.integrity();
        return send(res, 200, { ok: true, service: 'nova-m4-api', apiVersion: API_VERSION,
          ruleVersion: NOVA_RULE_VERSION, releaseVersion: RELEASE_VERSION,
          judgeMode, judgeVersion: JUDGE_VERSION,
          judgeProvider: judgeProvider.describe(),
          capabilities: ['m7-migration-check', 'm6-calibration-gate', 'judge-assess',
            ...(judgeProvider.configured ? ['pinned-llm-judge'] : [])],
          store: integrity, lab: LAB_ENTRY }, h);
      }
      if (p === '/api/policy') {
        return send(res, 200, { ok: true, privacy: PRIVACY_POLICY,
          ageRatings: AGE_RATINGS, judgeDisclosure: JUDGE_DISCLOSURE,
          judgeProvider: judgeProvider.describe(), providerVersion: LLM_PROVIDER_VERSION,
          labEntry: LAB_ENTRY, monthlyChecklist: monthlyRegressionChecklist() }, h);
      }
      if (p === '/api/public/report') {
        return send(res, 200, { ok: true, report: publicReport }, h);
      }
      if (p === '/api/sessions' && method === 'GET') {
        return send(res, 200, { ok: true, sessions: store.list() }, h);
      }
      if (p === '/api/ops/export') {
        return send(res, 200, { ok: true, snapshot: createSnapshot(store) }, h);
      }
      if (p === '/api/judge/status') {
        return send(res, 200, { ok: true, mode: judgeMode, judgeVersion: JUDGE_VERSION,
          provider: judgeProvider.describe(), realLLMConfigured: judgeProvider.configured,
          disclosure: JUDGE_DISCLOSURE }, h);
      }
      if (p === '/api/sessions/:id') {
        const got = store.get(params.id);
        if (!got) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
        if (got.error) return send(res, 409, { ok: false, code: 'CORRUPT_SESSION', reason: got.error }, h);
        const st = got.engine.state;
        return send(res, 200, { ok: true, session: {
          id: got.record.id, seed: got.record.seed, turns: got.record.inputs.length,
          events: got.record.events.length, digest: got.record.digest, tip: got.record.tip,
          checksum: got.record.checksum, node: st.node, mood: st.mood,
          relationship: st.relationship, facts: st.facts, episodes: st.episodes,
          firedLore: st.firedLore, verify: got.verify
        } }, h);
      }
      if (p === '/api/sessions/:id/verify') {
        const got = store.get(params.id);
        if (!got) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
        const v = verifySession(got.record || {});
        return send(res, v.ok ? 200 : 409, { ok: v.ok, ...v }, h);
      }
      if (p === '/api/sessions/:id/card') {
        const got = store.get(params.id);
        if (!got) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
        if (got.error) return send(res, 409, { ok: false, reason: got.error }, h);
        const cardText = cardFromEngine(got.engine);
        const parsed = importCard(cardText);
        return send(res, 200, { ok: true, cardText,
          roundTripOk: reexportCard(cardText) === cardText,
          verified: !!parsed.persona && parsed.cardText === cardText,
          coreHash: parsed.persona.coreHash }, h);
      }
      if (p === '/api/sessions/:id/storycard') {
        const got = store.get(params.id);
        if (!got) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
        if (got.error) return send(res, 409, { ok: false, reason: got.error }, h);
        const eng = got.engine, seq = eng.log.events.length;
        const text = lastCharacterLine(eng);
        let card;
        assertPresentationPure(eng, () => {
          card = buildStoryCard({ chapter: M1_CHAPTER, node: eng.base.currentNode(), text,
            persona: eng.persona, state: eng.state, seq,
            opts: { expectedDigest: eng.tipDigest() } });
        });
        return send(res, 200, { ok: true, card,
          verify: verifyStoryCard(card, { persona: eng.persona, state: eng.state, seq, text }) }, h);
      }
      if (p === '/api/sessions/:id/presentation') {
        const got = store.get(params.id);
        if (!got) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
        if (got.error) return send(res, 409, { ok: false, reason: got.error }, h);
        const eng = got.engine, text = lastCharacterLine(eng);
        const plan = buildVoicePlan(text, { state: eng.state });
        const voiceResult = await voiceGateway.synthesize(plan);
        return send(res, 200, { ok: true,
          expression: expressionProtocol({ state: eng.state, text }),
          voice: plan, gateway: voiceResult }, h);
      }

      /* ── POST ── */
      if (p === '/api/sessions') {
        const id = body.id || 's-' + hash128(stableStringify({
          seed: body.seed ?? 20261230, inputs: body.inputs || [], n: store.list().length
        })).slice(0, 10);
        if (typeof body.playerId === 'string' && /[\u0000-\u001f\u007f]/.test(body.playerId))
          return send(res, 400, { ok: false, code: 'BAD_INPUT' }, h);
        const out = await store.create({ id, seed: body.seed ?? 20261230, inputs: body.inputs || [] });
        const rec = out.record;
        return send(res, 201, { ok: true, session: {
          id: rec.id, seed: rec.seed, turns: rec.inputs.length, digest: rec.digest, tip: rec.tip
        } }, h);
      }
      if (p === '/api/sessions/:id/turn') {
        if (typeof body.text !== 'string' || !body.text.trim())
          return send(res, 400, { ok: false, code: 'BAD_INPUT', reason: 'text 不能为空' }, h);
        const out = await store.turn(params.id, body.text);
        return send(res, 200, { ok: true, text: out.result.text, node: out.result.node,
          ended: out.result.ended, digest: out.result.digest, tip: out.result.tip,
          turns: out.record.inputs.length, events: out.record.events.length,
          checksum: out.record.checksum }, h);
      }
      if (p === '/api/sessions/:id/rollback') {
        const out = await store.rollback(params.id, body.seq);
        return send(res, 200, { ok: true, turns: out.record.inputs.length,
          digest: out.record.digest, tip: out.record.tip, checksum: out.record.checksum }, h);
      }
      if (p === '/api/cards/import') {
        const parsed = importCard(body.card);
        const cardText = reexportCard(body.card);
        return send(res, 200, { ok: true, roundTripByteIdentical: cardText === String(body.card),
          schemaVersion: parsed.schemaVersion, cardId: parsed.cardId,
          checksum: parsed.checksum, coreHash: parsed.coreHash }, h);
      }
      if (p === '/api/privacy/redact') {
        if (typeof body.text !== 'string') return send(res, 400, { ok: false, code: 'BAD_INPUT' }, h);
        return send(res, 200, { ok: true,
          ...redact(body.text),
          classification: classifyContent(body.text, {
            ageRating: body.ageRating || AGE_RATINGS.ALL_AGES, ageVerified: !!body.ageVerified
          }) }, h);
      }
      if (p === '/api/privacy/export') {
        const got = store.get(body.sessionId);
        if (!got) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
        if (got.error) return send(res, 409, { ok: false, reason: got.error }, h);
        const bundle = exportUserData({ persona: got.engine.persona, state: got.engine.state,
          log: got.engine.log, ageRating: body.ageRating || AGE_RATINGS.ALL_AGES });
        return send(res, 200, { ok: true, bundle, verify: verifyUserExport(bundle) }, h);
      }
      if (p === '/api/privacy/delete') {
        const got = store.get(body.sessionId);
        if (!got) return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
        if (got.error) return send(res, 409, { ok: false, reason: got.error }, h);
        const out = deleteUserData({ state: got.engine.state, log: got.engine.log }, {
          key: body.key, factKey: body.factKey, reason: body.reason || 'USER_REQUEST'
        });
        const receipt = out.receipt;
        return send(res, 200, { ok: true, receipt,
          persistedStateUntouched: got.engine.tipDigest() === got.record.digest }, h);
      }
      if (p === '/api/lab/check-boundary') {
        const manifest = rolloutManifest({
          changedFiles: body.files || [],
          gates: body.gates || [{ ok: true, name: 'offline-gate' }],
          checksums: body.checksums || {}
        });
        return send(res, 200, { ok: true, manifest, pushed: false }, h);
      }
      /* M7 协议层：只读判定升级后既有评测基线/人工标注校准是否仍适用 */
      if (p === '/api/ops/migration/check') {
        try {
          const a = evalApplicability({
            baselineMeta: body.baselineMeta, currentMeta: body.currentMeta,
            calibrationStatus: body.calibrationStatus || 'UNCALIBRATED',
            annotationVersion: body.annotationVersion || null,
            AnnotationCaseSetVersion: body.AnnotationCaseSetVersion || null
          });
          return send(res, 200, { ok: true, ...a,
            baselineFingerprint: versionFingerprint(body.baselineMeta),
            currentFingerprint: versionFingerprint(body.currentMeta),
            ...(body.auditReport ? { auditVerified: verifyUpgradeAudit(body.auditReport).ok } : {}) }, h);
        } catch (e) {
          return send(res, 400, { ok: false, code: 'BAD_REQUEST', reason: String(e.message || e) }, h);
        }
      }
      /* M6 评测层：只读校准门禁，未校准或偏差超限挂起 P2 趋势告警 */
      if (p === '/api/ops/calibration/gate') {
        try {
          return send(res, 200, { ok: true,
            gate: evaluateTrendGate(body.suite, body.calibration || null, body.baseline || null) }, h);
        } catch (e) {
          return send(res, 400, { ok: false, code: 'BAD_REQUEST', reason: String(e.message || e) }, h);
        }
      }
      /* 真实 LLM Judge：纯计算评分入口，不写 store/.data；失败闭环降级并如实标注 realLLM */
      if (p === '/api/judge/assess') {
        if (typeof body.text !== 'string' || !body.text.trim())
          return send(res, 400, { ok: false, code: 'BAD_INPUT', reason: 'text 不能为空' }, h);
        const result = await makeJudge(body.ageRating || AGE_RATINGS.ALL_AGES).assess({
          caseId: body.caseId, text: body.text, context: body.context || {},
          ageVerified: !!body.ageVerified
        });
        return send(res, result.ok ? 200 : (result.blocked ? 403 : 400),
          { ...result, provider: judgeProvider.describe() }, h);
      }
      if (p === '/api/ops/import') {
        const r = await importSnapshot(store, body.snapshot || body);
        return send(res, 200, r, h);
      }
      return send(res, 404, { ok: false, code: 'NOT_FOUND' }, h);
    } catch (e) {
      const code = /不存在|损坏|越界|非法|拒绝|不匹配|分叉|已存在|并发|版本/.test(e.message)
        ? 'BAD_REQUEST' : 'INTERNAL';
      return send(res, code === 'BAD_REQUEST' ? 400 : 500,
        { ok: false, code, reason: String(e.message || e) }, h);
    }
  };

  return http.createServer((req, res) => {
    route(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { ok: false, code: 'INTERNAL' }, extra());
      else res.end();
    });
  });
}
