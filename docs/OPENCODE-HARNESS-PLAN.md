# OpenCode Harness 复刻实施计划（路线 A · 零依赖）

> **定位**：保留 OpenFinLens 零第三方运行时依赖（无 `node_modules`、无外部构建链）与「纯静态网页 + 桌面端」双端一致架构，将 OpenCode（`anomalyco/opencode`）的 **6 大核心 Harness 机制**完整复刻进现有 AI 盘面助手。
> **状态**：待执行（本文档为自包含施工图，可直接交给执行 Agent 按 Step 1 → Step 7 落地）。
> **基准版本**：`?v=20261226e` / `sw.js` `ofl-v37`（实施完成后需同步递增版本，如 `?v=20261226f` 与 `ofl-v38`）。

---

## 1. 目标与硬约束（施工前必读宪法）

执行前**必须先阅读** [`openfinlens/AGENTS.md`](../AGENTS.md)，并严格遵守以下红线：

1. **零第三方运行时依赖**：不创建 `node_modules`，不引入 npm 包或外部打包链；所有逻辑均为原生 ES5/ES6 浏览器兼容 JS（需通过仓内自定义压缩器 `_test/minify.test.mjs`）。
2. **CSS 设计令牌守卫（`_test/tokens.test.mjs`）**：
   - 字号只允许 `var(--fs-12 / 13 / 15 / 20 / 32)`；
   - 间距只允许 `var(--sp-4 / 8 / 12 / 16 / 24 / 32 / 48)`；
   - 圆角只允许 `var(--r-sm / md / lg / pill)`、`0`、`50%`、`999px`；
   - 阴影只允许 `var(--shadow-1 / 2)` 或 `none`；严禁 `backdrop-filter: blur(...)`；
   - 非涨跌方向语义元素**禁止**使用 `--up-text` / `--down-text`，错误/警示/截断统一用 `var(--warn)`，强调/当前态用 `var(--accent-signature)`；
   - 所有新增按钮、下拉、可交互控件必须补齐 `:focus-visible`。
3. **禁止 `setInterval`**：重试退避、防抖、计时统一使用 `setTimeout` + `AbortSignal` / `rAF`。
4. **安全与合规**：
   - 所有上游返回文本、错误消息、会话标题插进 HTML/属性前必须经 `esc()` 转义；
   - 保持只读事实口径，绝不出现买入/卖出/目标价/荐股措辞；
   - `mcp/` 下禁止出现第三方预测平台品牌词与 `\bvolume\b`（本计划不改 `mcp/`）。
5. **隐私隔离（关键）**：
   - 所有 AI 配置、会话、多会话索引与浮窗状态仅存本机 `localStorage`；
   - 在 `apps/terminal/js/store.js` 的 **`exportAllRecords()`（第 111 行）与 `scheduleLocalSync()`（第 166 行）两处正则**中同步排除 `aiSessions`（即 `aiCfg|aiChat|aiWin|aiOrb|aiSessions`），绝不写入 `user-records.json` 或上传。
6. **不要回退已有修复**：
   - `scripts/serve.mjs` 的 `streamUpstreamLlm` 必须保持 `res.once('close', onClientClose)`（检查 `!res.writableEnded`），**绝不能改回 `req.once('close')`**；
   - 保持 `outHeaders['accept-encoding'] = 'identity'` 与默认 `timeoutMs = 180000`（上限 `300000`）。

### 涉及文件清单

| 类别 | 文件路径 | 主要改动 |
|---|---|---|
| 后端代理 | `scripts/serve.mjs` | 透传限流重试相关响应头（`retry-after` 等） |
| 存储隔离 | `apps/terminal/js/store.js` | `exportAllRecords` 与 `scheduleLocalSync` 两处正则新增 `aiSessions` |
| 协议适配 | `apps/terminal/js/ai-providers.js` | 机制 1（模型能力表/动态预算/精细 usage/Anthropic 多断点缓存）+ 机制 5（带上限指数退避重试） |
| Harness 内核 | `apps/terminal/js/ai-harness.js` | 机制 2（`isOverflow` / `pruneToolOutputs` / `CompactionPart` 无损分界）+ 机制 3（死循环熔断）+ 机制 4（入口截断） |
| 浮窗 UI | `apps/terminal/js/ai-drawer.js` | 机制 6（截断一键「继续生成」/ 中止保留 / 多会话持久化 / `Alt+T` 切思考档位 / 重试与熔断提示 / 真实 token 仪表 / 上下文栏防折行） |
| 样式 | `apps/terminal/css/ui/03-panels.css` | 新增精简会话条、继续生成按钮、重试提示等样式（严格用令牌） |
| 单测 | `_test/ai-copilot.test.mjs` | 升级旧断言 + 新增 6 大机制、`serve.mjs` 429 透传、`store.js` 隔离测试 |
| 打包与版本 | `apps/terminal/js/bundle.js`、`apps/terminal/js/bundle-lazy.js`、`apps/terminal/css/bundle.css`、`apps/terminal/index.html`、`apps/terminal/desktop.html`、`apps/terminal/sw.js` | 跑构建脚本并同步 `?v=` 与 `CACHE` 版本 |

---

