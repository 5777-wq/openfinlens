// desktop/main.mjs —— OpenFinLens 跨平台 Electron 主进程
import { app, BrowserWindow, Menu, Tray, ipcMain, nativeTheme, screen, shell, nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UNPACKED_DIR = __dirname.includes('app.asar')
  ? __dirname.replace('app.asar', 'app.asar.unpacked')
  : __dirname;
const APP_ASSETS_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'app-assets')
  : path.resolve(__dirname, '..');

// 便携模式：打包态且非 Program Files 时，把 userData（配置/localStorage/浏览器缓存/快照）留在 exe 同级目录，不污染 C 盘
if (app.isPackaged && !/\\Program Files( \(x86\))?\\/i.test(process.execPath)) {
  try {
    const portableDir = path.join(path.dirname(process.execPath), 'user-data');
    fs.mkdirSync(portableDir, { recursive: true });
    app.setPath('userData', portableDir);
  } catch { /* 只读目录回退默认 userData */ }
}

const DATA_CACHE_DIR = app.isPackaged
  ? path.join(app.getPath('userData'), 'data-cache')
  : path.join(APP_ASSETS_ROOT, '.data-local');
const STATE_FILE = () => path.join(app.getPath('userData'), 'window-state.json');
const ICON_PATH = path.join(UNPACKED_DIR, 'icons', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const PNG_ICON_PATH = path.join(UNPACKED_DIR, 'icons', 'icon.png');
const TRAY_ICON_PATH = path.join(UNPACKED_DIR, 'icons', 'icon-32.png');
const SMOKE_TEST = process.env.OFL_SMOKE_TEST === '1';

let mainWin = null;
let academyWin = null;
let tray = null;
let serverHandle = null;
let baseUrl = '';
let isQuitting = false;
let currentMode = 'terminal'; // 'terminal' | 'workstation'
let currentTheme = 'daylight'; // 'daylight' | 'nexus'
let ipcRegistered = false;
let trayCreated = false;
let initPromise = null;

// 单实例锁（冒烟测试时跳过，防止阻塞）
if (!SMOKE_TEST) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    process.exit(0);
  }
  app.on('second-instance', () => {
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.focus();
    }
  });
}

function loadState() {
  const defaults = { width: 1440, height: 920, maximized: false, mode: 'terminal', theme: 'daylight' };
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8'));
    if (!raw || typeof raw !== 'object') return defaults;
    const mode = raw.mode === 'workstation' ? 'workstation' : 'terminal';
    const theme = raw.theme === 'nexus' ? 'nexus' : 'daylight';
    const w = Math.max(960, Number(raw.width) || 1440);
    const h = Math.max(640, Number(raw.height) || 920);
    const st = { width: w, height: h, maximized: !!raw.maximized, mode, theme };
    if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const visible = screen.getAllDisplays().some(d => {
        const b = d.workArea;
        return raw.x + 80 > b.x && raw.x < b.x + b.width - 80 && raw.y + 40 > b.y && raw.y < b.y + b.height - 40;
      });
      if (visible) { st.x = raw.x; st.y = raw.y; }
    }
    return st;
  } catch {
    return defaults;
  }
}

function saveState() {
  if (!mainWin || mainWin.isDestroyed()) return;
  try {
    const bounds = mainWin.getNormalBounds();
    const st = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: mainWin.isMaximized(),
      mode: currentMode,
      theme: currentTheme,
    };
    fs.mkdirSync(path.dirname(STATE_FILE()), { recursive: true });
    fs.writeFileSync(STATE_FILE(), JSON.stringify(st, null, 2));
  } catch { /* 忽略 */ }
}

function modeUrl(mode) {
  return `${baseUrl}/${mode === 'workstation' ? 'desktop.html' : 'index.html'}`;
}

function switchMode(mode) {
  currentMode = mode === 'workstation' ? 'workstation' : 'terminal';
  saveState();
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.loadURL(modeUrl(currentMode));
  }
  buildMenu();
  return currentMode;
}

function triggerPageRefresh() {
  if (!mainWin || mainWin.isDestroyed()) return;
  mainWin.webContents.executeJavaScript("window.dispatchEvent(new CustomEvent('ofl:refresh'))", true).catch(() => {});
}

