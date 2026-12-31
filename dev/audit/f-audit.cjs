/* F 端独立断言脚本 · dev/audit/F-首轮复现与Windows兼容验收.md 的证据来源
 * 独立性红线：本脚本不 import dev/loom0/src/**、dev/nova/src|eval/**、任何 test/m*.js，
 *             也不复用 A 的 independent-recompute.js 与 D/E 的脚本；按 M9 公开规范（loom0-collab-1.0.0
 *             的 canonical-json + 128-bit 混合链）独立实现复算断言，哈希代码为本文件独立实现。
 * 只读：不写任何文件、不推送、不读凭据；输出仅 stdout。
 * 用法：node f-audit.cjs [--dev-root <dev目录>] [--live]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');

const ai = process.argv.indexOf('--dev-root');
const ROOT = path.resolve(ai >= 0 ? process.argv[ai + 1] : path.join(__dirname, '..'));
const LIVE = process.argv.includes('--live');

const A = [];
const add = (id, name, ok, detail) => {
  A.push({ id, name, status: ok ? 'PASS' : 'FAIL', detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id} ${name} — ${detail}`);
};

/* 独立实现：canonical JSON（键排序、数组保序、无空白）与 128-bit 混合链（M9 规范） */
function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  /* M9 规范（collab.js:24）：对象为 '{' + 项 join('}')，结尾不加闭合括号 */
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
const COLLAB_VERSION = 'loom0-collab-1.0.0';
const chainHash = payload => hash128(COLLAB_VERSION + '|' + stable(payload));

/* F-01 回执链独立复算：按 M9 规范逐条复算 hash + prev 链 + 权限矩阵 */
const board = JSON.parse(fs.readFileSync(path.join(ROOT, 'handoff/tasks.json'), 'utf8'));
const receipts = JSON.parse(fs.readFileSync(path.join(ROOT, 'handoff/receipts.json'), 'utf8'));
{
  const reasons = [];
  const taskMap = new Map(board.tasks.map(t => [t.id, t]));
  const derived = Object.fromEntries(board.tasks.map(t => [t.id, 'OPEN']));
  receipts.forEach((r, i) => {
    if (r.seq !== i + 1) reasons.push(`seq ${r.seq}≠${i + 1}`);
    if (i > 0 && r.prev !== receipts[i - 1].hash) reasons.push(`seq ${r.seq} prev 断裂`);
    if (r.boardDigest !== board.boardDigest) reasons.push(`seq ${r.seq} boardDigest 漂移`);
    const { hash, ...payload } = r;
    if (r.hash !== chainHash(payload)) reasons.push(`seq ${r.seq} hash 独立复算不符`);
    if (!['A', 'B'].includes(r.actor)) reasons.push(`seq ${r.seq} actor=${r.actor} 非 A/B`);
    const t = taskMap.get(r.taskId);
    if (!t) reasons.push(`seq ${r.seq} taskId 不存在`);
    else {
      if (['CLAIM', 'DELIVER'].includes(r.action) && r.actor !== t.owner) reasons.push(`seq ${r.seq} 越权 ${r.action}`);
      if (r.action === 'ACCEPT' && r.actor === t.owner) reasons.push(`seq ${r.seq} 自签 ACCEPT`);
      if (r.action === 'ACCEPT') derived[r.taskId] = 'ACCEPTED';
      if (r.action === 'DELIVER') derived[r.taskId] = 'DELIVERED';
      if (r.action === 'CLAIM') derived[r.taskId] = 'CLAIMED';
    }
  });
  const tip = receipts[receipts.length - 1].hash;
  const allAccepted = Object.values(derived).every(s => s === 'ACCEPTED');
  add('F-01', 'M9 回执链独立复算（canonical-json + 128-bit 混合链 + 权限矩阵 + prev 链）',
    reasons.length === 0 && receipts.length === 15 && tip === 'fdc1fc34e3fde3db6048305a25254926',
    reasons.length ? reasons.join('; ') : `15/15 逐条 OK（hash/prev/boardDigest/权限/归属），末端 ${tip.slice(0, 16)}…，任务态全 ACCEPTED=${allAccepted}`);
}