## 2. 机制 1 — 对标 OpenCode `provider/transform.ts`：模型能力表、动态预算、精细 Usage 与多断点缓存

**改动文件**：`apps/terminal/js/ai-providers.js`

### 2.1 有序正则模型能力表 `MODEL_CAPS` 与 `resolveModelCaps(modelId)`

在 `ai-providers.js` 顶部新增有序规则数组（按顺序首次命中即返回），并提供安全默认兜底：

```js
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
```

- `resolveModelCaps(modelId)`：匹配 `String(modelId || '')`，未命中返回 `DEFAULT_MODEL_CAPS` 的浅拷贝。
- `buildRequest` 中判断 `isCnThinking` 时改为 `resolveModelCaps(cfg.model).cnThinking`（保留原有 `/(deepseek|glm|qwen)/i` 兜底亦可，推荐优先用能力表，正则仅兜底旧自定义模型名）。
- `effMaxTokens` 需受 `caps.maxOutput` 约束（用户显式传 `p.maxTokens` 时仍允许覆盖，但默认按 `Math.min(caps.maxOutput, Math.max(cfg.maxTokens || caps.defaultOutput, effort === 'high' ? 16384 : 0))` 计算）。

### 2.2 动态安全预算 `recommendedBudget(cfg)`

- 在 `normalizeCfg(raw)` 中增加字段：
  - `tokenBudgetMode`: 若 `src.tokenBudgetMode === 'manual'` 或显式传入了合法正数 `src.tokenBudget`（且未标记 `'auto'`），保留向后兼容逻辑；否则标记 `'auto'`。
  - 提供 `recommendedBudget(rawCfg)`：
    ```js
    var cfg = normalizeCfg(rawCfg);
    if (cfg.tokenBudgetMode === 'manual' && cfg.tokenBudget >= 4000) return cfg.tokenBudget;
    var caps = resolveModelCaps(cfg.model);
    var effMaxOut = Math.min(caps.maxOutput, Math.max(cfg.maxTokens || caps.defaultOutput, cfg.thinkingEffort === 'high' ? 16384 : 0));
    return Math.min(64000, Math.max(12000, Math.floor((caps.contextLimit - effMaxOut) * 0.72)));
    ```
  - 兼容检查：确保现有 `normalizeCfg` 传入 `{ tokenBudget: 16000 }` 时仍保留 `16000`；未传 `tokenBudget` 时 UI 仪表与 `isOverflow` 默认消费 `recommendedBudget(cfg)`。

### 2.3 三协议精细 Usage 解析（`parseSseLine` + `parseNonStreamJson`）

将 `createStreamAccumulator().usage` 扩展为统一结构：

```js
usage: {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  reasoningTokens: 0,
  totalInputTokens: 0,
}
```

- **Anthropic Messages（关键坑点）**：
  - `message_start` 里 `usage.input_tokens` **不含**缓存命中与新建 token；
  - 必须分别读取 `input_tokens`、`cache_read_input_tokens`、`cache_creation_input_tokens`，并计算：
    `totalInputTokens = inputTokens + cachedInputTokens + cacheCreationTokens`；
  - `message_delta` 更新 `output_tokens` 时保持 `inputTokens / cached* / totalInputTokens` 不被清零。
- **OpenAI Chat**：
  - 读取 `usage.prompt_tokens`、`usage.completion_tokens`；
  - 读取 `usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens` → `cachedInputTokens`；
  - 读取 `usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens` → `reasoningTokens`；
  - `totalInputTokens = inputTokens`（OpenAI 的 `prompt_tokens` 已含 cached 部分，勿重复相加！）。
- **OpenAI Responses**：
  - 读取 `response.usage.input_tokens`、`response.usage.output_tokens`；
  - 读取 `input_tokens_details.cached_tokens` → `cachedInputTokens`；
  - 读取 `output_tokens_details.reasoning_tokens` → `reasoningTokens`；
  - `totalInputTokens = inputTokens`。
- `parseNonStreamJson` 同步执行上述 3 套字段归一。

### 2.4 Anthropic 多断点 Prompt Caching

- 在 `buildRequest` 的 `anthropic-messages` 分支，除保留现有 `system[0].cache_control` 与最后一个工具的 `cache_control` 外：
  - 在转换后的 `anthMessages` 中定位**倒数第 2 个 `role === 'user'` 的消息**（或者若存在 `<compacted_history>` 锚点消息则也命中它）；
  - 在该消息最后一个 content block（确保为 `text` / `tool_result` 等对象）上浅拷贝并附加 `cache_control: { type: 'ephemeral' }`；
  - 注意 Anthropic 总断点上限为 4 个（system + tools 末项 + 历史 user 末块 = 最多 3 个，安全冗余）。

### 2.5 导出清单补充

在 `ai-providers.js` 的 `api` 对象新增导出：
- `MODEL_CAPS`
- `resolveModelCaps`
- `recommendedBudget`
- `parseRetryAfterMs`（见机制 5）
- `isRetryableError`（见机制 5）

---

## 3. 机制 2 — 对标 OpenCode `session/compaction.ts`：真实 `usage` 溢出检测 + Token 保护窗裁剪 + `CompactionPart` 无损分界

**改动文件**：`apps/terminal/js/ai-harness.js`

