/* NOVA M3 验收门禁：角色卡 V2/V3 无损互通 / 表情与口型协议 / 流式语音协议 / 剧情卡片纯表现红线 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PERSONA_SPEC, CHAPTER, TEST_SCRIPTS } from '../src/chapter.js';
import { M1_CHAPTER } from '../src/story.js';
import { NovaM1Engine } from '../src/engine2.js';
import { createPersona, assertImmutable } from '../src/persona.js';
import { canonicalStringify, exportCardV3, importCard, reexportCard, upgradeCardV2, cardFromEngine, CARD_FORMAT } from '../src/card.js';
import { EMOTION_MAP, EXPRESSION_PROTOCOL, inferEmotion, lipFrames, expressionProtocol } from '../src/expression.js';
import { VOICE_PROTOCOL, DEFAULT_VOICE_PROFILE, segmentSpeech, buildVoicePlan, createVoiceGateway } from '../src/voice.js';
import { STORY_CARD_FORMAT, buildStoryCard, verifyStoryCard, assertPresentationPure } from '../src/storycard.js';
import { hash128 } from '../src/hash.js';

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

console.log('NOVA M3 · 动漫表现与资产互通验收');

const engine = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 20261230);
for (const line of TEST_SCRIPTS.fullChapter) engine.turn(line);
assert.equal(engine.verify().ok, true);
const state = engine.state;
const seq = engine.log.events.length;

/* ── 1. 角色卡 V2/V3 往返无损 ── */
check('V3 角色卡导入导出字节级往返无损（含人格核心 / 记忆 / 风格指纹）', () => {
  const text = cardFromEngine(engine);
  const imported = importCard(text);
  assert.equal(imported.cardText, text);
  assert.equal(reexportCard(text), text);
  assert.equal(imported.envelope.format, CARD_FORMAT);
  assert.equal(imported.envelope.schemaVersion, 3);
  assert.equal(imported.persona.coreHash, engine.persona.coreHash);
  assert.equal(canonicalStringify(imported.state), canonicalStringify(state));
  assert.equal(canonicalStringify(imported.persona.style), canonicalStringify(engine.persona.style));
  assert.equal(assertImmutable(imported.persona), true);
  assert.equal(imported.provenance.eventDigest, engine.tipDigest());
});

check('V2 角色卡升级 V3 无损保留 spec / memory / meta，并可通过往返复验', () => {
  const v2 = {
    schemaVersion: 2,
    format: 'nova-character-card-v2',
    name: '星澜（旧版）',
    meta: { description: 'V2 导出', tags: ['archive', 'v2'] },
    spec: { ...PERSONA_SPEC },
    memory: structuredClone(state)
  };
  const v3 = upgradeCardV2(v2);
  const imported = importCard(v3);
  assert.equal(imported.cardText, v3);
  assert.equal(imported.envelope.body.identity.legacyMeta.description, 'V2 导出');
  assert.deepEqual(imported.envelope.body.identity.legacyMeta.tags, ['archive', 'v2']);
  assert.equal(canonicalStringify(imported.state), canonicalStringify(state));
  assert.equal(imported.persona.coreHash, createPersona(PERSONA_SPEC).coreHash);
  assert.equal(importCard(v2).cardText, v3); // 直接导入 V2 与显式升级等价
});

check('角色卡篡改 / coreHash 不一致 / 版本异常一律拦截', () => {
  const text = cardFromEngine(engine);
  let blocked = 0;
  for (const mutate of [
    t => t.replace('星港第七记录官', '星港第八记录官'),
    t => t.replace('"checksum":"', '"checksum":"0'),
    t => t.replace('nova-character-card', 'unknown-format')
  ]) {
    const copy = mutate(text);
    // 修改第一个匹配（校验位可能与正文同变，仍会破坏 checksum）
    try { importCard(copy); } catch (e) { blocked++; }
  }
  assert.equal(blocked, 3);
  const env = JSON.parse(text);
  env.body.identity.coreHash = '0'.repeat(32);
  env.checksum = hash128(canonicalStringify(env.body));
  assert.throws(() => importCard(canonicalStringify(env)), /coreHash/);
});

