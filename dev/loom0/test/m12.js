/* LOOM-0 M12 门禁：双端发布证据封存与离线复验链 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  SEAL_VERSION, digestOf, createReleaseSeal, verifyReleaseSeal, renderSealMarkdown
} from '../src/releaseSeal.js';
import { evaluateRelease } from '../src/releaseGate.js';
import { planMerge } from '../src/collabMerge.js';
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
const contractReport = auditContract({
  observed: observeContract({
    httpSrc: fs.readFileSync('server/http.js', 'utf8'),
    storeSrc: fs.readFileSync('server/store.js', 'utf8'),
    snapshotSrc: fs.readFileSync('server/snapshot.js', 'utf8')
  })
});
const realBoard = JSON.parse(fs.readFileSync(path.resolve('../handoff/tasks.json'), 'utf8'));
const realReceipts = JSON.parse(fs.readFileSync(path.resolve('../handoff/receipts.json'), 'utf8'));
const realCollab = auditCollaboration({ board: realBoard, receipts: realReceipts });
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
const localManifest = manifestOfLocal();
const realRelease = evaluateRelease({
  snapshot, campaign, localFiles: localManifest, remoteFiles: localManifest,
  contractReport, collabReport: realCollab, opsResponses: okOps
});
const realMerge = planMerge({
  localChanged: ['src/releaseSeal.js', 'src/collabMerge.js'],
  remoteChanged: ['server/http.js', 'src/contract.js', 'test/m8.js', 'test/api.js'],
  remoteSha: 'd2c6336'
});
const manifest = {
  'src/releaseSeal.js': crypto.createHash('sha256').update(fs.readFileSync('src/releaseSeal.js')).digest('hex'),
  'M12-验收报告.md': 'b'.repeat(64)
};

function readyCollabReport() {
  const b = createTaskBoard([
    { id: 'A-1', owner: 'A', title: 'A', scope: ['src/collab.js'], acceptance: ['x'], status: 'OPEN' },
    { id: 'B-1', owner: 'B', title: 'B', scope: ['server/http.js'], acceptance: ['x'], dependsOn: ['A-1'], status: 'OPEN' }
  ], { label: '全签收测试' });
  const c = createReceiptChain(b.boardDigest);
  c.append({ taskId: 'A-1', actor: 'A', action: 'CLAIM' });
  c.append({ taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['x'] });
  c.append({ taskId: 'A-1', actor: 'B', action: 'ACCEPT' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'CLAIM' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'DELIVER', evidence: ['x'] });
  c.append({ taskId: 'B-1', actor: 'A', action: 'ACCEPT' });
  return auditCollaboration({ board: b, receipts: c.records(), gates: { parity: 'PASS', contract: 'PASS' } });
}
const readyCollab = readyCollabReport();
const readyRelease = evaluateRelease({
  snapshot, campaign, localFiles: localManifest, remoteFiles: localManifest,
  contractReport, collabReport: readyCollab, opsResponses: okOps
});

console.log('LOOM-0 M12 · 双端发布证据封存与离线复验链');

check('1. 版本与摘要确定性', () => {
  assert.equal(SEAL_VERSION, 'loom0-release-seal-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
});

check('2. 真实协作态封存 → SEALED / 签发态由真实回执推导', () => {
  const seal = createReleaseSeal({
    releaseReport: realRelease, mergeReport: realMerge,
    collabReport: realCollab, contractReport, snapshot, campaign,
    fileManifest: manifest, remoteSha: 'd2c6336',
    note: realCollab.status === 'READY' ? '协作全签收证据封存' : '交接证据，不签发发布'
  });
  assert.equal(seal.status, 'SEALED');
  assert.equal(seal.attestation, realCollab.status === 'READY' ? 'ATTESTED' : 'HOLD_NOT_ATTESTED');
  assert.equal(seal.releaseStatus, realRelease.status);
  assert.equal(seal.manifestCount, 2);
  assert.equal(seal.evidence.length, 6);
  assert.equal(seal.evidence.find(e => e.chain === 'M9-collab').status, realCollab.status);
  assert.equal(verifyReleaseSeal(seal).ok, true);
});

check('3. 全链就绪且协作签收 → ATTESTED', () => {
  assert.equal(readyRelease.status, 'RELEASE');
  const seal = createReleaseSeal({
    releaseReport: readyRelease, collabReport: readyCollab,
    contractReport, snapshot, campaign, remoteSha: 'abcdef12'
  });
  assert.equal(seal.attestation, 'ATTESTED');
  assert.equal(verifyReleaseSeal(seal).ok, true);
});

check('4. BLOCK 态封存只留证，不签发', () => {
  const blocked = evaluateRelease({ boundaryOk: false });
  const seal = createReleaseSeal({ releaseReport: blocked });
  assert.equal(seal.attestation, 'BLOCKED');
  assert.equal(seal.blockerCount > 0, true);
  assert.equal(verifyReleaseSeal(seal).ok, true);
});

check('5. 封条篡改与伪造签发拦截', () => {
  // 以未签收前缀构造合法封条基线，保持「伪造签发」不变式不依赖当前真实协作态
  const pendingCollab = auditCollaboration({ board: realBoard, receipts: realReceipts.slice(0, 13) });
  const pendingRelease = evaluateRelease({
    snapshot, campaign, localFiles: localManifest, remoteFiles: localManifest,
    contractReport, collabReport: pendingCollab, opsResponses: okOps
  });
  const seal = createReleaseSeal({
    releaseReport: pendingRelease, collabReport: pendingCollab,
    contractReport, snapshot, campaign
  });
  assert.equal(seal.attestation, 'HOLD_NOT_ATTESTED');
  assert.equal(verifyReleaseSeal({ ...seal, attestation: 'ATTESTED' }).ok, false);
  assert.equal(verifyReleaseSeal({ ...seal, note: '改写' }).ok, false);
  assert.equal(verifyReleaseSeal({ ...seal, evidence: seal.evidence.slice(0, 1) }).ok, false);
  assert.equal(verifyReleaseSeal(null).ok, false);
  const fakeBody = {
    ...seal, attestation: 'ATTESTED',
    releaseDigest: readyRelease.releaseDigest, releaseStatus: 'RELEASE'
  };
  delete fakeBody.sealDigest;
  assert.equal(verifyReleaseSeal({ ...fakeBody, sealDigest: digestOf(fakeBody) }).reason, 'FAKE_ATTESTATION');
});

check('6. 离线全量重放：报告与清单逐项比对', () => {
  const seal = createReleaseSeal({
    releaseReport: realRelease, mergeReport: realMerge,
    collabReport: realCollab, contractReport, snapshot, campaign, fileManifest: manifest
  });
  const v = verifyReleaseSeal(seal, {
    releaseReport: realRelease, mergeReport: realMerge,
    collabReport: realCollab, contractReport, snapshot, campaign, fileManifest: manifest
  });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.replay, 'FULL');
  assert.equal(v.replayed, 6);
  assert.equal(verifyReleaseSeal(seal, { fileManifest: { ...manifest, 'a.js': 'c'.repeat(64) } }).reason, 'REPLAY_MISMATCH:FILE-manifest');
  assert.equal(verifyReleaseSeal(seal, { snapshot: { ...snapshot, checksum: '0'.repeat(32) }, campaign }).ok, false);
});

check('7. 报告变动而封条未更新 → 重放拦截', () => {
  const seal = createReleaseSeal({ releaseReport: realRelease, collabReport: realCollab, contractReport });
  assert.equal(verifyReleaseSeal(seal, { releaseReport: readyRelease }).reason, 'REPLAY_MISMATCH:M10-release');
  assert.equal(verifyReleaseSeal(seal, { contractReport: { ...contractReport, reportDigest: '0'.repeat(32) } }).ok, false);
  assert.equal(verifyReleaseSeal(seal, { collabReport: readyCollab }).reason, 'REPLAY_MISMATCH:M9-collab');
});

check('8. 拒绝封存非法输入', () => {
  assert.throws(() => createReleaseSeal());
  assert.throws(() => createReleaseSeal({ releaseReport: { ...realRelease, releaseDigest: '0'.repeat(32) } }));
  assert.throws(() => createReleaseSeal({ releaseReport: realRelease, mergeReport: { ...realMerge, status: 'BLOCK' } }));
  assert.throws(() => createReleaseSeal({ releaseReport: realRelease, snapshot }));
  assert.throws(() => createReleaseSeal({ releaseReport: realRelease, fileManifest: ['src/a.js'] }));
  const pendingCollab = auditCollaboration({ board: realBoard, receipts: realReceipts.slice(0, 13) });
  assert.throws(() => createReleaseSeal({ releaseReport: readyRelease, collabReport: pendingCollab }), /M9-collab 与 M10 发布报告内记录不一致/);
});

check('9. Markdown 渲染与路径规范化', () => {
  const seal = createReleaseSeal({
    releaseReport: realRelease, collabReport: realCollab,
    fileManifest: { 'src\\releaseSeal.js': manifest['src/releaseSeal.js'] }
  });
  assert.equal(seal.manifestCount, 1);
  const md = renderSealMarkdown(seal);
  assert.ok(md.includes('**' + seal.attestation + '**') && md.includes(seal.sealDigest));
  if (seal.attestation === 'HOLD_NOT_ATTESTED') assert.ok(md.includes('未签发发布证明'));
  assert.throws(() => renderSealMarkdown({ ...seal, sealDigest: '0'.repeat(32) }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('src', 'releaseSeal.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`LOOM-0 M12: ${passed}/10 全绿`);
