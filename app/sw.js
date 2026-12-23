// ============================================================================
// app/sw.js —— Service Worker（M5 PWA）
//
// CACHE = 'overload-v1'：改缓存清单或发布新版本时，把版本号 +1。
// 预缓存清单写死（浏览器没有构建步骤，没法扫依赖），**新增 app 启动路径上的
// 文件必须同步加进来**，否则离线时模块图会断。
//   · 静态资源：cache-first
//   · cartridges/index.json 与 *.cart.json：network-first + 2.5s 超时回退缓存
//   · 非 GET、chrome-extension://、跨域：一律不接管
// install 时 skipWaiting；activate 清旧 cache + clients.claim。
// ============================================================================

const CACHE = 'overload-v17';

// 相对 SW 自身位置（/app/sw.js）解析，作用域就是 /app/
const PRECACHE = [
  './index.html',
  './css/app.css',
  './css/exam.css',
  './css/wrong.css',
  './css/experience.css',
  './js/main.js',
  './js/shortcuts.js',
  './js/folders.js',
  './js/random-mix.js',
  './js/shuffle.js',
  './js/cart-spec.js',
  './js/dialog.js',
  './js/db.js',
  './js/attempt-store.js',
  './js/download.js',
  './js/backup.js',
  './js/cart.js',
  './js/cart-rules.mjs',
  './js/grade.js',
  './js/md.js',
  './js/views/shelf.js',
  './js/views/exam.js',
  './js/views/study.js',
  './js/views/result.js',
  './js/views/wrong.js',
  './js/views/settings.js',
  './manifest.webmanifest',
  './assets/icon-192.png',
];

const NETWORK_TIMEOUT = 2500;

/* --------------------------------------------------------------------------
   安装 / 激活
   -------------------------------------------------------------------------- */

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('overload-') && key !== CACHE).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/* --------------------------------------------------------------------------
   取缓存：导航请求（/app/）退到预缓存的 index.html
   -------------------------------------------------------------------------- */

async function matchShell(cache, request) {
  const hit = await cache.match(request);
  if (hit) return hit;
  if (request.mode === 'navigate') {
    return (await cache.match('./index.html')) || null;
  }
  return null;
}

function unavailable(request) {
  return new Response(
    request.mode === 'navigate' ? '离线，且这一页没有缓存。' : '',
    { status: 504, statusText: 'Offline', headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
  );
}

/* --------------------------------------------------------------------------
   cache-first：静态资源
   -------------------------------------------------------------------------- */

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await matchShell(cache, request);
  if (hit) return hit;

  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    return unavailable(request);
  }
}

/* --------------------------------------------------------------------------
   network-first：卡带目录与卡带本体（本地开发时刚生成的文件要能立刻读到）
   -------------------------------------------------------------------------- */

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await matchShell(cache, request);

  const network = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);

  const timeout = new Promise((resolve) => {
    setTimeout(() => resolve(null), NETWORK_TIMEOUT);
  });

  const winner = await Promise.race([network, timeout]);
  if (winner) return winner;
  if (hit) return hit;

  // 超时后网络可能还在路上：再等一次（最多一个超时周期），拿不到就认离线
  const late = await network;
  return late || unavailable(request);
}

/* --------------------------------------------------------------------------
   fetch 分流
   -------------------------------------------------------------------------- */

self.addEventListener('fetch', (event) => {
  const request = event.request;

  // 不缓存 POST / PUT / DELETE 等
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }

  // chrome-extension: / data: / blob: 全不接管
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;

  const isCartridge = url.pathname.endsWith('/cartridges/index.json')
    || url.pathname.endsWith('.cart.json')
    || url.pathname.includes('/cartridges/');

  event.respondWith(isCartridge ? networkFirst(request) : cacheFirst(request));
});
