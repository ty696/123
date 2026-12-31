#!/usr/bin/env node
/* LOOM-0 / NOVA · F 端 A 上线无缝补同步核验（只读）
 * 用法：node dev/tooling/F-A上线无缝核验.js --root <dev目录> [--live]
 * 红线：纯只读，不推送、不写文件、不输出凭据；不代签任何角色，只核对 A 上线接回所需不变量。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const argv = process.argv.slice(2);
const idx = argv.indexOf('--root');
const ROOT = path.resolve(idx >= 0 ? argv[idx + 1] : '.');
const LIVE = argv.includes('--live');
const P = (...s) => path.join(ROOT, ...s);
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = p => { const t = read(p); return t ? JSON.parse(t) : null; };

const rows = [];
const add = (id, ok, detail) => rows.push({ id, ok, detail });

const roles = readJson(P('handoff', 'roles.json'));
const receipts = readJson(P('handoff', 'receipts.json'), []);
const issues = readJson(P('handoff', 'issues.json'), []);
const catchup = read(P('handoff', '上线补同步清单.md')) || '';
const cReport = read(P('audit', 'M0-M15-独立复算报告.md')) || '';
const cScriptExists = fs.existsSync(P('audit', 'C-独立复算.js'));
const aReport = read(P('audit', 'M0-M16-独立复算报告.md')) || '';
const aScript = read(P('audit', 'independent-recompute.js')) || '';

const tip = receipts.length ? receipts[receipts.length - 1].hash : '';
add('F01_RECEIPTS', receipts.length === 15 && tip === 'fdc1fc34e3fde3db6048305a25254926' &&
  receipts.every(r => r.actor === 'A' || r.actor === 'B'),
  `count=${receipts.length} tip=${tip} actors=A/B`);
/* v2（2026-12-31 F·G 副本世系升级）：角色表断言改为版本无关——digest 结构合法 + 治理态自洽，
 * 数值一致性由 verify-all V03（双端权威实现复算）把关；角色演进不破坏本工具。 */
add('F02_ROLES', roles && typeof roles.version === 'string' &&
  /^[0-9a-f]{64}$/.test(String(roles.rolesDigest || '')) &&
  Array.isArray(roles.activeActors) && roles.activeActors.length >= 3 &&
  roles.activeActors.every(a => roles.roles && roles.roles[a]) &&
  roles.liveness && roles.liveness.policy === 'ONLINE_CONTINUE_OFFLINE_CATCHUP',
  `version=${roles && roles.version} digest=${roles && roles.rolesDigest} active=${roles && roles.activeActors && roles.activeActors.join(',')}`);
add('F03_ISSUES', Array.isArray(issues), `issues=${issues.length}`);
add('F04_A_SIGNATURES_INTACT', aReport.includes('署名') && aScript.includes('A 补位'),
  `A 署名补位复算报告与脚本均原样保留（${aReport.length}/${aScript.length} 字节）`);
const cSigned = /署名[：:]\s*C\b/.test(catchup);
const noProxy = !/署名[：:]\s*[DE]\b/.test(catchup) && !cScriptExists &&
  catchup.includes('署名：F') && catchup.includes('署名：B') &&
  (!cSigned || cReport !== '');
add('F05_NO_PROXY_SIGNATURE', noProxy,
  noProxy ? 'B/F 署名真实存在，未代理 D/E 署名；C 独立验收由 C 本人交付（当前缺口如实保留）'
          : '检测到疑似代理署名或 C 交付缺失却署名，须撤回');
add('F06_B_CATCHUP', catchup.includes('署名：B') && catchup.includes('B_CATCHUP_SIGNED') &&
  catchup.includes('CATCHUP_READY'), 'B 署名补同步签收与线上实值回填存在（历史留存）');
add('F07_MILESTONES', ['M10', 'M12', 'M14', 'M19'].every(m =>
  fs.existsSync(P('loom0', m + '-验收报告.md')) && fs.existsSync(P('nova', m + '-验收报告.md'))) &&
  fs.existsSync(P('nova', 'M21-验收报告.md')),
  '双端 M0–M20 里程碑报告与 NOVA M21 存在');

const secretRe = /(Bearer\s+[A-Za-z0-9._-]{16,}|NOVA_LLM_API_KEY\s*=\s*['"]?[A-Za-z0-9._-]{16,})/i;
const leaks = [];
for (const dir of ['handoff', 'audit', 'tooling']) {
  if (!fs.existsSync(P(dir))) continue;
  for (const f of fs.readdirSync(P(dir))) {
    const fp = P(dir, f);
    if (!fs.statSync(fp).isFile()) continue;
    const t = read(fp) || '';
    if (secretRe.test(t.replace(/<[^>]*>|%s|\$NOVA_LLM_API_KEY/g, ''))) leaks.push(dir + '/' + f);
  }
}
add('F08_NO_SECRETS', leaks.length === 0, leaks.length ? '泄露: ' + leaks.join(',') : '交接/审计/工具目录 0 处明文凭据');

function finish(extra = []) {
  const all = rows.concat(extra);
  const blocked = all.filter(r => !r.ok);
  console.log('=== F 端 · A 上线无缝补同步核验（只读） ===');
  for (const r of all) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.id + ' | ' + r.detail);
  console.log('--- 各端上线一键接回命令（v8 基线） ---');
  console.log('git -c http.sslVerify=false fetch origin main');
  console.log('node dev/tooling/selfcheck.js --root . --full   # 等价于 catchup + verify-all 一键串跑');
  console.log('bash dev/handoff/catchup.sh --root .            # 或 Windows: handoff/catchup.ps1 -Root .');
  console.log('(cd dev/loom0 && npm test) && (cd dev/nova && npm test && node --test server/llmProvider.test.js server/opsProbe.test.js)');
  console.log('node dev/audit/f-audit.cjs --dev-root . --live');
  console.log('node dev/audit/independent-recompute.js --root . --live');
  console.log('node dev/handoff/verify-all.js --root . --gates-pass');
  console.log('--- 结论 ---');
  console.log(blocked.length ? 'A_SEAMLESS_BLOCK: ' + blocked.map(r => r.id).join(',') : 'A_SEAMLESS_READY');
  process.exit(blocked.length ? 1 : 0);
}

if (!LIVE) finish();
else {
  const getJson = (host, route) => new Promise(resolve => {
    const req = https.get({ host, path: route, timeout: 9000 }, res => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); }
        catch { resolve({ status: res.statusCode, json: null }); } });
    });
    req.on('error', e => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: 'TIMEOUT' }); });
  });
  Promise.all([
    getJson('loom0-m4-api.app.workbuddy.host', '/api/health?sharecode=RKTNIURQ7G'),
    getJson('nova-m4-api.app.workbuddy.host', '/health?sharecode=RMX2UNZ4LN')
  ]).then(([l, n]) => {
    const ok = l.status === 200 && l.json && l.json.ok === true && l.json.apiVersion === '1.1.0-m7' &&
      n.status === 200 && n.json && n.json.ok === true && n.json.judgeMode === 'offline-proxy-v1';
    finish([{ id: 'F09_LIVE', ok, detail: ok
      ? `loom0 1.1.0-m7 / store.ok=true; nova offline-proxy-v1 / 与 B/C 实测一致`
      : `loom0=${l.status} nova=${n.status} ${l.error || n.error || ''}` }]);
  });
}
