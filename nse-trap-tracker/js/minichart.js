/* Self-contained canvas chart renderer (no external libraries or network requests).
   Supports the subset used by app.js: category x-axis, grouped bars, lines (stepped/dashed),
   left/right y-axes, legend, index-mode tooltip and plugins with an afterDatasetsDraw hook. */
(function (global) {
  'use strict';

  const plugins = [];
  const defaults = { color: '#94a3b8', borderColor: 'rgba(148,163,184,.15)', font: { family: 'system-ui, sans-serif', size: 11 } };

  function compact(v) {
    const a = Math.abs(v);
    if (a >= 1e7) return (v / 1e7).toFixed(1) + 'Cr';
    if (a >= 1e5) return (v / 1e5).toFixed(1) + 'L';
    if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return Number.isInteger(v) ? String(v) : v.toFixed(2);
  }

  function niceStep(range, count) {
    const raw = range / Math.max(1, count);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  }

  function pick(v, i) { return Array.isArray(v) ? v[i] : v; }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

  class MiniChart {
    constructor(canvas, cfg) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.config = cfg;
      this.type = cfg.type || 'bar';
      this.data = cfg.data;
      this.options = cfg.options || {};
      this.options.plugins = this.options.plugins || {};
      this.options.scales = this.options.scales || {};
      this.hover = null;
      this.scales = {};
      this.chartArea = { left: 0, right: 0, top: 0, bottom: 0 };
      this._onMove = e => {
        const rect = this.canvas.getBoundingClientRect();
        const i = this._indexAt(e.clientX - rect.left, e.clientY - rect.top);
        if (i !== this.hover) { this.hover = i; this.render(); }
      };
      this._onLeave = () => { if (this.hover !== null) { this.hover = null; this.render(); } };
      canvas.addEventListener('mousemove', this._onMove);
      canvas.addEventListener('mouseleave', this._onLeave);
      if (global.ResizeObserver && canvas.parentElement) {
        this._ro = new ResizeObserver(() => this.render());
        this._ro.observe(canvas.parentElement);
      }
      this.render();
    }

    destroy() {
      this.canvas.removeEventListener('mousemove', this._onMove);
      this.canvas.removeEventListener('mouseleave', this._onLeave);
      if (this._ro) this._ro.disconnect();
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    _dsType(ds) { return ds.type || this.type; }

    _indexAt(x, y) {
      const a = this.chartArea, n = this.data.labels.length;
      if (!n || x < a.left || x > a.right || y < a.top || y > a.bottom) return null;
      return Math.min(n - 1, Math.max(0, Math.floor((x - a.left) / ((a.right - a.left) / n))));
    }

    _font(size, weight) { return `${weight || ''} ${size || defaults.font.size}px ${defaults.font.family}`.trim(); }

    _buildY(id, datasets) {
      const so = this.options.scales[id] || {};
      let lo = Infinity, hi = -Infinity, hasBar = false;
      datasets.forEach(ds => {
        if (this._dsType(ds) === 'bar') hasBar = true;
        ds.data.forEach(v => { v = num(v); if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
      });
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (hasBar) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
      if (so.min !== undefined) lo = so.min;
      if (so.max !== undefined) hi = so.max;
      if (hi === lo) { const d = Math.abs(hi) * 0.05 || 1; lo -= d; hi += d; }
      const step = niceStep(hi - lo, 5);
      const min = so.min !== undefined ? so.min : Math.floor(lo / step - 1e-9) * step;
      const max = so.max !== undefined ? so.max : Math.ceil(hi / step - 1e-9) * step;
      const ticks = [];
      for (let t = Math.ceil(min / step - 1e-9) * step; t <= max + step * 1e-6; t += step) ticks.push(+t.toPrecision(12));
      const fmt = (so.ticks && so.ticks.callback) || compact;
      return { id, min, max, ticks, fmt, opts: so, position: so.position || (id === 'y1' ? 'right' : 'left') };
    }

    render() {
      const canvas = this.canvas, parent = canvas.parentElement;
      const W = (parent && parent.clientWidth) || canvas.clientWidth || 300;
      const H = (parent && parent.clientHeight) || canvas.clientHeight || 150;
      const dpr = global.devicePixelRatio || 1;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        canvas.style.width = W + 'px';
        canvas.style.height = H + 'px';
      }
      this._W = W; this._H = H;
      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.font = this._font();
      ctx.textBaseline = 'middle';

      const labels = this.data.labels || [];
      const datasets = this.data.datasets || [];
      const pl = this.options.plugins;

      // Legend
      let top = 6;
      if (!(pl.legend && pl.legend.display === false) && datasets.length) {
        const items = datasets.map((ds, i) => ({ text: ds.label || '', color: ds.borderColor || pick(ds.backgroundColor, 0) || defaults.color, i }));
        let x = 0, rows = [[]];
        items.forEach(it => {
          const w = 18 + ctx.measureText(it.text).width + 14;
          if (x + w > W - 16 && rows[rows.length - 1].length) { rows.push([]); x = 0; }
          it.w = w; rows[rows.length - 1].push(it); x += w;
        });
        rows.forEach(row => {
          const total = row.reduce((s, it) => s + it.w, 0);
          let px = (W - total) / 2;
          row.forEach(it => {
            ctx.fillStyle = it.color;
            ctx.fillRect(px, top + 2, 12, 12);
            ctx.fillStyle = defaults.color;
            ctx.textAlign = 'left';
            ctx.fillText(it.text, px + 18, top + 8);
            px += it.w;
          });
          top += 18;
        });
        top += 4;
      }

      // Y scales
      const byAxis = {};
      datasets.forEach(ds => { const id = ds.yAxisID || 'y'; (byAxis[id] = byAxis[id] || []).push(ds); });
      if (!byAxis.y && !byAxis.y1) byAxis.y = [];
      const ys = Object.keys(byAxis).map(id => this._buildY(id, byAxis[id]));
      let left = 8, right = W - 8;
      ys.forEach(s => {
        const w = Math.max(...s.ticks.map(t => ctx.measureText(String(s.fmt(t))).width), 10) + 8;
        s.titleW = s.opts.title && s.opts.title.display ? 16 : 0;
        s.width = w + s.titleW;
        if (s.position === 'right') right -= s.width; else left += s.width;
      });

      // X labels + autoskip
      const bottomPad = 22;
      const bottom = H - bottomPad;
      const area = this.chartArea = { left, right, top: top + 4, bottom };
      const n = Math.max(1, labels.length);
      const bw = (right - left) / n;
      const xs = this.scales.x = {
        getPixelForValue: i => left + (i + 0.5) * bw,
        width: bw
      };
      ys.forEach(s => {
        s.getPixelForValue = v => area.bottom - ((v - s.min) / (s.max - s.min)) * (area.bottom - area.top);
        this.scales[s.id] = s;
      });

      // Grid + y ticks
      ys.forEach((s, si) => {
        const showGrid = !(s.opts.grid && s.opts.grid.display === false) && (si === 0 || s.position === 'left');
        ctx.textAlign = s.position === 'right' ? 'left' : 'right';
        s.ticks.forEach(t => {
          const py = s.getPixelForValue(t);
          if (showGrid) {
            ctx.strokeStyle = (s.opts.grid && s.opts.grid.color) || defaults.borderColor;
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(left, Math.round(py) + 0.5); ctx.lineTo(right, Math.round(py) + 0.5); ctx.stroke();
          }
          ctx.fillStyle = defaults.color;
          ctx.fillText(String(s.fmt(t)), s.position === 'right' ? right + 4 : left - 4, py);
        });
        if (s.titleW) {
          ctx.save();
          ctx.translate(s.position === 'right' ? W - 8 : 10, (area.top + area.bottom) / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = 'center';
          ctx.fillText(s.opts.title.text || '', 0, 0);
          ctx.restore();
        }
      });

      // X labels
      ctx.fillStyle = defaults.color;
      ctx.textAlign = 'center';
      const maxLw = Math.max(...labels.map(l => ctx.measureText(String(l)).width), 1);
      const step = Math.max(1, Math.ceil((maxLw + 8) / bw));
      labels.forEach((l, i) => { if (i % step === 0) ctx.fillText(String(l), xs.getPixelForValue(i), bottom + 11); });

      // Zero line for bar axes
      ys.forEach(s => {
        if (s.min < 0 && s.max > 0 && byAxis[s.id].some(ds => this._dsType(ds) === 'bar')) {
          const py = Math.round(s.getPixelForValue(0)) + 0.5;
          ctx.strokeStyle = 'rgba(148,163,184,.45)';
          ctx.beginPath(); ctx.moveTo(left, py); ctx.lineTo(right, py); ctx.stroke();
        }
      });

      // Hover band
      if (this.hover !== null) {
        ctx.fillStyle = 'rgba(148,163,184,.08)';
        ctx.fillRect(left + this.hover * bw, area.top, bw, area.bottom - area.top);
      }

      // Bars
      const bars = datasets.filter(ds => this._dsType(ds) === 'bar');
      const groupW = bw * 0.8;
      const barW = Math.max(1, groupW / Math.max(1, bars.length));
      bars.forEach((ds, bi) => {
        const s = this.scales[ds.yAxisID || 'y'];
        const z = s.getPixelForValue(Math.max(s.min, Math.min(s.max, 0)));
        ds.data.forEach((v, i) => {
          v = num(v); if (v === null) return;
          const x0 = xs.getPixelForValue(i) - groupW / 2 + bi * barW;
          const py = s.getPixelForValue(v);
          ctx.fillStyle = pick(ds.backgroundColor, i) || defaults.color;
          ctx.fillRect(x0, Math.min(py, z), Math.max(1, barW - (bars.length > 1 ? 0.5 : 0)), Math.max(1, Math.abs(z - py)));
        });
      });

      // Lines
      datasets.filter(ds => this._dsType(ds) === 'line').forEach(ds => {
        const s = this.scales[ds.yAxisID || 'y'];
        const color = ds.borderColor || defaults.color;
        ctx.save();
        ctx.beginPath();
        ctx.rect(area.left, area.top - 4, area.right - area.left, area.bottom - area.top + 8);
        ctx.clip();
        ctx.strokeStyle = color;
        ctx.lineWidth = ds.borderWidth || 2;
        ctx.setLineDash(ds.borderDash || []);
        ctx.beginPath();
        let started = false, prevY = null;
        ds.data.forEach((v, i) => {
          v = num(v);
          if (v === null) { started = false; return; }
          const px = xs.getPixelForValue(i), py = s.getPixelForValue(v);
          if (!started) { ctx.moveTo(px, py); started = true; }
          else if (ds.stepped) { ctx.lineTo(px, prevY); ctx.lineTo(px, py); }
          else ctx.lineTo(px, py);
          prevY = py;
        });
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = ds.backgroundColor || color;
        ds.data.forEach((v, i) => {
          v = num(v); if (v === null) return;
          const r = pick(ds.pointRadius !== undefined ? ds.pointRadius : 2.5, i);
          if (!r) return;
          ctx.beginPath(); ctx.arc(xs.getPixelForValue(i), s.getPixelForValue(v), r, 0, Math.PI * 2); ctx.fill();
        });
        ctx.restore();
      });

      plugins.forEach(p => { if (p.afterDatasetsDraw) p.afterDatasetsDraw(this); });

      if (this.hover !== null) this._tooltip(this.hover);
    }

    _tooltip(i) {
      const ctx = this.ctx, a = this.chartArea;
      const cb = (this.options.plugins.tooltip && this.options.plugins.tooltip.callbacks) || {};
      const label = this.data.labels[i];
      const lines = [];
      this.data.datasets.forEach((ds, di) => {
        const v = num(ds.data[i]);
        if (v === null) return;
        const c = { dataset: ds, datasetIndex: di, dataIndex: i, label, parsed: { y: v }, raw: v };
        lines.push({ text: cb.label ? cb.label(c) : `${ds.label}: ${compact(v)}`, color: ds.borderColor || pick(ds.backgroundColor, i) });
        const extra = cb.afterLabel ? cb.afterLabel(c) : '';
        if (extra) lines.push({ text: extra, color: null });
      });
      if (!lines.length) return;
      ctx.font = this._font(11);
      const title = String(label);
      const w = Math.max(ctx.measureText(title).width, ...lines.map(l => ctx.measureText(l.text).width + (l.color ? 14 : 0))) + 16;
      const h = 22 + lines.length * 16;
      const cx = this.scales.x.getPixelForValue(i);
      let x = cx + 12;
      if (x + w > this._W - 2) x = cx - 12 - w;
      x = Math.max(2, x);
      const y = Math.max(2, Math.min(a.top + 4, this._H - h));
      ctx.fillStyle = 'rgba(15,23,42,.95)';
      ctx.strokeStyle = 'rgba(148,163,184,.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, 6); else ctx.rect(x, y, w, h);
      ctx.fill(); ctx.stroke();
      ctx.textAlign = 'left';
      ctx.fillStyle = '#e2e8f0';
      ctx.font = this._font(11, 'bold');
      ctx.fillText(title, x + 8, y + 11);
      ctx.font = this._font(11);
      lines.forEach((l, li) => {
        const ly = y + 27 + li * 16;
        let tx = x + 8;
        if (l.color) { ctx.fillStyle = l.color; ctx.fillRect(tx, ly - 5, 10, 10); tx += 14; }
        ctx.fillStyle = l.color ? '#e2e8f0' : '#94a3b8';
        ctx.fillText(l.text, tx, ly);
      });
    }
  }

  MiniChart.defaults = defaults;
  MiniChart.register = p => { if (!plugins.includes(p)) plugins.push(p); };

  global.MiniChart = MiniChart;
})(typeof window !== 'undefined' ? window : globalThis);
