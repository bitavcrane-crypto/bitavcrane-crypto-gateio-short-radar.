// Три індикатори з TradingView: VK22 v3 (цикл пампу), VK 22 Рівні (1h·4h·1D), VK 18 v6. Значення за замовчуванням, як у Pine.
// Вхід: bars [{t(ms),o,h,l,c,v}] закриті свічки за зростанням часу.
(function (root) {
  const fin = Number.isFinite;
  const arr = (n, v = NaN) => new Array(n).fill(v);
  const map = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const back = (a, i, k) => (i - k >= 0 ? a[i - k] : NaN);
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  function sum(a, len) { const n = a.length, o = arr(n); for (let i = len - 1; i < n; i++) { let s = 0; for (let j = i - len + 1; j <= i; j++) s += a[j]; o[i] = s; } return o; }
  const sma = (a, len) => sum(a, len).map((v) => v / len);
  function ema(a, len) { const al = 2 / (len + 1), o = arr(a.length); let p = NaN; for (let i = 0; i < a.length; i++) { if (fin(a[i])) p = fin(p) ? al * a[i] + (1 - al) * p : a[i]; o[i] = p; } return o; }
  function rma(a, len) { const o = arr(a.length); let p = NaN, q = []; for (let i = 0; i < a.length; i++) { if (!fin(a[i])) continue; if (fin(p)) p = (a[i] + (len - 1) * p) / len; else { q.push(a[i]); if (q.length === len) p = q.reduce((s, v) => s + v, 0) / len; } o[i] = p; } return o; }
  function stdev(a, len, unbiased) { const n = a.length, o = arr(n); for (let i = len - 1; i < n; i++) { let s = 0; for (let j = i - len + 1; j <= i; j++) s += a[j]; const m = s / len; let q = 0; for (let j = i - len + 1; j <= i; j++) q += (a[j] - m) ** 2; o[i] = Math.sqrt(q / (unbiased ? len - 1 : len)); } return o; }
  function median(a, len) { const n = a.length, o = arr(n); for (let i = len - 1; i < n; i++) { const s = a.slice(i - len + 1, i + 1).sort((x, y) => x - y); o[i] = len % 2 ? s[(len - 1) / 2] : (s[len / 2 - 1] + s[len / 2]) / 2; } return o; }
  const highest = (a, len) => a.map((_, i) => (i >= len - 1 ? Math.max(...a.slice(i - len + 1, i + 1)) : NaN));
  const lowest = (a, len) => a.map((_, i) => (i >= len - 1 ? Math.min(...a.slice(i - len + 1, i + 1)) : NaN));
  function base(bars) {
    const n = bars.length, O = bars.map((b) => +b.o), H = bars.map((b) => +b.h), L = bars.map((b) => +b.l), C = bars.map((b) => +b.c), V = bars.map((b) => +b.v || 0);
    const TR = map(n, (i) => (i ? Math.max(H[i] - L[i], Math.abs(H[i] - C[i - 1]), Math.abs(L[i] - C[i - 1])) : H[i] - L[i]));
    const obv = arr(n, 0); for (let i = 1; i < n; i++) obv[i] = obv[i - 1] + Math.sign(C[i] - C[i - 1]) * V[i];
    return { n, O, H, L, C, V, TR, obv };
  }
  function dmi(B, len) {
    const { n, H, L, TR } = B;
    const up = map(n, (i) => (i ? H[i] - H[i - 1] : NaN)), dn = map(n, (i) => (i ? L[i - 1] - L[i] : NaN));
    const pdm = map(n, (i) => (i ? (up[i] > dn[i] && up[i] > 0 ? up[i] : 0) : NaN)), mdm = map(n, (i) => (i ? (dn[i] > up[i] && dn[i] > 0 ? dn[i] : 0) : NaN));
    const tr = rma(map(n, (i) => (i ? TR[i] : NaN)), len), rp = rma(pdm, len), rm = rma(mdm, len);
    let lp = 0, lm = 0; const plus = arr(n), minus = arr(n);
    for (let i = 0; i < n; i++) { const p = 100 * rp[i] / tr[i], m = 100 * rm[i] / tr[i]; if (fin(p)) lp = p; if (fin(m)) lm = m; plus[i] = lp; minus[i] = lm; }
    const adx = rma(map(n, (i) => (fin(tr[i]) ? Math.abs(plus[i] - minus[i]) / (plus[i] + minus[i] || 1) : NaN)), len).map((v) => 100 * v);
    return adx;
  }

  // ---------- VK22 v3 · Цикл пампу ----------
  const DEC22 = [0.0081, 0.0101, 0.0116, 0.0130, 0.0146, 0.0163, 0.0185, 0.0217, 0.0276];
  function v3(bars) {
    const B = base(bars), { n, O, H, L, C, V, TR, obv } = B;
    const e21 = ema(C, 21), low7 = lowest(L, 168), hi24 = highest(H, 24);
    const run7 = map(n, (i) => C[i] / low7[i] - 1), run7Max = highest(run7.map((v) => (fin(v) ? v : -1)), 24);
    const volA = sma(V, 6), volMed = median(V, 168), volE = sma(V, 3);
    const volx = map(n, (i) => { const m = back(volMed, i, 6); return m > 0 ? volA[i] / m : NaN; });
    const volx1 = map(n, (i) => { const m = back(volMed, i, 1); return m > 0 ? V[i] / m : NaN; });
    const volx3 = map(n, (i) => { const m = back(volMed, i, 3); return m > 0 ? volE[i] / m : NaN; });
    const ext = map(n, (i) => C[i] / e21[i] - 1), extMax = highest(ext, 24);
    const a10 = rma(TR, 10), a100 = rma(TR, 100), atr14 = rma(TR, 14);
    const hc = highest(C, 20), lc = lowest(C, 20), path = sum(map(n, (i) => (i ? Math.abs(C[i] - C[i - 1]) : 0)), 20);
    const dP = map(n, (i) => C[i] - e21[i]), sP = stdev(dP, 100), obvE = ema(obv, 21), dO = map(n, (i) => obv[i] - obvE[i]), sO = stdev(dO, 100);
    const adx = dmi(B, 14);
    const out = { start: arr(n, false), cls: arr(n, 0), pull: arr(n, false), early: arr(n, false), rev: arr(n, false), brk: arr(n, false), inRun: arr(n, false), runBars: arr(n, 0), q: arr(n, 0), dhi24: arr(n), run7, volx, ema: e21 };
    let lastS = null, lastR = null, lastE = null, inRun = false, runStart = 0;
    for (let i = 0; i < n; i++) {
      const warm = i >= 400, dhi = C[i] / hi24[i] - 1, hot = run7Max[i] >= 0.6, ret = C[i] / back(C, i, 6) - 1;
      const dev = C[i] / e21[i] - 1, vhf = (hc[i] - lc[i]) / path[i];
      const q = [vhf >= 0.5, volx[i] >= 3, volx1[i] >= 4.4, dP[i] / sP[i] >= 2.8, dO[i] / sO[i] >= 2.5, a10[i] / a100[i] >= 1.4, dev >= 0.07, adx[i] >= 30].filter(Boolean).length;
      const onTop = dhi > -0.005, pullbk = dhi <= -0.05, cls = q >= 6 && !onTop ? 1 : onTop && q <= 5 ? 3 : 2;
      const xu = i > 0 && C[i] < e21[i] && C[i - 1] >= e21[i - 1];
      const start = warm && ret >= 0.08 && volx[i] >= 2 && run7[i] >= 0 && (lastS === null || i - lastS >= 48);
      const rev = warm && hot && C[i] >= 0.85 * hi24[i] && C[i] < O[i] && C[i] / back(C, i, 3) - 1 <= -0.04 && (lastR === null || i - lastR >= 48);
      const brk = warm && xu && hot && extMax[i] >= 0.10;
      const eraw = warm && C[i] / back(C, i, 3) - 1 >= 0.04 && volx3[i] >= 2 && run7[i] >= 0 && (lastE === null || i - lastE >= 24);
      if (start) lastS = i; if (rev) lastR = i; if (eraw) lastE = i;
      if (start) { inRun = true; runStart = i; } else if (inRun && (C[i] < e21[i] || i - runStart >= 240)) inRun = false;
      out.start[i] = start; out.cls[i] = cls; out.pull[i] = pullbk; out.early[i] = eraw && !start && !onTop; out.rev[i] = rev; out.brk[i] = brk; out.inRun[i] = inRun; out.runBars[i] = inRun ? i - runStart : 0; out.q[i] = q; out.dhi24[i] = dhi;
    }
    out.atrp = map(n, (i) => atr14[i] / C[i]);
    return out;
  }

  // ---------- VK 18 v6 (сигнали: режим OBV, фільтр «Строгий», флет за ATR, повтори крапкою) ----------
  const DEC18 = [0.00889938, 0.01104899, 0.01267931, 0.01420249, 0.01581956, 0.01761919, 0.01977613, 0.02274912, 0.02793532];
  function v18(bars, mode) {
    mode = mode || (root.VK3 && root.VK3.mode) || 'both';
    const B = base(bars), { n, C, V, TR, obv } = B;
    const obvMa = ema(obv, 21), prMa = ema(C, 21), e200 = ema(C, 200);
    const dO = map(n, (i) => obv[i] - obvMa[i]), dP = map(n, (i) => C[i] - prMa[i]), sdO = stdev(dO, 100), sdP = stdev(dP, 100);
    const zO = map(n, (i) => dO[i] / sdO[i]), zP = map(n, (i) => dP[i] / sdP[i]);
    // «Реагувати на»: OBV, Ціна або OBV + Ціна (обидва), як у налаштуваннях Pine
    const zE = map(n, (i) => (mode === 'price' ? zP[i] : mode === 'both' ? (fin(zO[i]) && fin(zP[i]) ? (Math.sign(zO[i]) === Math.sign(zP[i]) ? Math.sign(zO[i]) * Math.min(Math.abs(zO[i]), Math.abs(zP[i])) : 0) : NaN) : zO[i]));
    const aS = rma(TR, 10), aL = rma(TR, 100), c14 = rma(TR, 14), a14 = sma(c14, 50), adx = dmi(B, 14);
    const vA = sma(V, 6), vM = median(V, 168);
    const o = { evL: arr(n, false), longStrong: arr(n, false), longWeak: arr(n, false), shortStrong: arr(n, false), shortWeak: arr(n, false), repL: arr(n, false), repS: arr(n, false), pair: arr(n, false), pairTop: arr(n, false), flat: arr(n, false), ma: prMa, ema200: e200, z: zE, obv, obvMa, sd: sdO, sdP, mode, imp: arr(n, false), boxTop: arr(n), boxBot: arr(n), brk: arr(n, 0) };
    let armL = true, armS = true, lastImp = null;
    for (let i = 0; i < n; i++) {
      const z = zE[i], z1 = back(zE, i, 1), flat = aS[i] / aL[i] < 0.8;
      const atrRs = a14[i] > 0 ? c14[i] / a14[i] : 1, str = clamp01((adx[i] - 18) / 10) * 0.6 + clamp01((atrRs - 0.7) / 0.4) * 0.4;
      const okL = C[i] > prMa[i] && zP[i] >= 1 && str >= 0.75, okS = C[i] < prMa[i] && zP[i] <= -1 && str >= 0.75;
      const ok = fin(z) && fin(z1);
      const lW = z >= 1 && z < 2 && z1 < 1, lS = z >= 2 && z1 < 2, sW = z <= -1 && z > -2 && z1 > -1, sS = z <= -2 && z1 > -2;
      const evL = ok && !flat && okL && (lW || lS), evS = ok && !flat && okS && (sW || sS);
      const mL = evL && armL, mS = evS && armS;
      if (ok) { if (evL) armL = false; if (C[i] < prMa[i]) armL = true; if (evS) armS = false; if (C[i] > prMa[i]) armS = true; }
      const m = back(vM, i, 6), imp = i >= 400 && C[i] / back(C, i, 6) - 1 >= 0.08 && m > 0 && vA[i] / m >= 2 && (lastImp === null || i - lastImp >= 48);
      if (imp) lastImp = i;
      let dec = 0; const atrp = c14[i] / C[i]; if (fin(atrp)) DEC18.forEach((e, k) => { if (atrp > e) dec = k + 1; });
      o.evL[i] = evL; o.longStrong[i] = mL && lS; o.longWeak[i] = mL && lW; o.shortStrong[i] = mS && sS; o.shortWeak[i] = mS && sW; o.repL[i] = evL && !mL; o.repS[i] = evS && !mS; o.flat[i] = flat;
      o.imp[i] = imp; o.pair[i] = evL && lastImp !== null && i - lastImp <= 3; o.pairTop[i] = o.pair[i] && dec >= 8;
    }
    // канал флету (коробка): N=20, висота ≤ 3.1 ATR14, VHF ≤ 0.24, мін. 2 торкання кожного краю
    const H = B.H, L = B.L, atr = rma(TR, 14), hh = highest(H, 20), ll = lowest(L, 20), path = sum(map(n, (i) => (i ? Math.abs(C[i] - C[i - 1]) : 0)), 20), hc = highest(C, 20), lc = lowest(C, 20);
    let on = false, top = NaN, bot = NaN, age = 0;
    for (let i = 0; i < n; i++) {
      let inside = false;
      if (on) {
        if (C[i] > top + 0.1 * atr[i]) { o.brk[i] = 1; on = false; }
        else if (C[i] < bot - 0.1 * atr[i]) { o.brk[i] = -1; on = false; }
        else {
          if (H[i] <= top + 0.25 * atr[i] && H[i] > top) top = H[i];
          if (L[i] >= bot - 0.25 * atr[i] && L[i] < bot) bot = L[i];
          if (++age > 300) on = false; else inside = true;
        }
      } else {
        const hg = hh[i] - ll[i];
        if (atr[i] > 0 && hg / atr[i] <= 3.1 && (hc[i] - lc[i]) / path[i] <= 0.24) {
          let tt = 0, tb = 0; for (let k = 0; k < 20; k++) { if (H[i - k] >= hh[i] - 0.2 * hg) tt++; if (L[i - k] <= ll[i] + 0.2 * hg) tb++; }
          if (tt >= 2 && tb >= 2) { on = true; top = hh[i]; bot = ll[i]; age = 20; inside = true; }
        }
      }
      if (inside) { o.boxTop[i] = top; o.boxBot[i] = bot; }
    }
    return o;
  }

  // ---------- Зони FairValueBlock з VK18 (код © Zeiierman, «Volumetric FairValueBlock», CC BY-NC-SA 4.0; перенесено з Pine) ----------
  // Ваші налаштування: база 3, перекриття 0.25, ефективність 0.45, ширина 1.6 ATR, ядро 2 тіки, імпульс 1.25 ATR, тіло 0.6, закриття 0.75, Full Base, злиття 0.1 ATR, до 150 зон
  function fvb(bars, tick) {
    const B = base(bars), { n, O, H, L, C, V, TR } = B, atr = rma(TR, 14), N = 3, zones = [], bull = arr(n, false), bear = arr(n, false);
    for (let i = 14 + N + 3; i < n; i++) {
      let cLo = L[i - 1], cHi = H[i - 1], eLo = L[i - 1], eHi = H[i - 1], path = 0;
      for (let k = 2; k <= N; k++) { cLo = Math.max(cLo, L[i - k]); cHi = Math.min(cHi, H[i - k]); eLo = Math.min(eLo, L[i - k]); eHi = Math.max(eHi, H[i - k]); }
      for (let k = 1; k < N; k++) path += Math.abs(C[i - k] - C[i - k - 1]);
      const eW = eHi - eLo, cW = Math.max(cHi - cLo, 0), fair = eW > tick ? cW / eW : 0, eff = path > tick ? Math.min(Math.abs(C[i - 1] - C[i - N]) / path, 1) : 0, ref = atr[i - 1];
      const fairBase = cW >= tick * 2 - tick * 1e-6 && fair >= 0.25 && eff <= 0.45 && eW <= ref * 1.6;
      const rng = H[i] - L[i], tr = Math.max(rng, Math.abs(H[i] - C[i - 1]), Math.abs(L[i] - C[i - 1])), body = rng > 0 ? Math.abs(C[i] - O[i]) / rng : 0;
      const disp = fairBase && O[i] >= eLo && O[i] <= eHi && tr >= ref * 1.25 && body >= 0.6;
      const up = disp && C[i] > eHi && (rng > 0 ? (C[i] - L[i]) / rng : 0.5) >= 0.75, dn = disp && C[i] < eLo && (rng > 0 ? (H[i] - C[i]) / rng : 0.5) >= 0.75;
      if (up || dn) {
        let bv = 0, sv = 0; for (let k = 0; k <= N; k++) { const r = H[i - k] - L[i - k], f = r > 0 ? Math.max(0, Math.min(1, (C[i - k] - L[i - k]) / r)) : 0.5; bv += V[i - k] * f; sv += V[i - k] * (1 - f); }
        const z = { i0: i - N, born: i, dir: up ? 1 : -1, top: eHi, btm: eLo, bv, sv, active: true, tested: false, i1: null };
        (up ? bull : bear)[i] = true;
        for (let j = zones.length - 1; j >= 0; j--) {
          const o = zones[j], ov = Math.min(z.top, o.top) - Math.max(z.btm, o.btm);
          if (o.active && o.dir === z.dir && ov > 0 && ov >= ref * 0.1) { z.top = Math.max(z.top, o.top); z.btm = Math.min(z.btm, o.btm); z.i0 = Math.min(z.i0, o.i0); z.bv += o.bv; z.sv += o.sv; zones.splice(j, 1); j = zones.length; }
        }
        if (zones.length >= 150) zones.shift();
        zones.push(z);
      }
      for (const z of zones) {
        if (!z.active || i <= z.born) continue;
        if (z.dir === 1 ? C[i] < z.btm : C[i] > z.top) { z.active = false; z.i1 = i; } else if (H[i] >= z.btm && L[i] <= z.top) z.tested = true;
      }
    }
    return { zones, bull, bear };
  }

  // ---------- VK 22 Рівні ----------
  const phi = (x) => { const z = x / Math.SQRT2, a = Math.abs(z), t = 1 / (1 + 0.3275911 * a), p = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t; const y = 1 - p * Math.exp(-a * a); return 0.5 * (1 + (z < 0 ? -y : y)); };
  const logret = (C) => C.map((v, i) => (i ? Math.log(v) - Math.log(C[i - 1]) : 0));
  const Rk = (lc, sd, i, k) => (lc[i] - back(lc, i, k)) / (back(sd, i, k) * Math.sqrt(k));
  function htf(bars, rlen, sdw) {
    const B = base(bars), { n, C, obv } = B, lc = C.map(Math.log), sd = stdev(logret(C), sdw, true);
    const oe = ema(obv, 21), d = map(n, (i) => obv[i] - oe[i]), s = stdev(d, 100, true), m = new Map();
    for (let i = 0; i < n; i++) m.set(+bars[i].t, { R: Rk(lc, sd, i, rlen), z: d[i] / s[i] });
    return m;
  }
  // tfMs графіка; h4, d1: закриті свічки старших ТФ; btc: свічки BTC того ж ТФ
  function levels(bars, tfMs, h4, d1, btc) {
    const B = base(bars), { n, C, V, obv } = B, lc = C.map(Math.log), r = logret(C), sd = stdev(r, 168, true);
    const z1 = map(n, (i) => { const s = back(sd, i, 1); return fin(s) && s > 0 ? V[i] * (2 * phi(r[i] / s) - 1) : NaN; });
    const sB = sum(z1, 12), sV = sum(V, 12), med = median(V, 168), path = sum(r.map(Math.abs), 12), e48 = ema(C, 48);
    const obvMa = sma(obv, 14), oe = ema(obv, 21), d = map(n, (i) => obv[i] - oe[i]), sdd = stdev(d, 100, true);
    const bm = new Map();
    if (btc && btc.length > 200) { const bc = btc.map((b) => +b.c), l = bc.map(Math.log), s = stdev(logret(bc), 168, true); btc.forEach((b, i) => bm.set(+b.t, Rk(l, s, i, 12))); }
    const M4 = h4 && h4.length ? htf(h4, 6, 168) : new Map(), MD = d1 && d1.length ? htf(d1, 5, 60) : new Map();
    const T4 = 144e5, TD = 864e5, ok1 = tfMs < T4, ok2 = tfMs < TD;
    const o = { raw: arr(n, 0), lvl: arr(n, 0), evUp: arr(n, false), evDn: arr(n, false), end: arr(n, false), turn: arr(n, 0), has4: false, hasD: false, hasBtc: bm.size > 0 };
    const R72 = map(n, (i) => Rk(lc, sd, i, 72));
    let lvl = 0, below = 0, lastUp = -1e9, lastDn = -1e9, lastTurn = -1e9, pu = false, pd = false, peak = 0, pTurn = false;
    for (let i = 0; i < n; i++) {
      const R = Rk(lc, sd, i, 12), flow = sB[i] / sV[i], rv = Math.log((sV[i] / 12) / back(med, i, 12)), dir = R > 0 ? 1 : -1;
      const er = path[i] > 0 ? Math.abs(lc[i] - back(lc, i, 12)) / path[i] : NaN, stretch = (lc[i] - Math.log(e48[i])) / (sd[i] * Math.sqrt(24));
      const bR = bm.get(+bars[i].t);
      const big = fin(R) && fin(rv) && Math.abs(R) >= 1;
      const conf = big && rv >= 0.3 && fin(flow) && flow * dir >= 0.15 && (dir > 0 ? obv[i] > obvMa[i] : obv[i] < obvMa[i]);
      const score = [dir * R72[i] >= 0.7639, dir * stretch >= 0.8668, Math.abs(R) >= 1.3707, er >= 0.5786, dir * bR >= 1.2272, dir * Rk(lc, sd, i, 3) >= 1.6112].filter(Boolean).length;
      const zo = d[i] / sdd[i];
      const h = M4.get(Math.floor(+bars[i].t / T4) * T4 - T4), g = MD.get(Math.floor(+bars[i].t / TD) * TD - TD);
      const L1 = conf && score >= 3 && dir * zo >= 1;
      const L2 = L1 && ok1 && h && dir * h.R >= 1 && dir * h.z >= 1;
      const L3 = L2 && ok2 && g && dir * g.R >= 1 && dir * g.z >= 1;
      const raw = (L3 ? 3 : L2 ? 2 : L1 ? 1 : 0) * dir || 0;
      const prev = lvl;
      if (raw !== 0 && (Math.abs(raw) > Math.abs(lvl) || Math.sign(raw) !== Math.sign(lvl))) { lvl = raw; below = 0; } else if (raw === lvl) below = 0; else { below++; if (below >= 3) { lvl = raw; below = 0; } }
      const up = raw >= 2, dn = raw <= -2;
      if (up && !pu && i - lastUp >= 48) { o.evUp[i] = true; lastUp = i; }
      if (dn && !pd && i - lastDn >= 48) { o.evDn[i] = true; lastDn = i; }
      pu = up; pd = dn;
      if (lvl === 0 && prev !== 0 && peak >= 2) o.end[i] = true;
      peak = lvl === 0 ? 0 : Math.max(peak, Math.abs(lvl));
      let mx = -Infinity, mn = Infinity; for (let j = Math.max(0, i - 48); j < i; j++) if (fin(R72[j])) { mx = Math.max(mx, R72[j]); mn = Math.min(mn, R72[j]); }
      const tDn = conf && dir < 0 && mx >= 2, tUp = conf && dir > 0 && mn <= -2, t = tDn || tUp;
      if (t && !pTurn && i - lastTurn >= 48) { o.turn[i] = tDn ? -1 : 1; lastTurn = i; }
      pTurn = t;
      o.raw[i] = raw; o.lvl[i] = lvl; if (h) o.has4 = true; if (g) o.hasD = true;
    }
    return o;
  }

  // Рівні завжди по 1h · 4h · 1D, хоч який графік: рахуємо на годинних свічках і переносимо на графік.
  // Свічка графіка бере останню годинну, що вже закрилась на момент її закриття (без заглядання вперед).
  function levelsFixed(bars, tfMs, h1, h4, d1, btc1h) {
    const n = bars.length, o = { raw: arr(n, 0), lvl: arr(n, 0), evUp: arr(n, false), evDn: arr(n, false), end: arr(n, false), turn: arr(n, 0), has4: false, hasD: false };
    if (!h1 || h1.length < 200) return o;
    const L = levels(h1, 36e5, h4, d1, btc1h); o.has4 = L.has4; o.hasD = L.hasD; o.hasBtc = L.hasBtc; o.ready = true;
    let j = -1, seen = -1;
    for (let i = 0; i < n; i++) {
      const close = +bars[i].t + tfMs;
      while (j + 1 < h1.length && +h1[j + 1].t + 36e5 <= close) j++;
      if (j < 0) continue;
      o.raw[i] = L.raw[j]; o.lvl[i] = L.lvl[j];
      for (let k = Math.max(seen + 1, 0); k <= j; k++) { if (seen < 0 && k < j) continue; if (L.evUp[k]) o.evUp[i] = true; if (L.evDn[k]) o.evDn[i] = true; if (L.end[k]) o.end[i] = true; if (L.turn[k]) o.turn[i] = L.turn[k]; }
      seen = j;
    }
    return o;
  }

  // ---------- сканер: стан на останній закритій свічці з VK18 v6 і VK22 v3 ----------
  function scan(bars, fresh) {
    const n = bars.length, a = v3(bars), b = v18(bars);
    const at = (i) => {
      const buy = [], sell = [], watch = [];
      if (b.longStrong[i]) buy.push('VK18 СИЛЬНИЙ вгору'); else if (b.longWeak[i]) buy.push('VK18 вгору');
      if (a.start[i] && a.cls[i] !== 3) buy.push('VK22 ІМПУЛЬС ' + (a.cls[i] === 1 ? (a.pull[i] ? 'A★' : 'A') : 'B'));
      if (b.pair[i]) buy.push(b.pairTop[i] ? 'ПАРА★' : 'ПАРА');
      if (b.shortStrong[i]) sell.push('VK18 СИЛЬНИЙ вниз'); else if (b.shortWeak[i]) sell.push('VK18 вниз');
      if (a.rev[i]) sell.push('VK22 РОЗВОРОТ?');
      if (a.brk[i]) sell.push('VK22 EMA ✕');
      if (a.start[i] && a.cls[i] === 3) watch.push('VK22 ІМПУЛЬС C (пізно?)');
      if (a.early[i]) watch.push('VK22 РАНІЙ');
      return sell.length ? ['sell', sell] : buy.length ? ['buy', buy] : watch.length ? ['watch', watch] : null;
    };
    for (let k = 0; k < Math.max(1, fresh) && n - 1 - k >= 0; k++) { const s = at(n - 1 - k); if (s) return { cls: s[0], tags: s[1], stateSince: k, stateT: +bars[n - 1 - k].t }; }
    return { cls: 'none', tags: [], stateSince: 0, stateT: +bars[n - 1].t };
  }
  root.VK3 = { v3, v18, levels, levelsFixed, scan, fvb };
})(typeof window !== 'undefined' ? window : globalThis);
