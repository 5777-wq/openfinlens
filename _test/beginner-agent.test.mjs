/* beginner-agent.test.mjs —— 「Agent 结合 + 独立开源 MCP + 金融小白友好」专项离线测试（零依赖） */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    failed++;
    console.log('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : e));
  }
}

/* 极简 DOM 桩，够跑 ai-drawer.js / wiki-drawer.js 的无浏览器交互契约 */
function makeDom() {
  const docListeners = {};
  const createEl = (tag) => {
    const attrs = {};
    const listeners = {};
    const cls = new Set();
    let _html = '';
    let _text = '';
    const children = [];
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      type: '',
      title: '',
      textContent: '',
      dataset: {},
      style: {},
      scrollTop: 0,
      scrollHeight: 100,
      isConnected: true,
      children,
      classList: {
        add: (...ks) => ks.forEach((k) => cls.add(k)),
        remove: (...ks) => ks.forEach((k) => cls.delete(k)),
        contains: (k) => cls.has(k),
        toggle: (k, force) => {
          const on = force === undefined ? !cls.has(k) : !!force;
          if (on) cls.add(k); else cls.delete(k);
          return on;
        },
      },
      set className(v) {
        cls.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((k) => cls.add(k));
      },
      get className() { return Array.from(cls).join(' '); },
      set innerHTML(v) { _html = String(v == null ? '' : v); },
      get innerHTML() { return _html; },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === 'id') el.id = String(v);
        if (k.startsWith('data-')) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = String(v);
        }
      },
      getAttribute(k) { return attrs[k] !== undefined ? attrs[k] : null; },
      appendChild(child) { children.push(child); return child; },
      removeChild(child) {
        const i = children.indexOf(child);
        if (i >= 0) children.splice(i, 1);
      },
      select() {},
      focus() {},
      click() { el.dispatch('click', { target: el, preventDefault() {}, stopPropagation() {} }); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 540 }),
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      dispatch(type, evt = {}) {
        const e = { target: el, preventDefault() {}, stopPropagation() {}, ...evt };
        for (const fn of (listeners[type] || [])) fn(e);
      },
      querySelector(sel) {
        if (sel.startsWith('#')) {
          const id = sel.slice(1);
          if (!el._byId) el._byId = new Map();
          if (!el._byId.has(id)) {
            const stub = createEl('div');
            stub.id = id;
            el._byId.set(id, stub);
          }
          return el._byId.get(id);
        }
        return createEl('div');
      },
      querySelectorAll() { return []; },
      closest() { return null; },
    };
    return el;
  };
  const body = createEl('body');
  const document = {
    body,
    activeElement: null,
    createElement: createEl,
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    dispatch(type, evt) { for (const fn of (docListeners[type] || [])) fn(evt); },
    execCommand: () => true,
  };
  return { document, body, createEl };
}

console.log('beginner-agent.test.mjs');

await test('1) 独立打包 openfinlens-mcp 并从临时目录跑通 stdio 离线自检', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, '_scripts', 'pack-mcp.mjs'), '--verify'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 45000,
  });
  assert.ok(out.includes('[pack-mcp] verify OK:'), 'pack-mcp --verify 未输出 OK:\n' + out);
  assert.ok(out.includes('"tools":24'), '独立包工具数量应为 24:\n' + out);
  const m = out.match(/"totalTerms":(\d+)/);
  assert.ok(m && Number(m[1]) >= 306, '独立包词库数量应 >= 306:\n' + out);
  assert.ok(existsSync(path.join(ROOT, 'dist', 'openfinlens-mcp', 'skills', 'PLAYBOOKS.md')), '独立包应携带 skills/PLAYBOOKS.md');
  assert.ok(existsSync(path.join(ROOT, 'dist', 'openfinlens-mcp', 'LICENSE')), '独立包应携带 LICENSE');
});

await test('2) PLAYBOOKS.md 含 4 套入门手册、被 SKILL.md 引用且合规', () => {
  const pb = read('skills/openfinlens/PLAYBOOKS.md');
  const skill = read('skills/openfinlens/SKILL.md');
  for (const n of [1, 2, 3, 4]) {
    assert.ok(pb.includes(`## 剧本 ${n}：`), `缺少剧本 ${n}`);
  }
  assert.ok(pb.includes('search_glossary'), 'PLAYBOOKS.md 需调用 search_glossary');
  assert.ok(pb.includes('asof') && pb.includes('stale'), 'PLAYBOOKS.md 需标注 asof/stale');
  assert.ok(skill.includes('PLAYBOOKS.md'), 'SKILL.md 需链接 PLAYBOOKS.md');
  assert.ok(skill.includes('## MCP tools (24)'), 'SKILL.md 需保留 24 工具章节标题');
  for (const bad of ['建议买入', '推荐买入', '强烈推荐', '目标价设为', '稳赚', '必涨']) {
    assert.ok(!pb.includes(bad), `PLAYBOOKS.md 含违规措辞: ${bad}`);
  }
  assert.ok(read('docs/TV-ROADMAP.md').includes('2027-01 方向收敛与维护边界'), 'TV-ROADMAP.md 缺少方向收敛边界块');
  assert.ok(read('LICENSE').includes('MITNC-1.0'), 'LICENSE 应保持未改动（MITNC-1.0）');
});

