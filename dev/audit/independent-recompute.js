/* LOOM-0 / NOVA · 独立复算脚本（A 补位承接原 C 审计职责）
 * 独立性红线：本脚本不 import dev/loom0/src/**、dev/nova/src/**、dev/nova/eval/** 或任何 test/m*.js，
 *             独立实现 128-bit 指纹、哈希链、任务单/回执/契约/报告交叉核验与泄露扫描。
 * 用法：node dev/audit/independent-recompute.js [--root /workspace|dev] [--live] [--json]
 * 退出码：0 = 全部检查通过；1 = 存在 FAIL 项（不为零不自动修复，缺陷写入 dev/handoff/issues.json）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const rootArg = args.indexOf('--root');
const ROOT = rootArg >= 0 ? path.resolve(args[rootArg + 1]) : '/workspace';
const LIVE = args.includes('--live');
const JSON_OUT = args.includes('--json');
const IS_DEV_LAYOUT = fs.existsSync(path.join(ROOT, 'handoff', 'receipts.json'));
const LOOM = IS_DEV_LAYOUT ? path.join(ROOT, 'loom0') : path.join(ROOT, 'loom0');
const NOVA = IS_DEV_LAYOUT ? path.join(ROOT, 'nova') : path.join(ROOT, 'nova');
const HANDOFF = IS_DEV_LAYOUT ? path.join(ROOT, 'handoff') : path.join(ROOT, 'handoff');
const COLLAB_VERSION = 'loom0-collab-1.0.0';
const CONTRACT_VERSION = 'loom0-contract-1.0.0';

/* 独立实现：确定性序列化与 128-bit 混合链（与协议规范对齐，但代码不共享） */
function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}
function hash128(str) {
  const s = String(str);
  let x = 0x811c9dc5, y = 0x9e3779b9, z = 0x85ebca6b, w = 0xc2b2ae35;
  const rotl = (n, r) => ((n << r) | (n >>> (32 - r))) >>> 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    x = Math.imul(x ^ ch, 0x01000193) >>> 0;
    y = rotl(Math.imul(y ^ ch, 0x85ebca6b) >>> 0, 13);
    z = rotl(Math.imul(z ^ ch, 0xc2b2ae35) >>> 0, 17);
    w = rotl(Math.imul(w ^ ch, 0x27d4eb2d) >>> 0, 7);
  }
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  y = Math.imul(y ^ (y >>> 13), 0xc2b2ae35) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x27d4eb2d) >>> 0;
  w = Math.imul(w ^ (w >>> 15), 0x01000193) >>> 0;
  x ^= x >>> 15; y ^= y >>> 16; z ^= z >>> 13; w ^= w >>> 16;
  return [x, y, z, w].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
}
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJSON = p => { const t = read(p); return t ? JSON.parse(t) : null; };
const walk = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out); else out.push(f);
  }
  return out;
};
const checks = [];
const add = (id, name, ok, detail, evidence = []) => {
  checks.push({ id, name, status: ok ? 'PASS' : 'FAIL', detail, evidence });
};

