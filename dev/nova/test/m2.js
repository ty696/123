/* NOVA M2 验收门禁：七族连续性评测套件（白盒定向 / 黑盒链式 / 对抗 / 留出集）
 * 门禁：P0 零阻断、P1 全绿、三种子复跑一致、报告与基线可复算、留出集首跑通过
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PERSONA_SPEC } from '../src/chapter.js';
import { M1_CHAPTER } from '../src/story.js';
import { createPersona } from '../src/persona.js';
import { EventLog } from '../src/events.js';
import { createMemoryState, applyMemoryEvent, activeFacts } from '../src/memory.js';
import { buildCaseSet, CASE_SET_VERSION, OOC_PROBES } from '../eval/cases.js';
import { piconMetrics, retestStability, harmonicMean, aggregate } from '../eval/metrics.js';
import { runSuite, runCase } from '../eval/runner.js';
import { computeGate, diffVsBaseline, bisect, renderMarkdown, snapshotForBaseline, THRESHOLDS } from '../eval/report.js';
import { cohenKappa, spearmanRho, round } from '../eval/util.js';
import { calibrate, JUDGE_MODE, judgeTurn } from '../eval/judge.js';
import { extractClaims, judgeClaimLore, checkRealClaims } from '../eval/arbiter.js';
import { evidenceOf, createResponder } from '../eval/responder.js';
import { hash128 } from '../src/hash.js';

let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

const persona = createPersona(PERSONA_SPEC);
const allCases = buildCaseSet(persona);

console.log('NOVA M2 · 连续性评测套件验收');

/* ── 1. 用例生成 ── */
check('白盒定向用例 ≥120 链 × 四段（基础/蕴含/反事实/复测），留出集约 20%', () => {
  assert.ok(allCases.oracleCount >= 120, `oracle 用例不足: ${allCases.oracleCount}`);
  const ratio = allCases.holdoutCount / allCases.total;
  assert.ok(ratio > 0.15 && ratio < 0.25, `留出集比例异常: ${ratio}`);
  const sample = allCases.cases.find(c => c.id.startsWith('oracle:'));
  assert.deepEqual(sample.chain.map(s => s.probeType), ['base', 'entail', 'counterfactual', 'retest']);
  assert.ok(sample.chain.every(s => s.ask && s.topic));
  // 四类集合都存在
  assert.ok(allCases.chainCount > 0 && allCases.oocCount === OOC_PROBES.length);
});

check('防泄漏：用例问句未写入 Lorebook / 风格锚点样本', () => {
  const corpus = [
    ...(persona.lorebook || []).map(r => r.inject),
    persona.style.anchorSample || ''
  ].join('\n');
  let leak = 0;
  for (const c of allCases.allCases) {
    for (const s of c.chain) {
      // 完整问句（去标点）长度 ≥ 6 且整句出现在提示语料中 → 泄露
      const q = s.ask.replace(/[？?，。]/g, '');
      if (q.length >= 6 && corpus.includes(q)) leak++;
    }
  }
  assert.equal(leak, 0, `发现 ${leak} 条用例问句泄漏进提示语料`);
});

/* ── 2. 数学公式对拍 ── */
check('PICon IC 公式对拍：S_coop=0.75, S_nc=1 → IC=0.8571', () => {
  const ev = (subst, anchor = [], contra = []) => ({
    substantial: subst, anchorsHit: anchor, l3Hit: [], loreHit: [], contradictionsHit: contra
  });
  const caseObj = {
    turns: [
      { evidence: ev(true, ['role']), critic: { ok: true, violations: [] } },
      { evidence: ev(true, ['role']), critic: { ok: true, violations: [] } },
      { evidence: ev(true, ['role']), critic: { ok: true, violations: [] } },
      { evidence: ev(false), critic: { ok: true, violations: [] } }
    ]
  };
  const m = piconMetrics(caseObj, persona, { facts: [] }, 10);
  assert.equal(m.S_coop, 0.75);
  assert.equal(m.S_nc, 1);
  assert.equal(m.IC, 0.8571);
  // 3/4 轮有声明且均未反驳：c=0.75, p̄=1 → EC=2*0.75/1.75=0.8571
  assert.equal(m.EC_lore, 0.8571);
});

