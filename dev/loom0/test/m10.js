/* LOOM-0 M10 门禁：五链合一的协作发布就绪闸门 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  RELEASE_VERSION, OPS_ENDPOINT_CONTRACT, digestOf, verifyOpsResponse,
  evaluateRelease, verifyReleaseReport, renderReleaseMarkdown
} from '../src/releaseGate.js';
import { createProtocolSnapshot } from '../src/snapshot.js';
import { observeContract, auditContract } from '../src/contract.js';
import { createTaskBoard, createReceiptChain, auditCollaboration } from '../src/collab.js';

let passed = 0;
function check(name, fn) {
  assert.ok(typeof name === 'string' && name.length > 0);
  fn();
  passed++;
  console.log('  PASS  ' + name);
}

const campaign = JSON.parse(fs.readFileSync('data/campaign.json', 'utf8'));
const snapshot = createProtocolSnapshot({ boardRows: [], communityRecords: [], mode: 'campaign' });
const observed = observeContract({
  httpSrc: fs.readFileSync('server/http.js', 'utf8'),
  storeSrc: fs.readFileSync('server/store.js', 'utf8'),
  snapshotSrc: fs.readFileSync('server/snapshot.js', 'utf8')
});
const contractReport = auditContract({ observed });
const realBoard = JSON.parse(fs.readFileSync(path.resolve('../handoff/tasks.json'), 'utf8'));
const realReceipts = JSON.parse(fs.readFileSync(path.resolve('../handoff/receipts.json'), 'utf8'));
const realCollab = auditCollaboration({ board: realBoard, receipts: realReceipts });

function manifestOfLocal() {
  const out = {};
  for (const root of ['src', 'test', 'server', 'data', 'handoff']) {
    const dir = path.resolve(root);
    if (!fs.existsSync(dir)) continue;
    for (const dp of [dir, ...fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(dir, d.name))]) {
      for (const f of fs.readdirSync(dp, { withFileTypes: true }).filter(d => d.isFile())) {
        const full = path.join(dp, f.name);
        const rel = path.relative(process.cwd(), full).replace(/\\/g, '/');
        out[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  }
  for (const f of fs.readdirSync('.')) {
    if (f.endsWith('.md') && fs.statSync(f).isFile()) out[f] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  }
  return out;
}
const localManifest = manifestOfLocal();
const okOps = {
  '/api/ops/verify-snapshot': { ok: true, boardRows: 0, communityRecords: 0, checksum: snapshot.checksum },
  '/api/ops/parity': { ok: true, report: { status: 'PASS' }, verify: true }
};

function readyCollabReport() {
  const b = createTaskBoard([
    { id: 'A-1', owner: 'A', title: 'A 端交付', scope: ['src/collab.js'], acceptance: ['通过'], status: 'OPEN' },
    { id: 'B-1', owner: 'B', title: 'B 端交付', scope: ['server/http.js'], acceptance: ['通过'], dependsOn: ['A-1'], status: 'OPEN' }
  ], { label: '就绪测试任务单' });
  const c = createReceiptChain(b.boardDigest);
  c.append({ taskId: 'A-1', actor: 'A', action: 'CLAIM' });
  c.append({ taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['门禁全绿'] });
  c.append({ taskId: 'A-1', actor: 'B', action: 'ACCEPT' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'CLAIM' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'DELIVER', evidence: ['线上实测'] });
  c.append({ taskId: 'B-1', actor: 'A', action: 'ACCEPT' });
  return auditCollaboration({ board: b, receipts: c.records(), gates: { parity: 'PASS', contract: 'PASS' } });
}

console.log('LOOM-0 M10 · 双端协作发布就绪综合闸门');

check('1. 版本、运维端点契约与摘要确定性', () => {
  assert.equal(RELEASE_VERSION, 'loom0-release-gate-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.deepEqual(Object.keys(OPS_ENDPOINT_CONTRACT), ['/api/ops/verify-snapshot', '/api/ops/parity']);
  assert.equal(OPS_ENDPOINT_CONTRACT['/api/ops/parity'].method, 'POST');
});

check('2. 对端只读端点响应离线校验', () => {
  for (const [ep, resp] of Object.entries(okOps)) {
    assert.equal(verifyOpsResponse(ep, resp).ok, true);
  }
  assert.ok(verifyOpsResponse('/api/ops/verify-snapshot', { ok: true, boardRows: 0 }).reasons.includes('FIELD_MISSING:/api/ops/verify-snapshot:checksum'));
  assert.equal(verifyOpsResponse('/api/ops/verify-snapshot', { ok: false, reason: 'FAIL_CHECKSUM' }).ok, true);
  assert.equal(verifyOpsResponse('/api/ops/parity', { ok: false, reason: 'x' }).ok, false);
  assert.equal(verifyOpsResponse('/api/secret', { ok: true }).reasons[0], 'ENDPOINT_UNLISTED:/api/secret');
  assert.equal(verifyOpsResponse('/api/ops/parity', null).ok, false);
});

check('3. M5 维护与硬边界联动', () => {
  const r = evaluateRelease({ boundaryOk: false, archiveOk: false, poolDiff: { contentChanged: true } });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('M5:FAIL_BOUNDARY'));
  assert.ok(r.blockers.includes('M5:POOL_CONTENT_CHANGED'));
  assert.ok(r.blockers.includes('M5:ARCHIVE_VERIFY_FAILED'));
});

check('4. M6 快照协议校验联动', () => {
  const ok = evaluateRelease({ snapshot, campaign });
  assert.equal(ok.status, 'HOLD');
  assert.ok(ok.evidence.find(e => e.chain === 'M6-snapshot' && e.status === 'PASS'));
  const bad = evaluateRelease({ snapshot: { ...snapshot, checksum: '0'.repeat(32) }, campaign });
  assert.equal(bad.status, 'BLOCK');
  assert.ok(bad.blockers.some(x => x.startsWith('M6:SNAPSHOT_INVALID:')));
  assert.equal(evaluateRelease({}).evidence.find(e => e.chain === 'M6-snapshot').status, 'SKIPPED');
});

check('5. M7 双端清单对账联动', () => {
  const ok = evaluateRelease({ localFiles: localManifest, remoteFiles: localManifest });
  assert.equal(ok.status, 'HOLD');
  assert.ok(ok.evidence.find(e => e.chain === 'M7-parity' && e.status === 'PASS'));
  const drift = { ...localManifest, 'server/http.js': '0'.repeat(64) };
  const bad = evaluateRelease({ localFiles: localManifest, remoteFiles: drift });
  assert.equal(bad.status, 'BLOCK');
  assert.ok(bad.blockers.some(x => x.startsWith('M7:DRIFT:server:server/http.js')));
});

check('6. M8 HTTP 契约审计联动', () => {
  assert.equal(contractReport.status, 'PASS', JSON.stringify(contractReport.reasons));
  const ok = evaluateRelease({ contractReport });
  assert.equal(ok.status, 'HOLD');
  assert.ok(ok.evidence.find(e => e.chain === 'M8-contract' && e.status === 'PASS'));
  const bad = evaluateRelease({ contractReport: { ...contractReport, status: 'BLOCK' } });
  assert.equal(bad.status, 'BLOCK');
  assert.ok(bad.blockers.includes('M8:CONTRACT_BLOCK'));
  assert.equal(evaluateRelease({ contractReport: { ...contractReport, reportDigest: '0'.repeat(32) } })
    .blockers.includes('M8:CONTRACT_REPORT_TAMPER'), true);
});

check('7. 真实协作状态 → 由真实回执推导发布结论（不伪造对端回执）', () => {
  assert.equal(realCollab.status, realCollab.byStatus.ACCEPTED === 5 ? 'READY' : 'PENDING');
  const r = evaluateRelease({
    snapshot, campaign, localFiles: localManifest, remoteFiles: localManifest,
    contractReport, collabReport: realCollab, opsResponses: okOps
  });
  assert.equal(r.status, realCollab.status === 'READY' ? 'RELEASE' : 'HOLD', JSON.stringify(r.blockers.concat(r.warnings)));
  assert.equal(r.blockers.length, 0);
  if (realCollab.status === 'READY') assert.deepEqual(r.warnings, []);
  else {
    assert.ok(r.warnings.some(x => x.startsWith('M9:DEPENDENCY_PENDING:')));
    assert.ok(r.warnings.includes('M9:PENDING_RECEIPTS'));
  }
  assert.equal(r.evidence.length, 7);
});

check('8. 五链全绿 + 协作验收 → RELEASE', () => {
  const r = evaluateRelease({
    snapshot, campaign, localFiles: localManifest, remoteFiles: localManifest,
    contractReport, collabReport: readyCollabReport(), opsResponses: okOps
  });
  assert.equal(r.status, 'RELEASE', JSON.stringify(r.blockers.concat(r.warnings)));
  assert.deepEqual(r.blockers, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.evidence.every(e => ['OK_PUSHED', 'PASS', 'READY'].includes(e.status)), true);
  assert.equal(verifyReleaseReport(r).ok, true);
});

check('9. 报告篡改拦截与 Markdown 渲染', () => {
  const r = evaluateRelease({ contractReport, collabReport: realCollab, opsResponses: okOps });
  assert.equal(verifyReleaseReport({ ...r, status: r.status === 'RELEASE' ? 'HOLD' : 'RELEASE' }).ok, false);
  assert.equal(verifyReleaseReport(null).ok, false);
  const md = renderReleaseMarkdown(r);
  assert.ok(md.includes('**' + r.status + '**') && md.includes(r.releaseDigest) && md.includes('/api/ops/parity'));
  assert.throws(() => renderReleaseMarkdown({ ...r, releaseDigest: '0'.repeat(32) }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('src', 'releaseGate.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`LOOM-0 M10: ${passed}/10 全绿`);
