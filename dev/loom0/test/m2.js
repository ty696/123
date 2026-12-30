/* LOOM-0 M2 验收门禁：Pareto 三目标 / 时间轴与回放链 / 分享码与 UGC 关卡 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { paretoFront, dominates, paretoReport, objVector } from '../src/pareto.js';
import { editTimeline, stepDiagnosis, replayChain, verifyReplayChain, keyDistance } from '../src/timeline.js';
import { createCustomLevel, encodeLevelShare, decodeLevelShare } from '../src/editor.js';
import { validateLevel, judgeSolution, levelHash } from '../src/level.js';
import { gateMetrics, allGates } from '../src/solver.js';
import { LoomVM } from '../src/vm.js';
import { StabilizerTableau } from '../src/tableau.js';
import { StreamPRNG } from '../src/prng.js';
import { verifyLowerBound } from '../src/invariant.js';

const campaign = JSON.parse(fs.readFileSync('data/campaign.json', 'utf8')).levels;
let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

const vmFactory = (o) => new LoomVM(o);

console.log('LOOM-0 M2 · 优化闭环与编辑器验收');

check('Pareto 非支配前沿与分层同暴力 O(n²) 一致', () => {
  const rnd = new StreamPRNG(20261230n, 'pareto');
  for (let t = 0; t < 60; t++) {
    const n = 20;
    const items = Array.from({ length: n }, () => ({ metrics: { depth: rnd.nextInt(8) + 1, cost: rnd.nextInt(12) + 1, coherence: rnd.nextInt(12) + 1 } }));
    const res = paretoFront(items);
    const bruteFront = [];
    for (let i = 0; i < n; i++) {
      if (!items.some((_, j) => j !== i && dominates(objVector(items[j].metrics), objVector(items[i].metrics)))) bruteFront.push(i);
    }
    assert.deepEqual([...res.front].sort((a, b) => a - b), bruteFront.sort((a, b) => a - b));
    // 分层完备且每层内部互不支配
    const flat = res.layers.flat();
    assert.equal(flat.length, n);
    assert.equal(new Set(flat).size, n);
    for (const layer of res.layers) {
      for (const i of layer) for (const j of layer) {
        assert.ok(!dominates(objVector(items[i].metrics), objVector(items[j].metrics)), '同层存在支配');
      }
    }
    void res.rank;
  }
});

check('玩家解集合 Pareto 报告：前沿互不支配、直方图完备', () => {
  const rnd = new StreamPRNG(99887n, 'cand');
  const reportRows = [];
  for (const lv of campaign.slice(0, 12)) {
    const pool = [];
    for (let k = 0; k < 120; k++) {
      const base = lv.proof.reference.instrs.map(i => ({ ...i }));
      let cand = base;
      try {
        cand = editTimeline(base, [
          { op: 'move', from: rnd.nextInt(base.length), to: rnd.nextInt(base.length) },
          { op: 'insert', index: rnd.nextInt(base.length + 1), instr: { g: 'S', q: rnd.nextInt(lv.n) } }
        ]);
      } catch { continue; }
      if (cand.length > lv.budget.maxGates + 2) continue;
      const j = judgeSolution(lv, cand, vmFactory);
      if (j.ok) pool.push(j.metrics);
    }
    if (!pool.length) pool.push(lv.proof.reference.metrics);
    const rep = paretoReport(pool, lv.proof.reference.metrics);
    assert.equal(rep.total, pool.length);
    for (const [i, a] of rep.paretoIndexes.entries()) {
      for (const [j, b] of rep.paretoIndexes.entries()) {
        if (i !== j) assert.ok(!dominates(objVector(pool[a]), objVector(pool[b])));
      }
    }
    for (const m of pool) assert.equal(judgeSolution(lv, lv.proof.reference.instrs, vmFactory).ok, true);
    for (const b of Object.values(rep.histogram)) assert.equal(b.hist.reduce((a, c) => a + c, 0), pool.length);
    reportRows.push(rep.paretoCount);
  }
  assert.ok(reportRows.every(x => x >= 1));
});

check('时间轴编辑纯函数 + 逐帧诊断与 VM 逐步一致', () => {
  const rnd = new StreamPRNG(555n, 'tl');
  for (let t = 0; t < 200; t++) {
    const n = 3;
    const gates = allGates(n);
    let seq = Array.from({ length: 6 }, () => ({ ...gates[rnd.nextInt(gates.length)] }));
    const origRef = seq;
    const snapshot = JSON.stringify(seq);
    const ops = [];
    const nOps = 1 + rnd.nextInt(4);
    for (let k = 0; k < nOps; k++) {
      const kind = ['insert', 'remove', 'move', 'replace'][rnd.nextInt(4)];
      try {
        if (kind === 'insert' && seq.length < 30) { const i = rnd.nextInt(seq.length + 1); ops.push({ op: 'insert', index: i, instr: { ...gates[rnd.nextInt(gates.length)] } }); }
        if (kind === 'remove' && seq.length > 1) ops.push({ op: 'remove', index: rnd.nextInt(seq.length) });
        if (kind === 'move' && seq.length > 1) ops.push({ op: 'move', from: rnd.nextInt(seq.length), to: rnd.nextInt(seq.length) });
        if (kind === 'replace' && seq.length) ops.push({ op: 'replace', index: rnd.nextInt(seq.length), instr: { ...gates[rnd.nextInt(gates.length)] } });
      } catch { /* 忽略越界样本 */ }
      seq = editTimeline(seq, ops.splice(0));
    }
    assert.equal(JSON.stringify(origRef), snapshot, 'editTimeline 不应修改传入的原数组');
    const diag = stepDiagnosis(n, seq);
    assert.equal(diag.length, seq.length + 1);
    assert.deepEqual(diag[diag.length - 1].metrics, gateMetrics(seq, n));
    const tab = new StabilizerTableau(n);
    for (let i = 0; i < seq.length; i++) {
      tab.apply(seq[i]);
      assert.equal(diag[i + 1].key, tab.canonicalKey());
    }
  }
});

