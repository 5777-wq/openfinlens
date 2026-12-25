# OpenFinLens 桌面版（Electron）

跨平台桌面客户端（Windows / macOS 通用），内置升级后的零依赖本地数据代理网关（`scripts/serve.mjs`）：
- 自动探测 Windows / macOS / 环境变量系统代理，直连拉取远端 `data` 分支最新快照（`us-signals.json`、`global-events.json`、`polymarket.json` 等），告别 404 与 44 天滞后；
- 内置 `/proxy` 白名单本地代理，补齐 Sina `Referer` 并提供 GBK 字节透传、东财 `push2` 并发限流与熔断；
- 默认完整终端 + 一键切换「多栏看盘模式」，窗口位置/尺寸/模式持久化；
- 所有 npm / Electron / electron-builder 缓存严格隔离在 `desktop/.cache/`，不写入 C 盘用户目录。

## 安装与启动

```powershell
# 在 openfinlens\desktop 目录下执行（缓存留在本目录 .cache\）
$env:npm_config_cache = "$PWD\.cache\npm"
$env:ELECTRON_CACHE = "$PWD\.cache\electron"
$env:ELECTRON_BUILDER_CACHE = "$PWD\.cache\electron-builder"
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm install
npm run icons
npm start
```

或直接双击 `desktop\launch.cmd`。

## 快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl+Shift+1` | 完整终端模式 |
| `Ctrl+Shift+2` | 多栏看盘模式 |
| `Ctrl+Shift+D` | 快速切换模式 |
| `F5` / `Ctrl+R` | 刷新当前数据（重置熔断并清缓存） |
| `Ctrl+Shift+R` | 强制重载页面 |
| `Ctrl+Shift+S` | 同步远端 `data` 分支最新快照 |
| `F11` | 全屏 |
| `F12` | 开发者工具 |
| `Ctrl+Q` | 退出应用 |

## 打包安装包

```powershell
# 打包免安装目录（快速验证）
npm run dist:dir

# 打包 Windows NSIS 安装包 + Portable 便携版
npm run dist:win

# 在 macOS 上打包 DMG
npm run dist:mac
```

输出产物位于 `desktop/dist/`（已在 `.gitignore` 忽略）。
