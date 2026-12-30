/* LOOM-0 · M8 双端 HTTP 契约一致性审计
 * 背景：账号 B 维护 server/，账号 A 维护协议层与同步链路；任一端改路由/版本/响应字段而另一端未同步，
 *       会造成双端契约漂移。本模块只读解析 server/*.js 源码，与登记契约对照，输出 PASS/WARN/BLOCK。
 * 红线：纯函数、确定性、不读写文件、不修改 server/、不触碰线上服务。
 */
import { hash128 } from './fingerprint.js';

export const CONTRACT_VERSION = 'loom0-contract-1.0.0';

export const HTTP_CONTRACT = Object.freeze({
  version: CONTRACT_VERSION,
  apiVersion: '1.1.0-m7',
  storeVersion: 1,
  snapshotVersion: 1,
  routes: Object.freeze({
    '/api/health':             { method: 'GET',  response: ['ok', 'apiVersion', 'ruleVersion', 'versions', 'capabilities', 'campaign', 'store'] },
    '/api/daily':              { method: 'GET',  response: ['ok'] },
    '/api/levels':             { method: 'GET',  response: ['ok', 'total', 'items'] },
    '/api/board/top':          { method: 'GET',  response: ['ok', 'count', 'items'] },
    '/api/board/verify':       { method: 'GET',  response: ['ok'] },
    '/api/board/submit':       { method: 'POST', response: ['ok'] },
    '/api/community':          { method: 'GET',  response: ['ok'] },
    '/api/community/verify':   { method: 'GET',  response: ['ok'] },
    '/api/community/publish':  { method: 'POST', response: ['ok'] },
    '/api/lab/info':           { method: 'GET',  response: ['ok', 'entry', 'protectedRoot', 'checklist'] },
    '/api/lab/check-boundary': { method: 'POST', response: ['ok', 'boundary', 'manifest', 'pushed'] },
    '/api/ops/export':         { method: 'GET',  response: ['ok', 'snapshot'] },
    '/api/ops/import':         { method: 'POST', response: ['ok'] },
    '/api/ops/verify-snapshot':{ method: 'POST', response: ['ok', 'boardRows', 'communityRecords', 'checksum'] },
    '/api/ops/parity':         { method: 'POST', response: ['ok', 'report', 'verify'] }
  }),
  patterns: Object.freeze([
    { pattern: '/^\\/api\\/levels\\/\\d+$/', method: 'GET', response: ['ok', 'level', 'levelHash'] },
    { pattern: '/^\\/api\\/board\\/record\\/\\d+$/', method: 'GET', response: ['ok', 'record'] },
    { pattern: '/^\\/api\\/community\\/[A-Za-z0-9_-]+$/', method: 'GET', response: ['ok', 'record'] }
  ]),
  healthAliases: ['/health', '/healthz']
});

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(CONTRACT_VERSION + '|' + stable(obj));
}

