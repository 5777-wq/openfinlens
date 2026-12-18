/* technical.js —— 技术面指标库（纯函数，无 DOM / 无网络，可直接单测）
   对标 TradingView 常用指标中"免费日K就能算"的一批：
   均线系统(MA5/10/20/60) · EMA(12/26) · MACD(12,26,9) · RSI(14) · KDJ(9,3,3)
   · BOLL(20,2) · ATR(14) · 量比(5日)。
   铁律：只描述事实与常用读法（"超买""金叉""多头排列"），绝不说"建议买入/卖出"；
   数据不足/脏数据一律返回 null，绝不抛异常、绝不产出 NaN 毒化渲染。 */

const Technical = (() => {
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const clean = (arr) => (Array.isArray(arr) ? arr.filter(isNum) : []);
  const last = (arr) => (arr.length ? arr[arr.length - 1] : null);

  /* ---------- 基础序列 ---------- */
  // 简单均线序列（与 charts.calcMA 同口径：不足 n 处为 null）
  function smaSeries(closes, n) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < closes.length; i++) {
      sum += closes[i];
      if (i >= n) sum -= closes[i - n];
      out.push(i < n - 1 ? null : sum / n);
    }
    return out;
  }

  // EMA 序列：种子 = 前 n 项 SMA，此后 ema = prev + (close - prev) * k, k=2/(n+1)
  function emaSeries(closes, n) {
    if (closes.length < n) return closes.map(() => null);
    const k = 2 / (n + 1);
    const out = [];
    let seed = 0;
    for (let i = 0; i < n; i++) { seed += closes[i]; out.push(null); }
    let prev = seed / n;
    out[n - 1] = prev;
    for (let i = n; i < closes.length; i++) {
      prev = prev + (closes[i] - prev) * k;
      out.push(prev);
    }
    return out;
  }

  /* ---------- 指标 ---------- */
  // RSI(n)：Wilder 平滑
  function rsi(closes, n = 14) {
    const c = clean(closes);
    if (c.length < n + 1) return null;
    let gain = 0, loss = 0;
    for (let i = 1; i <= n; i++) {
      const d = c[i] - c[i - 1];
      if (d >= 0) gain += d; else loss -= d;
    }
    let avgG = gain / n, avgL = loss / n;
    for (let i = n + 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      avgG = (avgG * (n - 1) + (d > 0 ? d : 0)) / n;
      avgL = (avgL * (n - 1) + (d < 0 ? -d : 0)) / n;
    }
    if (avgL === 0) return 100;
    return 100 - 100 / (1 + avgG / avgL);
  }

  // MACD(12,26,9)：返回末值 dif/dea/hist + 前值（判金叉死叉）
  function macd(closes, fast = 12, slow = 26, signal = 9) {
    const c = clean(closes);
    if (c.length < slow + signal) return null;
    const ef = emaSeries(c, fast);
    const es = emaSeries(c, slow);
    const dif = c.map((_, i) => (ef[i] !== null && es[i] !== null) ? ef[i] - es[i] : null);
    const difValid = dif.filter(v => v !== null);
    const deaSeq = emaSeries(difValid, signal);
    const pad = dif.length - deaSeq.length;
    const dea = dif.map((_, i) => (i < pad ? null : deaSeq[i - pad]));
    const lastDif = last(dif.filter(v => v !== null));
    const lastDea = last(dea.filter(v => v !== null));
    if (!isNum(lastDif) || !isNum(lastDea)) return null;
    // 前值：倒数第二个有效对
    let prevDif = null, prevDea = null, seen = 0;
    for (let i = dif.length - 1; i >= 0; i--) {
      if (dif[i] !== null && dea[i] !== null) {
        seen++;
        if (seen === 2) { prevDif = dif[i]; prevDea = dea[i]; break; }
      }
    }
    return { dif: lastDif, dea: lastDea, hist: lastDif - lastDea, prevDif, prevDea };
  }

  // KDJ(9,3,3)：RSV→K→D，J=3K-2D，初值 50
  function kdj(klines, n = 9) {
    if (!Array.isArray(klines) || klines.length < n) return null;
    const ks = klines.filter(k => isNum(k.close) && isNum(k.high) && isNum(k.low));
    if (ks.length < n) return null;
    let K = 50, D = 50;
    let prevK = null, prevD = null;
    for (let i = 0; i < ks.length; i++) {
      if (i < n - 1) continue;
      const win = ks.slice(i - n + 1, i + 1);
      const hh = Math.max(...win.map(x => x.high));
      const ll = Math.min(...win.map(x => x.low));
      const rsv = hh === ll ? 50 : (ks[i].close - ll) / (hh - ll) * 100;
      K = (2 * K + rsv) / 3;
      D = (2 * D + K) / 3;
      if (i === ks.length - 2) { prevK = K; prevD = D; }
    }
    return { k: K, d: D, j: 3 * K - 2 * D, prevK, prevD };
  }

  // BOLL(20,2)：中轨 SMA + 总体标准差；%B = 现价在带内位置(0=下轨 1=上轨，可越界)
  function boll(closes, n = 20, k = 2) {
    const c = clean(closes);
    if (c.length < n) return null;
    const win = c.slice(-n);
    const mid = win.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(win.reduce((s, v) => s + (v - mid) * (v - mid), 0) / n);
    const up = mid + k * sd, low = mid - k * sd;
    const price = last(c);
    return {
      mid, up, low,
      pctB: up === low ? 0.5 : (price - low) / (up - low),
      width: mid !== 0 ? (up - low) / mid * 100 : null,   // 带宽（%价格）
    };
  }

  // ATR(14)：TR 的 Wilder 平滑，返回绝对值与占现价百分比
  function atr(klines, n = 14) {
    if (!Array.isArray(klines) || klines.length < n + 1) return null;
    const ks = klines.filter(k => isNum(k.high) && isNum(k.low) && isNum(k.close));
    if (ks.length < n + 1) return null;
    const trs = [];
    for (let i = 1; i < ks.length; i++) {
      trs.push(Math.max(
        ks[i].high - ks[i].low,
        Math.abs(ks[i].high - ks[i - 1].close),
        Math.abs(ks[i].low - ks[i - 1].close),
      ));
    }
    let v = trs.slice(0, n).reduce((a, b) => a + b, 0) / n;
    for (let i = n; i < trs.length; i++) v = (v * (n - 1) + trs[i]) / n;
    const price = ks[ks.length - 1].close;
    return { value: v, pct: price !== 0 ? v / price * 100 : null };
  }

  // 量比 = 最新成交量 ÷ 前 n 根均量
  function volumeRatio(klines, n = 5) {
    if (!Array.isArray(klines) || klines.length < n + 1) return null;
    const ks = klines.filter(k => isNum(k.volume) && k.volume > 0);
    if (ks.length < n + 1) return null;
    const prevAvg = ks.slice(-(n + 1), -1).reduce((s, k) => s + k.volume, 0) / n;
    return prevAvg > 0 ? ks[ks.length - 1].volume / prevAvg : null;
  }

  // 均线系统：MA5/10/20/60 末值 + 现价与均线关系 + 排列判断
  function maSystem(closes) {
    const c = clean(closes);
    if (c.length < 60) return null;
    const price = last(c);
    const mas = {};
    [5, 10, 20, 60].forEach(n => {
      const seq = smaSeries(c, n);
      mas['ma' + n] = last(seq);
    });
    const above = [5, 10, 20, 60].filter(n => price > mas['ma' + n]).length;
    const bull = mas.ma5 > mas.ma10 && mas.ma10 > mas.ma20 && mas.ma20 > mas.ma60;
    const bear = mas.ma5 < mas.ma10 && mas.ma10 < mas.ma20 && mas.ma20 < mas.ma60;
    return { price, mas, above, trend: bull ? 'bull' : bear ? 'bear' : 'mix' };
  }

  /* ---------- 汇总：详情页关键读数只用到的三项事实（`ma` / `atr` / `volRatio`） ----------
     2026-12 精简：原 analyze 会生成 7 段长文案 signals + 多/空计票，7 张技术面卡删除后无人消费；
     只保留 key readings 真正使用的 `ma` / `atr` / `volRatio`（各指标独立函数仍导出，指标菜单照常可用）。 */
  function analyze(klines) {
    if (!Array.isArray(klines) || klines.length < 60) return null;
    const closes = klines.map(k => k.close);
    const price = last(clean(closes));
    const ma = maSystem(closes);
    const a = atr(klines);
    const vr = volumeRatio(klines);
    return {
      price,
      ma,
      atr: a && a.pct !== null ? a : null,
      volRatio: vr,
    };
  }

  /* ---------- 日K画像（原大师模块的纯数据部分，随板块更名迁入） ----------
     近一年涨跌 / 距 52 周高低点 / 年化波动 / 最大回撤 / 均线偏离：详情页事实弹药 */
  function computeProfile(klines) {
    if (!Array.isArray(klines) || klines.length < 30) return null;
    const closes = klines.map(k => k.close).filter(c => isNum(c) && c > 0);
    if (closes.length < 30) return null;
    const lastClose = closes[closes.length - 1];
    const win = closes.slice(-Math.min(243, closes.length));
    const yearAgo = win[0];
    const high = Math.max(...win);
    const low = Math.min(...win);

    let vol = null;
    if (win.length >= 31) {
      const rets = [];
      for (let i = 1; i < win.length; i++) rets.push(Math.log(win[i] / win[i - 1]));
      const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
      const varr = rets.reduce((s, r) => s + (r - mean) * (r - mean), 0) / rets.length;
      vol = Math.sqrt(varr) * Math.sqrt(243) * 100;
    }

    let peak = win[0], maxDD = 0, hiIdx = 0;
    for (let i = 0; i < win.length; i++) {
      if (win[i] > peak) { peak = win[i]; hiIdx = i; }
      const dd = win[i] / peak - 1;
      if (dd < maxDD) maxDD = dd;
    }

    const ma = (n) => {
      if (closes.length < n) return null;
      const arr = closes.slice(-n);
      return arr.reduce((a, b) => a + b, 0) / arr.length;
    };

    return {
      points: closes.length,
      yearChangePct: (lastClose / yearAgo - 1) * 100,
      offHighPct: (lastClose / high - 1) * 100,
      offLowPct: (lastClose / low - 1) * 100,
      volAnnual: vol,
      maxDDPct: maxDD * 100,                       // 窗口内最大峰谷回撤（≤0）
      barsSinceHigh: win.length - 1 - hiIdx,       // 距 52 周高点过了多少个交易日
      mom20Pct: closes.length > 20 ? (lastClose / closes[closes.length - 21] - 1) * 100 : null,
      ma20: ma(20), ma60: ma(60),
      ma20OffPct: ma(20) !== null ? (lastClose / ma(20) - 1) * 100 : null,
      ma60OffPct: ma(60) !== null ? (lastClose / ma(60) - 1) * 100 : null,
      aboveMA20: ma(20) !== null ? lastClose > ma(20) : null,
      aboveMA60: ma(60) !== null ? lastClose > ma(60) : null,
      high52w: high, low52w: low,
    };
  }

  return { smaSeries, emaSeries, rsi, macd, kdj, boll, atr, volumeRatio, maSystem, analyze, computeProfile };
})();

window.Technical = Technical;
