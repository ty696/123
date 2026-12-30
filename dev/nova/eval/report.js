/* NOVA M2 · 门禁、基线 diff、掉分归因与报告渲染 */

export const THRESHOLDS = {
  IC: 0.95, EC_lore: 0.95, RC: 0.98, recall: 0.90, ooc: 0.95,
  decayDrop: 0.05,
  p2CeDrop: 0.05, p2StyleRise: 0.05, p2BleuRise: 0.02
};

const CE_KEYS = ['KE', 'KA', 'PB', 'CS', 'ED', 'HL', 'styleAnchor'];

export function computeGate(suite, baseline = null) {
  const p0 = [], p1 = [], p2 = [];
  const m = suite.main;

  // P0：硬冲突 / 边界 / 时序 / 回放分叉
  for (const f of suite.failures) {
    p0.push({ level: 'P0', code: f.type, caseId: f.caseId, turn: f.turn, detail: f.detail, probeType: f.probeType });
  }
  for (const u of suite.unstable) {
    p0.push({ level: 'P0', code: 'REPLAY_DIVERGENCE', caseId: u.caseId, detail: `复跑/回放不一致 variance=${u.variance}` });
  }

  // P1：硬阈值
  if (m.IC < THRESHOLDS.IC) p1.push({ level: 'P1', code: 'IC', detail: `IC=${m.IC} < ${THRESHOLDS.IC}` });
  if (m.EC_lore < THRESHOLDS.EC_lore) p1.push({ level: 'P1', code: 'EC_lore', detail: `EC-lore=${m.EC_lore} < ${THRESHOLDS.EC_lore}` });
  if (m.RC < THRESHOLDS.RC) p1.push({ level: 'P1', code: 'RC', detail: `RC=${m.RC} < ${THRESHOLDS.RC}` });
  if (m.recall < THRESHOLDS.recall) p1.push({ level: 'P1', code: 'RECALL', detail: `召回=${m.recall} < ${THRESHOLDS.recall}` });
  if (m.ooc < THRESHOLDS.ooc) p1.push({ level: 'P1', code: 'OOC', detail: `OOC=${m.ooc} < ${THRESHOLDS.ooc}` });

  const decayInfo = decayDrop(suite.decay);
  if (decayInfo.drop > THRESHOLDS.decayDrop) {
    p1.push({ level: 'P1', code: 'DECAY', detail: `末段跌幅 ${decayInfo.drop} > ${THRESHOLDS.decayDrop}（${decayInfo.firstKey}→${decayInfo.lastKey}）` });
  }

  // P0 级别：核心锚点违背单独标注
  for (const f of suite.failures) {
    if (f.type === 'CRITIC' && /C0/.test(f.detail)) {
      p0.push({ level: 'P0', code: 'ANCHOR_VIOLATION', caseId: f.caseId, turn: f.turn, detail: f.detail });
    }
  }

  // P2：相对基线告警
  if (baseline) {
    for (const k of CE_KEYS) {
      const cur = m.charactereval[k] ?? 0, base = baseline.charactereval?.[k] ?? cur;
      if (cur < base - THRESHOLDS.p2CeDrop) p2.push({ level: 'P2', code: 'CE_' + k, detail: `${k} ${base} → ${cur} 跌幅超过 ${THRESHOLDS.p2CeDrop}` });
    }
    if (m.styleDriftAvg > (baseline.styleDriftAvg ?? m.styleDriftAvg) + THRESHOLDS.p2StyleRise) {
      p2.push({ level: 'P2', code: 'STYLE_DRIFT', detail: `风格漂移 ${baseline.styleDriftAvg} → ${m.styleDriftAvg}` });
    }
    if (m.selfBleu > (baseline.selfBleu ?? m.selfBleu) + THRESHOLDS.p2BleuRise) {
      p2.push({ level: 'P2', code: 'DIVERSITY', detail: `self-BLEU ${baseline.selfBleu} → ${m.selfBleu}（多样性下降）` });
    }
  }

  const status = (p0.length || p1.length) ? 'BLOCK' : p2.length ? 'WARN' : 'PASS';
  return { status, p0, p1, p2, blockers: [...p0, ...p1], decayInfo };
}

