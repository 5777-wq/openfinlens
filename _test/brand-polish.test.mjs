#!/usr/bin/env node
/* _test/brand-polish.test.mjs —— 品牌圆角方图标、日光质感、动效丝滑度与 Electron 原生壳守卫（纯离线） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

/* 最小 PNG 解码器（仅支持 8-bit RGBA 无隔行，匹配 build-brand-icons.mjs 产物） */
function decodePngRgba(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.readUInt32BE(0), 0x89504e47, filePath + ' 不是合法 PNG');
  let off = 8;
  let width = 0, height = 0;
  const idats = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, 'bit depth 应为 8');
      assert.equal(data[9], 6, 'color type 应为 RGBA(6)');
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? rgba[rowOut + x - 4] : 0;
      const b = y > 0 ? rgba[rowOut - stride + x] : 0;
      let val = rowIn[x];
      if (filter === 1) val = (val + a) & 0xff;
      else if (filter === 2) val = (val + b) & 0xff;
      else if (filter === 3) val = (val + ((a + b) >> 1)) & 0xff;
      rgba[rowOut + x] = val;
    }
  }
  return { width, height, rgba };
}

function pixelAt(img, x, y) {
  const i = (y * img.width + x) * 4;
  return [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2], img.rgba[i + 3]];
}

test('透明圆角方图标（desktop / PWA / Android）：四角透明、中心不透明、含机构钴蓝尾柱', () => {
  for (const rel of [
    'desktop/icons/icon.png',
    'desktop/icons/icon-256.png',
    'desktop/icons/icon-32.png',
    'apps/terminal/assets/icons/icon-512.png',
    'apps/terminal/assets/icons/icon-192.png',
    'android/res/mipmap-xxxhdpi/ic_launcher.png',
  ]) {
    const img = decodePngRgba(path.join(REPO, rel));
    assert.equal(pixelAt(img, 0, 0)[3], 0, `${rel} 左上角必须是透明（圆角方，非直角正方形）`);
    assert.equal(pixelAt(img, img.width - 1, 0)[3], 0, `${rel} 右上角必须是透明`);
    assert.equal(pixelAt(img, 0, img.height - 1)[3], 0, `${rel} 左下角必须是透明`);
    assert.equal(pixelAt(img, img.width - 1, img.height - 1)[3], 0, `${rel} 右下角必须是透明`);
    assert.equal(pixelAt(img, img.width >> 1, img.height >> 1)[3], 255, `${rel} 中心必须不透明`);
    let hasCobalt = false;
    for (let i = 0; i < img.rgba.length; i += 4) {
      if (img.rgba[i + 3] > 200 && img.rgba[i] < 45 && img.rgba[i + 1] > 75 && img.rgba[i + 1] < 130 && img.rgba[i + 2] > 165) {
        hasCobalt = true;
        break;
      }
    }
    assert.ok(hasCobalt, `${rel} 缺少官方机构钴蓝 #1563C0 尾柱像素`);
  }
});

test('满幅图标（apple-touch-icon & maskable）：四角不透明无黑边', () => {
  for (const rel of [
    'apps/terminal/assets/icons/apple-touch-icon.png',
    'apps/terminal/assets/icons/icon-maskable-512.png',
  ]) {
    const img = decodePngRgba(path.join(REPO, rel));
    assert.equal(pixelAt(img, 0, 0)[3], 255, `${rel} 左上角必须满幅不透明`);
    assert.equal(pixelAt(img, img.width - 1, img.height - 1)[3], 255, `${rel} 右下角必须满幅不透明`);
  }
});

