/* B 端线上只读探针脱敏与真实态断言测试 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ENDPOINTS, redactProbe } from './opsProbe.js';

test('只读端点白名单仅含健康与代理状态', () => {
  assert.equal(ENDPOINTS.length, 3);
  for (const ep of ENDPOINTS) {
    assert.match(ep.path, /^\/(api\/health|health|api\/judge\/status)\?sharecode=/);
    assert.equal(ep.host.endsWith('.app.workbuddy.host'), true);
  }
});

test('脱敏器移除 apiKey/token 与 Bearer 明文', () => {
  const out = redactProbe({
    ok: true, apiKey: 'sk-secretvalue123456', token: 'abc',
    judgeProvider: { status: 'NO_CREDENTIALS', endpoint: 'https://example.invalid' },
    note: 'Bearer sk-secretvalue123456'
  });
  assert.equal(out.apiKey, undefined);
  assert.equal(out.token, undefined);
  assert.equal(out.note, '[REDACTED]');
  assert.equal(out.judgeProvider.status, 'NO_CREDENTIALS');
});

test('代理态真实披露断言', () => {
  const probe = redactProbe({ ok: true, judgeMode: 'offline-proxy-v1', realLLMConfigured: false });
  assert.equal(probe.judgeMode, 'offline-proxy-v1');
  assert.equal(probe.realLLMConfigured, false);
});
