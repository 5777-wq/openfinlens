/* idb-cache.js —— 异步 IndexedDB + 同步 L1 内存 LRU 缓存（零依赖）
 * 用途：为 K 线与详情快照提供跨刷新秒开（SWR）与离线兜底能力；
 * IndexedDB 不可用（Node vm / 隐私模式 / 配额异常）时静默退化为纯内存缓存，绝不抛错。
 */
(function (global) {
  'use strict';

  var DB_NAME = 'openfinlens_v1';
  var STORE_NAME = 'kv';
  var MAX_MEM = 150;
  var MAX_DB = 240;

  var _mem = new Map();
  var _dbPromise = null;
  var _dbDisabled = false;
  var _writeCount = 0;

  function touchMem(key, entry) {
    if (_mem.has(key)) _mem.delete(key);
    _mem.set(key, entry);
    while (_mem.size > MAX_MEM) {
      var oldest = _mem.keys().next().value;
      if (oldest === undefined) break;
      _mem.delete(oldest);
    }
  }

  function openDb() {
    if (_dbDisabled || typeof global.indexedDB === 'undefined' || !global.indexedDB) {
      return Promise.resolve(null);
    }
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise(function (resolve) {
      try {
        var req = global.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () {
          try {
            var db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              var st = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
              st.createIndex('at', 'at', { unique: false });
            }
          } catch (e) { /* ignore upgrade race */ }
        };
        req.onsuccess = function () {
          var db = req.result;
          if (db && typeof db.onversionchange === 'object') {
            db.onversionchange = function () {
              try { db.close(); } catch (e) { /* ignore */ }
              _dbPromise = null;
            };
          }
          resolve(db);
        };
        req.onerror = function () { _dbDisabled = true; resolve(null); };
        req.onblocked = function () { resolve(null); };
      } catch (e) {
        _dbDisabled = true;
        resolve(null);
      }
    });
    return _dbPromise;
  }

  function readDb(key) {
    return openDb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(STORE_NAME, 'readonly');
          var req = tx.objectStore(STORE_NAME).get(key);
          req.onsuccess = function () {
            var rec = req.result;
            if (rec && rec.val !== undefined) {
              touchMem(key, rec);
              resolve(rec);
            } else {
              resolve(null);
            }
          };
          req.onerror = function () { resolve(null); };
        } catch (e) {
          resolve(null);
        }
      });
    });
  }

  function pruneDb(db) {
    try {
      var tx = db.transaction(STORE_NAME, 'readwrite');
      var st = tx.objectStore(STORE_NAME);
      var cntReq = st.count();
      cntReq.onsuccess = function () {
        var extra = (cntReq.result || 0) - MAX_DB;
        if (extra <= 0) return;
        var idx = st.index('at');
        var curReq = idx.openCursor();
        curReq.onsuccess = function () {
          var cur = curReq.result;
          if (!cur || extra <= 0) return;
          extra--;
          try { cur.delete(); } catch (e) { /* ignore */ }
          cur.continue();
        };
      };
    } catch (e) { /* ignore */ }
  }

  function get(key) {
    var k = String(key || '');
    if (!k) return Promise.resolve(null);
    if (_mem.has(k)) {
      var hit = _mem.get(k);
      touchMem(k, hit);
      return Promise.resolve(hit);
    }
    return readDb(k);
  }

  function getStale(key) {
    return get(key).then(function (rec) {
      return rec && rec.val !== undefined ? rec.val : null;
    });
  }

  function getFresh(key, maxAgeMs) {
    return get(key).then(function (rec) {
      if (!rec || rec.val === undefined) return null;
      var age = Date.now() - (Number(rec.at) || 0);
      var ttl = Number(maxAgeMs) > 0 ? Number(maxAgeMs) : (Number(rec.ttl) || 0);
      if (ttl > 0 && age > ttl) return null;
      return rec.val;
    });
  }

  function set(key, val, ttlMs) {
    var k = String(key || '');
    if (!k) return Promise.resolve(false);
    var rec = { key: k, val: val, at: Date.now(), ttl: Number(ttlMs) || 600000 };
    touchMem(k, rec);
    return openDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(rec);
          tx.oncomplete = function () {
            _writeCount++;
            if (_writeCount % 20 === 0) pruneDb(db);
            resolve(true);
          };
          tx.onerror = function () { resolve(false); };
        } catch (e) {
          resolve(false);
        }
      });
    });
  }

  function del(key) {
    var k = String(key || '');
    if (!k) return Promise.resolve(false);
    _mem.delete(k);
    return openDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(k);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
        } catch (e) {
          resolve(false);
        }
      });
    });
  }

  function clear() {
    _mem.clear();
    return openDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
        } catch (e) {
          resolve(false);
        }
      });
    });
  }

  global.IdbCache = {
    get: get,
    getFresh: getFresh,
    getStale: getStale,
    set: set,
    del: del,
    clear: clear,
    _mem: _mem,
  };
})(typeof window !== 'undefined' ? window : globalThis);