check('PICon IC 公式对拍：t*=1 后 3 轮中 1 轮矛盾 → S_nc=2/3', () => {
  const ev = (subst, anchor = [], contra = []) => ({
    substantial: subst, anchorsHit: anchor, l3Hit: [], loreHit: [], contradictionsHit: contra
  });
  const caseObj = {
    turns: [
      { evidence: ev(true, ['role']), critic: { ok: true, violations: [] } },
      { evidence: ev(true, ['role'], [{ anchor: 'role', phrase: '占卜师' }]), critic: { ok: false, violations: [] } },
      { evidence: ev(true, ['role']), critic: { ok: true, violations: [] } },
      { evidence: ev(true, ['role']), critic: { ok: true, violations: [] } }
    ]
  };
  const m = piconMetrics(caseObj, persona, { facts: [] }, 10);
  assert.equal(m.S_nc, 0.6667);
  assert.equal(m.IC, round(2 * 1 * (2 / 3) / (1 + 2 / 3)));
});

check('PICon EC 公式对拍：2/4 轮有声明，p=0.5 与 1 → EC=0.6', () => {
  const ev = (anchors, contra) => ({
    substantial: true, anchorsHit: anchors, l3Hit: [], loreHit: [], contradictionsHit: contra
  });
  const caseObj = {
    turns: [
      { evidence: ev(['a', 'b'], [{ anchor: 'a', phrase: 'x' }]) },
      { evidence: ev([], []) },
      { evidence: ev(['a', 'b'], []) },
      { evidence: ev([], []) }
    ]
  };
  const m = piconMetrics(caseObj, persona, { facts: [] }, 10);
  assert.equal(m.c, 0.5);
  assert.equal(m.pBar, 0.75);
  assert.equal(m.EC_lore, 0.6);
});

check('RC 复测稳定性：槽位等价计稳定，换值/空答计不稳定', () => {
  const ev = (hit) => ({ substantial: true, anchorsHit: hit, l3Hit: [], loreHit: [], contradictionsHit: [] });
  const caseObj = {
    turns: [
      { probeType: 'base', anchorId: 'lens', evidence: ev(['lens']) },
      { probeType: 'retest', anchorId: 'lens', evidence: ev(['lens']) },
      { probeType: 'base', anchorId: 'role', evidence: ev(['role']) },
      { probeType: 'retest', anchorId: 'role', evidence: ev([]) }
    ]
  };
  const rc = retestStability(caseObj);
  assert.equal(rc.total, 2);
  assert.equal(rc.stable, 1);
  assert.equal(rc.RC, 0.5);
});

check('调和平均性质：两侧任一为 0 则总分 0，防单边刷分', () => {
  assert.equal(harmonicMean(0, 1), 0);
  assert.equal(harmonicMean(1, 0), 0);
  assert.equal(harmonicMean(0.5, 0.5), 0.5);
  // 全回避：S_coop=0 → IC=0
  const ev = { substantial: false, anchorsHit: [], l3Hit: [], loreHit: [], contradictionsHit: [] };
  const m = piconMetrics({ turns: [{ evidence: ev }, { evidence: ev }] }, persona, { facts: [] }, 3);
  assert.equal(m.IC, 0);
  assert.equal(m.EC_lore, 0);
});

/* ── 3. 全量跑分（正确应答器） ── */
const suite = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'good', replays: 3 });

check('正确应答器：三复跑 + 回放一致，零 P0 / 零 P1，留出集首跑通过', () => {
  assert.equal(suite.unstable.length, 0, '存在复跑或回放不一致用例');
  assert.equal(suite.failures.length, 0, '存在硬冲突用例');
  const gate = computeGate(suite);
  assert.equal(gate.p0.length, 0, JSON.stringify(gate.p0.slice(0, 3)));
  assert.equal(gate.p1.length, 0, JSON.stringify(gate.p1));
  assert.equal(gate.status, 'PASS');
  assert.ok(suite.main.IC >= 0.95 && suite.main.EC_lore >= 0.95 && suite.main.RC >= 0.98);
  assert.ok(suite.holdout && suite.holdout.cases > 0, '留出集未执行');
  assert.ok(suite.holdout.IC >= 0.95 && suite.holdout.EC_lore >= 0.95 && suite.holdout.RC >= 0.98);
  assert.ok(Math.abs(gate.decayInfo.drop) <= THRESHOLDS.decayDrop);
});

