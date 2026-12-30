/* LOOM-0 M15 门禁 · 跨端能力清单与契约同步义务核销 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CAPABILITY_VERSION, digestOf, auditCapabilityLedger,
  verifyCapabilityLedgerReport, renderCapabilityLedgerMarkdown
} from '../src/capabilityLedger.js';
import { observeContract, auditContract, digestOf as contractDigestOf } from '../src/contract.js';
import { auditCollaboration, verifyAuditReport, digestOf as collabDigestOf } from '../src/collab.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

/* 真实本地采集：LOOM-0 契约审计 + 协作回执 + NOVA 对端合并后的路由与文件 */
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

const novaHttp = fs.readFileSync(path.resolve('../nova/server/http.js'), 'utf8');
const novaRouteBlock = novaHttp.slice(novaHttp.indexOf('const ROUTES = {'), novaHttp.indexOf('const allowed = ROUTES[p]'));
const observedRoutes = [...novaRouteBlock.matchAll(/'(\/api\/[^']+)'\s*:/g)].map(m => m[1]);
const exists = p => fs.existsSync(p) || fs.existsSync(path.resolve('../nova', p));
const syncedPaths = [
  'server/llmProvider.js', 'server/http.js', 'server/index.js',
  'server/llmProvider.test.js', 'server/static/index.html',
  'src/contract.js', 'test/m8.js'
].filter(exists);

const capabilities = [
  {
    id: 'NOVA-PINNED-LLM-JUDGE', owner: 'B', apiVersion: '1.2.0-llm1',
    routes: ['/api/judge/status', '/api/judge/assess'],
    codePaths: ['server/llmProvider.js', 'server/http.js', 'server/index.js'],
    testPaths: ['server/llmProvider.test.js'],
    evidence: ['合并对端 0b22143', 'llmProvider.test.js 7/7', '凭据未配置：未发起真实模型调用'],
    realLLM: false
  },
  {
    id: 'LOOM0-HTTP-CONTRACT', owner: 'A', apiVersion: '1.1.0-m7',
    routes: [], codePaths: ['src/contract.js'], testPaths: ['test/m8.js'],
    evidence: ['M8 真实 server 源码审计 PASS']
  }
];
const base = { capabilities, contractReport, collabReport, syncedPaths, observedRoutes };

check('1. 真实双端能力核销 → IN_SYNC，明确未配置真实模型凭据', () => {
  assert.equal(contractReport.status, 'PASS', JSON.stringify(contractReport.reasons));
  assert.ok(['PENDING', 'READY'].includes(collabReport.status), JSON.stringify(collabReport.reasons));
  assert.equal(verifyAuditReport(collabReport).ok, true);
  assert.ok(observedRoutes.includes('/api/judge/status') && observedRoutes.includes('/api/judge/assess'));
  assert.equal(syncedPaths.length, 7);
  const r = auditCapabilityLedger(base);
  assert.equal(r.version, CAPABILITY_VERSION);
  assert.equal(r.status, 'IN_SYNC', JSON.stringify(r.blockers));
  assert.equal(r.capabilityCount, 2);
  assert.equal(r.routeCount, 2);
  assert.equal(r.capabilitiesByOwner.B, 1);
  assert.equal(r.items.find(x => x.id === 'NOVA-PINNED-LLM-JUDGE').realLLM, false);
  assert.equal(r.obligations.length, 0);
  assert.equal(verifyCapabilityLedgerReport(r).ok, true);
  assert.ok(renderCapabilityLedgerMarkdown(r).includes('**IN_SYNC**'));
});

check('2. 对端提交未合并（缺路径）→ UNSYNCED_PATH 与待核销义务', () => {
  const r = auditCapabilityLedger({ ...base, syncedPaths: syncedPaths.filter(p => p !== 'server/llmProvider.js') });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('UNSYNCED_PATH:NOVA-PINNED-LLM-JUDGE:server/llmProvider.js'));
  assert.ok(r.obligations.some(o => o.kind === 'SYNC_PATH' && o.path === 'server/llmProvider.js'));
  assert.equal(r.items.find(x => x.id === 'NOVA-PINNED-LLM-JUDGE').status, 'PENDING');
  assert.equal(r.items.find(x => x.id === 'LOOM0-HTTP-CONTRACT').status, 'SYNCED');
});

check('3. 声明路由在服务端不可观测 → ROUTE_NOT_OBSERVED', () => {
  const r = auditCapabilityLedger({ ...base, observedRoutes: observedRoutes.filter(p => p !== '/api/judge/assess') });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('ROUTE_NOT_OBSERVED:NOVA-PINNED-LLM-JUDGE:/api/judge/assess'));
});

check('4. 契约或协作报告阻断 / 篡改 → 能力清单拒绝核销', () => {
  const cb = { ...contractReport, status: 'BLOCK', reasons: ['VERSION_DRIFT'] };
  delete cb.reportDigest;
  const badContract = auditCapabilityLedger({ ...base, contractReport: { ...cb, reportDigest: contractDigestOf(cb) } });
  assert.ok(badContract.blockers.some(x => x.startsWith('CONTRACT_BLOCK:')));
  const ab = { ...collabReport, status: 'BLOCK' };
  delete ab.auditDigest;
  const badCollab = auditCapabilityLedger({ ...base, collabReport: { ...ab, auditDigest: collabDigestOf(ab) } });
  assert.ok(badCollab.blockers.includes('COLLAB_BLOCK:'));
  const tampered = auditCapabilityLedger(base);
  assert.equal(verifyCapabilityLedgerReport({ ...tampered, capabilityCount: 9 }).reason, 'FAIL_LEDGER_TAMPER');
  assert.ok(auditCapabilityLedger({ ...base, contractReport: { ...contractReport, status: 'WARN' } })
    .blockers.includes('CONTRACT_INVALID:FAIL_REPORT_TAMPER'));
});

check('5. 伪造真实 LLM 能力声明 → FAKE_REAL_LLM_CAPABILITY', () => {
  const r = auditCapabilityLedger({
    ...base,
    capabilities: [{ ...capabilities[0], realLLM: true, evidence: [] }]
  });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('FAKE_REAL_LLM_CAPABILITY:NOVA-PINNED-LLM-JUDGE'));
});

check('6. 重复能力 / 非法归属 / 闸门失败阻断', () => {
  const r = auditCapabilityLedger({
    ...base,
    capabilities: [...capabilities, { ...capabilities[0] }],
    gates: { parity: 'FAIL' }
  });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('DUPLICATE_CAPABILITY:NOVA-PINNED-LLM-JUDGE'));
  assert.ok(r.blockers.includes('FAIL_GATE:parity'));
});

check('7. 确定性与摘要稳定性', () => {
  const r1 = auditCapabilityLedger(base);
  const r2 = auditCapabilityLedger(base);
  assert.equal(r1.ledgerDigest, r2.ledgerDigest);
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(verifyCapabilityLedgerReport({ ...r1, status: 'IN_SYNC', capabilityCount: 9 }).reason, 'FAIL_LEDGER_TAMPER');
});

console.log('M15 LOOM-0 ' + passed + '/7');