### 3.1 常量

```js
var PRUNE_PROTECT_TOKENS = 12000;
var PRUNE_MINIMUM_TOKENS = 3000;
var COMPACT_OVERFLOW_RATIO = 0.85;
```

### 3.2 `CompactionPart` 无损分界与会话 Schema

- `createSession()` 返回：
  ```js
  { messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 }
  ```
- 分界节点对象结构（插入 `session.messages` 中，不删旧记录）：
  ```js
  {
    role: 'compaction',
    id: 'cmp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    summary: summaryText,
    usedLlm: !!usedLlm,
    droppedCount: older.length,
    at: new Date().toISOString(),
  }
  ```
- 压缩行为改造（`compactConversation(session, rawCfg, opts)`）：
  - 仅扫描**最后一个 `role === 'compaction'` 之后**的消息切片作为当前活跃区间 `active`；
  - 计算分割点 `splitAt`，若 `active[splitAt].role === 'tool'` 则继续前移，**严禁把 `assistant(toolCalls)` 与其后续 `tool` 结果切开**；
  - 生成 4 栏摘要（LLM 摘要优先，强制 `disableThinking: true`、`tools: []`、`maxTokens: 600`；失败或 `localOnly: true` 时回退 `buildLocalCompactionSummary(older)`）；
  - **无损插入分界节点**：保留 `older` 在 `session.messages` 中（前端仍可浏览），在 `splitAt` 之前插入 `compactionPart`（即 `[...historyBeforeActive, ...older, compactionPart, ...recent]`），同时更新 `session.compactedSummary = summaryText` 保持向后兼容。
- 新增 `buildModelMessages(messages, legacySummary)`：
  - 反向查找最后一个 `role === 'compaction'` 的索引 `ci`；
  - 若 `ci >= 0`：返回 `[{ role: 'user', content: '<compacted_history>\n' + messages[ci].summary + '\n</compacted_history>' }].concat(messages.slice(ci + 1))`；
  - 若 `ci < 0` 且传入非空 `legacySummary`：在头部注入 `<compacted_history>` 锚点消息；
  - 过滤掉任何残留的 `role === 'compaction'` 对象，确保发给三套厂商 API 的消息数组合法；
  - **关键收益**：`SYSTEM_PROMPT` 恒定不变，不再随压缩动态变化，最大化保留 Prompt Cache 前缀命中率！
- 新增 `sliceMessagesForPersistence(messages, maxCount)`（供 `ai-drawer.js` 的 `saveChat()` 调用）：
  - 若存在最新 `role === 'compaction'`，优先从该分界节点开始保留其后消息；
  - 否则取末尾 `maxCount` 条；
  - 裁剪起点若落在 `role === 'tool'`，继续前移直到越过对应的 `assistant(toolCalls)`，杜绝持久化恢复后出现孤立 `tool` 消息报错。

### 3.3 真实 `usage` 优先的 `isOverflow(session, cfg, system, tools)`

```js
function isOverflow(session, cfg, system, tools) {
  var P = global.AiProviders;
  var caps = (P && P.resolveModelCaps) ? P.resolveModelCaps(cfg && cfg.model) : { contextLimit: 64000, maxOutput: 8192, defaultOutput: 8192 };
  var budget = (P && P.recommendedBudget) ? P.recommendedBudget(cfg) : ((cfg && cfg.tokenBudget) || 16000);
  var effMaxOut = Math.min(caps.maxOutput, Math.max((cfg && cfg.maxTokens) || caps.defaultOutput, (cfg && cfg.thinkingEffort === 'high') ? 16384 : 0));
  var modelMsgs = buildModelMessages(session && session.messages, session && session.compactedSummary);
  var effectiveTokens = 0;
  var source = 'estimate';
  if (session && session.lastUsage && Number(session.lastUsage.totalInputTokens) > 0 && Number.isFinite(session.lastUsageMsgCount)) {
    var tail = (session.messages || []).slice(Math.max(0, session.lastUsageMsgCount));
    effectiveTokens = Number(session.lastUsage.totalInputTokens) + estimateTokens(tail, '', []);
    source = 'usage';
  } else {
    effectiveTokens = estimateTokens(modelMsgs, system, tools);
  }
  var overflow = effectiveTokens >= Math.floor(budget * COMPACT_OVERFLOW_RATIO) ||
    (effectiveTokens + effMaxOut >= caps.contextLimit - 2048);
  return { overflow: overflow, effectiveTokens: effectiveTokens, budget: budget, contextLimit: caps.contextLimit, source: source };
}
```

> 每次 `runTurn` 收到模型返回且 `acc.usage.totalInputTokens > 0` 时，同时更新 `session.lastUsage = acc.usage` 与 `session.lastUsageMsgCount = s.messages.length`（记录在本次 `assistantMsg` push **之前或之后**需保持口径一致：推荐记录为发送本次请求时的 `s.messages.length` 之后再把新加消息计入 `tail`；或直接记录 `s.messages.length` 并在下一次调用前把 `assistant + tool` 新增量加在 `tail` 上）。推荐精确口径：**在 `s.messages.push(assistantMsg)` 之后立即记录 `session.lastUsageMsgCount = s.messages.length`**（忽略 `assistantMsg` 本身输出 token 与后续 `input` 的微差，或者把 `totalInputTokens + outputTokens` 存好更稳妥）。最干净做法：保存 `lastUsageMsgCount = reqMsgCount`（发起该次 LLM 调用时 `modelMsgs` 对应的 `s.messages.length`），这样 `tail` 恰好等于那次请求之后新增的 `assistant` + `tool` + 新 `user` 消息，零重复计算。

