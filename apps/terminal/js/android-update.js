/* android-update.js —— 安卓壳版本识别 + 最新 APK 更新提示（零依赖）
 * 数据源：GitHub Releases 滚动发布 apk-latest（android-apk.yml 每次 main push 自动更新）
 * 元数据在 Release 正文（apk-version-code=...）与资产 OpenFinLens.apk 中；结果本地缓存 30 分钟。
 * 桌面端不发起请求，静态下载链接保持可用；安卓浏览器 / 安卓壳内展示版本与更新入口。 */
(function (global) {
  'use strict';

  // 同源静态元数据（deploy-pages 从滚动 Release apk-latest 注入 apk-update.json），
  // 不走 GitHub API（避免匿名 API 60 次/小时限流与跨域问题）。
  var API_URL = 'apk-update.json';
  var STABLE_APK_URL = 'https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk';
  var CACHE_KEY = 'cache_apkReleaseV1';
  var CACHE_TTL = 30 * 60 * 1000;

  function parseAppVersion(ua) {
    var m = /OpenFinLensApp\/(\d+)(?:\/([^\s;)]+))?/.exec(String(ua || ''));
    if (!m) return null;
    var code = Number(m[1]);
    if (!Number.isFinite(code) || code <= 0) return null;
    return { code: code, name: m[2] || ('v' + code) };
  }

  function parseRelease(rel) {
    if (!rel || typeof rel !== 'object') return null;
    // 同源 apk-update.json（android-apk.yml 生成，deploy-pages 注入）
    if (rel.versionCode !== undefined || rel.versionName !== undefined) {
      var dCode = Number(rel.versionCode) || 0;
      var dName = String(rel.versionName || '').trim();
      if (!dCode && !dName) return null;
      return {
        versionCode: dCode,
        versionName: dName || ('v' + dCode),
        sourceVersion: String(rel.sourceVersion || '').trim(),
        sha256: String(rel.sha256 || '').toLowerCase(),
        apkUrl: (typeof rel.apkUrl === 'string' && rel.apkUrl) ? rel.apkUrl : STABLE_APK_URL,
      };
    }
    // 兼容旧 GitHub Release API 对象（正文 apk-version-* 行 + assets）
    var body = String(rel.body || '');
    var codeM = /(?:^|[\r\n])apk-version-code=(\d+)/.exec(body);
    var nameM = /(?:^|[\r\n])apk-version-name=([^\r\n]+)/.exec(body);
    var srcM = /(?:^|[\r\n])apk-source-version=([^\r\n]+)/.exec(body);
    var shaM = /(?:^|[\r\n])apk-sha256=([0-9a-f]{16,64})/i.exec(body);
    var code = codeM ? Number(codeM[1]) : 0;
    var name = nameM ? nameM[1].trim() : '';
    if (!code && !name) return null;
    var apkUrl = STABLE_APK_URL;
    var assets = Array.isArray(rel.assets) ? rel.assets : [];
    for (var i = 0; i < assets.length; i++) {
      var a = assets[i];
      if (a && a.name === 'OpenFinLens.apk' && typeof a.browser_download_url === 'string' && a.browser_download_url) {
        apkUrl = a.browser_download_url;
        break;
      }
    }
    return {
      versionCode: code,
      versionName: name || String(rel.name || rel.tag_name || ('v' + code)),
      sourceVersion: srcM ? srcM[1].trim() : '',
      sha256: shaM ? shaM[1].toLowerCase() : '',
      apkUrl: apkUrl,
    };
  }

  function shouldUpdate(currentCode, latestCode) {
    var cur = Number(currentCode) || 0;
    var latest = Number(latestCode) || 0;
    return latest > cur;
  }

  function appUserAgent() {
    return (global.navigator && global.navigator.userAgent) ? String(global.navigator.userAgent) : '';
  }

  function readCache() {
    try {
      if (!global.Store || typeof global.Store.get !== 'function') return null;
      var c = global.Store.get(CACHE_KEY, null);
      if (c && typeof c === 'object' && c.meta && Number(c.at) > 0) return c;
    } catch (e) { /* 隐私模式忽略 */ }
    return null;
  }

  function writeCache(meta) {
    try {
      if (global.Store && typeof global.Store.set === 'function') {
        global.Store.set(CACHE_KEY, { at: Date.now(), meta: meta });
      }
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function applyMeta(meta) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
    var ua = appUserAgent();
    var isAndroid = /Android/i.test(ua);
    var appVer = parseAppVersion(ua);
    var hasUpdate = !!(appVer && meta && shouldUpdate(appVer.code, meta.versionCode));
    var apkUrl = (meta && meta.apkUrl) ? meta.apkUrl : STABLE_APK_URL;
    var links = document.querySelectorAll('[data-apk-link]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      if (!a || a.id === 'androidUpdateBtn') continue;
      if (a.href !== apkUrl) a.href = apkUrl;
      var label = a.getAttribute('data-apk-label') || 'full';
      if (meta && meta.versionName) {
        if (label === 'short') {
          a.textContent = hasUpdate ? ('更新 APK v' + meta.versionName) : ('APK v' + meta.versionName);
        } else {
          a.textContent = hasUpdate
            ? ('Android 应用 v' + meta.versionName + '（点击更新）')
            : ('Android 应用 v' + meta.versionName + '（APK）');
        }
      }
      a.classList.toggle('apk-update-ready', hasUpdate);
    }
    var row = document.getElementById('androidUpdateRow');
    if (!row) return;
    if (!isAndroid) {
      row.hidden = true;
      return;
    }
    row.hidden = false;
    var btn = document.getElementById('androidUpdateBtn');
    var hint = document.getElementById('androidUpdateHint');
    if (btn) {
      if (btn.href !== apkUrl) btn.href = apkUrl;
      btn.textContent = hasUpdate ? '立即更新' : (meta ? '下载 APK' : '前往 Releases');
      btn.classList.toggle('apk-update-ready', hasUpdate);
    }
    if (hint) {
      if (hasUpdate) {
        hint.textContent = '发现新版本 v' + meta.versionName + '（build ' + meta.versionCode + '）· 当前 v' +
          appVer.name + '（build ' + appVer.code + '）· 点击立即更新';
      } else if (meta) {
        var cur = appVer ? ('当前 v' + appVer.name + '（build ' + appVer.code + '）· ') : '';
        hint.textContent = cur + '最新 APK v' + meta.versionName +
          (meta.sourceVersion ? ' · 站点 ' + meta.sourceVersion : '');
      } else {
        hint.textContent = (appVer ? ('当前 v' + appVer.name + '（build ' + appVer.code + '）· ') : '') +
          '暂无法获取最新版本，点击前往 GitHub Releases 下载';
      }
    }
  }

  function loadRelease(done) {
    var fetchFn = global.fetch;
    if (typeof fetchFn !== 'function') { done(null); return; }
    var ctl = null;
    var timer = null;
    var finished = false;
    var finish = function (meta) {
      if (finished) return;
      finished = true;
      if (timer) { clearTimeout(timer); timer = null; }
      done(meta);
    };
    if (typeof global.AbortController === 'function') {
      ctl = new global.AbortController();
      timer = setTimeout(function () {
        try { ctl.abort(); } catch (e) { /* 忽略中止异常 */ }
      }, 8000);
    }
    try {
      fetchFn(API_URL + '?ts=' + Date.now(), {
        cache: 'no-store',
        signal: ctl ? ctl.signal : undefined,
      }).then(function (res) {
        return res && res.ok ? res.json() : null;
      }).then(function (j) {
        finish(parseRelease(j));
      }).catch(function () {
        finish(null);
      });
    } catch (e) {
      finish(null);
    }
  }

  function init() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
    var ua = appUserAgent();
    if (!/Android/i.test(ua)) return;
    var cached = readCache();
    applyMeta(cached ? cached.meta : null);
    if (cached && (Date.now() - cached.at) < CACHE_TTL) return;
    loadRelease(function (meta) {
      if (meta) {
        writeCache(meta);
        applyMeta(meta);
      } else if (!cached) {
        applyMeta(null);
      }
    });
  }

  var api = {
    API_URL: API_URL,
    STABLE_APK_URL: STABLE_APK_URL,
    parseAppVersion: parseAppVersion,
    parseRelease: parseRelease,
    shouldUpdate: shouldUpdate,
    applyMeta: applyMeta,
    init: init,
  };
  global.AndroidUpdate = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document !== 'undefined' && document && typeof document.querySelectorAll === 'function') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
