/* ai-providers.js —— 多厂商 BYOK 协议适配器（零依赖）
 * 统一支持 OpenAI Chat Completions / OpenAI Responses / Anthropic Messages 三套协议：
 *   OpenCode Go / OpenCode Zen / Command Code / OpenAI / Anthropic / Gemini / DeepSeek /
 *   OpenRouter / 智谱 GLM / 硅基流动 / 阿里云百炼 / 本地 Ollama / 自定义端点。
 * 本地与桌面版（window.PROXY === '/proxy'）自动走 /_desktop/llm 规避 CORS 并复用系统代理。
 */
(function (global) {
  'use strict';

  var PRESETS = [
    {
      id: 'opencode-go',
      name: 'OpenCode Go',
      baseUrl: 'https://opencode.ai/zen/go/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat', 'openai-responses', 'anthropic-messages'],
      authMode: 'bearer',
      extraHeaders: { 'x-opencode-session': 'openfinlens' },
      defaultModel: 'claude-sonnet-4-6',
      modelsHint: ['claude-sonnet-4-6', 'gpt-5.2', 'kimi-k2.5', 'glm-5'],
      supportsVision: true,
      supportsTools: true,
      keyOptional: false,
      note: '支持 OpenAI Chat / Responses / Anthropic 协议',
    },
    {
      id: 'opencode-zen',
      name: 'OpenCode Zen',
      baseUrl: 'https://opencode.ai/zen/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat', 'openai-responses', 'anthropic-messages'],
      authMode: 'bearer',
      extraHeaders: { 'x-opencode-session': 'openfinlens' },
      defaultModel: 'claude-sonnet-4-6',
      modelsHint: ['claude-sonnet-4-6', 'gpt-5.2', 'gemini-2.5-pro'],
      supportsVision: true,
      supportsTools: true,
      keyOptional: false,
      note: '按量付费统一网关',
    },
    {
      id: 'command-code',
      name: 'Command Code',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat', 'openai-responses', 'anthropic-messages'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: 'claude-sonnet-4-6',
      modelsHint: ['claude-sonnet-4-6', 'deepseek/deepseek-v4.1-flash', 'gpt-5', 'gemini-2.5-pro', 'deepseek-chat'],
      supportsVision: true,
      supportsTools: true,
      keyOptional: false,
      note: '支持 GOAT / Pro / Max Provider API（兼容 OpenAI 与 Anthropic）',
    },
    {
      id: 'openai',
      name: 'OpenAI (ChatGPT)',
      baseUrl: 'https://api.openai.com/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat', 'openai-responses'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: 'gpt-4.1-mini',
      modelsHint: ['gpt-4.1', 'gpt-4.1-mini', 'o4-mini', 'gpt-4o'],
      supportsVision: true,
      supportsTools: true,
      keyOptional: false,
      note: '官方 OpenAI API',
    },
    {
      id: 'anthropic',
      name: 'Anthropic (Claude)',
      baseUrl: 'https://api.anthropic.com/v1',
      protocol: 'anthropic-messages',
      supportedProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
      extraHeaders: {},
      defaultModel: 'claude-sonnet-4-6',
      modelsHint: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
      supportsVision: true,
      supportsTools: true,
      keyOptional: false,
      note: '原生 Messages API + Prompt Cache',
    },
    {
      id: 'gemini',
      name: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: 'gemini-2.5-flash',
      modelsHint: ['gemini-2.5-pro', 'gemini-2.5-flash'],
      supportsVision: true,
      supportsTools: true,
      keyOptional: false,
      note: 'Gemini OpenAI 兼容端点',
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: 'deepseek-chat',
      modelsHint: ['deepseek-chat', 'deepseek-reasoner'],
      supportsVision: false,
      supportsTools: true,
      keyOptional: false,
      note: '高性价比中文推理与对话',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat'],
      authMode: 'bearer',
      extraHeaders: { 'X-Title': 'OpenFinLens' },
      defaultModel: 'anthropic/claude-sonnet-4.6',
      modelsHint: ['anthropic/claude-sonnet-4.6', 'openai/gpt-4.1-mini', 'google/gemini-2.5-flash'],
      supportsVision: true,
      supportsTools: true,
      keyOptional: false,
      note: '多模型聚合路由',
    },
    {
      id: 'zhipu',
      name: '智谱 GLM',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: 'glm-4.5',
      modelsHint: ['glm-4.5', 'glm-4.5-air', 'glm-4-flash'],
      supportsVision: false,
      supportsTools: true,
      keyOptional: false,
      note: '国内直连',
    },
    {
      id: 'siliconflow',
      name: '硅基流动 SiliconFlow',
      baseUrl: 'https://api.siliconflow.cn/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: 'deepseek-ai/DeepSeek-V3',
      modelsHint: ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen3-32B'],
      supportsVision: false,
      supportsTools: true,
      keyOptional: false,
      note: '国内直连开源模型池',
    },
    {
      id: 'dashscope',
      name: '阿里云百炼 DashScope',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: 'qwen-plus',
      modelsHint: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
      supportsVision: false,
      supportsTools: true,
      keyOptional: false,
      note: '通义千问兼容模式',
    },
    {
      id: 'ollama',
      name: '本地 Ollama / LM Studio',
      baseUrl: 'http://127.0.0.1:11434/v1',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat'],
      authMode: 'optional',
      extraHeaders: {},
      defaultModel: 'qwen2.5:14b',
      modelsHint: ['qwen2.5:14b', 'deepseek-r1:14b', 'llama3.2'],
      supportsVision: false,
      supportsTools: true,
      keyOptional: true,
      note: '本机推理免密钥',
    },
    {
      id: 'custom',
      name: '自定义端点',
      baseUrl: '',
      protocol: 'openai-chat',
      supportedProtocols: ['openai-chat', 'openai-responses', 'anthropic-messages'],
      authMode: 'bearer',
      extraHeaders: {},
      defaultModel: '',
      modelsHint: [],
      supportsVision: true,
      supportsTools: true,
      keyOptional: true,
      note: '任意 OpenAI / Anthropic 兼容网关',
    },
  ];

  function presetById(id) {
    for (var i = 0; i < PRESETS.length; i++) {
      if (PRESETS[i].id === id) return PRESETS[i];
    }
    return PRESETS[0];
  }

  function trimSlash(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  var THINK_LEVELS = ['auto', 'off', 'low', 'medium', 'high'];

  /* 机制 1：模型能力表（有序匹配，首次命中即返回） */
  var MODEL_CAPS = [
    { pattern: /claude-(?:opus|sonnet|haiku)-4/i, contextLimit: 200000, maxOutput: 32768, defaultOutput: 8192, reasoning: true,  cnThinking: false, promptCache: true  },
    { pattern: /(?:^|\/)(?:gpt-5|o3|o4)/i,        contextLimit: 128000, maxOutput: 32768, defaultOutput: 8192, reasoning: true,  cnThinking: false, promptCache: true  },
    { pattern: /(?:^|\/)(?:gpt-4\.1|gpt-4o)/i,    contextLimit: 128000, maxOutput: 16384, defaultOutput: 8192, reasoning: false, cnThinking: false, promptCache: false },
    { pattern: /(?:deepseek-v4|deepseek-r1|deepseek-reasoner)/i, contextLimit: 128000, maxOutput: 16384, defaultOutput: 8192, reasoning: true, cnThinking: true, promptCache: false },
    { pattern: /(?:deepseek-v3|deepseek-chat)/i,  contextLimit: 128000, maxOutput: 8192,  defaultOutput: 8192, reasoning: false, cnThinking: true,  promptCache: false },
    { pattern: /gemini-2\.5/i,                    contextLimit: 200000, maxOutput: 16384, defaultOutput: 8192, reasoning: true,  cnThinking: false, promptCache: false },
    { pattern: /(?:glm-5|glm-4\.5)/i,             contextLimit: 128000, maxOutput: 16384, defaultOutput: 8192, reasoning: true,  cnThinking: true,  promptCache: false },
    { pattern: /(?:qwen3|qwq)/i,                  contextLimit: 128000, maxOutput: 16384, defaultOutput: 8192, reasoning: true,  cnThinking: true,  promptCache: false },
  ];
  var DEFAULT_MODEL_CAPS = { contextLimit: 64000, maxOutput: 8192, defaultOutput: 8192, reasoning: false, cnThinking: false, promptCache: false };

  function resolveModelCaps(modelId) {
    var id = String(modelId || '');
    for (var i = 0; i < MODEL_CAPS.length; i++) {
      var rule = MODEL_CAPS[i];
      if (rule.pattern.test(id)) {
        return {
          contextLimit: rule.contextLimit,
          maxOutput: rule.maxOutput,
          defaultOutput: rule.defaultOutput,
          reasoning: rule.reasoning,
          cnThinking: rule.cnThinking,
          promptCache: rule.promptCache,
        };
      }
    }
    return Object.assign({}, DEFAULT_MODEL_CAPS);
  }

  function normalizeCfg(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var preset = presetById(src.preset || 'opencode-go');
    var proto = String(src.protocol || preset.protocol || 'openai-chat');
    if (proto !== 'openai-chat' && proto !== 'openai-responses' && proto !== 'anthropic-messages') {
      proto = preset.protocol || 'openai-chat';
    }
    var effort = String(src.thinkingEffort || 'auto').toLowerCase();
    if (THINK_LEVELS.indexOf(effort) < 0) effort = 'auto';
    var maxTok = Number(src.maxTokens);
    if (!Number.isFinite(maxTok)) maxTok = 8192;
    maxTok = Math.max(1024, Math.min(65536, Math.round(maxTok)));
    var rawBudget = Number(src.tokenBudget);
    var hasExplicitBudget = Number.isFinite(rawBudget) && rawBudget > 0;
    var budgetMode = src.tokenBudgetMode === 'auto'
      ? 'auto'
      : (src.tokenBudgetMode === 'manual' || hasExplicitBudget) ? 'manual' : 'auto';
    return {
      preset: preset.id,
      protocol: proto,
      baseUrl: trimSlash(src.baseUrl !== undefined && src.baseUrl !== '' ? src.baseUrl : preset.baseUrl),
      apiKey: String(src.apiKey || '').trim(),
      model: String(src.model || preset.defaultModel || '').trim(),
      authMode: src.authMode || preset.authMode || 'bearer',
      extraHeaders: Object.assign({}, preset.extraHeaders || {}, src.extraHeaders || {}),
      includeScreen: src.includeScreen !== false,
      includeImage: !!src.includeImage,
      enableTools: src.enableTools !== false,
      thinkingEffort: effort,
      maxTokens: maxTok,
      tokenBudget: Math.max(4000, Math.min(120000, hasExplicitBudget ? Math.round(rawBudget) : 16000)),
      tokenBudgetMode: budgetMode,
    };
  }

  function recommendedBudget(rawCfg) {
    var cfg = normalizeCfg(rawCfg);
    if (cfg.tokenBudgetMode === 'manual' && cfg.tokenBudget >= 4000) return cfg.tokenBudget;
    var caps = resolveModelCaps(cfg.model);
    var effMaxOut = Math.min(caps.maxOutput, Math.max(cfg.maxTokens || caps.defaultOutput, cfg.thinkingEffort === 'high' ? 16384 : 0));
    return Math.min(64000, Math.max(12000, Math.floor((caps.contextLimit - effMaxOut) * 0.72)));
  }

  function parseDataUrl(dataUrl) {
    var m = /^data:([^;,]+);base64,(.+)$/.exec(String(dataUrl || ''));
    if (!m) return null;
    return { mimeType: m[1], data: m[2] };
  }

  function authHeaders(cfg, protocol) {
    var h = Object.assign({}, cfg.extraHeaders || {});
    if (protocol === 'anthropic-messages') {
      h['anthropic-version'] = '2023-06-01';
      if (cfg.apiKey) {
        if (cfg.authMode === 'x-api-key') h['x-api-key'] = cfg.apiKey;
        else h['authorization'] = 'Bearer ' + cfg.apiKey;
      }
      if (typeof global !== 'undefined' && global.PROXY !== '/proxy' && cfg.authMode === 'x-api-key') {
        h['anthropic-dangerous-direct-browser-access'] = 'true';
      }
    } else if (cfg.apiKey) {
      h['authorization'] = 'Bearer ' + cfg.apiKey;
    }
    return h;
  }

  function toOpenAiChatMessages(system, messages) {
    var out = [];
    if (system) out.push({ role: 'system', content: system });
    for (var i = 0; i < (messages || []).length; i++) {
      var m = messages[i];
      if (!m) continue;
      if (m.role === 'tool') {
        out.push({
          role: 'tool',
          tool_call_id: String(m.toolCallId || ''),
          content: String(m.content || ''),
        });
      } else if (m.role === 'assistant') {
        var am = { role: 'assistant', content: m.content || (m.toolCalls && m.toolCalls.length ? null : '') };
        if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
          if (m.reasoning) am.reasoning_content = String(m.reasoning);
          am.tool_calls = m.toolCalls.map(function (tc) {
            return {
              id: tc.id,
              type: 'function',
              function: {
                name: tc.name,
                arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {}),
              },
            };
          });
        }
        out.push(am);
      } else {
        if (m.image && m.image.dataUrl) {
          out.push({
            role: 'user',
            content: [
              { type: 'text', text: String(m.content || '') },
              { type: 'image_url', image_url: { url: m.image.dataUrl } },
            ],
          });
        } else {
          out.push({ role: m.role === 'system' ? 'system' : 'user', content: String(m.content || '') });
        }
      }
    }
    return out;
  }

  function toResponsesInput(messages) {
    var out = [];
    for (var i = 0; i < (messages || []).length; i++) {
      var m = messages[i];
      if (!m) continue;
      if (m.role === 'tool') {
        out.push({
          type: 'function_call_output',
          call_id: String(m.toolCallId || ''),
          output: String(m.content || ''),
        });
      } else if (m.role === 'assistant') {
        if (m.content) {
          out.push({ role: 'assistant', content: [{ type: 'output_text', text: String(m.content) }] });
        }
        if (Array.isArray(m.toolCalls)) {
          for (var j = 0; j < m.toolCalls.length; j++) {
            var tc = m.toolCalls[j];
            out.push({
              type: 'function_call',
              call_id: tc.id,
              name: tc.name,
              arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {}),
            });
          }
        }
      } else {
        var parts = [{ type: 'input_text', text: String(m.content || '') }];
        if (m.image && m.image.dataUrl) {
          parts.push({ type: 'input_image', image_url: m.image.dataUrl });
        }
        out.push({ role: 'user', content: parts });
      }
    }
    return out;
  }

  function toAnthropicMessages(messages) {
    var out = [];
    var pushMsg = function (role, blocks) {
      var last = out.length ? out[out.length - 1] : null;
      if (last && last.role === role) {
        last.content = last.content.concat(blocks);
      } else {
        out.push({ role: role, content: blocks });
      }
    };
    for (var i = 0; i < (messages || []).length; i++) {
      var m = messages[i];
      if (!m) continue;
      if (m.role === 'tool') {
        pushMsg('user', [{
          type: 'tool_result',
          tool_use_id: String(m.toolCallId || ''),
          content: String(m.content || ''),
          is_error: !!m.isError,
        }]);
      } else if (m.role === 'assistant') {
        var ablocks = [];
        if (m.content) ablocks.push({ type: 'text', text: String(m.content) });
        if (Array.isArray(m.toolCalls)) {
          for (var j = 0; j < m.toolCalls.length; j++) {
            var tc = m.toolCalls[j];
            var parsedArgs = tc.arguments;
            if (typeof parsedArgs === 'string') {
              try { parsedArgs = JSON.parse(parsedArgs || '{}'); } catch (e) { parsedArgs = {}; }
            }
            ablocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: parsedArgs || {} });
          }
        }
        if (ablocks.length) pushMsg('assistant', ablocks);
      } else {
        var ublocks = [];
        if (m.image && m.image.dataUrl) {
          var img = parseDataUrl(m.image.dataUrl);
          if (img) {
            ublocks.push({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } });
          }
        }
        ublocks.push({ type: 'text', text: String(m.content || '') });
        pushMsg('user', ublocks);
      }
    }
    return out;
  }

  /* Anthropic 多断点 Prompt Caching：
   * 多轮对话优先在历史倒数第 2 个 user 消息末块打断点（前缀里的压缩摘要会一同命中缓存）；
   * 仅当只有 1 条 user（如压缩后首轮）时，回退打在 <compacted_history> 锚点消息上。 */
  function addAnthropicHistoryCacheBreakpoint(anthMessages) {
    if (!Array.isArray(anthMessages)) return;
    var userIdx = [];
    for (var j = 0; j < anthMessages.length; j++) {
      if (anthMessages[j] && anthMessages[j].role === 'user') userIdx.push(j);
    }
    var targetIdx = -1;
    if (userIdx.length >= 2) {
      targetIdx = userIdx[userIdx.length - 2];
    } else if (userIdx.length === 1) {
      for (var i = 0; i < anthMessages.length; i++) {
        var msg = anthMessages[i];
        var content = msg && msg.content;
        if (msg && msg.role === 'user' && Array.isArray(content) && content.some(function (b) {
          return b && typeof b.text === 'string' && b.text.indexOf('<compacted_history>') >= 0;
        })) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx < 0) return;
    var target = anthMessages[targetIdx];
    if (!target || !Array.isArray(target.content) || !target.content.length) return;
    var lastIdx = target.content.length - 1;
    var lastBlock = target.content[lastIdx];
    if (!lastBlock || typeof lastBlock !== 'object') return;
    var nextContent = target.content.slice();
    nextContent[lastIdx] = Object.assign({}, lastBlock, { cache_control: { type: 'ephemeral' } });
    anthMessages[targetIdx] = { role: target.role, content: nextContent };
  }

  function buildRequest(rawCfg, payload) {
    var cfg = normalizeCfg(rawCfg);
    var p = payload || {};
    var stream = p.stream !== false;
    var system = String(p.system || '');
    var tools = Array.isArray(p.tools) ? p.tools : [];
    var base = trimSlash(cfg.baseUrl);
    if (!base) throw new Error('请先填写 Base URL');
    if (!cfg.model) throw new Error('请先填写模型名称');

    var headers = Object.assign({
      'content-type': 'application/json',
      accept: stream ? 'text/event-stream, application/json' : 'application/json',
    }, authHeaders(cfg, cfg.protocol));

    var caps = resolveModelCaps(cfg.model);
    var effort = p.disableThinking ? 'auto' : (cfg.thinkingEffort || 'auto');
    var explicitMax = p.maxTokens !== undefined && p.maxTokens !== null && Number(p.maxTokens) > 0;
    var effMaxTokens = explicitMax
      ? Math.round(Number(p.maxTokens))
      : Math.min(caps.maxOutput, Math.max(cfg.maxTokens || caps.defaultOutput, effort === 'high' ? 16384 : 0));
    var isCnThinking = caps.cnThinking || /(deepseek|glm|qwen)/i.test(cfg.model);

    if (cfg.protocol === 'anthropic-messages') {
      var anthBudgetMap = { low: 1536, medium: 4096, high: 10240 };
      var anthMessages = toAnthropicMessages(p.messages);
      addAnthropicHistoryCacheBreakpoint(anthMessages);
      var anthBody = {
        model: cfg.model,
        max_tokens: effMaxTokens,
        stream: stream,
        messages: anthMessages,
      };
      if (effort === 'off') {
        anthBody.thinking = { type: 'disabled' };
      } else if (anthBudgetMap[effort]) {
        var bTok = anthBudgetMap[effort];
        anthBody.thinking = { type: 'enabled', budget_tokens: bTok };
        if (!explicitMax) anthBody.max_tokens = Math.max(effMaxTokens, bTok + 4096);
        else if (anthBody.max_tokens <= bTok) anthBody.max_tokens = bTok + 1024;
      }
      if (system) {
        anthBody.system = [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
      }
      if (tools.length) {
        anthBody.tools = tools.map(function (t, idx) {
          var item = {
            name: t.name,
            description: t.description || '',
            input_schema: t.parameters || { type: 'object', properties: {} },
          };
          if (idx === tools.length - 1) item.cache_control = { type: 'ephemeral' };
          return item;
        });
      }
      return { url: base + '/messages', method: 'POST', headers: headers, body: anthBody, protocol: cfg.protocol };
    }

    if (cfg.protocol === 'openai-responses') {
      var respBody = {
        model: cfg.model,
        instructions: system || undefined,
        input: toResponsesInput(p.messages),
        max_output_tokens: effMaxTokens,
        stream: stream,
      };
      if (effort === 'off') respBody.reasoning = { effort: 'minimal' };
      else if (effort === 'low' || effort === 'medium' || effort === 'high') {
        respBody.reasoning = { effort: effort, summary: 'auto' };
      }
      if (tools.length) {
        respBody.tools = tools.map(function (t) {
          return {
            type: 'function',
            name: t.name,
            description: t.description || '',
            parameters: t.parameters || { type: 'object', properties: {} },
          };
        });
      }
      return { url: base + '/responses', method: 'POST', headers: headers, body: respBody, protocol: cfg.protocol };
    }

    // default: openai-chat
    var chatBody = {
      model: cfg.model,
      messages: toOpenAiChatMessages(system, p.messages),
      max_tokens: effMaxTokens,
      stream: stream,
    };
    if (effort === 'off') {
      if (isCnThinking) chatBody.thinking = { type: 'disabled' };
      else chatBody.reasoning_effort = 'none';
    } else if (effort === 'low' || effort === 'medium' || effort === 'high') {
      chatBody.reasoning_effort = effort;
      if (isCnThinking) chatBody.thinking = { type: 'enabled' };
    }
    if (stream) chatBody.stream_options = { include_usage: true };
    if (tools.length) {
      chatBody.tools = tools.map(function (t) {
        return {
          type: 'function',
          function: {
            name: t.name,
            description: t.description || '',
            parameters: t.parameters || { type: 'object', properties: {} },
          },
        };
      });
    }
    return { url: base + '/chat/completions', method: 'POST', headers: headers, body: chatBody, protocol: cfg.protocol };
  }

  function emptyUsage() {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      reasoningTokens: 0,
      totalInputTokens: 0,
    };
  }

  /* 三协议精细 usage 归一：
   * Anthropic: input_tokens 不含缓存命中/新建，必须三者相加；
   * OpenAI Chat/Responses: prompt_tokens / input_tokens 已包含 cached，勿重复相加。 */
  function applyAnthropicUsage(usage, u) {
    if (!u || typeof u !== 'object') return;
    if (u.input_tokens !== undefined) usage.inputTokens = Number(u.input_tokens) || 0;
    if (u.cache_read_input_tokens !== undefined) usage.cachedInputTokens = Number(u.cache_read_input_tokens) || 0;
    if (u.cache_creation_input_tokens !== undefined) usage.cacheCreationTokens = Number(u.cache_creation_input_tokens) || 0;
    if (u.output_tokens !== undefined) usage.outputTokens = Number(u.output_tokens) || 0;
    usage.totalInputTokens = usage.inputTokens + usage.cachedInputTokens + usage.cacheCreationTokens;
  }

  function applyOpenAiChatUsage(usage, u) {
    if (!u || typeof u !== 'object') return;
    if (u.prompt_tokens !== undefined) usage.inputTokens = Number(u.prompt_tokens) || 0;
    if (u.completion_tokens !== undefined) usage.outputTokens = Number(u.completion_tokens) || 0;
    var ptd = u.prompt_tokens_details;
    if (ptd && typeof ptd === 'object' && ptd.cached_tokens !== undefined) {
      usage.cachedInputTokens = Number(ptd.cached_tokens) || 0;
    }
    var ctd = u.completion_tokens_details;
    if (ctd && typeof ctd === 'object' && ctd.reasoning_tokens !== undefined) {
      usage.reasoningTokens = Number(ctd.reasoning_tokens) || 0;
    }
    usage.totalInputTokens = usage.inputTokens;
  }

  function applyResponsesUsage(usage, u) {
    if (!u || typeof u !== 'object') return;
    if (u.input_tokens !== undefined) usage.inputTokens = Number(u.input_tokens) || 0;
    if (u.output_tokens !== undefined) usage.outputTokens = Number(u.output_tokens) || 0;
    var itd = u.input_tokens_details;
    if (itd && typeof itd === 'object' && itd.cached_tokens !== undefined) {
      usage.cachedInputTokens = Number(itd.cached_tokens) || 0;
    }
    var otd = u.output_tokens_details;
    if (otd && typeof otd === 'object' && otd.reasoning_tokens !== undefined) {
      usage.reasoningTokens = Number(otd.reasoning_tokens) || 0;
    }
    usage.totalInputTokens = usage.inputTokens;
  }

  function usageEvent(usage) {
    return {
      type: 'usage',
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      cacheCreationTokens: usage.cacheCreationTokens,
      reasoningTokens: usage.reasoningTokens,
      totalInputTokens: usage.totalInputTokens,
    };
  }

  function createStreamAccumulator() {
    return {
      text: '',
      reasoning: '',
      toolCalls: [],
      toolMap: {},
      usage: emptyUsage(),
      finishReason: '',
      incompleteReason: '',
      inThinkTag: false,
      pendingTagBuf: '',
      thinkingFallbackNote: '',
      done: false,
    };
  }

  function extractReasoningText(delta) {
    if (!delta || typeof delta !== 'object') return '';
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) return delta.reasoning_content;
    if (typeof delta.reasoning === 'string' && delta.reasoning) return delta.reasoning;
    if (Array.isArray(delta.reasoning_details)) {
      var parts = [];
      for (var i = 0; i < delta.reasoning_details.length; i++) {
        var d = delta.reasoning_details[i];
        if (!d) continue;
        if (typeof d === 'string') parts.push(d);
        else if (typeof d.text === 'string') parts.push(d.text);
        else if (typeof d.summary === 'string') parts.push(d.summary);
      }
      return parts.join('');
    }
    return '';
  }

  function pushContentWithThinkTags(chunk, state, events) {
    var s = (state.pendingTagBuf || '') + String(chunk || '');
    state.pendingTagBuf = '';
    var openTag = '<think>';
    var closeTag = '</think>';
    while (s.length) {
      if (state.inThinkTag) {
        var endIdx = s.indexOf(closeTag);
        if (endIdx >= 0) {
          var rPart = s.slice(0, endIdx);
          if (rPart) { state.reasoning += rPart; events.push({ type: 'reasoning', delta: rPart }); }
          state.inThinkTag = false;
          s = s.slice(endIdx + closeTag.length);
          continue;
        }
        var ltEnd = s.lastIndexOf('<');
        if (ltEnd >= 0 && closeTag.indexOf(s.slice(ltEnd)) === 0) {
          var safeR = s.slice(0, ltEnd);
          if (safeR) { state.reasoning += safeR; events.push({ type: 'reasoning', delta: safeR }); }
          state.pendingTagBuf = s.slice(ltEnd);
          break;
        }
        state.reasoning += s;
        events.push({ type: 'reasoning', delta: s });
        break;
      } else {
        var startIdx = s.indexOf(openTag);
        if (startIdx >= 0) {
          var tPart = s.slice(0, startIdx);
          if (tPart) { state.text += tPart; events.push({ type: 'text', delta: tPart }); }
          state.inThinkTag = true;
          s = s.slice(startIdx + openTag.length);
          continue;
        }
        var ltStart = s.lastIndexOf('<');
        if (ltStart >= 0 && openTag.indexOf(s.slice(ltStart)) === 0) {
          var safeT = s.slice(0, ltStart);
          if (safeT) { state.text += safeT; events.push({ type: 'text', delta: safeT }); }
          state.pendingTagBuf = s.slice(ltStart);
          break;
        }
        state.text += s;
        events.push({ type: 'text', delta: s });
        break;
      }
    }
  }

  function parseSseLine(protocol, eventName, dataLine, acc) {
    var state = acc || createStreamAccumulator();
    var events = [];
    var raw = String(dataLine || '').trim();
    if (!raw) return events;
    if (raw === '[DONE]') {
      state.done = true;
      events.push({ type: 'done' });
      return events;
    }
    var j = null;
    try { j = JSON.parse(raw); } catch (e) { return events; }

    if (protocol === 'anthropic-messages') {
      var et = eventName || (j && j.type) || '';
      if (et === 'message_start' && j.message && j.message.usage) {
        applyAnthropicUsage(state.usage, j.message.usage);
        events.push(usageEvent(state.usage));
      } else if (et === 'content_block_start' && j.content_block && j.content_block.type === 'tool_use') {
        var idx = Number(j.index) || 0;
        var entry = { id: j.content_block.id || ('tc_' + idx), name: j.content_block.name || '', argText: '' };
        state.toolMap[idx] = entry;
      } else if (et === 'content_block_delta' && j.delta) {
        if (j.delta.type === 'text_delta' && j.delta.text) {
          state.text += j.delta.text;
          events.push({ type: 'text', delta: j.delta.text });
        } else if (j.delta.type === 'thinking_delta' && j.delta.thinking) {
          state.reasoning += j.delta.thinking;
          events.push({ type: 'reasoning', delta: j.delta.thinking });
        } else if (j.delta.type === 'input_json_delta' && j.delta.partial_json) {
          var tIdx = Number(j.index) || 0;
          if (state.toolMap[tIdx]) state.toolMap[tIdx].argText += j.delta.partial_json;
        }
      } else if (et === 'content_block_stop') {
        var stopIdx = Number(j.index) || 0;
        if (state.toolMap[stopIdx]) {
          var tc = state.toolMap[stopIdx];
          var callObj = { id: tc.id, name: tc.name, arguments: tc.argText || '{}' };
          state.toolCalls.push(callObj);
          delete state.toolMap[stopIdx];
          events.push({ type: 'tool_call', call: callObj });
        }
      } else if (et === 'message_delta') {
        if (j.delta && j.delta.stop_reason) state.finishReason = String(j.delta.stop_reason);
        if (j.usage) {
          applyAnthropicUsage(state.usage, j.usage);
          events.push(usageEvent(state.usage));
        }
      } else if (et === 'message_stop') {
        state.done = true;
        events.push({ type: 'done' });
      } else if (et === 'error' && j.error) {
        events.push({ type: 'error', message: String(j.error.message || raw) });
      }
      return events;
    }

    if (protocol === 'openai-responses') {
      var rt = eventName || (j && j.type) || '';
      if (rt === 'response.output_text.delta' && j.delta) {
        state.text += j.delta;
        events.push({ type: 'text', delta: j.delta });
      } else if (rt === 'response.reasoning_summary_text.delta' && j.delta) {
        state.reasoning += j.delta;
        events.push({ type: 'reasoning', delta: j.delta });
      } else if (rt === 'response.output_item.added' && j.item && j.item.type === 'function_call') {
        state.toolMap[j.item.id || j.output_index] = {
          id: j.item.call_id || j.item.id || ('fc_' + (j.output_index || 0)),
          name: j.item.name || '',
          argText: '',
        };
      } else if (rt === 'response.function_call_arguments.delta' && j.delta) {
        var rKey = j.item_id || j.output_index;
        if (state.toolMap[rKey]) state.toolMap[rKey].argText += j.delta;
      } else if (rt === 'response.function_call_arguments.done') {
        var dKey = j.item_id || j.output_index;
        var fEntry = state.toolMap[dKey] || { id: j.call_id || dKey || 'fc_0', name: j.name || '', argText: '' };
        var rCall = { id: fEntry.id, name: j.name || fEntry.name, arguments: j.arguments || fEntry.argText || '{}' };
        state.toolCalls.push(rCall);
        delete state.toolMap[dKey];
        events.push({ type: 'tool_call', call: rCall });
      } else if (rt === 'response.completed' || rt === 'response.incomplete') {
        if (j.response) {
          if (j.response.status) state.finishReason = String(j.response.status);
          if (j.response.incomplete_details && j.response.incomplete_details.reason) {
            state.incompleteReason = String(j.response.incomplete_details.reason);
          }
          if (j.response.usage) {
            applyResponsesUsage(state.usage, j.response.usage);
            events.push(usageEvent(state.usage));
          }
        }
        state.done = true;
        events.push({ type: 'done' });
      }
      return events;
    }

    // openai-chat
    if (j.usage) {
      applyOpenAiChatUsage(state.usage, j.usage);
      events.push(usageEvent(state.usage));
    }
    var choice = j.choices && j.choices[0];
    if (!choice) return events;
    var delta = choice.delta || {};
    var rChunk = extractReasoningText(delta);
    if (rChunk) {
      state.reasoning += rChunk;
      events.push({ type: 'reasoning', delta: rChunk });
    }
    if (delta.content) {
      pushContentWithThinkTags(delta.content, state, events);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (var i = 0; i < delta.tool_calls.length; i++) {
        var dtc = delta.tool_calls[i];
        var ti = Number(dtc.index) || 0;
        if (!state.toolMap[ti]) {
          state.toolMap[ti] = { id: dtc.id || ('call_' + ti), name: '', argText: '' };
        }
        if (dtc.id) state.toolMap[ti].id = dtc.id;
        if (dtc.function && dtc.function.name) state.toolMap[ti].name += dtc.function.name;
        if (dtc.function && dtc.function.arguments) state.toolMap[ti].argText += dtc.function.arguments;
      }
    }
    if (choice.finish_reason) {
      state.finishReason = String(choice.finish_reason);
      var keys = Object.keys(state.toolMap).sort(function (a, b) { return Number(a) - Number(b); });
      for (var k = 0; k < keys.length; k++) {
        var entryC = state.toolMap[keys[k]];
        var cObj = { id: entryC.id, name: entryC.name, arguments: entryC.argText || '{}' };
        state.toolCalls.push(cObj);
        events.push({ type: 'tool_call', call: cObj });
      }
      state.toolMap = {};
    }
    return events;
  }

  function parseNonStreamJson(protocol, j) {
    var acc = createStreamAccumulator();
    if (!j || typeof j !== 'object') return acc;
    if (protocol === 'anthropic-messages') {
      var blocks = Array.isArray(j.content) ? j.content : [];
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        if (b.type === 'text' && b.text) acc.text += b.text;
        else if (b.type === 'thinking' && b.thinking) acc.reasoning += b.thinking;
        else if (b.type === 'tool_use') acc.toolCalls.push({ id: b.id, name: b.name, arguments: JSON.stringify(b.input || {}) });
      }
      if (j.usage) applyAnthropicUsage(acc.usage, j.usage);
      return acc;
    }
    if (protocol === 'openai-responses') {
      var outs = Array.isArray(j.output) ? j.output : [];
      for (var r = 0; r < outs.length; r++) {
        var item = outs[r];
        if (item.type === 'message' && Array.isArray(item.content)) {
          for (var c = 0; c < item.content.length; c++) {
            if (item.content[c].text) acc.text += item.content[c].text;
          }
        } else if (item.type === 'function_call') {
          acc.toolCalls.push({ id: item.call_id || item.id, name: item.name, arguments: item.arguments || '{}' });
        }
      }
      if (j.usage) applyResponsesUsage(acc.usage, j.usage);
      return acc;
    }
    var msg = j.choices && j.choices[0] && j.choices[0].message;
    if (j.choices && j.choices[0] && j.choices[0].finish_reason) {
      acc.finishReason = String(j.choices[0].finish_reason);
    }
    if (msg) {
      var rText = extractReasoningText(msg);
      if (rText) acc.reasoning = rText;
      if (msg.content) {
        var evs = [];
        pushContentWithThinkTags(String(msg.content), acc, evs);
        if (acc.pendingTagBuf) {
          if (acc.inThinkTag) acc.reasoning += acc.pendingTagBuf;
          else acc.text += acc.pendingTagBuf;
          acc.pendingTagBuf = '';
        }
      }
      if (Array.isArray(msg.tool_calls)) {
        for (var t = 0; t < msg.tool_calls.length; t++) {
          var tc = msg.tool_calls[t];
          acc.toolCalls.push({ id: tc.id, name: tc.function.name, arguments: tc.function.arguments || '{}' });
        }
      }
    }
    if (j.usage) applyOpenAiChatUsage(acc.usage, j.usage);
    return acc;
  }

  function transportFetch(req, { stream, signal, fetchImpl }) {
    var fn = fetchImpl || fetch;
    if (typeof global !== 'undefined' && global.PROXY === '/proxy') {
      return fn('/_desktop/llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: req.url,
          method: req.method,
          headers: req.headers,
          body: req.body,
          stream: !!stream,
        }),
        signal: signal,
      });
    }
    return fn(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'POST' ? JSON.stringify(req.body) : undefined,
      signal: signal,
    });
  }

  /* 机制 5：带上限指数退避重试器（对标 OpenCode session/retry.ts） */
  var RETRY_CONFIG = {
    maxRetries: 3,
    initialDelayMs: 1200,
    backoffFactor: 2,
    maxDelayMs: 15000,
    maxRetryAfterMs: 30000,
    jitterRatio: 0.2,
  };

  function readHeaderValue(headers, name) {
    if (!headers) return null;
    if (typeof headers.get === 'function') {
      try {
        var v = headers.get(name);
        return (v === null || v === undefined) ? null : String(v);
      } catch (e) { return null; }
    }
    var lower = name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(headers, name)) return String(headers[name]);
    var keys = Object.keys(headers);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) return String(headers[keys[i]]);
    }
    return null;
  }

  function parseRetryAfterMs(headers, maxRetryAfterMs) {
    var cap = Number.isFinite(Number(maxRetryAfterMs)) ? Number(maxRetryAfterMs) : RETRY_CONFIG.maxRetryAfterMs;
    if (cap < 0) cap = 0;
    var msRaw = readHeaderValue(headers, 'retry-after-ms');
    if (msRaw !== null) {
      var msVal = Number(msRaw);
      if (Number.isFinite(msVal) && msVal > 0) return Math.max(0, Math.min(cap, Math.round(msVal)));
    }
    var raRaw = readHeaderValue(headers, 'retry-after');
    if (raRaw !== null) {
      var raw = String(raRaw).trim();
      if (!raw) return null;
      if (/^\d+(?:\.\d+)?$/.test(raw)) {
        var sec = Number(raw);
        if (Number.isFinite(sec) && sec >= 0) return Math.max(0, Math.min(cap, Math.round(sec * 1000)));
        return null;
      }
      var ts = Date.parse(raw);
      if (Number.isFinite(ts)) {
        var diff = ts - Date.now();
        return Math.max(0, Math.min(cap, diff));
      }
    }
    return null;
  }

  function isRetryableError(status, errText, err) {
    if (err && err.name === 'AbortError') return false;
    var code = Number(status) || 0;
    if (code > 0) {
      return [408, 429, 500, 502, 503, 504, 529].indexOf(code) >= 0;
    }
    if (err) {
      if (err.name === 'TypeError') return true;
      var codeStr = String(err.code || '');
      var msg = String(err.message || '') + ' ' + codeStr + ' ' + String(errText || '');
      return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|timeout|Failed to fetch|fetch failed|network/i.test(msg);
    }
    return /ECONNRESET|ETIMEDOUT|timeout|Failed to fetch|network/i.test(String(errText || ''));
  }

  function sleepAbortable(ms, signal) {
    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) {
        var aborted = new Error('Aborted');
        aborted.name = 'AbortError';
        reject(aborted);
        return;
      }
      var onAbort = null;
      var timer = setTimeout(function () {
        if (signal && onAbort && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
        resolve();
      }, Math.max(0, Number(ms) || 0));
      onAbort = function () {
        clearTimeout(timer);
        if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
        var e = new Error('Aborted');
        e.name = 'AbortError';
        reject(e);
      };
      if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function retryDelayMs(rcfg, retryAfterMs, attempt) {
    if (retryAfterMs !== null && retryAfterMs !== undefined && Number.isFinite(Number(retryAfterMs))) {
      return Math.max(0, Math.min(rcfg.maxRetryAfterMs, Math.round(Number(retryAfterMs))));
    }
    var base = Math.min(rcfg.maxDelayMs, rcfg.initialDelayMs * Math.pow(rcfg.backoffFactor, Math.max(0, attempt - 1)));
    var jitter = base * (Number(rcfg.jitterRatio) || 0) * (Math.random() * 2 - 1);
    return Math.max(0, Math.round(base + jitter));
  }

  async function streamChat(rawCfg, payload, callbacks) {
    var cb = callbacks || {};
    var cfg = normalizeCfg(rawCfg);
    var rcfg = Object.assign({}, RETRY_CONFIG, cb.retryConfig || {});
    var makeReq = function (disableThinking) {
      var nextPayload = Object.assign({}, payload, { stream: true });
      if (disableThinking) nextPayload.disableThinking = true;
      return buildRequest(cfg, nextPayload);
    };
    var req = makeReq(false);
    var fallbackNote = '';
    var attempt = 0;
    var noThinkRetried = false;
    var res = null;

    while (true) {
      if (cb.signal && cb.signal.aborted) {
        var preAbort = new Error('Aborted');
        preAbort.name = 'AbortError';
        throw preAbort;
      }
      try {
        res = await transportFetch(req, { stream: true, signal: cb.signal, fetchImpl: cb.fetchImpl });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (attempt < rcfg.maxRetries && isRetryableError(0, '', err)) {
          attempt++;
          var netDelay = retryDelayMs(rcfg, null, attempt);
          if (cb.onRetry) cb.onRetry({ attempt: attempt, maxRetries: rcfg.maxRetries, delayMs: netDelay, status: 0, reason: String((err && err.message) || err || 'network') });
          await sleepAbortable(netDelay, cb.signal);
          continue;
        }
        throw err;
      }
      if (res.ok) break;
      var errText = '';
      try { errText = await res.text(); } catch (e) { errText = ''; }
      var status = Number(res.status) || 0;
      var canRetryNoThink = status === 400 && !(payload && payload.disableThinking) && cfg.thinkingEffort !== 'auto' &&
        /(reasoning_effort|thinking|budget_tokens|reasoning)/i.test(errText);
      if (canRetryNoThink && !noThinkRetried) {
        noThinkRetried = true;
        fallbackNote = '当前模型/网关不支持所选思考参数，已自动按默认模式重试。';
        req = makeReq(true);
        continue;
      }
      if (attempt < rcfg.maxRetries && isRetryableError(status, errText, null)) {
        attempt++;
        var retryAfter = parseRetryAfterMs(res.headers, rcfg.maxRetryAfterMs);
        var retryDelay = retryDelayMs(rcfg, retryAfter, attempt);
        if (cb.onRetry) cb.onRetry({ attempt: attempt, maxRetries: rcfg.maxRetries, delayMs: retryDelay, status: status, reason: errText.slice(0, 120) });
        await sleepAbortable(retryDelay, cb.signal);
        continue;
      }
      var httpErr = new Error('HTTP ' + res.status + (errText ? ' · ' + errText.slice(0, 240) : ''));
      httpErr.status = status;
      httpErr.retryAfterMs = parseRetryAfterMs(res.headers, rcfg.maxRetryAfterMs);
      throw httpErr;
    }
    var ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
    if (ct.indexOf('text/event-stream') === -1 || !res.body || typeof res.body.getReader !== 'function') {
      var j = await res.json();
      var parsed = parseNonStreamJson(req.protocol, j);
      if (fallbackNote) parsed.thinkingFallbackNote = fallbackNote;
      if (parsed.reasoning && cb.onReasoning) cb.onReasoning(parsed.reasoning);
      if (parsed.text && cb.onText) cb.onText(parsed.text);
      if (cb.onDone) cb.onDone(parsed);
      return parsed;
    }

    var acc = createStreamAccumulator();
    if (fallbackNote) acc.thinkingFallbackNote = fallbackNote;
    var reader = res.body.getReader();
    var decoder = new TextDecoder('utf-8');
    var buf = '';
    var curEvent = '';

    var processLine = function (line) {
      if (!line) { curEvent = ''; return; }
      if (line.indexOf('event:') === 0) {
        curEvent = line.slice(6).trim();
      } else if (line.indexOf('data:') === 0) {
        var evs = parseSseLine(req.protocol, curEvent, line.slice(5), acc);
        for (var e = 0; e < evs.length; e++) {
          var ev = evs[e];
          if (ev.type === 'text' && cb.onText) cb.onText(ev.delta);
          else if (ev.type === 'reasoning' && cb.onReasoning) cb.onReasoning(ev.delta);
          else if (ev.type === 'error') throw new Error(ev.message);
        }
      }
    };

    while (true) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      var lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (var i = 0; i < lines.length; i++) processLine(lines[i]);
    }
    var tail = buf + decoder.decode();
    if (tail.trim()) {
      var tailLines = tail.split(/\r?\n/);
      for (var tl = 0; tl < tailLines.length; tl++) processLine(tailLines[tl]);
    }
    if (acc.pendingTagBuf) {
      if (acc.inThinkTag) {
        acc.reasoning += acc.pendingTagBuf;
        if (cb.onReasoning) cb.onReasoning(acc.pendingTagBuf);
      } else {
        acc.text += acc.pendingTagBuf;
        if (cb.onText) cb.onText(acc.pendingTagBuf);
      }
      acc.pendingTagBuf = '';
    }
    // Flush any remaining OpenAI chat tool calls if stream ended without finish_reason
    var leftKeys = Object.keys(acc.toolMap);
    if (leftKeys.length) {
      leftKeys.sort(function (a, b) { return Number(a) - Number(b); });
      for (var lk = 0; lk < leftKeys.length; lk++) {
        var le = acc.toolMap[leftKeys[lk]];
        acc.toolCalls.push({ id: le.id, name: le.name, arguments: le.argText || '{}' });
      }
      acc.toolMap = {};
    }
    if (cb.onDone) cb.onDone(acc);
    return acc;
  }

  async function fetchModels(rawCfg, opts) {
    var cfg = normalizeCfg(rawCfg);
    var base = trimSlash(cfg.baseUrl);
    if (!base) throw new Error('请先填写 Base URL');
    var req = {
      url: base + '/models',
      method: 'GET',
      headers: authHeaders(cfg, cfg.protocol),
    };
    var res = await transportFetch(req, { stream: false, signal: opts && opts.signal, fetchImpl: opts && opts.fetchImpl });
    if (!res.ok) throw new Error('拉取模型失败：HTTP ' + res.status);
    var j = await res.json();
    var arr = Array.isArray(j && j.data) ? j.data : (Array.isArray(j && j.models) ? j.models : []);
    return arr.map(function (m) { return String((m && (m.id || m.name)) || ''); }).filter(Boolean).sort();
  }

  var api = {
    PRESETS: PRESETS,
    THINK_LEVELS: THINK_LEVELS,
    MODEL_CAPS: MODEL_CAPS,
    DEFAULT_MODEL_CAPS: DEFAULT_MODEL_CAPS,
    RETRY_CONFIG: RETRY_CONFIG,
    presetById: presetById,
    resolveModelCaps: resolveModelCaps,
    recommendedBudget: recommendedBudget,
    normalizeCfg: normalizeCfg,
    buildRequest: buildRequest,
    createStreamAccumulator: createStreamAccumulator,
    parseSseLine: parseSseLine,
    parseNonStreamJson: parseNonStreamJson,
    parseRetryAfterMs: parseRetryAfterMs,
    isRetryableError: isRetryableError,
    sleepAbortable: sleepAbortable,
    streamChat: streamChat,
    fetchModels: fetchModels,
  };

  global.AiProviders = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
