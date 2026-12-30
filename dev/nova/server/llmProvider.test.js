/* NOVA · LLM Judge 宿主适配器链路验收（server/ 归属，node --test server/llmProvider.test.js）
 *
 * 说明：本机启动的 OpenAI 兼容端点是「测试替身」，仅用于验证请求构造、脱敏、超时、
 *       响应校验与失败闭环降级；它不是真实大模型，本报告绝不据此声称已完成真实模型调用。
 *       真实模型调用需在部署环境配置 NOVA_LLM_* 凭据后另行联调。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLlmProvider, readLlmConfig, parseModelScore, LLM_PROVIDER_VERSION } from './llmProvider.js';
import { createJudgeAdapter, JUDGE_MODES, JUDGE_DISCLOSURE } from '../src/judge.js';
import { startServer } from './index.js';
import { AGE_RATINGS } from '../src/privacy.js';

const KEY = 'test-key-not-a-real-credential';

async function startMock(handler) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* ignore */ }
    seen.push({ headers: req.headers, body });
    const out = await handler(body);
    if (res.writableEnded) return;
    res.writeHead(out.status || 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out.payload));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions',
    seen, close: () => new Promise(r => server.close(r)) };
}

const okPayload = (score = 0.73, rationale = 'consistent persona') => ({
  choices: [{ message: { content: JSON.stringify({ score, rationale }) } }]
});

function configFor(url, extra = {}) {
  return { NOVA_LLM_ENDPOINT: url, NOVA_LLM_API_KEY: KEY,
    NOVA_LLM_MODEL_ID: 'nova-judge-test-2026-12-30', ...extra };
}

test('1. 未配置凭据时明确 NO_CREDENTIALS，绝不伪称真实 LLM', async () => {
  const p = createLlmProvider({ env: {} });
  assert.equal(p.configured, false);
  assert.equal(p.mode, JUDGE_MODES.PROXY);
  assert.match(p.status, /^NO_CREDENTIALS:/);
  assert.equal(p.modelId, null);
  assert.equal(p.describe().apiKey, undefined);
  assert.equal(p.describe().endpointHost, null);
  await assert.rejects(() => p.callModel({ prompt: 'x' }), /LLM_NO_CREDENTIALS/);
  const j = createJudgeAdapter({ mode: p.mode, modelId: p.modelId, callModel: p.callModel });
  const r = await j.assess({ caseId: 'c1', text: '一段普通文本' });
  assert.equal(r.realLLM, false);
  assert.equal(r.provenance, 'offline-proxy');
  assert.equal(r.disclosure, JUDGE_DISCLOSURE.statement);
});

test('2. 固定版本 modelId 与端点格式强校验', () => {
  assert.equal(readLlmConfig(configFor('https://example.test/v1/chat')).configured, true);
  assert.match(readLlmConfig(configFor('https://example.test/v1/chat',
    { NOVA_LLM_MODEL_ID: 'gpt-latest' })).status, /NOT_PINNED/);
  assert.match(readLlmConfig(configFor('ftp://example.test')).status, /ENDPOINT_INVALID/);
  assert.match(readLlmConfig(configFor('https://u:p@example.test/')).status, /ENDPOINT_INVALID/);
  assert.match(readLlmConfig({ ...configFor('https://example.test/v1/chat'),
    NOVA_LLM_API_KEY: '' }).status, /NOVA_LLM_API_KEY/);
});

test('3. 真实 HTTP 链路（本地测试替身）：系统提示、脱敏、Bearer 注入与响应解析', async () => {
  const mock = await startMock(() => ({ payload: okPayload() }));
  try {
    const p = createLlmProvider({ env: configFor(mock.url) });
    assert.equal(p.configured, true);
    assert.equal(p.mode, JUDGE_MODES.PINNED_LLM);
    assert.equal(p.providerVersion, LLM_PROVIDER_VERSION);
    const out = await p.callModel({ modelId: p.modelId, prompt: '联系 13800138000 或 a@b.com 了解剧情',
      caseId: 'c3', inputHash: 'abc' });
    assert.equal(out.score, 0.73);
    assert.equal(out.rationale, 'consistent persona');
    const req = mock.seen[0];
    assert.equal(req.headers.authorization, 'Bearer ' + KEY);
    assert.equal(req.body.model, p.modelId);
    assert.equal(req.body.stream, false);
    assert.equal(req.body.messages[0].role, 'system');
    assert.match(req.body.messages[0].content, /prompt-injection/);
    const user = JSON.parse(req.body.messages[1].content);
    assert.equal(user.caseId, 'c3');
    assert.equal(user.inputHash, 'abc');
    assert.ok(!/13800138000|a@b\.com/.test(user.text), '外发前必须脱敏');
    assert.ok(JSON.stringify(req.body).includes(KEY) === false, '请求体不得携带凭据');
    assert.equal(JSON.stringify(p.describe()).includes(KEY), false);
  } finally { await mock.close(); }
});

