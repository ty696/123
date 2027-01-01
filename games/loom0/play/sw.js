/* LOOM-0 可玩客户端 · Service Worker（离线可玩）
 * 作用域：/play/（或子路径部署下的 /games/loom0/play/）；内核 /kernel/* 同源只读缓存。
 * 策略：导航 network-first 回落缓存的 index；API GET network-first 并缓存成功响应；静态资源 cache-first。
 * 版本：资源或策略变更时递增 CACHE_VERSION。
 */
const CACHE_VERSION = 'loom0-play-static-v3';
const SHELL_CACHE = CACHE_VERSION + '-shell';
const RUNTIME_CACHE = CACHE_VERSION + '-runtime';
const SCOPE = new URL('./', self.location.href).href;

/* 首屏可玩所需的最小外壳与内核依赖（相对当前作用域） */
const PRECACHE = [
  './',
  './achievements.js',
  './api.js',
  './app.js',
  './arena.js',
  './audio.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './index.html',
  './local-api.js',
  './manifest.webmanifest',
  './progress.js',
  './rank.js',
  './stage.js',
  './state-view.js',
  './style.css',
  './workshop.js',
  '../kernel/audio.js',
  '../kernel/community.js',
  '../kernel/daily.js',
  '../kernel/editor.js',
  '../kernel/fingerprint.js',
  '../kernel/invariant.js',
  '../kernel/leaderboard.js',
  '../kernel/level.js',
  '../kernel/pauli.js',
  '../kernel/prng.js',
  '../kernel/solver.js',
  '../kernel/tableau.js',
  '../kernel/tutorial.js',
  '../kernel/visual.js',
  '../kernel/vm.js',
  '../data/campaign.json'
].map((p) => new URL(p, SCOPE).href);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      /* 逐项预缓存：个别条目缺失（例如静态托管下没有 /api/levels）不拖垮整份离线外壳 */
      .then((cache) => Promise.allSettled(PRECACHE.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.indexOf('loom0-play-') === 0 && k.indexOf(CACHE_VERSION) !== 0)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /* 页面导航：优先网络，离线回落缓存的 index */
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(SCOPE + 'index.html', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(SCOPE + 'index.html')
          .then((hit) => hit || caches.match(SCOPE)))
    );
    return;
  }

  /* API GET（关卡、每日、榜单）：优先网络，成功后写入运行时缓存；断网回落缓存 */
  if (url.pathname.indexOf('/api/') !== -1) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          /* 仅按完整 URL 精确匹配，避免把别的关卡/榜单查询错配给当前请求 */
          const hit = await caches.match(req).catch(() => null);
          if (hit) return hit;
          return new Response(JSON.stringify({ ok: false, code: 'OFFLINE', detail: '当前离线，且没有缓存的响应' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' }
          });
        })
    );
    return;
  }

  /* 静态外壳与内核模块：缓存优先；未命中时走网络并补入运行时缓存 */
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          if (res && res.ok && (url.pathname.indexOf('/play/') !== -1 || url.pathname.indexOf('/kernel/') !== -1)) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => new Response('', { status: 504, statusText: 'OFFLINE' }));
    })
  );
});
