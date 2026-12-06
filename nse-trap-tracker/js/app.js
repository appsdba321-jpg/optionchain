/* UI controller: upload staging, dashboard rendering, charts, accuracy and data management. */
(function () {
  'use strict';
  const P = window.NTTParser;
  const A = window.NTTAnalytics;
  const S = window.NTTStore;
  const $ = id => document.getElementById(id);

  const C = { green: '#22c55e', red: '#ef4444', blue: '#3b82f6', amber: '#f59e0b', purple: '#a78bfa', teal: '#2dd4bf', orange: '#fb923c', muted: '#8b98ae', grid: 'rgba(148,163,184,.08)' };
  const SAMPLE_FILES = ['0930', '0945', '1000', '1015', '1030', '1045', '1100'].map(t => `option-chain-ED-NIFTY-08-Dec-2026_2026-12-07_${t}.csv`);
  const SAMPLE_PART = 'fao_participant_oi_04122026.csv';

  let snapshots = [];
  let participants = [];
  let staged = [];
  const charts = {};
  const memo = new Map();
  const sel = { symbol: null, expiry: null, date: null, idx: null };

  const esc = s => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtN = (n, d = 0) => (n === null || n === undefined || !Number.isFinite(n) ? '-' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d }));
  const fmtBig = n => {
    if (n === null || n === undefined || !Number.isFinite(n)) return '-';
    const a = Math.abs(n);
    if (a >= 1e7) return (n / 1e7).toFixed(2) + ' Cr';
    if (a >= 1e5) return (n / 1e5).toFixed(2) + ' L';
    if (a >= 1e3) return (n / 1e3).toFixed(1) + ' K';
    return n.toFixed(0);
  };
  const pad = n => String(n).padStart(2, '0');
  const toLocalInput = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fromLocalInput = v => (v ? new Date(v).getTime() : NaN);
  const biasClass = l => (l === 'Bullish' ? 'bull' : l === 'Bearish' ? 'bear' : 'neutral');
  const opts = () => ({ gexConvention: $('selGex').value });

  function setOptions(el, values, current, labelFn) {
    el.innerHTML = values.map(v => `<option value="${esc(v)}">${esc(labelFn ? labelFn(v) : v)}</option>`).join('');
    if (values.includes(current)) el.value = current;
    return el.value || null;
  }

  function participantFor(date) {
    let best = null;
    for (const p of participants) if (p.date < date && (!best || p.date > best.date)) best = p;
    return best;
  }

  function sessionSnaps(symbol, expiry, date) {
    return snapshots.filter(s => s.symbol === symbol && s.expiry === expiry && A.istDateKey(s.ts) === date).sort((a, b) => a.ts - b.ts);
  }

  function analyze(symbol, expiry, date) {
    const key = `${symbol}|${expiry}|${date}|${opts().gexConvention}`;
    if (!memo.has(key)) memo.set(key, A.analyzeSession(sessionSnaps(symbol, expiry, date), opts(), participantFor));
    return memo.get(key);
  }

  function evaluateSymbol(symbol) {
    const sessions = new Set(snapshots.filter(s => s.symbol === symbol).map(s => `${s.expiry}|${A.istDateKey(s.ts)}`));
    const results = [...sessions].map(k => { const [e, d] = k.split('|'); return analyze(symbol, e, d); });
    return { ev: A.evaluate(results, [15, 30, 60, 'next'], 7), sessions: results.length };
  }

  async function reload() {
    snapshots = await S.allSnapshots();
    participants = await S.allParticipants();
    memo.clear();
    refreshSelectors();
  }

  /* ---------- selectors ---------- */
  function refreshSelectors() {
    const symbols = [...new Set(snapshots.map(s => s.symbol))].sort();
    sel.symbol = setOptions($('selSymbol'), symbols, sel.symbol || (symbols.includes('NIFTY') ? 'NIFTY' : symbols[0]));
    const bySym = snapshots.filter(s => s.symbol === sel.symbol);
    const expiries = [...new Set(bySym.map(s => s.expiry))].sort();
    const latestExp = bySym.length ? bySym.reduce((a, b) => (b.ts > a.ts ? b : a)).expiry : null;
    sel.expiry = setOptions($('selExpiry'), expiries, expiries.includes(sel.expiry) ? sel.expiry : latestExp);
    refreshDates();
  }

  function refreshDates() {
    const dates = [...new Set(snapshots.filter(s => s.symbol === sel.symbol && s.expiry === sel.expiry).map(s => A.istDateKey(s.ts)))].sort().reverse();
    sel.date = setOptions($('selDate'), dates, dates.includes(sel.date) ? sel.date : dates[0]);
    refreshSnaps(true);
  }

  function refreshSnaps(toLast) {
    const ss = sel.date ? sessionSnaps(sel.symbol, sel.expiry, sel.date) : [];
    const idxs = ss.map((_, i) => String(i));
    const want = toLast || sel.idx === null || sel.idx >= ss.length ? ss.length - 1 : sel.idx;
    setOptions($('selSnap'), idxs, String(want), i => `${A.istTime(ss[+i].ts)} IST`);
    sel.idx = ss.length ? want : null;
    render();
  }

  /* ---------- rendering ---------- */
  function render() {
    const has = snapshots.length > 0 && sel.idx !== null;
    $('emptyState').hidden = has;
    $('dash').hidden = !has;
    if (!has) return;
    const results = analyze(sel.symbol, sel.expiry, sel.date);
    const r = results[sel.idx];
    $('btnPrev').disabled = sel.idx <= 0;
    $('btnNext').disabled = sel.idx >= results.length - 1;
    renderBias(r);
    renderTriggers(r);
    renderReasons(r);
    renderStats(r, results);
    if (window.MiniChart) {
      const rows = windowRows(r);
      chartOI(r, rows);
      chartChange(r, rows, results);
      chartTrap(r, rows);
      chartGex(r, rows);
      chartTimeline(results);
      chartPcr(results);
      chartPart(r);
    }
    renderChain(r, results);
  }

  function windowRows(r) {
    const n = +$('selRange').value;
    const rows = r.snap.rows;
    const atmIdx = rows.findIndex(x => x.k === r.st.atmStrike);
    return rows.slice(Math.max(0, atmIdx - n), atmIdx + n + 1);
  }

  function renderBias(r) {
    const s = r.signal;
    const lbl = $('biasLabel');
    lbl.textContent = s.label;
    lbl.className = biasClass(s.label);
    $('biasScore').textContent = `score ${s.score >= 0 ? '+' : ''}${s.score.toFixed(2)}`;
    $('biasConf').textContent = `Confidence: ${s.confidence} · ${Math.round(s.agreement * 100)}% of weight agrees · ${s.comps.length} components`;
    $('gaugeDot').style.left = `${50 + 50 * Math.max(-1, Math.min(1, s.score))}%`;

    const { ev } = evaluateSymbol(sel.symbol);
    const h = ev.overall[30].n >= ev.overall.next.n ? 30 : 'next';
    const o = ev.overall[h];
    const b = $('validBadge');
    if (o.n >= 100) {
      const hit = o.hits / o.n;
      b.className = 'badge ' + (hit >= 0.55 ? 'ok' : 'bad');
      b.textContent = `${h === 'next' ? 'Next-upload' : '30-min'} hit rate ${(hit * 100).toFixed(0)}% (n=${o.n})`;
    } else {
      b.className = 'badge warn';
      b.textContent = `Unvalidated (${o.n}/100 signals)`;
    }
  }

  function renderTriggers(r) {
    const t = r.triggers;
    const put = (id, note, x, dir) => {
      $(id).textContent = x ? fmtN(x.strike) : '-';
      $(note).textContent = !x ? '' : x.breakeven
        ? `${x.source}: ~${fmtBig(x.oi)} contracts, est. writer breakeven ${fmtN(x.breakeven, 0)}. ${dir}`
        : `${x.source}.`;
    };
    put('trigUp', 'trigUpNote', t.up, 'A sustained move beyond it may force covering.');
    put('trigDown', 'trigDownNote', t.down, 'A sustained break below it may force covering.');
    const m = r.st.dayMove;
    $('expRange').textContent = m ? `${fmtN(r.snap.spot - m)} – ${fmtN(r.snap.spot + m)}` : '-';
  }

  function renderReasons(r) {
    const ul = $('reasons');
    if (!r.signal.comps.length) { ul.innerHTML = '<li class="muted">Not enough data.</li>'; return; }
    ul.innerHTML = r.signal.comps.map(c => {
      const w = Math.abs(c.score) * 50;
      const style = c.score >= 0 ? `left:50%;width:${w}%;background:${C.green}` : `left:${50 - w}%;width:${w}%;background:${C.red}`;
      return `<li><span>${esc(c.label)} <span class="muted small">(${Math.round(c.weight * 100)}%)</span></span>
        <span class="${c.score > 0.1 ? 'pos' : c.score < -0.1 ? 'neg' : 'muted'}">${c.score >= 0 ? '+' : ''}${c.score.toFixed(2)}</span>
        <span class="why"><div class="bar"><i style="${style}"></i></div><span class="muted small">${esc(c.reason)}</span></span></li>`;
    }).join('');
    if (r.snap.rows.every(x => !x.c.chOi && !x.p.chOi)) ul.innerHTML += '<li class="muted small">This file has no "Chng in OI" values, so today-vs-previous-close components are off.</li>';
    if (!r.flowLast) ul.innerHTML += '<li class="muted small">Optional: a second upload later the same day adds the "since last upload" and "trapped positions" components.</li>';
  }

  function renderStats(r, results) {
    const st = r.st;
    const items = [
      ['Spot (est.)', fmtN(r.snap.spot, 2), r.snap.spotSrc === 'manual' ? 'entered manually' : r.snap.spotSrc === 'csv' ? 'from file' : 'synthetic forward'],
      ['Change vs prev. close (est.)', r.prevClose && r.prevClose.hasChange ? `${r.snap.spot - r.prevClose.spot >= 0 ? '+' : ''}${fmtN(r.snap.spot - r.prevClose.spot, 1)}` : '-', r.prevClose && r.prevClose.hasChange ? `prev. close ~${fmtN(r.prevClose.spot, 1)}` : 'no Chng columns'],
      ['PCR (OI)', st.pcrOI ? st.pcrOI.toFixed(2) : '-', 'puts / calls'],
      ['PCR (Volume)', st.pcrVol ? st.pcrVol.toFixed(2) : '-', ''],
      ['Max pain', fmtN(st.maxPain), `${fmtN(st.maxPain - r.snap.spot)} from spot`],
      ['ATM IV', st.atmIv ? st.atmIv.toFixed(1) + '%' : '-', `ATM ${fmtN(st.atmStrike)}`],
      ['IV skew (98% put − 102% call)', st.ivSkew !== null ? st.ivSkew.toFixed(1) : '-', 'higher = more downside hedging'],
      ['ATM straddle', fmtN(st.straddle, 1), 'approx. move to expiry'],
      ['Resistance (call OI)', fmtN(st.resistance), `call wall ${fmtN(st.callWall)}`],
      ['Support (put OI)', fmtN(st.support), `put wall ${fmtN(st.putWall)}`],
      ['Est. GEX regime', st.gexTotal > 0 ? 'Positive' : 'Negative', st.gammaFlip ? `flip ~${fmtN(st.gammaFlip)}` : `convention ${opts().gexConvention}`],
      ['Days to expiry', st.daysToExpiry.toFixed(2), r.snap.expiry],
      ['Uploads today', String(results.length), `${A.istTime(results[0].snap.ts)}–${A.istTime(results[results.length - 1].snap.ts)} IST`]
    ];
    $('stats').innerHTML = items.map(([k, v, n]) => `<div class="stat"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="n">${esc(n)}</div></div>`).join('');
  }

  /* ---------- charts ---------- */
  const vlinesPlugin = {
    id: 'vlines',
    afterDatasetsDraw(chart) {
      const lines = chart.options.plugins.vlines && chart.options.plugins.vlines.lines;
      if (!lines || !lines.length) return;
      const x = chart.scales.x;
      const { top, bottom } = chart.chartArea;
      const labels = chart.data.labels.map(Number);
      const ctx = chart.ctx;
      lines.forEach((ln, li) => {
        if (ln.value === null || ln.value === undefined) return;
        let px = null;
        for (let i = 0; i < labels.length - 1; i++) {
          if (ln.value >= labels[i] && ln.value <= labels[i + 1]) {
            const f = (ln.value - labels[i]) / (labels[i + 1] - labels[i]);
            px = x.getPixelForValue(i) + f * (x.getPixelForValue(i + 1) - x.getPixelForValue(i));
            break;
          }
        }
        if (px === null) return;
        ctx.save();
        ctx.strokeStyle = ln.color;
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bottom); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = ln.color;
        ctx.font = '11px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText(ln.label, px, top + 10 + li * 12);
        ctx.restore();
      });
    }
  };

  function draw(id, cfg) {
    if (charts[id]) charts[id].destroy();
    charts[id] = new MiniChart($(id), cfg);
  }

  function baseOpts(extra) {
    return Object.assign({
      responsive: true, maintainAspectRatio: false, animation: { duration: 150 },
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { boxWidth: 12, boxHeight: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${fmtBig(c.parsed.y)}` } } },
      scales: { x: { grid: { color: C.grid }, ticks: { maxRotation: 60, autoSkip: true } }, y: { grid: { color: C.grid }, ticks: { callback: v => fmtBig(v) } } }
    }, extra || {});
  }

  function chartOI(r, rows) {
    const o = baseOpts();
    o.plugins.vlines = { lines: [{ value: r.snap.spot, color: C.blue, label: 'Spot' }, { value: r.st.maxPain, color: C.purple, label: 'Max pain' }] };
    draw('chOI', { type: 'bar', data: { labels: rows.map(x => x.k), datasets: [
      { label: 'Call OI', data: rows.map(x => x.c.oi || 0), backgroundColor: C.red },
      { label: 'Put OI', data: rows.map(x => x.p.oi || 0), backgroundColor: C.green }
    ] }, options: o });
  }

  function chartChange(r, rows, results) {
    const mode = $('selChg').value;
    let base = null;
    if (mode === 'session') base = results[0].snap;
    if (mode === 'last') base = sel.idx > 0 ? results[sel.idx - 1].snap : null;
    const bm = base ? new Map(base.rows.map(x => [x.k, x])) : null;
    const diff = (x, side) => {
      if (mode === 'day') return x[side].chOi || 0;
      if (!bm || !bm.get(x.k)) return 0;
      return (x[side].oi || 0) - (bm.get(x.k)[side].oi || 0);
    };
    const o = baseOpts();
    o.plugins.vlines = { lines: [{ value: r.snap.spot, color: C.blue, label: 'Spot' }] };
    draw('chChg', { type: 'bar', data: { labels: rows.map(x => x.k), datasets: [
      { label: 'Call OI change', data: rows.map(x => diff(x, 'c')), backgroundColor: C.red },
      { label: 'Put OI change', data: rows.map(x => diff(x, 'p')), backgroundColor: C.green }
    ] }, options: o });
  }

  function chartTrap(r, rows) {
    const per = new Map(r.trap.per.map(x => [x.k, x]));
    const get = (k, f) => (per.get(k) ? per.get(k)[f].pnl : 0);
    const o = baseOpts();
    o.plugins.vlines = { lines: [
      { value: r.snap.spot, color: C.blue, label: 'Spot' },
      { value: r.triggers.up && r.triggers.up.strike, color: C.green, label: 'Up trigger' },
      { value: r.triggers.down && r.triggers.down.strike, color: C.red, label: 'Down trigger' }
    ] };
    o.plugins.tooltip.callbacks.afterLabel = c => {
      const x = per.get(rows[c.dataIndex].k);
      const f = ['cw', 'cb', 'pw', 'pb'][c.datasetIndex];
      return x && x[f].oi ? `  ~${fmtBig(x[f].oi)} contracts @ est. ${x[f].cost.toFixed(1)}` : '';
    };
    draw('chTrap', { type: 'bar', data: { labels: rows.map(x => x.k), datasets: [
      { label: 'Call writers', data: rows.map(x => get(x.k, 'cw')), backgroundColor: C.red },
      { label: 'Call buyers', data: rows.map(x => get(x.k, 'cb')), backgroundColor: C.orange },
      { label: 'Put writers', data: rows.map(x => get(x.k, 'pw')), backgroundColor: C.green },
      { label: 'Put buyers', data: rows.map(x => get(x.k, 'pb')), backgroundColor: C.teal }
    ] }, options: o });
  }

  function chartGex(r, rows) {
    const g = new Map(r.st.gex.map(x => [x.k, x.v]));
    const data = rows.map(x => g.get(x.k) || 0);
    const o = baseOpts();
    o.plugins.legend.display = false;
    o.plugins.vlines = { lines: [{ value: r.snap.spot, color: C.blue, label: 'Spot' }, { value: r.st.gammaFlip, color: C.amber, label: 'Flip' }] };
    draw('chGex', { type: 'bar', data: { labels: rows.map(x => x.k), datasets: [
      { label: 'Est. net GEX', data, backgroundColor: data.map(v => (v >= 0 ? C.blue : C.amber)) }
    ] }, options: o });
  }

  function chartTimeline(results) {
    const o = baseOpts({
      scales: {
        x: { grid: { color: C.grid } },
        y: { position: 'left', grid: { color: C.grid }, ticks: { callback: v => fmtN(v) } },
        y1: { position: 'right', min: -1, max: 1, grid: { display: false } }
      }
    });
    o.plugins.tooltip.callbacks.label = c => `${c.dataset.label}: ${c.datasetIndex === 0 ? fmtN(c.parsed.y, 2) : c.parsed.y.toFixed(2)}`;
    draw('chTimeline', { type: 'bar', data: { labels: results.map(r => A.istTime(r.snap.ts)), datasets: [
      { type: 'line', label: 'Spot', data: results.map(r => r.snap.spot), borderColor: C.blue, backgroundColor: C.blue, yAxisID: 'y', tension: 0.25,
        pointRadius: results.map((_, i) => (i === sel.idx ? 6 : 2)) },
      { type: 'bar', label: 'Bias score', data: results.map(r => r.signal.score), yAxisID: 'y1',
        backgroundColor: results.map(r => (r.signal.score >= 0 ? 'rgba(34,197,94,.55)' : 'rgba(239,68,68,.55)')) }
    ] }, options: o });
  }

  function chartPcr(results) {
    const o = baseOpts({
      scales: {
        x: { grid: { color: C.grid } },
        y: { position: 'left', grid: { color: C.grid }, title: { display: true, text: 'PCR' } },
        y1: { position: 'right', grid: { display: false }, ticks: { callback: v => fmtN(v) } }
      }
    });
    o.plugins.tooltip.callbacks.label = c => `${c.dataset.label}: ${c.datasetIndex === 0 ? c.parsed.y.toFixed(2) : fmtN(c.parsed.y, 1)}`;
    draw('chPcr', { type: 'line', data: { labels: results.map(r => A.istTime(r.snap.ts)), datasets: [
      { label: 'PCR (OI)', data: results.map(r => r.st.pcrOI), borderColor: C.amber, backgroundColor: C.amber, yAxisID: 'y', tension: 0.25 },
      { label: 'Max pain', data: results.map(r => r.st.maxPain), borderColor: C.purple, backgroundColor: C.purple, yAxisID: 'y1', stepped: true },
      { label: 'Spot', data: results.map(r => r.snap.spot), borderColor: C.blue, backgroundColor: C.blue, yAxisID: 'y1', borderDash: [4, 3], pointRadius: 0 }
    ] }, options: o });
  }

  function chartPart(r) {
    const p = r.part;
    $('partDate').textContent = p ? `(as of ${p.date}, used for ${sel.date})` : '(no participant file dated before this session)';
    if (!p) { if (charts.chPart) { charts.chPart.destroy(); delete charts.chPart; } return; }
    const who = ['FII', 'DII', 'PRO', 'CLIENT'].filter(w => p.participants[w]);
    const cats = [['Index futures', 'futIdxLong', 'futIdxShort'], ['Index calls', 'idxCallLong', 'idxCallShort'],
      ['Index puts', 'idxPutLong', 'idxPutShort'], ['Stock futures', 'futStkLong', 'futStkShort']];
    const colors = { FII: C.blue, DII: C.purple, PRO: C.amber, CLIENT: C.teal };
    const o = baseOpts();
    o.plugins.tooltip.callbacks.label = c => `${c.dataset.label}: net ${fmtBig(c.parsed.y)} contracts`;
    draw('chPart', { type: 'bar', data: { labels: cats.map(c => c[0]), datasets: who.map(w => ({
      label: w === 'PRO' ? 'Pro' : w === 'CLIENT' ? 'Client' : w,
      data: cats.map(([, l, s]) => (p.participants[w][l] || 0) - (p.participants[w][s] || 0)),
      backgroundColor: colors[w]
    })) }, options: o });
  }

  function renderChain(r, results) {
    const first = new Map(results[0].snap.rows.map(x => [x.k, x]));
    const per = new Map(r.trap.per.map(x => [x.k, x]));
    const rows = windowRows(r);
    const S0 = r.snap.spot;
    const ch = (x, side) => (first.get(x.k) ? (x[side].oi || 0) - (first.get(x.k)[side].oi || 0) : 0);
    const cls = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    const wp = (k, f) => (per.get(k) ? per.get(k)[f].pnl : 0);
    let h = `<thead><tr><th>Est. writers P&amp;L</th><th>OI</th><th>Chg OI (today)</th><th>Volume</th><th>IV</th><th>LTP</th>
      <th class="strike">Strike</th><th>LTP</th><th>IV</th><th>Volume</th><th>Chg OI (today)</th><th>OI</th><th>Est. writers P&amp;L</th></tr></thead><tbody>`;
    for (const x of rows) {
      const ic = x.k < S0 ? 'itm-c' : '';
      const ip = x.k > S0 ? 'itm-p' : '';
      const cw = wp(x.k, 'cw'), pw = wp(x.k, 'pw'), cc = ch(x, 'c'), pc = ch(x, 'p');
      h += `<tr class="${x.k === r.st.atmStrike ? 'atm' : ''}">
        <td class="${ic} ${cls(cw)}">${fmtBig(cw)}</td><td class="${ic}">${fmtN(x.c.oi)}</td><td class="${ic} ${cls(cc)}">${fmtN(cc)}</td>
        <td class="${ic}">${fmtN(x.c.vol)}</td><td class="${ic}">${fmtN(x.c.iv, 1)}</td><td class="${ic}">${fmtN(x.c.ltp, 2)}</td>
        <td class="strike">${fmtN(x.k)}</td>
        <td class="${ip}">${fmtN(x.p.ltp, 2)}</td><td class="${ip}">${fmtN(x.p.iv, 1)}</td><td class="${ip}">${fmtN(x.p.vol)}</td>
        <td class="${ip} ${cls(pc)}">${fmtN(pc)}</td><td class="${ip}">${fmtN(x.p.oi)}</td><td class="${ip} ${cls(pw)}">${fmtBig(pw)}</td></tr>`;
    }
    $('chainTable').innerHTML = h + '</tbody>';
  }

  /* ---------- upload ---------- */
  function readText(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsText(file);
    });
  }

  // Optional "_YYYY-MM-DD_HHMM" in a file name sets the snapshot time (IST).
  function timeHint(name) {
    const m = String(name).match(/(\d{4})-(\d{2})-(\d{2})[_ T](\d{2})[:.]?(\d{2})/);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 330 * 60000 : null;
  }

  function stageFromText(name, text, lastModified) {
    try {
      const { rows, meta } = P.parseOptionChainCSV(text);
      const fm = P.parseFilenameMeta(name);
      const est = A.estimateSpot(rows);
      return {
        fileName: name, rows, symbol: fm.symbol || '', expiry: fm.expiry || '',
        ts: timeHint(name) || lastModified || Date.now(),
        spot: meta.underlying || est || '', spotSrc: meta.underlying ? 'csv' : 'synthetic', error: null
      };
    } catch (e) {
      return { fileName: name, error: e.message };
    }
  }

  function renderStage() {
    const t = $('stageTable');
    if (!staged.length) { t.innerHTML = ''; $('btnSaveStage').disabled = true; return; }
    t.innerHTML = `<thead><tr><th class="l">File</th><th class="l">Symbol</th><th class="l">Expiry</th><th class="l">Snapshot time (your clock)</th>
      <th class="l">Spot</th><th>Strikes</th><th class="l">Status</th><th></th></tr></thead><tbody>` +
      staged.map((s, i) => {
        if (s.error) return `<tr><td class="l">${esc(s.fileName)}</td><td class="l neg" colspan="6">${esc(s.error)}</td><td><button class="btn small" data-rm="${i}">Remove</button></td></tr>`;
        const m = A.istMinutes(s.ts);
        const warn = m < 555 || m > 930 ? 'Outside market hours (IST)?' : 'Ready';
        return `<tr><td class="l">${esc(s.fileName)}</td>
          <td class="l"><input type="text" data-i="${i}" data-f="symbol" value="${esc(s.symbol)}"></td>
          <td class="l"><input type="date" data-i="${i}" data-f="expiry" value="${esc(s.expiry)}"></td>
          <td class="l"><input type="datetime-local" data-i="${i}" data-f="ts" value="${toLocalInput(s.ts)}"></td>
          <td class="l"><input type="number" step="0.05" data-i="${i}" data-f="spot" value="${esc(s.spot)}" title="${s.spotSrc === 'synthetic' ? 'Estimated from put-call parity' : ''}"></td>
          <td>${s.rows.length}</td><td class="l ${warn === 'Ready' ? 'pos' : 'neutral'}">${esc(warn)}</td>
          <td><button class="btn small" data-rm="${i}">Remove</button></td></tr>`;
      }).join('') + '</tbody>';
    $('btnSaveStage').disabled = !staged.some(s => !s.error);
  }

  async function saveStaged() {
    const good = staged.filter(s => !s.error);
    const bad = good.find(s => !s.symbol || !/^\d{4}-\d{2}-\d{2}$/.test(s.expiry) || !Number.isFinite(s.ts) || !(+s.spot > 0));
    if (bad) { $('stageMsg').textContent = `Check symbol, expiry, time and spot for ${bad.fileName}.`; return; }
    for (const s of good) {
      await S.putSnapshot({ symbol: s.symbol.trim().toUpperCase(), expiry: s.expiry, ts: s.ts, spot: +s.spot, spotSrc: s.spotSrc, rows: s.rows, fileName: s.fileName });
    }
    const last = good.reduce((a, b) => (b.ts > a.ts ? b : a));
    Object.assign(sel, { symbol: last.symbol.trim().toUpperCase(), expiry: last.expiry, date: A.istDateKey(last.ts), idx: null });
    staged = [];
    renderStage();
    $('fileOC').value = '';
    $('stageMsg').textContent = `Saved ${good.length} snapshot(s).`;
    await reload();
    switchTab('dashboard');
  }

  async function saveParticipant(name, text) {
    const p = P.parseParticipantCSV(text, name);
    if (!p.date) throw new Error(`${name}: date not found in file or file name.`);
    if (!p.participants.FII) throw new Error(`${name}: FII row missing.`);
    await S.putParticipant({ date: p.date, participants: p.participants, fileName: name });
    return p.date;
  }

  async function loadSample() {
    try {
      for (const f of SAMPLE_FILES) {
        const res = await fetch(`samples/${f}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const s = stageFromText(f, await res.text(), null);
        if (s.error) throw new Error(s.error);
        await S.putSnapshot({ symbol: s.symbol, expiry: s.expiry, ts: s.ts, spot: +s.spot, spotSrc: s.spotSrc, rows: s.rows, fileName: f });
      }
      const pr = await fetch(`samples/${SAMPLE_PART}`);
      if (pr.ok) await saveParticipant(SAMPLE_PART, await pr.text());
      Object.assign(sel, { symbol: 'NIFTY', expiry: '2026-12-08', date: '2026-12-07', idx: null });
      await reload();
    } catch (e) {
      alert('Could not load samples (' + e.message + '). If you opened index.html directly from disk, use the GitHub Pages URL instead, or upload the files in samples/ via the Upload tab.');
    }
  }

  /* ---------- accuracy ---------- */
  function renderEval() {
    const symbols = [...new Set(snapshots.map(s => s.symbol))].sort();
    const sym = setOptions($('selEvalSymbol'), symbols, $('selEvalSymbol').value || sel.symbol);
    const t = $('evalTable');
    if (!sym) { t.innerHTML = ''; $('evalNote').textContent = 'No data yet.'; return; }
    const { ev, sessions } = evaluateSymbol(sym);
    const H = ev.horizons;
    const cell = s => (s && s.n ? `<td>${((100 * s.hits) / s.n).toFixed(0)}% <span class="muted small">n=${s.n}</span></td><td class="${s.signedBps >= 0 ? 'pos' : 'neg'}">${(s.signedBps / s.n).toFixed(1)}</td>` : '<td class="muted">-</td><td class="muted">-</td>');
    let h = `<thead><tr><th class="l">Signal</th>${H.map(x => `<th>${x === 'next' ? 'Next upload' : x + ' min'} hit</th><th>avg bps</th>`).join('')}</tr></thead><tbody>`;
    h += `<tr><td class="l"><b>Overall bias</b> <span class="muted small">(Bullish/Bearish only)</span></td>${H.map(x => cell(ev.overall[x])).join('')}</tr>`;
    for (const k of Object.keys(A.LABELS)) if (ev.comps[k]) h += `<tr><td class="l">${esc(A.LABELS[k])}</td>${H.map(x => cell(ev.comps[k][x])).join('')}</tr>`;
    h += `<tr><td class="l muted">Base rate: share of moves up</td>${H.map(x => `<td class="muted">${ev.base[x].n ? ((100 * ev.base[x].up) / ev.base[x].n).toFixed(0) + '%' : '-'} <span class="small">n=${ev.base[x].n}</span></td><td></td>`).join('')}</tr>`;
    t.innerHTML = h + '</tbody>';
    $('evalNote').textContent = `${sessions} session(s) analysed. "avg bps" is the average move in the signal's direction (1 bp = 0.01%). Positive and stable over many sessions is what you want to see.`;
  }

  /* ---------- data tab ---------- */
  function renderData() {
    const ss = [...snapshots].sort((a, b) => b.ts - a.ts);
    $('snapTable').innerHTML = `<thead><tr><th class="l">Date</th><th class="l">Time (IST)</th><th class="l">Symbol</th><th class="l">Expiry</th><th>Spot</th><th>Strikes</th><th class="l">File</th><th></th></tr></thead><tbody>` +
      ss.map(s => `<tr><td class="l">${A.istDateKey(s.ts)}</td><td class="l">${A.istTime(s.ts)}</td><td class="l">${esc(s.symbol)}</td><td class="l">${esc(s.expiry)}</td>
        <td>${fmtN(s.spot, 2)}</td><td>${s.rows.length}</td><td class="l muted">${esc(s.fileName)}</td><td><button class="btn small" data-del="${esc(s.id)}">Delete</button></td></tr>`).join('') + '</tbody>';
    const ps = [...participants].sort((a, b) => (a.date < b.date ? 1 : -1));
    $('partTable').innerHTML = `<thead><tr><th class="l">Date</th><th class="l">File</th><th>FII fut. idx long %</th><th></th></tr></thead><tbody>` +
      ps.map(p => { const sc = A.participantScore(p); return `<tr><td class="l">${esc(p.date)}</td><td class="l muted">${esc(p.fileName)}</td><td>${sc ? sc.futLongPct.toFixed(1) + '%' : '-'}</td><td><button class="btn small" data-delp="${esc(p.date)}">Delete</button></td></tr>`; }).join('') + '</tbody>';
  }

  /* ---------- wiring ---------- */
  function switchTab(name) {
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === `tab-${name}`));
    if (name === 'accuracy') renderEval();
    if (name === 'data') renderData();
    if (name === 'dashboard') render();
  }

  function wire() {
    document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
    $('selSymbol').addEventListener('change', e => { sel.symbol = e.target.value; sel.expiry = null; refreshSelectors(); });
    $('selExpiry').addEventListener('change', e => { sel.expiry = e.target.value; refreshDates(); });
    $('selDate').addEventListener('change', e => { sel.date = e.target.value; refreshSnaps(true); });
    $('selSnap').addEventListener('change', e => { sel.idx = +e.target.value; render(); });
    $('btnPrev').addEventListener('click', () => { if (sel.idx > 0) { sel.idx--; $('selSnap').value = String(sel.idx); render(); } });
    $('btnNext').addEventListener('click', () => { sel.idx++; refreshSnaps(false); });
    $('selRange').addEventListener('change', render);
    $('selChg').addEventListener('change', render);
    $('selGex').addEventListener('change', () => { memo.clear(); render(); });
    $('btnLoadSample').addEventListener('click', loadSample);

    $('fileOC').addEventListener('change', async e => {
      for (const f of e.target.files) staged.push(stageFromText(f.name, await readText(f), f.lastModified));
      staged.sort((a, b) => (a.ts || 0) - (b.ts || 0));
      $('stageMsg').textContent = '';
      renderStage();
    });
    $('stageTable').addEventListener('input', e => {
      const i = e.target.dataset.i;
      const f = e.target.dataset.f;
      if (i === undefined) return;
      const s = staged[+i];
      if (f === 'ts') s.ts = fromLocalInput(e.target.value);
      else if (f === 'spot') { s.spot = e.target.value; s.spotSrc = 'manual'; }
      else s[f] = e.target.value;
    });
    $('stageTable').addEventListener('click', e => {
      if (e.target.dataset.rm !== undefined) { staged.splice(+e.target.dataset.rm, 1); renderStage(); }
    });
    $('btnSaveStage').addEventListener('click', saveStaged);
    $('btnClearStage').addEventListener('click', () => { staged = []; $('fileOC').value = ''; renderStage(); });

    $('filePart').addEventListener('change', async e => {
      const msgs = [];
      for (const f of e.target.files) {
        try { msgs.push(`Saved ${await saveParticipant(f.name, await readText(f))}`); } catch (err) { msgs.push(err.message); }
      }
      $('partMsg').textContent = msgs.join(' · ');
      e.target.value = '';
      await reload();
    });

    $('btnExport').addEventListener('click', async () => {
      const blob = new Blob([JSON.stringify(await S.exportAll())], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `option-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('fileImport').addEventListener('change', async e => {
      const f = e.target.files[0];
      if (!f) return;
      try { $('dataMsg').textContent = `Imported ${await S.importAll(JSON.parse(await readText(f)))} snapshot(s).`; } catch (err) { $('dataMsg').textContent = err.message; }
      e.target.value = '';
      await reload();
      renderData();
    });
    $('btnClearAll').addEventListener('click', async () => {
      if (!confirm('Delete all stored snapshots and participant files from this browser? Export a backup first if needed.')) return;
      await S.clearAll();
      await reload();
      renderData();
    });
    $('snapTable').addEventListener('click', async e => {
      if (!e.target.dataset.del) return;
      await S.deleteSnapshot(e.target.dataset.del);
      await reload();
      renderData();
    });
    $('partTable').addEventListener('click', async e => {
      if (!e.target.dataset.delp) return;
      await S.deleteParticipant(e.target.dataset.delp);
      await reload();
      renderData();
    });
    $('selEvalSymbol').addEventListener('change', renderEval);
  }

  async function init() {
    if (window.MiniChart) {
      MiniChart.defaults.color = C.muted;
      MiniChart.defaults.borderColor = C.grid;
      MiniChart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      MiniChart.register(vlinesPlugin);
    } else {
      document.querySelector('main').insertAdjacentHTML('afterbegin', '<div class="card warn-text">Chart module (js/minichart.js) is missing. Tables and signals still work.</div>');
    }
    wire();
    try { await reload(); } catch (e) {
      document.querySelector('main').insertAdjacentHTML('afterbegin', `<div class="card neg">Browser storage unavailable: ${esc(e.message)}</div>`);
    }
  }

  init();
})();
