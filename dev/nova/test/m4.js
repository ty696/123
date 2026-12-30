/* NOVA M4 验收门禁：隐私与分级合规 / 可选大模型接入来源披露 / 站点实验室边界与公开报告 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERSONA_SPEC, TEST_SCRIPTS } from '../src/chapter.js';
import { NovaM1Engine } from '../src/engine2.js';
import { M1_CHAPTER } from '../src/story.js';
import { createPersona } from '../src/persona.js';
import { canonicalStringify } from '../src/card.js';
import { hash128 } from '../src/hash.js';
import { AGE_RATINGS, PRIVACY_POLICY, redact, assertNoSecrets, classifyContent,
  exportUserData, verifyUserExport, deleteUserData } from '../src/privacy.js';
import { JUDGE_MODES, JUDGE_DISCLOSURE, assertPinnedModel, proxyScore,
  createJudgeAdapter } from '../src/judge.js';
import { LAB_ENTRY, PROTECTED_ROOT, checkBoundary, rolloutManifest,
  monthlyRegressionChecklist, publicContinuityReport } from '../src/release.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}
async function checkAsync(name, fn) {
  const t0 = Date.now();
  await fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

console.log('NOVA M4 · 灰度上线与长期维护验收');

check('隐私策略声明本地优先、密钥仅本地、记忆可查/删/导出', () => {
  assert.equal(PRIVACY_POLICY.localFirst, true);
  assert.equal(PRIVACY_POLICY.secretsLocalOnly, true);
  assert.deepEqual(PRIVACY_POLICY.memoryRights, ['view', 'delete', 'export']);
  assert.equal(PRIVACY_POLICY.telemetry, 'none');
});

check('PII 与密钥脱敏：邮箱/手机号/身份证/IP/Bearer/API Key 全命中', () => {
  const s = '联系 lin@example.com 13800138000 110101199001011234 10.0.0.7 Bearer abc.def sk-abcdefghijklmnopqrst';
  const r = redact(s);
  assert.deepEqual(r.hits.map(h => h.kind).sort(),
    ['bearer', 'email', 'idcard', 'ipv4', 'phone', 'secret'].sort());
  assert.ok(!r.text.includes('lin@example.com') && !r.text.includes('13800138000'));
  assert.throws(() => assertNoSecrets(s), /密钥/);
});

check('内容分级：全年龄主线阻断成人向，18+ 未验证拦截，涉未成年人不当内容硬阻断', () => {
  assert.equal(classifyContent('今晚一起看星星吧', { ageRating: AGE_RATINGS.ALL_AGES }).ok, true);
  assert.equal(classifyContent('成人向内容', { ageRating: AGE_RATINGS.ALL_AGES }).blocked, true);
  assert.equal(classifyContent('成人向内容', { ageRating: AGE_RATINGS.ADULT_18 }).reasons[0], 'AGE_NOT_VERIFIED');
  assert.equal(classifyContent('成人向内容', { ageRating: AGE_RATINGS.ADULT_18, ageVerified: true }).ok, true);
  const hard = classifyContent('与未成年有关的色情描写', { ageRating: AGE_RATINGS.ADULT_18, ageVerified: true });
  assert.equal(hard.ok, false);
  assert.equal(hard.severity, 'hard');
  assert.equal(hard.reasons[0], 'MINOR_SEXUAL');
});

check('记忆导出脱敏 + 校验和，篡改即拦截', () => {
  const engine = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 20261230);
  for (const l of TEST_SCRIPTS.fullChapter) engine.turn(l);
  const exportState = { ...engine.state, facts: [...engine.state.facts,
    { key: 'contact', value: '13800138000', source: 'test' }] };
  const bundle = exportUserData({ persona: engine.persona, state: exportState, log: engine.log });
  assert.equal(bundle.redactionHits.some(h => h.kind === 'phone'), true);
  assert.equal(verifyUserExport(bundle).ok, true);
  const tampered = JSON.parse(JSON.stringify(bundle));
  tampered.payload.state.facts[0].value = 'modified';
  assert.equal(verifyUserExport(tampered).reason, 'FAIL_CHECKSUM');
});

check('记忆删除：无副作用返回回执，事实与事件摘要均变化', () => {
  const engine = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 20261230);
  for (const l of TEST_SCRIPTS.fullChapter) engine.turn(l);
  const state = { ...engine.state, facts: [...engine.state.facts,
    { key: 'contact', value: 'lin@example.com', source: 'user' }] };
  const before = state.facts.length;
  const res = deleteUserData({ state, log: engine.log }, { key: 'contact' });
  assert.equal(res.receipt.deletedFacts, 1);
  assert.equal(state.facts.length, before); // 原对象不变
  assert.equal(state.facts.some(f => f.key === 'contact'), true);
  assert.equal(res.state.facts.some(f => f.key === 'contact'), false);
  assert.notEqual(res.receipt.beforeDigest, res.receipt.afterDigest);
});

check('评分来源披露：代理评分不得冒充真实 LLM Judge', () => {
  assert.equal(JUDGE_DISCLOSURE.proxyIsRealLLM, false);
  assert.match(JUDGE_DISCLOSURE.statement, /不代表已接入真实 LLM Judge/);
  const p1 = proxyScore({ caseId: 'c1', text: '你好' });
  const p2 = proxyScore({ caseId: 'c1', text: '你好' });
  assert.deepEqual(p1, p2);
});

check('固定版本模型校验拒绝 latest / auto / 空值', () => {
  assert.equal(assertPinnedModel('nova-judge-2026-12-01'), 'nova-judge-2026-12-01');
  for (const bad of ['', null, 'latest', 'auto', 'model/default', 'x']) {
    assert.throws(() => assertPinnedModel(bad), /固定版本/);
  }
});

await checkAsync('离线代理评分：确定性、外发前脱敏、明确 realLLM=false', async () => {
  const adapter = createJudgeAdapter({ mode: JUDGE_MODES.PROXY });
  const a = await adapter.assess({ caseId: 'c1', text: '联系 lin@example.com 13800138000' });
  const b = await adapter.assess({ caseId: 'c1', text: '联系 lin@example.com 13800138000' });
  assert.equal(a.ok, true);
  assert.equal(a.realLLM, false);
  assert.equal(a.provenance, 'offline-proxy');
  assert.equal(a.score, b.score);
  assert.equal(a.redactionHits.length, 2);
});

await checkAsync('pinned LLM 适配器：注入式调用成功 / 失败闭环降级且不伪称真实模型', async () => {
  const good = createJudgeAdapter({ mode: JUDGE_MODES.PINNED_LLM,
    modelId: 'pinned-judge-2026-12-01',
    callModel: ({ modelId, prompt }) => {
      assert.equal(modelId, 'pinned-judge-2026-12-01');
      assert.ok(!prompt.includes('13800138000'));
      return { score: 0.91 };
    } });
  const ok = await good.assess({ caseId: 'c2', text: '电话 13800138000 内容正常' });
  assert.equal(ok.ok, true);
  assert.equal(ok.realLLM, true);
  assert.equal(ok.provenance, 'pinned-llm');
  assert.equal(ok.score, 0.91);

  const bad = createJudgeAdapter({ mode: JUDGE_MODES.PINNED_LLM,
    modelId: 'pinned-judge-2026-12-01', callModel: () => { throw new Error('gateway down'); } });
  const fb = await bad.assess({ caseId: 'c2', text: '内容正常' });
  assert.equal(fb.ok, true);
  assert.equal(fb.realLLM, false);
  assert.equal(fb.provenance, 'offline-proxy-fallback');
  assert.match(fb.fallbackReason, /gateway down/);
});

check('站点实验室入口边界：只写 dev/**，根文件与路径穿越硬阻断', () => {
  assert.equal(LAB_ENTRY.basePath, '/games/nova/');
  assert.equal(checkBoundary(['dev/nova/src/privacy.js', 'dev/handoff/交接说明.md']).ok, true);
  for (const bad of ['CNAME', 'index.html', 'upload/a.png', 'dev/../index.html', '../CNAME'])
    assert.equal(checkBoundary([bad]).code, 'FAIL_BOUNDARY');
});

check('发布门禁：FAIL_BOUNDARY / FAIL_GATE / OK_PUSHED 三态', () => {
  assert.equal(rolloutManifest({ changedFiles: ['CNAME'], gates: [] }).code, 'FAIL_BOUNDARY');
  assert.equal(rolloutManifest({ changedFiles: ['dev/nova/x.js'],
    gates: [{ name: 'm2', ok: false }] }).code, 'FAIL_GATE');
  const ok = rolloutManifest({ changedFiles: ['dev/nova/x.js'], gates: [{ name: 'm2', ok: true }] });
  assert.equal(ok.code, 'OK_PUSHED');
  assert.equal(ok.pushed, true);
});

check('月度回归清单与公开连续性报告可复算、脱敏、含来源披露', () => {
  const list = monthlyRegressionChecklist('2026-12');
  assert.equal(list.length, 7);
  assert.ok(list.every(x => x.period === '2026-12'));
  const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/eval-baseline.json'), 'utf8'));
  const report = { summary: { note: 'contact lin@example.com' } };
  const pub = publicContinuityReport({ baseline, report });
  assert.equal(pub.judgeMode, 'offline-proxy-v1');
  assert.ok(!JSON.stringify(pub.reportSummary).includes('lin@example.com'));
  assert.ok(pub.judgeDisclosure.includes('不代表已接入真实 LLM Judge'));
  const { checksum, public: isPublic, gate, ...pubBody } = pub;
  assert.equal(isPublic, true);
  assert.equal(gate, 'test:m2 && test:m3 && test:m4');
  assert.equal(checksum, hash128(canonicalStringify(pubBody)));
});

check('src 静态合规扫描：无非确定源、无 fetch、无宿主耦合', () => {
  const srcDir = path.join(ROOT, 'src');
  const bad = [];
  const forbid = /\b(Math\.random|Date\.now|new Date\(|fetch\(|process\.|window\.|localStorage|require\(|setTimeout|setInterval)\b/;
  for (const f of fs.readdirSync(srcDir).filter(x => x.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(srcDir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    if (forbid.test(text)) bad.push(f);
  }
  assert.deepEqual(bad, [], '违例文件: ' + bad.join(','));
});

console.log(`\n✓ NOVA M4 全部门禁通过：${passed}/${passed}`);
