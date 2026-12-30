/* LOOM-0 M4 · HTTP 服务启动入口
 * 默认双栈监听（兼容 IPv4 127.0.0.1 与 IPv6 ::1，避免 localhost 探测回退超时）；可用环境变量配置。
 * PORT / HOST / LOOM0_DATA_DIR / LOOM0_CORS_ORIGIN / LOOM0_BOARD_MODE / LOOM0_WRITE_LIMIT
 * 线上单端口发布：监听 PORT，数据落在应用目录内 .data/
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import campaign from '../data/campaign.json' with { type: 'json' };
import { M4Store } from './store.js';
import { createApiServer, API_VERSION } from './http.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function startServer({
  host = process.env.HOST || process.env.LOOM0_HOST || undefined,
  port = Number(process.env.PORT || process.env.LOOM0_PORT || 4173),
  dataDir = process.env.LOOM0_DATA_DIR || path.join(ROOT, '.data'),
  corsOrigin = process.env.LOOM0_CORS_ORIGIN || '',
  boardMode = process.env.LOOM0_BOARD_MODE || 'campaign',
  writeLimit = Number(process.env.LOOM0_WRITE_LIMIT || 120),
  quiet = false
} = {}) {
  const store = new M4Store({ dataDir, campaign, boardMode });
  const loaded = store.load();
  const server = createApiServer({ store, campaign, corsOrigin, writeLimit });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    const onListen = () => {
      const addr = server.address();
      if (!quiet) {
        console.log(`[LOOM-0 M4 API ${API_VERSION}] http://${host || 'localhost'}:${addr.port}/`);
        console.log(`  数据目录: ${dataDir}`);
        console.log(`  启动复核: board=${loaded.board.rows} community=${loaded.community.records} recovery=${loaded.recovery.length}`);
      }
      resolve({ server, store, host, port: addr.port, dataDir });
    };
    if (host) server.listen(port, host, onListen);
    else server.listen(port, onListen);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer().then(({ server }) => {
    const shutdown = () => server.close(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }).catch((e) => {
    console.error('[LOOM-0 M4 API] 启动失败:', e.message);
    process.exit(1);
  });
}