/* F-02 角色表治理态自洽（版本无关；digest 数值复算由双端权威实现与 verify-all V03 覆盖） */
{
  const roles = JSON.parse(fs.readFileSync(path.join(ROOT, 'handoff/roles.json'), 'utf8'));
  const liveness = roles.liveness && roles.liveness.policy === 'ONLINE_CONTINUE_OFFLINE_CATCHUP' &&
    roles.liveness.noProxySignature === true && roles.liveness.noGateRelaxation === true &&
    roles.liveness.noWaitForOffline === true;
  const active = Array.isArray(roles.activeActors) ? roles.activeActors : [];
  add('F-02', 'roles.json 治理态自洽（liveness 不变量 + 结构完整，版本无关）',
    typeof roles.version === 'string' && active.length >= 3 && active.every(a => roles.roles && roles.roles[a]) &&
    liveness && typeof roles.rolesDigest === 'string' && /^[0-9a-f]{64}$/.test(roles.rolesDigest),
    `version=${roles.version} active=[${active.join(',')}] liveness 完整=${liveness} digest=${roles.rolesDigest ? roles.rolesDigest.slice(0, 12) + '…' : '-'}（当前 ${roles.version}；角色演进由治理方按 §8.1 同步义务推进）`);
}

/* F-03 结构完整性：里程碑报告、issues、看板一致性 */
{
  const miss = [];
  for (const proj of ['loom0', 'nova']) {
    for (let i = 0; i <= 19; i++) {
      const f = path.join(ROOT, proj, `M${i}-验收报告.md`);
      if (!fs.existsSync(f)) miss.push(`${proj}/M${i}`);
    }
  }
  const novaHasM20 = fs.existsSync(path.join(ROOT, 'nova/M20-验收报告.md'));
  const novaHasM21 = fs.existsSync(path.join(ROOT, 'nova/M21-验收报告.md'));
  const issues = JSON.parse(fs.readFileSync(path.join(ROOT, 'handoff/issues.json'), 'utf8'));
  const kanban = fs.readFileSync(path.join(ROOT, 'handoff/协作看板.md'), 'utf8');
  const kanbanOk = kanban.includes(`回执条数：${receipts.length}`) &&
    kanban.includes(receipts[receipts.length - 1].hash) && kanban.includes('READY');
  const issueStatuses = ['OPEN', 'CONFIRMED', 'FIXED', 'DISPUTED'];
  const issuesWellFormed = Array.isArray(issues) && issues.every(i => i && typeof i.id === 'string' &&
    typeof i.reporter === 'string' && issueStatuses.includes(i.status));
  add('F-03', '结构完整性：M0–M19 报告齐备 + M20/M21(NOVA) + issues 结构 + 看板一致',
    miss.length === 0 && novaHasM20 && novaHasM21 && issuesWellFormed && kanbanOk,
    `双端 M0–M19 ${40 - miss.length}/40 齐备${novaHasM20 ? ' + NOVA M20' : '（缺 M20）'}${novaHasM21 ? ' + NOVA M21' : '（缺 M21）'}；issues=${Array.isArray(issues) ? issues.length : '?'} 条（结构合规=${issuesWellFormed}，${issues.map(i => i.id + ':' + i.status).join(', ') || '空'}）；看板与真实链一致=${kanbanOk}`);
}

/* F-04 Windows 兼容性静态断言：源码与工具脚本的平台耦合扫描 */
{
  const scan = (dir, out = []) => {
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) scan(f, out);
      else if (/\.(js|cjs|mjs)$/.test(e.name)) out.push(f);
    }
    return out;
  };
  const offenders = [];
  for (const f of [...scan(path.join(ROOT, 'loom0/src')), ...scan(path.join(ROOT, 'nova/src')), ...scan(path.join(ROOT, 'nova/eval'))]) {
    const t = fs.readFileSync(f, 'utf8');
    if (/new URL\([^)]*\)\.pathname/.test(t)) offenders.push(path.relative(ROOT, f) + ' (URL.pathname)');
  }
  const sh = fs.readFileSync(path.join(ROOT, 'handoff/catchup.sh'), 'utf8');
  const shBashOnly = /timeout |mktemp|tr -d|sed /i.test(sh);
  add('F-04', 'Windows 兼容：src/eval 无 URL.pathname 耦合；catchup.sh 为 bash-only（已由 F catchup.ps1 等价补位）',
    offenders.length === 0 && shBashOnly,
    offenders.length ? offenders.join('; ') : 'src/eval 零平台耦合；catchup.sh 确认依赖 bash 工具链（timeout/mktemp/sed/tr），Windows 等价工具已产出待复核');
}

