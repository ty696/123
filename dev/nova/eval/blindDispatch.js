/* NOVA M10 · 双人盲测分发、盲态回收与标注链组装
 * 把 M8 盲测包 -> 两位独立标注者的分发单 -> M9 导入链之间的「组织与回收」补齐：
 *   两人各自独立、顺序互不相关、清单不含金标/代理分/他人标注；标签必须由真实标注者提供，绝不伪造。
 * 红线：纯函数、确定性、零 io/fetch；无真实标签时返回 NO_LABELS，不生成伪标注或仲裁。
 */
import { hash128 } from '../src/hash.js';
import { assertPacketIntegrity, createAnnotationLog } from '../src/annotation.js';
import { verifyPlan } from './annotationPlan.js';

export const DISPATCH_VERSION = 'nova-blind-dispatch-1.0.0';
export const ANNOTATORS = Object.freeze(['annotator-a', 'annotator-b']);
const LEAK_RE = /"(expected|gold|score|picon|IC|EC_lore|RC|consensus|strata|penalty|arbitration)"/i;
const LEAK_VALUE_RE = /(?:^|[^\w])(expected|gold|score|picon|IC|EC_lore|RC|consensus|strata|penalty|arbitration)\s*["']?\s*[:=]/i;
const FOREIGN_RE = /annotator-(a|b)/;

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(DISPATCH_VERSION + '|' + stable(obj));
}

function hasLeak(obj) {
  const s = JSON.stringify(obj);
  if (LEAK_RE.test(s)) return true;
  if (typeof obj === 'string') return LEAK_VALUE_RE.test(obj);
  if (Array.isArray(obj)) return obj.some(hasLeak);
  if (obj && typeof obj === 'object') return Object.values(obj).some(hasLeak);
  return false;
}

/* 确定性分发：按 (标注者, 盲测包指纹) 稳定排序，两人顺序不同以抵消位置偏差 */
export function createDispatchPlan(plan, packets) {
  const p = verifyPlan(plan);
  if (!p.ok) throw new Error('抽样计划校验失败: ' + p.reason);
  if (!Array.isArray(packets) || !packets.length) throw new Error('盲测包为空');
  const allowed = new Set(plan.selectedIds);
  for (const packet of packets) {
    assertPacketIntegrity(packet);
    if (packet.blind !== true || packet.realLLM !== false) throw new Error('盲测包声明不合规');
    if (hasLeak(packet)) throw new Error('盲测包泄漏金标或代理分: ' + packet.caseId);
    if (!allowed.has(packet.caseId)) throw new Error('盲测包不属于抽样计划: ' + packet.caseId);
  }
  if (packets.length !== allowed.size || new Set(packets.map(x => x.caseId)).size !== allowed.size)
    throw new Error('盲测包与抽样计划样本集合不一致');
  const assignments = {};
  for (const who of ANNOTATORS) {
    assignments[who] = [...packets]
      .sort((a, b) => {
        const ha = hash128(who + '|' + a.packetId);
        const hb = hash128(who + '|' + b.packetId);
        return ha < hb ? -1 : ha > hb ? 1 : (a.packetId < b.packetId ? -1 : 1);
      })
      .map(x => x.packetId);
  }
  const body = {
    version: DISPATCH_VERSION, planDigest: plan.planDigest,
    packetCount: packets.length,
    packetIds: packets.map(x => x.packetId).sort(),
    assignments
  };
  return { ...body, dispatchDigest: digestOf(body) };
}

