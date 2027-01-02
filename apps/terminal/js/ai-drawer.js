/* ai-drawer.js —— 停靠式 AI 盘面助手（OpenBB 侧栏 × OpenCode Harness，零依赖）
 * 支持 BYOK 多厂商接入（OpenCode Go / OpenCode Zen / Command Code / OpenAI / Anthropic /
 * Gemini / DeepSeek / OpenRouter / 智谱 GLM / 硅基流动 / 百炼 / Ollama / 自定义）。
 * 密钥与分厂商配置仅存本机 localStorage（gfd_aiCfgV1 / gfd_aiProfilesV1），
 * Store.exportAllRecords() 已显式排除，不上传、不同步。
 */
(function (global) {
  'use strict';

  var CFG_KEY = 'aiCfgV1';
  var CHAT_KEY = 'aiChatV1';
  var WIN_KEY = 'aiWinV1';
  var ORB_KEY = 'aiOrbV1';
  var SESSIONS_KEY = 'aiSessionsV1';
  var DOCK_KEY = 'aiDockV1';
  var PROFILES_KEY = 'aiProfilesV1';
  var MAX_SESSIONS = 8;
  var THINK_CYCLE = ['auto', 'low', 'medium', 'high', 'off'];
  var SLASH_CMDS = [
    { cmd: '/explain', label: '解读当前盘面', desc: '基于实时视野与指标拆解' },
    { cmd: '/compact', label: '压缩对话', desc: '折叠早期对话为 4 栏摘要' },
    { cmd: '/model', label: '切换模型 / 服务商', desc: '打开供应商与模型面板' },
    { cmd: '/new', label: '新建会话', desc: '开启空白分析对话' },
    { cmd: '/clear', label: '清空对话', desc: '清空当前会话记录' },
    { cmd: '/copy', label: '复制盘面', desc: '免 Key 复制给外部 AI' },
  ];
  var PROVIDER_GROUPS = [
    { label: '网关聚合', ids: ['opencode-go', 'opencode-zen', 'command-code', 'openrouter'] },
    { label: '国产直连', ids: ['deepseek', 'zhipu', 'siliconflow', 'dashscope'] },
    { label: '国际直连', ids: ['openai', 'anthropic', 'gemini'] },
    { label: '本地 / 自定义', ids: ['ollama', 'custom'] },
  ];
  var icSvg = function (body) {
    return '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  };
  var IC = {
    plus: icSvg('<path d="M12 5v14M5 12h14"/>'),
    compact: icSvg('<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>'),
    trash: icSvg('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>'),
    expand: icSvg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
    shrink: icSvg('<path d="M4 14h6v6M20 10h-6V4M10 14l-6 6M14 10l6-6"/>'),
    sliders: icSvg('<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3"/><circle cx="12" cy="4" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="14" cy="20" r="2"/>'),
    close: icSvg('<path d="M18 6 6 18M6 6l12 12"/>'),
    send: icSvg('<path d="M22 2 11 13M22 2l-7 20-4-9-9-4Z"/>'),
    stop: icSvg('<rect x="6" y="6" width="12" height="12" rx="1"/>'),
    copy: icSvg('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
    check: icSvg('<path d="M20 6 9 17l-5-5"/>'),
    spin: '<svg class="ui-ic ai-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>',
    xCircle: icSvg('<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>'),
    arrowRight: icSvg('<path d="M5 12h14m-6-6 6 6-6 6"/>'),
  };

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
  var closeTimer = 0;
  var pendingPromptText = '';
  var slashIdx = 0;
  var slashItems = [];
  var fetchedModelsMap = {};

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

  function loadProfiles() {
    var p = storeGet(PROFILES_KEY, null);
    return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
  }
  function saveProfile(cfg) {
    if (!cfg || !cfg.preset) return;
    var map = loadProfiles();
    map[cfg.preset] = {
      protocol: cfg.protocol,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      authMode: cfg.authMode,
      extraHeaders: cfg.extraHeaders,
    };
    storeSet(PROFILES_KEY, map);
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
  function saveCfg(cfg) {
    storeSet(CFG_KEY, cfg);
    saveProfile(cfg);
  }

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
      renderMessages(true);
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

  function applyDockWidth() {
    if (!drawer) return;
    if (isMobile() || expanded) {
      drawer.style.width = '';
      return;
    }
    var saved = storeGet(DOCK_KEY, null);
    var w = saved && Number.isFinite(Number(saved.width)) ? Number(saved.width) : 420;
    w = Math.max(340, Math.min(720, Math.round(w)));
    drawer.style.width = w + 'px';
  }

  /* 安全轻量 Markdown 渲染（先全量转义防 XSS，支持表格 / 代码块 / 引用 / 有序与无序列表） */
  function renderMarkdown(raw) {
    var src = esc(raw == null ? '' : raw);
    var lines = src.split(/\r?\n/);
    var out = [];
    var inList = '';
    var inCode = false;
    var codeBuf = [];
    var tableRows = [];

    var closeList = function () {
      if (inList) { out.push('</' + inList + '>'); inList = ''; }
    };
    var flushTable = function () {
      if (!tableRows.length) return;
      var html = '<div class="ai-table-wrap"><table class="ai-table">';
      var head = tableRows[0];
      var startBody = 1;
      if (tableRows.length > 1 && /^[\s|:-]+$/.test(tableRows[1])) startBody = 2;
      var splitCells = function (row) {
        return row.replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return inline(c.trim()); });
      };
      html += '<thead><tr>' + splitCells(head).map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr></thead>';
      if (startBody < tableRows.length) {
        html += '<tbody>';
        for (var r = startBody; r < tableRows.length; r++) {
          html += '<tr>' + splitCells(tableRows[r]).map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>';
        }
        html += '</tbody>';
      }
      html += '</table></div>';
      out.push(html);
      tableRows = [];
    };
    var inline = function (line) {
      return line
        .replace(/`([^`]+)`/g, '<code class="ai-code">$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    };

    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (/^```/.test(ln.trim())) {
        closeList();
        flushTable();
        if (inCode) {
          out.push('<pre class="ai-pre"><code>' + codeBuf.join('\n') + '</code></pre>');
          codeBuf = [];
          inCode = false;
        } else {
          inCode = true;
        }
        continue;
      }
      if (inCode) { codeBuf.push(ln); continue; }
      if (/^\|.+\|$/.test(ln.trim())) {
        closeList();
        tableRows.push(ln.trim());
        continue;
      }
      flushTable();
      if (!ln.trim()) { closeList(); continue; }
      if (/^###\s+/.test(ln)) { closeList(); out.push('<h4 class="ai-h">' + inline(ln.replace(/^###\s+/, '')) + '</h4>'); continue; }
      if (/^##\s+/.test(ln)) { closeList(); out.push('<h3 class="ai-h">' + inline(ln.replace(/^##\s+/, '')) + '</h3>'); continue; }
      if (/^&gt;\s?/.test(ln)) { closeList(); out.push('<blockquote class="ai-bq">' + inline(ln.replace(/^&gt;\s?/, '')) + '</blockquote>'); continue; }
      if (/^[-*·]\s+/.test(ln)) {
        if (inList !== 'ul') { closeList(); out.push('<ul class="ai-ul">'); inList = 'ul'; }
        out.push('<li>' + inline(ln.replace(/^[-*·]\s+/, '')) + '</li>');
        continue;
      }
      if (/^\d+\.\s+/.test(ln)) {
        if (inList !== 'ol') { closeList(); out.push('<ol class="ai-ol">'); inList = 'ol'; }
        out.push('<li>' + inline(ln.replace(/^\d+\.\s+/, '')) + '</li>');
        continue;
      }
      closeList();
      out.push('<p class="ai-p">' + inline(ln) + '</p>');
    }
    if (inCode && codeBuf.length) {
      out.push('<pre class="ai-pre"><code>' + codeBuf.join('\n') + '</code></pre>');
    }
    flushTable();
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
      var origHtml = btnEl.innerHTML;
      var hasIcon = btnEl.classList && btnEl.classList.contains('ai-copy-msg');
      if (hasIcon) {
        btnEl.innerHTML = IC.check + '<span>' + esc(doneLabel || '已复制') + '</span>';
        if (btnEl.classList && btnEl.classList.add) btnEl.classList.add('is-copied');
      } else {
        btnEl.textContent = doneLabel || '已复制';
      }
      setTimeout(function () {
        if (hasIcon) {
          btnEl.innerHTML = origHtml;
          if (btnEl.classList && btnEl.classList.remove) btnEl.classList.remove('is-copied');
        } else {
          btnEl.textContent = orig;
        }
      }, 1600);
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
      els.expandBtn.innerHTML = expanded ? IC.shrink : IC.expand;
      els.expandBtn.title = expanded ? '恢复侧栏宽度' : '切换宽屏分析模式';
      els.expandBtn.setAttribute('aria-label', els.expandBtn.title);
    }
    if (orbBtn) orbBtn.setAttribute('aria-expanded', String(isOpen));
  }

  function renderQuickPrompts() {
    if (!els || !els.quick) return;
    var list = quickPromptsFor(currentSnapshot());
    els.quick.innerHTML = list.map(function (q) {
      return '<button type="button" class="ai-chip" data-aiprompt="' + esc(q) + '"><span class="ai-chip-txt">' + esc(q) + '</span>' + IC.arrowRight + '</button>';
    }).join('');
    els.quick.hidden = uiMsgs.length > 0;
  }

  function renderMessages(forceBottom) {
    if (!els || !els.list) return;
    var nearBottom = !!forceBottom || ((els.list.scrollHeight - els.list.scrollTop - els.list.clientHeight) < 88);
    if (els.quick) els.quick.hidden = uiMsgs.length > 0;
    if (!uiMsgs.length) {
      var cfg = loadCfg();
      var needKey = !isConfigured(cfg);
      els.list.innerHTML =
        '<div class="ai-empty">' +
          '<p class="ai-empty-t">把当前盘面交给 AI 用大白话拆解</p>' +
          '<p class="ai-empty-s">右侧停靠边栏可拖宽，切换标的或页面时自动同步视野；输入 / 呼出快捷命令；无 Key 也能一键复制盘面去问外部 AI。</p>' +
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
          var icon = t.ms === undefined ? IC.spin : (t.isError ? IC.xCircle : IC.check);
          var tail = (t.ms !== undefined ? ' · ' + t.ms + 'ms' : '') + (t.truncated ? ' · 截断' : '');
          var ttl = (t.truncated && t.rawChars) ? ' title="原始输出 ' + Number(t.rawChars) + ' 字符，已截断"' : '';
          return '<span class="' + cls + '"' + ttl + '>' + icon + '<span>' + esc(t.name) + tail + '</span></span>';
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
      var footHtml = (!m.streaming && m.text)
        ? '<div class="ai-msg-foot"><button type="button" class="ai-copy-msg" data-aicopymsg="' + idx + '">' + IC.copy + '<span>复制回答</span></button></div>'
        : '';
      return '<div class="ai-msg ai-msg-ai' + (m.streaming ? ' is-streaming' : '') + '">' + toolsHtml + noteHtml + reasonHtml + statusHtml + '<div class="ai-body">' + bodyHtml + errHtml + '</div>' + footHtml + '</div>';
    }).join('');
    if (nearBottom) els.list.scrollTop = els.list.scrollHeight;
  }

  function renderProviderPills(activeId) {
    if (!els || !els.providerPills) return;
    var P = getProviders();
    if (!P) return;
    var html = '';
    for (var g = 0; g < PROVIDER_GROUPS.length; g++) {
      var grp = PROVIDER_GROUPS[g];
      var items = grp.ids.map(function (id) { return P.presetById(id); }).filter(Boolean);
      if (!items.length) continue;
      html += '<div class="ai-prov-group-lbl">' + esc(grp.label) + '</div>';
      html += '<div class="ai-chip-grid">';
      for (var i = 0; i < items.length; i++) {
        var p = items[i];
        html += '<button type="button" class="ai-prov-chip' + (p.id === activeId ? ' active' : '') + '" data-aiprov="' + esc(p.id) + '">' + esc(p.name) + '</button>';
      }
      html += '</div>';
    }
    els.providerPills.innerHTML = html;
  }

  function renderModelChips(presetId, activeModel, extraIds) {
    if (!els || !els.modelChips) return;
    var P = getProviders();
    var preset = P ? P.presetById(presetId) : null;
    var list = [];
    var seen = {};
    var add = function (id) {
      var s = String(id || '').trim();
      if (!s || seen[s]) return;
      seen[s] = true;
      list.push(s);
    };
    if (Array.isArray(extraIds)) extraIds.forEach(add);
    else if (Array.isArray(fetchedModelsMap[presetId])) fetchedModelsMap[presetId].forEach(add);
    if (preset && Array.isArray(preset.modelsHint)) preset.modelsHint.forEach(add);
    if (activeModel) add(activeModel);
    if (!list.length) {
      els.modelChips.innerHTML = '';
      return;
    }
    els.modelChips.innerHTML = list.slice(0, 12).map(function (m) {
      return '<button type="button" class="ai-model-chip' + (m === activeModel ? ' active' : '') + '" data-aimodel="' + esc(m) + '">' + esc(m) + '</button>';
    }).join('');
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
    renderProviderPills(cfg.preset);
    renderModelChips(cfg.preset, cfg.model);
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

  function switchPresetInForm(nextPresetId) {
    var P = getProviders();
    var p = P ? P.presetById(nextPresetId) : null;
    if (!p || !els) return;
    // 切换服务商前先存下当前表单的配置档案（含 API Key）
    var curCfg = readCfgForm();
    if (curCfg && curCfg.preset) saveProfile(curCfg);
    var profiles = loadProfiles();
    var saved = profiles[p.id];
    els.cfgPreset.value = p.id;
    els.cfgProto.value = (saved && saved.protocol) || p.protocol;
    els.cfgBase.value = (saved && saved.baseUrl !== undefined && saved.baseUrl !== '') ? saved.baseUrl : p.baseUrl;
    els.cfgKey.value = (saved && saved.apiKey) || '';
    els.cfgModel.value = (saved && saved.model) || p.defaultModel || '';
    els.cfgHint.textContent = p.note || '';
    var hints = Array.isArray(p.modelsHint) ? p.modelsHint : [];
    els.cfgModelList.innerHTML = hints.map(function (m) {
      return '<option value="' + esc(m) + '"></option>';
    }).join('');
    els.cfgStatus.textContent = '';
    renderProviderPills(p.id);
    renderModelChips(p.id, els.cfgModel.value);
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
      els.send.innerHTML = on ? (IC.stop + '<span>停止</span>') : (IC.send + '<span>发送</span>');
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
      if (drawer && isOpen) applyDockWidth();
    });
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('keydown', function (e) {
        var isA = e.key === 'a' || e.key === 'A' || e.code === 'KeyA';
        if (e.altKey && !e.ctrlKey && !e.metaKey && isA) {
          e.preventDefault();
          toggle();
        }
      });
    }
  }

  function hideSlashMenu() {
    slashItems = [];
    slashIdx = 0;
    if (els && els.slashMenu) {
      els.slashMenu.hidden = true;
      els.slashMenu.innerHTML = '';
    }
  }

  function updateSlashMenu() {
    if (!els || !els.input || !els.slashMenu) return;
    var val = String(els.input.value || '');
    if (!val.startsWith('/') || val.indexOf('\n') >= 0 || val.indexOf(' ') >= 0) {
      hideSlashMenu();
      return;
    }
    var q = val.toLowerCase();
    var hits = SLASH_CMDS.filter(function (c) { return c.cmd.indexOf(q) === 0; });
    if (!hits.length) {
      hideSlashMenu();
      return;
    }
    slashItems = hits;
    if (slashIdx >= hits.length) slashIdx = 0;
    els.slashMenu.innerHTML = hits.map(function (c, i) {
      return '<button type="button" class="ai-slash-item' + (i === slashIdx ? ' sel' : '') + '" data-aislash="' + esc(c.cmd) + '">' +
        '<b>' + esc(c.cmd) + '</b><span>' + esc(c.label) + ' · ' + esc(c.desc) + '</span></button>';
    }).join('');
    els.slashMenu.hidden = false;
  }

  function autoGrowInput() {
    if (!els || !els.input || !els.input.style) return;
    els.input.style.height = 'auto';
    var h = els.input.scrollHeight || 44;
    els.input.style.height = Math.max(44, Math.min(160, h)) + 'px';
  }

  async function runSlashCommand(cmd) {
    hideSlashMenu();
    if (els && els.input) { els.input.value = ''; autoGrowInput(); }
    if (cmd === '/compact') { await doCompact(); return true; }
    if (cmd === '/model') { setCfgOpen(true); return true; }
    if (cmd === '/new') { ensureSessionsLoaded(); createNewSession(); return true; }
    if (cmd === '/clear') {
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
      return true;
    }
    if (cmd === '/copy') {
      var txt = buildCopyPrompt();
      copyPromptToClipboard(txt, null, '', '');
      showShortcutHint('已复制当前盘面（免 Key 粘贴给外部 AI）');
      return true;
    }
    if (cmd === '/explain') {
      interpretCurrentPage();
      return true;
    }
    return false;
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
    if (/^\/(compact|model|new|clear|copy|explain)$/.test(text)) {
      await runSlashCommand(text);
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

    if (els) { els.input.value = ''; autoGrowInput(); hideSlashMenu(); }
    var skipContext = !!(sendOpts && sendOpts.skipSnapshot);
    var snap = (cfg.includeScreen && !skipContext) ? currentSnapshot() : null;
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
    renderMessages(true);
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

  function bindResize(handleEl) {
    if (!handleEl || !handleEl.addEventListener) return;
    var resizing = false;
    var startX = 0;
    var startW = 420;
    var ptrId = null;
    handleEl.addEventListener('pointerdown', function (e) {
      if (isMobile() || (e.button !== undefined && e.button !== 0)) return;
      ptrId = e.pointerId;
      resizing = true;
      startX = e.clientX;
      var rect = drawer.getBoundingClientRect();
      startW = rect.width || 420;
      expanded = false;
      drawer.classList.remove('expanded');
      drawer.classList.add('resizing');
      if (handleEl.setPointerCapture) {
        try { handleEl.setPointerCapture(ptrId); } catch (err) { /* ignore */ }
      }
      e.preventDefault();
    });
    handleEl.addEventListener('pointermove', function (e) {
      if (!resizing || e.pointerId !== ptrId) return;
      var dx = startX - e.clientX;
      var w = Math.max(340, Math.min(720, Math.round(startW + dx)));
      drawer.style.width = w + 'px';
    });
    var endResize = function (e) {
      if (!resizing || (ptrId !== null && e.pointerId !== ptrId)) return;
      resizing = false;
      drawer.classList.remove('resizing');
      if (handleEl.releasePointerCapture) {
        try { handleEl.releasePointerCapture(ptrId); } catch (err) { /* ignore */ }
      }
      var r = drawer.getBoundingClientRect();
      if (r.width >= 340) storeSet(DOCK_KEY, { width: Math.round(r.width) });
      ptrId = null;
    };
    handleEl.addEventListener('pointerup', endResize);
    handleEl.addEventListener('pointercancel', endResize);
  }

  function mountOrb() {
    if (orbWrap || typeof document === 'undefined' || !document.body) return;
    bindLiveViewEvents();
    orbWrap = document.createElement('div');
    orbWrap.className = 'ai-orb-wrap';
    orbWrap.id = 'aiOrbWrap';
    orbWrap.innerHTML =
      '<button type="button" class="ai-orb-act" id="aiOrbInterpret" title="立即拉取当前页面盘面并由 AI 解读">解读本页</button>' +
      '<button type="button" class="ai-orb" id="aiOrb" title="AI 盘面助手（Alt+A 开关）" aria-label="AI 盘面助手" aria-expanded="false">' +
        '<span class="ai-orb-dot" aria-hidden="true"></span>' +
        '<span class="ai-orb-txt">AI 助手</span>' +
      '</button>';
    document.body.appendChild(orbWrap);
    orbBtn = orbWrap.querySelector('#aiOrb');
    var quickBtn = orbWrap.querySelector('#aiOrbInterpret');
    quickBtn.addEventListener('click', function () { interpretCurrentPage(); });
    orbBtn.addEventListener('click', toggle);
    if (busy) orbBtn.classList.add('busy');
    orbWrap.hidden = isOpen;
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
      '<div class="ai-resize-handle" id="aiResizeHandle" title="拖动调整侧栏宽度" aria-hidden="true"></div>' +
      '<div class="ai-head">' +
        '<div class="ai-sess-row">' +
          '<select id="aiSessSelect" class="ai-sess-sel" aria-label="切换对话会话"></select>' +
          '<button type="button" class="ai-hbtn ai-hbtn-ic" data-aiaction="newsession" title="新建空白会话" aria-label="新建空白会话">' + IC.plus + '</button>' +
        '</div>' +
        '<div class="ai-head-acts">' +
          '<button type="button" class="ai-hbtn ai-hbtn-ic" data-aiaction="compact" title="压缩早期对话为 4 栏摘要（/compact）" aria-label="压缩对话">' + IC.compact + '</button>' +
          '<button type="button" class="ai-hbtn ai-hbtn-ic" data-aiaction="clear" title="清空当前对话" aria-label="清空对话">' + IC.trash + '</button>' +
          '<button type="button" class="ai-hbtn ai-hbtn-ic" id="aiExpandBtn" data-aiaction="expand" title="切换宽屏分析模式" aria-label="切换宽屏分析模式">' + IC.expand + '</button>' +
          '<button type="button" class="ai-hbtn ai-hbtn-ic" id="aiCfgBtn" data-aiaction="cfg" aria-expanded="false" title="服务商与模型设置" aria-label="设置">' + IC.sliders + '</button>' +
          '<button type="button" class="ai-close ai-hbtn-ic" data-aiaction="close" aria-label="收起侧栏" title="收起侧栏（Alt+A）">' + IC.close + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="ai-cfg" id="aiCfgPanel" hidden>' +
        '<div class="ai-cfg-sec">' +
          '<div class="ai-cfg-sec-title"><span>选择服务商（切换自动记住各自 Key）</span><button type="button" class="ai-hbtn" data-aiaction="cfg">返回对话</button></div>' +
          '<div id="aiProviderPills"></div>' +
        '</div>' +
        '<div class="ai-cfg-sec">' +
          '<div class="ai-cfg-sec-title"><span>推荐 / 已拉取模型</span><button type="button" class="ai-hbtn" data-aiaction="models">拉取列表</button></div>' +
          '<div class="ai-chip-grid" id="aiModelChips"></div>' +
        '</div>' +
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
        '<div class="ai-copy-pending-wrap" id="aiCopyPendingWrap" hidden>' +
          '<button type="button" class="pill active ai-copy-cta" data-aiaction="copy-pending">无 API Key？复制「当前盘面 + 这个问题」去问外部 AI</button>' +
        '</div>' +
        '<div class="ai-cfg-acts">' +
          '<button type="button" class="pill" data-aiaction="test">测试连接</button>' +
          '<button type="button" class="pill active" data-aiaction="savecfg">保存并收起</button>' +
        '</div>' +
        '<p class="ai-cfg-status" id="aiCfgStatus"></p>' +
      '</div>' +
      '<div class="ai-list" id="aiList"></div>' +
      '<div class="ai-quick" id="aiQuick"></div>' +
      '<div class="ai-foot">' +
        '<span class="ai-shortcut-hint" id="aiShortcutHint" aria-live="polite"></span>' +
        '<div class="ai-slash-menu" id="aiSlashMenu" role="listbox" hidden></div>' +
        '<div class="ai-ctx-top">' +
          '<span class="ai-ctx-label" id="aiCtxLabel">当前视野：—</span>' +
          '<div class="ai-ctx-acts">' +
            '<button type="button" class="ai-hbtn" data-aiaction="copy" title="复制结构化盘面文本，免 API 粘贴到豆包 / DeepSeek / ChatGPT">复制盘面</button>' +
            '<button type="button" class="ai-interpret-btn" data-aiaction="interpret" title="立即读取当前页面盘面并解读">解读本页</button>' +
          '</div>' +
        '</div>' +
        '<div class="ai-composer">' +
          '<textarea id="aiInput" class="ai-input" rows="2" placeholder="问盘面、指标、事件，或输入 / 调出快捷命令…"></textarea>' +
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
          '<div class="ai-composer-foot">' +
            '<div class="ai-composer-meta">' +
              '<button type="button" class="ai-model-btn num" id="aiModelBadge" data-aiaction="cfg" title="点击切换服务商与模型">—</button>' +
              '<span class="ai-meter num" id="aiTokenMeter" title="估算上下文 token 占用 / 压缩阈值">~0k / 16k</span>' +
            '</div>' +
            '<button type="button" class="ai-send" id="aiSend">' + IC.send + '<span>发送</span></button>' +
          '</div>' +
        '</div>' +
        '<p class="ai-disc">基于当前盘面事实解读（DATA / CORRELATION / AI），不构成买卖建议。</p>' +
      '</div>';

    document.body.appendChild(drawer);

    els = {
      resizeHandle: drawer.querySelector('#aiResizeHandle'),
      modelBadge: drawer.querySelector('#aiModelBadge'),
      meter: drawer.querySelector('#aiTokenMeter'),
      cfgBtn: drawer.querySelector('#aiCfgBtn'),
      expandBtn: drawer.querySelector('#aiExpandBtn'),
      cfgPanel: drawer.querySelector('#aiCfgPanel'),
      providerPills: drawer.querySelector('#aiProviderPills'),
      modelChips: drawer.querySelector('#aiModelChips'),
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
      slashMenu: drawer.querySelector('#aiSlashMenu'),
      swScreen: drawer.querySelector('#aiSwScreen'),
      swImage: drawer.querySelector('#aiSwImage'),
      swTools: drawer.querySelector('#aiSwTools'),
      thinkQuick: drawer.querySelector('#aiThinkQuick'),
      quick: drawer.querySelector('#aiQuick'),
      list: drawer.querySelector('#aiList'),
      input: drawer.querySelector('#aiInput'),
      send: drawer.querySelector('#aiSend'),
    };

    bindResize(els.resizeHandle);

    drawer.addEventListener('click', async function (e) {
      var slashBtn = e.target.closest ? e.target.closest('[data-aislash]') : null;
      if (slashBtn) { await runSlashCommand(slashBtn.dataset.aislash); return; }
      var provBtn = e.target.closest ? e.target.closest('[data-aiprov]') : null;
      if (provBtn) { switchPresetInForm(provBtn.dataset.aiprov); return; }
      var modelBtn = e.target.closest ? e.target.closest('[data-aimodel]') : null;
      if (modelBtn) {
        els.cfgModel.value = modelBtn.dataset.aimodel;
        renderModelChips(els.cfgPreset.value, els.cfgModel.value);
        return;
      }
      var copyMsgBtn = e.target.closest ? e.target.closest('[data-aicopymsg]') : null;
      if (copyMsgBtn) {
        var mi = Number(copyMsgBtn.dataset.aicopymsg);
        if (Number.isInteger(mi) && uiMsgs[mi] && uiMsgs[mi].text) {
          copyPromptToClipboard(uiMsgs[mi].text, copyMsgBtn, '复制回答', '已复制');
        }
        return;
      }
      var promptBtn = e.target.closest ? e.target.closest('[data-aiprompt]') : null;
      if (promptBtn) { sendMessage(promptBtn.dataset.aiprompt); return; }
      var actBtn = e.target.closest ? e.target.closest('[data-aiaction]') : null;
      if (!actBtn) return;
      var act = actBtn.dataset.aiaction;
      if (act === 'close') close();
      else if (act === 'expand') {
        expanded = !expanded;
        drawer.classList.toggle('expanded', expanded);
        applyDockWidth();
        updateHeader();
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
          fetchedModelsMap[mCfg.preset] = ids;
          els.cfgModelList.innerHTML = ids.map(function (id) { return '<option value="' + esc(id) + '"></option>'; }).join('');
          renderModelChips(mCfg.preset, els.cfgModel.value, ids);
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
      switchPresetInForm(els.cfgPreset.value);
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
    els.input.addEventListener('input', function () {
      autoGrowInput();
      updateSlashMenu();
    });
    els.input.addEventListener('keydown', function (e) {
      if (slashItems.length && els.slashMenu && !els.slashMenu.hidden) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          slashIdx = (slashIdx + 1) % slashItems.length;
          updateSlashMenu();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          slashIdx = (slashIdx - 1 + slashItems.length) % slashItems.length;
          updateSlashMenu();
          return;
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault();
          var picked = slashItems[slashIdx];
          if (picked) runSlashCommand(picked.cmd);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          hideSlashMenu();
          return;
        }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendMessage(els.input.value);
      }
    });

    document.addEventListener('keydown', function (e) {
      if (!isOpen) return;
      if (e.key === 'Escape') {
        if (cfgOpen) { setCfgOpen(false); return; }
        close();
        return;
      }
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
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
    if (drawer.classList && drawer.classList.remove) drawer.classList.remove('is-closing');
    drawer.hidden = false;
    isOpen = true;
    if (orbWrap) orbWrap.hidden = true;
    applyDockWidth();
    if (opts && opts.openConfig) setCfgOpen(true);
    else setCfgOpen(false);
    updatePendingCopyUi();
    updateHeader();
    renderQuickPrompts();
    renderMessages(true);
    if (opts && opts.autoInterpret) {
      interpretCurrentPage(opts.prompt);
      return;
    }
    if (opts && opts.prompt) {
      els.input.value = String(opts.prompt);
      autoGrowInput();
      if (opts.autoSend) sendMessage(opts.prompt);
    }
    if (els.input && els.input.focus) {
      try { els.input.focus({ preventScroll: true }); } catch (e) { els.input.focus(); }
    }
  }

  function close() {
    if (!drawer || !isOpen) return;
    isOpen = false;
    hideSlashMenu();
    if (orbWrap) orbWrap.hidden = false;
    if (orbBtn) orbBtn.setAttribute('aria-expanded', 'false');
    if (lastFocus && lastFocus.focus) {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
    var canAnim = !!(typeof window !== 'undefined' && typeof drawer.getAnimations === 'function'
      && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches));
    if (!canAnim) {
      if (drawer.classList && drawer.classList.remove) drawer.classList.remove('is-closing');
      drawer.hidden = true;
      return;
    }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
    drawer.classList.add('is-closing');
    var finish = function () {
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
      if (isOpen) return;
      drawer.classList.remove('is-closing');
      drawer.hidden = true;
    };
    if (drawer.addEventListener) drawer.addEventListener('animationend', finish, { once: true });
    closeTimer = setTimeout(finish, 190);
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
    if (els && els.input && q) { els.input.value = q; autoGrowInput(); }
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
    DOCK_KEY: DOCK_KEY,
    PROFILES_KEY: PROFILES_KEY,
    cycleThinkingEffort: cycleThinkingEffort,
    _renderMarkdown: renderMarkdown,
  };
})(typeof window !== 'undefined' ? window : globalThis);
