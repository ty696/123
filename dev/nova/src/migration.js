/* NOVA · M7 跨版本迁移与评测适用性审计
 * 目标：角色卡/章节/评测集升级时，事件日志可无损迁移、回放状态可证明等价，
 *       并自动判定既有评测基线与人工标注校准是否仍然适用。
 * 红线：不覆盖原始事件、不改写历史摘要；未知版本与不等价迁移一律拒绝。
 */
import { hash128 } from './hash.js';
import { EventLog } from './events.js';
import { createMemoryState, applyMemoryEvent, memoryDigest, activeFacts } from './memory.js';
import { CARD_RULE_VERSION } from './card.js';

export const MIGRATION_VERSION = 'nova-migration-1.0.0';
export const LOG_SCHEMA_V1 = '1.0.0-m0';
export const LOG_SCHEMA_V2 = '1.1.0';

/* 有序迁移链：每一步只做已登记的规范化，不猜、不丢弃 */
const MIGRATION_STEPS = [
  {
    /* 只审计历史角色别名，不改语义：角色文本已进入工作记忆，改写会破坏回放等价 */
    id: 'AUDIT_LEGACY_WORK_ROLE',
    from: LOG_SCHEMA_V1,
    to: LOG_SCHEMA_V2,
    apply(ev) {
      return ev;
    },
    count(ev) {
      if (ev.type !== 'WORK_PUSH') return false;
      return Object.prototype.hasOwnProperty.call({ assistant: 1, bot: 1, player: 1, human: 1 }, (ev.payload || {}).role);
    }
  },
  {
    id: 'BACKFILL_LOG_SCHEMA',
    from: LOG_SCHEMA_V1,
    to: LOG_SCHEMA_V2,
    apply(ev) {
      if (ev.payload && ev.payload.logSchema === LOG_SCHEMA_V2) return ev;
      return { ...ev, payload: { ...(ev.payload || {}), logSchema: LOG_SCHEMA_V2 } };
    }
  }
];

const STEP_IDS = MIGRATION_STEPS.map(s => s.id);

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function versionMeta({ personaVersion, chapterVersion, caseSetVersion, cardSchema = 3, ruleVersion = CARD_RULE_VERSION, logSchema = LOG_SCHEMA_V2 } = {}) {
  return {
    personaVersion: String(personaVersion || 'unknown'),
    chapterVersion: String(chapterVersion || 'unknown'),
    caseSetVersion: String(caseSetVersion || 'unknown'),
    cardSchema: Number(cardSchema),
    ruleVersion: String(ruleVersion),
    logSchema: String(logSchema)
  };
}

export function versionFingerprint(meta) {
  return hash128(MIGRATION_VERSION + '|' + stable(versionMeta(meta)));
}

/* 用 EventLog 重算指纹链：保留 seq/type/语义 payload，指纹按新链生成 */
function rebuildChain(events) {
  const log = new EventLog();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || ev.seq !== i + 1 || typeof ev.type !== 'string') {
      throw new Error('事件序列不合法，拒绝迁移');
    }
    log.append(ev.type, ev.payload || {});
  }
  return log;
}

export function replayState(events) {
  let state = createMemoryState();
  for (const ev of events) state = applyMemoryEvent(state, ev);
  return { state, digest: memoryDigest(state, events.length) };
}

/* 迁移前后回放等价性：逐字段核对可 observation 的状态，不只比单一摘要 */
export function checkEquivalence(beforeEvents, afterEvents) {
  const a = replayState(beforeEvents);
  const b = replayState(afterEvents);
  const factsA = activeFacts(a.state).map(f => f.key + '=' + f.value).sort();
  const factsB = activeFacts(b.state).map(f => f.key + '=' + f.value).sort();
  const diffs = [];
  if (a.digest !== b.digest) diffs.push('MEMORY_DIGEST');
  if (a.state.node !== b.state.node) diffs.push('NODE');
  if (stable(a.state.relationship) !== stable(b.state.relationship)) diffs.push('RELATIONSHIP');
  if (stable(factsA) !== stable(factsB)) diffs.push('ACTIVE_FACTS');
  if (stable(a.state.corrections) !== stable(b.state.corrections)) diffs.push('CORRECTIONS');
  if (a.state.work.length !== b.state.work.length ||
      a.state.work.some((w, i) => w.role !== b.state.work[i].role || w.text !== b.state.work[i].text)) {
    diffs.push('WORK_WINDOW');
  }
  return { ok: diffs.length === 0, diffs, beforeDigest: a.digest, afterDigest: b.digest, beforeState: a.state, afterState: b.state };
}

/* 主入口：迁移事件日志并产出不可变审计记录 */
export function migrateEventLog(rawEvents, { from = LOG_SCHEMA_V1, to = LOG_SCHEMA_V2 } = {}) {
  if (from !== LOG_SCHEMA_V1 || to !== LOG_SCHEMA_V2) {
    return { ok: false, reason: 'FAIL_UNKNOWN_VERSION', from, to };
  }
  if (!Array.isArray(rawEvents)) return { ok: false, reason: 'FAIL_INPUT' };
  const source = rawEvents.map(e => structuredClone(e));
  const sourceCheck = new EventLog(source).verify();
  if (!sourceCheck.ok) return { ok: false, reason: 'FAIL_SOURCE_CHAIN', at: sourceCheck.at };

  let current = source.map(e => structuredClone(e));
  const audit = [];
  for (const step of MIGRATION_STEPS) {
    const before = current.map(e => structuredClone(e));
    const after = before.map(ev => step.apply(ev));
    const affected = step.count
      ? before.filter(step.count).length
      : after.filter((ev, i) => stable(ev) !== stable(before[i])).length;
    const chain = rebuildChain(after);
    audit.push({
      step: step.id, from: step.from, to: step.to, affected,
      beforeTip: new EventLog(before).tip(), afterTip: chain.tip()
    });
    current = chain.serialize();
  }

  const equiv = checkEquivalence(source, current);
  if (!equiv.ok) return { ok: false, reason: 'FAIL_EQUIVALENCE', diffs: equiv.diffs };

  const target = rebuildChain(current);
  const summary = {
    version: MIGRATION_VERSION, from, to, eventCount: current.length,
    sourceTip: sourceCheck.tip, targetTip: target.tip(),
    sourceDigest: equiv.beforeDigest, targetDigest: equiv.afterDigest,
    audit, steps: STEP_IDS
  };
  return {
    ok: true, ...summary,
    events: current,
    sourceEvents: source,
    auditDigest: hash128(stable(summary))
  };
}

