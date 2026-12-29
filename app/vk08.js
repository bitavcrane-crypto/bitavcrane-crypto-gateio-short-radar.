

// VK08 Confluence Gauge — JavaScript port of the Pine v5 indicator "VK08 Confluence Gauge" (v2.0).
// Seven indicators vote UP / DOWN: RSI, Stoch, MACD, Williams %R, MFI, OBV, ADX +DI/-DI.
// BUY ZONE = RSI inside the zone and vote share >= threshold. IFVG = state machine from the Pine code:
// up to 50 stored FVGs per side; the newest one that the current close has broken through decides.
// Works in the browser (window.VK08) and in Node.
(function (root) {
  "use strict";

  var DEFAULTS = {
    rsiLen: 14, rsiLo: 40, rsiHi: 75,
    stochK: 14, stochSm: 3, macF: 17, macS: 26, macSig: 9,
    wprLen: 14, mfiLen: 14, adxLen: 14, obvMa: 20,
    thr: 0.6,
    ifvgMode: "Balanced",           // "Off" | "Loose" | "Balanced" | "Strict" | "Custom"
    customGapAtr: 0.25, customBodyRatio: 0.50, customRangeAtr: 0.60, customBreakBuf: 0.05,
    maxFvg: 50,
    series: false
  };

  var MODES = {
    Off:      { gap: 0.00, body: 0.00, range: 0.00, buf: 0.00 },
    Loose:    { gap: 0.15, body: 0.40, range: 0.40, buf: 0.00 },
    Balanced: { gap: 0.25, body: 0.50, range: 0.60, buf: 0.05 },
    Strict:   { gap: 0.40, body: 0.60, range: 0.85, buf: 0.10 }
  };

  function isNum(x) { return typeof x === "number" && isFinite(x); }
  function nans(n) { return new Array(n).fill(NaN); }

  // ---- Pine built-ins (na = NaN) -------------------------------------------
  function sma(src, len) {
    var n = src.length, out = nans(n);
    for (var i = len - 1; i < n; i++) {
      var s = 0, ok = true;
      for (var k = i - len + 1; k <= i; k++) { if (!isNum(src[k])) { ok = false; break; } s += src[k]; }
      if (ok) out[i] = s / len;
    }
    return out;
  }
  // ta.rma / ta.ema: first value = SMA of the first `len` valid values, then recursion.
  function recur(src, len, alpha) {
    var n = src.length, out = nans(n);
    for (var i = 0; i < n; i++) {
      var prev = i > 0 ? out[i - 1] : NaN;
      if (isNum(prev)) { out[i] = alpha * src[i] + (1 - alpha) * prev; continue; }
      if (i >= len - 1) {
        var s = 0, ok = true;
        for (var k = i - len + 1; k <= i; k++) { if (!isNum(src[k])) { ok = false; break; } s += src[k]; }
        if (ok) out[i] = s / len;
      }
    }
    return out;
  }
  function rma(src, len) { return recur(src, len, 1 / len); }
  function ema(src, len) { return recur(src, len, 2 / (len + 1)); }
  function fixnan(a) { var last = NaN; return a.map(function (v) { if (isNum(v)) last = v; return last; }); }
  function trueRange(h, l, c, handleNa) {
    return h.map(function (_, i) {
      if (i === 0) return handleNa ? h[0] - l[0] : NaN;
      return Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    });
  }
  function rsiSeries(c, len) {
    var n = c.length, up = nans(n), dn = nans(n), out = nans(n);
    for (var i = 1; i < n; i++) { var d = c[i] - c[i - 1]; up[i] = d > 0 ? d : 0; dn[i] = d < 0 ? -d : 0; }
    var u = rma(up, len), w = rma(dn, len);
    for (i = 0; i < n; i++) if (isNum(u[i]) && isNum(w[i])) out[i] = w[i] === 0 ? 100 : u[i] === 0 ? 0 : 100 - 100 / (1 + u[i] / w[i]);
    return out;
  }
  function stochRaw(h, l, c, len) {            // ta.stoch
    var n = c.length, out = nans(n);
    for (var i = len - 1; i < n; i++) {
      var hh = -Infinity, ll = Infinity;
      for (var k = i - len + 1; k <= i; k++) { if (h[k] > hh) hh = h[k]; if (l[k] < ll) ll = l[k]; }
      if (hh > ll) out[i] = 100 * (c[i] - ll) / (hh - ll);
    }
    return out;
  }
  function wprSeries(h, l, c, len) {           // ta.wpr
    var n = c.length, out = nans(n);
    for (var i = len - 1; i < n; i++) {
      var hh = -Infinity, ll = Infinity;
      for (var k = i - len + 1; k <= i; k++) { if (h[k] > hh) hh = h[k]; if (l[k] < ll) ll = l[k]; }
      if (hh > ll) out[i] = 100 * (c[i] - hh) / (hh - ll);
    }
    return out;
  }
  function mfiSeries(src, v, len) {            // ta.mfi(hlc3, len)
    var n = src.length, pos = nans(n), neg = nans(n), out = nans(n);
    for (var i = 1; i < n; i++) {
      var ch = src[i] - src[i - 1];
      if (Math.abs(ch) <= 1e-12 * Math.abs(src[i])) ch = 0;   // float noise (1 ulp) is a tie, not a move
      pos[i] = ch > 0 ? v[i] * src[i] : 0;
      neg[i] = ch < 0 ? v[i] * src[i] : 0;
    }
    var up = sma(pos, len), dn = sma(neg, len);
    for (i = 0; i < n; i++) if (isNum(up[i]) && isNum(dn[i])) { var m = 100 - 100 / (1 + up[i] / dn[i]); if (isNum(m)) out[i] = m; }
    return out;
  }
  function obvSeries(c, v) {                   // ta.obv
    var n = c.length, out = nans(n), acc = 0;
    for (var i = 1; i < n; i++) {
      var s = c[i] > c[i - 1] ? 1 : c[i] < c[i - 1] ? -1 : 0;
      acc += s * v[i]; out[i] = acc;
    }
    return out;
  }
  function dmi(h, l, c, len) {                 // ta.dmi: +DI and -DI
    var n = h.length, pdm = nans(n), mdm = nans(n);
    for (var i = 1; i < n; i++) {
      var up = h[i] - h[i - 1], down = -(l[i] - l[i - 1]);
      pdm[i] = up > down && up > 0 ? up : 0;
      mdm[i] = down > up && down > 0 ? down : 0;
    }
    var tr = rma(trueRange(h, l, c, false), len), rp = rma(pdm, len), rm = rma(mdm, len);
    var plus = nans(n), minus = nans(n);
    for (i = 0; i < n; i++) { plus[i] = 100 * rp[i] / tr[i]; minus[i] = 100 * rm[i] / tr[i]; }
    return { plus: fixnan(plus), minus: fixnan(minus) };
  }
  // how many bars ago the current value of a flag series began (0 = it began on the last bar)
  function since(arr) {
    var last = arr.length - 1, k = 0;
    while (last - k - 1 >= 0 && arr[last - k - 1] === arr[last]) k++;
    return k;
  }

  // ---- Main -----------------------------------------------------------------
  // candles: [{t, o, h, l, c, v}] ascending. Returns the state on the LAST candle.
  function analyze(candles, userOpts) {
    var o = Object.assign({}, DEFAULTS, userOpts || {});
    var n = candles.length;
    if (n < 40) return { err: "Замало свічок (" + n + ")", n: n };
    var O = new Array(n), H = new Array(n), L = new Array(n), C = new Array(n), V = new Array(n), P3 = new Array(n);
    for (var i = 0; i < n; i++) {
      var x = candles[i];
      O[i] = +x.o; H[i] = +x.h; L[i] = +x.l; C[i] = +x.c; V[i] = isNum(+x.v) ? +x.v : 0;
      P3[i] = (H[i] + L[i] + C[i]) / 3;
    }

    var rsi = rsiSeries(C, o.rsiLen);
    var sk = sma(stochRaw(H, L, C, o.stochK), o.stochSm);
    var emaF = ema(C, o.macF), emaS = ema(C, o.macS);
    var ml = emaF.map(function (v, k) { return v - emaS[k]; });
    var sg = ema(ml, o.macSig);
    var wpr = wprSeries(H, L, C, o.wprLen);
    var mfi = mfiSeries(P3, V, o.mfiLen);
    var obv = obvSeries(C, V), obvMa = sma(obv, o.obvMa);
    var di = dmi(H, L, C, o.adxLen);
    var atr14 = rma(trueRange(H, L, C, true), 14);

    // votes and signals on every bar
    var votes = new Array(n), vpct = new Array(n), zone = new Array(n), valid = new Array(n);
    var buy = new Array(n), sell = new Array(n), watch = new Array(n);
    var lowSell = 1 - o.thr;
    for (i = 0; i < n; i++) {
      valid[i] = isNum(rsi[i]) && isNum(sk[i]) && isNum(ml[i]) && isNum(sg[i]) && isNum(wpr[i]) &&
        isNum(mfi[i]) && isNum(obvMa[i]) && isNum(di.plus[i]) && isNum(di.minus[i]);
      var v = (rsi[i] >= 50 ? 1 : 0) + (sk[i] > 50 ? 1 : 0) + (ml[i] > sg[i] ? 1 : 0) + (wpr[i] > -50 ? 1 : 0) +
        (mfi[i] > 50 ? 1 : 0) + (obv[i] > obvMa[i] ? 1 : 0) + (di.plus[i] > di.minus[i] ? 1 : 0);
      votes[i] = v; vpct[i] = v / 7;
      zone[i] = rsi[i] >= o.rsiLo && rsi[i] <= o.rsiHi;
      buy[i] = valid[i] && zone[i] && vpct[i] >= o.thr;
      watch[i] = valid[i] && !zone[i] && vpct[i] >= o.thr;
      sell[i] = valid[i] && !zone[i] && vpct[i] <= lowSell;
    }

    // IFVG state machine (identical to the Pine code)
    var isOff = o.ifvgMode === "Off";
    var p = o.ifvgMode === "Custom"
      ? { gap: o.customGapAtr, body: o.customBodyRatio, range: o.customRangeAtr, buf: o.customBreakBuf }
      : (MODES[o.ifvgMode] || MODES.Balanced);
    var bearTop = [], bearIdx = [], bullBot = [], bullIdx = [];
    var ifv = new Array(n).fill(0);
    for (var t = 3; t < n; t++) {
      var a = atr14[t];
      var cRng = H[t - 1] - L[t - 1], cBdy = Math.abs(C[t - 1] - O[t - 1]);
      var bRat = cRng > 0 ? cBdy / cRng : 0;
      var rAtr = a > 0 ? cRng / a : 0;
      var qual = isOff || (bRat >= p.body && rAtr >= p.range);
      if (qual && H[t - 1] < L[t - 3]) {
        if (isOff || L[t - 3] - H[t - 1] >= p.gap * a) {
          bearTop.push(L[t - 3]); bearIdx.push(t - 1);
          if (bearTop.length > o.maxFvg) { bearTop.shift(); bearIdx.shift(); }
        }
      }
      if (qual && L[t - 1] > H[t - 3]) {
        if (isOff || L[t - 1] - H[t - 3] >= p.gap * a) {
          bullBot.push(H[t - 3]); bullIdx.push(t - 1);
          if (bullBot.length > o.maxFvg) { bullBot.shift(); bullIdx.shift(); }
        }
      }
      var bb = -1, br = -1, buf = p.buf * a;
      for (var j = 0; j < bearTop.length; j++) if (C[t] > bearTop[j] + buf && bearIdx[j] > bb) bb = bearIdx[j];
      for (j = 0; j < bullBot.length; j++) if (C[t] < bullBot[j] - buf && bullIdx[j] > br) br = bullIdx[j];
      ifv[t] = bb > br ? 1 : br > bb ? -1 : 0;
    }

    var last = n - 1;
    var bits = [rsi[last] >= 50, sk[last] > 50, ml[last] > sg[last], wpr[last] > -50, mfi[last] > 50,
      obv[last] > obvMa[last], di.plus[last] > di.minus[last]];
    var cls = buy[last] ? "buy" : watch[last] ? "watch" : sell[last] ? "sell" : "none";
    var res = {
      n: n, t: candles[last].t, valid: valid[last],
      rsi: rsi[last], stoch: sk[last], macd: ml[last] - sg[last], wpr: wpr[last], mfi: mfi[last],
      obvUp: bits[5], pdi: di.plus[last], mdi: di.minus[last], atr: atr14[last],
      bits: bits, votes: votes[last], vpct: vpct[last], inZone: zone[last],
      buy: buy[last], watch: watch[last], sell: sell[last], cls: cls,
      buySince: buy[last] ? since(buy) : 0, buyT: buy[last] ? candles[last - since(buy)].t : null,
      ifvg: ifv[last], ifvgSince: ifv[last] !== 0 ? since(ifv) : 0
    };
    // how long the current state (buy / watch / sell / none) has been running, and when it began
    var stArr = new Array(n);
    for (i = 0; i < n; i++) stArr[i] = buy[i] ? 1 : watch[i] ? 2 : sell[i] ? 3 : 0;
    res.stateSince = since(stArr); res.stateT = candles[last - res.stateSince].t;
    res.ifvgT = ifv[last] !== 0 ? candles[last - res.ifvgSince].t : null;
    if (o.series) res.ser = { rsi: rsi, votes: votes, vpct: vpct, zone: zone, buy: buy, watch: watch, sell: sell, ifvg: ifv, valid: valid };
    return res;
  }

  // ---- «VK Long + Short (VWAP, VHF)»: та сама формула, що в індикаторі (авто-налаштування під таймфрейм) ----
  // candles: закриті свічки за зростанням часу; tfMin: таймфрейм у хвилинах.
  // Повертає ряди: vwap (VWAP 24 год), buy (ЛОНГ), sell (ШОРТ на пробої), sellB (шорт на відскоку), exitL, exitS.
  function sumN(src, len) {
    var n = src.length, out = nans(n), s = 0, bad = 0;
    for (var i = 0; i < n; i++) {
      if (isNum(src[i])) s += src[i]; else bad++;
      if (i >= len) { if (isNum(src[i - len])) s -= src[i - len]; else bad--; }
      if (i >= len - 1 && !bad) out[i] = s;
    }
    return out;
  }
  function highestN(src, len) {
    var n = src.length, out = nans(n);
    for (var i = len - 1; i < n; i++) { var m = -Infinity; for (var k = i - len + 1; k <= i; k++) if (src[k] > m) m = src[k]; out[i] = m; }
    return out;
  }
  function ls(candles, tfMin, opt) {
    opt = opt || {};
    var n = candles.length, MAXB = 4900;
    var H = [], L = [], C = [], O = [], V = [];
    for (var i = 0; i < n; i++) { var b = candles[i]; H.push(+b.h); L.push(+b.l); C.push(+b.c); O.push(+b.o); V.push(+b.v || 0); }
    var kRaw = 240 / tfMin, lowTf = kRaw > 1, k = Math.max(1, Math.round(kRaw));
    var len = Math.min(MAXB, lowTf ? 10 * k : 20), factor = lowTf ? 8 : 4;
    var trailM = lowTf ? 3 * Math.sqrt(k) : 3, emaLen = lowTf ? 200 * k : 200;
    var useEma = opt.useEma !== false, useB = opt.useB !== false, bDrop = 25, bWin = 48, bTrail = 3;

    var up = [], dn = [];
    for (i = 0; i < n; i++) { var mu = factor * (H[i] - L[i]) / (H[i] + L[i]); up.push(H[i] * (1 + mu)); dn.push(L[i] * (1 - mu)); }
    var upper = sma(up, len), lower = sma(dn, len);
    var atr14 = rma(trueRange(H, L, C, true), 14);
    // EMA: як ta.ema, коли історії вистачає; інакше рекурсивно від першої свічки (як emaRec в індикаторі)
    var ema1 = emaLen <= MAXB && n >= emaLen ? ema(C, emaLen) : null;
    if (!ema1) { ema1 = nans(n); var a = 2 / (emaLen + 1); for (i = 0; i < n; i++) ema1[i] = i ? a * C[i] + (1 - a) * ema1[i - 1] : C[i]; }

    var b1 = Math.max(1, Math.round(60 / tfMin)), b24 = Math.min(MAXB, Math.max(5, 24 * b1));
    var pv = C.map(function (c, j) { return (H[j] + L[j] + c) / 3 * V[j]; });
    var sPV = sumN(pv, b24), sV = sumN(V, b24), vwap = nans(n);
    for (i = 0; i < n; i++) if (isNum(sPV[i]) && sV[i] > 0) vwap[i] = sPV[i] / sV[i];
    var pk3d = highestN(H, Math.min(MAXB, 72 * b1)), hi3 = highestN(H, 3);

    var buy = new Array(n).fill(false), sell = new Array(n).fill(false), sellB = new Array(n).fill(false);
    var exitL = new Array(n).fill(false), exitS = new Array(n).fill(false);
    var inLong = false, inShort = false, lowSince = NaN, sBar = -1, sStop = NaN, curTr = NaN, dumpBar = -1;
    for (i = 0; i < n; i++) {
      if (C[i] <= pk3d[i] * (1 - bDrop / 100)) dumpBar = i;
      var armedB = dumpBar >= 0 && i - dumpBar <= bWin * b1;
      var rejB = H[i] >= vwap[i] && C[i] < vwap[i] && C[i] < O[i];
      // лонг
      buy[i] = !inLong && C[i] > upper[i];
      exitL[i] = inLong && C[i] < lower[i];
      if (buy[i]) inLong = true;
      if (exitL[i]) inLong = false;
      // шорт: вихід трейлінгом ATR (налаштування за замовчуванням) або стопом відскоку
      if (inShort && i > sBar) {
        lowSince = Math.min(lowSince, L[i]);
        var trail = lowSince + curTr * atr14[i];
        exitS[i] = (isNum(sStop) && H[i] >= sStop) || C[i] > trail;
        if (exitS[i]) inShort = false;
      }
      var canS = !inShort && !exitS[i];
      sell[i] = canS && C[i] < lower[i] && (!useEma || C[i] < ema1[i]);
      sellB[i] = canS && !sell[i] && useB && armedB && rejB;
      if (sell[i] || sellB[i]) {
        inShort = true; lowSince = L[i]; sBar = i; curTr = sell[i] ? trailM : bTrail;
        sStop = sellB[i] ? hi3[i] + 0.2 * atr14[i] : NaN;
      }
    }
    return { vwap: vwap, buy: buy, sell: sell, sellB: sellB, exitL: exitL, exitS: exitS, upper: upper, lower: lower, ema: ema1,
      cfg: { len: len, factor: factor, trailM: trailM, emaLen: emaLen, b24: b24, emaExact: n >= emaLen } };
  }

  var api = { analyze: analyze, ls: ls, DEFAULTS: DEFAULTS, MODES: MODES,
    _internals: { sma: sma, rma: rma, ema: ema, rsiSeries: rsiSeries, stochRaw: stochRaw, wprSeries: wprSeries, mfiSeries: mfiSeries, obvSeries: obvSeries, dmi: dmi, trueRange: trueRange } };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.VK08 = api;
})(typeof window !== "undefined" ? window : this);
/* Вкладка «VK08»: сканер збігу 7 індикаторів + IFVG за формулою індикатора «VK08 Confluence Gauge».
   Лише читання публічних даних Gate. Ніяких торгових дій. */
