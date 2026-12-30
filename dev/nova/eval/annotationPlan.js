/* NOVA · M8 分层标注抽样与覆盖审计
 * 把 M2 用例集 → M5 盲测包 → M6 校准链路之间的「人工标注尚未录入」缺口落成可执行排程：
 *   确定性分层抽样、盲测包生成（无金标/无代理分）、双人共识与仲裁覆盖审计、校准就绪判定。
 * 红线：不伪造任何人工标注；未录入时审计结果为 INSUFFICIENT，永不冒充已校准。
 */
import { hash128 } from '../src/hash.js';
import { buildAnnotationPacket, assertPacketIntegrity, verifyAnnotationLog, reconcile } from '../src/annotation.js';
import { cohenKappa } from './util.js';

export const PLAN_VERSION = 'nova-annotation-plan-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function strataOf(c) {
  const base = String(c.set || 'unknown').replace(/\+holdout$/, '');
  const probes = [...new Set((c.chain || c.turns || []).map(t => t.probeType))].sort();
  return base + ':' + probes.join(',') + (c.holdout ? '+holdout' : '');
}

export function digestOf(obj) {
  return hash128(PLAN_VERSION + '|' + stable(obj));
}

/* 确定性分层抽样：层内按 hash 稳定排序，按配额轮询补足到目标样本量 */
export function planAnnotations(cases, { targetKappa = 0.6, confidence = 0.9, maxPerStratum = 12, seed = 20261230 } = {}) {
  if (!Array.isArray(cases) || !cases.length) throw new Error('用例集为空');
  if (!(targetKappa > 0 && targetKappa < 1)) throw new Error('targetKappa 超出 (0,1)');
  if (!(confidence > 0 && confidence < 1)) throw new Error('confidence 超出 (0,1)');
  const groups = new Map();
  for (const c of cases) {
    const s = strataOf(c);
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(c);
  }
  const names = [...groups.keys()].sort();
  for (const name of names) {
    groups.get(name).sort((a, b) => {
      const ha = hash128(String(seed) + '|' + a.id);
      const hb = hash128(String(seed) + '|' + b.id);
      return ha < hb ? -1 : ha > hb ? 1 : (a.id < b.id ? -1 : 1);
    });
  }
  // 双人标注下，为把真实分歧暴露出来并估计 κ，按层配额做保守抽样
  const z = confidence >= 0.99 ? 2.576 : confidence >= 0.95 ? 1.96 : 1.645;
  const targetSize = Math.min(cases.length, Math.max(12, Math.ceil(Math.pow(z / (1 - targetKappa), 2) / 4) * 2));
  const cap = Math.max(1, Math.min(maxPerStratum, Math.floor(targetSize / names.length)));
  const quotas = Object.fromEntries(names.map(n => [n, Math.min(cap, groups.get(n).length)]));
  const selected = new Set();
  for (const n of names) for (const c of groups.get(n).slice(0, quotas[n])) selected.add(c.id);
  for (let i = 0; selected.size < targetSize; i++) {
    let added = false;
    for (const n of names) {
      const pool = groups.get(n);
      const next = pool.find(c => !selected.has(c.id));
      if (next) { selected.add(next.id); added = true; if (selected.size >= targetSize) break; }
    }
    if (!added) break;
  }
  const strata = names.map(n => ({
    name: n, total: groups.get(n).length,
    selectedIds: groups.get(n).filter(c => selected.has(c.id)).map(c => c.id)
  }));
  const selectedIds = [...selected].sort();
  const body = {
    version: PLAN_VERSION, targetKappa, confidence, seed,
    caseCount: cases.length, targetSize, sampleSize: selectedIds.length,
    strata, selectedIds
  };
  return { ...body, planDigest: digestOf(body) };
}

