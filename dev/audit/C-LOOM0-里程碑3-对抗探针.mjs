/* C-LOOM0 M3 对抗探针（T-18）：分享码篡改 / 发布接口 / UGC 边界 / 子路径与 SW
 * 纪律：隔离实例（系统临时目录数据目录，不触碰仓库内 .data）；只读测试；不修改仓库文件。
 * 复现：node dev/audit/C-LOOM0-里程碑3-对抗探针.mjs
 */
import { startServer } from '../loom0/server/index.js';
import { createCustomLevel, encodeLevelShare, decodeLevelShare } from '../loom0/src/editor.js';
import { hash128 } from '../loom0/src/fingerprint.js';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const PLAY = join(REPO, 'games', 'loom0', 'play');
const KERNEL = join(REPO, 'games', 'loom0', 'kernel');

let pass = 0, fail = 0;
const t = (name, cond, detail = '') => {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : ''));
};

/* ── 分享码构造辅助（重算校验位＝把篡改包装成“作者自己重新签发”） ── */
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
}
const sign = (inner) => { const body = stable(inner); return b64(body) + '.' + hash128(body).slice(0, 12); };
const errOf = (fn) => { try { fn(); return null; } catch (e) { return String(e && e.message || e); } };
const noLeak = (msg) => !/\n\s+at |node:internal|file:|[A-Za-z]:\\|\/repo\//.test(String(msg));

const baseLevel = createCustomLevel({
  n: 2, gateSet: ['H', 'S', 'CNOT'],
  referenceInstrs: [{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'S', q: 1 }],
  slack: { gates: 1, coherence: 1, depth: 1 }, name: '对抗测试关', seed: 'ugc'
});
const code = encodeLevelShare(baseLevel);
const [body, tag] = code.split('.');
const inner = JSON.parse(unb64(body));
console.log(`合法分享码：${code.length} 字符，levelId=${baseLevel.id}，par=${baseLevel.proof.reference.metrics.gates}`);

/* ── 一、分享码对抗（内核 decodeLevelShare） ── */
console.log('\n[一] 分享码篡改 → 内核必须拒绝（错误提示不泄露堆栈/路径）');
const dOk = decodeLevelShare(code);
t('合法码可解码且关卡 id 一致', dOk.id === baseLevel.id && dOk.n === 2);

const eTag = errOf(() => decodeLevelShare(body + '.' + '0'.repeat(12)));
t('篡改校验位', !!eTag, eTag);
const flipAt = body.length > 10 ? 8 : 2;
const eBody = errOf(() => decodeLevelShare(body.slice(0, flipAt) + (body[flipAt] === 'A' ? 'B' : 'A') + body.slice(flipAt + 1) + '.' + tag));
t('篡改正文（未重算校验位）', !!eBody, eBody);
const eChar = errOf(() => decodeLevelShare(code + '%'));
t('尾部附加非法字符', !!eChar, eChar);
const eSpace = errOf(() => decodeLevelShare(code.replace('.', '. ')));
t('正文中掺入空格', !!eSpace, eSpace);
t('错误提示不泄露堆栈/路径', [eTag, eBody, eChar, eSpace].every(noLeak));

const eVer = errOf(() => decodeLevelShare(sign({ ...inner, v: 2 })));
t('版本号篡改（v=2，重算校验位）', eVer === '分享码版本不支持', eVer);
const eRv = errOf(() => decodeLevelShare(sign({ ...inner, rv: 'forged-rule' })));
t('规则版本篡改（rv 伪造）', eRv === '规则版本不匹配', eRv);
const eGate = errOf(() => decodeLevelShare(sign({ ...inner, ref: ['T:0'] })));
t('参考解含门集外门（T）', !!eGate, eGate);
const eCnotSame = errOf(() => decodeLevelShare(sign({ ...inner, ref: ['C:0:0'] })));
t('参考解 CNOT 同位 (c=t)', !!eCnotSame, eCnotSame);
const eQ = errOf(() => decodeLevelShare(sign({ ...inner, ref: ['H:9'] })));
t('参考解比特越界 (H:9)', !!eQ, eQ);
const eNsmall = errOf(() => decodeLevelShare(sign({ ...inner, n: 1, gateSet: ['H'], ref: ['H:0'] })));
t('比特数低于下限 (n=1)', !!eNsmall, eNsmall);
const eNbig = errOf(() => decodeLevelShare(sign({ ...inner, n: 9, ref: ['H:0'] })));
t('比特数超上限 (n=9)', !!eNbig, eNbig);
const eNeg = errOf(() => decodeLevelShare(sign({ ...inner, budget: { ...inner.budget, maxGates: -3 } })));
t('预算为负（maxGates=-3）', !!eNeg, eNeg);
const eGs = errOf(() => decodeLevelShare(sign({ ...inner, gateSet: [], ref: ['H:0'] })));
t('门集为空', !!eGs, eGs);

