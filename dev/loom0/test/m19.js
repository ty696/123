/* LOOM-0 M19 门禁 · 全链协作总账与三方在线状态机 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  LEDGER_VERSION, MILESTONES, digestOf, rolesDigestOf,
  evaluateCollabLedger, verifyCollabLedger, renderLedgerMarkdown
} from '../src/collabLedger.js';
import { createPostReleaseWatch, digestOf as watchDigestOf } from '../src/postReleaseWatch.js';
import { createPublishBundle } from '../src/releasePublish.js';
import { createReleaseSeal } from '../src/releaseSeal.js';
import { evaluateRelease } from '../src/releaseGate.js';
import { planMerge } from '../src/collabMerge.js';
import { createProtocolSnapshot } from '../src/snapshot.js';
import { observeContract, auditContract } from '../src/contract.js';
import { auditCollaboration } from '../src/collab.js';
import { auditCapabilityLedger } from '../src/capabilityLedger.js';
import { evaluateCatchup } from '../src/catchupGate.js';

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
const milestones = MILESTONES.map(id => ({ id, status: 'PASS' }));
const dDeliverables = ['dev/audit/M0-M15-独立复算报告.md'];

/* 复用真实文件构造 M16 正式发布包与 M17 巡检 */
const campaign = JSON.parse(fs.readFileSync('data/campaign.json', 'utf8'));
const snapshot = createProtocolSnapshot({ boardRows: [], communityRecords: [], mode: 'campaign' });
const contractReport = auditContract({
  observed: observeContract({
    httpSrc: fs.readFileSync('server/http.js', 'utf8'),
    storeSrc: fs.readFileSync('server/store.js', 'utf8'),
    snapshotSrc: fs.readFileSync('server/snapshot.js', 'utf8')
  })
});
const realBoard = JSON.parse(fs.readFileSync(path.resolve('../handoff/tasks.json'), 'utf8'));
const realCollab = auditCollaboration({ board: realBoard, receipts: receiptChain, gates: { parity: 'PASS', contract: 'PASS' } });
const okOps = {
  '/api/ops/verify-snapshot': { ok: true, boardRows: 0, communityRecords: 0, checksum: snapshot.checksum },
  '/api/ops/parity': { ok: true, report: { status: 'PASS' }, verify: true }
};
function manifestOfLocal() {
  const out = {};
  for (const root of ['src', 'test', 'server', 'data', 'handoff']) {
    const dir = path.resolve(root);
    if (!fs.existsSync(dir)) continue;
    for (const dp of [dir, ...fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(dir, d.name))]) {
      for (const f of fs.readdirSync(dp, { withFileTypes: true }).filter(d => d.isFile())) {
        const full = path.join(dp, f.name);
        out[path.relative(process.cwd(), full).replace(/\\/g, '/')] =
          crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  }
  for (const f of fs.readdirSync('.')) {
    if (f.endsWith('.md') && fs.statSync(f).isFile()) out[f] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  }
  return out;
}
const files = manifestOfLocal();
const realRelease = evaluateRelease({
  snapshot, campaign, localFiles: files, remoteFiles: files,
  contractReport, collabReport: realCollab, opsResponses: okOps
});
const realMerge = planMerge({
  localChanged: ['src/collabLedger.js', 'test/m19.js'],
  remoteChanged: ['server/http.js', 'src/contract.js'],
  remoteSha: 'e7c49c0'
});
const realSeal = createReleaseSeal({
  releaseReport: realRelease, mergeReport: realMerge, collabReport: realCollab,
  contractReport, snapshot, campaign, fileManifest: files, remoteSha: 'e7c49c0'
});
const liveProbe = {
  apiVersion: contractReport.expected.apiVersion,
  healthOk: true, storeOk: true,
  capabilities: ['pinned-llm-judge'], realLLM: false,
  verifySnapshot: { ok: true, boardRows: 0, communityRecords: 0, checksum: snapshot.checksum },
  parity: { ok: true, status: 'PASS', verify: true }
};
const ledger = auditCapabilityLedger({
  capabilities: [
    { id: 'loom0-http', owner: 'B', apiVersion: contractReport.expected.apiVersion, routes: ['/api/health'],
      codePaths: ['server/http.js'], testPaths: ['test/api.js'], realLLM: false },
    { id: 'nova-judge', owner: 'B', apiVersion: '1.2.0-llm1', routes: ['/api/judge/status'],
      codePaths: ['server/llmProvider.js'], testPaths: ['server/llmProvider.test.js'],
      realLLM: true, evidence: ['pinned-llm-v1 真实模型调用回执（不含凭据）'] }
  ],
  contractReport, collabReport: realCollab,
  syncedPaths: ['server/http.js', 'test/api.js', 'server/llmProvider.js', 'server/llmProvider.test.js'],
  observedRoutes: ['/api/health', '/api/judge/status']
});
const bundle = createPublishBundle({
  seal: realSeal, releaseReport: realRelease, collabReport: realCollab,
  contractReport, ledgerReport: ledger, snapshot, liveProbe,
  fileManifest: files, remoteSha: 'e7c49c0', publishedAt: '2026-12-31'
});
const watch = createPostReleaseWatch({
  publishBundle: bundle, liveProbe, baselineProbe: liveProbe,
  receiptChain, boardDigest: receiptChain[0].boardDigest,
  baselineReceiptTip: tip, rolesDigest: rolesConfig.rolesDigest,
  baselineRolesDigest: rolesConfig.rolesDigest, issues,
  observedAt: '2026-12-31T06:50:00+08:00'
});
const catchup = evaluateCatchup({
  rolesConfig, onlineActors: ['A'],
  deliveries: [{ actor: 'A', path: 'dev/loom0/src/collabLedger.js', signedBy: 'A' }],
  receiptChain, baselineReceiptTip: tip, issues, baselineIssueIds: issues.map(i => i.id),
  gateResults: gates, catchupSignedBy: []
});
const base = {
  rolesConfig, milestones, receiptChain, baselineReceiptTip: tip,
  issues, baselineIssueIds: issues.map(i => i.id),
  publishBundle: bundle, postReleaseWatch: watch, catchupReport: catchup,
  gateResults: gates, onlineActors: ['A'], dDeliverables: [], catchupSignedBy: []
};

console.log('LOOM-0 M19 · 全链协作总账与三方在线状态机');

check('1. 版本、摘要确定性与真实 rolesDigest 复算', () => {
  assert.equal(LEDGER_VERSION, 'loom0-collab-ledger-1.0.0');
  assert.equal(MILESTONES.length, 19);
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(rolesDigestOf(rolesConfig), rolesConfig.rolesDigest);
  assert.equal(bundle.status, 'PUBLISHED');
  assert.equal(watch.status, 'HEALTHY');
});

check('2. 真实全链 + A 单独在线 → CATCHUP_PENDING，如实列出 C 交付缺口', () => {
  const r = evaluateCollabLedger(base);
  assert.equal(r.status, 'CATCHUP_PENDING', JSON.stringify(r.blockers));
  assert.deepEqual(r.blockers, []);
  assert.deepEqual(r.pendingDeliverables, [
    'dev/audit/M0-M15-独立复算报告.md', 'dev/handoff/上线补同步清单.md:C'
  ]);
  assert.equal(r.checks.length, 9); // L07 为可选联动项（未注入 M13 漂移报告时跳过）
  assert.ok(r.checks.every(c => c.ok));
  const v = verifyCollabLedger(r, base);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.ok(renderLedgerMarkdown(r).includes('CATCHUP_PENDING'));
});

check('3. 现行在线组合 + C 署名交付与签收 → CATCHUP_READY', () => {
  const fullCatchup = evaluateCatchup({
    rolesConfig, onlineActors: ['A', 'C', 'E', 'F'],
    deliveries: [
      { actor: 'A', path: 'dev/loom0/src/collabLedger.js' },
      { actor: 'C', path: 'dev/audit/C-首轮独立验收.md' },
      { actor: 'F', path: 'dev/tooling/F-A上线无缝核验.js' }
    ],
    receiptChain, baselineReceiptTip: tip, issues, baselineIssueIds: issues.map(i => i.id),
    gateResults: gates, catchupSignedBy: ['A', 'B', 'C']
  });
  const opts = {
    ...base, catchupReport: fullCatchup, onlineActors: ['A', 'C', 'E', 'F'],
    dDeliverables, catchupSignedBy: ['A', 'B', 'C']
  };
  const r = evaluateCollabLedger(opts);
  assert.equal(r.status, 'CATCHUP_READY', JSON.stringify(r.blockers));
  assert.deepEqual(r.pendingDeliverables, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(verifyCollabLedger(r, opts).ok, true);
});

check('4. 里程碑缺失/失败、回执链断裂、issues 删除与角色摘要篡改一律阻断', () => {
  assert.ok(evaluateCollabLedger({ ...base, milestones: milestones.slice(1) }).blockers.includes('MILESTONES_MISSING:M0'));
  assert.ok(evaluateCollabLedger({
    ...base, milestones: milestones.map(m => m.id === 'M12' ? { ...m, status: 'FAIL' } : m)
  }).blockers.includes('MILESTONES_FAILED:M12:FAIL'));
  const broken = receiptChain.map((r, i) => i === 10 ? { ...r, actor: 'D' } : r);
  const chain = evaluateCollabLedger({ ...base, receiptChain: broken });
  assert.ok(chain.blockers.includes('RECEIPT_CHAIN_INVALID'));
  assert.ok(evaluateCollabLedger({ ...base, baselineReceiptTip: '0'.repeat(32) }).blockers.includes('RECEIPT_TIP_DRIFT'));
  const deleted = evaluateCollabLedger({ ...base, issues: [], baselineIssueIds: ['D-001'] });
  assert.ok(deleted.blockers.includes('ISSUES_DELETED'));
  const forgedRoles = { ...rolesConfig, version: 'loom0-roles-9.9.9' };
  assert.ok(evaluateCollabLedger({ ...base, rolesConfig: forgedRoles }).blockers.includes('ROLES_DIGEST_DRIFT'));
});

check('5. 发布包与 M17 巡检绑定失败阻断，门禁降级阻断', () => {
  const { publishDigest: _d, ...body } = bundle;
  const forged = { ...body, status: 'PUBLISHED', sealAttestation: 'ATTESTED' };
  assert.ok(evaluateCollabLedger({ ...base, publishBundle: forged }).blockers.some(b => b.startsWith('PUBLISH_BUNDLE_INVALID')));
  const { watchDigest: _wd, ...watchBody } = watch;
  const staleWatch = { ...watchBody, publishDigest: '0'.repeat(32) };
  assert.ok(evaluateCollabLedger({ ...base, postReleaseWatch: { ...staleWatch, watchDigest: watchDigestOf(staleWatch) } })
    .blockers.includes('POST_RELEASE_WATCH_PUBLISH_DRIFT'));
  assert.ok(evaluateCollabLedger({ ...base, gateResults: { ...gates, independentRecompute: false } }).blockers.includes('GATE_RELAXED'));
  assert.ok(evaluateCollabLedger({ ...base, catchupReport: { ...catchup, status: 'CATCHUP_BLOCK' } })
    .blockers.some(b => b.startsWith('CATCHUP_GATE_INVALID')));
});

check('6. 凭据泄露拦截与伪造 CATCHUP_READY 拦截', () => {
  assert.throws(() => evaluateCollabLedger({ ...base, note: 'Authorization: Bearer sk-abc123' }), /CREDENTIAL_LEAK/);
  const fake = evaluateCollabLedger(base);
  const { ledgerDigest: _ld, ...body } = fake;
  const forgedStatus = { ...body, status: 'CATCHUP_READY' };
  assert.equal(verifyCollabLedger({ ...forgedStatus, ledgerDigest: digestOf(forgedStatus) }).reason, 'FAKE_CATCHUP_READY');
  assert.equal(verifyCollabLedger({ ...fake, note: '篡改' }).reason, 'FAIL_LEDGER_TAMPER');
});

console.log('LOOM-0 M19 通过 ' + passed + '/6');
