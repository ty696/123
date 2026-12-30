/* LOOM-0 M8 门禁：双端 HTTP 契约一致性审计 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  CONTRACT_VERSION, HTTP_CONTRACT, observeContract, extractResponseFields,
  auditContract, verifyContractReport, renderContractMarkdown, digestOf
} from '../src/contract.js';
import { collaborationGate } from '../src/parity.js';

let passed = 0;
function check(name, fn) {
  assert.ok(typeof name === 'string' && name.length > 0);
  fn();
  passed++;
  console.log('  PASS  ' + name);
}

const httpSrc = fs.readFileSync('server/http.js', 'utf8');
const storeSrc = fs.readFileSync('server/store.js', 'utf8');
const snapshotSrc = fs.readFileSync('server/snapshot.js', 'utf8');
const observed = observeContract({ httpSrc, storeSrc, snapshotSrc });
const report = auditContract({ observed });

console.log('LOOM-0 M8 · 双端 HTTP 契约一致性审计');

check('1. 契约版本与摘要确定性', () => {
  assert.equal(CONTRACT_VERSION, 'loom0-contract-1.0.0');
  assert.equal(digestOf(HTTP_CONTRACT), digestOf(HTTP_CONTRACT));
  assert.equal(Object.keys(HTTP_CONTRACT.routes).length, 15);
  assert.equal(HTTP_CONTRACT.patterns.length, 3);
});

check('2. 只读观察真实 server 源码', () => {
  assert.equal(observed.apiVersion, '1.1.0-m7');
  assert.equal(observed.storeVersion, 1);
  assert.equal(observed.snapshotVersion, 1);
  assert.equal(Object.keys(observed.routes).length, 15);
  assert.equal(observed.patterns.length, 3);
  assert.deepEqual(observed.healthAliases, ['/health', '/healthz']);
  assert.deepEqual(observed.routes['/api/health'].response, ['ok', 'service', 'apiVersion', 'ruleVersion', 'versions', 'capabilities', 'campaign', 'lab', 'store']);
});

check('3. 真实契约审计 PASS 且报告可复核', () => {
  assert.equal(report.status, 'PASS', JSON.stringify(report.reasons));
  assert.deepEqual(report.reasons, []);
  assert.deepEqual(report.warnings, []);
  assert.equal(report.expectedRoutes, 15);
  assert.equal(report.observedRoutes, 15);
  assert.equal(verifyContractReport(report).ok, true);
  assert.equal(verifyContractReport({ ...report, status: 'BLOCK' }).ok, false);
});

check('4. 版本漂移一律 BLOCK', () => {
  for (const [k, v] of [['apiVersion', '9.9.9'], ['storeVersion', 99], ['snapshotVersion', 99]]) {
    const r = auditContract({ observed: { ...observed, [k]: v } });
    assert.equal(r.status, 'BLOCK');
    assert.ok(r.reasons.some(x => x.startsWith('VERSION_DRIFT:' + k)));
  }
});

check('5. 路由缺失与未登记路由一律 BLOCK', () => {
  const missing = { ...observed, routes: { ...observed.routes } };
  delete missing.routes['/api/ops/export'];
  const r1 = auditContract({ observed: missing });
  assert.equal(r1.status, 'BLOCK');
  assert.ok(r1.reasons.includes('ROUTE_MISSING:/api/ops/export'));
  const extra = { ...observed, routes: { ...observed.routes, '/api/secret': { method: 'GET', response: ['ok'] } } };
  const r2 = auditContract({ observed: extra });
  assert.equal(r2.status, 'BLOCK');
  assert.ok(r2.reasons.includes('ROUTE_UNLISTED:/api/secret'));
});

check('6. 方法不符与动态模式缺失一律 BLOCK', () => {
  const badMethod = { ...observed, routes: { ...observed.routes, '/api/board/submit': { method: 'GET', response: ['ok'] } } };
  const r1 = auditContract({ observed: badMethod });
  assert.ok(r1.reasons.includes('METHOD_MISMATCH:/api/board/submit:GET!=POST'));
  const r2 = auditContract({ observed: { ...observed, patterns: observed.patterns.slice(0, 2) } });
  assert.ok(r2.reasons.some(x => x.startsWith('PATTERN_MISSING:')));
});

check('7. 响应字段缺失一律 BLOCK', () => {
  const badHealth = { ...observed, routes: { ...observed.routes, '/api/health': { method: 'GET', response: ['ok', 'service'] } } };
  const r = auditContract({ observed: badHealth });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.reasons.includes('FIELD_MISSING:/api/health:apiVersion'));
  assert.ok(r.reasons.includes('FIELD_MISSING:/api/health:store'));
  assert.deepEqual(extractResponseFields('if (x) { return send(res, 200, { ok: true, items, extra: 1 }); }'), ['ok', 'items', 'extra']);
});

check('8. health 别名缺失仅告警', () => {
  const r = auditContract({ observed: { ...observed, healthAliases: ['/health'] } });
  assert.equal(r.status, 'WARN');
  assert.ok(r.warnings.includes('HEALTH_ALIAS_MISSING:/healthz'));
});

check('9. 与 M7 协作发布闸门联动', () => {
  const manifest = {};
  for (const root of ['src', 'test', 'server', 'data', 'handoff']) {
    const dir = path.resolve(root);
    if (!fs.existsSync(dir)) continue;
    for (const dp of [dir, ...fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(dir, d.name))]) {
      for (const f of fs.readdirSync(dp, { withFileTypes: true }).filter(d => d.isFile())) {
        const full = path.join(dp, f.name);
        const rel = path.relative(process.cwd(), full).replace(/\\/g, '/');
        manifest[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  }
  for (const f of fs.readdirSync('.')) {
    if (f.endsWith('.md') && fs.statSync(f).isFile()) {
      manifest[f] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    }
  }
  const ok = collaborationGate({ local: manifest, remote: manifest, gates: { contract: report.status === 'PASS' } });
  assert.equal(ok.status, 'PASS');
  const bad = collaborationGate({ local: manifest, remote: manifest, gates: { contract: false } });
  assert.equal(bad.status, 'BLOCK');
  assert.ok(bad.reasons.includes('FAIL_GATE:contract'));
});

check('10. Markdown 渲染与静态合规扫描', () => {
  const md = renderContractMarkdown(report);
  assert.ok(md.includes('**PASS**') && md.includes(report.reportDigest) && md.includes('1.1.0-m7'));
  assert.throws(() => renderContractMarkdown({ ...report, status: 'BLOCK' }));
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('src', 'contract.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
});

console.log(`LOOM-0 M8: ${passed}/10 全绿`);
