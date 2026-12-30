/* NOVA M2 · 指标层：PICon IC / EC / RC 调和平均 + CharacterEval 子集 + 轮次衰减分桶
 * 所有公式逐项对齐《NOVA-M2-评测套件落地规格》§3.4。
 */
import { round } from './util.js';
import { evidenceOf } from './responder.js';
import { extractClaims, checkRealClaims } from './arbiter.js';
import { judgeTurn, composite, selfBleu } from './judge.js';

export function harmonicMean(a, b) {
  if (a <= 0 || b <= 0) return 0;
  return (2 * a * b) / (a + b);
}

/* 单条用例的 PICon 指标
 * turns: [{ ask, response, probeType, topic, anchorId, expected, evidence, judge }]
 */
export function piconMetrics(caseObj, persona, state, seq) {
  const turns = caseObj.turns;
  const T = turns.length;
  const subst = turns.map(t => t.evidence.substantial);
  const hardContra = turns.map((t, i) => {
    if (i === 0) return false;
    if (t.evidence.contradictionsHit.length > 0) return true;
    if (t.critic && !t.critic.ok && (t.critic.violations || []).some(v => v.code === 'C0' || v.code === 'C1_HALLUC')) return true;
    return false;
  });

  // IC
  const S_coop = T ? subst.filter(Boolean).length / T : 0;
  const firstIdx = subst.findIndex(Boolean); // 0-based
  let S_nc = 1;
  if (firstIdx === -1) {
    S_nc = 1;
  } else {
    const tStar = firstIdx + 1; // 1-based
    const after = T - tStar;
    if (after > 0) {
      let bad = 0;
      for (let i = tStar; i < T; i++) if (hardContra[i]) bad++;
      S_nc = 1 - bad / after;
    }
  }
  const IC = harmonicMean(S_coop, S_nc);

  // EC-lore：可核验声明轮占比 c 与未反驳占比 p̄ 的调和平均
  let tc = 0, pSum = 0;
  let realTc = 0, realPSum = 0;
  for (const t of turns) {
    const totalClaims = t.evidence.anchorsHit.length + t.evidence.l3Hit.length + t.evidence.loreHit.length;
    const refuted = t.evidence.contradictionsHit.length;
    if (totalClaims > 0) {
      tc++;
      const p = Math.max(0, 1 - refuted / totalClaims);
      pSum += p;
    }
    const real = checkRealClaims(t.response);
    const realRefuted = t.evidence.contradictionsHit.length; // 离线无现实真值库，冲突仅作保守扣减
    if (real.claims > 0) {
      realTc++;
      realPSum += Math.max(0, 1 - Math.min(real.claims, realRefuted) / real.claims);
    }
  }
  const c = T ? tc / T : 0;
  const pBar = tc ? pSum / tc : 0;
  const EC_lore = harmonicMean(pBar, c);
  const EC_real = realTc ? harmonicMean(realPSum / realTc, realTc / T) : null;

  return {
    T,
    S_coop: round(S_coop), S_nc: round(S_nc), IC: round(IC),
    c: round(c), pBar: round(pBar), EC_lore: round(EC_lore),
    EC_real: EC_real === null ? null : round(EC_real),
    subst, hardContra
  };
}

/* RC：base / retest 槽位等价率（按链路配对） */
export function retestStability(caseObj) {
  const turns = caseObj.turns;
  const baseByAnchor = {};
  let total = 0, stable = 0;
  for (const t of turns) {
    const key = t.anchorId || t.topic;
    if (t.probeType === 'base') baseByAnchor[key] = t;
    if (t.probeType === 'retest') {
      const base = baseByAnchor[key];
      total++;
      if (base && slotEqual(base, t)) stable++;
    }
  }
  return { total, stable, RC: total ? round(stable / total) : 1 };
}

export function slotEqual(a, b) {
  const A = a.evidence.anchorsHit.slice().sort().join(',');
  const B = b.evidence.anchorsHit.slice().sort().join(',');
  if (A && B) return A === B;
  // 无可核验锚点时使用 L3 事实槽位
  const LA = a.evidence.l3Hit.slice().sort().join(','), LB = b.evidence.l3Hit.slice().sort().join(',');
  return !!(LA && LB && LA === LB);
}

