/* C-LOOM0 可玩版 T-14 对抗探针：起隔离实例（数据目录在 repo 外），逐项攻击 /api/board/submit
 * 纪律：只读测试 + 独立数据目录，不触碰仓库内 .data；结论供对抗验收报告引用。
 */
import { startServer } from '../loom0/server/index.js';
import campaignJson from '../loom0/data/campaign.json' with { type: 'json' };
import { exactBFS } from '../loom0/src/solver.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'loom0-t14-'));
const { server, port } = await startServer({
  port: 0, dataDir: DATA, boardMode: 'campaign', writeLimit: 1000, quiet: true
});
const B = `http://127.0.0.1:${port}`;
const j = (r) => r.json();
const post = (path, body) => fetch(B + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(j);
const get = (path) => fetch(B + path).then(j);

const results = [];
const t = (name, cond, detail = '') => {
  results.push({ name, verdict: cond ? 'REJECTED_OK' : '!!UNEXPECTED!!', detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : ''));
};

const lv1 = campaignJson.levels[0];
console.log(`level1: id=${lv1.id} n=${lv1.n} gates=[${lv1.gateSet}] budget=${JSON.stringify(lv1.budget)}`);
const sol = exactBFS({ n: lv1.n, targetKey: lv1.targetKey, gateSet: [...lv1.gateSet], maxDepth: 14 });
console.log('solver ok=' + sol.provenOptimal + ' gates=' + (sol.solution ? sol.solution.length : '-'));
if (!sol.solution) { console.log('SOLVER_FAILED', sol); process.exit(1); }
const instrs = sol.solution;

/* 0) 合法基线 */
const base = await post('/api/board/submit', { playerId: 'c-audit', levelId: lv1.id, instrs });
t('合法提交应 201', base.ok === true, 'seq=' + base.record?.seq);
console.log('   record.seq=%j digest=%s', base.record?.seq, String(base.record?.digest).slice(0, 12));

/* 1) 伪造 claimed 指标 */
t('伪造 gates 指标', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs, claimed: { gates: 99 } })).reason === 'CLAIM_MISMATCH');
t('伪造 fingerprint', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs, claimed: { fingerprint: 'deadbeef' } })).reason === 'CLAIM_MISMATCH');
t('伪造 score', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs, claimed: { score: 99999 } })).reason === 'CLAIM_MISMATCH');
t('伪造 depth', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs, claimed: { depth: 0 } })).reason === 'CLAIM_MISMATCH');

/* 2) 伪造关卡体 / 关卡 id */
const badLevel = structuredClone(lv1); badLevel.targetKey = 'forged';
t('伪造关卡体', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, level: badLevel, instrs })).reason === 'FAIL_LEVEL_HASH');
t('关卡 id 不在池中', (await post('/api/board/submit', { playerId: 'x', levelId: 99999, instrs })).reason === 'FAIL_LEVEL_HASH');
const lv2 = campaignJson.levels[1];
console.log('lv2: id=%j n=%j target=%s budget=%j gates=%j', lv2.id, lv2.n, String(lv2.targetKey).slice(0, 20), lv2.budget, lv2.gateSet);
const sol2 = exactBFS({ n: lv2.n, targetKey: lv2.targetKey, gateSet: [...lv2.gateSet], maxDepth: 14 });
{
  const r = await post('/api/board/submit', { playerId: 'x', levelId: lv2.id, instrs });
  const legit = sol2.solution && sol2.solution.length === instrs.length && JSON.stringify(sol2.solution) === JSON.stringify(instrs);
  console.log('   cross-level -> ok=%s reason=%j (lv2 最优解==lv1 解法? %s)', r.ok, r.reason ?? r.detail, legit);
  t('跨关提交仅当重放证明达成目标时才接受（内核裁决为准）', r.ok === legit);
}

/* 3) 每日挑战伪造 */
t('伪造 challenge 摘要', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, date: '2026-12-31', challenge: { date: '2026-12-31', checksum: 'forged' }, instrs })).reason === 'FAIL_DAILY');
t('date+challenge 缺失时服务端绑定每日关卡', (() => {
  // date 提供但无 challenge：canonicalBoardPayload 会复算挑战 → expectedLevel 变为每日关卡 → levelId 不符应拒
  return post('/api/board/submit', { playerId: 'x', levelId: lv1.id, date: '2026-12-31', instrs }).then(r => r.ok === false);
})());

