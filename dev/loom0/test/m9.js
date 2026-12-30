/* LOOM-0 M9 门禁：双端协作任务单、回执链与归属边界审计 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  COLLAB_VERSION, ownerOfPath, verifyTask, createTaskBoard, verifyTaskBoard,
  createReceiptChain, verifyReceiptChain, verifyReceiptAuthority, taskState,
  auditCollaboration, verifyAuditReport, renderBoardMarkdown
} from '../src/collab.js';

let passed = 0;
function check(name, fn) {
  assert.ok(typeof name === 'string' && name.length > 0);
  fn();
  passed++;
  console.log('  PASS  ' + name);
}

const T = (id, owner, scope, dependsOn = []) => ({
  id, owner, title: '测试任务 ' + id, scope,
  acceptance: ['验收条件一'], dependsOn, status: 'OPEN'
});
const board = createTaskBoard([
  T('A-1', 'A', ['src/collab.js', 'test/m9.js']),
  T('B-1', 'B', ['server/http.js', '.data/'], ['A-1']),
  T('A-2', 'A', ['src/snapshot.js'], ['A-1', 'B-1'])
], { label: '单元测试任务单', updatedAt: '2026-12-30' });

function receiptsFor(b, handlers = []) {
  const chain = createReceiptChain(b.boardDigest);
  for (const h of handlers) chain.append(h);
  return chain.records();
}

console.log('LOOM-0 M9 · 双端协作任务单与回执协议');

check('1. 版本与归属边界判定', () => {
  assert.equal(COLLAB_VERSION, 'loom0-collab-1.0.0');
  assert.equal(ownerOfPath('src/collab.js'), 'A');
  assert.equal(ownerOfPath('handoff/tasks.json'), 'A');
  assert.equal(ownerOfPath('M9-验收报告.md'), 'A');
  assert.equal(ownerOfPath('server/http.js'), 'B');
  assert.equal(ownerOfPath('.data/snapshot.json'), 'B');
  assert.equal(ownerOfPath('data/campaign.json'), 'B');
  assert.equal(ownerOfPath('data/m3-balance.json'), 'shared');
  assert.equal(ownerOfPath('package.json'), 'shared');
  assert.throws(() => ownerOfPath('../etc/passwd'));
});

check('2. 任务归属、依赖与结构校验', () => {
  assert.equal(verifyTask(T('A-1', 'A', ['src/collab.js'])).ok, true);
  assert.equal(verifyTask(T('A-1', 'A', ['server/http.js'])).reason.startsWith('OWNERSHIP_VIOLATION'), true);
  assert.equal(verifyTask(T('B-1', 'B', ['src/vm.js'])).reason.startsWith('OWNERSHIP_VIOLATION'), true);
  assert.equal(verifyTask(T('X-1', 'BOTH', ['src/collab.js'])).reason, 'BOTH_REQUIRES_TWO_OWNERS');
  assert.equal(verifyTask(T('X-2', 'BOTH', ['src/collab.js', 'server/http.js'])).ok, true);
  assert.equal(verifyTask(T('A-1', 'A', ['src/collab.js'], ['A-1'])).reason, 'SELF_DEPENDENCY');
  assert.equal(verifyTask(null).ok, false);
  assert.throws(() => createTaskBoard([]));
  assert.throws(() => createTaskBoard([T('A-1', 'A', ['src/collab.js']), T('A-1', 'A', ['src/vm.js'])]));
  assert.throws(() => createTaskBoard([T('A-1', 'A', ['src/collab.js'], ['NO-SUCH'])]));
});

check('3. 任务单指纹篡改拦截', () => {
  assert.equal(verifyTaskBoard(board).ok, true);
  assert.equal(verifyTaskBoard({ ...board, boardDigest: '0'.repeat(32) }).ok, false);
  assert.equal(verifyTaskBoard({ ...board, tasks: board.tasks.map((t, i) => i === 0 ? { ...t, title: '改写' } : t) }).ok, false);
  assert.equal(verifyTaskBoard(null).ok, false);
});

check('4. 回执链完整性与任务单绑定', () => {
  const rs = receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['门禁全绿'] }
  ]);
  assert.equal(verifyReceiptChain(rs, board.boardDigest).ok, true);
  assert.equal(verifyReceiptChain(rs, '0'.repeat(32)).ok, false);
  assert.equal(verifyReceiptChain(rs.slice(0, 1), board.boardDigest).ok, true);
  assert.equal(verifyReceiptChain([{ ...rs[0], action: 'ACCEPT' }], board.boardDigest).ok, false);
  assert.equal(verifyReceiptChain([{ ...rs[0], hash: '0'.repeat(32) }], board.boardDigest).ok, false);
  assert.throws(() => createReceiptChain('bad'));
});

check('5. 回执权限与证据硬约束', () => {
  const a1 = board.tasks[0];
  assert.equal(verifyReceiptAuthority(a1, [{ taskId: 'A-1', actor: 'B', action: 'CLAIM' }]).reason, 'UNAUTHORIZED_EXECUTION:B:A-1');
  assert.equal(verifyReceiptAuthority(a1, receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['x'] }
  ])).reason, 'DELIVER_BEFORE_CLAIM:A-1');
  assert.equal(verifyReceiptAuthority(a1, receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' }
  ])).reason, 'DUPLICATE_CLAIM:A-1');
  assert.equal(verifyReceiptAuthority(a1, receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['x'] },
    { taskId: 'A-1', actor: 'A', action: 'ACCEPT' }
  ])).reason, 'SELF_ACCEPT:A:A-1');
  assert.throws(() => createReceiptChain(board.boardDigest).append({ taskId: 'A-1', actor: 'A', action: 'DELIVER' }));
});

check('6. 任务状态机与跨端验收', () => {
  const a1 = board.tasks[0];
  const rs = receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['10/10 全绿'] },
    { taskId: 'A-1', actor: 'B', action: 'ACCEPT', note: '验收通过' }
  ]);
  assert.equal(taskState(a1, rs.slice(0, 1)), 'CLAIMED');
  assert.equal(taskState(a1, rs.slice(0, 2)), 'DELIVERED');
  assert.equal(taskState(a1, rs), 'ACCEPTED');
  assert.equal(verifyReceiptAuthority(a1, rs).ok, true);
  const rejected = receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['x'] },
    { taskId: 'A-1', actor: 'B', action: 'REJECT', note: '证据不足' }
  ]);
  assert.equal(taskState(a1, rejected), 'REJECTED');
});

check('7. 跨端依赖解锁与同端依赖等待', () => {
  const rs = receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['交付'] },
    { taskId: 'B-1', actor: 'B', action: 'CLAIM' },
    { taskId: 'B-1', actor: 'B', action: 'DELIVER', evidence: ['线上实测'] }
  ]);
  const r = auditCollaboration({ board, receipts: rs });
  assert.equal(r.status, 'PENDING', JSON.stringify(r.reasons));
  assert.ok(r.warnings.includes('DEPENDENCY_PENDING:A-2<-A-1'), '同端依赖需 ACCEPTED 才解锁');
  assert.ok(!r.warnings.some(x => x.startsWith('DEPENDENCY_PENDING:B-1<-A-1')), '跨端交付即可解锁下游');
  assert.equal(r.tasks.find(t => t.id === 'A-1').state, 'DELIVERED');
  assert.equal(r.tasks.find(t => t.id === 'B-1').state, 'DELIVERED');
});

check('8. 全部验收 → READY；外部闸门失败 → BLOCK', () => {
  const rs = receiptsFor(board, [
    { taskId: 'A-1', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-1', actor: 'A', action: 'DELIVER', evidence: ['a'] },
    { taskId: 'A-1', actor: 'B', action: 'ACCEPT' },
    { taskId: 'B-1', actor: 'B', action: 'CLAIM' },
    { taskId: 'B-1', actor: 'B', action: 'DELIVER', evidence: ['b'] },
    { taskId: 'B-1', actor: 'A', action: 'ACCEPT' },
    { taskId: 'A-2', actor: 'A', action: 'CLAIM' },
    { taskId: 'A-2', actor: 'A', action: 'DELIVER', evidence: ['c'] },
    { taskId: 'A-2', actor: 'B', action: 'ACCEPT' }
  ]);
  const ok = auditCollaboration({ board, receipts: rs, gates: { parity: 'PASS', contract: 'PASS' } });
  assert.equal(ok.status, 'READY', JSON.stringify(ok.reasons));
  assert.equal(ok.byStatus.ACCEPTED, 3);
  assert.equal(verifyAuditReport(ok).ok, true);
  assert.equal(verifyAuditReport({ ...ok, status: 'BLOCK' }).ok, false);
  const bad = auditCollaboration({ board, receipts: rs, gates: { parity: 'PASS', contract: 'BLOCK' } });
  assert.equal(bad.status, 'BLOCK');
  assert.ok(bad.reasons.includes('FAIL_GATE:contract'));
  assert.equal(auditCollaboration({ board, receipts: [], gates: {} }).status, 'PENDING');
});

check('9. 真实 handoff 任务单与回执链（不伪造对端回执）', () => {
  const realBoard = JSON.parse(fs.readFileSync(path.resolve('../handoff/tasks.json'), 'utf8'));
  const realReceipts = JSON.parse(fs.readFileSync(path.resolve('../handoff/receipts.json'), 'utf8'));
  assert.equal(verifyTaskBoard(realBoard).ok, true);
  assert.equal(verifyReceiptChain(realReceipts, realBoard.boardDigest).ok, true);
  // B 端按协作纪要 §13 追加回执后，仍禁止 A 代签 B 端任务的 CLAIM/DELIVER；A 对 B 交付的 ACCEPT 属合法验收
  assert.ok(realReceipts.every(r => (r.actor === 'A' || r.actor === 'B') &&
    !(r.actor === 'A' && ['CLAIM', 'DELIVER'].includes(r.action) &&
      realBoard.tasks.find(t => t.id === r.taskId)?.owner === 'B')),
    '本端不得代签账号 B 回执');
  const r = auditCollaboration({ board: realBoard, receipts: realReceipts });
  const aStates = r.tasks.filter(t => t.owner === 'A').map(t => t.state);
  const bStates = r.tasks.filter(t => t.owner === 'B').map(t => t.state);
  assert.ok(aStates.every(s => ['OPEN', 'CLAIMED', 'DELIVERED', 'ACCEPTED'].includes(s)), 'A 端状态须由真实回执推导');
  assert.ok(bStates.every(s => ['OPEN', 'CLAIMED', 'DELIVERED', 'ACCEPTED'].includes(s)), 'B 端状态须由真实回执推导');
  assert.equal(r.byStatus.DELIVERED, aStates.filter(s => s === 'DELIVERED').length + bStates.filter(s => s === 'DELIVERED').length);
  assert.equal(r.byStatus.OPEN, 5 - [...aStates, ...bStates].filter(s => s !== 'OPEN').length);
  assert.equal(r.tasks.filter(t => t.owner === 'B').length, 3);
  assert.equal(r.status, r.byStatus.ACCEPTED === 5 && r.reasons.length === 0 ? 'READY' : 'PENDING', JSON.stringify(r.reasons));
  assert.equal(r.warnings.includes('PENDING_RECEIPTS'), r.byStatus.ACCEPTED !== 5);
  assert.equal(verifyAuditReport(r).ok, true);
});

check('10. Markdown 渲染与静态合规扫描', () => {
  const rs = receiptsFor(board, [{ taskId: 'A-1', actor: 'A', action: 'CLAIM' }]);
  const r = auditCollaboration({ board, receipts: rs });
  const md = renderBoardMarkdown(board, r);
  assert.ok(md.includes('**PENDING**') && md.includes(board.boardDigest) && md.includes('等待依赖'));
  assert.throws(() => renderBoardMarkdown({ ...board, boardDigest: '0'.repeat(32) }, r));
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('src', 'collab.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`LOOM-0 M9: ${passed}/10 全绿`);
