/* fundprofile.js —— 「基金」页默认主视图（热门 ETF / 公募目录 + 前十大重仓持仓透视 + 净值档案）
   数据三路（免密钥）：
     ① fund.eastmoney.com/pingzhongdata/{code}.js —— 净值/收益/排名/规模/申赎/结构/配置/经理
     ② fundmobapi FundMNInverstPosition —— 前十大重仓股（含占净值比/环比/报告期，走本地代理移动端 UA）
     ③ fundmobapi FundMNDetailInformation —— 基金全称/类型/跟踪指数/规模/费率/管理人/投资目标
     ④ fundsuggest.eastmoney.com JSONP —— 按中文名或代码实时检索基金
   解析在 fundparse.js（纯函数），本文件只负责取数、降级与渲染。
   安全面：代码经 sanitizeCode 纯数字捕获组收口，外部文本全部 escapeHTML 转义。
   红线：只呈现公开披露的历史数据，不给任何操作引导，不构成建议。 */

window.FundProfile = (() => {
  'use strict';
  const U = window.U;
  const { escapeHTML, fmt, num, fmtDay } = U;
  const FP = window.FundParse;

  const CATALOG = [
    {
      key: 'broad',
      label: '热门宽基 ETF',
      items: [
        { code: '510300', label: '沪深300ETF' },
        { code: '510500', label: '中证500ETF' },
        { code: '588000', label: '科创50ETF' },
        { code: '159915', label: '创业板ETF' },
        { code: '510880', label: '红利ETF' },
      ],
    },
    {
      key: 'sector',
      label: '行业主题 ETF',
      items: [
        { code: '512480', label: '半导体ETF' },
        { code: '512880', label: '证券ETF' },
        { code: '512010', label: '医药ETF' },
        { code: '512690', label: '酒ETF' },
        { code: '515030', label: '新能源车ETF' },
      ],
    },
    {
      key: 'global',
      label: '跨境与商品',
      items: [
        { code: '513100', label: '纳指ETF' },
        { code: '513180', label: '恒生科技ETF' },
        { code: '513050', label: '中概互联ETF' },
        { code: '518880', label: '黄金ETF' },
      ],
    },
    {
      key: 'active',
      label: '代表公募',
      items: [
        { code: '005827', label: '易方达蓝筹精选' },
        { code: '110011', label: '易方达优质精选' },
        { code: '163406', label: '兴全合润' },
        { code: '260108', label: '景顺长城新兴成长' },
        { code: '161725', label: '招商中证白酒' },
        { code: '003095', label: '中欧医疗健康' },
      ],
    },
  ];
  const FLAT_CATALOG = CATALOG.reduce((acc, g) => acc.concat(g.items.map(it => ({ ...it, cat: g.key }))), []);
  const DEFAULT_CODE = '510300';

  const PZ_GLOBALS = ['fS_name', 'fS_code', 'fund_sourceRate', 'fund_Rate', 'fund_minsg',
    'syl_1n', 'syl_6y', 'syl_3y', 'syl_1y', 'stockCodes', 'Data_fundSharesPositions',
    'Data_netWorthTrend', 'Data_ACWorthTrend', 'Data_grandTotal', 'Data_rateInSimilarType',
    'Data_rateInSimilarPersent', 'Data_fluctuationScale', 'Data_holderStructure',
    'Data_assetAllocation', 'Data_performanceEvaluation', 'Data_currentFundManager',
    'Data_buySedemption'];

  let root = null;
  let deps = {};                 // { openDetail, marketOfSecid, tencentOfSecid, openCompare }
  let els = null;
  let cache = new Map();         // code → { at, data, info, stocks, reportDate }
  let activeCat = 'broad';
  let currentCode = null;
  let loadingCode = null;
  let searchTimer = 0;
  let searchSeq = 0;
  const TTL = 10 * 60 * 1000;

  function isExchangeEtf(code) {
    return /^(50|51|52|56|58|15|16|18)\d{4}$/.test(String(code || ''));
  }

  function etfSecid(code) {
    return (/^5/.test(code) ? '1.' : '0.') + code;
  }

  function fmtCnyYi(raw) {
    const n = num(raw);
    if (n === null || n <= 0) return '';
    return (n / 1e8).toFixed(2) + ' 亿元';
  }

  function mount(node, d) {
    root = node;
    deps = d || {};
    if (!root) return;
    buildShell();
    bind();
  }

  function renderCatalogChips() {
    if (!els || !els.presets) return;
    const grp = CATALOG.find(g => g.key === activeCat) || CATALOG[0];
    els.presets.innerHTML = grp.items.map(p => {
      const on = p.code === currentCode ? ' active' : '';
      return `<button type="button" class="pill fp-preset${on}" data-fpcode="${escapeHTML(p.code)}" aria-pressed="${p.code === currentCode}">${escapeHTML(p.label)}<span class="num fp-preset-code">${escapeHTML(p.code)}</span></button>`;
    }).join('');
  }

  function buildShell() {
    root.innerHTML = `
      <div class="cmp-bar">
        <span class="search-wrap cmp-search">
          <span class="search-icon" aria-hidden="true">⌕</span>
          <input id="fpInput" class="search-input" type="search" autocomplete="off"
            placeholder="搜基金代码或名称，如 510300 / 纳指 / 易方达"
            aria-label="基金代码或名称" aria-controls="fpResults" aria-autocomplete="list">
          <div id="fpResults" class="search-results" role="listbox"></div>
        </span>
        <button id="fpGo" type="button" class="icon-btn">查询</button>
        <span class="tool-status" id="fpStatus">天天基金公开披露 · 免密钥</span>
      </div>
      <div class="fp-cats" id="fpCats" role="tablist" aria-label="基金分类">
        ${CATALOG.map(g => `<button type="button" class="chip fp-cat-btn${g.key === activeCat ? ' active' : ''}" data-fpcat="${g.key}" role="tab" aria-selected="${g.key === activeCat}">${escapeHTML(g.label)}</button>`).join('')}
      </div>
      <div class="cmp-presets fp-presets" id="fpPresets" role="group" aria-label="热门基金快捷列表"></div>
      <div id="fpBody"></div>`;
    els = {
      input: root.querySelector('#fpInput'),
      results: root.querySelector('#fpResults'),
      go: root.querySelector('#fpGo'),
      status: root.querySelector('#fpStatus'),
      cats: root.querySelector('#fpCats'),
      presets: root.querySelector('#fpPresets'),
      body: root.querySelector('#fpBody'),
    };
    renderCatalogChips();
  }

  function renderSearchRows(rows) {
    if (!els || !els.results) return;
    if (!rows.length) {
      els.results.classList.remove('active');
      els.results.innerHTML = '';
      return;
    }
    els.results.innerHTML = rows.slice(0, 10).map(r => `<div class="sr-item" data-fpenter="${escapeHTML(r.code)}" role="option">
      <span class="sr-name">${escapeHTML(r.name)}</span>
      <span class="sr-code num">${escapeHTML(r.code)}</span>
      <span class="sr-mkt">${escapeHTML(r.cat || '基金')}</span></div>`).join('');
    els.results.classList.add('active');
  }

  function handleSearchInput() {
    const kw = els.input.value.trim();
    clearTimeout(searchTimer);
    if (!kw) {
      els.results.classList.remove('active');
      els.results.innerHTML = '';
      return;
    }
    const localHits = FLAT_CATALOG
      .filter(it => it.code.includes(kw) || it.label.toLowerCase().includes(kw.toLowerCase()))
      .map(it => ({ code: it.code, name: it.label, cat: '热门' }));
    if (/^\d{5,6}$/.test(kw)) {
      const exact = localHits.some(x => x.code === kw);
      renderSearchRows(exact ? localHits : [{ code: kw, name: '基金 ' + kw, cat: '回车查询' }].concat(localHits));
    } else if (localHits.length) {
      renderSearchRows(localHits);
    }
    if (kw.length < 2 || typeof U.fetchJSONP !== 'function') return;
    const seq = ++searchSeq;
    searchTimer = setTimeout(() => {
      U.fetchJSONP('https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=' + encodeURIComponent(kw), 'callback', 7000)
        .then(j => {
          if (seq !== searchSeq || !els || els.input.value.trim() !== kw) return;
          const datas = (j && Array.isArray(j.Datas)) ? j.Datas : [];
          const mapped = [];
          const seen = new Set();
          datas.forEach(item => {
            const code = sanitizeCode(item && item.CODE);
            if (!code || seen.has(code)) return;
            seen.add(code);
            const rawName = String((item && item.NAME) || code).replace(/<[^>]+>/g, '').trim();
            const cat = String((item && item.FundBaseInfo && item.FundBaseInfo.FTYPE) || '基金').trim();
            mapped.push({ code, name: rawName, cat });
          });
          if (mapped.length) renderSearchRows(mapped);
        })
        .catch(() => { /* 联网失败保留本地热门命中 */ });
    }, 220);
  }

  function bind() {
    els.go.addEventListener('click', () => {
      const kw = els.input.value.trim();
      const hit = FLAT_CATALOG.find(it => it.label === kw);
      open(hit ? hit.code : kw);
    });
    els.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const kw = els.input.value.trim();
        const firstOpt = els.results.querySelector('[data-fpenter]');
        if (/^\d{5,6}$/.test(kw)) open(kw);
        else if (firstOpt) open(firstOpt.getAttribute('data-fpenter'));
        else open(kw);
      } else if (e.key === 'Escape') {
        els.results.classList.remove('active');
      }
    });
    els.input.addEventListener('input', handleSearchInput);
    els.results.addEventListener('click', (e) => {
      const it = e.target.closest('[data-fpenter]');
      if (it) {
        e.stopPropagation();
        const code = it.getAttribute('data-fpenter');
        els.input.value = code;
        els.results.classList.remove('active');
        open(code);
      }
    });
    document.addEventListener('click', (e) => {
      if (!els.results.classList.contains('active')) return;
      if (els.results.contains(e.target) || e.target === els.input) return;
      els.results.classList.remove('active');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && els.results.classList.contains('active')) els.results.classList.remove('active');
    });
    els.cats.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fpcat]');
      if (!btn) return;
      activeCat = btn.getAttribute('data-fpcat');
      els.cats.querySelectorAll('[data-fpcat]').forEach(b => {
        const on = b.getAttribute('data-fpcat') === activeCat;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      renderCatalogChips();
    });
    els.presets.addEventListener('click', (e) => {
      const b = e.target.closest('[data-fpcode]');
      if (b) {
        const code = b.getAttribute('data-fpcode');
        els.input.value = code;
        open(code);
      }
    });
    els.body.addEventListener('click', (e) => {
      const cmpBtn = e.target.closest('[data-fpcompare]');
      if (cmpBtn && deps.openCompare) {
        deps.openCompare(cmpBtn.getAttribute('data-fpcompare'));
        return;
      }
      const detBtn = e.target.closest('[data-fpdetail]');
      if (detBtn && deps.openDetail) {
        const code = detBtn.getAttribute('data-fpdetail');
        const name = detBtn.getAttribute('data-fpdetailname') || code;
        const secid = etfSecid(code);
        deps.openDetail({ symbol: 'EM:' + secid, name, code, market: 'cn', secid });
        return;
      }
      const row = e.target.closest('[data-fpstock]');
      if (!row || !deps.openDetail) return;
      const secid = row.getAttribute('data-fpstock');
      const name = row.getAttribute('data-fpstockname') || secid;
      const parts = secid.split('.');
      const ex = parts[0];
      const code = parts[1] || secid;
      if (ex === '105' || ex === '106' || ex === '107') {
        const usSym = 'us' + code.toUpperCase();
        deps.openDetail({ symbol: usSym, name, code: code.toUpperCase(), market: 'us', secid, tencent: usSym });
      } else if (ex === '116' || ex === '128' || ex === '124') {
        const hkCode = code.padStart(5, '0');
        const hkSym = 'hk' + hkCode;
        deps.openDetail({ symbol: hkSym, name, code: hkCode, market: 'hk', secid, tencent: hkSym });
      } else {
        const market = deps.marketOfSecid ? deps.marketOfSecid(secid) : 'cn';
        deps.openDetail({
          symbol: 'EM:' + secid, name, code, market, secid,
          tencent: deps.tencentOfSecid ? deps.tencentOfSecid('EM:' + secid) : undefined,
        });
      }
    });
    els.body.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('[data-fpstock]');
      if (row) { e.preventDefault(); row.click(); }
    });
  }

  function setStatus(msg) { if (els && els.status) els.status.textContent = msg; }

  /* ---- 取数 ---- */
  function loadScript(src, { timeout = 12000 } = {}) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; s.remove(); reject(new Error('timeout')); } }, timeout);
      s.onload = () => { if (!done) { done = true; clearTimeout(timer); s.remove(); resolve(); } };
      s.onerror = () => { if (!done) { done = true; clearTimeout(timer); s.remove(); reject(new Error('script error')); } };
      s.src = src;
      document.head.appendChild(s);
    });
  }

  function harvest(globals) {
    const got = {};
    globals.forEach(k => {
      got[k] = typeof window !== 'undefined' ? window[k] : undefined;
      try { delete window[k]; } catch { /* 只读环境忽略 */ }
    });
    return got;
  }

  function sanitizeCode(raw) {
    const m = String(raw == null ? '' : raw).trim().match(/^(\d{5,6})$/);
    return m ? m[1] : null;
  }

  async function requestMobApi(url) {
    const j = await U.request(url).catch(() => null);
    if (j && j.Datas) return j;
    if (window.PROXY && window.PROXY !== '/proxy') {
      return U.request(window.PROXY + '?url=' + encodeURIComponent(url)).catch(() => null);
    }
    return j;
  }

  async function fetchProfile(code) {
    const hit = cache.get(code);
    if (hit && Date.now() - hit.at < TTL) return hit;
    const c = sanitizeCode(code);
    if (!c) return null;
    let got = null;
    const uPos = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNInverstPosition?FCODE=' +
      encodeURIComponent(c) + '&deviceid=Wap&plat=Wap&product=EFund&version=6.2.8';
    const uInfo = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNDetailInformation?FCODE=' +
      encodeURIComponent(c) + '&deviceid=Wap&plat=Wap&product=EFund&version=6.2.8';

    const [pzVals, posRes, infoRes] = await Promise.all([
      loadScript('https://fund.eastmoney.com/pingzhongdata/' + encodeURIComponent(c) + '.js')
        .then(() => { got = harvest(PZ_GLOBALS); return FP.normalizePingzhong(got); })
        .catch(() => null),
      requestMobApi(uPos),
      requestMobApi(uInfo),
    ]);

    const info = infoRes && infoRes.Datas ? infoRes.Datas : null;
    if (!pzVals && !info) return null;

    const data = pzVals || {
      name: String((info && (info.SHORTNAME || info.FULLNAME)) || c),
      code: c,
      rateOld: null, rateNew: null, minBuy: null,
      returns: { m1: null, m3: null, m6: null, y1: null },
      position: null, netWorth: null, acWorth: null, rank: null,
      scale: null, buyRedeem: null, holders: null, alloc: null, perfEval: null, managers: null,
    };
    const mobStocks = posRes && posRes.Datas ? FP.normalizeInverst(posRes.Datas) : null;
    const reportDate = (posRes && typeof posRes.Expansion === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(posRes.Expansion.trim()))
      ? posRes.Expansion.trim()
      : '';
    const fallbackStocks = got ? FP.parseStockCodes(got.stockCodes) : null;
    const rec = { at: Date.now(), data, info, stocks: mobStocks || fallbackStocks, reportDate };
    cache.set(c, rec);
    return rec;
  }

  async function open(raw) {
    const code = sanitizeCode(raw);
    if (!code) { setStatus('请输入 5~6 位数字基金代码，或从下拉结果选择'); return; }
    if (!els) return;
    loadingCode = code;
    els.results.classList.remove('active');
    const inCat = FLAT_CATALOG.find(it => it.code === code);
    if (inCat && inCat.cat !== activeCat) {
      activeCat = inCat.cat;
      els.cats.querySelectorAll('[data-fpcat]').forEach(b => {
        const on = b.getAttribute('data-fpcat') === activeCat;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
    }
    currentCode = code;
    renderCatalogChips();
    els.body.innerHTML = '<div class="sk sk-row"></div><div class="sk sk-row"></div>';
    setStatus('拉取公开披露数据…');
    const rec = await fetchProfile(code).catch(() => null);
    if (loadingCode !== code) return;
    loadingCode = null;
    if (!rec) {
      els.body.innerHTML = '<div class="empty">取不到这只基金的公开数据：代码可能不存在，或数据源暂时不可达（稍后重试）</div>';
      setStatus('查询失败');
      return;
    }
    setStatus(`${rec.data.name} · ${rec.data.code}`);
    render(rec);
  }

  function onEnter() {
    if (!currentCode && !loadingCode && els) open(DEFAULT_CODE);
  }

  /* ---- 渲染 ---- */
  const FP_KV_GLOSS = { '跟踪标的': 'tracking-error', '费率': 'management-fee', '股票仓位': 'position-sizing' };
  function section(no, title, sub, bodyHTML, fold = true, glossId = '') {
    const fid = 'fp-sec-' + String(no).replace(/[^0-9a-z]/gi, '');
    const tHtml = glossId ? `<span data-gloss="${escapeHTML(glossId)}" tabindex="0">${escapeHTML(title)}</span>` : escapeHTML(title);
    return `<div class="section"${fold ? ` id="${fid}" data-fold` : ''}>
      <div class="section-head"${fold ? ' role="button" tabindex="0" aria-expanded="true"' : ''}>
        <span class="sec-no">${no}</span>
        <h2 class="section-title">${tHtml}</h2>
        <span class="sec-line"></span>
        <span class="section-sub">${sub}</span>
      </div>
      ${bodyHTML}
    </div>`;
  }

  function secidMarketName(secid) {
    const m = String(secid).split('.')[0];
    return ({ 116: '港股', 128: '港股', 124: '港股', 105: '美股', 106: '美股', 107: '美股', 1: '沪市', 0: '深市' })[m] || '其他';
  }

  function render(rec) {
    const d = rec.data;
    const info = rec.info || {};
    const parts = [];
    const feeParts = [];
    if (info.MGREXP) feeParts.push('管理 ' + String(info.MGREXP).trim());
    if (info.TRUSTEXP) feeParts.push('托管 ' + String(info.TRUSTEXP).trim());
    const feeTxt = feeParts.length ? feeParts.join(' / ') : (d.rateNew !== null ? `申购 ${fmt(d.rateNew, 2)}%` : '');
    const trackTxt = String(info.INDEXNAME || '').trim();
    const mgrTxt = String(info.JJJL || '').trim() || (d.managers && d.managers.length ? d.managers.map(m => m.name).join('、') : '');
    const kv = [
      ['基金类型', String(info.FTYPE || '').trim()],
      ['跟踪标的', trackTxt && trackTxt !== '--' ? trackTxt : ''],
      ['资产规模', fmtCnyYi(info.ENDNAV)],
      ['基金管理人', String(info.JJGS || '').trim()],
      ['基金经理', mgrTxt],
      ['费率', feeTxt],
      ['股票仓位', d.position ? fmt(d.position.pct, 2) + '%' : ''],
      ['成立日期', info.ESTABDATE ? String(info.ESTABDATE).trim().slice(0, 10) : ''],
    ].filter(x => x[1]);

    const actions = [];
    if (isExchangeEtf(d.code)) {
      actions.push(`<button type="button" class="pill" data-fpdetail="${escapeHTML(d.code)}" data-fpdetailname="${escapeHTML(d.name)}">看 K 线详情</button>`);
    }
    actions.push(`<button type="button" class="pill" data-fpcompare="${escapeHTML(d.code)}">加入对比</button>`);

    parts.push(`<div class="fp-head fp-head-card">
      <div class="fp-head-top">
        <div class="fp-title">
          <h2 class="section-title">${escapeHTML(String(info.FULLNAME || d.name))}</h2>
          <span class="num fp-code">${escapeHTML(d.code)}</span>
        </div>
        <div class="fp-head-actions">${actions.join('')}</div>
      </div>
      ${kv.length ? `<div class="fp-kv-grid">${kv.map(([k, v]) => {
        const gid = FP_KV_GLOSS[k];
        const kHtml = gid ? `<span class="fp-kv-k" data-gloss="${escapeHTML(gid)}" tabindex="0">${escapeHTML(k)}</span>` : `<span class="fp-kv-k">${escapeHTML(k)}</span>`;
        return `<div class="fp-kv">${kHtml}<span class="fp-kv-v">${escapeHTML(v)}</span></div>`;
      }).join('')}</div>` : ''}
      ${info.INVTGT ? `<div class="fp-goal">${escapeHTML(String(info.INVTGT).trim())}</div>` : ''}
    </div>`);

    /* 01 前十大重仓股（置顶为核心视角） */
    if (rec.stocks && rec.stocks.length) {
      const withPct = rec.stocks.some(s => s.pct !== null);
      const topSum = withPct ? rec.stocks.reduce((acc, s) => acc + (typeof s.pct === 'number' ? s.pct : 0), 0) : null;
      const maxPct = withPct ? Math.max(...rec.stocks.map(s => (typeof s.pct === 'number' ? s.pct : 0)), 1) : 1;
      const subParts = [withPct ? `前 ${rec.stocks.length} 大合计 ${fmt(topSum, 2)}%` : '持仓股票名单（无占比口径）'];
      if (rec.reportDate) subParts.push('报告期 ' + escapeHTML(rec.reportDate));
      subParts.push('点击行进个股 K 线与简介');
      parts.push(section('01', '前十大重仓股', subParts.join(' · '),
        `<div class="fp-table">
          <div class="fp-tr fp-th"><span>#</span><span>股票</span><span>${withPct ? '占净值比' : '代码'}</span><span>${withPct ? '较上期' : '市场'}</span></div>
          ${rec.stocks.map((s, i) => {
            const w = (withPct && typeof s.pct === 'number') ? Math.max(2, Math.min(100, s.pct / maxPct * 100)).toFixed(1) : 0;
            const mktLabel = secidMarketName(s.secid);
            const chgText = withPct
              ? (s.chg !== null ? (s.chgType ? escapeHTML(s.chgType) + ' ' : '') + (s.chg > 0 ? '+' : '') + fmt(s.chg, 2) : (s.chgType ? escapeHTML(s.chgType) : '--'))
              : escapeHTML(mktLabel);
            const chgCls = s.chg !== null ? (s.chg > 0 ? 'up' : s.chg < 0 ? 'down' : 'flat') : '';
            return `<div class="fp-tr fp-click" data-fpstock="${escapeHTML(s.secid)}"
              data-fpstockname="${escapeHTML(s.name || s.code)}" tabindex="0" role="button"
              aria-label="${escapeHTML(s.name || s.code)}${s.pct === null ? '' : ' 占净值比 ' + fmt(s.pct, 2) + '%'}">
              <span class="num">${String(i + 1).padStart(2, '0')}</span>
              <span class="fp-stock-cell"><span>${escapeHTML(s.name || s.code)}</span><span class="num fp-stock-code">${escapeHTML(s.code)}</span><span class="fp-mkt-tag">${escapeHTML(mktLabel)}</span></span>
              <span class="fp-hold-bar-wrap">${withPct ? `<span class="fp-hold-bar"><i style="width:${w}%"></i></span><span class="num">${s.pct === null ? '--' : fmt(s.pct, 2) + '%'}</span>` : `<span class="num">${escapeHTML(s.code)}</span>`}</span>
              <span class="num ${chgCls}">${chgText}</span>
            </div>`;
          }).join('')}
        </div>
        <p class="insight-disclaimer">定期报告公开披露的重仓持仓（滞后于报告期）${withPct ? '，「较上期」为占净值比的期间变动' : '；当前仅有名单口径，占比字段不可用'}；点击任意行可查看 A/港/美对应公司的 K 线与简介。不代表实时仓位，不构成投资建议。</p>`, true, 'fund-holdings'));
    } else {
      parts.push(section('01', '前十大重仓股', '暂未披露股票重仓',
        '<div class="fp-empty-hold">该基金暂无可披露的股票重仓（如商品/黄金 ETF、货币或纯债基金主要持有实物合约或债券资产）。</div>', true, 'fund-holdings'));
    }

    /* 02 阶段收益与同类排名 */
    const rk = d.rank;
    if (d.returns && (d.returns.m1 !== null || d.returns.m3 !== null || d.returns.m6 !== null || d.returns.y1 !== null || rk)) {
      parts.push(section('02', '阶段收益与同类排名',
        rk ? `同类排名 ${rk.rank}${rk.total ? ' / ' + rk.total : ''}${rk.percent !== null ? ' · 百分位 ' + fmt(rk.percent, 1) + '%' : ''}` : '阶段收益',
        `<div class="fp-returns">
          ${[['近1月', d.returns.m1], ['近3月', d.returns.m3], ['近6月', d.returns.m6], ['近1年', d.returns.y1]]
            .map(([lb, v]) => `<div class="fp-ret"><span class="fp-ret-label">${lb}</span>
              <span class="num fp-ret-val ${v > 0 ? 'up' : v < 0 ? 'down' : 'flat'}">${v === null ? '--' : (v > 0 ? '+' : '') + fmt(v, 2) + '%'}</span></div>`).join('')}
        </div>
        <p class="insight-disclaimer">阶段收益与同类排名来自基金销售平台的公开披露，历史业绩不代表未来表现。</p>`));
    }

    /* 03 净值走势（单位净值） */
    if (d.netWorth && d.netWorth.length > 1) {
      parts.push(section('03', '净值走势',
        `单位净值 · ${d.netWorth.length} 个交易日 · ${fmtDay(d.netWorth[0].t)} 至 ${fmtDay(d.netWorth[d.netWorth.length - 1].t)}`,
        `<div class="fp-chart-wrap"><canvas id="fpNetChart" height="220" role="img"
          aria-label="${escapeHTML(d.name)} 单位净值走势"></canvas></div>
        <p class="insight-disclaimer">口径是<strong>单位净值</strong>（未含分红再投资）；累计净值含分红口径如需另查，两者差异大时以累计为准。</p>`, true, 'fund-nav'));
    }

    /* 04 持有人结构与资产配置 */
    if (d.holders || d.alloc) {
      let body = '';
      if (d.holders) {
        const i = d.holders.inst ? d.holders.inst.length - 1 : -1;
        if (i >= 0) {
          body += `<h3 class="fp-sub">持有人结构（最新一期 ${escapeHTML(String(arrAt(d.holders.cats, i) || ''))}）</h3>
          <div class="fp-stack">
            ${stackSeg('机构', arrAt(d.holders.inst, i), 'var(--accent-signature)')}
            ${stackSeg('个人', arrAt(d.holders.personal, i), 'var(--ma-1)')}
            ${stackSeg('内部', arrAt(d.holders.internal, i), 'var(--border-hover)')}
          </div>`;
        }
      }
      if (d.alloc) {
        const i = d.alloc.stock ? d.alloc.stock.length - 1 : -1;
        if (i >= 0) {
          body += `<h3 class="fp-sub">资产配置（最新一期占净比）</h3>
          <div class="fp-stack">
            ${stackSeg('股票', arrAt(d.alloc.stock, i), 'var(--ma-1)')}
            ${stackSeg('债券', arrAt(d.alloc.bond, i), 'var(--accent-signature)')}
            ${stackSeg('现金', arrAt(d.alloc.cash, i), 'var(--border-hover)')}
          </div>`;
        }
      }
      if (body) parts.push(section('04', '持有人与资产配置', '定期报告披露', body + '<p class="insight-disclaimer">占比为定期报告披露口径，滞后于报告期，不是实时仓位。</p>'));
    }

    /* 05 规模与申赎 */
    if (d.scale || d.buyRedeem) {
      let body = '';
      if (d.scale) {
        body += `<h3 class="fp-sub">规模（亿元）</h3><div class="fp-bars">${
          d.scale.cats.map((c, i) => `
          <div class="fp-bar-row"><span class="fp-bar-label">${escapeHTML(c)}</span>
            <span class="fp-bar"><i style="width:${barPct(d.scale.vals[i], d.scale.vals)}%"></i></span>
            <span class="num fp-bar-val">${d.scale.vals[i] === null ? '--' : fmt(d.scale.vals[i], 2)}${d.scale.mom[i] ? `<i class="fp-mom">${escapeHTML(d.scale.mom[i])}</i>` : ''}</span></div>`).join('')}</div>`;
      }
      if (d.buyRedeem) {
        body += `<h3 class="fp-sub">申购 / 赎回（亿份）</h3>
          <div class="fp-table">
            <div class="fp-tr fp-th"><span>报告期</span><span>期间申购</span><span>期间赎回</span><span>总份额</span></div>
            ${d.buyRedeem.cats.map((c, i) => `<div class="fp-tr">
              <span class="num">${escapeHTML(c)}</span>
              <span class="num">${fmt(arrAt(d.buyRedeem.sub, i), 2)}</span>
              <span class="num">${fmt(arrAt(d.buyRedeem.red, i), 2)}</span>
              <span class="num">${fmt(arrAt(d.buyRedeem.shares, i), 2)}</span></div>`).join('')}
          </div>`;
      }
      parts.push(section('05', '规模与申赎', '定期报告披露口径', body));
    }

    /* 06 五维评价 */
    if (d.perfEval && d.perfEval.scores.some(s => s !== null)) {
      const pe = d.perfEval;
      parts.push(section('06', '五维评价',
        `综合 ${pe.avr === null ? '--' : fmt(pe.avr, 1)} 分（平台口径）`,
        `<div class="fp-bars">${pe.categories.map((c, i) => `
          <div class="fp-bar-row"><span class="fp-bar-label">${escapeHTML(c)}</span>
            <span class="fp-bar"><i style="width:${Math.max(0, Math.min(100, pe.scores[i] || 0)).toFixed(0)}%"></i></span>
            <span class="num fp-bar-val">${pe.scores[i] === null ? '--' : fmt(pe.scores[i], 0)}</span></div>`).join('')}
        </div>
        <p class="insight-disclaimer">五维评价是数据平台按历史数据打的分（0~100），只反映过去，不构成任何判断。</p>`));
    }

    els.body.innerHTML = parts.join('');
    if (d.netWorth && d.netWorth.length > 1) drawNetChart(d.netWorth);
  }

  const arrAt = (a, i) => (Array.isArray(a) && a[i] !== undefined) ? a[i] : null;
  const barPct = (v, all) => {
    const vals = (all || []).filter(x => typeof x === 'number');
    const max = vals.length ? Math.max(...vals) : 0;
    return (max > 0 && typeof v === 'number') ? (v / max * 100).toFixed(1) : 0;
  };
  function stackSeg(label, v, color) {
    const pct = (typeof v === 'number' && v > 0) ? v : 0;
    return `<span class="fp-seg" title="${escapeHTML(label)} ${typeof v === 'number' ? fmt(v, 2) + '%' : '无数据'}"
      style="flex:${pct.toFixed(2)};background:${color}">
      ${pct >= 12 ? `<i class="num">${escapeHTML(label)} ${fmt(v, 1)}%</i>` : ''}</span>`;
  }

  function drawNetChart(series) {
    const cv = document.getElementById('fpNetChart');
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || cv.parentElement.clientWidth || 640;
    const h = 220;
    cv.width = w * dpr; cv.height = h * dpr;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const vals = series.map(p => p.v);
    const min = Math.min(...vals), max = Math.max(...vals);
    const span = (max - min) || max * 0.01 || 1;
    const pad = { l: 8, r: 64, t: 14, b: 20 };
    const X = (i) => pad.l + (w - pad.l - pad.r) * (i / (vals.length - 1));
    const Y = (v) => pad.t + (h - pad.t - pad.b) * (1 - (v - min) / span);
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue('--accent-signature').trim() || '#f0a500';
    const gridC = css.getPropertyValue('--border').trim() || 'rgba(255,255,255,0.08)';
    const textC = css.getPropertyValue('--text-tertiary').trim() || 'rgba(255,255,255,0.55)';
    ctx.strokeStyle = gridC;
    ctx.fillStyle = textC;
    ctx.font = '11px ui-monospace, monospace';
    [min, max].forEach(v => {
      const y = Y(v);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.fillText(fmt(v, 4), w - pad.r + 6, y + 4);
    });
    ctx.beginPath();
    series.forEach((p, i) => { const x = X(i), y = Y(p.v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.lineTo(X(vals.length - 1), h - pad.b);
    ctx.lineTo(X(0), h - pad.b);
    ctx.closePath();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = textC;
    ctx.fillText(fmt(vals[0], 4), pad.l, Y(vals[0]) - 6);
    const lastV = vals[vals.length - 1];
    ctx.fillText(fmt(lastV, 4), w - pad.r - ctx.measureText(fmt(lastV, 4)).width, Y(lastV) - 6);
  }

  return { mount, open, onEnter };
})();