/* 重算校验位后的语义边界（校验位是无密钥校验和，不是签名：重算＝作者重新签发） */
const reSignedHuge = decodeLevelShare(sign({ ...inner, budget: { maxGates: 1e9, coherence: 1e9, maxDepth: 1e9 } }));
console.log('   [观察] 重算校验位后预算 maxGates=1e9 解码结果：accepted，budget.maxGates=' + reSignedHuge.budget.maxGates);
const reSignedOver = decodeLevelShare(sign({ ...inner, budget: { ...inner.budget, maxGates: 1 } }));
console.log('   [观察] 重算校验位后预算 maxGates=1（低于参考解 par）解码结果：accepted，budget.maxGates=' + reSignedOver.budget.maxGates);
const reSignedRef400 = decodeLevelShare(sign({ ...inner, ref: Array.from({ length: 400 }, () => 'H:0') }));
console.log('   [观察] 重算校验位后参考解 400 道门解码结果：accepted，n=' + reSignedRef400.n + '，ref.length=' + reSignedRef400.proof.reference.instrs.length);
const reSignedName = decodeLevelShare(sign({ ...inner, name: '<img onerror=alert(1)>' }));
console.log('   [观察] 重算校验位后关卡名含 HTML 解码结果：accepted，name=' + JSON.stringify(reSignedName.name));
const eLong = decodeLevelShare(sign({ ...inner, ref: Array.from({ length: 400 }, () => 'H:0') }));
t('重算后超长参考解仍被内核接受属设计边界（客户端 MAX_REF=24 仅界面约束）', !!eLong, '见报告观察项');

/* ── 二、发布接口对抗（隔离实例） ── */
console.log('\n[二] 发布接口对抗（/api/community/publish，隔离实例）');
const DATA = mkdtempSync(join(tmpdir(), 'loom0-t18-'));
const inst = await startServer({ port: 0, dataDir: DATA, boardMode: 'campaign', writeLimit: 1000, quiet: true });
const B = `http://127.0.0.1:${inst.port}`;
const post = async (p, b) => {
  const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  let j = null; try { j = await r.json(); } catch (e) { void e; }
  return { http: r.status, j };
};
const get = async (p) => (await fetch(B + p)).json();

const okPub = await post('/api/community/publish', { code, author: '验收员C', title: '对抗测试关', tags: ['入门', '对称'] });
t('合法发布 → 201 且落库 publishId=ugc-*', okPub.http === 201 && okPub.j.ok && /^ugc-[0-9a-f]{12}$/.test(okPub.j.record.publishId), 'publishId=' + okPub.j?.record?.publishId);
const pubId = okPub.j?.record?.publishId;

const dup = await post('/api/community/publish', { code, author: '验收员C', title: '对抗测试关', tags: ['入门', '对称'] });
t('重复发布 → 409 DUPLICATE', dup.http === 409 && (dup.j.reason === 'DUPLICATE' || dup.j.code === 'DUPLICATE'), 'http=' + dup.http + ' code=' + dup.j?.code);

