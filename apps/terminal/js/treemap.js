/* treemap.js —— squarify 布局 + canvas 渲染 + 缩放平移 + hover 浮层（自实现，不引 d3）
   说明：文档 5.3 给的简化两段切割版在 ~5000 块时纵横比失控（长条状不可读），
   这里按标准 squarify（Bruls 2000）实现同一接口 squarify(items,x,y,w,h)，
   仍为纯手写、无依赖，视觉与性能都达标。

   视口模型（支持滚轮缩放 / 拖拽平移，用户反馈小块看不清字）：
     屏幕 = (布局 - 偏移) × 缩放      sx = (lx - ox) * zoom
     布局 = 屏幕 / 缩放 + 偏移        lx = sx / zoom + ox
   zoom=1 时 ox=oy=0（贴边钳制）。缩放锚点是光标位置；拖拽超过阈值后抑制 click。
   拖拽为抓取语义（内容跟手，ox -= dx/z）；右键复位（dblclick 因单击即进详情而不可达）。 */

const Treemap = (() => {
  /* ---- 视口数学（纯函数，便于单测）----
     屏↔布局映射：sx = (lx - ox) * z，反演 lx = sx / z + ox。
     抓取语义（内容跟手）：拖右 dx>0 时内容右移，视口原点应 ox -= dx/z。
     之前写成 ox += dx/z，拖动方向整体反了（"推纸"而非"抓纸"）。 */
  function clamp(v, w, h) {
    v.zoom = Math.min(ZOOM_MAX, Math.max(1, v.zoom));
    const maxX = Math.max(0, w * (1 - 1 / v.zoom));
    const maxY = Math.max(0, h * (1 - 1 / v.zoom));
    v.ox = Math.min(maxX, Math.max(0, v.ox));
    v.oy = Math.min(maxY, Math.max(0, v.oy));
    return v;
  }

  // 以屏幕点 (px,py) 为锚缩放 factor 倍；锚点下的布局点在缩放前后保持在同一屏幕位置
  function applyZoom(v, px, py, factor, w, h) {
    const old = v.zoom;
    v.zoom = Math.min(ZOOM_MAX, Math.max(1, old * factor));
    if (v.zoom === old) return v;
    v.ox = px / old - px / v.zoom + v.ox;
    v.oy = py / old - py / v.zoom + v.oy;
    return clamp(v, w, h);
  }

  function applyPan(v, dx, dy, w, h) {
    v.ox -= dx / v.zoom;   // 抓取语义：跟手（此前 + 号方向相反）
    v.oy -= dy / v.zoom;
    return clamp(v, w, h);
  }

  const ZOOM_MAX = 12;

  // ---------- 布局 ----------
  function squarify(items, x, y, w, h) {
    const out = [];
    const list = items.filter(i => i.value > 0).sort((a, b) => b.value - a.value);
    if (!list.length || w <= 0 || h <= 0) return out;

    const total = list.reduce((s, i) => s + i.value, 0);
    const scale = (w * h) / total;           // value → 像素面积
    let idx = 0;
    let rx = x, ry = y, rw = w, rh = h;

    while (idx < list.length) {
      const shortSide = Math.min(rw, rh);
      if (shortSide <= 0) break;
      const row = [];
      let rowSum = 0;
      let bestRatio = Infinity;

      // 贪心往当前行加块，直到纵横比变差
      while (idx + row.length < list.length) {
        const v = list[idx + row.length].value;
        const nextSum = rowSum + v;
        const ratio = rowRatio(row.concat(v), nextSum, shortSide, scale);
        if (row.length && ratio > bestRatio) break;
        row.push(v);
        rowSum = nextSum;
        bestRatio = ratio;
      }

      // 铺这一行
      const thick = (rowSum * scale) / shortSide;
      let cur = 0;
      const horiz = rw >= rh;               // 长边水平 → 行竖着切（纵向条带）
      for (let k = 0; k < row.length; k++) {
        const cell = (row[k] * scale) / thick;
        const item = list[idx + k];
        if (horiz) out.push({ x: rx, y: ry + cur, w: thick, h: cell, item });
        else out.push({ x: rx + cur, y: ry, w: cell, h: thick, item });
        cur += cell;
      }
      idx += row.length;
      if (horiz) { rx += thick; rw -= thick; }
      else { ry += thick; rh -= thick; }
      if (rw <= 0.5 || rh <= 0.5) break;
    }
    return out;

    function rowRatio(vals, sum, side, sc) {
      const thickness = (sum * sc) / side;
      if (thickness <= 0) return Infinity;
      let worstR = 0;
      for (const v of vals) {
        const len = (v * sc) / thickness;
        const r = len > 0 ? Math.max(thickness / len, len / thickness) : Infinity;
        if (r > worstR) worstR = r;
      }
      return worstR;
    }
  }

  /* ---------- 分组布局（两级 squarify，2026-10-29 美股板块分组）----------
     Coinglass/finviz 式：先按组聚合市值把组当大块铺满画布（一级 squarify），
     再在每组内部对个股做二级 squarify。组矩形预留抬头（组名 + 加权涨幅）：
     组够大才留头，太小的组退化为无框平铺——块永远比框重要。
     GAP 是组间沟（露出画布底色）；一级布局前画布四周各出血 GAP/2，
     避免最外圈组框贴死画布边缘。无 group 字段的 items 落「其他」组。 */
  function groupedLayout(items, x, y, w, h) {
    const GAP = 3, HEADER_H = 15, HEADER_MIN_W = 64, HEADER_MIN_H = 52;
    const groups = new Map();
    for (const it of items) {
      if (!(it.value > 0)) continue;
      const g = it.group || '其他';
      let grp = groups.get(g);
      if (!grp) { grp = { name: g, items: [], value: 0 }; groups.set(g, grp); }
      grp.items.push(it);
      grp.value += it.value;
    }
    if (!groups.size || w <= 0 || h <= 0) return { cells: [], frames: [] };
    const garr = [...groups.values()].sort((a, b) => b.value - a.value);
    const cells = [], frames = [];
    for (const gr of squarify(garr, x + GAP / 2, y + GAP / 2, w - GAP, h - GAP)) {
      const g = gr.item;
      const gx = gr.x + GAP, gy = gr.y + GAP, gw = gr.w - GAP * 2, gh = gr.h - GAP * 2;
      const headH = (gw >= HEADER_MIN_W && gh >= HEADER_MIN_H) ? HEADER_H : 0;
      if (gw <= 2 || gh - headH <= 2) {   // 组太小放不下框：不留框不留头，直接铺
        cells.push(...squarify(g.items, gr.x, gr.y, gr.w, gr.h));
        continue;
      }
      frames.push({ x: gx, y: gy, w: gw, h: gh, name: g.name, headH });
      cells.push(...squarify(g.items, gx, gy + headH, gw, gh - headH));
    }
    return { cells, frames };
  }

  // ---------- 色阶 ----------
  function hexToRgb(hex) {
    const s = String(hex).trim().replace('#', '');
    const n = s.length === 3
      ? s.split('').map(c => c + c).join('')
      : s.slice(0, 6);
    const v = parseInt(n, 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  /* 颜色状态：红/绿 + **中性面/画布底也来自令牌**。
     2026-11 改造前中性面写死 #333、画布底写死 #0a0a0a —— 深空下没问题，
     日光模式（data-theme="daylight"）会画出一整块黑色画布（用户截图实锤）。 */
  let _cs = {
    up: [255, 92, 92], down: [46, 189, 133],
    neutral: [11, 17, 25], bg: '#0a0f17', dark: true,
  };
  let _csDirty = true;   // 脏标记：paint 不每帧读 getComputedStyle，仅首次与红绿切换时刷新
  const _lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  function refreshColors() {
    const st = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    const pick = (n) => ((body.getPropertyValue(n) || st.getPropertyValue(n) || '').trim());
    const up = pick('--up');
    const down = pick('--down');
    if (up) _cs.up = hexToRgb(up);
    if (down) _cs.down = hexToRgb(down);
    const neutral = pick('--heat-neutral') || pick('--bg-elevated');
    if (/^#[0-9a-f]{3,8}$/i.test(neutral)) _cs.neutral = hexToRgb(neutral);
    const bg = pick('--bg-card') || pick('--bg');
    if (bg) _cs.bg = bg;
    _cs.dark = _lum(hexToRgb(_cs.bg)) < 0.5;
    _csDirty = false;
  }

  /* 块面文字色：块本身可能是浅色（日光下的浅中性面），白字会糊。
     按块面亮度二选一，比"统一白字"多一行代码，换来两种模式都读得清。 */
  function inkOn(rgbArr, alpha) {
    const a = alpha === undefined ? 1 : alpha;
    return _lum(rgbArr) > 0.55
      ? `rgba(11,21,32,${a})`
      : `rgba(255,255,255,${a})`;
  }

  /* 涨跌幅 → 颜色（±3% 封顶，从中性面线性插值到涨/跌色）。
     pctRgb 是对外取色与块内文字色的共同来源，pctColor 只是它的 CSS 字符串形式。 */
  function pctRgb(pct) {
    if (pct === null || pct === undefined || isNaN(pct)) return _cs.neutral.slice();
    const t = Math.max(-3, Math.min(3, pct)) / 3;
    const to = t >= 0 ? _cs.up : _cs.down;
    const from = _cs.neutral;
    const a = Math.abs(t);
    return from.map((f, i) => Math.round(f + (to[i] - f) * a));
  }
  function pctColor(pct) {
    const c = pctRgb(pct);
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }

  /* 对外取色：图例要用与色块完全一致的颜色，否则图例就是骗人的。
     颜色脏标记在这里一并刷新——图例是低频调用，多一次 refreshColors 无所谓。 */
  function colorAt(pct) {
    if (_csDirty) refreshColors();
    return pctColor(pct);
  }

  /* ---- 颜色区间（与图例一一对应）----
     图例不只是"解释色阶"，它同时是筛选器：点某一区间就隐藏该区间的块。
     所以区间必须离散且稳定——不能像 TradingView 那样按当前数据自动算范围，
     否则点一下图例、颜色边界就跳了，用户点不到想要的那一段。
     分档以 ±3% 为界（与色阶封顶一致），中间按 1 个百分点切，两端为开区间。 */
  const PCT_BANDS = [
    { key: 'b0', label: '≤ -3%', lo: -Infinity, hi: -3, rep: -4 },
    { key: 'b1', label: '-3 ~ -2%', lo: -3, hi: -2, rep: -2.5 },
    { key: 'b2', label: '-2 ~ -1%', lo: -2, hi: -1, rep: -1.5 },
    { key: 'b3', label: '-1 ~ 0%', lo: -1, hi: 0, rep: -0.5 },
    { key: 'b4', label: '0 ~ +1%', lo: 0, hi: 1, rep: 0.5 },
    { key: 'b5', label: '+1 ~ +2%', lo: 1, hi: 2, rep: 1.5 },
    { key: 'b6', label: '+2 ~ +3%', lo: 2, hi: 3, rep: 2.5 },
    { key: 'b7', label: '≥ +3%', lo: 3, hi: Infinity, rep: 4 },
  ];

  /* 涨跌幅落在哪一档。null = 没有涨跌幅（停牌/缺数据），这类不参与区间筛选 */
  function bandOf(pct) {
    if (pct === null || pct === undefined || isNaN(pct)) return null;
    for (let i = 0; i < PCT_BANDS.length; i++) {
      const b = PCT_BANDS[i];
      if (pct >= b.lo && pct < b.hi) return i;
    }
    return null;
  }

  // ---------- 渲染 + 视口 ----------
  // items: [{ name, code, value(面积权重), pct, price, payload }]
  function create(canvas, { onClick, onViewportChange, onCursorChange, iconFor } = {}) {
    const ctx = canvas.getContext('2d', { alpha: false });
    let layout = [];
    let frames = [];       // 分组模式的组框（组名 + 抬头区），平铺模式恒为 []
    let data = [];
    let dpr = 1;
    let hoverIdx = -1;
    let cursorIdx = -1;   // 键盘游标所在格（读屏用户靠它定位，鼠标用户靠 hover）
    let rafId = 0;
    const view = { zoom: 1, ox: 0, oy: 0 };   // 偏移为"布局坐标原点"，向右下为正
    let dragged = false;

    const withRect = (fn) => {
      const rect = canvas.getBoundingClientRect();
      fn(rect.width, rect.height);
    };

    function resize() {
      const rect = canvas.getBoundingClientRect();
      // 板块不可见（display:none / hidden）时 rect 为 0：跳过，否则画布被打成 1×1、
      // 布局清空，回到该板块后黑屏/命中错位（要等下一次刷新才恢复）
      if (rect.width < 2 || rect.height < 2) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      withRect((w, h) => clamp(view, w, h));
      relayout();
    }

    let dropped = 0;   // 排布时被 <0.5px 剩余矩形丢弃的尾部标的数（UI 据此提示"另有 N 只"）
    function relayout() {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;   // 不可见时保留旧布局
      if (data.some(it => it.group)) {
        const r = groupedLayout(data, 0, 0, rect.width, rect.height);
        layout = r.cells;
        frames = r.frames;
      } else {
        layout = squarify(data, 0, 0, rect.width, rect.height);
        frames = [];
      }
      dropped = data.length - layout.length;
      draw();
    }

    function setData(items) {
      data = items.map(it => Object.assign({}, it, { value: Math.max(it.value || 0, 0.0001) }));
      hoverIdx = -1;      // 重排后 layout 已变，旧 hover 会把白框画在别的票上
      cursorIdx = -1;     // 同理：键盘游标也不能留在旧位置
      // 取消上一批数据中尚未开始的排队加载，保留已加载/加载中/失败缓存
      for (let i = 0; i < loadQueue.length; i++) {
        const u = loadQueue[i];
        const e = imgCache.get(u);
        if (e && e.status === 'queued') imgCache.delete(u);
      }
      loadQueue = [];
      relayout();
    }

    // LOGO 懒加载队列：仅对当前可见且尺寸足够展示 LOGO 的块按面积降序并发限流加载（≤8）
    const imgCache = new Map();
    const IMG_CACHE_MAX = 1500;
    const ICON_MAX_CONCURRENT = 8;
    let loadQueue = [];
    let inFlight = 0;

    function requestIcon(item, area) {
      if (!iconFor || typeof Image !== 'function') return null;
      const url = iconFor(item);
      if (!url) return null;
      const existing = imgCache.get(url);
      if (existing) {
        if (existing.status === 'ok') return existing.img;
        if (existing.status === 'queued' && (area || 0) > existing.area) existing.area = area || 0;
        return null;
      }
      if (imgCache.size >= IMG_CACHE_MAX) {
        const oldestKey = imgCache.keys().next().value;
        if (oldestKey !== undefined) imgCache.delete(oldestKey);
      }
      imgCache.set(url, { status: 'queued', img: null, area: area || 0 });
      loadQueue.push(url);
      return null;
    }

    function drainIconQueue() {
      while (inFlight < ICON_MAX_CONCURRENT && loadQueue.length) {
        let bestIdx = 0;
        let bestArea = -1;
        for (let i = 0; i < loadQueue.length; i++) {
          const e = imgCache.get(loadQueue[i]);
          const a = e ? e.area : -1;
          if (a > bestArea) { bestArea = a; bestIdx = i; }
        }
        const url = loadQueue.splice(bestIdx, 1)[0];
        const entry = imgCache.get(url);
        if (!entry || entry.status !== 'queued') continue;
        entry.status = 'loading';
        inFlight++;
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          inFlight = Math.max(0, inFlight - 1);
          if (img.naturalWidth > 0) {
            entry.status = 'ok';
            entry.img = img;
            draw();
          } else {
            entry.status = 'fail';
            entry.img = null;
          }
          drainIconQueue();
        };
        img.onerror = () => {
          inFlight = Math.max(0, inFlight - 1);
          entry.status = 'fail';
          entry.img = null;
          drainIconQueue();
        };
        img.src = url;
      }
    }

    function containRect(bx, by, bw, bh, nw, nh) {
      const ratio = nw / nh;
      let dw, dh;
      if (ratio >= 1) { dw = bw; dh = bw / ratio; }
      else { dh = bh; dw = bh * ratio; }
      return { dx: bx + (bw - dw) / 2, dy: by + (bh - dh) / 2, dw, dh };
    }

    function drawLogoBadge(g, img, x, y, size, isCrypto) {
      if (!img || !(img.naturalWidth > 0) || !(img.naturalHeight > 0)) return;
      const isSvg = /--big\.svg/i.test(img.src || '');
      const isFullBleed = isCrypto || isSvg;
      if (isFullBleed) {
        const cx = x + size / 2;
        const cy = y + size / 2;
        const rad = size / 2;
        g.save();
        g.beginPath();
        g.arc(cx, cy, rad, 0, Math.PI * 2);
        g.closePath();
        g.clip();
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        if (isSvg) {
          g.drawImage(img, x, y, size, size);
        } else {
          const c = containRect(x, y, size, size, img.naturalWidth, img.naturalHeight);
          g.drawImage(img, c.dx, c.dy, c.dw, c.dh);
        }
        g.restore();
        g.save();
        g.beginPath();
        g.arc(cx, cy, rad - 0.5, 0, Math.PI * 2);
        g.strokeStyle = _cs.dark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.12)';
        g.lineWidth = 1;
        g.stroke();
        g.restore();
        return;
      }
      const r = Math.max(2, Math.min(6, Math.round(size * 0.22)));
      g.save();
      roundRectPath(g, x, y, size, size, r);
      g.fillStyle = 'rgba(255,255,255,0.94)';
      g.fill();
      g.clip();
      const pad = Math.max(1.5, size * 0.1);
      const c = containRect(x + pad, y + pad, size - pad * 2, size - pad * 2, img.naturalWidth, img.naturalHeight);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, c.dx, c.dy, c.dw, c.dh);
      g.restore();
      g.save();
      roundRectPath(g, x + 0.5, y + 0.5, size - 1, size - 1, r);
      g.strokeStyle = 'rgba(0,0,0,0.14)';
      g.lineWidth = 1;
      g.stroke();
      g.restore();
    }

    // 刷新只换色换价、不重排（文档要求"只换色不闪白"）
    // rows: [{ code, price, changePct }] —— 顺带更新 price 与 payload，否则浮层/点击会一直用 30s 前的数据
    function updatePct(rows) {
      const map = {};
      (rows || []).forEach(r => { if (r && r.code) map[r.code] = r; });
      layout.forEach(cell => {
        const r = map[cell.item.code];
        if (!r) return;
        if (r.changePct !== undefined) cell.item.pct = r.changePct;
        if (r.price !== undefined) cell.item.price = r.price;
        if (cell.item.payload) {
          if (r.changePct !== undefined) cell.item.payload.changePct = r.changePct;
          if (r.price !== undefined) cell.item.payload.price = r.price;
        }
      });
      draw();
    }

    function resetView() {
      view.zoom = 1; view.ox = 0; view.oy = 0;
      canvas.style.cursor = 'default';
      draw();
      if (onViewportChange) onViewportChange(view);
    }

    function zoomAt(px, py, factor) {
      withRect((w, h) => applyZoom(view, px, py, factor, w, h));
      canvas.style.cursor = view.zoom > 1 ? 'grab' : 'default';   // 缩回 ×1 后不该还是"可抓取"态
      draw();
      if (onViewportChange) onViewportChange(view);
    }

    function panBy(dx, dy) {
      withRect((w, h) => applyPan(view, dx, dy, w, h));
      draw();
      if (onViewportChange) onViewportChange(view);
    }

    function draw() {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        paint();
      });
    }

    function paint() {
      if (_csDirty) refreshColors();   // 仅脏时读计算样式（hover 60fps 下不再每帧强制样式重算）
      ctx.save();
      ctx.scale(dpr, dpr);
      const rect = canvas.getBoundingClientRect();
      const W = rect.width, H = rect.height;
      ctx.fillStyle = _cs.bg;
      ctx.fillRect(0, 0, W, H);

      const z = view.zoom;

      /* ---- 分组模式：组框 + 组名 + 市值加权涨幅 ----
         加权涨幅每次 paint 由格子现值重算——updatePct 只换色不重排时，
         组头的数字必须跟着格子一起活，不能冻在布局那一刻。
         抬头条固定 15px 屏幕高：格子区从布局坐标 headH(=15) 起铺，屏幕上起始 ≥15px，
         任何缩放下抬头都不会压到格子。 */
      if (frames.length) {
        const agg = {};
        for (const c of layout) {
          const gname = c.item.group || '其他';
          const a = agg[gname] || (agg[gname] = { v: 0, pv: 0 });
          a.v += c.item.value;
          const p = c.item.pct;
          if (typeof p === 'number' && !isNaN(p)) a.pv += p * c.item.value;
        }
        for (const f of frames) {
          const sx = (f.x - view.ox) * z, sy = (f.y - view.oy) * z;
          const sw = f.w * z, sh = f.h * z;
          if (sx + sw < 0 || sy + sh < 0 || sx > W || sy > H) continue;
          if (f.headH > 0) {
            ctx.fillStyle = _cs.dark ? 'rgba(255,255,255,0.06)' : 'rgba(10,20,32,0.06)';
            ctx.fillRect(sx, sy, sw, 15);
          }
          ctx.strokeStyle = _cs.dark ? 'rgba(255,255,255,0.10)' : 'rgba(10,20,32,0.12)';
          ctx.lineWidth = 1;
          ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
          if (f.headH > 0 && sw >= 70) {
            ctx.font = '600 10px -apple-system, "PingFang SC", sans-serif';
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'left';
            ctx.fillStyle = _cs.dark ? 'rgba(255,255,255,0.78)' : 'rgba(11,21,32,0.72)';
            ctx.fillText(fitText(ctx, f.name, sw - 58), sx + 5, sy + 8);
            const a = agg[f.name];
            const pct = a && a.v ? a.pv / a.v : null;
            if (pct !== null) {
              const t = pct >= 0 ? _cs.up : _cs.down;
              ctx.textAlign = 'right';
              ctx.fillStyle = `rgb(${t[0]},${t[1]},${t[2]})`;
              ctx.fillText((pct > 0 ? '+' : '') + pct.toFixed(2) + '%', sx + sw - 5, sy + 8);
            }
          }
        }
      }

      for (let i = 0; i < layout.length; i++) {
        const c = layout[i];
        const sx = (c.x - view.ox) * z, sy = (c.y - view.oy) * z;
        const sw = c.w * z, sh = c.h * z;
        // 视口裁剪：放大后绝大多数块在屏外，直接跳过
        if (sx + sw < 0 || sy + sh < 0 || sx > W || sy > H) continue;
        const w = Math.max(0, sw - 1), h = Math.max(0, sh - 1);
        if (w < 0.7 || h < 0.7) continue;
        const tileRgb = pctRgb(c.item.pct);
        ctx.fillStyle = `rgb(${tileRgb[0]},${tileRgb[1]},${tileRgb[2]})`;
        // 2px 圆角（密集排布），太小的块直接矩形省算力
        if (w > 8 && h > 8) roundRect(ctx, sx, sy, w, h, 2);
        else ctx.fillRect(sx, sy, w, h);

        if (i === hoverIdx) {
          ctx.fillStyle = _cs.dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.05)';
          if (w > 8 && h > 8) roundRect(ctx, sx, sy, w, h, 2);
          else ctx.fillRect(sx, sy, w, h);
          ctx.strokeStyle = inkOn(tileRgb, 0.88);
          ctx.lineWidth = 1.5;
          ctx.strokeRect(sx + 0.75, sy + 0.75, w - 1.5, h - 1.5);
        }
        // 键盘游标：双线环（外白内黑），任何底色上都看得见
        if (i === cursorIdx) {
          ctx.strokeStyle = 'rgba(0,0,0,0.9)';
          ctx.lineWidth = 3;
          ctx.strokeRect(sx + 1.5, sy + 1.5, w - 3, h - 3);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(sx + 1.5, sy + 1.5, w - 3, h - 3);
        }

        /* ---- 文字（TradingView 风格）：居中 + 字号随块面连续自适应，三级降级 ----
           两行（名称+涨幅）→ 一行（名称）→ 仅涨幅数字；块面小于 13px 才退为纯色块。
           字号由块的短边决定而非全局常量：大块大字、小块小字，缩小也有信息量。 */
        const base = Math.min(w, h);
        if (base < 13) continue;
        const item = c.item;
        const pctTxt = item.pct === null || item.pct === undefined || isNaN(item.pct) ? '--'
          : (item.pct > 0 ? '+': '') + item.pct.toFixed(2) + '%';
        const cx = sx + w / 2, cy = sy + h / 2;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const isCrypto = !!(item.payload && item.payload.market === 'crypto');
        const icon = (iconFor && w >= 56 && h >= 24) ? requestIcon(item, w * h) : null;

        const HEAT_UI_FONT = '"Segoe UI Variable Text", "Inter", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
        // 一级A（大块）：纵向堆叠（LOGO 居上 + 名称居中 + 涨跌幅居下）
        if (icon && w >= 66 && h >= 68) {
          const sTop = Math.max(10, Math.min(base * 0.16, 26));
          const spTop = Math.max(9, Math.round(sTop * 0.78));
          const iconSz = Math.round(Math.max(18, Math.min(34, Math.min(w * 0.28, h * 0.30))));
          const gap1 = Math.max(4, Math.round(sTop * 0.30));
          const gap2 = Math.max(3, Math.round(sTop * 0.22));
          const blockH = iconSz + gap1 + sTop + gap2 + spTop;
          if (blockH <= h - 8) {
            const topY = cy - blockH / 2;
            drawLogoBadge(ctx, icon, cx - iconSz / 2, topY, iconSz, isCrypto);
            ctx.font = `600 ${sTop}px ${HEAT_UI_FONT}`;
            ctx.fillStyle = inkOn(tileRgb, 0.96);
            ctx.fillText(fitText(ctx, item.name, w - 10), cx, topY + iconSz + gap1 + sTop * 0.52);
            ctx.fillStyle = inkOn(tileRgb, 0.86);
            ctx.font = `500 ${spTop}px ${HEAT_UI_FONT}`;
            ctx.fillText(pctTxt, cx, topY + iconSz + gap1 + sTop + gap2 + spTop * 0.5);
            continue;
          }
        }

        // 一级B（中块）：两行（首行 LOGO+名称 横排居中，次行涨跌幅），字号受宽高双重约束
        let s = Math.max(9, Math.min(base * 0.17, 24));
        const sp = Math.max(8, Math.round(s * 0.82));
        if (w >= 44 && h >= s * 2.55) {
          ctx.font = `600 ${s}px ${HEAT_UI_FONT}`;
          ctx.fillStyle = inkOn(tileRgb, 0.96);
          if (icon && w >= 64 && h >= 40) {
            const iconSz = Math.round(Math.max(14, Math.min(20, s * 1.15, h * 0.36)));
            const gap = 4;
            const name = fitText(ctx, item.name, Math.max(18, w - 10 - iconSz - gap));
            const nameW = ctx.measureText(name).width;
            const totalW = iconSz + gap + nameW;
            const ix = cx - totalW / 2;
            const row1Y = cy - sp * 0.62;
            drawLogoBadge(ctx, icon, ix, row1Y - iconSz / 2, iconSz, isCrypto);
            // 名称必须改左对齐：textAlign 仍是 center 时名称会压在 logo 上
            ctx.textAlign = 'left';
            ctx.fillText(name, ix + iconSz + gap, row1Y);
            ctx.textAlign = 'center';
          } else {
            const name = fitText(ctx, item.name, w - 10);
            ctx.fillText(name, cx, cy - s * 0.62);
          }
          ctx.fillStyle = inkOn(tileRgb, 0.86);
          ctx.font = `500 ${sp}px ${HEAT_UI_FONT}`;
          ctx.fillText(pctTxt, cx, cy + s * 0.68);
          continue;
        }

        // 二级（紧凑单行）：宽度与高度够时带小号 LOGO + 名称
        const s1 = Math.max(8, Math.min(base * 0.34, 15));
        if (w >= 34 && h >= s1 + 3) {
          ctx.fillStyle = inkOn(tileRgb, 0.94);
          ctx.font = `500 ${s1}px ${HEAT_UI_FONT}`;
          if (icon && w >= 56 && h >= 24) {
            const iconSz = Math.min(14, Math.max(12, Math.floor(h * 0.58)));
            const gap = 4;
            const name = fitText(ctx, item.name, Math.max(18, w - 8 - iconSz - gap));
            const nameW = ctx.measureText(name).width;
            const ix = cx - (iconSz + gap + nameW) / 2;
            drawLogoBadge(ctx, icon, ix, cy - iconSz / 2, iconSz, isCrypto);
            ctx.textAlign = 'left';
            ctx.fillText(name, ix + iconSz + gap, cy);
            ctx.textAlign = 'center';
          } else {
            ctx.fillText(fitText(ctx, item.name, w - 5), cx, cy);
          }
          continue;
        }

        // 三级：只放得下一个数字——画涨幅（比名称信息量大），8px 是可辨认下限
        if (w >= 28 && h >= 11) {
          ctx.fillStyle = inkOn(tileRgb, 0.88);
          ctx.font = `500 9px ${HEAT_UI_FONT}`;
          ctx.fillText(pctTxt, cx, cy);
        }
      }
      ctx.restore();
      drainIconQueue();
    }

    function roundRectPath(g, x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      g.beginPath();
      g.moveTo(x + rr, y);
      g.arcTo(x + w, y, x + w, y + h, rr);
      g.arcTo(x + w, y + h, x, y + h, rr);
      g.arcTo(x, y + h, x, y, rr);
      g.arcTo(x, y, x + w, y, rr);
      g.closePath();
    }

    function roundRect(g, x, y, w, h, r) {
      roundRectPath(g, x, y, w, h, r);
      g.fill();
    }

    function fitText(g, text, maxW) {
      if (g.measureText(text).width <= maxW) return text;
      let s = text;
      while (s.length > 1 && g.measureText(s + '…').width > maxW) s = s.slice(0, -1);
      return s + '…';
    }

    // 命中测试：屏幕坐标 → 布局坐标（缩放拖拽后仍然正确）
    function hitTest(px, py) {
      const lx = px / view.zoom + view.ox;
      const ly = py / view.zoom + view.oy;
      for (let i = 0; i < layout.length; i++) {
        const c = layout[i];
        if (lx >= c.x && lx <= c.x + c.w && ly >= c.y && ly <= c.y + c.h) return i;
      }
      return -1;
    }

    function setHover(i) {
      if (i === hoverIdx) return;
      hoverIdx = i;
      draw();
    }

    /* ---- 键盘游标（2026-10-22 无障碍修）----
       canvas 对读屏和纯键盘用户等于不存在：全市场涨跌分布是本站核心视图，
       盲人和键盘用户却完全拿不到。现在 canvas 可聚焦，方向键在块之间移动，
       当前块由 app.js 用 aria-live 播报（名称 + 涨跌幅 + 方向）。 */
    function setCursor(i) {
      const next = (i >= 0 && i < layout.length) ? i : -1;
      if (next === cursorIdx) return cursorIdx;
      cursorIdx = next;
      draw();
      if (onCursorChange) {
        const cell = cursorIdx >= 0 ? layout[cursorIdx] : null;
        onCursorChange(cell ? cell.item : null, cursorIdx);
      }
      return cursorIdx;
    }

    /* 空间导航：找指定方向上"最近"的块。
       横向移动优先同行（偏离方向惩罚更大），纵向移动优先同列。 */
    function moveCursor(dx, dy) {
      if (!layout.length) return -1;
      if (cursorIdx < 0) return setCursor(0);
      const cur = layout[cursorIdx];
      const curCx = cur.x + cur.w / 2, curCy = cur.y + cur.h / 2;
      let best = -1, bestScore = Infinity;
      for (let i = 0; i < layout.length; i++) {
        if (i === cursorIdx) continue;
        const c = layout[i];
        const ccx = c.x + c.w / 2, ccy = c.y + c.h / 2;
        const ddx = ccx - curCx, ddy = ccy - curCy;
        if (dx > 0 && ddx <= 0) continue;
        if (dx < 0 && ddx >= 0) continue;
        if (dy > 0 && ddy <= 0) continue;
        if (dy < 0 && ddy >= 0) continue;
        const along = dx ? Math.abs(ddx) : Math.abs(ddy);
        const across = dx ? Math.abs(ddy) : Math.abs(ddx);
        const score = along + across * 2;
        if (score < bestScore) { bestScore = score; best = i; }
      }
      if (best < 0) return cursorIdx;   // 那个方向没有块了：留在原地
      return setCursor(best);
    }

    // 键盘缩放：以画布中心为锚（鼠标是光标位置，键盘没有光标）
    function zoomBy(factor) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      zoomAt(rect.width / 2, rect.height / 2, factor);
    }

    /* canvas 的键盘操作：←→↑↓ 移动游标、+/- 缩放、Home 复位、回车进详情 */
    canvas.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (k === 'ArrowRight') { e.preventDefault(); moveCursor(1, 0); }
      else if (k === 'ArrowLeft') { e.preventDefault(); moveCursor(-1, 0); }
      else if (k === 'ArrowDown') { e.preventDefault(); moveCursor(0, 1); }
      else if (k === 'ArrowUp') { e.preventDefault(); moveCursor(0, -1); }
      else if (k === '+' || k === '=') { e.preventDefault(); zoomBy(1.35); }
      else if (k === '-' || k === '_') { e.preventDefault(); zoomBy(1 / 1.35); }
      else if (k === 'Home') { e.preventDefault(); resetView(); setCursor(0); }
      else if (k === 'Enter' || k === ' ') {
        e.preventDefault();
        if (cursorIdx >= 0 && onClick) onClick(layout[cursorIdx].item);
      }
    });

    /* ---- 交互：滚轮缩放 / 拖拽平移 / 右键复位 / 触屏单指拖 + 双指捏合 ---- */
    canvas.addEventListener('wheel', (e) => {
      const factor = Math.exp(-e.deltaY * 0.0016);
      // 已是最小倍率再往下滚：不吞事件，放行页面滚动（否则光标悬在图上页面滚不动）
      if (view.zoom <= 1 && factor < 1) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor);
    }, { passive: false });

    let pan = null;      // { x, y }   上一个采样点
    let panStart = null; // { x, y }   按下起点（阈值按累计位移算，慢拖不误触 click）
    canvas.addEventListener('mousedown', (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      pan = { x, y };
      panStart = { x, y };
      dragged = false;
      canvas.style.cursor = 'grabbing';
      // 指针捕获：把后续 mousemove/mouseup 钉在 canvas 上。裸 window 监听时，拖出浏览器
      // 窗口外松开 mouseup 会丢——pan 永不清空，热力图跟着无按键的鼠标平移、且 dragged
      // 卡 true 把点击全吞掉。捕获后窗口外的 mouseup 也会派发到 canvas（再冒泡到 window）。
      if (canvas.setPointerCapture && e.pointerId !== undefined) {
        try { canvas.setPointerCapture(e.pointerId); } catch { /* 鼠标已抬起的边缘态，忽略 */ }
      }
    });
    window.addEventListener('mousemove', (e) => {
      if (!pan) return;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const dx = mx - pan.x, dy = my - pan.y;
      // 阈值按"自按下起的累计位移"：按单次 move 增量算，20 次 ×3px 的慢拖永远不会触发平移，
      // 且松手后 click 不被抑制 → 误开详情
      if (!dragged && Math.abs(mx - panStart.x) + Math.abs(my - panStart.y) > 4) {
        dragged = true;
        pan = { x: mx, y: my };   // 越过阈值那一刻重置基准，避免第一跳跳动
      }
      if (dragged && (dx || dy)) panBy(dx, dy);
      pan = { x: mx, y: my };
    });
    window.addEventListener('mouseup', () => {
      pan = null;
      canvas.style.cursor = view.zoom > 1 ? 'grab' : 'default';
    });

    // 复位：右键（桌面）。原 dblclick 实际不可达——单击色块立刻切详情、热力图区被隐藏，
    // 第二次点击落不到 canvas 上；触屏/习惯按钮的用户走"复位 ×N"按钮。
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      resetView();
    });

    canvas.addEventListener('click', (e) => {
      if (dragged) { dragged = false; return; }   // 拖拽结束不算点击
      const rect = canvas.getBoundingClientRect();
      const i = hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (i >= 0 && onClick) onClick(layout[i].item);
    });

    // 触屏：单指平移（350ms 长按浮层逻辑由外部绑定），双指捏合缩放
    let touch = null;
    const tpos = (t, r) => ({ x: t.clientX - r.left, y: t.clientY - r.top });
    canvas.addEventListener('touchstart', (e) => {
      const r = canvas.getBoundingClientRect();
      if (e.touches.length === 1) {
        const p = tpos(e.touches[0], r);
        touch = { mode: 'pan', x: p.x, y: p.y, sx: p.x, sy: p.y, dist: 0 };
        dragged = false;
      } else if (e.touches.length === 2) {
        const [a, b] = e.touches;
        const mp = tpos({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }, r);
        touch = {
          mode: 'pinch',
          dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
          mx: mp.x, my: mp.y,
        };
        dragged = false;
      }
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
      if (!touch) return;
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      if (touch.mode === 'pan' && e.touches.length === 1) {
        const p = tpos(e.touches[0], r);
        const dx = p.x - touch.x, dy = p.y - touch.y;
        if (!dragged && Math.abs(p.x - touch.sx) + Math.abs(p.y - touch.sy) > 4) {
          dragged = true;
          touch.x = p.x; touch.y = p.y;
        }
        if (dragged && (dx || dy)) panBy(dx, dy);
        touch.x = p.x; touch.y = p.y;
      } else if (touch.mode === 'pinch' && e.touches.length === 2) {
        const [a, b] = e.touches;
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (touch.dist > 0) {
          const mp = tpos({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }, r);
          zoomAt(mp.x, mp.y, dist / touch.dist);
        }
        touch.dist = dist;
      }
    }, { passive: false });
    canvas.addEventListener('touchend', (e) => {
      if (!touch) return;
      // 捏合后抬起一指：剩余手指无缝转为单指平移（原实现直接清状态，手势整体死亡）
      if (touch.mode === 'pinch' && e.touches.length === 1) {
        const r = canvas.getBoundingClientRect();
        const p = tpos(e.touches[0], r);
        touch = { mode: 'pan', x: p.x, y: p.y, sx: p.x, sy: p.y, dist: 0 };
      } else if (e.touches.length === 0) {
        touch = null;
      }
    });

    return {
      setData, updatePct, resize, draw, redraw: () => draw(), hitTest, setHover,
      resetView, zoomAt,
      // 键盘游标：←→↑↓ 移动、Home 复位、+/- 缩放（app.js 用 onCursorChange 播报）
      setCursor, moveCursor, zoomBy,
      get cursorIndex() { return cursorIdx; },
      get cursorItem() { return cursorIdx >= 0 ? layout[cursorIdx].item : null; },
      get zoomLevel() { return view.zoom; },
      get isDragged() { return dragged; },
      cellAt(i) { return layout[i]; },
      get count() { return layout.length; },
      get droppedCount() { return dropped; },   // 剩余矩形 <0.5px 被丢的尾部标的数
    };
  }

  return { create, squarify, groupedLayout, pctColor, pctRgb, refreshColors, colorAt, PCT_BANDS, bandOf,
    // 视口纯函数（单测用）：语义见文件头注释
    viewport: { clamp, applyZoom, applyPan, ZOOM_MAX } };
})();

window.Treemap = Treemap;