export function verifyDispatchPlan(dispatch) {
  if (!dispatch || typeof dispatch !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { dispatchDigest, ...body } = dispatch;
  return digestOf(body) === dispatchDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_DISPATCH_TAMPER' };
}

/* 生成单人分配单：只含待评文本与上下文，显式声明禁止查看他人标注与代理分 */
export function buildAssignmentSheet(dispatch, packets, annotator) {
  const d = verifyDispatchPlan(dispatch);
  if (!d.ok) throw new Error(d.reason);
  if (!ANNOTATORS.includes(annotator)) throw new Error('未知标注者');
  const byId = new Map(packets.map(p => [p.packetId, p]));
  const items = dispatch.assignments[annotator].map(pid => {
    const p = byId.get(pid);
    if (!p) throw new Error('分发单引用的盲测包不存在: ' + pid);
    assertPacketIntegrity(p);
    return { packetId: p.packetId, caseId: p.caseId, text: p.text, context: p.context };
  });
  const body = {
    version: DISPATCH_VERSION, dispatchDigest: dispatch.dispatchDigest,
    annotator, blind: true, realLLM: false,
    instruction: '仅依据文本与上下文独立判定 0(FAIL)/1(PASS)；禁止查阅他人标注、代理分或金标。',
    items
  };
  return { ...body, sheetDigest: digestOf(body) };
}

export function verifyAssignmentSheet(sheet) {
  if (!sheet || typeof sheet !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { sheetDigest, ...body } = sheet;
  return digestOf(body) === sheetDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_SHEET_TAMPER' };
}

/* 盲态回收审计：逐份核对摘要、顺序、集合、无泄漏与无他人标注痕迹 */
export function auditBlindness(dispatch, sheets) {
  const d = verifyDispatchPlan(dispatch);
  if (!d.ok) return { status: 'FAIL_INTEGRITY', reasons: [d.reason] };
  if (!Array.isArray(sheets) || sheets.length !== ANNOTATORS.length)
    return { status: 'FAIL_INTEGRITY', reasons: ['SHEET_COUNT_MISMATCH'] };
  const reasons = [];
  const byWho = new Map();
  for (const s of sheets) {
    const v = verifyAssignmentSheet(s);
    if (!v.ok) { reasons.push(v.reason); continue; }
    if (!ANNOTATORS.includes(s.annotator)) { reasons.push('UNKNOWN_ANNOTATOR'); continue; }
    if (byWho.has(s.annotator)) { reasons.push('DUPLICATE_SHEET:' + s.annotator); continue; }
    if (s.dispatchDigest !== dispatch.dispatchDigest) reasons.push('DISPATCH_MISMATCH:' + s.annotator);
    if (s.blind !== true || s.realLLM !== false) reasons.push('BLIND_DECLARATION:' + s.annotator);
    const order = s.items.map(x => x.packetId);
    if (stable(order) !== stable(dispatch.assignments[s.annotator])) reasons.push('ORDER_MISMATCH:' + s.annotator);
    if (hasLeak(s)) reasons.push('BLIND_LEAK:' + s.annotator);
    const serialized = JSON.stringify(s.items);
    if (FOREIGN_RE.test(serialized.replace(new RegExp('"' + s.annotator + '"', 'g'), '')))
      reasons.push('FOREIGN_MARKER:' + s.annotator);
    byWho.set(s.annotator, s);
  }
  for (const who of ANNOTATORS) if (!byWho.has(who)) reasons.push('MISSING_SHEET:' + who);
  if (byWho.size === 2) {
    const a = new Set(byWho.get('annotator-a').items.map(x => x.packetId));
    const b = new Set(byWho.get('annotator-b').items.map(x => x.packetId));
    if (stable([...a].sort()) !== stable([...b].sort())) reasons.push('PACKET_SET_DIVERGENCE');
  }
  const body = { version: DISPATCH_VERSION, status: reasons.length ? 'FAIL_INTEGRITY' : 'PASS',
    reasons, dispatchDigest: dispatch.dispatchDigest, sheetCount: byWho.size };
  return { ...body, auditDigest: digestOf(body) };
}

export function verifyBlindAudit(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { auditDigest, ...body } = report;
  return digestOf(body) === auditDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_AUDIT_TAMPER' };
}

/* 仅把真实标注者提供的 0/1 标签组装成 M5 可审计标注链；无标签时明确 NO_LABELS */
export function assembleRecords(dispatch, sheets, labels) {
  const audit = auditBlindness(dispatch, sheets);
  if (audit.status !== 'PASS') return { status: 'FAIL_INTEGRITY', reasons: audit.reasons, records: [] };
  if (!labels || typeof labels !== 'object') {
    return { status: 'NO_LABELS', reasons: ['NO_HUMAN_LABELS'], records: [] };
  }
  const byId = new Map(sheets.flatMap(s => s.items.map(x => [x.packetId, x])));
  const log = createAnnotationLog();
  for (const who of ANNOTATORS) {
    const given = labels[who];
    if (!given || typeof given !== 'object') return { status: 'NO_LABELS', reasons: ['INCOMPLETE_LABELS:' + who], records: [] };
    const expected = dispatch.assignments[who];
    if (Object.keys(given).length !== expected.length) return { status: 'NO_LABELS', reasons: ['INCOMPLETE_LABELS:' + who], records: [] };
    for (const pid of expected) {
      const label = given[pid];
      if (label !== 0 && label !== 1) return { status: 'FAIL_LABEL', reasons: ['INVALID_LABEL:' + who + ':' + pid], records: [] };
      log.append(byId.get(pid), { annotator: who, label });
    }
  }
  return { status: 'ASSEMBLED', reasons: [], records: log.records(), tip: log.tip() };
}

export function renderDispatchMarkdown(dispatch, audit) {
  const d = verifyDispatchPlan(dispatch);
  const a = verifyBlindAudit(audit);
  if (!d.ok || !a.ok) throw new Error('分发单或盲态审计校验位不匹配');
  const lines = [
    '# NOVA M10 · 双人盲测分发与盲态回收',
    '',
    '- 分发单摘要：`' + dispatch.dispatchDigest + '`',
    '- 盲测包数：' + dispatch.packetCount + '，盲态结论：**' + audit.status + '**',
    '',
    '| 标注者 | 领取样本 | 顺序指纹 |',
    '|---|---:|---|'
  ];
  for (const who of ANNOTATORS) {
    lines.push(`| ${who} | ${dispatch.assignments[who].length} | ${hash128(dispatch.assignments[who].join(','))} |`);
  }
  lines.push('', '## 阻断项');
  if (!audit.reasons.length) lines.push('- 无');
  for (const r of audit.reasons) lines.push('- ' + r);
  return lines.join('\n') + '\n';
}
