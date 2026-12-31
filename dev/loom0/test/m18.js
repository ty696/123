/* LOOM-0 M18 门禁 · 掉线不停工与上线补同步 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CATCHUP_VERSION, digestOf, evaluateCatchup,
  verifyCatchupReport, renderCatchupMarkdown
} from '../src/catchupGate.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

const rolesConfig = JSON.parse(fs.readFileSync(path.resolve('../handoff/roles.json'), 'utf8'));
const receiptChain = JSON.parse(fs.readFileSync(path.resolve('../handoff/receipts.json'), 'utf8'));
const issues = JSON.parse(fs.readFileSync(path.resolve('../handoff/issues.json'), 'utf8'));
const tip = receiptChain[receiptChain.length - 1].hash;
const gates = { loomTests: true, novaTests: true, llmProviderTests: true, independentRecompute: true };
const base = {
  rolesConfig, onlineActors: ['A'],
  deliveries: [{ actor: 'A', path: 'dev/loom0/src/catchupGate.js', signedBy: 'A' }],
  receiptChain, baselineReceiptTip: tip, issues, baselineIssueIds: issues.map(i => i.id),
  gateResults: gates, remoteAhead: false, merged: false, catchupSignedBy: []
};

console.log('LOOM-0 M18 · 掉线不停工与上线补同步门禁');

check('1. 版本、摘要确定性与真实 liveness 策略', () => {
  assert.equal(CATCHUP_VERSION, 'loom0-catchup-gate-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(rolesConfig.version, 'loom0-roles-8.0.0');
  assert.equal(rolesConfig.liveness.policy, 'ONLINE_CONTINUE_OFFLINE_CATCHUP');
  assert.equal(rolesConfig.liveness.noWaitForOffline, true);
  assert.equal(rolesConfig.liveness.noProxySignature, true);
  assert.equal(receiptChain.length, 15);
});

check('2. A 单独在线推进（C/E/F 掉线）→ OFFLINE_CONTINUE 且提示待补同步', () => {
  const r = evaluateCatchup(base);
  assert.equal(r.status, 'OFFLINE_CONTINUE', JSON.stringify(r.blockers));
  assert.deepEqual(r.offlineActors, ['C', 'E', 'F']);
  assert.deepEqual(r.blockers, []);
  assert.ok(r.warnings.includes('OFFLINE_CATCHUP_PENDING:C,E,F'));
  assert.equal(r.checks.length, 8);
  assert.ok(r.checks.every(c => c.ok));
  const v = verifyCatchupReport(r, base);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.ok(renderCatchupMarkdown(r).includes('OFFLINE_CONTINUE'));
});

check('3. 现行在线组合并按补同步清单签收 → CATCHUP_READY', () => {
  const opts = {
    ...base, onlineActors: ['A', 'C', 'E', 'F'],
    deliveries: [
      { actor: 'A', path: 'dev/loom0/src/catchupGate.js' },
      { actor: 'C', path: 'dev/audit/C-首轮独立验收.md' },
      { actor: 'F', path: 'dev/tooling/F-A上线无缝核验.js' }
    ],
    catchupSignedBy: ['A', 'B', 'C']
  };
  const r = evaluateCatchup(opts);
  assert.equal(r.status, 'CATCHUP_READY', JSON.stringify(r.blockers));
  assert.deepEqual(r.offlineActors, []);
  assert.deepEqual(r.warnings, []);
});

check('4. 越权写入阻断（A 碰 server、C 碰 src、掉线端产出）', () => {
  const a = evaluateCatchup({
    ...base, deliveries: [...base.deliveries, { actor: 'A', path: 'dev/loom0/server/http.js' }]
  });
  assert.equal(a.status, 'CATCHUP_BLOCK');
  assert.ok(a.blockers.includes('BOUNDARY_VIOLATION:dev/loom0/server/http.js'));
  const c = evaluateCatchup({
    ...base, deliveries: [...base.deliveries, { actor: 'C', path: 'dev/audit/C-首轮独立验收.md' }]
  });
  assert.ok(c.blockers.includes('OFFLINE_ACTOR_DELIVERY:C'));
  const activeC = evaluateCatchup({
    ...base, onlineActors: ['A', 'C'], deliveries: [{ actor: 'C', path: 'dev/nova/src/judge.js' }]
  });
  assert.ok(activeC.blockers.includes('BOUNDARY_VIOLATION:dev/nova/src/judge.js'));
});

check('5. 代签与 A/C 署名审计文件覆盖阻断', () => {
  const r1 = evaluateCatchup({
    ...base, onlineActors: ['A', 'C'],
    deliveries: [
      { actor: 'A', path: 'dev/audit/C-首轮独立验收.md' },
      { actor: 'C', path: 'dev/audit/M0-M16-独立复算报告.md' }
    ]
  });
  assert.ok(r1.blockers.includes('AUDIT_SIGNATURE_OVERWRITE:dev/audit/C-首轮独立验收.md'));
  assert.ok(r1.blockers.includes('AUDIT_SIGNATURE_OVERWRITE:dev/audit/M0-M16-独立复算报告.md'));
  const r2 = evaluateCatchup({
    ...base, onlineActors: ['A', 'C'],
    deliveries: [{ actor: 'A', path: 'dev/loom0/M18-验收报告.md', signedBy: 'E' }]
  });
  assert.ok(r2.blockers.includes('PROXY_SIGNATURE:dev/loom0/M18-验收报告.md'));
});

check('6. 回执链断裂/末端漂移、缺陷删除与未知署名阻断', () => {
  const broken = receiptChain.map((r, i) => i === 9 ? { ...r, actor: 'C' } : r);
  assert.ok(evaluateCatchup({ ...base, receiptChain: broken }).blockers.includes('RECEIPT_CHAIN_INVALID'));
  assert.ok(evaluateCatchup({ ...base, baselineReceiptTip: '0'.repeat(32) }).blockers.includes('RECEIPT_TIP_DRIFT'));
  assert.ok(evaluateCatchup({ ...base, issues: [], baselineIssueIds: ['E-001'] }).blockers.includes('ISSUES_DELETED'));
  assert.ok(evaluateCatchup({
    ...base, issues: [{ id: 'X-1', reporter: 'X', severity: 'info', status: 'open' }]
  }).blockers.includes('ISSUES_UNKNOWN_REPORTER'));
});

check('7. 门禁降级与远端领先未合并阻断', () => {
  const relaxed = evaluateCatchup({ ...base, gateResults: { ...gates, independentRecompute: false } });
  assert.ok(relaxed.blockers.includes('GATE_RELAXED'));
  assert.ok(evaluateCatchup({ ...base, remoteAhead: true, merged: false }).blockers.includes('REMOTE_AHEAD_UNMERGED'));
  assert.ok(!evaluateCatchup({ ...base, remoteAhead: true, merged: true }).blockers.includes('REMOTE_AHEAD_UNMERGED'));
  const badPolicy = { ...rolesConfig, liveness: { ...rolesConfig.liveness, noProxySignature: false } };
  assert.ok(evaluateCatchup({ ...base, rolesConfig: badPolicy }).blockers.includes('LIVENESS_POLICY_INVALID'));
});

check('8. 篡改、伪造状态与凭据泄露拦截', () => {
  const r = evaluateCatchup(base);
  const { catchupDigest, ...body } = r;
  assert.equal(verifyCatchupReport({ ...body, catchupDigest: '0'.repeat(32) }).reason, 'FAIL_CATCHUP_TAMPER');
  assert.equal(verifyCatchupReport({ ...r, blockers: ['GATE_RELAXED'], status: 'CATCHUP_BLOCK' }).reason, 'FAIL_CATCHUP_TAMPER');
  const fake = { ...body, status: 'CATCHUP_BLOCK', blockers: [] };
  assert.equal(verifyCatchupReport({ ...fake, catchupDigest: digestOf(fake) }).reason, 'FAKE_CATCHUP_BLOCK');
  assert.throws(() => evaluateCatchup({ ...base, note: 'Authorization: Bearer sk-abc123' }), /CREDENTIAL_LEAK/);
});

console.log('M18 passed: ' + passed + '/8');
