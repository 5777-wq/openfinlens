/* js/engine/macro-lab.js —— 情绪归因 + 宏观压力推演（纯函数，无 DOM 无网络，可单测）
 *
 * 为什么单独一层：
 *   · 市场情绪面板已经有一个「情绪指数 = 上涨家数 ÷ (上涨 + 下跌) × 100」，但它是一个孤零零的
 *     数字——用户看到 57 分不知道是谁贡献的、离下一档还差多少。这里把它展开成带正负号的因子
 *     贡献（广度 / 涨跌停动能 / 中位涨跌幅 / 指数动能 / 跨资产风险偏好），总和严格等于
 *     50 + 综合情绪温度，并给出「如果只靠市场广度，翻转上一档/下一档需要上涨占比到多少」。
 *   · 另一部分把「美债 10Y +75bp / 原油 +25% / 美元 +2% …」这类外生冲击，按示例历史经验
 *     弹性推到 6 个常用观察资产上：用于教学性理解传导方向与相对敏感度，不是预测。
 *
 * 诚实口径（硬约束）：
 *   · 权重与弹性系数是示例/经验参数，面板必须携带「非预测、不构成投资建议」声明；
 *   · 数据缺失 → 对应因子不计分 / 输出 null，绝不用 0 冒充真实观测；
 *   · 综合分有界 [0,100]，因子贡献之和可验（= score − 50），不藏黑盒。
 *
 * 导出（window.MacroLab / module.exports）：
 *   BANDS, bandOf, attributeSentiment, buildSentimentInput,
 *   STRESS_FACTORS, STRESS_PRESETS, normalizeShocks, runStress,
 *   SENTIMENT_METHOD, STRESS_METHOD, STRESS_DISCLAIMER
 */
