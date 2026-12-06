/* Analytics: static chain metrics, estimated session positions ("trapped" sides),
   OI-flow classification, estimated GEX, bias scoring and signal evaluation.
   Every estimate here rests on stated assumptions; see README. */
(function (root) {
  'use strict';

  const IST_OFFSET = 330 * 60000;
  const MS_MIN = 60000;
  const MS_YEAR = 365 * 86400000;
  const MARKET_CLOSE_MIN = 15 * 60 + 30;
  const SESSION_MIN = 375;

  const istDateKey = ts => new Date(ts + IST_OFFSET).toISOString().slice(0, 10);
  const istMinutes = ts => { const d = new Date(ts + IST_OFFSET); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  const istTime = ts => new Date(ts + IST_OFFSET).toISOString().slice(11, 16);
  const expiryTs = exp => { const [y, m, d] = exp.split('-').map(Number); return Date.UTC(y, m - 1, d, 10, 0, 0); };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const sign = x => (x > 0 ? 1 : x < 0 ? -1 : 0);
  const median = a => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
  const maxBy = (arr, f) => arr.reduce((best, r) => (best === null || f(r) > f(best) ? r : best), null);
  const normPdf = x => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

  function bsGamma(S, K, T, sigma) {
    if (!(S > 0 && K > 0 && T > 0 && sigma > 0)) return 0;
    const v = sigma * Math.sqrt(T);
    const d1 = (Math.log(S / K) + 0.5 * sigma * sigma * T) / v;
    return normPdf(d1) / (S * v);
  }

  // Synthetic forward from put-call parity near ATM: F = K + C - P.
  function estimateSpot(rows) {
    const c = rows.filter(r => r.c.ltp > 0 && r.p.ltp > 0)
      .map(r => ({ d: Math.abs(r.c.ltp - r.p.ltp), f: r.k + r.c.ltp - r.p.ltp }))
      .sort((a, b) => a.d - b.d);
    if (!c.length) return null;
    return Math.round(median(c.slice(0, 3).map(x => x.f)) * 100) / 100;
  }

  function nearestRow(rows, x) {
    return rows.reduce((b, r) => (b === null || Math.abs(r.k - x) < Math.abs(b.k - x) ? r : b), null);
  }

  function inWindow(k, S, pct) { return Math.abs(k - S) <= S * pct; }

  function computeStatic(snap, opts) {
    const o = Object.assign({ gexConvention: 'A' }, opts);
    const rows = snap.rows;
    const S = snap.spot;
    let cOI = 0, pOI = 0, cVol = 0, pVol = 0;
    for (const r of rows) { cOI += r.c.oi || 0; pOI += r.p.oi || 0; cVol += r.c.vol || 0; pVol += r.p.vol || 0; }

    let maxPain = null, mpVal = Infinity;
    for (const s of rows) {
      let v = 0;
      for (const r of rows) {
        if (s.k > r.k) v += (r.c.oi || 0) * (s.k - r.k);
        else if (s.k < r.k) v += (r.p.oi || 0) * (r.k - s.k);
      }
      if (v < mpVal) { mpVal = v; maxPain = s.k; }
    }

    const atm = nearestRow(rows, S);
    const ivs = [atm.c.iv, atm.p.iv].filter(v => v > 0);
    const atmIv = ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : null;
    const straddle = (atm.c.ltp || 0) + (atm.p.ltp || 0);
    const above = rows.filter(r => r.k >= S);
    const below = rows.filter(r => r.k <= S);
    const resistance = above.length ? maxBy(above, r => r.c.oi || 0).k : null;
    const support = below.length ? maxBy(below, r => r.p.oi || 0).k : null;

    const T = Math.max((expiryTs(snap.expiry) - snap.ts) / MS_YEAR, 15 * MS_MIN / MS_YEAR);
    const ivOf = v => (v > 0 ? v : atmIv || 0) / 100;
    // Convention A: dealers long calls / short puts (common public convention).
    // Convention B: option writers (treated as dealers) short both calls and puts.
    const gexAt = spot => {
      const per = [];
      let tot = 0;
      for (const r of rows) {
        const cg = bsGamma(spot, r.k, T, ivOf(r.c.iv)) * (r.c.oi || 0);
        const pg = bsGamma(spot, r.k, T, ivOf(r.p.iv)) * (r.p.oi || 0);
        const net = (o.gexConvention === 'B' ? -(cg + pg) : cg - pg) * spot * spot * 0.01;
        per.push(net);
        tot += net;
      }
      return { per, tot };
    };
    const g = gexAt(S);
    const gex = rows.map((r, i) => ({ k: r.k, v: g.per[i] }));
    let gammaFlip = null;
    if (o.gexConvention === 'A') {
      let prev = null;
      for (let i = 0; i <= 80; i++) {
        const sp = S * (0.95 + i * 0.1 / 80);
        const t = gexAt(sp).tot;
        if (prev && sign(prev.t) !== sign(t) && sign(t) !== 0) {
          const x = prev.sp + (sp - prev.sp) * (-prev.t) / (t - prev.t);
          if (gammaFlip === null || Math.abs(x - S) < Math.abs(gammaFlip - S)) gammaFlip = x;
        }
        prev = { sp, t };
      }
    }
    const pinRow = maxBy(gex.filter(x => inWindow(x.k, S, 0.03)), x => Math.abs(x.v));

    const putSkewRow = nearestRow(rows, S * 0.98);
    const callSkewRow = nearestRow(rows, S * 1.02);
    const ivSkew = putSkewRow.p.iv > 0 && callSkewRow.c.iv > 0 ? putSkewRow.p.iv - callSkewRow.c.iv : null;

    const minsLeft = clamp(MARKET_CLOSE_MIN - istMinutes(snap.ts), 0, SESSION_MIN) || SESSION_MIN;
    const dayMove = atmIv ? S * (atmIv / 100) * Math.sqrt(minsLeft / (SESSION_MIN * 252)) : null;

    return {
      spot: S, cOI, pOI, cVol, pVol,
      pcrOI: cOI ? pOI / cOI : null, pcrVol: cVol ? pVol / cVol : null,
      maxPain, atmStrike: atm.k, atmIv, straddle, resistance, support,
      callWall: maxBy(rows, r => r.c.oi || 0).k, putWall: maxBy(rows, r => r.p.oi || 0).k,
      gex, gexTotal: g.tot, gammaFlip, pinStrike: pinRow ? pinRow.k : null,
      ivSkew, dayMove, minsLeft, daysToExpiry: T * 365
    };
  }

  function emptySide() { return { b: { oi: 0, cost: 0 }, w: { oi: 0, cost: 0 } }; }

  function addLot(lot, qty, price) {
    if (qty <= 0) return;
    lot.cost = (lot.cost * lot.oi + price * qty) / (lot.oi + qty);
    lot.oi += qty;
  }

  /* Session position estimate. For each rise in OI between snapshots, the new contracts are
     tagged to the side that probably initiated them: premium up -> buyers, premium down -> writers,
     flat -> split. Entry cost = average premium over that interval. Falls in OI reduce both
     tagged lots proportionally. This is an assumption-driven estimate, not observed ownership. */
  function updateState(state, prev, cur, flatTol) {
    const prevMap = new Map(prev.rows.map(r => [r.k, r]));
    for (const r of cur.rows) {
      const pr = prevMap.get(r.k);
      if (!pr) continue;
      if (!state.has(r.k)) state.set(r.k, { c: emptySide(), p: emptySide() });
      const st = state.get(r.k);
      for (const side of ['c', 'p']) {
        const dOI = (r[side].oi || 0) - (pr[side].oi || 0);
        const ltp = r[side].ltp;
        const pltp = pr[side].ltp;
        if (!dOI || !(ltp > 0)) continue;
        const s = st[side];
        if (dOI > 0) {
          const mid = pltp > 0 ? (ltp + pltp) / 2 : ltp;
          const rel = pltp > 0 ? (ltp - pltp) / pltp : 0;
          const buyShare = rel > flatTol ? 1 : rel < -flatTol ? 0 : 0.5;
          addLot(s.b, dOI * buyShare, mid);
          addLot(s.w, dOI * (1 - buyShare), mid);
        } else {
          const tot = s.b.oi + s.w.oi;
          if (tot > 0) {
            const f = Math.max(0, (tot + dOI) / tot);
            s.b.oi *= f;
            s.w.oi *= f;
          }
        }
      }
    }
  }

  function cloneState(state) {
    const m = new Map();
    for (const [k, v] of state) m.set(k, JSON.parse(JSON.stringify(v)));
    return m;
  }

  function aggregateTrap(state, snap, pct) {
    const per = [];
    const sums = { cwLoss: 0, cbLoss: 0, pwLoss: 0, pbLoss: 0, cwOi: 0, cbOi: 0, pwOi: 0, pbOi: 0 };
    for (const r of snap.rows) {
      const st = state.get(r.k);
      if (!st) continue;
      const item = { k: r.k };
      for (const side of ['c', 'p']) {
        const ltp = r[side].ltp;
        const s = st[side];
        const bp = ltp > 0 ? (ltp - s.b.cost) * s.b.oi : 0;
        const wp = ltp > 0 ? (s.w.cost - ltp) * s.w.oi : 0;
        item[side + 'b'] = { oi: s.b.oi, cost: s.b.cost, pnl: bp };
        item[side + 'w'] = { oi: s.w.oi, cost: s.w.cost, pnl: wp };
        if (inWindow(r.k, snap.spot, pct)) {
          sums[side + 'bLoss'] += Math.max(0, -bp);
          sums[side + 'wLoss'] += Math.max(0, -wp);
          sums[side + 'bOi'] += s.b.oi;
          sums[side + 'wOi'] += s.w.oi;
        }
      }
      per.push(item);
    }
    // Losing call writers / put buyers may cover by buying (upside fuel);
    // losing put writers / call buyers may exit by selling (downside fuel). Buyers weighted half.
    const bull = sums.cwLoss + 0.5 * sums.pbLoss;
    const bear = sums.pwLoss + 0.5 * sums.cbLoss;
    const total = bull + bear;
    return { per, sums, total, score: total > 0 ? (bull - bear) / total : 0 };
  }

  function classifyFlow(a, b, pct, flatTol) {
    const prevMap = new Map(a.rows.map(r => [r.k, r]));
    const t = { c: { LB: 0, SB: 0, SC: 0, LU: 0, dOI: 0 }, p: { LB: 0, SB: 0, SC: 0, LU: 0, dOI: 0 } };
    for (const r of b.rows) {
      if (!inWindow(r.k, b.spot, pct)) continue;
      const pr = prevMap.get(r.k);
      if (!pr) continue;
      for (const side of ['c', 'p']) {
        const dOI = (r[side].oi || 0) - (pr[side].oi || 0);
        const pl = pr[side].ltp, l = r[side].ltp;
        t[side].dOI += dOI;
        if (!dOI || !(pl > 0 && l > 0)) continue;
        const rel = (l - pl) / pl;
        if (Math.abs(rel) <= flatTol) continue;
        const key = dOI > 0 ? (rel > 0 ? 'LB' : 'SB') : (rel > 0 ? 'SC' : 'LU');
        t[side][key] += Math.abs(dOI);
      }
    }
    const bull = t.p.SB + t.c.SC + 0.7 * t.c.LB + 0.5 * t.p.LU;
    const bear = t.c.SB + t.p.SC + 0.7 * t.p.LB + 0.5 * t.c.LU;
    const tot = bull + bear;
    return { ...t, bull, bear, score: tot > 0 ? (bull - bear) / tot : 0 };
  }

  function findTriggers(trapPer, snap, st) {
    const S = snap.spot;
    const ups = trapPer.filter(x => x.k >= S && x.cw.oi > 0);
    const downs = trapPer.filter(x => x.k <= S && x.pw.oi > 0);
    const up = maxBy(ups, x => x.cw.oi);
    const down = maxBy(downs, x => x.pw.oi);
    return {
      up: up ? { strike: up.k, breakeven: up.k + up.cw.cost, oi: up.cw.oi, source: 'est. fresh call writing' }
        : st.resistance ? { strike: st.resistance, breakeven: null, oi: null, source: 'highest call OI above spot' } : null,
      down: down ? { strike: down.k, breakeven: down.k - down.pw.cost, oi: down.pw.oi, source: 'est. fresh put writing' }
        : st.support ? { strike: st.support, breakeven: null, oi: null, source: 'highest put OI below spot' } : null
    };
  }

  function participantScore(part) {
    const f = part && part.participants && part.participants.FII;
    if (!f) return null;
    const futTot = f.futIdxLong + f.futIdxShort;
    const fut = futTot ? (f.futIdxLong - f.futIdxShort) / futTot : 0;
    const optTot = f.idxCallLong + f.idxCallShort + f.idxPutLong + f.idxPutShort;
    const opt = optTot ? ((f.idxCallLong - f.idxCallShort) - (f.idxPutLong - f.idxPutShort)) / optTot : 0;
    return {
      score: clamp(0.6 * fut + 0.4 * opt, -1, 1),
      futLongPct: futTot ? (100 * f.futIdxLong) / futTot : null,
      optNet: opt
    };
  }

  const WEIGHTS = { trap: 0.35, flowSession: 0.25, flowLast: 0.15, gamma: 0.1, participant: 0.15 };
  const LABELS = {
    trap: 'Trapped-side pressure', flowSession: 'Session OI flow', flowLast: 'Last-interval OI flow',
    gamma: 'Estimated gamma regime', participant: 'FII positioning (prev. day)'
  };

  function buildSignal(ctx) {
    const { st, trap, flowLast, flowSession, part, prevSpot, snap, nSnaps } = ctx;
    const comps = [];
    const fmt = x => Math.round(x).toLocaleString('en-IN');
    if (trap.total > 0) {
      comps.push({ key: 'trap', score: trap.score,
        reason: `Est. losses: call writers ${fmt(trap.sums.cwLoss)}, put writers ${fmt(trap.sums.pwLoss)}, call buyers ${fmt(trap.sums.cbLoss)}, put buyers ${fmt(trap.sums.pbLoss)} (premium pts x contracts).` });
    }
    if (flowSession && flowSession.bull + flowSession.bear > 0) {
      comps.push({ key: 'flowSession', score: flowSession.score,
        reason: `Since first snapshot: put writing ${fmt(flowSession.p.SB)}, call writing ${fmt(flowSession.c.SB)}, call short-covering ${fmt(flowSession.c.SC)}, put short-covering ${fmt(flowSession.p.SC)}.` });
    }
    if (flowLast && flowLast.bull + flowLast.bear > 0) {
      comps.push({ key: 'flowLast', score: flowLast.score,
        reason: `Last interval: bullish flow ${fmt(flowLast.bull)} vs bearish flow ${fmt(flowLast.bear)} (weighted contracts).` });
    }
    if (st.gexTotal > 0 && st.pinStrike !== null) {
      const scale = st.dayMove || snap.spot * 0.005;
      comps.push({ key: 'gamma', score: 0.6 * clamp((st.pinStrike - snap.spot) / scale, -1, 1),
        reason: `Positive est. gamma: price may be pulled toward ${st.pinStrike}. Depends on dealer-side assumption.` });
    } else if (st.gexTotal < 0 && prevSpot) {
      comps.push({ key: 'gamma', score: 0.5 * sign(snap.spot - prevSpot),
        reason: 'Negative est. gamma: moves may extend in the current direction. Depends on dealer-side assumption.' });
    }
    if (part) {
      const ps = participantScore(part);
      if (ps) comps.push({ key: 'participant', score: ps.score,
        reason: `FII index futures ${ps.futLongPct.toFixed(0)}% long; FII net index options tilt ${(ps.optNet * 100).toFixed(0)}% (as of ${part.date}).` });
    }

    let wSum = 0, sSum = 0;
    for (const c of comps) { c.weight = WEIGHTS[c.key]; c.label = LABELS[c.key]; wSum += c.weight; sSum += c.weight * c.score; }
    const score = wSum ? sSum / wSum : 0;
    let agree = 0;
    for (const c of comps) if (sign(c.score) === sign(score) && Math.abs(c.score) > 0.1) agree += c.weight;
    const agreement = wSum ? agree / wSum : 0;
    const strength = Math.abs(score) * agreement;
    const label = score > 0.25 ? 'Bullish' : score < -0.25 ? 'Bearish' : 'Neutral';
    // Fewer than 3 snapshots means too little flow history to rate above Low.
    const confidence = label === 'Neutral' || (nSnaps || 0) < 3 ? 'Low' : strength > 0.45 ? 'High' : strength > 0.25 ? 'Medium' : 'Low';
    return { score, label, confidence, agreement, comps };
  }

  function analyzeSession(snaps, opts, participantFor) {
    const o = Object.assign({ windowPct: 0.03, flatTol: 0.005, gexConvention: 'A' }, opts);
    const sorted = [...snaps].sort((a, b) => a.ts - b.ts);
    const state = new Map();
    const part = participantFor ? participantFor(istDateKey(sorted[0].ts)) : null;
    return sorted.map((snap, i) => {
      const st = computeStatic(snap, o);
      let flowLast = null, flowSession = null;
      if (i > 0) {
        updateState(state, sorted[i - 1], snap, o.flatTol);
        flowLast = classifyFlow(sorted[i - 1], snap, o.windowPct, o.flatTol);
        if (i > 1) flowSession = classifyFlow(sorted[0], snap, o.windowPct, o.flatTol);
      }
      const trap = aggregateTrap(state, snap, o.windowPct);
      const triggers = findTriggers(trap.per, snap, st);
      const signal = buildSignal({ st, trap, flowLast, flowSession, part, prevSpot: i > 0 ? sorted[i - 1].spot : null, snap, nSnaps: i + 1 });
      return { snap, st, trap, flowLast, flowSession, triggers, signal, part };
    });
  }

  /* Evaluate signals against later spot in the same session. Hit = sign of move matches bias.
     Base rate (share of up moves) is reported so hit rates can be judged against chance. */
  function evaluate(sessions, horizons, tolMin) {
    const H = horizons || [15, 30, 60];
    const tol = (tolMin || 7) * MS_MIN;
    const mk = () => Object.fromEntries(H.map(h => [h, { n: 0, hits: 0, signedBps: 0 }]));
    const overall = mk();
    const base = Object.fromEntries(H.map(h => [h, { n: 0, up: 0 }]));
    const comps = {};
    for (const res of sessions) {
      for (let i = 0; i < res.length; i++) {
        const r = res[i];
        for (const h of H) {
          const target = r.snap.ts + h * MS_MIN;
          let best = null;
          for (let j = i + 1; j < res.length; j++) {
            const d = Math.abs(res[j].snap.ts - target);
            if (d <= tol && (!best || d < best.d)) best = { d, s: res[j].snap.spot };
          }
          if (!best) continue;
          const ret = ((best.s - r.snap.spot) / r.snap.spot) * 10000;
          if (ret === 0) continue;
          base[h].n++;
          if (ret > 0) base[h].up++;
          const dir = r.signal.label === 'Bullish' ? 1 : r.signal.label === 'Bearish' ? -1 : 0;
          if (dir) {
            overall[h].n++;
            if (sign(ret) === dir) overall[h].hits++;
            overall[h].signedBps += dir * ret;
          }
          for (const c of r.signal.comps) {
            if (Math.abs(c.score) < 0.2) continue;
            comps[c.key] = comps[c.key] || mk();
            const s = comps[c.key][h];
            s.n++;
            if (sign(ret) === sign(c.score)) s.hits++;
            s.signedBps += sign(c.score) * ret;
          }
        }
      }
    }
    return { horizons: H, overall, base, comps };
  }

  const api = {
    istDateKey, istMinutes, istTime, expiryTs, bsGamma, estimateSpot, computeStatic, updateState,
    aggregateTrap, classifyFlow, findTriggers, participantScore, buildSignal, analyzeSession, evaluate,
    cloneState, LABELS, WEIGHTS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NTTAnalytics = api;
})(typeof window !== 'undefined' ? window : globalThis);
