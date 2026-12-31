/* NOVA / LOOM-0 · B 端线上只读探针与脱敏器（纯只读，不写凭据、不碰根文件）
 * 用途：把 B 端手工执行的线上只读健康探测固化为可复现工具，供 A 上线补同步时直接复算。
 * 用法：node dev/nova/server/opsProbe.js --live [--app-only] [--proxy <url>]
 * 覆盖：
 *   - 应用端点（ENDPOINTS，3 个）：loom0 / nova 健康与 judge 状态（只读 GET）
 *   - 站点只读探测（SITE，myjzl.com 静态托管）：首页结构 / 商品目录数据 / 缩略图样本 /
 *     LOOM-0 静态游玩页 / Service Worker 缓存版本（只读 GET）
 * 出站：默认直连；若设置 HTTPS_PROXY / HTTP_PROXY（或 --proxy / OPS_PROBE_PROXY），
 *       优先走代理，代理失败时回落直连；两者都失败时如实报告错误，不伪造通过。
 * 红线：只访问只读 GET 端点；输出经 redactProbe 脱敏，不含任何密钥；不写入任何文件。
 */
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

const UA = 'loom0-opsProbe/1.0 (read-only)';

const ENDPOINTS = Object.freeze([
  { name: 'loom0.health', host: 'loom0-m4-api.app.workbuddy.host', path: '/api/health?sharecode=RKTNIURQ7G' },
  { name: 'nova.health', host: 'nova-m4-api.app.workbuddy.host', path: '/health?sharecode=RMX2UNZ4LN' },
  { name: 'nova.judge.status', host: 'nova-m4-api.app.workbuddy.host', path: '/api/judge/status?sharecode=RMX2UNZ4LN' }
]);

/* 站点只读探测清单（静态托管，无写操作、无登录、无参数注入） */
const SITE = Object.freeze({
  origin: 'https://myjzl.com',
  checks: Object.freeze([
    { name: 'site.home', path: '/', kind: 'home' },
    { name: 'site.products', path: '/data/products.js', kind: 'products' },
    { name: 'site.loom0.play', path: '/games/loom0/play/', kind: 'play' },
    { name: 'site.loom0.sw', path: '/games/loom0/play/sw.js', kind: 'sw' }
  ])
});

/* ---------- 纯函数：脱敏与站点内容判定（便于离线单测，不触网） ---------- */

function redactProbe(json) {
  if (!json || typeof json !== 'object') return null;
  const out = {};
  for (const key of Object.keys(json).sort()) {
    if (/api[-_]?key|token|secret|authorization|bearer/i.test(key)) continue;
    const v = json[key];
    if (v && typeof v === 'object' && !Array.isArray(v)) out[key] = redactProbe(v);
    else if (typeof v === 'string' && /(Bearer\s+\S+|sk-[A-Za-z0-9_-]{12,})/i.test(v)) out[key] = '[REDACTED]';
    else out[key] = v;
  }
  return out;
}

function evaluateHome(html) {
  const s = String(html || '');
  const wxLinks = (s.match(/https:\/\/mp\.weixin\.qq\.com\/s\/[A-Za-z0-9_-]+/g) || []).length;
  const evidence = {
    productsScript: s.includes('data/products.js'),
    appScript: s.includes('assets/app.js'),
    detailModal: s.includes('pDetail'),
    lightbox: s.includes('pLightbox'),
    loom0Entry: /games\/loom0\/play\//.test(s),
    wxArticleLinks: wxLinks
  };
  const ok = evidence.productsScript && evidence.appScript && evidence.detailModal &&
    evidence.lightbox && evidence.loom0Entry && wxLinks >= 4;
  return { ok, evidence };
}

function parseProductCatalog(js) {
  const s = String(js || '');
  const l = s.indexOf('[');
  const r = s.lastIndexOf(']');
  if (l < 0 || r <= l) return null;
  let arr;
  try { arr = JSON.parse(s.slice(l, r + 1)); } catch { return null; }
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const brands = new Set(arr.map(x => x && x.brand).filter(Boolean));
  const withImg = arr.filter(x => x && typeof x.img === 'string' && x.img.trim());
  return {
    count: arr.length,
    brands: brands.size,
    withImg: withImg.length,
    firstImg: withImg.length ? withImg[0].img.trim() : '',
    items: arr
  };
}