test('Windows desktop/icons/icon.ico 包含 7 帧多分辨率（16/24/32/48/64/128/256）', () => {
  const ico = fs.readFileSync(path.join(REPO, 'desktop/icons/icon.ico'));
  assert.equal(ico.readUInt16LE(0), 0, 'ICO reserved');
  assert.equal(ico.readUInt16LE(2), 1, 'ICO type=1');
  const count = ico.readUInt16LE(4);
  assert.equal(count, 7, `应包含 7 帧分辨率，实际 ${count}`);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const b = 6 + i * 16;
    sizes.push(ico.readUInt8(b) === 0 ? 256 : ico.readUInt8(b));
  }
  assert.deepEqual(sizes, [16, 24, 32, 48, 64, 128, 256]);
});

test('CSS 卫生：全站零 transition:all、无 html.theming body * 通配掉帧', () => {
  const cssFiles = [
    'apps/terminal/css/style.css',
    'apps/terminal/css/ui/01-shell.css',
    'apps/terminal/css/ui/02-market.css',
    'apps/terminal/css/ui/03-panels.css',
    'apps/terminal/css/ui/04-motion.css',
    'apps/terminal/css/desktop.css',
  ];
  for (const f of cssFiles) {
    const src = read(f);
    assert.ok(!/transition\s*:\s*all\b/i.test(src), `${f} 不得出现 transition: all`);
  }
  const style = read('apps/terminal/css/style.css');
  assert.ok(!/html\.theming\s+body\s*\*/.test(style), 'style.css 不得使用 html.theming body * 通配过渡');
});

test('动效层：按压用 inset 蒙版不覆盖实心底色 + 抽屉支持对称滑出 .is-closing', () => {
  const motion = read('apps/terminal/css/ui/04-motion.css');
  assert.ok(motion.includes('@keyframes aiDrawerOut'), '04-motion.css 缺少 aiDrawerOut');
  assert.ok(motion.includes('@keyframes aiSheetOut'), '04-motion.css 缺少 aiSheetOut');
  assert.ok(motion.includes('.ai-drawer.is-closing'), '04-motion.css 缺少 .ai-drawer.is-closing');
  assert.ok(motion.includes('.wiki-drawer.is-closing'), '04-motion.css 缺少 .wiki-drawer.is-closing');
  assert.ok(motion.includes('box-shadow: inset 0 0 0 100vmax var(--mo-press-lite);'), '按压反馈应走 inset 蒙版叠层');

  const ai = read('apps/terminal/js/ai-drawer.js');
  const wiki = read('apps/terminal/js/wiki-drawer.js');
  assert.ok(ai.includes("drawer.classList.add('is-closing')") && ai.includes('canAnim'), 'ai-drawer.js 需支持可中断平滑关闭');
  assert.ok(wiki.includes("drawer.classList.add('is-closing')") && wiki.includes('canAnim'), 'wiki-drawer.js 需支持可中断平滑关闭');
});

test('宏观 7 项读数一行平衡规则位于 03-panels.css 基础规则之后', () => {
  const panels = read('apps/terminal/css/ui/03-panels.css');
  const iBase = panels.indexOf('.mac-sig-grid {');
  const iSeven = panels.indexOf('grid-template-columns: repeat(7, minmax(0, 1fr));');
  assert.ok(iBase > 0 && iSeven > iBase, '03-panels.css 需在基础 .mac-sig-grid 后覆盖 7 等分媒体查询');
});

test('Electron 原生壳：自动隐藏旧菜单条、一体化无边框顶栏、主题感知底色与高清 32px 托盘图标', () => {
  const main = read('desktop/main.mjs');
  const preload = read('desktop/preload.cjs');
  const shell = read('apps/terminal/css/ui/01-shell.css');
  const desk = read('apps/terminal/css/desktop.css');
  assert.ok(main.includes('autoHideMenuBar: true'), 'main.mjs 需设置 autoHideMenuBar: true');
  assert.ok(main.includes('titleBarStyle:'), 'main.mjs 需启用一体化 titleBarStyle');
  assert.ok(main.includes('titleBarOverlay:'), 'main.mjs 需配置 Windows titleBarOverlay');
  assert.ok(main.includes('setTitleBarOverlay('), 'main.mjs 需在切肤时同步 setTitleBarOverlay');
  assert.ok(main.includes('setBackgroundColor('), 'main.mjs 需在切肤时调用 setBackgroundColor');
  assert.ok(main.includes("'icon-32.png'"), 'main.mjs 托盘应优先使用 icon-32.png');
  assert.ok(preload.includes('ofl-electron') && preload.includes('hasCustomTitlebar: true'), 'preload.cjs 需注入 ofl-electron 标记');
  assert.ok(shell.includes('-webkit-app-region: drag') && shell.includes('-webkit-app-region: no-drag'), '01-shell.css 需定义顶栏拖拽区');
  assert.ok(desk.includes('-webkit-app-region: drag') && desk.includes('-webkit-app-region: no-drag'), 'desktop.css 需定义工作台顶栏拖拽区');
});

