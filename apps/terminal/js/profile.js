/* profile.js —— 详情页「公司简介 / ETF 档案 / 资产简介」（纯事实、免密钥、无第三方依赖）
 *
 * 覆盖市场与数据源：
 *   1. A 股公司（沪/深/北）：datacenter.eastmoney.com RPT_F10_ORG_BASICINFO（cors=*）
 *      ⚠ 东财字段拼写 quirks：ORG_PROFIE（缺 L）才是完整简介，ORG_PROFILE 是短摘要。
 *   2. A 股 ETF/场内基金：fundmobapi.eastmoney.com FundMNDetailInformation + FundMNInverstPosition（cors=*）
 *   3. 港股公司/ETF：datacenter.eastmoney.com RPT_HKF10_INFO_ORGPROFILE + 内置热门港股 ETF 百科
 *   4. 美股公司：datacenter.eastmoney.com RPT_USF10_INFO_ORGPROFILE（BRK.B→BRK_B），缺省回退 Nasdaq company-profile
 *   5. 美股 ETF：内置 55+ 主流美股 ETF 中文百科 + Nasdaq ETF summary 实时补充规模/费率/股息率/Beta
 *      （SPMO/SPLV 额外叠加仓库 data/actors/etf.json 的每日持仓快照）
 *   6. 加密资产：内置 28 个主流加密资产中文百科
 *
 * 合规红线：全部为公开披露或基础常识的客观陈述，不出现买入/卖出/推荐/目标价措辞；
 * 所有上游字符串拼入 HTML 前一律经 escapeHTML 转义，官网 URL 严格校验协议防 XSS。
 */