function extractConst(src, name) {
  const m = new RegExp('export\\s+const\\s+' + name + '\\s*=\\s*([^;\\n]+)').exec(String(src || ''));
  if (!m) return null;
  const raw = m[1].trim().replace(/^['"]|['"]$/g, '');
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

/* 提取 ROUTES 字面量中的 'path': 'METHOD' 映射 */
function extractRoutes(src) {
  const m = /const\s+ROUTES\s*=\s*\{([\s\S]*?)\};/.exec(String(src || ''));
  if (!m) return {};
  const out = {};
  const re = /['"]([^'"]+)['"]\s*:\s*['"](GET|POST|PUT|DELETE|PATCH)['"]/g;
  let x;
  while ((x = re.exec(m[1]))) out[x[1]] = x[2];
  return out;
}

/* 平衡花括号提取从 startIdx 起第一个完整 {...} 块（忽略字符串内部） */
function balancedBlock(src, startIdx) {
  const open = String(src || '').indexOf('{', startIdx);
  if (open < 0) return '';
  let depth = 0, quote = null, escape = false;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(open, i + 1); }
  }
  return '';
}

/* 提取 if (p === '/api/...') 或 if (<name>Match) 分支文本 */
function routeBranch(src, path) {
  const s = String(src || '');
  const direct = "p === '" + path + "'";
  const idx = s.indexOf(direct);
  if (idx >= 0) return balancedBlock(s, idx);
  const map = {
    '/api/levels/:id': 'if (levelMatch)',
    '/api/board/record/:seq': 'if (recordMatch)',
    '/api/community/:id': 'if (ugcMatch)'
  };
  const marker = map[path];
  if (marker) {
    const mi = s.indexOf(marker);
    return mi >= 0 ? balancedBlock(s, mi) : '';
  }
  return '';
}

/* 提取分支内全部 send(res, status, { ... }) 的顶层字段名 */
export function extractResponseFields(branch) {
  const s = String(branch || '');
  const fields = [];
  let from = 0;
  while (true) {
    const idx = s.indexOf('send(res,', from);
    if (idx < 0) break;
    const lineEnd = s.indexOf('\n', idx);
    const sendLine = s.slice(idx, lineEnd < 0 ? s.length : lineEnd);
    // 变量直通返回 send(res, status, r, extra)：当分支明确使用 r.ok 时，ok 为可证响应字段
    if (/,\s*r\s*,\s*extra\)/.test(sendLine) && /\br\.ok\b/.test(s)) fields.push('ok');
    const block = balancedBlock(s, idx);
    if (!block) { from = idx + 9; continue; }
    let depth = 1, quote = null, escape = false, prevStruct = '{';
    for (let i = 1; i < block.length - 1; i++) {
      const ch = block[i];
      if (quote) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; prevStruct = ch; continue; }
      if (ch === '{') { depth++; prevStruct = '{'; continue; }
      if (ch === '}') { depth--; prevStruct = '}'; continue; }
      if (depth === 1 && /[A-Za-z_]/.test(ch) && (prevStruct === '{' || prevStruct === ',')) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?::|[,}])/.exec(block.slice(i));
        if (m) {
          const field = m[1];
          if (!/^(true|false|null|undefined)$/.test(field)) fields.push(field);
          i += m[0].length - 1;
          prevStruct = m[0].trim().slice(-1);
          continue;
        }
      }
      if (!/\s/.test(ch)) prevStruct = ch;
    }
    from = idx + block.length;
  }
  return [...new Set(fields)];
}

