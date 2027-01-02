/* macroview.js —— 「宏观」tab 的策略面板（fxmacro）
   三块内容：① 中美国债收益率曲线与利差 ② 大类资产当日矩阵 ③ 宏观读数卡。
   数据零新增请求：全部读已轮询的 universe 行情（含扩容后的中债/美债期限点），
   轮询 tick 里由 app 调 patch() 原地更新数字，不重建折叠头、不丢悬停。 */

window.MacroView = (() => {
  'use strict';
  const U = window.U;
  const { escapeHTML, fmt, fmtPct, num } = U;
  const MC = window.MacroCalc;

  let root = null;
  let deps = {};                  // { getQuote, openDetail, targetFromSymbol }
  let built = false;
  let els = null;                 // { curveCn, curveUs, spreadBar, matrix, sigGrid, sub, liveGrid, calendar, liveSub, stressHost }
  let liveLoaded = false;
  let altLoaded = false;
  let altData = null;
  let altCat = 'all';
  let stressMounted = false;

  const pctCls = (p) => (p === null || p === undefined || isNaN(p)) ? 'flat' : (p > 0 ? 'up' : p < 0 ? 'down' : 'flat');

  function mount(node, d) {
    root = node;
    deps = d || {};
    if (!root) return;
    buildShell();
    root.addEventListener('click', (e) => {
      const cell = e.target.closest('[data-mcsym]');
      if (!cell || !deps.openDetail || !deps.targetFromSymbol) return;
      const t = deps.targetFromSymbol(cell.getAttribute('data-mcsym'));
      if (t) deps.openDetail(t);
    });
  }

  /* 骨架只建一次（折叠头/标题属于静态结构）；patch 只重绘各 body 容器 */
  function buildShell() {
    if (built) return;
    built = true;
    root.innerHTML = `
      <div class="section" data-fold>
        <div class="section-head">
          <h2 class="section-title"><span data-gloss="yield-curve" tabindex="0">国债收益率曲线</span></h2>
          <span class="sec-line"></span>
          <span class="section-sub">东财 171 段国债收益率 · 当日读数</span>
        </div>
        <div class="mac-curves">
          <div class="mac-curve-col">
            <h3 class="mac-col-title">中国国债</h3>
            <div id="macCurveCn"><div class="sk sk-row"></div></div>
          </div>
          <div class="mac-curve-col">
            <h3 class="mac-col-title">美国国债</h3>
            <div id="macCurveUs"><div class="sk sk-row"></div></div>
          </div>
        </div>
        <div class="mac-spreads" id="macSpreadBar"></div>
        <p class="insight-disclaimer">收益率为二级市场到期收益率（日频口径）。利差为长端减短端，负值即倒挂；倒挂与否是市场定价的统计事实，本页只呈现读数，不构成任何判断或建议。</p>
      </div>
      <div class="section" data-fold>
        <div class="section-head">
          <h2 class="section-title">大类资产当日矩阵</h2>
          <span class="sec-line"></span>
          <span class="section-sub">股指 / 外汇 / 商品 / 利率 / 加密 · 复用已轮询行情，零新增请求</span>
        </div>
        <div id="macMatrix"><div class="sk sk-row"></div></div>
        <p class="insight-disclaimer">全部标的来自首页已轮询的行情全集，点击任意格子进 K 线详情。外汇与商品无免费历史K线源，所以只有当日涨跌，不提供区间表现。</p>
      </div>
      <div class="section" data-fold id="macSigSec">
        <div class="section-head">
          <h2 class="section-title">宏观读数</h2>
          <span class="sec-line"></span>
          <span class="section-sub" id="macSigSub">—</span>
        </div>
        <div class="mac-sig-grid" id="macSigGrid"></div>
      </div>
      <div class="section" data-fold id="macAltSec">
        <div class="section-head">
          <h2 class="section-title"><span title="汇聚五角大楼披萨指数探针、CNN/加密恐慌贪婪、萨姆规则、信用利差、巴菲特指标与巨无霸指数等免密钥公开代理指标">另类与领先风向标</span></h2>
          <span class="sec-line"></span>
          <span class="section-sub" id="macAltSub">免密钥公开快照 · FRED / CNN / Wikimedia / The Economist</span>
        </div>
        <div class="alt-tabs" id="macAltTabs" role="tablist" aria-label="另类指标分类">
          <button type="button" class="chip active" data-altcat="all" role="tab" aria-selected="true">全部</button>
          <button type="button" class="chip" data-altcat="sentiment" role="tab" aria-selected="false">情绪与波动</button>
          <button type="button" class="chip" data-altcat="recession" role="tab" aria-selected="false">衰退与信用</button>
          <button type="button" class="chip" data-altcat="real" role="tab" aria-selected="false">地缘与实物</button>
        </div>
        <div id="macAltGrid"><div class="sk sk-row"></div></div>
        <div id="macAltBigMac"></div>
        <p class="insight-disclaimer">另类/OSINT/情绪指标存在噪声、样本偏差与发布滞后，仅用于客观观察周期温度与风险溢价，不构成任何预测或投资建议；上游停机时诚实标注，绝不伪造数值。</p>
      </div>
      <div class="section" data-fold id="macLiveSec">
        <div class="section-head">
          <h2 class="section-title"><span data-gloss="cpi" tabindex="0">中美高频宏观与经济日历</span></h2>
          <span class="sec-line"></span>
          <span class="section-sub" id="macLiveSub">免密钥月度披露 · 东方财富宏观</span>
        </div>
        <div id="macLiveGrid"><div class="sk sk-row"></div></div>
        <div id="macCalendar"></div>
      </div>
      <div class="section lab-collapsed-bar" id="macStressSec">
        <div class="section-head">
          <h2 class="section-title"><span data-gloss="stress-test" tabindex="0">情景推演实验室</span></h2>
          <span class="sec-line"></span>
          <span class="section-sub">历史弹性教学辅助工具 · 非预测</span>
          <button type="button" class="pill lab-toggle" id="macStressToggle" aria-expanded="false" aria-controls="macStressHost">展开推演工具</button>
        </div>
        <div id="macStressHost" hidden></div>
      </div>`;
    els = {
      curveCn: root.querySelector('#macCurveCn'),
      curveUs: root.querySelector('#macCurveUs'),
      spreadBar: root.querySelector('#macSpreadBar'),
      matrix: root.querySelector('#macMatrix'),
      sigGrid: root.querySelector('#macSigGrid'),
      sigSub: root.querySelector('#macSigSub'),
      altTabs: root.querySelector('#macAltTabs'),
      altGrid: root.querySelector('#macAltGrid'),
      altBigMac: root.querySelector('#macAltBigMac'),
      altSub: root.querySelector('#macAltSub'),
      liveGrid: root.querySelector('#macLiveGrid'),
      calendar: root.querySelector('#macCalendar'),
      liveSub: root.querySelector('#macLiveSub'),
      stressHost: root.querySelector('#macStressHost'),
      stressToggle: root.querySelector('#macStressToggle'),
    };
    if (els.stressToggle) {
      els.stressToggle.addEventListener('click', () => {
        const opening = !!els.stressHost.hidden;
        els.stressHost.hidden = !opening;
        els.stressToggle.setAttribute('aria-expanded', String(opening));
        els.stressToggle.textContent = opening ? '收起推演工具' : '展开推演工具';
        if (opening) mountStressPanel();
      });
    }
    if (els.altTabs) {
      els.altTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-altcat]');
        if (!btn) return;
        altCat = btn.getAttribute('data-altcat') || 'all';
        els.altTabs.querySelectorAll('[data-altcat]').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', String(on));
        });
        renderAltIndices();
      });
    }
  }

  function renderCurve(container, pts) {
    if (!container) return;
    if (!pts.length) {
      container.innerHTML = '<div class="empty">行情尚未到位，稍后自动补上</div>';
      return;
    }
    const max = Math.max(...pts.map(p => p.value)) * 1.15;
    container.innerHTML = pts.map(p => `
      <div class="mac-curve-row">
        <span class="mac-clabel">${escapeHTML(p.label)}</span>
        <span class="mac-cbar"><i style="width:${Math.min(100, p.value / max * 100).toFixed(1)}%"></i></span>
        <span class="num mac-cval">${fmt(p.value, 3)}%</span>
        <span class="num mac-cchg ${pctCls(p.chg)}">${p.chg === null ? '--' : (p.chg > 0 ? '+' : '') + (p.chg * 100).toFixed(1) + 'bp'}</span>
      </div>`).join('');
  }

  function renderSpreads(usPts) {
    if (!els.spreadBar) return;
    const items = MC.spreads(usPts);
    els.spreadBar.innerHTML = items.map(({ id, label, s }) => {
      const v = s ? s.value * 100 : null;
      return `<span class="mac-spread ${s && s.inverted ? 'inv' : ''}" title="${id}">
        <b>${escapeHTML(label)}</b>
        <span class="num">${v === null ? '--' : (v > 0 ? '+' : '') + v.toFixed(1) + ' bp'}</span>
        ${s && s.inverted ? '<i data-gloss="inversion" tabindex="0">倒挂</i>' : ''}
      </span>`;
    }).join('');
  }

  function renderMatrix(quotes) {
    if (!els.matrix) return;
    const groups = MC.crossAssetRows(quotes);
    if (!groups.length) {
      els.matrix.innerHTML = '<div class="empty">行情尚未到位，稍后自动补上</div>';
      return;
    }
    els.matrix.innerHTML = groups.map(g => `
      <div class="mac-group">
        <h3 class="mac-col-title">${escapeHTML(g.label)}</h3>
        <div class="mac-chips">
          ${g.items.map(it => `
            <button class="mac-chip" data-mcsym="${escapeHTML(it.symbol)}"
              title="${escapeHTML(it.name)} · 点击进K线">
              <span class="mc-name">${escapeHTML(it.name)}</span>
              <span class="num mc-price">${fmt(it.price, it.price >= 1000 ? 2 : 4)}</span>
              <span class="num mc-pct ${pctCls(it.changePct)}">${fmtPct(it.changePct)}</span>
            </button>`).join('')}
        </div>
      </div>`).join('');
  }

  const SIG_GLOSS = {
    'us-10-2': 'inversion',
    'us-10-3m': 'inversion',
    'cn-us-10': 'risk-free-rate',
    'udi': 'dollar-index',
    'gold-oil': 'crude-oil',
  };
  function renderSignals(quotes) {
    if (!els.sigGrid) return;
    const sigs = MC.signals(quotes);
    const filled = sigs.filter(s => s.value !== null).length;
    if (els.sigSub) els.sigSub.textContent = filled ? `${filled} 项读数 · 当日口径` : '';
    els.sigGrid.innerHTML = sigs.map(s => {
      const gid = SIG_GLOSS[s.id];
      const lbl = gid ? `<span data-gloss="${gid}" tabindex="0">${escapeHTML(s.label)}</span>` : escapeHTML(s.label);
      return `
      <div class="sig-card ${s.inverted ? 'inv' : ''}">
        <div class="sig-label">${lbl}</div>
        <div class="sig-value num">${s.value === null ? '--' :
          (s.unit === 'bp' ? (s.value > 0 ? '+' : '') + s.value.toFixed(1) : fmt(s.value, 2))}
          <small>${escapeHTML(s.unit || '')}</small></div>
        ${s.changePct !== undefined && s.changePct !== null
          ? `<div class="sig-extra num ${pctCls(s.changePct)}">当日 ${fmtPct(s.changePct)}</div>` : ''}
        <div class="sig-caption">${escapeHTML(s.caption || '')}</div>
      </div>`;
    }).join('');
  }

  function renderLiveMacro(data) {
    if (!els || !els.liveGrid) return;
    if (!data || ((!data.cn || !data.cn.length) && (!data.us || !data.us.length))) {
      els.liveGrid.innerHTML = '<div class="empty">高频宏观接口暂不可用，稍后自动重试</div>';
      if (els.calendar) els.calendar.innerHTML = '';
      if (els.liveSub) els.liveSub.textContent = '';
      return;
    }
    const card = (it) => {
      const g = it.gloss ? `<span data-gloss="${escapeHTML(it.gloss)}" tabindex="0">${escapeHTML(it.label)}</span>` : escapeHTML(it.label);
      const prev = (it.prev !== null && it.prev !== undefined) ? `前值 ${Number(it.prev).toFixed(1)}${escapeHTML(it.unit === '千人' ? '千' : (it.unit || ''))}` : '';
      return `<div class="mac-live-card">
        <div class="mac-live-k">${g}</div>
        <div class="mac-live-v num">${escapeHTML(it.text)}</div>
        <div class="mac-live-m num">${escapeHTML(it.period || '')}${prev ? ' · ' + prev : ''}</div>
      </div>`;
    };
    let html = '<div class="mac-live-cols">';
    if (data.cn && data.cn.length) {
      html += `<div class="mac-live-col"><h3 class="mac-col-title">中国月度 / 季度</h3><div class="mac-live-grid">${data.cn.map(card).join('')}</div></div>`;
    }
    if (data.us && data.us.length) {
      html += `<div class="mac-live-col"><h3 class="mac-col-title">美国月度指标</h3><div class="mac-live-grid">${data.us.map(card).join('')}</div></div>`;
    }
    html += '</div>';
    els.liveGrid.innerHTML = html;
    if (els.liveSub) els.liveSub.textContent = data.via === 'cache' ? '缓存快照 · 免密钥月度口径' : '东方财富宏观 · 实时拉取';
    if (els.calendar) {
      const cal = Array.isArray(data.calendar) ? data.calendar : [];
      els.calendar.innerHTML = cal.length
        ? `<h3 class="mac-col-title mac-cal-title">近期重要数据公布日程</h3>
           <div class="mac-cal-list">${cal.map(c => `
             <div class="mac-cal-row">
               <span class="mac-cal-date num">${escapeHTML(c.publishDate)}</span>
               <span class="mac-cal-name"><span data-gloss="${escapeHTML(c.gloss || 'cpi')}" tabindex="0">${escapeHTML(c.label)}</span></span>
               <span class="mac-cal-meta num">${escapeHTML(c.period || '')}${c.prev !== null ? ' · 前值 ' + c.prev + (c.unit === '千人' ? '千' : (c.unit || '')) : ''}</span>
             </div>`).join('')}</div>`
        : '';
    }
  }

  function loadLiveMacro() {
    if (liveLoaded || !els || !els.liveGrid) return;
    if (!window.MacroLiveSource || typeof window.MacroLiveSource.getAll !== 'function') return;
    liveLoaded = true;
    window.MacroLiveSource.getAll().then(renderLiveMacro).catch(() => {
      liveLoaded = false;
      renderLiveMacro(null);
    });
  }

  function renderAltIndices() {
    if (!els || !els.altGrid) return;
    const AS = window.AltIndicesSource;
    if (!altData || !AS) {
      els.altGrid.innerHTML = '<div class="empty">另类与领先风向标快照暂不可用，稍后自动重试</div>';
      if (els.altBigMac) els.altBigMac.innerHTML = '';
      if (els.altSub) els.altSub.textContent = '暂无可用快照';
      return;
    }
    const cryptoAllowed = !(typeof document !== 'undefined' && document.body && document.body.classList.contains('no-crypto'));
    const geo = altData.geopolitics || {};
    const sent = altData.sentiment || {};
    const vol = sent.volatility || {};
    const rec = altData.recessionCredit || {};
    const real = altData.realEconomy || {};

    const glossTitle = (g) => (g && window.Explain && window.Explain.CONCEPT_NOTES && window.Explain.CONCEPT_NOTES[g]) || '';
    const REAL_GLOSS = new Set(['vix', 'crude-oil', 'gold', 'cpi', 'gdp', 'liquidity', 'implied-vol', 'inversion', 'risk-free-rate', 'dollar-index']);
    const labelWithHint = (text, g) => {
      if (!g) return escapeHTML(text);
      if (REAL_GLOSS.has(g)) return `<span data-gloss="${escapeHTML(g)}" tabindex="0">${escapeHTML(text)}</span>`;
      const tip = glossTitle(g);
      return tip ? `<span title="${escapeHTML(tip)}" tabindex="0">${escapeHTML(text)}</span>` : escapeHTML(text);
    };

    const card = (cat, title, gloss, mainVal, unit, badge, tone, barPct, note, asof, deltaText, series) => ({
      cat,
      html: `<div class="alt-card${tone === 'warn' ? ' is-warn' : ''}">
        <div class="alt-card-head">
          <span class="alt-card-k">${labelWithHint(title, gloss)}</span>
          ${badge ? `<span class="alt-badge is-${tone}">${escapeHTML(badge)}</span>` : ''}
        </div>
        <div class="alt-card-mid">
          <div class="alt-card-v num">${escapeHTML(mainVal)}${unit ? `<small>${escapeHTML(unit)}</small>` : ''}</div>
          ${series && AS.renderSparkline ? AS.renderSparkline(series, tone) : ''}
        </div>
        ${barPct !== null ? AS.renderGaugeBar(barPct, tone) : ''}
        <div class="alt-card-note">${escapeHTML(note)}</div>
        <div class="alt-card-meta num">${escapeHTML(asof || '—')}${deltaText ? ' · ' + escapeHTML(deltaText) : ''}</div>
      </div>`,
    });

    const cards = [];

    // 情绪与波动
    if (sent.cnnFng) {
      const f = sent.cnnFng;
      const b = AS.scoreBand(f.score);
      cards.push(card(
        'sentiment', 'CNN 美股恐慌贪婪', 'fear-greed',
        String(f.score), '/100', b.label, b.tone,
        f.score, '7 项动量/宽度/期权/信用综合读数',
        (f.asof || '').slice(0, 10),
        f.previous1Week != null ? ('上周 ' + f.previous1Week) : '',
        null,
      ));
    }
    if (cryptoAllowed && sent.cryptoFng) {
      const cf = sent.cryptoFng;
      const b = AS.scoreBand(cf.score);
      cards.push(card(
        'sentiment', '加密恐慌与贪婪', 'fear-greed',
        String(cf.score), '/100', b.label, b.tone,
        cf.score, 'Alternative.me 综合加密情绪温度',
        (cf.asof || '').slice(0, 10),
        cf.previousClose != null ? ('前值 ' + cf.previousClose) : '',
        cf.history || null,
      ));
    }
    if (vol.vix) {
      const v = vol.vix;
      const tone = v.value >= 25 ? 'warn' : (v.value >= 18 ? 'accent' : 'neutral');
      cards.push(card(
        'sentiment', 'CBOE VIX 恐慌指数', 'vix',
        Number(v.value).toFixed(2), '', v.value >= 25 ? '偏高波动' : (v.value < 15 ? '低波区间' : '常态'), tone,
        AS.meterPct(v.value, 10, 45), '标普500未来30日隐含波动率',
        v.asof, v.mean30 != null ? ('均值 ' + Number(v.mean30).toFixed(1)) : '',
        v.series || null,
      ));
    }
    if (vol.ovx) {
      cards.push(card(
        'sentiment', '原油波动率 OVX', 'crude-oil',
        Number(vol.ovx.value).toFixed(2), '', vol.ovx.value >= 45 ? '剧烈' : '常态', vol.ovx.value >= 45 ? 'warn' : 'neutral',
        AS.meterPct(vol.ovx.value, 15, 70), 'WTI 原油 ETF 隐含波动率',
        vol.ovx.asof, vol.ovx.mean30 != null ? ('均值 ' + Number(vol.ovx.mean30).toFixed(1)) : '',
        vol.ovx.series || null,
      ));
    }
    if (vol.gvz) {
      cards.push(card(
        'sentiment', '黄金波动率 GVZ', 'gold',
        Number(vol.gvz.value).toFixed(2), '', vol.gvz.value >= 25 ? '升温' : '常态', vol.gvz.value >= 25 ? 'warn' : 'neutral',
        AS.meterPct(vol.gvz.value, 10, 40), '黄金 ETF 隐含波动率',
        vol.gvz.asof, vol.gvz.mean30 != null ? ('均值 ' + Number(vol.gvz.mean30).toFixed(1)) : '',
        vol.gvz.series || null,
      ));
    }
    if (cryptoAllowed && vol.btcDvol) {
      const dv = vol.btcDvol;
      cards.push(card(
        'sentiment', 'BTC 波动率 DVOL', 'implied-vol',
        Number(dv.value).toFixed(1), '', dv.value >= 70 ? '高波' : '常态', dv.value >= 70 ? 'warn' : 'accent',
        AS.meterPct(dv.value, 30, 100), 'Deribit 30 日隐含波动率年化',
        (dv.asof || '').slice(0, 10), dv.delta24h != null ? ('24h ' + (dv.delta24h > 0 ? '+' : '') + dv.delta24h) : '',
        dv.series || null,
      ));
    }

    // 衰退与信用
    if (rec.sahm) {
      const s = rec.sahm;
      const st = AS.sahmState(s.value);
      cards.push(card(
        'recession', '萨姆规则衰退指标', 'sahm-rule',
        (s.value > 0 ? '+' : '') + Number(s.value).toFixed(2), 'pp', st.label, st.tone,
        st.pct, '失业率 3 月均值较 12 月低点抬升幅度',
        s.asof, s.prev != null ? ('前值 ' + Number(s.prev).toFixed(2)) : '',
        s.series || null,
      ));
    }
    if (rec.recessionProb) {
      const rp = rec.recessionProb;
      const tone = rp.value >= 30 ? 'warn' : (rp.value >= 10 ? 'accent' : 'neutral');
      cards.push(card(
        'recession', '美联储衰退概率', 'sahm-rule',
        Number(rp.value).toFixed(2), '%', rp.value >= 30 ? '警觉' : '低位', tone,
        AS.meterPct(rp.value, 0, 100), 'Chauvet-Piger 平滑模型月度读数',
        rp.asof, rp.prev != null ? ('前值 ' + Number(rp.prev).toFixed(2) + '%') : '',
        rp.series || null,
      ));
    }
    if (rec.hyOas) {
      const h = rec.hyOas;
      const tone = h.value >= 5 ? 'warn' : (h.value >= 4 ? 'accent' : 'neutral');
      cards.push(card(
        'recession', '高收益债信用利差', 'hy-spread',
        Number(h.value).toFixed(2), '%', h.value >= 5 ? '信用承压' : (h.value < 3.5 ? '偏紧' : '常态'), tone,
        AS.meterPct(h.value, 2.5, 9), 'ICE BofA US High Yield OAS',
        h.asof, h.prev != null ? ('前值 ' + Number(h.prev).toFixed(2) + '%') : '',
        h.series || null,
      ));
    }
    if (rec.cccOas) {
      const c = rec.cccOas;
      cards.push(card(
        'recession', 'CCC 高危债利差', 'hy-spread',
        Number(c.value).toFixed(2), '%', c.value >= 12 ? '压力升高' : '常态', c.value >= 12 ? 'warn' : 'neutral',
        AS.meterPct(c.value, 5, 22), '低评级企业融资溢价（违约晴雨表）',
        c.asof, c.prev != null ? ('前值 ' + Number(c.prev).toFixed(2) + '%') : '',
        c.series || null,
      ));
    }
    if (rec.stlfsi) {
      const st = rec.stlfsi;
      cards.push(card(
        'recession', '圣路易斯金融压力', 'financial-stress',
        (st.value > 0 ? '+' : '') + Number(st.value).toFixed(2), 'σ', st.value > 0 ? '高于均值' : '宽松', st.value > 0.5 ? 'warn' : (st.value > 0 ? 'accent' : 'neutral'),
        AS.meterPct(st.value, -1.5, 2.5), '0 为历史均值，正值代表压力偏高',
        st.asof, st.prev != null ? ('前值 ' + Number(st.prev).toFixed(2)) : '',
        st.series || null,
      ));
    }
    if (rec.nfci) {
      const nf = rec.nfci;
      cards.push(card(
        'recession', '芝加哥金融条件', 'financial-stress',
        (nf.value > 0 ? '+' : '') + Number(nf.value).toFixed(2), 'σ', nf.value > 0 ? '偏紧' : '宽松', nf.value > 0 ? 'warn' : 'neutral',
        AS.meterPct(nf.value, -1.0, 1.5), '负值代表金融环境较均值宽松',
        nf.asof, nf.prev != null ? ('前值 ' + Number(nf.prev).toFixed(2)) : '',
        nf.series || null,
      ));
    }
    if (rec.breakeven10y) {
      const be = rec.breakeven10y;
      cards.push(card(
        'recession', '10Y 通胀预期', 'cpi',
        Number(be.value).toFixed(2), '%', be.value >= 2.5 ? '偏热' : '锚定', be.value >= 2.6 ? 'warn' : 'accent',
        AS.meterPct(be.value, 1.0, 3.5), '名义美债 − TIPS 盈亏平衡通胀率',
        be.asof, be.prev != null ? ('前值 ' + Number(be.prev).toFixed(2) + '%') : '',
        be.series || null,
      ));
    }
    if (rec.umcsent) {
      const um = rec.umcsent;
      cards.push(card(
        'recession', '密歇根消费者信心', 'cpi',
        Number(um.value).toFixed(1), '', um.value < 60 ? '低迷' : '中性', um.value < 55 ? 'warn' : 'neutral',
        AS.meterPct(um.value, 40, 110), '美国家庭消费预期与体感温度',
        um.asof, um.prev != null ? ('前值 ' + Number(um.prev).toFixed(1)) : '',
        um.series || null,
      ));
    }

    // 地缘与实物
    const pz = AS.pizzintSummary(geo.pizzint);
    cards.push(card(
      'real', '五角大楼披萨指数', 'pentagon-pizza',
      pz.badge, '', pz.live ? '实时' : '诚实降级', pz.tone,
      pz.live && geo.pizzint && geo.pizzint.doughcon ? ((6 - geo.pizzint.doughcon) / 5 * 100) : null,
      pz.sub,
      geo.pizzint && geo.pizzint.asof ? geo.pizzint.asof.slice(0, 16).replace('T', ' ') : (geo.pizzint && geo.pizzint.checkedAt ? '探测 ' + geo.pizzint.checkedAt.slice(5, 10) : ''),
      '',
      null,
    ));
    if (geo.epu) {
      const ep = geo.epu;
      const ratio = ep.mean30 > 0 ? ep.value / ep.mean30 : 1;
      cards.push(card(
        'real', '政策不确定性 EPU', 'epu-index',
        Number(ep.value).toFixed(0), '', ratio >= 1.5 ? '飙升' : (ratio >= 1.15 ? '升温' : '常态'), ratio >= 1.5 ? 'warn' : (ratio >= 1.15 ? 'accent' : 'neutral'),
        AS.meterPct(ep.value, 50, 1000), '主流报纸政策/不确定性词频指数',
        ep.asof, ep.mean30 != null ? ('30日均值 ' + Number(ep.mean30).toFixed(0)) : '',
        ep.series || null,
      ));
    }
    const wh = AS.wikiHeadline(geo.wikiPulse);
    if (wh) {
      cards.push(card(
        'real', '维基关注度脉冲', 'wiki-pulse',
        wh.ratio.toFixed(2), '×', wh.statusZh, wh.tone,
        AS.meterPct(wh.ratio, 0.5, 2.5), '最高异动词条：' + wh.shortName + '（对比30日均值）',
        wh.latestDate, wh.views != null ? (Number(wh.views).toLocaleString() + ' 次') : '',
        (wh.list && wh.list[0] && wh.list[0].series) || null,
      ));
    }
    if (real.buffett) {
      const bf = real.buffett;
      cards.push(card(
        'real', '巴菲特指标 (Z.1)', 'buffett-indicator',
        Number(bf.value).toFixed(1), '%', bf.value >= 180 ? '历史高位' : '常态', bf.value >= 200 ? 'warn' : 'accent',
        AS.meterPct(bf.value, 60, 280), '非金融企业股权市值 ÷ 名义 GDP',
        bf.asof, bf.delta != null ? ('环比 ' + (bf.delta > 0 ? '+' : '') + bf.delta + 'pp') : '',
        bf.series || null,
      ));
    }
    if (real.rrp) {
      const r = real.rrp;
      cards.push(card(
        'real', '美联储隔夜逆回购', 'liquidity',
        Number(r.value).toFixed(1), 'B$', r.value < 50 ? '蓄水池偏薄' : '充裕', r.value < 30 ? 'warn' : 'neutral',
        AS.meterPct(r.value, 0, 500), 'RRPONTSYD 货币市场超额流动性缓冲',
        r.asof, r.mean30 != null ? ('均值 ' + Number(r.mean30).toFixed(1) + 'B') : '',
        r.series || null,
      ));
    }
    if (real.cassFreight) {
      const cf = real.cassFreight;
      cards.push(card(
        'real', 'Cass 北美货运指数', 'gdp',
        Number(cf.value).toFixed(3), '', '实物景气', 'neutral',
        AS.meterPct(cf.value, 0.85, 1.35), '美国货运出货量代理（实体经济温度）',
        cf.asof, cf.prev != null ? ('前值 ' + Number(cf.prev).toFixed(3)) : '',
        cf.series || null,
      ));
    }

    const shown = cards.filter((c) => altCat === 'all' || c.cat === altCat);
    els.altGrid.innerHTML = shown.length
      ? `<div class="alt-grid">${shown.map((c) => c.html).join('')}</div>`
      : '<div class="empty">当前筛选下暂无数据</div>';

    // 巨无霸 PPP 条形对比（在「全部」与「地缘与实物」页签显示）
    if (els.altBigMac) {
      const bm = real.bigMac;
      if ((altCat === 'all' || altCat === 'real') && bm && Array.isArray(bm.items) && bm.items.length) {
        const rows = bm.items.map((it) => {
          const pct = Number(it.usdRawPct);
          const has = Number.isFinite(pct);
          const w = has ? Math.min(50, Math.abs(pct) * 0.85) : 0;
          const left = has && pct < 0 ? (50 - w) : 50;
          const tone = !has ? 'neutral' : (pct > 0 ? 'accent' : 'warn');
          return `<div class="alt-bm-row">
            <span class="alt-bm-name">${escapeHTML(it.name)} <small>${escapeHTML(it.currencyCode)}</small></span>
            <span class="alt-bm-track" aria-hidden="true"><i class="alt-bm-zero"></i><b class="is-${tone}" style="left:${left.toFixed(1)}%;width:${w.toFixed(1)}%"></b></span>
            <span class="alt-bm-val num">${has ? ((pct > 0 ? '+' : '') + pct.toFixed(1) + '%') : '--'}</span>
            <span class="alt-bm-px num">$${Number(it.dollarPrice).toFixed(2)}</span>
          </div>`;
        }).join('');
        els.altBigMac.innerHTML = `<div class="alt-bm-box">
          <div class="alt-card-head">
            <span class="alt-card-k"><span title="${escapeHTML(glossTitle('big-mac-index'))}" tabindex="0">巨无霸购买力平价指数</span>（相对美元偏离 %）</span>
            <span class="alt-card-meta num">${escapeHTML(bm.asof || '')} · The Economist</span>
          </div>
          <div class="alt-bm-list">${rows}</div>
        </div>`;
      } else {
        els.altBigMac.innerHTML = '';
      }
    }

    if (els.altSub) {
      const liveCnt = altData.summary && altData.summary.liveCount;
      const stale = !!(altData._stale || altData._metaStale || (altData.summary && altData.summary.stale));
      els.altSub.textContent = (liveCnt ? (liveCnt + ' 项公开指标') : '另类指标快照') +
        (stale ? ' · 含旧快照缓存' : ' · 快照已同步') +
        (altData.generatedAt ? ' · ' + altData.generatedAt.slice(5, 16).replace('T', ' ') : '');
    }
  }

  function loadAltIndices() {
    if (altLoaded || !els || !els.altGrid) return;
    if (!window.AltIndicesSource || typeof window.AltIndicesSource.getAll !== 'function') return;
    altLoaded = true;
    window.AltIndicesSource.getAll().then((d) => {
      altData = d;
      renderAltIndices();
    }).catch(() => {
      altLoaded = false;
      altData = null;
      renderAltIndices();
    });
  }

  function mountStressPanel() {
    if (stressMounted || !els || !els.stressHost || !window.MacroLab || !window.MacroLabView) return;
    stressMounted = true;
    // Reuse MacroLab directly (avoid colliding with A股 #mlAttrib/#mlStress IDs)
    const box = els.stressHost;
    box.innerHTML = '';
    const ML = window.MacroLab;
    const defPreset = ML.STRESS_PRESETS[1] || ML.STRESS_PRESETS[0];
    let shocks = Object.assign({}, (defPreset && defPreset.shocks) || {});
    const fmtShock = (v, f) => f.unit === 'bp' ? ((v > 0 ? '+' : '') + Math.round(v) + ' bp') : ((v > 0 ? '+' : '') + Number(Number(v).toFixed(2)) + '%');
    box.innerHTML = `
      <div class="ml-stress-bar">
        <div class="ml-presets" role="group" aria-label="宏观压力情景">
          ${ML.STRESS_PRESETS.map((p) => `<button type="button" class="chip${defPreset && p.id === defPreset.id ? ' active' : ''}" data-mac-preset="${escapeHTML(p.id)}">${escapeHTML(p.label)}</button>`).join('')}
        </div>
        <button type="button" class="pill" data-mac-reset>重置</button>
      </div>
      <div class="ml-stress-grid">
        <div class="ml-controls">
          ${ML.STRESS_FACTORS.map(f => `<label class="ml-ctrl">
            <span class="ml-ctrl-top"><span class="ml-ctrl-name">${escapeHTML(f.label)}</span><span class="ml-val num" data-mac-val="${escapeHTML(f.id)}">${fmtShock(shocks[f.id] || 0, f)}</span></span>
            <input class="ml-range" type="range" data-mac-shock="${escapeHTML(f.id)}" min="${f.min}" max="${f.max}" step="${f.step}" value="${shocks[f.id] || 0}" aria-label="${escapeHTML(f.label)}冲击">
          </label>`).join('')}
        </div>
        <div class="ml-output">
          <div class="ml-out-head"><span class="ml-out-title">历史经验弹性估算（非预测）</span><span class="ml-level num" data-mac-level>—</span></div>
          <div class="ml-assets" data-mac-assets></div>
          <p class="insight-disclaimer ml-disclaimer">${escapeHTML(ML.STRESS_DISCLAIMER)}</p>
        </div>
      </div>`;
    const paint = () => {
      const out = ML.runStress(shocks);
      ML.STRESS_FACTORS.forEach(f => {
        const elv = box.querySelector(`[data-mac-val="${f.id}"]`);
        if (elv) elv.textContent = fmtShock(out.shocks[f.id], f);
      });
      const assetsEl = box.querySelector('[data-mac-assets]');
      if (assetsEl) {
        assetsEl.innerHTML = out.assets.map(a => {
          const dir = a.direction === 'up' ? 'up' : a.direction === 'down' ? 'down' : '';
          const ratio = Math.min(1, Math.abs(a.estPct) / 12);
          return `<div class="ml-asset-row"><span class="ml-a-name">${escapeHTML(a.label)}</span><span class="ml-bar ml-a-bar ${dir}" aria-hidden="true"><i style="--w:${ratio.toFixed(3)}"></i></span><span class="ml-a-num num ${dir}">${a.estPct > 0 ? '+' : ''}${a.estPct.toFixed(2)}%</span><span class="ml-a-driver">${a.topDriver && a.topDriver !== '—' ? '主因 ' + escapeHTML(a.topDriver) : '—'}</span></div>`;
        }).join('');
      }
      const lvl = box.querySelector('[data-mac-level]');
      if (lvl) lvl.textContent = `强度 ${out.intensity}/100（${out.level.label}）`;
    };
    box.addEventListener('input', (e) => {
      const r = e.target.closest('[data-mac-shock]');
      if (!r) return;
      shocks[r.getAttribute('data-mac-shock')] = Number(r.value) || 0;
      box.querySelectorAll('[data-mac-preset]').forEach(b => b.classList.remove('active'));
      paint();
    });
    box.addEventListener('click', (e) => {
      if (e.target.closest('[data-mac-reset]')) {
        shocks = {};
        ML.STRESS_FACTORS.forEach(f => {
          shocks[f.id] = 0;
          const inp = box.querySelector(`[data-mac-shock="${f.id}"]`);
          if (inp) inp.value = '0';
        });
        box.querySelectorAll('[data-mac-preset]').forEach(b => b.classList.remove('active'));
        paint();
        return;
      }
      const pb = e.target.closest('[data-mac-preset]');
      if (!pb) return;
      const p = ML.STRESS_PRESETS.find(x => x.id === pb.getAttribute('data-mac-preset'));
      if (!p) return;
      ML.STRESS_FACTORS.forEach(f => {
        shocks[f.id] = (p.shocks && typeof p.shocks[f.id] === 'number') ? p.shocks[f.id] : 0;
        const inp = box.querySelector(`[data-mac-shock="${f.id}"]`);
        if (inp) inp.value = String(shocks[f.id]);
      });
      box.querySelectorAll('[data-mac-preset]').forEach(b => b.classList.toggle('active', b === pb));
      paint();
    });
    paint();
  }

  function render() {
    if (!root || !built || !deps.getQuote) return;
    const qmap = {
      get: (sym) => { const q = deps.getQuote(sym); return q || undefined; },
    };
    const cn = MC.yieldCurve(qmap, 'cn');
    const us = MC.yieldCurve(qmap, 'us');
    renderCurve(els.curveCn, cn);
    renderCurve(els.curveUs, us);
    renderSpreads(us);
    renderMatrix(qmap);
    renderSignals(qmap);
    loadLiveMacro();
    loadAltIndices();
  }

  const onEnter = render;
  const patch = render;

  return { mount, onEnter, patch };
})();