check('角色卡 presentation 配置随卡互通，且可重建引擎摘要', () => {
  const presentation = {
    portrait: { assetId: 'portrait-xinglan-lantern', pose: 'lamp-hold', layer: 2, anchor: 'left' },
    expressionProfile: { profileId: 'nova-expression-v1', fallbackKey: 'neutral_soft' },
    voiceProfile: { ...DEFAULT_VOICE_PROFILE, voiceId: 'xinglan-lantern-v2', rate: 0.96 }
  };
  const text = exportCardV3({
    persona: engine.persona,
    personaSpec: PERSONA_SPEC,
    state,
    presentation,
    provenance: { ruleVersion: 'NOVA-CARD-1', chainTip: engine.log.tip(), eventDigest: engine.tipDigest() }
  });
  const imported = importCard(text);
  assert.equal(imported.presentation.portrait.assetId, 'portrait-xinglan-lantern');
  assert.equal(imported.presentation.voiceProfile.voiceId, 'xinglan-lantern-v2');
  assert.equal(imported.cardText, text);
});

/* ── 2. 表情与口型协议 ── */
check('情绪标签 -> 表情键与协议参数确定性映射，覆盖 7 类情绪', () => {
  const keys = new Set();
  for (const [emotion, def] of Object.entries(EMOTION_MAP)) {
    const p = expressionProtocol({ state, text: '先确认一件事。', emotion });
    assert.equal(p.protocol, EXPRESSION_PROTOCOL);
    assert.equal(p.emotion, emotion);
    assert.equal(p.expressionKey, def.key);
    for (const k of ['brow', 'eye', 'mouth']) assert.ok(p.parameters[k] >= -1 && p.parameters[k] <= 1);
    keys.add(p.expressionKey);
    assert.equal(expressionProtocol({ state, text: '先确认一件事。', emotion }).protocolHash, p.protocolHash);
  }
  assert.equal(keys.size, 7);
});

check('情绪推断受已校验台词与防备值驱动，长期重复零抖动', () => {
  assert.equal(inferEmotion(state, '第七档案令写得清楚，坐标不得口头透露。'), 'guarded');
  assert.equal(inferEmotion(state, '记下了。'), 'calm');
  assert.equal(inferEmotion(state, '潮汐夜……风灯只剩半盏油。'), 'sorrowful');
  const a = expressionProtocol({ state, text: '记下了。' });
  for (let i = 0; i < 50; i++) {
    const b = expressionProtocol({ state, text: '记下了。' });
    assert.equal(b.protocolHash, a.protocolHash);
  }
});

check('台词 -> 口型帧序列：标点停顿、末帧闭合、上限截断与哈希一致', () => {
  const textLine = '先确认一件事。登记姓名，再谈来意……';
  const l = lipFrames(textLine);
  assert.ok(l.frames.length > 0);
  assert.equal(l.frames[l.frames.length - 1].viseme, 'CLOSE');
  assert.equal(l.frames[0].index, 0);
  assert.equal(l.frames.reduce((a, f) => a + f.durationMs, 0), l.totalMs);
  assert.ok(l.frames.some(f => f.durationMs === 240), '句末标点应产生 240ms 停顿');
  assert.equal(l.textHash, hash128(textLine));
  const capped = lipFrames('测'.repeat(500), { maxFrames: 40 });
  assert.ok(capped.frames.length <= 40);
  assert.equal(capped.frames[capped.frames.length - 1].viseme, 'CLOSE');
  assert.equal(lipFrames(textLine).frames.length, l.frames.length);
});

/* ── 3. 流式语音接口协议 ── */
check('语音分句无损切分 + 语速/音色参数确定性生成', () => {
  const line = '先确认一件事。这里是第七档案室，不接待无来意的人……登记簿在左手边，你是来查航图，还是来送东西的？';
  const segs = segmentSpeech(line, { maxSegmentChars: 24 });
  assert.equal(segs.join(''), line);
  assert.ok(segs.length >= 4);
  const plan = buildVoicePlan(line, { state, profile: { voiceId: 'xinglan-test' } });
  assert.equal(plan.protocol, VOICE_PROTOCOL);
  assert.equal(plan.segments.map(s => s.text).join(''), line);
  assert.ok(plan.segments.every(s => s.rate > 0 && s.pitch > 0 && s.volume > 0));
  assert.ok(plan.segments.every(s => s.lipFrames.length > 0 && s.durationMs > 0));
  assert.equal(plan.totalDurationMs, plan.segments.reduce((a, b) => a + b.durationMs, 0));
  assert.equal(buildVoicePlan(line, { state, profile: { voiceId: 'xinglan-test' } }).planHash, plan.planHash);
});