const tamperedCode = body + '.' + '0'.repeat(12);
const badCode = await post('/api/community/publish', { code: tamperedCode, author: 'x', title: 't' });
t('篡改校验位发布 → 400 FAIL_CODE', badCode.http === 400 && badCode.j.reason === 'FAIL_CODE', 'detail=' + badCode.j?.detail);
const shortCode = await post('/api/community/publish', { code: 'abc.def', author: 'x', title: 't' });
t('过短分享码 → 400 FAIL_CODE', shortCode.http === 400 && shortCode.j.reason === 'FAIL_CODE', 'detail=' + shortCode.j?.detail);
const illCode = await post('/api/community/publish', { code: code + '<>', author: 'x', title: 't' });
t('分享码含非法字符 → 400 FAIL_CODE', illCode.http === 400 && illCode.j.reason === 'FAIL_CODE', 'detail=' + illCode.j?.detail);
const hugeCode = await post('/api/community/publish', { code: 'A'.repeat(3000) + '.' + tag, author: 'x', title: 't' });
t('超长分享码（3000 字符）→ 400 FAIL_CODE', hugeCode.http === 400 && hugeCode.j.reason === 'FAIL_CODE', 'detail=' + hugeCode.j?.detail);
const verCode = await post('/api/community/publish', { code: sign({ ...inner, v: 2 }), author: 'x', title: 't' });
t('版本号伪造发布 → 400 FAIL_CODE', verCode.http === 400 && verCode.j.reason === 'FAIL_CODE', 'detail=' + verCode.j?.detail);

const badAuthor1 = await post('/api/community/publish', { code, author: '<script>', title: 't' });
t('作者含尖括号 → 400 FAIL_CODE', badAuthor1.http === 400 && badAuthor1.j.reason === 'FAIL_CODE', 'detail=' + badAuthor1.j?.detail);
const badAuthor2 = await post('/api/community/publish', { code, author: 'a\nb', title: 't' });
t('作者含控制字符 → 400 FAIL_CODE', badAuthor2.http === 400 && badAuthor2.j.reason === 'FAIL_CODE', 'detail=' + badAuthor2.j?.detail);
const badAuthor3 = await post('/api/community/publish', { code, author: 'a'.repeat(25), title: 't' });
t('作者超长（25）→ 400 FAIL_CODE', badAuthor3.http === 400 && badAuthor3.j.reason === 'FAIL_CODE', 'detail=' + badAuthor3.j?.detail);
const badAuthor4 = await post('/api/community/publish', { code, author: '   ', title: 't' });
t('作者空白 → 400 FAIL_CODE', badAuthor4.http === 400 && badAuthor4.j.reason === 'FAIL_CODE', 'detail=' + badAuthor4.j?.detail);
const badTitle1 = await post('/api/community/publish', { code, author: 'a', title: 't'.repeat(41) });
t('标题超长（41）→ 400 FAIL_CODE', badTitle1.http === 400 && badTitle1.j.reason === 'FAIL_CODE', 'detail=' + badTitle1.j?.detail);
const badTitle2 = await post('/api/community/publish', { code, author: 'a', title: '<b>标题</b>' });
t('标题含尖括号 → 400 FAIL_CODE', badTitle2.http === 400 && badTitle2.j.reason === 'FAIL_CODE', 'detail=' + badTitle2.j?.detail);
const badTags1 = await post('/api/community/publish', { code, author: 'a', title: 't', tags: ['1', '2', '3', '4', '5', '6'] });
t('标签超过 5 个 → 400 FAIL_CODE', badTags1.http === 400 && badTags1.j.reason === 'FAIL_CODE', 'detail=' + badTags1.j?.detail);
const badTags2 = await post('/api/community/publish', { code, author: 'a', title: 't', tags: ['t'.repeat(13)] });
t('单个标签超长（13）→ 400 FAIL_CODE', badTags2.http === 400 && badTags2.j.reason === 'FAIL_CODE', 'detail=' + badTags2.j?.detail);
const badTags3 = await post('/api/community/publish', { code, author: 'a', title: 't', tags: ['<x>'] });
t('标签含尖括号 → 400 FAIL_CODE', badTags3.http === 400 && badTags3.j.reason === 'FAIL_CODE', 'detail=' + badTags3.j?.detail);
const badTags4 = await post('/api/community/publish', { code, author: 'a', title: 't', tags: 'not-an-array' });
t('标签非数组 → 400 FAIL_CODE', badTags4.http === 400 && badTags4.j.reason === 'FAIL_CODE', 'detail=' + badTags4.j?.detail);

const browse = await get('/api/community?limit=50');
const after = await get('/api/community/verify');
t('所有非法发布均未写入记录（总数仍为 1）', browse.total === 1 && after.ok === true && after.checked === 1, 'total=' + browse.total + ' verify=' + JSON.stringify(after));
t('列表不泄露分享码正文（items 无 code 字段）', browse.items.every(it => !('code' in it)));
const detail = await get('/api/community/' + pubId);
t('按 publishId 取详情可取回 code 且可解码', detail.ok && decodeLevelShare(detail.record.code).id === baseLevel.id);

