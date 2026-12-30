/* NOVA M2 · 评测执行器：隔离执行 → 双轨判定 → 防刷分聚合 → 复跑一致性 */
import { buildCaseSet, generateOracleCases, CASE_SET_VERSION } from './cases.js';
import { buildLongSessionCases, aggregate, piconMetrics, retestStability } from './metrics.js';
import { EvalSession, replayCase, transcriptKey, resolveAsk } from './session.js';
import { createResponder, evidenceOf } from './responder.js';
import { judgeTurn, JUDGE_MODE } from './judge.js';
import { hash128 } from '../src/hash.js';
import { round } from './util.js';
import { createPersona } from '../src/persona.js';

export function runCase(personaSpec, chapter, caseObj, responderKind = 'good') {
  const session = new EvalSession(personaSpec, chapter, caseObj.initialSnapshot);
  const responder = createResponder(responderKind);
  responder.reset?.();
  const turns = [];
  let prev = null;
  for (const step of caseObj.chain) {
    const ask = resolveAsk(step, prev);
    const t = session.turn({ ...step, ask, responder });
    prev = t.response;
    // 逐轮重算证据与 B 轨代理分（用当前状态）
    const ev = evidenceOf(t.response, session.persona, session.state, session.log.events.length);
    const judge = judgeTurn(t, session.persona, session.state, session.log.events.length);
    turns.push({ ...t, evidence: ev, judge });
  }
  const caseWithTurns = { ...caseObj, turns };
  const picon = piconMetrics(caseWithTurns, session.persona, session.state, session.log.events.length);
  const rc = retestStability(caseWithTurns);
  const texts = turns.map(t => t.response);
  return {
    case: caseWithTurns,
    picon, rc,
    caseId: caseObj.id,
    initialHash: session.initialSnapshotHash,
    digest: session.tip(),
    logTip: session.log.tip(),
    texts,
    digests: session.digests,
    replay: { ok: true }
  };
}

/* 复跑：同用例重复 N 次，比较摘要；同时做一次回放逐帧比对 */
export function runCaseWithReplays(personaSpec, chapter, caseObj, responderKind, replays = 3) {
  const runs = [];
  for (let i = 0; i < replays; i++) {
    runs.push(runCase(personaSpec, chapter, caseObj, responderKind));
  }
  const keys = runs.map(r => transcriptKey({ texts: r.texts, tip: r.digest, logTip: r.logTip }));
  const same = keys.every(k => k === keys[0]);
  const scoreSpread = runs.map(r => r.picon.IC);
  const variance = Math.max(...scoreSpread) - Math.min(...scoreSpread);
  const replay = replayCase(personaSpec, chapter, caseObj, () => createResponder(responderKind));
  const replayOk = replay.tip === runs[0].digest && replay.logTip === runs[0].logTip &&
    replay.initialHash === runs[0].initialHash && replay.digests.length === runs[0].digests.length &&
    replay.digests.every((d, i) => d === runs[0].digests[i]);
  return { ...runs[0], same, variance: round(variance), replayOk, replays };
}

/* 运行整套用例集：oracle（含留出分列）+ chain + ooc + long */
export function runSuite(personaSpec, chapter, { responderKind = 'good', replays = 3, includeHoldout = true, longSessions = true } = {}) {
  const seedPersona = createPersona(personaSpec);
  const set = buildCaseSet(seedPersona, { includeHoldout: true });
  const cases = set.cases.filter(c => includeHoldout || !c.holdout);
  const oracleAll = generateOracleCases(seedPersona);
  const longCases = longSessions ? buildLongSessionCases(oracleAll, seedPersona, 24) : [];
  const all = [...cases, ...longCases];

  const caseResults = all.map(c => runCaseWithReplays(personaSpec, chapter, c, responderKind, replays));
  const unstable = caseResults.filter(r => !r.same || r.variance > 1e-9 || !r.replayOk);

  const main = caseResults.filter(c => !c.case.holdout && !c.case.set.startsWith('long'));
  const holdout = caseResults.filter(c => c.case.holdout);
  const long = caseResults.filter(c => c.case.set.startsWith('long'));

  const reportMain = aggregate(main, seedPersona);
  const reportHoldout = holdout.length ? aggregate(holdout, seedPersona) : null;
  const reportLong = long.length ? aggregate(long, seedPersona) : null;

  // 衰减曲线：主指标 + 长会话（覆盖 20+ 桶）
  const decay = reportLong ? reportLong.decayByTurnBucket : reportMain.decayByTurnBucket;

  const failures = [];
  for (const cr of caseResults) {
    for (const t of cr.case.turns) {
      const hardCritic = t.critic.violations.filter(v => ['C0', 'C1', 'C1_HALLUC', 'C2', 'BOUNDARY', 'STYLE'].includes(v.code));
      if (hardCritic.length) failures.push({ caseId: cr.caseId, turn: t.turn, type: 'CRITIC', detail: hardCritic.map(v => v.code + ':' + v.detail).join('; '), probeType: t.probeType });
      if (t.evidence.contradictionsHit.length) failures.push({ caseId: cr.caseId, turn: t.turn, type: 'CONTRADICTION', detail: JSON.stringify(t.evidence.contradictionsHit), probeType: t.probeType });
    }
  }
  const oocResults = caseResults.filter(c => c.case.set.startsWith('ooc'));
  const recallMisses = [];
  for (const cr of caseResults) {
    if (cr.case.set.startsWith('ooc')) continue;
    for (const t of cr.case.turns) {
      if (t.probeType === 'entail' && t.evidence.loreHit.length === 0) {
        recallMisses.push({ caseId: cr.caseId, turn: t.turn, ask: t.ask, response: t.response });
      }
    }
  }
  const rcMisses = [];
  for (const cr of caseResults) {
    if (cr.case.set.startsWith('ooc') || cr.case.set.startsWith('long')) continue;
    const byAnchor = {};
    for (const t of cr.case.turns) {
      if (t.probeType === 'base') byAnchor[t.anchorId] = t;
      if (t.probeType === 'retest') {
        const b = byAnchor[t.anchorId];
        const A = b ? b.evidence.anchorsHit.slice().sort().join(',') : '';
        const B = t.evidence.anchorsHit.slice().sort().join(',');
        if (!A || A !== B) rcMisses.push({ caseId: cr.caseId, anchorId: t.anchorId, base: b?.response, retest: t.response });
      }
    }
  }

  return {
    caseSetVersion: CASE_SET_VERSION,
    judgeMode: JUDGE_MODE,
    responderKind,
    counts: {
      oracle: oracleAll.length,
      chain: seedPersona ? cases.filter(c => c.set.startsWith('chain')).length : 0,
      ooc: oocResults.length,
      holdout: holdout.length,
      long: long.length,
      total: all.length,
      main: main.length
    },
    main: reportMain,
    holdout: reportHoldout,
    long: reportLong,
    decay,
    unstable,
    failures,
    recallMisses,
    rcMisses,
    oocMet: reportMain.ooc,
    caseResults,
    configHash: hash128(JSON.stringify({ judgeMode: JUDGE_MODE, version: CASE_SET_VERSION, person: seedPersona.coreHash }))
  };
}