(function (root) {
  'use strict';
  const C = root.CORE, E = root.VK08;
  if (!C || !E || typeof document === 'undefined') return;
  const nav = document.querySelector('nav.tabs');
  if (!nav || document.getElementById('tab-vk08')) return;

  const TF = { '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 4 * 3600e3, '1d': 86400e3 };
  const TFS = ['5m', '15m', '1h', '4h'], TFL = { '5m': '5 хв', '15m': '15 хв', '1h': '1 год', '4h': '4 год' }; // таймфрейми у виборі й над графіком
  const THR = { 4: 0.5, 5: 0.6, 6: 0.8, 7: 0.9 }; // мін. голосів -> поріг частки голосів у формулі (vpct >= thr)
  const NAMES = ['RSI', 'STO', 'MAC', 'WPR', 'MFI', 'OBV', 'DMI'];
  const COL = { lime: '#56d364', green: '#3fb950', orange: '#d29922', red: '#f85149', ifUp: '#58a6ff', ifDn: '#d2a8ff', vwap: '#7cc4e8', lsL: '#1f8f3a', lsS: '#d63a35' };
  const gate = C.EX.gate, cl = C.makeClient(8), g = (u) => cl.get(u);
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const px = (v) => (v == null || !Number.isFinite(v) ? 'н/д' : String(+v.toPrecision(5)));
  const pc = (v, d = 2) => (v == null || !Number.isFinite(v) ? 'н/д' : (v > 0 ? '+' : '') + v.toFixed(d) + '%');
  const money = (v) => (v == null ? 'н/д' : v >= 1e9 ? (v / 1e9).toFixed(2) + ' млрд $' : v >= 1e6 ? (v / 1e6).toFixed(1) + ' млн $' : (v / 1e3).toFixed(0) + ' тис $');
  const hm = (t) => new Date(t).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const clampInt = (v, lo, hi, d) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const LS = { get(k, d) { try { const v = localStorage.getItem('cra:vk08:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('cra:vk08:' + k, JSON.stringify(v)); } catch (e) { /* немає сховища */ } } };

  // ---------- стилі: 7 вкладок на вузькому екрані прокручуються вбік; решта лише для цієї вкладки ----------
  const css = document.createElement('style');
  css.textContent = 'nav.tabs{overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none}nav.tabs::-webkit-scrollbar{display:none}' +
    'nav.tabs button{flex:1 0 auto;white-space:nowrap;padding-left:10px;padding-right:10px}' +
    '#tab-vk08 .new{color:var(--warn);font-weight:700}#tab-vk08 h3 .pill{margin-left:6px}' +
    '#tab-vk08 .wbox{border:1px solid var(--line);border-radius:12px;background:var(--panel2);margin-bottom:8px}' +
    '#tab-vk08 .wbox>.card{margin:0;border:0;background:transparent}' +
    '#tab-vk08 .wchart{padding:0 12px 12px}#tab-vk08 .wchart canvas{height:340px}#tab-vk08 .wchart canvas.wlc{height:820px}#tab-vk08 .wchart .grid{margin:8px 0}' +
    '#tab-vk08 .wg{display:flex;flex-wrap:wrap;gap:3px;margin-top:6px}' +
    '#tab-vk08 .wg i{font-style:normal;font-family:var(--mono);font-size:10px;line-height:1;padding:4px 5px;border-radius:6px;background:#26322c;color:var(--muted)}' +
    '#tab-vk08 .wg i.on{background:#1f3328;color:#a9e3c4}#tab-vk08 .wg i.dn{background:#4a1d18;color:#ffb3a8}' +
    '#tab-vk08 .wv{font-family:var(--mono);font-weight:700}' +
    '#tab-vk08 .c1{color:' + COL.lime + '}#tab-vk08 .c2{color:' + COL.green + '}#tab-vk08 .c3{color:' + COL.orange + '}#tab-vk08 .c4{color:' + COL.red + '}';
  document.head.appendChild(css);

  // ---------- розмітка вкладки ----------
  const btn = document.createElement('button');
  btn.setAttribute('role', 'tab'); btn.dataset.tab = 'vk08'; btn.setAttribute('aria-selected', 'false'); btn.type = 'button'; btn.textContent = 'VK';
  const anchorBtn = nav.querySelector('[data-tab="vk07"]') || nav.querySelector('[data-tab="pump"]');
  if (anchorBtn && anchorBtn.nextSibling) nav.insertBefore(btn, anchorBtn.nextSibling); else nav.appendChild(btn);

  const sec = document.createElement('section'); sec.id = 'tab-vk08'; sec.hidden = true;
  sec.innerHTML = `<div class="panel">
    <h2>VK: VK18 v6 + VK22 v3 + VK22 Рівні</h2>
    <div class="row" style="margin-bottom:10px">
      <label style="flex:3 1 200px">Пошук пари<input id="w-q" list="w-qlist" placeholder="Напр. BTC, PEPE_USDT або ethusdt" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="search"></label>
      <datalist id="w-qlist"></datalist>
      <button class="btn" id="w-qbtn" type="button">Аналізувати</button>
    </div>
    <p class="small muted">Сигнали рахуються так само, як в індикаторах TradingView «VK 18 v6» і «VK22 v3» (лише закриті свічки). <b>BUY</b>: VK18 вгору, ІМПУЛЬС A/B або ПАРА. <b>SELL</b>: VK18 вниз, РОЗВОРОТ? або EMA ✕. <b>WATCH</b>: ранній передвісник або пізній ІМПУЛЬС C. «VK22 Рівні» видно на графіку монети. <b>Аналіз</b>: додаткова оцінка з вкладки «Аналіз» (завжди 15 хв).</p>
    <div class="row">
      <label style="flex:1 1 90px">Таймфрейм<select id="w-tf"><option value="5m">5 хв</option><option value="15m">15 хв</option><option value="1h">1 год</option><option value="4h">4 год</option></select></label>
      <label style="flex:1 1 100px">Скільки монет<input id="w-topn" type="number" min="10" max="300" value="80" inputmode="numeric"></label>
      <label style="flex:1 1 120px">Сигнал не старший<select id="w-fresh"><option value="1">1 свічка</option><option value="3">3 свічки</option><option value="6">6 свічок</option><option value="12">12 свічок</option><option value="24">24 свічки</option><option value="999">будь-коли</option></select></label>
      <label style="flex:1 1 130px">Що показувати<select id="w-side"><option value="all">Усі сигнали</option><option value="buy">лише BUY</option><option value="watch">лише WATCH</option><option value="sell">лише SELL</option></select></label>
      <label style="flex:1 1 130px">Аналіз не нижче<select id="w-an"><option value="0">без фільтра</option><option value="30">30</option><option value="50">50 (BUY+ / SELL+)</option><option value="65">65</option></select></label>
      <button class="btn" id="w-btn" type="button">Сканувати зараз</button>
    </div>
    <div class="flex" style="margin-top:10px">
      <label class="flex small" style="display:flex"><input type="checkbox" id="w-auto" style="width:auto;min-height:auto"> Автоскан кожні 5 хв</label>
      <label class="flex small" style="display:flex"><input type="checkbox" id="w-notif" style="width:auto;min-height:auto"> Сповіщення про нові BUY і SELL</label>
    </div>
    <p class="prog" id="w-prog" aria-live="polite">Натисніть «Сканувати зараз».</p>
  </div>
  <div id="w-res"><div id="w-one" aria-live="polite"></div><div id="w-list"></div></div>`;
  const prev = $('tab-vk07') || $('tab-pump');
  if (prev && prev.parentNode) prev.parentNode.insertBefore(sec, prev.nextSibling); else (document.querySelector('.wrap') || document.body).appendChild(sec);

  // прокрутка стрічки вкладок, щоб обрана вкладка була видна
  const centerOn = (b) => { try { nav.scrollTo({ left: Math.max(0, b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2), behavior: 'smooth' }); } catch (e) { /* без прокрутки */ } };
  // своя вкладка: інші модулі ховають свої секції, ми ховаємо/показуємо свою
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    const on = b.dataset.tab === 'vk08';
    if (on) {
      document.querySelectorAll('section[id^="tab-"]').forEach((s) => { s.hidden = s !== sec; });
      nav.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', x === btn ? 'true' : 'false'));
      window.scrollTo(0, 0);
      setTimeout(() => { if (st.live) { st.live.redraw(); liveTick(); } }, 30); // приховане полотно мало нульову ширину
    } else { sec.hidden = true; btn.setAttribute('aria-selected', 'false'); }
    centerOn(b);
  });

  // ---------- налаштування ----------
  const S = { tf: TFS.includes(LS.get('tf', '1h')) ? LS.get('tf', '1h') : '1h', topn: LS.get('topn', 80), fresh: LS.get('fresh', 3), side: LS.get('side', 'all'), auto: LS.get('auto', false), notif: LS.get('notif', false),
    votes: LS.get('votes', 5), lo: LS.get('lo', 40), hi: LS.get('hi', 75), ifvg: LS.get('ifvg', 'Balanced'), an: LS.get('an', '0') };
  const put = (id, v) => { const el = $(id); if (el.type === 'checkbox') el.checked = !!v; else { el.value = String(v); if (el.tagName === 'SELECT' && el.selectedIndex < 0) el.selectedIndex = 0; } };
  put('w-tf', S.tf); put('w-topn', S.topn); put('w-fresh', S.fresh); put('w-side', S.side); put('w-auto', S.auto); put('w-notif', S.notif);
  put('w-an', S.an);
  const save = (id) => { const el = $(id); LS.set(id.slice(2), el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value); };
  // як відобразити: перемальовуємо з уже завантажених даних
  ['w-fresh', 'w-side', 'w-an'].forEach((id) => $(id).addEventListener('change', () => { save(id); if (st.last) { render(); enrich(); } }));
  // що завантажувати: новий скан (а для знайденої пари новий таймфрейм)
  ['w-tf', 'w-topn'].forEach((id) => $(id).addEventListener('change', () => { save(id); if (id === 'w-tf') st.ctf = null; if (st.last) run(); if (id === 'w-tf' && st.one) searchRun(st.one.q); }));
  const opts = () => ({});

  root.VK3.mode = LS.get('v18mode', 'both');

  // ---------- сканування ----------
  const st = { busy: false, timer: null, live: null, data: null, last: null, seen: LS.get('seen', {}), open: null, since: LS.get('notifAt', 0), deep: {}, enrP: null, enrTxt: '', one: null, qTok: 0, ctf: null, cTok: 0 }; // ctf: {sym, tf} — свій таймфрейм відкритого графіка
  // Gate: v = кількість контрактів (пропорційна обсягу в монетах, як обсяг у TradingView), sum = обсяг у USDT
  const parse = (j) => (Array.isArray(j) ? j : []).map((x) => ({ t: C.num(x.t) * 1000, o: C.num(x.o), h: C.num(x.h), l: C.num(x.l), c: C.num(x.c), v: C.num(x.v) != null ? C.num(x.v) : C.num(x.sum) }));
  // ---------- свічки: Binance Futures, як на ваших графіках TradingView, якщо монета там є; інакше Gate ----------
  const SEC = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
  const bnc = C.makeClient(8, { failLimit: 1e9, retries: 1 }); // окремий клієнт: помилки Binance не вимикають Gate
  const BN = { no: new Set(), off: 0 }; // no: монети, яких немає на Binance; off: до якого часу Binance недоступний
  async function bnCandles(sym, tf, n) {
    const s = sym.replace('_', ''); let out = [], end = 0;
    while (out.length < n) {
      const lim = Math.min(1500, n - out.length);
      const j = await bnc.get(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=${tf}&limit=${lim}` + (end ? `&endTime=${end}` : ''));
      const rows = (Array.isArray(j) ? j : []).map((x) => ({ t: +x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })); // v: обсяг у монетах, як у TradingView
      if (!rows.length) break;
      out = rows.concat(out); end = rows[0].t - 1;
      if (rows.length < lim) break;
    }
    return C.cleanCandles(out).candles;
  }
  async function gateCandles(sym, tf, n, gg) {
    let out = C.cleanCandles(parse(await gg(gate.url.candles(gate.base, sym, tf, Math.min(n, 1999))))).candles;
    while (out.length && out.length < n) {
      const to = Math.floor(out[0].t / 1000) - 1, from = to - Math.min(1999, n - out.length) * SEC[tf];
      let older = [];
      try { older = C.cleanCandles(parse(await gg(`${gate.base}/futures/usdt/candlesticks?contract=${encodeURIComponent(sym)}&interval=${tf}&from=${from}&to=${to}`))).candles; } catch (e) { break; }
      if (!older.length) break;
      out = older.concat(out);
    }
    return out;
  }
  // want: 'bn' або 'gate' (відкритий графік тримається одного джерела), порожньо: обрати самим. ref: ціна Gate для перевірки, що це та сама монета
  async function candles(sym, tf, n, gg, want, ref) {
    if (want === 'bn') return { c: await bnCandles(sym, tf, n), src: 'bn' };
    if (want !== 'gate' && !BN.no.has(sym) && Date.now() > BN.off) {
      try {
        const c = await bnCandles(sym, tf, n);
        if (c.length && !(ref > 0 && Math.abs(c[c.length - 1].c / ref - 1) > 0.15)) return { c, src: 'bn' };
        BN.no.add(sym);
      } catch (e) {
        if (e.kind === 'HTTP' && / 400/.test(e.message)) BN.no.add(sym); else BN.off = Date.now() + 10 * 60e3;
      }
    }
    return { c: await gateCandles(sym, tf, n, gg), src: 'gate' };
  }
  async function fetchOne(t, tf, now, gg = g) {
    const tfMs = TF[tf];
    const r = await candles(t.sym, tf, 700, gg, '', t.last), all = r.c;
    const c = all.filter((x) => x.t + tfMs <= now); // лише закриті свічки, як barstate.isconfirmed
    const live = all.length && all[all.length - 1].t + tfMs > now ? all[all.length - 1] : null;
    return { t, c, live, src: r.src };
  }
  async function fetchAll() {
    const now = Date.now(), tf = $('w-tf').value, topn = clampInt($('w-topn').value, 10, 300, 80);
    $('w-prog').textContent = 'Завантажую топ ф’ючерсів Gate за 24 год…';
    const list = await gate.tickers(g);
    const pick = list.filter((x) => x.qv24 != null && x.last).sort((a, b) => b.qv24 - a.qv24).slice(0, topn);
    const items = []; let done = 0;
    const jobs = pick.map((t) => async () => {
      const r = await fetchOne(t, tf, now).catch((e) => ({ t, err: e.message }));
      items.push(r); done++; $('w-prog').textContent = `Сканую ${done}/${pick.length} (${tf})…`;
    });
    for (let i = 0; i < jobs.length; i += 4) await Promise.all(jobs.slice(i, i + 4).map((f) => f()));
    st.data = { at: Date.now(), tf, n: pick.length, items };
  }
  function analyzeAll() {
    const D = st.data; if (!D) return;
    const o = opts(), out = [];
    for (const it of D.items) {
      if (it.err) { out.push(it); continue; }
      if (it.c.length < 420) { out.push({ t: it.t, err: 'Замало історії свічок (' + it.c.length + ')' }); continue; }
      const r = root.VK3.scan(it.c, 200);
      out.push({ t: it.t, c: it.c, live: it.live, src: it.src, r });
    }
    st.last = { at: D.at, tf: D.tf, tfMs: TF[D.tf], n: D.n, out, o };
  }
  // ---------- Аналіз: той самий розрахунок C.analyze, що у вкладці «Аналіз», для монет із сигналом ----------
  const PLUS_MIN = 50, DEEP_MAX = 40;
  const SCOL = { long: 'var(--long)', short: 'var(--short)', warn: 'var(--warn)', hot: 'var(--hot)', acc: 'var(--acc)', muted: 'var(--muted)' };
  const hasAn = () => typeof C.analyze === 'function' && typeof gate.extras === 'function' && typeof gate.book === 'function' && typeof gate.trades === 'function';
  async function deepOne(t, gg = g) {
    const ok = (p) => (p.status === 'fulfilled' ? p.value : undefined);
    const [c15, c1h, xt, bk, tr, hs] = await Promise.allSettled([gate.candles(gg, t.sym, '15m', 200), gate.candles(gg, t.sym, '1h', 100), gate.extras(gg, t.sym), gate.book(gg, t.sym), gate.trades(gg, t.sym), gate.hist ? gate.hist(gg, t.sym) : Promise.resolve(null)]);
    const k15 = ok(c15) ? C.cleanCandles(ok(c15)) : null, k1h = ok(c1h) ? C.cleanCandles(ok(c1h)) : null, x = ok(xt) || { oi: undefined, lsr: undefined, liq: undefined };
    const r = C.analyze({ c15: k15 ? k15.candles : [], invalid15: k15 ? k15.invalid : 0, c1h: k1h ? k1h.candles : undefined, oi: x.oi, lsr: x.lsr, liq: x.liq, funding: x.funding, book: ok(bk), trades: ok(tr), ticker: t, now: Date.now(), hist: ok(hs) });
    if (c15.status === 'rejected') { r.ok = false; r.blocked = ['Свічки недоступні: ' + c15.reason.message]; }
    return r;
  }
  // D: свій набір результатів (пошук пари); без нього беремо результати скану
  function anInfo(sym, cls, D) {
    const d = (D || st.deep)[sym]; if (!d) return null;
    if (!d.ok) return { ok: false, why: (d.blocked || []).join('; ') || 'немає даних' };
    const dir = cls === 'sell' ? 'short' : cls === 'none' ? (d.best && d.best.dir === 'short' ? 'short' : 'long') : 'long', s = d[dir]; // без сигналу VK08: сильніша сторона
    return { ok: true, d, s, dir, score: s.score, pos: s.evidence.filter((x) => x.p > 0).length, plus: (cls === 'buy' || cls === 'sell') && s.score >= PLUS_MIN, sch: d.scheme };
  }
  const cands = () => { const seen = {}, all = []; collect(true).items.forEach((it) => { if (!seen[it.r.t.sym]) { seen[it.r.t.sym] = 1; all.push(it.r.t); } }); return all; };
  const missNote = () => { const m = cands().filter((t) => !st.deep[t.sym]).length; return m ? `Аналіз не запускався для ${m} монет (ліміт ${DEEP_MAX} за скан).` : ''; };
  function enrich() {
    if (st.enrP) return st.enrP;
    if (!st.last || !hasAn()) return Promise.resolve();
    const p = (async () => {
      await null; // тіло починається після присвоєння st.enrP нижче, щоб воно не лишилось «завислим», коли робити нічого
      try {
        for (let round = 0; round < 4; round++) {
          const room = DEEP_MAX - Object.keys(st.deep).length;
          const todo = cands().filter((t) => !st.deep[t.sym]).slice(0, Math.max(0, room));
          if (!todo.length) break;
          let done = 0; st.enrTxt = `Аналіз 0/${todo.length}…`; render();
          for (let i = 0; i < todo.length; i += 3) {
            await Promise.all(todo.slice(i, i + 3).map(async (t) => { st.deep[t.sym] = await deepOne(t).catch((e) => ({ ok: false, blocked: [e.message] })); done++; st.enrTxt = `Аналіз ${done}/${todo.length}…`; }));
            render();
          }
        }
      } catch (e) { /* Аналіз не обов’язковий: основний скан працює й без нього */ }
      st.enrTxt = ''; st.enrP = null; st.enrTxt = missNote(); try { render(); } catch (e) { /* без перемалювання */ }
    })();
    st.enrP = p; return p;
  }

  async function run() {
    if (st.busy) { st.again = true; return; } st.busy = true; $('w-btn').disabled = true; // зміна таймфрейму чи кількості монет під час скану: повторити одразу після нього
    try { await fetchAll(); st.deep = {}; st.enrTxt = ''; analyzeAll(); render(); await enrich(); await notify().catch(() => {}); }
    catch (e) { $('w-prog').innerHTML = `<span class="err" style="display:block">Gate: ${esc(e.message)}. Спробуйте пізніше.</span>`; }
    finally { st.busy = false; $('w-btn').disabled = false; if (st.again) { st.again = false; run(); } }
  }

  function collect(skipAn) {
    const L = st.last, fresh = +$('w-fresh').value || 3, side = $('w-side').value, minAn = +$('w-an').value || 0;
    const items = [], errs = [], hid = { side: 0, fresh: 0, ifv: 0, an: 0, best: -1, total: 0 };
    for (const r of L.out) {
      if (r.err) { errs.push(r); continue; }
      const a = r.r; if (a.cls === 'none') continue;
      hid.total++;
      if (side !== 'all' && a.cls !== side) { hid.side++; continue; }
      if (a.stateSince >= fresh) { hid.fresh++; continue; }
      const now = r.live ? r.live.c : r.c[r.c.length - 1].c;
      const raw = (now / r.c[r.c.length - 1 - a.stateSince].c - 1) * 100; // від закриття свічки, на якій стан почався
      const an = anInfo(r.t.sym, a.cls);
      if (!skipAn && minAn > 0 && an && (!an.ok || an.score < minAn)) { hid.an++; if (an.ok && an.score > hid.best) hid.best = an.score; continue; } // Аналіз вже порахований і нижче порога
      items.push({ r, a, cls: a.cls, ago: a.stateSince, now, an, move: a.cls === 'sell' ? -raw : raw, key: r.t.sym + ':' + L.tf + ':' + a.stateT + ':' + a.cls });
    }
    const rank = { buy: 0, watch: 1, sell: 2 }, pl = (x) => (x.an && x.an.ok && x.an.plus ? 1 : 0);
    items.sort((x, y) => rank[x.cls] - rank[y.cls] || pl(y) - pl(x) || x.ago - y.ago || (y.r.t.qv24 || 0) - (x.r.t.qv24 || 0));
    return { items, errs, hid };
  }

  const tagsHtml = (a, cls) => '<div class="wg">' + a.tags.map((n) => `<i class="${cls === 'sell' ? 'dn' : cls === 'buy' ? 'on' : ''}">${esc(n)}</i>`).join('') + '</div>';
  // L: результат скану (st.last) або знайдена пара (st.one, має поле q)
  function card(it, L = st.last) {
    const a = it.a, r = it.r, cls = it.cls, isNew = !L.q && !st.seen[it.key];
    const an = it.an, plus = an && an.ok && an.plus ? '+' : '';
    const pill = cls === 'buy' ? `<span class="pill t-watch long">BUY${plus}</span>` : cls === 'sell' ? `<span class="pill t-hot short">SELL${plus}</span>` : cls === 'watch' ? '<span class="pill t-warm">WATCH</span>' : '<span class="pill t-none">без сигналу</span>';
    const busy = L.q ? L.an === 'busy' : st.enrP;
    const anLine = !an ? (busy ? '<div class="small muted">Аналіз рахується…</div>' : '') : !an.ok ? `<div class="small muted">Аналіз недоступний: ${esc(an.why)}</div>`
      : `<div class="small" style="margin-top:4px"><b class="${an.dir}">Аналіз ${an.dir === 'short' ? 'SHORT' : 'LONG'} ${an.score}/100</b> <span class="muted">· факторів ${an.pos}${cls === 'none' ? ' · сильніша сторона' : ''}</span>${an.sch && an.sch.key ? ` <span class="muted">· схема</span> <b style="color:${SCOL[an.sch.tone] || 'inherit'}">${esc(an.sch.key)}</b>` : ''}</div>`;
    return `<div class="wbox" data-key="${esc(it.key)}"><button class="card" type="button" data-sym="${esc(r.t.sym)}">
      <div><span class="sym">${esc(r.t.base)}</span> ${pill}${isNew ? ' <span class="new">НОВИЙ</span>' : ''}
        <div class="small muted">${cls === 'none' ? 'Без сигналу з' : 'Сигнал'} ${hm(a.stateT + L.tfMs)} (${it.ago === 0 ? 'на останній закритій свічці' : it.ago + ' св. тому'})</div>
        ${tagsHtml(a, cls)}
        ${anLine}
        <div class="small muted" style="margin-top:4px">Зараз ${px(it.now)} · обсяг 24 год ${money(r.t.qv24)}</div></div>
      <div style="text-align:right"><b class="${it.move >= 0 ? 'long' : 'short'}" style="font-size:18px">${pc(it.move)}</b><div class="small muted">${cls === 'watch' || cls === 'none' ? 'від початку стану' : 'у бік сигналу'}</div><div class="small muted" style="margin-top:6px">графік ▾</div></div>
    </button><div class="wchart" hidden></div></div>`;
  }
  function emptyMsg(h) {
    const why = [];
    if (h.an) why.push(`фільтр «Аналіз не нижче ${+$('w-an').value}» сховав ${h.an}` + (h.best >= 0 ? ` (найвища оцінка зараз ${h.best}/100)` : ''));
    if (h.ifv) why.push(`«Лише з IFVG» сховав ${h.ifv}`);
    if (h.fresh) why.push(`«Сигнал не старший» сховав ${h.fresh}`);
    if (h.side) why.push(`«Що показувати» сховав ${h.side}`);
    return '<p class="muted small">Свіжих сигналів за цими умовами немає.' + (h.total ? ` Усього сигналів VK зараз: ${h.total}. ` + (why.length ? 'Що сховано: ' + why.join('; ') + '. ' : '') + 'Послабте фільтри: найчастіше допомагає «Аналіз не нижче: без фільтра».' : ' Індикатори зараз не дають сигналів BUY, WATCH чи SELL.') + '</p>';
  }
  function render() {
    const L = st.last; if (!L) return;
    const { items, errs, hid } = collect(), ok = L.out.length - errs.length;
    const n = { buy: 0, watch: 0, sell: 0, plus: 0 }; items.forEach((x) => { n[x.cls]++; if (x.an && x.an.ok && x.an.plus) n.plus++; });
    $('w-prog').textContent = `Оновлено о ${new Date(L.at).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })}. Перевірено ${ok} з ${L.n} монет Gate (свічки Binance, де є), таймфрейм ${L.tf}.` + (errs.length ? ` Без даних: ${errs.length}.` : '') + (st.enrTxt ? ' ' + st.enrTxt : '');
    const mine = st.open && !isQ(st.open); // графік знайденої пари живе у своєму блоці, скан його не чіпає
    const old = mine && st.live && !st.live.dead ? st.live.node : null; // відкритий живий графік переживе перемальовування
    $('w-list').innerHTML = `<div class="panel"><h3>Сигнали <span class="pill t-watch">BUY ${n.buy}</span><span class="pill t-warm">WATCH ${n.watch}</span><span class="pill t-hot">SELL ${n.sell}</span><span class="pill t-none">з «+» ${n.plus}</span></h3>` +
      (items.length ? items.map((x) => card(x)).join('') : emptyMsg(hid)) +
      '<p class="small muted">Натисніть на монету, щоб побачити графік з індикаторами.</p></div>' +
      (errs.length ? `<details class="panel small"><summary>Монети без даних (${errs.length})</summary>${errs.map((e) => esc(e.t.base) + ': ' + esc(e.err)).join('<br>')}</details>` : '');
    if (mine) keepOpen(old);
  }

  // ---------- пошук однієї пари: та сама формула, таймфрейм і налаштування, що й для скану; фільтри скану не діють ----------
  const isQ = (k) => /:q$/.test(String(k || ''));
  const qcl = C.makeClient(6), qg = (u) => qcl.get(u); // окремий клієнт: пошук не стоїть у черзі сканера
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  let tk = { at: 0, list: null, p: null };
  function tickers() {
    if (tk.list && Date.now() - tk.at < 60e3) return Promise.resolve(tk.list);
    if (!tk.p) tk.p = gate.tickers(qg).then((l) => { tk = { at: Date.now(), list: l, p: null }; fillQList(l); return l; }, (e) => { tk.p = null; throw e; });
    return tk.p;
  }
  function fillQList(l) { $('w-qlist').innerHTML = l.filter((x) => x.last).sort((a, b) => (b.qv24 || 0) - (a.qv24 || 0)).map((x) => `<option value="${esc(x.sym)}">`).join(''); }
  // BTC, btc_usdt, BTC/USDT, BTCUSDT, BTCUSDT.P (як у TradingView) — усе знаходить BTC_USDT
  function findPair(list, q) {
    const k = norm(q).replace(/USDT(P|PERP)$/, 'USDT'), kb = k.replace(/USDT$/, '');
    const t = list.find((x) => norm(x.sym) === k) || list.find((x) => norm(x.base) === k) || list.find((x) => norm(x.base) === kb);
    const similar = t || !kb ? [] : list.filter((x) => x.last && norm(x.base).includes(kb)).sort((a, b) => (b.qv24 || 0) - (a.qv24 || 0)).slice(0, 8);
    return { t, similar };
  }
  const qPanel = (inner) => `<div class="panel">${inner}</div>`;
  function calcOne() {
    const O = st.one; if (!O || !O.raw) return;
    const it = O.raw, o = opts(); O.o = o; O.r = null; O.err = null;
    if (it.c.length < 420) O.err = `Замало історії: ${it.c.length} закритих свічок ${O.tf}, а формулі потрібно від 420. Монета, мабуть, нова: спробуйте менший таймфрейм.`;
    else {
      O.r = { t: it.t, c: it.c, live: it.live, src: it.src, r: root.VK3.scan(it.c, 200) };
    }
    O.out = O.r ? [O.r] : [];
  }
  function oneHtml() {
    const O = st.one, sym = O.raw.t;
    const tools = `<span class="spacer"></span><button class="chip" type="button" data-qs="${esc(O.q)}" title="Порахувати заново">↻ Оновити</button><button class="chip" type="button" data-qx="1" aria-label="Закрити результат пошуку">✕</button>`;
    const head = `<div class="flex" style="margin-bottom:8px"><h3 style="margin:0">Пошук: ${esc(sym.base)} <span class="small muted">${esc(sym.sym)} · ${esc(O.tf)} · о ${esc(new Date(O.at).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }))}</span></h3>${tools}</div>`;
    if (!O.r) return qPanel(head + `<p class="err">${esc(O.err)}</p>`);
    const r = O.r, a = r.r, cls = a.cls, now = r.live ? r.live.c : r.c[r.c.length - 1].c;
    const raw = (now / r.c[r.c.length - 1 - a.stateSince].c - 1) * 100;
    const it = { r, a, cls, ago: a.stateSince, now, an: anInfo(r.t.sym, cls, O.deep), move: cls === 'sell' ? -raw : raw, key: r.t.sym + ':' + O.tf + ':q' };
    return qPanel(head + card(it, O) + '<p class="small muted">Таймфрейм і налаштування формули беруться з VK08 нижче, фільтри скану на пошук не діють. Натисніть на картку, щоб сховати чи показати графік.</p>');
  }
  // open: відкрити графік одразу; інакше лише зберегти вже відкритий
  function renderOne(open) {
    const host = $('w-one'), O = st.one, lv = st.live;
    if (!O) { host.innerHTML = ''; return; }
    const was = isQ(st.open), old = was && lv && !lv.dead ? lv.node : null;
    host.innerHTML = O.raw ? oneHtml() : '';
    const box = host.querySelector('.wbox');
    if (!box) { if (was) { stopLive(); st.open = null; } return; }
    if (old && lv.sym === O.r.t.sym && lv.tf === cTf(O.r.t.sym, O)) {
      box.querySelector('.wchart').replaceWith(old); old.hidden = false; st.open = box.dataset.key;
      reInfo(lv, O.r, O);
      lv.setOpts(O.o);
    } else if (open || was) toggle(box, true);
  }
  async function searchRun(q) {
    q = String(q == null ? $('w-q').value : q).trim();
    if (!q) { $('w-q').focus(); return; }
    const my = ++st.qTok, tf = $('w-tf').value, host = $('w-one'), btnQ = $('w-qbtn');
    LS.set('q', q); btnQ.disabled = true;
    if (isQ(st.open)) { stopLive(); st.open = null; }
    const say = (txt) => { if (my === st.qTok) host.innerHTML = qPanel(`<p class="prog">${esc(txt)}</p>`); };
    say(`Шукаю «${q}» серед ф’ючерсів Gate…`);
    try {
      const list = await tickers(); if (my !== st.qTok) return;
      const f = findPair(list, q);
      if (!f.t) {
        st.one = null;
        host.innerHTML = qPanel(`<div class="flex"><span class="err" style="flex:1">Пару «${esc(q)}» не знайдено серед USDT-ф’ючерсів Gate.</span><button class="chip" type="button" data-qx="1" aria-label="Закрити">✕</button></div>` +
          (f.similar.length ? `<p class="small" style="margin:8px 0 4px">Схожі:</p><div class="flex">${f.similar.map((x) => `<button class="chip" type="button" data-qs="${esc(x.sym)}">${esc(x.sym)}</button>`).join('')}</div>` : '<p class="small muted">Перевірте назву: потрібен тикер монети, наприклад BTC або PEPE_USDT.</p>'));
        return;
      }
      $('w-q').value = f.t.sym;
      say(`${f.t.base}: завантажую свічки ${tf}…`);
      const at = Date.now(), raw = await fetchOne(f.t, tf, at, qg); if (my !== st.qTok) return;
      st.one = { q: f.t.sym, at, tf, tfMs: TF[tf], n: 1, raw, deep: {}, an: 'busy' };
      calcOne(); renderOne(true); btnQ.disabled = false;
      if (!st.one.r || !hasAn()) { st.one.an = 'done'; renderOne(); return; }
      const d = await deepOne(f.t, qg).catch((e) => ({ ok: false, blocked: [e.message] }));
      if (my !== st.qTok || !st.one) return;
      st.one.deep[f.t.sym] = d; st.one.an = 'done'; renderOne();
    } catch (e) { if (my === st.qTok) { st.one = null; host.innerHTML = qPanel(`<div class="flex"><span class="err" style="flex:1">Gate: ${esc(e.message)}. Спробуйте ще раз.</span><button class="chip" type="button" data-qx="1" aria-label="Закрити">✕</button></div>`); } }
    finally { if (my === st.qTok) btnQ.disabled = false; }
  }
  function closeOne() { st.qTok++; st.ctf = null; if (isQ(st.open)) { stopLive(); st.open = null; } st.one = null; $('w-one').innerHTML = ''; $('w-qbtn').disabled = false; }

  async function notify() {
    const L = st.last, { items } = collect();
    const can = $('w-notif').checked && 'Notification' in window && Notification.permission === 'granted';
    for (const it of items) {
      if (st.seen[it.key]) continue;
      st.seen[it.key] = Date.now();
      if (!can || it.cls === 'watch') continue;
      if (it.a.stateT + L.tfMs < st.since) continue; // сигнал з’явився до того, як сповіщення ввімкнули
      const an = it.an && it.an.ok ? it.an : null;
      const title = `${it.r.t.base}: VK ${it.cls === 'buy' ? 'BUY' : 'SELL'}${an && an.plus ? '+' : ''} (${L.tf})`;
      const body = it.a.tags.join(', ') + '.' + (an ? ` Аналіз ${an.dir === 'short' ? 'SHORT' : 'LONG'} ${an.score}/100${an.sch && an.sch.key ? ', схема ' + an.sch.key : ''}.` : '');
      try { const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration()); if (reg) reg.showNotification(title, { body, icon: 'icons/icon-192.png', tag: it.key }); else new Notification(title, { body }); } catch (e) { /* без сповіщення */ }
    }
    const cut = Date.now() - 3 * 86400e3; for (const k of Object.keys(st.seen)) if (st.seen[k] < cut) delete st.seen[k];
    LS.set('seen', st.seen);
  }

  // ---------- графік: живий, з масштабом і прокруткою, як у «Аналізі»; знаки VK08 і нижня панель голосів ----------
  const LIVE_MS = 10e3;
  const lcl = C.makeClient(4), lg = (u) => lcl.get(u); // окремий клієнт: графік не стоїть у черзі сканера і не вмикає його вимикач
  const DEEP = { '5m': [2000, 1990], '15m': [2000, 1000], '1h': [1000, 0], '4h': [1500, 0], '1d': [1000, 0] }; // довантажити: останні N свічок і ще M старіших
  const NICE = { '5m': [1, 2, 3, 6, 12, 24, 48, 72, 144, 288, 576, 2016], '15m': [1, 2, 4, 8, 16, 32, 48, 96, 192, 384, 672], '1h': [1, 2, 3, 6, 12, 24, 48, 96, 168, 336, 720], '4h': [1, 2, 3, 6, 12, 18, 42, 84, 180, 360], '1d': [1, 2, 5, 7, 14, 30, 60, 90, 180, 365] };
  const WEEK = 7 * 864e5;
  const tmS = (t) => new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const days = (a) => (a.length > 1 ? ((a[a.length - 1].t - a[0].t) / 864e5).toFixed(1) : '0');
  const HINT = 'Тягніть графік пальцем, щоб гортати історію. Двома пальцями, колесом миші або кнопками + і − змінюйте масштаб. Торкніться свічки, щоб побачити її дані; утримайте палець, щоб водити перехрестям.';
  function makeLive(node, r, L) {
    const cv = node.querySelector('canvas'), xi = node.querySelector('.wx'), stl = node.querySelector('.wst');
    const sym = r.t.sym, tf = L.tf, tfMs = L.tfMs, src = r.src || 'gate'; // графік увесь час на тому самому джерелі
    // _at: коли свічку отримано з біржі. Свічка остаточна, якщо її отримано після закриття.
    const fin = (c) => c._at >= c.t + tfMs;
    const stamp = (a, at) => a.map((c) => Object.assign({}, c, { _at: at }));
    let o = Object.assign({}, L.o), oKey = JSON.stringify(o);
    let bars = stamp(r.c, L.at), live = r.live ? Object.assign({}, r.live, { _at: Math.min(L.at, r.live.t + tfMs - 1) }) : null;
    let S = null, n = 0, m = 0, s0 = 0, cur = null, raf = 0, crossMode = false;
    const ptr = new Map(); let pinch = null, drag = null, pressT = 0;
    const lv = { sym, tf, tfMs, node, busy: false, at: L.at, err: null, hist: '', tok: 0, dead: false };
    const css = getComputedStyle(document.documentElement);
    const colL = css.getPropertyValue('--long').trim() || '#7fd38f', colS = css.getPropertyValue('--short').trim() || '#ff8a7a', colM = css.getPropertyValue('--muted').trim() || '#9fb0a6';
    const bar = (k) => (k < bars.length ? bars[k] : live);
    const cnt = () => bars.length + (live ? 1 : 0);
    // OBV як на CoinGlass: накопичується від першої завантаженої свічки (вона = 0), поверх нього EMA35, як у вашому VK OBV
    const OBV_N = 35;
    let OB = null, OBM = null;
    function calcObv() {
      OB = null; OBM = null; const q = bars.length; if (q < 2) return;
      OB = new Array(q); OBM = new Array(q); let acc = 0; OB[0] = 0;
      for (let i = 1; i < q; i++) { const c = +bars[i].c, p = +bars[i - 1].c; acc += (c > p ? 1 : c < p ? -1 : 0) * (+bars[i].v || 0); OB[i] = acc; }
      const al = 2 / (OBV_N + 1); let e = OB[0]; for (let i = 0; i < q; i++) { e = al * OB[i] + (1 - al) * e; OBM[i] = i >= OBV_N - 1 ? e : NaN; }
    }
    let levMode = LS.get('v22mode', 'tv'), BTtf = [], lastHour = Date.now(), H1 = [], BT1 = [], FV = null, A = null, Bx = null, Lv = null, H4 = [], D1 = [], htfAt = 0;
    const isBtc = sym === 'BTC_USDT';
    // VK22 Рівні: 'tv' як у TradingView (свічки графіка + 4h; з вашим старшим ТФ 1h рівня 3 не буває), 'fix' завжди 1h·4h·1D
    function calcK() {
      try {
        if (levMode === 'tv') Lv = bars.length >= 200 ? root.VK3.levels(bars, tfMs, H4, [], isBtc ? bars : BTtf) : null;
        else { const h1 = tf === '1h' ? bars : H1; Lv = bars.length >= 30 ? root.VK3.levelsFixed(bars, tfMs, h1, H4, D1, isBtc ? h1 : BT1) : null; if (Lv && !Lv.ready) Lv = null; }
      } catch (e) { Lv = null; }
    }
    const obvAt = (k) => { // k = bars.length: ще не закрита свічка
      if (!OB || k < 0) return NaN;
      if (k < bars.length) return OB[k];
      if (!live || k !== bars.length) return NaN;
      const p = +bars[bars.length - 1].c, c = +live.c;
      return OB[bars.length - 1] + (c > p ? 1 : c < p ? -1 : 0) * (+live.v || 0);
    };
    const obvMaAt = (k) => {
      if (!OB || k < 0) return NaN;
      if (k < bars.length) return OBM[k];
      const t = obvAt(k), p = OBM[bars.length - 1], al = 2 / (OBV_N + 1);
      return Number.isFinite(t) && Number.isFinite(p) ? al * t + (1 - al) * p : NaN;
    };
    const fN = (v) => { if (!Number.isFinite(v)) return 'н/д'; const a = Math.abs(v), sg = v < 0 ? '−' : ''; return a >= 1e9 ? sg + (a / 1e9).toFixed(2) + 'B' : a >= 1e6 ? sg + (a / 1e6).toFixed(2) + 'M' : a >= 1e3 ? sg + (a / 1e3).toFixed(1) + 'K' : sg + a.toFixed(a >= 100 ? 0 : 2); };
    function calc() {
      try { calcObv(); } catch (e) { OB = null; OBM = null; }
      try { A = bars.length >= 30 ? root.VK3.v3(bars) : null; Bx = bars.length >= 30 ? root.VK3.v18(bars) : null; } catch (e) { A = null; Bx = null; }
      try { const dec = Math.max(0, ...bars.slice(-200).map((c) => (String(+(+c.c).toPrecision(12)).split('.')[1] || '').length)); FV = bars.length >= 30 ? root.VK3.fvb(bars, Math.pow(10, -dec)) : null; } catch (e) { FV = null; }
      calcK();
    }
    // кожен таймфрейм вантажиться окремо й з'являється одразу; що не вдалося, пробуємо ще раз за 20 с
    let htfBusy = false;
    async function loadHTF() {
      if (htfBusy || lv.dead) return;
      htfBusy = true; htfAt = Date.now(); let failed = false;
      const one = async (s, i, ms, n, put, want) => { try { const c = (await candles(s, i, n, lg, want)).c.filter((x) => x.t + ms <= Date.now()); if (lv.dead) return; put(c); calcK(); req(); if (cur) info(cur.k); } catch (e) { failed = true; } };
      const jobs = [one(sym, '4h', 144e5, 1000, (c) => { H4 = c; }, src), one(sym, '1d', 864e5, 500, (c) => { D1 = c; }, src)];
      if (tf !== '1h') jobs.push(one(sym, '1h', 36e5, 2000, (c) => { H1 = c; }, src));
      if (!isBtc) { // BTC, як у Pine (Binance), на ТФ графіка і на 1h
        jobs.push(one('BTC_USDT', '1h', 36e5, 2000, (c) => { BT1 = c; if (tf === '1h') BTtf = c; }));
        if (tf !== '1h') jobs.push(one('BTC_USDT', tf, tfMs, 3000, (c) => { BTtf = c; }));
      }
      await Promise.all(jobs);
      htfBusy = false;
      if (failed) htfAt = Date.now() - 30 * 60e3 + 20e3;
    }
    const fmtS = (v) => (Number.isFinite(v) ? (v > 0 ? '+' : '') + v : '0');
    const marks = (i) => {
      const t = [];
      if (Bx) { if (Bx.longStrong[i]) t.push('VK18 СИЛЬНИЙ вгору'); if (Bx.longWeak[i]) t.push('VK18 вгору'); if (Bx.shortStrong[i]) t.push('VK18 СИЛЬНИЙ вниз'); if (Bx.shortWeak[i]) t.push('VK18 вниз'); if (Bx.repL[i] || Bx.repS[i]) t.push('VK18 повтор'); if (Bx.pair[i]) t.push(Bx.pairTop[i] ? 'ПАРА★' : 'ПАРА'); }
      if (A) { if (A.start[i]) t.push('VK22 ІМПУЛЬС ' + (A.cls[i] === 1 ? (A.pull[i] ? 'A★' : 'A') : A.cls[i] === 2 ? 'B' : 'C (пізно?)')); if (A.early[i]) t.push('VK22 РАНІЙ'); if (A.rev[i]) t.push('VK22 РОЗВОРОТ?'); if (A.brk[i]) t.push('VK22 EMA ✕'); }
      return t;
    };
    const req = () => { if (!raf) raf = requestAnimationFrame(draw); };
    const clampView = () => { m = Math.max(15, Math.min(n + 10, m)); s0 = Math.max(-5, Math.min(n - m * 0.2, s0)); };
    // типовий масштаб: близько 6 px на свічку (на телефоні 40 свічок, на комп’ютері до 120)
    const m0 = () => Math.max(40, Math.min(120, Math.round(((cv.clientWidth || 600) - 72) / 6)));
    calc(); n = cnt(); m = Math.min(m0(), n); s0 = n - m + 2; clampView();

    function geom() {
      const W = cv.clientWidth || 600, H = cv.clientHeight || 420;
      const pad = 6, rt = 66, axis = 18, gap = 16, oH = Math.round(Math.max(64, Math.min(104, H * 0.16))), kH = Math.round(Math.max(90, Math.min(130, H * 0.2)));
      const kBot = H - axis, kTop = kBot - kH, vH = Math.round(Math.max(130, Math.min(180, H * 0.21))), vBot = kTop - 32, vTop = vBot - vH, oBot = vTop - 20, oTop = oBot - oH, pTop = 8, pBot = oTop - gap, w = (W - rt - pad) / m;
      const a = Math.max(0, Math.floor(s0)), z = Math.min(n - 1, Math.ceil(s0 + m));
      let hi = -Infinity, lo = Infinity;
      for (let k = a; k <= z; k++) { const x = bar(k); if (x.h > hi) hi = x.h; if (x.l < lo) lo = x.l; }
      if (!Number.isFinite(hi)) { hi = 1; lo = 0; }
      const span = hi - lo || hi * 0.01 || 1; hi += span * 0.1; lo -= span * 0.1;
      const ph = pBot - pTop;
      return { W, H, pad, rt, axis, kTop, kBot, vTop, vBot, oTop, oBot, pTop, pBot, w, a, z, hi, lo,
        y: (v) => pTop + (hi - v) / (hi - lo) * ph, v: (py) => hi - (py - pTop) / ph * (hi - lo),
        cx: (k) => pad + (k - s0 + 0.5) * w, k: (p) => Math.floor((p - pad) / w + s0) };
    }

    function draw() {
      raf = 0; if (!cv.isConnected || !cv.clientWidth) return;
      const dpr = window.devicePixelRatio || 1, G = geom();
      cv.width = Math.round(G.W * dpr); cv.height = Math.round(G.H * dpr);
      const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, G.W, G.H);
      const { W, H, pad, rt, w, y, cx, a, z, kTop, kBot, vTop, vBot, oTop, oBot, pTop, pBot } = G, cw = W - rt;
      x.font = '11px system-ui,sans-serif'; x.lineWidth = 1; x.textAlign = 'left';
      // сітка й ціни справа
      for (let k = 0; k <= 5; k++) { const v = G.lo + (G.hi - G.lo) * (k + 0.5) / 6, yy = y(v); x.strokeStyle = 'rgba(255,255,255,.06)'; x.beginPath(); x.moveTo(pad, yy); x.lineTo(cw, yy); x.stroke(); x.fillStyle = colM; x.fillText(px(v), cw + 6, yy + 4); }
      // час знизу, по місцевому часу
      if (n) {
        const step = Math.max(1, Math.ceil(84 / w)), nice = (NICE[tf] || NICE['1h']).find((q) => q >= step) || step;
        const off = new Date(bar(z).t).getTimezoneOffset() * 6e4;
        let lastX = -1e9;
        for (let k = a; k <= z; k++) {
          const t = bar(k).t; if (Math.round((t - off) / tfMs) % nice) continue;
          const X = cx(k); if (X < pad + 10 || X > cw - 24 || X - lastX < 60) continue; lastX = X;
          const d = new Date(t), lab = nice * tfMs >= 864e5 || (d.getHours() === 0 && d.getMinutes() === 0) ? d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' }) : d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
          x.strokeStyle = 'rgba(255,255,255,.04)'; x.beginPath(); x.moveTo(X, pTop); x.lineTo(X, kBot); x.stroke();
          x.fillStyle = colM; x.fillText(lab, X - x.measureText(lab).width / 2, H - 5);
        }
      }
      // свічки
      x.save(); x.beginPath(); x.rect(pad, 0, cw - pad, pBot + 6); x.clip();
      const bw = Math.max(1, w * 0.7);
      for (let k = a; k <= z; k++) {
        const b = bar(k), X = cx(k), up = b.c >= b.o; x.globalAlpha = k >= bars.length ? 0.5 : 1;
        x.strokeStyle = x.fillStyle = up ? colL : colS; x.beginPath(); x.moveTo(X, y(b.h)); x.lineTo(X, y(b.l)); x.stroke();
        if (w >= 2) { const top = y(Math.max(b.o, b.c)); x.fillRect(X - bw / 2, top, bw, Math.max(1, y(Math.min(b.o, b.c)) - top)); }
      }
      x.globalAlpha = 1;
      {
        const last = Math.min(z, bars.length - 1);
        const line = (ser, col, wd) => { if (!ser) return; x.strokeStyle = col; x.lineWidth = wd; x.beginPath(); let pen = false; for (let i = a; i <= last; i++) { const v = ser[i]; if (!Number.isFinite(v)) { pen = false; continue; } if (pen) x.lineTo(cx(i), y(v)); else { x.moveTo(cx(i), y(v)); pen = true; } } x.stroke(); x.lineWidth = 1; };
        if (FV) {
          let bt = 0, st2 = 0; FV.zones.forEach((q2) => { if (q2.active) { if (q2.dir === 1) bt += q2.bv + q2.sv; else st2 += q2.bv + q2.sv; } });
          for (const zn of FV.zones) {
            const end = zn.active ? cnt() - 1 : zn.i1, x0 = cx(zn.i0), x1 = zn.active ? cw : cx(end); if (x1 < pad || x0 > cw) continue;
            const rgb = zn.dir === 1 ? '56,142,60' : '233,30,99', yt = y(zn.top), yb = y(zn.btm), ym = y((zn.top + zn.btm) / 2), tot = zn.bv + zn.sv;
            x.fillStyle = 'rgba(' + rgb + ',' + (zn.active ? 0.14 : 0.07) + ')'; x.fillRect(x0, yt, x1 - x0, yb - yt);
            if (tot > 0) { const span = cx(end) - x0; x.fillStyle = 'rgba(0,150,136,' + (zn.active ? 0.3 : 0.18) + ')'; x.fillRect(x0, yt, span * zn.bv / tot, ym - yt); x.fillStyle = 'rgba(244,67,54,' + (zn.active ? 0.3 : 0.18) + ')'; x.fillRect(x0, ym, span * zn.sv / tot, yb - ym); }
            x.strokeStyle = 'rgba(' + rgb + ',' + (zn.active ? 0.85 : 0.5) + ')'; x.setLineDash([5, 4]); x.beginPath(); x.moveTo(x0, ym); x.lineTo(x1, ym); x.stroke(); x.setLineDash([]);
            const side = zn.dir === 1 ? bt : st2;
            if (zn.active && tot > 0 && side > 0 && ym > pTop && ym < pBot) { const txt = fN(tot) + ' (' + Math.round(100 * tot / side) + '%)'; x.fillStyle = 'rgb(' + rgb + ')'; x.fillText(txt, cw - x.measureText(txt).width - 3, ym - 3); }
          }
        }
        if (Bx) {
          if (0) for (let i = a; i <= last; i++) if (Bx.brk[i]) { const up = Bx.brk[i] > 0, X = cx(i), Y = up ? y(bars[i].l) + 16 : y(bars[i].h) - 16; x.fillStyle = up ? '#00bcd4' : '#ff9800'; x.beginPath(); x.moveTo(X, Y - 5); x.lineTo(X + 4, Y); x.lineTo(X, Y + 5); x.lineTo(X - 4, Y); x.fill(); }
          if (Bx.mode !== 'obv') [[1, '#7fd38f66'], [-1, '#ff8a7a66'], [2, '#00e676b3'], [-2, '#ff1744b3']].forEach(([k, c]) => line(Bx.ma.map((v, i) => v + k * Bx.sdP[i]), c, 1));
          line(Bx.ema200, '#e0b0ff', 1.5); line(Bx.ma, '#58a6ff', 2);
        }
        const q = w >= 5 ? 5 : 3.5, h = q * 1.7;
        const tri = (X, Y, upw, col, k) => { const qq = q * k, hh = h * k; x.fillStyle = col; x.beginPath(); if (upw) { x.moveTo(X, Y); x.lineTo(X - qq, Y + hh); x.lineTo(X + qq, Y + hh); } else { x.moveTo(X, Y); x.lineTo(X - qq, Y - hh); x.lineTo(X + qq, Y - hh); } x.closePath(); x.fill(); };
        const dot = (X, Y, col, r) => { x.fillStyle = col; x.beginPath(); x.arc(X, Y, r, 0, 7); x.fill(); };
        const tag = (X, Y, down, col, txt, fg) => { x.font = 'bold 10px system-ui,sans-serif'; const tw = x.measureText(txt).width + 6, th = 14, top = down ? Y : Y - th; X = Math.max(pad + tw / 2, Math.min(cw - tw / 2, X)); x.fillStyle = col; x.fillRect(X - tw / 2, top, tw, th); x.fillStyle = fg; x.textAlign = 'center'; x.fillText(txt, X, top + 10.5); x.textAlign = 'left'; x.font = '11px system-ui,sans-serif'; return th; };
        for (let i = Math.max(1, a); i <= last; i++) {
          const b = bars[i], X = cx(i); let below = y(b.l) + 5, above = y(b.h) - 5;
          if (Bx) {
            if (Bx.longStrong[i]) { tri(X, below, true, '#00e676', 1.3); below += h * 1.3 + 3; }
            if (Bx.longWeak[i]) { tri(X, below, true, '#7fd38f', 0.8); below += h + 3; }
            if (Bx.shortStrong[i]) { tri(X, above, false, '#ff1744', 1.3); above -= h * 1.3 + 3; }
            if (Bx.shortWeak[i]) { tri(X, above, false, '#ff8a7a', 0.8); above -= h + 3; }
            if (Bx.repL[i]) { dot(X, below + 2, '#c9d1d9', 2); below += 7; }
            if (Bx.repS[i]) { dot(X, above - 2, '#c9d1d9', 2); above -= 7; }
            if (Bx.imp[i]) { dot(X, above - 3, '#ffd600', 3); above -= 9; }
            if (Bx.pair[i]) below += tag(X, below, true, Bx.pairTop[i] ? '#ffd600' : '#ffb300', Bx.pairTop[i] ? 'ПАРА★' : 'ПАРА', '#0b1511') + 3;
          }
          if (A) {
            if (A.start[i]) below += tag(X, below, true, A.cls[i] === 3 ? '#8a8f98' : '#00b894', A.cls[i] === 1 ? (A.pull[i] ? 'A★' : 'A') : A.cls[i] === 2 ? 'B' : 'C', '#0b1511') + 3;
            if (A.early[i]) { dot(X, below + 3, '#f2a600', 3); below += 9; }
            if (A.rev[i]) above -= tag(X, above, false, '#ec4647', 'РОЗВОРОТ?', '#fff') + 3;
            if (A.brk[i]) { x.strokeStyle = '#f47230'; x.lineWidth = 2; x.beginPath(); x.moveTo(X - 4, above - 8); x.lineTo(X + 4, above); x.moveTo(X + 4, above - 8); x.lineTo(X - 4, above); x.stroke(); x.lineWidth = 1; above -= 12; }
          }
        }
      }
      // поточна ціна: пунктир через увесь графік
      const lb = live || bars[bars.length - 1], ly = lb ? y(lb.c) : null;
      if (lb) { x.setLineDash([2, 3]); x.strokeStyle = lb.c >= lb.o ? colL : colS; x.globalAlpha = 0.7; x.beginPath(); x.moveTo(pad, ly); x.lineTo(cw, ly); x.stroke(); x.setLineDash([]); x.globalAlpha = 1; }
      x.restore();
      // панель OBV, як у CoinGlass: «свічки» OBV від попереднього значення до нинішнього (зелений — зріс, червоний — впав) і помаранчева MA14
      let og = null;
      {
        const oh = oBot - oTop, nl = cnt() - 1;
        x.strokeStyle = 'rgba(255,255,255,.08)'; x.strokeRect(pad, oTop, cw - pad, oh);
        if (OB) {
          let hi = -Infinity, lo = Infinity;
          for (let k = a; k <= z; k++) for (const v of [obvAt(k), k > 0 ? obvAt(k - 1) : NaN, obvMaAt(k)]) if (Number.isFinite(v)) { if (v > hi) hi = v; if (v < lo) lo = v; }
          if (!Number.isFinite(hi)) { hi = 1; lo = -1; }
          if (hi === lo) { hi += 1; lo -= 1; }
          const sp = (hi - lo) * 0.06; hi += sp; lo -= sp;
          const oy = (v) => oTop + (hi - v) / (hi - lo) * oh, y0 = oy(0);
          og = { hi, lo, oh };
          x.save(); x.beginPath(); x.rect(pad, oTop, cw - pad, oh); x.clip();
          if (y0 >= oTop && y0 <= oBot) { x.strokeStyle = 'rgba(255,255,255,.25)'; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(pad, y0); x.lineTo(cw, y0); x.stroke(); x.setLineDash([]); }
          for (let k = a; k <= z; k++) {
            const v = obvAt(k); if (!Number.isFinite(v)) continue;
            const pv = k > 0 ? obvAt(k - 1) : v, y1 = oy(v), y2 = oy(Number.isFinite(pv) ? pv : v);
            x.globalAlpha = k >= bars.length ? 0.5 : 0.9; x.fillStyle = v >= pv ? colL : colS;
            x.fillRect(cx(k) - bw / 2, Math.min(y1, y2), bw, Math.max(1.5, Math.abs(y1 - y2)));
          }
          x.globalAlpha = 1; x.strokeStyle = COL.orange; x.lineWidth = 1.5; x.beginPath();
          let pen = false;
          for (let k = a; k <= z; k++) { const mv = obvMaAt(k); if (!Number.isFinite(mv)) { pen = false; continue; } const X = cx(k), Y = oy(mv); if (pen) x.lineTo(X, Y); else { x.moveTo(X, Y); pen = true; } }
          x.stroke(); x.lineWidth = 1; x.restore();
          // мітки справа з поточними значеннями OBV і MA (як мітка ціни); лише коли остання свічка у вікні
          const tags = [], tv = obvAt(nl), tm = obvMaAt(nl);
          if (z >= nl) {
            if (Number.isFinite(tv)) tags.push({ y: oy(tv), txt: fN(tv), col: Number.isFinite(tm) && tv < tm ? colS : colL });
            if (Number.isFinite(tm)) tags.push({ y: oy(tm), txt: fN(tm), col: COL.orange });
            tags.sort((p, q) => p.y - q.y);
            tags.forEach((t, i) => { t.y = Math.max(oTop + 8, Math.min(oBot - 8, t.y)); if (i && t.y - tags[i - 1].y < 17) t.y = tags[i - 1].y + 17; });
            if (tags.length && tags[tags.length - 1].y > oBot - 8) { tags[tags.length - 1].y = oBot - 8; if (tags.length > 1) tags[0].y = Math.min(tags[0].y, oBot - 25); }
          }
          const near = (yy) => tags.some((t) => Math.abs(t.y - yy) < 14);
          x.fillStyle = colM;
          if (!near(oTop + 6)) x.fillText(fN(hi), cw + 6, oTop + 10);
          if (!near(oBot - 6)) x.fillText(fN(lo), cw + 6, oBot - 2);
          if (y0 > oTop + 14 && y0 < oBot - 14 && !near(y0)) x.fillText('0', cw + 6, y0 + 4);
          tags.forEach((t) => { x.fillStyle = t.col; x.fillRect(cw + 1, t.y - 8, rt - 2, 16); x.fillStyle = '#0b1511'; x.fillText(t.txt, cw + 5, t.y + 4); });
        }
        // підпис над панеллю: значення OBV і MA на свічці під перехрестям, а без нього — на останній (живій)
        const li = cur && cur.k >= 0 && cur.k < n ? cur.k : nl, ov = obvAt(li), om = obvMaAt(li);
        let lx = pad + 2;
        const seg = (t, c) => { x.fillStyle = c; x.fillText(t, lx, oTop - 4); lx += x.measureText(t).width; };
        seg('OBV ', colM);
        if (Number.isFinite(ov)) {
          seg(fN(ov), Number.isFinite(om) && ov < om ? colS : colL);
          seg('   EMA' + OBV_N + ' ', colM); seg(fN(om), COL.orange);
          if (Number.isFinite(om)) seg((cur && li !== nl || W < 380 ? ' · ' : ' · зараз ') + (ov >= om ? 'вище MA' : 'нижче MA'), colM);
        } else seg('н/д', colM);
      }
      // панель VK18 v6: OBV (колір за силою), EMA21 на OBV, пороги ±1σ і ±2σ, фон флету, стрілки
      {
        const vh = vBot - vTop, last = Math.min(z, bars.length - 1);
        x.strokeStyle = 'rgba(255,255,255,.08)'; x.strokeRect(pad, vTop, cw - pad, vh);
        const li = cur && cur.k >= 0 && cur.k < bars.length ? cur.k : bars.length - 1;
        x.font = '10px system-ui,sans-serif';
        if (Bx && li >= 0) {
          const zz = Bx.z[li];
          x.fillStyle = zz >= 1 ? '#00e676' : zz <= -1 ? '#ff1744' : colM;
          x.fillText('VK18 v6  OBV ' + fN(Bx.obv[li]) + '  MA21 ' + fN(Bx.obvMa[li]) + '  ' + (Number.isFinite(zz) ? (zz > 0 ? '+' : '') + zz.toFixed(2) + 'σ' : 'н/д') + (Bx.flat[li] ? ' · флет' : ''), pad + 2, vTop - 4);
          let hi = -Infinity, lo = Infinity;
          for (let i = a; i <= last; i++) { const m = Bx.obvMa[i], s = Number.isFinite(Bx.sd[i]) ? 2 * Bx.sd[i] : 0; for (const v of [Bx.obv[i], m + s, m - s]) if (Number.isFinite(v)) { hi = Math.max(hi, v); lo = Math.min(lo, v); } }
          if (hi > lo) {
            const sp = (hi - lo) * 0.08; hi += sp; lo -= sp; const vy = (v) => vTop + (hi - v) / (hi - lo) * vh;
            x.save(); x.beginPath(); x.rect(pad, vTop, cw - pad, vh); x.clip();
            x.fillStyle = 'rgba(139,148,158,.16)';
            for (let i = a; i <= last; i++) if (Bx.flat[i]) x.fillRect(cx(i) - w / 2, vTop, w + 0.5, vh);
            // сила сигналу для заливки (фон за силою у ваших налаштуваннях вимкнений)
            const tier = (i) => { const q = Bx.z[i]; return q >= 2 ? '0,230,118' : q >= 1 ? '127,211,143' : q <= -2 ? '255,23,68' : q <= -1 ? '255,138,122' : null; };
            // заливка між OBV і MA, коли пробито поріг
            for (let i = Math.max(1, a); i <= last; i++) { const c = tier(i); if (!c || !Number.isFinite(Bx.obvMa[i - 1])) continue; x.fillStyle = 'rgba(' + c + ',.22)'; x.beginPath(); x.moveTo(cx(i - 1), vy(Bx.obv[i - 1])); x.lineTo(cx(i), vy(Bx.obv[i])); x.lineTo(cx(i), vy(Bx.obvMa[i])); x.lineTo(cx(i - 1), vy(Bx.obvMa[i - 1])); x.closePath(); x.fill(); }
            const ln = (f, col, wd) => { x.strokeStyle = col; x.lineWidth = wd; x.beginPath(); let pen = false; for (let i = a; i <= last; i++) { const v = f(i); if (!Number.isFinite(v)) { pen = false; continue; } if (pen) x.lineTo(cx(i), vy(v)); else { x.moveTo(cx(i), vy(v)); pen = true; } } x.stroke(); x.lineWidth = 1; };
            [[1, 'rgba(127,211,143,.4)'], [-1, 'rgba(255,138,122,.4)'], [2, 'rgba(0,230,118,.7)'], [-2, 'rgba(255,23,68,.7)']].forEach(([k, c]) => ln((i) => Bx.obvMa[i] + k * Bx.sd[i], c, 1));
            ln((i) => Bx.obvMa[i], '#ffeb3b', 1.5);
            for (let i = Math.max(1, a); i <= last; i++) {
              const q0 = Bx.z[i]; x.strokeStyle = q0 >= 2 ? '#00e676' : q0 >= 1 ? '#7fd38f' : q0 <= -2 ? '#ff1744' : q0 <= -1 ? '#ff8a7a' : '#9fb0a6';
              x.lineWidth = 2; x.beginPath(); x.moveTo(cx(i - 1), vy(Bx.obv[i - 1])); x.lineTo(cx(i), vy(Bx.obv[i])); x.stroke(); x.lineWidth = 1;
            }
            const mk = (i, up, col, k) => { const X = cx(i), Y = vy(Bx.obv[i]) + (up ? 5 : -5), q = 5 * k; x.fillStyle = col; x.beginPath(); x.moveTo(X, Y); x.lineTo(X - q, Y + (up ? q * 1.7 : -q * 1.7)); x.lineTo(X + q, Y + (up ? q * 1.7 : -q * 1.7)); x.fill(); };
            for (let i = a; i <= last; i++) {
              if (Bx.longStrong[i]) mk(i, true, '#00e676', 1.2); if (Bx.longWeak[i]) mk(i, true, '#7fd38f', 0.8);
              if (Bx.shortStrong[i]) mk(i, false, '#ff1744', 1.2); if (Bx.shortWeak[i]) mk(i, false, '#ff8a7a', 0.8);
              if (Bx.pair[i]) { const X = cx(i), Y = vBot - 9; x.fillStyle = Bx.pairTop[i] ? '#ffd600' : '#ffb300'; x.beginPath(); x.moveTo(X, Y - 6); x.lineTo(X + 5, Y); x.lineTo(X, Y + 6); x.lineTo(X - 5, Y); x.fill(); }
            }
            x.restore();
            // шкала справа, як у TradingView: рівні, нуль і поточні значення OBV та MA
            const y0 = vy(0);
            if (y0 > vTop && y0 < vBot) { x.strokeStyle = 'rgba(255,255,255,.3)'; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(pad, y0); x.lineTo(cw, y0); x.stroke(); x.setLineDash([]); }
            const tags = [{ y: vy(Bx.obv[li]), t: fN(Bx.obv[li]), c: Bx.obv[li] >= Bx.obvMa[li] ? '#7fd38f' : '#ff8a7a' }, { y: vy(Bx.obvMa[li]), t: fN(Bx.obvMa[li]), c: '#ffeb3b' }].filter((t) => Number.isFinite(t.y)).sort((p, q) => p.y - q.y);
            tags.forEach((t) => { t.y = Math.max(vTop + 8, Math.min(vBot - 8, t.y)); });
            if (tags.length === 2 && tags[1].y - tags[0].y < 17) { if (tags[0].y + 17 <= vBot - 8) tags[1].y = tags[0].y + 17; else tags[0].y = tags[1].y - 17; }
            const busy = (yy) => tags.some((t) => Math.abs(t.y - yy) < 14);
            x.fillStyle = colM; [0, 0.25, 0.5, 0.75, 1].forEach((f) => { const yy = vTop + 8 + f * (vh - 16); if (!busy(yy) && Math.abs(yy - y0) > 12) x.fillText(fN(hi - (yy - vTop) / vh * (hi - lo)), cw + 6, yy + 3); });
            if (y0 > vTop + 6 && y0 < vBot - 6 && !busy(y0)) x.fillText('0', cw + 6, y0 + 3);
            tags.forEach((t) => { x.fillStyle = t.c; x.fillRect(cw + 1, t.y - 8, rt - 2, 16); x.fillStyle = '#0b1511'; x.fillText(t.t, cw + 5, t.y + 3); });
          }
        }
        x.font = '11px system-ui,sans-serif';
      }
      // статус VK22 v3 і панель «VK22 Рівні»
      {
        const li = cur && cur.k >= 0 && cur.k < bars.length ? cur.k : bars.length - 1;
        x.font = '10px system-ui,sans-serif';
        if (A && li >= 0) {
          let ls = -1; for (let i = li; i >= 0; i--) if (A.start[i]) { ls = i; break; }
          const ph = A.inRun[li] ? 'ПАМП ' + A.runBars[li] + ' св.' : 'без пампу';
          x.fillStyle = A.inRun[li] ? '#00b894' : colM;
          x.fillText('VK22 v3: ' + ph + ' · якість ' + A.q[li] + '/8' + (ls >= 0 ? ' · ост. ІМПУЛЬС ' + (li - ls) + ' св. тому' : '') + (tf === '1h' ? '' : ' · правила для 1h'), pad + 2, vBot + 12);
        }
        const kh = kBot - kTop, ky = (v) => kTop + (3.4 - v) / 6.8 * kh, k0 = ky(0);
        x.strokeStyle = 'rgba(255,255,255,.08)'; x.strokeRect(pad, kTop, cw - pad, kh);
        x.setLineDash([2, 4]); x.strokeStyle = 'rgba(255,255,255,.18)'; [3, 2, 1, -1, -2, -3].forEach((v) => { x.beginPath(); x.moveTo(pad, ky(v)); x.lineTo(cw, ky(v)); x.stroke(); }); x.setLineDash([]);
        x.strokeStyle = 'rgba(159,176,166,.5)'; x.beginPath(); x.moveTo(pad, k0); x.lineTo(cw, k0); x.stroke();
        if (Lv) {
          x.save(); x.beginPath(); x.rect(pad, kTop, cw - pad, kh); x.clip();
          for (let i = a; i <= Math.min(z, bars.length - 1); i++) {
            const v = Lv.lvl[i], X = cx(i);
            if (v) { x.globalAlpha = Math.abs(v) === 1 ? 0.32 : Math.abs(v) === 2 ? 0.68 : 1; x.fillStyle = v > 0 ? '#26a69a' : '#ef5350'; x.fillRect(X - bw / 2, Math.min(ky(v), k0), bw, Math.abs(ky(v) - k0)); x.globalAlpha = 1; }
            if (Lv.evUp[i] || Lv.evDn[i]) { const up = Lv.evUp[i], Y = ky(Lv.raw[i]); x.fillStyle = up ? '#26a69a' : '#ef5350'; x.beginPath(); x.moveTo(X, Y + (up ? -6 : 6)); x.lineTo(X - 5, Y + (up ? 3 : -3)); x.lineTo(X + 5, Y + (up ? 3 : -3)); x.fill(); }
            if (Lv.turn[i]) { x.fillStyle = '#8b949e'; x.beginPath(); x.arc(X, ky(Lv.turn[i] * 0.5), 2.5, 0, 7); x.fill(); }
            if (Lv.end[i]) { x.strokeStyle = '#9fb0a6'; x.beginPath(); x.moveTo(X - 3, k0 - 3); x.lineTo(X + 3, k0 + 3); x.moveTo(X + 3, k0 - 3); x.lineTo(X - 3, k0 + 3); x.stroke(); }
          }
          x.restore();
        }
        x.fillStyle = colM; [3, 2, 1, 0, -1, -2, -3].forEach((v) => x.fillText(fmtS(v), cw + 6, ky(v) + 3));
        const v = Lv && li >= 0 ? Lv.lvl[li] : 0;
        const lh = levMode === 'tv' ? 'VK22 Рівні (графік + 4h): ' : 'VK22 Рівні (1h·4h·1D): '; x.fillText(lh, pad + 2, kTop - 4);
        x.fillStyle = v > 0 ? '#26a69a' : v < 0 ? '#ef5350' : colM;
        x.fillText((!Lv ? 'вантажиться…' : !v ? 'тихо' : 'РІВЕНЬ ' + Math.abs(v) + (v > 0 ? ' ВГОРУ' : ' ВНИЗ')) + (Lv && tfMs < 144e5 && !(Lv.has4 && (Lv.hasD || levMode === 'tv') && (Lv.hasBtc || isBtc)) ? '  (дані ще вантажаться)' : ''), pad + 2 + x.measureText(lh).width, kTop - 4);
        x.font = '11px system-ui,sans-serif';
      }
      // мітка поточної ціни справа
      if (lb && ly >= pTop - 8 && ly <= pBot + 8) { x.fillStyle = lb.c >= lb.o ? colL : colS; x.fillRect(cw + 1, ly - 8, rt - 2, 16); x.fillStyle = '#0b1511'; x.fillText(px(lb.c), cw + 5, ly + 4); }
      // перехрестя
      if (cur && cur.k >= 0 && cur.k < n) {
        const X = cx(cur.k), py = Math.max(pTop, Math.min(kBot, cur.py));
        x.strokeStyle = 'rgba(230,237,232,.6)'; x.lineWidth = 1; x.setLineDash([4, 4]);
        x.beginPath(); x.moveTo(X, pTop); x.lineTo(X, kBot); x.moveTo(pad, py); x.lineTo(cw, py); x.stroke(); x.setLineDash([]);
        const box = (txt, bx, by, bwid) => { x.fillStyle = '#e6ede8'; x.fillRect(bx, by, bwid, 16); x.fillStyle = '#0b1511'; x.fillText(txt, bx + 4, by + 12); };
        if (py <= pBot) box(px(G.v(py)), cw + 1, py - 8, rt - 2); else if (og && py >= oTop && py <= oBot) box(fN(og.hi - (py - oTop) / og.oh * (og.hi - og.lo)), cw + 1, py - 8, rt - 2);
        const tt = hm(bar(cur.k).t), tw = x.measureText(tt).width + 8; box(tt, Math.max(0, Math.min(cw - tw, X - tw / 2)), H - 17, tw);
      }
    }

    function info(k) {
      if (!xi) return;
      if (k == null || k < 0 || k >= n) { xi.textContent = HINT; return; }
      const b = bar(k);
      let s = `Свічка ${esc(hm(b.t))} · O ${px(b.o)} H ${px(b.h)} L ${px(b.l)} C ${px(b.c)} · <b class="${b.c >= b.o ? 'long' : 'short'}">${pc((b.c / b.o - 1) * 100)}</b>`;
      if (k >= bars.length) s += '<br><span class="muted">Свічка ще не закрита: знаки з’являться після закриття.</span>';
      else { const t = marks(k); if (t.length) s += '<br><b>' + t.join(' · ') + '</b>'; if (Bx && Number.isFinite(Bx.ma[k])) s += `<br>Синя лінія (EMA21) ${px(Bx.ma[k])}`; if (Lv) s += ` · Рівень ${fmtS(Lv.lvl[k])}`; }
      { const ov = obvAt(k), om = obvMaAt(k); if (Number.isFinite(ov)) s += `<br>OBV ${fN(ov)} · EMA${OBV_N} ${fN(om)}` + (Number.isFinite(om) ? ` · <b class="${ov >= om ? 'long' : 'short'}">${ov >= om ? 'вище' : 'нижче'} MA</b>` : ''); }
      xi.innerHTML = s;
    }
    function status() {
      if (!stl) return;
      const lb = live || bars[bars.length - 1];
      stl.innerHTML = esc(lv.hist) + ' · дані ' + (src === 'bn' ? 'Binance (як у TradingView)' : 'Gate') + ' · ' + (lv.err ? `<span class="err">оновлення не вдалося: ${esc(lv.err)}</span>` : `<span class="long">●</span> наживо кожні ${LIVE_MS / 1000} с, оновлено ${esc(tmS(lv.at))}` + (lb ? ` · ціна ${px(lb.c)}` : ''));
    }

    // нові свічки: беремо найсвіжішу версію кожної; закриті й отримані після закриття стають остаточними
    function absorb(list, mode) {
      const mp = new Map(), put = (c) => { const p = mp.get(c.t); if (!p || c._at >= p._at) mp.set(c.t, c); };
      const n0 = n, first0 = bars.length ? bars[0].t : Infinity, len0 = bars.length, last0 = len0 ? bars[len0 - 1].t : null;
      const atEnd = s0 + m >= n0 - 1;
      bars.forEach(put); if (live) put(live); list.forEach(put);
      const all = [...mp.values()].sort((p, q) => p.t - q.t);
      const nb = all.filter(fin), lastT = nb.length ? nb[nb.length - 1].t : -Infinity;
      const tail = all.filter((c) => !fin(c) && c.t > lastT);
      bars = nb; live = tail.length ? tail[tail.length - 1] : null; n = cnt();
      if (mode === 'deep' || bars.length !== len0 || (bars.length && bars[bars.length - 1].t !== last0)) calc();
      if (mode === 'deep') { let pre = 0; while (pre < bars.length && bars[pre].t < first0) pre++; s0 += pre; }
      else if (atEnd) s0 += n - n0;
      clampView(); if (cur) info(cur.k); req();
    }
    async function loadDeep() {
      const my = ++lv.tok, [nA, nB] = DEEP[tf] || [0, 0];
      lv.hist = `Історія: ${days(bars)} дн., ${bars.length} свічок ${tf}`;
      if (!nA) { status(); return; }
      lv.hist += ', довантажую…'; status();
      try {
        const at = Date.now(), got = stamp((await candles(sym, tf, nA + nB, lg, src)).c, at);
        if (my !== lv.tok || lv.dead) return;
        absorb(got, 'deep');
        lv.hist = `Історія: ${days(bars)} дн., ${bars.length} свічок ${tf}`; status();
      } catch (e) { if (my === lv.tok && !lv.dead) { lv.hist = `Історія: ${days(bars)} дн. (більше не вдалося: ${e.message})`; status(); } }
    }
    lv.tick = async function () {
      if (lv.busy || lv.dead) return; lv.busy = true;
      try {
        const lastT = bars.length ? bars[bars.length - 1].t : Date.now() - 3 * tfMs;
        const need = Math.max(2, Math.min(1000, Math.ceil((Date.now() - lastT) / tfMs) + 1)), at = Date.now();
        const got = stamp((await candles(sym, tf, need, lg, src)).c, at);
        if (lv.dead) return;
        absorb(got, 'tick'); lv.at = at; lv.err = null;
        if (BTtf.length && !isBtc) {
          try {
            const lastB = BTtf[BTtf.length - 1].t, nb = Math.max(3, Math.min(500, Math.ceil((at - lastB) / tfMs) + 1)), m = new Map(BTtf.map((c) => [c.t, c]));
            (await candles('BTC_USDT', tf, nb, lg)).c.filter((c) => c.t + tfMs <= at).forEach((c) => m.set(c.t, c));
            if (m.size !== BTtf.length) { BTtf = [...m.values()].sort((p, q) => p.t - q.t); calcK(); req(); }
          } catch (e) { /* BTC не оновився: лишаються попередні свічки */ }
        }
        if (Date.now() - htfAt > 30 * 60e3 || Math.floor(Date.now() / 36e5) > Math.floor(lastHour / 36e5)) { lastHour = Date.now(); loadHTF(); }
      } catch (e) { lv.err = e.message; }
      finally { lv.busy = false; if (!lv.dead) status(); }
    };
    lv.setOpts = (no) => { const k = JSON.stringify(no); if (k !== oKey) { o = Object.assign({}, no); oKey = k; calc(); if (cur) info(cur.k); } req(); };
    lv.redraw = req;

    // керування: як у графіку «Аналізу»
    const pos = (ev) => { const rc = cv.getBoundingClientRect(); return { x: ev.clientX - rc.left, y: ev.clientY - rc.top }; };
    const setCross = (p) => { const k = Math.max(0, Math.min(n - 1, geom().k(p.x))); cur = { k, py: p.y }; info(k); req(); };
    const zoomAt = (f, p) => { const G = geom(); const anchor = (p - G.pad) / G.w + s0; m = m * f; clampView(); s0 = anchor - (p - G.pad) / ((G.W - G.rt - G.pad) / m); clampView(); req(); };
    cv.addEventListener('pointerdown', (ev) => {
      try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* без захоплення */ } const p = pos(ev); ptr.set(ev.pointerId, p);
      if (ptr.size === 2) { const [p1, p2] = [...ptr.values()]; pinch = { d: Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1, m, mid: (p1.x + p2.x) / 2 }; drag = null; clearTimeout(pressT); crossMode = false; return; }
      drag = { x: p.x, y: p.y, s: s0, t: Date.now(), moved: false };
      if (ev.pointerType === 'mouse') { setCross(p); return; }
      clearTimeout(pressT); pressT = setTimeout(() => { if (drag && !drag.moved) { crossMode = true; setCross(p); if (navigator.vibrate) navigator.vibrate(10); } }, 380);
    });
    cv.addEventListener('pointermove', (ev) => {
      const p = pos(ev);
      if (!ptr.has(ev.pointerId)) { if (ev.pointerType === 'mouse') setCross(p); return; }
      ptr.set(ev.pointerId, p);
      if (pinch && ptr.size >= 2) { const [p1, p2] = [...ptr.values()]; const d = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1; zoomAt(pinch.m * pinch.d / d / m, pinch.mid); return; }
      if (!drag) return;
      if (Math.abs(p.x - drag.x) > 6 || Math.abs(p.y - drag.y) > 6) drag.moved = true;
      if (crossMode) { setCross(p); return; }
      if (drag.moved) { clearTimeout(pressT); const G = geom(); s0 = drag.s - (p.x - drag.x) / G.w; clampView(); if (ev.pointerType !== 'mouse') cur = null; else { cur = { k: Math.max(0, Math.min(n - 1, G.k(p.x))), py: p.y }; info(cur.k); } req(); }
    });
    const up = (ev) => {
      const p = pos(ev); clearTimeout(pressT);
      if (drag && !drag.moved && !crossMode && ev.pointerType !== 'mouse' && Date.now() - drag.t < 380) setCross(p); // дотик: показати свічку
      ptr.delete(ev.pointerId); if (ptr.size < 2) pinch = null; if (!ptr.size) { drag = null; crossMode = false; }
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse' && !ptr.size) { cur = null; info(null); req(); } });
    cv.addEventListener('wheel', (ev) => { ev.preventDefault(); const p = pos(ev); if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) { s0 += ev.deltaX / geom().w; clampView(); req(); } else zoomAt(ev.deltaY > 0 ? 1.15 : 1 / 1.15, p.x); }, { passive: false });
    const zb = node.querySelector('.wz');
    if (zb) zb.addEventListener('click', (ev) => {
      const bt = ev.target.closest('[data-z]'); if (!bt) return; ev.stopPropagation();
      const G = geom(), mid = (G.W - G.rt + G.pad) / 2, zm = bt.dataset.z;
      if (zm === 'in') zoomAt(1 / 1.5, mid); else if (zm === 'out') zoomAt(1.5, mid);
      else { m = zm === 'week' ? Math.round(WEEK / tfMs) : zm === 'all' ? n + 2 : zm === 'def' ? m0() : m; s0 = n - m + 2; clampView(); req(); }
    });

    const defB = node.querySelector('[data-z="def"]'); if (defB) defB.textContent = m0() + ' св.';
    const ms = node.querySelector('.v18m');
    if (ms) { ms.value = root.VK3.mode || 'both'; ms.addEventListener('change', () => { root.VK3.mode = ms.value; LS.set('v18mode', ms.value); calc(); if (cur) info(cur.k); req(); }); }
    const lm = node.querySelector('.v22m');
    if (lm) { lm.value = levMode; lm.addEventListener('change', () => { levMode = lm.value; LS.set('v22mode', levMode); calcK(); if (cur) info(cur.k); req(); }); }
    info(null); draw(); loadDeep().then(() => loadHTF(), () => loadHTF());
    return lv;
  }

  function infoHtml(r, L) {
    const a = r.r, sym = r.t.sym;
    const sg = (v) => (v > 0 ? '+' : '') + px(v);
    const an = anInfo(sym, a.cls, L.deep); let anBlock = '';
    if (an && an.ok) {
      const ev = an.s.evidence.slice(0, 10).map((x) => `<li><b class="${x.p > 0 ? 'long' : 'short'}">${x.p > 0 ? '+' : ''}${x.p}</b><span>${esc(x.t)}</span></li>`).join('');
      anBlock = `<div class="small" style="margin:10px 0 4px"><b>Аналіз ${an.dir === 'short' ? 'SHORT' : 'LONG'}: ${an.score}/100</b>${a.cls === 'none' ? ' (сильніша сторона; LONG ' + an.d.long.score + ', SHORT ' + an.d.short.score + ')' : ''} · ${esc(an.s.stage)} · впевненість ${an.s.confidence}%</div><ul class="ev">${ev || '<li><b></b><span class="muted">Немає факторів</span></li>'}</ul>` +
        `<p class="small">${an.sch && an.sch.key ? '<b>Схема ' + esc(an.sch.key) + '.</b> ' : ''}${esc(an.sch ? an.sch.text : '')}</p><p class="small muted">${esc(an.sch && an.sch.crowd ? an.sch.crowd : '')}</p>` +
        (an.d.warn && an.d.warn.length ? `<p class="small err">${an.d.warn.map((w) => esc(w)).join('<br>')}</p>` : '') +
        '<p class="small muted">Аналіз завжди на 15 хв із фільтром 1 год, незалежно від таймфрейму графіка. Це дослідження, а не порада.</p>';
    } else if (an) anBlock = `<p class="small muted">Аналіз недоступний: ${esc(an.why)}</p>`;
    return `<div class="small muted" style="margin:6px 0">Значення на останній закритій свічці на момент ${L.q ? 'пошуку' : 'скану'} (${esc(new Date(L.at).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }))}):</div>
      <div class="small" style="margin:6px 0">${a.tags.length ? esc(a.tags.join(' · ')) : 'Свіжих сигналів немає.'}</div>
      ${anBlock}
      <div class="flex"><button class="btn ghost" type="button" data-an="${esc(sym)}">Повний аналіз</button><a class="btn ghost" style="text-decoration:none" target="_blank" rel="noopener" href="https://www.tradingview.com/chart/?symbol=GATEIO:${encodeURIComponent(sym.replace('_', ''))}.P">Відкрити в TradingView</a><a class="btn ghost" style="text-decoration:none" target="_blank" rel="noopener" href="${esc(gate.link(sym))}">Відкрити на Gate</a></div>`;
  }
  function stopLive() { if (st.live) { st.live.dead = true; st.live.tok++; } st.live = null; }
  // свій таймфрейм графіка (кнопки над графіком): діє для цієї монети, доки графік відкритий
  const cTf = (sym, L) => (st.ctf && st.ctf.sym === sym ? st.ctf.tf : L.tf);
  const tfRow = (sym, L) => {
    const cur = cTf(sym, L);
    return '<div class="flex wtf" style="gap:6px;margin-bottom:8px;flex-wrap:wrap;align-items:center"><span class="small muted">Графік:</span>' +
      TFS.map((t) => `<button class="chip" type="button" data-ctf="${t}" aria-pressed="${t === cur}" style="padding:6px 11px;min-height:36px">${TFL[t]}</button>`).join('') + '</div>';
  };
  function toggle(box, forceOpen) {
    const ch = box.querySelector('.wchart'), key = box.dataset.key, open = forceOpen || ch.hidden;
    document.querySelectorAll('#tab-vk08 .wchart').forEach((x) => { x.hidden = true; x.innerHTML = ''; });
    stopLive(); st.open = null; st.cTok++;
    if (!open) { st.ctf = null; return; }
    const L = isQ(box.dataset.key) ? st.one : st.last; if (!L || !L.out) return;
    const sym = box.querySelector('[data-sym]').dataset.sym, r = L.out.find((x) => x.t && x.t.sym === sym && !x.err); if (!r) return;
    if (st.ctf && st.ctf.sym !== sym) st.ctf = null;
    st.open = key; ch.hidden = false;
    const tf = cTf(sym, L);
    if (tf === L.tf) { drawChart(ch, r, L, L); return; }
    // інший таймфрейм: свічки цієї монети вантажаться окремо, картка лишається на таймфреймі скану чи пошуку
    const my = st.cTok, at = Date.now();
    ch.innerHTML = tfRow(sym, L) + `<p class="prog">${esc(r.t.base)}: завантажую свічки ${esc(TFL[tf])}…</p>`;
    fetchOne(r.t, tf, at, lg).then((raw) => {
      if (my !== st.cTok || st.open !== key) return;
      if (raw.c.length < 40) { ch.innerHTML = tfRow(sym, L) + `<p class="err">Замало історії: ${raw.c.length} закритих свічок ${esc(TFL[tf])}. Монета, мабуть, нова.</p>`; return; }
      const a = root.VK3.scan(raw.c, 200);
      drawChart(ch, { t: r.t, c: raw.c, live: raw.live, src: raw.src, r: a }, { at, tf, tfMs: TF[tf], o: L.o, q: L.q, deep: L.deep, n: 1 }, L);
    }, (e) => { if (my === st.cTok && st.open === key) ch.innerHTML = tfRow(sym, L) + `<p class="err">Gate: ${esc(e.message)}. Спробуйте ще раз.</p>`; });
  }
  // r, L: свічки й розрахунок на таймфреймі графіка; L0: картка (скан або пошук)
  function drawChart(ch, r, L, L0) {
    const other = L.tf !== L0.tf;
    ch.innerHTML = tfRow(r.t.sym, L0) + `<div class="flex wz" style="gap:6px;margin-bottom:8px;flex-wrap:wrap"><button class="chip" type="button" data-z="out" aria-label="Віддалити">−</button><button class="chip" type="button" data-z="in" aria-label="Наблизити">+</button><button class="chip" type="button" data-z="def">120 св.</button><button class="chip" type="button" data-z="week">Тиждень</button><button class="chip" type="button" data-z="all">Уся історія</button><button class="chip" type="button" data-z="end" aria-label="До останньої свічки">⇥</button><label class="small muted" style="display:flex;align-items:center;gap:4px;margin-left:6px">VK18 реагує на <select class="v18m" style="min-height:36px;width:auto"><option value="obv">OBV</option><option value="price">Ціна</option><option value="both">OBV + Ціна (обидва)</option></select></label><label class="small muted" style="display:flex;align-items:center;gap:4px;margin-left:6px">VK22 Рівні <select class="v22m" style="min-height:36px;width:auto"><option value="tv">як у TradingView</option><option value="fix">1h · 4h · 1D</option></select></label></div>
      ${other ? `<p class="small" style="margin:0 0 6px">Графік на <b>${esc(TFL[L.tf])}</b>. Картка вгорі показує сигнал на ${esc(TFL[L0.tf] || L0.tf)}; її таймфрейм міняється в налаштуваннях вище.</p>` : ''}
      <div class="small muted wst" style="margin-bottom:6px"></div>
      <canvas class="wlc" aria-label="Графік ${esc(r.t.base)} ${esc(TFL[L.tf] || L.tf)}" style="touch-action:pan-y;cursor:crosshair"></canvas>
      <div class="small wx" style="min-height:2.6em;margin-top:6px;font-family:var(--mono)"></div>
      <div class="small muted" style="margin:6px 0">Таймфрейм ${esc(TFL[L.tf] || L.tf)}. Синя лінія: EMA21 (VK18), фіолетова: EMA200. Трикутники: VK18 (великий = сильний), сіра крапка: повтор. A★ / A / B / C: ІМПУЛЬС VK22, помаранчева крапка: ранній, РОЗВОРОТ?, ✕: тренд зламано. ПАРА: VK18 разом з VK22. Зелені та рожеві прямокутники: зони FVB (код © Zeiierman, CC BY-NC-SA 4.0). Під свічками: OBV, нижче VK18 v6, внизу VK22 Рівні: «як у TradingView» (графік + 4h) або 1h·4h·1D.</div>
      <div class="winfo">${infoHtml(r, L)}</div>`;
    try { st.live = makeLive(ch, r, L); st.live.r = r; st.live.L = L; setTimeout(liveTick, 300); } catch (e) { ch.querySelector('canvas').insertAdjacentHTML('afterend', `<p class="err">Не вдалося намалювати графік: ${esc(e.message)}</p>`); }
  }
  // оновити значення під графіком: для свого таймфрейму графіка — з його власного розрахунку
  function reInfo(lv, r, L) {
    const wi = lv.node.querySelector('.winfo'); if (!wi) return;
    if (lv.tf === L.tf) wi.innerHTML = infoHtml(r, L); else if (lv.r && lv.r.r) wi.innerHTML = infoHtml(lv.r, lv.L);
  }
  // після нового скану чи Аналізу картки перемальовуються, а відкритий графік переноситься в нову картку зі своїм масштабом
  function keepOpen(old) {
    const L = st.last, lv = st.live;
    let box = document.querySelector(`#w-list .wbox[data-key="${CSS.escape(st.open)}"]`);
    if (!box && lv) box = [...document.querySelectorAll('#w-list .wbox')].find((b) => { const s = b.querySelector('[data-sym]'); return s && s.dataset.sym === lv.sym; }) || null; // та сама монета, навіть якщо змінився таймфрейм
    if (!box) { stopLive(); st.open = null; return; }
    const r = L.out.find((x) => x.t && x.t.sym === box.querySelector('[data-sym]').dataset.sym && !x.err);
    if (old && lv && !lv.dead && r && lv.sym === r.t.sym && lv.tf === cTf(r.t.sym, L)) {
      box.querySelector('.wchart').replaceWith(old); old.hidden = false; st.open = box.dataset.key;
      reInfo(lv, r, L);
      lv.setOpts(L.o);
    } else toggle(box, true);
  }
  function liveTick() {
    const lv = st.live;
    if (!lv || lv.dead || !lv.node.isConnected || lv.node.hidden || sec.hidden || document.hidden) return;
    lv.tick();
  }
  setInterval(liveTick, LIVE_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && st.live) { st.live.redraw(); liveTick(); } });
  function onClick(e) {
    const qx = e.target.closest('[data-qx]'); if (qx) { closeOne(); return; }
    const ct = e.target.closest('[data-ctf]');
    if (ct) {
      const box = ct.closest('.wbox'), sb = box && box.querySelector('[data-sym]');
      if (sb && ct.getAttribute('aria-pressed') !== 'true') { st.ctf = { sym: sb.dataset.sym, tf: ct.dataset.ctf }; toggle(box, true); }
      return;
    }
    const qs = e.target.closest('[data-qs]'); if (qs) { $('w-q').value = qs.dataset.qs; searchRun(qs.dataset.qs); return; }
    const an = e.target.closest('[data-an]');
    if (an) {
      const chip = document.querySelector('#exchips [data-ex="gate"]'); if (chip && chip.getAttribute('aria-pressed') !== 'true') chip.click();
      document.querySelector('nav.tabs [data-tab="analyze"]').click();
      $('symin').value = an.dataset.an; $('anbtn').click(); return;
    }
    const c = e.target.closest('button.card'); if (!c) return;
    toggle(c.closest('.wbox'));
  }
  $('w-res').addEventListener('click', onClick); // і список скану (#w-list), і знайдена пара (#w-one)
  $('w-qbtn').addEventListener('click', () => searchRun());
  $('w-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchRun(); } });
  $('w-q').addEventListener('focus', () => { tickers().catch(() => { /* підказки з’являться при наступній спробі */ }); });
  $('w-q').value = LS.get('q', '');
  window.addEventListener('resize', () => { if (st.live) st.live.redraw(); });

  $('w-btn').addEventListener('click', run);
  function setAuto() { clearInterval(st.timer); if ($('w-auto').checked) st.timer = setInterval(() => { if (!st.busy) run(); }, 5 * 60e3); LS.set('auto', $('w-auto').checked); }
  $('w-auto').addEventListener('change', () => { setAuto(); if ($('w-auto').checked && !st.last) run(); });
  $('w-notif').addEventListener('change', async () => {
    if ($('w-notif').checked && 'Notification' in window && Notification.permission !== 'granted') { const r = await Notification.requestPermission(); if (r !== 'granted') { $('w-notif').checked = false; alert('Браузер не дозволив сповіщення.'); } }
    if ($('w-notif').checked) { st.since = Date.now(); LS.set('notifAt', st.since); }
    LS.set('notif', $('w-notif').checked);
  });
  setAuto();
  btn.addEventListener('click', () => { if (!st.last && !st.busy) run(); });
})(typeof window !== 'undefined' ? window : globalThis);