(function (global) {
  'use strict';

  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string' && v.trim() !== '') {
      var n = Number(v);
      return isFinite(n) ? n : null;
    }
    return null;
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function r1(v) { return Math.round(v * 10) / 10; }
  function r2(v) { return Math.round(v * 100) / 100; }
  function pctText(v) {
    if (v === null || v === undefined) return '--';
    return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  }
  function signed(v, digits) {
    if (v === null || v === undefined) return '--';
    var d = digits === undefined ? 1 : digits;
    var x = Number(v);
    return (x > 0 ? '+' : '') + x.toFixed(d);
  }

  /* =============================================================
   * 一、情绪归因（可解释因子分解）
   * ============================================================= */

  var BANDS = [
    { key: 'freeze', label: '冰点' },
    { key: 'cold', label: '偏冷' },
    { key: 'neutral', label: '中性' },
    { key: 'warm', label: '偏暖' },
    { key: 'hot', label: '过热' }
  ];
  var EDGES = [20, 40, 60, 80];   // 档位边界（含下界）

  function bandIndex(score) {
    if (score >= 80) return 4;
    if (score >= 60) return 3;
    if (score >= 40) return 2;
    if (score >= 20) return 1;
    return 0;
  }
  function bandOf(score) {
    var s = num(score);
    if (s === null) return null;
    return BANDS[bandIndex(clamp(s, 0, 100))];
  }

  var SENTIMENT_METHOD = '综合情绪温度 = 50 + 五个因子有符号贡献之和（市场广度 ±25 / 涨跌停动能 ±7 / 中位涨跌幅 ±7 / 指数动能 ±4 / 跨资产风险偏好 ±7）；缺数据的因子计 0 分且标注。';

  function pickBreadth(b) {
    if (!b || typeof b !== 'object') return null;
    var total = num(b.total);
    if (total === null || total <= 0) return null;
    return {
      total: total,
      up: num(b.up), down: num(b.down), flat: num(b.flat),
      limitUp: num(b.limitUp), limitDown: num(b.limitDown),
      score: num(b.score), avgPct: num(b.avgPct), medianPct: num(b.medianPct)
    };
  }

  function qget(quotes, sym) {
    if (!quotes) return null;
    var q = null;
    if (typeof quotes.get === 'function') q = quotes.get(sym);
    else if (Object.prototype.hasOwnProperty.call(quotes, sym)) q = quotes[sym];
    return q && typeof q === 'object' ? q : null;
  }

  /* 从行情池（Map / 对象）抽取跨资产当日变化；缺的留 null。
     美债收益率的 change 是绝对百分点变动（与 macrocalc.js 同口径），×100 = bp。 */
  function buildSentimentInput(breadth, quotes) {
    var pct = function (sym) { var q = qget(quotes, sym); return q ? num(q.changePct) : null; };
    var q10 = qget(quotes, 'EM:171.US10Y');
    var us10Bps = q10 && num(q10.change) !== null ? num(q10.change) * 100 : null;
    return {
      breadth: pickBreadth(breadth),
      indexPct: pct('sh000001'),
      assets: {
        ndxPct: pct('usIXIC'),
        hsiPct: pct('hkHSI'),
        btcPct: pct('BTCUSDT'),
        copperPct: pct('EM:101.HG00Y'),
        dxyPct: pct('EM:100.UDI'),
        usdcnhPct: pct('EM:133.USDCNH'),
        usdjpyPct: pct('EM:119.USDJPY'),
        us10yBps: us10Bps
      }
    };
  }

  /* 输入：{ breadth, indexPct, assets:{...} }（buildSentimentInput 的产物或手写 fixture 均可）。
     输出：score / band / factors（贡献之和 = score − 50）/ divergences / flips / coverage。 */
  function attributeSentiment(input) {
    var inp = (input && typeof input === 'object') ? input : {};
    var b = pickBreadth(inp.breadth);
    var A = (inp.assets && typeof inp.assets === 'object') ? inp.assets : {};
    var idxPct = num(inp.indexPct);
    if (idxPct === null) idxPct = num(A.indexPct);

    /* 广度分：Breadth 的 up/(up+down)*100；兼容只给 up/down 的手写输入 */
    var breadthScore = null;
    if (b) {
      breadthScore = b.score;
      if (breadthScore === null && b.up !== null && b.down !== null && (b.up + b.down) > 0) {
        breadthScore = (b.up / (b.up + b.down)) * 100;
      }
    }

    /* ---- 因子 1：市场广度（±25） ---- */
    var cBreadth = breadthScore === null ? 0 : clamp((breadthScore - 50) * 0.5, -25, 25);
    /* ---- 因子 2：涨跌停动能（±7） ---- */
    var diff = (b && b.limitUp !== null && b.limitDown !== null) ? (b.limitUp - b.limitDown) : null;
    var cLimits = diff === null ? 0 : clamp(diff * 0.35, -7, 7);
    /* ---- 因子 3：中位涨跌幅（±7） ---- */
    var med = b ? b.medianPct : null;
    var cMedian = med === null ? 0 : clamp(med * 1.4, -7, 7);
    /* ---- 因子 4：指数动能（±4） ---- */
    var cIndex = idxPct === null ? 0 : clamp(idxPct * 1.2, -4, 4);
    /* ---- 因子 5：跨资产风险偏好（±7）：可用项取均值 ×2 ---- */
    var terms = [];
    if (num(A.ndxPct) !== null) terms.push({ label: '纳指 ' + pctText(num(A.ndxPct)), value: num(A.ndxPct) });
    if (num(A.hsiPct) !== null) terms.push({ label: '恒生 ' + pctText(num(A.hsiPct)), value: num(A.hsiPct) });
    if (num(A.btcPct) !== null) terms.push({ label: 'BTC ' + pctText(num(A.btcPct)), value: num(A.btcPct) * 0.35 });
    if (num(A.dxyPct) !== null) terms.push({ label: '美元指数 ' + pctText(num(A.dxyPct)), value: -num(A.dxyPct) * 1.2 });
    if (num(A.usdcnhPct) !== null) terms.push({ label: '离岸人民币 ' + pctText(num(A.usdcnhPct)), value: -num(A.usdcnhPct) * 2 });
    if (num(A.usdjpyPct) !== null) terms.push({ label: '美元/日元 ' + pctText(num(A.usdjpyPct)), value: num(A.usdjpyPct) * 0.5 });
    if (num(A.us10yBps) !== null) terms.push({ label: '美债10Y ' + signed(num(A.us10yBps), 0) + 'bp', value: -num(A.us10yBps) / 50 });
    if (num(A.copperPct) !== null) terms.push({ label: '铜 ' + pctText(num(A.copperPct)), value: num(A.copperPct) * 0.25 });
    var crossMean = null;
    if (terms.length) {
      var sumT = 0;
      for (var ti = 0; ti < terms.length; ti++) sumT += terms[ti].value;
      crossMean = sumT / terms.length;
    }
    var cCross = crossMean === null ? 0 : clamp(crossMean * 2, -7, 7);

    var factors = [
      {
        id: 'breadth', label: '市场广度', maxPoints: 25,
        available: breadthScore !== null, raw: breadthScore, valueText: breadthScore === null ? '--' : breadthScore.toFixed(1) + '%',
        contribution: r1(cBreadth),
        note: breadthScore === null ? '缺全市场涨跌家数，不计分'
          : ('上涨占比 ' + breadthScore.toFixed(1) + '%（剔除平盘；上涨 ' + (b.up === null ? '--' : b.up) + ' / 下跌 ' + (b.down === null ? '--' : b.down) + '）')
      },
      {
        id: 'limits', label: '涨跌停动能', maxPoints: 7,
        available: diff !== null, raw: diff, valueText: diff === null ? '--' : signed(diff, 0),
        contribution: r1(cLimits),
        note: diff === null ? '缺涨跌停数据，不计分'
          : ('涨停 ' + b.limitUp + ' / 跌停 ' + b.limitDown + '（净差 ' + signed(diff, 0) + '）')
      },
      {
        id: 'median', label: '中位涨跌幅', maxPoints: 7,
        available: med !== null, raw: med, valueText: pctText(med),
        contribution: r1(cMedian),
        note: med === null ? '缺中位涨跌幅，不计分'
          : ('全市场中位个股当日涨跌幅' + (b.avgPct !== null ? '（均值 ' + pctText(b.avgPct) + '）' : ''))
      },
      {
        id: 'index', label: '指数动能', maxPoints: 4,
        available: idxPct !== null, raw: idxPct, valueText: pctText(idxPct),
        contribution: r1(cIndex),
        note: idxPct === null ? '缺指数行情，不计分' : '上证指数当日涨跌幅'
      },
      {
        id: 'cross', label: '跨资产风险偏好', maxPoints: 7,
        available: crossMean !== null, raw: crossMean, valueText: crossMean === null ? '--' : signed(crossMean, 2),
        contribution: r1(cCross),
        note: crossMean === null ? '缺跨资产行情，不计分' : '风险偏好均值 ' + signed(crossMean, 2) + '：' + terms.map(function (t) { return t.label; }).join(' · '),
        parts: terms.map(function (t) { return t.label; })
      }
    ];

    var sumContr = 0;
    factors.forEach(function (f) {
      sumContr += f.contribution;
      f.direction = f.contribution > 0.05 ? 'up' : (f.contribution < -0.05 ? 'down' : 'flat');
    });
    var availableCount = factors.filter(function (f) { return f.available; }).length;
    /* 全部因子都缺数据：诚实返回 null，绝不用 50 分中性冒充有观测 */
    if (availableCount === 0) {
      return {
        score: null, band: null, factors: factors, divergences: [],
        flips: { up: null, down: null },
        coverage: { available: 0, total: factors.length },
        missing: factors.map(function (f) { return f.label; }),
        method: SENTIMENT_METHOD,
        disclaimer: '以上为客观行情统计与示例权重归因，不构成预测或投资建议。'
      };
    }
    var score = r1(clamp(50 + sumContr, 0, 100));
    var bidx = bandIndex(score);
    var band = BANDS[bidx];

    /* ---- 翻转阈值：向上 / 向下 ---- */
    var up = null, down = null;
    if (bidx < BANDS.length - 1) {
      var thrUp = EDGES[bidx];
      var gapUp = r1(thrUp - score);
      var btextUp = '';
      if (b && breadthScore !== null && b.up !== null && b.down !== null) {
        var req = breadthScore + gapUp * 2;
        if (req <= 100) {
          var decisive = b.up + b.down;
          var needUp = Math.round(req / 100 * decisive);
          var extraUp = Math.max(0, needUp - b.up);
          btextUp = '若仅由市场广度贡献：上涨占比需从 ' + breadthScore.toFixed(1) + '% 升至 ' + req.toFixed(1) + '%（按当前涨跌家数不变估算，约需多 ' + extraUp + ' 家上涨）';
        } else {
          btextUp = '仅靠市场广度不足以完成翻转，需要多个因子共同改善';
        }
      }
      up = {
        targetKey: BANDS[bidx + 1].key, targetLabel: BANDS[bidx + 1].label,
        threshold: thrUp, gap: gapUp,
        text: '进入「' + BANDS[bidx + 1].label + '」：综合分需再升 ' + gapUp.toFixed(1) + ' 分（至 ' + thrUp + ' 及以上）',
        breadthText: btextUp
      };
    }
    if (bidx > 0) {
      var thrDown = EDGES[bidx - 1];
      var gapDown = r1(score - (thrDown - 0.1));
      if (gapDown < 0.1) gapDown = 0.1;
      var btextDown = '';
      if (b && breadthScore !== null && b.up !== null && b.down !== null) {
        var reqD = breadthScore - gapDown * 2;
        if (reqD >= 0) {
          var decisiveD = b.up + b.down;
          var needUpD = Math.ceil(reqD / 100 * decisiveD);
          var cut = Math.max(0, b.up - Math.min(b.up, needUpD));
          btextDown = '若仅由市场广度贡献：上涨占比需从 ' + breadthScore.toFixed(1) + '% 降至 ' + reqD.toFixed(1) + '%（按当前涨跌家数不变估算，约需少 ' + cut + ' 家上涨）';
        } else {
          btextDown = '仅靠市场广度不足以完成翻转，需要多个因子共同走弱';
        }
      }
      down = {
        targetKey: BANDS[bidx - 1].key, targetLabel: BANDS[bidx - 1].label,
        threshold: thrDown, gap: gapDown,
        text: '回到「' + BANDS[bidx - 1].label + '」：综合分需回落 ' + gapDown.toFixed(1) + ' 分（跌破 ' + thrDown + '）',
        breadthText: btextDown
      };
    }

    /* ---- 客观背离（只陈述当日事实，不解释成买卖信号） ---- */
    var divergences = [];
    if (b && breadthScore !== null && idxPct !== null) {
      if (idxPct >= 0.5 && breadthScore < 45) {
        divergences.push({
          id: 'index-breadth',
          text: '指数涨 ' + pctText(idxPct) + '，但上涨家数占比仅 ' + breadthScore.toFixed(1) + '%：权重与个股走势分化'
        });
      } else if (idxPct <= -0.5 && breadthScore > 55) {
        divergences.push({
          id: 'index-breadth',
          text: '指数跌 ' + pctText(idxPct) + '，但上涨家数占比 ' + breadthScore.toFixed(1) + '%：多数个股与指数背离'
        });
      }
    }
    if (b && b.limitUp !== null && b.limitUp >= 15 && med !== null && med < 0) {
      divergences.push({
        id: 'limit-concentration',
        text: '涨停 ' + b.limitUp + ' 家但中位涨跌幅 ' + pctText(med) + '：涨停集中于少数题材，多数个股走弱'
      });
    }
    if (crossMean !== null && b && breadthScore !== null) {
      if (crossMean > 0.35 && breadthScore < 45) {
        divergences.push({
          id: 'external-internal',
          text: '外部风险资产偏强（跨资产均值 ' + signed(crossMean, 2) + '），A 股上涨占比仍仅 ' + breadthScore.toFixed(1) + '%'
        });
      } else if (crossMean < -0.35 && breadthScore > 55) {
        divergences.push({
          id: 'external-internal',
          text: '外部风险资产偏弱（跨资产均值 ' + signed(crossMean, 2) + '），A 股上涨占比仍达 ' + breadthScore.toFixed(1) + '%'
        });
      }
    }

    return {
      score: score,
      band: band,
      factors: factors,
      divergences: divergences,
      flips: { up: up, down: down },
      coverage: { available: availableCount, total: factors.length },
      missing: factors.filter(function (f) { return !f.available; }).map(function (f) { return f.label; }),
      method: SENTIMENT_METHOD,
      disclaimer: '以上为客观行情统计与示例权重归因，不构成预测或投资建议。'
    };
  }

  /* =============================================================
   * 二、宏观压力推演（历史经验弹性 · 示例参数）
   * ============================================================= */

  var STRESS_FACTORS = [
    { id: 'rate', label: '美债10Y收益率', short: '美债10Y', unit: 'bp', min: -100, max: 100, step: 5, hint: '+ = 收益率上行（紧缩）' },
    { id: 'oil', label: 'WTI原油', short: '原油', unit: '%', min: -30, max: 30, step: 1, hint: '+ = 油价上涨' },
    { id: 'dxy', label: '美元指数', short: '美元', unit: '%', min: -5, max: 5, step: 0.25, hint: '+ = 美元走强' },
    { id: 'jpy', label: '美元/日元', short: '日元', unit: '%', min: -5, max: 5, step: 0.25, hint: '− = 日元急升 / 套息收缩' },
    { id: 'cnh', label: '美元/离岸人民币', short: '离岸人民币', unit: '%', min: -3, max: 3, step: 0.25, hint: '+ = 人民币贬值' },
    { id: 'copper', label: 'COMEX铜', short: '铜', unit: '%', min: -15, max: 15, step: 1, hint: '+ = 铜价上涨' }
  ];

  /* 敏感性系数：每 +1 单位冲击对应的估算变动（rate 的单位是 +100bp；其余为 +1%）。
     这是示例/教学口径（常见跨资产传导关系的经验取值），不是实时回归结果。 */
  var STRESS_ASSETS = [
    { id: 'sh000001', label: '上证指数', betas: { rate: -1.8, oil: -0.04, dxy: -0.30, jpy: 0.12, cnh: -0.60, copper: 0.08 } },
    { id: 'hkHSI', label: '恒生指数', betas: { rate: -2.2, oil: -0.05, dxy: -0.45, jpy: 0.15, cnh: -0.50, copper: 0.10 } },
    { id: 'usIXIC', label: '纳斯达克', betas: { rate: -4.5, oil: -0.05, dxy: -0.40, jpy: 0.25, cnh: -0.10, copper: 0.12 } },
    { id: 'EM:101.GC00Y', label: '黄金', betas: { rate: -1.2, oil: 0.04, dxy: -0.70, jpy: 0.05, cnh: 0.10, copper: 0.03 } },
    { id: 'EM:102.CL00Y', label: 'WTI原油', betas: { rate: -1.0, oil: 0.85, dxy: -0.30, jpy: 0.05, cnh: -0.05, copper: 0.25 } },
    { id: 'BTCUSDT', label: '比特币', betas: { rate: -3.2, oil: -0.03, dxy: -0.65, jpy: 0.15, cnh: -0.12, copper: 0.10 } }
  ];

  var STRESS_PRESETS = [
    { id: 'neutral', label: '归零', desc: '全部冲击为 0', shocks: { rate: 0, oil: 0, dxy: 0, jpy: 0, cnh: 0, copper: 0 } },
    { id: 'hike', label: '加息 / 美元走强', desc: '美债10Y +75bp、美元指数 +2%、离岸人民币 +1%、美元/日元 +1.5%',
      shocks: { rate: 75, oil: 0, dxy: 2, jpy: 1.5, cnh: 1, copper: 0 } },
    { id: 'oilshock', label: '油价冲击', desc: 'WTI +25%、铜 +5%、美债10Y +25bp、美元 +0.5%',
      shocks: { rate: 25, oil: 25, dxy: 0.5, jpy: 0, cnh: 0.5, copper: 5 } },
    { id: 'riskoff', label: '避险 / 套息收缩', desc: '美债10Y −50bp、原油 −15%、美元/日元 −4%（日元急升）、美元 +1.5%、铜 −8%',
      shocks: { rate: -50, oil: -15, dxy: 1.5, jpy: -4, cnh: 1.5, copper: -8 } },
    { id: 'cnweak', label: '人民币贬值压力', desc: '离岸人民币 +2.5%、美元 +1.5%、美元/日元 +1%、铜 −3%、美债10Y +25bp',
      shocks: { rate: 25, oil: 0, dxy: 1.5, jpy: 1, cnh: 2.5, copper: -3 } }
  ];

  var STRESS_METHOD = '估算变动 ≈ Σ（因子冲击 × 示例历史经验弹性系数）；系数为常见跨资产传导关系的教学取值（例如美债10Y每+100bp对纳斯达克约 −4.5%），非实时回归、非预测。';
  var STRESS_DISCLAIMER = '本推演仅用于理解外生冲击的传导方向与相对敏感度，不构成预测、收益承诺或投资建议。';

  function normalizeShocks(input) {
    var src = (input && typeof input === 'object') ? input : {};
    var out = {};
    STRESS_FACTORS.forEach(function (f) {
      var v = num(src[f.id]);
      out[f.id] = v === null ? 0 : r2(clamp(v, f.min, f.max));
    });
    return out;
  }

  /* 输入：{ rate, oil, dxy, jpy, cnh, copper }（缺省按 0，超出范围按因子边界截断）。
     输出：shocks（归一化后）/ assets（每项含 estPct、contributions、topDriver）/ drivers / intensity / level。 */
  function runStress(input) {
    var sh = normalizeShocks(input);
    var rows = STRESS_ASSETS.map(function (a) {
      var contribs = STRESS_FACTORS.map(function (f) {
        var unit = f.id === 'rate' ? sh[f.id] / 100 : sh[f.id];
        return { factor: f.id, label: f.short, shockValue: sh[f.id], estPct: r2(a.betas[f.id] * unit) };
      });
      var total = 0;
      contribs.forEach(function (c) { total += c.estPct; });
      total = r2(total);
      var sorted = contribs.slice().sort(function (x, y) { return Math.abs(y.estPct) - Math.abs(x.estPct); });
      var top = (sorted[0] && Math.abs(sorted[0].estPct) >= 0.005) ? sorted[0] : null;
      return {
        id: a.id, label: a.label, estPct: total,
        direction: total > 0.05 ? 'up' : (total < -0.05 ? 'down' : 'flat'),
        contributions: contribs,
        topDriver: top ? top.label : '—',
        topDriverPct: top ? top.estPct : 0
      };
    });

    var sumAbs = 0, maxAbs = 0;
    rows.forEach(function (r) {
      var v = Math.abs(r.estPct);
      sumAbs += v;
      if (v > maxAbs) maxAbs = v;
    });
    var avgAbs = r2(rows.length ? sumAbs / rows.length : 0);
    maxAbs = r2(maxAbs);
    var level = avgAbs < 0.5 ? { key: 'low', label: '低' }
      : (avgAbs < 1.5 ? { key: 'mid', label: '中' } : { key: 'high', label: '高' });
    var intensity = Math.round(clamp(avgAbs / 4, 0, 1) * 100);

    var drivers = STRESS_FACTORS.map(function (f) {
      var sum = 0;
      rows.forEach(function (r) {
        var c = r.contributions.find(function (x) { return x.factor === f.id; });
        if (c) sum += Math.abs(c.estPct);
      });
      return { id: f.id, label: f.short, totalAbs: r2(sum) };
    }).filter(function (d) { return d.totalAbs > 0.005; })
      .sort(function (x, y) { return y.totalAbs - x.totalAbs; })
      .slice(0, 3);

    return {
      shocks: sh,
      assets: rows,
      drivers: drivers,
      intensity: intensity,
      avgAbs: avgAbs,
      maxAbs: maxAbs,
      level: level,
      method: STRESS_METHOD,
      disclaimer: STRESS_DISCLAIMER
    };
  }

  var api = {
    BANDS: BANDS,
    bandOf: bandOf,
    SENTIMENT_METHOD: SENTIMENT_METHOD,
    attributeSentiment: attributeSentiment,
    buildSentimentInput: buildSentimentInput,
    STRESS_FACTORS: STRESS_FACTORS,
    STRESS_ASSETS: STRESS_ASSETS,
    STRESS_PRESETS: STRESS_PRESETS,
    STRESS_METHOD: STRESS_METHOD,
    STRESS_DISCLAIMER: STRESS_DISCLAIMER,
    normalizeShocks: normalizeShocks,
    runStress: runStress
  };

  if (typeof window !== 'undefined') window.MacroLab = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