async function syncSnapshots() {
  try {
    const r = await fetch(`${baseUrl}/_desktop/refresh-snapshots`, { method: 'POST' });
    const j = await r.json();
    triggerPageRefresh();
    return j;
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

function openAcademyWindow(targetUrl) {
  const dest = (typeof targetUrl === 'string' && targetUrl.startsWith(baseUrl + '/academy'))
    ? targetUrl
    : `${baseUrl}/academy/`;
  if (academyWin && !academyWin.isDestroyed()) {
    if (dest !== `${baseUrl}/academy/` || academyWin.webContents.getURL() !== dest) {
      academyWin.loadURL(dest);
    }
    academyWin.show();
    academyWin.focus();
    return;
  }
  academyWin = new BrowserWindow({
    width: 1200,
    height: 820,
    backgroundColor: '#F5F5F3',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    title: '白话金融 · OpenFin Academy',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  academyWin.setMenuBarVisibility(false);
  academyWin.loadURL(dest);
  academyWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  academyWin.on('closed', () => { academyWin = null; });
}

function attachWindowHandlers(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(baseUrl + '/academy')) {
      openAcademyWindow(url);
      return { action: 'deny' };
    }
    if (url.startsWith(baseUrl + '/')) {
      return { action: 'allow' };
    }
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('did-navigate', (_e, url) => {
    if (url.includes('/desktop.html')) currentMode = 'workstation';
    else if (url.includes('/index.html') || url === baseUrl + '/') currentMode = 'terminal';
  });
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '最小化到托盘', click: () => mainWin && mainWin.hide() },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => { isQuitting = true; app.quit(); } },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '完整终端模式', type: 'radio', checked: currentMode === 'terminal', accelerator: 'CmdOrCtrl+Shift+1', click: () => switchMode('terminal') },
        { label: '多栏看盘模式', type: 'radio', checked: currentMode === 'workstation', accelerator: 'CmdOrCtrl+Shift+2', click: () => switchMode('workstation') },
        { label: '快速切换模式', accelerator: 'CmdOrCtrl+Shift+D', click: () => switchMode(currentMode === 'terminal' ? 'workstation' : 'terminal') },
        { type: 'separator' },
        { label: '刷新数据', accelerator: 'F5', click: triggerPageRefresh },
        { label: '刷新数据 (Ctrl+R)', accelerator: 'CmdOrCtrl+R', visible: false, click: triggerPageRefresh },
        { label: '强制重载页面', accelerator: 'CmdOrCtrl+Shift+R', click: () => mainWin && mainWin.webContents.reloadIgnoringCache() },
        { label: '同步最新数据快照', accelerator: 'CmdOrCtrl+Shift+S', click: () => { syncSnapshots(); } },
        { type: 'separator' },
        { label: '窗口置顶', type: 'checkbox', checked: !!(mainWin && mainWin.isAlwaysOnTop()), click: (mi) => mainWin && mainWin.setAlwaysOnTop(mi.checked) },
        { label: '全屏', accelerator: 'F11', click: () => mainWin && mainWin.setFullScreen(!mainWin.isFullScreen()) },
        { type: 'separator' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'resetZoom', label: '重置缩放' },
        { type: 'separator' },
        { label: '白话金融（科普站）', click: openAcademyWindow },
        { label: '开发者工具', accelerator: 'F12', click: () => mainWin && mainWin.webContents.toggleDevTools() },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  if (SMOKE_TEST || trayCreated || tray) return;
  trayCreated = true;
  try {
    const iconFile = fs.existsSync(TRAY_ICON_PATH)
      ? TRAY_ICON_PATH
      : (fs.existsSync(PNG_ICON_PATH) ? PNG_ICON_PATH : ICON_PATH);
    if (!fs.existsSync(iconFile)) return;
    const img = nativeImage.createFromPath(iconFile);
    const resized = process.platform === 'darwin' ? img.resize({ width: 16, height: 16 }) : img;
    tray = new Tray(resized);
    tray.setToolTip('OpenFinLens 桌面版');
    tray.on('click', () => {
      if (!mainWin) return;
      if (mainWin.isVisible()) mainWin.focus();
      else { mainWin.show(); mainWin.focus(); }
    });
    const ctx = Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => { if (mainWin) { mainWin.show(); mainWin.focus(); } } },
      { type: 'separator' },
      { label: '完整终端模式', click: () => { if (mainWin) { mainWin.show(); mainWin.focus(); } switchMode('terminal'); } },
      { label: '多栏看盘模式', click: () => { if (mainWin) { mainWin.show(); mainWin.focus(); } switchMode('workstation'); } },
      { label: '同步最新快照', click: () => { syncSnapshots(); } },
      { type: 'separator' },
      { label: '退出', click: () => { isQuitting = true; app.quit(); } },
    ]);
    tray.setContextMenu(ctx);
  } catch { /* 托盘创建失败不阻塞主窗口 */ }
}

