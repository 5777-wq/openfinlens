/* ai-drawer.js —— 可拖动 AI 盘面悬浮窗 + 可拖动加速球（零依赖，matte 工业锐角）
 * 支持 BYOK 多厂商接入（OpenCode Go / OpenCode Zen / Command Code / OpenAI / Anthropic /
 * Gemini / DeepSeek / OpenRouter / 智谱 GLM / 硅基流动 / 百炼 / Ollama / 自定义）。
 * 密钥仅存本机 localStorage（gfd_aiCfgV1），Store.exportAllRecords() 已显式排除，不上传、不同步。
 */
(function (global) {
  'use strict';

  var CFG_KEY = 'aiCfgV1';
  var CHAT_KEY = 'aiChatV1';
  var WIN_KEY = 'aiWinV1';
  var ORB_KEY = 'aiOrbV1';
  var SESSIONS_KEY = 'aiSessionsV1';
  var MAX_SESSIONS = 8;
  var THINK_CYCLE = ['auto', 'low', 'medium', 'high', 'off'];

  var orbWrap = null;
  var orbBtn = null;
  var drawer = null;
  var els = null;
  var isOpen = false;
  var cfgOpen = false;
  var expanded = false;
  var lastFocus = null;
  var abortCtl = null;
  var busy = false;
  var session = null;
  var uiMsgs = [];
  var sessionsState = { activeId: '', order: [], byId: {} };
  var activeSessionId = '';
  var sessionsLoaded = false;
  var turnSeq = 0;
  var shortcutHintTimer = null;
  var liveSubBound = false;
  var liveTimer = null;
  var pendingPromptText = '';

  var esc = function (s) {
    return (global.U && global.U.escapeHTML)
      ? global.U.escapeHTML(s)
      : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
  };

  function getProviders() { return global.AiProviders; }
  function getHarness() { return global.AiHarness; }

  function storeGet(key, def) {
    try { return global.Store && global.Store.get ? global.Store.get(key, def) : def; }
    catch (e) { return def; }
  }
  function storeSet(key, val) {
    try { if (global.Store && global.Store.set) global.Store.set(key, val); }
    catch (e) { /* 隐私模式忽略 */ }
  }

  function loadCfg() {
    var raw = storeGet(CFG_KEY, null);
    var P = getProviders();
    // 旧版配置总是持久化 tokenBudget（默认 16000）却没有 tokenBudgetMode；
    // 迁移时视为 auto，避免升级后被误判成手动预算而永久锁死 16k。
    if (raw && typeof raw === 'object' && raw.tokenBudgetMode === undefined && raw.tokenBudget !== undefined) {
      raw = Object.assign({}, raw, { tokenBudgetMode: 'auto' });
    }
    return P ? P.normalizeCfg(raw || { preset: 'opencode-go' }) : Object.assign({ preset: 'opencode-go', baseUrl: '', apiKey: '', model: '' }, raw || {});
  }
  function saveCfg(cfg) { storeSet(CFG_KEY, cfg); }

  function isConfigured(cfg) {
    if (!cfg || !cfg.baseUrl || !cfg.model) return false;
    return !!(cfg.apiKey || cfg.preset === 'ollama' || cfg.preset === 'custom');
  }

  function genSessionId() {
    return 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function slimMessagesForStore(messages) {
    var H = getHarness();
    var sliced = (H && typeof H.sliceMessagesForPersistence === 'function')
      ? H.sliceMessagesForPersistence(messages, 24)
      : (Array.isArray(messages) ? messages.slice(-24) : []);
    return sliced.map(function (m) {
      if (!m || typeof m !== 'object') return m;
      return Object.assign({}, m, { image: null });
    });
  }

  function makeUiCopy(list) {
    return (Array.isArray(list) ? list : []).slice(-30).map(function (m) {
      if (!m || typeof m !== 'object') return m;
      return Object.assign({}, m, { streaming: false });
    });
  }

  function makeSessionRecord(id, sessionObj, msgs) {
    var s = sessionObj || {};
    var origMessages = Array.isArray(s.messages) ? s.messages : [];
    var storedMessages = slimMessagesForStore(origMessages);
    // 持久化裁剪会丢掉前缀/中间消息，旧实测 usage 的消息下标与恢复后的数组不再对齐；
    // 仅在消息数组完整保留时持久化 usage，避免重新打开会话后误判溢出或展示过期 token。
    var usageAligned = storedMessages.length === origMessages.length;
    return {
      id: id,
      title: s.title || '新对话',
      updatedAt: new Date().toISOString(),
      messages: storedMessages,
      compactedSummary: s.compactedSummary || '',
      lastUsage: usageAligned ? (s.lastUsage || null) : null,
      lastUsageMsgCount: usageAligned ? (Number(s.lastUsageMsgCount) || 0) : 0,
      uiMsgs: makeUiCopy(msgs),
    };
  }

  function reorderSessionOrder(id) {
    if (!sessionsState.byId) sessionsState.byId = {};
    var order = (sessionsState.order || []).filter(function (x) { return x !== id && sessionsState.byId[x]; });
    order.unshift(id);
    while (order.length > MAX_SESSIONS) {
      var drop = order.pop();
      if (drop && drop !== id && sessionsState.byId[drop]) delete sessionsState.byId[drop];
    }
    sessionsState.order = order;
  }

  function syncActiveState() {
    if (!sessionsState || !activeSessionId || !session) return;
    if (!sessionsState.byId) sessionsState.byId = {};
    var prev = sessionsState.byId[activeSessionId] || {};
    var rec = makeSessionRecord(activeSessionId, session, uiMsgs);
    if ((!rec.title || rec.title === '新对话') && prev.title && session.title !== '新对话') rec.title = prev.title;
    sessionsState.byId[activeSessionId] = rec;
    reorderSessionOrder(activeSessionId);
    sessionsState.activeId = activeSessionId;
  }

  function persistSessions() {
    if (!sessionsState) return;
    syncActiveState();
    storeSet(SESSIONS_KEY, sessionsState);
  }

  function writeSessionSnapshot(id, turnSession, turnUiMsgs) {
    if (!id || !sessionsState || !sessionsState.byId) return;
    var rec = makeSessionRecord(id, turnSession, turnUiMsgs);
    sessionsState.byId[id] = rec;
    if (!sessionsState.order) sessionsState.order = [];
    if (sessionsState.order.indexOf(id) < 0) {
      sessionsState.order.unshift(id);
      while (sessionsState.order.length > MAX_SESSIONS) {
        var drop = sessionsState.order.pop();
        if (drop !== id && sessionsState.byId[drop]) delete sessionsState.byId[drop];
      }
    }
    storeSet(SESSIONS_KEY, sessionsState);
  }

  function saveChat() {
    if (!session) return;
    persistSessions();
    // 保留旧 aiChatV1 只读兜底（回滚旧版本时仍可看到当前会话；隐私排除规则已覆盖）
    storeSet(CHAT_KEY, {
      compactedSummary: session.compactedSummary || '',
      messages: slimMessagesForStore(session.messages),
      uiMsgs: makeUiCopy(uiMsgs),
    });
    if (els && els.sessSelect) renderSessionSelect();
  }

  function loadSessionIntoGlobals(rec) {
    var H = getHarness();
    var s1 = H ? H.createSession() : { messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 };
    s1.messages = Array.isArray(rec.messages) ? rec.messages.slice() : [];
    s1.compactedSummary = rec.compactedSummary || '';
    var lu = rec.lastUsage || null;
    var luc = Number(rec.lastUsageMsgCount) || 0;
    // 恢复时兜底校验：下标越界/为零（无法对应发出请求时的消息数）一律退回估算路径
    if (!(lu && Number(lu.totalInputTokens) > 0 && luc > 0 && luc <= s1.messages.length)) {
      lu = null;
      luc = 0;
    }
    s1.lastUsage = lu;
    s1.lastUsageMsgCount = luc;
    s1.version = 2;
    s1.title = rec.title || '新对话';
    session = s1;
    uiMsgs = Array.isArray(rec.uiMsgs) ? rec.uiMsgs.map(function (m) {
      return (m && typeof m === 'object') ? Object.assign({}, m, { streaming: false }) : m;
    }) : [];
  }

  function activateSession(id) {
    if (!sessionsState.byId || !sessionsState.byId[id]) return false;
    loadSessionIntoGlobals(sessionsState.byId[id]);
    activeSessionId = id;
    sessionsState.activeId = id;
    reorderSessionOrder(id);
    if (els && els.sessSelect) renderSessionSelect();
    if (els) {
      updateHeader();
      renderMessages();
    }
    return true;
  }

  function ensureSessionsLoaded() {
    if (sessionsLoaded && sessionsState.order && sessionsState.order.length) return;
    sessionsLoaded = true;
    var H = getHarness();
    var saved = storeGet(SESSIONS_KEY, null);
    if (saved && typeof saved === 'object' && saved.byId && typeof saved.byId === 'object' && Array.isArray(saved.order)) {
      var order = saved.order.filter(function (id) { return !!saved.byId[id]; }).slice(0, MAX_SESSIONS);
      if (order.length) {
        sessionsState = { activeId: '', order: order, byId: {} };
        for (var i = 0; i < order.length; i++) sessionsState.byId[order[i]] = saved.byId[order[i]];
        var activeId = order.indexOf(saved.activeId) >= 0 ? saved.activeId : order[0];
        sessionsState.activeId = activeId;
        activeSessionId = activeId;
        loadSessionIntoGlobals(sessionsState.byId[activeId]);
        return;
      }
    }
    // 平滑迁移旧 aiChatV1（不删除旧键，保留只读兜底）
    var legacy = storeGet(CHAT_KEY, null);
    var s0 = H ? H.createSession() : { messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 };
    s0.title = '新对话';
    if (legacy && typeof legacy === 'object') {
      if (Array.isArray(legacy.messages)) s0.messages = legacy.messages.slice();
      if (typeof legacy.compactedSummary === 'string') s0.compactedSummary = legacy.compactedSummary;
    }
    var id0 = genSessionId();
    sessionsState = { activeId: id0, order: [id0], byId: {} };
    sessionsState.byId[id0] = makeSessionRecord(id0, s0, legacy && Array.isArray(legacy.uiMsgs) ? legacy.uiMsgs : []);
    sessionsState.byId[id0].title = s0.title;
    activeSessionId = id0;
    session = s0;
    uiMsgs = makeUiCopy(legacy && Array.isArray(legacy.uiMsgs) ? legacy.uiMsgs : []);
    persistSessions();
  }

  function abortIfBusy() {
    if (!abortCtl) return;
    var ctl = abortCtl;
    abortCtl = null;
    try { ctl.abort(); } catch (e) { /* 忽略中止异常 */ }
    setBusy(false);
  }

  function switchSession(id) {
    if (!sessionsState.byId || !sessionsState.byId[id] || id === activeSessionId) return;
    abortIfBusy();
    saveChat();
    activateSession(id);
  }

  function createNewSession() {
    abortIfBusy();
    saveChat();
    var H = getHarness();
    var s0 = H ? H.createSession() : { messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 };
    s0.title = '新对话';
    var id = genSessionId();
    sessionsState.byId[id] = makeSessionRecord(id, s0, []);
    sessionsState.order.unshift(id);
    while (sessionsState.order.length > MAX_SESSIONS) {
      var drop = sessionsState.order.pop();
      if (drop !== id && sessionsState.byId[drop]) delete sessionsState.byId[drop];
    }
    session = s0;
    uiMsgs = [];
    activeSessionId = id;
    sessionsState.activeId = id;
    persistSessions();
    if (els) {
      renderSessionSelect();
      updateHeader();
      renderMessages();
    }
  }

  function maybeAutoTitle(text, snap) {
    if (!session) return;
    var cur = session.title || '';
    if (cur && cur !== '新对话') return;
    var t = String(text || '').trim();
    var title = (snap && snap.focus && (snap.focus.name || snap.focus.symbol))
      ? ((snap.focus.name || snap.focus.symbol) + ' · ' + t.slice(0, 10))
      : t.slice(0, 16);
    session.title = title.slice(0, 24) || '新对话';
  }

  function renderSessionSelect() {
    if (!els || !els.sessSelect) return;
    var order = sessionsState && sessionsState.order ? sessionsState.order : [];
    els.sessSelect.innerHTML = order.map(function (id) {
      var rec = sessionsState.byId ? sessionsState.byId[id] : null;
      if (!rec) return '';
      var title = String(rec.title || '新对话').slice(0, 28);
      return '<option value="' + esc(id) + '">' + esc(title) + '</option>';
    }).join('');
    if (activeSessionId) els.sessSelect.value = activeSessionId;
  }

  function isMobile() {
    return typeof global.innerWidth === 'number' && global.innerWidth <= 640;
  }

  function clampPos(left, top, w, h) {
    var pad = 8;
    var maxL = Math.max(pad, global.innerWidth - w - pad);
    var maxT = Math.max(pad, global.innerHeight - h - pad);
    return {
      left: Math.round(Math.min(maxL, Math.max(pad, left))),
      top: Math.round(Math.min(maxT, Math.max(pad, top))),
    };
  }

  function applyWinPos(pos) {
    if (!drawer || isMobile()) {
      if (drawer) { drawer.style.left = ''; drawer.style.top = ''; drawer.style.right = ''; drawer.style.bottom = ''; }
      return;
    }
    var rect = drawer.getBoundingClientRect();
    var w = rect.width || 400;
    var h = rect.height || 540;
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      var p = clampPos(pos.left, pos.top, w, h);
      drawer.style.left = p.left + 'px';
      drawer.style.top = p.top + 'px';
      drawer.style.right = 'auto';
      drawer.style.bottom = 'auto';
    } else {
      drawer.style.left = '';
      drawer.style.top = '';
      drawer.style.right = '';
      drawer.style.bottom = '';
    }
  }

  function applyOrbPos(pos) {
    if (!orbWrap) return;
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      var rect = orbWrap.getBoundingClientRect();
      var w = rect.width || 48;
      var h = rect.height || 48;
      var p = clampPos(pos.left, pos.top, w, h);
      orbWrap.style.left = p.left + 'px';
      orbWrap.style.top = p.top + 'px';
      orbWrap.style.right = 'auto';
      orbWrap.style.bottom = 'auto';
    } else {
      orbWrap.style.left = '';
      orbWrap.style.top = '';
      orbWrap.style.right = '';
      orbWrap.style.bottom = '';
    }
  }

  /* 安全轻量 Markdown 渲染（先全量转义，防 XSS） */
  function renderMarkdown(raw) {
    var src = esc(raw == null ? '' : raw);
    var lines = src.split(/\r?\n/);
    var out = [];
    var inList = false;
    var closeList = function () { if (inList) { out.push('</ul>'); inList = false; } };
    var inline = function (line) {
      return line
        .replace(/`([^`]+)`/g, '<code class="ai-code">$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    };
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (!ln.trim()) { closeList(); continue; }
      if (/^###\s+/.test(ln)) { closeList(); out.push('<h4 class="ai-h">' + inline(ln.replace(/^###\s+/, '')) + '</h4>'); continue; }
      if (/^##\s+/.test(ln)) { closeList(); out.push('<h3 class="ai-h">' + inline(ln.replace(/^##\s+/, '')) + '</h3>'); continue; }
      if (/^[-*·]\s+/.test(ln)) {
        if (!inList) { out.push('<ul class="ai-ul">'); inList = true; }
        out.push('<li>' + inline(ln.replace(/^[-*·]\s+/, '')) + '</li>');
        continue;
      }
      closeList();
      out.push('<p class="ai-p">' + inline(ln) + '</p>');
    }
    closeList();
    return out.join('');
  }

  function currentSnapshot() {
    if (global.AppNav && typeof global.AppNav.getLiveSnapshot === 'function') {
      return global.AppNav.getLiveSnapshot({ includeUser: true });
    }
    return null;
  }

  function copyPromptToClipboard(txt, btnEl, defaultLabel, doneLabel) {
    if (!txt) return Promise.resolve(false);
    var showDone = function () {
      if (!btnEl) return;
      var orig = defaultLabel || btnEl.textContent || '复制';
      btnEl.textContent = doneLabel || '已复制';
      setTimeout(function () { btnEl.textContent = orig; }, 1600);
    };
    var fallback = function () {
      try {
        if (typeof document === 'undefined' || !document.body) return false;
        var ta = document.createElement('textarea');
        ta.value = txt;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        var ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        document.body.removeChild(ta);
        if (ok) showDone();
        return !!ok;
      } catch (e) {
        return false;
      }
    };
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
      return global.navigator.clipboard.writeText(txt)
        .then(function () { showDone(); return true; })
        .catch(function () { return fallback(); });
    }
    return Promise.resolve(fallback());
  }

  function buildCopyPrompt(extraOpts) {
    var snap = currentSnapshot();
    var opts = Object.assign({ beginner: true }, extraOpts || {});
    if (global.ScreenSnapshot && typeof global.ScreenSnapshot.toPromptText === 'function') {
      return global.ScreenSnapshot.toPromptText(snap, opts);
    }
    return opts.question ? String(opts.question) : '';
  }

  function updatePendingCopyUi() {
    if (!els || !els.copyPendingWrap) return;
    var show = !!(pendingPromptText && !isConfigured(loadCfg()));
    els.copyPendingWrap.hidden = !show;
  }

  function quickPromptsFor(snap) {
    if (snap && snap.focus) {
      var label = snap.focus.name || snap.focus.symbol;
      return [
        '用大白话解读 ' + label + ' 当前走势与主要指标',
        '用财报和估值给 ' + label + ' 做一次人话体检',
        '查一下近期有哪些快讯或公告影响 ' + label,
      ];
    }
    var v = (snap && snap.view) || {};
    if (v.primary === 'fund' || v.tab === 'compare') {
      return [
        '用大白话对比当前页面的基金收益、回撤与波动差异',
        '解释一下夏普比率、最大回撤和费率对小白意味着什么',
        '看看当前基金的重仓股主要分布在哪些方向',
      ];
    }
    if (v.primary === 'assets' || v.tab === 'portfolio' || v.tab === 'watch') {
      return [
        '帮我做一次盘后自选与持仓异动复盘',
        '检查我的自选里最近有没有新公告或财报披露安排',
        '用大白话解释我当前组合的分散度与波动来源',
      ];
    }
    if (v.primary === 'insight' || v.tab === 'fxmacro' || v.tab === 'chain') {
      return [
        '用大白话解读当前中美宏观指标和利差信号',
        '做一次「加息 / 美元走强」场景的跨资产压力推演',
        '解释收益率曲线倒挂与 CPI 变化通常怎么影响股市债市',
      ];
    }
    if (v.primary === 'events') {
      return [
        '用大白话总结当前最重要的 3 条快讯与宏观事件',
        '按我的自选股与订阅标签筛出需要留意的快讯',
        '解读最近一条重要快讯对利率、黄金和股指的传导路径',
      ];
    }
    return [
      '用大白话解读当前全球盘面冷暖与市场广度',
      '帮我复盘今天自选股的涨跌变化和相关快讯',
      '做一次「加息 / 美元走强」场景的跨资产压力推演',
    ];
  }

  function viewBadgeText(snap) {
    if (!snap) return '未捕获盘面';
    if (snap.focus) return (snap.focus.name || snap.focus.symbol) + ' · ' + (snap.focus.period || 'day');
    var v = snap.view || {};
    var map = { market: '市场', events: '事件', fund: '基金', insight: '洞察', assets: '资产', ussig: '美股信号' };
    return (map[v.primary] || v.primary || '终端') + ' / ' + (v.tab || 'all');
  }

  function updateTokenMeter(est, budget, compacted) {
    if (!els || !els.meter) return;
    var cfg = loadCfg();
    var P = getProviders();
    var H = getHarness();
    var caps = (P && P.resolveModelCaps) ? P.resolveModelCaps(cfg.model) : { contextLimit: 64000 };
    var usage = session && session.lastUsage;
    var real = false;
    var baseTokens = 0;
    var tailTokens = 0;
    if (usage && Number(usage.totalInputTokens) > 0) {
      var msgs = (session && Array.isArray(session.messages)) ? session.messages : [];
      var count = Number(session.lastUsageMsgCount) || 0;
      if (count > 0 && count <= msgs.length) {
        baseTokens = Number(usage.totalInputTokens);
        tailTokens = (H && typeof H.estimateTokens === 'function')
          ? H.estimateTokens(msgs.slice(count), '', [])
          : 0;
        real = true;
      }
    }
    // 与 isOverflow 口径对齐：实测输入 + lastUsageMsgCount 之后新增消息/工具结果的尾部估算
    var val = real ? (baseTokens + tailTokens) : est;
    var kVal = (val / 1000).toFixed(1) + 'k';
    var kBud = Math.round(budget / 1000) + 'k';
    els.meter.textContent = (real ? '' : '~') + kVal + ' / ' + kBud + (compacted ? ' · 已压缩' : '');
    els.meter.title = real
      ? '实测输入 ' + baseTokens + (tailTokens > 0 ? '（含尾部 +' + tailTokens + '）' : '') +
        ' / 缓存命中 ' + (usage.cachedInputTokens || 0) + ' / 模型上限 ' + caps.contextLimit
      : '估算上下文 token 占用 / 压缩阈值（模型上限 ' + caps.contextLimit + '）';
    els.meter.classList.toggle('warn', val > budget * 0.78);
  }

  function updateHeader() {
    if (!els) return;
    var cfg = loadCfg();
    var P = getProviders();
    var preset = P ? P.presetById(cfg.preset) : { name: cfg.preset };
    els.modelBadge.textContent = (preset ? preset.name : cfg.preset) + (cfg.model ? ' · ' + cfg.model : '');
    var snap = currentSnapshot();
    els.ctxLabel.textContent = '当前视野：' + viewBadgeText(snap);
    var H = getHarness();
    if (H && session) {
      var modelMsgs = (typeof H.buildModelMessages === 'function')
        ? H.buildModelMessages(session.messages, session.compactedSummary)
        : session.messages;
      var est = H.estimateTokens(modelMsgs, H.SYSTEM_PROMPT, cfg.enableTools ? H.TOOL_SCHEMAS : []);
      var budget = (P && P.recommendedBudget) ? P.recommendedBudget(cfg) : (cfg.tokenBudget || 16000);
      updateTokenMeter(est, budget, !!session.compactedSummary);
    }
    if (els.swScreen) els.swScreen.checked = !!cfg.includeScreen;
    if (els.swImage) els.swImage.checked = !!cfg.includeImage;
    if (els.swTools) els.swTools.checked = !!cfg.enableTools;
    if (els.thinkQuick) els.thinkQuick.value = cfg.thinkingEffort || 'auto';
    if (els.cfgBtn) {
      els.cfgBtn.classList.toggle('active', cfgOpen);
      els.cfgBtn.setAttribute('aria-expanded', String(cfgOpen));
    }
    if (els.expandBtn) {
      els.expandBtn.textContent = expanded ? '收' : '⤢';
      els.expandBtn.title = expanded ? '恢复小悬浮窗尺寸' : '切换加高视图';
    }
    if (orbBtn) orbBtn.setAttribute('aria-expanded', String(isOpen));
  }

  function renderQuickPrompts() {
    if (!els || !els.quick) return;
    var list = quickPromptsFor(currentSnapshot());
    els.quick.innerHTML = list.map(function (q) {
      return '<button type="button" class="ai-chip" data-aiprompt="' + esc(q) + '">' + esc(q) + '</button>';
    }).join('');
  }

  function renderMessages() {
    if (!els || !els.list) return;
    if (!uiMsgs.length) {
      var cfg = loadCfg();
      var needKey = !isConfigured(cfg);
      els.list.innerHTML =
        '<div class="ai-empty">' +
          '<p class="ai-empty-t">把当前盘面交给 AI 用大白话拆解</p>' +
          '<p class="ai-empty-s">悬浮窗可拖动，切换标的或页面时会自动同步视野；没有 API Key 也能直接把当前盘面复制去问外部 AI。</p>' +
          (needKey
            ? '<div class="ai-empty-acts">' +
                '<button type="button" class="pill active ai-setup-btn ai-copy-cta" data-aiaction="copy-beginner">没 Key？一键复制盘面去问豆包 / DeepSeek</button>' +
                '<button type="button" class="pill ai-setup-btn" data-aiaction="cfg">配置 API Key（支持国产模型 / 本机 Ollama）</button>' +
              '</div>'
            : '') +
        '</div>';
      return;
    }
    els.list.innerHTML = uiMsgs.map(function (m, idx) {
      if (m.role === 'user') {
        return '<div class="ai-msg ai-msg-user"><div class="ai-bubble">' + esc(m.text) + '</div></div>';
      }
      if (m.role === 'system') {
        return '<div class="ai-note">' + esc(m.text) + '</div>';
      }
      if (m.role === 'compaction') {
        var dropped = Number(m.droppedCount) || 0;
        return '<div class="ai-cmp-divider">' +
          '<span class="ai-cmp-line" aria-hidden="true"></span>' +
          '<details class="ai-cmp-details"><summary>' + (m.auto ? '已自动压缩早期 ' : '已压缩早期 ') + dropped + ' 条对话（' + (m.usedLlm ? '模型摘要' : '本地摘要') + '）</summary>' +
          '<div class="ai-cmp-body">' + renderMarkdown(m.summary || '') + '</div></details>' +
          '<span class="ai-cmp-line" aria-hidden="true"></span>' +
        '</div>';
      }
      var toolsHtml = '';
      if (Array.isArray(m.tools) && m.tools.length) {
        toolsHtml = '<div class="ai-tools">' + m.tools.map(function (t) {
          var cls = 'ai-tool-tag' + (t.isError ? ' err' : '') + (t.truncated ? ' trunc' : '');
          var tail = (t.ms !== undefined ? ' · ' + t.ms + 'ms' : '') + (t.truncated ? ' · 截断' : '');
          var ttl = (t.truncated && t.rawChars) ? ' title="原始输出 ' + Number(t.rawChars) + ' 字符，已截断"' : '';
          return '<span class="' + cls + '"' + ttl + '>' + esc(t.name) + tail + '</span>';
        }).join('') + '</div>';
      }
      var reasonHtml = '';
      if (m.reasoning) {
        var rLen = m.reasoning.length;
        var rLabel = '思考过程（' + (m.streaming && !m.text ? '生成中… ' : '') + rLen + ' 字）';
        var isOpenAttr = m.reasonUserSet ? !!m.reasonOpen : (m.streaming && !m.text);
        reasonHtml = '<details class="ai-reason" data-midx="' + idx + '"' + (isOpenAttr ? ' open' : '') + '>' +
          '<summary>' + esc(rLabel) + '</summary>' +
          '<div class="ai-reason-body">' + esc(m.reasoning) + '</div></details>';
      }
      var statusHtml = m.statusText ? '<div class="ai-retry">' + esc(m.statusText) + '</div>' : '';
      var noteHtml = m.note ? '<div class="ai-note">' + esc(m.note) + '</div>' : '';
      var bodyHtml = m.text ? renderMarkdown(m.text) : (m.streaming ? '<p class="ai-p ai-wait">' + (m.reasoning ? '正在整理结论…' : '正在读取盘面并生成…') + '</p>' : '');
      var errHtml = '';
      if (m.error || m.truncated) {
        errHtml = '<div class="ai-err">' +
          (m.error ? '<span>' + esc(m.error) + '</span>' : '') +
          (m.truncated ? '<button type="button" class="ai-hbtn ai-cont-btn" data-aiaction="continue">继续生成</button>' : '') +
        '</div>';
      }
      return '<div class="ai-msg ai-msg-ai">' + toolsHtml + noteHtml + reasonHtml + statusHtml + '<div class="ai-body">' + bodyHtml + errHtml + '</div></div>';
    }).join('');
    els.list.scrollTop = els.list.scrollHeight;
  }

  function fillCfgForm(cfg) {
    if (!els) return;
    var P = getProviders();
    els.cfgPreset.innerHTML = (P ? P.PRESETS : []).map(function (p) {
      return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>';
    }).join('');
    els.cfgPreset.value = cfg.preset;
    els.cfgProto.value = cfg.protocol;
    els.cfgBase.value = cfg.baseUrl;
    els.cfgKey.value = cfg.apiKey;
    els.cfgModel.value = cfg.model;
    if (els.cfgThink) els.cfgThink.value = cfg.thinkingEffort || 'auto';
    if (els.cfgMaxTok) els.cfgMaxTok.value = String(cfg.maxTokens || 8192);
    var preset = P ? P.presetById(cfg.preset) : null;
    els.cfgHint.textContent = preset && preset.note ? preset.note : '';
    var hints = (preset && Array.isArray(preset.modelsHint)) ? preset.modelsHint : [];
    els.cfgModelList.innerHTML = hints.map(function (m) {
      return '<option value="' + esc(m) + '"></option>';
    }).join('');
  }

  function readCfgForm() {
    var P = getProviders();
    var preset = P ? P.presetById(els.cfgPreset.value) : null;
    var prev = loadCfg();
    return P.normalizeCfg({
      preset: els.cfgPreset.value,
      protocol: els.cfgProto.value,
      baseUrl: els.cfgBase.value.trim(),
      apiKey: els.cfgKey.value.trim(),
      model: els.cfgModel.value.trim(),
      authMode: preset ? preset.authMode : 'bearer',
      extraHeaders: preset ? preset.extraHeaders : {},
      includeScreen: prev.includeScreen,
      includeImage: prev.includeImage,
      enableTools: prev.enableTools,
      thinkingEffort: els.cfgThink ? els.cfgThink.value : (prev.thinkingEffort || 'auto'),
      maxTokens: els.cfgMaxTok ? Number(els.cfgMaxTok.value) : (prev.maxTokens || 8192),
      tokenBudget: prev.tokenBudget,
      tokenBudgetMode: prev.tokenBudgetMode || 'auto',
    });
  }

  function setCfgOpen(openFlag) {
    cfgOpen = !!openFlag;
    if (!els) return;
    els.cfgPanel.hidden = !cfgOpen;
    if (cfgOpen) fillCfgForm(loadCfg());
    updateHeader();
  }

  function setBusy(on) {
    busy = !!on;
    if (els) {
      els.send.textContent = on ? '停止' : '发送';
      els.send.classList.toggle('stopping', on);
    }
    if (orbBtn) orbBtn.classList.toggle('busy', busy);
  }

  function refreshLiveViewUi() {
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(function () {
      liveTimer = null;
      if (isOpen) {
        updateHeader();
        renderQuickPrompts();
      }
    }, 120);
  }

  function bindLiveViewEvents() {
    if (liveSubBound) return;
    liveSubBound = true;
    if (global.Bus && typeof global.Bus.on === 'function') {
      global.Bus.on('tab', refreshLiveViewUi);
      global.Bus.on('symbol:open', refreshLiveViewUi);
    }
    global.addEventListener('hashchange', refreshLiveViewUi);
    global.addEventListener('resize', function () {
      if (orbWrap) applyOrbPos(storeGet(ORB_KEY, null));
      if (drawer && isOpen) applyWinPos(storeGet(WIN_KEY, null));
    });
  }

  async function doCompact() {
    var H = getHarness();
    if (!H || !session) return;
    ensureSessionsLoaded();
    if (busy) {
      uiMsgs.push({ role: 'system', text: '正在生成回复，请先停止或等待完成后再压缩。' });
      renderMessages();
      return;
    }
    var cfg = loadCfg();
    var res = await H.compactConversation(session, cfg, { keepRecent: 4 });
    if (res.compacted) {
      uiMsgs.push({
        role: 'compaction',
        summary: res.summary || '',
        usedLlm: !!res.usedLlm,
        droppedCount: res.droppedCount || 0,
        at: new Date().toISOString(),
      });
    } else {
      uiMsgs.push({ role: 'system', text: '当前对话较短，无需压缩。' });
    }
    saveChat();
    updateHeader();
    renderMessages();
  }

  async function sendMessage(rawText, sendOpts) {
    if (busy) {
      if (abortCtl) abortCtl.abort();
      return;
    }
    var text = String(rawText || '').trim();
    if (!text) return;
    if (text === '/compact') {
      if (els) els.input.value = '';
      await doCompact();
      return;
    }
    ensureSessionsLoaded();
    var cfg = loadCfg();
    if (!isConfigured(cfg)) {
      pendingPromptText = text;
      setCfgOpen(true);
      updatePendingCopyUi();
      if (els) els.cfgStatus.textContent = (!cfg.baseUrl || !cfg.model)
        ? '请先填写 Base URL 与模型名称并保存；也可以直接点上方按钮复制「当前盘面 + 这个问题」。'
        : '没配 API Key 也能用：点上方按钮复制「当前盘面 + 这个问题」去问外部 AI，或填 Key 后保存。';
      return;
    }
    pendingPromptText = '';
    updatePendingCopyUi();

    var H = getHarness();
    if (!H) return;
    if (!session) session = H.createSession();

    if (els) els.input.value = '';
    var skipContext = !!(sendOpts && sendOpts.skipSnapshot);
    var snap = (cfg.includeScreen && !skipContext) ? currentSnapshot() : null;
    // 立即同步一份最新的盘面视野到 /_desktop/live-view，确保模型随即调用 get_live_view 时不会读到旧缓存
    if (snap && global.ScreenSnapshot && typeof global.ScreenSnapshot.syncToLocal === 'function') {
      await Promise.race([
        Promise.resolve(global.ScreenSnapshot.syncToLocal(snap, { immediate: true })),
        new Promise(function (resolve) { setTimeout(resolve, 400); }),
      ]);
    }
    var image = null;
    if (cfg.includeImage && !skipContext && global.AppNav && typeof global.AppNav.captureChartImage === 'function') {
      image = global.AppNav.captureChartImage();
    }

    maybeAutoTitle(text, snap);
    if (els && els.sessSelect) renderSessionSelect();

    uiMsgs.push({ role: 'user', text: text });
    var aiMsg = { role: 'assistant', text: '', reasoning: '', tools: [], streaming: true, error: '', statusText: '', truncated: false };
    uiMsgs.push(aiMsg);
    renderMessages();
    setBusy(true);
    var myCtl = new AbortController();
    abortCtl = myCtl;
    var turnId = activeSessionId;
    var turnSession = session;
    var turnUiMsgs = uiMsgs;
    var myTurnSeq = ++turnSeq;

    var flushQueued = false;
    var scheduleRender = function () {
      if (turnId !== activeSessionId) return;
      if (flushQueued) return;
      flushQueued = true;
      (global.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); })(function () {
        flushQueued = false;
        renderMessages();
      });
    };

    try {
      var turnRes = await H.runTurn(turnSession, text, {
        cfg: cfg,
        snapshot: snap,
        image: image,
        signal: myCtl.signal,
        onReasoning: function (delta) {
          if (aiMsg.statusText) aiMsg.statusText = '';
          aiMsg.reasoning += delta;
          scheduleRender();
        },
        onText: function (delta) {
          if (aiMsg.statusText) aiMsg.statusText = '';
          aiMsg.text += delta;
          scheduleRender();
        },
        onRetry: function (ev) {
          var sec = (Number(ev && ev.delayMs) || 0) / 1000;
          aiMsg.statusText = '上游限流/波动（' + ((ev && ev.status) || '网络') + '），' +
            sec.toFixed(1) + 's 后重试（' + ((ev && ev.attempt) || 1) + '/' + ((ev && ev.maxRetries) || 0) + '）…';
          scheduleRender();
        },
        onDoomLoop: function (toolName) {
          aiMsg.note = '已触发死循环熔断保护：连续重复调用 ' + toolName + '，改为直接总结。';
          aiMsg.tools.push({ name: toolName, isError: true, truncated: false });
          scheduleRender();
        },
        onToolStart: function (name) {
          aiMsg.tools.push({ name: name, isError: false, truncated: false });
          scheduleRender();
        },
        onToolEnd: function (name, args, out) {
          for (var i = aiMsg.tools.length - 1; i >= 0; i--) {
            if (aiMsg.tools[i].name === name && aiMsg.tools[i].ms === undefined) {
              aiMsg.tools[i].ms = out.durationMs;
              aiMsg.tools[i].isError = !!out.isError;
              aiMsg.tools[i].truncated = !!out.truncated;
              aiMsg.tools[i].rawChars = out.rawChars;
              break;
            }
          }
          scheduleRender();
        },
        onContextUpdate: function (st) {
          if (turnId === activeSessionId) updateTokenMeter(st.estimatedTokens, st.budget, st.compacted);
        },
        onCompact: function (cRes) {
          var idx = turnUiMsgs.indexOf(aiMsg);
          var compMsg = {
            role: 'compaction',
            summary: (cRes && cRes.summary) || '',
            usedLlm: !!(cRes && cRes.usedLlm),
            droppedCount: (cRes && cRes.droppedCount) || 0,
            at: new Date().toISOString(),
            auto: true,
          };
          if (idx >= 0) turnUiMsgs.splice(idx, 0, compMsg);
          else turnUiMsgs.push(compMsg);
          if (turnId === activeSessionId) scheduleRender();
        },
      });
      aiMsg.streaming = false;
      aiMsg.statusText = '';
      if (turnRes && turnRes.thinkingFallbackNote) {
        aiMsg.note = aiMsg.note ? (aiMsg.note + ' ' + turnRes.thinkingFallbackNote) : turnRes.thinkingFallbackNote;
      }
      if (turnRes && turnRes.truncated) {
        aiMsg.truncated = true;
        aiMsg.error = '输出达到上限而被截断（可在设置调高「最大输出」或调低「思考强度」，或点击「继续生成」）。';
      }
      if (turnRes && turnRes.doomLoopTriggered && !aiMsg.note) {
        aiMsg.note = '已触发死循环熔断保护，已改为基于已有事实总结。';
      }
      if (turnRes && turnRes.toolStepsExhausted && !aiMsg.note) {
        aiMsg.note = '已达本轮工具调用上限，已基于已获取数据直接汇总。';
      }
      if (!aiMsg.text && !aiMsg.error) {
        aiMsg.truncated = true;
        aiMsg.error = (turnRes && turnRes.toolStepsExhausted)
          ? '工具调用达到上限且模型未输出总结，请点击「继续生成」基于已获取数据完成汇总。'
          : '模型未输出正文内容，可点击「继续生成」重试。';
      }
    } catch (e) {
      aiMsg.streaming = false;
      aiMsg.statusText = '';
      if (e && e.name === 'AbortError') {
        aiMsg.error = '已停止生成。';
        if (aiMsg.text || aiMsg.reasoning) {
          var lastMsg = turnSession.messages[turnSession.messages.length - 1];
          var sameAsLast = lastMsg && lastMsg.role === 'assistant' &&
            String(lastMsg.content || '') === String(aiMsg.text || '');
          if (!sameAsLast) {
            turnSession.messages.push({
              role: 'assistant',
              content: aiMsg.text,
              reasoning: aiMsg.reasoning,
              aborted: true,
              at: new Date().toISOString(),
            });
          }
        }
      } else {
        aiMsg.error = '请求失败：' + String((e && e.message) || e);
      }
    } finally {
      if (abortCtl === myCtl) {
        abortCtl = null;
        setBusy(false);
      }
      if (turnId === activeSessionId && myTurnSeq === turnSeq) {
        updateHeader();
        renderMessages();
      }
      if (turnId === activeSessionId) saveChat();
      else writeSessionSnapshot(turnId, turnSession, turnUiMsgs);
    }
  }

  function interpretCurrentPage(customPrompt) {
    open({});
    var cfg = loadCfg();
    if (!isConfigured(cfg)) {
      setCfgOpen(true);
      if (els) els.cfgStatus.textContent = '请先填写 API Key 并保存配置，然后点击「解读本页」。';
      return;
    }
    var prompt = String(customPrompt || '').trim() || quickPromptsFor(currentSnapshot())[0];
    setCfgOpen(false);
    sendMessage(prompt);
  }

  function bindDrag(handleEl, targetEl, storeKey, onClickNoDrag, ignoreSelector) {
    var dragging = false;
    var moved = false;
    var startX = 0;
    var startY = 0;
    var origL = 0;
    var origT = 0;
    var ptrId = null;

    handleEl.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      if (ignoreSelector && e.target.closest(ignoreSelector)) return;
      if (targetEl === drawer && isMobile()) return;
      ptrId = e.pointerId;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      var rect = targetEl.getBoundingClientRect();
      origL = rect.left;
      origT = rect.top;
      if (handleEl.setPointerCapture) {
        try { handleEl.setPointerCapture(ptrId); } catch (err) { /* ignore */ }
      }
    });

    handleEl.addEventListener('pointermove', function (e) {
      if (!dragging || e.pointerId !== ptrId) return;
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      targetEl.classList.add('dragging');
      var rect = targetEl.getBoundingClientRect();
      var p = clampPos(origL + dx, origT + dy, rect.width || 48, rect.height || 48);
      targetEl.style.left = p.left + 'px';
      targetEl.style.top = p.top + 'px';
      targetEl.style.right = 'auto';
      targetEl.style.bottom = 'auto';
    });

    var endDrag = function (e) {
      if (!dragging || (ptrId !== null && e.pointerId !== ptrId)) return;
      dragging = false;
      targetEl.classList.remove('dragging');
      if (handleEl.releasePointerCapture) {
        try { handleEl.releasePointerCapture(ptrId); } catch (err) { /* ignore */ }
      }
      if (moved) {
        var r = targetEl.getBoundingClientRect();
        storeSet(storeKey, { left: Math.round(r.left), top: Math.round(r.top) });
      } else if (typeof onClickNoDrag === 'function') {
        onClickNoDrag();
      }
      ptrId = null;
    };
    handleEl.addEventListener('pointerup', endDrag);
    handleEl.addEventListener('pointercancel', endDrag);
  }

  function mountOrb() {
    if (orbWrap || typeof document === 'undefined' || !document.body) return;
    bindLiveViewEvents();
    orbWrap = document.createElement('div');
    orbWrap.className = 'ai-orb-wrap';
    orbWrap.id = 'aiOrbWrap';
    orbWrap.innerHTML =
      '<button type="button" class="ai-orb-act" id="aiOrbInterpret" title="立即拉取当前页面盘面并由 AI 解读">解读本页</button>' +
      '<button type="button" class="ai-orb" id="aiOrb" title="AI 盘面加速球（点击展开/收起，按住可拖动）" aria-label="AI 盘面加速球" aria-expanded="false">' +
        '<span class="ai-orb-dot" aria-hidden="true"></span>' +
        '<span class="ai-orb-txt">AI</span>' +
      '</button>';
    document.body.appendChild(orbWrap);
    orbBtn = orbWrap.querySelector('#aiOrb');
    var quickBtn = orbWrap.querySelector('#aiOrbInterpret');
    quickBtn.addEventListener('click', function () { interpretCurrentPage(); });
    bindDrag(orbBtn, orbWrap, ORB_KEY, toggle, null);
    applyOrbPos(storeGet(ORB_KEY, null));
    if (busy) orbBtn.classList.add('busy');
  }

  function showShortcutHint(text) {
    if (!els || !els.shortcutHint) return;
    els.shortcutHint.textContent = text;
    els.shortcutHint.classList.add('show');
    if (shortcutHintTimer) clearTimeout(shortcutHintTimer);
    shortcutHintTimer = setTimeout(function () {
      shortcutHintTimer = null;
      if (els && els.shortcutHint) els.shortcutHint.classList.remove('show');
    }, 1800);
  }

  function cycleThinkingEffort() {
    var cfg = loadCfg();
    var cur = cfg.thinkingEffort || 'auto';
    var idx = THINK_CYCLE.indexOf(cur);
    var next = THINK_CYCLE[(idx + 1) % THINK_CYCLE.length];
    cfg.thinkingEffort = next;
    saveCfg(cfg);
    if (els && els.thinkQuick) els.thinkQuick.value = next;
    if (els && els.cfgThink) els.cfgThink.value = next;
    showShortcutHint('思考档位：' + next + '（Alt+T 循环切换）');
  }

  function buildDom() {
    if (drawer) return;
    bindLiveViewEvents();
    drawer = document.createElement('aside');
    drawer.className = 'ai-drawer';
    drawer.id = 'aiDrawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'false');
    drawer.setAttribute('aria-label', 'AI 盘面助手');
    drawer.hidden = true;
    drawer.innerHTML =
      '<div class="ai-head" id="aiDragHead" title="按住标题栏可拖动悬浮窗">' +
        '<div class="ai-head-main">' +
          '<h2 class="ai-title">AI 盘面助手</h2>' +
          '<span class="ai-model-badge num" id="aiModelBadge">—</span>' +
        '</div>' +
        '<div class="ai-head-acts">' +
          '<span class="ai-meter num" id="aiTokenMeter" title="估算上下文 token 占用 / 压缩阈值">~0k / 16k</span>' +
          '<button type="button" class="ai-hbtn" data-aiaction="compact" title="压缩早期对话为 4 栏交接摘要（/compact）">压缩</button>' +
          '<button type="button" class="ai-hbtn" data-aiaction="clear" title="清空当前对话">清空</button>' +
          '<button type="button" class="ai-hbtn" id="aiCfgBtn" data-aiaction="cfg" aria-expanded="false" title="展开/收纳服务商配置">设置</button>' +
          '<button type="button" class="ai-hbtn" id="aiExpandBtn" data-aiaction="expand" title="切换加高视图">⤢</button>' +
          '<button type="button" class="ai-close" data-aiaction="close" aria-label="最小化到加速球" title="最小化到加速球">—</button>' +
        '</div>' +
      '</div>' +
      '<div class="ai-cfg" id="aiCfgPanel" hidden>' +
        '<div class="ai-cfg-grid">' +
          '<label class="ai-field"><span>服务商预设</span><select id="aiCfgPreset"></select></label>' +
          '<label class="ai-field"><span>协议</span><select id="aiCfgProto">' +
            '<option value="openai-chat">OpenAI Chat</option>' +
            '<option value="openai-responses">OpenAI Responses</option>' +
            '<option value="anthropic-messages">Anthropic Messages</option>' +
          '</select></label>' +
          '<label class="ai-field ai-field-full"><span>Base URL</span><input id="aiCfgBase" type="url" placeholder="https://opencode.ai/zen/go/v1"></label>' +
          '<label class="ai-field ai-field-full"><span>API Key（仅存本机浏览器，不进同步记录）</span>' +
            '<div class="ai-key-row"><input id="aiCfgKey" type="password" autocomplete="off" placeholder="sk-..."><button type="button" class="pill" data-aiaction="togglekey">显示</button></div>' +
          '</label>' +
          '<label class="ai-field ai-field-full"><span>模型名称</span><input id="aiCfgModel" type="text" list="aiCfgModelList" placeholder="claude-sonnet-4-6"><datalist id="aiCfgModelList"></datalist></label>' +
          '<label class="ai-field"><span>思考强度</span><select id="aiCfgThink">' +
            '<option value="auto">默认（自动）</option>' +
            '<option value="off">关闭思考</option>' +
            '<option value="low">低（快）</option>' +
            '<option value="medium">中（均衡）</option>' +
            '<option value="high">高（深度）</option>' +
          '</select></label>' +
          '<label class="ai-field"><span>最大输出</span><select id="aiCfgMaxTok">' +
            '<option value="4096">4096</option>' +
            '<option value="8192">8192（推荐）</option>' +
            '<option value="16384">16384</option>' +
            '<option value="32768">32768</option>' +
          '</select></label>' +
        '</div>' +
        '<p class="ai-cfg-hint" id="aiCfgHint"></p>' +
        '<div class="ai-cfg-acts">' +
          '<button type="button" class="pill" data-aiaction="models">拉取模型</button>' +
          '<button type="button" class="pill" data-aiaction="test">测试连接</button>' +
          '<button type="button" class="pill active" data-aiaction="savecfg">保存并收起</button>' +
        '</div>' +
        '<div class="ai-copy-pending-wrap" id="aiCopyPendingWrap" hidden>' +
          '<button type="button" class="pill active ai-copy-cta" data-aiaction="copy-pending">无 API Key？复制「当前盘面 + 这个问题」去问外部 AI</button>' +
        '</div>' +
        '<p class="ai-cfg-status" id="aiCfgStatus"></p>' +
      '</div>' +
      '<span class="ai-shortcut-hint" id="aiShortcutHint" aria-live="polite"></span>' +
      '<div class="ai-ctx-bar">' +
        '<div class="ai-sess-row">' +
          '<select id="aiSessSelect" class="ai-sel-sm ai-sess-sel" aria-label="切换对话会话"></select>' +
          '<button type="button" class="ai-hbtn" data-aiaction="newsession" title="新建空白会话">新会话</button>' +
        '</div>' +
        '<div class="ai-ctx-top">' +
          '<span class="ai-ctx-label" id="aiCtxLabel">当前视野：—</span>' +
          '<div class="ai-ctx-acts">' +
            '<button type="button" class="ai-hbtn" data-aiaction="copy" title="复制结构化盘面文本，免 API 粘贴到网页版 ChatGPT / Claude">复制盘面</button>' +
            '<button type="button" class="ai-interpret-btn" data-aiaction="interpret" title="立即读取当前页面盘面并解读">解读本页</button>' +
          '</div>' +
        '</div>' +
        '<div class="ai-ctx-opts">' +
          '<label class="ai-chk"><input type="checkbox" id="aiSwScreen">附带盘面</label>' +
          '<label class="ai-chk"><input type="checkbox" id="aiSwImage">K线截图</label>' +
          '<label class="ai-chk"><input type="checkbox" id="aiSwTools">调用工具</label>' +
          '<select id="aiThinkQuick" class="ai-sel-sm" aria-label="思考强度" title="切换模型思考模式与强度">' +
            '<option value="auto">思考: 默认</option>' +
            '<option value="off">思考: 关</option>' +
            '<option value="low">思考: 低</option>' +
            '<option value="medium">思考: 中</option>' +
            '<option value="high">思考: 高</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div class="ai-quick" id="aiQuick"></div>' +
      '<div class="ai-list" id="aiList"></div>' +
      '<div class="ai-foot">' +
        '<div class="ai-input-row">' +
          '<textarea id="aiInput" class="ai-input" rows="2" placeholder="问盘面、指标、事件或 /compact（Enter 发送）"></textarea>' +
          '<button type="button" class="ai-send" id="aiSend">发送</button>' +
        '</div>' +
        '<p class="ai-disc">基于当前盘面快照事实解读（DATA / CORRELATION / AI），不构成买卖建议。</p>' +
      '</div>';

    document.body.appendChild(drawer);

    els = {
      dragHead: drawer.querySelector('#aiDragHead'),
      modelBadge: drawer.querySelector('#aiModelBadge'),
      meter: drawer.querySelector('#aiTokenMeter'),
      cfgBtn: drawer.querySelector('#aiCfgBtn'),
      expandBtn: drawer.querySelector('#aiExpandBtn'),
      cfgPanel: drawer.querySelector('#aiCfgPanel'),
      cfgPreset: drawer.querySelector('#aiCfgPreset'),
      cfgProto: drawer.querySelector('#aiCfgProto'),
      cfgBase: drawer.querySelector('#aiCfgBase'),
      cfgKey: drawer.querySelector('#aiCfgKey'),
      cfgModel: drawer.querySelector('#aiCfgModel'),
      cfgModelList: drawer.querySelector('#aiCfgModelList'),
      cfgThink: drawer.querySelector('#aiCfgThink'),
      cfgMaxTok: drawer.querySelector('#aiCfgMaxTok'),
      cfgHint: drawer.querySelector('#aiCfgHint'),
      copyPendingWrap: drawer.querySelector('#aiCopyPendingWrap'),
      cfgStatus: drawer.querySelector('#aiCfgStatus'),
      ctxLabel: drawer.querySelector('#aiCtxLabel'),
      sessSelect: drawer.querySelector('#aiSessSelect'),
      shortcutHint: drawer.querySelector('#aiShortcutHint'),
      swScreen: drawer.querySelector('#aiSwScreen'),
      swImage: drawer.querySelector('#aiSwImage'),
      swTools: drawer.querySelector('#aiSwTools'),
      thinkQuick: drawer.querySelector('#aiThinkQuick'),
      quick: drawer.querySelector('#aiQuick'),
      list: drawer.querySelector('#aiList'),
      input: drawer.querySelector('#aiInput'),
      send: drawer.querySelector('#aiSend'),
    };

    bindDrag(els.dragHead, drawer, WIN_KEY, null, '.ai-head-acts, button, input, select');

    drawer.addEventListener('click', async function (e) {
      var promptBtn = e.target.closest('[data-aiprompt]');
      if (promptBtn) { sendMessage(promptBtn.dataset.aiprompt); return; }
      var actBtn = e.target.closest('[data-aiaction]');
      if (!actBtn) return;
      var act = actBtn.dataset.aiaction;
      if (act === 'close') close();
      else if (act === 'expand') {
        expanded = !expanded;
        drawer.classList.toggle('expanded', expanded);
        updateHeader();
        applyWinPos(storeGet(WIN_KEY, null));
      } else if (act === 'cfg') {
        setCfgOpen(!cfgOpen);
      } else if (act === 'interpret') {
        interpretCurrentPage();
      } else if (act === 'togglekey') {
        var show = els.cfgKey.type === 'password';
        els.cfgKey.type = show ? 'text' : 'password';
        actBtn.textContent = show ? '隐藏' : '显示';
      } else if (act === 'savecfg') {
        var nextCfg = readCfgForm();
        saveCfg(nextCfg);
        if (isConfigured(nextCfg)) pendingPromptText = '';
        setCfgOpen(false);
        updatePendingCopyUi();
        els.cfgStatus.textContent = '';
        uiMsgs.push({ role: 'system', text: '已保存配置并收纳设置面板（密钥仅存本机浏览器）。' });
        renderMessages();
      } else if (act === 'models') {
        var mCfg = readCfgForm();
        saveCfg(mCfg);
        els.cfgStatus.textContent = '正在拉取模型列表…';
        try {
          var ids = await getProviders().fetchModels(mCfg);
          els.cfgModelList.innerHTML = ids.map(function (id) { return '<option value="' + esc(id) + '"></option>'; }).join('');
          els.cfgStatus.textContent = '已拉取 ' + ids.length + ' 个可用模型。';
        } catch (err) {
          els.cfgStatus.textContent = String((err && err.message) || err);
        }
      } else if (act === 'test') {
        var tCfg = readCfgForm();
        saveCfg(tCfg);
        els.cfgStatus.textContent = '正在测试连接…';
        try {
          var r = await getProviders().streamChat(tCfg, {
            system: '请仅回复 OK',
            messages: [{ role: 'user', content: 'ping' }],
            tools: [],
            maxTokens: 16,
            disableThinking: true,
          }, {});
          els.cfgStatus.textContent = '连接正常：' + String((r && r.text) || 'OK').slice(0, 40);
        } catch (err) {
          els.cfgStatus.textContent = '连接失败：' + String((err && err.message) || err);
        }
      } else if (act === 'compact') {
        await doCompact();
      } else if (act === 'continue') {
        sendMessage('请紧接上一条未完成的输出继续补完，不要重复已输出内容。', { skipSnapshot: true });
      } else if (act === 'newsession') {
        ensureSessionsLoaded();
        createNewSession();
      } else if (act === 'clear') {
        ensureSessionsLoaded();
        abortIfBusy();
        if (sessionsState && sessionsState.byId && sessionsState.byId[activeSessionId]) {
          sessionsState.byId[activeSessionId].title = '新对话';
        }
        session = getHarness() ? getHarness().createSession() : { messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 };
        session.title = '新对话';
        uiMsgs = [];
        saveChat();
        updateHeader();
        renderMessages();
      } else if (act === 'copy') {
        var txt = buildCopyPrompt();
        copyPromptToClipboard(txt, actBtn, '复制盘面', '已复制');
      } else if (act === 'copy-beginner') {
        var bq = (els && els.input && els.input.value) ? els.input.value.trim() : '';
        var bTxt = buildCopyPrompt(bq ? { question: bq } : {});
        copyPromptToClipboard(bTxt, actBtn, '没 Key？一键复制盘面去问豆包 / DeepSeek', '已复制，去粘贴');
      } else if (act === 'copy-pending') {
        var pq = pendingPromptText || ((els && els.input && els.input.value) ? els.input.value.trim() : '');
        var pTxt = buildCopyPrompt(pq ? { question: pq } : {});
        copyPromptToClipboard(pTxt, actBtn, '无 API Key？复制「当前盘面 + 这个问题」去问外部 AI', '已复制，去粘贴');
      }
    });

    els.cfgPreset.addEventListener('change', function () {
      var P = getProviders();
      var p = P ? P.presetById(els.cfgPreset.value) : null;
      if (!p) return;
      els.cfgProto.value = p.protocol;
      els.cfgBase.value = p.baseUrl;
      els.cfgModel.value = p.defaultModel || '';
      els.cfgHint.textContent = p.note || '';
      els.cfgModelList.innerHTML = (p.modelsHint || []).map(function (m) {
        return '<option value="' + esc(m) + '"></option>';
      }).join('');
      els.cfgStatus.textContent = '';
    });

    var bindToggle = function (node, key) {
      node.addEventListener('change', function () {
        var cfg = loadCfg();
        cfg[key] = !!node.checked;
        saveCfg(cfg);
      });
    };
    bindToggle(els.swScreen, 'includeScreen');
    bindToggle(els.swImage, 'includeImage');
    bindToggle(els.swTools, 'enableTools');
    if (els.sessSelect) {
      els.sessSelect.addEventListener('change', function () {
        var id = els.sessSelect.value;
        if (id && id !== activeSessionId) switchSession(id);
      });
    }
    if (els.thinkQuick) {
      els.thinkQuick.addEventListener('change', function () {
        var cfg = loadCfg();
        cfg.thinkingEffort = els.thinkQuick.value;
        saveCfg(cfg);
        if (els.cfgThink) els.cfgThink.value = cfg.thinkingEffort;
      });
    }
    if (els.list) {
      els.list.addEventListener('toggle', function (e) {
        var dt = e.target;
        if (!dt || !dt.classList || !dt.classList.contains('ai-reason')) return;
        var idx = Number(dt.dataset.midx);
        if (Number.isInteger(idx) && uiMsgs[idx]) {
          uiMsgs[idx].reasonUserSet = true;
          uiMsgs[idx].reasonOpen = !!dt.open;
        }
      }, true);
    }

    els.send.addEventListener('click', function () { sendMessage(els.input.value); });
    els.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendMessage(els.input.value);
      }
    });

    document.addEventListener('keydown', function (e) {
      if (!isOpen) return;
      if (e.key === 'Escape') { close(); return; }
      var isT = e.key === 't' || e.key === 'T' || e.code === 'KeyT';
      if (e.altKey && !e.ctrlKey && !e.metaKey && isT) {
        e.preventDefault();
        cycleThinkingEffort();
      }
    });
  }

  function open(opts) {
    mountOrb();
    buildDom();
    ensureSessionsLoaded();
    renderSessionSelect();
    lastFocus = document.activeElement;
    drawer.hidden = false;
    isOpen = true;
    applyWinPos(storeGet(WIN_KEY, null));
    if (opts && opts.openConfig) setCfgOpen(true);
    else setCfgOpen(false);
    updatePendingCopyUi();
    updateHeader();
    renderQuickPrompts();
    renderMessages();
    if (opts && opts.autoInterpret) {
      interpretCurrentPage(opts.prompt);
      return;
    }
    if (opts && opts.prompt) {
      els.input.value = String(opts.prompt);
      if (opts.autoSend) sendMessage(opts.prompt);
    }
    if (els.input && els.input.focus) {
      try { els.input.focus({ preventScroll: true }); } catch (e) { els.input.focus(); }
    }
  }

  function close() {
    if (!drawer || !isOpen) return;
    isOpen = false;
    drawer.hidden = true;
    if (orbBtn) orbBtn.setAttribute('aria-expanded', 'false');
    if (lastFocus && lastFocus.focus) {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function askWithContext(prompt, opts) {
    var q = String(prompt || '').trim();
    var o = opts || {};
    var cfg = loadCfg();
    if (isConfigured(cfg) && o.autoSend !== false) {
      pendingPromptText = '';
      open({ prompt: q, autoSend: true });
      return;
    }
    pendingPromptText = q;
    open({ openConfig: !isConfigured(cfg) });
    if (els && els.input && q) els.input.value = q;
    updatePendingCopyUi();
    if (!isConfigured(cfg) && els && els.cfgStatus) {
      els.cfgStatus.textContent = '还没配置 API Key？点上方按钮复制「当前盘面 + 这个问题」直接粘贴到豆包 / DeepSeek，或填 Key 后保存。';
    }
  }

  function toggle() {
    if (isOpen) close();
    else open({});
  }

  global.AiDrawer = {
    open: open,
    close: close,
    toggle: toggle,
    mountOrb: mountOrb,
    interpretCurrentPage: interpretCurrentPage,
    askWithContext: askWithContext,
    buildCopyPrompt: buildCopyPrompt,
    refreshContext: refreshLiveViewUi,
    isOpen: function () { return isOpen; },
    CFG_KEY: CFG_KEY,
    CHAT_KEY: CHAT_KEY,
    WIN_KEY: WIN_KEY,
    ORB_KEY: ORB_KEY,
    SESSIONS_KEY: SESSIONS_KEY,
    cycleThinkingEffort: cycleThinkingEffort,
  };
})(typeof window !== 'undefined' ? window : globalThis);