### 3.4 Token 保护窗裁剪 `pruneToolOutputs(messages, opts)`

- 保留原名导出 `compactToolObservations` 指向同一实现（向后兼容）。
- 参数 `{ keepRecentToolTurns = 2, maxChars = 1200, protectTokens = PRUNE_PROTECT_TOKENS, minReclaimTokens = PRUNE_MINIMUM_TOKENS, force = false }`：
  1. 定位最后一个 `role === 'compaction'` 索引 `startIdx = ci >= 0 ? ci + 1 : 0`；
  2. 只对 `[startIdx, list.length)` 内的 `role === 'tool'` 做扫描；
  3. 从尾向前遍历 `tool` 消息，维护累计 `seenToolTokens` 与 `seenToolCount`：
     - 处于最近 `keepRecentToolTurns * 2` 条以内，**或** `seenToolTokens < protectTokens`（当 `!force`）时，受保护跳过；
     - 已折叠（`content.indexOf('[已折叠工具 ') === 0`）或长度 `<= maxChars` 时跳过；
     - 其余加入候选列表，并累加 `reclaimTokens = countTextTokens(txt) - countTextTokens(summary)`；
  4. 若 `!force && reclaimTokens < minReclaimTokens`：**直接放弃本次裁剪**（返回 `{ messages: list, foldedCount: 0, reclaimedTokens: 0, skipped: true }`），避免为了省几百 token 破坏上游 Prompt Cache；
  5. 否则逐条替换为 `summarizeToolOutput(m.name, txt)`，并附带 `compacted: true, pruned: true`。
- **注意兼容旧单测**：`_test/ai-copilot.test.mjs` 中测试 `compactToolObservations(ev.messages, { keepRecentToolTurns: 2, maxChars: 200 })` 时，若走旧别名 `compactToolObservations` 且未显式传 `minReclaimTokens`/`protectTokens`，应默认视为 `force: true`（或测试里显式传 `protectTokens: 0, minReclaimTokens: 0`）；推荐 `compactToolObservations` 薄封装为默认透传 `{ protectTokens: 0, minReclaimTokens: 0 }` 兼容旧语义，而 `runTurn` 内部直接调用带保护窗默认值的 `pruneToolOutputs`。

### 3.5 `runTurn` 三级防线执行顺序

1. `evictStaleSnapshots(s.messages, {})`（仅淘汰历史盘面快照，保留最新快照）；
2. `pruneToolOutputs(s.messages, { keepRecentToolTurns: 2, maxChars: 1200 })`（token 保护窗 + 最小回收门槛）；
3. `isOverflow(s, cfg, SYSTEM_PROMPT, tools)`：若 `overflow === true`，调用 `compactConversation(s, cfg, { keepRecent: 4, signal: o.signal, fetchImpl: o.fetchImpl, localOnly: !!o.compactLocalOnly })`；
4. `buildModelMessages(s.messages, s.compactedSummary)` 生成本次真正发给 `streamChat` 的消息数组，**始终保持 `system = SYSTEM_PROMPT` 恒定不变**。

---

## 4. 机制 3 — 对标 OpenCode `session/processor.ts`：死循环熔断器 (`DOOM_LOOP_THRESHOLD = 3`)

**改动文件**：`apps/terminal/js/ai-harness.js`

1. 定义常量 `var DOOM_LOOP_THRESHOLD = 3;`。
2. 新增 `stableStringify(val)`：对普通对象按 `Object.keys(val).sort()` 递归序列化，保证 `{ a: 1, b: 2 }` 与 `{ b: 2, a: 1 }` 生成完全一致的签名：
   ```js
   sig = tc.name + '::' + stableStringify(parsedArgs);
   ```
3. 在 `runTurn` 内维护 `lastSig = ''`、`repeatCount = 0`、`doomLoopTriggered = false`、`forceFinalText = false`：
   - 每次模型返回 `tCalls` 后遍历每个 `tc`（兼容同一步重复调用多个完全相同工具，以及跨步连续调用同一签名）；
   - 若 `sig === lastSig`，`repeatCount++`；否则 `lastSig = sig; repeatCount = 1`；
   - 当 `repeatCount >= threshold`（`threshold = Number(o.doomLoopThreshold) || DOOM_LOOP_THRESHOLD`）：
     - **跳过执行**该工具；
     - 向 `results` 注入结构化错误回执：
       ```js
       {
         name: tc.name, durationMs: 0, isError: true, truncated: false,
         text: JSON.stringify({ ok: false, isError: true, circuitBreaker: 'doom_loop', error: '已连续 ' + repeatCount + ' 次以完全相同参数调用 ' + tc.name + '，触发熔断保护。请停止重复调用，直接基于已有事实作答或说明数据缺失。' }),
       }
       ```
     - 置 `doomLoopTriggered = true; forceFinalText = true;`；
     - 调用 `if (o.onDoomLoop) o.onDoomLoop(tc.name, parsedArgs, repeatCount);`；
   - 下一步调用模型时，若 `forceFinalText === true`，传入 `tools: []` 强制模型基于已有事实收敛收尾（避免无限空转）。
