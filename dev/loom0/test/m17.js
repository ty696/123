/* LOOM-0 M17 门禁 · 发布后持续验收与线上只读取证巡检 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  WATCH_VERSION, digestOf, createPostReleaseWatch,
  verifyPostReleaseWatch, renderPostReleaseWatchMarkdown
} from '../src/postReleaseWatch.js';
import { createPublishBundle, verifyPublishBundle } from '../src/releasePublish.js';
import { createReleaseSeal } from '../src/releaseSeal.js';
import { evaluateRelease } from '../src/releaseGate.js';
import { planMerge } from '../src/collabMerge.js';
import { createProtocolSnapshot } from '../src/snapshot.js';
import { observeContract, auditContract } from '../src/contract.js';
import { auditCollaboration } from '../src/collab.js';
import { auditCapabilityLedger } from '../src/capabilityLedger.js';
import { detectDrift, digestOf as driftDigestOf } from '../src/collabDrift.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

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
const realReceipts = JSON.parse(fs.readFileSync(path.resolve('../handoff/receipts.json'), 'utf8'));
const realCollab = auditCollaboration({ board: realBoard, receipts: realReceipts, gates: { parity: 'PASS', contract: 'PASS' } });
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
  localChanged: ['src/postReleaseWatch.js', 'test/m17.js'],
  remoteChanged: ['server/http.js', 'src/contract.js'],
  remoteSha: '2b11e9e'
});
const realSeal = createReleaseSeal({
  releaseReport: realRelease, mergeReport: realMerge, collabReport: realCollab,
  contractReport, snapshot, campaign, fileManifest: files, remoteSha: '2b11e9e'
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
  fileManifest: files, remoteSha: '2b11e9e', publishedAt: '2026-12-30'
});
const rolesDigest = JSON.parse(fs.readFileSync(path.resolve('../handoff/roles.json'), 'utf8')).rolesDigest;
const realIssues = JSON.parse(fs.readFileSync(path.resolve('../handoff/issues.json'), 'utf8'));
const base = {
  publishBundle: bundle, liveProbe, baselineProbe: liveProbe,
  receiptChain: realReceipts, boardDigest: realReceipts[0].boardDigest,
  baselineReceiptTip: realReceipts[realReceipts.length - 1].hash,
  rolesDigest, baselineRolesDigest: rolesDigest, issues: realIssues
};

console.log('LOOM-0 M17 · 发布后持续验收与线上只读取证巡检');

check('1. 版本与摘要确定性', () => {
  assert.equal(WATCH_VERSION, 'loom0-post-release-watch-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(verifyPublishBundle(bundle).ok, true);
  assert.equal(bundle.status, 'PUBLISHED');
  assert.equal(realCollab.status, 'READY');
  assert.equal(realReceipts.length, 15);
});

check('2. 真实全链 + 线上只读探测 → HEALTHY 且全量重放', () => {
  const opts = { ...base, observedAt: '2026-12-30T22:40:00+08:00' };
  const r = createPostReleaseWatch(opts);
  assert.equal(r.status, 'HEALTHY', JSON.stringify(r.blockers));
  assert.deepEqual(r.blockers, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.checks.length, 9);
  assert.ok(r.checks.every(c => c.ok));
  assert.equal(r.receiptChainVerified, true);
  assert.equal(r.receiptTip, realReceipts[14].hash);
  const v = verifyPostReleaseWatch(r, opts);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.equal(v.replayed, 1);
  assert.ok(renderPostReleaseWatchMarkdown(r).includes('HEALTHY'));
});

check('3. 线上版本 / 健康 / 快照 / parity 漂移一律阻断', () => {
  const version = createPostReleaseWatch({ ...base, liveProbe: { ...liveProbe, apiVersion: '0.0.0-old' } });
  assert.equal(version.status, 'DRIFT_BLOCK');
  assert.ok(version.blockers.includes('LIVE_VERSION_DRIFT'));
  const down = createPostReleaseWatch({ ...base, liveProbe: { ...liveProbe, healthOk: false, storeOk: false } });
  assert.ok(down.blockers.includes('LIVE_HEALTH_FAIL'));
  assert.ok(down.blockers.includes('LIVE_STORE_FAIL'));
  const snap = createPostReleaseWatch({
    ...base,
    liveProbe: { ...liveProbe, verifySnapshot: { ...liveProbe.verifySnapshot, checksum: 'f'.repeat(32) } }
  });
  assert.ok(snap.blockers.includes('LIVE_SNAPSHOT_CHECKSUM_DRIFT'));
  const count = createPostReleaseWatch({
    ...base, baselineProbe: { ...liveProbe, verifySnapshot: { ...liveProbe.verifySnapshot, boardRows: 3 } }
  });
  assert.ok(count.blockers.includes('LIVE_SNAPSHOT_COUNT_DRIFT'));
  const parity = createPostReleaseWatch({ ...base, liveProbe: { ...liveProbe, parity: { ok: true, status: 'PASS', verify: false } } });
  assert.ok(parity.blockers.includes('LIVE_PARITY_FAIL'));
  assert.ok(createPostReleaseWatch({ ...base, liveProbe: null }).blockers.includes('LIVE_PROBE_MISSING'));
});

check('4. 线上能力漂移与伪造真实 LLM 声明阻断', () => {
  const cap = createPostReleaseWatch({ ...base, liveProbe: { ...liveProbe, capabilities: [] } });
  assert.ok(cap.blockers.includes('LIVE_CAPABILITY_DRIFT'));
  const fake = createPostReleaseWatch({
    ...base, liveProbe: { ...liveProbe, realLLM: true, capabilities: ['something-else'] }
  });
  assert.ok(fake.blockers.includes('LIVE_FAKE_REAL_LLM'));
  assert.ok(fake.blockers.includes('LIVE_CAPABILITY_DRIFT'));
});

check('5. 协作回执链断裂、代签与末端漂移阻断', () => {
  const broken = realReceipts.map((r, i) => i === 10 ? { ...r, actor: 'D' } : r);
  const r = createPostReleaseWatch({ ...base, receiptChain: broken });
  assert.equal(r.status, 'DRIFT_BLOCK');
  assert.ok(r.blockers.includes('RECEIPT_CHAIN_INVALID'));
  const tip = createPostReleaseWatch({ ...base, baselineReceiptTip: '0'.repeat(32) });
  assert.ok(tip.blockers.includes('RECEIPT_TIP_DRIFT'));
  const prefix = createPostReleaseWatch({ ...base, receiptChain: realReceipts.slice(0, 13) });
  assert.ok(prefix.blockers.includes('RECEIPT_TIP_DRIFT'));
});

check('6. 角色表摘要漂移与未闭环阻断缺陷阻断，D 署名条目如实保留', () => {
  const role = createPostReleaseWatch({ ...base, rolesDigest: '0'.repeat(64) });
  assert.ok(role.blockers.includes('ROLES_DIGEST_DRIFT'));
  const open = createPostReleaseWatch({
    ...base,
    issues: [{ id: 'D-001', reporter: 'D', severity: 'block', status: 'open', summary: '示例阻断缺陷' }]
  });
  assert.ok(open.blockers.includes('OPEN_BLOCK_ISSUE:D-001'));
  const closed = createPostReleaseWatch({
    ...base,
    issues: [{ id: 'D-001', reporter: 'D', severity: 'block', status: 'closed', summary: '已闭环' }]
  });
  assert.equal(closed.status, 'HEALTHY');
  const alien = createPostReleaseWatch({ ...base, issues: [{ id: 'X-1', reporter: 'X', severity: 'info', status: 'open' }] });
  assert.ok(alien.warnings.includes('UNKNOWN_ISSUE_REPORTER'));
});

check('7. M13 漂移报告联动：STALE 告警、DRIFT_BLOCK 阻断', () => {
  const stale = detectDrift({
    board: realBoard, receipts: realReceipts, contractReport,
    fileManifest: files, remoteSha: 'deadbeef', expectedRemoteSha: realSeal.remoteSha
  });
  assert.equal(stale.status, 'STALE');
  const r1 = createPostReleaseWatch({ ...base, driftReport: stale });
  assert.equal(r1.status, 'WATCH_WITH_WARNINGS');
  assert.ok(r1.warnings.includes('DRIFT_STALE'));
  const { driftDigest: _ignore, ...body } = { ...stale, status: 'DRIFT_BLOCK' };
  const blocked = createPostReleaseWatch({ ...base, driftReport: { ...body, driftDigest: driftDigestOf(body) } });
  assert.ok(blocked.blockers.includes('DRIFT_BLOCK'));
});

check('8. 篡改、伪造健康态与凭据泄露拦截', () => {
  const r = createPostReleaseWatch(base);
  const { watchDigest, ...body } = r;
  assert.equal(verifyPostReleaseWatch({ ...body, watchDigest: '0'.repeat(32) }).reason, 'FAIL_WATCH_TAMPER');
  assert.equal(verifyPostReleaseWatch({ ...r, blockers: ['LIVE_HEALTH_FAIL'] }).reason, 'FAIL_WATCH_TAMPER');
  const fakeHealthy = { ...r, blockers: ['LIVE_HEALTH_FAIL'], status: 'HEALTHY' };
  const fb = { ...fakeHealthy };
  delete fb.watchDigest;
  assert.equal(verifyPostReleaseWatch({ ...fb, watchDigest: digestOf(fb) }).reason, 'FAKE_HEALTHY');
  assert.throws(() => createPostReleaseWatch({
    ...base, note: 'Authorization: Bearer sk-abc123'
  }), /CREDENTIAL_LEAK/);
  assert.equal(verifyPostReleaseWatch({ ...r, note: 'Bearer sk-abc123', watchDigest: digestOf({ ...body, note: 'Bearer sk-abc123' }) }).reason, 'CREDENTIAL_LEAK');
});

console.log('M17 passed: ' + passed + '/8');
