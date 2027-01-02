/* js/macrolab.js —— 「情绪归因 & 宏观压力推演」面板视图（自持 DOM，不碰业务状态）
 *
 * 位置：市场 → A股 → 情绪 分区（#moodPanel 内的 #macroLab）。
 * 数据入口由 app.js 注入：getBreadth() 返回 state.breadth（Breadth.compute 的产物），
 * getQuotes() 返回 state.quotes（Map：symbol → quote）。
 * 所有计算在 js/engine/macro-lab.js（纯函数，可单测）；这里只做数据 → HTML 的确定性映射
 * 与滑杆/预设交互（无网络、无 setInterval）。
 */
(function (global) {
  'use strict';

  var _root = null, _deps = null, _shocks = null, _mounted = false, _stressBuilt = false;
  var _el = {};

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function clsUpDown(dir) { return dir === 'up' ? 'up' : (dir === 'down' ? 'down' : ''); }
  function fmtPct(v) { return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%'; }
  function fmtShockValue(v, f) {
    var x = Number(v);
    if (f.unit === 'bp') return (x > 0 ? '+' : '') + Math.round(x) + ' bp';
    var s = Number(x.toFixed(2)).toString();
    return (x > 0 ? '+' : '') + s + '%';
  }
  function fmtPrice(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '';
    if (Math.abs(v) >= 1000) return v.toFixed(0);
    if (Math.abs(v) >= 100) return v.toFixed(2);
    return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  }
  function presetById(id) {
    var ML = global.MacroLab;
    var list = (ML && ML.STRESS_PRESETS) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0] || null;
  }

  function buildStressDom(ML, activeId) {
    var presetsHtml = ML.STRESS_PRESETS.map(function (p) {
      var on = p.id === activeId;
      return '<button type="button" class="chip ml-preset' + (on ? ' active' : '') + '" data-ml-preset="' + esc(p.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + esc(p.desc) + '">' + esc(p.label) + '</button>';
    }).join('');
    var controlsHtml = ML.STRESS_FACTORS.map(function (f) {
      var val = _shocks[f.id] || 0;
      return '<label class="ml-ctrl" for="mlRange_' + f.id + '">' +
        '<span class="ml-ctrl-top">' +
          '<span class="ml-ctrl-name">' + esc(f.label) + '<span class="ml-cur num" data-ml-cur="' + f.id + '"></span></span>' +
          '<span class="ml-val num" data-ml-val="' + f.id + '">' + esc(fmtShockValue(val, f)) + '</span>' +
        '</span>' +
        '<input class="ml-range" id="mlRange_' + f.id + '" type="range" data-ml-shock="' + f.id + '" min="' + f.min + '" max="' + f.max + '" step="' + f.step + '" value="' + val + '" aria-label="' + esc(f.label) + '冲击（' + (f.unit === 'bp' ? '基点' : '百分比') + '）" title="' + esc(f.hint) + '">' +
        '<span class="ml-scale num" aria-hidden="true"><span>' + esc(fmtShockValue(f.min, f)) + '</span><span>0</span><span>' + esc(fmtShockValue(f.max, f)) + '</span></span>' +
      '</label>';
    }).join('');
    _el.stress.innerHTML =
      '<div class="ml-stress-bar">' +
        '<div class="ml-presets" role="group" aria-label="示例冲击情景">' + presetsHtml + '</div>' +
        '<button type="button" class="pill ml-reset" data-ml-reset title="全部冲击归零">重置</button>' +
      '</div>' +
      '<div class="ml-stress-grid">' +
        '<div class="ml-controls">' + controlsHtml + '</div>' +
        '<div class="ml-output">' +
          '<div class="ml-out-head"><span class="ml-out-title">历史经验弹性估算（非预测）</span><span class="ml-level num" data-ml-level>—</span></div>' +
          '<div class="ml-assets" data-ml-assets aria-label="各资产估算变动"></div>' +
          '<p class="insight-disclaimer ml-disclaimer">' + esc(ML.STRESS_DISCLAIMER) + ' ' + esc(ML.STRESS_METHOD) + '</p>' +
        '</div>' +
      '</div>';
    _el.assets = _el.stress.querySelector('[data-ml-assets]');
    _el.level = _el.stress.querySelector('[data-ml-level]');
    _el.rangeEls = {};
    _el.valEls = {};
    Array.prototype.forEach.call(_el.stress.querySelectorAll('[data-ml-shock]'), function (r) {
      var id = r.getAttribute('data-ml-shock');
      _el.rangeEls[id] = r;
      _el.valEls[id] = _el.stress.querySelector('[data-ml-val="' + id + '"]');
    });
    _el.stress.addEventListener('input', onRangeInput);
    _el.stress.addEventListener('click', onStressClick);
  }

  function clearPresetActive() {
    if (!_el.stress) return;
    Array.prototype.forEach.call(_el.stress.querySelectorAll('[data-ml-preset]'), function (b) {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
  }

  function setPreset(id) {
    var ML = global.MacroLab;
    var p = presetById(id);
    if (!ML || !p) return;
    _shocks = {};
    ML.STRESS_FACTORS.forEach(function (f) {
      _shocks[f.id] = (p.shocks && typeof p.shocks[f.id] === 'number') ? p.shocks[f.id] : 0;
      if (_el.rangeEls && _el.rangeEls[f.id]) _el.rangeEls[f.id].value = String(_shocks[f.id]);
    });
    Array.prototype.forEach.call(_el.stress.querySelectorAll('[data-ml-preset]'), function (b) {
      var on = b.getAttribute('data-ml-preset') === p.id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    updateStress();
  }

  function onRangeInput(e) {
    var t = e.target;
    if (!t || !t.matches || !t.matches('[data-ml-shock]')) return;
    var id = t.getAttribute('data-ml-shock');
    var v = Number(t.value);
    _shocks[id] = isFinite(v) ? v : 0;
    clearPresetActive();
    updateStress();
  }

  function onStressClick(e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-ml-preset],[data-ml-reset]') : null;
    if (!t || !_el.stress || !_el.stress.contains(t)) return;
    if (t.hasAttribute('data-ml-reset')) { setPreset('neutral'); return; }
    var id = t.getAttribute('data-ml-preset');
    if (id) setPreset(id);
  }

  function updateStress() {
    var ML = global.MacroLab;
    if (!ML || !_el.assets) return;
    var out = ML.runStress(_shocks || {});
    ML.STRESS_FACTORS.forEach(function (f) {
      var valEl = _el.valEls && _el.valEls[f.id];
      if (valEl) valEl.textContent = fmtShockValue(out.shocks[f.id], f);
    });
    _el.assets.innerHTML = out.assets.map(function (a) {
      var dir = clsUpDown(a.direction);
      var ratio = Math.min(1, Math.abs(a.estPct) / 12);
      var top = (a.topDriver && a.topDriver !== '—') ? ('主因 ' + esc(a.topDriver)) : '—';
      return '<div class="ml-asset-row">' +
        '<span class="ml-a-name">' + esc(a.label) + '</span>' +
        '<span class="ml-bar ml-a-bar ' + dir + '" aria-hidden="true"><i style="--w:' + ratio.toFixed(3) + '"></i></span>' +
        '<span class="ml-a-num num ' + dir + '">' + esc(fmtPct(a.estPct)) + '</span>' +
        '<span class="ml-a-driver">' + top + '</span>' +
      '</div>';
    }).join('');
    if (_el.level) _el.level.textContent = '平均 |Δ| ' + out.avgAbs.toFixed(2) + '% · 强度 ' + out.intensity + '/100（' + out.level.label + '）';
  }

  function renderAttrib() {
    var ML = global.MacroLab;
    if (!ML || !_el.attrib) return;
    var b = (_deps && typeof _deps.getBreadth === 'function') ? _deps.getBreadth() : null;
    var quotes = (_deps && typeof _deps.getQuotes === 'function') ? _deps.getQuotes() : null;
    var input = ML.buildSentimentInput(b, quotes);
    var hasBreadth = !!(input.breadth && (input.breadth.score !== null || (input.breadth.up !== null && input.breadth.down !== null)));
    var out = ML.attributeSentiment(input);
    if (!out.band || !hasBreadth) {
      var emptyHtml = '<div class="empty ml-empty">A 股全市场宽度数据尚未到位，情绪归因暂不可用；下方宏观压力推演仍可独立使用。</div>';
      if (_el.attrib.__mlHtml !== emptyHtml) { _el.attrib.innerHTML = emptyHtml; _el.attrib.__mlHtml = emptyHtml; }
      return;
    }
    var rows = out.factors.map(function (f) {
      var dir = clsUpDown(f.direction);
      var ratio = Math.min(1, Math.abs(f.contribution) / f.maxPoints);
      return '<div class="ml-factor" title="该项权重上限 ±' + f.maxPoints + ' 分：' + esc(f.note) + '">' +
        '<span class="ml-f-main"><span class="ml-f-name">' + esc(f.label) + '</span><span class="ml-f-sub">' + esc(f.note) + '</span></span>' +
        '<span class="ml-f-val num">' + esc(f.valueText) + '</span>' +
        '<span class="ml-bar ' + dir + '" aria-hidden="true"><i style="--w:' + ratio.toFixed(3) + '"></i></span>' +
        '<span class="ml-f-pts num ' + dir + '">' + (f.contribution > 0 ? '+' : '') + f.contribution.toFixed(1) + '</span>' +
      '</div>';
    }).join('');
    var divHtml = '';
    if (out.divergences.length) {
      divHtml = '<div class="ml-divs" aria-label="客观背离观察">' + out.divergences.map(function (d) {
        return '<div class="ml-div"><span class="ml-div-tag">背离</span><span class="ml-div-text">' + esc(d.text) + '</span></div>';
      }).join('') + '</div>';
    }
    var flipsHtml = '';
    [out.flips.up, out.flips.down].forEach(function (fl) {
      if (!fl) return;
      flipsHtml += '<div class="ml-flip">' +
        '<span class="ml-flip-main">' + esc(fl.text) + '</span>' +
        (fl.breadthText ? '<span class="ml-flip-sub">' + esc(fl.breadthText) + '</span>' : '') +
      '</div>';
    });
    var html =
      '<div class="ml-attrib-top">' +
        '<div class="ml-score">' +
          '<span class="ml-score-label">综合情绪温度</span>' +
          '<span class="ml-score-num num">' + out.score.toFixed(1) + '</span>' +
          '<span class="ml-band">' + esc(out.band.label) + '</span>' +
          '<span class="ml-score-sub">50 为中性 · 覆盖 ' + out.coverage.available + '/' + out.coverage.total + ' 因子</span>' +
        '</div>' +
        '<div class="ml-factor-list" aria-label="情绪归因因子">' + rows + '</div>' +
      '</div>' +
      divHtml +
      (flipsHtml ? '<div class="ml-flips">' + flipsHtml + '</div>' : '') +
      '<p class="ml-method">口径：' + esc(out.method) + ' ' + esc(out.disclaimer) + '</p>';
    // 轮询 tick 每 10s 会调用 refresh：HTML 未变就不重写 DOM，避免读屏重播与焦点/选中被重置
    if (_el.attrib.__mlHtml !== html) { _el.attrib.innerHTML = html; _el.attrib.__mlHtml = html; }
  }

  function refreshQuoteRefs() {
    if (!_deps || !_el.stress) return;
    var quotes = typeof _deps.getQuotes === 'function' ? _deps.getQuotes() : null;
    var refs = {
      rate: ['EM:171.US10Y', '', '%'], oil: ['EM:102.CL00Y', '$', ''],
      dxy: ['EM:100.UDI', '', ''], jpy: ['EM:119.USDJPY', '', ''],
      cnh: ['EM:133.USDCNH', '', ''], copper: ['EM:101.HG00Y', '$', '']
    };
    Object.keys(refs).forEach(function (id) {
      var cur = _el.stress.querySelector('[data-ml-cur="' + id + '"]');
      if (!cur) return;
      var q = null;
      if (quotes) {
        if (typeof quotes.get === 'function') q = quotes.get(refs[id][0]);
        else if (Object.prototype.hasOwnProperty.call(quotes, refs[id][0])) q = quotes[refs[id][0]];
      }
      var price = q && typeof q.price === 'number' && isFinite(q.price) ? q.price : null;
      cur.textContent = price === null ? '' : (' 当前 ' + refs[id][1] + fmtPrice(price) + refs[id][2]);
    });
  }

  function refresh() {
    if (!_mounted) return;
    renderAttrib();
    refreshQuoteRefs();
  }

  function ensureStressBuilt() {
    var ML = global.MacroLab;
    if (_stressBuilt || !ML || !_el.stress) return;
    _stressBuilt = true;
    var defPreset = presetById('hike') || (ML.STRESS_PRESETS && ML.STRESS_PRESETS[0]);
    _shocks = Object.assign({}, (defPreset && defPreset.shocks) || {});
    buildStressDom(ML, defPreset ? defPreset.id : '');
    updateStress();
    refreshQuoteRefs();
  }

  function mount(opts) {
    if (_mounted) { refresh(); return; }
    var root = opts && opts.root;
    var ML = global.MacroLab;
    if (!root || !ML) return;
    _root = root;
    _deps = opts || {};
    _el.attrib = root.querySelector('#mlAttrib');
    _el.stress = root.querySelector('#mlStress');
    _el.stressToggle = root.querySelector('#mlStressToggle');
    if (!_el.attrib || !_el.stress) return;
    if (_el.stressToggle) {
      _el.stress.hidden = true;
      _el.stressToggle.setAttribute('aria-expanded', 'false');
      _el.stressToggle.addEventListener('click', function () {
        var opening = !!_el.stress.hidden;
        _el.stress.hidden = !opening;
        _el.stressToggle.setAttribute('aria-expanded', String(opening));
        if (opening) ensureStressBuilt();
      });
    } else if (!_el.stress.hidden) {
      ensureStressBuilt();
    }
    _mounted = true;
    refresh();
  }

  global.MacroLabView = { mount: mount, refresh: refresh };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.MacroLabView;
})(typeof window !== 'undefined' ? window : globalThis);