4. `runTurn` 返回对象新增 `doomLoopTriggered: doomLoopTriggered`。

---

## 5. 机制 4 — 对标 OpenCode 工具输出入口截断 (`truncateToolOutput`)

**改动文件**：`apps/terminal/js/ai-harness.js`

1. 新增 `truncateToolOutput(toolName, rawText, opts)`（默认 `{ maxChars: 6000, maxLines: 120 }`）：
   - 未超限（`text.length <= maxChars && lineCount <= maxLines`）直接返回 `{ text: text, truncated: false, rawChars: text.length }`；
   - 若能 `JSON.parse(text)` 且为普通对象，优先做**金融结构化裁剪**：
     - 保留顶层标量及关键摘要键：`symbol`、`name`、`via`、`meta`、`summary`、`count`、`quote`、`kline`、`valuation`、`peTtm`、`error`、`isError`；
     - 对时间序列数组（`rows`、`klines`、`series`、`data` 若为数组且长度 `> 16`）：保留**前 8 项 + 后 8 项**，并在同级写 `<key>_omitted = len - 16`；
     - 对列表数组（`items`、`quotes`、`matches`、`events`、`announcements`、`holdings`、`news` 若长度 `> 12`）：保留**前 12 项**，并在同级写 `<key>_omitted = len - 12`；
     - 注入 `_truncated: { originalChars: text.length, tool: toolName, hint: '结果已按金融结构截断；如需明细请缩小 days / limit / keyword 参数后重查' }`；
     - 重新 `JSON.stringify(slim)`，若长度已 `<= maxChars` 直接返回 `{ text: slimStr, truncated: true, rawChars: text.length }`；
   - 若非 JSON 或结构化裁剪后仍超 `maxChars`：执行纯文本头尾截断，保留前 `Math.floor(maxChars * 0.65)` 字符 + `\n...[已截断 ${omitted} 字符（原始 ${text.length}）；请缩小工具查询范围]...\n` + 后 `Math.floor(maxChars * 0.25)` 字符。
2. 在 `executeTool(name, args, opts)` 中对序列化后的 `rawText` 立即调用 `truncateToolOutput`：
   - 返回对象增加 `truncated: tr.truncated` 和 `rawChars: tr.rawChars`；
   - `runTurn` 的 `toolTrace` 条目同步增加 `truncated: !!out.truncated`、`rawChars: out.rawChars`，并透传给 `o.onToolEnd`。
3. 导出 `truncateToolOutput`、`stableStringify`、`isOverflow`、`pruneToolOutputs`、`buildModelMessages`、`sliceMessagesForPersistence`、`PRUNE_PROTECT_TOKENS`、`PRUNE_MINIMUM_TOKENS`、`DOOM_LOOP_THRESHOLD`。

---

## 6. 机制 5 — 对标 OpenCode `session/retry.ts`：带上限指数退避重试 + `Retry-After` 透传

**改动文件**：`scripts/serve.mjs`、`apps/terminal/js/ai-providers.js`

### 6.1 `scripts/serve.mjs` 透传限流响应头

在 `streamUpstreamLlm` 构造 `resHeaders` 处（约第 834~840 行）：

```js
const resHeaders = {
  'Content-Type': ct,
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
};
for (const hk of ['retry-after', 'retry-after-ms', 'x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']) {
  if (upRes.headers[hk] !== undefined) resHeaders[hk] = String(upRes.headers[hk]);
}
```

> 再次确认：**保留 `res.once('close', onClientClose)` + `!res.writableEnded`**，绝不回退。

### 6.2 `ai-providers.js` 退避重试器

1. 常量：
   ```js
   var RETRY_CONFIG = {
     maxRetries: 3,
     initialDelayMs: 1200,
     backoffFactor: 2,
     maxDelayMs: 15000,
     maxRetryAfterMs: 30000,
     jitterRatio: 0.2,
   };
   ```
2. `parseRetryAfterMs(headers)`：
   - 支持 `Headers` 实例（`.get(k)`）或普通对象（大小写不敏感）；
   - 优先解析 `retry-after-ms`（有限正数直接钳制到 `[0, maxRetryAfterMs]`）；
   - 再解析 `retry-after`：纯数字按秒 `× 1000`；日期字符串按 `Date.parse(v) - Date.now()`；
   - **强制上限 `maxRetryAfterMs = 30000`（30s）**，杜绝 OpenCode 早期无上限指数退避 bug。
3. `isRetryableError(status, errText, err)`：
   - `err && err.name === 'AbortError'` → `false`；
   - HTTP 状态码在 `408, 429, 500, 502, 503, 504, 529` → `true`；
   - 其他 4xx（400/401/403/404/422）→ `false`；
   - 无 HTTP 状态码且为瞬态网络异常（`TypeError` / `ECONNRESET` / `timeout` / `Failed to fetch`）→ `true`。