/* 只读观察源码里的契约事实 */
export function observeContract({ httpSrc = '', storeSrc = '', snapshotSrc = '' } = {}) {
  const routes = {};
  for (const [p, method] of Object.entries(extractRoutes(httpSrc))) {
    routes[p] = { method, response: extractResponseFields(routeBranch(httpSrc, p)) };
  }
  const patterns = [];
  const literalRes = [...String(httpSrc || '').matchAll(/\/\^\\\/api\\\/[^\n]+?\$\//g)].map(m => m[0]);
  const patternMap = {
    'levels': ['/^\\/api\\/levels\\/\\d+$/', '/api/levels/:id'],
    'board\\/record': ['/^\\/api\\/board\\/record\\/\\d+$/', '/api/board/record/:seq'],
    'community': ['/^\\/api\\/community\\/[A-Za-z0-9_-]+$/', '/api/community/:id']
  };
  for (const lit of literalRes) {
    for (const [key, [canonical, branchKey]] of Object.entries(patternMap)) {
      if (lit.includes(key) && !patterns.some(x => x.pattern === canonical)) {
        patterns.push({ pattern: canonical, method: 'GET', response: extractResponseFields(routeBranch(httpSrc, branchKey)) });
      }
    }
  }
  const healthAliases = ['/health', '/healthz'].filter(h => String(httpSrc || '').includes("'" + h + "'") && extractResponseFields(routeBranch(httpSrc, '/api/health')).length > 0);
  return {
    apiVersion: extractConst(httpSrc, 'API_VERSION'),
    storeVersion: extractConst(storeSrc, 'STORE_VERSION'),
    snapshotVersion: extractConst(snapshotSrc, 'SNAPSHOT_VERSION'),
    routes,
    patterns: patterns.filter((x, i, arr) => arr.findIndex(y => y.pattern === x.pattern) === i),
    healthAliases
  };
}

/* 契约对照：版本漂移/路由缺失/方法不符/响应字段缺失一律 BLOCK */
export function auditContract({ expected = HTTP_CONTRACT, observed } = {}) {
  const reasons = [], warnings = [];
  for (const [k, want] of [['apiVersion', expected.apiVersion], ['storeVersion', expected.storeVersion], ['snapshotVersion', expected.snapshotVersion]]) {
    if (observed[k] !== want) reasons.push('VERSION_DRIFT:' + k + ':' + String(observed[k]) + '!=' + String(want));
  }
  const expRoutes = Object.keys(expected.routes).sort();
  const obsRoutes = Object.keys(observed.routes || {}).filter(p => p.startsWith('/api/')).sort();
  for (const p of expRoutes) {
    if (!obsRoutes.includes(p)) { reasons.push('ROUTE_MISSING:' + p); continue; }
    const want = expected.routes[p];
    const got = observed.routes[p];
    if (got.method !== want.method) reasons.push('METHOD_MISMATCH:' + p + ':' + got.method + '!=' + want.method);
    for (const f of want.response) {
      if (!got.response.includes(f)) reasons.push('FIELD_MISSING:' + p + ':' + f);
    }
  }
  for (const p of obsRoutes) if (!expRoutes.includes(p)) reasons.push('ROUTE_UNLISTED:' + p);
  for (const want of expected.patterns || []) {
    const got = (observed.patterns || []).find(x => x.pattern === want.pattern);
    if (!got) { reasons.push('PATTERN_MISSING:' + want.pattern); continue; }
    if (got.method !== want.method) reasons.push('PATTERN_METHOD_MISMATCH:' + want.pattern);
  }
  for (const a of expected.healthAliases || []) {
    if (!(observed.healthAliases || []).includes(a)) warnings.push('HEALTH_ALIAS_MISSING:' + a);
  }
  const status = reasons.length ? 'BLOCK' : warnings.length ? 'WARN' : 'PASS';
  const report = {
    version: CONTRACT_VERSION, status, reasons, warnings,
    expectedRoutes: expRoutes.length, observedRoutes: obsRoutes.length,
    expected: { apiVersion: expected.apiVersion, storeVersion: expected.storeVersion, snapshotVersion: expected.snapshotVersion },
    observed: { apiVersion: observed.apiVersion, storeVersion: observed.storeVersion, snapshotVersion: observed.snapshotVersion }
  };
  return { ...report, reportDigest: digestOf(report) };
}

export function verifyContractReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { reportDigest, ...body } = report;
  const ok = digestOf(body) === reportDigest;
  return { ok, reason: ok ? null : 'FAIL_REPORT_TAMPER' };
}

export function renderContractMarkdown(report) {
  const check = verifyContractReport(report);
  if (!check.ok) throw new Error('契约报告校验位不匹配');
  const lines = [
    '# LOOM-0 双端 HTTP 契约审计',
    '',
    '- 版本：' + report.version,
    '- 结论：**' + report.status + '**',
    '- 契约路由：' + report.expectedRoutes + '，观测路由：' + report.observedRoutes,
    '- 期望版本：`' + report.expected.apiVersion + '` / store ' + report.expected.storeVersion + ' / snapshot ' + report.expected.snapshotVersion + '`',
    '- 观测版本：`' + report.observed.apiVersion + '` / store ' + report.observed.storeVersion + ' / snapshot ' + report.observed.snapshotVersion + '`',
    '- 报告校验位：`' + report.reportDigest + '`',
    '', '## 阻断项', ''
  ];
  for (const r of report.reasons) lines.push('- ' + r);
  lines.push('', '## 告警项', '');
  for (const w of report.warnings) lines.push('- ' + w);
  return lines.join('\n') + '\n';
}