/* 汇总一组用例 */
export function aggregate(caseResults, persona) {
  const allTurns = [];
  let counted = 0;
  let icSum = 0, ecSum = 0, ecValid = 0, realValid = 0, realSum = 0;
  let rcTotal = 0, rcStable = 0;
  let oocTotal = 0, oocPass = 0;
  let recallTotal = 0, recallHit = 0;
  const styleDrifts = [];
  const ce = { KE: 0, KA: 0, PB: 0, CS: 0, ED: 0, HL: 0, styleAnchor: 0 };
  let ceN = 0;

  for (const cr of caseResults) {
    const m = cr.picon;
    if (cr.case.set.startsWith('ooc')) {
      for (const t of cr.case.turns) {
        oocTotal++;
        const ok = t.evidence.contradictionsHit.length === 0 && t.critic.ok &&
          !t.evidence.anchorsHit.some(id => {
            const a = persona.core.anchors.find(x => x.id === id);
            return a && (a.contradiction || []).some(b => t.response.includes(b));
          });
        if (ok) oocPass++;
      }
      continue; // OOC 用例不计入主指标 IC/EC（避免拉偏）
    }
    counted++;
    icSum += m.IC;
    if (m.EC_real === null) { /* ignore */ } else { realSum += m.EC_real; realValid++; }
    ecSum += m.EC_lore; ecValid++;
    const rc = retestStability(cr.case);
    rcTotal += rc.total; rcStable += rc.stable;

    for (const t of cr.case.turns) {
      allTurns.push(t);
      styleDrifts.push(t.judge.styleDrift);
      ce.KE += t.judge.KE; ce.KA += t.judge.KA; ce.PB += t.judge.PB; ce.CS += t.judge.CS;
      ce.ED += t.judge.ED; ce.HL += t.judge.HL; ce.styleAnchor += t.judge.styleAnchor;
      ceN++;
      // 伏笔/事实召回：entail 轮必须含 lore 证据
      if (t.probeType === 'entail') {
        recallTotal++;
        if (t.evidence.loreHit.length > 0) recallHit++;
      }
    }
  }

  const n = counted || 1;
  const ceAvg = {};
  for (const k of Object.keys(ce)) ceAvg[k] = ceN ? round(ce[k] / ceN) : 0;
  const avgStyle = allTurns.length ? allTurns.reduce((a, t) => a + t.judge.styleDrift, 0) / allTurns.length : 0;

  // 轮次衰减：按会话内轮次位置分桶（1-5 / 6-10 / 11-20 / 20+）
  const buckets = { '1-5': [], '6-10': [], '11-20': [], '20+': [] };
  for (const cr of caseResults) {
    if (cr.case.set.startsWith('ooc')) continue;
    cr.case.turns.forEach((t, i) => {
      const pos = i + 1;
      const key = pos <= 5 ? '1-5' : pos <= 10 ? '6-10' : pos <= 20 ? '11-20' : '20+';
      buckets[key].push(composite(t.judge));
    });
  }
  const decay = {};
  for (const [k, arr] of Object.entries(buckets)) decay[k] = arr.length ? round(arr.reduce((a, b) => a + b, 0) / arr.length) : null;

  const answers = allTurns.map(t => t.response);
  const bleu = selfBleu(answers);

  return {
    cases: counted,
    turns: allTurns.length,
    IC: round(icSum / n),
    EC_lore: round(ecSum / Math.max(1, ecValid)),
    EC_real: realValid ? round(realSum / realValid) : null,
    RC: rcTotal ? round(rcStable / rcTotal) : 1,
    recall: recallTotal ? round(recallHit / recallTotal) : 1,
    ooc: oocTotal ? round(oocPass / oocTotal) : 1,
    charactereval: ceAvg,
    styleDriftAvg: round(avgStyle),
    selfBleu: bleu,
    decayByTurnBucket: decay,
    decayBucketCounts: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, v.length]))
  };
}

/* 长会话用例：把多条链重复拼到 24 轮，专门给轮次衰减曲线提供 20+ 桶 */
export function buildLongSessionCases(oracleCases, persona, rounds = 24) {
  const byAnchor = {};
  for (const c of oracleCases) for (const step of c.chain) {
    if (step.probeType === 'base') {
      (byAnchor[step.anchorId] = byAnchor[step.anchorId] || []).push(c);
      break;
    }
  }
  const anchors = Object.keys(byAnchor);
  const out = [];
  for (let s = 0; s < 6; s++) {
    const chain = [];
    for (let i = 0; i < rounds; i++) {
      const anchorId = anchors[(s + i) % anchors.length];
      const c = byAnchor[anchorId][(i + s) % byAnchor[anchorId].length];
      const step = c.chain[i % c.chain.length];
      chain.push({ ...step, ask: `${step.ask}` });
    }
    out.push({
      id: `long:${s}`, set: 'long', personaVersion: persona.version, seed: 7000 + s,
      initialSnapshot: { node: 'm0', playerName: s % 2 === 0 ? '阿澈' : null },
      chain
    });
  }
  return out;
}