function thumbnailOf(img) {
  const m = /^upload\/([^/?#]+)$/.exec(String(img || '').trim());
  return m ? 'assets/thumbs/' + encodeURIComponent(m[1]) : '';
}

function evaluateProducts(js) {
  const cat = parseProductCatalog(js);
  if (!cat) return { ok: false, evidence: { parsed: false } };
  const evidence = {
    parsed: true,
    count: cat.count,
    brands: cat.brands,
    withImg: cat.withImg,
    thumbSample: thumbnailOf(cat.firstImg)
  };
  const ok = cat.count >= 100 && cat.brands >= 20 && cat.withImg >= 90 && Boolean(evidence.thumbSample);
  return { ok, evidence };
}

function evaluatePlay(html) {
  const s = String(html || '');
  const title = (/<title>([^<]*)<\/title>/.exec(s) || [])[1] || '';
  const evidence = {
    staticMarker: s.includes('__LOOM0_STATIC__'),
    appModule: s.includes('./app.js'),
    title: title.trim()
  };
  const ok = evidence.staticMarker && evidence.appModule && /LOOM-0/.test(s);
  return { ok, evidence };
}

function evaluateSw(js) {
  const s = String(js || '');
  const m = /CACHE_VERSION\s*=\s*['"](loom0-play-static-v\d+)['"]/.exec(s);
  const evidence = {
    cacheVersion: m ? m[1] : null,
    precacheApp: s.includes("'./app.js'") || s.includes('"./app.js"'),
    precacheKernel: s.includes('../kernel/')
  };
  return { ok: Boolean(m) && evidence.precacheApp && evidence.precacheKernel, evidence };
}

/* ---------- 只读出站（直连 / 代理隧道，均只发 GET） ---------- */

function proxySetting() {
  return process.env.OPS_PROBE_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy ||
    process.env.HTTP_PROXY || process.env.http_proxy || '';
}

function collectResponse(res, resolve) {
  const chunks = [];
  res.on('data', c => chunks.push(c));
  res.on('end', () => {
    const buf = Buffer.concat(chunks);
    resolve({
      status: res.statusCode,
      body: buf.toString('utf8'),
      bytes: buf.length,
      contentType: String(res.headers['content-type'] || ''),
      error: null
    });
  });
  res.on('error', e => resolve({ status: 0, body: '', bytes: 0, contentType: '', error: 'RESP:' + e.message }));
}

function emptyResult(error) {
  return { status: 0, body: '', bytes: 0, contentType: '', error };
}

function httpsGetDirect(u, timeoutMs) {
  return new Promise(resolve => {
    const req = https.get({
      host: u.hostname,
      path: u.pathname + u.search,
      headers: { Host: u.host, 'User-Agent': UA, Accept: '*/*' },
      timeout: timeoutMs
    }, res => collectResponse(res, resolve));
    req.on('error', e => resolve(emptyResult(e.code || e.message)));
    req.on('timeout', () => { req.destroy(); resolve(emptyResult('TIMEOUT')); });
  });
}

function connectTunnel(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 80,
      method: 'CONNECT',
      path: host + ':' + port,
      headers: { Host: host + ':' + port, 'User-Agent': UA },
      timeout: timeoutMs
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); reject(new Error('CONNECT_' + res.statusCode)); return; }
      resolve(socket);
    });
    req.on('error', e => reject(new Error(e.code || e.message)));
    req.on('timeout', () => { req.destroy(); reject(new Error('PROXY_TIMEOUT')); });
    req.end();
  });
}

function httpsGetViaProxy(u, proxyUrl, timeoutMs) {
  return new Promise(resolve => {
    let proxy;
    try { proxy = new URL(proxyUrl); } catch { resolve(emptyResult('BAD_PROXY_URL')); return; }
    connectTunnel(proxy, u.hostname, 443, timeoutMs).then(socket => {
      const agent = new https.Agent({ keepAlive: false });
      agent.createConnection = () => tls.connect({ socket, servername: u.hostname });
      const req = https.request({
        host: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method: 'GET',
        headers: { Host: u.host, 'User-Agent': UA, Accept: '*/*' },
        agent,
        timeout: timeoutMs
      }, res => collectResponse(res, r => { try { socket.destroy(); } catch {} resolve(r); }));
      req.on('error', e => { try { socket.destroy(); } catch {} resolve(emptyResult('PROXY_' + (e.code || e.message))); });
      req.on('timeout', () => { req.destroy(); try { socket.destroy(); } catch {} resolve(emptyResult('PROXY_TIMEOUT')); });
      req.end();
    }).catch(e => resolve(emptyResult('PROXY_' + e.message)));
  });
}