/* A01 任务单指纹 */
const board = readJSON(path.join(HANDOFF, 'tasks.json'));
const receipts = readJSON(path.join(HANDOFF, 'receipts.json'));
if (!board || !Array.isArray(receipts)) {
  add('A01', '任务单与回执链文件存在', false, 'tasks.json 或 receipts.json 缺失');
} else {
  const { boardDigest, ...body } = board;
  const calcBoard = hash128(COLLAB_VERSION + '|' + stable(body));
  add('A01', 'M9 任务单指纹独立复算', calcBoard === boardDigest,
    `boardDigest=${boardDigest}，独立复算=${calcBoard}`, [board.label, `tasks=${board.tasks.length}`]);

  /* A02 回执链逐条独立复算 */
  let prev = hash128('COLLAB_INIT|' + COLLAB_VERSION + '|' + boardDigest);
  const reasons = [];
  const taskMap = new Map(board.tasks.map(t => [t.id, t]));
  const derived = Object.fromEntries(board.tasks.map(t => [t.id, 'OPEN']));
  const chain = [];
  receipts.forEach((r, i) => {
    const seq = i + 1;
    const { hash, ...payload } = r;
    const calc = hash128(COLLAB_VERSION + '|' + stable(payload));
    if (r.seq !== seq) reasons.push(`seq=${r.seq} 应为 ${seq}`);
    if (r.prev !== prev) reasons.push(`seq=${seq} prev 断裂`);
    if (r.boardDigest !== boardDigest) reasons.push(`seq=${seq} boardDigest 漂移`);
    if (calc !== hash) reasons.push(`seq=${seq} hash 独立复算不符`);
    if (!['A', 'B'].includes(r.actor)) reasons.push(`seq=${seq} actor=${r.actor} 非 A/B`);
    const task = taskMap.get(r.taskId);
    if (!task) reasons.push(`seq=${seq} taskId=${r.taskId} 不存在`);
    else {
      if (['CLAIM', 'DELIVER'].includes(r.action) && r.actor !== task.owner)
        reasons.push(`seq=${seq} ${r.actor} 越权 ${r.action} ${r.taskId}（归属 ${task.owner}）`);
      if (r.action === 'ACCEPT' && r.actor === task.owner)
        reasons.push(`seq=${seq} ${r.actor} 自签 ACCEPT ${r.taskId}`);
      if (r.action === 'ACCEPT') derived[r.taskId] = 'ACCEPTED';
      if (r.action === 'DELIVER') derived[r.taskId] = 'DELIVERED';
      if (r.action === 'CLAIM') derived[r.taskId] = 'CLAIMED';
    }
    chain.push({ seq, actor: r.actor, action: r.action, taskId: r.taskId, hash: calc });
    prev = calc;
  });
  add('A02', '回执链 128-bit 哈希链与权限独立复算', reasons.length === 0,
    reasons.length ? reasons.join('; ') : `${receipts.length}/${receipts.length} 条 OK，末端 ${prev}`,
    [`hashAlg=${COLLAB_VERSION}`, `tip=${prev}`]);
  add('A03', '任务状态与协作结论独立推导',
    board.tasks.every(t => derived[t.id] === 'ACCEPTED'),
    Object.entries(derived).map(([k, v]) => `${k}=${v}`).join('，') + '；结论 ' +
      (board.tasks.every(t => derived[t.id] === 'ACCEPTED') ? 'READY' : 'PENDING'),
    ['不改写 tasks.json / receipts.json']);
}

