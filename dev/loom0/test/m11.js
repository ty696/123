/* LOOM-0 M11 门禁：双端并发变更归属仲裁与契约同步义务 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MERGE_VERSION, digestOf, planMerge, verifyMergeReport, renderMergeMarkdown
} from '../src/collabMerge.js';
import { verifyTask } from '../src/collab.js';

let passed = 0;
function check(name, fn) {
  assert.ok(typeof name === 'string' && name.length > 0);
  fn();
  passed++;
  console.log('  PASS  ' + name);
}

console.log('LOOM-0 M11 · 双端并发变更归属仲裁');

check('1. 版本与摘要确定性', () => {
  assert.equal(MERGE_VERSION, 'loom0-collab-merge-1.0.0');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
});

check('2. 单端归属内变更自动放行', () => {
  const r = planMerge({
    localChanged: ['src/collab.js', 'handoff/tasks.json'],
    remoteChanged: ['server/http.js', 'src/contract.js', 'test/m8.js', '.data/snapshot.json', 'data/campaign.json'],
    localSha: '0c62c5e', remoteSha: '7e9af17'
  });
  assert.equal(r.status, 'CLEAN', JSON.stringify(r.blockers));
  assert.equal(r.counts.autoMerge, 7);
  assert.equal(r.counts.conflicts, 0);
  assert.equal(r.counts.violations, 0);
  assert.equal(r.counts.obligations, 0);
  assert.equal(verifyMergeReport(r).ok, true);
});

check('3. 越权访问一律 BLOCK 并指明撤销侧', () => {
  const r = planMerge({ localChanged: ['server/http.js'], remoteChanged: ['src/snapshot.js'] });
  assert.equal(r.status, 'BLOCK');
  assert.equal(r.violations.length, 2);
  assert.ok(r.blockers.includes('OWNERSHIP_VIOLATION:A:server/http.js'));
  assert.ok(r.blockers.includes('OWNERSHIP_VIOLATION:B:src/snapshot.js'));
  assert.equal(r.violations.find(v => v.path === 'server/http.js').suggestedOwner, undefined);
  assert.equal(r.violations[0].owner, 'B');
});

check('4. 同路径对撞不静默覆盖', () => {
  const shared = planMerge({ localChanged: ['data/m3-balance.json'], remoteChanged: ['data/m3-balance.json'] });
  assert.equal(shared.status, 'BLOCK');
  assert.equal(shared.conflicts[0].kind, 'CONFLICT_SHARED');
  assert.equal(shared.conflicts[0].suggestedOwner, 'A');
  const owned = planMerge({ localChanged: ['src/contract.js'], remoteChanged: ['src/contract.js'] });
  assert.equal(owned.conflicts[0].kind, 'CONFLICT_BOTH_MODIFIED');
  assert.equal(owned.conflicts[0].suggestedOwner, 'A');
});

check('5. 双边同内容改动视为一致', () => {
  const sha = 'a'.repeat(64);
  const r = planMerge({ localChanged: { 'data/m3-balance.json': sha }, remoteChanged: { 'data/m3-balance.json': sha } });
  assert.equal(r.status, 'CLEAN');
  assert.equal(r.autoMerge[0].via, 'IDENTICAL');
});

check('6. §12 规则 1：契约同步义务检查', () => {
  const missing = planMerge({ localChanged: ['src/collab.js'], remoteChanged: ['server/http.js'] });
  assert.equal(missing.status, 'BLOCK');
  assert.ok(missing.blockers.includes('CONTRACT_SYNC_REQUIRED:B'));
  assert.deepEqual(missing.obligations[0].targets, ['src/contract.js', 'test/m8.js', 'test/api.js']);
  const synced = planMerge({ localChanged: ['src/collab.js'], remoteChanged: ['server/http.js', 'src/contract.js', 'test/m8.js', 'test/api.js'] });
  assert.equal(synced.status, 'CLEAN', JSON.stringify(synced.blockers));
  assert.equal(synced.counts.obligations, 0);
  const localServer = planMerge({ localChanged: ['server/http.js'], remoteChanged: ['handoff/tasks.json'] });
  assert.ok(localServer.blockers.includes('CONTRACT_SYNC_REQUIRED:A'));
});

check('7. 真实对端提交 7e9af17 变更回放 → CLEAN', () => {
  const r = planMerge({
    localChanged: ['src/collab.js', 'test/m9.js', 'handoff/协作纪要.md'],
    remoteChanged: ['server/http.js', 'src/contract.js', 'test/m8.js', 'test/api.js'],
    remoteSha: '7e9af17'
  });
  assert.equal(r.status, 'CLEAN', JSON.stringify(r.blockers));
  assert.equal(r.remoteSha, '7e9af17');
  assert.equal(r.counts.autoMerge, 7);
});

check('8. 与 M9 归属规则一致性核验', () => {
  const r = planMerge({ localChanged: ['src/releaseGate.js', 'M11-验收报告.md'], remoteChanged: ['.data/state.json', 'data/campaign.json'] });
  assert.equal(r.status, 'CLEAN');
  for (const x of r.autoMerge) {
    const owner = x.owner;
    const task = owner === 'A'
      ? { id: 'T', owner: 'A', title: 'A', scope: [x.path], acceptance: ['x'], status: 'OPEN' }
      : { id: 'T', owner: 'B', title: 'B', scope: [x.path], acceptance: ['x'], status: 'OPEN' };
    assert.equal(verifyTask(task).ok, true, 'M9 归属与 M11 仲裁不一致: ' + x.path);
  }
});

check('9. 报告篡改拦截与 Markdown 渲染', () => {
  const r = planMerge({ localChanged: ['src/collab.js'], remoteChanged: ['server/http.js'] });
  assert.equal(verifyMergeReport({ ...r, status: 'CLEAN' }).ok, false);
  assert.equal(verifyMergeReport(null).ok, false);
  const md = renderMergeMarkdown(r);
  assert.ok(md.includes('**BLOCK**') && md.includes(r.mergeDigest) && md.includes('CONTRACT_SYNC_REQUIRED:B'));
  assert.throws(() => renderMergeMarkdown({ ...r, mergeDigest: '0'.repeat(32) }));
  assert.throws(() => planMerge({ localChanged: ['../etc/passwd'] }));
});

check('10. 静态合规扫描', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('src', 'collabMerge.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`LOOM-0 M11: ${passed}/10 全绿`);
