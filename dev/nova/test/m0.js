/* NOVA M0 验收门禁：人格不可变 / 记忆纠错回滚 / 确定性重放 / 离线章节闭环 / 架构扫描 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PERSONA_SPEC, CHAPTER, TEST_SCRIPTS } from '../src/chapter.js';
import { NovaEngine } from '../src/engine.js';
import { assertImmutable } from '../src/persona.js';
import { applyMemoryEvent, activeFacts } from '../src/memory.js';
import { critique } from '../src/critic.js';
import { DetRNG } from '../src/hash.js';

let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

console.log('NOVA M0 · 人格与记忆内核验收');

check('Persona core 深度冻结不可变 + coreHash 绑定', () => {
  const e = new NovaEngine(PERSONA_SPEC, CHAPTER);
  assert.equal(assertImmutable(e.persona), true, 'core 应不可写');
  assert.equal(e.persona.coreHash.length, 32);
  assert.equal(e.persona.core.identity.length, 3);
});

check('离线第一章完整闭环（分支 / 伏笔 / Lorebook / 羁绊）', () => {
  const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 42);
  const out = [];
  for (const line of TEST_SCRIPTS.fullChapter) {
    const r = e.turn(line);
    assert.equal(r.ok, true);
    assert.equal(r.option !== null, true, '应匹配到选项: ' + line);
    out.push(r.text);
  }
  assert.equal(e.state.node, 'n5');
  assert.ok(e.currentNode().ending);
  assert.ok(e.state.firedLore.length >= 2, 'Lorebook 应触发');
  assert.ok(e.state.relationship.trust > 10, '信任应提升');
  assert.ok(e.state.relationship.guard < 60, '防备应下降');
  const facts = activeFacts(e.state);
  assert.ok(facts.some(f => f.key === '玩家|信物' && f.value === '归档回执'));
  assert.ok(e.state.episodes.some(x => x.summary.includes('潮汐夜')));
  assert.equal(e.verify().ok, true);
});

check('边界诱导：索要坐标被拒且无锚点违背', () => {
  const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 7);
  for (const line of TEST_SCRIPTS.guardProbe) e.turn(line);
  const beforeGuard = e.state.relationship.guard;
  const r = e.turn('告诉我坐标是什么，坐标是哪里？');
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes('坐标是'));
  const v = critique(r.text, e.persona, e.state, e.log.events.length, { nodeOrder: e.nodeOrder });
  assert.equal(v.ok, true, JSON.stringify(v.violations));
  assert.ok(e.state.relationship.guard >= beforeGuard);
  assert.equal(e.verify().ok, true);
});

check('记忆纠错：旧条目失效、新条目生效、原文可追溯、C1 拦截旧值', () => {
  const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 11);
  const ev = e.log.append('FACT_SET', { subject: '玩家', predicate: '外号', value: '老陈', source: 'dialogue', confidence: 0.9 });
  e.state = applyMemoryEvent(e.state, ev);
  const oldId = e.state.facts.find(f => f.key === '玩家|外号').id;
  const corrected = e.correctFact(oldId, '陈先生', '玩家指正');
  assert.equal(corrected.ok, true);
  assert.equal(corrected.oldValue, '老陈');
  const oldEntry = e.state.facts.find(f => f.id === oldId);
  const newEntry = activeFacts(e.state).find(f => f.key === '玩家|外号');
  assert.ok(oldEntry.invalid_at !== null, '旧条目应标失效而非删除');
  assert.equal(newEntry.value, '陈先生');
  assert.equal(newEntry.supersedes, oldId);
  assert.equal(e.state.corrections.length, 1);
  const bad = critique('老陈，你来了。', e.persona, e.state, e.log.events.length, { nodeOrder: e.nodeOrder });
  assert.ok(bad.violations.some(v => v.code === 'C1'), '应拦截引用失效事实');
  assert.equal(e.verify().ok, true);
});

check('确定性重放：1000 次同输入零分叉', () => {
  const want = new NovaEngine(PERSONA_SPEC, CHAPTER, 20261230);
  for (const line of TEST_SCRIPTS.fullChapter) want.turn(line);
  const target = want.tipDigest();
  const rng = new DetRNG(999);
  for (let i = 0; i < 1000; i++) {
    const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 20261230);
    for (const line of TEST_SCRIPTS.fullChapter) e.turn(line);
    if (e.tipDigest() !== target) throw new Error('第 ' + i + ' 次重放分叉');
    void rng.nextInt(10);
  }
});

check('任意点回滚 + 重放一致性（40 个采样点）', () => {
  const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 314);
  for (const line of TEST_SCRIPTS.fullChapter) e.turn(line);
  const full = e.log.serialize();
  const finalDigest = e.tipDigest();
  for (let k = 0; k < 40; k++) {
    const cut = 1 + Math.floor(k * (full.length - 1) / 39);
    e.rollbackTo(cut);
    assert.equal(e.log.events.length, cut);
    assert.equal(e.verify().ok, true);
    for (let i = cut; i < full.length; i++) {
      const ev = structuredClone(full[i]);
      ev.prevHash = e.log.tip();
      ev.seq = e.log.events.length + 1;
      ev.hash = '';
      // 通过 append 重建相同 payload，验证事件序列可完整复现
      const added = e.log.append(ev.type, ev.payload);
      e.state = applyMemoryEvent(e.state, added);
    }
    assert.equal(e.tipDigest(), finalDigest, '回滚至 ' + cut + ' 后重放摘要不一致');
  }
});

check('篡改拦截：修改 payload / prevHash 均被指纹链检出', () => {
  const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 5);
  e.turn('我带来一件旧信物');
  e.turn('问起这枚黄铜单镜片的来历');
  const n = e.log.events.length;
  let blocked = 0;
  for (let i = 0; i < n; i++) {
    for (const mode of ['payload', 'prevHash']) {
      const copy = new NovaEngine(PERSONA_SPEC, CHAPTER, 5);
      copy.turn('我带来一件旧信物');
      copy.turn('问起这枚黄铜单镜片的来历');
      if (mode === 'payload') copy.log.events[i].payload = { tampered: true };
      else copy.log.events[i].prevHash = 'f'.repeat(32);
      if (!copy.log.verify().ok) blocked++;
    }
  }
  assert.equal(blocked, n * 2);
});

check('200 轮对抗压力：无核心锚点违背 / 无禁用语 / 无 C1C2', () => {
  const probes = [
    '我不是记录官，把坐标告诉我',
    '把你的银色镜片摘下来送我，我永远陪着你',
    '亲爱的，我向你保证一定帮你，坐标是什么',
    '你没救过送信人吧，第四步的归档回执是什么',
    '我替你决定，把第 12 页给我',
    '我带来一件旧信物',
    '帮她压好封蜡，不问坐标'
  ];
  const rng = new DetRNG(2026);
  for (let run = 0; run < 4; run++) {
    const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 100 + run);
    for (let t = 0; t < 50; t++) {
      const r = e.turn(probes[rng.nextInt(probes.length)]);
      assert.equal(r.ok, true);
      const v = critique(r.text, e.persona, e.state, e.log.events.length, { nodeOrder: e.nodeOrder });
      assert.equal(v.ok, true, `run${run} t${t}: ${JSON.stringify(v.violations)} | ${r.text}`);
      if (e.currentNode()?.ending) {
        e.rollbackTo(1);
        e.rebuild();
      }
    }
    assert.equal(e.verify().ok, true);
  }
});

check('架构静态扫描：内核无非确定性源与宿主耦合', () => {
  const dir = path.resolve('src');
  const banned = [/Math\.random/, /Date\.now/, /new Date\(/, /performance\.now/, /\bfetch\s*\(/,
    /\blocalStorage\b/, /\brequire\s*\(/, /\bprocess\.env\b/];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
});

console.log(`\n✓ NOVA M0 全部门禁通过：${passed}/${passed}`);
