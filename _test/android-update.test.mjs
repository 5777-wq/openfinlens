#!/usr/bin/env node
/* android-update.test.mjs —— 安卓 APK 自动版本同步 + 应用内更新链路（纯离线）
 * 覆盖：UA 版本解析 / Release 元数据解析与比较 / 设置页更新提示 DOM 行为 /
 *       AndroidManifest+build.sh+android-apk.yml 的自动版本与滚动 Release 契约 /
 *       MainActivity 原生更新检查与站点稳定下载链接守卫。 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) {
    fail++;
    console.error('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n    ') : e));
  }
}

function loadModule() {
  const ctx = vm.createContext({
    console, JSON, Date, Math, Number, Object, Array, String, RegExp, Promise, Error,
    setTimeout, clearTimeout, module: { exports: {} },
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/android-update.js'), ctx, { filename: 'android-update.js' });
  return ctx;
}

function makeEl(attrs = {}) {
  const classes = new Set();
  return {
    id: attrs.id || '',
    href: attrs.href || '',
    textContent: attrs.textContent || '',
    hidden: !!attrs.hidden,
    attrs,
    getAttribute(k) { return attrs[k] === undefined ? null : attrs[k]; },
    classList: {
      toggle(k, on) { if (on) classes.add(k); else classes.delete(k); },
      contains(k) { return classes.has(k); },
    },
  };
}

function makeDoc({ links = [], row, btn, hint }) {
  return {
    querySelectorAll(sel) { return sel === '[data-apk-link]' ? links : []; },
    getElementById(id) {
      if (id === 'androidUpdateRow') return row;
      if (id === 'androidUpdateBtn') return btn;
      if (id === 'androidUpdateHint') return hint;
      return null;
    },
  };
}

const mod = loadModule();
const AU = mod.AndroidUpdate;
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36';

console.log('◆ android-update.test.mjs');

test('parseAppVersion：仅识别安卓壳 UA 后缀，解析 versionCode / versionName', () => {
  assert.equal(AU.parseAppVersion(ANDROID_UA), null);
  const v1 = AU.parseAppVersion(ANDROID_UA + ' OpenFinLensApp/108/2.0.0-20261226i');
  assert.equal(v1.code, 108);
  assert.equal(v1.name, '2.0.0-20261226i');
  const v2 = AU.parseAppVersion(ANDROID_UA + ' OpenFinLensApp/120');
  assert.equal(v2.code, 120);
  assert.equal(v2.name, 'v120');
  assert.equal(AU.parseAppVersion('OpenFinLensApp/0/x'), null);
  assert.equal(AU.parseAppVersion('OpenFinLensApp/abc/x'), null);
});

test('parseRelease：读取 apk-update.json（同源元数据）并兼容旧 Release 正文格式', () => {
  const sha = 'a'.repeat(64);
  const direct = AU.parseRelease({
    versionCode: 811, versionName: '2.0.0-20261226i', sourceVersion: '20261226i',
    sha256: sha, apkUrl: 'https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk',
  });
  assert.equal(direct.versionCode, 811);
  assert.equal(direct.versionName, '2.0.0-20261226i');
  assert.equal(direct.sourceVersion, '20261226i');
  assert.equal(direct.sha256, sha);
  assert.equal(AU.API_URL, 'apk-update.json');
  const directFallback = AU.parseRelease({ versionCode: 900, versionName: '' });
  assert.equal(directFallback.apkUrl, AU.STABLE_APK_URL);
  assert.equal(directFallback.versionName, 'v900');

  const rel = {
    tag_name: 'apk-latest',
    name: 'OpenFinLens Android v2.0.0-20261226i (build 108)',
    body: [
      'OpenFinLens Android WebView 壳 · 每次 main 分支 push 自动同步构建。',
      '',
      'apk-version-name=2.0.0-20261226i',
      'apk-version-code=108',
      'apk-source-version=20261226i',
      'apk-sha256=' + sha,
      'apk-commit=abc1234',
    ].join('\n'),
    assets: [{ name: 'OpenFinLens.apk', browser_download_url: 'https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk' }, { name: 'apk-update.json', browser_download_url: 'https://example/x.json' }],
  };
  const meta = AU.parseRelease(rel);
  assert.equal(meta.versionCode, 108);
  assert.equal(meta.versionName, '2.0.0-20261226i');
  assert.equal(meta.sourceVersion, '20261226i');
  assert.equal(meta.sha256, sha);
  assert.equal(meta.apkUrl, 'https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk');
  const fallback = AU.parseRelease({ body: 'apk-version-name=2.0.0\napk-version-code=200', assets: [], name: 'x' });
  assert.equal(fallback.versionCode, 200);
  assert.equal(fallback.apkUrl, AU.STABLE_APK_URL);
  assert.equal(AU.parseRelease({ body: 'hello', assets: [] }), null);
  assert.equal(AU.parseRelease(null), null);
});

test('shouldUpdate：只按 versionCode 单调比较', () => {
  assert.equal(AU.shouldUpdate(3, 108), true);
  assert.equal(AU.shouldUpdate(108, 108), false);
  assert.equal(AU.shouldUpdate(109, 108), false);
  assert.equal(AU.shouldUpdate(0, 108), true);
  assert.equal(AU.shouldUpdate(108, 0), false);
});

test('applyMeta：安卓壳内发现新版显示「立即更新」，已最新/普通浏览器回落下载文案', () => {
  const meta = {
    versionCode: 109, versionName: '2.0.0-20261226j', sourceVersion: '20261226j',
    sha256: 'b'.repeat(64), apkUrl: 'https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk',
  };
  const ctx = loadModule();
  const A = ctx.AndroidUpdate;
  // 1) 旧版壳：107 < 109 → 更新态
  const footer = makeEl({ href: 'https://old', textContent: 'Android 应用（APK）', 'data-apk-link': '', 'data-apk-label': 'full' });
  const about = makeEl({ href: 'https://old', textContent: 'APK', 'data-apk-link': '', 'data-apk-label': 'short' });
  const row = makeEl({ hidden: true });
  const btn = makeEl({ id: 'androidUpdateBtn', href: 'https://old', textContent: '下载 APK', 'data-apk-link': '' });
  const hint = makeEl({});
  ctx.navigator = { userAgent: ANDROID_UA + ' OpenFinLensApp/107/2.0.0-20261226h' };
  ctx.document = makeDoc({ links: [footer, about, btn], row, btn, hint });
  A.applyMeta(meta);
  assert.equal(footer.href, meta.apkUrl);
  assert.ok(footer.textContent.includes('v2.0.0-20261226j') && footer.textContent.includes('点击更新'));
  assert.ok(footer.classList.contains('apk-update-ready'));
  assert.equal(about.textContent, '更新 APK', '短链接更新态应简写，避免窄屏折成多行');
  assert.equal(row.hidden, false);
  assert.equal(btn.textContent, '立即更新');
  assert.equal(btn.href, meta.apkUrl);
  assert.ok(btn.classList.contains('apk-update-ready'));
  assert.ok(hint.textContent.includes('发现新版本 v2.0.0-20261226j') && hint.textContent.includes('build 109'));

  // 2) 已最新：108 == 109? → 用 109 同版
  const footer2 = makeEl({ 'data-apk-label': 'full', 'data-apk-link': '' });
  const btn2 = makeEl({ id: 'androidUpdateBtn', 'data-apk-link': '' });
  const row2 = makeEl({ hidden: true });
  const hint2 = makeEl({});
  ctx.navigator = { userAgent: ANDROID_UA + ' OpenFinLensApp/109/2.0.0-20261226j' };
  ctx.document = makeDoc({ links: [footer2, btn2], row: row2, btn: btn2, hint: hint2 });
  A.applyMeta(meta);
  assert.ok(footer2.textContent.includes('（APK）') && !footer2.classList.contains('apk-update-ready'));
  assert.equal(btn2.textContent, '下载 APK');
  assert.ok(hint2.textContent.includes('最新 APK v2.0.0-20261226j'));

  // 3) 普通安卓浏览器（无壳版本）：仅提供下载入口，不提示更新
  const row3 = makeEl({ hidden: true });
  const btn3 = makeEl({ id: 'androidUpdateBtn', 'data-apk-link': '' });
  const hint3 = makeEl({});
  ctx.navigator = { userAgent: ANDROID_UA };
  ctx.document = makeDoc({ links: [btn3], row: row3, btn: btn3, hint: hint3 });
  A.applyMeta(meta);
  assert.equal(row3.hidden, false);
  assert.equal(btn3.textContent, '下载 APK');
  assert.ok(hint3.textContent.includes('最新 APK'));

  // 4) 桌面端：更新行隐藏
  const row4 = makeEl({ hidden: false });
  ctx.navigator = { userAgent: DESKTOP_UA };
  ctx.document = makeDoc({ links: [], row: row4, btn: makeEl({}), hint: makeEl({}) });
  A.applyMeta(meta);
  assert.equal(row4.hidden, true);
});

test('init：有未过期本地缓存也后台实时刷新，避免设置页与原生弹窗版本不一致', () => {
  const ctx = loadModule();
  const cache = new Map();
  cache.set('cache_apkReleaseV1', {
    at: Date.now(),
    meta: { versionCode: 108, versionName: '2.0.0-20261226i', sourceVersion: '20261226i', sha256: 'abc',
      apkUrl: 'https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk' },
  });
  ctx.Store = {
    get(k, d) { return cache.has(k) ? cache.get(k) : d; },
    set(k, v) { cache.set(k, v); },
  };
  ctx.navigator = { userAgent: ANDROID_UA + ' OpenFinLensApp/107/2.0.0-20261226h' };
  const row = makeEl({ hidden: true });
  const btn = makeEl({ id: 'androidUpdateBtn', 'data-apk-link': '' });
  const hint = makeEl({});
  ctx.document = makeDoc({ links: [btn], row, btn, hint });
  let fetched = 0;
  ctx.fetch = function () { fetched++; return Promise.resolve({ ok: false }); };
  ctx.AbortController = function () { this.abort = function () {}; };
  ctx.AndroidUpdate.init();
  assert.equal(fetched, 1, '即使缓存未过期也应发起一次网络刷新');
  assert.equal(btn.textContent, '立即更新', '刷新前先用缓存渲染更新态');
});

test('AndroidManifest / build.sh：版本基线 + 安全清单 + API33 jar + 独立发布签名契约', () => {
  const manifest = read('android/AndroidManifest.xml');
  const vc = /android:versionCode="(\d+)"/.exec(manifest);
  const vn = /android:versionName="([^"]+)"/.exec(manifest);
  assert.ok(vc && Number(vc[1]) >= 814, 'versionCode 基线应不低于线上 build 814，实际 ' + (vc && vc[1]));
  assert.ok(vn && vn[1] === '2.0.0', 'versionName 基线应为 2.0.0，实际 ' + (vn && vn[1]));
  const gitignore = read('android/.gitignore');
  assert.ok(/\*\.apk/.test(gitignore) && /\*\.keystore/.test(gitignore) && /release\.env/.test(gitignore), 'android/.gitignore 需覆盖本地 APK/keystore/env 产物');
  const ts = /android:targetSdkVersion="(\d+)"/.exec(manifest);
  assert.ok(ts && Number(ts[1]) >= 33, 'targetSdkVersion 应升至 >=33 避免旧版 Android 警告，实际 ' + (ts && ts[1]));
  assert.ok(manifest.includes('android:allowBackup="false"'), '必须禁用 allowBackup（localStorage 可能存 AI API Key）');
  assert.ok(manifest.includes('android:fullBackupContent="false"'), '需禁用自动备份内容');
  assert.ok(manifest.includes('android:usesCleartextTraffic="false"'), '需显式禁用明文流量');
  const build = read('android/build.sh');
  assert.ok(/OFL_VERSION_CODE/.test(build) && /SITE_VERSION/.test(build), 'build.sh 需自动解析版本');
  assert.ok(/AndroidManifest\.xml/.test(build) && /--manifest "\$OUT\/AndroidManifest\.xml"/.test(build), '需生成并链接注入版本号的临时 Manifest');
  assert.ok(/OpenFinLens\.apk/.test(build) && /OpenFinLens-v\$\{VERSION\}\.apk/.test(build), '需同时产出稳定名与版本名 APK');
  assert.ok(/version\.env/.test(build), '需写出 build/version.env 供 workflow 发布使用');
  assert.ok(/AJAR="\$\{OFL_AJAR:-\$TC\/android-33\.jar\}"/.test(build), 'build.sh 必须消费 OFL_AJAR 并默认 android-33.jar');
  assert.ok(!/OFL_USE_EMBEDDED_KEY/.test(build) && !/--ksDebug/.test(build), '不得再回退公开 debug 密钥');
  assert.ok(/OFL_KEYSTORE/.test(build) && /--ks "\$SIGN_KS"/.test(build), '需支持 Secrets 私有签名密钥');
  assert.ok(/release\.keystore/.test(build) && /release\.env/.test(build), '本地可复用 toolchain 发布密钥');
  assert.ok(/is-shallow-repository/.test(build), '浅克隆需提示版本回退基线');
  assert.ok(!existsSync(path.join(ROOT, 'android/gen_icons.py')), '旧 gen_icons.py 与官方 Logo 不一致，应删除');
});

test('android-apk.yml：忽略文档/测试推送 + 强制独立签名 + 滚动 Release target/tag 前移', () => {
  const wf = read('.github/workflows/android-apk.yml');
  assert.ok(/branches:\s*\[main\]/.test(wf), '需在 main push 触发');
  assert.ok(!/\n\s*paths:/.test(wf), '不应只限 paths:，需用 paths-ignore 排除非代码文件');
  for (const pat of ["'**.md'", "'docs/**'", "'_test/**'", "'_qa/**'", "'mcp/**'", "'skills/**'", "'desktop/**'"]) {
    assert.ok(wf.includes(pat), 'paths-ignore 应包含 ' + pat);
  }
  assert.ok(/fetch-depth:\s*0/.test(wf), '需完整 git 历史以计算单调递增 versionCode');
  assert.ok(/android-33\.jar/.test(wf) && /JavascriptInterface\.class/.test(wf), '需下载并校验 API33 平台 jar');
  assert.ok(/ANDROID_KEYSTORE_BASE64/.test(wf) && /ANDROID_KEYSTORE_PASSWORD/.test(wf) && /已禁止使用公开 debug 密钥/.test(wf), '未配置签名 Secrets 时必须显式失败');
  assert.ok(!/OFL_USE_EMBEDDED_KEY/.test(wf) && !/内置固定 debug/.test(wf), '不得再回退公开 debug 密钥');
  assert.ok(/TAG="apk-latest"/.test(wf), '滚动 Release 标签应为 apk-latest');
  assert.ok(/--latest/.test(wf), '需标记滚动 Release 为 latest');
  assert.ok(/gh release edit "\$TAG" --target "\$GITHUB_SHA"/.test(wf), 'release edit 需带 --target 更新 targetCommitish');
  assert.ok(/git tag -f "\$TAG" "\$GITHUB_SHA"/.test(wf) && /git push --force origin "refs\/tags\/\$TAG"/.test(wf), '已存在 tag 必须 force 前移到最新提交');
  assert.ok(/apk-version-code=/.test(wf) && /apk-update\.json/.test(wf), '需写入版本元数据供 App 检查更新');
  assert.ok(/gh release upload "\$TAG" OpenFinLens\.apk/.test(wf), '需上传稳定名 OpenFinLens.apk');
  assert.ok(/release-notes\.txt/.test(wf) && /--notes-file release-notes\.txt/.test(wf), '需更新 Release 说明');
  assert.ok(/actions:\s*write/.test(wf) && /gh workflow run deploy-pages\.yml/.test(wf), 'APK 发布后需重新触发 Pages 部署以注入 apk-update.json');
  const deployWf = read('.github/workflows/deploy-pages.yml');
  assert.ok(/gh release download apk-latest[\s\S]{0,120}apk-update\.json/.test(deployWf), 'deploy-pages 需从 apk-latest 注入 apk-update.json');
  const sw = read('apps/terminal/sw.js');
  assert.ok(/p\.indexOf\('\/apk-update\.json'\) >= 0/.test(sw), 'Service Worker 需把 apk-update.json 纳入 Network-First');
});

test('MainActivity：主文档离线保护 + 路由/APK 白名单 + 转义解析 + data/blob 下载', () => {
  const java = read('android/src/com/openfinlens/app/MainActivity.java');
  assert.ok(/OpenFinLensApp\//.test(java), '需在 UA 注入 OpenFinLensApp/<code>/<name>');
  assert.ok(java.includes('META_URL = HOME + "apk-update.json"') && java.includes('HOST = "5777-wq.github.io"') && java.includes('SITE_PREFIX = "/openfinlens"'), '原生更新检查需从同源 https://5777-wq.github.io/openfinlens/apk-update.json 读取');
  assert.ok(/parseJsonInt\(raw, "versionCode"\)/.test(java) && /parseJsonString\(raw, "versionName"\)/.test(java), '需解析 versionCode / versionName（无 org.json 依赖）');
  assert.ok(!/import\s+org\.json/.test(java), 'android-33 平台 jar 不含 org.json，不得再 import');
  assert.ok(/isMainDocumentUrl\(failingUrl\)/.test(java) && /if \(!isMainDocumentUrl\(failingUrl\)\) return;/.test(java), 'onReceivedError 必须只对主文档触发');
  assert.ok(!/failingUrl\.startsWith\("https:\/\/5777-wq\.github\.io\/"\)/.test(java), '不得再用宽泛前缀判断主文档');
  assert.ok(/isInternalUrl\(url\)/.test(java) && /p\.startsWith\(SITE_PREFIX \+ "\/"\)/.test(java), '站内路由须收敛到 /openfinlens/');
  assert.ok(/ALLOWED_APK_PREFIX = "https:\/\/github\.com\/5777-wq\/openfinlens\/releases\/"/.test(java) && /isAllowedApkUrl\(/.test(java), 'APK 更新地址需域名/路径白名单校验');
  assert.ok(/parseJsonString[\s\S]{0,1400}case 'u':/.test(java), 'parseJsonString 需处理转义字符');
  assert.ok(/setDownloadListener/.test(java) && /JS_BRIDGE_NAME/.test(java) && /@JavascriptInterface/.test(java) && /blob:/.test(java) && /data:/.test(java), '需支持 data:/blob: 下载保存');
  assert.ok(/MAX_DOWNLOAD_CHARS = 16 \* 1024 \* 1024/.test(java), '下载载荷上限应收紧到 16M 字符');
  assert.ok(/url\.startsWith\("data:"\) \|\| url\.startsWith\("blob:"\)/.test(java) && /handleDownload\(url, "", ""\)/.test(java), 'shouldOverrideUrlLoading 需把 data:/blob: 直接转入下载处理');
  assert.ok(/catch \(OutOfMemoryError oom\)/.test(java), '需单独兜住超大载荷导致的 OOM');
  assert.ok(/MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/.test(java) && /Build\.VERSION_CODES\.Q/.test(java), 'Android 10+ 用 MediaStore 保存且不新增权限');
  assert.ok(/removeJavascriptInterface/.test(java), '销毁时需移除 JS 桥');
  assert.ok(/立即更新/.test(java) && /Intent\.ACTION_VIEW/.test(java), '点击更新需打开下载地址');
  assert.ok(/dismissed_code/.test(java), '「稍后」应记住已忽略的版本码');
});

test('站点与 bundle 登记：APK 入口滚动最新地址 + 更新设置行 + landing 直链', () => {
  const html = read('apps/terminal/index.html');
  assert.ok(html.includes('releases/download/apk-latest/OpenFinLens.apk'), '站点下载链接应指向滚动 apk-latest 稳定资产');
  assert.ok(!html.includes('OpenFinLens-v1.0.2.apk'), '不得残留写死的旧版 v1.0.2 链接');
  assert.ok(html.includes('id="androidUpdateRow"') && html.includes('id="androidUpdateHint"') && html.includes('id="androidUpdateBtn"'), '缺少安卓应用更新设置行');
  assert.ok((html.match(/data-apk-link/g) || []).length >= 3, '下载链接应带 data-apk-link 供更新提示同步版本');
  const landing = read('apps/terminal/landing.html');
  assert.ok(landing.includes('releases/download/apk-latest/OpenFinLens.apk'), 'landing 页应直链滚动最新 APK');
  assert.ok(!landing.includes('href="https://github.com/5777-wq/openfinlens/releases"'), 'landing 不应再指向 Releases 列表页');
  const manifest = JSON.parse(read('_scripts/js-bundle.manifest.json'));
  assert.ok(manifest.files.includes('js/android-update.js') && manifest.lazy.includes('js/android-update.js'), 'android-update.js 需登记进 files 与 lazy');
  const css = read('apps/terminal/css/ui/03-panels.css');
  assert.ok(/\.setting-row\[hidden\]\s*\{\s*display:\s*none;\s*\}/.test(css), '设置行 hidden 需要显式 display:none');
  assert.ok(/\[data-apk-link\]\.apk-update-ready/.test(css), '更新态链接需有强调样式');
  assert.ok(/#androidUpdateBtn \{ flex: 0 0 auto; white-space: nowrap; \}/.test(css), '更新按钮不得在窄屏被压成竖排');
  assert.ok(/\.about-links \[data-apk-link\] \{ white-space: nowrap; \}/.test(css), '关于栏短链接应单行显示');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
