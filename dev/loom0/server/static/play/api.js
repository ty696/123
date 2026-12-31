/* LOOM-0 可玩客户端 · API helper
 * 使用相对路径（../../api/）解析，兼容站点根部署与 /games/loom0/ 子路径部署。
 * 静态托管（无 Node 后端的站点）由构建脚本在页面里置 __LOOM0_STATIC__=true，此时代为调用
 * 同目录的 local-api.js（浏览器内实现，校验规则与内核一致，数据只存本机）。
 */
import { localApi } from './local-api.js';

export const STATIC_MODE = globalThis.__LOOM0_STATIC__ === true;

const API_ROOT = new URL('../../api/', location.href);

export async function api(path, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  if (STATIC_MODE) return localApi(path, { method, body });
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
