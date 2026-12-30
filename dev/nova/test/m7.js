/* NOVA M7 门禁：跨版本迁移、回放等价与评测适用性审计 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NovaEngine } from '../src/engine.js';
import { PERSONA_SPEC, CHAPTER } from '../src/chapter.js';
import { EventLog } from '../src/events.js';
import {
  MIGRATION_VERSION, LOG_SCHEMA_V1, LOG_SCHEMA_V2,
  versionMeta, versionFingerprint, migrateEventLog, verifyMigrationAudit,
  checkEquivalence, evalApplicability, auditUpgrade, verifyUpgradeAudit
} from '../src/migration.js';

let passed = 0;
function check(name, fn) {
  assert.ok(typeof name === 'string' && name.length > 0);
  fn();
  passed++;
  console.log('  PASS  ' + name);
}

function buildLegacyLog() {
  const e = new NovaEngine(PERSONA_SPEC, CHAPTER, 20261230);
  e.turn('你好，星澜');
  e.turn('我记得你喜欢红茶');
  const log = new EventLog(e.log.serialize());
  // 模拟历史版本：工作记忆角色用旧别名，且没有 logSchema 字段
  const legacy = log.serialize().map(ev => {
    if (ev.type === 'WORK_PUSH' && ev.payload.role === '星澜') {
      return { ...ev, payload: { ...ev.payload, role: 'assistant' } };
    }
    return ev;
  });
  const chain = new EventLog();
  for (const ev of legacy) chain.append(ev.type, ev.payload);
  return chain.serialize();
}

const legacy = buildLegacyLog();
const fromMeta = versionMeta({ personaVersion: '1.0.0-m0', chapterVersion: '1.0.0', caseSetVersion: 'v1.0.0', logSchema: LOG_SCHEMA_V1 });
const toMeta = versionMeta({ personaVersion: '1.1.0', chapterVersion: '1.0.0', caseSetVersion: 'v1.0.0', logSchema: LOG_SCHEMA_V2 });

console.log('NOVA M7 · 跨版本迁移与评测适用性审计');

check('1. 版本元数据与指纹确定性', () => {
  assert.equal(MIGRATION_VERSION, 'nova-migration-1.0.0');
  assert.equal(versionFingerprint(fromMeta), versionFingerprint(versionMeta(fromMeta)));
  assert.notEqual(versionFingerprint(fromMeta), versionFingerprint(toMeta));
  assert.equal(versionMeta({}).ruleVersion, 'NOVA-CARD-1');
  assert.equal(versionMeta({}).cardSchema, 3);
});

check('2. 旧日志迁移成功且目标指纹链通过', () => {
  const r = migrateEventLog(legacy, { from: LOG_SCHEMA_V1, to: LOG_SCHEMA_V2 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.eventCount, legacy.length);
  assert.equal(new EventLog(r.events).verify().ok, true);
  assert.equal(r.audit.length, 2);
  assert.ok(r.audit.every(a => a.from === LOG_SCHEMA_V1 && a.to === LOG_SCHEMA_V2));
  assert.ok(r.audit[0].affected > 0, '应规范化旧角色别名');
  assert.ok(r.audit[1].affected === legacy.length, '应回填全部事件 logSchema');
});

check('3. 迁移前后回放状态严格等价', () => {
  const r = migrateEventLog(legacy, { from: LOG_SCHEMA_V1, to: LOG_SCHEMA_V2 });
  assert.equal(r.ok, true);
  assert.equal(r.sourceDigest, r.targetDigest);
  const eq = checkEquivalence(r.sourceEvents, r.events);
  assert.equal(eq.ok, true);
  assert.deepEqual(eq.diffs, []);
  assert.equal(eq.afterState.node, eq.beforeState.node);
  assert.equal(eq.afterState.work.length, eq.beforeState.work.length);
});

check('4. 迁移不修改原始事件数组（不可变）', () => {
  const before = JSON.stringify(legacy);
  const r = migrateEventLog(legacy, { from: LOG_SCHEMA_V1, to: LOG_SCHEMA_V2 });
  assert.equal(JSON.stringify(legacy), before);
  const ev = r.events.find(x => x.type === 'WORK_PUSH');
  ev.payload.role = 'TAMPERED';
  assert.equal(JSON.stringify(legacy), before);
});

check('5. 迁移审计摘要复核与篡改拦截', () => {
  const r = migrateEventLog(legacy, { from: LOG_SCHEMA_V1, to: LOG_SCHEMA_V2 });
  assert.equal(verifyMigrationAudit(r).ok, true);
  const tampered = { ...r, auditDigest: '0'.repeat(32) };
  assert.equal(verifyMigrationAudit(tampered).ok, false);
  const mutated = { ...r, events: r.events.map((e, i) => i === 0 ? { ...e, payload: { ...e.payload, text: '改写' } } : e) };
  const v = verifyMigrationAudit(mutated);
  assert.equal(v.ok, false);
  assert.ok(v.reasons.includes('targetChain') || v.reasons.includes('equivalence') || v.reasons.includes('auditDigest'));
});

check('6. 源链损坏 / 未知版本 / 非法输入一律拒绝', () => {
  const broken = legacy.map((e, i) => i === 1 ? { ...e, payload: { ...e.payload, text: '篡改' } } : e);
  assert.equal(migrateEventLog(broken).reason, 'FAIL_SOURCE_CHAIN');
  assert.equal(migrateEventLog(legacy, { from: '9.9.9', to: LOG_SCHEMA_V2 }).reason, 'FAIL_UNKNOWN_VERSION');
  assert.equal(migrateEventLog(legacy, { from: LOG_SCHEMA_V1, to: '9.9.9' }).reason, 'FAIL_UNKNOWN_VERSION');
  assert.equal(migrateEventLog(null).reason, 'FAIL_INPUT');
  assert.equal(migrateEventLog([{ seq: 2, type: 'NODE_ENTER', payload: {} }]).reason, 'FAIL_SOURCE_CHAIN');
});

check('7. 审计链逐步记录前后 tip 且不重放原文', () => {
  const r = migrateEventLog(legacy, { from: LOG_SCHEMA_V1, to: LOG_SCHEMA_V2 });
  assert.equal(r.audit[0].afterTip, r.audit[1].beforeTip);
  assert.equal(r.audit[1].afterTip, r.targetTip);
  assert.equal(r.audit[0].beforeTip, r.sourceTip);
  assert.deepEqual(r.steps, ['AUDIT_LEGACY_WORK_ROLE', 'BACKFILL_LOG_SCHEMA']);
});

check('8. 评测适用性四态判定', () => {
  assert.equal(evalApplicability({ baselineMeta: fromMeta, currentMeta: toMeta }).decision, 'RERUN_REQUIRED');
  const same = { ...fromMeta };
  assert.equal(evalApplicability({ baselineMeta: fromMeta, currentMeta: same }).decision, 'RECALIBRATION_REQUIRED');
  assert.equal(evalApplicability({
    baselineMeta: fromMeta, currentMeta: same, calibrationStatus: 'TREND_ONLY'
  }).decision, 'RECALIBRATION_REQUIRED');
  assert.equal(evalApplicability({
    baselineMeta: fromMeta, currentMeta: same, calibrationStatus: 'TREND_ONLY',
    annotationVersion: 'ann-v1', AnnotationCaseSetVersion: 'v1.0.0'
  }).decision, 'VALID');
  assert.equal(evalApplicability({
    baselineMeta: fromMeta,
    currentMeta: { ...fromMeta, ruleVersion: 'NOVA-CARD-2' },
    calibrationStatus: 'TREND_ONLY', annotationVersion: 'ann-v1'
  }).decision, 'BLOCKED');
});

check('9. 升级总审计往返与篡改拦截', () => {
  const rep = auditUpgrade({
    fromMeta, toMeta, events: legacy,
    calibrationStatus: 'TREND_ONLY', annotationVersion: 'ann-v1', AnnotationCaseSetVersion: 'v1.0.0'
  });
  assert.equal(rep.migrationOk, true);
  assert.equal(rep.integrityOk, true);
  assert.equal(rep.applicability, 'RERUN_REQUIRED');
  assert.equal(verifyUpgradeAudit(rep).ok, true);
  assert.equal(verifyUpgradeAudit({ ...rep, applicability: 'VALID' }).ok, false);
  const blocked = auditUpgrade({
    fromMeta: { ...fromMeta, ruleVersion: 'OLD' }, toMeta, events: legacy
  });
  assert.equal(blocked.applicability, 'BLOCKED');
  assert.equal(verifyUpgradeAudit(blocked).ok, true);
});

check('10. 静态合规扫描（确定性、无宿主耦合）', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/];
  const dir = path.resolve('src');
  for (const f of ['migration.js']) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const re of banned) assert.ok(!re.test(src), `${f} 命中禁止模式 ${re}`);
  }
});

console.log(`NOVA M7: ${passed}/10 全绿`);
