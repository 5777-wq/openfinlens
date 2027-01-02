#!/usr/bin/env node
/* run-all.mjs —— 一键跑全部测试组（纯 Node，无需依赖）
   用法：node _test/run-all.mjs            全部（含实网组）
         node _test/run-all.mjs --offline  只跑不依赖网络的组
   退出码：全部通过 0；任一组失败 1。
   组数与"离线/实网"划分以本文件的 groups 数组为准——下方会打印实际执行的组数，
   CI 注释里不要写死数字（写死必过期）。 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const offlineOnly = process.argv.includes('--offline');

const groups = [
  { file: 'bundle.test.mjs', net: false }, // 发布卫生：打包产物新鲜度/入口唯一/懒加载守卫/首屏体积红线
  { file: 'desktop.test.mjs', net: false }, // 桌面版契约：入口白名单/版本戳/独立登记/互链/合规词扫描
  { file: 'desktop-app.test.mjs', net: false }, // Electron 桌面版与本地代理/多源兜底专项（纯离线）
  { file: 'profile.test.mjs', net: false },     // 详情页公司/ETF/加密档案解析与渲染守卫（纯离线）
  { file: 'wave1.test.mjs', net: false },   // 融合 Wave 1：规范化/迁移/信号卡/hash/Vegas 接线/主题同步
  { file: 'ussig-workbench.test.mjs', net: false }, // Sprint2-S1 信号工作台：雷达带/温度条/Vegas 矩阵/摘要与 CSV
  { file: 'sprint2-detail.test.mjs', net: false },  // Sprint2-S2 详情三合一：产业链/百科匹配/加入对比/健康浮层/港股扩容
  { file: 'sprint3-keys.test.mjs', net: false },    // Sprint2-S3 键盘流：文章索引/?速查/T 键主题
  { file: 'minify.test.mjs', net: false }, // 压缩器自证：token 序列一致（69 个 JS）+ CSS 选择器/声明数一致 + V8 可编译
 // 发布卫生：打包产物新鲜度/入口唯一/懒加载守卫/首屏体积红线
  { file: 'navmap.test.mjs', net: false },  // UI v2 信息架构：12 旧 key → 5 一级的映射 / 深链往返 / 兜底
  { file: 'tokens.test.mjs', net: false },  // 设计令牌一致性/均线色距/发布卫生（读真实源文件）
  { file: 'logic.test.mjs', net: false },
  { file: 'utils.test.mjs', net: false },      // 格式化器边界：空串/纯空白/NaN/±Infinity 一律算缺失（不许显示 0.00）
  { file: 'compare.test.mjs', net: false },  // 基金对比纯计算：归一/年化/回撤/年度收益/相关性（手算核对）
  { file: 'compareview.test.mjs', net: false }, // 基金对比视图层：深链解析/渲染/重试通道（DOM 打桩，无浏览器）
  { file: 'macrocalc.test.mjs', net: false },  // 宏观策略纯计算：曲线装配/利差bp换算/倒挂判定/金油比/铜金比/金银比
  { file: 'alt-indices.test.mjs', net: false }, // 另类与领先风向标：PizzINT 探针/CNN与加密恐慌贪婪/FRED衰退信用/维基脉冲/巨无霸/MCP#24
  { file: 'macro-lab.test.mjs', net: false },  // 情绪归因 + 宏观压力推演：贡献之和=score−50/翻转阈值/线性叠加/合规措辞
  { file: 'portfoliomath.test.mjs', net: false }, // 持仓估值/多币种折算/快照合并（手算核对）
  { file: 'fundparse.test.mjs', net: false },  // 基金画像解析：pingzhongdata 值归一 + jjcc 重仓股表格
  { file: 'fundquiz.test.mjs', net: false },   // 投资风格测评：评分单调性 + 风险闸门（硬规则）+ 合规回归
  { file: 'qr.test.mjs', net: false },         // 二维码编码器：标准表核对 + RS 剩余式 + 编码→解码往返
  { file: 'zones.test.mjs', net: false },      // 二级分区判定：可用分区/导航条阈值/回落/自锁防护
  { file: 'marketscope.test.mjs', net: false }, // 市场维度归属：市场只由一级 tab 表达/切换器与标签互斥
  { file: 'gloss-tip.test.mjs', net: false }, // 悬停「这是什么」：科普站链接映射的诚实性（假入口防护）
  { file: 'gloss-gate.test.mjs', net: false }, // 科普入口总开关：关掉后 DOM 上一点痕迹都不剩
  { file: 'tabscope.test.mjs', net: false },   // 顶栏板块：顺序/显隐自定义 +「全部」固定首位 + 非法配置清理
  { file: 'panes.test.mjs', net: false },      // 副图指标计算：RSI/MACD 序列 + 口径与 technical.js 一致
  { file: 'paneview.test.mjs', net: false },   // 副图指标窗几何：坐标/断线/刻度/与主图横向对齐
  { file: 'charts.test.mjs', net: false },     // charts.js 纯函数：徽标拼接/槽位取色线宽（BOLL 顺延）/MA 口径
  { file: 'treemap.test.mjs', net: false },    // 热力图色带：区间边界归属/连续无缝/取色 + 分组布局（两级squarify 覆盖/重叠/组框）
  { file: 'us-indexes.test.mjs', net: false }, // 美股指数成分表：规模钉死/归一化匹配（BRK.B↔BRKB）/filter 行为/道指⊂标普
  { file: 'pmshare.test.mjs', net: false },    // 分享卡片：源码级合规回归（不外泄上游标识）+ 零网络请求
  { file: 'spark.test.mjs', net: false },   // 首屏图形层：振幅条位置/走势线坐标（纯函数，画歪了才算错）
  { file: 'insight.test.mjs', net: false },
  { file: 'evolve.test.mjs', net: false },  // 市场时段/情绪历史/请求去重（纯函数）
  { file: 'technical.test.mjs', net: false }, // 技术面指标手算核对（纯函数）
  { file: 'core-engine.test.mjs', net: false },   // core/engine：三仓指标引擎唯一真源（Wilder RSI/Vegas/MACD/KDJ/BOLL/周线/ET 时钟/归一对比）
  { file: 'core-sources.test.mjs', net: false },  // core/sources：三级降级链（注入传输层，全离线）+ 东财熔断 + 后复权锚定
  { file: 'core-registry.test.mjs', net: false }, // core/registry：产业链 10链49环节177股零缺口 + 候选池 + vendor 收敛 v4.2.3 防漂移
  { file: 'core-bridge.test.mjs', net: false },   // core/bridge：ESM→window 桥接契约（老视图零改动接入的保险丝）
  { file: 'meridian-engine.test.mjs', net: false },  // Meridian 引擎套件移植：黄金值/状态机/ET时钟/排名/周线/信号（证明 core/ 真源与旧仓逐点一致）
  { file: 'meridian-pipeline.test.mjs', net: false }, // Meridian 管线：us-signals Schema/CSV BOM/固定名原子写出/mock 离线试跑护栏/心跳
  { file: 'events.test.mjs', net: false },  // 事件数据模型/聚类/时间语义/Bus（纯函数）
  { file: 'auniverse.test.mjs', net: false }, // 全市场行分类：指数 vs 个股（漏判与误判都要钉死）
  { file: 'option.test.mjs', net: false },  // 期权数据源：合约月/行权价网格/secid 白名单/探针保留/OKX→Deribit 降级/熔断（离线组；不注册实网组——EM WAF 会 IP 级拉黑打红 CI，实网验证走手动 curl）
  { file: 'polymarket.test.mjs', net: false }, // 预测市场概率模型：标题闸门/互斥判定/档位聚合/清洗/历史网格（纯函数）
  { file: 'pmcharts.test.mjs', net: false },   // 市场预测图形层：环图扇区角度/走势坐标（纯函数，画歪了才算错）
  { file: 'pmview.test.mjs', net: false },     // 市场预测视图层：事件卡 HTML 结构/走势图跟选中的档位（纯渲染映射）
  { file: 'worldmap.test.mjs', net: false }, // 平面地图几何：跨180°unwrap/缩放聚类阈值（纯函数）
  { file: 'home-layout.test.mjs', net: false }, // 首页 12 栅格 DIY 小组件引擎 + 中美高频宏观解析 + 多实例地图 API
  { file: 'engine.test.mjs', net: false },  // 语义引擎：新闻标准化/去重/分类/聚类/AI闸门/影响边
  { file: 'actors.test.mjs', net: false },  // Actor/Activity 模型（席位聚合/合并/口径）
  { file: 'seeds.test.mjs', net: false },   // 采集产物体检（全球事件/伯克希尔13F 种子 JSON）
  { file: 'api.test.mjs', net: false },     // API 链路：统一信封/manifest/openapi/合规 + MCP 协议冒烟（离线）
  { file: 'mcp-records.test.mjs', net: false }, // MCP 23 工具新增项 + 本机用户记录同步桥 + Skill 契约（纯离线）
  { file: 'ai-copilot.test.mjs', net: false },  // 共享盘面快照 + 多厂商协议适配 + 上下文压缩 Harness + /_desktop/llm SSRF + get_live_view（纯离线）
  { file: 'android-update.test.mjs', net: false }, // 安卓 APK 自动版本同步 + 滚动 Release + 应用内更新提示（纯离线）
  { file: 'audit-29-fixes.test.mjs', net: false }, // 缺陷排查 29 项已复核问题防复发回归（纯离线）
  { file: 'beginner-agent.test.mjs', net: false }, // Agent 结合 + 独立 MCP 打包 + 4 研究剧本 + 小白友好 AI/Wiki 联动（纯离线）
  { file: 'overhaul-speed-ui.test.mjs', net: false }, // IdbCache + K线翻页/提速 + 代理 SWR + OpenBB/OpenCode 停靠 AI 侧栏（纯离线）
  { file: 'polish-academy-macro.test.mjs', net: false }, // 1.75px 矢量图标 + Telegram/Emil 动效 + 宏观压力实验室收起 + 白话金融双向联动（纯离线）
  { file: 'panorama-study.test.mjs', net: false }, // 全景默认首页 + 热力图置顶各市场 + 极简无框微交互 + 带题看真图 & 点亮图鉴（纯离线）
  { file: 'brand-polish.test.mjs', net: false }, // 品牌圆角方图标（Squircle/7帧ICO）+ 日光质感 + 动效按压/对称滑出 + Electron原生壳（纯离线）
  { file: 'financials.test.mjs', net: false }, // MCP get_financials：A 股代码归一 + F10 主要指标字段映射/排序/空值
  { file: 'chart-round.test.mjs', net: false }, // Round 1 详情页：关键读数/事件聚合与浮层/get_financials 文档同步
  { file: 'round2.test.mjs', net: false },       // Round 2：三表扩展/财报离线快照（Vegas 门槛已在 Round 3 删除）
  { file: 'round3.test.mjs', net: false },       // Round 3：删 Vegas Tunnel / 详情即时反馈 / 导航点哪里显示哪里
  { file: 'round4.test.mjs', net: false },       // Round 4：build-api 部分失败合并/stale + 详情页财报摘要 + MCP get_stock_brief
  { file: 'round5.test.mjs', net: false },       // Round 5：UI 排版对称性整修（详情头/财报格/对比控件/持仓/信号表/图表轴）
  { file: 'round6.test.mjs', net: false },       // Round 6：详情页财报三表页签（静态三表快照 + 懒加载 + 并行预取）
  { file: 'round7.test.mjs', net: false },       // Round 7：MCP get_money_flow（A 股资金流日线 + 静态快照回退）
  { file: 'round8.test.mjs', net: false },       // Round 8：详情页「资金流」页签（轻量视图 + 五页签 + 懒加载）
  { file: 'round85.test.mjs', net: false },      // Round 8.5：verifier 实测 6 项缺陷二次修复（档位定宽/对比图换肤/联动三态/区间选中/持仓提示/统计副文案）
  { file: 'round9.test.mjs', net: false },       // Round 9：MCP 第 15 工具 get_announcements（A 股公告检索 + 静态快照回退）
  { file: 'round10.test.mjs', net: false },      // Round 10：详情页「最新公告」区块（data/announcements.json 轻量视图 + 懒加载）+ 采集骨架抽取
  { file: 'round11.test.mjs', net: false },      // Round 11：MCP 第 16 工具 get_valuation（A 股估值快照 + 静态快照回退）
  { file: 'round12.test.mjs', net: false },      // Round 12：详情页「估值快照」区块（data/valuation.json 轻量视图 + 6 格读数复用 finKpi）
  { file: 'round14.test.mjs', net: false },      // Round 14：verifier 第 2 轮复测修复 5 项（尾行对齐/币对正则/联动初始禁用/布局菜单收起/移动触控目标）
  { file: 'round15.test.mjs', net: false },      // Round 15：MCP 第 17 工具 get_earnings_calendar（A 股财报预约披露日历 + 静态快照回退）
  { file: 'round16.test.mjs', net: false },      // Round 16：get_stock_brief 补全公告/财报披露安排分项（复用 get_announcements / get_earnings_calendar）
  { file: 'round17.test.mjs', net: false },      // Round 17：verifier 第 3 轮验收修复（币对候选提示 .sr-hint / 无图表含预存多图+K线失败时联动钮禁用）
  { file: 'round18.test.mjs', net: false },      // Round 18：主站 index.html 注册 Service Worker（与 desktop.html 对齐，D4）+ 版本 o/v22
  { file: 'round19.test.mjs', net: false },      // Round 19：D3 子集（移动端一级导航 + 持仓加仓条触控高度 36px）+ 版本 p/v23
  { file: 'round20.test.mjs', net: false },      // Round 20：离线壳加固（预缓存 css/js/lazy/vendor + 静态 cache-first/ignoreSearch + 写入 await）+ 版本 q/v24
  { file: 'round21.test.mjs', net: false },      // Round 21：D3 第二批移动触控（chip/事件页签/热力 pill/对比页控件 36px + ?/分享命中区）+ 版本 r/v25
  { file: 'round22.test.mjs', net: false },      // Round 22：verifier 第 8 轮修复 #cmpAdd 粗指针 40→36px（与对比条同高）+ 版本 s/v26
  { file: 'breadth.test.mjs', net: true },  // 结构断言为主，但取数需联网
  { file: 'detail.test.mjs', net: true },
  // 降级链拆两组：离线组（静态 JSON 源 + 缓存 + 诚实空态，零外网）进 CI；
  // 实网组打真实第三方接口，只在本地/手动跑。同一个文件用 --net 切换。
  { file: 'sources.test.mjs', net: false },  // 源适配器的边界契约：币安空数组/龙虎榜回退工作日/南向请求额度
  { file: 'degrade.test.mjs', net: false },
  { file: 'degrade.test.mjs', net: true, args: ['--net'] },
  { file: 'boards.test.mjs', net: true },   // 今日热门概念：榜单/成分股接口 + 链条匹配
  { file: 'live.test.mjs', net: true },
  { file: 'history.test.mjs', net: true },  // 基金对比长历史源：5000 根深度/CORS/复权口径/预设代码
];

let failed = 0;
let ran = 0, skipped = 0;
for (const g of groups) {
  if (offlineOnly && g.net) { console.log(`-- 跳过 ${g.file}（--offline 模式，需联网）`); skipped++; continue; }
  console.log(`\n===== ${g.file}${g.args && g.args.length ? ' ' + g.args.join(' ') : ''} =====`);
  ran++;
  const r = spawnSync(process.execPath, [path.join(dir, g.file), ...(g.args || [])], { stdio: 'inherit' });
  if (r.status !== 0) { failed++; console.log(`✗ ${g.file} 失败（exit ${r.status}）`); }
}

console.log('\n===== 汇总 =====');
console.log(`共 ${groups.length} 组（离线 ${groups.filter(g => !g.net).length} / 实网 ${groups.filter(g => g.net).length}），本次执行 ${ran} 组、跳过 ${skipped} 组`);
if (failed) { console.log(`✗ ${failed} 组未通过`); process.exit(1); }
console.log('✓ 全部测试组通过');