function overlayOpts(theme) {
  const isLight = theme !== 'nexus';
  return {
    color: isLight ? '#FFFFFF' : '#0B0B0B',
    symbolColor: isLight ? '#3F3F3F' : '#C2C2C2',
    height: 44,
  };
}

function registerIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;
  ipcMain.handle('ofl:switch-mode', (_e, mode) => switchMode(mode));
  ipcMain.handle('ofl:get-mode', () => currentMode);
  ipcMain.handle('ofl:get-status', async () => {
    try {
      const r = await fetch(`${baseUrl}/_desktop/status`);
      return await r.json();
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  });
  ipcMain.handle('ofl:sync-snapshots', () => syncSnapshots());
  ipcMain.handle('ofl:refresh', () => { triggerPageRefresh(); return true; });
  ipcMain.handle('ofl:set-theme', (_e, theme) => {
    currentTheme = theme === 'nexus' ? 'nexus' : 'daylight';
    nativeTheme.themeSource = currentTheme === 'daylight' ? 'light' : 'dark';
    const bg = currentTheme === 'daylight' ? '#F5F5F3' : '#090909';
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.setBackgroundColor(bg);
      if (typeof mainWin.setTitleBarOverlay === 'function' && process.platform !== 'darwin') {
        try { mainWin.setTitleBarOverlay(overlayOpts(currentTheme)); } catch { /* ignore */ }
      }
    }
    saveState();
    return nativeTheme.themeSource;
  });
  ipcMain.handle('ofl:toggle-top', () => {
    if (!mainWin) return false;
    const next = !mainWin.isAlwaysOnTop();
    mainWin.setAlwaysOnTop(next);
    buildMenu();
    return next;
  });
  ipcMain.handle('ofl:open-academy', (_e, targetUrl) => { openAcademyWindow(targetUrl); return true; });
}

async function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

async function runSmokeTest() {
  const report = { ok: true, baseUrl, checks: {}, errors: [] };
  mainWin.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 3 && !/push2delay|ERR_EMPTY_RESPONSE|Failed to load resource/i.test(msg)) {
      report.errors.push(`console(${level}): ${msg}`);
    }
  });
  mainWin.webContents.on('render-process-gone', (_e, details) => {
    report.errors.push('render-process-gone: ' + JSON.stringify(details));
  });

  const qaDir = app.isPackaged ? null : path.join(APP_ASSETS_ROOT, '_qa');
  if (qaDir) fs.mkdirSync(qaDir, { recursive: true });

  try {
    // 1. Verify /_desktop/status
    const stRes = await fetch(`${baseUrl}/_desktop/status`);
    report.checks.status = await stRes.json();

    // 2. Verify index.html loaded + bridge exposed
    await wait(6000);
    const idxInfo = await mainWin.webContents.executeJavaScript(`({
      url: location.href,
      isDesktop: !!(window.OpenFinDesktop && window.OpenFinDesktop.isDesktop),
      title: document.title,
      globeText: (document.getElementById('globeBar')?.innerText || '').replace(/\\s+/g,' ').slice(0, 140),
      refreshBtn: !!document.getElementById('manualRefresh')
    })`, true);
    report.checks.terminal = idxInfo;
    if (qaDir) {
      const img1 = await mainWin.webContents.capturePage();
      fs.writeFileSync(path.join(qaDir, 'electron-smoke-terminal.png'), img1.toPNG());
    }

    // 3. Switch to workstation mode (desktop.html)
    await mainWin.loadURL(modeUrl('workstation'));
    await wait(6000);
    const dtInfo = await mainWin.webContents.executeJavaScript(`({
      url: location.href,
      isDesktop: !!(window.OpenFinDesktop && window.OpenFinDesktop.isDesktop),
      tapeText: (document.getElementById('dtTape')?.innerText || '').replace(/\\s+/g,' ').slice(0, 160),
      klineCanvases: document.querySelectorAll('#dtKlineHost canvas').length,
      klineTitle: document.getElementById('dtKlineTitle')?.textContent || '',
      ussigText: (document.getElementById('dtUssigBody')?.innerText || '').replace(/\\s+/g,' ').slice(0, 160),
      installHidden: !!document.getElementById('dtInstall')?.hidden
    })`, true);
    report.checks.workstation = dtInfo;
    if (qaDir) {
      const img2 = await mainWin.webContents.capturePage();
      fs.writeFileSync(path.join(qaDir, 'electron-smoke-workstation.png'), img2.toPNG());
    }

    if (!idxInfo.isDesktop || !dtInfo.isDesktop || report.errors.length) report.ok = false;
  } catch (e) {
    report.ok = false;
    report.errors.push(String(e && e.stack || e));
  }

  console.log('OFL_SMOKE_REPORT=' + JSON.stringify(report));
  isQuitting = true;
  if (serverHandle) await serverHandle.close();
  app.exit(report.ok ? 0 : 1);
}