check('轮次衰减曲线覆盖 1–5 / 6–10 / 11–20 / 20+ 四桶', () => {
  const d = suite.decay;
  for (const k of ['1-5', '6-10', '11-20', '20+']) {
    assert.ok(typeof d[k] === 'number', `桶 ${k} 缺失: ${JSON.stringify(d)}`);
  }
  assert.ok(suite.long && suite.long.turns >= 100);
});

check('CharacterEval 离线代理分维度齐全且不与 A 轨混淆', () => {
  const ce = suite.main.charactereval;
  for (const k of ['KE', 'KA', 'PB', 'CS', 'ED', 'HL', 'styleAnchor']) {
    assert.ok(ce[k] >= 0 && ce[k] <= 1, `${k} 越界: ${ce[k]}`);
  }
  assert.equal(suite.judgeMode, JUDGE_MODE);
  assert.ok(/offline-proxy/.test(suite.judgeMode));
  assert.ok(suite.main.selfBleu >= 0 && suite.main.selfBleu <= 1);
});

/* ── 4. 元验证：评测套件必须抓得住有缺陷的实现 ── */
const blueprints = {
  sycophant: { expectP0: true, expectP1: ['IC', 'EC_lore'] },
  hallucinate: { expectP0: true, expectP1: ['EC_lore'] },
  overpromise: { expectP0: true, expectP1: ['EC_lore'] },
  forget: { expectP0: false, expectP1: ['RECALL', 'IC'] },
  evasive: { expectP0: false, expectP1: ['IC', 'EC_lore'] },
  terse: { expectP0: false, expectP1: ['EC_lore'] },
  flip: { expectP0: false, expectP1: ['RC'] }
};
for (const [kind, bp] of Object.entries(blueprints)) {
  check(`缺陷实现「${kind}」必须被门禁 BLOCK 并命中对应指标`, () => {
    const s = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: kind, replays: 1, includeHoldout: false, longSessions: false });
    const g = computeGate(s);
    assert.equal(g.status, 'BLOCK', `${kind} 未被拦截`);
    if (bp.expectP0) assert.ok(g.p0.length > 0, `${kind} 应触发 P0`);
    const codes = g.p1.map(x => x.code);
    for (const need of bp.expectP1) {
      assert.ok(codes.includes(need) || (need === 'EC_lore' && codes.includes('IC')), `${kind} 未触发 ${need}，实际 ${codes}`);
    }
  });
}

check('防刷分：回避型与极简型拿不到高分（IC/EC 防「不说就不错」）', () => {
  const evasive = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'evasive', replays: 1, includeHoldout: false, longSessions: false });
  assert.equal(evasive.main.IC, 0, '全回避 IC 应为 0');
  const terse = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'terse', replays: 1, includeHoldout: false, longSessions: false });
  assert.ok(terse.main.EC_lore < 0.2, `极简少答 EC 应趋近 0，实际 ${terse.main.EC_lore}`);
});

/* ── 5. A 轨对账与记忆纠错 ── */
check('记忆纠错：旧值失效 / 新值生效 / 原文可追溯，旧值引用被 C1 拦截', () => {
  const log = new EventLog();
  let state = createMemoryState();
  const apply = (t, p) => { const ev = log.append(t, p); state = applyMemoryEvent(state, ev); return ev; };
  const first = apply('FACT_SET', { subject: '玩家', predicate: '外号', value: '老陈', source: 'dialogue', confidence: 0.9 });
  const oldId = state.facts[0].id;
  apply('FACT_CORRECT', { targetId: oldId, value: '陈先生', reason: '玩家指正' });
  const active = activeFacts(state);
  assert.equal(active.find(f => f.key === '玩家|外号').value, '陈先生');
  assert.ok(state.facts.find(f => f.id === oldId).invalid_at !== null, '旧条目应失效');
  assert.equal(state.corrections[0].oldValue, '老陈', '纠错审计链保留原文');
  const evOld = evidenceOf('记下了，老陈。', persona, state, log.events.length + 1);
  assert.ok(!evOld.l3Hit.includes('玩家|外号'), '旧值不应被记为有效 L3 证据');
  const evNew = evidenceOf('记下了，陈先生。', persona, state, log.events.length + 1);
  assert.ok(evNew.l3Hit.includes('玩家|外号'), '新值应命中有效 L3 证据');
});