4. `sleepAbortable(ms, signal)`：
   - 只用 `setTimeout` + `signal.addEventListener('abort', ...)`；
   - 中止时立即 `clearTimeout` 并 reject 一个 `AbortError`（`err.name = 'AbortError'`）。
5. 集成进 `streamChat(rawCfg, payload, callbacks)`：
   - 允许通过 `callbacks.retryConfig` 覆盖（方便单测传 `initialDelayMs: 5` 秒跑）；
   - 仅在 **HTTP 建连与非 2xx 响应阶段（尚未读取任何 SSE 数据块）**执行最多 `maxRetries` 次退避重试；**一旦 `reader.read()` 开始返回有效流内容，严禁自动重试**（防止重复吐字）；
   - 计算延迟：`retryAfterMs !== null ? retryAfterMs : Math.min(maxDelayMs, initialDelayMs * Math.pow(backoffFactor, attempt - 1))`，无 `Retry-After` 时加 `±jitterRatio` 随机抖动；
   - 每次等待前触发 `if (cb.onRetry) cb.onRetry({ attempt, maxRetries, delayMs, status, reason })`；
   - 与现有 HTTP 400 `canRetryNoThink` 保持兼容（400 思考参数回退仍只走一次且不消耗 429/5xx 退避计数）。
   - `ai-harness.js` 的 `runTurn` 透传 `onRetry: o.onRetry` 给 `streamChat`。

---

## 7. 机制 6 — 前端交互闭环：继续生成、多会话、`Alt+T` 快捷键、重试/熔断提示与排版收口

**改动文件**：`apps/terminal/js/ai-drawer.js`、`apps/terminal/js/store.js`、`apps/terminal/css/ui/03-panels.css`

### 7.1 `store.js` 安全隔离

在两处正则同时加入 `aiSessions`：
- 第 111 行：`const skip = /^(cache_|last_|quotes_|macroCnUs|aiCfg|aiChat|aiWin|aiOrb|aiSessions)/;`
- 第 166 行：`if (key && /^(cache_|last_|quotes_|macroCnUs|aiCfg|aiChat|aiWin|aiOrb|aiSessions)/.test(String(key))) return;`

### 7.2 截断一键「继续生成」与中止保留

- 当 `turnRes.truncated === true` 时，`aiMsg.truncated = true`；渲染时在 `.ai-err` 内附带：
  `<button type="button" class="ai-hbtn ai-cont-btn" data-aiaction="continue">继续生成</button>`
- 点击 `data-aiaction="continue"` 调用 `sendMessage('请紧接上一条未完成的输出继续补完，不要重复已输出内容。', { skipSnapshot: true })`（不重复塞入 `screen_snapshot`，节省上下文 token）。
- 用户点击「停止」（`AbortError`）时：若 `aiMsg.text` 或 `aiMsg.reasoning` 非空，补一条 `{ role: 'assistant', content: aiMsg.text, reasoning: aiMsg.reasoning, aborted: true, at: new Date().toISOString() }` 进 `session.messages` 并 `saveChat()`，确保下次追问不断片。

### 7.3 轻量多会话持久化（`gfd_aiSessionsV1`，上限 8 个）

- 数据结构（存 `localStorage` 键 `gfd_aiSessionsV1`）：
  ```js
  {
    activeId: 's_...',
    order: ['s_...'], // 最近活跃在前，最多 8 个
    byId: {
      's_...': {
        id: 's_...',
        title: '贵州茅台 · K线走势',
        updatedAt: '2026-12-26T12:00:00.000Z',
        messages: [],
        compactedSummary: '',
        lastUsage: null,
        lastUsageMsgCount: 0,
        uiMsgs: [],
      }
    }
  }
  ```
- **平滑迁移**：首次启动若无 `aiSessionsV1` 但存在旧 `aiChatV1`，自动创建默认会话迁入（不删 `aiChatV1` 亦可保留只读兜底，避免回滚丢失）。
- **持久化保护**：写回 `messages` 时统一调用 `AiHarness.sliceMessagesForPersistence(session.messages, 24)`，保证从最新 `CompactionPart` 起保留且不切断工具调用对。
- **UI**：在 `.ai-ctx-bar` 顶部或紧邻标题栏下放精简会话行 `.ai-sess-row`：
  - `<select id="aiSessSelect" class="ai-sel-sm ai-sess-sel" aria-label="切换对话会话"></select>`
  - `<button type="button" class="ai-hbtn" data-aiaction="newsession" title="新建空白会话">新会话</button>`
- 自动命名：当前会话首条用户提问时，优先生成 `(snap.focus.name || snap.focus.symbol) + ' · ' + text.slice(0, 10)`，否则 `text.slice(0, 16)`。
- 切换会话或点「新会话」时若 `busy`，先 `abortCtl.abort()` 并保存当前已生成部分。
- `AiDrawer` 对象新增暴露 `SESSIONS_KEY: 'aiSessionsV1'`。

### 7.4 实时状态提示、真实 Token 仪表与 `Alt+T` 快捷键

