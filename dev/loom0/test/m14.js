/* LOOM-0 M14 门禁 · 协作回执链逐步重放与最小放行路径 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  REPLAY_VERSION, digestOf, replayCollaboration, verifyReplayReport, renderReplayMarkdown
} from '../src/collabReplay.js';
import { createTaskBoard, createReceiptChain, auditCollaboration } from '../src/collab.js';

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

const tasksPath = path.resolve('../handoff/tasks.json');
const receiptsPath = path.resolve('../handoff/receipts.json');
const board = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
const receipts = JSON.parse(fs.readFileSync(receiptsPath, 'utf8'));

check('1. 真实任务单 + 真实回执逐步回放', () => {
  const r = replayCollaboration({ board, receipts });
  const count = receipts.length;
  assert.equal(r.version, REPLAY_VERSION);
  assert.equal(r.status, r.finalStatus === 'READY' ? 'PASS' : 'INCOMPLETE', JSON.stringify(r.blockers));
  assert.equal(r.finalStatus, count === 15 ? 'READY' : 'PENDING');
  assert.equal(r.receiptCount, count);
  assert.equal(r.stepCount, count);
  assert.ok(r.steps.every(s => s.verdict === 'OK'), JSON.stringify(r.steps.filter(s => s.verdict !== 'OK')));
  assert.equal(r.steps[0].seq, 1);
  assert.equal(r.steps[count - 1].seq, count);
  assert.equal(r.steps[count - 1].receiptTip, r.receiptTip);
  assert.equal(r.auditDigest, auditCollaboration({ board, receipts }).auditDigest);
  assert.equal(verifyReplayReport(r).ok, true);
});

check('2. 最小放行路径只含 B 端对 A 端两项的 ACCEPT，不代签', () => {
  const full = replayCollaboration({ board, receipts });
  assert.equal(full.pendingActions.length, receipts.length === 15 ? 0 : 2);
  const prefix = receipts.slice(0, 13);
  const r = replayCollaboration({ board, receipts: prefix });
  assert.equal(r.pendingActions.length, 2);
  assert.deepEqual(r.pendingActions.map(a => a.taskId).sort(), ['A-M8-CONTRACT', 'A-M9-COLLAB']);
  assert.ok(r.pendingActions.every(a => a.actor === 'B' && a.action === 'ACCEPT'));
  assert.equal(r.pendingActions.find(a => a.taskId === 'A-M8-CONTRACT').status, 'READY');
  assert.deepEqual(r.pendingActions.find(a => a.taskId === 'A-M9-COLLAB').waitingOn, ['A-M8-CONTRACT']);
  assert.ok(r.pendingActions.every(a => !prefix.some(x => x.taskId === a.taskId && x.actor === 'B' && x.action === 'ACCEPT')));
  if (receipts.length === 15) {
    const tail = receipts.slice(13);
    assert.deepEqual(tail.map(x => x.taskId), ['A-M8-CONTRACT', 'A-M9-COLLAB']);
    assert.ok(tail.every(x => x.actor === 'B' && x.action === 'ACCEPT'));
  }
});

check('3. 全签收回放 → PASS 且无待办', () => {
  const b = createTaskBoard([
    { id: 'A-1', owner: 'A', title: 'A', scope: ['src/collab.js'], acceptance: ['x'], status: 'OPEN' },
    { id: 'B-1', owner: 'B', title: 'B', scope: ['server/http.js'], acceptance: ['x'], dependsOn: ['A-1'], status: 'OPEN' }
  ], { label: '全签收回放' });
  const c = createReceiptChain(b.boardDigest);
  c.append({ taskId: 'A-1', actor: 'A', action: 'CLAIM' });
  c.append({ taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['x'] });
  c.append({ taskId: 'A-1', actor: 'B', action: 'ACCEPT' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'CLAIM' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'DELIVER', evidence: ['x'] });
  c.append({ taskId: 'B-1', actor: 'A', action: 'ACCEPT' });
  const r = replayCollaboration({ board: b, receipts: c.records(), gates: { parity: 'PASS', contract: 'PASS' } });
  assert.equal(r.status, 'PASS', JSON.stringify(r.blockers));
  assert.equal(r.finalStatus, 'READY');
  assert.equal(r.pendingActions.length, 0);
  assert.equal(r.steps.length, 6);
  assert.ok(r.steps.every(s => s.verdict === 'OK'));
  const md = renderReplayMarkdown(b, r);
  assert.ok(md.includes('**PASS**') && md.includes('无待办'));
});

check('4. 越权回执（A 代签 B 端 DELIVER）→ ILLEGAL_TRANSITION 阻断', () => {
  const b = createTaskBoard([
    { id: 'A-1', owner: 'A', title: 'A', scope: ['src/collab.js'], acceptance: ['x'], status: 'OPEN' },
    { id: 'B-1', owner: 'B', title: 'B', scope: ['server/http.js'], acceptance: ['x'], status: 'OPEN' }
  ], { label: '越权测试' });
  const c = createReceiptChain(b.boardDigest);
  c.append({ taskId: 'B-1', actor: 'A', action: 'CLAIM' });
  c.append({ taskId: 'B-1', actor: 'A', action: 'DELIVER', evidence: ['x'] });
  const r = replayCollaboration({ board: b, receipts: c.records() });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.some(x => x.startsWith('ILLEGAL_TRANSITION@1:UNAUTHORIZED_EXECUTION:A:B-1')), JSON.stringify(r.blockers));
});

check('5. 回执链哈希篡改 → FAIL_CHAIN 且不产出伪轨迹', () => {
  const bad = receipts.map((r, i) => i === 4 ? { ...r, note: r.note + '!' } : r);
  const r = replayCollaboration({ board, receipts: bad });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers[0].startsWith('FAIL_CHAIN:'));
  assert.equal(r.stepCount, 0);
  assert.equal(r.pendingActions.length, 0);
});

check('6. 状态回退 / 闸门失败被检出', () => {
  const b = createTaskBoard([
    { id: 'A-1', owner: 'A', title: 'A', scope: ['src/collab.js'], acceptance: ['x'], status: 'OPEN' },
    { id: 'B-1', owner: 'B', title: 'B', scope: ['server/http.js'], acceptance: ['x'], status: 'OPEN' }
  ], { label: '闸门测试' });
  const c = createReceiptChain(b.boardDigest);
  c.append({ taskId: 'A-1', actor: 'A', action: 'CLAIM' });
  c.append({ taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['x'] });
  c.append({ taskId: 'A-1', actor: 'B', action: 'ACCEPT' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'CLAIM' });
  c.append({ taskId: 'B-1', actor: 'B', action: 'DELIVER', evidence: ['x'] });
  c.append({ taskId: 'B-1', actor: 'A', action: 'ACCEPT' });
  const r = replayCollaboration({ board: b, receipts: c.records(), gates: { contract: 'FAIL' } });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.blockers.includes('FAIL_GATE:contract'));
});

check('7. 回放报告防篡改与确定性', () => {
  const r1 = replayCollaboration({ board, receipts });
  const r2 = replayCollaboration({ board, receipts });
  assert.equal(r1.replayDigest, r2.replayDigest);
  assert.equal(verifyReplayReport({ ...r1, status: r1.status === 'PASS' ? 'INCOMPLETE' : 'PASS' }).reason, 'FAIL_REPLAY_TAMPER');
  assert.equal(verifyReplayReport({ ...r1, stepCount: 99 }).reason, 'FAIL_REPLAY_TAMPER');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.ok(renderReplayMarkdown(board, r1).includes('最小放行动作'));
});

console.log('M14 LOOM-0 ' + passed + '/7');