/* ── 三、UGC 边界：不进入主线榜 / 关卡池 ├─ */
console.log('\n[三] UGC 边界（隔离实例）');
const top = await get('/api/board/top?limit=50');
t('UGC 发布不产生榜单记录', top.ok && top.count === 0);
const lvls = await get('/api/levels');
t('UGC 不进入主线关卡池', lvls.ok && lvls.items.every(l => l.id !== baseLevel.id) && !lvls.items.some(l => String(l.id).startsWith('ugc-')));
const boardUgc = await post('/api/board/submit', { playerId: 'c-audit', levelId: baseLevel.id, instrs: [{ g: 'H', q: 0 }] });
t('以 UGC levelId 提交榜单 → 400 FAIL_LEVEL_HASH', boardUgc.http === 400 && boardUgc.j.reason === 'FAIL_LEVEL_HASH', 'reason=' + boardUgc.j?.reason);

/* 发布后全库复核 + 重启持久化 */
const verify1 = await get('/api/community/verify');
t('发布后社区全库复核 ok（checked=1）', verify1.ok === true && verify1.checked === 1);
await new Promise(r => inst.server.close(r));
const inst2 = await startServer({ port: 0, dataDir: DATA, boardMode: 'campaign', writeLimit: 1000, quiet: true });
const B2 = `http://127.0.0.1:${inst2.port}`;
const afterRestart = await (await fetch(B2 + '/api/community/verify')).json();
const health2 = await (await fetch(B2 + '/api/health')).json();
t('重启后社区记录仍在且复核 ok', afterRestart.ok === true && afterRestart.checked === 1 && health2.store.community.records === 1);
await new Promise(r => inst2.server.close(r));

/* 社区落盘篡改 → fail-closed 隔离（对应 local-api 同源逻辑的 Node 侧） */
{
  const cpath = join(DATA, 'community.json');
  const raw = JSON.parse(readFileSync(cpath, 'utf8'));
  const arr = raw.records || raw.community || raw;
  arr[0].title = '被篡改的标题';
  const { writeFileSync } = await import('node:fs');
  writeFileSync(cpath, JSON.stringify(raw));
  const inst3 = await startServer({ port: 0, dataDir: DATA, boardMode: 'campaign', writeLimit: 1000, quiet: true });
  const B3 = `http://127.0.0.1:${inst3.port}`;
  const h3 = await (await fetch(B3 + '/api/health')).json();
  const v3 = await (await fetch(B3 + '/api/community/verify')).json();
  const b3 = await (await fetch(B3 + '/api/community?limit=50')).json();
  t('落盘社区记录被篡改 → 启动隔离（recovery 含 FAIL_COMMUNITY_INTEGRITY）且坏记录不服务',
    h3.store.community.records === 0 && JSON.stringify(h3.store.recovery || []).includes('FAIL_COMMUNITY_INTEGRITY') && b3.total === 0,
    'recovery=' + JSON.stringify(h3.store.recovery || []));
  t('隔离后全库复核 ok（空库）', v3.ok === true && v3.checked === 0);
  await new Promise(r => inst3.server.close(r));
}

