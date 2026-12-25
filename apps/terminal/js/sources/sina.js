/* sina.js —— 外汇 / 商品 / 全球指数 / 概念行业板块 / A股备源（hq.sinajs.cn + vip.stock.finance.sina.com.cn，GBK）
   ⚠ hq.sinajs.cn 无 Referer 直接返回 403，浏览器 fetch 不能自定义 Referer
   → 本源只在配置了 window.PROXY（本地 /proxy 或 Cloudflare Worker 会补 Referer）时可用；
     未配代理时返回空数组，由调度器走其他源/缓存。

   实测字段（2026-12 复核）：
   外汇 fx_s*: [0]时间 [1]现价 [2]买价 [3]昨收 [5]今开 [6]最高 [7]最低 [8]现价 [9]名称 [10]涨跌幅% [11]涨跌额
   美元指数 DINIW: [0]时间 [1]现价 [3]昨收 [5]今开 [6]最高 [7]最低 [8]现价 [9]名称
   全球指数 int_*: [0]名称 [1]现价 [2]涨跌额 [3]涨跌幅%
   全球指数 znb_*: [0]名称 [1]现价 [2]涨跌额 [3]涨跌幅% [8]今开 [9]昨收 [10]最高 [11]最低
   商品 hf_*: [0]现价 [2]买价 [3]卖价 [4]最高 [5]最低 [6]时间 [7]昨收 [8]今开 [13]名称
   A股 sh/sz: [0]名称 [1]今开 [2]昨收 [3]现价 [4]最高 [5]最低 [8]成交量(股) [9]成交额(元) */