await test('3) ScreenSnapshot.toPromptText 兼容无参并支持 beginner/question/term', () => {
  const ctx = vm.createContext({ console, Math, Date, JSON, Number, String, Boolean, Array, Object, setTimeout, clearTimeout });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/screen-snapshot.js'), ctx, { filename: 'screen-snapshot.js' });
  const snap = {
    capturedAt: '2027-01-02T08:00:00.000Z',
    asof: '2027-01-02T07:59:00.000Z',
    view: { primary: 'market', tab: 'all', zone: 'overview' },
    focus: { symbol: 'sh600519', name: '贵州茅台', period: 'day', quote: { price: 1500, changePct: 1.2 }, activeIndicators: { maLines: ['MA5'], panes: ['rsi'] } },
    tape: [{ name: '上证指数', price: 3300, changePct: 0.4 }],
  };
  const plain = ctx.ScreenSnapshot.toPromptText(snap);
  assert.ok(plain.includes('贵州茅台') && plain.includes('DATA') && plain.includes('CORRELATION') && plain.includes('AI'));
  assert.ok(!plain.includes('【当前查询的金融术语】'));

  const beg = ctx.ScreenSnapshot.toPromptText(snap, {
    beginner: true,
    question: '为什么市盈率高不等于一定贵？',
    term: { id: 'pe-ratio', term: '市盈率', one: '回本年限', metaphor: '开包子铺', pit: '周期股陷阱' },
  });
  assert.ok(beg.includes('【当前查询的金融术语】') && beg.includes('市盈率') && beg.includes('开包子铺'));
  assert.ok(beg.includes('【我想问的问题】') && beg.includes('为什么市盈率高不等于一定贵？'));
  assert.ok(beg.includes('大白话') && beg.includes('不要给出买卖建议或目标价'));

  const noSnap = ctx.ScreenSnapshot.toPromptText(null, { beginner: true, question: '什么是 ROE？' });
  assert.ok(noSnap.includes('暂无盘面快照') && noSnap.includes('什么是 ROE？'));
});

