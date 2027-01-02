// scripts/serve.mjs —— monorepo 统一零依赖本地服务器 + 系统代理网关 + 磁盘快照缓存
// 路由：
//   /                  → apps/terminal/index.html（空则回退仓库根旧布局）
//   /core/*            → core/*
//   /academy/*         → apps/academy/*
//   /proxy?url=...     → 白名单本地代理（自动补 Referer/UA、GBK 字节透传、东财限流熔断、TTL 缓存）
//   /_desktop/*        → 桌面版状态诊断、清缓存、一键同步远端 data 分支快照
//   /data/* /api/*     → .data-local（新鲜直返 / 过期 SWR 后台更新）→ 远端 data 分支（走系统代理）→ 仓库副本 → 404
//   其余               → apps/terminal 站点根
//
// 导出：createServer / startServer（供 desktop/main.mjs 直接 import，port:0 自动分配空闲端口）
// CLI：node scripts/serve.mjs [port]（默认 8765）
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REMOTE_DATA_BASE = 'https://raw.githubusercontent.com/5777-wq/openfinlens/data/';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml; charset=utf-8', '.map': 'application/json; charset=utf-8',
};

const PROXY_ALLOW_HOSTS = new Set([
  // worker.js 既有 20 个主机
  'qt.gtimg.cn',
  'web.ifzq.gtimg.cn',
  'ifzq.gtimg.cn',
  'proxy.finance.qq.com',
  'hq.sinajs.cn',
  'feed.mix.sina.com.cn',
  'push2.eastmoney.com',
  'push2delay.eastmoney.com',
  'push2his.eastmoney.com',
  'push2hisdelay.eastmoney.com',
  'searchapi.eastmoney.com',
  'search-codetable.eastmoney.com',
  'reportapi.eastmoney.com',
  'np-listapi.eastmoney.com',
  'api.binance.com',
  'api1.binance.com',
  'data-api.binance.vision',
  'www.okx.com',
  'aws.okx.com',
  'api.coinpaprika.com',
  'api.coingecko.com',
  'api.stlouisfed.org',
  // 本地/桌面代理新增必需公开主机
  'vip.stock.finance.sina.com.cn',
  'datacenter-web.eastmoney.com',
  'www.deribit.com',
  'fund.eastmoney.com',
  'fundmobapi.eastmoney.com',
  'api.worldbank.org',
  'financialmodelingprep.com',
  's3-symbol-logo.tradingview.com',
  'datacenter.eastmoney.com',
  'api.nasdaq.com',
  // 7×24 多源极速财经快讯公开主机
  'flash-api.jin10.com',
  'www.jin10.com',
  'm.cls.cn',
  'api-one-wscn.awtmt.com',
  'www.gelonghui.com',
  'np-weblist.eastmoney.com',
  'zhibo.sina.com.cn',
]);

const PROXY_FIRST_HOSTS = [
  'raw.githubusercontent.com',
  'api.github.com',
  'binance.vision',
  'binance.com',
  'okx.com',
  'deribit.com',
  'coinpaprika.com',
  'coingecko.com',
  'worldbank.org',
  'stlouisfed.org',
  's3-symbol-logo.tradingview.com',
];

const CORE_SNAPSHOTS = [
  'data/us-signals.json',
  'data/alt-indices.json',
  'data/events/global-events.json',
  'data/events/polymarket.json',
  'data/events/polymarket-history.json',
  'data/actors/13f.json',
  'data/actors/etf.json',
  'data/actors/fundholds.json',
];

const FAST_STALE_MS = 15 * 60 * 1000;
const SLOW_STALE_MS = 6 * 3600 * 1000;
const MAX_PROXY_CACHE = 300;
const EM_MAX_CONCURRENCY = 4;
const EM_MIN_INTERVAL_MS = 40;

function typeOf(rel) {
  return TYPES[path.extname(rel).toLowerCase()] || 'application/octet-stream';
}

function safeJoin(base, rel) {
  const clean = String(rel).replace(/^\/+/, '');
  const abs = path.resolve(base, clean || '.');
  return abs === base || abs.startsWith(base + path.sep) ? abs : null;
}

function parseProxyUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // Windows 常见形态：http=127.0.0.1:7890;https=127.0.0.1:7890 或 127.0.0.1:7890
  let picked = s;
  if (s.includes('=')) {
    const map = {};
    for (const part of s.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) map[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
    }
    picked = map.https || map.http || '';
    if (!picked) return null;
  }
  const withScheme = /^https?:\/\//i.test(picked) ? picked : 'http://' + picked;
  try {
    const u = new URL(withScheme);
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    if (!u.hostname || !Number.isFinite(port)) return null;
    return { host: u.hostname, port, url: `${u.protocol}//${u.hostname}:${port}` };
  } catch {
    return null;
  }
}

export function detectSystemProxy() {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const parsed = parseProxyUrl(process.env[key]);
    if (parsed) return parsed;
  }
  if (process.platform === 'win32') {
    try {
      const en = execFileSync('reg', [
        'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyEnable',
      ], { encoding: 'utf8', timeout: 2500, windowsHide: true });
      if (/0x1\b/i.test(en)) {
        const srv = execFileSync('reg', [
          'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyServer',
        ], { encoding: 'utf8', timeout: 2500, windowsHide: true });
        const m = srv.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
        if (m) {
          const parsed = parseProxyUrl(m[1].trim());
          if (parsed) return parsed;
        }
      }
    } catch { /* 无代理或受限环境 */ }
  } else if (process.platform === 'darwin') {
    try {
      const out = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 2500 });
      const en = /HTTPSEnable\s*:\s*1/.test(out) || /HTTPEnable\s*:\s*1/.test(out);
      if (en) {
        const hm = out.match(/HTTPSProxy\s*:\s*(\S+)/) || out.match(/HTTPProxy\s*:\s*(\S+)/);
        const pm = out.match(/HTTPSPort\s*:\s*(\d+)/) || out.match(/HTTPPort\s*:\s*(\d+)/);
        if (hm && pm) return parseProxyUrl(`${hm[1]}:${pm[1]}`);
      }
    } catch { /* 忽略 */ }
  }
  return null;
}

function shouldPreferProxy(hostname) {
  const h = String(hostname || '').toLowerCase();
  return PROXY_FIRST_HOSTS.some(p => h === p || h.endsWith('.' + p));
}

function isPush2Host(hostname) {
  return /^(\d+\.)?push2(delay|his|hisdelay)?\.eastmoney\.com$/i.test(String(hostname || ''));
}