const SinaSource = (() => {
  const BASE = 'https://hq.sinajs.cn/list=';
  const BOARD_BAD = /昨日|连板|打板|含一字|次新|题材|ST板块|B股|AH股|融资融券|可转债|新股|GDR/;
  const { num, request } = window.U;

  function parseLine(key, body) {
    const f = body.split(',');
    if (key.startsWith('fx_s')) {
      const price = num(f[8]) !== null ? num(f[8]) : num(f[1]);
      const prevClose = num(f[3]);
      if (price === null || price === 0) return null;
      let changePct = num(f[10]);
      let change = num(f[11]);
      if (change === null && prevClose !== null) change = price - prevClose;
      if (changePct === null && prevClose) changePct = (price - prevClose) / prevClose * 100;
      return {
        symbol: key, name: (f[9] || key).trim(), code: key.replace('fx_s', '').toUpperCase(),
        market: 'fx', price, prevClose, open: num(f[5]), high: num(f[6]), low: num(f[7]),
        change, changePct, volume: null, updatedAt: Date.now(), source: 'sina',
      };
    }
    if (key === 'DINIW') {
      const price = num(f[8]) !== null ? num(f[8]) : num(f[1]);
      const prevClose = num(f[3]);
      if (price === null || price === 0) return null;
      const change = prevClose !== null ? price - prevClose : null;
      const changePct = prevClose ? (price - prevClose) / prevClose * 100 : null;
      return {
        symbol: key, name: (f[9] || '美元指数').trim(), code: 'UDI',
        market: 'fx', price, prevClose, open: num(f[5]), high: num(f[6]), low: num(f[7]),
        change, changePct, volume: null, updatedAt: Date.now(), source: 'sina',
      };
    }
    if (key.startsWith('int_')) {
      const price = num(f[1]);
      if (price === null || price === 0) return null;
      const change = num(f[2]);
      const changePct = num(f[3]);
      const prevClose = change !== null ? price - change : null;
      return {
        symbol: key, name: (f[0] || key).trim(), code: key.replace(/^int_/, '').toUpperCase(),
        market: 'index', price, prevClose, open: null, high: null, low: null,
        change, changePct, volume: null, updatedAt: Date.now(), source: 'sina',
      };
    }
    if (key.startsWith('znb_')) {
      const price = num(f[1]);
      if (price === null || price === 0) return null;
      const change = num(f[2]);
      const changePct = num(f[3]);
      const prevClose = num(f[9]) !== null ? num(f[9]) : (change !== null ? price - change : null);
      return {
        symbol: key, name: (f[0] || key).trim(), code: key.replace(/^znb_/, '').toUpperCase(),
        market: 'index', price, prevClose, open: num(f[8]), high: num(f[10]), low: num(f[11]),
        change, changePct, volume: null, updatedAt: Date.now(), source: 'sina',
      };
    }
    if (key.startsWith('hf_')) {
      const price = num(f[0]), prevClose = num(f[7]);
      if (price === null || price === 0) return null;
      return {
        symbol: key, name: (f[13] || key).trim(), code: key.replace('hf_', ''),
        market: 'commodity', price, prevClose, open: num(f[8]), high: num(f[4]), low: num(f[5]),
        change: prevClose !== null ? price - prevClose : null,
        changePct: prevClose ? (price - prevClose) / prevClose * 100 : null,
        volume: null, updatedAt: Date.now(), source: 'sina',
      };
    }
    // A股备源
    const price = num(f[3]), prevClose = num(f[2]);
    if (price === null || price === 0) return null;
    return {
      symbol: key, name: (f[0] || key).trim(), code: key.slice(2),
      market: /^(sh000|sz399)/.test(key) ? 'index' : 'cn',
      price, prevClose, open: num(f[1]), high: num(f[4]), low: num(f[5]),
      change: prevClose !== null ? price - prevClose : null,
      changePct: prevClose ? (price - prevClose) / prevClose * 100 : null,
      volume: num(f[8]) !== null ? num(f[8]) / 100 : null,
      amount: num(f[9]), updatedAt: Date.now(), source: 'sina',
    };
  }

  function parse(text) {
    const out = [];
    String(text || '').split('\n').forEach(line => {
      const m = line.match(/var hq_str_([A-Za-z0-9_]+)="(.*)"/);
      if (!m || !m[2]) return;
      const q = parseLine(m[1], m[2]);
      if (q) out.push(q);
    });
    return out;
  }

  async function getQuotes(symbols) {
    if (!symbols || !symbols.length) return [];
    if (!window.PROXY) {          // 无代理 → 必然 403，直接让调度器走备源
      window.SourceState.fail('sina', 'need proxy (referer)');
      return [];
    }
    try {
      const text = await request(BASE + symbols.join(','), { gbk: true });
      const list = parse(text);
      if (list.length) window.SourceState.ok('sina');
      else window.SourceState.fail('sina', 'empty');
      return list;
    } catch (e) {
      window.SourceState.fail('sina', e.message);
      return [];
    }
  }

  // 新浪板块涨跌幅排行（实测 2026-12，列索引：[0]node [1]name [2]count [5]changePct [8]leadCode [9]leadPct [12]leadName）
  function parseBoardRank(text, limit = 24) {
    const s = String(text || '');
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return [];
    let obj;
    try { obj = JSON.parse(s.slice(a, b + 1)); } catch { return []; }
    const out = [];
    Object.keys(obj).forEach(k => {
      const p = String(obj[k] || '').split(',');
      if (p.length < 13) return;
      const bk = String(p[0] || k).trim();
      const name = String(p[1] || '').trim();
      const changePct = num(p[5]);
      if (!bk || !name || changePct === null || BOARD_BAD.test(name)) return;
      out.push({
        bk,
        name,
        changePct,
        up: null,
        down: null,
        leadName: String(p[12] || '').trim(),
        leadPct: num(p[9]),
        source: 'sina',
      });
    });
    out.sort((a, b) => b.changePct - a.changePct);
    return out.slice(0, limit);
  }

  async function getBoardRank(kind = 'concept', limit = 24) {
    if (!window.PROXY) return [];
    const url = kind === 'industry'
      ? 'https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php'
      : 'https://vip.stock.finance.sina.com.cn/q/view/newFLJK.php?param=class';
    try {
      const text = await request(url, { gbk: true, timeout: 9000 });
      const list = parseBoardRank(text, limit);
      if (list.length) window.SourceState.ok('sina-board', 'sina');
      return list;
    } catch {
      return [];
    }
  }

  async function getBoardStocks(node, limit = 12) {
    if (!window.PROXY) return [];
    const code = String(node || '').trim();
    if (!/^[a-z0-9_]{2,32}$/i.test(code)) return [];
    const n = Math.min(Math.max(1, +limit || 12), 60);
    const url = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/' +
      'Market_Center.getHQNodeData?page=1&num=' + n + '&sort=changepercent&asc=0&node=' + encodeURIComponent(code);
    try {
      const rows = await request(url, { timeout: 9000 });
      if (!Array.isArray(rows)) return [];
      return rows.map(r => {
        const sym = String(r.symbol || '');
        const stockCode = String(r.code || sym.replace(/^[a-z]{2}/i, ''));
        const mkt = /^sh/i.test(sym) ? '1' : '0';
        return {
          secid: mkt + '.' + stockCode,
          code: stockCode,
          name: String(r.name || stockCode),
          price: num(r.trade),
          changePct: num(r.changepercent),
        };
      }).filter(x => x.code && x.name);
    } catch {
      return [];
    }
  }

  return { getQuotes, parse, getBoardRank, getBoardStocks, parseBoardRank };
})();

window.SinaSource = SinaSource;
