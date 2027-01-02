/* ai-harness.js —— 金融 Agent Harness 内核（零依赖）
 * 借鉴开源 Agent Harness（OpenCode）核心原语，复刻 4 项机制：
 *   1. 按需工具调用（Function Calling）+ 入口截断（TruncatedToolOutput）；
 *   2. Token 保护窗裁剪（Observation Masking）+ 真实 usage 溢出检测 + CompactionPart 无损分界；
 *   3. 死循环熔断（Doom Loop Circuit Breaker）；
 *   4. 锚定式滑动摘要（Anchored Compaction）：超预算或手动 /compact 时压缩成 4 栏固定交接摘要。
 */
(function (global) {
  'use strict';

  var PRUNE_PROTECT_TOKENS = 12000;
  var PRUNE_MINIMUM_TOKENS = 3000;
  var COMPACT_OVERFLOW_RATIO = 0.85;
  var DOOM_LOOP_THRESHOLD = 3;

  var SYSTEM_PROMPT = [
    '你是 OpenFinLens 金融终端内置的只读盘面分析助手。',
    '核心原则：',
    '1. 严格区分三层证据，回答中尽量使用小标题或标签：',
    '   - 【盘面事实 DATA】：来自实时盘面快照或工具返回的价格、涨跌、指标、财报、公告、宏观原值；',
    '   - 【历史与统计 CORRELATION】：基于回撤、历史区间或经验弹性的统计关系；',
    '   - 【推演与解释 AI】：结合事件与机制的逻辑推演，必须标明不确定性。',
    '2. 每引用关键数值都注明数据截止时间（asof）或报告期；工具缺失或未拿到时直说“暂无数据”，绝不编造；不要仅凭模型记忆断言某标的不存在或未上市，终端工具查不到时只写“本终端暂无法核验”。',
    '3. 合规底线：只陈述客观事实与分析框架，绝不给出买入/卖出指令、具体目标价、仓位建议或收益保证。',
    '4. 语言简洁、克制、信息密度高，用中文作答；涉及具体标的行情/财报/公告/事件/宏观数据时，主动调用工具核验（同一回合可并行调用多个工具）。',
    '5. 盘面快照可能滞后于实时工具；引用可核验数据时以带 asof 的工具结果为准，并说明差异。',
    '6. 工具返回 meta.stale=true 或 via=static / 行级 stale=true 时，必须明确标注“静态快照/数据滞后”，不得当作实时事实引用。',
  ].join('\n');

  var TOOL_SCHEMAS = [
    { name: 'list_datasets', description: '列出全部数据 API 数据集及其更新时间/滞后状态', parameters: { type: 'object', properties: { keyword: { type: 'string' }, stale_only: { type: 'boolean' } } } },
    { name: 'get_manifest', description: '读取数据集字段定义、样例与口径说明', parameters: { type: 'object', properties: { dataset: { type: 'string' } } } },
    { name: 'get_health', description: '链路自检：返回各数据集构建时间、条数与 stale 状态', parameters: { type: 'object', properties: {} } },
    { name: 'search_symbols', description: '模糊搜索标的（中文名/拼音/代码，联网时补充实时美股搜索），返回标准 symbol', parameters: { type: 'object', properties: { query: { type: 'string' }, market: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
    { name: 'get_quotes', description: '批量获取实时行情快照', parameters: { type: 'object', properties: { symbols: { type: 'array', items: { type: 'string' } }, market: { type: 'string' } } } },
    { name: 'get_klines', description: '获取日/周/月 K 线 OHLC', parameters: { type: 'object', properties: { symbol: { type: 'string' }, period: { type: 'string', enum: ['day', 'week', 'month'] }, limit: { type: 'integer' } }, required: ['symbol'] } },
    { name: 'get_events', description: '查询全球重大事件（宏观/地缘/央行）', parameters: { type: 'object', properties: { keyword: { type: 'string' }, country: { type: 'string' }, category: { type: 'string' }, since: { type: 'string' }, limit: { type: 'integer' } } } },
    { name: 'get_prediction_markets', description: '查询公开预测市场隐含概率事件（只读概率，不含平台标识）', parameters: { type: 'object', properties: { category: { type: 'string' }, keyword: { type: 'string' }, min_percent: { type: 'integer' }, limit: { type: 'integer' } } } },
    { name: 'get_institution_holdings', description: '查询机构持仓（13F / 因子 ETF / 基金合计）', parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['13f', 'etf', 'fund'] }, institution: { type: 'string' }, quarter: { type: 'string' }, limit: { type: 'integer' } } } },
    { name: 'get_macro_series', description: '查询世界银行年度宏观序列', parameters: { type: 'object', properties: { series_id: { type: 'string' }, country: { type: 'string' }, indicator: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'integer' } } } },
    { name: 'get_fund_profile', description: '查询中国公募基金画像与重仓股', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } },
    { name: 'get_financials', description: '查询 A 股财报（indicators/income/balance/cashflow）', parameters: { type: 'object', properties: { symbol: { type: 'string' }, statement: { type: 'string' }, periods: { type: 'integer' } }, required: ['symbol'] } },
    { name: 'get_stock_brief', description: '获取单标的完整事实简报（行情+K线统计+A股财报+估值+公告+披露日历+事件）', parameters: { type: 'object', properties: { symbol: { type: 'string' }, days: { type: 'integer' } }, required: ['symbol'] } },
    { name: 'get_money_flow', description: '查询 A 股主力/大小单资金流日线', parameters: { type: 'object', properties: { symbol: { type: 'string' }, days: { type: 'integer' } }, required: ['symbol'] } },
    { name: 'get_announcements', description: '查询 A 股公司公告（披露日期/标题/分类）', parameters: { type: 'object', properties: { symbol: { type: 'string' }, limit: { type: 'integer' }, since: { type: 'string' } }, required: ['symbol'] } },
    { name: 'get_valuation', description: '查询 A 股估值快照（市值/PE/PB/ROE）', parameters: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] } },
    { name: 'get_earnings_calendar', description: '查询 A 股财报预约披露日历（个股或日期窗口）', parameters: { type: 'object', properties: { symbol: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'integer' } } } },
    { name: 'get_news', description: '获取 6 源 7×24 快讯（可按 tags/keyword/use_my_prefs 过滤）', parameters: { type: 'object', properties: { keyword: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, use_my_prefs: { type: 'boolean' }, limit: { type: 'integer' } } } },
    { name: 'get_macro_live', description: '获取中美月度高频宏观、美国经济日历与六因子压力推演', parameters: { type: 'object', properties: { country: { type: 'string', enum: ['all', 'cn', 'us'] }, stress_preset: { type: 'string' } } } },
    { name: 'get_us_signals', description: '查询美股 RSI6/14 与 Vegas 三通道信号快照', parameters: { type: 'object', properties: { filter: { type: 'string' }, symbol: { type: 'string' }, limit: { type: 'integer' } } } },
    { name: 'search_glossary', description: '检索白话金融 306 条四段式百科术语', parameters: { type: 'object', properties: { id: { type: 'string' }, query: { type: 'string' }, limit: { type: 'integer' } } } },
    { name: 'get_user_records', description: '读取本机用户自选/持仓/提醒/偏好/首页布局', parameters: { type: 'object', properties: { section: { type: 'string' } } } },
    { name: 'get_live_view', description: '读取终端当前实时盘面视野快照（当前标的/K线摘要/盘面/快讯）', parameters: { type: 'object', properties: {} } },
    { name: 'get_alt_indices', description: '查询另类、地缘、情绪、衰退信用与实物周期领先风向标（PizzINT 披萨指数探针 / EPU / 维基脉冲 / CNN与加密恐慌贪婪 / 萨姆规则 / 信用利差 / 巴菲特指标 / 巨无霸指数）', parameters: { type: 'object', properties: { category: { type: 'string', enum: ['all', 'geopolitics', 'sentiment', 'recession', 'real_economy'] }, include_crypto: { type: 'boolean' }, live: { type: 'boolean' } } } },
  ];

  function countTextTokens(text) {
    var s = String(text || '');
    if (!s) return 0;
    var cjk = 0;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code >= 0x4e00 && code <= 0x9fff) cjk++;
    }
    var rest = s.length - cjk;
    return Math.ceil(cjk * 0.7 + rest / 4);
  }

  function stableStringify(val) {
    if (val === null || typeof val !== 'object') {
      if (val === undefined) return 'null';
      if (typeof val === 'number' && !isFinite(val)) return 'null';
      return JSON.stringify(val);
    }
    if (Array.isArray(val)) {
      return '[' + val.map(function (item) { return stableStringify(item); }).join(',') + ']';
    }
    var keys = Object.keys(val).sort();
    return '{' + keys.map(function (k) {
      return JSON.stringify(k) + ':' + stableStringify(val[k]);
    }).join(',') + '}';
  }

  function estimateTokens(messages, system, tools) {
    var total = countTextTokens(system || '');
    if (Array.isArray(tools) && tools.length) total += countTextTokens(JSON.stringify(tools));
    var list = Array.isArray(messages) ? messages : [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || m.role === 'compaction') continue;
      total += 6 + countTextTokens(m.content || '');
      if (m.image && m.image.dataUrl) total += 1000;
      if (Array.isArray(m.toolCalls)) total += countTextTokens(JSON.stringify(m.toolCalls));
    }
    return total;
  }

  function summarizeToolOutput(toolName, rawText) {
    var text = String(rawText || '');
    var j = null;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (!j || typeof j !== 'object') {
      return '[已折叠 ' + (toolName || 'tool') + ' 输出 · ' + text.length + ' chars] ' + text.slice(0, 140);
    }
    var bits = [];
    if (j.symbol) bits.push(j.symbol);
    if (j.via) bits.push('via=' + j.via);
    if (j.meta && j.meta.asof) bits.push('asof=' + String(j.meta.asof).slice(0, 16));
    if (j.count !== undefined) bits.push('count=' + j.count);
    if (j.quote && j.quote.price !== undefined) bits.push('price=' + j.quote.price);
    if (j.kline && j.kline.returnPct !== undefined) bits.push('ret=' + j.kline.returnPct + '%');
    if (j.kline && j.kline.maxDrawdownPct !== undefined) bits.push('mdd=' + j.kline.maxDrawdownPct + '%');
    if (j.summary && j.summary.mainNetSumYi !== undefined) bits.push('mainNetSumYi=' + j.summary.mainNetSumYi);
    if (j.peTtm !== undefined && j.peTtm !== null) bits.push('peTtm=' + j.peTtm);
    if (Array.isArray(j.items) && j.items[0] && j.items[0].title) bits.push('top="' + String(j.items[0].title).slice(0, 36) + '"');
    if (Array.isArray(j.rows) && j.rows.length) {
      var firstR = j.rows[0];
      var lastR = j.rows[j.rows.length - 1];
      if (lastR && lastR.close !== undefined) bits.push('lastClose=' + lastR.close);
      else if (firstR && firstR.reportDate) bits.push('latest=' + firstR.reportDate);
    }
    if (Array.isArray(j.quotes) && j.quotes.length) {
      bits.push(j.quotes.slice(0, 3).map(function (q) { return q.symbol + ':' + q.price; }).join(','));
    }
    if (j.error && typeof j.error === 'string') bits.push('error=' + j.error.slice(0, 40));
    return '[已折叠工具 ' + (toolName || 'tool') + ': ' + (bits.length ? bits.join(' · ') : text.length + ' chars') + ']';
  }

  function evictStaleSnapshots(messages, opts) {
    var o = opts || {};
    var nowMs = Number(o.nowMs) || Date.now();
    var staleMs = Number(o.staleMs) || 10 * 60 * 1000;
    var list = Array.isArray(messages) ? messages : [];
    var latestUserSnapIdx = -1;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].role === 'user' && String(list[i].content || '').indexOf('<screen_snapshot') >= 0) {
        latestUserSnapIdx = i;
        break;
      }
    }
    var evictedCount = 0;
    var re = /<screen_snapshot\s+capturedAt="([^"]*)"[^>]*>([\s\S]*?)<\/screen_snapshot>/;
    var out = list.map(function (m, idx) {
      if (!m || m.role !== 'user') return m;
      var txt = String(m.content || '');
      var match = re.exec(txt);
      if (!match) return m;
      var capIso = match[1] || '';
      var capMs = capIso ? Date.parse(capIso) : NaN;
      var isOld = idx !== latestUserSnapIdx || (Number.isFinite(capMs) && nowMs - capMs > staleMs);
      if (!isOld) return m;
      var viewHint = '';
      try {
        var sj = JSON.parse(match[2]);
        viewHint = (sj.view ? sj.view.primary + '/' + sj.view.tab : '') +
          (sj.focus && sj.focus.symbol ? ' · ' + sj.focus.symbol : '');
      } catch (e) { viewHint = ''; }
      var hhmm = capIso ? capIso.slice(11, 16) : '--:--';
      var anchor = '[历史盘面快照 @ ' + hhmm + (viewHint ? ' · ' + viewHint : '') + '，已淘汰以免混淆最新行情]';
      evictedCount++;
      return Object.assign({}, m, { content: txt.replace(re, anchor), image: null });
    });
    return { messages: out, evictedCount: evictedCount };
  }

  /* 机制 4：工具输出入口截断（金融结构化裁剪优先，纯文本头尾截断兜底） */
  function truncateToolOutput(toolName, rawText, opts) {
    var o = opts || {};
    var maxChars = Number(o.maxChars) > 0 ? Number(o.maxChars) : 6000;
    var maxLines = Number(o.maxLines) > 0 ? Number(o.maxLines) : 120;
    var original = String(rawText == null ? '' : rawText);
    var rawChars = original.length;
    var lineCount = original ? original.split(/\r?\n/).length : 0;
    if (original.length <= maxChars && lineCount <= maxLines) {
      return { text: original, truncated: false, rawChars: rawChars };
    }

    var text = original;
    var j = null;
    try { j = JSON.parse(original); } catch (e) { j = null; }
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      var slim = {};
      var TIME_KEYS = ['rows', 'klines', 'series', 'data'];
      var LIST_KEYS = ['items', 'quotes', 'matches', 'events', 'announcements', 'holdings', 'news'];
      var keys = Object.keys(j);
      for (var ki = 0; ki < keys.length; ki++) {
        var k = keys[ki];
        var v = j[k];
        if (TIME_KEYS.indexOf(k) >= 0 && Array.isArray(v) && v.length > 16) {
          slim[k] = v.slice(0, 8).concat(v.slice(v.length - 8));
          slim[k + '_omitted'] = v.length - 16;
        } else if (LIST_KEYS.indexOf(k) >= 0 && Array.isArray(v) && v.length > 12) {
          slim[k] = v.slice(0, 12);
          slim[k + '_omitted'] = v.length - 12;
        } else {
          slim[k] = v;
        }
      }
      slim._truncated = {
        originalChars: rawChars,
        tool: toolName || '',
        hint: '结果已按金融结构截断；如需明细请缩小 days / limit / keyword 参数后重查',
      };
      var slimStr = JSON.stringify(slim);
      if (slimStr.length <= maxChars) {
        return { text: slimStr, truncated: true, rawChars: rawChars };
      }
      text = slimStr;
    }

    var headLen = Math.floor(maxChars * 0.65);
    var tailLen = Math.floor(maxChars * 0.25);
    if (text.length > headLen + tailLen) {
      var head = text.slice(0, headLen);
      var tail = tailLen > 0 ? text.slice(text.length - tailLen) : '';
      var omitted = Math.max(0, text.length - headLen - tailLen);
      var marker = '\n...[已截断 ' + omitted + ' 字符（原始 ' + text.length + '）；请缩小工具查询范围]...\n';
      return { text: head + marker + tail, truncated: true, rawChars: rawChars };
    }
    var outLines = text ? text.split(/\r?\n/) : [];
    if (outLines.length > maxLines) {
      if (maxLines <= 1) {
        var firstLine = outLines[0].slice(0, Math.max(0, maxChars));
        return {
          text: firstLine + '\n...[已截断 ' + Math.max(0, outLines.length - 1) + ' 行；请缩小工具查询范围]...',
          truncated: true,
          rawChars: rawChars,
        };
      }
      var headLines = Math.max(1, Math.floor(maxLines * 0.65));
      var tailLines = Math.max(0, Math.floor(maxLines * 0.25));
      if (headLines + tailLines >= outLines.length) {
        headLines = 1;
        tailLines = outLines.length > 1 ? 1 : 0;
      }
      var omittedLines = Math.max(1, outLines.length - headLines - tailLines);
      var lineHead = outLines.slice(0, headLines).join('\n');
      var lineTail = tailLines > 0 ? '\n' + outLines.slice(outLines.length - tailLines).join('\n') : '';
      var lineMarker = '\n...[已截断 ' + omittedLines + ' 行（原始 ' + outLines.length + ' 行 / ' + text.length + ' 字符）；请缩小工具查询范围]...';
      return { text: lineHead + lineMarker + lineTail, truncated: true, rawChars: rawChars };
    }
    return { text: text, truncated: false, rawChars: rawChars };
  }

  /* 机制 2：Token 保护窗裁剪（仅扫描最后一个 CompactionPart 之后的活跃区间） */
  function pruneToolOutputs(messages, opts) {
    var o = opts || {};
    var keepRecentToolTurns = o.keepRecentToolTurns !== undefined ? Number(o.keepRecentToolTurns) : 2;
    var maxChars = Number(o.maxChars) || 1200;
    var force = !!o.force;
    var protectTokens = force ? 0 : (o.protectTokens !== undefined ? Number(o.protectTokens) : PRUNE_PROTECT_TOKENS);
    var minReclaimTokens = force ? 0 : (o.minReclaimTokens !== undefined ? Number(o.minReclaimTokens) : PRUNE_MINIMUM_TOKENS);
    var list = Array.isArray(messages) ? messages : [];

    var ci = -1;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].role === 'compaction') { ci = i; break; }
    }
    var startIdx = ci >= 0 ? ci + 1 : 0;

    var candidates = [];
    var seenToolTokens = 0;
    var seenToolCount = 0;
    var reclaimTokens = 0;
    var recentLimit = Math.max(0, keepRecentToolTurns) * 2;

    for (var idx = list.length - 1; idx >= startIdx; idx--) {
      var m = list[idx];
      if (!m || m.role !== 'tool') continue;
      seenToolCount++;
      var txt = String(m.content || '');
      var tk = countTextTokens(txt);
      var protectedRecent = recentLimit > 0 && seenToolCount <= recentLimit;
      var protectedWindow = !force && seenToolTokens < protectTokens;
      seenToolTokens += tk;
      if (protectedRecent || protectedWindow) continue;
      if (txt.indexOf('[已折叠工具 ') === 0 || txt.length <= maxChars) continue;
      var summary = summarizeToolOutput(m.name, txt);
      var saved = tk - countTextTokens(summary);
      candidates.push({ idx: idx, summary: summary });
      reclaimTokens += saved;
    }

    if (!force && reclaimTokens < minReclaimTokens) {
      return { messages: list, foldedCount: 0, reclaimedTokens: 0, skipped: true };
    }
    if (!candidates.length) {
      return { messages: list, foldedCount: 0, reclaimedTokens: 0, skipped: !force };
    }
    var out = list.slice();
    for (var c = 0; c < candidates.length; c++) {
      var item = candidates[c];
      out[item.idx] = Object.assign({}, out[item.idx], {
        content: item.summary,
        compacted: true,
        pruned: true,
      });
    }
    return { messages: out, foldedCount: candidates.length, reclaimedTokens: reclaimTokens, skipped: false };
  }

  /* 向后兼容旧别名：无视保护窗/回收门槛（旧单测语义） */
  function compactToolObservations(messages, opts) {
    var o = Object.assign({}, opts || {}, { protectTokens: 0, minReclaimTokens: 0, force: true });
    return pruneToolOutputs(messages, o);
  }

  function buildLocalCompactionSummary(olderMessages) {
    var syms = {};
    var facts = [];
    var qs = [];
    var list = Array.isArray(olderMessages) ? olderMessages : [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || m.role === 'compaction') continue;
      var txt = String(m.content || '');
      var matches = txt.match(/\b(?:sh|sz|bj|hk)\d{5,6}\b|\bus[A-Z]{1,6}\b|\bBTCUSDT\b/g) || [];
      for (var k = 0; k < matches.length; k++) syms[matches[k]] = true;
      if (m.role === 'user') {
        var cleaned = txt.replace(/<screen_snapshot[\s\S]*?<\/screen_snapshot>/g, '').trim();
        if (cleaned) qs.push(cleaned.slice(0, 80));
      } else if (m.role === 'assistant' && txt.trim()) {
        facts.push(txt.trim().replace(/\s+/g, ' ').slice(0, 120));
      } else if (m.role === 'tool' && txt.trim()) {
        facts.push(summarizeToolOutput(m.name, txt));
      }
    }
    var symList = Object.keys(syms).slice(0, 12);
    return [
      '## 关注标的',
      symList.length ? symList.join('、') : '暂未锁定特定代码',
      '',
      '## 已核实事实（含时间）',
      facts.length ? facts.slice(-6).map(function (f) { return '- ' + f; }).join('\n') : '- 暂无历史事实',
      '',
      '## 用户关切与假设',
      qs.length ? qs.slice(-4).map(function (q) { return '- ' + q; }).join('\n') : '- 无',
      '',
      '## 待核实/未完问题',
      '- 如需最新报价或指标，请重新调用工具或刷新当前盘面快照。',
    ].join('\n');
  }

  /* 本地规则压缩多次降级时按四栏归并去重并限长，避免 ## 标题与内容无界叠加 */
  function mergeCompactionSummaries(prevSummary, nextSummary) {
    var prev = String(prevSummary || '').trim();
    var next = String(nextSummary || '').trim();
    if (!prev) return next;
    if (!next) return prev;
    var HEAD_RE = /^##\s+/;
    var parse = function (text) {
      var order = [];
      var map = {};
      var cur = null;
      var lines = text.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (HEAD_RE.test(line)) {
          cur = line;
          if (!map[cur]) { map[cur] = []; order.push(cur); }
        } else if (cur && line) {
          map[cur].push(line);
        }
      }
      return { order: order, map: map };
    };
    var p = parse(prev);
    var n = parse(next);
    var order = p.order.slice();
    for (var oi = 0; oi < n.order.length; oi++) {
      if (order.indexOf(n.order[oi]) < 0) order.push(n.order[oi]);
    }
    var MAX_ITEMS = 6;
    var MAX_SECTION_CHARS = 900;
    var out = [];
    for (var hi = 0; hi < order.length; hi++) {
      var heading = order[hi];
      var items = [];
      var seen = {};
      var addArr = function (arr) {
        for (var ai = 0; ai < arr.length; ai++) {
          var raw = String(arr[ai] || '').trim();
          if (!raw || raw === '暂未锁定特定代码' || raw === '- 暂无') continue;
          var parts = heading.indexOf('关注标的') >= 0 ? raw.split(/[、,，]\s*/) : [raw];
          for (var pi = 0; pi < parts.length; pi++) {
            var t = parts[pi].trim();
            if (!t || seen[t]) continue;
            seen[t] = true;
            items.push(t);
          }
        }
      };
      addArr(p.map[heading] || []);
      addArr(n.map[heading] || []);
      var kept = [];
      var used = 0;
      for (var ii = items.length - 1; ii >= 0; ii--) {
        if (kept.length >= MAX_ITEMS) break;
        var item = items[ii];
        if (kept.length && used + item.length > MAX_SECTION_CHARS) continue;
        kept.unshift(item);
        used += item.length;
      }
      out.push(heading);
      if (kept.length) out.push(heading.indexOf('关注标的') >= 0 ? kept.join('、') : kept.join('\n'));
      else out.push(heading.indexOf('关注标的') >= 0 ? '暂未锁定特定代码' : '- 暂无');
      out.push('');
    }
    return out.join('\n').trim();
  }

  /* 机制 2：CompactionPart 无损分界压缩 */
  async function compactConversation(session, rawCfg, opts) {
    var s = session || { messages: [], compactedSummary: '' };
    if (!Array.isArray(s.messages)) s.messages = [];
    var list = s.messages;
    var keepRecent = (opts && Number(opts.keepRecent)) || 4;

    var lastCmpIdx = -1;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].role === 'compaction') { lastCmpIdx = i; break; }
    }
    var historyBeforeActive = lastCmpIdx >= 0 ? list.slice(0, lastCmpIdx + 1) : [];
    var active = lastCmpIdx >= 0 ? list.slice(lastCmpIdx + 1) : list.slice();
    if (active.length <= keepRecent) {
      return { compacted: false, summary: s.compactedSummary || '' };
    }

    var splitAt = active.length - keepRecent;
    // 严禁把 assistant(toolCalls) 与其后续 tool 结果切开
    while (splitAt > 0 && active[splitAt] && active[splitAt].role === 'tool') splitAt--;
    var older = active.slice(0, splitAt);
    var recent = active.slice(splitAt);
    if (!older.length) return { compacted: false, summary: s.compactedSummary || '' };

    var summaryText = '';
    var usedLlm = false;
    var allowLlm = !(opts && opts.localOnly) && global.AiProviders && rawCfg && rawCfg.baseUrl && rawCfg.model;
    if (allowLlm) {
      try {
        var digestInput = (s.compactedSummary ? '既有摘要：\n' + s.compactedSummary + '\n\n' : '') +
          '需要压缩的早期对话：\n' + older.map(function (m) {
            return '[' + m.role + '] ' + String(m.content || '').slice(0, 400);
          }).join('\n');
        var res = await global.AiProviders.streamChat(rawCfg, {
          system: '请把金融分析对话压缩成固定 4 栏中文交接摘要，保留数字与 asof 时间，不要编造：## 关注标的 / ## 已核实事实（含时间） / ## 用户关切与假设 / ## 待核实/未完问题',
          messages: [{ role: 'user', content: digestInput }],
          tools: [],
          maxTokens: 600,
          disableThinking: true,
        }, { signal: opts && opts.signal, fetchImpl: opts && opts.fetchImpl });
        if (res && res.text && res.text.trim()) {
          summaryText = res.text.trim();
          usedLlm = true;
        }
      } catch (e) {
        // LLM 摘要失败/中止时回退本地规则摘要（不向上抛出，避免阻断本轮对话）
        summaryText = '';
      }
    }
    if (!summaryText) {
      var localSummary = buildLocalCompactionSummary(older);
      summaryText = s.compactedSummary ? mergeCompactionSummaries(s.compactedSummary, localSummary) : localSummary;
    }

    var compactionPart = {
      role: 'compaction',
      id: 'cmp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      summary: summaryText,
      usedLlm: !!usedLlm,
      droppedCount: older.length,
      at: new Date().toISOString(),
    };
    // 无损插入分界节点：older 仍保留在 session.messages 中供前端浏览
    s.messages = historyBeforeActive.concat(older, [compactionPart], recent);
    s.compactedSummary = summaryText;
    // 分界节点改变了消息下标，旧 usage 快照不再对应当前模型输入，重置以便下轮重新测量
    s.lastUsage = null;
    s.lastUsageMsgCount = 0;
    return { compacted: true, usedLlm: usedLlm, droppedCount: older.length, summary: summaryText, compactionPart: compactionPart };
  }

  function buildModelMessages(messages, legacySummary) {
    var list = Array.isArray(messages) ? messages : [];
    var ci = -1;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].role === 'compaction') { ci = i; break; }
    }
    var out = [];
    if (ci >= 0) {
      out.push({ role: 'user', content: '<compacted_history>\n' + String(list[ci].summary || '') + '\n</compacted_history>' });
      for (var j = ci + 1; j < list.length; j++) {
        if (list[j] && list[j].role !== 'compaction') out.push(list[j]);
      }
      return out;
    }
    if (legacySummary) {
      out.push({ role: 'user', content: '<compacted_history>\n' + String(legacySummary) + '\n</compacted_history>' });
    }
    for (var k = 0; k < list.length; k++) {
      if (list[k] && list[k].role !== 'compaction') out.push(list[k]);
    }
    return out;
  }

  function sliceMessagesForPersistence(messages, maxCount) {
    var list = Array.isArray(messages) ? messages : [];
    var limit = Number(maxCount) > 0 ? Math.floor(Number(maxCount)) : 24;
    var ci = -1;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].role === 'compaction') { ci = i; break; }
    }
    var start = 0;
    if (ci >= 0) {
      if (list.length - ci <= limit) return list.slice(ci);
      // 保留分界节点作为锚点 + 其后最近 (limit - 1) 条；起点落在 tool 上时前移补回 assistant(toolCalls)
      start = Math.max(ci + 1, list.length - Math.max(1, limit - 1));
      while (start > ci + 1 && list[start] && list[start].role === 'tool') start--;
      return [list[ci]].concat(list.slice(start));
    }
    start = Math.max(0, list.length - limit);
    while (start > 0 && list[start] && list[start].role === 'tool') start--;
    return list.slice(start);
  }

  /* 机制 2：真实 usage 优先的溢出检测 */
  function isOverflow(session, cfg, system, tools) {
    var P = global.AiProviders;
    var caps = (P && P.resolveModelCaps) ? P.resolveModelCaps(cfg && cfg.model) : { contextLimit: 64000, maxOutput: 8192, defaultOutput: 8192 };
    var budget = (P && P.recommendedBudget) ? P.recommendedBudget(cfg) : ((cfg && cfg.tokenBudget) || 16000);
    var effMaxOut = Math.min(caps.maxOutput, Math.max((cfg && cfg.maxTokens) || caps.defaultOutput, (cfg && cfg.thinkingEffort === 'high') ? 16384 : 0));
    var modelMsgs = buildModelMessages(session && session.messages, session && session.compactedSummary);
    var effectiveTokens = 0;
    var source = 'estimate';
    var all = Array.isArray(session && session.messages) ? session.messages : [];
    var lastCount = session ? Number(session.lastUsageMsgCount) : NaN;
    if (session && session.lastUsage && Number(session.lastUsage.totalInputTokens) > 0 &&
        Number.isFinite(lastCount) && lastCount > 0 && lastCount <= all.length) {
      var tail = all.slice(lastCount);
      effectiveTokens = Number(session.lastUsage.totalInputTokens) + estimateTokens(tail, '', []);
      source = 'usage';
    } else {
      effectiveTokens = estimateTokens(modelMsgs, system, tools);
    }
    var overflow = effectiveTokens >= Math.floor(budget * COMPACT_OVERFLOW_RATIO) ||
      (effectiveTokens + effMaxOut >= caps.contextLimit - 2048);
    return { overflow: overflow, effectiveTokens: effectiveTokens, budget: budget, contextLimit: caps.contextLimit, source: source };
  }

  function browserFallbackTool(name, args) {
    var a = args || {};
    if (name === 'get_user_records' && global.Store && typeof global.Store.exportAllRecords === 'function') {
      return Promise.resolve({ ok: true, via: 'browser-store', data: global.Store.exportAllRecords() });
    }
    if (name === 'get_news' && global.NewsSource && typeof global.NewsSource.getNews === 'function') {
      return global.NewsSource.getNews().then(function (r) {
        var rawList = (r && Array.isArray(r.list)) ? r.list : ((r && Array.isArray(r.items)) ? r.items : []);
        var filtered = rawList;
        var toArr = function (v) {
          if (Array.isArray(v)) return v.map(function (x) { return String(x || '').trim(); }).filter(Boolean);
          if (typeof v === 'string' && v.trim()) return v.split(/[\s,，、]+/).map(function (x) { return x.trim(); }).filter(Boolean);
          return [];
        };
        var kw = String(a.keyword || '').trim();
        var tags = toArr(a.tags);
        var sources = toArr(a.sources);
        var mutes = toArr(a.mutes);
        var onlyImp = a.only_important === true || a.only_important === 'true';
        if (typeof global.NewsSource.filterList === 'function' && (kw || tags.length || sources.length || mutes.length || onlyImp)) {
          var hasMy = tags.length > 0 || sources.length > 0 || mutes.length > 0 || onlyImp;
          filtered = global.NewsSource.filterList(rawList, {
            mode: hasMy ? 'my' : 'all',
            tags: tags,
            sources: sources,
            mutes: mutes,
            onlyImportant: onlyImp,
          }, { keyword: kw });
        } else if (kw) {
          var kwLow = kw.toLowerCase();
          filtered = rawList.filter(function (it) {
            if (!it) return false;
            return (String(it.title || '') + ' ' + String(it.summary || '')).toLowerCase().indexOf(kwLow) >= 0;
          });
        }
        var lim = Math.max(1, Math.min(120, Number(a.limit) || 15));
        var sliced = filtered.slice(0, lim);
        return { ok: true, via: 'browser-news', total: rawList.length, count: sliced.length, items: sliced };
      });
    }
    if (name === 'get_macro_live' && global.MacroLiveSource && typeof global.MacroLiveSource.getAll === 'function') {
      return global.MacroLiveSource.getAll().then(function (r) {
        var stress = null;
        if (global.MacroLab && typeof global.MacroLab.runStress === 'function') {
          if (a.shocks && typeof a.shocks === 'object' && !Array.isArray(a.shocks)) {
            stress = global.MacroLab.runStress(a.shocks);
          } else if (a.stress_preset) {
            var preset = (Array.isArray(global.MacroLab.STRESS_PRESETS) ? global.MacroLab.STRESS_PRESETS : [])
              .find(function (p) { return p.id === a.stress_preset; });
            stress = global.MacroLab.runStress((preset && preset.shocks) || {});
          }
        }
        var payload = Object.assign({}, (r && typeof r === 'object') ? r : { cn: [], us: [], calendar: [], via: 'browser-macro' }, { stress: stress });
        return { ok: true, via: 'browser-macro', data: payload };
      });
    }
    if (name === 'search_glossary' && global.Explain && global.Explain.CONCEPT_NOTES) {
      var notes = global.Explain.CONCEPT_NOTES;
      var q = String(a.id || a.query || '').toLowerCase();
      var hits = Object.keys(notes).filter(function (k) {
        return k.toLowerCase().indexOf(q) >= 0 || JSON.stringify(notes[k]).toLowerCase().indexOf(q) >= 0;
      }).slice(0, 8).map(function (k) { return Object.assign({ id: k }, notes[k]); });
      return Promise.resolve({ ok: true, via: 'browser-explain', count: hits.length, matches: hits });
    }
    if (name === 'get_live_view' && global.AppNav && typeof global.AppNav.getLiveSnapshot === 'function') {
      var liveSnap = global.AppNav.getLiveSnapshot({ includeUser: true });
      return Promise.resolve({ ok: true, via: 'browser-live', found: !!liveSnap, capturedAt: liveSnap && liveSnap.capturedAt || null, view: liveSnap });
    }
    if (name === 'get_alt_indices' && global.AltIndicesSource && typeof global.AltIndicesSource.getAll === 'function') {
      return global.AltIndicesSource.getAll().then(function (data) {
        if (!data) {
          return { ok: true, via: 'browser-alt', found: false, stale: true, asof: null, note: '浏览器静态模式暂未读取到另类指标快照。' };
        }
        var cat = String(a.category || 'all').toLowerCase();
        var incCrypto = a.include_crypto !== false;
        var out = { ok: true, via: 'browser-alt', found: true, stale: !!(data.summary && data.summary.stale), asof: data.generatedAt || null, summary: data.summary || null };
        if (cat === 'all' || cat === 'geopolitics') out.geopolitics = data.geopolitics || null;
        if (cat === 'all' || cat === 'sentiment') {
          var s = data.sentiment || {};
          var v = s.volatility || {};
          out.sentiment = incCrypto ? s : { cnnFng: s.cnnFng || null, volatility: { vix: v.vix || null, ovx: v.ovx || null, gvz: v.gvz || null } };
        }
        if (cat === 'all' || cat === 'recession' || cat === 'recession_credit') out.recessionCredit = data.recessionCredit || null;
        if (cat === 'all' || cat === 'real_economy' || cat === 'economy') out.realEconomy = data.realEconomy || null;
        return out;
      });
    }
    if (name === 'search_symbols' && global.AppNav && typeof global.AppNav.searchSymbols === 'function') {
      var sq = String(a.query || '').trim();
      if (!sq) return Promise.resolve({ ok: false, isError: true, error: 'query 不能为空' });
      return Promise.resolve(global.AppNav.searchSymbols(sq)).then(function (rows) {
        var out = (Array.isArray(rows) ? rows : []).map(function (x) {
          var secid = String(x && x.secid || '');
          var code = String(x && x.code || '');
          var sym = x && x.symbol;
          if (!sym) {
            if (/^10[567]\./.test(secid)) sym = 'us' + code.toUpperCase();
            else if (/^1\./.test(secid)) sym = 'sh' + code;
            else if (/^0\./.test(secid)) sym = 'sz' + code;
            else if (/^116\./.test(secid)) sym = 'hk' + code;
            else if (secid) sym = 'EM:' + secid;
          }
          var mkt = sym && sym.indexOf('us') === 0 ? 'us' : (/^(sh|sz|bj)/.test(sym) ? 'cn' : (/^hk/.test(sym) ? 'hk' : (/^EM:/.test(sym) ? 'global' : '')));
          return { symbol: sym || '', code: code, name: String(x && x.name || ''), market: mkt, secid: secid, aliases: [code, String(x && x.name || ''), sym || ''].filter(Boolean) };
        }).filter(function (x) { return x.symbol; }).slice(0, Math.max(1, Math.min(20, Number(a.limit) || 10)));
        return { ok: true, via: 'browser-search', count: out.length, matches: out, source: 'browser-search' };
      }).catch(function (e) {
        return { ok: false, isError: true, error: String(e && e.message || e) };
      });
    }
    if (name === 'get_quotes' && global.AppNav && typeof global.AppNav.getLiveSnapshot === 'function') {
      var snap = global.AppNav.getLiveSnapshot({ includeUser: false });
      var tape = (snap && Array.isArray(snap.tape)) ? snap.tape : [];
      var rowsQ = tape.map(function (t) {
        return { symbol: t.symbol, name: t.name || '', price: t.price, changePct: t.changePct, source: 'browser-snapshot' };
      });
      var wantedQ = Array.isArray(a.symbols) ? a.symbols : (a.symbols ? String(a.symbols).split(/[\s,，、]+/) : []);
      wantedQ = wantedQ.map(function (s) { return String(s || '').trim(); }).filter(Boolean);
      if (wantedQ.length) {
        rowsQ = rowsQ.filter(function (q) {
          return wantedQ.some(function (w) { return String(q.symbol).toUpperCase() === String(w).toUpperCase(); });
        });
      }
      if (wantedQ.length && !rowsQ.length) {
        return Promise.resolve({ ok: false, isError: true, error: '浏览器静态模式只能读取当前盘面已加载的行情（' + wantedQ.join('、') + ' 不在快照内）；请在本地服务或桌面端获取任意标的实时行情。' });
      }
      var snapAsof = (snap && snap.asof) || null;
      var asofMs = snapAsof ? Date.parse(snapAsof) : NaN;
      var isStale = !Number.isFinite(asofMs) || (Date.now() - asofMs) > 15 * 60 * 1000;
      return Promise.resolve({
        ok: true,
        via: 'browser-live-snapshot',
        count: rowsQ.length,
        quotes: rowsQ,
        tape: tape,
        meta: {
          dataset: 'quotes.latest',
          asof: snapAsof,
          capturedAt: (snap && snap.capturedAt) || null,
          stale: isStale,
          source: '当前页面盘面快照',
          note: isStale
            ? '静态网页模式返回页面已加载行情快照，行情时间戳已超过 15 分钟或缺失（滞后）。'
            : '静态网页模式仅返回页面已加载行情，非全市场查询。',
        },
      });
    }
    return Promise.resolve({
      ok: false,
      isError: true,
      error: '工具 ' + name + ' 在静态网页模式不可用，请在本地服务（node scripts/serve.mjs）或桌面端中使用。',
    });
  }

  async function executeTool(name, args, opts) {
    var t0 = Date.now();
    var res;
    if (opts && typeof opts.executor === 'function') {
      res = await opts.executor(name, args || {});
    } else if (typeof global !== 'undefined' && global.PROXY === '/proxy' && typeof fetch === 'function') {
      try {
        var r = await fetch('/_desktop/mcp-tool', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: name, arguments: args || {} }),
          signal: opts && opts.signal,
        });
        res = await r.json();
      } catch (e) {
        res = { ok: false, isError: true, error: String(e && e.message || e) };
      }
    } else {
      res = await browserFallbackTool(name, args || {});
    }
    var rawText = typeof res === 'string' ? res : JSON.stringify(res && res.data !== undefined ? res.data : res);
    var tr = truncateToolOutput(name, rawText, opts && opts.truncateOpts);
    return {
      name: name,
      durationMs: Date.now() - t0,
      isError: !(res && res.ok !== false && !res.isError),
      text: tr.text,
      truncated: !!tr.truncated,
      rawChars: tr.rawChars,
    };
  }

  function createSession() {
    return { messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 };
  }

  async function runTurn(session, userText, opts) {
    var s = session || createSession();
    if (!Array.isArray(s.messages)) s.messages = [];
    if (typeof s.compactedSummary !== 'string') s.compactedSummary = '';
    var o = opts || {};
    var P = global.AiProviders;
    var cfg = P ? P.normalizeCfg(o.cfg) : o.cfg;
    var maxSteps = Math.max(1, Math.min(6, Number(o.maxSteps) || 4));
    var budget = (P && P.recommendedBudget) ? P.recommendedBudget(cfg) : ((cfg && cfg.tokenBudget) || 16000);
    var tools = (cfg && cfg.enableTools === false) ? [] : TOOL_SCHEMAS;

    var userContent = String(userText || '').trim();
    if (o.snapshot && typeof o.snapshot === 'object') {
      var snapJson = JSON.stringify(o.snapshot);
      userContent = '<screen_snapshot capturedAt="' + (o.snapshot.capturedAt || new Date().toISOString()) + '">\n' +
        snapJson + '\n</screen_snapshot>\n\n' + userContent;
    }

    s.messages.push({
      role: 'user',
      content: userContent,
      image: o.image || null,
      displayText: String(userText || '').trim(),
      at: new Date().toISOString(),
    });

    // 三级防线 1：历史盘面快照时效淘汰
    var evicted = evictStaleSnapshots(s.messages, {});
    s.messages = evicted.messages;
    // 三级防线 2：Token 保护窗 + 最小回收门槛裁剪
    var pruned = pruneToolOutputs(s.messages, { keepRecentToolTurns: 2, maxChars: 1200 });
    s.messages = pruned.messages;
    // 三级防线 3：真实 usage 优先溢出检测 → CompactionPart 无损分界
    var ov = isOverflow(s, cfg, SYSTEM_PROMPT, tools);
    var autoCompactions = [];
    if (ov.overflow) {
      var compactRes = await compactConversation(s, cfg, { keepRecent: 4, signal: o.signal, fetchImpl: o.fetchImpl, localOnly: !!(o.compactLocalOnly) });
      if (compactRes && compactRes.compacted) {
        autoCompactions.push(compactRes);
        if (o.onCompact) o.onCompact(compactRes);
      }
    }

    var modelMsgs = buildModelMessages(s.messages, s.compactedSummary);
    var est = estimateTokens(modelMsgs, SYSTEM_PROMPT, tools);
    if (o.onContextUpdate) o.onContextUpdate({
      estimatedTokens: est,
      budget: budget,
      compacted: !!s.compactedSummary,
      source: (s.lastUsage && Number(s.lastUsage.totalInputTokens) > 0) ? 'usage' : 'estimate',
    });

    var finalText = '';
    var toolTrace = [];
    var finishReason = '';
    var fallbackNote = '';
    var lastSig = '';
    var repeatCount = 0;
    var doomLoopTriggered = false;
    var forceFinalText = false;
    var pendingToolResults = false;
    var toolStepsExhausted = false;
    var doomThreshold = Number(o.doomLoopThreshold) || DOOM_LOOP_THRESHOLD;

    for (var step = 0; step < maxSteps; step++) {
      modelMsgs = buildModelMessages(s.messages, s.compactedSummary);
      var reqMsgCount = s.messages.length;
      var stepTools = forceFinalText ? [] : tools;
      var acc = await (o.chatFn || P.streamChat)(cfg, {
        system: SYSTEM_PROMPT,
        messages: modelMsgs,
        tools: stepTools,
      }, {
        signal: o.signal,
        fetchImpl: o.fetchImpl,
        onReasoning: o.onReasoning,
        onText: function (delta) { if (o.onText) o.onText(delta, step); },
        onRetry: o.onRetry,
      });
      pendingToolResults = false;

      if (acc && acc.usage) {
        s.lastUsage = acc.usage;
        if (Number(acc.usage.totalInputTokens) > 0) s.lastUsageMsgCount = reqMsgCount;
      }
      finishReason = (acc && acc.finishReason) ? String(acc.finishReason) : '';
      if (acc && acc.thinkingFallbackNote) fallbackNote = String(acc.thinkingFallbackNote);
      if (o.onStepEnd) o.onStepEnd(acc);
      var tCalls = (acc && Array.isArray(acc.toolCalls)) ? acc.toolCalls : [];
      var assistantMsg = {
        role: 'assistant',
        content: (acc && acc.text) || '',
        reasoning: (acc && acc.reasoning) || '',
        // 强制收尾（tools: []）或工具禁用时，绝不记录无 tool 回执的 toolCalls，避免下轮消息配对非法
        toolCalls: stepTools.length ? tCalls : [],
        at: new Date().toISOString(),
      };
      s.messages.push(assistantMsg);
      if (acc && acc.text) finalText += (finalText ? '\n\n' : '') + acc.text;

      if (!tCalls.length || !stepTools.length) break;

      // 机制 3：死循环熔断器（稳定签名跨步累计，同一步重复调用同样计数）
      var doomHits = {};
      for (var ti = 0; ti < tCalls.length; ti++) {
        var dtc = tCalls[ti];
        var dArgs = {};
        try { dArgs = typeof dtc.arguments === 'string' ? JSON.parse(dtc.arguments || '{}') : (dtc.arguments || {}); } catch (e) { dArgs = {}; }
        var sig = dtc.name + '::' + stableStringify(dArgs);
        if (sig === lastSig) repeatCount++;
        else { lastSig = sig; repeatCount = 1; }
        if (repeatCount >= doomThreshold) {
          doomHits[ti] = repeatCount;
          doomLoopTriggered = true;
          forceFinalText = true;
          if (o.onDoomLoop) o.onDoomLoop(dtc.name, dArgs, repeatCount);
        }
      }

      var results = await Promise.all(tCalls.map(async function (tc, idx) {
        var parsedArgs = {};
        try { parsedArgs = typeof tc.arguments === 'string' ? JSON.parse(tc.arguments || '{}') : (tc.arguments || {}); } catch (e) { parsedArgs = {}; }
        if (doomHits[idx]) {
          var hitCount = doomHits[idx];
          var breakerText = JSON.stringify({
            ok: false,
            isError: true,
            circuitBreaker: 'doom_loop',
            error: '已连续 ' + hitCount + ' 次以完全相同参数调用 ' + tc.name + '，触发熔断保护。请停止重复调用，直接基于已有事实作答或说明数据缺失。',
          });
          var breakerOut = {
            name: tc.name,
            durationMs: 0,
            isError: true,
            truncated: false,
            rawChars: breakerText.length,
            text: breakerText,
            circuitBreaker: 'doom_loop',
          };
          toolTrace.push({
            name: tc.name, args: parsedArgs, durationMs: 0, isError: true,
            truncated: false, rawChars: breakerText.length, circuitBreaker: 'doom_loop',
          });
          if (o.onToolEnd) o.onToolEnd(tc.name, parsedArgs, breakerOut);
          return { call: tc, out: breakerOut };
        }
        if (o.onToolStart) o.onToolStart(tc.name, parsedArgs);
        var out = await executeTool(tc.name, parsedArgs, { executor: o.executor, signal: o.signal });
        toolTrace.push({
          name: tc.name, args: parsedArgs, durationMs: out.durationMs, isError: out.isError,
          truncated: !!out.truncated, rawChars: out.rawChars,
        });
        if (o.onToolEnd) o.onToolEnd(tc.name, parsedArgs, out);
        return { call: tc, out: out };
      }));

      for (var ri = 0; ri < results.length; ri++) {
        s.messages.push({
          role: 'tool',
          toolCallId: results[ri].call.id,
          name: results[ri].call.name,
          content: results[ri].out.text,
          isError: results[ri].out.isError,
        });
      }
      pendingToolResults = true;
      var postPrune = pruneToolOutputs(s.messages, { keepRecentToolTurns: 2, maxChars: 1200 });
      s.messages = postPrune.messages;
      modelMsgs = buildModelMessages(s.messages, s.compactedSummary);
      est = estimateTokens(modelMsgs, SYSTEM_PROMPT, tools);
      if (o.onContextUpdate) o.onContextUpdate({
        estimatedTokens: est,
        budget: budget,
        compacted: !!s.compactedSummary,
        source: (s.lastUsage && Number(s.lastUsage.totalInputTokens) > 0) ? 'usage' : 'estimate',
      });
    }

    // 工具轮次耗尽且仍有未汇总的工具回执：强制发一次 tools: [] 总结，杜绝静默空气泡
    if (pendingToolResults) {
      toolStepsExhausted = true;
      modelMsgs = buildModelMessages(s.messages, s.compactedSummary);
      var finalReqCount = s.messages.length;
      var finalAcc = await (o.chatFn || P.streamChat)(cfg, {
        system: SYSTEM_PROMPT,
        messages: modelMsgs,
        tools: [],
      }, {
        signal: o.signal,
        fetchImpl: o.fetchImpl,
        onReasoning: o.onReasoning,
        onText: function (delta) { if (o.onText) o.onText(delta, maxSteps); },
        onRetry: o.onRetry,
      });
      if (finalAcc && finalAcc.usage) {
        s.lastUsage = finalAcc.usage;
        if (Number(finalAcc.usage.totalInputTokens) > 0) s.lastUsageMsgCount = finalReqCount;
      }
      finishReason = (finalAcc && finalAcc.finishReason) ? String(finalAcc.finishReason) : '';
      if (finalAcc && finalAcc.thinkingFallbackNote) fallbackNote = String(finalAcc.thinkingFallbackNote);
      if (o.onStepEnd) o.onStepEnd(finalAcc);
      s.messages.push({
        role: 'assistant',
        content: (finalAcc && finalAcc.text) || '',
        reasoning: (finalAcc && finalAcc.reasoning) || '',
        toolCalls: [],
        at: new Date().toISOString(),
      });
      if (finalAcc && finalAcc.text) finalText += (finalText ? '\n\n' : '') + finalAcc.text;
    }

    var truncated = finishReason === 'length' || finishReason === 'max_tokens' || finishReason === 'incomplete'
      || (toolStepsExhausted && !finalText);
    return {
      text: finalText,
      toolTrace: toolTrace,
      finishReason: finishReason,
      truncated: truncated,
      doomLoopTriggered: doomLoopTriggered,
      toolStepsExhausted: toolStepsExhausted,
      compactions: autoCompactions,
      thinkingFallbackNote: fallbackNote,
      estimatedTokens: est,
      budget: budget,
      session: s,
    };
  }

  var api = {
    SYSTEM_PROMPT: SYSTEM_PROMPT,
    TOOL_SCHEMAS: TOOL_SCHEMAS,
    PRUNE_PROTECT_TOKENS: PRUNE_PROTECT_TOKENS,
    PRUNE_MINIMUM_TOKENS: PRUNE_MINIMUM_TOKENS,
    COMPACT_OVERFLOW_RATIO: COMPACT_OVERFLOW_RATIO,
    DOOM_LOOP_THRESHOLD: DOOM_LOOP_THRESHOLD,
    createSession: createSession,
    estimateTokens: estimateTokens,
    countTextTokens: countTextTokens,
    stableStringify: stableStringify,
    summarizeToolOutput: summarizeToolOutput,
    truncateToolOutput: truncateToolOutput,
    pruneToolOutputs: pruneToolOutputs,
    compactToolObservations: compactToolObservations,
    evictStaleSnapshots: evictStaleSnapshots,
    buildLocalCompactionSummary: buildLocalCompactionSummary,
    mergeCompactionSummaries: mergeCompactionSummaries,
    compactConversation: compactConversation,
    buildModelMessages: buildModelMessages,
    sliceMessagesForPersistence: sliceMessagesForPersistence,
    isOverflow: isOverflow,
    executeTool: executeTool,
    runTurn: runTurn,
  };

  global.AiHarness = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
