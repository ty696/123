/* LOOM-0 M7 门禁：双端产物清单对账与协作发布闸门 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  PARITY_VERSION, CATEGORY_RULES, normalizePath, categoryOf,
  manifestOf, compareManifests, collaborationGate, verifyParityReport, renderParityMarkdown
} from '../src/parity.js';

let passed = 0;
function check(name, fn) {
  assert.ok(typeof name === 'string' && name.length > 0);
  fn();
  passed++;
  console.log('  PASS  ' + name);
}

const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const baseFiles = {
  'src/tableau.js': h('tableau'),
  'src/vm.js': h('vm'),
  'src/snapshot.js': h('snapshot'),
  'src/maintenance.js': h('maintenance'),
  'server/http.js': h('http'),
  'server/store.js': h('store'),
  'server/snapshot.js': h('server-snapshot'),
  'data/campaign.json': h('campaign'),
  'test/archscan.js': h('arch'),
  'test/crosscheck.js': h('cross'),
  'test/determinism.js': h('det'),
  'test/m6.js': h('t6'),
  'test/api.js': h('api'),
  'M6-验收报告.md': h('r6'),
  'handoff/sync-loom0-dev.sh': h('sync'),
  'handoff/bootstrap.sh': h('boot'),
  'handoff/协作纪要.md': h('coop')
};

console.log('LOOM-0 M7 · 双端产物清单对账与协作发布闸门');

check('1. 路径规范化与类别归属', () => {
  assert.equal(PARITY_VERSION, 'loom0-parity-1.0.0');
  assert.equal(normalizePath('./src/tableau.js'), 'src/tableau.js');
  assert.equal(normalizePath('server\\http.js'), 'server/http.js');
  assert.equal(categoryOf('src/snapshot.js'), 'kernel');
  assert.equal(categoryOf('server/snapshot.js'), 'server');
  assert.equal(categoryOf('data/campaign.json'), 'data');
  assert.equal(categoryOf('test/m7.js'), 'test');
  assert.equal(categoryOf('M7-验收报告.md'), 'report');
  assert.equal(categoryOf('handoff/协作纪要.md'), 'handoff');
  assert.equal(categoryOf('LOOM-0-立项与架构设计.md'), 'docs');
  for (const bad of ['../x', '/etc/passwd', 'a/../../b', '']) {
    assert.throws(() => normalizePath(bad));
  }
});

check('2. 清单确定性、排序与同路径冲突拦截', () => {
  const a = manifestOf(baseFiles);
  const b = manifestOf(Object.fromEntries(Object.entries(baseFiles).reverse()));
  assert.equal(a.manifestHash, b.manifestHash);
  assert.equal(a.files, Object.keys(baseFiles).length);
  assert.deepEqual(a.entries.map(e => e.path), [...a.entries.map(e => e.path)].sort());
  assert.equal(a.byCategory.server, 3);
  assert.equal(a.byCategory.kernel, 4);
  assert.throws(() => manifestOf([{ path: 'src/vm.js', sha256: h('a') }, { path: 'src/vm.js', sha256: h('b') }]));
  assert.throws(() => manifestOf({ 'src/vm.js': 'not-a-sha' }));
});

check('3. 两端清单一致 → PASS 且无告警', () => {
  const r = collaborationGate({ local: baseFiles, remote: baseFiles, gates: { m0: true, m7: true, api: true } });
  assert.equal(r.status, 'PASS');
  assert.equal(r.identical, true);
  assert.deepEqual(r.reasons, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(verifyParityReport(r).ok, true);
});

check('4. 关键类别内容漂移 → BLOCK', () => {
  for (const p of ['server/snapshot.js', 'data/campaign.json', 'src/tableau.js']) {
    const remote = { ...baseFiles, [p]: h('drifted') };
    const r = collaborationGate({ local: baseFiles, remote });
    assert.equal(r.status, 'BLOCK', p);
    assert.ok(r.reasons.some(x => x === 'DRIFT:' + categoryOf(p) + ':' + p), p);
    assert.equal(r.driftCount, 1);
  }
});

check('5. 关键类别单边缺失 / 必需项缺失 → BLOCK', () => {
  const remote = { ...baseFiles };
  delete remote['server/http.js'];
  delete remote['test/m6.js'];
  const r = collaborationGate({ local: baseFiles, remote });
  assert.equal(r.status, 'BLOCK');
  assert.ok(r.reasons.includes('ONLY_LOCAL:server:server/http.js'));
  assert.ok(r.warnings.includes('MISSING_REQUIRED:test:test/m6.js'));
  assert.ok(r.warnings.includes('ONLY_LOCAL:test:test/m6.js'));
  const lost = { ...baseFiles };
  delete lost['data/campaign.json'];
  assert.equal(collaborationGate({ local: lost, remote: baseFiles }).status, 'BLOCK');
});

check('6. 非关键类别单边缺失或漂移 → WARN 不阻断', () => {
  const remote = { ...baseFiles, 'M6-验收报告.md': h('changed-report') };
  delete remote['handoff/协作纪要.md'];
  const r = collaborationGate({ local: baseFiles, remote, gates: { m0: true } });
  assert.equal(r.status, 'WARN');
  assert.deepEqual(r.reasons, []);
  assert.equal(r.warnings.length, 2);
  assert.ok(r.warnings.includes('DRIFT:report:M6-验收报告.md'));
  assert.equal(r.identical, false);
});

check('7. 门禁/边界/池变更/档案失败一律阻断', () => {
  assert.ok(collaborationGate({ local: baseFiles, remote: baseFiles, gates: { m7: false } }).reasons.includes('FAIL_GATE:m7'));
  assert.ok(collaborationGate({ local: baseFiles, remote: baseFiles, boundaryOk: false }).reasons.includes('FAIL_BOUNDARY'));
  assert.ok(collaborationGate({ local: baseFiles, remote: baseFiles, poolDiff: { contentChanged: true } }).reasons.includes('POOL_CONTENT_CHANGED'));
  assert.ok(collaborationGate({ local: baseFiles, remote: baseFiles, archiveOk: false }).reasons.includes('ARCHIVE_VERIFY_FAILED'));
});

check('8. 报告校验位与 Markdown 渲染防篡改', () => {
  const r = collaborationGate({ local: baseFiles, remote: baseFiles });
  const md = renderParityMarkdown(r);
  assert.ok(md.includes('**PASS**') && md.includes(r.reportDigest) && md.includes('| server | B |'));
  assert.equal(verifyParityReport({ ...r, status: 'BLOCK' }).ok, false);
  assert.throws(() => renderParityMarkdown({ ...r, status: 'BLOCK' }));
  assert.equal(verifyParityReport(null).ok, false);
});

check('9. 真实本地产物清单对账与漏同步模拟', () => {
  const roots = ['src', 'test', 'server', 'data', 'handoff'];
  const local = {};
  for (const root of roots) {
    const dir = path.resolve(root);
    if (!fs.existsSync(dir)) continue;
    for (const dp of [dir, ...fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(dir, d.name))]) {
      for (const f of fs.readdirSync(dp, { withFileTypes: true }).filter(d => d.isFile())) {
        const full = path.join(dp, f.name);
        const rel = path.relative(process.cwd(), full).replace(/\\/g, '/');
        local[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  }
  for (const f of fs.readdirSync('.')) {
    if (f.endsWith('.md') && fs.statSync(f).isFile()) {
      local[f] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    }
  }
  assert.ok(local['server/snapshot.js'] && local['data/campaign.json'] && local['src/snapshot.js']);
  const ok = collaborationGate({ local, remote: local, gates: { all: true } });
  assert.equal(ok.status, 'PASS');
  assert.equal(ok.identical, true);
  const missing = { ...local };
  delete missing['server/snapshot.js'];
  const bad = collaborationGate({ local, remote: missing, gates: { all: true } });
  assert.equal(bad.status, 'BLOCK');
  assert.ok(bad.reasons.includes('ONLY_LOCAL:server:server/snapshot.js'));
  const cmp = compareManifests(local, missing);
  assert.equal(cmp.localFiles - cmp.remoteFiles, 1);
});

check('10. 静态合规扫描（纯协议层、无宿主耦合）', () => {
  const banned = [/Math\.random/, /Date\.now/, /\bfetch\s*\(/, /process\.env/, /node:fs/, /node:crypto/];
  const src = fs.readFileSync(path.join('src', 'parity.js'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), '命中禁止模式 ' + re);
  assert.equal(CATEGORY_RULES.server.owner, 'B');
  assert.equal(CATEGORY_RULES.server.critical, true);
});

console.log(`LOOM-0 M7: ${passed}/10 全绿`);