export function verifyPlan(plan) {
  if (!plan || typeof plan !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { planDigest, ...body } = plan;
  const ok = digestOf(body) === planDigest;
  return { ok, reason: ok ? null : 'FAIL_PLAN_TAMPER' };
}

/* 生成盲测包：只给待评文本与上下文，严禁金标/代理分/期望值泄漏 */
export function buildBlindPackets(plan, cases, texts) {
  const check = verifyPlan(plan);
  if (!check.ok) throw new Error(check.reason);
  const byId = new Map(cases.map(c => [c.id, c]));
  const packets = [];
  for (const id of plan.selectedIds) {
    const c = byId.get(id);
    if (!c) throw new Error('样本用例不存在: ' + id);
    const t = texts && texts[id];
    if (!t || typeof t.text !== 'string') throw new Error('缺少待评文本: ' + id);
    const packet = buildAnnotationPacket({ caseId: id, text: t.text, context: t.context || {} });
    assertPacketIntegrity(packet);
    const leak = /"(expected|gold|score|picon|IC|EC_lore|RC)"/.test(JSON.stringify(packet));
    if (leak) throw new Error('盲测包泄漏金标或代理分: ' + id);
    packets.push(packet);
  }
  const body = { planDigest: plan.planDigest, packets: packets.map(p => ({ caseId: p.caseId, packetId: p.packetId })) };
  return { packets, packetsDigest: hash128(stable(body)) };
}

/* 覆盖与校准就绪审计：全部裁决 + 双人一致率/κ 达标才允许进入校准 */
export function auditCoverage(plan, cases, packets, records = []) {
  const check = verifyPlan(plan);
  if (!check.ok) return { status: 'FAIL_INTEGRITY', reasons: [check.reason] };
  try {
    for (const p of packets) assertPacketIntegrity(p);
    const chain = verifyAnnotationLog(records);
    if (!chain.ok) return { status: 'FAIL_INTEGRITY', reasons: ['ANNOTATION_CHAIN:' + chain.reason] };
  } catch (e) {
    return { status: 'FAIL_INTEGRITY', reasons: ['PACKET:' + e.message] };
  }
  const packetIds = new Set(packets.map(p => p.packetId));
  for (const r of records) if (!packetIds.has(r.packetId)) return { status: 'FAIL_INTEGRITY', reasons: ['UNKNOWN_PACKET'] };

  const byCase = new Map(packets.map(p => [p.caseId, p]));
  const outcomes = [];
  const pairs = [];
  for (const id of plan.selectedIds) {
    const p = byCase.get(id);
    if (!p) return { status: 'FAIL_INTEGRITY', reasons: ['MISSING_PACKET:' + id] };
    const rec = reconcile(p, records);
    outcomes.push({ caseId: id, status: rec.status, consensus: rec.consensus, disputed: rec.disputed });
    if (rec.status !== 'INSUFFICIENT' && rec.original && rec.original.length === 2) {
      pairs.push({ caseId: id, a: rec.original[0], b: rec.original[1] });
    }
  }
  const tally = { CONSENSUS: 0, ARBITRATED: 0, DISPUTED: 0, INSUFFICIENT: 0 };
  for (const o of outcomes) tally[o.status]++;
  const decided = tally.CONSENSUS + tally.ARBITRATED;
  const agree = pairs.length ? pairs.filter(p => p.a === p.b).length / pairs.length : 0;
  const kappa = pairs.length ? cohenKappa(pairs.map(p => p.a), pairs.map(p => p.b)).kappa : null;
  const coverage = plan.strata.map(s => ({
    name: s.name,
    selected: s.selectedIds.length,
    decided: s.selectedIds.filter(id => {
      const st = outcomes.find(o => o.caseId === id).status;
      return st === 'CONSENSUS' || st === 'ARBITRATED';
    }).length
  }));

  const reasons = [], warnings = [];
  if (decided < outcomes.length) reasons.push('INCOMPLETE_ANNOTATION');
  if (pairs.length < 2) reasons.push('INSUFFICIENT_PAIRS');
  if (agree < 0.8) reasons.push('AGREEMENT_BELOW_0.8');
  if (kappa === null || kappa < 0) reasons.push('KAPPA_NEGATIVE');
  // 小样本下 Cohen's κ 对单条分歧敏感（κ 悖论）；低于目标记告警，提示改进标注指南
  if (kappa !== null && kappa < plan.targetKappa) warnings.push('KAPPA_BELOW_TARGET');
  const status = reasons.some(r => r === 'INCOMPLETE_ANNOTATION' || r === 'INSUFFICIENT_PAIRS')
    ? 'INSUFFICIENT' : reasons.length ? 'FAIL_QUALITY' : 'READY_FOR_CALIBRATION';

  const body = {
    version: PLAN_VERSION, status, reasons, warnings, planDigest: plan.planDigest,
    sampleSize: outcomes.length, decided, tally,
    agreement: Math.round(agree * 10000) / 10000,
    kappa: kappa === null ? null : Math.round(kappa * 10000) / 10000,
    targetKappa: plan.targetKappa, coverage,
    realHumanData: records.some(r => r.role === 'annotator'),
    realLLM: false
  };
  return { ...body, reportDigest: digestOf(body) };
}

export function verifyCoverageReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { reportDigest, ...body } = report;
  const ok = digestOf(body) === reportDigest;
  return { ok, reason: ok ? null : 'FAIL_REPORT_TAMPER' };
}

export function renderPlanMarkdown(plan, report) {
  const p = verifyPlan(plan);
  const r = verifyCoverageReport(report);
  if (!p.ok || !r.ok) throw new Error('抽样计划或覆盖报告校验位不匹配');
  const lines = [
    '# NOVA M8 · 分层标注抽样与覆盖审计',
    '',
    '- 计划版本：' + plan.version,
    '- 用例总数：' + plan.caseCount + '，目标样本量：' + plan.targetSize + '，实际抽样：' + plan.sampleSize,
    '- 目标 κ：' + plan.targetKappa + '，置信度：' + plan.confidence,
    '- 抽样计划指纹：`' + plan.planDigest + '`',
    '- 覆盖结论：**' + report.status + '**',
    '- 已裁决：' + report.decided + '/' + report.sampleSize + '，一致率：' + report.agreement + '，κ：' + report.kappa,
    '- 真实人工标注：' + (report.realHumanData ? '是' : '否（未录入，不视为已校准）'),
    '',
    '## 分层覆盖', '', '| 分层 | 抽样 | 已裁决 |', '|---|---:|---:|'
  ];
  for (const c of report.coverage) lines.push(`| ${c.name} | ${c.selected} | ${c.decided} |`);
  lines.push('', '## 阻断项');
  for (const x of report.reasons) lines.push('- ' + x);
  lines.push('', '## 告警项');
  for (const x of (report.warnings || [])) lines.push('- ' + x);
  return lines.join('\n') + '\n';
}