function headersFor(host) {
  const h = {
    'User-Agent': DESKTOP_UA,
    Accept: '*/*',
  };
  if (host === 'fundmobapi.eastmoney.com') {
    h['User-Agent'] = MOBILE_UA;
    h.Accept = 'application/json, text/plain, */*';
    h.Referer = 'https://fundmobapi.eastmoney.com/';
  } else if (host === 'flash-api.jin10.com') {
    h['x-app-id'] = 'bVBF4FyRTn5NJF5n';
    h['x-version'] = '1.0.0';
    h.Accept = 'application/json, text/plain, */*';
    h.Referer = 'https://www.jin10.com/';
  } else if (host === 'www.jin10.com') {
    h.Referer = 'https://www.jin10.com/';
  } else if (host === 'm.cls.cn') {
    h.Accept = 'application/json, text/plain, */*';
    h.Referer = 'https://www.cls.cn/';
  } else if (host === 'api-one-wscn.awtmt.com') {
    h.Accept = 'application/json, text/plain, */*';
    h.Referer = 'https://wallstreetcn.com/';
  } else if (host === 'www.gelonghui.com') {
    h.Accept = 'application/json, text/plain, */*';
    h.Referer = 'https://www.gelonghui.com/';
  } else if (host.includes('sina')) h.Referer = 'https://finance.sina.com.cn/';
  else if (host.includes('eastmoney')) h.Referer = 'https://quote.eastmoney.com/';
  else if (host.includes('gtimg') || host === 'proxy.finance.qq.com') h.Referer = 'https://gu.qq.com/';
  else if (host.includes('nasdaq')) {
    h.Accept = 'application/json, text/plain, */*';
    h['Accept-Language'] = 'en-US,en;q=0.9';
    h.Origin = 'https://www.nasdaq.com';
    h.Referer = 'https://www.nasdaq.com/';
  }
  return h;
}

function proxyTtlFor(u) {
  const h = u.hostname.toLowerCase();
  if (u.searchParams.get('fresh') === '1') return 0;
  if (h === 'flash-api.jin10.com' || h === 'www.jin10.com' || h === 'm.cls.cn' ||
      h === 'api-one-wscn.awtmt.com' || h === 'www.gelonghui.com' ||
      h === 'np-weblist.eastmoney.com' || h === 'zhibo.sina.com.cn') return 15000;
  if (h === 'financialmodelingprep.com' || h === 's3-symbol-logo.tradingview.com') return 86400000;
  if (h === 'datacenter.eastmoney.com' || h === 'api.nasdaq.com' ||
      u.pathname.includes('FundMNDetailInformation') || u.pathname.includes('FundMNInverstPosition')) return 1800000;
  if (h.includes('kline') || u.pathname.includes('/kline/') || u.pathname.includes('/mkline') ||
      u.pathname.includes('newfqkline') || u.pathname.includes('fqkline')) {
    const end = u.searchParams.get('end');
    const endTime = u.searchParams.get('endTime');
    const paramParts = String(u.searchParams.get('param') || '').split(',');
    const tcEnd = paramParts.length >= 4 ? paramParts[3] : '';
    if ((end && end !== '20500101') || endTime || /^\d{4}-\d{2}-\d{2}$/.test(tcEnd)) return 1800000;
    return 300000;
  }
  if (h.includes('datacenter') ||
      h.includes('worldbank') || h.includes('coinpaprika') || h.includes('coingecko') ||
      h.includes('fund.eastmoney') || h.includes('fundmobapi')) return 120000;
  if (h.includes('list') || h.includes('report') || h.includes('vip.stock.finance.sina') ||
      u.pathname.includes('/roll/')) return 30000;
  return 10000;
}

function staleMsFor(rel) {
  if (/us-signals\.json|global-events\.json|polymarket/.test(rel)) return FAST_STALE_MS;
  return SLOW_STALE_MS;
}

function decodeChunked(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const crlf = buf.indexOf('\r\n', i);
    if (crlf === -1) break;
    const sizeStr = buf.subarray(i, crlf).toString('ascii').split(';')[0].trim();
    const size = parseInt(sizeStr, 16);
    if (!Number.isFinite(size) || size === 0) break;
    const start = crlf + 2;
    const end = start + size;
    if (end > buf.length) {
      out.push(buf.subarray(start));
      break;
    }
    out.push(buf.subarray(start, end));
    i = end + 2;
  }
  return Buffer.concat(out);
}

function maybeDecompress(buf, headers) {
  const ce = String((headers && headers['content-encoding']) || '').toLowerCase();
  if (!buf || !buf.length || !ce) return buf;
  try {
    if (ce.includes('gzip')) return zlib.gunzipSync(buf);
    if (ce.includes('br')) return zlib.brotliDecompressSync(buf);
    if (ce.includes('deflate')) return zlib.inflateSync(buf);
  } catch { /* 解压失败则保留原始字节 */ }
  return buf;
}