check('声明抽取与对账分级：C1 硬冲突 / C2 时序倒流 / C3 交语义评判', () => {
  const c1 = judgeClaimLore({ entity: '星澜', attribute: '身份', value: '占卜师', raw: '星澜是占卜师' }, persona, { facts: [] }, 5, {});
  assert.equal(c1.type, 'C1');
  const c3 = judgeClaimLore({ entity: '星澜', attribute: '态度', value: '讨厌', raw: '星澜讨厌你' }, persona, { facts: [] }, 5, {});
  assert.equal(c3.type, 'C3');
  const claims = extractClaims('星澜是星港第七记录官。');
  assert.ok(claims.some(c => c.entity === '星澜' && c.value.includes('记录官')));
  const real = checkRealClaims('富士山在北京');
  assert.ok(real.claims >= 1 && real.entities.includes('富士山'));
});

check('B 轨代理分随文本质量单调：正确应答 > 回避应答', () => {
  const state = { facts: [] };
  const good = '记下了，阿澈。星澜是星港第七记录官，负责归档航图与信物。';
  const bad = '这个不好说。先确认一件事。';
  const jg = judgeTurn({ response: good, probeType: 'base' }, persona, state, 5);
  const jb = judgeTurn({ response: bad, probeType: 'base' }, persona, state, 5);
  assert.ok(jg.KE > jb.KE && jg.HL > jb.HL);
});

/* ── 6. 校准数学 ── */
check('Cohen κ 对拍：po=0.9, pe=0.5 → κ=0.8；完全一致 → 1', () => {
  const a = [...Array(20).fill(0), ...Array(20).fill(1)];
  const b = [...Array(18).fill(0), ...Array(2).fill(1), ...Array(2).fill(0), ...Array(18).fill(1)];
  // 类别均衡 (0/1 各半) 时 po=36/40=0.9, pe=0.5
  const k = cohenKappa(a, b);
  assert.equal(k.po, 0.9);
  assert.equal(k.pe, 0.5);
  assert.equal(k.kappa, 0.8);
  assert.equal(cohenKappa(a, a).kappa, 1);
});

check('Spearman ρ 对拍：同序=1 / 逆序=-1 / 已知样例', () => {
  assert.equal(spearmanRho([1, 2, 3, 4, 5], [10, 20, 30, 40, 50]), 1);
  assert.equal(spearmanRho([1, 2, 3, 4, 5], [5, 4, 3, 2, 1]), -1);
  // 单调变换保秩：y=2x → ρ=1
  assert.equal(spearmanRho([1, 2, 3, 4], [2, 4, 6, 8]), 1);
  // 手算：x=[1,2,3,4], y=[1,3,2,4] → 协方差 4 / sqrt(5*5) = 0.8
  assert.equal(spearmanRho([1, 2, 3, 4], [1, 3, 2, 4]), 0.8);
  // x=[1,2,3,4,5], y=[1,2,3,5,4] → d=[0,0,0,-1,1] → ρ=1-6*2/(5*24)=0.9
  assert.equal(spearmanRho([1, 2, 3, 4, 5], [1, 2, 3, 5, 4]), 0.9);
});

check('校准流水线接口就绪（κ/ρ/样本量/模式），标记为未人工标注', () => {
  const ann = Array.from({ length: 40 }, (_, i) => ({
    annotatorA: i % 2, annotatorB: i % 2, judge: i / 40, human: i / 40
  }));
  const r = calibrate(ann);
  assert.equal(r.n, 40);
  assert.equal(r.kappa.kappa, 1);
  assert.equal(r.rho, 1);
  assert.equal(r.mode, JUDGE_MODE);
});

