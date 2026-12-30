/* NOVA M15 门禁 · 真实 LLM Judge 准入审计与评测证据真实性核销 */
import assert from 'node:assert/strict';
import { createJudgeAdapter, JUDGE_MODES } from '../src/judge.js';
import { createLlmProvider, readLlmConfig, LLM_PROVIDER_VERSION } from '../server/llmProvider.js';
import {
  JUDGE_ADMISSION_VERSION, digestOf, auditJudgeAdmission,
  verifyJudgeAdmissionReport, renderJudgeAdmissionMarkdown
} from '../eval/judgeAdmission.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

const MODEL = 'nova-judge-test-2026-12-30';
const unconfigured = createLlmProvider({ env: {} });
const configuredProvider = {
  providerVersion: LLM_PROVIDER_VERSION, configured: true, status: 'READY',
  mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL, endpointHost: 'llm.example.test',
  timeoutMs: 8000, describe() { return { ...this }; }
};
const proxyJudge = createJudgeAdapter({ mode: JUDGE_MODES.PROXY });
const realJudge = createJudgeAdapter({ mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL,
  callModel: async () => ({ score: 0.73, rationale: 'consistent' }) });
const fallbackJudge = createJudgeAdapter({ mode: JUDGE_MODES.PINNED_LLM, modelId: MODEL,
  callModel: async () => { throw new Error('LLM_TIMEOUT'); } });

const proxyResult = await proxyJudge.assess({ caseId: 'c1', text: '她仍记得灯塔的约定。' });
const realResult = await realJudge.assess({ caseId: 'c2', text: '她仍记得灯塔的约定。' });
const fallbackResult = await fallbackJudge.assess({ caseId: 'c3', text: '她仍记得灯塔的约定。' });

check('1. 未配置凭据与离线代理 → PROXY_ONLY，绝不伪称真实模型', () => {
  assert.equal(readLlmConfig({}).configured, false);
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.mode, JUDGE_MODES.PROXY);
  assert.equal(proxyResult.realLLM, false);
  assert.equal(proxyResult.provenance, 'offline-proxy');
  const r = auditJudgeAdmission({ provider: unconfigured, results: [proxyResult] });
  assert.equal(r.status, 'PROXY_ONLY', JSON.stringify(r.blockers));
  assert.equal(r.counts.realLLM, 0);
  assert.equal(r.counts.proxy, 1);
  assert.equal(verifyJudgeAdmissionReport(r).ok, true);
});

check('2. 已配置固定版本模型 + 真实评分 → PASS', () => {
  assert.equal(realResult.realLLM, true);
  assert.equal(realResult.provenance, 'pinned-llm');
  assert.equal(realResult.modelId, MODEL);
  const r = auditJudgeAdmission({ provider: configuredProvider, results: [realResult, proxyResult] });
  assert.equal(r.status, 'PASS', JSON.stringify(r.blockers));
  assert.equal(r.counts.realLLM, 1);
  assert.equal(r.counts.proxy, 1);
  assert.ok(renderJudgeAdmissionMarkdown(r).includes('**PASS**'));
});

check('3. 失败闭环降级 → DEGRADED，如实标注 realLLM=false', () => {
  assert.equal(fallbackResult.realLLM, false);
  assert.equal(fallbackResult.provenance, 'offline-proxy-fallback');
  assert.match(fallbackResult.fallbackReason, /LLM_TIMEOUT/);
  const r = auditJudgeAdmission({ provider: configuredProvider, results: [fallbackResult] });
  assert.equal(r.status, 'DEGRADED', JSON.stringify(r.blockers));
  assert.equal(r.counts.fallback, 1);
  assert.ok(r.warnings.some(w => w.startsWith('DEGRADED:')));
});

