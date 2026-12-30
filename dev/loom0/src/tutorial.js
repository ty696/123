/* LOOM-0 M3 · 教学系统
 * 从关卡的真实门集 / 预算 / 目标自动派生教学步骤与三级提示，不硬编码关卡内容。
 * 教学只给方向与首步，不直接泄露完整参考解。
 */

export const MECHANICS = {
  H: {
    name: '分束 H',
    oneLine: '把 |0⟩ 摊成 |+⟩，制造叠加',
    body: 'H 是唯一能把计算基拉出叠加的门。没有 H，后续的相位与纠缠都无从谈起。',
    gesture: '先点选比特，再按 H'
  },
  S: {
    name: '相位 S',
    oneLine: '给 |+⟩ 拧 90° 相位，变成 |+i⟩',
    body: 'S 不改变测到 0/1 的概率，只改变相位。它常和 H 配对，用来「转一下再合」。',
    gesture: '先点选比特，再按 S'
  },
  SDG: {
    name: '相位 SDG',
    oneLine: 'S 的逆操作，回拧 90°',
    body: 'SDG 把相位拧回去。和 S 相邻放置会互相抵消，是检查手顺的好工具。',
    gesture: '先点选比特，再按 SDG'
  },
  CNOT: {
    name: '受控非 CNOT',
    oneLine: '控制比特为 1 时翻转目标比特',
    body: '先点控制比特，再点目标比特。它把两个比特绑成纠缠，是稳定子台架里唯一的多比特门。',
    gesture: '依次点选「控制 → 目标」'
  },
  M: {
    name: '测量 M',
    oneLine: '测量一个 Pauli 可观测量',
    body: '测量会按概率坍缩态。关卡目标里出现测量分支时，先确认测量前的态。',
    gesture: '点选测量对象后按 M'
  }
};

const GATE_ORDER = ['H', 'S', 'SDG', 'CNOT', 'M'];

export function gateLabel(instr) {
  if (!instr) return '';
  if (instr.g === 'CNOT') return `CNOT(${instr.c}→${instr.t})`;
  return `${instr.g}(q${instr.q})`;
}

/* 各机制首次出现的关卡 id */
export function firstAppearances(campaign) {
  const map = {};
  for (const lv of campaign) {
    for (const g of lv.gateSet) if (!map[g]) map[g] = lv.id;
  }
  return map;
}

/* 单关教学目标与三级提示 */
export function tutorialForLevel(level, introduces = []) {
  const ref = level.proof.reference.instrs;
  const first = ref[0];
  const budget = level.budget;
  const newGates = introduces.filter(g => MECHANICS[g]);
  const gateList = (newGates.length ? newGates : GATE_ORDER.filter(g => level.gateSet.includes(g)).slice(0, 1));
  const introText = gateList.map(g => `${MECHANICS[g].name}：${MECHANICS[g].oneLine}`).join('；');

  const steps = [
    {
      title: '读目标',
      body: `本关 ${level.n} 个比特，目标稳定子生成元：${level.targetKey.replace(/;/g, ' / ')}。` +
        `预算：门数 ≤ ${budget.maxGates}、相干 ≤ ${budget.coherence}、周期 ≤ ${budget.maxDepth}。`,
      check: 'read-goal'
    },
    {
      title: newGates.length ? '认识新门' : '复习手里的门',
      body: `${introText || MECHANICS[level.gateSet[0]].oneLine}。` +
        gateList.map(g => MECHANICS[g].body).join(' '),
      check: 'mechanic'
    },
    {
      title: '迈出第一步',
      body: `先别急着配平。把第一道门落下去：${first.g} 作用于 ${first.g === 'CNOT' ? `q${first.c}→q${first.t}` : `q${first.q}`}，` +
        `然后观察右侧的布洛赫向量和纠缠线怎么变。`,
      check: 'first-move'
    }
  ];

  const hints = [
    `先看目标态离 |0…0⟩ 有多远：本关最短解需要 ${level.proof.exactOptimal.optimalGates} 道门，不要超过 ${budget.maxGates} 道。`,
    `第一步的门类型是 ${first.g}${first.g === 'CNOT' ? '（控制/目标见下一步）' : ''}。`,
    `直接试：${gateLabel(first)}。之后对照参考解继续推。`
  ];

  // 中文阅读按 ~8 字/秒估算，加每步操作停顿；只做上手节奏预算，不做难度代理
  const chars = steps.reduce((a, s) => a + s.body.length, 0);
  const estimatedSeconds = 8 + steps.length * 6 + chars * 0.12 + (level.tier <= 2 ? 8 : 0);
  return {
    levelId: level.id, name: level.name, tier: level.tier, introduces: newGates,
    goal: { n: level.n, targetKey: level.targetKey, budget },
    steps, hints,
    estimatedSeconds: Math.round(estimatedSeconds)
  };
}

export function buildTutorials(campaign) {
  const firsts = firstAppearances(campaign);
  const byLevel = {};
  for (const [g, id] of Object.entries(firsts)) (byLevel[id] = byLevel[id] || []).push(g);
  return campaign.map(lv => tutorialForLevel(lv, byLevel[lv.id] || []));
}

/* 教学验收：机制覆盖、每关步骤与提示齐全、首步提示与原参考解一致、新手前三关总时长 */
export function verifyTutorials(campaign, tutorials) {
  const errors = [];
  const tMap = new Map(tutorials.map(t => [t.levelId, t]));
  const firsts = firstAppearances(campaign);
  for (const [g, id] of Object.entries(firsts)) {
    if (!MECHANICS[g]) { errors.push(`机制 ${g} 缺少教学文案`); continue; }
    const t = tMap.get(id);
    if (!t) { errors.push(`机制 ${g} 首次出现关卡 ${id} 无教程`); continue; }
    if (!t.introduces.includes(g)) errors.push(`关卡 ${id} 未在教程中声明引入 ${g}`);
    if (!t.steps.some(s => s.body.includes(g))) errors.push(`关卡 ${id} 教程步骤未讲解 ${g}`);
  }
  for (const lv of campaign) {
    const t = tMap.get(lv.id);
    if (!t) { errors.push(`关卡 ${lv.id} 缺少教程`); continue; }
    if (t.steps.length < 3) errors.push(`关卡 ${lv.id} 教学步骤不足`);
    if (t.hints.length !== 3) errors.push(`关卡 ${lv.id} 提示梯度不足 3 级`);
    const first = lv.proof.reference.instrs[0];
    if (!t.hints[2].includes(gateLabel(first))) errors.push(`关卡 ${lv.id} 首步提示与参考解不一致`);
  }
  const onboardingSeconds = tutorials.filter(t => t.tier <= 1).slice(0, 3)
    .reduce((a, t) => a + t.estimatedSeconds, 0);
  const onboarding = { firstThreeSeconds: onboardingSeconds, within5Min: onboardingSeconds <= 300 };
  if (!onboarding.within5Min) errors.push(`前三关教学预估 ${onboardingSeconds}s 超过 5 分钟`);
  return { ok: errors.length === 0, errors, onboarding, coveredMechanics: Object.keys(firsts) };
}
