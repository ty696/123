/* LOOM-0 可玩客户端 · API helper
 * 使用相对路径（../../api/）解析，兼容站点根部署与 /games/loom0/ 子路径部署。
 */
const API_ROOT = new URL('../../api/', location.href);

export async function api(path, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  const url = new URL(String(path).replace(/^\//, ''), API_ROOT);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal
    });
    const data = await res.json().catch(() => ({ ok: false, code: 'BAD_RESPONSE' }));
    return { http: res.status, ok: res.ok && !!data && data.ok !== false, data };
  } catch (e) {
    return { http: 0, ok: false, data: { ok: false, code: e && e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK' } };
  } finally {
    clearTimeout(timer);
  }
}