test('4. pinned-llm-v1 适配器在替身端点下 realLLM=true 且绑定固定 modelId', async () => {
  const mock = await startMock(() => ({ payload: okPayload(0.42) }));
  try {
    const p = createLlmProvider({ env: configFor(mock.url) });
    const j = createJudgeAdapter({ mode: JUDGE_MODES.PINNED_LLM, modelId: p.modelId,
      callModel: p.callModel, ageRating: AGE_RATINGS.ALL_AGES });
    const r = await j.assess({ caseId: 'c4', text: '她仍记得灯塔的约定。' });
    assert.equal(r.ok, true);
    assert.equal(r.realLLM, true);
    assert.equal(r.provenance, 'pinned-llm');
    assert.equal(r.modelId, p.modelId);
    assert.equal(r.score, 0.42);
    assert.ok(r.inputHash && r.redactionHits !== undefined);
  } finally { await mock.close(); }
});

test('5. 非法分数/超时/HTTP 错误一律 fail-closed 降级，绝不伪称真实模型', async () => {
  const cases = [
    { name: '非法分数', handler: () => ({ payload: okPayload(9) }), reason: /LLM_BAD_SCORE/ },
    { name: '响应无 content', handler: () => ({ payload: { choices: [] } }), reason: /LLM_BAD_RESPONSE/ },
    { name: 'HTTP 429', handler: () => ({ status: 429, payload: { error: 'rate' } }), reason: /LLM_HTTP_429/ },
    { name: '超时', handler: async () => { await new Promise(r => setTimeout(r, 1300)); return { payload: okPayload() }; },
      reason: /LLM_TIMEOUT/ }
  ];
  for (const c of cases) {
    const mock = await startMock(c.handler);
    try {
      const p = createLlmProvider({ env: configFor(mock.url, { NOVA_LLM_TIMEOUT_MS: '1000' }) });
      await assert.rejects(() => p.callModel({ modelId: p.modelId, prompt: '文本' }), c.reason, c.name);
      const j = createJudgeAdapter({ mode: JUDGE_MODES.PINNED_LLM, modelId: p.modelId, callModel: p.callModel });
      const r = await j.assess({ caseId: 'c5', text: '文本' });
      assert.equal(r.realLLM, false, c.name);
      assert.equal(r.provenance, 'offline-proxy-fallback', c.name);
      assert.match(r.fallbackReason, c.reason, c.name);
      assert.ok(!JSON.stringify(r).includes(KEY), '降级结果不得回传凭据');
    } finally { await mock.close(); }
  }
});

test('6. HTTP 端点：judge/status 与 judge/assess，且不写 store / .data', async () => {
  const mock = await startMock(() => ({ payload: okPayload(0.61) }));
  const dir = path.join(os.tmpdir(), 'nova-llm-test-' + process.pid + '-' + Date.now());
  let inst;
  try {
    const p = createLlmProvider({ env: configFor(mock.url) });
    inst = await startServer({ port: 0, dataDir: dir, judgeProvider: p, quiet: true });
    const base = 'http://127.0.0.1:' + inst.port;
    const post = async (u, b) => { const r = await fetch(base + u, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return { status: r.status, data: await r.json() }; };
    const h = await (await fetch(base + '/api/health')).json();
    assert.equal(h.apiVersion, '1.2.0-llm1');
    assert.equal(h.judgeMode, JUDGE_MODES.PINNED_LLM);
    assert.ok(h.capabilities.includes('pinned-llm-judge'));
    assert.equal(h.judgeProvider.configured, true);
    assert.ok(!JSON.stringify(h).includes(KEY));
    const st = await (await fetch(base + '/api/judge/status')).json();
    assert.equal(st.mode, JUDGE_MODES.PINNED_LLM);
    assert.equal(st.realLLMConfigured, true);
    assert.equal(st.disclosure.proxyIsRealLLM, false);
    const a = await post('/api/judge/assess',
      { caseId: 'c6', text: '她仍记得灯塔的约定，邮箱 a@b.com' });
    assert.equal(a.status, 200);
    assert.equal(a.data.realLLM, true);
    assert.equal(a.data.score, 0.61);
    assert.equal(a.data.provider.configured, true);
    assert.ok(a.data.redactionHits.length >= 0);
    const bad = await post('/api/judge/assess', { text: '' });
    assert.equal(bad.status, 400);
    const h2 = await (await fetch(base + '/api/health')).json();
    assert.equal(h2.store.sessions, h.store.sessions, '评分端点不得落盘');
    assert.equal(mock.seen.length, 1, '仅成功评分调用一次模型');
  } finally {
    if (inst) await new Promise(r => inst.server.close(r));
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('7. 模型输出严格校验：JSON 包裹、越界分数、非字符串内容一律拒绝', () => {
  assert.equal(parseModelScore({ choices: [{ message: { content: '```json\n{"score":0.5}\n```' } }] }).score, 0.5);
  assert.throws(() => parseModelScore({ choices: [{ message: { content: '{"score":1.5}' } }] }), /LLM_BAD_SCORE/);
  assert.throws(() => parseModelScore({ choices: [{ message: { content: 'not json' } }] }), /LLM_BAD_JSON/);
  assert.throws(() => parseModelScore({}), /LLM_BAD_RESPONSE/);
});
