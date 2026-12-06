/* Parsers for NSE option-chain CSV and participant-wise OI CSV files. */
(function (root) {
  'use strict';

  const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

  function splitCSVLine(line) {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  function num(v) {
    if (v === undefined || v === null) return null;
    const s = String(v).replace(/[",\s]/g, '');
    if (s === '' || s === '-' || s === '--') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function norm(h) {
    return String(h || '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  const OC_FIELDS = {
    'OI': 'oi', 'CHNG IN OI': 'chOi', 'CHANGE IN OI': 'chOi', 'VOLUME': 'vol', 'IV': 'iv',
    'LTP': 'ltp', 'CHNG': 'chg', 'CHANGE': 'chg', 'BID QTY': 'bidQty', 'BID': 'bid',
    'BID PRICE': 'bid', 'ASK': 'ask', 'ASK PRICE': 'ask', 'ASK QTY': 'askQty'
  };

  function toISO(y, m, d) {
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function parseDateText(text) {
    if (!text) return null;
    let m = text.match(/(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[- ,]+(\d{4})/);
    if (m && MONTHS[m[2].toUpperCase()]) return toISO(+m[3], MONTHS[m[2].toUpperCase()], +m[1]);
    m = text.match(/([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{4})/);
    if (m && MONTHS[m[1].toUpperCase()]) return toISO(+m[3], MONTHS[m[1].toUpperCase()], +m[2]);
    return null;
  }

  function parseOptionChainCSV(text) {
    const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim() !== '');
    let headerIdx = -1;
    let strikeCol = -1;
    for (let i = 0; i < Math.min(lines.length, 15); i++) {
      const cells = splitCSVLine(lines[i]).map(norm);
      const sc = cells.findIndex(c => c.startsWith('STRIKE'));
      if (sc >= 0 && cells.includes('OI')) { headerIdx = i; strikeCol = sc; break; }
    }
    if (headerIdx < 0) throw new Error('Could not find the option-chain header row (needs STRIKE and OI columns).');

    const header = splitCSVLine(lines[headerIdx]).map(norm);
    const callCols = {};
    const putCols = {};
    // Call columns sit left of STRIKE; put columns mirror them on the right.
    header.forEach((h, idx) => {
      const f = OC_FIELDS[h];
      if (!f) return;
      if (idx < strikeCol && !(f in callCols)) callCols[f] = idx;
      if (idx > strikeCol && !(f in putCols)) putCols[f] = idx;
    });
    if (!('oi' in callCols) || !('oi' in putCols)) throw new Error('Call or put OI column missing.');

    const pick = (cells, cols) => {
      const o = {};
      for (const f of ['oi', 'chOi', 'vol', 'iv', 'ltp', 'chg', 'bid', 'ask']) o[f] = f in cols ? num(cells[cols[f]]) : null;
      return o;
    };

    const rows = [];
    for (let i = headerIdx + 1; i < lines.length; i++) {
      const cells = splitCSVLine(lines[i]);
      const k = num(cells[strikeCol]);
      if (k === null || k <= 0) continue;
      rows.push({ k, c: pick(cells, callCols), p: pick(cells, putCols) });
    }
    if (!rows.length) throw new Error('No strike rows found.');
    rows.sort((a, b) => a.k - b.k);

    const pre = lines.slice(0, headerIdx).join(' ');
    const um = pre.match(/underlying[^0-9]*([\d,]+(?:\.\d+)?)/i);
    return { rows, meta: { underlying: um ? num(um[1]) : null, asOf: parseDateText(pre) } };
  }

  // NSE downloads look like "option-chain-ED-NIFTY-11-Dec-2026.csv".
  function parseFilenameMeta(name) {
    const base = String(name || '').replace(/\.[^.]+$/, '');
    const m = base.match(/^(.*?)[-_ ](\d{1,2})-([A-Za-z]{3})-(\d{4})/);
    if (!m) return { symbol: null, expiry: null };
    const tokens = m[1].split(/[-_ ]+/).filter(Boolean);
    const symbol = tokens.length ? tokens[tokens.length - 1].toUpperCase() : null;
    const mon = MONTHS[m[3].toUpperCase()];
    return { symbol, expiry: mon ? toISO(+m[4], mon, +m[2]) : null };
  }

  const PART_FIELDS = {
    'FUTURE INDEX LONG': 'futIdxLong', 'FUTURE INDEX SHORT': 'futIdxShort',
    'FUTURE STOCK LONG': 'futStkLong', 'FUTURE STOCK SHORT': 'futStkShort',
    'OPTION INDEX CALL LONG': 'idxCallLong', 'OPTION INDEX PUT LONG': 'idxPutLong',
    'OPTION INDEX CALL SHORT': 'idxCallShort', 'OPTION INDEX PUT SHORT': 'idxPutShort',
    'OPTION STOCK CALL LONG': 'stkCallLong', 'OPTION STOCK PUT LONG': 'stkPutLong',
    'OPTION STOCK CALL SHORT': 'stkCallShort', 'OPTION STOCK PUT SHORT': 'stkPutShort',
    'TOTAL LONG CONTRACTS': 'totalLong', 'TOTAL SHORT CONTRACTS': 'totalShort'
  };

  function parseParticipantCSV(text, fileName) {
    const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim() !== '');
    const hIdx = lines.findIndex(l => norm(splitCSVLine(l)[0]) === 'CLIENT TYPE');
    if (hIdx < 0) throw new Error('Could not find "Client Type" header in participant OI file.');
    const header = splitCSVLine(lines[hIdx]).map(norm);
    const participants = {};
    for (let i = hIdx + 1; i < lines.length; i++) {
      const cells = splitCSVLine(lines[i]);
      const who = norm(cells[0]);
      if (!who) continue;
      const o = {};
      header.forEach((h, idx) => { if (PART_FIELDS[h]) o[PART_FIELDS[h]] = num(cells[idx]) || 0; });
      participants[who] = o;
    }
    let date = parseDateText(lines.slice(0, hIdx).join(' '));
    if (!date && fileName) {
      const m = String(fileName).match(/(\d{2})(\d{2})(\d{4})/);
      if (m) date = toISO(+m[3], +m[2], +m[1]);
    }
    return { date, participants };
  }

  const api = { splitCSVLine, num, parseOptionChainCSV, parseFilenameMeta, parseParticipantCSV, parseDateText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NTTParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
