/* LOOM-0 M13 门禁：双端协作漂移检测与待办编排 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DRIFT_VERSION, digestOf, detectDrift, verifyDriftReport, renderDriftMarkdown
} from '../src/collabDrift.js';
import { COLLAB_VERSION, createTaskBoard, createReceiptChain, verifyReceiptChain, auditCollaboration } from '../src/collab.js';
import { hash128 } from '../src/fingerprint.js';
import { evaluateRelease } from '../src/releaseGate.js';
import { createReleaseSeal, digestOf as sealDigestOf } from '../src/releaseSeal.js';
import { createProtocolSnapshot } from '../src/snapshot.js';
import { observeContract, auditContract, digestOf as contractDigestOf } from '../src/contract.js';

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
const board = JSON.parse(fs.readFileSync(path.resolve('../handoff/tasks.json'), 'utf8'));
const receipts = JSON.parse(fs.readFileSync(path.resolve('../handoff/receipts.json'), 'utf8'));
const collabReport = auditCollaboration({ board, receipts });
const okOps = {
  '/api/ops/verify-snapshot': { ok: true, boardRows: 0, communityRecords: 0, checksum: snapshot.checksum },
  '/api/ops/parity': { ok: true, report: { status: 'PASS' }, verify: true }
};
function localManifest() {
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
    if (f.endsWith('.md') && fs.statSync(f).isFile()) out[f] =
      crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  }
  return out;
}
const files = localManifest();
const releaseReport = evaluateRelease({
  snapshot, campaign, localFiles: files, remoteFiles: files,
  contractReport, collabReport, opsResponses: okOps
});
const seal = createReleaseSeal({
  releaseReport, collabReport, contractReport, snapshot, campaign,
  fileManifest: files, remoteSha: '439bc28', note: 'M12 真实交接证据'
});
const base = {
  board, receipts, collabReport, releaseReport, seal, contractReport,
  snapshot, campaign, fileManifest: files,
  remoteSha: '439bc28', expectedRemoteSha: '439bc28'
};

function readyBoard() {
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
  return { board: b, receipts: c.records(), collab: auditCollaboration({ board: b, receipts: c.records(), gates: { parity: 'PASS', contract: 'PASS' } }) };
}

console.log('LOOM-0 M13 · 双端协作漂移检测与待办编排');

check('1. 版本与摘要确定性', () => {
  assert.equal(DRIFT_VERSION, 'loom0-collab-drift-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
});

check('2. 真实协作态 → 由真实回执推导漂移结论与待办（不伪造签收）', () => {
  const synced = collabReport.status === 'READY' && seal.attestation === 'ATTESTED';
  assert.equal(collabReport.status, synced ? 'READY' : 'PENDING');
  assert.equal(releaseReport.status, synced ? 'RELEASE' : 'HOLD');
  assert.equal(seal.attestation, synced ? 'ATTESTED' : 'HOLD_NOT_ATTESTED');
  const r = detectDrift(base);
  assert.equal(r.status, synced ? 'IN_SYNC' : 'AWAITING', JSON.stringify(r.blockers.concat(r.drifts)));
  assert.deepEqual(r.drifts, []);
  assert.deepEqual(r.blockers, []);
  assert.equal(r.todos.length, synced ? 0 : 2);
  assert.equal(r.todos.every(t => t.owner === 'A' && t.actor === 'B' && t.action === 'ACCEPT'), true);
  assert.equal(verifyDriftReport(r).ok, true);
});

check('3. 全签收场景 → IN_SYNC，无待办无漂移', () => {
  const ready = readyBoard();
  const rel = evaluateRelease({
    snapshot, campaign, localFiles: files, remoteFiles: files,
    contractReport, collabReport: ready.collab, opsResponses: okOps
  });
  assert.equal(rel.status, 'RELEASE');
  const s = createReleaseSeal({ releaseReport: rel, collabReport: ready.collab,
    contractReport, snapshot, campaign, fileManifest: files, remoteSha: '439bc28' });
  const r = detectDrift({ ...base, board: ready.board, receipts: ready.receipts,
    collabReport: ready.collab, releaseReport: rel, seal: s });
  assert.equal(r.status, 'IN_SYNC', JSON.stringify(r.drifts.concat(r.blockers)));
  assert.equal(r.todos.length, 0);
});

check('4. 封条过期 → STALE / STALE_SEAL', () => {
  const r = detectDrift({ ...base, seal: { ...seal, note: '篡改备注' } });
  assert.equal(r.status, 'STALE');
  assert.ok(r.drifts.includes('STALE_SEAL'));
  assert.ok(r.actions.some(a => a.includes('重新生成 M12 证据封条')));
});

check('5. 发布报告与协作态滞后 → RELEASE_STALE / STALE_SEAL', () => {
  // 以未签收前缀构造滞后的发布报告与封条，保持「报告落后于协作态」不变式不依赖当前真实态
  const ready = readyBoard();
  const pendingCollab = auditCollaboration({ board, receipts: receipts.slice(0, 13) });
  const staleRel = evaluateRelease({
    snapshot, campaign, localFiles: files, remoteFiles: files,
    contractReport, collabReport: pendingCollab, opsResponses: okOps
  });
  const laggingSeal = createReleaseSeal({
    releaseReport: staleRel, collabReport: pendingCollab,
    contractReport, snapshot, campaign, fileManifest: files, remoteSha: '439bc28'
  });
  const r = detectDrift({ ...base, board: ready.board, receipts: ready.receipts,
    collabReport: ready.collab, releaseReport: staleRel, seal: laggingSeal });
  assert.equal(r.status, 'STALE');
  assert.ok(r.drifts.includes('RELEASE_STALE'), JSON.stringify(r.drifts));
  assert.ok(r.drifts.includes('STALE_SEAL'), JSON.stringify(r.drifts));
  assert.ok(r.actions.some(a => a.includes('重算 M10 发布就绪报告')));
  const rel = evaluateRelease({
    snapshot, campaign, localFiles: files, remoteFiles: files,
    contractReport, collabReport: ready.collab, opsResponses: okOps
  });
  const s = createReleaseSeal({ releaseReport: rel, collabReport: ready.collab,
    contractReport, snapshot, campaign, fileManifest: files, remoteSha: '439bc28' });
  const body = { ...s, attestation: 'HOLD_NOT_ATTESTED' };
  delete body.sealDigest;
  const staleSeal = { ...body, sealDigest: sealDigestOf(body) };
  const r2 = detectDrift({ ...base, board: ready.board, receipts: ready.receipts,
    collabReport: ready.collab, releaseReport: rel, seal: staleSeal });
  assert.ok(r2.drifts.includes('ATTESTATION_STALE'), JSON.stringify(r2.drifts));
});

check('6. 回执链前进但协作报告未更新 → COLLAB_REPORT_STALE', () => {
  const extended = receipts.slice();
  const last = extended[extended.length - 1];
  const stable = v => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
  };
  const newRec = { seq: extended.length + 1, prev: last.hash, boardDigest: board.boardDigest,
    taskId: 'A-M8-CONTRACT', actor: 'B', action: 'ACCEPT', note: '补齐 A 端验收', evidence: [] };
  const rec = { ...newRec, hash: hash128(COLLAB_VERSION + '|' + stable(newRec)) };
  extended.push(rec);
  assert.equal(verifyReceiptChain(extended, board.boardDigest).ok, true);
  const r = detectDrift({ ...base, receipts: extended });
  assert.ok(r.drifts.includes('COLLAB_REPORT_STALE'), JSON.stringify(r.drifts));
  assert.equal(r.status, 'STALE');
});

check('7. 远端前进与契约漂移一律检出', () => {
  const remote = detectDrift({ ...base, remoteSha: 'abcdef12' });
  assert.equal(remote.status, 'STALE');
  assert.ok(remote.drifts.includes('REMOTE_AHEAD'));
  const { reportDigest, ...body } = contractReport;
  const drifted = { ...body, status: 'BLOCK', reasons: ['VERSION_DRIFT'] };
  const badContract = { ...drifted, reportDigest: contractDigestOf(drifted) };
  const cr = detectDrift({ ...base, contractReport: badContract });
  assert.equal(cr.status, 'DRIFT_BLOCK');
  assert.ok(cr.blockers.includes('M8:CONTRACT_DRIFT:BLOCK'));
});

check('8. 报告篡改与非法回执链阻断', () => {
  const r = detectDrift(base);
  assert.equal(verifyDriftReport({ ...r, status: r.status === 'IN_SYNC' ? 'AWAITING' : 'IN_SYNC' }).ok, false);
  assert.equal(verifyDriftReport(null).ok, false);
  const broken = detectDrift({ ...base, receipts: receipts.map((x, i) => i === 0 ? { ...x, hash: '0'.repeat(32) } : x) });
  assert.equal(broken.status, 'DRIFT_BLOCK');
  assert.ok(broken.blockers.includes('M9:CHAIN_INVALID'));
});

check('9. Markdown 渲染与待办合规', () => {
  const r = detectDrift(base);
  const md = renderDriftMarkdown(r);
  assert.ok(md.includes('**' + r.status + '**') && md.includes(r.driftDigest));
  if (r.status === 'AWAITING') assert.ok(md.includes('不得由 A 代签'));
  assert.throws(() => renderDriftMarkdown({ ...r, driftDigest: '0'.repeat(32) }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('src', 'collabDrift.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`LOOM-0 M13: ${passed}/10 全绿`);
