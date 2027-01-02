/* tencent.js —— A股 / 港股 / 美股 / 全球指数 主源（qt.gtimg.cn，GBK）
   实测字段（2026-08 验证）：
   [1]名称 [2]代码 [3]现价 [4]昨收 [5]今开 [6]成交量(手) [31]涨跌额 [32]涨跌幅%
   [33]最高 [34]最低 [36]成交量(手) [37]成交额(万) [38]换手率 [44]流通市值(亿) [45]总市值(亿)
   港股/美股用同一格式，涨跌额/幅同样在 [31][32]。
   ⚠ [37] 的单位按市场分流（见 amountScale）：统一 ×1e4 曾把港美成交额放大一万倍。 */

const TencentSource = (() => {
  const BASE = 'https://qt.gtimg.cn/q=';
  const { num, request } = window.U;

  function marketOf(code) {
    if (/^(sh|sz|bj)/.test(code)) return /^(sh000|sz399|sh950|bj899)/.test(code) ? 'index' : 'cn';
    if (/^hk/.test(code)) return /^hk(HSI|HSTECH|HSCEI|N225|KS11|STI|TWII)$/i.test(code) ? 'index' : 'hk';
    if (/^us/.test(code)) return /^us(DJI|IXIC|INX|VIX)$/i.test(code) ? 'index' : 'us';
    return 'other';
  }

  /* [37] 成交额的单位按市场分档（2026-09-13 复核实测，第一版按前缀分档曾把
     港股指数从 2284 亿改坏成 2284 万）：
     - A股个股/A股指数：万元（×1e4）
     - 港股个股：元（×1）；港股指数：万（×1e4）——指数行 f[36]≈f[37] 同源、都按万给
     - 美股个股：元（×1）
     - 美股指数：接口数值与任何单位都对不上（成交量反推也不吻合）→ 不可用，
       输出 null 界面显示 --（显示一个荒谬的数字比诚实留空伤害大得多） */
  const HK_INDEX_RE = /^hk(HSI|HSTECH|HSCEI|N225|KS11|STI|TWII)$/i;
  const US_INDEX_RE = /^us(DJI|IXIC|INX|VIX)$/i;

  function amountScale(symbol) {
    if (/^(sh|sz|bj)/.test(symbol)) return 1e4;   // A股个股与指数
    if (HK_INDEX_RE.test(symbol)) return 1e4;     // 港股指数
    return 1;                                     // 港股/美股个股
  }

  function amountUsable(symbol) {
    return !US_INDEX_RE.test(symbol);             // 美股指数 f[37] 不可用
  }

  /* [30] 行情时间（如 20260913150001 或 "20260913 15:00:01"）：源返回的真正行情
     时刻，与"抓取时间"分开标注。美股字段是美东时间，固定 +8 折算会错时区，
     只对沪深/港股（与北京时间同域）启用，美股显式 null（宁缺毋假）。 */
  function quoteTimeOf(s) {
    const m = /^(\d{4})(\d{2})(\d{2})[T ]?(\d{2}):?(\d{2}):?(\d{2})/.exec(String(s || ''));
    if (!m) return null;
    return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - 8 * 3600000;
  }

  function parse(text) {
    const out = [];
    text.split(';').forEach(line => {
      const m = line.match(/v_([A-Za-z0-9._]+)="(.*)"/);
      if (!m) return;
      const symbol = m[1];
      const f = m[2].split('~');
      if (f.length < 33 || !f[3]) return;
      const price = num(f[3]);
      // 0 价是上游故障行（死代码/异常快照）：放行会以 -100% 进 UI，还会被 Cache
      // 持久化、之后 fillFromCache 用它兜底，故障行长期存活。sina.js 同款守卫。
      if (price === null || price === 0) return;
      const prevClose = num(f[4]);
      let changePct = num(f[32]);
      let change = num(f[31]);
      if (changePct === null && prevClose) changePct = (price - prevClose) / prevClose * 100;
      if (change === null && prevClose !== null) change = price - prevClose;
      out.push({
        symbol,
        name: (f[1] || symbol).trim(),
        code: (f[2] || '').trim(),
        market: marketOf(symbol),
        price, prevClose,
        open: num(f[5]),
        high: num(f[33]),
        low: num(f[34]),
        change, changePct,
        volume: num(f[36]) !== null ? num(f[36]) : num(f[6]),
        amount: (!amountUsable(symbol) || num(f[37]) === null) ? null : num(f[37]) * amountScale(symbol),
        marketCap: num(f[45]) !== null ? num(f[45]) * 1e8 : null,
        quoteAt: /^(sh|sz|bj|hk)/.test(symbol) ? quoteTimeOf(f[30]) : null,
        updatedAt: Date.now(),
        source: 'tencent',
      });
    });
    return out;
  }

  // symbols: ['sh000001','hk00700','usAAPL', ...]
  async function getQuotes(symbols) {
    if (!symbols || !symbols.length) return [];
    try {
      const chunks = [];
      for (let i = 0; i < symbols.length; i += 60) chunks.push(symbols.slice(i, i + 60));
      const parts = await Promise.all(chunks.map(c =>
        request(BASE + c.join(','), { gbk: true }).catch(() => '')
      ));
      const list = parse(parts.join(';'));
      if (list.length) window.SourceState.ok('tencent');
      else window.SourceState.fail('tencent', 'empty');
      return list;
    } catch (e) {
      window.SourceState.fail('tencent', e.message);
      return [];
    }
  }

  // 分时：A股/港股走 ifzq.gtimg.cn minute/query；美股必须换 usMinute/query
  // （2027-01 实测：web.ifzq.gtimg.cn 返回 501 JS 挑战页，裸域 ifzq.gtimg.cn 200 OK ~93-161ms 且 CORS *）
  // （2026-10-21 实测复现 issue #1：minute/query 对美股返回 200 + 空壳
  //  {"data":{"usAAPL":{"data":{"data":[" 0"],"date":""}}}}，不报错、极易误判成
  //  "腾讯不支持美股分时"。usMinute/query 裸代码即可（usAAPL 不用带 .OQ 后缀），
  //  行格式同为 "HHMM 价 累计量"，date 字段正常（美股闭市时给上一交易日）。
  //  港股 minute/query 逐分钟实测正常（含 4 列累计额，多余列忽略即可）。）
  async function getMinute(symbol) {
    // 符号白名单：仅放行交易所标准格式（sh600000 / hk00700 / usAAPL 等），
    // 拼接 URL 前收敛注入面（扫描器标记的 SSRF 入口在此闭合）
    if (!/^[a-z]{2}[0-9a-z.]{1,12}$/i.test(String(symbol))) return [];
    const isUs = /^us/i.test(String(symbol));
    try {
      const u = new URL('https://ifzq.gtimg.cn/appstock/app/' + (isUs ? 'usMinute' : 'minute') + '/query');
      u.searchParams.set('code', String(symbol));   // URL 对象组装：参数值不再进入地址字符串拼接
      const j = await request(u.href);
      const node = j && j.data && j.data[symbol];
      const rows = node && node.data && node.data.data;
      if (!rows || !rows.length) return [];
      // 实测 date 字段是 8 位（如 "20260825"）；旧的 6 位正则会解析出 NaN 时间戳
      const raw = String(node.data.date || '');
      const dateStr = /^\d{8}$/.test(raw)
        ? raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6, 8)
        : /^\d{6}$/.test(raw)
          ? '20' + raw.slice(0, 2) + '-' + raw.slice(2, 4) + '-' + raw.slice(4, 6)
          : '';
      // 基准日按"墙钟"构造伪 UTC（不经 new Date 本地化，避免图表时区平移）：
      // dateStr 是交易所日期，直接取年月日数字用 Date.UTC 编码
      let base = Date.now() - (Date.now() % 86400000);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        const [y, m, d] = dateStr.split('-').map(Number);
        base = Date.UTC(y, m - 1, d);
      }
      let prevVol = 0;
      const out = [];
      rows.forEach((r, ri) => {
        const p = r.split(/\s+/);
        if (p.length < 3) return;
        const hh = +p[0].slice(0, 2), mm = +p[0].slice(2, 4);
        const price = num(p[1]);
        const cumVol = num(p[2]) || 0;
        if (price === null) return;
        const vol = ri === 0 ? 0 : Math.max(0, cumVol - prevVol);   // 首点差分无意义（美股盘后单点会渲染成全日巨量柱）
        prevVol = cumVol;
        out.push({ time: Math.floor((base + (hh * 60 + mm) * 60000) / 1000), value: price, volume: vol });
      });
      // date 为空（实测：美股盘后）时 base 退化为"今天"，唯一数据点会被错标成今天的时刻 → 视同无分时，交给日K兜底
      if (!raw) return [];
      return out;
    } catch { return []; }
  }

  // 分钟级K线（m5/m15/m30/m60）：kline/mkline 端点。
  // 实测（2026-09-17，ifzq 裸域与 web 子域同一后端）：仅 A股与 A股指数有数据，
  // 港股/美股该端点返回空对象——上层按市场隐藏对应周期按钮，不给港美发这种请求。
  // param 第 4 段是数量（param=code,m5,,320 → 恰好 320 根）；行序与 fqkline 一致：
  // [time, open, close, high, low, volume]，time 形如 "202609161500"。
  async function getMinuteKline(symbol, period = 'm5', limit = 320) {
    const sym = String(symbol || '');
    if (!/^[a-z]{2}[0-9a-z.]{1,12}$/i.test(sym)) return [];
    if (!/^m(5|15|30|60)$/.test(period)) return [];
    try {
      // 用裸域而不是 web. 子域（2026-09-17 实测）：web 子域会 30x 到 web3.ifzq.gtimg.cn，
      // 后者在本机 DNS 解析失败 → "Failed to fetch"；裸域同后端且 CORS Access-Control-Allow-Origin: *，
      // 浏览器直连 320 根验证通过。同文件其余端点保持 web 子域不动（历史生产验证过）。
      const u = new URL('https://ifzq.gtimg.cn/appstock/app/kline/mkline');
      u.searchParams.set('param', [sym, period, '', limit].join(','));
      const j = await request(u.href);
      // 实测（2026-09-17）：mkline 响应的节点键带周期后缀（data["sh600519.m5"]），
      // 与 fqkline 的 data["sh600519"] 不同——两个键都试，防御上游改格式
      const node = j && j.data && (j.data[sym + '.' + period] || j.data[sym]);
      if (!node) return [];
      const rows = node[period] || [];
      return rows.map(r => {
        // 交易所墙钟时间直接按数字构造伪 UTC（与 getMinute 同法），不经本地时区换算
        const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(r[0] || ''));
        return {
          time: m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000 : null,
          open: num(r[1]), close: num(r[2]), high: num(r[3]), low: num(r[4]),
          volume: num(r[5]) || 0,
        };
      }).filter(k => k.time !== null && k.open !== null && k.close !== null);
    } catch { return []; }
  }

  // 日K / 周K / 月K：双端 newfqkline/get（qfq 前复权，单页上限约 640 根；支持 endDate 向左翻页）
  // 2027-01 实测：旧 fqkline/get 在 ifzq 与 web.ifzq 上均会返回 501 JS 挑战页且缺 ACAO 头；
  // newfqkline/get 双域（ifzq.gtimg.cn 与 proxy.finance.qq.com）21/21 并发全 200 OK 且 CORS *。
  // 美股先查预置/本地缓存后缀直发带后缀代码，避免先打裸代码白费一次往返。
  const KLINE_ENDPOINTS = [
    'https://ifzq.gtimg.cn/appstock/app/newfqkline/get?param=',
    'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=',
  ];
  async function getKline(symbol, period = 'day', limit = 640, endDate = '') {
    const lmt = Math.min(640, Math.max(2, Math.round(Number(limit) || 640)));
    const endSafe = /^\d{4}-\d{2}-\d{2}$/.test(String(endDate || '')) ? String(endDate) : '';
    const param = [period, '', endSafe, lmt, 'qfq'].join(',');
    const tryOnce = async (code) => {
      for (const base of KLINE_ENDPOINTS) {
        try {
          const url = base + encodeURIComponent(code + ',' + param);
          const j = await request(url);
          const node = j && j.data && (j.data[code] || j.data[symbol]);
          if (!node) continue;
          const rows = node['qfq' + period] || node[period] || [];
          const parsed = rows.map(r => ({
            time: r[0],
            open: num(r[1]), close: num(r[2]), high: num(r[3]), low: num(r[4]),
            volume: num(r[5]) || 0,
          })).filter(k => k.open !== null && k.close !== null);
          const out = endSafe ? parsed.filter(k => String(k.time) < endSafe) : parsed;
          if (out.length > 0) return out;
        } catch { /* 切下一个腾讯 K 线端点 */ }
      }
      return [];
    };
    try {
      if (/^us/i.test(symbol)) {
        const full = await usFullCode(symbol);
        if (full) {
          const rowsFull = await tryOnce('us' + full);
          if (rowsFull.length >= (endSafe ? 1 : 2)) return rowsFull;
        }
        return await tryOnce(symbol);
      }
      return await tryOnce(symbol);
    } catch { return []; }
  }

  // 美股完整代码缓存（预置高频热门股 + localStorage 持久化，首击 1 次往返直达）
  const US_CODE_KEY = 'gfd_cache_uscode';
  const US_CODE_SEED = {
    usAAPL: 'AAPL.OQ', usNVDA: 'NVDA.OQ', usMSFT: 'MSFT.OQ', usAMZN: 'AMZN.OQ',
    usGOOGL: 'GOOGL.OQ', usMETA: 'META.OQ', usTSLA: 'TSLA.OQ', usAMD: 'AMD.OQ',
    usAVGO: 'AVGO.OQ', usNFLX: 'NFLX.OQ', usQQQ: 'QQQ.OQ', usSPY: 'SPY.AM',
    usPLTR: 'PLTR.OQ', usCOIN: 'COIN.OQ', usMSTR: 'MSTR.OQ', usPDD: 'PDD.OQ',
    usBABA: 'BABA.N', usTSM: 'TSM.N', 'usBRK.B': 'BRK.B.N', usJPM: 'JPM.N',
    usV: 'V.N', usIXIC: '.IXIC', usINX: '.INX', usDJI: '.DJI',
  };
  const usCodeCache = new Map(Object.entries(US_CODE_SEED));
  try {
    const saved = JSON.parse(localStorage.getItem(US_CODE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      Object.entries(saved).forEach(([k, v]) => { if (!US_CODE_SEED[k] && typeof v === 'string' && /\./.test(v)) usCodeCache.set(k, v); });
    }
  } catch { /* ignore */ }
  function persistUsCode(sym, full) {
    try {
      const obj = {};
      usCodeCache.forEach((v, k) => { if (v && !US_CODE_SEED[k]) obj[k] = v; });
      obj[sym] = full;
      localStorage.setItem(US_CODE_KEY, JSON.stringify(obj));
    } catch { /* ignore */ }
  }
  async function usFullCode(symbol) {
    if (usCodeCache.has(symbol)) return usCodeCache.get(symbol);
    try {
      const text = await request(BASE + symbol, { gbk: true });
      const m = text.match(/v_[A-Za-z0-9._]+="([^"]*)"/);
      const code = m ? (m[1].split('~')[2] || '').trim() : '';
      const full = /\./.test(code) ? code : null;
      if (full) {
        usCodeCache.set(symbol, full);
        persistUsCode(symbol, full);
      }
      return full;
    } catch { return null; }
  }

  return { getQuotes, getKline, getMinuteKline, getMinute, parse, amountScale, amountUsable, quoteTimeOf };
})();

window.TencentSource = TencentSource;
