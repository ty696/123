/* LOOM-0 M3 验收门禁：教学内容 / 难度曲线 / 量子态可视化 / 音效 / 移动端布局 / 性能预算 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { StabilizerTableau } from '../src/tableau.js';
import { LoomVM, replay } from '../src/vm.js';
import { judgeSolution, levelHash } from '../src/level.js';
import { gateMetrics } from '../src/solver.js';
import { blochVector, blochAll, entanglementGraph, pairRelation, renderStateSVG, framesFor, stateDigest, stabilizerLabels } from '../src/visual.js';
import { AUDIO_CUES, cuesForInstrs, cueForGate, resultCue, mixGain } from '../src/audio.js';
import { layoutFor, auditTouchTargets, cssVarsFor, MIN_TOUCH_PX } from '../src/layout.js';
import { buildTutorials, verifyTutorials, firstAppearances, MECHANICS, gateLabel } from '../src/tutorial.js';
import { buildBalanceReport, renderBalanceMarkdown, BOT_PROFILES, randomPlay, beamPlay, optimalPlay } from '../src/robot.js';

let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
}

const campaign = JSON.parse(fs.readFileSync('data/campaign.json', 'utf8')).levels;
const vmFactory = (o) => new LoomVM(o);

console.log('LOOM-0 M3 · 内容、难度与打磨验收');

/* ── 1. 教学 ── */
check('教学覆盖所有机制，首现关标注新门，三级提示末级可执行', () => {
  const tuts = buildTutorials(campaign);
  const v = verifyTutorials(campaign, tuts);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const firsts = firstAppearances(campaign);
  assert.ok(firsts.H === 1 && firsts.CNOT === 1 && firsts.S === 6 && firsts.SDG === 11, JSON.stringify(firsts));
  for (const [g, id] of Object.entries(firsts)) {
    const t = tuts.find(x => x.levelId === id);
    assert.ok(t.introduces.includes(g), `关卡 ${id} 应引入 ${g}`);
    assert.ok(MECHANICS[g] && MECHANICS[g].body.length > 10);
  }
  // 教学不直接给出完整参考解：步骤正文不含完整解序列
  const lv1 = campaign[0], t1 = tuts.find(t => t.levelId === 1);
  const fullSeq = lv1.proof.reference.instrs.map(gateLabel).join(' → ');
  assert.ok(!t1.steps.some(s => s.body.includes(fullSeq)), '教程不应泄露完整参考解');
  // 每关首步提示与参考解一致
  for (const lv of campaign) {
    const t = tuts.find(x => x.levelId === lv.id);
    assert.ok(t.hints[2].includes(gateLabel(lv.proof.reference.instrs[0])), `关卡 ${lv.id} 首步提示不一致`);
  }
});

check('新手 5 分钟上手基线：tier1 前三关教学预估 ≤ 300 秒', () => {
  const tuts = buildTutorials(campaign);
  const v = verifyTutorials(campaign, tuts);
  assert.equal(v.onboarding.within5Min, true, `estimated=${v.onboarding.firstThreeSeconds}s`);
  assert.ok(v.onboarding.firstThreeSeconds <= 300);
  assert.ok(campaign[0].tier === 1 && campaign[0].n === 2, '首关应是最小教学关');
});