async function ensureBackend() {
  if (serverHandle) return;
  if (!initPromise) {
    initPromise = (async () => {
      const serveModUrl = pathToFileURL(path.join(APP_ASSETS_ROOT, 'scripts', 'serve.mjs')).href;
      const { startServer } = await import(serveModUrl);
      const envPort = Number(process.env.OFL_PORT || 0);
      serverHandle = await startServer({
        port: Number.isFinite(envPort) ? envPort : 0,
        host: '127.0.0.1',
        root: APP_ASSETS_ROOT,
        dataCacheDir: DATA_CACHE_DIR,
      });
      baseUrl = serverHandle.url;

      const st = loadState();
      if (process.argv.includes('--workstation')) currentMode = 'workstation';
      else if (process.argv.includes('--terminal')) currentMode = 'terminal';
      else currentMode = st.mode;

      currentTheme = st.theme === 'nexus' ? 'nexus' : 'daylight';
      nativeTheme.themeSource = currentTheme === 'daylight' ? 'light' : 'dark';
      registerIpc();
      createTray();

      // 后台异步预热核心快照（不阻塞窗口首帧）
      void fetch(`${baseUrl}/_desktop/refresh-snapshots`, { method: 'POST' }).catch(() => {});
    })().finally(() => { initPromise = null; });
  }
  await initPromise;
}

async function createMainWindow() {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.show();
    mainWin.focus();
    return mainWin;
  }
  const st = loadState();
  mainWin = new BrowserWindow({
    x: st.x,
    y: st.y,
    width: st.width,
    height: st.height,
    minWidth: 960,
    minHeight: 640,
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform !== 'darwin'
      ? { titleBarOverlay: overlayOpts(st.theme) }
      : { trafficLightPosition: { x: 14, y: 14 } }),
    backgroundColor: st.theme === 'nexus' ? '#090909' : '#F5F5F3',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    title: 'OpenFinLens',
    show: SMOKE_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  attachWindowHandlers(mainWin);
  buildMenu();

  if (st.maximized && !SMOKE_TEST) mainWin.maximize();
  mainWin.once('ready-to-show', () => {
    if (!SMOKE_TEST && mainWin && !mainWin.isDestroyed()) mainWin.show();
  });
  mainWin.on('close', () => { saveState(); });
  mainWin.on('closed', () => { mainWin = null; });

  await mainWin.loadURL(modeUrl(currentMode));
  return mainWin;
}

async function start() {
  await ensureBackend();
  await createMainWindow();
  if (SMOKE_TEST) {
    await runSmokeTest();
  }
}

app.whenReady().then(start).catch((err) => {
  console.error('OpenFinLens desktop failed to start:', err);
  app.exit(1);
});

app.on('before-quit', async () => {
  isQuitting = true;
  saveState();
  if (serverHandle) {
    const h = serverHandle;
    serverHandle = null;
    try { await h.close(); } catch { /* ignore */ }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || isQuitting) {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWin && !mainWin.isDestroyed()) { mainWin.show(); mainWin.focus(); return; }
  void ensureBackend()
    .then(() => { if (!mainWin && !isQuitting) return createMainWindow(); })
    .catch((err) => { console.error('OpenFinLens activate failed:', err); });
});
