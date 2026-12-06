/* Generates synthetic NSE-format sample files (not real market data) for testing.
   Run offline: node tests/generate-samples.js */
'use strict';
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'samples');
const EXPIRY = { iso: '2026-12-08', label: '08-Dec-2026' };
const STRIKES = [];
for (let k = 23800; k <= 25200; k += 50) STRIKES.push(k);

function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
function bs(S, K, T, iv, call) {
  const v = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / v;
  const d2 = d1 - v;
  return call ? S * normCdf(d1) - K * normCdf(d2) : K * normCdf(-d2) - S * normCdf(-d1);
}
// Same IV for call and put at a strike keeps put-call parity intact; skew is higher IV below spot.
const ivFor = (S, K) => 0.12 + 0.9 * Math.abs(Math.log(K / S)) + (K < S ? 0.02 : 0);

const times = ['09:30', '09:45', '10:00', '10:15', '10:30', '10:45', '11:00'];
const spots = [24480, 24470, 24510, 24560, 24620, 24660, 24700];

const baseCall = k => Math.round(20000 + 90000 * Math.exp(-((k - 24600) ** 2) / (2 * 250 ** 2)) + (k === 25000 ? 60000 : 0));
const basePut = k => Math.round(20000 + 90000 * Math.exp(-((k - 24350) ** 2) / (2 * 250 ** 2)) + (k === 24000 ? 50000 : 0));

// Scripted intraday OI changes per step: call writing at 24600/24700 early, then a squeeze.
const deltas = [
  {},
  { c: { 24600: 30000, 24700: 25000 }, p: { 24400: 10000 } },
  { c: { 24600: 15000 }, p: { 24500: 20000 } },
  { c: { 24600: -5000 }, p: { 24500: 25000, 24550: 15000 } },
  { c: { 24600: -20000, 24700: 5000 }, p: { 24600: 20000 } },
  { c: { 24600: -15000, 24700: -10000 }, p: { 24600: 15000, 24650: 10000 } },
  { c: { 24700: -10000, 24800: 20000 }, p: { 24650: 10000 } }
];

const fmt = n => (n === null ? '-' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
const q = v => `"${v}"`;

// Previous close: spot 24440, and the OI before the morning's first changes.
const PREV_SPOT = 24440;
const PREV_T = (Date.UTC(2026, 11, 8, 10, 0) - Date.UTC(2026, 11, 4, 10, 0)) / (365 * 86400000);
const overnight = { c: { 24450: 6000, 24500: 8000 }, p: { 24300: 12000, 24400: 9000 } };

fs.mkdirSync(OUT, { recursive: true });
const oi = { c: {}, p: {} };
STRIKES.forEach(k => { oi.c[k] = baseCall(k); oi.p[k] = basePut(k); });
const open = JSON.parse(JSON.stringify(oi));
for (const side of ['c', 'p']) for (const [k, d] of Object.entries(overnight[side])) open[side][k] -= d;
const r20 = x => Math.round(x * 20) / 20;
const prevLtp = (k, call) => r20(Math.max(0.05, bs(PREV_SPOT, k, PREV_T, ivFor(PREV_SPOT, k), call)));
const chg = (ltp, k, call) => fmt(+(ltp - prevLtp(k, call)).toFixed(2));

times.forEach((tm, i) => {
  for (const side of ['c', 'p']) for (const [k, d] of Object.entries(deltas[i][side] || {})) oi[side][k] += d;
  const S = spots[i];
  const [hh, mm] = tm.split(':').map(Number);
  const T = (Date.UTC(2026, 11, 8, 10, 0) - Date.UTC(2026, 11, 7, hh - 5, mm - 30)) / (365 * 86400000);
  const lines = [',CALLS,,,,,,,,,,,PUTS,',
    ',OI,CHNG IN OI,VOLUME,IV,LTP,CHNG,BID QTY,BID,ASK,ASK QTY,STRIKE,BID QTY,BID,ASK,ASK QTY,CHNG,LTP,IV,VOLUME,CHNG IN OI,OI,'];
  for (const k of STRIKES) {
    const cIv = ivFor(S, k, true), pIv = ivFor(S, k, false);
    const c = Math.max(0.05, bs(S, k, T, cIv, true)), p = Math.max(0.05, bs(S, k, T, pIv, false));
    const cl = Math.round(c * 20) / 20, pl = Math.round(p * 20) / 20;
    const cv = Math.round(oi.c[k] * (0.8 + 2 * Math.exp(-Math.abs(k - S) / 200)));
    const pv = Math.round(oi.p[k] * (0.8 + 2 * Math.exp(-Math.abs(k - S) / 200)));
    lines.push(['', q(fmt(oi.c[k])), q(fmt(oi.c[k] - open.c[k])), q(fmt(cv)), fmt(+(cIv * 100).toFixed(2)), fmt(cl), chg(cl, k, true),
      q(fmt(1500)), fmt(Math.max(0.05, cl - 0.5)), fmt(cl + 0.5), q(fmt(1500)), q(fmt(k) + '.00'),
      q(fmt(1500)), fmt(Math.max(0.05, pl - 0.5)), fmt(pl + 0.5), q(fmt(1500)), chg(pl, k, false), fmt(pl), fmt(+(pIv * 100).toFixed(2)),
      q(fmt(pv)), q(fmt(oi.p[k] - open.p[k])), q(fmt(oi.p[k])), ''].join(','));
  }
  const name = `option-chain-ED-NIFTY-${EXPIRY.label}_2026-12-07_${tm.replace(':', '')}.csv`;
  fs.writeFileSync(path.join(OUT, name), lines.join('\n') + '\n');
});

const part = [
  '"Participant wise Open Interest (no. of contracts) in Equity Derivatives as on Dec 04, 2026"',
  'Client Type,Future Index Long,Future Index Short,Future Stock Long,Future Stock Short\t,Option Index Call Long,Option Index Put Long,Option Index Call Short,Option Index Put Short,Option Stock Call Long,Option Stock Put Long,Option Stock Call Short,Option Stock Put Short,Total Long Contracts\t,Total Short Contracts',
  'Client,210000,95000,2100000,450000,1500000,1350000,1250000,1600000,700000,350000,500000,300000,7210000,5845000',
  'DII,60000,20000,150000,2600000,0,40000,0,0,0,0,0,0,250000,2620000',
  'FII,85000,190000,1250000,1700000,600000,550000,520000,480000,150000,80000,120000,100000,2715000,3110000',
  'Pro,90000,140000,500000,250000,1100000,900000,1430000,770000,300000,250000,330000,280000,3140000,3450000',
  'TOTAL,445000,445000,4000000,5000000,3200000,2840000,3200000,2850000,1150000,680000,950000,680000,13315000,15025000'
];
fs.writeFileSync(path.join(OUT, 'fao_participant_oi_04122026.csv'), part.join('\n') + '\n');
console.log('Samples written to', OUT);
