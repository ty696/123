/* NOVA / LOOM-0 · B 端线上只读探针与脱敏器（纯只读，不写凭据、不碰根文件）
 * 用途：把 B 端手工执行的线上只读健康探测固化为可复现工具，供 A 上线补同步时直接复算。
 * 用法：node dev/nova/server/opsProbe.js [--live]
 * 红线：只访问 /health、/api/health、/api/judge/status 只读端点；输出不含任何密钥。
 */
import https from 'node:https';

const ENDPOINTS = Object.freeze([
  { name: 'loom0.health', host: 'loom0-m4-api.app.workbuddy.host', path: '/api/health?sharecode=RKTNIURQ7G' },
  { name: 'nova.health', host: 'nova-m4-api.app.workbuddy.host', path: '/health?sharecode=RMX2UNZ4LN' },
  { name: 'nova.judge.status', host: 'nova-m4-api.app.workbuddy.host', path: '/api/judge/status?sharecode=RMX2UNZ4LN' }
]);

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

function getJson(host, route, timeoutMs = 9000) {
  return new Promise(resolve => {
    const req = https.get({ host, path: route, timeout: timeoutMs }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, json: null }); }
      });
    });
    req.on('error', e => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: 'TIMEOUT' }); });
  });
}

async function collectLive() {
  const probes = [];
  for (const ep of ENDPOINTS) {
    const r = await getJson(ep.host, ep.path);
    probes.push({ name: ep.name, status: r.status, ok: r.status === 200 && Boolean(r.json && r.json.ok),
      data: redactProbe(r.json), error: r.error || null });
  }
  const l = probes.find(p => p.name === 'loom0.health');
  const n = probes.find(p => p.name === 'nova.health');
  const j = probes.find(p => p.name === 'nova.judge.status');
  const truthful = Boolean(l && n && j && l.ok && n.ok && j.ok &&
    l.data.apiVersion === '1.1.0-m7' && l.data.store && l.data.store.ok === true &&
    n.data.judgeMode === 'offline-proxy-v1' && j.data.realLLMConfigured === false);
  return { owner: 'B', readOnly: true, redacted: true, truthful, probes };
}

if (process.argv[1] && process.argv[1].endsWith('opsProbe.js')) {
  if (!process.argv.includes('--live')) {
    console.log('用法: node dev/nova/server/opsProbe.js --live（仅执行只读探测）');
    process.exit(0);
  }
  collectLive().then(r => {
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.truthful ? 0 : 1);
  });
}

export { ENDPOINTS, redactProbe, getJson, collectLive };