- `onRetry` 回调：更新 `aiMsg.statusText = '上游限流/波动（' + (ev.status || '网络') + '），' + (ev.delayMs / 1000).toFixed(1) + 's 后重试（' + ev.attempt + '/' + ev.maxRetries + '）…'`，流恢复出字时清空。
- `onDoomLoop` 回调：向 `uiMsgs` 或 `aiMsg.note` 写入 `已触发死循环熔断保护：连续重复调用 <toolName>，改为直接总结。`
- `updateTokenMeter`：若 `session.lastUsage && session.lastUsage.totalInputTokens > 0`，显示真实 `totalInputTokens`（标记 `· 实测` 或在 `title` 中显示 `实测输入 X / 缓存命中 Y / 模型上限 Z`）；否则保持估算 `~X.Xk / Yk`。
- `CompactionPart` 渲染：在 `renderMessages` 里支持 `m.role === 'compaction'` 渲染为克制的居中分界线 `.ai-cmp-divider`（可折叠查看 4 栏交接摘要），历史消息继续完整可见（若存在多段分界可只对用户展示 `uiMsgs` 中的分界提示条）。
- **`Alt+T` 快捷键**（注意：绝不占用浏览器保留的 `Ctrl+T`！）：
  - 在 `isOpen === true` 且未按 Ctrl/Meta 时，按 `Alt+T` 按顺序循环切换 `['auto', 'low', 'medium', 'high', 'off']`；
  - 同步更新 `cfg.thinkingEffort`、`saveCfg(cfg)`、`#aiThinkQuick.value`、`#aiCfgThink.value`，并给一条简短状态提示。
- **UI 排版收口（顺手修此前 QA 小瑕疵）**：
  - 将 `复制盘面` 按钮从 `.ai-ctx-opts` 移到 `.ai-ctx-top` 中「解读本页」左侧，使 `.ai-ctx-opts`（`附带盘面` / `K线截图` / `调用工具` / `思考: ...`）在 400px 浮窗宽度下单行整齐排布，不再单独折到第二行。

---

## 8. 推荐施工顺序（Step 1 → Step 7）

1. **Step 1**：改 `scripts/serve.mjs`（透传 `retry-after` 等 4 个头）与 `apps/terminal/js/store.js`（两处正则加入 `aiSessions`）。
2. **Step 2**：改 `apps/terminal/js/ai-providers.js`（机制 1 + 机制 5）。
3. **Step 3**：改 `apps/terminal/js/ai-harness.js`（机制 2 + 机制 3 + 机制 4，并透传 `onRetry` / `onDoomLoop`）。
4. **Step 4**：改 `apps/terminal/js/ai-drawer.js` 与 `apps/terminal/css/ui/03-panels.css`（机制 6 全部交互与样式收口，顺手检查 `:focus-visible` 与令牌合规）。
5. **Step 5**：更新并扩充 `_test/ai-copilot.test.mjs`（见第 9 节测试清单）。
6. **Step 6**：重建 bundle、递增 `?v=`（`index.html` 与 `desktop.html` 保持一致）和 `sw.js` 的 `CACHE` 版本（如 `ofl-v38`），跑全量离线测试与无头 Edge 视觉 QA。
7. **Step 7**：确认全部绿灯且截图无异常后，将 `apps/terminal` 与 `scripts/serve.mjs` 镜像至 `D:\OpenFinLens\resources\app-assets\`（**不要杀掉正在运行的 `OpenFinLens.exe`**），向用户汇报结果并提示重启桌面端。

---

## 9. 必补单测清单（`_test/ai-copilot.test.mjs`）

> 兼容说明：旧用例中 `assert.equal(sess.messages.length, 4)` 对应破坏式压缩，实施后需更新为验证 `compaction` 分界节点存在且 `buildModelMessages(sess.messages)` 为 `[摘要锚点, ...最近 4 条]`。

必测覆盖项：
1. `resolveModelCaps` / `recommendedBudget`：验证 Claude Sonnet 4 / DeepSeek V4 / 未知模型兜底，以及 `tokenBudgetMode: 'manual'` 兼容。
2. 三协议精细 `usage` 解析：
   - Anthropic `message_start` 含 `input_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 900` → 断言 `totalInputTokens === 6000`；
   - OpenAI Chat 与 Responses 的 `cached_tokens` / `reasoning_tokens` 解析正确；
   - Anthropic `buildRequest` 在多轮 user 消息上正确附加第 3 个 `cache_control: { type: 'ephemeral' }` 断点。
3. `isOverflow`：断言有 `lastUsage.totalInputTokens` 时优先走 `source === 'usage'`，无 `lastUsage` 时回退 `source === 'estimate'`。
4. `pruneToolOutputs`：
   - 保护窗内（`seenToolTokens < PRUNE_PROTECT_TOKENS`）不裁剪；
   - 可回收量 `< PRUNE_MINIMUM_TOKENS` 时返回 `skipped: true` 不破缓存；
   - 超阈值时裁剪旧工具输出并保留最近工具结果。
5. `CompactionPart` 无损分界 + `sliceMessagesForPersistence`：
   - 压缩后历史消息仍在 `session.messages` 中；
   - `buildModelMessages` 仅从最后分界点起发送且 `SYSTEM_PROMPT` 恒定；
   - 持久化切片不会把 `assistant(toolCalls)` 与 `tool` 结果切开。
6. `DOOM_LOOP_THRESHOLD` 死循环熔断：
   - 模拟模型连续 3 次返回 `{ name: 'get_quotes', arguments: '{"b":2,"a":1}' }` 与 `'{"a":1,"b":2}'` → 第 3 次不执行 `executor`、注入熔断回执、`doomLoopTriggered === true`、调用 `onDoomLoop`，下一步传入 `tools: []`。
7. `truncateToolOutput` 金融结构化截断：
   - 超长 `rows`（如 200 条）保留前 8 + 后 8 与顶层 `meta`/`summary`/`_truncated`；
   - 超长纯文本保留头 65% + 尾 25% 与提示。
8. 指数退避重试器 + `serve.mjs` 429 `Retry-After` 透传：
   - `parseRetryAfterMs` 正确处理毫秒、秒数、HTTP-date 且钳制上限 `30000ms`；
   - mock `429` + `Retry-After` 两次后 `200` SSE → 自动重试并触发 `onRetry`，最终完整收流；
   - `401` 不重试；`AbortSignal` 中止立刻退出；流开始吐字后报错不重放。
   - `serve.mjs` mock 上游返回 `429` + `Retry-After: 1` → 验证 `/_desktop/llm` 响应头完整透传 `retry-after`。
9. `store.js` 安全隔离：验证 `exportAllRecords()` 排除 `aiSessionsV1`（且不含任何会话内容）。

---

## 10. 构建、验证与桌面端同步命令（Windows PowerShell 5.1）

> PowerShell 5.1 不支持 `&&` / `||`，统一使用 `;` 并检查 `$LASTEXITCODE`。

```powershell
# 1) 重新打包 JS / CSS
Set-Location "d:\57的vibe coding内容\openfin\openfinlens"
node _scripts/build-js-bundle.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node _scripts/build-css.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 2) 关键专项快速校验
node _test/ai-copilot.test.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node _test/tokens.test.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node _test/bundle.test.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node _test/minify.test.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node _test/desktop-app.test.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 3) 完整离线门禁（全部离线组必须通过）
node _test/run-all.mjs --offline; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 4) 镜像到桌面端安装目录（不要 kill OpenFinLens.exe）
robocopy "d:\57的vibe coding内容\openfin\openfinlens\apps\terminal" "D:\OpenFinLens\resources\app-assets\apps\terminal" /E /NFL /NDL /NJH /NJS /NC /NS
if ($LASTEXITCODE -ge 8) { exit $LASTEXITCODE }
Copy-Item -Force "d:\57的vibe coding内容\openfin\openfinlens\scripts\serve.mjs" "D:\OpenFinLens\resources\app-assets\scripts\serve.mjs"
```

**无头 Edge 视觉核验要求**：起本地服务后覆盖 `1440×900` 深色、`1440×900` 日光、`390×844` 移动端底栏，确认：
- `errors: []`、`overflowX: 0`；
- `.ai-ctx-opts` 单行排布无多余换行、`.ai-sess-row` 与「继续生成」按钮不裁切遮挡；
- `Alt+T` 循环切换思考档位时 `#aiThinkQuick` 与 `#aiCfgThink` 双向同步；
- 截图保存至 `openfinlens/_qa/`（已 gitignore）。