/* ── 2. 量子态可视化 ── */
check('布洛赫向量正确：|0⟩/|1⟩/|+⟩/|+i⟩ 与最大混合态', () => {
  const t0 = new StabilizerTableau(1);
  assert.deepEqual(blochVector(t0, 0), { q: 0, x: 0, y: 0, z: 1 });
  // |1⟩ = H·S·S·H|0⟩（稳定子台架无 X 门，用 Clifford 组合制备）
  const t1 = new StabilizerTableau(1);
  for (const g of [{ g: 'H', q: 0 }, { g: 'S', q: 0 }, { g: 'S', q: 0 }, { g: 'H', q: 0 }]) t1.apply(g);
  assert.deepEqual(blochVector(t1, 0), { q: 0, x: 0, y: 0, z: -1 });
  const tp = new StabilizerTableau(1); tp.apply({ g: 'H', q: 0 });
  assert.deepEqual(blochVector(tp, 0), { q: 0, x: 1, y: 0, z: 0 });
  const ti = new StabilizerTableau(1); ti.apply({ g: 'H', q: 0 }); ti.apply({ g: 'S', q: 0 });
  assert.deepEqual(blochVector(ti, 0), { q: 0, x: 0, y: 1, z: 0 });
  // 纠缠态单比特布洛赫向量收缩到原点
  const bell = new StabilizerTableau(2); bell.apply({ g: 'H', q: 0 }); bell.apply({ g: 'CNOT', c: 0, t: 1 });
  for (const b of blochAll(bell)) assert.deepEqual([b.x, b.y, b.z], [0, 0, 0]);
});

check('纠缠图：Bell 检出边，GHZ 检出混合纠缠，|00⟩ 可分', () => {
  const t00 = new StabilizerTableau(2);
  assert.equal(entanglementGraph(t00).hasEntanglement, false);
  assert.equal(pairRelation(t00, 0, 1), 'separable');
  const bell = new StabilizerTableau(2); bell.apply({ g: 'H', q: 0 }); bell.apply({ g: 'CNOT', c: 0, t: 1 });
  const gBell = entanglementGraph(bell);
  assert.deepEqual(gBell.edges, [[0, 1]]);
  assert.equal(gBell.hasEntanglement, true);
  const ghz = new StabilizerTableau(3);
  ghz.apply({ g: 'H', q: 0 }); ghz.apply({ g: 'CNOT', c: 0, t: 1 }); ghz.apply({ g: 'CNOT', c: 1, t: 2 });
  const gGhz = entanglementGraph(ghz);
  assert.equal(gGhz.hasEntanglement, true);
  assert.equal(gGhz.mixed.length, 3, 'GHZ 任意两比特约化均混合');
});

check('SVG 渲染确定性、不修改状态、包含球体与纠缠标注', () => {
  const t = new StabilizerTableau(2); t.apply({ g: 'H', q: 0 }); t.apply({ g: 'CNOT', c: 0, t: 1 });
  const before = stateDigest(t);
  const svg1 = renderStateSVG(t), svg2 = renderStateSVG(t);
  assert.equal(svg1, svg2, '同输入应输出完全一致');
  assert.equal(stateDigest(t), before, '渲染不得改变状态');
  assert.ok(svg1.startsWith('<svg') && svg1.endsWith('</svg>'));
  assert.ok((svg1.match(/<circle/g) || []).length >= 2, '应渲染比特球体');
  assert.ok(svg1.includes('entangled'), '应有纠缠标注');
  assert.ok(svg1.includes('LOOM-0'));
});

check('逐帧帧协议：帧数 = 门数 + 1，逐帧状态与直接演化一致', () => {
  const instrs = [{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'S', q: 1 }];
  const frames = framesFor(instrs, 2);
  assert.equal(frames.length, 4);
  frames.forEach((f, i) => assert.equal(f.tick, i));
  const t = new StabilizerTableau(2);
  for (const instr of instrs) t.apply(instr);
  assert.deepEqual(frames[3].state.bloch, blochAll(t));
  assert.deepEqual(frames[3].state.graph, entanglementGraph(t));
  assert.deepEqual(frames[3].state.labels, stabilizerLabels(t));
});