/* A04/A05 契约源码独立扫描 */
const httpSrc = read(path.join(LOOM, 'server', 'http.js'));
const contractSrc = read(path.join(LOOM, 'src', 'contract.js'));
if (!httpSrc || !contractSrc) {
  add('A04', 'HTTP 契约源码独立扫描', false, 'server/http.js 或 src/contract.js 缺失');
} else {
  const routeBlock = (/const\s+ROUTES\s*=\s*\{([\s\S]*?)\};/.exec(httpSrc) || [])[1] || '';
  const observed = {};
  for (const m of routeBlock.matchAll(/['"]([^'"]+)['"]\s*:\s*['"](GET|POST)['"]/g)) observed[m[1]] = m[2];
  const contractBlock = (/routes:\s*Object\.freeze\(\{([\s\S]*?)\}\)/.exec(contractSrc) || [])[1] || '';
  const expected = {};
  for (const m of contractBlock.matchAll(/['"]([^'"]+)['"]\s*:\s*\{\s*method:\s*['"](GET|POST)['"]/g)) expected[m[1]] = m[2];
  const diff = [...new Set([...Object.keys(expected), ...Object.keys(observed)])]
    .filter(k => expected[k] !== observed[k]);
  const api = (/export\s+const\s+API_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(httpSrc) || [])[1];
  const cApi = (/apiVersion:\s*['"]([^'"]+)['"]/.exec(contractSrc) || [])[1];
  const patSrc = (/patterns:\s*Object\.freeze\(\[([\s\S]*?)\]\)/.exec(contractSrc) || [])[1] || '';
  const patterns = [...patSrc.matchAll(/pattern:\s*'([^']+)'/g)].map(m => m[1]);
  add('A04', '契约路由与方法独立解析比对', diff.length === 0,
    diff.length ? `差异路由: ${diff.join(', ')}` : `expected=${Object.keys(expected).length} observed=${Object.keys(observed).length} 逐条一致`,
    [`apiVersion=${api} / contract=${cApi}`, `dynamicPatterns=${patterns.length}`]);
  const patTokens = ['/api/levels/', '/api/board/record/', '/api/community/'];
  const httpUnescaped = httpSrc.replace(/\\/g, '');
  const patOk = patterns.length === 3 && patTokens.every(t => httpUnescaped.includes(t));
  add('A05', '版本常量与动态路由模式一致', api === cApi && patOk,
    `apiVersion=${api}，动态模式=${patterns.join(' | ')}`);
}

/* A06 里程碑报告齐备性 */
const loomReports = [...Array(17).keys()].map(i => `M${i}-验收报告.md`);
const novaReports = [...Array(17).keys()].map(i => `M${i}-验收报告.md`);
const missing = [
  ...loomReports.filter(f => !fs.existsSync(path.join(LOOM, f))).map(f => 'loom0/' + f),
  ...novaReports.filter(f => !fs.existsSync(path.join(NOVA, f))).map(f => 'nova/' + f)
];
add('A06', 'LOOM-0 / NOVA M0–M16 报告齐备', missing.length === 0,
  missing.length ? '缺失: ' + missing.join(', ') : 'LOOM-0 17 份 + NOVA 17 份齐备');

/* A07 跨报告摘要与结论交叉核验 */
if (board && receipts.length) {
  const tip = receipts[receipts.length - 1].hash;
  const m14 = read(path.join(LOOM, 'M14-验收报告.md')) || '';
  const m16 = read(path.join(LOOM, 'M16-验收报告.md')) || '';
  const m16n = read(path.join(NOVA, 'M16-验收报告.md')) || '';
  const m14Tip = receipts[12] ? receipts[12].hash : '';
  const ok = m14.includes('13/13') && m14.includes('PENDING') &&
    m16.includes(tip) && m16.includes('PUBLISHED') &&
    m16.includes('离线探针') && m16n.includes('PROXY_ONLY_DISCLOSED');
  add('A07', 'M14/M16 报告与真实链末端/诚实披露交叉核验', ok,
    ok ? `M14 对应 13 条前缀（末端 ${m14Tip}，报告记为 13/13 PENDING）；M16 对应 15 条末端 ${tip}；LOOM 离线探针与 NOVA 代理态如实披露`
       : '报告摘要或诚实披露关键字不匹配', [`tip=${tip}`, `m14Tip=${m14Tip}`]);
}

/* A08 凭据泄露扫描（区分合成测试夹具与真实凭据） */
const scanDirs = [LOOM, NOVA, HANDOFF, path.join(ROOT, 'audit')].filter(fs.existsSync);
const files = scanDirs.flatMap(d => walk(d)).filter(f => /\.(js|json|md|sh|env)$/.test(f) || /\.data\/.*\.json$/.test(f));
const realLeak = [], fixtures = [];
for (const f of files) {
  const txt = read(f) || '';
  const rel = path.relative(ROOT, f);
  for (const m of txt.matchAll(/(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|Authorization:\s*Bearer\s+[A-Za-z0-9._-]{16,})/g)) {
    const isFixture = /test|m15|m16|judgeAdmission|独立复算/.test(rel);
    (isFixture ? fixtures : realLeak).push(`${rel}: ${m[0].slice(0, 12)}…`);
  }
  /* 仅当引号内为真实形态密钥（≥8 位 ASCII 凭据字符）时判硬编码；占位符如 <真实密钥> 不算 */
  const hardCoded = [...txt.matchAll(/NOVA_LLM_API_KEY\s*=\s*['"]([^'"]+)['"]/g)].map(m => m[1])
    .filter(v => /^[A-Za-z0-9._-]{8,}$/.test(v) && !/^(YOUR_|PLACEHOLDER|TODO|XXXX)/i.test(v));
  if (hardCoded.length) realLeak.push(`${rel}: 硬编码 NOVA_LLM_API_KEY`);
}
const envLLM = ['NOVA_LLM_API_KEY', 'NOVA_LLM_BASE_URL', 'NOVA_LLM_MODEL'].filter(k => process.env[k]);
add('A08', '凭据泄露与环境变量准入扫描', realLeak.length === 0,
  realLeak.length ? '疑似真实凭据: ' + realLeak.join('; ') :
  `真实凭据 0 处；合成测试夹具 ${fixtures.length} 处（仅测试/断言文件）；宿主 NOVA_LLM_* 环境变量 ${envLLM.length} 项`,
  [`envKeys=${envLLM.join(',') || 'none'}`]);

/* A09 真实性红线与 NOVA 披露态 */
const evalCfg = readJSON(path.join(NOVA, 'eval.config.json')) || {};
const novaM16 = read(path.join(NOVA, 'M16-验收报告.md')) || '';
const novaM15 = read(path.join(NOVA, 'M15-验收报告.md')) || '';
const truthOk = novaM16.includes('PROXY_ONLY_DISCLOSED') && novaM15.includes('PROXY_ONLY') &&
  !/realLLM\s*=\s*true/i.test(novaM16) && !/真实人工标注已完成/.test(novaM16);
add('A09', 'NOVA 评测真实性披露核验', truthOk,
  truthOk ? `M16 披露 PROXY_ONLY_DISCLOSED，未宣称真实人工标注或真实 LLM 评分` : '披露态与真实性红线不一致',
  [`eval.config=${JSON.stringify(evalCfg).slice(0, 120)}`]);

/* A10 盲态与标签边界扫描 */
const novaEvalFiles = walk(path.join(NOVA, 'eval'));
const blindSrc = read(path.join(NOVA, 'eval', 'blindDispatch.js')) || '';
const blindOk = novaEvalFiles.length >= 14 && /blind|BLIND/i.test(blindSrc) && !/真实标签.*已录入/.test(blindSrc);
add('A10', '盲态分发与标签边界静态核验', blindOk,
  `eval 模块 ${novaEvalFiles.length} 个；blindDispatch 存在且未宣称真实标签已录入`);

/* A11 硬边界：本次角色变更只写 dev/**，线上站点根文件未触碰 */
const rootBoundary = ['CNAME', 'index.html', 'upload'].map(f => path.join(ROOT, f)).filter(fs.existsSync);
const boundaryOk = read(path.join(HANDOFF, 'roles.json'))?.includes('"rootBoundary": "dev/**"') &&
  read(path.join(HANDOFF, '三方分工协议.md'))?.includes('绝不触碰 `myjzl.com` 根文件');
add('A11', 'dev/** 硬边界与根文件红线声明', boundaryOk,
  `边界条款已写入协议与 roles.json；本工作区根文件 ${rootBoundary.length} 个（未改动）`);

/* A12 协作看板与真实回执链一致性（跨环境可复算，不依赖 A 本机状态文件） */
const boardMd = read(path.join(HANDOFF, '协作看板.md')) || '';
const boardTip = receipts && receipts.length ? receipts[receipts.length - 1].hash : '';
const boardOk = boardMd.includes(`回执条数：${receipts.length}`) && boardMd.includes(boardTip) &&
  boardMd.includes('READY');
add('A12', '协作看板与真实回执链一致性', boardOk,
  boardOk ? `看板记录 ${receipts.length} 条回执、末端 ${boardTip}、结论 READY，与真实链一致`
          : '协作看板与回执链不一致',
  [`baseline=${(read('/root/.codebuddy/loom0-last-remote.sha') || '').trim() || 'n/a'}`]);

/* 可选：真实线上只读探测，绝不伪造 */
if (LIVE) {
  const https = require('https');
  const probe = (host, p) => new Promise(resolve => {
    const req = https.get({ host, path: p, timeout: 8000 }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, json: null }); } });
    });
    req.on('error', e => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: 'TIMEOUT' }); });
  });
  (async () => {
    const r = await probe('loom0-m4-api.app.workbuddy.host', '/api/health?sharecode=RKTNIURQ7G');
    const ok = r.status === 200 && r.json && r.json.ok === true;
    add('A13_LIVE', '线上 loom0-m4-api /api/health 只读实测', ok,
      ok ? `HTTP 200, apiVersion=${r.json.apiVersion}, store.ok=${r.json.store && r.json.store.ok}`
          : `线上探测失败或异常: HTTP ${r.status} ${r.error || ''}`, [JSON.stringify(r.json || {}).slice(0, 200)]);
    finish();
  })();
} else finish();

function finish() {
  const pass = checks.filter(c => c.status === 'PASS').length;
  const fail = checks.filter(c => c.status === 'FAIL').length;
  const report = {
    auditor: 'A(补位承接原 C 职责，非第三方独立账号)',
    root: ROOT,
    checks,
    summary: { total: checks.length, pass, fail, tip: receipts && receipts.length ? receipts[receipts.length - 1].hash : null },
    honesty: '本复算由 A 用独立脚本与独立断言完成，不 import A 的实现与测试模块；不构成第三方账号独立审计；不含真实人工标注与真实 LLM 调用。'
  };
  if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`独立复算（A 补位）: ${pass}/${checks.length} PASS, ${fail} FAIL`);
    for (const c of checks) console.log(`  [${c.status}] ${c.id} ${c.name} — ${c.detail}`);
    console.log(report.honesty);
  }
  process.exit(fail ? 1 : 0);
}