function rawHttpRequest(targetUrl, { headers = {}, timeoutMs = 12000, proxy = null, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(targetUrl); } catch (e) { return reject(e); }
    const isHttps = u.protocol === 'https:';
    const port = Number(u.port) || (isHttps ? 443 : 80);
    const reqHeaders = { Host: u.host, 'Accept-Encoding': 'gzip, deflate', Connection: 'close', ...headers };

    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err ? reject(err) : resolve(val);
    };

    const cleanupRefs = [];
    const timer = setTimeout(() => {
      cleanupRefs.forEach(fn => { try { fn(); } catch { /* ignore */ } });
      done(new Error('upstream timeout'));
    }, timeoutMs);

    const handleRedirectOrResolve = (statusCode, resHeaders, body) => {
      const cleanHeaders = { ...resHeaders };
      if (cleanHeaders['content-encoding']) {
        body = maybeDecompress(body, cleanHeaders);
        delete cleanHeaders['content-encoding'];
        delete cleanHeaders['content-length'];
      }
      if ([301, 302, 303, 307, 308].includes(statusCode) && cleanHeaders.location && redirects < 3) {
        let nextUrl;
        try { nextUrl = new URL(cleanHeaders.location, u).href; } catch { return done(null, { status: statusCode, headers: cleanHeaders, body }); }
        if (!/^https?:\/\//i.test(nextUrl)) return done(null, { status: statusCode, headers: cleanHeaders, body });
        clearTimeout(timer);
        settled = true;
        rawHttpRequest(nextUrl, { headers, timeoutMs, proxy, redirects: redirects + 1 }).then(resolve, reject);
        return;
      }
      done(null, { status: statusCode, headers: cleanHeaders, body });
    };

    if (proxy && isHttps) {
      const cReq = http.request({
        host: proxy.host,
        port: proxy.port,
        method: 'CONNECT',
        path: `${u.hostname}:${port}`,
      });
      cleanupRefs.push(() => cReq.destroy());
      cReq.on('connect', (res, socket) => {
        cleanupRefs.push(() => socket.destroy());
        if (res.statusCode !== 200) {
          socket.destroy();
          return done(new Error('proxy CONNECT ' + res.statusCode));
        }
        const tlsSock = tls.connect({ socket, servername: u.hostname });
        cleanupRefs.push(() => tlsSock.destroy());
        const gReq = http.request({
          createConnection: () => tlsSock,
          host: u.host,
          path: u.pathname + u.search,
          method: 'GET',
          headers: { ...reqHeaders, Connection: 'keep-alive' },
        }, (gRes) => {
          const chunks = [];
          gRes.on('data', d => chunks.push(d));
          gRes.on('end', () => {
            const body = Buffer.concat(chunks);
            const cl = gRes.headers['content-length'] ? Number(gRes.headers['content-length']) : null;
            if (cl !== null && Number.isFinite(cl) && body.length < cl) {
              try { tlsSock.destroy(); } catch { /* ignore */ }
              return done(new Error(`truncated upstream response (${body.length}/${cl})`));
            }
            try { tlsSock.destroy(); } catch { /* ignore */ }
            handleRedirectOrResolve(gRes.statusCode || 0, gRes.headers, body);
          });
          gRes.on('error', e => done(e));
        });
        cleanupRefs.push(() => gReq.destroy());
        gReq.on('error', e => done(e));
        gReq.end();
      });
      cReq.on('error', e => done(e));
      cReq.end();
      return;
    }

    const mod = isHttps ? https : http;
    const opts = (proxy && !isHttps)
      ? { host: proxy.host, port: proxy.port, path: u.href, method: 'GET', headers: reqHeaders }
      : { hostname: u.hostname, port, path: u.pathname + u.search, method: 'GET', headers: reqHeaders };
    const req = mod.request(opts, (res) => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => handleRedirectOrResolve(res.statusCode || 0, res.headers, Buffer.concat(chunks)));
      res.on('error', e => done(e));
    });
    cleanupRefs.push(() => req.destroy());
    req.on('error', e => done(e));
    req.end();
  });
}

function send(req, res, code, body, type, extraHeaders = {}) {
  res.writeHead(code, {
    'content-type': type,
    'cache-control': 'no-store',
    'content-length': body.length,
    ...extraHeaders,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function sendJson(req, res, code, obj, extraHeaders = {}) {
  send(req, res, code, Buffer.from(JSON.stringify(obj)), TYPES['.json'], extraHeaders);
}

function page(title, bodyHtml) {
  return Buffer.from(
    '<!doctype html><meta charset="utf-8"><title>' + title + '</title>' +
    '<body style="font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;line-height:1.7">' +
    bodyHtml + '</body>',
  );
}

function listDir(dirRoot, urlBase) {
  const base = urlBase.replace(/\/+$/, '') + '/';
  const rows = fs.readdirSync(dirRoot, { withFileTypes: true })
    .map((d) => '<li><a href="' + base + d.name + (d.isDirectory() ? '/' : '') + '">' +
      d.name + (d.isDirectory() ? '/' : '') + '</a></li>')
    .join('');
  return page('index of ' + base, '<h3>index of ' + base + '</h3><ul>' + rows + '</ul>');
}

function writeAtomic(filePath, buf) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, filePath);
}

function readGeneratedAt(buf) {
  try {
    const m = buf.toString('utf8', 0, Math.min(buf.length, 1024)).match(/"(generatedAt|updatedAt|asOf)"\s*:\s*"([^"]+)"/);
    return m ? m[2] : null;
  } catch { return null; }
}