/* ── 四、限流 429 ── */
console.log('\n[四] 发布限流（隔离实例，writeLimit=2）');
{
  const DATA2 = mkdtempSync(join(tmpdir(), 'loom0-t18-rl-'));
  const rl = await startServer({ port: 0, dataDir: DATA2, boardMode: 'campaign', writeLimit: 2, quiet: true });
  const BR = `http://127.0.0.1:${rl.port}`;
  const call = async (b) => {
    const r = await fetch(BR + '/api/community/publish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { http: r.status, j: await r.json(), retry: r.headers.get('retry-after') };
  };
  const r1 = await call({ code, author: 'rl', title: '限流测试' });
  const r2 = await call({ code, author: 'rl', title: '限流测试' });
  const r3 = await call({ code, author: 'rl', title: '限流测试' });
  const cnt = await (await fetch(BR + '/api/community?limit=50')).json();
  t('前 2 次写入放行（201 + 409）', r1.http === 201 && r2.http === 409, `r1=${r1.http} r2=${r2.http}`);
  t('第 3 次写入 → 429 RATE_LIMITED 且带 Retry-After', r3.http === 429 && r3.j.code === 'RATE_LIMITED' && r3.retry === '60', `http=${r3.http} retry=${r3.retry}`);
  t('限流拒绝不产生新记录（仍为 1）', cnt.total === 1, 'total=' + cnt.total);
  await new Promise(r => rl.server.close(r));
}

/* ── 五、静态子路径 / SW / 客户端 UGC 边界（源码与模块加载） ── */
console.log('\n[五] 静态子路径 / SW / 客户端 UGC 边界');
const wsStatic = readFileSync(join(PLAY, 'workshop.js'), 'utf8');
t('静态版 workshop.js 以相对路径 ../kernel/editor.js 导入内核', wsStatic.includes("from '../kernel/editor.js'"));
t('子路径文件齐全（games/loom0/play/workshop.js + games/loom0/kernel/editor.js）',
  existsSync(join(PLAY, 'workshop.js')) && existsSync(join(KERNEL, 'editor.js')));
const wsMod = await import(new URL('../../games/loom0/play/workshop.js', import.meta.url).href);
const psBad = wsMod.parseShare(body + '.' + '0'.repeat(12));
t('静态版 parseShare 对篡改码返回 ok=false 且提示无堆栈', psBad.ok === false && noLeak(psBad.error), 'error=' + psBad.error);
const psLong = wsMod.parseShare('A'.repeat(50000) + '.' + tag);
t('静态版 parseShare 对 5 万字符超长码返回 ok=false（不崩溃/无堆栈）', psLong.ok === false && noLeak(psLong.error), 'error=' + String(psLong.error).slice(0, 60));
const psOk = wsMod.parseShare(code);
t('静态版 parseShare 对合法码 ok=true', psOk.ok === true && psOk.level.id === baseLevel.id);

const swStatic = readFileSync(join(PLAY, 'sw.js'), 'utf8');
const swNode = readFileSync(join(REPO, 'dev', 'loom0', 'server', 'static', 'play', 'sw.js'), 'utf8');
t('静态 SW 缓存版本独立：loom0-play-static-v1（Node 版为 loom0-play-v4）',
  swStatic.includes("CACHE_VERSION = 'loom0-play-static-v1'") && swNode.includes("CACHE_VERSION = 'loom0-play-v4'"));
t('静态 SW 首行拦截非 GET（不缓存 POST 响应）', swStatic.includes("if (req.method !== 'GET') return;"));
t('静态 SW 仅缓存同源请求（不跨作用域）', swStatic.includes('url.origin !== self.location.origin'));
t('静态 SW 作用域相对推导（兼容 /games/loom0/play/ 子路径）', swStatic.includes("new URL('./', self.location.href)"));
const pre = swStatic.match(/PRECACHE\s*=\s*\[([\s\S]*?)\]/);
const preCount = pre ? (pre[1].match(/'(\.\.?\/)/g) || []).length : 0;
t('静态 SW 预缓存清单 31 项（含 workshop.js / local-api.js / campaign.json）',
  preCount === 31 && pre[1].includes('./workshop.js') && pre[1].includes('./local-api.js') && pre[1].includes('../data/campaign.json'), 'count=' + preCount);

const appJs = readFileSync(join(PLAY, 'app.js'), 'utf8');
t('客户端：UGC 通关不计进度/星数（cur.custom 分支 saved=null）', /cur\.custom\)\s*\{\s*\/\* 自制关卡不计入主线进度\/星数/.test(appJs));
t('客户端：UGC 结算弹窗不渲染「写入排行榜」按钮', /isCustom\s*\?\s*'<div class="r-submit"><span class="submit-out">自制关卡（UGC）不计入主线进度、星数与排行榜<\/span><\/div>'/.test(appJs));
t('客户端：社区试玩强制经 parseShare 解码（playShareCode）', /async function playCommunity[\s\S]*?playShareCode\(res\.data\.record\.code\)/.test(appJs));

const camp = JSON.parse(readFileSync(join(REPO, 'dev', 'loom0', 'data', 'campaign.json'), 'utf8'));
t('主线关卡池 30 关且全部为数字 id（无 UGC 混入）', camp.levels.length === 30 && camp.levels.every(l => Number.isInteger(l.id)));

console.log(`\n== 汇总：PASS ${pass} / FAIL ${fail} ==`);
process.exit(fail ? 1 : 0);