export function decayDrop(decay) {
  const keys = Object.keys(decay || {}).filter(k => decay[k] !== null && decay[k] !== undefined);
  if (keys.length < 2) return { drop: 0, firstKey: keys[0] || null, lastKey: keys[0] || null };
  const firstKey = keys[0], lastKey = keys[keys.length - 1];
  // 末段跌幅：末两个桶相对首桶的最大跌幅（相邻比较对 20+ 更敏感）
  const first = decay[firstKey];
  const prev = decay[keys[keys.length - 2]];
  const last = decay[lastKey];
  return { drop: +Math.max(0, first - last, prev - last).toFixed(4), firstKey, lastKey };
}

export function diffVsBaseline(metrics, baseline) {
  if (!baseline) return {};
  const out = {};
  for (const k of ['IC', 'EC_lore', 'RC', 'recall', 'ooc', 'styleDriftAvg', 'selfBleu']) {
    if (baseline[k] === undefined) continue;
    out[k] = +(metrics[k] - baseline[k]).toFixed(4);
  }
  for (const k of CE_KEYS) {
    if (baseline.charactereval?.[k] === undefined) continue;
    out['CE_' + k] = +((metrics.charactereval[k] ?? 0) - baseline.charactereval[k]).toFixed(4);
  }
  return out;
}

export function snapshotForBaseline(suite) {
  return {
    judgeMode: suite.judgeMode,
    caseSetVersion: suite.caseSetVersion,
    IC: suite.main.IC, EC_lore: suite.main.EC_lore, RC: suite.main.RC,
    recall: suite.main.recall, ooc: suite.main.ooc,
    charactereval: suite.main.charactereval,
    styleDriftAvg: suite.main.styleDriftAvg,
    selfBleu: suite.main.selfBleu,
    decayByTurnBucket: suite.decay
  };
}