/* ── 3. 音效 ── */
check('音效提示表：门全覆盖、tick 对齐、结算与归一化有效', () => {
  for (const g of ['H', 'S', 'SDG', 'CNOT', 'M', 'success', 'fail']) {
    assert.ok(AUDIO_CUES[g] && AUDIO_CUES[g].ms > 0 && AUDIO_CUES[g].freq > 0, `缺 cue: ${g}`);
  }
  const cues = cuesForInstrs([{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'S', q: 1 }]);
  assert.equal(cues.length, 3);
  assert.equal(cues[1].cue.sound, 'link');
  assert.deepEqual(cues[1].qubits, [0, 1]);
  assert.equal(cueForGate('H').freq, 528);
  assert.equal(resultCue(true).gate, 'success');
  const g = mixGain(cues);
  assert.ok(g > 0 && g <= 1);
  // 无随机字段，纯数据
  const s = JSON.stringify(cues);
  assert.equal(s, JSON.stringify(cuesForInstrs([{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'S', q: 1 }])));
});

/* ── 4. 响应式与移动端布局 ── */
check('五种视口布局合法、触控命中 ≥44px、面板不重叠无溢出', () => {
  const views = [[320, 568], [390, 844], [768, 1024], [1440, 900], [1920, 1080]];
  const devices = [];
  for (const [w, h] of views) {
    const L = layoutFor(w, h);
    devices.push(L.device);
    const audit = auditTouchTargets(L);
    assert.equal(audit.ok, true, `${w}x${h}: ${JSON.stringify(audit.errors)}`);
    const sumH = Math.max(...L.panels.filter(p => p.visible && p.dock !== 'stage-overlay' && p.dock !== 'sheet').map(p => p.y + p.h));
    assert.ok(sumH <= h, `${w}x${h} 垂直溢出: ${sumH} > ${h}`);
    assert.ok(L.touch.minHitPx >= MIN_TOUCH_PX || L.device === 'desktop', `触摸目标过小: ${w}x${h}`);
    assert.ok(cssVarsFor(L).includes('--hit-min'));
  }
  assert.deepEqual(devices, ['mobile', 'mobile', 'tablet', 'desktop', 'desktop']);
  const mobile = layoutFor(390, 844);
  assert.equal(mobile.grid.cols, 1);
  assert.ok(mobile.panels.some(p => p.id === 'gatePad' && p.visible && p.h >= 112));
  assert.ok(mobile.touch.gateKeyMinPx >= 48);
});

/* ── 5. 平衡性机器人与难度曲线 ── */
const tBalance = Date.now();
const beforeHashes = campaign.map(l => levelHash(l));
const report = buildBalanceReport(campaign, { attempts: 16, skilledBeam: 32 });
const balanceMs = Date.now() - tBalance;

check('30 关平衡性机器人与难度曲线：分层单调递增、终盘需深度优化', () => {
  assert.equal(report.levels.length, 30);
  assert.equal(report.curve.monotonicDifficulty, true, JSON.stringify(report.tiers));
  assert.equal(report.curve.monotonicOpt, true);
  assert.equal(report.curve.expertAllPass, true, '最优玩家应 30/30 通关');
  assert.equal(report.curve.skilledDominatesNovice, true, '熟练玩家应支配新手');
  assert.equal(report.curve.onboarding, true, '教学层新手应能通关');
  assert.equal(report.curve.endgameDemanding, true, '终盘层新手不应轻易通关');
  const t1 = report.tiers[0], t6 = report.tiers[6 - 1];
  assert.equal(t1.noviceWinRate, 1);
  assert.equal(t6.noviceWinRate, 0);
  assert.ok(t6.avgOpt > t1.avgOpt);
  // 预算余量逐层收窄
  assert.ok(t6.avgHeadroom <= t1.avgHeadroom);
});

check('机器人只读关卡：运行后 30 关哈希逐一不变', () => {
  assert.deepEqual(campaign.map(l => levelHash(l)), beforeHashes);
  // 机器人通关的每一份解都须通过 judgeSolution
  for (const l of report.levels) {
    const lv = campaign.find(x => x.id === l.id);
    const opt = optimalPlay(lv);
    assert.equal(opt.win, true, `关卡 ${l.id} 参考解校验失败`);
    // 预算余量定义一致
    assert.equal(l.headroom, lv.budget.maxGates - lv.proof.exactOptimal.optimalGates);
  }
});

