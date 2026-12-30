/* LOOM-0 M16 门禁：正式发布包与线上只读复验绑定 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  PUBLISH_VERSION, digestOf, createPublishBundle, verifyPublishBundle, renderPublishMarkdown
} from '../src/releasePublish.js';
import { createReleaseSeal, verifyReleaseSeal } from '../src/releaseSeal.js';
import { evaluateRelease } from '../src/releaseGate.js';
import { planMerge } from '../src/collabMerge.js';
import { createProtocolSnapshot } from '../src/snapshot.js';
import { observeContract, auditContract } from '../src/contract.js';
import { auditCollaboration } from '../src/collab.js';
import { auditCapabilityLedger } from '../src/capabilityLedger.js';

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
  localChanged: ['src/releaseSeal.js', 'src/collabMerge.js'],
  remoteChanged: ['server/http.js', 'src/contract.js', 'test/m8.js', 'test/api.js'],
  remoteSha: 'd2c6336'
});
const realSeal = createReleaseSeal({
  releaseReport: realRelease, mergeReport: realMerge, collabReport: realCollab,
  contractReport, snapshot, campaign, fileManifest: files, remoteSha: 'e71089a'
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
const base = {
  seal: realSeal, releaseReport: realRelease, collabReport: realCollab,
  contractReport, ledgerReport: ledger, snapshot, liveProbe,
  fileManifest: files, remoteSha: 'e71089a', publishedAt: '2026-12-30'
};
const bundle = createPublishBundle(base);

console.log('LOOM-0 M16 · 正式发布包与线上只读复验');

check('1. 版本与摘要确定性', () => {
  assert.equal(PUBLISH_VERSION, 'loom0-release-publish-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(realCollab.status, 'READY');
  assert.equal(realRelease.status, 'RELEASE');
  assert.equal(realSeal.attestation, 'ATTESTED');
  assert.equal(ledger.status, 'IN_SYNC');
});

check('2. 真实全链签发 + 线上只读探测 → PUBLISHED', () => {
  assert.equal(bundle.status, 'PUBLISHED', JSON.stringify(bundle.blockers));
  assert.deepEqual(bundle.blockers, []);
  assert.deepEqual(bundle.warnings, []);
  assert.equal(bundle.sealDigest, realSeal.sealDigest);
  assert.equal(bundle.releaseDigest, realRelease.releaseDigest);
  assert.equal(bundle.collabDigest, realCollab.auditDigest);
  assert.equal(bundle.contractDigest, contractReport.reportDigest);
  assert.equal(bundle.ledgerDigest, ledger.ledgerDigest);
  assert.equal(bundle.snapshotChecksum, snapshot.checksum);
  assert.equal(bundle.liveApiVersion, contractReport.expected.apiVersion);
  assert.equal(verifyPublishBundle(bundle).ok, true);
});

check('3. 离线全量重放比对', () => {
  const v = verifyPublishBundle(bundle, {
    seal: realSeal, releaseReport: realRelease, collabReport: realCollab,
    contractReport, ledgerReport: ledger, snapshot, liveProbe, fileManifest: files
  });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.equal(v.replayed, 8);
});

check('4. 未签发态（13 条回执前缀）→ BLOCK 且拒绝伪装 PUBLISHED', () => {
  const pendingCollab = auditCollaboration({ board: realBoard, receipts: realReceipts.slice(0, 13) });
  const pendingRelease = evaluateRelease({
    snapshot, campaign, localFiles: files, remoteFiles: files,
    contractReport, collabReport: pendingCollab, opsResponses: okOps
  });
  const pendingSeal = createReleaseSeal({
    releaseReport: pendingRelease, collabReport: pendingCollab, contractReport,
    snapshot, campaign, fileManifest: files, remoteSha: 'e71089a'
  });
  const r = createPublishBundle({ ...base, seal: pendingSeal, releaseReport: pendingRelease, collabReport: pendingCollab });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('NOT_ATTESTED'));
  const forged = { ...r, status: 'PUBLISHED', blockers: [] };
  delete forged.publishDigest;
  assert.equal(verifyPublishBundle({ ...forged, publishDigest: digestOf(forged) }).reason, 'FAKE_PUBLICATION');
});

check('5. 线上版本漂移与服务不可用一律阻断', () => {
  const versionDrift = createPublishBundle({ ...base, liveProbe: { ...liveProbe, apiVersion: '0.0.0-old' } });
  assert.equal(versionDrift.status, 'BLOCK');
  assert.ok(versionDrift.blockers.some(x => x.startsWith('LIVE_VERSION_DRIFT:')));
  assert.ok(versionDrift.blockers.some(x => x.startsWith('LIVE_SOURCE_VERSION_DRIFT:')));
  const down = createPublishBundle({ ...base, liveProbe: { ...liveProbe, healthOk: false, storeOk: false } });
  assert.ok(down.blockers.includes('LIVE_HEALTH_FAIL'));
  assert.ok(down.blockers.includes('LIVE_STORE_FAIL'));
});

check('6. 线上快照校验和 / 条数 / parity 漂移一律阻断', () => {
  const badChecksum = createPublishBundle({
    ...base,
    liveProbe: { ...liveProbe, verifySnapshot: { ...liveProbe.verifySnapshot, checksum: 'f'.repeat(32) } }
  });
  assert.ok(badChecksum.blockers.some(x => x.startsWith('LIVE_SNAPSHOT_CHECKSUM_DRIFT:')));
  const badRows = createPublishBundle({
    ...base,
    liveProbe: { ...liveProbe, verifySnapshot: { ...liveProbe.verifySnapshot, boardRows: 1 } }
  });
  assert.ok(badRows.blockers.includes('LIVE_SNAPSHOT_COUNT_DRIFT'));
  const badParity = createPublishBundle({
    ...base,
    liveProbe: { ...liveProbe, parity: { ok: true, status: 'PASS', verify: false } }
  });
  assert.ok(badParity.blockers.includes('LIVE_PARITY_FAIL'));
  assert.equal(createPublishBundle({ ...base, liveProbe: null }).status, 'BLOCK');
});

check('7. 伪造线上真实 LLM 能力与能力清单漂移阻断', () => {
  const fakeLLM = createPublishBundle({
    ...base,
    liveProbe: { ...liveProbe, realLLM: true, capabilities: [] }
  });
  assert.ok(fakeLLM.blockers.includes('LIVE_FAKE_REAL_LLM'));
  const capMissing = createPublishBundle({
    ...base,
    liveProbe: { ...liveProbe, capabilities: [] }
  });
  assert.ok(capMissing.blockers.some(x => x === 'LIVE_CAPABILITY_MISSING:nova-judge'));
});

check('8. 封条与清单摘要不一致、非法输入拒绝', () => {
  assert.throws(() => createPublishBundle({ ...base, seal: null }));
  assert.throws(() => createPublishBundle({ ...base, releaseReport: { ...realRelease, status: 'HOLD' } }));
  const drift = createPublishBundle({ ...base, fileManifest: { 'src/a.js': 'a'.repeat(64) } });
  assert.ok(drift.blockers.includes('MANIFEST_DRIFT_FROM_SEAL'));
  const noManifest = createPublishBundle({ ...base, fileManifest: null });
  assert.ok(noManifest.warnings.includes('MANIFEST_NOT_BOUND'));
});

check('9. 发布包篡改、重放拦截与 Markdown 渲染', () => {
  assert.equal(verifyPublishBundle({ ...bundle, note: '改写' }).reason, 'FAIL_PUBLISH_TAMPER');
  assert.equal(verifyPublishBundle(null).reason, 'FAIL_INPUT');
  assert.equal(verifyPublishBundle(bundle, { snapshot: createProtocolSnapshot({ boardRows: [{ seq: 1 }], communityRecords: [], mode: 'campaign' }) }).reason, 'REPLAY_MISMATCH:M6-snapshot');
  assert.equal(verifyPublishBundle(bundle, { liveProbe: { ...liveProbe, healthOk: false } }).reason, 'REPLAY_MISMATCH:LIVE-probe');
  const md = renderPublishMarkdown(bundle);
  assert.ok(md.includes('**PUBLISHED**') && md.includes(bundle.publishDigest) && md.includes(bundle.sealDigest));
  assert.equal(createPublishBundle(base).publishDigest, bundle.publishDigest);
});

console.log('M16 LOOM-0 ' + passed + '/' + passed);