/* 审计记录不可变复核：重算关键摘要，篡改即拦截 */
export function verifyMigrationAudit(result) {
  if (!result || result.ok !== true) return { ok: false, reason: 'NOT_SUCCESS' };
  const checks = [];
  const src = new EventLog(result.sourceEvents || []);
  const srcCheck = src.verify();
  checks.push(['sourceChain', srcCheck.ok && srcCheck.tip === result.sourceTip]);
  const tgt = new EventLog(result.events || []);
  const tgtCheck = tgt.verify();
  checks.push(['targetChain', tgtCheck.ok && tgtCheck.tip === result.targetTip]);
  const equiv = checkEquivalence(result.sourceEvents || [], result.events || []);
  checks.push(['equivalence', equiv.ok && equiv.beforeDigest === result.sourceDigest && equiv.afterDigest === result.targetDigest]);
  const summary = {
    version: result.version, from: result.from, to: result.to,
    eventCount: result.eventCount, sourceTip: result.sourceTip, targetTip: result.targetTip,
    sourceDigest: result.sourceDigest, targetDigest: result.targetDigest,
    audit: result.audit, steps: result.steps
  };
  checks.push(['auditDigest', hash128(stable(summary)) === result.auditDigest]);
  checks.push(['immutableSteps', Array.isArray(result.steps) && result.steps.join(',') === STEP_IDS.join(',')]);
  const bad = checks.filter(([, ok]) => !ok).map(([k]) => k);
  return { ok: bad.length === 0, reasons: bad };
}

/* 评测适用性：升级后什么时候必须重跑、什么时候必须重新校准、什么时候彻底不可比 */
export function evalApplicability({ baselineMeta, currentMeta, calibrationStatus = 'UNCALIBRATED', annotationVersion = null, AnnotationCaseSetVersion = null } = {}) {
  const base = versionMeta(baselineMeta);
  const cur = versionMeta(currentMeta);
  const reasons = [];
  for (const k of ['ruleVersion', 'cardSchema']) {
    if (base[k] !== cur[k]) reasons.push('RULE_BREAK:' + k);
  }
  if (reasons.length) return { decision: 'BLOCKED', reasons, valid: false };

  const rerun = [];
  for (const k of ['personaVersion', 'chapterVersion', 'caseSetVersion', 'logSchema']) {
    if (base[k] !== cur[k]) rerun.push('VERSION_CHANGED:' + k);
  }
  if (rerun.length) return { decision: 'RERUN_REQUIRED', reasons: rerun, valid: false };

  if (calibrationStatus !== 'TREND_ONLY') {
    return { decision: 'RECALIBRATION_REQUIRED', reasons: ['CALIBRATION:' + calibrationStatus], valid: false };
  }
  if (!annotationVersion || (AnnotationCaseSetVersion && AnnotationCaseSetVersion !== cur.caseSetVersion)) {
    return { decision: 'RECALIBRATION_REQUIRED', reasons: ['ANNOTATION_MISMATCH'], valid: false };
  }
  return { decision: 'VALID', reasons: [], valid: true };
}

/* 一次升级的完整审计：迁移 + 等价 + 适用性 + 总摘要 */
export function auditUpgrade({ fromMeta, toMeta, events, calibrationStatus = 'UNCALIBRATED', annotationVersion = null, AnnotationCaseSetVersion = null } = {}) {
  const migration = migrateEventLog(events, {
    from: (fromMeta && fromMeta.logSchema) || LOG_SCHEMA_V1,
    to: (toMeta && toMeta.logSchema) || LOG_SCHEMA_V2
  });
  const applicability = evalApplicability({ baselineMeta: fromMeta, currentMeta: toMeta, calibrationStatus, annotationVersion, AnnotationCaseSetVersion });
  const integrity = migration.ok ? verifyMigrationAudit(migration) : { ok: false, reasons: [migration.reason] };
  const report = {
    version: MIGRATION_VERSION,
    fromFingerprint: versionFingerprint(fromMeta),
    toFingerprint: versionFingerprint(toMeta),
    migrationOk: migration.ok,
    migrationReason: migration.ok ? null : migration.reason,
    integrityOk: integrity.ok,
    applicability: applicability.decision,
    applicabilityReasons: applicability.reasons,
    sourceTip: migration.ok ? migration.sourceTip : null,
    targetTip: migration.ok ? migration.targetTip : null
  };
  return { ...report, reportDigest: hash128(stable(report)) };
}

export function verifyUpgradeAudit(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { reportDigest, ...body } = report;
  return { ok: hash128(stable(body)) === reportDigest, reason: hash128(stable(body)) === reportDigest ? null : 'FAIL_AUDIT_TAMPER' };
}
