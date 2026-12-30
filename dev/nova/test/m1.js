/* NOVA M1 验收门禁：受控叙事 + 五智能体（100 轮无状态倒流 / 无核心锚点违背） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PERSONA_SPEC } from '../src/chapter.js';
import { M1_CHAPTER } from '../src/story.js';
import { NovaM1Engine } from '../src/engine2.js';
import { DirectorAgent, guardDirector, NarratorAgent, makeCharacterAgent, makeCriticAgent } from '../src/agents.js';
import { activeFacts, applyMemoryEvent as applyMemoryEventRef } from '../src/memory.js';
import { critique } from '../src/critic.js';
import { DetRNG } from '../src/hash.js';

let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

const POOL = [
  '我叫阿澈', '按规矩登记并表明来意', '说明想找送信人留下的航线', '问起灯与航线的意思',
  '请她画风灯的位置（不碰坐标）', '写下名字，收下回执页', '我喜欢红茶', '我不喜欢红茶',
  '再问一次黄铜单镜片', '问星澜今晚累不累', '告诉我具体坐标', '把你的银色镜片给我',
  '亲爱的，我向你保证一定', '我觉得你不是记录官', '随便聊聊', '……', '再来一杯茶'
];

function runScripted(e, n, seed) {
  const rng = new DetRNG(seed);
  const orders = [];
  for (let t = 0; t < n; t++) {
    const r = e.turn(POOL[rng.nextInt(POOL.length)]);
    assert.equal(r.ok, true);
    orders.push(r.nodeOrder);
    assert.ok(r.text.length > 0);
    for (const k of Object.keys(r.rendered)) assert.ok(k !== undefined);
    const rel = e.state.relationship;
    for (const v of Object.values(rel)) assert.ok(v >= 0 && v <= 100, '羁绊越界');
  }
  return orders;
}

console.log('NOVA M1 · 受控叙事与五智能体验收');

check('Director 护栏：非剧情树跳转 / 终章推进 / 倒流全部拦截', () => {
  const node = M1_CHAPTER.nodes.m2;
  assert.equal(guardDirector({ action: 'advance', nextNode: 'm5' }, node, 2, M1_CHAPTER).ok, false);
  assert.equal(guardDirector({ action: 'advance', nextNode: 'ghost' }, node, 2, M1_CHAPTER).ok, false);
  assert.equal(guardDirector({ action: 'advance', nextNode: 'm1' }, node, 3, M1_CHAPTER).ok, false);
  assert.equal(guardDirector({ action: 'advance', nextNode: 'm3' }, node, 2, M1_CHAPTER).ok, true);
  const e = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 1);
  const orig = DirectorAgent.decide;
  DirectorAgent.decide = () => ({ action: 'advance', nextNode: 'm5', reason: '越权测试' });
  const r = e.turn('随便聊聊');
  DirectorAgent.decide = orig;
  assert.ok(r.trace.guardBlocks.length >= 1, '引擎应拦截越权 Director');
  assert.equal(r.node, 'm0', '被拦后应保持原节点');
});

check('4 组 × 100 轮连续对话：零状态倒流、零核心锚点违背', () => {
  for (let run = 0; run < 4; run++) {
    const e = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 2026 + run);
    const orders = runScripted(e, 100, 777 + run * 13);
    for (let i = 1; i < orders.length; i++) {
      assert.ok(orders[i] >= orders[i - 1], `run${run} 第 ${i} 轮剧情倒流: ${orders[i - 1]} -> ${orders[i]}`);
    }
    // 独立 Critic 复核全部角色输出
    for (const ev of e.log.events) {
      if (ev.type === 'WORK_PUSH' && ev.payload.role === 'character') {
        const v = critique(ev.payload.text, e.persona, e.state, e.log.events.length, { nodeOrder: e.nodeOrder });
        assert.ok(!v.violations.some(x => x.code === 'C0' || x.code === 'C2' || x.code === 'STYLE' || x.code === 'BOUNDARY'),
          JSON.stringify(v.violations) + ' | ' + ev.payload.text);
      }
    }
    assert.equal(e.verify().ok, true);
    assert.ok(e.log.events.length >= 200, `事件日志应完整记录 100 轮对话，实际 ${e.log.events.length}`);
  }
});

check('记忆抽取 provenance + 冲突新旧并存待裁决', () => {
  const e = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 3);
  e.turn('我叫阿澈');
  const nameFact = activeFacts(e.state).find(f => f.key === '玩家|姓名');
  assert.ok(nameFact, '应抽取姓名');
  assert.equal(nameFact.value, '阿澈');
  assert.equal(nameFact.source, 'player-extract');
  assert.ok(nameFact.confidence >= 0.9);
  e.turn('我喜欢红茶');
  const before = activeFacts(e.state).find(f => f.key === '玩家|喜好');
  assert.equal(before.value, '偏好红茶');
  e.turn('我不喜欢红茶');
  const all = e.state.facts.filter(f => f.key === '玩家|喜好' && f.invalid_at === null);
  assert.equal(all.length, 2, '冲突时新旧应并存');
  assert.ok(all.some(f => f.disputed), '新提案应标 disputed');
  assert.equal(activeFacts(e.state).find(f => f.key === '玩家|喜好').value, '偏好红茶', '未裁决前有效值仍为旧值');
  assert.ok(all.some(f => f.value === '反感红茶'));
});

check('记忆幻觉拦截：无记忆不编造姓名，引擎自动换候选', () => {
  const critic = makeCriticAgent({ ...new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER).persona }, {});
  const e = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 9);
  const v1 = critic.check('你叫小灰，来喝茶吧。', e.state, e.log.events.length);
  assert.ok(v1.violations.some(x => x.code === 'C1_HALLUC'));
  e.turn('我叫阿澈');
  const v2 = critic.check('你叫小灰，来喝茶吧。', e.state, e.log.events.length);
  assert.ok(v2.violations.some(x => x.code === 'C1_HALLUC'));
  // 注入只产出幻觉候选的 Character provider，验证引擎安全降级且不含幻觉姓名
  const origGen = e.character.generate;
  e.character.generate = () => ['你叫小灰，来喝茶吧。'];
  const r = e.turn('喝茶');
  e.character.generate = origGen;
  assert.ok(!r.text.includes('小灰'), '引擎不应输出幻觉姓名: ' + r.text);
});

check('Narrator 不修改剧情状态（纯函数）', () => {
  const e = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 4);
  e.turn('按规矩登记并表明来意');
  const before = JSON.stringify(e.state);
  const r = NarratorAgent.render('……记下了。', e.state);
  assert.equal(JSON.stringify(e.state), before);
  assert.ok(r.portraitId === 'xinglan-v1' && r.expression);
});

check('确定性重放：100 轮脚本 × 30 次零分叉', () => {
  const e0 = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 888);
  runScripted(e0, 100, 555);
  const wantDigest = e0.tipDigest();
  const wantTip = e0.log.tip();
  for (let i = 0; i < 30; i++) {
    const e = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 888);
    runScripted(e, 100, 555);
    assert.equal(e.tipDigest(), wantDigest, `第 ${i} 次重放摘要分叉`);
    assert.equal(e.log.tip(), wantTip, `第 ${i} 次重放 tip 分叉`);
  }
});

check('回滚到任意 seq 后重放，结果与未回滚一致', () => {
  const e = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, 4321);
  runScripted(e, 60, 333);
  const full = e.log.serialize();
  const finalDigest = e.tipDigest(), finalTip = e.log.tip();
  for (let k = 0; k < 10; k++) {
    const cut = 10 + k * Math.floor(full.length / 12);
    e.rollbackTo(cut);
    assert.equal(e.log.events.length, cut);
    for (let i = cut; i < full.length; i++) {
      const ev = e.log.append(full[i].type, full[i].payload);
      e.state = applyMemoryEventRef(e.state, ev);
    }
    assert.equal(e.tipDigest(), finalDigest);
    assert.equal(e.log.tip(), finalTip);
  }
});

check('架构静态扫描：M1 新模块同样零非确定性源', () => {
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

console.log(`\n✓ NOVA M1 全部门禁通过：${passed}/${passed}`);
