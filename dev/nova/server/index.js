/* NOVA M4 · HTTP 服务启动入口
 * 默认双栈监听 PORT（缺省 4174），数据落在应用目录内 .data/。
 * PORT / HOST / NOVA_PORT / NOVA_HOST / NOVA_DATA_DIR / NOVA_CORS_ORIGIN / NOVA_WRITE_LIMIT
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NovaStore } from './store.js';
import { createApiServer, API_VERSION } from './http.js';
import { createLlmProvider } from './llmProvider.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function startServer({
  host = process.env.HOST || process.env.NOVA_HOST || '',
  port = Number(process.env.PORT || process.env.NOVA_PORT || 4174),
  dataDir = process.env.NOVA_DATA_DIR || path.join(ROOT, '.data'),
  corsOrigin = process.env.NOVA_CORS_ORIGIN || '',
  writeLimit = Number(process.env.NOVA_WRITE_LIMIT || 120),
  judgeProvider = createLlmProvider(),
  quiet = false
} = {}) {
  const store = new NovaStore(dataDir);
  const server = createApiServer({ store, corsOrigin, writeLimit, root: ROOT, judgeProvider });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    const onListen = () => {
      server.off('error', reject);
      const addr = server.address();
      const shown = host || '::';
      const integrity = store.integrity();
      if (!quiet) {
        console.log(`[NOVA M4 API ${API_VERSION}] http://${shown}:${addr.port}/`);
        console.log(`  数据目录: ${store.dir}`);
        console.log(`  启动重演复核: sessions=${integrity.sessions} bad=${integrity.bad.length} recovery=${integrity.recovery.length}`);
        console.log(`  LLM Judge: ${judgeProvider.mode} (${judgeProvider.status})` +
          (judgeProvider.endpointHost ? ` endpoint=${judgeProvider.endpointHost}` : ''));
      }
      resolve({ server, store, host: shown, port: addr.port, dataDir: store.dir });
    };
    if (host) server.listen(port, host, onListen);
    else server.listen(port, onListen);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  startServer().catch(e => {
    console.error('[NOVA M4 API] 启动失败:', e && e.message || e);
    process.exitCode = 1;
  });
}
