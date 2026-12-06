/* Offline tests: node tests/run-tests.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const P = require('../js/parser.js');
const A = require('../js/analytics.js');

const SAMPLES = path.join(__dirname, '..', 'samples');
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

function loadSession() {
  return fs.readdirSync(SAMPLES).filter(f => f.startsWith('option-chain')).sort().map(f => {
    const { rows } = P.parseOptionChainCSV(fs.readFileSync(path.join(SAMPLES, f), 'utf8'));
    const meta = P.parseFilenameMeta(f);
    const [, hhmm] = f.match(/_(\d{4})\.csv$/);
    const ts = Date.UTC(2026, 11, 7, +hhmm.slice(0, 2), +hhmm.slice(2)) - 330 * 60000;
    return { symbol: meta.symbol, expiry: meta.expiry, ts, rows, spot: A.estimateSpot(rows) };
  });
}

test('parses quoted numbers, dashes and mirrored call/put columns', () => {
  const csv = [',CALLS,,PUTS,', ',OI,CHNG IN OI,VOLUME,IV,LTP,CHNG,BID QTY,BID,ASK,ASK QTY,STRIKE,BID QTY,BID,ASK,ASK QTY,CHNG,LTP,IV,VOLUME,CHNG IN OI,OI,',
    ',"1,200","-50","3,000",12.5,101.5,-,"75",101,102,"75","24,500.00","75",88,89,"75",-,88.5,13.1,"2,500","40","1,800",'].join('\n');
  const { rows } = P.parseOptionChainCSV(csv);
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual([rows[0].k, rows[0].c.oi, rows[0].c.chOi, rows[0].c.ltp], [24500, 1200, -50, 101.5]);
  assert.deepStrictEqual([rows[0].p.oi, rows[0].p.chOi, rows[0].p.ltp, rows[0].p.iv], [1800, 40, 88.5, 13.1]);
});

test('extracts symbol and expiry from NSE file names', () => {
  assert.deepStrictEqual(P.parseFilenameMeta('option-chain-ED-NIFTY-11-Dec-2026.csv'), { symbol: 'NIFTY', expiry: '2026-12-11' });
  assert.deepStrictEqual(P.parseFilenameMeta('option-chain-ED-M&M-24-Dec-2026 (1).csv'), { symbol: 'M&M', expiry: '2026-12-24' });
});

test('parses participant OI file with tab-polluted headers', () => {
  const r = P.parseParticipantCSV(fs.readFileSync(path.join(SAMPLES, 'fao_participant_oi_04122026.csv'), 'utf8'));
  assert.strictEqual(r.date, '2026-12-04');
  assert.strictEqual(r.participants.FII.futIdxShort, 190000);
  assert.strictEqual(r.participants.FII.totalShort, 3110000);
});

test('synthetic forward is close to generator spot', () => {
  const s = loadSession();
  [24480, 24470, 24510, 24560, 24620, 24660, 24700].forEach((sp, i) => assert.ok(Math.abs(s[i].spot - sp) < 5, `${s[i].spot} vs ${sp}`));
});

test('max pain and walls are computed', () => {
  const st = A.computeStatic(loadSession()[0], {});
  assert.ok(st.maxPain >= 24300 && st.maxPain <= 24650, String(st.maxPain));
  assert.strictEqual(st.callWall, 24600);
  assert.ok(st.pcrOI > 0 && st.dayMove > 0);
});

test('call writing then squeeze is detected as trapped call writers -> bullish pressure', () => {
  const part = P.parseParticipantCSV(fs.readFileSync(path.join(SAMPLES, 'fao_participant_oi_04122026.csv'), 'utf8'));
  const res = A.analyzeSession(loadSession(), {}, d => (part.date < d ? part : null));
  const first = res[0], afterWriting = res[1], last = res[res.length - 1];
  assert.strictEqual(first.signal.comps.length, 2); // only gamma + participant at first snapshot
  const k = afterWriting.trap.per.find(x => x.k === 24600);
  assert.ok(k.cw.oi > k.cb.oi, 'fresh 24600 call OI tagged to writers when premium fell');
  assert.ok(last.trap.sums.cwLoss > last.trap.sums.pwLoss, 'call writers losing after spot rises');
  assert.ok(last.trap.score > 0);
  assert.ok(last.triggers.up && last.triggers.up.strike >= last.snap.spot);
});

test('evaluation counts hits against later snapshots', () => {
  const ev = A.evaluate([A.analyzeSession(loadSession(), {}, null)], [15, 30], 7);
  assert.ok(ev.base[15].n === 6 && ev.base[30].n === 5);
  assert.ok(ev.overall[15].hits <= ev.overall[15].n);
});

test('OI reduction shrinks tagged lots proportionally', () => {
  const mk = (oi, ltp) => ({ rows: [{ k: 100, c: { oi, ltp }, p: { oi: 0, ltp: 1 } }] });
  const st = new Map();
  A.updateState(st, mk(100, 10), mk(200, 8), 0.005);
  assert.deepStrictEqual([st.get(100).c.w.oi, st.get(100).c.w.cost], [100, 9]);
  A.updateState(st, mk(200, 8), mk(150, 12), 0.005);
  assert.strictEqual(st.get(100).c.w.oi, 50);
});

test('built-in chart draws mixed bar/line charts and tooltips with finite coordinates', () => {
  require('../js/minichart.js');
  const calls = [];
  const ctx = new Proxy({ measureText: t => ({ width: String(t).length * 6 }) }, {
    get: (o, k) => (k in o ? o[k] : (...args) => calls.push([k, args])),
    set: (o, k, v) => { o[k] = v; return true; }
  });
  const handlers = {};
  const canvas = { width: 0, height: 0, style: {}, parentElement: { clientWidth: 600, clientHeight: 300 },
    getContext: () => ctx, addEventListener: (e, f) => { handlers[e] = f; }, removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  let pluginRan = false;
  MiniChart.register({ afterDatasetsDraw: ch => { pluginRan = Number.isFinite(ch.scales.x.getPixelForValue(1)) && ch.chartArea.bottom > ch.chartArea.top; } });
  let afterLabelSeen = false;
  const chart = new MiniChart(canvas, { type: 'bar', data: { labels: ['09:30', '09:45', '10:00'], datasets: [
    { type: 'line', label: 'Spot', data: [24500, 24520, 24490], borderColor: '#38bdf8', pointRadius: [2, 6, 2], stepped: true, borderDash: [4, 3] },
    { type: 'bar', label: 'Bias', data: [0.3, -0.4, null], yAxisID: 'y1', backgroundColor: ['green', 'red', 'red'] }
  ] }, options: { scales: { y1: { position: 'right', min: -1, max: 1, title: { display: true, text: 'score' } } },
    plugins: { tooltip: { callbacks: { afterLabel: () => { afterLabelSeen = true; return 'x'; } } } } } });
  handlers.mousemove({ clientX: 300, clientY: 150 });
  const nums = calls.flatMap(([, a]) => a).filter(v => typeof v === 'number');
  assert.ok(nums.length > 50 && nums.every(Number.isFinite));
  assert.strictEqual(calls.filter(([k]) => k === 'fillRect').length >= 2, true);
  assert.ok(pluginRan && afterLabelSeen && chart.hover === 1);
  chart.destroy();
});

console.log(`\n${passed} tests passed`);