check('平衡报告可复算、可渲染并落盘', () => {
  const again = buildBalanceReport(campaign, { attempts: 16, skilledBeam: 32 });
  assert.equal(JSON.stringify(again.levels), JSON.stringify(report.levels), '同参两次运行应完全一致');
  const md = renderBalanceMarkdown(report);
  assert.ok(md.includes('难度曲线与平衡性报告') && md.includes('分层汇总') && md.includes('逐关明细'));
  assert.ok(md.includes('解读'));
  fs.writeFileSync('data/m3-balance.json', JSON.stringify({
    generatedBy: report.generatedBy, attempts: report.attempts, skilledBeam: report.skilledBeam,
    curve: report.curve, outliers: report.outliers, tiers: report.tiers,
    levels: report.levels.map(l => ({
      id: l.id, tier: l.tier, opt: l.opt, budgetGates: l.budgetGates, headroom: l.headroom,
      difficulty: l.difficulty, randomWin: l.random.win, noviceWin: l.novice.win,
      skilledWin: l.skilled.win, expertWin: l.expert.win,
      noviceExplored: l.novice.explored, skilledExplored: l.skilled.explored
    }))
  }, null, 2));
  fs.writeFileSync('M3-难度曲线报告.md', md);
  assert.ok(fs.existsSync('data/m3-balance.json'));
});

/* ── 6. 性能预算 ── */
check('性能预算：30 关参考解回放 + 帧生成在单线程预算内（≤ 1.5s）', () => {
  const t0 = Date.now();
  let frames = 0;
  for (const lv of campaign) {
    const ref = lv.proof.reference.instrs;
    const judged = judgeSolution(lv, ref, vmFactory);
    assert.equal(judged.ok, true, `关卡 ${lv.id} 参考解应通过`);
    const record = new LoomVM({ seed: lv.seed, n: lv.n });
    record.run(ref);
    const rep = replay(record.exportRecord(ref));
    assert.equal(rep.ok, true, `关卡 ${lv.id} 回放应一致`);
    const fr = framesFor(ref, lv.n);
    frames += fr.length;
    assert.ok(fr.length === ref.length + 1);
    assert.ok(gateMetrics(ref, lv.n).gates <= lv.budget.maxGates);
  }
  const ms = Date.now() - t0;
  fs.writeFileSync('data/m3-perf.json', JSON.stringify({
    levels: campaign.length, frames, budgetMs: 1500, withinBudget: ms <= 1500,
    note: '实测毫秒数不落盘以保证数据文件可复算；预算结论以 withinBudget 为准'
  }, null, 2));
  console.log(`    （实测：30 关回放+帧生成 ${ms}ms / 预算 1500ms）`);
  assert.ok(ms <= 1500, `回放+帧生成超预算: ${ms}ms`);
  assert.ok(balanceMs <= 5000, `平衡报告超预算: ${balanceMs}ms`);
});

/* ── 7. 确定性纪律：M3 新模块同样零非确定源 ── */
check('架构扫描：M3 新模块（visual/audio/layout/tutorial/robot）零非确定源', () => {
  const files = ['visual.js', 'audio.js', 'layout.js', 'tutorial.js', 'robot.js'];
  const banned = [/Math\.random/, /Date\.now/, /new Date\(/, /performance\.now/, /\bfetch\s*\(/, /\blocalStorage\b/, /\bprocess\.env\b/, /\bconsole\.log\b/];
  for (const f of files) {
    const src = fs.readFileSync(path.join('src', f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
  assert.ok(Object.keys(BOT_PROFILES).length === 4);
});

console.log(`\n✓ LOOM-0 M3 全部门禁通过：${passed}/${passed} ｜ 30 关曲线单调 ｜ 新手 T1=1.0 → T6=0 ｜ 最优 30/30`);