test('通用分段滑块、滚动景深、弹层动效、旋转箭头与实时脉冲', () => {
  const motionJs = read('apps/terminal/js/ui/motion.js');
  const motionCss = read('apps/terminal/css/ui/04-motion.css');
  const style = read('apps/terminal/css/style.css');
  const deskJs = read('apps/terminal/js/desktop.js');
  assert.ok(motionJs.includes('initSegGliders') && motionJs.includes('segPrevRect'), 'motion.js 需包含通用分段滑块与跨重绘位置记忆');
  assert.ok(motionJs.includes('initScrollDepth') && motionJs.includes('is-scrolled'), 'motion.js 需包含滚动景深监听');
  assert.ok(motionCss.includes('.mo-seg-thumb'), '04-motion.css 需包含 .mo-seg-thumb 样式');
  assert.ok(motionCss.includes('.alert-panel:not([hidden])') && motionCss.includes('.health-panel:not([hidden])'), '顶栏弹层需有进场动效');
  assert.ok(motionCss.includes('@keyframes moLivePulse'), '缺少 moLivePulse');
  assert.ok(style.includes('transform: rotate(-90deg)'), '折叠箭头应平滑旋转');
  assert.ok(deskJs.includes('syncSegThumb'), 'desktop.js 周期切换应支持滑块过渡');
});

test('光学字号字体栈与价格/KPI 数字无衬线表格对齐统一', () => {
  const style = read('apps/terminal/css/style.css');
  const market = read('apps/terminal/css/ui/02-market.css');
  const panels = read('apps/terminal/css/ui/03-panels.css');
  assert.ok(style.includes('Segoe UI Variable Text'), 'style.css 字体栈应优先光学字号字体');
  assert.ok(/\.detail-price\s*\{[^}]*font-family:\s*var\(--font-num\)/.test(market), '.detail-price 应使用 --font-num');
  assert.ok(/\.thermo-score\s*\{[^}]*font-family:\s*var\(--font-num\)/.test(market), '.thermo-score 应使用 --font-num');
  assert.ok(/\.sig-value\s*\{[^}]*font-family:\s*var\(--font-num\)/.test(panels), '.sig-value 应使用 --font-num');
  assert.ok(/\.pstat-value\s*\{[^}]*font-family:\s*var\(--font-num\)/.test(panels), '.pstat-value 应使用 --font-num');
});

test('AI Harness 体验精修：智能贴底、SVG 工具图标、复制形变与流式光标', () => {
  const ai = read('apps/terminal/js/ai-drawer.js');
  const panels = read('apps/terminal/css/ui/03-panels.css');
  assert.ok(ai.includes('nearBottom'), 'ai-drawer.js renderMessages 需支持智能贴底');
  assert.ok(ai.includes('IC.spin') && ai.includes('IC.xCircle') && ai.includes('IC.arrowRight'), 'ai-drawer.js 工具与快捷提问需使用 SVG 图标');
  assert.ok(ai.includes("btnEl.classList.add('is-copied')"), 'ai-drawer.js 复制按钮需带 is-copied 态');
  assert.ok(panels.includes('.ai-msg-ai.is-streaming .ai-body') && panels.includes('@keyframes aiSpin'), '03-panels.css 需包含流式光标与旋转关键帧');
});

