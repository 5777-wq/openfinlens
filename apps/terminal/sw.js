/* sw.js —— OpenFinLens 终端的离线壳（monorepo Phase 5 新增，范式沿用 Academy sw.js；Round 20 加固）
 *
 * 策略（Gemini 裁定 + Round 20 严格离线实测修订）：
 *   · data/*.json 与 api/v1/** 强制 Network-First——失败才回退缓存，绝不卡死旧行情；
 *   · 其余同源静态（js/css/assets/manifest/vendor）Cache-First + ignoreSearch：
 *     预缓存/缓存的资源直接命中（无 ?v 的资源键匹配带版本查询串的请求），未命中再走网络并写入缓存；
 *   · 安装时逐项预缓存核心壳（index/manifest/css/js/lazy/vendor），单项失败不拖垮整壳；
 *   · 缓存写入一律在响应的 Promise 内 await 完成（不再 fire-and-forget，避免 worker 提前退出导致壳资源没落盘）；
 *   · 激活时清掉所有旧版 ofl-* 缓存（版本号一变即整体换代）；
 *   · 只缓存同源 https（本地 127.0.0.1/localhost 例外）；跨域行情接口一律放行不缓存。
 * 所有缓存读写都是「尽力而为」：Cache API 抛错只能让离线能力变弱，不能让在线访问失败。
 */

'use strict';

const CACHE = 'ofl-v54';                // ← 发版时修改这个版本号（20270102j：Electron 一体化无边框顶栏 + 全站通用分段滑块 + 滚动景深 + 光学字号数字统一 + AI Harness 体验精修）
const CACHE_PREFIX = 'ofl-';            // activate 只清本站自己的旧缓存

const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  // Round 20：核心壳资源预缓存（不带 ?v 查询串；静态匹配走 ignoreSearch，发版换 CACHE 会整体换代）
  'css/bundle.css',
  'js/bundle.js',
  'js/bundle-lazy.js',
  'core/vendor/lightweight-charts.standalone.production.js',
];

/** 只允许同源 + 安全上下文进入缓存。 */
function isCacheable(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}

function putIfCacheable(cache, request, response) {
  if (!response || !response.ok) return Promise.resolve();
  let target = request;
  try { target = new URL(request.url); } catch (e) { /* 保留原 request */ }
  if (target && typeof target === 'object' && target.range) return Promise.resolve();
  return cache.put(request, response).catch(() => { /* 尽力而为 */ });
}

function isDataFirst(url) {
  // /data/、/api/ 以及站点根的最新 APK 更新元数据（apk-update.json）走 Network-First，避免 SW 缓存旧版本
  const p = url.pathname;
  return p.indexOf('/data/') >= 0 || p.indexOf('/api/') >= 0 || p.indexOf('/apk-update.json') >= 0;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // 逐项预缓存：单项 404/超时不影响其余壳资源（旧版 addAll 会因一项失败整批放弃）
      .then((c) => Promise.allSettled(PRECACHE.map((u) =>
        c.add(new Request(u, { cache: 'reload' })).catch(() => { /* 单项失败忽略 */ }))))
      .then(() => self.skipWaiting())
      .catch(() => { /* 壳缓存失败不影响在线访问 */ }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .catch(() => { /* 尽力而为 */ }),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (!isCacheable(url)) return;               // 跨域行情接口一律放行
  if (url.pathname.indexOf('/proxy') === 0 || url.pathname.indexOf('/_desktop/') === 0) return;  // 本地/桌面代理与控制接口直通网络

  if (isDataFirst(url)) {
    // 行情/采集产物：Network-First——新数据到手就回，断网才回退缓存，绝不给旧行情
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        try {
          const copy = res.clone();
          const c = await caches.open(CACHE);
          await putIfCacheable(c, req, copy);
        } catch (e) { /* 写缓存失败不影响响应 */ }
        return res;
      } catch (e) {
        const hit = await caches.match(req).catch(() => null);
        if (hit) return hit;
        return new Response(JSON.stringify({ stale: true, offline: true }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      }
    })());
    return;
  }

  // 其余同源静态：Cache-First + ignoreSearch（预缓存的无 ?v 键可匹配带版本查询串的请求；
  // 发版时 CACHE 名更换、activate 清旧缓存、下一次 install 重新预缓存，不会卡旧资源）
  event.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true }).catch(() => null);
    if (cached) return cached;
    try {
      const res = await fetch(req);
      try {
        const copy = res.clone();
        const c = await caches.open(CACHE);
        await putIfCacheable(c, req, copy);
      } catch (e) { /* 尽力而为 */ }
      return res;
    } catch (e) {
      return cached || Response.error();
    }
  })());
});
