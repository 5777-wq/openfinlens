/* ai-copilot.test.mjs —— 方案三离线专项测试：
 *   1. ScreenSnapshot：盘面精简序列化 / 禁忌字段剔除 / 免 API 文本导出
 *   2. Store 安全隔离：gfd_aiCfgV1 / gfd_aiChatV1 绝不进 user-records.json
 *   3. AiProviders：13 预设（含 OpenCode Go / Command Code / OpenAI / Anthropic）+ 三协议 buildRequest & parseSseLine
 *   4. AiHarness：工具微压缩 / 快照时效淘汰 / token 估算 / 4 栏滚动压缩 / 多步工具循环
 *   5. serve.mjs：/_desktop/live-view、/_desktop/mcp-tool、/_desktop/llm SSRF 拦截与本地 SSE 流透传
 *   6. MCP #23 get_live_view + 23 工具契约同步
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (e) {
    fail++;
    console.error('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n    ') : e));
  }
}

function loadBrowserModule(rel) {
  const ctx = vm.createContext({
    console, JSON, Date, Set, Map, Array, Object, String, Number, Boolean, RegExp, Math, Promise, Error,
    setTimeout, clearTimeout, TextDecoder, TextEncoder,
    module: { exports: {} },
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read(rel), ctx, { filename: rel });
  return ctx;
}

const snapMod = loadBrowserModule('apps/terminal/js/screen-snapshot.js').ScreenSnapshot;
const provMod = loadBrowserModule('apps/terminal/js/ai-providers.js').AiProviders;
const harnessCtx = loadBrowserModule('apps/terminal/js/ai-harness.js');
harnessCtx.AiProviders = provMod;
const harnessMod = harnessCtx.AiHarness;

const toolsMod = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
const { startServer } = await import(pathToFileURL(path.join(ROOT, 'scripts/serve.mjs')).href);

console.log('◆ ai-copilot.test.mjs');

await test('ScreenSnapshot：精简序列化 / 最多 8 根 K 线 / 无禁忌字段 / 文本导出', () => {
  const quotes = new Map([
    ['sh000001', { symbol: 'sh000001', name: '上证指数', price: 3500, changePct: 0.85, quoteAt: 1798260000000 }],
    ['usNVDA', { symbol: 'usNVDA', name: '英伟达', price: 140, changePct: 2.34, open: 137, high: 141, low: 136, prevClose: 136.8, quoteAt: 1798260100000 }],
  ]);
  const bars = Array.from({ length: 30 }, (_, i) => ({
    time: '2026-11-' + String(i + 1).padStart(2, '0'),
    open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i,
  }));
  const snap = snapMod.capture({
    tab: 'us', primary: 'market', view: 'detail', zone: 'overview',
    theme: 'nexus', updown: 'red', quotes,
    breadth: { total: 5000, up: 3200, down: 1700, limitUp: 65, limitDown: 5, score: 65.3, medianPct: 0.8 },
    detail: { symbol: 'usNVDA', name: '英伟达', code: 'NVDA', market: 'us' },
    detailPeriod: 'day',
    detailMACfg: { lines: [{ type: 'ma', n: 5, on: true }], panes: [{ key: 'rsi' }] },
    detailBars: bars,
    news: [{ title: '美联储发布会议纪要', source: '金十', time: 1798260000000, important: true }],
  }, { maxBars: 8, maxNews: 5 });

  assert.equal(snap.schemaVersion, 1);
  assert.equal(snap.focus.symbol, 'usNVDA');
  assert.equal(snap.focus.klineSummary.barsCount, 30);
  assert.equal(snap.focus.klineSummary.recentBars.length, 8);
  assert.ok(!/\bvolume\b/i.test(JSON.stringify(snap)), '快照不得含 volume 字段');
  const txt = snapMod.toPromptText(snap);
  assert.ok(txt.includes('英伟达') && txt.includes('DATA') && txt.includes('CORRELATION'));
});

await test('Store.exportAllRecords 安全隔离：绝不导出 aiCfgV1 / aiChatV1 / aiSessionsV1', () => {
  const data = new Map([
    ['gfd_watchlist', JSON.stringify([{ symbol: 'sh600519', name: '贵州茅台', market: 'cn' }])],
    ['gfd_aiCfgV1', JSON.stringify({ preset: 'opencode-go', apiKey: 'sk-SUPER-SECRET' })],
    ['gfd_aiChatV1', JSON.stringify({ messages: [{ content: 'private' }] })],
    ['gfd_aiWinV1', JSON.stringify({ left: 100, top: 80 })],
    ['gfd_aiOrbV1', JSON.stringify({ left: 1300, top: 760 })],
    ['gfd_aiSessionsV1', JSON.stringify({
      activeId: 's1', order: ['s1'],
      byId: { s1: { id: 's1', title: 'private-session-title', messages: [{ role: 'user', content: 'private-session-body' }] } },
    })],
  ]);
  const ls = {
    get length() { return data.size; },
    key: (i) => Array.from(data.keys())[i] || null,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, v),
  };
  const ctx = vm.createContext({
    console, JSON, Date, Set, Array, Object, String, Number, Boolean, RegExp, Math,
    localStorage: ls, location: { pathname: '/' },
    setTimeout: () => ({ unref() {} }), clearTimeout() {},
  });
  ctx.window = ctx;
  vm.runInContext(read('apps/terminal/js/store.js'), ctx, { filename: 'store.js' });
  const exp = ctx.Store.exportAllRecords();
  assert.equal(exp.watchlist.length, 1);
  assert.equal(exp.other.aiCfgV1, undefined);
  assert.equal(exp.other.aiChatV1, undefined);
  assert.equal(exp.other.aiWinV1, undefined);
  assert.equal(exp.other.aiOrbV1, undefined);
  assert.equal(exp.other.aiSessionsV1, undefined);
  assert.ok(!JSON.stringify(exp).includes('sk-SUPER-SECRET'));
  assert.ok(!JSON.stringify(exp).includes('private-session-title'));
  assert.ok(!JSON.stringify(exp).includes('private-session-body'));
  const storeSrc = read('apps/terminal/js/store.js');
  assert.equal((storeSrc.match(/aiOrb\|aiSessions/g) || []).length, 2, 'exportAllRecords 与 scheduleLocalSync 两处正则都必须排除 aiSessions');
});

await test('AiProviders：13 预设齐全 + OpenCode Go / Command Code / OpenAI / Anthropic 三协议构造与 SSE 解析', async () => {
  assert.equal(provMod.PRESETS.length, 13);
  const ogo = provMod.presetById('opencode-go');
  const cmd = provMod.presetById('command-code');
  assert.equal(ogo.baseUrl, 'https://opencode.ai/zen/go/v1');
  assert.equal(ogo.extraHeaders['x-opencode-session'], 'openfinlens');
  assert.equal(cmd.baseUrl, 'https://api.commandcode.ai/provider/v1');
  assert.ok(cmd.modelsHint.includes('deepseek/deepseek-v4.1-flash'), 'Command Code 预设应含 deepseek/deepseek-v4.1-flash');
  const drawerCtx = loadBrowserModule('apps/terminal/js/ai-drawer.js');
  assert.equal(typeof drawerCtx.AiDrawer.mountOrb, 'function');
  assert.equal(typeof drawerCtx.AiDrawer.toggle, 'function');
  assert.equal(typeof drawerCtx.AiDrawer.interpretCurrentPage, 'function');

  const msgs = [{ role: 'user', content: 'hi', image: { dataUrl: 'data:image/jpeg;base64,AA==' } }];
  const tools = [{ name: 'get_quotes', description: 'quotes', parameters: { type: 'object', properties: {} } }];

  const rChat = provMod.buildRequest({ preset: 'opencode-go', apiKey: 'k1', model: 'gpt-5.2' }, { system: 'sys', messages: msgs, tools });
  assert.equal(rChat.url, 'https://opencode.ai/zen/go/v1/chat/completions');
  assert.equal(rChat.headers.authorization, 'Bearer k1');
  assert.equal(rChat.headers['x-opencode-session'], 'openfinlens');
  assert.equal(rChat.body.messages[1].content[1].type, 'image_url');

  const rResp = provMod.buildRequest({ preset: 'command-code', protocol: 'openai-responses', apiKey: 'k2', model: 'gpt-5' }, { system: 'sys', messages: msgs, tools });
  assert.equal(rResp.url, 'https://api.commandcode.ai/provider/v1/responses');
  assert.equal(rResp.body.input[0].content[1].type, 'input_image');

  const rAnth = provMod.buildRequest({ preset: 'anthropic', apiKey: 'k3', model: 'claude-sonnet-4-6' }, { system: 'sys', messages: msgs, tools });
  assert.equal(rAnth.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(rAnth.headers['x-api-key'], 'k3');
  assert.equal(rAnth.body.system[0].cache_control.type, 'ephemeral');
  assert.equal(rAnth.body.messages[0].content[0].type, 'image');
  assert.equal(rAnth.body.max_tokens, 8192);

  // Thinking effort / max_tokens across 3 protocols + DeepSeek tool reasoning_content echo
  const dsHigh = provMod.buildRequest({
    preset: 'command-code', apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash', thinkingEffort: 'high',
  }, { system: 's', messages: [{ role: 'assistant', content: '', reasoning: 'thought', toolCalls: [{ id: 't1', name: 'get_quotes', arguments: '{}' }] }] });
  assert.equal(dsHigh.body.reasoning_effort, 'high');
  assert.deepEqual({ ...dsHigh.body.thinking }, { type: 'enabled' });
  assert.equal(dsHigh.body.max_tokens, 16384);
  assert.equal(dsHigh.body.messages[1].reasoning_content, 'thought');

  const dsOff = provMod.buildRequest({ preset: 'command-code', apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash', thinkingEffort: 'off' }, { system: 's', messages: msgs });
  assert.deepEqual({ ...dsOff.body.thinking }, { type: 'disabled' });

  const respLow = provMod.buildRequest({ preset: 'openai', protocol: 'openai-responses', apiKey: 'k', model: 'o4-mini', thinkingEffort: 'low' }, { system: 's', messages: msgs });
  assert.equal(respLow.body.reasoning.effort, 'low');
  assert.equal(respLow.body.max_output_tokens, 8192);

  const anthHigh = provMod.buildRequest({ preset: 'anthropic', apiKey: 'k', model: 'claude-sonnet-4-6', thinkingEffort: 'high' }, { system: 's', messages: msgs });
  assert.equal(anthHigh.body.thinking.budget_tokens, 10240);
  assert.ok(anthHigh.body.max_tokens > anthHigh.body.thinking.budget_tokens);

  // SSE parsing across all 3 protocols
  const acc1 = provMod.createStreamAccumulator();
  provMod.parseSseLine('openai-chat', '', JSON.stringify({ choices: [{ delta: { reasoning_content: 'think ', content: 'hi', tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_quotes', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }), acc1);
  assert.equal(acc1.reasoning, 'think ');
  assert.equal(acc1.text, 'hi');
  assert.equal(acc1.toolCalls[0].name, 'get_quotes');

  const acc2 = provMod.createStreamAccumulator();
  provMod.parseSseLine('openai-responses', 'response.output_text.delta', JSON.stringify({ delta: 'world' }), acc2);
  provMod.parseSseLine('openai-responses', 'response.function_call_arguments.done', JSON.stringify({ call_id: 'f1', name: 'get_news', arguments: '{"limit":3}' }), acc2);
  assert.equal(acc2.text, 'world');
  assert.equal(acc2.toolCalls[0].name, 'get_news');

  const acc3 = provMod.createStreamAccumulator();
  provMod.parseSseLine('anthropic-messages', 'content_block_start', JSON.stringify({ index: 0, content_block: { type: 'tool_use', id: 'tu1', name: 'search_glossary' } }), acc3);
  provMod.parseSseLine('anthropic-messages', 'content_block_delta', JSON.stringify({ index: 0, delta: { type: 'input_json_delta', partial_json: '{"id":"cpi"}' } }), acc3);
  provMod.parseSseLine('anthropic-messages', 'content_block_stop', JSON.stringify({ index: 0 }), acc3);
  provMod.parseSseLine('anthropic-messages', 'content_block_delta', JSON.stringify({ index: 1, delta: { type: 'text_delta', text: 'ok' } }), acc3);
  assert.equal(acc3.toolCalls[0].arguments, '{"id":"cpi"}');
  assert.equal(acc3.text, 'ok');

  // Reasoning alias + inline <think> tags + finish_reason: length
  const acc4 = provMod.createStreamAccumulator();
  provMod.parseSseLine('openai-chat', '', JSON.stringify({ choices: [{ delta: { reasoning: 'alt-r ' } }] }), acc4);
  provMod.parseSseLine('openai-chat', '', JSON.stringify({ choices: [{ delta: { content: '<thi' } }] }), acc4);
  provMod.parseSseLine('openai-chat', '', JSON.stringify({ choices: [{ delta: { content: 'nk>inner</think>ans' }, finish_reason: 'length' }] }), acc4);
  assert.equal(acc4.reasoning, 'alt-r inner');
  assert.equal(acc4.text, 'ans');
  assert.equal(acc4.finishReason, 'length');

  // Trailing SSE line without trailing newline + HTTP 400 retry without thinking param
  const mkStreamRes = (text) => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: new TextEncoder().encode(text) };
          },
        };
      },
    },
  });
  let retryCalls = 0;
  const retryAcc = await provMod.streamChat(
    { preset: 'command-code', apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash', thinkingEffort: 'high' },
    { system: 's', messages: [{ role: 'user', content: 'hi' }] },
    {
      fetchImpl: async () => {
        retryCalls++;
        if (retryCalls === 1) return { ok: false, status: 400, text: async () => 'unknown field reasoning_effort' };
        return mkStreamRes('data: {"choices":[{"delta":{"content":"tail-ok"},"finish_reason":"stop"}]}');
      },
    }
  );
  assert.equal(retryCalls, 2);
  assert.equal(retryAcc.text, 'tail-ok');
  assert.ok(retryAcc.thinkingFallbackNote.length > 0);
});

await test('机制1：模型能力表 / 动态预算 / 三协议精细 usage / Anthropic 多断点缓存', () => {
  const capsClaude = provMod.resolveModelCaps('claude-sonnet-4-6');
  assert.equal(capsClaude.contextLimit, 200000);
  assert.equal(capsClaude.maxOutput, 32768);
  assert.equal(capsClaude.promptCache, true);
  const capsDs = provMod.resolveModelCaps('deepseek/deepseek-v4.1-flash');
  assert.equal(capsDs.contextLimit, 128000);
  assert.equal(capsDs.maxOutput, 16384);
  assert.equal(capsDs.cnThinking, true);
  const capsGpt = provMod.resolveModelCaps('openai/gpt-5.2');
  assert.equal(capsGpt.contextLimit, 128000);
  assert.equal(capsGpt.maxOutput, 32768);
  const capsGemini = provMod.resolveModelCaps('gemini-2.5-flash');
  assert.equal(capsGemini.contextLimit, 200000);
  const capsUnknown = provMod.resolveModelCaps('my-private-model');
  assert.equal(capsUnknown.contextLimit, 64000);
  assert.equal(capsUnknown.maxOutput, 8192);
  assert.equal(capsUnknown.reasoning, false);

  assert.equal(provMod.recommendedBudget({ preset: 'anthropic', model: 'claude-sonnet-4-6' }), 64000);
  assert.equal(provMod.recommendedBudget({ preset: 'openai', model: 'gpt-4.1' }), 64000);
  assert.equal(provMod.recommendedBudget({ preset: 'openai', model: 'my-private-model' }), 40181);
  const cfgManual = provMod.normalizeCfg({ preset: 'openai', model: 'gpt-4.1', tokenBudget: 16000 });
  assert.equal(cfgManual.tokenBudget, 16000);
  assert.equal(cfgManual.tokenBudgetMode, 'manual');
  assert.equal(provMod.recommendedBudget({ preset: 'openai', model: 'gpt-4.1', tokenBudget: 16000 }), 16000);
  const cfgAuto = provMod.normalizeCfg({ preset: 'openai', model: 'gpt-4.1', tokenBudget: 16000, tokenBudgetMode: 'auto' });
  assert.equal(cfgAuto.tokenBudgetMode, 'auto');
  assert.equal(provMod.recommendedBudget({ preset: 'openai', model: 'gpt-4.1', tokenBudget: 16000, tokenBudgetMode: 'auto' }), 64000);

  const rDefaultMax = provMod.buildRequest({ preset: 'openai', model: 'gpt-4.1', maxTokens: 32768 }, { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(rDefaultMax.body.max_tokens, 16384, '默认输出应受模型能力表 caps.maxOutput 约束');
  const rExplicitMax = provMod.buildRequest({ preset: 'openai', model: 'gpt-4.1' }, { messages: [{ role: 'user', content: 'hi' }], maxTokens: 20000 });
  assert.equal(rExplicitMax.body.max_tokens, 20000, '显式 p.maxTokens 仍允许覆盖');

  // Anthropic message_start: input_tokens 不含缓存命中/新建，必须三者相加
  const accA = provMod.createStreamAccumulator();
  provMod.parseSseLine('anthropic-messages', 'message_start', JSON.stringify({
    type: 'message_start',
    message: { usage: { input_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 900 } },
  }), accA);
  assert.equal(accA.usage.inputTokens, 100);
  assert.equal(accA.usage.cachedInputTokens, 5000);
  assert.equal(accA.usage.cacheCreationTokens, 900);
  assert.equal(accA.usage.totalInputTokens, 6000);
  provMod.parseSseLine('anthropic-messages', 'message_delta', JSON.stringify({
    delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 42 },
  }), accA);
  assert.equal(accA.usage.outputTokens, 42);
  assert.equal(accA.usage.totalInputTokens, 6000, 'message_delta 不得清零 input/cache 字段');
  assert.equal(accA.usage.inputTokens, 100);
  assert.equal(accA.usage.cachedInputTokens, 5000);
  assert.equal(accA.usage.cacheCreationTokens, 900);

  // OpenAI Chat: prompt_tokens 已含 cached，不得重复相加
  const accO = provMod.createStreamAccumulator();
  provMod.parseSseLine('openai-chat', '', JSON.stringify({
    choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 2000, completion_tokens: 300,
      prompt_tokens_details: { cached_tokens: 1200 },
      completion_tokens_details: { reasoning_tokens: 80 },
    },
  }), accO);
  assert.equal(accO.usage.totalInputTokens, 2000);
  assert.equal(accO.usage.cachedInputTokens, 1200);
  assert.equal(accO.usage.reasoningTokens, 80);

  // OpenAI Responses
  const accR = provMod.createStreamAccumulator();
  provMod.parseSseLine('openai-responses', 'response.completed', JSON.stringify({
    response: {
      status: 'completed',
      usage: {
        input_tokens: 3000, output_tokens: 400,
        input_tokens_details: { cached_tokens: 1500 },
        output_tokens_details: { reasoning_tokens: 120 },
      },
    },
  }), accR);
  assert.equal(accR.usage.totalInputTokens, 3000);
  assert.equal(accR.usage.cachedInputTokens, 1500);
  assert.equal(accR.usage.reasoningTokens, 120);

  // 非流式 JSON 同步归一
  const nsA = provMod.parseNonStreamJson('anthropic-messages', {
    content: [{ type: 'text', text: 'ok' }],
    usage: { input_tokens: 50, cache_read_input_tokens: 100, cache_creation_input_tokens: 25, output_tokens: 7 },
  });
  assert.equal(nsA.usage.totalInputTokens, 175);
  assert.equal(nsA.usage.cachedInputTokens, 100);
  assert.equal(nsA.usage.cacheCreationTokens, 25);
  const nsO = provMod.parseNonStreamJson('openai-chat', {
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 500, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 200 }, completion_tokens_details: { reasoning_tokens: 5 } },
  });
  assert.equal(nsO.usage.totalInputTokens, 500);
  assert.equal(nsO.usage.cachedInputTokens, 200);
  assert.equal(nsO.usage.reasoningTokens, 5);
  const nsR = provMod.parseNonStreamJson('openai-responses', {
    output: [{ type: 'message', content: [{ text: 'ok' }] }],
    usage: { input_tokens: 600, output_tokens: 30, input_tokens_details: { cached_tokens: 250 }, output_tokens_details: { reasoning_tokens: 9 } },
  });
  assert.equal(nsR.usage.totalInputTokens, 600);
  assert.equal(nsR.usage.cachedInputTokens, 250);
  assert.equal(nsR.usage.reasoningTokens, 9);

  // Anthropic 多断点缓存：system + tools 末项 + 倒数第 2 个 user 末块 = 3 个断点
  const multiMsgs = [
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' },
  ];
  const multiTools = [{ name: 'get_quotes', description: 'quotes', parameters: { type: 'object', properties: {} } }];
  const rMulti = provMod.buildRequest({ preset: 'anthropic', apiKey: 'k', model: 'claude-sonnet-4-6' }, { system: 'sys', messages: multiMsgs, tools: multiTools });
  assert.equal(rMulti.body.system[0].cache_control.type, 'ephemeral');
  assert.equal(rMulti.body.tools[0].cache_control.type, 'ephemeral');
  assert.equal(rMulti.body.messages[2].role, 'user');
  const histBlocks = rMulti.body.messages[2].content;
  assert.equal(histBlocks[histBlocks.length - 1].cache_control.type, 'ephemeral');
  assert.equal(rMulti.body.messages[4].content[0].cache_control, undefined, '最后一条 user 不应额外打断点');
  let cacheControls = 0;
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (o.cache_control && o.cache_control.type === 'ephemeral') cacheControls++;
    Object.keys(o).forEach((k) => walk(o[k]));
  })(rMulti.body);
  assert.equal(cacheControls, 3, 'Anthropic 总断点应为 3 个（上限 4 内）');

  // 压缩后多轮：断点必须前移到倒数第 2 个 user，不能卡死在第 0 条 <compacted_history>
  const compactedMsgs = [
    { role: 'user', content: '<compacted_history>\n## 关注标的\nsh600519\n</compacted_history>' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' },
  ];
  const rComp = provMod.buildRequest({ preset: 'anthropic', apiKey: 'k', model: 'claude-sonnet-4-6' }, { system: 'sys', messages: compactedMsgs });
  assert.equal(rComp.body.messages[0].role, 'user');
  assert.equal(rComp.body.messages[0].content[0].cache_control, undefined, '多轮后缓存断点不应卡死在第 0 条摘要');
  assert.equal(rComp.body.messages[2].role, 'user');
  assert.equal(rComp.body.messages[2].content[rComp.body.messages[2].content.length - 1].cache_control.type, 'ephemeral');
  const rSingleAnchor = provMod.buildRequest({ preset: 'anthropic', apiKey: 'k', model: 'claude-sonnet-4-6' }, {
    system: 'sys',
    messages: [{ role: 'user', content: '<compacted_history>\n摘要\n</compacted_history>' }],
  });
  assert.equal(rSingleAnchor.body.messages[0].content[0].cache_control.type, 'ephemeral', '仅 1 条 user 时应回退锚点断点');
});

await test('机制2：isOverflow（usage 优先/estimate 回退）+ pruneToolOutputs 保护窗/门槛 + 持久化切片工具成对', async () => {
  const ovSess = harnessMod.createSession();
  ovSess.messages = [{ role: 'user', content: 'hello world' }];
  const ovEst = harnessMod.isOverflow(ovSess, { preset: 'openai', model: 'gpt-4.1', enableTools: true }, harnessMod.SYSTEM_PROMPT, []);
  assert.equal(ovEst.source, 'estimate');
  assert.equal(ovEst.overflow, false);
  assert.equal(ovEst.budget, 64000);
  assert.equal(ovEst.contextLimit, 128000);
  ovSess.lastUsage = { inputTokens: 55000, outputTokens: 200, cachedInputTokens: 30000, cacheCreationTokens: 0, reasoningTokens: 0, totalInputTokens: 55000 };
  ovSess.lastUsageMsgCount = 1;
  const ovUse = harnessMod.isOverflow(ovSess, { preset: 'openai', model: 'gpt-4.1', enableTools: true }, harnessMod.SYSTEM_PROMPT, []);
  assert.equal(ovUse.source, 'usage');
  assert.equal(ovUse.effectiveTokens, 55000);
  assert.equal(ovUse.overflow, true);
  ovSess.lastUsage.totalInputTokens = 20000;
  const ovManual = harnessMod.isOverflow(ovSess, { preset: 'openai', model: 'gpt-4.1', tokenBudget: 21000 }, harnessMod.SYSTEM_PROMPT, []);
  assert.equal(ovManual.budget, 21000);
  assert.equal(ovManual.overflow, true);

  const bigJson = JSON.stringify({ symbol: 'sh600519', via: 'static', meta: { asof: '2026-12-26' }, rows: Array.from({ length: 80 }, (_, i) => ({ close: 1400 + i })) });
  assert.ok(bigJson.length > 200);
  const protectMsgs = [
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_klines', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'c1', name: 'get_klines', content: bigJson },
    { role: 'user', content: 'hi' },
  ];
  const prProtected = harnessMod.pruneToolOutputs(protectMsgs, { keepRecentToolTurns: 0, maxChars: 200 });
  assert.equal(prProtected.foldedCount, 0);
  assert.equal(prProtected.skipped, true, '保护窗内或可回收量不足时应直接跳过');
  assert.equal(prProtected.messages[1].content, bigJson);

  const giant = 'x'.repeat(80000);
  const minMsgs = [
    { role: 'tool', name: 'get_klines', toolCallId: 't1', content: bigJson },
    { role: 'tool', name: 'get_klines', toolCallId: 't2', content: giant },
    { role: 'tool', name: 'get_klines', toolCallId: 't3', content: giant },
  ];
  const prMin = harnessMod.pruneToolOutputs(minMsgs, { keepRecentToolTurns: 1, maxChars: 200 });
  assert.equal(prMin.skipped, true, '可回收量 < PRUNE_MINIMUM_TOKENS 时不得破坏 Prompt Cache');
  assert.equal(prMin.foldedCount, 0);
  assert.equal(prMin.reclaimedTokens, 0);

  const oldBigJson = JSON.stringify({ symbol: 'sh600519', meta: { asof: '2026-12-26' }, blob: giant });
  const foldMsgs = [
    { role: 'tool', name: 'get_klines', toolCallId: 't1', content: oldBigJson },
    { role: 'tool', name: 'get_quotes', toolCallId: 't2', content: giant },
    { role: 'tool', name: 'get_news', toolCallId: 't3', content: giant },
  ];
  const prFold = harnessMod.pruneToolOutputs(foldMsgs, { keepRecentToolTurns: 1, maxChars: 200 });
  assert.equal(prFold.skipped, false);
  assert.equal(prFold.foldedCount, 1);
  assert.ok(prFold.messages[0].content.startsWith('[已折叠工具 get_klines:'));
  assert.equal(prFold.messages[0].compacted, true);
  assert.equal(prFold.messages[0].pruned, true);
  assert.equal(prFold.messages[1].content, giant, '最近工具结果必须保留');
  assert.equal(prFold.messages[2].content, giant);
  assert.ok(prFold.reclaimedTokens >= harnessMod.PRUNE_MINIMUM_TOKENS);

  const pairMsgs = [
    { role: 'user', content: 'u0' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'get_quotes', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'a', name: 'get_quotes', content: 'r1' },
    { role: 'user', content: 'u1' },
    { role: 'user', content: 'u2' },
  ];
  const slicedPair = harnessMod.sliceMessagesForPersistence(pairMsgs, 3);
  assert.equal(slicedPair[0].role, 'assistant', '起点落在 tool 时必须前移补回 assistant(toolCalls)');
  assert.equal(slicedPair.length, 4);

  const persistSess = harnessMod.createSession();
  persistSess.messages = [
    { role: 'user', content: 'u0' },
    { role: 'assistant', content: 'a0' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'x', name: 'get_news', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'x', name: 'get_news', content: 'r' },
    { role: 'user', content: 'u1' },
  ];
  const pcmp = await harnessMod.compactConversation(persistSess, {}, { keepRecent: 2, localOnly: true });
  assert.equal(pcmp.compacted, true);
  assert.equal(persistSess.messages.map((m) => m.role).join(','), 'user,assistant,compaction,assistant,tool,user');
  const slicedCmp = harnessMod.sliceMessagesForPersistence(persistSess.messages, 3);
  assert.equal(slicedCmp[0].role, 'compaction', '持久化优先保留最新 CompactionPart 作为锚点');
  const assistantIdx = slicedCmp.findIndex((m) => m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length);
  const toolIdx = slicedCmp.findIndex((m) => m.role === 'tool');
  assert.ok(assistantIdx >= 0 && toolIdx > assistantIdx, '压缩与持久化都不得留下孤立 tool 消息');

  // 自动压缩回调与返回值 + 本地摘要多次降级按栏归并去重
  let autoCompactRes = null;
  const autoSess = harnessMod.createSession();
  autoSess.messages = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'msg sh600519 ' + i }));
  autoSess.lastUsage = { inputTokens: 60000, outputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 0, reasoningTokens: 0, totalInputTokens: 60000 };
  autoSess.lastUsageMsgCount = 8;
  const autoOut = await harnessMod.runTurn(autoSess, '自动压缩测试', {
    cfg: { preset: 'openai', apiKey: 'k', model: 'gpt-4.1', enableTools: false },
    compactLocalOnly: true,
    onCompact: (r) => { autoCompactRes = r; },
    chatFn: async () => ({ text: 'auto-ok', reasoning: '', toolCalls: [], usage: { inputTokens: 10, outputTokens: 2 } }),
  });
  assert.ok(autoCompactRes && autoCompactRes.compacted, 'runTurn 自动压缩应触发 onCompact 回调');
  assert.equal(autoOut.compactions.length, 1, 'runTurn 返回值应暴露自动压缩结果');
  assert.equal(autoOut.compactions[0].compactionPart.role, 'compaction');
  assert.ok(autoSess.messages.some((m) => m.role === 'compaction' && m.auto !== true));
  assert.equal(autoOut.text, 'auto-ok');

  const sumA = harnessMod.buildLocalCompactionSummary([
    { role: 'user', content: 'sh600519 问题A' }, { role: 'assistant', content: '事实A' },
  ]);
  const sumB = harnessMod.buildLocalCompactionSummary([
    { role: 'user', content: 'sz000001 问题B' }, { role: 'assistant', content: '事实B' },
  ]);
  let mergedSum = harnessMod.mergeCompactionSummaries(sumA, sumB);
  for (let k = 0; k < 4; k++) mergedSum = harnessMod.mergeCompactionSummaries(mergedSum, sumB);
  assert.equal((mergedSum.match(/## 关注标的/g) || []).length, 1, '四栏标题不得重复叠加');
  assert.equal((mergedSum.match(/## 已核实事实/g) || []).length, 1);
  assert.ok(mergedSum.includes('sh600519') && mergedSum.includes('sz000001'));
  assert.ok(mergedSum.length <= sumA.length + sumB.length + 120, '合并摘要长度应受控');

  const repSess = harnessMod.createSession();
  repSess.messages = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'msg sh600519 ' + i }));
  await harnessMod.compactConversation(repSess, {}, { keepRecent: 4, localOnly: true });
  repSess.messages.push(...Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'msg sz000001 ' + i })));
  const repRes = await harnessMod.compactConversation(repSess, {}, { keepRecent: 4, localOnly: true });
  assert.equal(repRes.compacted, true);
  assert.equal((repRes.summary.match(/## 关注标的/g) || []).length, 1, '重复本地压缩不得叠加四栏标题');
});

await test('机制3+4：死循环熔断器（DOOM_LOOP_THRESHOLD=3）+ 工具输出入口截断', async () => {
  let doomCalls = 0;
  let executorCalls = 0;
  let doomNotice = null;
  const toolsSeen = [];
  const doomSess = harnessMod.createSession();
  const doomOut = await harnessMod.runTurn(doomSess, '循环查茅台', {
    cfg: { preset: 'openai', apiKey: 'k', model: 'm', enableTools: true },
    maxSteps: 4,
    onDoomLoop: (name, args, count) => { doomNotice = { name, args, count }; },
    chatFn: async (cfgArg, payload) => {
      doomCalls++;
      toolsSeen.push(Array.isArray(payload.tools) ? payload.tools.length : -1);
      if (doomCalls <= 3) {
        return {
          text: '', reasoning: '',
          toolCalls: [{ id: 'tc' + doomCalls, name: 'get_quotes', arguments: doomCalls % 2 ? '{"b":2,"a":1}' : '{"a":1,"b":2}' }],
          usage: { inputTokens: 10, outputTokens: 5 },
        };
      }
      return { text: '结论', reasoning: '', toolCalls: [], usage: { inputTokens: 20, outputTokens: 8 } };
    },
    executor: async () => { executorCalls++; return { ok: true, data: { symbol: 'sh600519', price: 1453 } }; },
  });
  assert.equal(doomCalls, 4);
  assert.equal(executorCalls, 2, '第 3 次相同签名调用必须被熔断跳过');
  assert.equal(doomOut.doomLoopTriggered, true);
  assert.ok(doomNotice && doomNotice.name === 'get_quotes' && doomNotice.count === 3);
  assert.equal(doomOut.toolTrace.length, 3);
  assert.equal(doomOut.toolTrace[2].isError, true);
  assert.equal(doomOut.toolTrace[2].circuitBreaker, 'doom_loop');
  assert.equal(toolsSeen[3], 0, '熔断后下一步必须传 tools: [] 强制收敛');
  const breakerTools = doomSess.messages.filter((m) => m.role === 'tool' && String(m.content).includes('doom_loop'));
  assert.equal(breakerTools.length, 1);
  assert.equal(doomOut.text, '结论');
  assert.equal(harnessMod.DOOM_LOOP_THRESHOLD, 3);
  assert.equal(harnessMod.stableStringify({ b: 2, a: 1 }), harnessMod.stableStringify({ a: 1, b: 2 }));

  const rows = Array.from({ length: 200 }, (_, i) => ({ t: '2026-01-' + (i + 1), close: 100 + i }));
  const payload = JSON.stringify({
    symbol: 'sh600519', name: '贵州茅台', via: 'static', meta: { asof: '2026-12-26' },
    summary: { mainNetSumYi: 3 }, count: 200, quote: { price: 1453 }, kline: { returnPct: 2.5 },
    valuation: { pe: 20 }, peTtm: 18.5, rows,
  });
  const tr1 = harnessMod.truncateToolOutput('get_klines', payload, { maxChars: 2000, maxLines: 120 });
  assert.equal(tr1.truncated, true);
  assert.equal(tr1.rawChars, payload.length);
  const parsed = JSON.parse(tr1.text);
  assert.equal(parsed.rows.length, 16, '时间序列数组保留前 8 + 后 8');
  assert.equal(parsed.rows_omitted, 184);
  assert.equal(parsed.rows[0].close, 100);
  assert.equal(parsed.rows[15].close, 299);
  assert.equal(parsed.symbol, 'sh600519');
  assert.equal(parsed.meta.asof, '2026-12-26');
  assert.equal(parsed.summary.mainNetSumYi, 3);
  assert.equal(parsed.quote.price, 1453);
  assert.equal(parsed.valuation.pe, 20);
  assert.equal(parsed.peTtm, 18.5);
  assert.equal(parsed._truncated.originalChars, payload.length);
  assert.equal(parsed._truncated.tool, 'get_klines');
  assert.ok(parsed._truncated.hint.includes('days / limit / keyword'));

  const listPayload = JSON.stringify({ symbol: 'usNVDA', items: Array.from({ length: 40 }, (_, i) => ({ id: i, title: 'news ' + i + ' ' + 'y'.repeat(100) })) });
  const trList = harnessMod.truncateToolOutput('get_news', listPayload, { maxChars: 4000, maxLines: 120 });
  const parsedList = JSON.parse(trList.text);
  assert.equal(parsedList.items.length, 12, '列表数组保留前 12 项');
  assert.equal(parsedList.items_omitted, 28);

  const plain = 'HEAD_MARK_' + 'x'.repeat(10000) + '_TAIL_MARK';
  const tr2 = harnessMod.truncateToolOutput('get_news', plain, { maxChars: 1000, maxLines: 120 });
  assert.equal(tr2.truncated, true);
  assert.equal(tr2.rawChars, plain.length);
  assert.ok(tr2.text.startsWith('HEAD_MARK_'));
  assert.ok(tr2.text.endsWith('_TAIL_MARK'));
  assert.ok(tr2.text.includes('已截断'));
  assert.ok(tr2.text.length < plain.length);

  const smallTr = harnessMod.truncateToolOutput('get_quotes', '{"ok":true}', { maxChars: 100 });
  assert.equal(smallTr.truncated, false);
  assert.equal(smallTr.text, '{"ok":true}');

  const linesText = Array.from({ length: 150 }, (_, i) => 'line ' + i + ' ' + 'z'.repeat(8)).join('\n');
  const trLines = harnessMod.truncateToolOutput('get_news', linesText, { maxChars: 3200, maxLines: 120 });
  assert.equal(trLines.truncated, true, '超 maxLines 但字符数未超限的短文本也必须截断');
  assert.ok(trLines.text.includes('已截断'));
  assert.ok(trLines.text.split(/\r?\n/).length <= 120, '行截断后行数应回到 maxLines 内');

  const exRes = await harnessMod.executeTool('get_klines', {}, {
    executor: async () => ({ ok: true, data: { symbol: 'sh600519', meta: { asof: '2026-12-26' }, rows: Array.from({ length: 200 }, (_, i) => ({ t: '2026-01-' + (i + 1), close: 100 + i })) } }),
  });
  assert.equal(exRes.truncated, true);
  assert.ok(exRes.rawChars > 6000);
  assert.equal(JSON.parse(exRes.text).rows.length, 16);
});

await test('Review 回归：usage 下标失效回退估算 / 强制收尾剥离孤立 toolCalls / 浮窗修复守卫', async () => {
  const staleSess = harnessMod.createSession();
  staleSess.messages = [{ role: 'user', content: 'trimmed context' }];
  staleSess.lastUsage = { inputTokens: 55000, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0, reasoningTokens: 0, totalInputTokens: 55000 };
  staleSess.lastUsageMsgCount = 30;
  const staleOv = harnessMod.isOverflow(staleSess, { preset: 'openai', model: 'gpt-4.1', enableTools: true }, harnessMod.SYSTEM_PROMPT, []);
  assert.equal(staleOv.source, 'estimate', '下标越界的旧 usage 必须回退估算');
  assert.equal(staleOv.overflow, false);
  staleSess.lastUsageMsgCount = 0;
  const zeroOv = harnessMod.isOverflow(staleSess, { preset: 'openai', model: 'gpt-4.1', enableTools: true }, harnessMod.SYSTEM_PROMPT, []);
  assert.equal(zeroOv.source, 'estimate', '零下标旧 usage 必须回退估算');

  let orphanCalls = 0;
  const orphanSess = harnessMod.createSession();
  await harnessMod.runTurn(orphanSess, 'loop', {
    cfg: { preset: 'openai', apiKey: 'k', model: 'gpt-4.1', enableTools: true },
    maxSteps: 4,
    chatFn: async () => {
      orphanCalls++;
      return {
        text: '', reasoning: '',
        toolCalls: [{ id: 'orphan' + orphanCalls, name: 'get_quotes', arguments: '{"a":1,"b":2}' }],
        usage: { inputTokens: 10, outputTokens: 5 },
      };
    },
    executor: async () => ({ ok: true, data: { price: 1 } }),
  });
  assert.equal(orphanCalls, 4);
  const orphanTail = orphanSess.messages[orphanSess.messages.length - 1];
  assert.equal(orphanTail.role, 'assistant');
  assert.equal((orphanTail.toolCalls || []).length, 0, '强制收尾响应的 assistant 消息不得保留孤立 toolCalls');
  const orphanTcs = orphanSess.messages.filter((m) => m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length);
  for (let i = 0; i < orphanTcs.length; i++) {
    const idx = orphanSess.messages.indexOf(orphanTcs[i]);
    const next = orphanSess.messages[idx + 1];
    assert.ok(next && next.role === 'tool', '每个 assistant(toolCalls) 后必须有 tool 回执');
  }

  const drawerSrc = read('apps/terminal/js/ai-drawer.js');
  assert.ok(/if \(busy\) \{\s*uiMsgs\.push\(\{ role: 'system', text: '正在生成回复/.test(drawerSrc), 'doCompact 缺少 busy 守卫');
  assert.ok(/sessionsState\.byId\[activeSessionId\]\.title = '新对话'/.test(drawerSrc), 'clear 应同步重置会话标题');
  assert.ok(/aiMsg\.note \? \(aiMsg\.note \+ ' ' \+ turnRes\.thinkingFallbackNote\)/.test(drawerSrc), '熔断/回退提示应合并而非覆盖');
  assert.ok(/raw\.tokenBudgetMode === undefined && raw\.tokenBudget !== undefined/.test(drawerSrc), '旧配置缺少 tokenBudgetMode 应迁移为 auto');
  assert.ok(/usageAligned \? \(s\.lastUsage \|\| null\) : null/.test(drawerSrc), '持久化裁剪消息时应重置 lastUsage');
  assert.ok(/luc > 0 && luc <= s1\.messages\.length/.test(drawerSrc), '恢复会话时应校验 lastUsageMsgCount 范围');
  assert.ok(/if \(cfg\.includeImage && !skipContext/.test(drawerSrc), '「继续生成」应同时跳过 K 线截图');
  assert.ok(/onCompact: function \(cRes\)/.test(drawerSrc), '浮窗应消费自动压缩回调插入分界');
  assert.ok(/实测输入 ' \+ baseTokens \+ \(tailTokens > 0/.test(drawerSrc), 'token 仪表应叠加尾部估算');
  assert.ok(/compactions: autoCompactions/.test(read('apps/terminal/js/ai-harness.js')), 'runTurn 返回值应包含自动压缩结果');
  const panelsCss = read('apps/terminal/css/ui/03-panels.css');
  assert.ok(/@media \(max-width: 360px\) \{[\s\S]{0,120}\.ai-ctx-opts \{ flex-wrap: wrap; \}/.test(panelsCss), '≤360px 应允许 .ai-ctx-opts 折行');
});

await test('机制5：指数退避重试器（parseRetryAfterMs / 429 重试 / 401 不重试 / Abort 中止 / 流已吐字不重放）', async () => {
  assert.equal(provMod.parseRetryAfterMs({ 'retry-after-ms': '400' }), 400);
  assert.equal(provMod.parseRetryAfterMs({ 'Retry-After': '2' }), 2000);
  assert.equal(provMod.parseRetryAfterMs(new Headers({ 'Retry-After': '120' })), 30000);
  assert.equal(provMod.parseRetryAfterMs({ 'retry-after-ms': '999999' }), 30000);
  const futureDate = new Date(Date.now() + 5000).toUTCString();
  const dateMs = provMod.parseRetryAfterMs({ 'Retry-After': futureDate });
  assert.ok(dateMs > 0 && dateMs <= 30000);
  const farDate = new Date(Date.now() + 120000).toUTCString();
  assert.equal(provMod.parseRetryAfterMs({ 'Retry-After': farDate }), 30000);
  assert.equal(provMod.parseRetryAfterMs({ 'retry-after': 'garbage' }), null);
  assert.equal(provMod.isRetryableError(429, '', null), true);
  assert.equal(provMod.isRetryableError(408, '', null), true);
  assert.equal(provMod.isRetryableError(503, '', null), true);
  assert.equal(provMod.isRetryableError(529, '', null), true);
  assert.equal(provMod.isRetryableError(401, '', null), false);
  assert.equal(provMod.isRetryableError(400, '', null), false);
  assert.equal(provMod.isRetryableError(0, '', Object.assign(new TypeError('Failed to fetch'))), true);
  const abortErr = new Error('x'); abortErr.name = 'AbortError';
  assert.equal(provMod.isRetryableError(429, '', abortErr), false);

  const mkSseRes = (text) => ({
    ok: true, status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: new TextEncoder().encode(text) };
          },
        };
      },
    },
  });
  const mkErrRes = (status, bodyText, headersObj) => ({
    ok: false, status,
    headers: { get: (k) => { const v = headersObj[String(k).toLowerCase()]; return v === undefined ? null : v; } },
    text: async () => bodyText,
  });
  const retryCfg = { maxRetries: 3, initialDelayMs: 5, backoffFactor: 2, maxDelayMs: 20, maxRetryAfterMs: 100, jitterRatio: 0 };

  let attempts = 0;
  const retryLog = [];
  const accRetry = await provMod.streamChat(
    { preset: 'openai', apiKey: 'k', model: 'gpt-4.1' },
    { system: 's', messages: [{ role: 'user', content: 'hi' }] },
    {
      retryConfig: retryCfg,
      onRetry: (ev) => retryLog.push(ev),
      fetchImpl: async () => {
        attempts++;
        if (attempts <= 2) return mkErrRes(429, 'rate limited', { 'retry-after': '0.01' });
        return mkSseRes('data: {"choices":[{"delta":{"content":"ok-after-retry"},"finish_reason":"stop"}]}');
      },
    }
  );
  assert.equal(attempts, 3);
  assert.equal(retryLog.length, 2);
  assert.equal(retryLog[0].status, 429);
  assert.equal(retryLog[0].attempt, 1);
  assert.equal(retryLog[0].delayMs, 10);
  const retryNote = retryLog[0];
  assert.ok(retryNote.maxRetries === 3);
  assert.equal(accRetry.text, 'ok-after-retry');

  let calls401 = 0;
  await assert.rejects(async () => {
    await provMod.streamChat(
      { preset: 'openai', apiKey: 'k', model: 'gpt-4.1' },
      { messages: [{ role: 'user', content: 'hi' }] },
      {
        retryConfig: retryCfg,
        fetchImpl: async () => { calls401++; return mkErrRes(401, 'unauthorized', {}); },
      }
    );
  }, /HTTP 401/);
  assert.equal(calls401, 1, '401 不得重试');

  let callsAbort = 0;
  const ac = new AbortController();
  await assert.rejects(async () => {
    await provMod.streamChat(
      { preset: 'openai', apiKey: 'k', model: 'gpt-4.1' },
      { messages: [{ role: 'user', content: 'hi' }] },
      {
        signal: ac.signal,
        retryConfig: retryCfg,
        onRetry: () => { ac.abort(); },
        fetchImpl: async () => { callsAbort++; return mkErrRes(429, 'limited', { 'retry-after': '5' }); },
      }
    );
  }, (e) => e && e.name === 'AbortError');
  assert.equal(callsAbort, 1, 'AbortSignal 中止后不得继续重试');

  let callsStreamErr = 0;
  const brokenStreamRes = {
    ok: true, status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        let i = 0;
        return {
          async read() {
            if (i === 0) {
              i++;
              return { done: false, value: new TextEncoder().encode('data: {"choices":[{"delta":{"content":"第一段"}}]}') };
            }
            throw new Error('stream broke');
          },
        };
      },
    },
  };
  await assert.rejects(async () => {
    await provMod.streamChat(
      { preset: 'openai', apiKey: 'k', model: 'gpt-4.1' },
      { messages: [{ role: 'user', content: 'hi' }] },
      {
        retryConfig: retryCfg,
        fetchImpl: async () => { callsStreamErr++; return brokenStreamRes; },
      }
    );
  }, /stream broke/);
  assert.equal(callsStreamErr, 1, '流已开始出字后断线不得重放请求');
});

await test('AiHarness：工具微压缩 + 时效快照淘汰 + 本地 4 栏滚动压缩 + 多步工具调用循环', async () => {
  const big = JSON.stringify({ symbol: 'sh600519', via: 'static', meta: { asof: '2026-12-26' }, rows: Array.from({ length: 80 }, (_, i) => ({ close: 1400 + i })) });
  const msgs = [
    { role: 'user', content: '<screen_snapshot capturedAt="2026-12-26T01:00:00Z">{"view":{"primary":"market","tab":"all"}}</screen_snapshot>\n早间盘面' },
    { role: 'tool', name: 'get_klines', toolCallId: 't1', content: big },
    { role: 'tool', name: 'get_klines', toolCallId: 't2', content: big },
    { role: 'tool', name: 'get_klines', toolCallId: 't3', content: big },
    { role: 'tool', name: 'get_klines', toolCallId: 't4', content: big },
    { role: 'tool', name: 'get_klines', toolCallId: 't5', content: big },
    { role: 'user', content: '<screen_snapshot capturedAt="2026-12-26T12:00:00Z">{"view":{"primary":"market","tab":"cn"}}</screen_snapshot>\n最新盘面' },
  ];
  const ev = harnessMod.evictStaleSnapshots(msgs, { nowMs: Date.parse('2026-12-26T12:01:00Z') });
  assert.equal(ev.evictedCount, 1);
  assert.ok(ev.messages[0].content.includes('[历史盘面快照 @ 01:00'));
  assert.ok(ev.messages[6].content.includes('<screen_snapshot'));

  const micro = harnessMod.compactToolObservations(ev.messages, { keepRecentToolTurns: 2, maxChars: 200 });
  assert.equal(micro.foldedCount, 1);
  assert.ok(micro.messages[1].content.includes('[已折叠工具 get_klines:'));
  assert.ok(micro.messages[5].content.length > 200);

  const sess = harnessMod.createSession();
  sess.messages = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'msg sh600519 ' + i }));
  const cmp = await harnessMod.compactConversation(sess, {}, { keepRecent: 4, localOnly: true });
  assert.equal(cmp.compacted, true);
  // CompactionPart 无损分界：原 8 条历史仍保留，另插入 1 个分界节点
  assert.equal(sess.messages.length, 9);
  const cmpIdx = sess.messages.findIndex((m) => m.role === 'compaction');
  assert.ok(cmpIdx >= 0, '压缩后应插入 role=compaction 分界节点');
  assert.ok(String(sess.messages[cmpIdx].id).startsWith('cmp_'));
  assert.equal(sess.messages[cmpIdx].droppedCount, 4);
  assert.ok(sess.compactedSummary.includes('## 关注标的') && sess.compactedSummary.includes('sh600519'));
  const modelMsgs = harnessMod.buildModelMessages(sess.messages, sess.compactedSummary);
  assert.equal(modelMsgs.length, 5, '模型输入应为 [摘要锚点, ...最近 4 条]');
  assert.ok(modelMsgs[0].content.includes('<compacted_history>'));
  assert.equal(modelMsgs.filter((m) => m.role === 'compaction').length, 0);

  let callNum = 0;
  const loopSess = harnessMod.createSession();
  const out = await harnessMod.runTurn(loopSess, '查茅台', {
    cfg: { preset: 'openai', apiKey: 'k', model: 'm', enableTools: true },
    chatFn: async () => {
      callNum++;
      if (callNum === 1) return { text: '', reasoning: '', toolCalls: [{ id: 'tc1', name: 'get_quotes', arguments: '{"symbols":["sh600519"]}' }], usage: { inputTokens: 10, outputTokens: 5 } };
      return { text: '茅台现价 1453', reasoning: '', toolCalls: [], usage: { inputTokens: 20, outputTokens: 8 } };
    },
    executor: async () => ({ ok: true, data: { symbol: 'sh600519', price: 1453 } }),
  });
  assert.equal(callNum, 2);
  assert.equal(out.toolTrace.length, 1);
  assert.ok(out.text.includes('1453'));
});

await test('serve.mjs：live-view 往返 + mcp-tool 调度 + /_desktop/llm SSRF 拦截与本地 SSE 流透传', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ofl-ai-srv-'));
  const mockLlm = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url && req.url.indexOf('/limited') >= 0) {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': '1',
          'retry-after-ms': '700',
          'x-ratelimit-reset-requests': '2s',
        });
        res.end(JSON.stringify({ error: 'rate_limited' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: '思考中' } }] }) + '\n\n');
      setTimeout(() => {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      }, 120);
    });
  });
  await new Promise((r) => mockLlm.listen(0, '127.0.0.1', r));
  const mockPort = mockLlm.address().port;
  const srv = await startServer({ port: 0, dataCacheDir: tmp, proxy: null });
  try {
    const pView = await fetch(srv.url + '/_desktop/live-view', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ view: { primary: 'market', tab: 'cn' }, tape: [] }),
    });
    assert.equal(pView.status, 200);
    const gView = await (await fetch(srv.url + '/_desktop/live-view')).json();
    assert.equal(gView.found, true);
    assert.equal(gView.view.view.tab, 'cn');

    const mRes = await (await fetch(srv.url + '/_desktop/mcp-tool', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'search_glossary', arguments: { id: 'lpr' }, offline: true }),
    })).json();
    assert.equal(mRes.ok, true);
    assert.equal(mRes.data.matches[0].id, 'lpr');

    const ssrf1 = await fetch(srv.url + '/_desktop/llm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/', method: 'GET' }),
    });
    assert.equal(ssrf1.status, 403);
    const ssrf2 = await fetch(srv.url + '/_desktop/llm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://example.com/v1/chat/completions', method: 'POST', body: {} }),
    });
    assert.equal(ssrf2.status, 403);

    const sseRes = await fetch(srv.url + '/_desktop/llm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${mockPort}/v1/chat/completions`, method: 'POST', body: {}, stream: true }),
    });
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.ok(sseText.includes('思考中') && sseText.includes('你好') && sseText.includes('[DONE]'));

    const limitedRes = await fetch(srv.url + '/_desktop/llm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${mockPort}/limited`, method: 'POST', body: {}, stream: true }),
    });
    assert.equal(limitedRes.status, 429);
    assert.equal(limitedRes.headers.get('retry-after'), '1', '/_desktop/llm 必须透传 Retry-After');
    assert.equal(limitedRes.headers.get('retry-after-ms'), '700');
    assert.equal(limitedRes.headers.get('x-ratelimit-reset-requests'), '2s');
    await limitedRes.text();
  } finally {
    await srv.close();
    await new Promise((r) => mockLlm.close(() => r()));
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test('MCP #23 get_live_view + 23 工具契约同步', async () => {
  assert.equal(toolsMod.TOOLS.length, 24);
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ofl-lv-'));
  try {
    const fp = path.join(tmp, 'live-view.json');
    const miss = JSON.parse((await toolsMod.callTool('get_live_view', { live_view_path: fp }, { offline: true })).content[0].text);
    assert.equal(miss.found, false);
    assert.equal(miss.meta.stale, true);

    writeFileSync(fp, JSON.stringify({
      capturedAt: new Date().toISOString(),
      view: { primary: 'market', tab: 'us' },
      focus: { symbol: 'usNVDA', name: '英伟达' },
    }), 'utf8');
    const hit = JSON.parse((await toolsMod.callTool('get_live_view', { live_view_path: fp }, { offline: true })).content[0].text);
    assert.equal(hit.found, true);
    assert.equal(hit.isFresh, true);
    assert.equal(hit.view.focus.symbol, 'usNVDA');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const skill = read('skills/openfinlens/SKILL.md');
  const api = read('docs/API.md');
  const mcpReadme = read('mcp/README.md');
  const agents = read('AGENTS.md');
  assert.ok(skill.includes('## MCP tools (24)') && skill.includes('`get_live_view`'));
  assert.ok(api.includes('| `get_live_view` |') && api.includes('实时美股搜索补充'));
  assert.ok(mcpReadme.includes('24 个工具') && mcpReadme.includes('OPENFINLENS_LIVE_VIEW') && mcpReadme.includes('实时美股搜索'));
  assert.ok(agents.includes('当前 MCP 工具 24 个') && agents.includes('`get_live_view`'));
  assert.ok(harnessMod.SYSTEM_PROMPT.includes('不要仅凭模型记忆断言某标的不存在或未上市'));
  assert.ok(harnessMod.TOOL_SCHEMAS.find((t) => t.name === 'search_symbols').description.includes('实时美股搜索'));
  assert.deepEqual(
    Array.from(harnessMod.TOOL_SCHEMAS, (t) => t.name).sort(),
    toolsMod.TOOLS.map((t) => t.name).sort(),
    'AI 盘面助手暴露的工具必须覆盖 MCP 全部 24 个工具（含预测市场/机构持仓/公告/披露日历/盘面视野/另类风向标）'
  );
  for (const t of harnessMod.TOOL_SCHEMAS) {
    assert.ok(t.description && t.parameters && t.parameters.type === 'object' && t.parameters.properties && typeof t.parameters.properties === 'object', '工具 schema 不合法：' + t.name);
  }
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
