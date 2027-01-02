/* round22.test.mjs —— Round 22：verifier 第 8 轮修复 #cmpAdd 粗指针 40px→36px（与对比条输入/重试同高）+ 版本 s/v26（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

const panels = read('apps/terminal/css/ui/03-panels.css').replace(/\r\n/g, '\n');
const style = read('apps/terminal/css/style.css').replace(/\r\n/g, '\n');

await test('对比条移动规则显式 height:36px，压过 pointer:coarse 的 .icon-btn 40px（#cmpAdd 与输入/重试同高）', () => {
  const rule = '.cmp-bar .search-input, .cmp-bar .icon-btn, .cmp-bar .cmp-retry { height: 36px; min-height: 36px; }';
  const iRule = panels.indexOf(rule);
  assert.ok(iRule >= 0, '缺对比条 36px 显式高度规则');
  const iOpen = panels.lastIndexOf('@media (max-width: 640px)', iRule);
  assert.ok(iOpen >= 0, '规则应在 ≤640 断点内');
  const seg = panels.slice(iOpen, iRule);
  const depth = (seg.match(/\{/g) || []).length - (seg.match(/\}/g) || []).length;
  assert.ok(depth >= 1, '规则应在 ≤640 断点块内');
  // 旧粗指针规则仍在（.icon-btn 桌面/其他按钮 40px），所以必须显式 height 覆盖而非只写 min-height
  assert.ok(style.includes('@media (pointer: coarse) {') && style.includes('.icon-btn { height: 40px; }'), 'pointer:coarse 的 .icon-btn 40px 规则应保留');
  assert.ok(rule.includes('.cmp-bar .icon-btn') && rule.includes('height: 36px'), '需用更高特异性 .cmp-bar .icon-btn 显式压回 36px');
});

await test('发版版本：20270102g / ofl-v51（index/desktop/sw 一致，残留 r 清零）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20270102g'), f + ' 未 bump 到 20270102g');
    assert.ok(!h.includes('20261218r'), f + ' 仍有旧版本 r');
  }
  const sw = read('apps/terminal/sw.js');
  assert.ok(sw.includes("const CACHE = 'ofl-v51';") && sw.includes('20270102g'), 'sw.js 需 bump 到 ofl-v51 并注明 20270102g');
  assert.ok(!sw.includes('ofl-v25'), 'sw.js 不应残留 ofl-v25');
});

await test('Round 23 补修：移动 .cmp-chip-x 36×36 不收缩（flex: 0 0 36px + min-width: 36px，防 4 字母代码被 flex 压到 34.9px）', () => {
  const rule = '.cmp-chip-x { flex: 0 0 36px; width: 36px; min-width: 36px; height: 36px; min-height: 36px; }';
  const iRule = panels.indexOf(rule);
  assert.ok(iRule >= 0, '缺 .cmp-chip-x 不收缩规则');
  const iOpen = panels.lastIndexOf('@media (max-width: 640px)', iRule);
  assert.ok(iOpen >= 0, '规则应在 ≤640 断点内');
  const seg = panels.slice(iOpen, iRule);
  const depth = (seg.match(/\{/g) || []).length - (seg.match(/\}/g) || []).length;
  assert.ok(depth >= 1, '规则应在 ≤640 断点块内');
});

await test('Round 24：产品主页入口显性化（README 首链 + 顶栏琥珀 CTA 手机可见 + landing 23 个 MCP 工具）', () => {
  const readme = read('README.md').replace(/\r\n/g, '\n');
  const iLanding = readme.indexOf('https://5777-wq.github.io/openfinlens/landing.html');
  const iRoot = readme.indexOf('https://5777-wq.github.io/openfinlens/)**');
  assert.ok(iLanding >= 0 && iRoot > iLanding, 'README 首行应把产品主页排在直达终端之前');
  assert.ok(readme.includes('| 产品主页 |'), 'README 怎么用表格应有产品主页行');
  const idx = read('apps/terminal/index.html');
  assert.ok(idx.includes('class="topbar-link topbar-cta" id="landingLink" href="landing.html"'), '顶栏 landingLink 需带 topbar-cta 强调类');
  assert.ok(idx.includes('>产品主页</a>'), '顶栏入口文案应为产品主页');
  const shell = read('apps/terminal/css/ui/01-shell.css').replace(/\r\n/g, '\n');
  const baseRule = shell.indexOf('.topbar-link.topbar-cta {');
  assert.ok(baseRule >= 0, '缺 .topbar-link.topbar-cta 强调规则');
  const baseSeg = shell.slice(baseRule, baseRule + 360);
  const panelsCss = read('apps/terminal/css/ui/03-panels.css').replace(/\r\n/g, '\n');
  assert.ok(baseSeg.includes('display: inline-flex'), 'CTA 应用 inline-flex 显示（641–860 平板段也可见）');
  assert.ok(panelsCss.includes('.ai-btn {') && panelsCss.includes('var(--accent-signature)') && panelsCss.includes('var(--accent-soft)'), '顶栏唯一琥珀强调入口已收敛到 .ai-btn');
  const mobileRule = '.topbar-link.topbar-cta { display: inline-flex; min-height: 36px; padding: 0 var(--sp-8); justify-content: center; }';
  const iRule = shell.indexOf(mobileRule);
  assert.ok(iRule >= 0, '缺手机端 CTA 36px 可见规则');
  const iOpen = shell.lastIndexOf('@media (max-width: 640px)', iRule);
  const depth = (shell.slice(iOpen, iRule).match(/\{/g) || []).length - (shell.slice(iOpen, iRule).match(/\}/g) || []).length;
  assert.ok(iOpen >= 0 && depth >= 1, '手机端 CTA 规则必须在 ≤640 断点块内');
  const landing = read('apps/terminal/landing.html');
  assert.ok(landing.includes('<strong>23</strong> 只读 MCP 工具') && landing.includes('MCP Server · 23 只读数据工具') && landing.includes('stdio MCP 服务 · 23 只读数据工具'), 'landing 三处 MCP 工具数应为 23');
  assert.ok(!landing.includes('11</strong> 只读 MCP 工具') && !landing.includes('· 11 只读数据工具'), 'landing 不应残留 11 工具旧数字');
});

await test('Round 25：落地页口径对齐现版本（199.2KB / 76/76 / 39 懒加载）且产品界面移除 OSI 开源措辞', () => {
  const landing = read('apps/terminal/landing.html');
  assert.ok(landing.includes('199.2 KB') && landing.includes('199.2<span class="unit">KB</span>'), '落地页首屏关键传输应更新为 199.2 KB');
  assert.ok(landing.includes('76/76<span class="unit">pass</span>') && landing.includes('39 扩展模块按需懒加载'), '测试门禁与懒加载模块数应更新为 76/76 与 39');
  assert.ok(!landing.includes('186.8') && !landing.includes('52/52') && !landing.includes('37 扩展模块'), '不应残留旧数字 186.8 / 52/52 / 37');
  assert.ok(!landing.includes('开源') && !landing.includes('OPEN-SOURCE'), 'landing 不应再自称 OSI 开源');
  const idx = read('apps/terminal/index.html');
  assert.ok(!idx.includes('开源') && idx.includes('GitHub 仓库') && idx.includes('源码可用 · 纯本地运行'), '终端页面应移除开源措辞并保留仓库/设置提示');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