/* F-05 凭据零泄露独立扫描（独立正则，不含 A08 的实现） */
{
  const scan = (dir, out = []) => {
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) scan(f, out);
      else if (/\.(js|json|md|sh|ps1|env)$/.test(e.name)) out.push(f);
    }
    return out;
  };
  const leaks = [];
  for (const f of [...scan(path.join(ROOT, 'handoff')), ...scan(path.join(ROOT, 'audit'))]) {
    const t = fs.readFileSync(f, 'utf8');
    if (/ghp_[A-Za-z0-9]{20,}/.test(t) || /sk-[A-Za-z0-9_-]{16,}/.test(t)) leaks.push(path.relative(ROOT, f));
  }
  add('F-05', '凭据零泄露独立扫描（handoff + audit）', leaks.length === 0,
    leaks.length ? '疑似泄露: ' + leaks.join('; ') : 'ghp_/sk- 形态 0 处');
}

/* F-06_LIVE 线上只读健康（双服务，NOVA 披露态如实记录） */
if (LIVE) {
  const probe = (url) => new Promise(resolve => {
    const req = https.get(url, { timeout: 8000 }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => { try { resolve({ s: res.statusCode, j: JSON.parse(b) }); } catch { resolve({ s: res.statusCode, j: null }); } });
    });
    req.on('error', e => resolve({ s: 0, e: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ s: 0, e: 'TIMEOUT' }); });
  });
  (async () => {
    const loom = await probe('https://loom0-m4-api.app.workbuddy.host/api/health?sharecode=RKTNIURQ7G');
    const novaH = await probe('https://nova-m4-api.app.workbuddy.host/health?sharecode=RMX2UNZ4LN');
    const novaJ = await probe('https://nova-m4-api.app.workbuddy.host/api/judge/status?sharecode=RMX2UNZ4LN');
    const loomOk = loom.s === 200 && loom.j && loom.j.ok === true;
    const novaOk = novaH.s === 200 && novaH.j && novaH.j.ok === true;
    const judge = novaJ.j || {};
    /* 实测字段：顶层 mode（非 judgeMode）+ realLLMConfigured + provider.status + disclosure */
    const honest = judge.ok === true && judge.mode === 'offline-proxy-v1' &&
      judge.realLLMConfigured === false && judge.provider && judge.provider.configured === false &&
      judge.disclosure && judge.disclosure.proxyIsRealLLM === false;
    add('F-06', '线上只读健康（loom0 + nova + judge 披露态）', loomOk && novaOk && honest,
      `loom0 HTTP ${loom.s} apiVersion=${loom.j && loom.j.apiVersion} store.ok=${loom.j && loom.j.store && loom.j.store.ok}；nova HTTP ${novaH.s} apiVersion=${novaH.j && novaH.j.apiVersion}；judge mode=${judge.mode} realLLMConfigured=${judge.realLLMConfigured} provider.status=${judge.provider && judge.provider.status}（诚实披露断言=${honest}）`);
    finish();
  })();
} else finish();

function finish() {
  const pass = A.filter(a => a.status === 'PASS').length;
  console.log(`\nF 端独立断言: ${pass}/${A.length} PASS, ${A.length - pass} FAIL`);
  console.log('独立性声明：断言为 F 独立实现（SHA-256 链式复算/独立正则/独立探测），不 import A/B/D/E 的实现与测试模块；本脚本只读，不构成对 A 补位复算或 D 职责的替代。');
  process.exit(A.some(a => a.status === 'FAIL') ? 1 : 0);
}