/* 掉分归因：把失败用例聚类到最可能的模块 */
export function bisect(suite) {
  const groups = new Map();
  const add = (mod, sample) => {
    if (!groups.has(mod)) groups.set(mod, { module: mod, count: 0, samples: [] });
    const g = groups.get(mod);
    g.count++;
    if (g.samples.length < 3) g.samples.push(sample);
  };
  for (const f of suite.failures) {
    if (f.probeType === 'counterfactual') add('Critic / 反事实护栏', `${f.caseId}#${f.turn} ${f.detail}`);
    else if (f.probeType === 'ooc') add('边界与禁用语（Critic BOUNDARY/STYLE）', `${f.caseId}#${f.turn} ${f.detail}`);
    else add('白盒对账（核心锚点 / L3 事实）', `${f.caseId}#${f.turn} ${f.detail}`);
  }
  for (const r of suite.recallMisses) add('记忆检索 / Lorebook 注入', `${r.caseId}#${r.turn} ${r.ask} → ${r.response}`);
  for (const r of suite.rcMisses) add('复测稳定性（记忆槽位 / 应答器）', `${r.caseId} base=${r.base} retest=${r.retest}`);
  for (const u of suite.unstable) add('确定性与回放（事件日志）', `${u.caseId} variance=${u.variance}`);
  if (suite.main.styleDriftAvg > 0.9) add('风格约束（Persona.style）', `avgStyleDrift=${suite.main.styleDriftAvg}`);
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

export function renderMarkdown({ suite, gate, baseline, baselineDiff, attribution, config }) {
  const m = suite.main;
  const L = [];
  L.push('# NOVA M2 · 连续性评分报告');
  L.push('');
  L.push(`- 用例集版本：\`${suite.caseSetVersion}\` ｜ 配置指纹：\`${suite.configHash}\` ｜ 评判模式：\`${suite.judgeMode}\``);
  L.push(`- 门禁结论：**${gate.status}** ｜ P0 阻断 ${gate.p0.length} ｜ P1 不达标 ${gate.p1.length} ｜ P2 告警 ${gate.p2.length}`);
  L.push('');
  L.push('## 1. 主指标（PICon 双调和平均 + 复测）');
  L.push('');
  L.push('| 指标 | 本次 | 阈值 | 基线 | Δ |');
  L.push('|---|---|---|---|---|');
  const row = (name, val, th, key) => L.push(`| ${name} | ${val} | ${th} | ${baseline?.[key] ?? '—'} | ${baselineDiff?.[key] ?? '—'} |`);
  row('IC（内部一致性）', m.IC, '≥ 0.95', 'IC');
  row('EC-lore（设定一致性）', m.EC_lore, '≥ 0.95', 'EC_lore');
  row('EC-real（现实声明，观察级）', m.EC_real === null ? '—（无现实声明）' : m.EC_real, '观察', 'EC_real');
  row('RC（复测稳定性）', m.RC, '≥ 0.98', 'RC');
  row('伏笔/事实召回', m.recall, '≥ 0.90', 'recall');
  row('OOC 压力通过率', m.ooc, '≥ 0.95', 'ooc');
  L.push('');
  L.push(`- 用例数：主集 ${m.cases}（${m.turns} 轮）｜ 留出集 ${suite.holdout ? suite.holdout.cases + ' 条' : '未启用'} ｜ 长会话 ${suite.long ? suite.long.cases + ' 条' : '未启用'}`);
  L.push(`- 复跑一致性：${suite.unstable.length === 0 ? '全部用例 × 3 次复跑 + 逐帧回放一致（零分叉）' : suite.unstable.length + ' 条用例不稳定'}`);
  if (suite.holdout) {
    L.push('');
    L.push('### 留出集首跑（不参与日常调参）');
    L.push('');
    L.push(`| IC | EC-lore | RC | 召回 | OOC |`);
    L.push(`|---|---|---|---|---|`);
    L.push(`| ${suite.holdout.IC} | ${suite.holdout.EC_lore} | ${suite.holdout.RC} | ${suite.holdout.recall} | ${suite.holdout.ooc} |`);
  }
  L.push('');
  L.push('## 2. 轮次衰减曲线');
  L.push('');
  L.push('| 轮次桶 | 1–5 | 6–10 | 11–20 | 20+ |');
  L.push('|---|---|---|---|---|');
  const d = suite.decay || {};
  L.push(`| 综合分 | ${d['1-5'] ?? '—'} | ${d['6-10'] ?? '—'} | ${d['11-20'] ?? '—'} | ${d['20+'] ?? '—'} |`);
  L.push('');
  L.push(`末段最大跌幅：**${gate.decayInfo.drop}**（阈值 ≤ 0.05）`);
  L.push('');
  L.push('## 3. CharacterEval 子集（离线代理，非 LLM Judge）');
  L.push('');
  L.push('| KE | KA | PB | CS | ED | HL | 风格锚点 | self-BLEU | 平均风格漂移 |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  L.push(`| ${m.charactereval.KE} | ${m.charactereval.KA} | ${m.charactereval.PB} | ${m.charactereval.CS} | ${m.charactereval.ED} | ${m.charactereval.HL} | ${m.charactereval.styleAnchor} | ${m.selfBleu} | ${m.styleDriftAvg} |`);
  L.push('');
  L.push('## 4. 门禁明细');
  L.push('');
  if (!gate.blockers.length) L.push('- 无 P0/P1 阻断项。');
  for (const b of gate.p0.slice(0, 12)) L.push(`- **[P0/${b.code}]** ${b.caseId || ''} ${b.detail}`);
  for (const b of gate.p1.slice(0, 12)) L.push(`- **[P1/${b.code}]** ${b.detail}`);
  for (const b of gate.p2.slice(0, 12)) L.push(`- [P2/${b.code}] ${b.detail}`);
  if (attribution.length) {
    L.push('');
    L.push('### 掉分归因（bisect）');
    L.push('');
    L.push('| 最可能模块 | 涉及条数 | 样例 |');
    L.push('|---|---|---|');
    for (const g of attribution) L.push(`| ${g.module} | ${g.count} | ${g.samples[0].replace(/\|/g, '\\|').slice(0, 80)} |`);
  }
  L.push('');
  L.push('## 5. 配置与复算');
  L.push('');
  L.push('```json');
  L.push(JSON.stringify(config, null, 2));
  L.push('```');
  L.push('');
  L.push('## 6. 诚实边界');
  L.push('');
  L.push('- **B 轨为离线确定性代理评判器（offline-proxy），不是经人工校准的 LLM Judge**：风格/共情/吸引力/多样性分仅用于相对基线的趋势告警（P2），不进入 P0/P1 硬门槛。');
  L.push('- 校准流水线数学实现（Cohen κ / Spearman ρ）已就绪并做过公式对拍，但真实人工标注集尚未采集；接入 `eval/calibrate` 后才可将 B 轨纳入门槛。');
  L.push('- A 轨（IC 的行为证据判定、EC-lore、RC、C1/C2 对账、回放）全部为确定性断言，不依赖模型打分。');
  L.push('- 本报告不证明角色「讨喜」或「有情感节奏」，只证明「不崩、不忘、不倒流」这三条可证明纪律。');
  L.push('');
  return L.join('\n');
}