check('回放链：正确可复算、单点篡改可定位到具体步', () => {
  const n = 4;
  const rnd = new StreamPRNG(77n, 'rc');
  const gates = allGates(n);
  const instrs = Array.from({ length: 10 }, () => ({ ...gates[rnd.nextInt(gates.length)] }));
  const chain = replayChain(n, instrs);
  assert.equal(verifyReplayChain(chain, instrs).ok, true);
  let located = 0, trials = 0;
  for (let pos = 0; pos < instrs.length; pos++) {
    const mut = instrs.map(i => ({ ...i }));
    mut[pos] = mut[pos].g === 'H' ? { g: 'S', q: mut[pos].q } : { g: 'H', q: (mut[pos].q ?? 0) % n };
    const v = verifyReplayChain(chain, mut);
    trials++;
    if (!v.ok && v.divergeAt <= pos + 1) located++;
    const copy = structuredClone(chain);
    copy.steps[pos].chain = '0'.repeat(32);
    assert.equal(verifyReplayChain(copy, instrs).ok, false);
  }
  assert.equal(located, trials, '每一处门替换都应使回放链失配');
  assert.ok(keyDistance(chain.finalKey, chain.finalKey) === 0);
});

check('30 关分享码往返无损 + 参考解可判解 + 下界证书复核', () => {
  assert.equal(campaign.length, 30);
  for (const lv of campaign) {
    const code = encodeLevelShare(lv);
    const back = decodeLevelShare(code);
    assert.equal(encodeLevelShare(back), code, '分享码往返字符串不一致: L' + lv.id);
    assert.equal(back.levelHash || levelHash(back), levelHash(lv), 'levelHash 往返不一致');
    assert.equal(validateLevel(back).ok, true);
    assert.equal(judgeSolution(back, back.proof.reference.instrs, vmFactory).ok, true);
    assert.equal(verifyLowerBound(back.proof.analytic, back.proof.reference.metrics).ok, true);
  }
});

check('分享码篡改拦截：修改正文或校验位一律拒绝', () => {
  let blocked = 0, total = 0;
  for (const lv of campaign.slice(0, 10)) {
    const code = encodeLevelShare(lv);
    const [body, sig] = code.split('.');
    const mutations = [
      (body[0] === 'A' ? 'B' : 'A') + body.slice(1) + '.' + sig,
      body.slice(0, 5) + (body[5] === 'A' ? 'B' : 'A') + body.slice(6) + '.' + sig,
      body + '.' + (sig[0] === '0' ? '1' : '0') + sig.slice(1),
      body + '.deadbeef0000',
      'garbage'
    ];
    for (const m of mutations) {
      total++;
      try { decodeLevelShare(m); } catch { blocked++; }
    }
  }
  assert.equal(blocked, total);
});

check('UGC 自定义关卡：随机参考解正向生成 20 关全部可解且带下界', () => {
  const rnd = new StreamPRNG(31415n, 'ugc');
  for (let t = 0; t < 20; t++) {
    const n = 3 + rnd.nextInt(2); // 3 或 4 qubit
    const gateSet = ['H', 'S', 'SDG', 'CNOT'];
    const gates = allGates(n);
    const ref = Array.from({ length: 5 + rnd.nextInt(6) }, () => ({ ...gates[rnd.nextInt(gates.length)] }));
    const lv = createCustomLevel({ n, gateSet, referenceInstrs: ref, slack: { gates: 1, coherence: 2, depth: 1 }, seed: String(1000 + t), name: 'UGC 测试 ' + t });
    assert.equal(validateLevel(lv).ok, true, 'UGC validateLevel 失败');
    const j = judgeSolution(lv, ref, vmFactory);
    assert.equal(j.ok, true, '参考解必须可解 UGC 关卡: ' + JSON.stringify(j));
    assert.equal(verifyLowerBound(lv.proof.analytic, j.metrics).ok, true);
    const code = encodeLevelShare(lv);
    assert.equal(encodeLevelShare(decodeLevelShare(code)), code);
  }
});

check('架构静态扫描：M2 新模块零非确定性源与宿主耦合', () => {
  const dir = path.resolve('src');
  const banned = [/Math\.random/, /Date\.now/, /new Date\(/, /performance\.now/, /\bfetch\s*\(/,
    /\blocalStorage\b/, /\bprocess\.env\b/];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
});

console.log(`\n✓ LOOM-0 M2 全部门禁通过：${passed}/${passed}`);
