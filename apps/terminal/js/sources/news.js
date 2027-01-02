/* news.js —— 多源 7×24 极速财经快讯聚合器
   主通道（并发竞速 + 跨源去重）：
   - 金十数据（Jin10）：有 /proxy 时走 flash-api.jin10.com（完整中文电报），无代理回退 <script> flash_newest.js
   - 财联社（CLS 电报）：m.cls.cn/nodeapi/telegraphs（无 CORS，仅 /proxy 环境启用，零红错）
   - 华尔街见闻（WallstreetCN）：api-one-wscn.awtmt.com（CORS 放行，score>=2 标重要）
   - 格隆汇（Gelonghui）：www.gelonghui.com/api/live-channels/all/lives/v4（CORS=*，level>=1 标重要）
   - 东方财富 7×24：np-weblist.eastmoney.com（CORS=*）
   - 新浪 7×24 全球直播：zhibo.sina.com.cn（JSONP）
   - 新浪财经滚动：feed.mix.sina.com.cn（JSONP）
   备用兜底：东方财富财经要闻（np-listapi.eastmoney.com column=348）→ localStorage 缓存 → 诚实空态
   统一输出：{ id, title, url, time(ms), source, summary, feed, feedLabel, important } */

const NewsSource = (() => {
  const { fetchJSONP, request, num } = window.U;

  const FEED_META = {
    jin10: { label: '金十', full: '金十数据', prio: 6 },
    cls: { label: '财联社', full: '财联社电报', prio: 5 },
    wscn: { label: '见闻', full: '华尔街见闻', prio: 4 },
    gelonghui: { label: '格隆汇', full: '格隆汇', prio: 3 },
    em724: { label: '东财', full: '东方财富7×24', prio: 2 },
    sina724: { label: '新浪', full: '新浪7×24', prio: 2 },
    sina: { label: '新浪', full: '新浪财经', prio: 1 },
    eastmoney: { label: '东财', full: '东方财富', prio: 1 },
  };
  const FEED_ORDER = ['jin10', 'cls', 'wscn', 'gelonghui', 'em724', 'sina724', 'sina', 'eastmoney'];

  const NEWS_PREFS_KEY = 'newsPrefsV1';
  const SRC_GROUPS = ['jin10', 'cls', 'wscn', 'gelonghui', 'em', 'sina'];
  const SRC_LABELS = { all: '全部来源', jin10: '金十', cls: '财联社', wscn: '见闻', gelonghui: '格隆汇', em: '东财', sina: '新浪' };

  function sourceGroupOf(item) {
    const f = item && item.feed;
    if (f === 'em724' || f === 'eastmoney') return 'em';
    if (f === 'sina724' || f === 'sina') return 'sina';
    return f || 'other';
  }

  const TAG_DEFS = [
    { id: 'watch', label: '自选相关', dynamic: true, kws: [] },
    { id: 'macro', label: '宏观央行', kws: ['美联储', '联储', '央行', '降息', '加息', '通胀', 'CPI', 'PPI', 'GDP', '非农', 'PMI', 'LPR', '社融', '国常会', '发改委', '财政部', '利率', '流动性', '降准', '货币政策'] },
    { id: 'geo', label: '地缘冲突', kws: ['特朗普', '关税', '制裁', '中东', '以军', '加沙', '俄乌', '俄称', '伊朗', '朝鲜', '核潜艇', '军舰', '军事', '袭击', '停火', '外交', '白宫', '五角大楼', '欧盟', '贸易战'] },
    { id: 'ai', label: 'AI算力', kws: ['算力', '人工智能', 'AIGC', '大模型', 'ChatGPT', 'OpenAI', 'Claude', 'Gemini', '光模块', '数据中心', '英伟达', 'NVIDIA', '智能体', 'Agent', 'AI'] },
    { id: 'semicon', label: '半导体', kws: ['半导体', '芯片', '光刻', '集成电路', '晶圆', '存储', '封测', '中芯', '台积电', 'HBM', 'GPU', '平头哥'] },
    { id: 'commodity', label: '大宗黄金', kws: ['黄金', '金价', '现货黄金', 'COMEX', '原油', '油价', '布伦特', 'WTI', '白银', '铜价', '天然气', '煤炭', '锂矿', '碳酸锂', '可可', '大宗商品'] },
    { id: 'fxrate', label: '汇率债市', kws: ['人民币', '美元指数', '汇率', '离岸', '日元', '欧元', '美债', '国债', '收益率', '债市', '外汇'] },
    { id: 'usbig', label: '科技巨头', kws: ['英伟达', 'NVIDIA', '特斯拉', 'Tesla', '苹果', 'Apple', '微软', 'Microsoft', '谷歌', 'Google', '亚马逊', 'Amazon', 'Meta', '马斯克', '黄仁勋', '库克'] },
    { id: 'earnings', label: '业绩公告', kws: ['财报', '业绩', '营收', '净利润', '同比', '预增', '分红', '回购', '减持', '增持', '定增', 'IPO', '上市', '并购', '重组', '投产', '中标', '订单', '扩产'] },
    { id: 'nev', label: '新能源车', kws: ['新能源车', '汽车整车', '充电桩', '动力电池', '锂电', '固态电池', '智能驾驶', '自动驾驶', '比亚迪', '蔚来', '理想', '小鹏', '宁德时代'] },
    { id: 'robot', label: '机器人', kws: ['机器人', '人形机器人', '减速器', '伺服', '执行器', '具身智能'] },
    { id: 'storage', label: '储能电力', kws: ['储能', '光伏', '风电', '光热', '特高压', '电网', '电力', '核电', '核聚变', '绿电', '发电'] },
    { id: 'pharma', label: '医药生物', kws: ['创新药', '医药', 'CXO', 'CRO', '疫苗', '医疗器械', '减肥药', 'GLP', '临床', 'FDA'] },
    { id: 'defense', label: '军工航天', kws: ['军工', '航天', '商业航天', '卫星', '大飞机', '船舶', '无人机', '低空经济'] },
    { id: 'xinchuang', label: '信创消费', kws: ['信创', '国产软件', '操作系统', '华为', '鸿蒙', '消费电子', 'iPhone', '折叠屏', '面板', 'OLED', '网络安全'] },
    { id: 'crypto', label: '加密数字', cryptoOnly: true, kws: ['比特币', 'BTC', '以太坊', 'ETH', '加密', '虚拟货币', '数字货币', '稳定币', 'USDT', '区块链', '币圈'] },
  ];
  const TAG_ID_SET = new Set(TAG_DEFS.map(t => t.id));

  const PREFS_PRESETS = [
    { id: 'macro-geo', label: '宏观地缘', prefs: { mode: 'my', tags: ['macro', 'geo', 'fxrate', 'commodity'], customTags: [], sources: ['jin10', 'cls', 'wscn'], mutes: ['票房', '天气', '寒潮'], onlyImportant: false } },
    { id: 'tech-ai', label: '科技AI算力', prefs: { mode: 'my', tags: ['ai', 'semicon', 'usbig', 'robot'], customTags: [], sources: ['jin10', 'cls', 'wscn', 'gelonghui'], mutes: [], onlyImportant: false } },
    { id: 'cn-intraday', label: 'A股盘中', prefs: { mode: 'my', tags: ['earnings', 'macro', 'ai', 'nev', 'watch'], customTags: [], sources: ['cls', 'jin10', 'em'], mutes: ['票房', '天气', '寒潮', '短剧'], onlyImportant: false } },
    { id: 'watch-only', label: '仅看自选', prefs: { mode: 'my', tags: ['watch'], customTags: [], sources: [], mutes: [], onlyImportant: false } },
  ];

  const WATCH_ALIASES = {
    NVDA: '英伟达', TSLA: '特斯拉', AAPL: '苹果', MSFT: '微软',
    GOOG: '谷歌', GOOGL: '谷歌', AMZN: '亚马逊', META: 'META',
    '00700': '腾讯', '09988': '阿里', '03690': '美团', '01810': '小米',
    '600519': '茅台', '300750': '宁德时代', '002594': '比亚迪',
  };

  const TITLE_ALIASES = [
    [/federal\s+reserve/gi, '美联储'],
    [/(?<![a-z])nvidia(?![a-z])/gi, '英伟达'],
    [/(?<![a-z])tesla(?![a-z])/gi, '特斯拉'],
    [/(?<![a-z])apple(?![a-z])/gi, '苹果'],
    [/(?<![a-z])microsoft(?![a-z])/gi, '微软'],
    [/(?<![a-z])google(?![a-z])/gi, '谷歌'],
    [/(?<![a-z])amazon(?![a-z])/gi, '亚马逊'],
  ];

  // 新浪频道：lid 2516 财经滚动 / 2519 证券
  const SINA_LIDS = [2516, 2519];

  // 东财/金十/新浪7×24 时间戳是北京时间字符串：按固定 +8 解析，防止非 UTC+8 用户错位。
  function beijingToMs(s) {
    const m = /(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(s == null ? '' : s));
    if (!m) return NaN;
    return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - 8 * 3600000;
  }

  function stripHtml(s) {
    return String(s == null ? '' : s)
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function splitBracketTitle(raw) {
    const clean = stripHtml(raw);
    if (!clean) return { title: '', summary: '' };
    const m = /^【([^】]{2,120})】\s*([\s\S]*)$/.exec(clean);
    if (m) {
      return { title: m[1].trim(), summary: String(m[2] || '').trim() };
    }
    if (clean.length > 96) {
      const head = clean.slice(0, 96);
      let cut = -1;
      for (let i = head.length - 1; i >= 24; i--) {
        if ('。！？；.!?'.indexOf(head[i]) >= 0) { cut = i + 1; break; }
      }
      if (cut > 0) {
        return { title: clean.slice(0, cut).trim(), summary: clean.slice(cut).trim() };
      }
      return { title: head.trim() + '…', summary: '…' + clean.slice(96).trim() };
    }
    return { title: clean, summary: '' };
  }

  function safeHttpUrl(u, fallback) {
    const s = String(u == null ? '' : u).trim();
    return /^https?:\/\//i.test(s) ? s : (fallback || '');
  }

  // 加载经典 JS 全局变量脚本（用于 www.jin10.com/flash_newest.js，避免重复 CORS 头导致 fetch 失败）
  function fetchScriptVar(url, globalVar, timeout = 6000) {
    return new Promise((resolve, reject) => {
      if (typeof document === 'undefined' || !document.head) {
        return reject(new Error('no dom'));
      }
      const s = document.createElement('script');
      let done = false;
      const cleanup = () => {
        done = true;
        s.onload = null;
        s.onerror = null;
        try { s.remove(); } catch { /* ignore */ }
      };
      const timer = setTimeout(() => {
        if (!done) { cleanup(); reject(new Error('script timeout')); }
      }, timeout);
      s.onload = () => {
        if (done) return;
        clearTimeout(timer);
        const val = window[globalVar];
        cleanup();
        resolve(val);
      };
      s.onerror = () => {
        if (done) return;
        clearTimeout(timer);
        cleanup();
        reject(new Error('script error'));
      };
      s.async = true;
      s.src = url;
      document.head.appendChild(s);
    });
  }

  function makeItem(fields) {
    const feed = fields.feed;
    const meta = FEED_META[feed] || { label: '快讯', full: '财经快讯' };
    return {
      id: fields.id,
      title: fields.title,
      url: fields.url,
      time: fields.time,
      source: fields.source || meta.full,
      summary: fields.summary || '',
      feed,
      feedLabel: meta.label,
      important: !!fields.important,
    };
  }

  // ---------- 1. 金十数据（Jin10） ----------
  function parseJin10(rows, zhOnly = false) {
    const list = Array.isArray(rows) ? rows : [];
    const out = [];
    for (const it of list) {
      if (!it || it.type !== 0 || !it.data || it.data.lock) continue;
      const rawContent = stripHtml(it.data.content || '');
      if (!rawContent || rawContent.length < 4) continue;
      if (/VIP专享快讯|解锁直达/.test(rawContent)) continue;
      const explicitTitle = stripHtml(it.data.title || '');
      const textForZh = explicitTitle || rawContent;
      if (zhOnly && !/[\u4e00-\u9fa5]/.test(textForZh)) continue;
      let title = explicitTitle;
      let summary = rawContent;
      if (!title) {
        const sp = splitBracketTitle(rawContent);
        title = sp.title;
        summary = sp.summary;
      } else if (summary.startsWith('【' + title + '】')) {
        summary = summary.slice(title.length + 2).trim();
      }
      if (!title) continue;
      if (summary === title) summary = '';
      const t = it.time ? beijingToMs(it.time) : NaN;
      const id = String(it.id || (t + '_' + title.slice(0, 12)));
      out.push(makeItem({
        id: 'jin10:' + id,
        title,
        url: safeHttpUrl(it.data.link, 'https://www.jin10.com/flash_detail/' + encodeURIComponent(id) + '.html'),
        time: Number.isFinite(t) ? t : Date.now(),
        source: '金十数据',
        summary,
        feed: 'jin10',
        important: Number(it.important) === 1,
      }));
    }
    return out;
  }

  async function fromJin10() {
    if (window.PROXY) {
      try {
        const j = await request('https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1', { timeout: 6000 });
        const parsed = parseJin10(j && j.data, false);
        if (parsed.length) return parsed;
      } catch { /* fallback to flash_newest.js */ }
    }
    try {
      const arr = await fetchScriptVar('https://www.jin10.com/flash_newest.js?t=' + Date.now(), 'newest', 6000);
      return parseJin10(arr, true);
    } catch {
      return [];
    }
  }

  // ---------- 2. 财联社电报（CLS） ----------
  function parseCls(j) {
    const list = (j && j.data && Array.isArray(j.data.roll_data)) ? j.data.roll_data : [];
    const out = [];
    for (const it of list) {
      if (!it || Number(it.is_ad) === 1 || it.is_ad === true) continue;
      const rawContent = stripHtml(it.content || it.brief || '');
      let title = stripHtml(it.title || '');
      let summary = rawContent;
      if (!title && !rawContent) continue;
      if (!title) {
        const sp = splitBracketTitle(rawContent);
        title = sp.title;
        summary = sp.summary;
      } else if (summary) {
        const prefix = '【' + title + '】';
        if (summary.startsWith(prefix)) summary = summary.slice(prefix.length).trim();
      }
      if (!title) continue;
      if (summary === title) summary = '';
      const ts = num(it.ctime);
      const id = String(it.id || title.slice(0, 16));
      out.push(makeItem({
        id: 'cls:' + id,
        title,
        url: safeHttpUrl(it.shareurl, 'https://www.cls.cn/detail/' + encodeURIComponent(id)),
        time: ts ? ts * 1000 : Date.now(),
        source: '财联社',
        summary,
        feed: 'cls',
        important: it.level === 'A' || it.level === 'B',
      }));
    }
    return out;
  }

  async function fromCls(size = 30) {
    // m.cls.cn 无 CORS 头：仅在本地/桌面 /proxy 环境下请求，静态站直接跳过避免控制台报错
    if (!window.PROXY) return [];
    const url = `https://m.cls.cn/nodeapi/telegraphs?refresh_type=1&rn=${size}&last_time=&app=CailianpressWeb&os=web&sv=8.4.6`;
    try {
      const j = await request(url, { timeout: 6000 });
      return parseCls(j);
    } catch {
      return [];
    }
  }

  // ---------- 3. 华尔街见闻快讯（WallstreetCN） ----------
  function parseWscn(j) {
    const list = (j && j.data && Array.isArray(j.data.items)) ? j.data.items : [];
    const out = [];
    for (const it of list) {
      if (!it) continue;
      const body = stripHtml(it.content_text || it.content || '');
      let title = stripHtml(it.title || '');
      let summary = body;
      if (!title && !body) continue;
      if (!title) {
        const sp = splitBracketTitle(body);
        title = sp.title;
        summary = sp.summary;
      }
      if (!title) continue;
      if (summary === title) summary = '';
      const ts = num(it.display_time);
      const id = String(it.id || title.slice(0, 16));
      out.push(makeItem({
        id: 'wscn:' + id,
        title,
        url: safeHttpUrl(it.uri, 'https://wallstreetcn.com/livenews/' + encodeURIComponent(id)),
        time: ts ? ts * 1000 : Date.now(),
        source: '华尔街见闻',
        summary,
        feed: 'wscn',
        important: (num(it.score) || 0) >= 2,
      }));
    }
    return out;
  }

  async function fromWscn(size = 25) {
    const url = `https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&client=pc&limit=${size}&first_page=true&accept=live,vip-live`;
    try {
      const j = await request(url, { timeout: 6000 });
      return parseWscn(j);
    } catch {
      return [];
    }
  }

  // ---------- 4. 格隆汇 7×24 ----------
  function parseGelonghui(j) {
    const list = (j && Array.isArray(j.result)) ? j.result : [];
    const out = [];
    for (const it of list) {
      if (!it) continue;
      const body = stripHtml(it.content || '');
      let title = stripHtml(it.title || '');
      let summary = body;
      if (!title && !body) continue;
      if (!title) {
        const sp = splitBracketTitle(body);
        title = sp.title;
        summary = sp.summary;
      }
      if (!title) continue;
      if (summary === title) summary = '';
      const ts = num(it.createTimestamp);
      const id = String(it.id || title.slice(0, 16));
      out.push(makeItem({
        id: 'glh:' + id,
        title,
        url: safeHttpUrl(it.route, 'https://www.gelonghui.com/live/' + encodeURIComponent(id)),
        time: ts ? ts * 1000 : Date.now(),
        source: '格隆汇',
        summary,
        feed: 'gelonghui',
        important: (num(it.level) || 0) >= 1,
      }));
    }
    return out;
  }

  async function fromGelonghui(size = 25) {
    const url = `https://www.gelonghui.com/api/live-channels/all/lives/v4?limit=${size}`;
    try {
      const j = await request(url, { timeout: 6000 });
      return parseGelonghui(j);
    } catch {
      return [];
    }
  }

  // ---------- 5. 东方财富 7×24 快讯 ----------
  function parseEm724(j) {
    const list = (j && j.data && Array.isArray(j.data.fastNewsList)) ? j.data.fastNewsList : [];
    const out = [];
    for (const it of list) {
      if (!it) continue;
      const rawSum = stripHtml(it.summary || '');
      let title = stripHtml(it.title || '');
      let summary = rawSum;
      if (!title && !rawSum) continue;
      if (!title) {
        const sp = splitBracketTitle(rawSum);
        title = sp.title;
        summary = sp.summary;
      } else if (summary) {
        const prefix = '【' + title + '】';
        if (summary.startsWith(prefix)) summary = summary.slice(prefix.length).trim();
      }
      if (!title) continue;
      if (summary === title) summary = '';
      const t = it.showTime ? beijingToMs(it.showTime) : NaN;
      const code = it.code ? String(it.code) : '';
      out.push(makeItem({
        id: 'em724:' + (code || title.slice(0, 16)),
        title,
        url: safeHttpUrl(it.url, code ? ('https://finance.eastmoney.com/a/' + encodeURIComponent(code) + '.html') : 'https://kuaixun.eastmoney.com/'),
        time: Number.isFinite(t) ? t : Date.now(),
        source: '东方财富7×24',
        summary,
        feed: 'em724',
        important: false,
      }));
    }
    return out;
  }

  async function fromEm724(size = 25) {
    const trace = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const url = `https://np-weblist.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=${size}&req_trace=${trace}`;
    try {
      const j = await request(url, { timeout: 6000 });
      return parseEm724(j);
    } catch {
      return [];
    }
  }

  // ---------- 6. 新浪 7×24 全球直播（JSONP） ----------
  function parseSina724(j) {
    const list = (j && j.result && j.result.data && j.result.data.feed && Array.isArray(j.result.data.feed.list))
      ? j.result.data.feed.list : [];
    const out = [];
    for (const it of list) {
      if (!it) continue;
      const sp = splitBracketTitle(it.rich_text || '');
      if (!sp.title) continue;
      const t = it.create_time ? beijingToMs(it.create_time) : NaN;
      const isImp = Array.isArray(it.tag) && it.tag.some(tg => /焦点|重要|突发/.test(String((tg && tg.name) || '')));
      out.push(makeItem({
        id: 'sina724:' + String(it.id || sp.title.slice(0, 16)),
        title: sp.title,
        url: safeHttpUrl(it.docurl, 'https://finance.sina.com.cn/7x24/'),
        time: Number.isFinite(t) ? t : Date.now(),
        source: '新浪7×24',
        summary: sp.summary === sp.title ? '' : sp.summary,
        feed: 'sina724',
        important: isImp,
      }));
    }
    return out;
  }

  async function fromSina724(size = 25) {
    const url = `https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=${size}&zhibo_id=152&tag_id=0&dire=f&dpc=1&pagesize=${size}`;
    try {
      const j = await fetchJSONP(url, 'callback', 7000);
      return parseSina724(j);
    } catch {
      return [];
    }
  }

  // ---------- 7. 新浪财经滚动（既有主源，JSONP） ----------
  async function fromSina(num_ = 30) {
    const jobs = SINA_LIDS.map(lid =>
      fetchJSONP(`https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=${lid}&k=&num=${num_}&page=1`, 'callback', 9000)
        .then(j => (j && j.result && j.result.data) || [])
        .catch(() => [])
    );
    const parts = await Promise.all(jobs);
    const out = [];
    parts.flat().forEach(it => {
      if (!it || !it.title || !it.url) return;
      out.push(makeItem({
        id: 'sina:' + (it.docid || it.url),
        title: String(it.title).trim(),
        url: it.url,
        time: (num(it.ctime) || 0) * 1000,
        source: it.media_name || '新浪财经',
        summary: String(it.intro || '').trim(),
        feed: 'sina',
        important: false,
      }));
    });
    return out;
  }

  // ---------- 8. 东方财富财经要闻（既有备源，column=348） ----------
  async function fromEastmoney(size = 30) {
    const trace = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const url = 'https://np-listapi.eastmoney.com/comm/web/getNewsByColumns?client=web&biz=web_news_col' +
      `&column=348&order=1&needInteractData=0&page_index=1&page_size=${size}&req_trace=${trace}&fields=&types=1,20`;
    const j = await request(url, { timeout: 9000 });
    const list = (j && j.data && j.data.list) || [];
    return list.filter(it => it && it.title).map(it => {
      const t = it.showTime ? beijingToMs(it.showTime) : NaN;
      return makeItem({
        id: 'em:' + (it.code || it.uniqueUrl),
        title: String(it.title).trim(),
        url: it.uniqueUrl || it.url,
        time: Number.isFinite(t) ? t : Date.now(),
        source: it.mediaName || '东方财富',
        summary: String(it.summary || '').trim(),
        feed: 'eastmoney',
        important: false,
      });
    });
  }

  // ---------- 跨源去重（CN/EN 别名归一 + 保留更高优先级电报，合并 important 标记） ----------
  function titleKey(t) {
    let s = String(t || '');
    for (let i = 0; i < TITLE_ALIASES.length; i++) {
      s = s.replace(TITLE_ALIASES[i][0], TITLE_ALIASES[i][1]);
    }
    return s
      .replace(/[【】\[\]（）()《》“”"'‘’`·|｜，。！？、；：:;,!?.…—\-_\s]+/g, '')
      .toLowerCase()
      .slice(0, 22);
  }

  function feedPrio(it) {
    const meta = it && it.feed && FEED_META[it.feed];
    return meta ? meta.prio : 0;
  }

  function dedupe(list) {
    const arr = (Array.isArray(list) ? list : []).filter(it => it && it.title);
    arr.sort((a, b) => (b.time || 0) - (a.time || 0));
    const byKey = new Map();
    const out = [];
    const WINDOW_MS = 20 * 60 * 1000;
    for (const it of arr) {
      const k = titleKey(it.title);
      if (!k) continue;
      const bucket = byKey.get(k);
      let matchedIdx = -1;
      if (bucket) {
        for (let i = 0; i < bucket.length; i++) {
          const idx = bucket[i];
          const prev = out[idx];
          const dt = Math.abs((prev.time || 0) - (it.time || 0));
          if (dt <= WINDOW_MS || prev.title === it.title) {
            matchedIdx = idx;
            break;
          }
        }
      }
      if (matchedIdx >= 0) {
        const prev = out[matchedIdx];
        const imp = !!(prev.important || it.important);
        const dt = Math.abs((prev.time || 0) - (it.time || 0));
        if (feedPrio(it) > feedPrio(prev)) {
          out[matchedIdx] = Object.assign({}, it, {
            important: imp,
            time: (dt <= 5 * 60 * 1000 && (prev.time || 0) > (it.time || 0)) ? prev.time : it.time,
          });
        } else {
          prev.important = imp;
        }
        continue;
      }
      const idx = out.length;
      out.push(it);
      if (!bucket) byKey.set(k, [idx]);
      else bucket.push(idx);
    }
    return out.sort((a, b) => (b.time || 0) - (a.time || 0));
  }

  // 主通道（多源极速并发） → 东财要闻备源 → 缓存 → 诚实空态
  async function getNews() {
    const primaryJobs = [
      ['jin10', fromJin10()],
      ['cls', fromCls(30)],
      ['wscn', fromWscn(25)],
      ['gelonghui', fromGelonghui(25)],
      ['em724', fromEm724(25)],
      ['sina724', fromSina724(25)],
      ['sina', fromSina(30)],
    ];
    const settled = await Promise.all(
      primaryJobs.map(([name, p]) => p.then(items => ({ name, items: Array.isArray(items) ? items : [] })).catch(() => ({ name, items: [] })))
    );
    const activeSet = new Set();
    const collected = [];
    for (const part of settled) {
      if (part.items.length) {
        activeSet.add(part.name);
        for (const it of part.items) collected.push(it);
      }
    }
    if (collected.length) {
      const merged = dedupe(collected);
      const activeFeeds = FEED_ORDER.filter(f => activeSet.has(f));
      const via = activeFeeds.length > 1 ? 'multi' : activeFeeds[0];
      window.U.Cache.set('news', merged);
      window.SourceState.ok('news', via);
      return { list: merged, via, feeds: activeFeeds, cachedAt: null };
    }
    try {
      const list = await fromEastmoney();
      if (list.length) {
        const merged = dedupe(list);
        window.U.Cache.set('news', merged);
        window.SourceState.ok('news', 'eastmoney');
        return { list: merged, via: 'eastmoney', feeds: ['eastmoney'], cachedAt: null };
      }
      throw new Error('em empty');
    } catch (e2) {
      window.SourceState.fail('news', e2.message);
      const c = window.U.Cache.raw('news');
      return c ? { list: c.val, via: 'cache', feeds: [], cachedAt: c.at } : { list: [], via: 'none', feeds: [], cachedAt: null };
    }
  }

  // 市场分类关键词（加密不单独接源，按关键词过滤；'imp' 筛选重要快讯）
  const KEYWORDS = {
    crypto: ['比特币', 'BTC', '以太坊', 'ETH', '加密', '虚拟货币', '数字货币', '稳定币', 'USDT', '区块链', '币圈'],
    cn: ['A股', '沪指', '深证', '创业板', '科创板', '上证', '证监会', '北向', '两市', '涨停', '央行', '人民币', '国常会', '公募', '私募'],
    global: ['美股', '纳斯达克', '道琼斯', '标普', '恒指', '港股', '美联储', '联储', '非农', 'CPI', '英伟达', '特斯拉', '苹果', '欧元', '日元', '黄金', '原油'],
  };
  function matchMarket(item, market) {
    if (!market || market === 'all') return true;
    if (market === 'imp') return !!item.important;
    const keys = KEYWORDS[market];
    if (!keys) return true;
    const text = item.title + ' ' + (item.summary || '');
    return keys.some(k => text.toUpperCase().includes(k.toUpperCase()));
  }

  // ---------- 多标签识别与个人新闻流偏好 ----------
  function textTokens(item) {
    const upper = (String((item && item.title) || '') + ' ' + String((item && item.summary) || '')).toUpperCase();
    const words = new Set(upper.split(/[^A-Z0-9]+/).filter(Boolean));
    return { upper, words };
  }

  function matchToken(upper, words, kw) {
    const K = String(kw == null ? '' : kw).trim().toUpperCase();
    if (!K) return false;
    return /^[A-Z0-9]{1,4}$/.test(K) ? words.has(K) : upper.includes(K);
  }

  function bareCodeOf(w) {
    const sym = String((w && w.symbol) || '').trim();
    const raw = w && w.code ? String(w.code).trim() : sym
      .replace(/^EM:\d+\./i, '')
      .replace(/^(sh|sz|bj|hk|us)/i, '')
      .replace(/USDT$/i, '');
    return raw.toUpperCase();
  }

  function matchWatchlist(item, watchlist) {
    if (!item || !Array.isArray(watchlist) || !watchlist.length) return null;
    const { upper, words } = textTokens(item);
    for (let i = 0; i < watchlist.length; i++) {
      const w = watchlist[i];
      if (!w) continue;
      const code = bareCodeOf(w);
      const name = String(w.name || '').trim();
      const alias = WATCH_ALIASES[code];
      if (name && name.length >= 2 && !/指数$/.test(name) && upper.includes(name.toUpperCase())) {
        return name;
      }
      if (alias && upper.includes(alias.toUpperCase())) {
        return name || alias;
      }
      if (code && (/^\d{5,6}$/.test(code) ? upper.includes(code) : (code.length >= 3 && words.has(code)))) {
        return name || alias || code;
      }
    }
    return null;
  }

  function tagsOf(item, opts) {
    if (!item) return [];
    const o = opts || {};
    const cryptoOn = o.cryptoOn !== false;
    const customTags = Array.isArray(o.customTags) ? o.customTags : [];
    const watchlist = Array.isArray(o.watchlist) ? o.watchlist : [];
    const { upper, words } = textTokens(item);
    const out = [];
    const seen = new Set();

    const wHit = matchWatchlist(item, watchlist);
    if (wHit) {
      seen.add('watch');
      out.push({ id: 'watch', label: '自选·' + wHit.slice(0, 6), custom: false, watch: true });
    }
    for (let i = 0; i < customTags.length; i++) {
      const kw = String(customTags[i] || '').trim();
      if (!kw) continue;
      const id = 'custom:' + kw;
      if (seen.has(id)) continue;
      if (matchToken(upper, words, kw)) {
        seen.add(id);
        out.push({ id, label: kw, custom: true, watch: false });
      }
    }
    for (let i = 0; i < TAG_DEFS.length; i++) {
      const def = TAG_DEFS[i];
      if (def.dynamic) continue;
      if (def.cryptoOnly && !cryptoOn) continue;
      if (seen.has(def.id)) continue;
      if (def.kws.some(kw => matchToken(upper, words, kw))) {
        seen.add(def.id);
        out.push({ id: def.id, label: def.label, custom: false, watch: false });
      }
    }
    return out;
  }

  function cleanKwList(arr, max = 20) {
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const s = String(arr[i] == null ? '' : arr[i]).trim().slice(0, 20);
      if (!s) continue;
      const low = s.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      out.push(s);
      if (out.length >= max) break;
    }
    return out;
  }

  function normalizePrefs(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const mode = src.mode === 'my' ? 'my' : 'all';
    const tags = Array.isArray(src.tags)
      ? [...new Set(src.tags.map(t => String(t || '').trim()).filter(t => TAG_ID_SET.has(t)))]
      : [];
    const sources = Array.isArray(src.sources)
      ? [...new Set(src.sources.map(s => String(s || '').trim()).filter(s => SRC_GROUPS.includes(s)))]
      : [];
    return {
      mode,
      tags,
      customTags: cleanKwList(src.customTags, 20),
      sources,
      mutes: cleanKwList(src.mutes, 20),
      onlyImportant: !!src.onlyImportant,
    };
  }

  function hasActiveMyRules(prefs) {
    const p = normalizePrefs(prefs);
    return p.tags.length > 0 || p.customTags.length > 0 ||
      (p.sources.length > 0 && p.sources.length < SRC_GROUPS.length) ||
      p.mutes.length > 0 || p.onlyImportant;
  }

  function filterList(list, prefs, extra) {
    const arr = Array.isArray(list) ? list : [];
    const p = normalizePrefs(prefs);
    const ex = extra || {};
    const cryptoOn = ex.cryptoOn !== false;
    const watchlist = Array.isArray(ex.watchlist) ? ex.watchlist : [];
    const activeTag = ex.activeTag || 'all';
    const market = ex.market || 'all';
    const source = ex.source || 'all';
    const cat = ex.cat || 'all';
    const kw = String(ex.keyword || '').trim().toLowerCase();
    const hasTagSub = p.tags.length > 0 || p.customTags.length > 0;
    const subTagSet = new Set(p.tags);
    const subCustomSet = new Set(p.customTags.map(c => c.toLowerCase()));
    const srcSet = p.sources.length > 0 ? new Set(p.sources) : null;
    const muteLow = p.mutes.map(m => m.toLowerCase());

    return arr.filter(it => {
      if (!it) return false;
      if (!cryptoOn && matchMarket(it, 'crypto')) return false;
      const textLow = (String(it.title || '') + ' ' + String(it.summary || '')).toLowerCase();
      if (p.mode === 'my') {
        if (srcSet && !srcSet.has(sourceGroupOf(it))) return false;
        if (p.onlyImportant && !it.important) return false;
        if (muteLow.length && muteLow.some(m => textLow.includes(m))) return false;
        if (hasTagSub) {
          const tags = tagsOf(it, { watchlist, customTags: p.customTags, cryptoOn });
          const hit = tags.some(t => subTagSet.has(t.id) || (t.custom && subCustomSet.has(t.label.toLowerCase())));
          if (!hit) return false;
        }
      }
      if (activeTag && activeTag !== 'all') {
        const tags = tagsOf(it, { watchlist, customTags: p.customTags, cryptoOn });
        if (!tags.some(t => t.id === activeTag)) return false;
      }
      if (market && market !== 'all' && !matchMarket(it, market)) return false;
      if (source && source !== 'all' && sourceGroupOf(it) !== source) return false;
      if (cat && cat !== 'all' && classify(it) !== cat) return false;
      if (kw && !textLow.includes(kw)) return false;
      return true;
    });
  }

  // 产业链板块分类（与 app.js 概念榜的 CHAIN_HINTS 同一图谱口径，文案偏新闻）
  const CHAIN_KW = {
    nev: ['新能源车', '汽车整车', '汽车', '充电桩', '动力电池', '锂电', '锂矿', '固态电池', '智能驾驶', '自动驾驶', '蔚来', '理想汽车', '小鹏'],
    semicon: ['半导体', '芯片', '光刻', '集成电路', '晶圆', '存储', '封测', '中芯'],
    ai: ['算力', '人工智能', 'AIGC', '大模型', 'ChatGPT', 'OpenAI', '光模块', '数据中心', '英伟达', 'AI'],
    pv: ['光伏', '太阳能', '钙钛矿', '硅料', '硅片', '组件', '逆变器'],
    consumer: ['消费电子', '苹果', 'iPhone', '手机', '面板', 'OLED', '折叠屏', '耳机', 'Vision'],
    pharma: ['创新药', '医药', 'CXO', 'CRO', '疫苗', '医疗器械', '中药', '减肥药', 'GLP'],
    defense: ['军工', '航天', '卫星', '大飞机', '船舶', '军工', '无人机', '核聚变'],
    robot: ['机器人', '减速器', '人形', '伺服', '执行器'],
    storage: ['储能', '虚拟电厂', '特高压', '电网', '电力', '核电'],
    xinchuang: ['信创', '国产软件', '操作系统', '数据库', '网络安全', '华为', '鸿蒙', '国资云', '数据要素'],
    macro: ['美联储', '联储', '央行', '降息', '加息', '通胀', 'CPI', 'PPI', 'GDP', '非农', '关税', '国债', '汇率', 'PMI', 'LPR', '社融'],
  };
  // 板块分类：返回 {id, hit}；命中多板块时取关键词最长者（更具体）
  function classify(item) {
    const text = (item.title + ' ' + (item.summary || '')).toUpperCase();
    // ≤4 位纯英文词按整词匹配：裸 includes 会让 'AI' 命中 TAIWAN/THAILAND/SAID
    const words = new Set(text.split(/[^A-Z0-9]+/).filter(Boolean));
    let best = null;
    Object.keys(CHAIN_KW).forEach(id => {
      CHAIN_KW[id].forEach(kw => {
        const K = kw.toUpperCase();
        const hit = /^[A-Z0-9]{1,4}$/.test(K) ? words.has(K) : text.includes(K);
        if (hit && (!best || kw.length > best.hit.length)) best = { id, hit: kw };
      });
    });
    return best ? best.id : null;
  }

  // 大V喊单名单：新闻聚合口径
  const VOICES = [
    { id: 'musk', name: '马斯克', en: 'Elon Musk', title: '特斯拉 / SpaceX CEO', kws: ['马斯克', 'Musk', 'SpaceX', '星链', '星舰'], flag: 'us' },
    { id: 'trump', name: '特朗普', en: 'Donald Trump', title: '美国总统', kws: ['特朗普', 'Trump', ' Truth Social'], flag: 'us' },
    { id: 'huang', name: '黄仁勋', en: 'Jensen Huang', title: 'NVIDIA 总裁兼 CEO', kws: ['黄仁勋', '英伟达', 'NVIDIA', 'Jensen Huang'], flag: 'us' },
    { id: 'altman', name: '奥尔特曼', en: 'Sam Altman', title: 'OpenAI CEO', kws: ['奥尔特曼', '奥特曼', 'Altman', 'OpenAI'], flag: 'us' },
    { id: 'powell', name: '鲍威尔', en: 'Jerome Powell', title: '美联储主席', kws: ['鲍威尔', 'Powell', '美联储主席'], flag: 'us' },
    { id: 'cook', name: '库克', en: 'Tim Cook', title: 'Apple CEO', kws: ['库克', 'Tim Cook', '苹果CEO'], flag: 'us' },
    { id: 'bezos', name: '贝索斯', en: 'Jeff Bezos', title: 'Amazon 创始人', kws: ['贝索斯', 'Bezos', '亚马逊创始人'], flag: 'us' },
    { id: 'zuck', name: '扎克伯格', en: 'Mark Zuckerberg', title: 'Meta CEO', kws: ['扎克伯格', 'Zuckerberg', 'Meta CEO'], flag: 'us' },
    { id: 'bessent', name: '贝森特', en: 'Scott Bessent', title: '美国财长', kws: ['贝森特', 'Bessent', '美财长'], flag: 'us' },
    { id: 'lagarde', name: '拉加德', en: 'Christine Lagarde', title: '欧洲央行行长', kws: ['拉加德', 'Lagarde', '欧洲央行行长'], flag: 'eu' },
  ];
  function matchVoices(item) {
    const text = item.title + ' ' + (item.summary || '');
    return VOICES.filter(v => v.kws.some(k => text.toUpperCase().includes(k.toUpperCase())));
  }

  // 喊单页用更大新闻池（多源并发），复用同样的解析与去重
  async function getNewsPool(size = 40) {
    const jobs = [
      fromJin10().catch(() => []),
      fromCls(size).catch(() => []),
      fromWscn(size).catch(() => []),
      fromGelonghui(size).catch(() => []),
      fromEm724(size).catch(() => []),
      fromSina724(size).catch(() => []),
      fromSina(size).catch(() => []),
      fromEastmoney(size).catch(() => []),
    ];
    const parts = await Promise.all(jobs);
    return dedupe(parts.flat());
  }

  return {
    getNews, matchMarket, classify, matchVoices, getNewsPool,
    fromSina, fromEastmoney, fromJin10, fromCls, fromWscn, fromGelonghui, fromEm724, fromSina724,
    parseJin10, parseCls, parseWscn, parseGelonghui, parseEm724, parseSina724,
    dedupe, FEED_META, VOICES, CHAIN_KW,
    NEWS_PREFS_KEY, SRC_GROUPS, SRC_LABELS, TAG_DEFS, PREFS_PRESETS,
    sourceGroupOf, normalizePrefs, hasActiveMyRules, matchWatchlist, tagsOf, filterList,
  };
})();

window.NewsSource = NewsSource;