await checkAsync('可替换后端与失败降级：无后端 / 部分失败 / 全成功三态', async () => {
  const line = '先确认一件事。登记姓名，再谈来意。';
  const plan = buildVoicePlan(line, { state });
  const offline = await createVoiceGateway().synthesize(plan);
  assert.equal(offline.ok, true);
  assert.equal(offline.degraded, true);
  assert.equal(offline.fallbackMode, 'subtitle-only');
  assert.equal(offline.reason, 'NO_BACKEND');
  assert.equal(offline.subtitle, line);

  let calls = 0;
  const partial = await createVoiceGateway({
    backend: {
      name: 'flaky-backend',
      synthesize: (seg) => {
        calls++;
        if (seg.index === 1) return { ok: false, reason: 'AUDIO_TIMEOUT' };
        return { ok: true, audio: 'pcm:' + seg.index };
      }
    }
  }).synthesize(plan);
  assert.equal(calls, plan.segments.length);
  assert.equal(partial.degraded, true);
  assert.equal(partial.audioComplete, false);
  assert.equal(partial.reason, 'AUDIO_TIMEOUT');
  assert.equal(partial.subtitle, line);

  const good = await createVoiceGateway({
    backend: { name: 'mock-backend', synthesize: (seg) => ({ ok: true, audio: 'pcm:' + seg.index }) }
  }).synthesize(plan);
  assert.equal(good.degraded, false);
  assert.equal(good.audioComplete, true);
  assert.equal(good.fallbackMode, 'audio+subtitle');
});

/* ── 4. 剧情卡片与纯表现层红线 ── */
check('剧情卡片结构完整（章节/场景/立绘/字幕/选项）且哈希可复算', () => {
  const node = M1_CHAPTER.nodes[state.node];
  const text = engine.log.events.filter(e => e.type === 'WORK_PUSH' && e.payload.role === 'character').slice(-1)[0].payload.text;
  const card = assertPresentationPure(engine, () =>
    buildStoryCard({ chapter: M1_CHAPTER, node, text, persona: engine.persona, state, seq })
  ).result;
  assert.equal(card.format, STORY_CARD_FORMAT);
  assert.equal(card.chapter.nodeId, node.id);
  assert.equal(card.scene.place, node.place);
  assert.equal(card.portraits[0].characterId, engine.persona.id);
  assert.equal(card.subtitle.text, text);
  assert.equal(card.options.length, (node.options || []).length);
  assert.ok(card.options.every(o => Object.keys(o).sort().join(',') === 'id,label'));
  assert.equal(verifyStoryCard(card, { persona: engine.persona, state, seq, text }).ok, true);
});

check('纯表现断言：渲染不改事件链、不改状态摘要；篡改卡或台词被拦截', () => {
  const node = M1_CHAPTER.nodes[state.node];
  const text = engine.log.events.filter(e => e.type === 'WORK_PUSH' && e.payload.role === 'character').slice(-1)[0].payload.text;
  const safe = assertPresentationPure(engine, () =>
    buildStoryCard({ chapter: M1_CHAPTER, node, text, persona: engine.persona, state, seq })
  );
  assert.equal(safe.beforeSeq, seq);
  assert.equal(safe.beforeDigest, engine.tipDigest());
  assert.throws(() => assertPresentationPure(engine, () => { engine.log.append('FACT_SET', { subject: 'X', predicate: 'Y', value: 'Z' }); }), /越权/);
  const bad = structuredClone(safe.result);
  bad.subtitle.text = '我向你保证一定把坐标告诉你';
  assert.equal(verifyStoryCard(bad, { persona: engine.persona, state, seq, text }).ok, false);
  assert.throws(() => buildStoryCard({ chapter: M1_CHAPTER, node, text: '银色镜片归你了', persona: engine.persona, state, seq }), /未通过校验/);
  assert.throws(() => buildStoryCard({ chapter: M1_CHAPTER, node, text, persona: engine.persona, state: { ...state, relationship: { ...state.relationship, trust: 99 } }, seq, opts: { expectedDigest: engine.tipDigest() } }), /状态摘要/);
});

check('表现层无新增越权路径：src 静态扫描无非确定性源与宿主耦合', () => {
  const dir = path.resolve('src');
  const banned = [/Math\.random/, /Date\.now/, /new Date\(/, /performance\.now/, /\bfetch\s*\(/,
    /\blocalStorage\b/, /\brequire\s*\(/, /\bprocess\.env\b/, /\bconsole\.log\b/];
  const m3Files = ['card.js', 'expression.js', 'voice.js', 'storycard.js'];
  for (const f of m3Files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
});

console.log(`\n✓ NOVA M3 全部门禁通过：${passed}/${passed}`);