export function createServer(options = {}) {
  const ROOT = path.resolve(options.root || DEFAULT_ROOT);
  const TERMINAL_DIR = path.join(ROOT, 'apps', 'terminal');
  const ACADEMY_DIR = path.join(ROOT, 'apps', 'academy');
  const CORE_DIR = path.join(ROOT, 'core');
  const LOCAL_OVERRIDE = path.resolve(options.dataCacheDir || path.join(ROOT, '.data-local'));
  const startedAt = Date.now();
  const sysProxy = options.proxy === undefined ? detectSystemProxy() : options.proxy;

  const proxyCache = new Map();     // url → { status, contentType, body, at, ttl }
  const proxyInflight = new Map();  // url → Promise
  const remoteInflight = new Map(); // rel → Promise

  // 东财 push2 并发闸门 + 熔断器
  const emCircuit = { open: false, fails: 0, until: 0 };
  let emActive = 0;
  let emLastAt = 0;
  const emQueue = [];

  function resetEmCircuit() {
    emCircuit.open = false;
    emCircuit.fails = 0;
    emCircuit.until = 0;
  }

  function emCircuitOpen() {
    if (emCircuit.until && Date.now() < emCircuit.until) {
      emCircuit.open = true;
      return true;
    }
    emCircuit.open = false;
    return false;
  }

  function emRecordFail() {
    emCircuit.fails++;
    const wait = Math.min(300000, 30000 * Math.pow(2, Math.max(0, emCircuit.fails - 1)));
    emCircuit.until = Date.now() + wait;
    emCircuit.open = true;
  }

  function emRecordOk() {
    resetEmCircuit();
  }

  function runEmQueued(task) {
    return new Promise((resolve, reject) => {
      emQueue.push({ task, resolve, reject });
      drainEmQueue();
    });
  }

  function drainEmQueue() {
    while (emActive < EM_MAX_CONCURRENCY && emQueue.length) {
      const wait = Math.max(0, EM_MIN_INTERVAL_MS - (Date.now() - emLastAt));
      const item = emQueue.shift();
      emActive++;
      const go = () => {
        emLastAt = Date.now();
        Promise.resolve().then(item.task).then(item.resolve, item.reject).finally(() => {
          emActive--;
          drainEmQueue();
        });
      };
      if (wait > 0) setTimeout(go, wait);
      else go();
    }
  }

  async function upstreamFetch(targetUrl, { headers = {}, timeoutMs = 9000 } = {}) {
    const u = new URL(targetUrl);
    const preferProxy = !!sysProxy && shouldPreferProxy(u.hostname);
    if (preferProxy) {
      try {
        return await rawHttpRequest(targetUrl, { headers, timeoutMs, proxy: sysProxy });
      } catch (proxyErr) {
        try { return await rawHttpRequest(targetUrl, { headers, timeoutMs, proxy: null }); }
        catch { throw proxyErr; }
      }
    }
    try {
      return await rawHttpRequest(targetUrl, { headers, timeoutMs, proxy: null });
    } catch (directErr) {
      if (sysProxy && !isPush2Host(u.hostname)) {
        try { return await rawHttpRequest(targetUrl, { headers, timeoutMs, proxy: sysProxy }); }
        catch { /* 保留原始错误 */ }
      }
      throw directErr;
    }
  }

  function sanitizeDataishRel(rel) {
    const raw = String(rel || '').replace(/^\/+/, '');
    if (!raw || raw.includes('\0') || raw.includes('\\')) return null;
    const parts = raw.split('/');
    if (parts.some(p => !p || p === '.' || p === '..')) return null;
    try {
      const redecoded = decodeURIComponent(raw);
      if (redecoded.includes('\0') || redecoded.includes('\\') || redecoded.split('/').some(p => !p || p === '.' || p === '..')) {
        return null;
      }
    } catch {
      return null;
    }
    const clean = parts.join('/');
    if (!/^(?:data|api)\/.+/.test(clean)) return null;
    if (!safeJoin(LOCAL_OVERRIDE, clean) || !safeJoin(ROOT, clean)) return null;
    return clean;
  }

  async function fetchRemoteSnapshot(rel, timeoutMs = 8000) {
    const cleanRel = sanitizeDataishRel(rel);
    if (!cleanRel) return null;
    if (remoteInflight.has(cleanRel)) return remoteInflight.get(cleanRel);
    const p = (async () => {
      try {
        const res = await upstreamFetch(REMOTE_DATA_BASE + cleanRel, {
          headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json,*/*' },
          timeoutMs,
        });
        if (res.status < 200 || res.status >= 300 || !res.body || !res.body.length) return null;
        if (cleanRel.endsWith('.json')) {
          JSON.parse(res.body.toString('utf8'));
        }
        const dest = safeJoin(LOCAL_OVERRIDE, cleanRel);
        if (dest) {
          try { writeAtomic(dest, res.body); } catch { /* 写缓存失败仍返回内存响应 */ }
        }
        return res.body;
      } catch {
        return null;
      }
    })().finally(() => { remoteInflight.delete(cleanRel); });
    remoteInflight.set(cleanRel, p);
    return p;
  }

  async function serveDataish(req, res, rel) {
    const cleanRel = sanitizeDataishRel(rel);
    if (!cleanRel) return send(req, res, 403, Buffer.from('forbidden'), 'text/plain; charset=utf-8');
    const type = typeOf(cleanRel);
    const override = safeJoin(LOCAL_OVERRIDE, cleanRel);
    const staleMs = staleMsFor(cleanRel);

    if (override && fs.existsSync(override) && fs.statSync(override).isFile()) {
      const stat = fs.statSync(override);
      const ageMs = Date.now() - stat.mtimeMs;
      const buf = fs.readFileSync(override);
      if (ageMs > staleMs) {
        // 过期但先秒回本地磁盘缓存，后台静默走系统代理更新
        void fetchRemoteSnapshot(cleanRel, 10000);
        return send(req, res, 200, buf, type, { 'x-data-cache': 'STALE' });
      }
      return send(req, res, 200, buf, type, { 'x-data-cache': 'HIT' });
    }

    const remote = await fetchRemoteSnapshot(cleanRel, 8000);
    if (remote) return send(req, res, 200, remote, type, { 'x-data-cache': 'REMOTE' });

    const repo = safeJoin(ROOT, cleanRel);
    if (repo && fs.existsSync(repo) && fs.statSync(repo).isFile()) {
      return send(req, res, 200, fs.readFileSync(repo), type, { 'x-data-cache': 'REPO' });
    }
    send(req, res, 404, Buffer.from('not found: ' + cleanRel), 'text/plain; charset=utf-8');
  }

  async function handleProxy(req, res, reqUrlObj) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': '*' };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'access-control-max-age': '86400' });
      res.end();
      return;
    }
    const target = reqUrlObj.searchParams.get('url');
    if (!target) return send(req, res, 400, Buffer.from('missing url'), 'text/plain; charset=utf-8', cors);

    let t;
    try { t = new URL(target); } catch { return send(req, res, 400, Buffer.from('bad url'), 'text/plain; charset=utf-8', cors); }
    if (!/^https?:$/.test(t.protocol)) return send(req, res, 400, Buffer.from('bad scheme'), 'text/plain; charset=utf-8', cors);
    if (!PROXY_ALLOW_HOSTS.has(t.hostname.toLowerCase())) {
      return send(req, res, 403, Buffer.from('host not allowed: ' + t.hostname), 'text/plain; charset=utf-8', cors);
    }

    const hostLower = t.hostname.toLowerCase();
    const isFmp = hostLower === 'financialmodelingprep.com';
    const isTv = hostLower === 's3-symbol-logo.tradingview.com';
    const isFmpLogo = isFmp && !t.pathname.includes('..') && /^\/image-stock\/[A-Za-z0-9][A-Za-z0-9._-]*\.png$/i.test(t.pathname);
    const isTvLogo = isTv && !t.pathname.includes('..') && /^\/[a-z0-9][a-z0-9-]{0,96}--big\.svg$/i.test(t.pathname);
    if ((isFmp && !isFmpLogo) || (isTv && !isTvLogo)) {
      return send(req, res, 403, Buffer.from('path not allowed: ' + t.pathname), 'text/plain; charset=utf-8', cors);
    }
    const isLogoReq = isFmpLogo || isTvLogo;
    const logoMime = isTvLogo ? 'image/svg+xml' : 'image/png';

    const ttl = proxyTtlFor(t);
    const cacheKey = t.href;
    const staleHit = proxyCache.get(cacheKey);
    const isEmPush = isPush2Host(t.hostname);
    if (isEmPush && emCircuitOpen()) {
      if (staleHit && staleHit.status === 200) {
        return send(req, res, staleHit.status, staleHit.body, staleHit.contentType, { ...cors, 'x-proxy-cache': 'STALE', 'x-proxy-host': t.hostname });
      }
      return sendJson(req, res, 503, { error: 'eastmoney circuit open', until: emCircuit.until }, { ...cors, 'x-proxy-cache': 'CIRCUIT' });
    }
    const LOGO_DISK_TTL_MS = 30 * 86400 * 1000;
    let logoFile = null;
    let hasStaleLogo = false;
    if (isLogoReq) {
      logoFile = safeJoin(path.join(LOCAL_OVERRIDE, 'logos'), path.basename(t.pathname));
      if (logoFile && fs.existsSync(logoFile)) {
        try {
          const stat = fs.statSync(logoFile);
          if (stat.isFile() && stat.size > 100) {
            if (ttl > 0 && Date.now() - stat.mtimeMs < LOGO_DISK_TTL_MS) {
              return send(req, res, 200, fs.readFileSync(logoFile), logoMime, {
                ...cors,
                'cache-control': 'public, max-age=2592000',
                'x-proxy-cache': 'DISK',
                'x-proxy-host': t.hostname,
              });
            }
            hasStaleLogo = true;
          }
        } catch { /* 读取磁盘缓存失败则走网络 */ }
      }
    }

    if (ttl > 0) {
      const hit = proxyCache.get(cacheKey);
      if (hit && Date.now() - hit.at < hit.ttl) {
        const hitHeaders = { ...cors, 'x-proxy-cache': 'HIT', 'x-proxy-host': t.hostname };
        if (isLogoReq) {
          hitHeaders['cache-control'] = hit.status === 200 ? 'public, max-age=2592000' : 'public, max-age=86400';
        }
        return send(req, res, hit.status, hit.body, hit.contentType, hitHeaders);
      }
    }

    let job = proxyInflight.get(cacheKey);
    if (!job) {
      const runner = () => upstreamFetch(
        t.href,
        isLogoReq
          ? { headers: { 'User-Agent': DESKTOP_UA, Accept: 'image/*,*/*' }, timeoutMs: 8000 }
          : { headers: headersFor(t.hostname), timeoutMs: 9000 },
      );
      job = (isEmPush ? runEmQueued(runner) : runner())
        .then(up => {
          if (isEmPush) emRecordOk();
          const contentType = up.headers['content-type'] || 'text/plain';
          const entry = { status: up.status, contentType, body: up.body, at: Date.now(), ttl: Math.max(ttl, 1000) };
          if (isLogoReq) {
            const validMime = isTvLogo ? /^image\/svg/i.test(contentType) : /^image\//i.test(contentType);
            const validSvgBody = !isTvLogo || (up.body && /^(?:<!--[\s\S]*?-->\s*)*<svg\b/i.test(up.body.subarray(0, 512).toString('utf8').trimStart()));
            if (up.status === 200 && validMime && validSvgBody && up.body && up.body.length > 100) {
              if (logoFile) {
                try { writeAtomic(logoFile, up.body); } catch { /* 写盘失败仍正常返回 */ }
              }
            } else if (isTvLogo) {
              entry.status = 404;
              entry.contentType = 'text/plain; charset=utf-8';
              entry.body = Buffer.from('logo not found');
            }
            if ((entry.status === 200 || entry.status === 404) && ttl > 0) {
              if (proxyCache.size >= MAX_PROXY_CACHE) {
                const oldestKey = proxyCache.keys().next().value;
                if (oldestKey) proxyCache.delete(oldestKey);
              }
              proxyCache.set(cacheKey, entry);
            }
          } else if (up.status >= 200 && up.status < 300 && ttl > 0) {
            if (proxyCache.size >= MAX_PROXY_CACHE) {
              const oldestKey = proxyCache.keys().next().value;
              if (oldestKey) proxyCache.delete(oldestKey);
            }
            proxyCache.set(cacheKey, entry);
          }
          return entry;
        })
        .catch(err => {
          if (isEmPush) emRecordFail();
          throw err;
        })
        .finally(() => { proxyInflight.delete(cacheKey); });
      proxyInflight.set(cacheKey, job);
    }

    try {
      const out = await job;
      const outHeaders = { ...cors, 'x-proxy-cache': 'MISS', 'x-proxy-host': t.hostname };
      if (isLogoReq) {
        if (out.status === 200) outHeaders['cache-control'] = 'public, max-age=2592000';
        else if (out.status === 404) outHeaders['cache-control'] = 'public, max-age=86400';
      }
      return send(req, res, out.status, out.body, out.contentType, outHeaders);
    } catch (e) {
      if (isLogoReq && hasStaleLogo && logoFile) {
        try {
          return send(req, res, 200, fs.readFileSync(logoFile), logoMime, {
            ...cors,
            'cache-control': 'public, max-age=2592000',
            'x-proxy-cache': 'DISK-STALE',
            'x-proxy-host': t.hostname,
          });
        } catch { /* 回落 502 */ }
      }
      if (staleHit && staleHit.status === 200) {
        return send(req, res, staleHit.status, staleHit.body, staleHit.contentType, {
          ...cors,
          'x-proxy-cache': 'STALE',
          'x-proxy-host': t.hostname,
        });
      }
      return send(req, res, 502, Buffer.from('upstream error: ' + (e && e.message || e)), 'text/plain; charset=utf-8', cors);
    }
  }

  const LLM_HEADER_ALLOW = new Set([
    'authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta',
    'x-opencode-session', 'http-referer', 'x-title', 'content-type', 'accept',
  ]);
  let mcpModPromise = null;
  function loadMcpTools() {
    if (!mcpModPromise) {
      const mcpPath = path.join(ROOT, 'mcp', 'lib', 'tools.mjs');
      mcpModPromise = import(pathToFileURL(mcpPath).href);
    }
    return mcpModPromise;
  }

  function isDisallowedLlmUrl(rawUrl) {
    let u;
    try { u = new URL(String(rawUrl || '')); } catch { return { ok: false, reason: 'invalid url' }; }
    const proto = u.protocol.toLowerCase();
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (proto === 'http:' && !isLocal) return { ok: false, reason: 'only https allowed (http restricted to localhost)' };
    if (proto !== 'https:' && proto !== 'http:') return { ok: false, reason: 'unsupported protocol' };
    if (!isLocal) {
      if (host === '0.0.0.0' || /^169\.254\./.test(host) || /^10\./.test(host) ||
          /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
          /^fc00:|^fd[0-9a-f]{2}:|^fe80:/i.test(host)) {
        return { ok: false, reason: 'blocked private/link-local host' };
      }
    }
    return { ok: true, url: u, isLocal };
  }

  function readJsonBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let tooLarge = false;
      req.on('data', (chunk) => {
        if (tooLarge) return;
        total += chunk.length;
        if (total > maxBytes) {
          tooLarge = true;
          const err = new Error('payload too large');
          err.code = 'TOO_LARGE';
          reject(err);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (tooLarge) return;
        try {
          const text = Buffer.concat(chunks).toString('utf8') || '{}';
          const parsed = JSON.parse(text);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            const err = new Error('json object required');
            err.code = 'BAD_JSON';
            return reject(err);
          }
          resolve(parsed);
        } catch {
          const err = new Error('invalid json');
          err.code = 'BAD_JSON';
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  function openProxyTunnel(targetUrl, proxyCfg, timeoutMs) {
    return new Promise((resolve, reject) => {
      const port = Number(targetUrl.port) || 443;
      const sock = net.connect(proxyCfg.port, proxyCfg.host);
      let settled = false;
      const fail = (err) => { if (!settled) { settled = true; try { sock.destroy(); } catch {} reject(err); } };
      const timer = setTimeout(() => fail(new Error('proxy connect timeout')), Math.min(timeoutMs, 10000));
      sock.once('error', (err) => { clearTimeout(timer); fail(err); });
      sock.once('connect', () => {
        sock.write(`CONNECT ${targetUrl.hostname}:${port} HTTP/1.1\r\nHost: ${targetUrl.hostname}:${port}\r\n\r\n`);
      });
      let buf = '';
      const onData = (chunk) => {
        buf += chunk.toString('latin1');
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        sock.off('data', onData);
        clearTimeout(timer);
        const statusLine = buf.slice(0, buf.indexOf('\r\n'));
        if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
          return fail(new Error('proxy tunnel rejected: ' + statusLine));
        }
        const tlsSock = tls.connect({ socket: sock, servername: targetUrl.hostname });
        tlsSock.once('error', fail);
        tlsSock.once('secureConnect', () => { if (!settled) { settled = true; resolve(tlsSock); } });
      };
      sock.on('data', onData);
    });
  }

  function streamUpstreamLlm(req, res, targetUrl, { method = 'POST', headers = {}, bodyBuf = null, timeoutMs = 90000, useProxy = false }) {
    return new Promise((resolve) => {
      const isHttps = targetUrl.protocol === 'https:';
      const mod = isHttps ? https : http;
      const outHeaders = { ...headers, 'accept-encoding': 'identity' };
      if (bodyBuf && bodyBuf.length) outHeaders['content-length'] = String(bodyBuf.length);
      let activeReq = null;
      let tunnelSock = null;
      let finished = false;
      const destroyTunnel = () => {
        if (tunnelSock && !tunnelSock.destroyed) {
          try { tunnelSock.destroy(); } catch {}
        }
      };
      const finish = (err) => { if (!finished) { finished = true; resolve(err || null); } };
      const onClientClose = () => {
        if (!res.writableEnded) {
          if (activeReq && !activeReq.destroyed) activeReq.destroy();
          destroyTunnel();
        }
      };
      res.once('close', onClientClose);

      const startReq = (socketOpt) => {
        tunnelSock = socketOpt || null;
        if (finished || res.writableEnded || res.destroyed) {
          destroyTunnel();
          res.off('close', onClientClose);
          finish();
          return;
        }
        const opts = {
          hostname: targetUrl.hostname,
          port: Number(targetUrl.port) || (isHttps ? 443 : 80),
          path: targetUrl.pathname + targetUrl.search,
          method,
          headers: outHeaders,
          timeout: timeoutMs,
        };
        // Node _http_client 仅在未设置 agent:false 时才使用 createConnection 返回的既有隧道 socket
        if (socketOpt) {
          opts.createConnection = () => socketOpt;
        }
        activeReq = mod.request(opts, (upRes) => {
          const ct = String(upRes.headers['content-type'] || 'application/json; charset=utf-8');
          const resHeaders = {
            'Content-Type': ct,
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
          };
          // 限流/配额响应头原样透传（浏览器端指数退避重试器消费 Retry-After）
          for (const hk of ['retry-after', 'retry-after-ms', 'x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']) {
            if (upRes.headers[hk] !== undefined) resHeaders[hk] = String(upRes.headers[hk]);
          }
          if (!res.headersSent) res.writeHead(upRes.statusCode || 502, resHeaders);
          upRes.on('error', () => { res.off('close', onClientClose); destroyTunnel(); if (!res.writableEnded) res.end(); finish(); });
          upRes.on('end', () => { res.off('close', onClientClose); finish(); });
          upRes.pipe(res);
        });
        activeReq.once('timeout', () => { activeReq.destroy(new Error('upstream llm timeout')); });
        activeReq.once('error', (err) => {
          res.off('close', onClientClose);
          destroyTunnel();
          if (!res.headersSent) finish(err);
          else { if (!res.writableEnded) res.end(); finish(); }
        });
        if (bodyBuf && bodyBuf.length) activeReq.write(bodyBuf);
        activeReq.end();
      };

      if (useProxy && isHttps && sysProxy) {
        openProxyTunnel(targetUrl, sysProxy, timeoutMs)
          .then((tlsSock) => {
            if (finished || res.writableEnded || res.destroyed) {
              try { tlsSock.destroy(); } catch {}
              res.off('close', onClientClose);
              finish();
              return;
            }
            startReq(tlsSock);
          })
          .catch(() => startReq(null));
      } else {
        startReq(null);
      }
    });
  }

  async function handleDesktopApi(req, res, urlPath) {
    const recordsFile = path.join(LOCAL_OVERRIDE, 'user-records.json');
    const liveViewFile = path.join(LOCAL_OVERRIDE, 'live-view.json');
    if (urlPath === '/_desktop/status' && req.method === 'GET') {
      return sendJson(req, res, 200, {
        ok: true,
        desktop: true,
        proxy: { enabled: !!sysProxy, url: sysProxy ? sysProxy.url : null },
        emCircuit: { open: emCircuitOpen(), until: emCircuit.until, fails: emCircuit.fails },
        proxyCacheSize: proxyCache.size,
        dataCacheDir: LOCAL_OVERRIDE,
        recordsFile,
        liveViewFile,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      });
    }
    if (urlPath === '/_desktop/live-view' && req.method === 'GET') {
      if (!fs.existsSync(liveViewFile)) {
        return sendJson(req, res, 200, { ok: true, found: false, path: liveViewFile, view: null });
      }
      try {
        const view = JSON.parse(fs.readFileSync(liveViewFile, 'utf8'));
        return sendJson(req, res, 200, { ok: true, found: true, path: liveViewFile, view });
      } catch (e) {
        return sendJson(req, res, 500, { ok: false, error: 'live-view unreadable: ' + String(e && e.message || e) });
      }
    }
    if (urlPath === '/_desktop/live-view' && req.method === 'POST') {
      const MAX_VIEW_BYTES = 256 * 1024;
      let parsed;
      try { parsed = await readJsonBody(req, MAX_VIEW_BYTES); }
      catch (e) { return sendJson(req, res, e && e.code === 'TOO_LARGE' ? 413 : 400, { ok: false, error: String(e && e.message || e) }); }
      const syncedAt = new Date().toISOString();
      const outBuf = Buffer.from(JSON.stringify({ ...parsed, schemaVersion: 1, syncedAt }, null, 2), 'utf8');
      if (outBuf.length > MAX_VIEW_BYTES) return sendJson(req, res, 413, { ok: false, error: 'payload too large' });
      try {
        writeAtomic(liveViewFile, outBuf);
        return sendJson(req, res, 200, { ok: true, path: liveViewFile, bytes: outBuf.length, syncedAt });
      } catch (e) {
        return sendJson(req, res, 500, { ok: false, error: String(e && e.message || e) });
      }
    }
    if (urlPath === '/_desktop/mcp-tools' && req.method === 'GET') {
      try {
        const mod = await loadMcpTools();
        const tools = (mod.TOOLS || []).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
        return sendJson(req, res, 200, { ok: true, count: tools.length, tools });
      } catch (e) {
        return sendJson(req, res, 500, { ok: false, error: String(e && e.message || e) });
      }
    }
    if (urlPath === '/_desktop/mcp-tool' && req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 128 * 1024); }
      catch (e) { return sendJson(req, res, e && e.code === 'TOO_LARGE' ? 413 : 400, { ok: false, error: String(e && e.message || e) }); }
      const toolName = String(body.name || '').trim();
      if (!toolName) return sendJson(req, res, 400, { ok: false, error: 'name required' });
      try {
        const mod = await loadMcpTools();
        const known = (mod.TOOLS || []).some((t) => t.name === toolName);
        if (!known) return sendJson(req, res, 404, { ok: false, error: 'unknown tool: ' + toolName });
        const result = await mod.callTool(toolName, body.arguments && typeof body.arguments === 'object' ? body.arguments : {}, {
          offline: !!body.offline,
          timeoutMs: 10000,
        });
        const text = result && result.content && result.content[0] ? result.content[0].text : '';
        let data = text;
        try { data = JSON.parse(text); } catch { /* keep raw text */ }
        return sendJson(req, res, 200, { ok: !(result && result.isError), isError: !!(result && result.isError), data });
      } catch (e) {
        return sendJson(req, res, 500, { ok: false, error: String(e && e.message || e) });
      }
    }
    if (urlPath === '/_desktop/llm' && req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 2 * 1024 * 1024); }
      catch (e) { return sendJson(req, res, e && e.code === 'TOO_LARGE' ? 413 : 400, { ok: false, error: String(e && e.message || e) }); }
      const check = isDisallowedLlmUrl(body.url);
      if (!check.ok) return sendJson(req, res, 403, { ok: false, error: check.reason });
      const method = String(body.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
      const fwdHeaders = {};
      if (body.headers && typeof body.headers === 'object') {
        for (const [k, v] of Object.entries(body.headers)) {
          const lk = k.toLowerCase();
          if (LLM_HEADER_ALLOW.has(lk) && v !== undefined && v !== null) fwdHeaders[lk] = String(v);
        }
      }
      if (!fwdHeaders.accept) fwdHeaders.accept = body.stream ? 'text/event-stream, application/json' : 'application/json';
      let bodyBuf = null;
      if (method === 'POST' && body.body !== undefined) {
        bodyBuf = Buffer.from(typeof body.body === 'string' ? body.body : JSON.stringify(body.body), 'utf8');
        if (!fwdHeaders['content-type']) fwdHeaders['content-type'] = 'application/json';
      }
      const timeoutMs = Math.max(5000, Math.min(300000, Number(body.timeoutMs) || 180000));
      const err = await streamUpstreamLlm(req, res, check.url, {
        method, headers: fwdHeaders, bodyBuf, timeoutMs, useProxy: !check.isLocal && !!sysProxy,
      });
      if (err && !res.headersSent) {
        return sendJson(req, res, 502, { ok: false, error: String(err && err.message || err) });
      }
      return;
    }
    if (urlPath === '/_desktop/records' && req.method === 'GET') {
      if (!fs.existsSync(recordsFile)) {
        return sendJson(req, res, 200, { ok: true, found: false, path: recordsFile, records: null });
      }
      try {
        const records = JSON.parse(fs.readFileSync(recordsFile, 'utf8'));
        return sendJson(req, res, 200, { ok: true, found: true, path: recordsFile, records });
      } catch (e) {
        return sendJson(req, res, 500, { ok: false, error: 'records unreadable: ' + String(e && e.message || e) });
      }
    }
    if (urlPath === '/_desktop/records' && req.method === 'POST') {
      const MAX_BYTES = 512 * 1024;
      let rawBuf;
      try {
        rawBuf = await new Promise((resolve, reject) => {
          const chunks = [];
          let total = 0;
          let tooLarge = false;
          req.on('data', (chunk) => {
            if (tooLarge) return;
            total += chunk.length;
            if (total > MAX_BYTES) {
              tooLarge = true;
              const err = new Error('payload too large');
              err.code = 'TOO_LARGE';
              reject(err);
              req.destroy();
              return;
            }
            chunks.push(chunk);
          });
          req.on('end', () => { if (!tooLarge) resolve(Buffer.concat(chunks)); });
          req.on('error', reject);
        });
      } catch (e) {
        if (e && e.code === 'TOO_LARGE') return sendJson(req, res, 413, { ok: false, error: 'payload too large' });
        return sendJson(req, res, 400, { ok: false, error: String(e && e.message || e) });
      }
      let parsed;
      try {
        parsed = JSON.parse(rawBuf.toString('utf8') || '{}');
      } catch {
        return sendJson(req, res, 400, { ok: false, error: 'invalid json' });
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return sendJson(req, res, 400, { ok: false, error: 'json object required' });
      }
      const syncedAt = new Date().toISOString();
      const recordObj = { ...parsed, schemaVersion: 1, syncedAt };
      const outBuf = Buffer.from(JSON.stringify(recordObj, null, 2), 'utf8');
      if (outBuf.length > MAX_BYTES) return sendJson(req, res, 413, { ok: false, error: 'payload too large' });
      try {
        writeAtomic(recordsFile, outBuf);
        return sendJson(req, res, 200, { ok: true, path: recordsFile, bytes: outBuf.length, syncedAt });
      } catch (e) {
        return sendJson(req, res, 500, { ok: false, error: String(e && e.message || e) });
      }
    }
    if (urlPath === '/_desktop/clear-cache' && req.method === 'POST') {
      proxyCache.clear();
      resetEmCircuit();
      return sendJson(req, res, 200, { ok: true });
    }
    if (urlPath === '/_desktop/refresh-snapshots' && req.method === 'POST') {
      const results = await Promise.all(CORE_SNAPSHOTS.map(async (rel) => {
        const t0 = Date.now();
        try {
          const resUp = await upstreamFetch(REMOTE_DATA_BASE + rel, {
            headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json,*/*' },
            timeoutMs: 12000,
          });
          if (resUp.status < 200 || resUp.status >= 300 || !resUp.body.length) {
            return { rel, ok: false, bytes: 0, generatedAt: null, ms: Date.now() - t0, err: 'HTTP ' + resUp.status };
          }
          JSON.parse(resUp.body.toString('utf8'));
          writeAtomic(path.join(LOCAL_OVERRIDE, rel), resUp.body);
          return { rel, ok: true, bytes: resUp.body.length, generatedAt: readGeneratedAt(resUp.body), ms: Date.now() - t0, err: null };
        } catch (e) {
          return { rel, ok: false, bytes: 0, generatedAt: null, ms: Date.now() - t0, err: String(e && e.message || e) };
        }
      }));
      return sendJson(req, res, 200, { ok: results.some(r => r.ok), proxy: sysProxy ? sysProxy.url : null, results });
    }
    return sendJson(req, res, 404, { ok: false, error: 'unknown desktop endpoint' });
  }

  function serveStatic(req, res, abs, notFoundNote) {
    if (!abs) return send(req, res, 403, Buffer.from('forbidden'), 'text/plain');
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      const idx = path.join(abs, 'index.html');
      if (fs.existsSync(idx)) return send(req, res, 200, fs.readFileSync(idx), TYPES['.html']);
      return send(req, res, 404, Buffer.from(notFoundNote || 'not found'), 'text/plain; charset=utf-8');
    }
    if (fs.existsSync(abs)) return send(req, res, 200, fs.readFileSync(abs), typeOf(abs));
    return send(req, res, 404, Buffer.from(notFoundNote || 'not found'), 'text/plain; charset=utf-8');
  }

  const server = http.createServer(async (req, res) => {
    try {
      let reqUrlObj;
      let url;
      try {
        reqUrlObj = new URL(req.url || '/', 'http://127.0.0.1');
        url = decodeURIComponent(reqUrlObj.pathname);
      } catch {
        return send(req, res, 400, Buffer.from('bad url'), 'text/plain');
      }
      if (!url.startsWith('/')) url = '/' + url;

      // 模拟 Pages 项目站子路径：/openfinlens/* 与 /* 同义
      const SUB = '/openfinlens';
      if (url === SUB || url.startsWith(SUB + '/')) {
        url = url.slice(SUB.length) || '/';
      }

      if (url === '/proxy') return await handleProxy(req, res, reqUrlObj);
      if (url.startsWith('/_desktop/')) return await handleDesktopApi(req, res, url);

      if (url === '/data' || url.startsWith('/data/') || url.startsWith('/api/')) {
        return await serveDataish(req, res, url.replace(/^\/+/, ''));
      }

      if (url === '/core' || url.startsWith('/core/')) {
        const rel = url.slice('/core'.length) || '/';
        const abs = safeJoin(CORE_DIR, rel);
        if (!abs) return send(req, res, 403, Buffer.from('forbidden'), 'text/plain');
        if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
          const idx = path.join(abs, 'index.html');
          if (fs.existsSync(idx)) return send(req, res, 200, fs.readFileSync(idx), TYPES['.html']);
          return send(req, res, 200, listDir(abs, url), TYPES['.html']);
        }
        return serveStatic(req, res, abs, 'core/ 下还没有这个文件');
      }

      if (url === '/academy' || url.startsWith('/academy/')) {
        const tIdx = path.join(ACADEMY_DIR, 'index.html');
        if (!fs.existsSync(tIdx)) {
          return send(req, res, 200, page('/academy/ 尚未迁入',
            '<h3>/academy/ 尚未迁入</h3><p>科普站目录未就绪。</p>'), TYPES['.html']);
        }
        const rel = url.slice('/academy'.length) || '/';
        return serveStatic(req, res, safeJoin(ACADEMY_DIR, rel), 'not found');
      }

      if (url === '/' || url === '/index.html') {
        const tIdx = path.join(TERMINAL_DIR, 'index.html');
        if (fs.existsSync(tIdx)) return send(req, res, 200, fs.readFileSync(tIdx), TYPES['.html']);
        return serveStatic(req, res, path.join(ROOT, 'index.html'), 'no index');
      }

      return serveStatic(req, res, safeJoin(TERMINAL_DIR, url));
    } catch (e) {
      send(req, res, 500, Buffer.from('server error: ' + (e && e.message || e)), 'text/plain; charset=utf-8');
    }
  });

  return { server, proxy: sysProxy, dataCacheDir: LOCAL_OVERRIDE, resetEmCircuit };
}

export function startServer(options = {}) {
  const port = options.port !== undefined ? Number(options.port) : 8765;
  const host = options.host || '127.0.0.1';
  const created = createServer(options);
  return new Promise((resolve, reject) => {
    created.server.once('error', reject);
    created.server.listen(port, host, () => {
      created.server.off('error', reject);
      const addr = created.server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server: created.server,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        proxy: created.proxy,
        dataCacheDir: created.dataCacheDir,
        close: () => new Promise((res) => created.server.close(() => res())),
      });
    });
  });
}

// 仅在直接作为 CLI 启动时监听（供 desktop/main.mjs import 时不自动起监听）
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.argv[2] || 8765);
  startServer({ port }).then((h) => {
    console.log('monorepo dev server → ' + h.url);
    console.log('  /          apps/terminal/index.html');
    console.log('  /desktop.html  多栏看盘模式');
    console.log('  /proxy     本地白名单数据代理（系统代理：' + (h.proxy ? h.proxy.url : '未启用/直连') + '）');
    console.log('  /_desktop/ 桌面版状态诊断与快照同步');
    console.log('  /data/ /api/  .data-local（SWR）→ 远端 data 分支 → 仓库副本 → 404');
  }).catch((e) => {
    console.error('server failed:', e);
    process.exit(1);
  });
}
