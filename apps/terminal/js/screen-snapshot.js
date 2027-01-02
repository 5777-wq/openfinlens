/* screen-snapshot.js —— 共享盘面视野序列化器（供外部 MCP get_live_view 与站内 AI 助手共用）
 * 零依赖，纯函数为主；绝不包含 API Key 或任何禁忌交易活跃度字段。
 */
(function (global) {
  'use strict';

  var CORE_TAPE = [
    'sh000001', 'sz399001', 'sz399006',
    'hkHSI', 'hkHSTECH',
    'usINX', 'usIXIC',
    'EM:101.GC00Y', 'EM:102.CL00Y', 'EM:171.US10Y', 'EM:133.USDCNH',
    'BTCUSDT',
  ];

  var _syncTimer = null;

  function finiteNum(v) {
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function round(v, d) {
    var n = finiteNum(v);
    if (n === null) return null;
    var p = Math.pow(10, d === undefined ? 2 : d);
    return Math.round(n * p) / p;
  }

  function getQuoteFrom(quotes, sym) {
    if (!quotes || !sym) return null;
    if (typeof quotes.get === 'function') return quotes.get(sym) || null;
    return Object.prototype.hasOwnProperty.call(quotes, sym) ? quotes[sym] : null;
  }

  function summarizeBars(bars, maxBars) {
    if (!Array.isArray(bars) || !bars.length) return null;
    var clean = [];
    for (var i = 0; i < bars.length; i++) {
      var b = bars[i];
      if (!b) continue;
      var o = finiteNum(b.open !== undefined ? b.open : b.o);
      var h = finiteNum(b.high !== undefined ? b.high : b.h);
      var l = finiteNum(b.low !== undefined ? b.low : b.l);
      var c = finiteNum(b.close !== undefined ? b.close : b.c);
      if (c === null) continue;
      clean.push({
        t: String(b.time !== undefined ? b.time : (b.t !== undefined ? b.t : '')),
        o: o, h: h, l: l, c: c,
      });
    }
    if (!clean.length) return null;
    var first = clean[0].c;
    var last = clean[clean.length - 1].c;
    var hi = -Infinity;
    var lo = Infinity;
    var peak = -Infinity;
    var maxDd = 0;
    for (var j = 0; j < clean.length; j++) {
      var row = clean[j];
      if (row.h !== null && row.h > hi) hi = row.h;
      if (row.l !== null && row.l < lo) lo = row.l;
      if (row.c > peak) peak = row.c;
      if (peak > 0) {
        var dd = ((peak - row.c) / peak) * 100;
        if (dd > maxDd) maxDd = dd;
      }
    }
    var keep = Math.max(1, Math.min(20, Number(maxBars) || 8));
    return {
      barsCount: clean.length,
      startTime: clean[0].t,
      endTime: clean[clean.length - 1].t,
      returnPct: first ? round(((last - first) / first) * 100, 2) : null,
      maxDrawdownPct: round(maxDd, 2),
      high: hi === -Infinity ? null : round(hi, 4),
      low: lo === Infinity ? null : round(lo, 4),
      recentBars: clean.slice(-keep),
    };
  }

  function compactQuote(q) {
    if (!q || typeof q !== 'object') return null;
    return {
      symbol: String(q.symbol || ''),
      name: String(q.name || ''),
      price: finiteNum(q.price),
      changePct: round(q.changePct, 2),
      open: finiteNum(q.open),
      high: finiteNum(q.high),
      low: finiteNum(q.low),
      prevClose: finiteNum(q.prevClose),
    };
  }

  function capture(ctx, opts) {
    var c = ctx || {};
    var o = opts || {};
    var includeUser = o.includeUser !== false;
    var maxNews = Math.max(0, Math.min(20, o.maxNews !== undefined ? Number(o.maxNews) : 10));
    var maxBars = Math.max(1, Math.min(20, o.maxBars !== undefined ? Number(o.maxBars) : 8));
    var nowIso = new Date().toISOString();

    var latestTs = 0;
    var tape = [];
    for (var i = 0; i < CORE_TAPE.length; i++) {
      var sym = CORE_TAPE[i];
      var q = getQuoteFrom(c.quotes, sym);
      if (!q || finiteNum(q.price) === null) continue;
      var qAt = finiteNum(q.quoteAt) || finiteNum(q.updatedAt) || 0;
      if (qAt > latestTs) latestTs = qAt;
      tape.push({
        symbol: String(q.symbol || sym),
        name: String(q.name || sym),
        price: finiteNum(q.price),
        changePct: round(q.changePct, 2),
      });
    }

    var breadthOut = null;
    if (c.breadth && typeof c.breadth === 'object') {
      breadthOut = {
        total: finiteNum(c.breadth.total),
        up: finiteNum(c.breadth.up),
        down: finiteNum(c.breadth.down),
        limitUp: finiteNum(c.breadth.limitUp),
        limitDown: finiteNum(c.breadth.limitDown),
        score: round(c.breadth.score, 1),
        medianPct: round(c.breadth.medianPct, 2),
      };
      if (global.MacroLab && typeof global.MacroLab.buildSentimentInput === 'function' &&
          typeof global.MacroLab.attributeSentiment === 'function') {
        try {
          var attr = global.MacroLab.attributeSentiment(global.MacroLab.buildSentimentInput(c.breadth, c.quotes));
          if (attr) {
            breadthOut.attribution = {
              score: round(attr.score, 1),
              band: attr.band ? String(attr.band.label || attr.band.key || '') : '',
              divergences: Array.isArray(attr.divergences)
                ? attr.divergences.slice(0, 3).map(function (d) { return String(d.text || d); })
                : [],
            };
          }
        } catch (e) { /* ignore attribution errors */ }
      }
    }

    var focus = null;
    if (c.detail && c.detail.symbol) {
      var d = c.detail;
      var dq = d.quote || getQuoteFrom(c.quotes, d.symbol);
      var maCfg = c.detailMACfg || {};
      var maLines = Array.isArray(maCfg.lines)
        ? maCfg.lines.filter(function (l) { return l && l.on; }).map(function (l) { return String(l.type || 'ma').toUpperCase() + (l.n || ''); })
        : [];
      var panes = Array.isArray(maCfg.panes)
        ? maCfg.panes.map(function (p) { return String((p && p.key) || p || ''); }).filter(Boolean)
        : [];
      var drawCount = 0;
      try {
        if (global.Store && typeof global.Store.get === 'function') {
          var dr = global.Store.get('draw_' + d.symbol, []);
          if (Array.isArray(dr)) drawCount = dr.length;
        }
      } catch (e) { /* ignore */ }
      focus = {
        symbol: String(d.symbol || ''),
        name: String(d.name || d.code || d.symbol || ''),
        code: String(d.code || ''),
        market: String(d.market || ''),
        period: String(c.detailPeriod || 'day'),
        quote: compactQuote(dq),
        activeIndicators: { maLines: maLines, panes: panes },
        klineSummary: summarizeBars(c.detailBars, maxBars),
        drawingsCount: drawCount,
      };
    }

    var newsOut = [];
    if (maxNews > 0 && Array.isArray(c.news)) {
      for (var ni = 0; ni < c.news.length && newsOut.length < maxNews; ni++) {
        var it = c.news[ni];
        if (!it || !it.title) continue;
        var tMs = finiteNum(it.time);
        var itemTags = [];
        if (global.NewsSource && typeof global.NewsSource.tagsOf === 'function') {
          try {
            itemTags = global.NewsSource.tagsOf(it, { cryptoOn: true }).slice(0, 3).map(function (tg) { return String(tg.label || tg.id || ''); });
          } catch (e) { itemTags = []; }
        }
        newsOut.push({
          title: String(it.title).slice(0, 120),
          source: String(it.feedLabel || it.source || ''),
          publishedAt: tMs ? new Date(tMs).toISOString() : null,
          important: !!it.important,
          tags: itemTags,
        });
      }
    }

    var macroOut = null;
    if (c.macroLive && typeof c.macroLive === 'object') {
      macroOut = {
        cn: Array.isArray(c.macroLive.cn)
          ? c.macroLive.cn.slice(0, 6).map(function (x) { return { label: x.label, text: x.text, period: x.period }; })
          : [],
        us: Array.isArray(c.macroLive.us)
          ? c.macroLive.us.slice(0, 6).map(function (x) { return { label: x.label, text: x.text, period: x.period }; })
          : [],
        calendar: Array.isArray(c.macroLive.calendar)
          ? c.macroLive.calendar.slice(0, 4).map(function (x) { return { label: x.label, publishDate: x.publishDate }; })
          : [],
      };
    }

    var userOut = null;
    if (includeUser && global.Store) {
      try {
        var wl = global.Store.watchlist && typeof global.Store.watchlist.all === 'function' ? global.Store.watchlist.all() : [];
        var pf = global.Store.portfolio && typeof global.Store.portfolio.all === 'function' ? global.Store.portfolio.all() : [];
        var np = typeof global.Store.get === 'function' ? global.Store.get('newsPrefsV1', null) : null;
        userOut = {
          watchlist: wl.slice(0, 25).map(function (w) {
            var wq = getQuoteFrom(c.quotes, w.symbol);
            return { symbol: String(w.symbol || ''), name: String(w.name || ''), changePct: wq ? round(wq.changePct, 2) : null };
          }),
          portfolioCount: pf.length,
          portfolioSymbols: pf.slice(0, 25).map(function (p) { return String(p.symbol || ''); }).filter(Boolean),
          newsTags: np && Array.isArray(np.tags) ? np.tags.slice(0, 16) : [],
        };
      } catch (e) { userOut = null; }
    }

    return {
      schemaVersion: 1,
      capturedAt: nowIso,
      asof: latestTs ? new Date(latestTs).toISOString() : null,
      view: {
        tab: String(c.tab || 'all'),
        primary: String(c.primary || 'market'),
        view: String(c.view || 'market'),
        zone: String(c.zone || 'overview'),
        eventsSub: String(c.eventsSub || ''),
        theme: String(c.theme || 'nexus'),
        updown: String(c.updown || 'red'),
      },
      tape: tape,
      breadth: breadthOut,
      focus: focus,
      news: newsOut,
      macro: macroOut,
      user: userOut,
    };
  }

  function captureChartImage(containerEl, opts) {
    if (!containerEl || typeof document === 'undefined') return null;
    var canvases = containerEl.querySelectorAll('canvas');
    if (!canvases || !canvases.length) return null;
    var rect = containerEl.getBoundingClientRect ? containerEl.getBoundingClientRect() : null;
    var baseW = rect && rect.width > 10 ? rect.width : canvases[0].width;
    var baseH = rect && rect.height > 10 ? rect.height : canvases[0].height;
    if (!baseW || !baseH) return null;
    var maxW = (opts && Number(opts.maxWidth)) || 960;
    var scale = Math.min(1, maxW / baseW);
    var outW = Math.max(1, Math.round(baseW * scale));
    var outH = Math.max(1, Math.round(baseH * scale));
    try {
      var off = document.createElement('canvas');
      off.width = outW;
      off.height = outH;
      var ctx = off.getContext('2d');
      var isLight = document.documentElement && document.documentElement.dataset && document.documentElement.dataset.theme === 'daylight';
      ctx.fillStyle = isLight ? '#F4F4F2' : '#0D0D0D';
      ctx.fillRect(0, 0, outW, outH);
      for (var i = 0; i < canvases.length; i++) {
        var cv = canvases[i];
        if (!cv.width || !cv.height) continue;
        var cr = cv.getBoundingClientRect ? cv.getBoundingClientRect() : rect;
        var dx = rect && cr ? (cr.left - rect.left) * scale : 0;
        var dy = rect && cr ? (cr.top - rect.top) * scale : 0;
        var dw = cr && cr.width > 0 ? cr.width * scale : outW;
        var dh = cr && cr.height > 0 ? cr.height * scale : outH;
        ctx.drawImage(cv, dx, dy, dw, dh);
      }
      var dataUrl = off.toDataURL('image/jpeg', 0.82);
      return {
        dataUrl: dataUrl,
        mimeType: 'image/jpeg',
        width: outW,
        height: outH,
        bytes: Math.round((dataUrl.length * 3) / 4),
      };
    } catch (e) {
      return null;
    }
  }

  function toPromptText(snap, opts) {
    var o = (opts && typeof opts === 'object') ? opts : null;
    var hasExtra = !!(o && (o.beginner || o.question || o.term));
    if ((!snap || typeof snap !== 'object') && !hasExtra) return '（暂无盘面快照）';
    var lines = [];
    if (snap && typeof snap === 'object') {
      lines.push('【OpenFinLens 实时盘面快照】');
      lines.push('- 捕获时间: ' + (snap.capturedAt || '--') + ' | 行情 asof: ' + (snap.asof || '--'));
      if (snap.view) {
        lines.push('- 当前视图: ' + snap.view.primary + ' / ' + snap.view.tab + (snap.view.zone ? ' / ' + snap.view.zone : ''));
      }
      if (snap.focus) {
        var f = snap.focus;
        var qTxt = f.quote ? (f.quote.price + ' (' + (f.quote.changePct !== null ? (f.quote.changePct > 0 ? '+' : '') + f.quote.changePct + '%' : '--') + ')') : '--';
        lines.push('- 聚焦标的: ' + f.name + ' (' + f.symbol + ') · 周期 ' + f.period + ' · 现价 ' + qTxt);
        if (f.activeIndicators && (f.activeIndicators.maLines.length || f.activeIndicators.panes.length)) {
          lines.push('- 启用指标: 主图[' + (f.activeIndicators.maLines.join(', ') || '无') + '] 副图[' + (f.activeIndicators.panes.join(', ') || '无') + ']');
        }
        if (f.klineSummary) {
          var k = f.klineSummary;
          lines.push('- K线摘要(' + k.barsCount + '根 ' + k.startTime + '~' + k.endTime + '): 区间涨跌 ' + k.returnPct + '%, 最大回撤 ' + k.maxDrawdownPct + '%, 高 ' + k.high + ', 低 ' + k.low);
        }
      }
      if (Array.isArray(snap.tape) && snap.tape.length) {
        lines.push('- 核心盘面: ' + snap.tape.map(function (t) {
          return t.name + ' ' + t.price + '(' + (t.changePct !== null ? (t.changePct > 0 ? '+' : '') + t.changePct + '%' : '--') + ')';
        }).join(' | '));
      }
      if (snap.breadth) {
        var b = snap.breadth;
        lines.push('- 市场广度: 涨 ' + b.up + ' / 跌 ' + b.down + ' / 涨停 ' + b.limitUp + ' / 跌停 ' + b.limitDown + ' · 广度分 ' + b.score +
          (b.attribution ? ' · 归因 ' + b.attribution.score + ' (' + b.attribution.band + ')' : ''));
      }
      if (Array.isArray(snap.news) && snap.news.length) {
        lines.push('- 最新快讯:');
        snap.news.slice(0, 6).forEach(function (n) {
          lines.push('  · [' + (n.source || '快讯') + '] ' + n.title);
        });
      }
    } else {
      lines.push('（暂无盘面快照）');
    }
    if (o && o.term && (o.term.term || o.term.id)) {
      var tm = o.term;
      lines.push('');
      lines.push('【当前查询的金融术语】');
      lines.push('- 词条: ' + (tm.term || tm.id));
      if (tm.one) lines.push('- 一句话: ' + tm.one);
      if (tm.metaphor) lines.push('- 生活比喻: ' + tm.metaphor);
      if (tm.pit) lines.push('- 常见坑: ' + tm.pit);
    }
    if (o && o.question && String(o.question).trim()) {
      lines.push('');
      lines.push('【我想问的问题】');
      lines.push(String(o.question).trim());
    }
    if (o && o.beginner) {
      lines.push('请用金融小白也能听懂的大白话解释：先报数据时间与来源（若有缺失/滞后直说），遇到专业词顺带给个生活比方；严格区分「盘面事实 DATA」「历史统计 CORRELATION」「推演解释 AI」，不要给出买卖建议或目标价。');
    } else {
      lines.push('请基于以上事实区分「盘面事实 DATA」「历史统计 CORRELATION」「推演解释 AI」，不要给出买卖建议或目标价。');
    }
    return lines.join('\n');
  }

  function postSnapshot(snap) {
    try {
      var body = JSON.stringify(snap);
      if (body.length > 240000) return Promise.resolve(false);
      return fetch('/_desktop/live-view', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true,
      }).then(function (res) { return !!(res && res.ok); }).catch(function () { return false; });
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  function syncToLocal(snap, opts) {
    if (typeof global === 'undefined' || global.PROXY !== '/proxy' || typeof fetch !== 'function') return false;
    if (!snap || typeof snap !== 'object') return false;
    if (opts && opts.immediate) {
      if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
      return postSnapshot(snap);
    }
    if (_syncTimer) clearTimeout(_syncTimer);
    _syncTimer = setTimeout(function () {
      _syncTimer = null;
      postSnapshot(snap);
    }, 1500);
    if (_syncTimer && typeof _syncTimer.unref === 'function') _syncTimer.unref();
    return true;
  }

  var api = {
    capture: capture,
    captureChartImage: captureChartImage,
    toPromptText: toPromptText,
    syncToLocal: syncToLocal,
    CORE_TAPE: CORE_TAPE,
  };

  global.ScreenSnapshot = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