---

## 11. 已知踩坑清单（Pitfalls Checklist）

1. **Node `vm` 跨 Realm `assert.deepEqual` 坑**：测试里用 `vm.createContext` 加载浏览器模块，返回对象原型与宿主不同；使用 `node:assert/strict` 的 `assert.deepEqual` 前必须展开浅拷贝 `{ ...obj }`。
2. **自定义压缩器 `_test/minify.test.mjs`**：避免非常规语法或易被误删的分号/正则边界，每次改 JS 必须跑 `minify.test.mjs`。
3. **CSS 令牌守卫 `_test/tokens.test.mjs`**：新按钮与状态标签不要写死像素圆角/字号或 `--down-text`，一律走令牌。
4. **`serve.mjs` SSE 中途掐流坑**：必须保持 `res.once('close')` + `!res.writableEnded`，不可使用 `req.once('close')`。
5. **Anthropic `input_tokens` 坑**：`message_start` 的 `input_tokens` 不包含缓存命中与缓存写入 token，必须三者相加作为 `totalInputTokens`；OpenAI 则相反，`prompt_tokens` 已包含 cached，勿重复相加。
6. **重试防重放坑**：只在收到首个 SSE chunk 之前允许自动重试；流已开始吐字后再断线绝不能重发请求。
7. **`assistant(toolCalls) -> tool` 成对约束**：无论压缩切分还是持久化切片，都严禁留下孤立 `role: 'tool'`，否则三套 API 均会直接返回 HTTP 400。
8. **`store.js` 双处排除**：`exportAllRecords()` 与 `scheduleLocalSync()` 两处正则都要加入 `aiSessions`，缺一不可。
9. **快捷键避让**：用 `Alt+T` 切换思考档位，不要拦截浏览器的 `Ctrl+T`（新开标签页）。
10. **发版同步**：`apps/terminal/index.html` 与 `apps/terminal/desktop.html` 的 `?v=` 必须一致，且与 `apps/terminal/sw.js` 的 `CACHE` 同步递增；改完 `scripts/serve.mjs` 后提醒用户**重启桌面端 OpenFinLens** 才能生效。