await test('4) AiDrawer 6 类场景速问芯片 + 免 Key 复制流程 + askWithContext', async () => {
  const { document } = makeDom();
  let curSnap = { view: { primary: 'market', tab: 'all', zone: 'overview' } };
  const storeMem = new Map();
  let copied = '';
  const ctx = vm.createContext({
    console, Math, Date, JSON, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, requestAnimationFrame: (fn) => fn(),
    innerWidth: 1440, innerHeight: 900,
    document,
    navigator: { clipboard: { writeText: (t) => { copied = t; return Promise.resolve(); } } },
    addEventListener() {},
    AppNav: { getLiveSnapshot: () => curSnap },
    Store: { get: (k, d) => (storeMem.has(k) ? storeMem.get(k) : d), set: (k, v) => storeMem.set(k, v) },
    AiProviders: {
      PRESETS: [{ id: 'opencode-go', name: 'OpenCode Go', protocol: 'openai-chat', baseUrl: 'https://example.com', defaultModel: 'm', modelsHint: [] }],
      presetById: () => ({ id: 'opencode-go', name: 'OpenCode Go', protocol: 'openai-chat', baseUrl: 'https://example.com', defaultModel: 'm', modelsHint: [] }),
      normalizeCfg: (c) => ({ preset: 'opencode-go', protocol: 'openai-chat', baseUrl: 'https://example.com', apiKey: '', model: 'm', includeScreen: true, includeImage: false, enableTools: true, ...c }),
      recommendedBudget: () => 16000,
      resolveModelCaps: () => ({ contextLimit: 64000 }),
    },
    AiHarness: {
      SYSTEM_PROMPT: '',
      TOOL_SCHEMAS: [],
      createSession: () => ({ messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 }),
      estimateTokens: () => 100,
      buildModelMessages: (m) => m,
      sliceMessagesForPersistence: (m) => m,
    },
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/screen-snapshot.js'), ctx, { filename: 'screen-snapshot.js' });
  vm.runInContext(read('apps/terminal/js/ai-drawer.js'), ctx, { filename: 'ai-drawer.js' });

  ctx.AiDrawer.open({});
  const drawerEl = document.body.children.find((c) => c.id === 'aiDrawer');
  assert.ok(drawerEl, '应挂载 #aiDrawer');
  assert.ok(drawerEl.innerHTML.includes('>复制盘面<'), '顶栏按钮文字应保持「复制盘面」以兼容单行布局断言');

  const listEl = drawerEl.querySelector('#aiList');
  assert.ok(listEl.innerHTML.includes('data-aiaction="copy-beginner"'), '未配 Key 空态应有免 Key 一键复制按钮');
  assert.ok(listEl.innerHTML.includes('data-aiaction="cfg"'), '未配 Key 空态应有配置 API Key 按钮');

  // 逐一验证 6 类场景速问芯片互不相同
  const quickEl = drawerEl.querySelector('#aiQuick');
  const scenes = [
    { view: { primary: 'market', tab: 'all' }, focus: { symbol: 'sh600519', name: '贵州茅台', period: 'day' } },
    { view: { primary: 'fund', tab: 'compare' } },
    { view: { primary: 'assets', tab: 'portfolio' } },
    { view: { primary: 'insight', tab: 'fxmacro' } },
    { view: { primary: 'events', tab: 'news' } },
    { view: { primary: 'market', tab: 'all' } },
  ];
  const outputs = new Set();
  for (const s of scenes) {
    curSnap = s;
    ctx.AiDrawer.open({});
    outputs.add(quickEl.innerHTML);
  }
  assert.equal(outputs.size, 6, `应生成 6 套不同场景的小白速问芯片，实际 ${outputs.size}`);

  // 未配 Key 时 askWithContext 应填充输入框并显示 copy-pending 包装
  curSnap = { view: { primary: 'market', tab: 'all' }, focus: { symbol: 'sz300750', name: '宁德时代', period: 'day' } };
  ctx.AiDrawer.askWithContext('用大白话解释市盈率');
  assert.equal(drawerEl.querySelector('#aiInput').value, '用大白话解释市盈率');
  assert.equal(drawerEl.querySelector('#aiCopyPendingWrap').hidden, false, '未配 Key 提问后应显现复制当前盘面+问题入口');

  // 触发 copy-pending 应复制包含问题与焦点的文本
  const copyBtn = {
    textContent: 'copy',
    dataset: { aiaction: 'copy-pending' },
    closest: (sel) => (sel === '[data-aiaction]' ? copyBtn : null),
  };
  drawerEl.dispatch('click', { target: copyBtn });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(copied.includes('宁德时代') && copied.includes('用大白话解释市盈率'), '复制内容应包含聚焦标的与问题:\n' + copied);
});

await test('5) WikiDrawer 渲染 .wiki-ai-bar 并可一键切到 AiDrawer.askWithContext', async () => {
  const { document } = makeDom();
  const calls = [];
  const ctx = vm.createContext({
    console, Math, Date, JSON, Number, String, Boolean, Array, Object, Promise, Error,
    encodeURIComponent, setTimeout, clearTimeout,
    document,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    fetch: () => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        terms: {
          'pe-ratio': { term: '市盈率', cat: 'basic', one: '多久回本', metaphor: '开包子铺', number: '15倍', pit: '周期股坑' },
        },
      }),
    }),
    AppNav: { getLiveSnapshot: () => ({ focus: { name: '贵州茅台', symbol: 'sh600519' } }) },
    AiDrawer: { askWithContext: (q) => calls.push(q) },
    Explain: { CONCEPT_NOTES: { 'pe-ratio': '兜底解释' } },
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/screen-snapshot.js'), ctx, { filename: 'screen-snapshot.js' });
  vm.runInContext(read('apps/terminal/js/wiki-drawer.js'), ctx, { filename: 'wiki-drawer.js' });

  ctx.WikiDrawer.openTerm('pe-ratio');
  await new Promise((r) => setTimeout(r, 20));
  const drawerEl = document.body.children.find((c) => c.id === 'wikiDrawer');
  const bodyEl = drawerEl.querySelector('#wikiBody');
  assert.ok(bodyEl.innerHTML.includes('wiki-ai-bar'), '词条抽屉应渲染 .wiki-ai-bar');
  assert.ok(bodyEl.innerHTML.includes('data-wikiask="1"') && bodyEl.innerHTML.includes('data-wikicopy="1"'));

  const askBtn = { closest: (sel) => (sel === '[data-wikiask]' ? askBtn : null) };
  drawerEl.dispatch('click', { target: askBtn });
  assert.equal(ctx.WikiDrawer.isOpen(), false, '点击问 AI 后应关闭 Wiki 抽屉');
  assert.equal(calls.length, 1, '应调用一次 AiDrawer.askWithContext');
  assert.ok(calls[0].includes('市盈率') && calls[0].includes('贵州茅台'), '提问词应带上词条名与当前标的:\n' + calls[0]);
});

console.log(`合计：${passed} 通过 / ${failed} 失败`);
if (failed) process.exit(1);