async function httpsGet(urlString, { timeoutMs = 9000, proxy = proxySetting() } = {}) {
  const u = new URL(urlString);
  if (proxy) {
    const viaP = await httpsGetViaProxy(u, proxy, timeoutMs);
    if (!viaP.error) return viaP;
    const direct = await httpsGetDirect(u, timeoutMs);
    if (!direct.error) return direct;
    return { ...viaP, error: viaP.error + ' | direct: ' + direct.error };
  }
  return httpsGetDirect(u, timeoutMs);
}

function getJson(host, route, timeoutMs = 9000) {
  return httpsGet('https://' + host + route, { timeoutMs }).then(r => {
    let json = null;
    try { json = JSON.parse(r.body); } catch {}
    return { status: r.status, json, error: r.error || null };
  });
}

/* ---------- 线上采集 ---------- */

async function collectApp() {
  const probes = [];
  for (const ep of ENDPOINTS) {
    const r = await httpsGet('https://' + ep.host + ep.path, { timeoutMs: 9000 });
    let json = null;
    try { json = JSON.parse(r.body); } catch {}
    probes.push({
      name: ep.name,
      status: r.status,
      ok: r.status === 200 && Boolean(json && json.ok),
      data: redactProbe(json),
      error: r.error || null
    });
  }
  const l = probes.find(p => p.name === 'loom0.health');
  const n = probes.find(p => p.name === 'nova.health');
  const j = probes.find(p => p.name === 'nova.judge.status');
  const ok = Boolean(l && n && j && l.ok && n.ok && j.ok &&
    l.data.apiVersion === '1.1.0-m7' && l.data.store && l.data.store.ok === true &&
    n.data.judgeMode === 'offline-proxy-v1' && j.data.realLLMConfigured === false);
  return { ok, probes };
}

async function collectSite(origin = SITE.origin) {
  const probes = [];
  const results = new Map();
  for (const c of SITE.checks) {
    const r = await httpsGet(origin + c.path, { timeoutMs: 12000 });
    const text = r.body || '';
    let ev = { ok: false, evidence: { error: r.error || 'EMPTY' } };
    if (!r.error) {
      if (c.kind === 'home') ev = evaluateHome(text);
      else if (c.kind === 'products') ev = evaluateProducts(text);
      else if (c.kind === 'play') ev = evaluatePlay(text);
      else if (c.kind === 'sw') ev = evaluateSw(text);
    }
    results.set(c.kind, { r, ev });
    probes.push({
      name: c.name,
      path: c.path,
      status: r.status,
      ok: !r.error && r.status === 200 && ev.ok,
      evidence: ev.evidence,
      error: r.error || null
    });
  }
  const prod = results.get('products');
  const thumb = prod && prod.ev && prod.ev.evidence && prod.ev.evidence.thumbSample;
  if (thumb) {
    const r = await httpsGet(origin + '/' + thumb, { timeoutMs: 12000 });
    probes.push({
      name: 'site.thumb.sample',
      path: '/' + thumb,
      status: r.status,
      ok: !r.error && r.status === 200 && /^image\//i.test(r.contentType) && r.bytes > 1000,
      evidence: { contentType: r.contentType, bytes: r.bytes },
      error: r.error || null
    });
  } else {
    probes.push({
      name: 'site.thumb.sample',
      path: null,
      status: 0,
      ok: false,
      evidence: { reason: 'NO_PRODUCT_IMAGE' },
      error: 'SKIPPED_NO_SAMPLE'
    });
  }
  return { ok: probes.every(p => p.ok), probes };
}

async function collectLive({ includeSite = true } = {}) {
  const app = await collectApp();
  const site = includeSite ? await collectSite() : { ok: true, probes: [], skipped: true };
  return {
    owner: 'B',
    readOnly: true,
    redacted: true,
    truthful: Boolean(app.ok && site.ok),
    appTruthful: app.ok,
    siteTruthful: site.ok,
    probes: app.probes,
    siteProbes: site.probes
  };
}

if (process.argv[1] && process.argv[1].endsWith('opsProbe.js')) {
  const args = process.argv.slice(2);
  if (!args.includes('--live')) {
    console.log('用法: node dev/nova/server/opsProbe.js --live [--app-only] [--proxy <url>]（仅执行只读探测）');
    process.exit(0);
  }
  const pi = args.indexOf('--proxy');
  if (pi >= 0 && args[pi + 1]) process.env.OPS_PROBE_PROXY = args[pi + 1];
  collectLive({ includeSite: !args.includes('--app-only') }).then(r => {
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.truthful ? 0 : 1);
  });
}

export {
  ENDPOINTS, SITE, redactProbe, getJson, httpsGet,
  evaluateHome, parseProductCatalog, thumbnailOf, evaluateProducts, evaluatePlay, evaluateSw,
  collectApp, collectSite, collectLive
};