test('v55 精修守卫：CSS 去重、另类指标分段滑块与 SVG 趋势线、⌘K 增强、详情点代码复制与星标弹跳', () => {
  const market = read('apps/terminal/css/ui/02-market.css');
  assert.equal((market.match(/#globeBar \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/g) || []).length, 1, '02-market.css 不应有重复的 #globeBar 2列声明');
  assert.ok(!/@media \(max-width: 560px\) \{[^}]*\}\s*@media \(max-width: 560px\) \{/.test(market), '02-market.css 不应有相邻重复的 560px 媒体查询块');
  assert.ok(!/@media \(max-width: 640px\)\s*\{\s*\}/.test(market), '02-market.css 不应留有空 640px 媒体查询块');
  assert.ok(market.includes('.detail-code.is-copied'), '02-market.css 需包含 .detail-code.is-copied 样式');

  const motionJs = read('apps/terminal/js/ui/motion.js');
  const motionCss = read('apps/terminal/css/ui/04-motion.css');
  assert.ok(motionJs.includes('.alt-tabs'), 'motion.js SEG_SEL 需覆盖 .alt-tabs');
  assert.ok(motionCss.includes('@keyframes moStarPop') && motionCss.includes('#detailStar.is-popping .ic-star'), '04-motion.css 需包含 moStarPop');
  assert.ok(/prefers-reduced-motion: reduce[\s\S]*#detailStar\.is-popping \.ic-star/.test(motionCss), 'moStarPop 需遵守减动效');

  const cmd = read('apps/terminal/js/ui/command.js');
  assert.ok(cmd.includes("const closeBtn = $('cmdClose');") && cmd.includes("closeBtn.addEventListener('click', closePalette)"), 'command.js 需绑定 #cmdClose 点击关闭');
  assert.ok(cmd.includes('CMD_ICONS') && cmd.includes('highlightText') && cmd.includes('<mark class="cmd-hl">'), 'command.js 需含 SVG 图标与 XSS 安全高亮');
  assert.ok(cmd.includes('RECENT_KEY') && cmd.includes('最近查看') && cmd.includes('noteRecent: recordRecent'), 'command.js 需含最近查看能力');

  const app = read('apps/terminal/js/app.js');
  assert.ok(app.includes('CommandPalette.noteRecent'), 'app.js openDetail 需记录最近查看标的');
  assert.ok(app.includes('copyDetailCode') && app.includes("el.detailCode.classList.add('is-copied')"), 'app.js 需支持详情代码点击复制');
  assert.ok(app.includes("el.detailStar.classList.add('is-popping')"), 'app.js 收藏按钮需支持微弹类');

  const store = new Map();
  const ctx = vm.createContext({
    console, Math, Date, JSON, Set, Map, Array, Object, String, Number, Boolean, Promise, Intl,
    setTimeout: () => 0, clearTimeout: () => {},
    encodeURIComponent, decodeURIComponent,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
    document: { readyState: 'loading', addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], documentElement: { dataset: {} } },
    navigator: { platform: 'Win32', userAgent: '' },
    fetch: () => Promise.reject(new Error('offline')),
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(cmd, ctx);
  const CI = ctx.CommandPalette._internals;
  const hl = CI.highlightText('<img src=x onerror=alert(1)> 贵州茅台', '茅台');
  assert.equal(hl, '&lt;img src=x onerror=alert(1)&gt; 贵州<mark class="cmd-hl">茅台</mark>', 'highlightText 必须先转义再包裹高亮标签');
  CI.recordRecent({ symbol: 'sh600519', name: '贵州茅台', code: '600519', market: 'cn' });
  const rec = CI.buildAll('');
  assert.equal(rec[0].group, '最近查看', '有历史记录时置顶最近查看分组');
  assert.equal(rec[0].symbol, 'sh600519', '最近查看记录准确命中');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