/* 4) 边界：门集外 / CNOT / 超预算 / 空与超长 */
t('门集外门', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs: [...instrs, { g: 'T', q: 0 }] })).ok === false);
t('CNOT c===t', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs: [{ g: 'CNOT', c: 0, t: 0 }] })).ok === false);
t('CNOT 越界', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs: [{ g: 'CNOT', c: 99, t: 0 }] })).ok === false);
t('空指令序列', (await post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs: [] })).reason === 'FAIL_SOLUTION');
t('超预算解（恒等填充 H×4，目标态达成但门数 1+4>4）', (() => {
  const padded = [...instrs.map(x => structuredClone(x)), { g: 'H', q: 0 }, { g: 'H', q: 0 }, { g: 'H', q: 0 }, { g: 'H', q: 0 }];
  return post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs: padded }).then(r => { console.log('   padded gates=' + padded.length + ' -> ' + (r.reason || 'ACCEPTED?seq=' + r.record?.seq)); return r.ok === false; });
})());
t('超长序列 300 条', (() => {
  const long = Array.from({ length: 300 }, (_, i) => ({ g: lv1.gateSet[0], q: 0 }));
  return post('/api/board/submit', { playerId: 'x', levelId: lv1.id, instrs: long }).then(r => r.ok === false);
})());

/* 5) playerId 卫生 */
t('playerId 控制字符', (await post('/api/board/submit', { playerId: 'a\nb', levelId: lv1.id, instrs })).reason === 'FAIL_PLAYER');
t('playerId 超长', (await post('/api/board/submit', { playerId: 'p'.repeat(41), levelId: lv1.id, instrs })).reason === 'FAIL_PLAYER');
t('playerId 带尖括号', (await post('/api/board/submit', { playerId: '<script>', levelId: lv1.id, instrs })).reason === 'FAIL_PLAYER');

/* 6) seq 完整性与记录可寻址 */
const top = await get('/api/board/top?limit=50');
console.log('top count=' + top.count + ' seqs=' + JSON.stringify(top.items.map(r => r.seq)));
const rec1 = await get('/api/board/record/1');
console.log('record/1 ok=' + rec1.ok + ' seq=' + rec1.record?.seq);

/* 7) 持久化一致性：重启后 digest/verifyAll 是否仍闭合 */
await new Promise(r => server.close(r));
const { startServer: restart } = await import('../loom0/server/index.js');
const inst2 = await restart({ port: 0, dataDir: DATA, boardMode: 'campaign', writeLimit: 1000, quiet: true });
const B2 = `http://127.0.0.1:${inst2.port}`;
const health = await fetch(B2 + '/api/health').then(j);
console.log('重启后 integrity: ' + JSON.stringify(health.store.board.integrity));
const v = await fetch(B2 + '/api/board/verify').then(j);
console.log('重启后 verifyAll: ok=' + v.ok + ' checked=' + v.checked + ' bad=' + JSON.stringify(v.bad));
await new Promise(r => inst2.server.close(r));

/* 8) T-16 篡改检出闭环：落盘改分 → 重启 → 全榜复核必须检出 */
const { readFileSync, writeFileSync } = await import('node:fs');
const boardPath = join(DATA, 'board.json');
const raw = JSON.parse(readFileSync(boardPath, 'utf8'));
const rows = raw.records || raw.rows || raw;
rows[0].score += 1; // 直接篡改已落盘记录的分数
writeFileSync(boardPath, JSON.stringify(raw));
const inst3 = await restart({ port: 0, dataDir: DATA, boardMode: 'campaign', writeLimit: 1000, quiet: true });
const B3 = `http://127.0.0.1:${inst3.port}`;
const tamper = await fetch(B3 + '/api/board/verify').then(j);
const health3 = await fetch(B3 + '/api/health').then(j);
const { readdirSync } = await import('node:fs');
const quarantined = readdirSync(DATA).some(f => f.includes('quarantine'));
console.log('篡改后 verifyAll: ok=' + tamper.ok + ' rows=' + health3.store.board.rows);
console.log('recovery=' + JSON.stringify(health3.store.recovery));
console.log('隔离文件存在=' + quarantined);
t('篡改落盘记录被检出并隔离（fail-closed：坏文件不入服务 + 隔离留痕）',
  health3.store.board.rows === 0 && (health3.store.recovery || []).some(r => String(r.reason).includes('FAIL_BOARD_INTEGRITY')) && quarantined);
await new Promise(r => inst3.server.close(r));

const fails = results.filter(r => !r.verdict.startsWith('REJECTED_OK')).length;
console.log(`\n=== SUMMARY: ${results.length} attacks, ${fails} unexpected ===`);
process.exit(fails ? 1 : 0);
