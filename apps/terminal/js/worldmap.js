/* worldmap.js —— 平面世界地图（事件页 + 首页大地图多实例共用）
   底图投影与"跨 180° 经线"的切割交给 d3-geo（本地 vendor，无运行时 CDN）：
   geoEquirectangular 负责投影，geoPath 默认的 clipAntimeridian 在 ±180° 处
   把跨线几何切开，球面绕序决定哪一侧是多边形内部——孔洞天然正确。
   视觉与主题对齐：支持叠加全球金融中心实时涨跌徽标（hubs 层）+ 事件聚类点。
   交互：拖拽平移、滚轮缩放（围绕指针）、点击金融中心进 K 线、点击事件点/聚合簇、点击陆地看国家。
   动画：rAF 单循环只服务选中脉冲与相机平移，静止即停。 */

window.WorldMapView = (() => {
  const W = 360, H = 180;                       // 世界坐标域
  const escapeHTML = window.U.escapeHTML;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 唯一投影口径 ----------
     世界坐标 = 等距圆柱：x = lng + 180 (W/2)，y = 90 − lat (H/2 − lat)。
     底图（d3Proj/buildLandPath）与事件点（project）必须共用这一口径。 */
  const wx = lng => lng + W / 2;
  const wy = lat => H / 2 - lat;

  let topoCache = null;

  function loadTopo() {
    if (!topoCache) {
      topoCache = fetch('assets/globe/countries-110m.json')
        .then(r => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .catch(e => { topoCache = null; throw e; });
    }
    return topoCache;
  }

  /* ---------- 几何：Feature[] → 世界坐标 Path2D ---------- */

  function d3Proj() {
    return window.d3.geoEquirectangular()
      .scale(180 / Math.PI)
      .translate([W / 2, H / 2]);
  }

  function buildLandPath(features) {
    if (!window.d3 || !window.d3.geoPath || !window.d3.geoEquirectangular) return null;
    const path = new Path2D();
    let rings = 0, sample = null, nan = 0;
    const ok = (x, y) => {
      if (Number.isFinite(x) && Number.isFinite(y)) return true;
      nan++;
      return false;
    };
    const sink = {
      beginPath() {},
      moveTo(x, y) {
        if (!ok(x, y)) return;
        path.moveTo(x, y);
        if (!sample) sample = [Math.round(x), Math.round(y)];
      },
      lineTo(x, y) { if (ok(x, y)) path.lineTo(x, y); },
      closePath() { path.closePath(); rings++; },
      arc() {},
    };
    window.d3.geoPath(d3Proj(), sink)({ type: 'FeatureCollection', features: features || [] });
    return rings ? { path, rings, sample, nan } : null;
  }

  function bucketForZoomAt(z) {
    if (z < 1.5) return 10;
    if (z < 2.6) return 6;
    if (z < 5) return 3;
    return 0;
  }

  function wrapSx(sxRaw, span, cw) {
    return ((sxRaw - cw / 2) % span + span * 1.5) % span - span / 2 + cw / 2;
  }

  function clampTyVal(ty, ch, s) {
    const worldH = H * s;
    if (worldH >= ch) return clamp(ty, ch - worldH, 0);
    return (ch - worldH) / 2;
  }

  function clampTxVal(tx, cw, s) {
    const span = W * s;
    if (span <= cw) return (cw - span) / 2;
    return clamp(tx, cw - span, 0);
  }

  function featureAt(features, lng, lat) {
    if (!features || !window.d3 || !window.d3.geoContains) return null;
    for (const f of features) {
      if (window.d3.geoContains(f, [lng, lat])) {
        return { id: f.id != null ? String(f.id) : null, name: (f.properties && f.properties.name) || null };
      }
    }
    return null;
  }

  function selectVisibleHubs(hubs, canvasWidth) {
    if (!Array.isArray(hubs) || !hubs.length) return [];
    if (canvasWidth > 0 && canvasWidth < 520) {
      const core = hubs.filter(h => h && h.core);
      if (core.length) return core.map(h => Object.assign({}, h, { ox: 0, oy: 0 }));
    }
    return hubs;
  }

  function createInstance() {
    let container = null, canvas = null, ctx = null, tip = null;
    let hooks = {};
    let land = null;
    let landFeatures = null;
    let events = [], clusters = [], hubs = [];
    let hubRects = [];
    let bucket = 10;
    let selected = null, hover = null, hoverHub = null;
    let fit = 1, view = { s: 1, tx: 0, ty: 0 };
    let dpr = 1, raf = 0, pulseT0 = 0, camAnim = null;
    let drag = null, pinch = null, ready = false, failed = false;
    let resizeBound = null;
    let themeColors = {
      fontMono: 'monospace',
      accentRgb: '79,158,255',
      ocean: '#0a0c0f',
      landFill: 'rgba(139,158,182,0.32)',
      landStroke: 'rgba(255,255,255,0.10)',
      grid: 'rgba(255,255,255,0.035)',
      pillBg: 'rgba(13,13,13,0.90)',
      pillBorder: 'rgba(255,255,255,0.22)',
      text: '#ECECEC',
      up: '#F25C66',
      down: '#26C281',
      flat: '#9A9A9A',
    };

    const layers = { grid: true, points: true, hubs: true, selection: true };

    function readTheme() {
      try {
        const cs = getComputedStyle(document.body);
        const rootCs = getComputedStyle(document.documentElement);
        const isLight = document.documentElement.dataset.theme === 'daylight';
        themeColors = {
          fontMono: cs.getPropertyValue('--font-mono').trim() || 'monospace',
          accentRgb: cs.getPropertyValue('--accent-rgb').trim() || '79,158,255',
          ocean: isLight ? '#ECECE8' : '#0a0c0f',
          landFill: isLight ? 'rgba(100,116,139,0.28)' : 'rgba(139,158,182,0.32)',
          landStroke: isLight ? 'rgba(15,23,42,0.14)' : 'rgba(255,255,255,0.10)',
          grid: isLight ? 'rgba(15,23,42,0.05)' : 'rgba(255,255,255,0.035)',
          pillBg: isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,13,13,0.92)',
          pillBorder: isLight ? 'rgba(15,23,42,0.22)' : 'rgba(255,255,255,0.22)',
          text: rootCs.getPropertyValue('--text').trim() || (isLight ? '#161616' : '#ECECEC'),
          up: rootCs.getPropertyValue('--up-text').trim() || '#F25C66',
          down: rootCs.getPropertyValue('--down-text').trim() || '#26C281',
          flat: rootCs.getPropertyValue('--text-tertiary').trim() || '#9A9A9A',
        };
      } catch { /* ignore */ }
    }

    function bucketForZoom() { return bucketForZoomAt(view.s / fit); }

    function regroup() {
      const prev = bucket;
      bucket = bucketForZoom();
      clusters = window.Events.cluster(events, bucket);
      clusters.forEach(c => {
        c.r = 3.6 + 1.7 * Math.min(4, Math.log2(c.count || 1));
      });
      return prev !== bucket;
    }

    function project() {
      const span = W * view.s;
      const cw = canvas.width / dpr;
      clusters.forEach(c => {
        c.sx = wrapSx(wx(c.lng) * view.s + view.tx, span, cw);
        c.sy = wy(c.lat) * view.s + view.ty;
      });
    }

    function clampTy(ty) {
      return clampTyVal(ty, container ? container.clientHeight : 0, view.s);
    }

    function baseScale() {
      return container ? container.clientWidth / W : 1;
    }

    function clampTx(tx) {
      return clampTxVal(tx, container ? container.clientWidth : 0, view.s);
    }

    function resize() {
      if (!canvas || !container) return;
      const cw = container.clientWidth, ch = container.clientHeight;
      if (!cw || !ch) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
      const prevFit = fit;
      fit = baseScale();
      if (ready) {
        if (Math.abs(view.s - prevFit) < 0.01) {
          view.s = fit;
          view.tx = 0;
          view.ty = clampTyVal(0, ch, view.s);
        } else {
          view.s = Math.max(view.s, fit);
          view.tx = clampTx(view.tx);
          view.ty = clampTy(view.ty);
        }
        regroup();
      }
      repaintNow();
    }

    function fitView() {
      if (!container) return;
      const ch = container.clientHeight;
      fit = baseScale();
      view.s = fit;
      view.tx = 0;
      view.ty = clampTyVal(0, ch, view.s);
    }

    function setCenter(wxp, wyp, targetS, animate) {
      const cw = container.clientWidth, ch = container.clientHeight;
      const s = clamp(targetS || view.s, fit, fit * 18);
      const to = { s, tx: clampTxVal(cw / 2 - wxp * s, cw, s), ty: clampTyVal(ch / 2 - wyp * s, ch, s) };
      if (!animate || reduceMotion()) {
        view = to; camAnim = null; regroup(); repaintNow(); return;
      }
      camAnim = { from: Object.assign({}, view), to, t0: performance.now(), dur: 500 };
      schedule();
    }

    function drawGrid(x0, x1, y0, y1) {
      ctx.strokeStyle = themeColors.grid;
      ctx.lineWidth = 1 / view.s;
      ctx.beginPath();
      for (let x = Math.ceil(x0 / 30) * 30; x <= x1; x += 30) {
        ctx.moveTo(x, y0); ctx.lineTo(x, y1);
      }
      for (let y = Math.ceil(y0 / 30) * 30; y <= y1; y += 30) {
        ctx.moveTo(x0, y); ctx.lineTo(x1, y);
      }
      ctx.stroke();
    }

    function drawPoint(c, t) {
      ctx.beginPath();
      ctx.arc(c.sx, c.sy, c.r, 0, Math.PI * 2);
      ctx.fillStyle = c.color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(10,12,15,0.85)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      if (c.importance >= 3) {
        ctx.beginPath();
        ctx.arc(c.sx, c.sy, c.r + 2.4, 0, Math.PI * 2);
        ctx.strokeStyle = c.color;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (c.count > 1) {
        ctx.font = '10px ' + themeColors.fontMono;
        ctx.fillStyle = themeColors.text;
        ctx.globalAlpha = 0.82;
        ctx.textAlign = 'center';
        ctx.fillText('×' + c.count, c.sx, c.sy - c.r - 4);
        ctx.globalAlpha = 1;
      }
      if (selected && c.evs.includes(selected)) drawSelection(c, t);
    }

    function drawSelection(c, t) {
      const base = c.r + 3;
      if (reduceMotion()) {
        ring(c.sx, c.sy, base, 0.9);
        ring(c.sx, c.sy, base + 5, 0.35);
        return;
      }
      const phase = ((t - pulseT0) / 1400) % 1;
      ring(c.sx, c.sy, base, 0.95);
      ring(c.sx, c.sy, base + phase * 14, 0.55 * (1 - phase));
    }

    function ring(x, y, r, alpha) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(' + themeColors.accentRgb + ',' + alpha + ')';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    function drawHubs() {
      hubRects = [];
      if (!layers.hubs || !hubs.length) return;
      const span = W * view.s;
      const cw = canvas.width / dpr;
      const ch = canvas.height / dpr;
      const visible = selectVisibleHubs(hubs, cw);
      ctx.font = '600 10px ' + themeColors.fontMono;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      for (const h of visible) {
        if (h.lat == null || h.lng == null) continue;
        const sx = wrapSx(wx(h.lng) * view.s + view.tx, span, cw);
        const sy = wy(h.lat) * view.s + view.ty;
        if (sx < -60 || sx > cw + 60 || sy < -30 || sy > ch + 30) continue;

        const ox = Number(h.ox || 0);
        const oy = Number(h.oy || 0);
        const txtColor = h.dir === 'up' ? themeColors.up : h.dir === 'down' ? themeColors.down : themeColors.flat;
        const label = String(h.label || '');
        const pct = String(h.pctText || '--');
        const lw = ctx.measureText(label).width;
        const pw = ctx.measureText(pct).width;
        const padX = 6, gap = 5, dotR = 2.5, pillH = 19;
        const pillW = padX + dotR * 2 + 4 + lw + gap + pw + padX;
        let x = sx - pillW / 2 + ox;
        let y = sy - pillH - 6 + oy;
        x = clamp(x, 4, Math.max(4, cw - pillW - 4));
        y = clamp(y, 4, Math.max(4, ch - pillH - 4));

        // 锚点圆点
        ctx.beginPath();
        ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = txtColor;
        ctx.fill();

        // 徽标底框（工业锐角 2px）
        const isHov = hoverHub === h;
        ctx.fillStyle = themeColors.pillBg;
        ctx.strokeStyle = isHov ? ('rgb(' + themeColors.accentRgb + ')') : themeColors.pillBorder;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.rect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(pillW), pillH);
        ctx.fill();
        ctx.stroke();

        // 状态小圆点 + 名称 + 涨跌
        const cy = y + pillH / 2 + 0.5;
        let cx = x + padX;
        ctx.beginPath();
        ctx.arc(cx + dotR, cy, dotR, 0, Math.PI * 2);
        ctx.fillStyle = txtColor;
        ctx.fill();
        cx += dotR * 2 + 4;
        ctx.fillStyle = themeColors.text;
        ctx.fillText(label, cx, cy);
        cx += lw + gap;
        ctx.fillStyle = txtColor;
        ctx.fillText(pct, cx, cy);

        hubRects.push({ hub: h, x, y, w: pillW, h: pillH });
      }
      ctx.textBaseline = 'alphabetic';
    }

    function render(t) {
      if (!ctx || !container) return;
      const cw = canvas.width / dpr, ch = canvas.height / dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = themeColors.ocean;
      ctx.fillRect(0, 0, cw, ch);
      ctx.setTransform(view.s * dpr, 0, 0, view.s * dpr, view.tx * dpr, view.ty * dpr);
      const x0 = -view.tx / view.s, x1 = x0 + cw / view.s;
      const y0 = -view.ty / view.s, y1 = y0 + ch / view.s;

      if (land) {
        const span = W * view.s;
        const k0 = Math.floor(-view.tx / span);
        for (let k = k0 - 1; k <= k0 + 1; k++) {
          if (k * W > x1 || (k + 1) * W < x0) continue;
          ctx.save();
          ctx.translate(k * W, 0);
          ctx.fillStyle = themeColors.landFill;
          ctx.fill(land.path);
          ctx.strokeStyle = themeColors.landStroke;
          ctx.lineWidth = 1 / view.s;
          ctx.stroke(land.path);
          ctx.restore();
        }
      }
      if (layers.grid) drawGrid(x0, x1, y0, y1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (layers.points) {
        project();
        clusters.forEach(c => drawPoint(c, t));
      } else if (selected) {
        const c = clusters.find(x => x.evs.includes(selected));
        if (c) { project(); drawSelection(c, t); }
      }
      if (layers.hubs && hubs.length) drawHubs();
    }

    function schedule() { if (!raf) raf = requestAnimationFrame(frame); }

    function repaintNow() {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (!ready || failed) return;
      render(performance.now());
    }

    function frame(t) {
      raf = 0;
      if (!ready || failed) return;
      if (camAnim) {
        const p = clamp((t - camAnim.t0) / camAnim.dur, 0, 1);
        const e = 1 - Math.pow(1 - p, 3);
        view.s = camAnim.from.s + (camAnim.to.s - camAnim.from.s) * e;
        view.tx = camAnim.from.tx + (camAnim.to.tx - camAnim.from.tx) * e;
        view.ty = camAnim.from.ty + (camAnim.to.ty - camAnim.from.ty) * e;
        if (p >= 1) {
          camAnim = null;
          if (regroup() && hooks.onStatus) hooks.onStatus(statusText());
        } else regroup();
      }
      render(t);
      if (camAnim || (selected && !reduceMotion())) schedule();
    }

    function pickHub(mx, my) {
      for (let i = hubRects.length - 1; i >= 0; i--) {
        const r = hubRects[i];
        if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) return r.hub;
      }
      return null;
    }

    function pick(mx, my) {
      let best = null, bestD = Infinity;
      for (const c of clusters) {
        const d = Math.hypot(c.sx - mx, c.sy - my);
        if (d < Math.max(11, c.r + 5) && d < bestD) { best = c; bestD = d; }
      }
      return best;
    }

    function landFeatureAt(lng, lat) {
      return featureAt(landFeatures, lng, lat);
    }

    function bindEvents() {
      const pointers = new Map();

      const zoomAt = (mx, my, s2) => {
        s2 = clamp(s2, fit, fit * 18);
        const wxp = (mx - view.tx) / view.s, wyp = (my - view.ty) / view.s;
        view.s = s2;
        view.tx = clampTx(mx - wxp * s2);
        view.ty = clampTy(my - wyp * s2);
        if (regroup() && hooks.onStatus) hooks.onStatus(statusText());
        repaintNow();
      };

      const pinchState = () => {
        const [a, b] = [...pointers.values()];
        return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
      };

      canvas.addEventListener('pointerdown', e => {
        try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        camAnim = null;
        hideTip();
        if (pointers.size === 1) {
          drag = { mx: e.offsetX, my: e.offsetY, tx: view.tx, ty: view.ty, moved: false };
          container.classList.add('dragging');
        } else if (pointers.size === 2) {
          drag = null;
          pinch = pinchState();
        }
      });
      canvas.addEventListener('pointermove', e => {
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        if (pointers.size >= 2 && pinch) {
          const st = pinchState();
          const factor = st.dist / (pinch.dist || 1);
          if (Math.abs(factor - 1) > 0.005) {
            zoomAt(st.cx, st.cy, view.s * factor);
            const wxp = (pinch.cx - view.tx) / view.s, wyp = (pinch.cy - view.ty) / view.s;
            view.tx = clampTx(st.cx - wxp * view.s);
            view.ty = clampTy(st.cy - wyp * view.s);
            regroup(); repaintNow();
          }
          pinch = st;
          return;
        }
        if (drag) {
          const dx = e.offsetX - drag.mx, dy = e.offsetY - drag.my;
          if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
          view.tx = clampTx(drag.tx + dx);
          view.ty = clampTy(drag.ty + dy);
          if (drag.moved) { regroup(); repaintNow(); hideTip(); }
          return;
        }
        const hHit = pickHub(e.offsetX, e.offsetY);
        if (hHit !== hoverHub) {
          hoverHub = hHit;
          repaintNow();
        }
        if (hHit) {
          hover = null;
          canvas.style.cursor = 'pointer';
          showHubTip(hHit, e.offsetX, e.offsetY);
          return;
        }
        const hit = pick(e.offsetX, e.offsetY);
        hover = hit;
        canvas.style.cursor = hit ? 'pointer' : '';
        if (hit) showTip(hit, e.offsetX, e.offsetY); else hideTip();
      });
      const endPointer = e => {
        pointers.delete(e.pointerId);
        if (pointers.size < 2) pinch = null;
        if (pointers.size === 1) {
          const [p] = [...pointers.values()];
          drag = { mx: p.x, my: p.y, tx: view.tx, ty: view.ty, moved: true };
          return;
        }
        if (pointers.size === 0) {
          const wasClick = drag && !drag.moved;
          drag = null;
          container.classList.remove('dragging');
          if (wasClick) {
            const hHit = pickHub(e.offsetX, e.offsetY);
            if (hHit && hooks.onHubPick) { hooks.onHubPick(hHit); return; }
            const hit = pick(e.offsetX, e.offsetY);
            if (hit) {
              if (hit.count > 1 && hit.evs.length > 1) { if (hooks.onCluster) hooks.onCluster(hit); }
              else if (hooks.onSelect) hooks.onSelect(hit.evs[0]);
            } else if (hooks.onCountryPick) {
              let lng = (e.offsetX - view.tx) / view.s - W / 2;
              lng = ((lng + 180) % 360 + 360) % 360 - 180;
              const lat = H / 2 - (e.offsetY - view.ty) / view.s;
              if (lat >= -90 && lat <= 90) hooks.onCountryPick({ lat, lng, land: landFeatureAt(lng, lat) });
            }
          }
        }
      };
      canvas.addEventListener('pointerup', endPointer);
      canvas.addEventListener('pointercancel', endPointer);
      canvas.addEventListener('pointerleave', () => {
        if (!pointers.size) { hideTip(); hover = null; if (hoverHub) { hoverHub = null; repaintNow(); } }
      });
      canvas.addEventListener('wheel', e => {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0016);
        zoomAt(e.offsetX, e.offsetY, view.s * factor);
      }, { passive: false });
      canvas.addEventListener('dblclick', e => {
        e.preventDefault();
        zoomAt(e.offsetX, e.offsetY, view.s * 1.9);
      });
      resizeBound = () => resize();
      window.addEventListener('resize', resizeBound);
    }

    function placeTip(mx, my) {
      if (!tip || !container) return;
      const rect = container.getBoundingClientRect();
      const w = tip.offsetWidth || 220, h = tip.offsetHeight || 46;
      const maxX = Math.max(4, rect.width - w - 8), maxY = Math.max(4, rect.height - h - 8);
      const x = clamp(mx + 14, 4, maxX), y = clamp(my + 14, 4, maxY);
      tip.style.transform = `translate(${x}px,${y}px)`;
    }

    function showHubTip(h, mx, my) {
      if (!tip) return;
      tip.innerHTML =
        `<div style="color:var(--accent-signature);font-size:var(--fs-12);letter-spacing:.06em">${escapeHTML(h.marketName || h.label)} · 点击看 K 线</div>` +
        `${escapeHTML(h.indexName || h.label)} ${escapeHTML(h.priceText || '')} (${escapeHTML(h.pctText || '--')})`;
      tip.hidden = false;
      placeTip(mx, my);
    }

    function showTip(c, mx, my) {
      const ev = c.evs[0];
      if (!ev || !tip) return;
      const head = c.count > 1 ? `${c.count} EVENTS · ${ev.country || ''}` : (ev.country || '');
      tip.innerHTML =
        `<div style="color:var(--text-tertiary);font-size:var(--fs-12);letter-spacing:.06em">${escapeHTML(head)}</div>` +
        escapeHTML((ev.title || '').slice(0, 64));
      tip.hidden = false;
      placeTip(mx, my);
    }

    function hideTip() { if (tip) tip.hidden = true; }

    function statusText() {
      const n = events.filter(e => e.lat !== null && e.lng !== null).length;
      const agg = bucket > 0 ? '（' + bucket + '° 聚合，放大拆分）' : '';
      return clusters.length + ' 个事件点' + agg + ' · 覆盖 ' + n + ' 条事件';
    }

    function create(mount, userHooks) {
      container = mount;
      hooks = userHooks || {};
      canvas = document.createElement('canvas');
      canvas.className = 'wmap-canvas geo-content';
      canvas.setAttribute('aria-label', '平面世界地图：全球金融中心与事件分布');
      tip = document.createElement('div');
      tip.className = 'wmap-tip';
      tip.hidden = true;
      container.innerHTML = '';
      container.appendChild(canvas);
      container.appendChild(tip);
      ctx = canvas.getContext('2d');
      readTheme();
      bindEvents();

      const ready2 = (name) => window[name] ? Promise.resolve() :
        new Promise(res => document.addEventListener('DOMContentLoaded', () => res(), { once: true }));

      return Promise.all([loadTopo(), ready2('topojson'), ready2('d3')])
        .then(([topo]) => {
          landFeatures = topo && topo.objects && topo.objects.countries && window.topojson && window.d3
            ? window.topojson.feature(topo, topo.objects.countries).features
            : null;
          land = landFeatures ? buildLandPath(landFeatures) : null;
          failed = !land;
          ready = !failed;
          fitView();
          resize();
          if (hooks.onStatus) hooks.onStatus(statusText());
          return !failed;
        }).catch(() => { failed = true; return false; });
    }

    function setEvents(list) {
      events = list || [];
      if (selected && !events.includes(selected)) selected = null;
      if (ready) { regroup(); repaintNow(); if (hooks.onStatus) hooks.onStatus(statusText()); }
    }

    function setHubs(list) {
      hubs = Array.isArray(list) ? list : [];
      if (ready) repaintNow();
    }

    function retheme() {
      readTheme();
      if (ready) repaintNow();
    }

    function select(ev) {
      selected = ev;
      pulseT0 = performance.now();
      if (ev && ev.lat !== null && ev.lng !== null && ready) {
        setCenter(wx(ev.lng), wy(ev.lat), Math.max(view.s, fit * 2.2), true);
      } else repaintNow();
    }

    function focus(lat, lng) {
      if (ready) setCenter(wx(lng), wy(lat), Math.max(view.s, fit * 2.2), true);
    }

    function dispose() {
      if (resizeBound) window.removeEventListener('resize', resizeBound);
      resizeBound = null;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      events = []; clusters = []; hubs = []; hubRects = []; selected = null; ready = false;
      landFeatures = null;
      if (container) container.innerHTML = '';
      canvas = null; ctx = null; tip = null;
    }

    return {
      create, setEvents, setHubs, retheme, select, focus, resize, dispose, isReady: () => ready,
      setLayerVisible: (id, on) => {
        if (!(id in layers)) return false;
        layers[id] = !!on;
        repaintNow();
        return true;
      },
      layerState: () => Object.assign({}, layers),
      _debug: () => ({
        fit, view: Object.assign({}, view), bucket, landRings: land ? land.rings : -1,
        landFeatures: landFeatures ? landFeatures.length : 0,
        hubsCount: hubs.length,
        clusters: clusters.map(c => ({
          lat: c.lat, lng: c.lng, sx: c.sx, sy: c.sy, count: c.count,
          country: c.evs[0] ? c.evs[0].country : null,
        })),
      }),
    };
  }

  const defaultInst = createInstance();
  return Object.assign(defaultInst, {
    createInstance,
    geo: { bucketForZoomAt, wrapSx, clampTyVal, clampTxVal, wx, wy, buildLandPath, d3Proj, featureAt, selectVisibleHubs },
  });
})();
