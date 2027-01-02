/* js/sources/alt-indices.js —— 另类、地缘、情绪、衰退信用与实物周期领先风向标数据源
 *
 * 架构与降级链（零密钥、浏览器只读静态快照、绝不造假）：
 *   1. data/alt-indices.json?v=<5min>（collect-alt-indices.mjs 采集，随 data 分支更新）
 *   2. api/v1/alt/indices.json?v=<5min>（统一信封，自动解包 .data）
 *   3. U.Cache.raw('altIndicesV1')（跨会话本地兜底，标 stale=true）
 *   4. 全失败 → 诚实返回 null，UI 显示空态/不可用，不伪造任何分数或概率。
 *
 * 额外导出纯函数（scoreBand / sahmState / pizzintSummary / wikiHeadline / meterPct），
 * 方便视图复用与离线单测。
 */
(function (global) {
  'use strict';

  const CACHE_KEY = 'altIndicesV1';
  const MEM_TTL = 5 * 60 * 1000;
  let memVal = null;
  let memAt = 0;
  let inflight = null;

  const esc = (s) => (global.U && global.U.escapeHTML
    ? global.U.escapeHTML(s)
    : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    )));

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function unwrap(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.ok === true && raw.data && typeof raw.data === 'object' && raw.data.geopolitics) {
      return Object.assign({}, raw.data, { _metaStale: !!(raw.meta && raw.meta.stale) });
    }
    if (raw.geopolitics && typeof raw.geopolitics === 'object') return raw;
    return null;
  }

  function scoreBand(score) {
    const s = num(score);
    if (s === null) return { label: '未知', tone: 'neutral' };
    if (s < 25) return { label: '极度恐慌', tone: 'warn' };
    if (s < 45) return { label: '恐慌', tone: 'warn' };
    if (s <= 55) return { label: '中性', tone: 'neutral' };
    if (s <= 75) return { label: '贪婪', tone: 'accent' };
    return { label: '极度贪婪', tone: 'accent' };
  }

  function sahmState(val) {
    const v = num(val);
    if (v === null) return { label: '暂无', tone: 'neutral', pct: 0 };
    if (v >= 0.5) return { label: '触发预警', tone: 'warn', pct: Math.min(100, Math.max(0, (v / 1.0) * 100)) };
    if (v >= 0.35) return { label: '接近预警', tone: 'warn', pct: Math.min(100, Math.max(0, (v / 1.0) * 100)) };
    return { label: '未触发', tone: 'accent', pct: Math.min(100, Math.max(6, ((v + 0.2) / 1.2) * 100)) };
  }

  function pizzintSummary(pizzint) {
    if (!pizzint || typeof pizzint !== 'object') {
      return { live: false, badge: '暂不可用', sub: '等待上游探测', tone: 'neutral', detailText: '尚未获取到探测结果。' };
    }
    if (pizzint.status === 'live') {
      const dc = pizzint.doughcon != null ? ('DOUGHCON ' + pizzint.doughcon) : '在线';
      const spikes = Number(pizzint.activeSpikes) || 0;
      const tone = (pizzint.doughcon != null && pizzint.doughcon <= 2) || spikes >= 2 ? 'warn' : 'accent';
      const sub = spikes > 0
        ? (spikes + ' 家周边门店异动')
        : (pizzint.index != null ? ('综合分 ' + Number(pizzint.index).toFixed(0)) : '基准区间');
      return {
        live: true,
        badge: dc,
        sub,
        tone,
        detailText: pizzint.note || '五角大楼周边披萨店实时客流对比基准时段。',
      };
    }
    let code = '暂不可达';
    if (pizzint.httpStatus) code = 'HTTP ' + pizzint.httpStatus;
    else if (/timeout|abort/i.test(String(pizzint.reason || ''))) code = '连接超时';
    else if (/enotfound|econnrefused|fetch failed/i.test(String(pizzint.reason || ''))) code = '网络不可达';
    return {
      live: false,
      badge: '上游暂停 · ' + code,
      sub: '已如实标注 · 未伪造分数',
      tone: 'neutral',
      detailText: pizzint.note || '上游暂不可用，待恢复 HTTP 200 后自动接入。',
    };
  }

  function wikiHeadline(wikiPulse) {
    const wp = wikiPulse && typeof wikiPulse === 'object' ? wikiPulse : {};
    const keys = ['pentagon', 'ww3', 'recession'];
    const list = keys.map((k) => wp[k]).filter((x) => x && num(x.ratio) !== null);
    if (!list.length) return null;
    list.sort((a, b) => (Number(b.ratio) || 0) - (Number(a.ratio) || 0));
    const top = list[0];
    const shortName = top.article === 'The_Pentagon'
      ? '五角大楼'
      : (top.article === 'World_War_III' ? '世界大战' : '经济衰退');
    const st = top.status === 'spike' ? '异动' : (top.status === 'elevated' ? '升温' : '正常');
    const tone = top.status === 'spike' ? 'warn' : (top.status === 'elevated' ? 'accent' : 'neutral');
    return {
      key: top.article,
      shortName,
      ratio: Number(top.ratio),
      zScore: num(top.zScore),
      status: top.status || 'normal',
      statusZh: st,
      tone,
      views: top.views,
      baseline30d: top.baseline30d,
      latestDate: top.latestDate || top.asof || '',
      list,
    };
  }

  function meterPct(value, min, max) {
    const v = num(value);
    if (v === null || !(max > min)) return 0;
    return Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
  }

  function renderGaugeBar(pct, tone) {
    const w = Math.max(0, Math.min(100, Number(pct) || 0)).toFixed(1);
    const cls = tone === 'warn' ? 'is-warn' : (tone === 'accent' ? 'is-accent' : 'is-neutral');
    return '<div class="alt-meter" aria-hidden="true"><i class="' + cls + '" style="width:' + w + '%"></i></div>';
  }

  function renderSparkline(points, tone) {
    if (!Array.isArray(points) || points.length < 3) return '';
    const extracted = [];
    for (let i = 0; i < points.length; i++) {
      const item = points[i];
      let v = null;
      let date = null;
      if (typeof item === 'number') {
        v = num(item);
      } else if (item && typeof item === 'object') {
        if (item.value !== undefined) v = num(item.value);
        else if (item.views !== undefined) v = num(item.views);
        else if (item.score !== undefined) v = num(item.score);
        if (typeof item.date === 'string') date = item.date;
      }
      if (v !== null) extracted.push({ v, date });
    }
    if (extracted.length < 3) return '';
    const firstDate = extracted[0].date;
    const lastDate = extracted[extracted.length - 1].date;
    if (firstDate && lastDate && firstDate > lastDate) extracted.reverse();

    const vals = extracted.map((p) => p.v);
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < vals.length; i++) {
      if (vals[i] < min) min = vals[i];
      if (vals[i] > max) max = vals[i];
    }
    const x0 = 2;
    const x1 = 84;
    const yTop = 3.5;
    const yBot = 22.5;
    const span = max - min;
    const coords = vals.map((v, i) => {
      const x = x0 + (i / (vals.length - 1)) * (x1 - x0);
      const y = span === 0 ? 13 : (yBot - ((v - min) / span) * (yBot - yTop));
      return [Number(x.toFixed(1)), Number(y.toFixed(1))];
    });
    const linePts = coords.map((c) => c[0] + ',' + c[1]).join(' ');
    const areaPts = x0 + ',' + yBot + ' ' + linePts + ' ' + coords[coords.length - 1][0] + ',' + yBot;
    const last = coords[coords.length - 1];
    const cls = tone === 'warn' ? 'warn' : (tone === 'accent' ? 'accent' : 'neutral');
    return '<svg class="alt-spark is-' + cls + '" viewBox="0 0 88 26" aria-hidden="true" focusable="false">'
      + '<polygon class="alt-spark-fill" points="' + areaPts + '"/>'
      + '<polyline class="alt-spark-line" fill="none" points="' + linePts + '"/>'
      + '<circle class="alt-spark-dot" cx="' + last[0] + '" cy="' + last[1] + '" r="2.2"/>'
      + '</svg>';
  }

  function getCache() {
    return (global.U && global.U.Cache) || null;
  }

  async function reqJson(url) {
    if (global.U && typeof global.U.request === 'function') {
      return global.U.request(url, { timeout: 8000 });
    }
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function getAll(opts) {
    const force = !!(opts && opts.force);
    if (!force && memVal && (Date.now() - memAt) < MEM_TTL) return memVal;
    if (!force && inflight) return inflight;

    inflight = (async () => {
      const bust = Math.floor(Date.now() / 300000);
      let data = null;
      let via = null;
      for (const rel of ['data/alt-indices.json?v=' + bust, 'api/v1/alt/indices.json?v=' + bust]) {
        try {
          const parsed = unwrap(await reqJson(rel));
          if (parsed) {
            data = parsed;
            via = 'live';
            break;
          }
        } catch { /* try next fallback */ }
      }
      if (!data) {
        const c = getCache();
        const hit = c && typeof c.raw === 'function' ? c.raw(CACHE_KEY) : null;
        if (hit && hit.val) {
          data = Object.assign({}, hit.val, { _via: 'cache', _stale: true });
          via = 'cache';
        }
      }
      if (data) {
        data = Object.assign({}, data, { _via: via });
        if (via === 'live') {
          const c = getCache();
          if (c && typeof c.set === 'function') c.set(CACHE_KEY, data);
        }
        memVal = data;
        memAt = Date.now();
        if (global.SourceState && typeof global.SourceState.ok === 'function') global.SourceState.ok('alt', via);
      } else if (global.SourceState && typeof global.SourceState.fail === 'function') {
        global.SourceState.fail('alt', '无另类指标快照');
      }
      return data;
    })().finally(() => { inflight = null; });

    return inflight;
  }

  global.AltIndicesSource = {
    CACHE_KEY,
    getAll,
    scoreBand,
    sahmState,
    pizzintSummary,
    wikiHeadline,
    meterPct,
    renderGaugeBar,
    renderSparkline,
    esc,
  };
})(typeof window !== 'undefined' ? window : globalThis);