check('4. 伪造真实模型评分一律阻断', () => {
  const fake1 = auditJudgeAdmission({ provider: configuredProvider, results: [{ ...proxyResult, realLLM: true }] });
  assert.equal(fake1.status, 'BLOCK');
  assert.ok(fake1.blockers.some(x => x.startsWith('FAKE_REAL_LLM_CLAIM:')));
  const fake2 = auditJudgeAdmission({ provider: unconfigured, results: [{ ...realResult }] });
  assert.equal(fake2.status, 'BLOCK');
  assert.ok(fake2.blockers.some(x => x.startsWith('REAL_LLM_WITHOUT_CREDENTIALS:')));
  const fake3 = auditJudgeAdmission({ provider: configuredProvider, results: [{ ...realResult, modelId: 'gpt-latest' }] });
  assert.equal(fake3.status, 'BLOCK');
  assert.ok(fake3.blockers.some(x => x.startsWith('REAL_LLM_MODEL_DRIFT:')));
  const lie = auditJudgeAdmission({ provider: configuredProvider, results: [{ ...realResult, provenance: 'pinned-llm', realLLM: false }] });
  assert.equal(lie.status, 'BLOCK');
  assert.ok(lie.blockers.some(x => x.startsWith('REAL_LLM_UNDERCLAIM:')));
});

check('5. 凭据字段 / Bearer 字符串泄露 → CREDENTIAL_LEAK 阻断', () => {
  const r1 = auditJudgeAdmission({ provider: { ...configuredProvider, apiKey: 'sk-secret' }, results: [] });
  assert.equal(r1.status, 'BLOCK');
  assert.ok(r1.blockers.includes('CREDENTIAL_FIELD_EXPOSED:provider'));
  const r2 = auditJudgeAdmission({ provider: configuredProvider, results: [{ ...realResult, note: 'Authorization: Bearer sk-abc123' }] });
  assert.equal(r2.status, 'BLOCK');
  assert.ok(r2.blockers.some(x => x.startsWith('CREDENTIAL_LEAK:RESULT@0')));
});

check('6. 封条与校准的 judgeMode / realLLM 一致性核销', () => {
  const ok = auditJudgeAdmission({ provider: configuredProvider, results: [realResult],
    seal: { realLLM: true, judgeMode: JUDGE_MODES.PINNED_LLM }, calibration: { realLLM: true } });
  assert.equal(ok.status, 'PASS', JSON.stringify(ok.blockers));
  const badSeal = auditJudgeAdmission({ provider: configuredProvider, results: [realResult],
    seal: { realLLM: true, judgeMode: JUDGE_MODES.PROXY } });
  assert.equal(badSeal.status, 'BLOCK');
  assert.ok(badSeal.blockers.includes('SEAL_JUDGE_MODE_MISMATCH:offline-proxy-v1'));
  const fakeCal = auditJudgeAdmission({ provider: unconfigured, results: [proxyResult],
    calibration: { realLLM: true } });
  assert.equal(fakeCal.status, 'BLOCK');
  assert.ok(fakeCal.blockers.includes('FAKE_CALIBRATION_REAL_LLM'));
});

check('7. 报告防篡改、确定性与禁止分数越界', () => {
  const r1 = auditJudgeAdmission({ provider: configuredProvider, results: [realResult, proxyResult] });
  const r2 = auditJudgeAdmission({ provider: configuredProvider, results: [realResult, proxyResult] });
  assert.equal(r1.admissionDigest, r2.admissionDigest);
  assert.equal(verifyJudgeAdmissionReport({ ...r1, status: 'PASS', counts: { ...r1.counts, realLLM: 0 } }).reason, 'FAIL_ADMISSION_TAMPER');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  const badScore = auditJudgeAdmission({ provider: configuredProvider, results: [{ ...proxyResult, score: 9 }] });
  assert.equal(badScore.status, 'BLOCK');
  assert.ok(badScore.blockers.includes('INVALID_SCORE:RESULT@0'));
  assert.equal(JUDGE_ADMISSION_VERSION, 'nova-judge-admission-1.0.0');
});

console.log('M15 NOVA ' + passed + '/7');