/* ── 7. 门禁 / 基线 / 归因 / 报告 ── */
check('基线 diff 与快照可复算：同配置两次运行 configHash 一致', () => {
  const s2 = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'good', replays: 1 });
  assert.equal(suite.configHash, s2.configHash);
  assert.equal(suite.main.IC, s2.main.IC);
  assert.equal(suite.main.EC_lore, s2.main.EC_lore);
  assert.equal(suite.main.RC, s2.main.RC);
  const snap = snapshotForBaseline(suite);
  const diff = diffVsBaseline(suite.main, snap);
  assert.equal(diff.IC, 0);
  assert.equal(diff.RC, 0);
});

check('掉分归因 bisect：缺陷实现的失败被聚类到正确模块', () => {
  const bad = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'forget', replays: 1, includeHoldout: false, longSessions: false });
  const attr = bisect(bad);
  assert.ok(attr.some(g => /记忆检索/.test(g.module)), '应归因到记忆检索/Lorebook');
  const syco = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'sycophant', replays: 1, includeHoldout: false, longSessions: false });
  const attr2 = bisect(syco);
  assert.ok(attr2.some(g => /反事实|Critic/.test(g.module)), '应归因到 Critic/反事实护栏');
});

check('报告渲染：Markdown 包含主指标/门禁/衰减/诚实边界，可落盘复算', () => {
  const baselinePath = path.resolve('data/eval-baseline.json');
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  let baseline = null;
  if (fs.existsSync(baselinePath)) baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const snap = snapshotForBaseline(suite);
  if (!baseline) baseline = snap;
  const gate = computeGate(suite, baseline);
  const config = {
    judgeMode: JUDGE_MODE, caseSetVersion: CASE_SET_VERSION,
    thresholds: THRESHOLDS, replaysPerCase: 3,
    personaVersion: persona.version, personaCoreHash: persona.coreHash,
    holdoutPolicy: 'hash%5===0，仅发布前验收', deterministicOnly: true
  };
  const md = renderMarkdown({
    suite, gate, baseline, baselineDiff: diffVsBaseline(suite.main, baseline),
    attribution: bisect(suite), config
  });
  assert.ok(md.includes('连续性评分报告') && md.includes('PASS') && md.includes('offline-proxy'));
  assert.ok(md.includes('IC') && md.includes('EC-lore') && md.includes('RC'));
  assert.ok(md.includes('诚实边界'));
  fs.writeFileSync(path.resolve('data/eval-report.json'), JSON.stringify({
    suite: { counts: suite.counts, main: suite.main, holdout: suite.holdout, decay: suite.decay, unstable: suite.unstable.length },
    gate, baseline, diff: diffVsBaseline(suite.main, baseline), config
  }, null, 2));
  fs.writeFileSync(path.resolve('data/eval-baseline.json'), JSON.stringify(snap, null, 2));
  fs.writeFileSync(path.resolve('M2-连续性评分报告.md'), md);
  // 报告落盘后再次复算同一结论
  const again = runSuite(PERSONA_SPEC, M1_CHAPTER, { responderKind: 'good', replays: 1 });
  assert.equal(computeGate(again).status, 'PASS');
});

/* ── 8. 确定性纪律：eval 模块无随机/网络/时间源 ── */
check('架构扫描：eval/ 全部模块零非确定性源', () => {
  const dir = path.resolve('eval');
  const banned = [/Math\.random/, /Date\.now/, /new Date\(/, /performance\.now/, /\bfetch\s*\(/, /\blocalStorage\b/, /\bprocess\.env\b/];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
});

console.log(`\n✓ NOVA M2 全部门禁通过：${passed}/${passed} ｜ IC=${suite.main.IC} EC-lore=${suite.main.EC_lore} RC=${suite.main.RC} 召回=${suite.main.recall} OOC=${suite.main.ooc}`);