(function (global) {
  'use strict';

  const CACHE_PREFIX = 'gfd_profV1:';
  const CACHE_TTL_MS = 24 * 3600 * 1000;
  const CACHE_MAX = 40;
  const DESC_CLAMP_LEN = 160;
  const memCache = new Map();
  let actorEtfCache = null;
  let actorEtfPromise = null;

  const esc = (s) => {
    if (global.U && typeof global.U.escapeHTML === 'function') return global.U.escapeHTML(String(s == null ? '' : s));
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  };

  function cleanText(v) {
    if (v === null || v === undefined) return '';
    const s = String(v).replace(/\u3000/g, ' ').replace(/\r?\n+/g, ' ').replace(/ {2,}/g, ' ').trim();
    if (!s || s === '--' || s === '-' || s === 'null') return '';
    return s;
  }

  function cleanDate(v) {
    const s = cleanText(v);
    if (!s) return '';
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
    return m ? m[1] : s;
  }

  function fmtInt(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '';
    return Math.round(n).toLocaleString('en-US');
  }

  function fmtCnyYi(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1e12) return (n / 1e12).toFixed(2) + ' 万亿元';
    if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿元';
    if (n >= 1e4) return (n / 1e4).toFixed(0) + ' 万元';
    return n.toFixed(0) + ' 元';
  }

  function fmtUsdFromK(raw) {
    if (raw === null || raw === undefined) return '';
    const digits = String(raw).replace(/[,$\s]/g, '');
    const n = Number(digits);
    if (!Number.isFinite(n) || n <= 0) return '';
    const usd = n * 1000;
    if (usd >= 1e12) return (usd / 1e12).toFixed(2) + ' 万亿美元';
    if (usd >= 1e8) return (usd / 1e8).toFixed(1) + ' 亿美元';
    if (usd >= 1e6) return (usd / 1e6).toFixed(1) + ' 百万美元';
    return '$' + Math.round(usd).toLocaleString('en-US');
  }

  function sanitizeWebsite(raw) {
    const s = cleanText(raw);
    if (!s) return null;
    if (/^(javascript|data|vbscript):/i.test(s)) return null;
    if (/[<>"'\s]/.test(s)) return null;
    const withProto = /^https?:\/\//i.test(s) ? s : 'https://' + s;
    try {
      const u = new URL(withProto);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      if (!u.hostname || !u.hostname.includes('.')) return null;
      return { href: u.href, label: u.hostname + (u.pathname && u.pathname !== '/' ? u.pathname : '') };
    } catch {
      return null;
    }
  }

  const NOISE_TAG_RE = /(?:_$|融资融券|机构重仓|基金增仓|基金减仓|北上重仓|股东户数|昨日|超跌|连续亏损|风险提示|破增发|百元股|权重股|大盘股|中盘股|小盘股|趋势股|券商金股|回购计划|深股通|沪股通|MSCI|富时罗素|标准普尔|AH股|HS300|上证50|上证180|深成500|创业板综|深证100|茅指数|宁组合|央视50|保险新进)/;

  function filterConceptTags(raw) {
    const s = cleanText(raw);
    if (!s) return [];
    const out = [];
    const seen = new Set();
    const parts = s.split(',');
    for (let i = 0; i < parts.length && out.length < 8; i++) {
      const tag = parts[i].trim();
      if (!tag || tag.length > 12 || NOISE_TAG_RE.test(tag) || seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
    }
    return out;
  }

  /* ---- 内置中文百科：美股主流 ETF（~55 只）、港股核心 ETF（14 只）、主流加密资产（28 个） ---- */
  const US_ETFS = {
    SPY: { fullName: 'SPDR S&P 500 ETF Trust', issuer: 'State Street Global Advisors', category: '美股宽基 ETF', trackIndex: '标普 500 指数', expenseRatio: '0.09%', summary: '全球最早且流动性最高的 ETF 之一，采用完全复制方式跟踪美国大盘标普 500 指数，覆盖美股约 500 家大型上市公司。' },
    VOO: { fullName: 'Vanguard S&P 500 ETF', issuer: 'Vanguard', category: '美股宽基 ETF', trackIndex: '标普 500 指数', expenseRatio: '0.03%', summary: '先锋领航发行的标普 500 指数 ETF，以极低管理费率著称，按市值加权覆盖美国主要行业龙头公司。' },
    IVV: { fullName: 'iShares Core S&P 500 ETF', issuer: 'BlackRock iShares', category: '美股宽基 ETF', trackIndex: '标普 500 指数', expenseRatio: '0.03%', summary: '贝莱德安硕核心系列产品，跟踪标普 500 指数，属于低费率大盘核心宽基 ETF。' },
    SPLG: { fullName: 'SPDR Portfolio S&P 500 ETF', issuer: 'State Street Global Advisors', category: '美股宽基 ETF', trackIndex: '标普 500 指数', expenseRatio: '0.02%', summary: '道富投资组合系列中的低费率标普 500 跟踪基金，与 SPY 同源指数但费率更低、单股面值更小。' },
    QQQ: { fullName: 'Invesco QQQ Trust, Series 1', issuer: 'Invesco', category: '美股成长/科技 ETF', trackIndex: '纳斯达克 100 指数', expenseRatio: '0.20%', summary: '跟踪纳斯达克市场市值最大的 100 家非金融上市公司，科技、通信与消费巨头占比较高。' },
    QQQM: { fullName: 'Invesco NASDAQ 100 ETF', issuer: 'Invesco', category: '美股成长/科技 ETF', trackIndex: '纳斯达克 100 指数', expenseRatio: '0.15%', summary: '景顺推出的低费率版纳斯达克 100 指数 ETF，持仓结构与 QQQ 基本一致。' },
    DIA: { fullName: 'SPDR Dow Jones Industrial Average ETF Trust', issuer: 'State Street Global Advisors', category: '美股宽基 ETF', trackIndex: '道琼斯工业平均指数', expenseRatio: '0.16%', summary: '按股价加权跟踪美国 30 家大型蓝筹公司组成的道琼斯工业平均指数，历史悠久。' },
    IWM: { fullName: 'iShares Russell 2000 ETF', issuer: 'BlackRock iShares', category: '美股小盘 ETF', trackIndex: '罗素 2000 指数', expenseRatio: '0.19%', summary: '覆盖约 2000 家美国本土中小型上市公司，对美国内需景气与利率变化较为敏感。' },
    VTI: { fullName: 'Vanguard Total Stock Market ETF', issuer: 'Vanguard', category: '美股全市场 ETF', trackIndex: 'CRSP 美国全市场指数', expenseRatio: '0.03%', summary: '一次覆盖美国大、中、小及微型市值的全部可投资股票，反映美股整体表现。' },
    VT: { fullName: 'Vanguard Total World Stock ETF', issuer: 'Vanguard', category: '全球股票 ETF', trackIndex: '富时全球全市场指数', expenseRatio: '0.07%', summary: '按市值加权覆盖全球发达市场与新兴市场约万只股票，囊括全球主要股票资产。' },
    VXUS: { fullName: 'Vanguard Total International Stock ETF', issuer: 'Vanguard', category: '非美股票 ETF', trackIndex: '富时全球（除美国）指数', expenseRatio: '0.07%', summary: '剔除美国市场后覆盖全球发达及新兴经济体股票，常用于国际分散暴露观察。' },
    EFA: { fullName: 'iShares MSCI EAFE ETF', issuer: 'BlackRock iShares', category: '发达市场 ETF', trackIndex: 'MSCI EAFE 指数', expenseRatio: '0.32%', summary: '覆盖欧洲、澳大拉西亚和远东地区（不含美加）的大中盘发达市场股票。' },
    EEM: { fullName: 'iShares MSCI Emerging Markets ETF', issuer: 'BlackRock iShares', category: '新兴市场 ETF', trackIndex: 'MSCI 新兴市场指数', expenseRatio: '0.70%', summary: '跟踪全球主要新兴市场大中盘股票，权重集中于中国、印度、台湾地区及韩国等市场。' },
    SPMO: { fullName: 'Invesco S&P 500 Momentum ETF', issuer: 'Invesco', category: '因子 ETF（动量）', trackIndex: 'S&P 500 Momentum 指数', expenseRatio: '0.13%', summary: '按规则从标普 500 中筛选过去 12 个月（剔除近 1 个月）风险调整后动量排名靠前的约 100 只成分股，半年定期调仓。' },
    SPLV: { fullName: 'Invesco S&P 500 Low Volatility ETF', issuer: 'Invesco', category: '因子 ETF（低波）', trackIndex: 'S&P 500 Low Volatility 指数', expenseRatio: '0.25%', summary: '从标普 500 中选取过去 12 个月已实现波动率最低的 100 只股票并按波动率倒数加权，季度定期调仓。' },
    MTUM: { fullName: 'iShares MSCI USA Momentum Factor ETF', issuer: 'BlackRock iShares', category: '因子 ETF（动量）', trackIndex: 'MSCI 美国动量因子指数', expenseRatio: '0.15%', summary: '基于 6 个月与 12 个月风险调整动量得分筛选美国大中盘股票。' },
    USMV: { fullName: 'iShares MSCI USA Min Vol Factor ETF', issuer: 'BlackRock iShares', category: '因子 ETF（低波）', trackIndex: 'MSCI 美国最小波动率指数', expenseRatio: '0.15%', summary: '在控制行业偏离的约束下优化组合整体波动率，体现美股防御风格表现。' },
    QUAL: { fullName: 'iShares MSCI USA Quality Factor ETF', issuer: 'BlackRock iShares', category: '因子 ETF（质量）', trackIndex: 'MSCI 美国质量因子指数', expenseRatio: '0.15%', summary: '按 ROE、盈利稳定性与低杠杆率三个维度筛选美国大中盘公司。' },
    VLUE: { fullName: 'iShares MSCI USA Value Factor ETF', issuer: 'BlackRock iShares', category: '因子 ETF（价值）', trackIndex: 'MSCI 美国价值因子指数', expenseRatio: '0.15%', summary: '按市净率、预期市盈率与企业价值现金流比筛选估值相对偏低的成分股。' },
    SCHD: { fullName: 'Schwab U.S. Dividend Equity ETF', issuer: 'Charles Schwab', category: '红利 ETF', trackIndex: '道琼斯美国红利 100 指数', expenseRatio: '0.06%', summary: '筛选连续 10 年以上分红且基本面财务指标稳健的 100 家美国高股息公司。' },
    VIG: { fullName: 'Vanguard Dividend Appreciation ETF', issuer: 'Vanguard', category: '红利增长 ETF', trackIndex: '标普美国红利增长指数', expenseRatio: '0.06%', summary: '聚焦连续 10 年以上提高年度股息的美股公司，并剔除收益率极端偏高的一档。' },
    VYM: { fullName: 'Vanguard High Dividend Yield ETF', issuer: 'Vanguard', category: '红利 ETF', trackIndex: '富时高股息率指数', expenseRatio: '0.06%', summary: '跟踪预计未来 12 个月股息率高于美股平均水平的大型公司集合。' },
    DGRO: { fullName: 'iShares Core Dividend Growth ETF', issuer: 'BlackRock iShares', category: '红利增长 ETF', trackIndex: 'Morningstar 美国股息增长指数', expenseRatio: '0.08%', summary: '跟踪连续 5 年以上增加派息且派息率相对克制的美国股票。' },
    JEPI: { fullName: 'JPMorgan Equity Premium Income ETF', issuer: 'J.P. Morgan', category: '备兑收益 ETF', trackIndex: '主动管理（低波美股+备兑期权）', expenseRatio: '0.35%', summary: '持有偏防御型美股底仓并通过挂钩标普 500 的 ELN 认购期权备兑策略以获取期权权利金现金流。' },
    JEPQ: { fullName: 'JPMorgan Nasdaq Equity Premium Income ETF', issuer: 'J.P. Morgan', category: '备兑收益 ETF', trackIndex: '主动管理（纳指100+备兑期权）', expenseRatio: '0.35%', summary: '以纳斯达克 100 大盘科技股为底仓，叠加认购期权策略生成月度收益分配。' },
    SOXX: { fullName: 'iShares Semiconductor ETF', issuer: 'BlackRock iShares', category: '行业 ETF（半导体）', trackIndex: 'NYSE 半导体指数', expenseRatio: '0.35%', summary: '跟踪美股上市的 30 家芯片设计、制造及设备核心半导体企业。' },
    SMH: { fullName: 'VanEck Semiconductor ETF', issuer: 'VanEck', category: '行业 ETF（半导体）', trackIndex: 'MVIS US Listed Semiconductor 25', expenseRatio: '0.35%', summary: '集中跟踪 25 家在美上市的全球半导体龙头，前几大龙头权重上限较高。' },
    XLK: { fullName: 'Technology Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（科技）', trackIndex: '标普科技精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的信息技术板块公司（半导体、软件、硬件等）。' },
    XLF: { fullName: 'Financial Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（金融）', trackIndex: '标普金融精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的银行、保险、券商与金融服务公司。' },
    XLE: { fullName: 'Energy Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（能源）', trackIndex: '标普能源精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的大型石油、天然气与油服企业，对原油价格较为敏感。' },
    XLV: { fullName: 'Health Care Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（医疗）', trackIndex: '标普医疗保健精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的制药、生物科技、医疗器械与医疗保险公司。' },
    XLY: { fullName: 'Consumer Discretionary Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（可选消费）', trackIndex: '标普可选消费精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的电商、汽车、餐饮、零售与休闲旅游公司。' },
    XLP: { fullName: 'Consumer Staples Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（必选消费）', trackIndex: '标普必选消费精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的食品饮料、日用品与大型平价零售企业。' },
    XLI: { fullName: 'Industrial Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（工业）', trackIndex: '标普工业精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的航空航天、机械制造、物流运输与电气设备公司。' },
    XLU: { fullName: 'Utilities Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（公用事业）', trackIndex: '标普公用事业精选行业指数', expenseRatio: '0.09%', summary: '覆盖电力、燃气与水务等高分红公用事业企业，对无风险利率敏感。' },
    XLB: { fullName: 'Materials Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（原材料）', trackIndex: '标普原材料精选行业指数', expenseRatio: '0.09%', summary: '覆盖化工、工业金属、矿业与包装材料等上游企业。' },
    XLRE: { fullName: 'Real Estate Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（房地产）', trackIndex: '标普房地产精选行业指数', expenseRatio: '0.09%', summary: '覆盖标普 500 中的商业地产、数据中心与物流等 REITs 资产。' },
    XLC: { fullName: 'Communication Services Select Sector SPDR Fund', issuer: 'State Street Global Advisors', category: '行业 ETF（通信）', trackIndex: '标普通信服务精选行业指数', expenseRatio: '0.09%', summary: '覆盖互联网平台、流媒体、游戏及传统电信运营商。' },
    ARKK: { fullName: 'ARK Innovation ETF', issuer: 'ARK Invest', category: '主动主题 ETF', trackIndex: '主动管理（颠覆式创新）', expenseRatio: '0.75%', summary: '由 ARK Invest 主动管理，集中配置基因编辑、人工智能、机器人与金融科技等高波动成长主题。' },
    VNQ: { fullName: 'Vanguard Real Estate ETF', issuer: 'Vanguard', category: '房地产信托 ETF', trackIndex: 'MSCI 美国可投资房地产指数', expenseRatio: '0.12%', summary: '广泛覆盖美国上市房地产投资信托（REITs），与商业地产估值和利率高度相关。' },
    IGV: { fullName: 'iShares Expanded Tech-Software Sector ETF', issuer: 'BlackRock iShares', category: '行业 ETF（软件）', trackIndex: 'S&P 北美扩展软件指数', expenseRatio: '0.41%', summary: '聚焦北美上市的云计算、企业级 SaaS、网络安全与应用软件公司。' },
    CIBR: { fullName: 'First Trust NASDAQ Cybersecurity ETF', issuer: 'First Trust', category: '主题 ETF（网络安全）', trackIndex: '纳斯达克 CTA 网络安全指数', expenseRatio: '0.59%', summary: '跟踪从事网络、云安全及身份认证防御的上市公司。' },
    BOTZ: { fullName: 'Global X Robotics & Artificial Intelligence ETF', issuer: 'Global X', category: '主题 ETF（机器人/AI）', trackIndex: 'Indxx 全球机器人与 AI 指数', expenseRatio: '0.68%', summary: '覆盖全球工业机器人、自动化设备及人工智能应用公司。' },
    GLD: { fullName: 'SPDR Gold Shares', issuer: 'State Street Global Advisors', category: '商品 ETF（黄金）', trackIndex: 'LBMA 黄金现货价格', expenseRatio: '0.40%', summary: '实物黄金支持型信托基金，金条托管于金库中，旨在反映黄金现货扣除费用后的价格走势。' },
    IAU: { fullName: 'iShares Gold Trust', issuer: 'BlackRock iShares', category: '商品 ETF（黄金）', trackIndex: 'LBMA 黄金现货价格', expenseRatio: '0.25%', summary: '由贝莱德发行的实物黄金信托基金，费率较 GLD 更低。' },
    SLV: { fullName: 'iShares Silver Trust', issuer: 'BlackRock iShares', category: '商品 ETF（白银）', trackIndex: 'LBMA 白银现货价格', expenseRatio: '0.50%', summary: '实物白银支持型信托，同时反映避险金融属性与光伏/工业需求波动。' },
    USO: { fullName: 'United States Oil Fund, LP', issuer: 'USCF', category: '商品 ETF（原油）', trackIndex: 'WTI 原油期货合约', expenseRatio: '0.60%', summary: '通过持有原油期货合约跟踪西德州轻质原油（WTI）近月价格，存在展期成本与升贴水影响。' },
    TLT: { fullName: 'iShares 20+ Year Treasury Bond ETF', issuer: 'BlackRock iShares', category: '长债 ETF', trackIndex: 'ICE 20 年期以上美国国债指数', expenseRatio: '0.15%', summary: '持有剩余期限 20 年以上的美国国债，久期长、对长端利率变化弹性极高。' },
    IEF: { fullName: 'iShares 7-10 Year Treasury Bond ETF', issuer: 'BlackRock iShares', category: '中债 ETF', trackIndex: 'ICE 7-10 年期美国国债指数', expenseRatio: '0.15%', summary: '跟踪美国中期国债价格表现，波动幅度居中。' },
    SHY: { fullName: 'iShares 1-3 Year Treasury Bond ETF', issuer: 'BlackRock iShares', category: '短债 ETF', trackIndex: 'ICE 1-3 年期美国国债指数', expenseRatio: '0.15%', summary: '持有短期美国国债，利率敏感度低、接近短端政策利率走势。' },
    SGOV: { fullName: 'iShares 0-3 Month Treasury Bond ETF', issuer: 'BlackRock iShares', category: '超短国债 ETF', trackIndex: 'ICE 0-3 个月美国国债指数', expenseRatio: '0.09%', summary: '持有 3 个月内到期的美国国库券，常用作美元现金管理参考工具。' },
    AGG: { fullName: 'iShares Core U.S. Aggregate Bond ETF', issuer: 'BlackRock iShares', category: '综合债券 ETF', trackIndex: 'Bloomberg 美国综合债券指数', expenseRatio: '0.03%', summary: '囊括美国国债、机构债、MBS 与投资级公司债，是美债市场核心基准。' },
    BND: { fullName: 'Vanguard Total Bond Market ETF', issuer: 'Vanguard', category: '综合债券 ETF', trackIndex: 'Bloomberg 美国综合浮动调节指数', expenseRatio: '0.03%', summary: '先锋领航发行的美国投资级全债券市场 ETF。' },
    LQD: { fullName: 'iShares iBoxx $ Investment Grade Corporate Bond ETF', issuer: 'BlackRock iShares', category: '投资级信用债 ETF', trackIndex: 'iBoxx 美元投资级公司债指数', expenseRatio: '0.14%', summary: '跟踪美元计价的投资级企业债，同时受美债利率与信用利差影响。' },
    HYG: { fullName: 'iShares iBoxx $ High Yield Corporate Bond ETF', issuer: 'BlackRock iShares', category: '高收益信用债 ETF', trackIndex: 'iBoxx 美元高收益公司债指数', expenseRatio: '0.49%', summary: '覆盖信用评级低于投资级的美元企业债，信用风险与经济周期敏感度较高。' },
    TIP: { fullName: 'iShares TIPS Bond ETF', issuer: 'BlackRock iShares', category: '通胀保值债 ETF', trackIndex: 'ICE 美国通胀保值国债指数', expenseRatio: '0.19%', summary: '持有本金随美国 CPI 调整的国债（TIPS），反映实际利率与通胀预期变化。' },
    KWEB: { fullName: 'KraneShares CSI China Internet ETF', issuer: 'KraneShares', category: '中概互联网 ETF', trackIndex: '中证海外中国互联网指数', expenseRatio: '0.70%', summary: '跟踪在美股及港股上市的主要中国互联网、电商与社交平台公司。' },
    FXI: { fullName: 'iShares China Large-Cap ETF', issuer: 'BlackRock iShares', category: '中国大盘 ETF', trackIndex: '富时中国 50 指数', expenseRatio: '0.74%', summary: '覆盖在香港交易所上市的 50 家大型中国企业（银行、互联网、能源等）。' },
    MCHI: { fullName: 'iShares MSCI China ETF', issuer: 'BlackRock iShares', category: '中国股票 ETF', trackIndex: 'MSCI 中国指数', expenseRatio: '0.59%', summary: '同时囊括港股、美股中概股及部分 A 股大中盘标的，覆盖面较 FXI 更宽。' },
    ASHR: { fullName: 'Xtrackers Harvest CSI 300 China A-Shares ETF', issuer: 'DWS Xtrackers', category: 'A 股沪深 300 ETF', trackIndex: '沪深 300 指数', expenseRatio: '0.65%', summary: '在美股市场交易、直接跟踪中国内地沪深 300 指数表现的 ETF。' },
    EWJ: { fullName: 'iShares MSCI Japan ETF', issuer: 'BlackRock iShares', category: '日本股票 ETF', trackIndex: 'MSCI 日本指数', expenseRatio: '0.50%', summary: '覆盖日本大中盘上市公司，同时承受日元兑美元汇率波动。' },
    INDA: { fullName: 'iShares MSCI India ETF', issuer: 'BlackRock iShares', category: '印度股票 ETF', trackIndex: 'MSCI 印度指数', expenseRatio: '0.62%', summary: '跟踪印度大中盘核心股票，金融、科技与消费权重较高。' },
    IBIT: { fullName: 'iShares Bitcoin Trust ETF', issuer: 'BlackRock iShares', category: '比特币现货 ETF', trackIndex: 'CME CF 比特币参考汇率', expenseRatio: '0.25%', summary: '由贝莱德发起的美国现货比特币交易所交易产品，跟踪比特币扣除费用后的现货价格。' },
    FBTC: { fullName: 'Fidelity Wise Origin Bitcoin Fund', issuer: 'Fidelity', category: '比特币现货 ETF', trackIndex: 'Fidelity 比特币参考汇率', expenseRatio: '0.25%', summary: '由富达自托管并跟踪比特币现货价格的美国上市产品。' },
    ETHA: { fullName: 'iShares Ethereum Trust ETF', issuer: 'BlackRock iShares', category: '以太坊现货 ETF', trackIndex: 'CME CF 以太坊参考汇率', expenseRatio: '0.25%', summary: '由贝莱德发行的美国现货以太坊交易所交易产品。' },
    TQQQ: { fullName: 'ProShares UltraPro QQQ', issuer: 'ProShares', category: '杠杆 ETF（3×）', trackIndex: '纳斯达克 100 日收益 3 倍', expenseRatio: '0.84%', summary: '追求实现纳斯达克 100 指数单日涨跌幅 3 倍的杠杆产品，每日重置杠杆，长期持有存在波动损耗。' },
    SQQQ: { fullName: 'ProShares UltraPro Short QQQ', issuer: 'ProShares', category: '反向杠杆 ETF（-3×）', trackIndex: '纳斯达克 100 日收益 -3 倍', expenseRatio: '0.95%', summary: '追求实现纳斯达克 100 指数单日涨跌幅 -3 倍的反向产品，每日重置，长期持有存在显著损耗。' },
    SOXL: { fullName: 'Direxion Daily Semiconductor Bull 3X Shares', issuer: 'Direxion', category: '杠杆 ETF（3×）', trackIndex: 'NYSE 半导体指数日收益 3 倍', expenseRatio: '0.76%', summary: '追求实现美股半导体指数单日涨跌幅 3 倍的杠杆产品，波动率极高。' },
    SOXS: { fullName: 'Direxion Daily Semiconductor Bear 3X Shares', issuer: 'Direxion', category: '反向杠杆 ETF（-3×）', trackIndex: 'NYSE 半导体指数日收益 -3 倍', expenseRatio: '1.01%', summary: '追求实现美股半导体指数单日涨跌幅 -3 倍的反向产品。' },
    UVXY: { fullName: 'ProShares Ultra VIX Short-Term Futures ETF', issuer: 'ProShares', category: '波动率杠杆 ETP', trackIndex: '标普 500 VIX 短期期货指数 1.5 倍', expenseRatio: '0.95%', summary: '跟踪 VIX 短期期货指数单日 1.5 倍收益，期货升水展期会持续造成长期损耗。' },
  };

  const HK_ETFS = {
    '02800': { fullName: '盈富基金（Tracker Fund of Hong Kong）', issuer: '恒生投资管理', category: '港股宽基 ETF', trackIndex: '恒生指数', expenseRatio: '约 0.08%', summary: '香港历史最悠久、规模最大的 ETF，紧贴恒生指数表现，覆盖港股核心蓝筹与大型科技金融股。' },
    '02828': { fullName: '恒生中国企业指数上市基金', issuer: '恒生投资管理', category: '港股宽基 ETF', trackIndex: '恒生中国企业指数', expenseRatio: '约 0.66%', summary: '跟踪在港上市的代表性内地企业（国企指数），涵盖大型互联网、银行及能源央企。' },
    '03033': { fullName: '南方东英恒生科技指数 ETF', issuer: '南方东英', category: '港股科技 ETF', trackIndex: '恒生科技指数', expenseRatio: '约 0.99%', summary: '跟踪港股 30 家最大科技主题上市公司，是港股流动性最高的恒生科技 ETF 之一。' },
    '03067': { fullName: '安硕恒生科技 ETF', issuer: 'BlackRock iShares', category: '港股科技 ETF', trackIndex: '恒生科技指数', expenseRatio: '0.25%', summary: '由贝莱德安硕发行、跟踪恒生科技指数的港股上市 ETF。' },
    '03032': { fullName: '恒生科技指数 ETF', issuer: '恒生投资管理', category: '港股科技 ETF', trackIndex: '恒生科技指数', expenseRatio: '约 0.55%', summary: '恒生投资管理旗下直接跟踪恒生科技指数的交易所交易基金。' },
    '02822': { fullName: '南方富时中国 A50 ETF', issuer: '南方东英', category: 'A 股主题 ETF（港股）', trackIndex: '富时中国 A50 指数', expenseRatio: '约 0.99%', summary: '在港交所上市，通过 RQFII/沪深股通跟踪沪深两市市值最大的 50 只 A 股龙头。' },
    '02823': { fullName: '安硕富时 A50 中国指数 ETF', issuer: 'BlackRock iShares', category: 'A 股主题 ETF（港股）', trackIndex: '富时中国 A50 指数', expenseRatio: '约 0.35%', summary: '由贝莱德安硕在港发行的 A50 指数跟踪基金。' },
    '03188': { fullName: '华夏沪深 300 指数 ETF', issuer: '华夏基金（香港）', category: 'A 股宽基 ETF（港股）', trackIndex: '沪深 300 指数', expenseRatio: '约 0.70%', summary: '在港交所交易的沪深 300 指数实物 ETF，覆盖 A 股核心大盘资产。' },
    '02801': { fullName: '安硕核心 MSCI 中国 ETF', issuer: 'BlackRock iShares', category: '中国股票 ETF（港股）', trackIndex: 'MSCI 中国指数', expenseRatio: '0.20%', summary: '跟踪 MSCI 中国指数，兼顾港股、美股中概及 A 股大中盘标的。' },
    '02840': { fullName: 'SPDR 金 ETF', issuer: 'State Street', category: '商品 ETF（黄金）', trackIndex: 'LBMA 黄金现货价格', expenseRatio: '0.40%', summary: '在港交所挂牌的实物黄金 ETF，与美股 GLD 属同一系列产品。' },
    '03110': { fullName: 'Global X 恒生高股息率 ETF', issuer: 'Mirae Asset Global X', category: '港股红利 ETF', trackIndex: '恒生高股息率指数', expenseRatio: '约 0.68%', summary: '跟踪港股市场过去三年连续分红、波动率受约束的高股息成分股。' },
    '03042': { fullName: '华夏比特币 ETF', issuer: '华夏基金（香港）', category: '虚拟资产现货 ETF', trackIndex: 'CME CF 比特币参考汇率（亚太）', expenseRatio: '约 0.99%', summary: '香港证监会批准的现货比特币 ETF，支持现金与实物申赎机制。' },
    '03439': { fullName: '华夏以太币 ETF', issuer: '华夏基金（香港）', category: '虚拟资产现货 ETF', trackIndex: 'CME CF 以太坊参考汇率（亚太）', expenseRatio: '约 0.99%', summary: '香港上市的现货以太坊交易所交易基金。' },
    '03046': { fullName: '博时 HashKey 比特币 ETF', issuer: '博时国际', category: '虚拟资产现货 ETF', trackIndex: 'CME CF 比特币参考汇率（亚太）', expenseRatio: '约 0.60%', summary: '由博时国际与 HashKey 合作推出的香港现货比特币 ETF。' },
  };

  const CRYPTO_PROFILES = {
    BTC: { fullName: 'Bitcoin（比特币）', category: '公链 / 价值存储', summary: '2009 年上线的去中心化点对点电子现金网络，总量上限 2100 万枚，采用工作量证明（PoW）共识，是加密市场市值最大的核心资产。' },
    ETH: { fullName: 'Ethereum（以太坊）', category: '智能合约公链', summary: '全球最大的智能合约与去中心化应用（DApp）平台，承载 DeFi、稳定币及 Layer2 生态，现采用权益证明（PoS）共识机制。' },
    BNB: { fullName: 'BNB（BNB Chain）', category: '公链 / 平台代币', summary: '币安生态与 BNB Smart Chain 的原生代币，用于链上 Gas 支付、质押治理及交易所手续费抵扣，存在季度销毁机制。' },
    SOL: { fullName: 'Solana', category: '高性能公链', summary: '以历史证明（PoH）结合权益证明实现高吞吐与低手续费的单体公链，生态涵盖 DEX、NFT、支付及消费级应用。' },
    XRP: { fullName: 'XRP（Ripple）', category: '跨境支付网络', summary: 'XRP Ledger 的原生资产，面向金融机构与跨境汇款结算场景，以低成本、秒级确认速度为特征。' },
    DOGE: { fullName: 'Dogecoin（狗狗币）', category: 'Meme 社区代币', summary: '2013 年诞生的开源社区代币，无总量上限（每年固定增发 50 亿枚），价格受社区共识与社交话题驱动明显。' },
    ADA: { fullName: 'Cardano（艾达币）', category: '智能合约公链', summary: '采用同行评审学术研究路线的 PoS 公链（Ouroboros 协议），强调形式化验证与分阶段升级。' },
    TRX: { fullName: 'TRON（波场）', category: '公链 / 稳定币清算', summary: '主打高吞吐与低转账成本的智能合约公链，是目前全球 USDT 链上转账活跃度最高的网络之一。' },
    TON: { fullName: 'Toncoin（The Open Network）', category: '公链 / 社交生态', summary: '与 Telegram 生态深度集成的高性能多链网络，聚焦小程序、钱包与大规模社交用户入口。' },
    AVAX: { fullName: 'Avalanche（雪崩）', category: '智能合约 / 子网公链', summary: '支持自定义子网（Subnet）架构的公链平台，兼顾 EVM 兼容性与机构级定制链部署需求。' },
    LINK: { fullName: 'Chainlink', category: '去中心化预言机', summary: '区块链与链下世界数据连接的核心基础设施，为 DeFi 协议和跨链通信（CCIP）提供价格喂价与可验证随机数。' },
    DOT: { fullName: 'Polkadot（波卡）', category: '跨链互操作公链', summary: '由中继链与多条平行链构成的异构多链网络，旨在实现不同区块链之间的共享安全与原生通信。' },
    SUI: { fullName: 'Sui', category: 'Move 系公链', summary: '由前 Meta Diem 团队成员打造的基于对象的 Move 语言公链，支持并行交易执行与低延迟确认。' },
    UNI: { fullName: 'Uniswap', category: 'DeFi / 去中心化交易所', summary: '以太坊及多链生态中交易量最大的自动做市商（AMM）去中心化交易所治理代币。' },
    AAVE: { fullName: 'Aave', category: 'DeFi / 借贷协议', summary: '去中心化流动性借贷协议，支持多链超额抵押借贷与闪电贷功能。' },
    LTC: { fullName: 'Litecoin（莱特币）', category: '支付型公链', summary: '早期基于比特币代码衍生的 PoW 网络，出块速度更快（约 2.5 分钟），总量上限 8400 万枚。' },
    BCH: { fullName: 'Bitcoin Cash（比特币现金）', category: '支付型公链', summary: '2017 年自比特币分叉而来，通过扩大区块容量降低链上转账手续费，总量上限同样为 2100 万枚。' },
    NEAR: { fullName: 'NEAR Protocol', category: '分片公链', summary: '采用分片技术（Nightshade）和账户抽象的可扩展公链，强调开发者体验与 AI/链抽象基础设施方向。' },
    APT: { fullName: 'Aptos', category: 'Move 系公链', summary: '基于 Move 语言与 Block-STM 并行执行引擎的高吞吐 Layer1 公链。' },
    OP: { fullName: 'Optimism', category: 'Ethereum Layer2', summary: '采用 Optimistic Rollup 技术的以太坊二层扩容网络，并通过 OP Stack 支持多条生态链共享基础设施。' },
    ARB: { fullName: 'Arbitrum', category: 'Ethereum Layer2', summary: '锁仓规模领先的以太坊 Optimistic Rollup 二层网络，承载大量永续合约与 DeFi 应用。' },
    ATOM: { fullName: 'Cosmos Hub', category: '跨链生态', summary: '依托 IBC 跨链通信协议构建的区块链互联网枢纽，多条独立应用链基于 Cosmos SDK 开发。' },
    FIL: { fullName: 'Filecoin', category: '去中心化存储', summary: '建立在 IPFS 协议之上的激励层去中心化存储网络，用于验证并结算链上数据存储与检索服务。' },
    PEPE: { fullName: 'Pepe', category: 'Meme 社区代币', summary: '基于以太坊发行的社区 Meme 代币，无实用协议收入支撑，价格主要反映市场风险偏好与流动性周期。' },
    SHIB: { fullName: 'Shiba Inu（柴犬币）', category: 'Meme 社区代币', summary: '诞生于以太坊生态的高流动性社区代币，后续延伸出 Shibarium 二层网络等周边组件。' },
    WLD: { fullName: 'Worldcoin（World）', category: '数字身份 / AI', summary: '主打去中心化真人身份证明（World ID）的加密项目，需关注其代币解锁节奏与全球隐私监管动态。' },
    RENDER: { fullName: 'Render Network', category: 'DePIN / 算力网络', summary: '将闲置 GPU 算力匹配给 3D 渲染与 AI 计算任务的分布式网络。' },
    INJ: { fullName: 'Injective', category: 'DeFi 专用公链', summary: '面向去中心化订单簿衍生品、现货与链上金融应用优化的 Cosmos 生态 Layer1 公链。' },
  };

  /* ---- 标的分类纯函数 ---- */
  function cryptoBaseOf(t) {
    return String((t && (t.code || t.symbol || t.name)) || '').toUpperCase()
      .replace(/(USDT|USDC|FDUSD|TUSD|BUSD|USD)$/, '')
      .replace(/^1000000/, '')
      .replace(/^1000/, '');
  }

  function classifyTarget(t) {
    if (!t) return { kind: 'other', code: '', ticker: '', secucode: '' };
    const sym = String(t.symbol || '').trim();
    const secid = String(t.secid || (sym.startsWith('EM:') ? sym.slice(3) : '')).trim();
    const rawMkt = String(t.market || '').toLowerCase();
    const name = String(t.name || '');

    if (/^(index|fx|commodity|bond|macro)$/.test(rawMkt) || /^(index|fx|commodity|bond|macro)$/.test(String(t.group || '').toLowerCase())) {
      return { kind: 'other', code: String(t.code || ''), ticker: '', secucode: '' };
    }
    if (/^(sh000001|sh000300|sh000688|sh000905|sz399\d{3}|hkHSI|hkHSTECH|usDJI|usIXIC|usINX|usNDX|usSPX)$/i.test(sym)) {
      return { kind: 'other', code: String(t.code || ''), ticker: '', secucode: '' };
    }
    if (rawMkt === 'crypto') {
      return { kind: 'crypto', code: cryptoBaseOf(t), ticker: cryptoBaseOf(t), secucode: '' };
    }

    const secM = secid.includes('.') ? secid.split('.')[0] : '';
    const secCode = secid.includes('.') ? secid.split('.').slice(1).join('.') : '';
    const mkt = rawMkt
      || ((secM === '0' || secM === '1') ? 'cn' : secM === '116' ? 'hk' : (secM === '105' || secM === '106' || secM === '107') ? 'us' : '')
      || (/^(sh|sz|bj)/i.test(sym) ? 'cn' : /^hk/i.test(sym) ? 'hk' : /^us/i.test(sym) ? 'us' : '');

    if (mkt === 'cn') {
      const code = String(t.code || secCode || sym.replace(/^(sh|sz|bj)/i, '')).replace(/^(sh|sz|bj)/i, '').trim();
      if (!/^\d{6}$/.test(code)) return { kind: 'other', code, ticker: '', secucode: '' };
      if (/^(50|51|52|56|58|15|16|18)\d{4}$/.test(code)) {
        return { kind: 'cn_etf', code, ticker: code, secucode: code };
      }
      if (global.AUniverse && typeof global.AUniverse.isIndexRow === 'function' && global.AUniverse.isIndexRow(t)) {
        return { kind: 'other', code, ticker: '', secucode: '' };
      }
      const ex = (secM === '1' || /^sh/i.test(sym) || /^6/.test(code)) ? 'SH'
        : (/^bj/i.test(sym) || /^[489]/.test(code)) ? 'BJ' : 'SZ';
      if ((ex === 'SH' && /^000/.test(code)) || (ex === 'SZ' && /^399/.test(code))) {
        return { kind: 'other', code, ticker: '', secucode: '' };
      }
      return { kind: 'cn_stock', code, ticker: code + '.' + ex, secucode: code + '.' + ex };
    }

    if (mkt === 'hk') {
      const raw = String(t.code || secCode || sym.replace(/^hk/i, '')).replace(/^hk/i, '').trim();
      if (!/^\d{1,5}$/.test(raw)) return { kind: 'other', code: raw, ticker: '', secucode: '' };
      const code5 = raw.padStart(5, '0');
      const isEtf = !!HK_ETFS[code5] || /ETF|基金|盈富|信託|信托/i.test(name);
      if (isEtf) return { kind: 'hk_etf', code: code5, ticker: code5, secucode: code5 + '.HK' };
      if (global.AUniverse && typeof global.AUniverse.isIndexRow === 'function' && global.AUniverse.isIndexRow(t)) {
        return { kind: 'other', code: code5, ticker: '', secucode: '' };
      }
      return { kind: 'hk_stock', code: code5, ticker: code5, secucode: code5 + '.HK' };
    }

    if (mkt === 'us') {
      const raw = String(t.code || secCode || sym.replace(/^us/i, '')).replace(/^us/i, '').trim().toUpperCase().replace(/_/g, '.');
      if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(raw)) return { kind: 'other', code: raw, ticker: '', secucode: '' };
      const normKey = raw.replace(/-/g, '.');
      const isEtf = !!US_ETFS[normKey] || /\bETF\b|Trust|指数基金/i.test(name);
      if (isEtf) return { kind: 'us_etf', code: normKey, ticker: normKey, secucode: normKey.replace(/[.-]/g, '_') };
      return { kind: 'us_stock', code: normKey, ticker: normKey, secucode: normKey.replace(/[.-]/g, '_') };
    }

    return { kind: 'other', code: String(t.code || ''), ticker: '', secucode: '' };
  }

  /* ---- 纯解析器（可离线单测） ---- */
  function parseCnCompany(row) {
    if (!row || typeof row !== 'object') return null;
    const desc = cleanText(row.ORG_PROFIE) || cleanText(row.ORG_PROFILE);
    const mainBiz = cleanText(row.MAIN_BUSINESS);
    const fullName = cleanText(row.ORG_NAME);
    if (!fullName && !desc && !mainBiz) return null;
    const tagline = cleanText(row.ORG_PROFILE);
    const market = cleanText(row.TRADE_MARKET);
    const industry = cleanText(row.EM2016) || cleanText(row.INDUSTRYCSRC1);
    const reg = cleanText(row.REGIONBK);
    const meta = [
      ['公司全称', fullName],
      ['所属行业', industry],
      ['上市板块', market],
      ['上市日期', cleanDate(row.LISTING_DATE)],
      ['总部地区', reg],
      ['董事长', cleanText(row.CHAIRMAN)],
      ['员工人数', fmtInt(row.TOTAL_NUM)],
    ].filter((x) => x[1]);
    return {
      kind: 'company',
      title: '公司简介',
      name: cleanText(row.SECURITY_NAME_ABBR) || fullName,
      fullName,
      enName: cleanText(row.ORG_NAME_EN),
      meta,
      website: sanitizeWebsite(row.ORG_WEB),
      tagline: (tagline && tagline !== desc) ? tagline : '',
      mainBusiness: mainBiz,
      description: desc,
      tags: filterConceptTags(row.BLGAINIAN),
      holdings: [],
      source: '东方财富 F10 公开资料',
    };
  }

  function parseHkCompany(row, curatedEtf) {
    const base = row && typeof row === 'object' ? row : null;
    const desc = base ? (cleanText(base.ORG_PROFILE) || cleanText(base.MAIN_BUSINESS)) : '';
    const mainBiz = base ? cleanText(base.MAIN_BUSINESS) : '';
    if (curatedEtf) {
      const meta = [
        ['基金全称', curatedEtf.fullName || (base && cleanText(base.ORG_NAME)) || ''],
        ['基金类型', curatedEtf.category],
        ['跟踪标的', curatedEtf.trackIndex],
        ['管理机构', curatedEtf.issuer || (base && cleanText(base.ORG_NAME)) || ''],
        ['参考费率', curatedEtf.expenseRatio],
        ['上市板块', (base && cleanText(base.BELONG_MARKET)) || '香港主板'],
        ['上市日期', base ? cleanDate(base.LISTING_DATE) : ''],
      ].filter((x) => x[1]);
      return {
        kind: 'etf',
        title: 'ETF 档案',
        name: (base && cleanText(base.SECURITY_NAME_ABBR)) || curatedEtf.fullName,
        fullName: curatedEtf.fullName,
        meta,
        website: base ? sanitizeWebsite(base.ORG_WEB) : null,
        tagline: '',
        mainBusiness: '',
        description: curatedEtf.summary || desc,
        tags: [],
        holdings: [],
        source: base ? '公开资料与内置百科' : '内置 ETF 百科',
      };
    }
    if (!base) return null;
    const fullName = cleanText(base.ORG_NAME);
    if (!fullName && !desc && !mainBiz) return null;
    const meta = [
      ['公司全称', fullName],
      ['英文名称', cleanText(base.ORG_EN_ABBR)],
      ['所属行业', cleanText(base.BELONG_INDUSTRY)],
      ['上市板块', cleanText(base.BELONG_MARKET)],
      ['上市日期', cleanDate(base.LISTING_DATE)],
      ['注册地', cleanText(base.REG_PLACE)],
      ['董事长', cleanText(base.CHAIRMAN)],
      ['员工人数', fmtInt(base.EMP_NUM)],
    ].filter((x) => x[1]);
    return {
      kind: 'company',
      title: '公司简介',
      name: cleanText(base.SECURITY_NAME_ABBR) || fullName,
      fullName,
      meta,
      website: sanitizeWebsite(base.ORG_WEB),
      tagline: '',
      mainBusiness: mainBiz && mainBiz !== desc ? mainBiz : '',
      description: desc,
      tags: [],
      holdings: [],
      source: '东方财富港股 F10 公开资料',
    };
  }

  function parseUsCompany(row) {
    if (!row || typeof row !== 'object') return null;
    const fullName = cleanText(row.ORG_NAME);
    const desc = cleanText(row.ORG_PROFILE);
    if (!fullName && !desc) return null;
    const meta = [
      ['公司全称', fullName],
      ['英文名称', cleanText(row.ORG_EN_ABBR)],
      ['所属行业', cleanText(row.BELONG_INDUSTRY)],
      ['上市市场', cleanText(row.BELONG_MARKET)],
      ['成立日期', cleanDate(row.FOUND_DATE)],
      ['总部/注册', cleanText(row.REG_PLACE) || cleanText(row.COUNTRY)],
      ['主席/CEO', cleanText(row.CHAIRMAN)],
      ['员工人数', fmtInt(row.EMP_NUM)],
    ].filter((x) => x[1]);
    return {
      kind: 'company',
      title: '公司简介',
      name: cleanText(row.SECURITY_NAME_ABBR) || fullName,
      fullName,
      meta,
      website: sanitizeWebsite(row.ORG_WEB),
      tagline: '',
      mainBusiness: '',
      description: desc,
      tags: [],
      holdings: [],
      source: '东方财富美股 F10 公开资料',
    };
  }

  function parseNasdaqCompany(data, ticker) {
    if (!data || typeof data !== 'object') return null;
    const name = cleanText(data.CompanyName && data.CompanyName.value);
    const desc = cleanText(data.CompanyDescription && data.CompanyDescription.value);
    if (!name && !desc) return null;
    const meta = [
      ['公司全称', name],
      ['所属板块', cleanText(data.Sector && data.Sector.value)],
      ['细分行业', cleanText(data.Industry && data.Industry.value)],
      ['地区', cleanText(data.Region && data.Region.value)],
      ['代码', ticker || cleanText(data.Symbol && data.Symbol.value)],
    ].filter((x) => x[1]);
    return {
      kind: 'company',
      title: '公司简介',
      name: name || ticker,
      fullName: name,
      meta,
      website: null,
      tagline: '',
      mainBusiness: '',
      description: desc,
      tags: [],
      holdings: [],
      source: 'Nasdaq 公开资料（英文）',
    };
  }

  function parseCnEtf(detail, pos) {
    const d = detail && typeof detail === 'object' ? detail : null;
    if (!d) return null;
    const fullName = cleanText(d.FULLNAME);
    const track = cleanText(d.INDEXNAME) || cleanText(d.BENCH);
    const invTgt = cleanText(d.INVTGT);
    const invStra = cleanText(d.INVSTRA);
    const mgrExp = cleanText(d.MGREXP);
    const trustExp = cleanText(d.TRUSTEXP);
    const feeParts = [];
    if (mgrExp) feeParts.push('管理 ' + mgrExp);
    if (trustExp) feeParts.push('托管 ' + trustExp);
    const meta = [
      ['基金全称', fullName],
      ['基金类型', cleanText(d.FTYPE)],
      ['跟踪标的', track],
      ['基金管理人', cleanText(d.JJGS)],
      ['基金经理', cleanText(d.JJJL)],
      ['资产规模', fmtCnyYi(d.ENDNAV)],
      ['费率', feeParts.join(' / ')],
      ['成立日期', cleanDate(d.ESTABDATE)],
    ].filter((x) => x[1]);
    const stocks = (pos && Array.isArray(pos.fundStocks)) ? pos.fundStocks : [];
    const holdings = stocks.slice(0, 10).map((s) => {
      const code = cleanText(s && s.GPDM);
      const name = cleanText(s && s.GPJC);
      const pctNum = Number(s && s.JZBL);
      if (!code || !name) return null;
      let secid = '';
      let sym = '';
      if (/^\d{6}$/.test(code)) {
        const ex = String(s.NEWTEXCH || '');
        if (ex === '1') secid = '1.' + code;
        else if (ex === '0') secid = '0.' + code;
        else secid = (/^6/.test(code) ? '1.' : '0.') + code;
        sym = 'EM:' + secid;
      } else if (/^\d{4,5}$/.test(code)) {
        sym = 'hk' + code.padStart(5, '0');
      }
      return {
        code,
        name,
        pct: Number.isFinite(pctNum) ? pctNum.toFixed(2) + '%' : '',
        secid,
        symbol: sym,
        market: secid ? 'cn' : sym.startsWith('hk') ? 'hk' : 'cn',
      };
    }).filter(Boolean);
    if (!fullName && !track && !invTgt && !holdings.length) return null;
    return {
      kind: 'etf',
      title: 'ETF 档案',
      name: cleanText(d.SHORTNAME) || fullName,
      fullName,
      meta,
      website: null,
      tagline: '',
      mainBusiness: invTgt,
      mainLabel: '投资目标',
      description: invStra,
      descLabel: '投资策略',
      tags: [],
      holdings,
      holdingsLabel: '前十大重仓',
      source: '天天基金公开披露',
    };
  }

  function parseUsEtf(ticker, curated, nasdaqSummary, nasdaqInfo, actorFund) {
    const sum = (nasdaqSummary && nasdaqSummary.summaryData) || {};
    const liveName = cleanText(nasdaqInfo && nasdaqInfo.companyName);
    const liveAum = fmtUsdFromK(sum.AUM && sum.AUM.value);
    const liveExp = cleanText(sum.ExpenseRatio && sum.ExpenseRatio.value);
    const liveYield = cleanText(sum.Yield && sum.Yield.value);
    const liveBeta = cleanText(sum.Beta && sum.Beta.value);
    if (!curated && !liveName && !liveAum && !actorFund) return null;

    const fullName = (curated && curated.fullName) || liveName || (actorFund && actorFund.name) || ticker;
    const meta = [
      ['基金全称', fullName],
      ['基金类型', (curated && curated.category) || '美股 ETF'],
      ['跟踪标的', (curated && curated.trackIndex) || (actorFund && actorFund.indexName) || ''],
      ['发行机构', (curated && curated.issuer) || ''],
      ['资产规模', liveAum],
      ['费率', (liveExp && liveExp !== 'N/A') ? liveExp : ((curated && curated.expenseRatio) || '')],
      ['股息率', (liveYield && liveYield !== 'N/A') ? liveYield : ''],
      ['Beta', (liveBeta && liveBeta !== 'N/A') ? liveBeta : ''],
    ].filter((x) => x[1]);

    const holdings = (actorFund && Array.isArray(actorFund.holdings))
      ? actorFund.holdings.slice(0, 10).map((h) => ({
          code: cleanText(h.ticker),
          name: cleanText(h.zh) || cleanText(h.ticker),
          pct: Number.isFinite(Number(h.pct)) ? Number(h.pct).toFixed(2) + '%' : '',
          secid: '',
          symbol: cleanText(h.sym) || ('us' + cleanText(h.ticker)),
          market: 'us',
        })).filter((h) => h.code)
      : [];

    const summary = (curated && curated.summary)
      || (actorFund && actorFund.indexName ? ('跟踪 ' + actorFund.indexName + ' 指数的交易所交易基金（美股上市）。') : (liveName ? liveName + '，美国交易所交易基金（ETF）。' : ''));
    const sources = [];
    if (curated) sources.push('内置 ETF 百科');
    if (liveAum || (liveExp && liveExp !== 'N/A')) sources.push('Nasdaq 实时摘要');
    if (holdings.length) sources.push('Invesco 持仓快照');

    return {
      kind: 'etf',
      title: 'ETF 档案',
      name: fullName,
      fullName,
      meta,
      website: null,
      tagline: '',
      mainBusiness: '',
      description: summary,
      descLabel: '基金简介',
      tags: [],
      holdings,
      holdingsLabel: holdings.length ? '前十大持仓（' + cleanText(actorFund && actorFund.effectiveDate ? actorFund.effectiveDate : '快照') + '）' : '',
      source: sources.join(' · ') || '公开资料',
    };
  }

  /* ---- 缓存（内存 + localStorage，上限 40 条） ---- */
  function readCache(key) {
    const m = memCache.get(key);
    if (m && Date.now() - m.at < CACHE_TTL_MS) return m.val;
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(CACHE_PREFIX + key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.at && Date.now() - parsed.at < CACHE_TTL_MS && parsed.val) {
        memCache.set(key, parsed);
        return parsed.val;
      }
      localStorage.removeItem(CACHE_PREFIX + key);
    } catch { /* 隐私模式忽略 */ }
    return null;
  }

  function writeCache(key, val) {
    if (!val) return;
    const entry = { at: Date.now(), val };
    memCache.set(key, entry);
    try {
      if (typeof localStorage === 'undefined') return;
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(CACHE_PREFIX)) keys.push(k);
      }
      if (keys.length >= CACHE_MAX) {
        const oldest = keys
          .map((k) => {
            try { return { k, at: JSON.parse(localStorage.getItem(k) || '{}').at || 0 }; }
            catch { return { k, at: 0 }; }
          })
          .sort((a, b) => a.at - b.at);
        for (let i = 0; i <= keys.length - CACHE_MAX; i++) {
          localStorage.removeItem(oldest[i].k);
        }
      }
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
    } catch { /* 存储配额满时忽略 */ }
  }

  /* ---- 网络请求助手 ---- */
  function reqJson(url, timeout) {
    if (global.U && typeof global.U.request === 'function') {
      return global.U.request(url, { timeout: timeout || 9000 });
    }
    return fetch(url).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }

  function loadActorEtf(ticker) {
    if (ticker !== 'SPMO' && ticker !== 'SPLV') return Promise.resolve(null);
    const find = (j) => (j && Array.isArray(j.funds))
      ? (j.funds.find((f) => String(f.ticker || '').toUpperCase() === ticker) || null) : null;
    if (actorEtfCache) return Promise.resolve(find(actorEtfCache));
    if (!actorEtfPromise) {
      actorEtfPromise = reqJson('data/actors/etf.json', 6000)
        .then((j) => { actorEtfCache = j; return j; })
        .catch(() => { actorEtfPromise = null; return null; });
    }
    return actorEtfPromise.then(find);
  }

  /* ---- 同步快速预览（内置百科零延迟先上屏） ---- */
  function quickProfile(target) {
    const info = classifyTarget(target);
    if (info.kind === 'us_etf' && US_ETFS[info.ticker]) {
      return parseUsEtf(info.ticker, US_ETFS[info.ticker], null, null, null);
    }
    if (info.kind === 'hk_etf' && HK_ETFS[info.code]) {
      return parseHkCompany(null, HK_ETFS[info.code]);
    }
    if (info.kind === 'crypto' && CRYPTO_PROFILES[info.code]) {
      const c = CRYPTO_PROFILES[info.code];
      return {
        kind: 'crypto',
        title: '资产简介',
        name: c.fullName,
        fullName: c.fullName,
        meta: [['资产名称', c.fullName], ['所属类别', c.category], ['交易代码', info.code]].filter((x) => x[1]),
        website: null,
        tagline: '',
        mainBusiness: '',
        description: c.summary,
        descLabel: '项目概况',
        tags: [],
        holdings: [],
        source: '内置加密资产百科',
      };
    }
    return null;
  }

  /* ---- 异步获取完整档案 ---- */
  async function fetchCnEtf(code) {
    const uDetail = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNDetailInformation?FCODE=' + encodeURIComponent(code) + '&deviceid=Wap&plat=Wap&product=EFund&version=6.2.8';
    const uPos = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNInverstPosition?FCODE=' + encodeURIComponent(code) + '&deviceid=Wap&plat=Wap&product=EFund&version=6.2.8';
    let [dRes, pRes] = await Promise.allSettled([reqJson(uDetail, 9000), reqJson(uPos, 9000)]);
    let detail = dRes.status === 'fulfilled' && dRes.value && dRes.value.Datas ? dRes.value.Datas : null;
    let pos = pRes.status === 'fulfilled' && pRes.value && pRes.value.Datas ? pRes.value.Datas : null;
    if (!detail && global.PROXY && global.PROXY !== '/proxy') {
      const pDetail = global.PROXY + '?url=' + encodeURIComponent(uDetail);
      const pPos = global.PROXY + '?url=' + encodeURIComponent(uPos);
      [dRes, pRes] = await Promise.allSettled([reqJson(pDetail, 9000), reqJson(pPos, 9000)]);
      detail = dRes.status === 'fulfilled' && dRes.value && dRes.value.Datas ? dRes.value.Datas : null;
      pos = pos || (pRes.status === 'fulfilled' && pRes.value && pRes.value.Datas ? pRes.value.Datas : null);
    }
    return parseCnEtf(detail, pos);
  }

  async function fetchUsEtfLive(ticker) {
    const curated = US_ETFS[ticker] || null;
    const canNasdaq = !!global.PROXY;
    const [sumRes, infoRes, actorRes] = await Promise.allSettled([
      canNasdaq ? reqJson('https://api.nasdaq.com/api/quote/' + encodeURIComponent(ticker) + '/summary?assetclass=etf', 8000) : Promise.resolve(null),
      canNasdaq ? reqJson('https://api.nasdaq.com/api/quote/' + encodeURIComponent(ticker) + '/info?assetclass=etf', 8000) : Promise.resolve(null),
      loadActorEtf(ticker),
    ]);
    const sum = sumRes.status === 'fulfilled' && sumRes.value && sumRes.value.data ? sumRes.value.data : null;
    const nInfo = infoRes.status === 'fulfilled' && infoRes.value && infoRes.value.data ? infoRes.value.data : null;
    const actor = actorRes.status === 'fulfilled' ? actorRes.value : null;
    return parseUsEtf(ticker, curated, sum, nInfo, actor);
  }

  async function fetchProfile(target) {
    const info = classifyTarget(target);
    if (info.kind === 'other') return null;
    const cacheKey = info.kind + ':' + (info.secucode || info.code || info.ticker);
    const cached = readCache(cacheKey);
    if (cached) return cached;

    let prof = null;
    try {
      if (info.kind === 'cn_etf') {
        prof = await fetchCnEtf(info.code);
      } else if (info.kind === 'cn_stock') {
        const u = 'https://datacenter.eastmoney.com/securities/api/data/v1/get?reportName=RPT_F10_ORG_BASICINFO&columns=ALL&filter=' +
          encodeURIComponent('(SECUCODE="' + info.secucode + '")');
        const j = await reqJson(u, 9000);
        const row = j && j.result && Array.isArray(j.result.data) ? j.result.data[0] : null;
        prof = parseCnCompany(row);
        if (!prof && /^[15]/.test(info.code)) prof = await fetchCnEtf(info.code);
      } else if (info.kind === 'hk_etf' || info.kind === 'hk_stock') {
        const u = 'https://datacenter.eastmoney.com/securities/api/data/v1/get?reportName=RPT_HKF10_INFO_ORGPROFILE&columns=ALL&filter=' +
          encodeURIComponent('(SECUCODE="' + info.secucode + '")');
        const j = await reqJson(u, 9000).catch(() => null);
        const row = j && j.result && Array.isArray(j.result.data) ? j.result.data[0] : null;
        prof = parseHkCompany(row, HK_ETFS[info.code] || null);
      } else if (info.kind === 'us_etf') {
        prof = await fetchUsEtfLive(info.ticker);
      } else if (info.kind === 'us_stock') {
        const u = 'https://datacenter.eastmoney.com/securities/api/data/v1/get?reportName=RPT_USF10_INFO_ORGPROFILE&columns=ALL&filter=' +
          encodeURIComponent('(SECURITY_CODE="' + info.secucode + '")');
        const j = await reqJson(u, 9000).catch(() => null);
        const row = j && j.result && Array.isArray(j.result.data) ? j.result.data[0] : null;
        prof = parseUsCompany(row);
        if (!prof && global.PROXY) {
          // 若是未收录进内置百科的美股 ETF 或东财暂缺公司：自动尝试 Nasdaq ETF 摘要与公司档案
          prof = await fetchUsEtfLive(info.ticker);
          if (!prof) {
            const nq = await reqJson('https://api.nasdaq.com/api/company/' + encodeURIComponent(info.ticker) + '/company-profile', 8000).catch(() => null);
            prof = parseNasdaqCompany(nq && nq.data, info.ticker);
          }
        }
      } else if (info.kind === 'crypto') {
        prof = quickProfile(target);
      }
    } catch {
      prof = quickProfile(target);
    }
    if (!prof) prof = quickProfile(target);
    if (prof) writeCache(cacheKey, prof);
    return prof;
  }

  /* ---- 渲染（全字段转义，零推荐用语） ---- */
  function renderHTML(profile, target, explainNote) {
    const p = profile;
    const ex = explainNote && explainNote.text ? explainNote : null;
    if (!p && (!ex || ex.kind !== 'specific')) return '';

    const title = (p && p.title) || '标的简介';
    const rawTargetName = (target && target.name) ? String(target.name).trim() : '';
    const labelName = (rawTargetName && !/^\d+$/.test(rawTargetName) && rawTargetName !== (target && target.code))
      ? rawTargetName
      : ((p && p.name) || rawTargetName || (target && target.code) || '');
    const sub = (p && p.source ? p.source + ' · ' : '') + '公开信息整理 · 仅陈述事实';

    const META_GLOSS = { '跟踪标的': 'tracking-error', '费率': 'etf-fee', '参考费率': 'etf-fee', '股息率': 'dividend-yield', 'Beta': 'beta' };
    const metaArr = (p && Array.isArray(p.meta)) ? p.meta.slice() : [];
    const metaCells = metaArr.map(([k, v]) => {
      const gid = META_GLOSS[k];
      const kHtml = gid
        ? '<span class="dp-k" data-gloss="' + esc(gid) + '" tabindex="0">' + esc(k) + '</span>'
        : '<span class="dp-k">' + esc(k) + '</span>';
      return '<div class="dp-kv">' + kHtml + '<span class="dp-v">' + esc(v) + '</span></div>';
    });
    if (p && p.website && p.website.href) {
      metaCells.push(
        '<div class="dp-kv"><span class="dp-k">官方网站</span><span class="dp-v"><a href="' +
        esc(p.website.href) + '" target="_blank" rel="noopener noreferrer">' + esc(p.website.label) + ' ↗</a></span></div>',
      );
    }
    const metaHtml = metaCells.length ? '<div class="dp-meta">' + metaCells.join('') + '</div>' : '';

    const bodyParts = [];
    const desc = p ? cleanText(p.description) : '';
    const leadCandidate = (p && cleanText(p.tagline)) || (ex && ex.kind === 'specific' ? cleanText(ex.text) : '');
    if (leadCandidate && (!desc || desc.indexOf(leadCandidate.slice(0, 12)) !== 0)) {
      bodyParts.push('<p class="dp-lead">' + esc(leadCandidate) + '</p>');
    }
    if (p && cleanText(p.mainBusiness)) {
      const mLabel = p.mainLabel || '主营业务';
      bodyParts.push(
        '<div class="dp-row"><span class="dp-label">' + esc(mLabel) + '</span>' +
        '<div class="dp-text">' + esc(p.mainBusiness) + '</div></div>',
      );
    }
    if (desc) {
      const dLabel = (p && p.descLabel) || (p && p.kind === 'etf' ? '基金简介' : '公司概况');
      const isLong = desc.length > DESC_CLAMP_LEN;
      bodyParts.push(
        '<div class="dp-row"><span class="dp-label">' + esc(dLabel) + '</span>' +
        '<div class="dp-text"><p class="dp-desc' + (isLong ? ' clamped' : '') + '">' + esc(desc) + '</p>' +
        (isLong ? '<button type="button" class="dp-more" data-dpmore="1" aria-expanded="false">展开全部 ▾</button>' : '') +
        '</div></div>',
      );
    }
    if (p && Array.isArray(p.tags) && p.tags.length) {
      bodyParts.push(
        '<div class="dp-row"><span class="dp-label">关联主题</span>' +
        '<div class="dp-tags">' + p.tags.map((t) => '<span class="dp-tag">' + esc(t) + '</span>').join('') + '</div></div>',
      );
    }
    if (p && Array.isArray(p.holdings) && p.holdings.length) {
      const hLabel = p.holdingsLabel || '前十大重仓';
      const hBtns = p.holdings.map((h) => {
        const attr = h.secid
          ? 'data-dpstock="' + esc(h.secid) + '" data-dpname="' + esc(h.name) + '"'
          : 'data-dpsym="' + esc(h.symbol || h.code) + '" data-dpname="' + esc(h.name) + '" data-dpmkt="' + esc(h.market || 'us') + '"';
        return '<button type="button" class="dp-hold" ' + attr + '><span>' + esc(h.name) + '</span>' +
          (h.pct ? '<b>' + esc(h.pct) + '</b>' : '') + '</button>';
      }).join('');
      bodyParts.push(
        '<div class="dp-row"><span class="dp-label" data-gloss="fund-holdings" tabindex="0">' + esc(hLabel) + '</span>' +
        '<div class="dp-holdings">' + hBtns + '</div></div>',
      );
    }

    return '<div class="section-head">' +
      '<h2 class="section-title">' + esc(title) + ' · 「' + esc(labelName) + '」</h2>' +
      '<span class="sec-line"></span>' +
      '<span class="section-sub">' + esc(sub) + '</span>' +
      '</div>' +
      '<div class="dp-card">' + metaHtml +
      (bodyParts.length ? '<div class="dp-body">' + bodyParts.join('') + '</div>' : '') +
      '</div>';
  }

  global.AssetProfile = {
    classifyTarget,
    sanitizeWebsite,
    filterConceptTags,
    parseCnCompany,
    parseHkCompany,
    parseUsCompany,
    parseNasdaqCompany,
    parseCnEtf,
    parseUsEtf,
    quickProfile,
    fetchProfile,
    renderHTML,
    US_ETFS,
    HK_ETFS,
    CRYPTO_PROFILES,
  };
})(typeof window !== 'undefined' ? window : globalThis);
