/* ============================================================
   GARMIN (v1.124, WHOOP → Garmin transition): pure functions, no app globals, so the same block runs in the app,
   in the worker (tools/build.sh copies it between the GARMIN-MODEL markers in worker/orbit-sync.js) and in node tools.
   gmap(raw)   one orbit/garmin/raw/YYYY-MM-DD.json → the compact `g` day object stored in orbit/dy (no modelling)
   gfill(days) fills WHOOP-scale fields from `g` on days WHOOP didn't score, with the conversions fitted on the
               13 Nov to 10 Dec 2026 overlap (Project doc "Replica settings"); each filled day gets `src: 'g'`.
   ============================================================ */
const GARMIN_M = (() => {
  const p2 = n => String(n).padStart(2, '0');
  const rnd = (x, d = 0) => x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d;
  const hm = ms => { if (ms == null) return null; const t = new Date(typeof ms === 'number' ? ms : Date.parse(String(ms).replace(' ', 'T') + 'Z')); return isNaN(t) ? null : p2(t.getUTCHours()) + ':' + p2(t.getUTCMinutes()); };
  const lms = s => s == null ? null : typeof s === 'number' ? s : Date.parse(String(s).replace(' ', 'T').replace(/\.0$/, '') + 'Z'); // a "local" timestamp as ms of that wall clock read as UTC
  const ok = o => o && typeof o === 'object' && !o._error;
  const clean = o => { for (const k in o) if (o[k] == null || (Array.isArray(o[k]) && !o[k].length)) delete o[k]; return o; };
  const HB = 5, HLO = 60; // HR histogram: 5 bpm bins from 60 bpm, counts of Garmin's 2-minute samples

  function hist(vals, from, to) { // {bin: samples} for samples in [from, to) (ms, GMT)
    const h = {}; for (const v of vals) { if (!Array.isArray(v) || v[1] == null || v[0] < from || v[0] >= to || v[1] < HLO) continue; const b = HLO + HB * Math.floor((v[1] - HLO) / HB); h[b] = (h[b] || 0) + 1; }
    return Object.keys(h).length ? h : null;
  }

  function gmap(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const g = {}, s = ok(raw.sleep) ? raw.sleep : null, hv = ok(raw.hrv) ? raw.hrv.hrvSummary : null, hr = ok(raw.heart_rate) ? raw.heart_rate : null;
    const sum = ok(raw.summary) && Array.isArray(raw.summary.data) ? raw.summary.data[0] : null;
    if (s && s.sleepTimeSeconds) {
      const m = k => s[k] != null ? Math.round(s[k] / 60) : null;
      Object.assign(g, { slp: m('sleepTimeSeconds'), deep: m('deepSleepSeconds'), rem: m('remSleepSeconds'), lt: m('lightSleepSeconds'), aw: m('awakeSleepSeconds'),
        on: hm(s.sleepStartTimestampLocal), off: hm(s.sleepEndTimestampLocal),
        bed: s.sleepEndTimestampGMT && s.sleepStartTimestampGMT ? Math.round((s.sleepEndTimestampGMT - s.sleepStartTimestampGMT) / 60000) : null,
        nap: s.napTimeSeconds ? Math.round(s.napTimeSeconds / 60) : null, ss: s.sleepScores?.overall?.value ?? null,
        rr: rnd(s.averageRespirationValue, 1), spo2: rnd(s.averageSpO2Value, 1), shr: s.avgHeartRate ?? null, awc: s.awakeCount ?? null,
        need: s.sleepNeed?.actual ?? null });
    }
    if (hv && hv.lastNightAvg) Object.assign(g, { hrv: hv.lastNightAvg, hrvw: hv.weeklyAvg ?? null, hrvs: hv.status || null });
    const rhr = hr?.restingHeartRate ?? sum?.heartRate?.restingValue; if (rhr) g.rhr = rhr;
    if (sum) {
      const st = sum.movement?.steps?.value; if (st != null) g.stp = st;
      if (sum.calories?.burnedTotal) g.kb = sum.calories.burnedTotal;
      const im = sum.intensityMinutes; if (im && (im.moderate != null || im.vigorous != null)) g.im = [im.moderate || 0, im.vigorous || 0];
      if (sum.stress?.avgLevel != null && sum.stress.avgLevel >= 0) g.stress = sum.stress.avgLevel;
    }
    const bb = (Array.isArray(raw.body_battery) ? raw.body_battery : []).filter(ok);
    if (bb.length) { const v = bb.flatMap(x => x.bodyBatteryValuesArray || []).filter(x => Array.isArray(x) && x[1] != null); if (v.length) { const ys = v.map(x => x[1]); g.bb = [Math.max(...ys), Math.min(...ys)]; } }
    const vals = hr && Array.isArray(hr.heartRateValues) ? hr.heartRateValues : [];
    if (vals.length) { const h = hist(vals, -Infinity, Infinity); if (h) g.hh = h; g.hn = vals.filter(v => Array.isArray(v) && v[1] != null).length; if (hr.maxHeartRate) g.hmx = hr.maxHeartRate; }
    const acts = (Array.isArray(raw.activities) ? raw.activities : []).filter(a => ok(a) && a.activityId != null);
    if (acts.length) g.acts = acts.map(a => {
      const t0 = lms(a.startTimeGMT), dur = a.duration || a.elapsedDuration || 0;
      const zs = [1, 2, 3, 4, 5].map(i => a['hrTimeInZone_' + i]), any = zs.some(x => x != null);
      return clean({ id: String(a.activityId), n: a.activityName || a.activityType?.typeKey || 'Activity', k: a.activityType?.typeKey || null, t: hm(lms(a.startTimeLocal)),
        min: rnd(dur / 60, 1), kcal: a.calories != null ? Math.round(a.calories) : null, ahr: a.averageHR ?? null, mhr: a.maxHR ?? null,
        zs: any ? zs.map(x => Math.round(x || 0)) : null, hh: t0 != null ? hist(vals, t0, t0 + dur * 1000) : null, te: a.aerobicTrainingEffect ?? null });
    }).sort((a, b) => (a.t || '') < (b.t || '') ? -1 : 1);
    const vo2 = acts.map(a => a.vO2MaxValue).filter(x => x); if (vo2.length) g.vo2 = Math.max(...vo2);
    return Object.keys(clean(g)).length ? g : null;
  }

  /* ---------- conversions, refitted 14 Dec 2026 on the whole overlap, 13 Nov to 14 Dec (31 paired nights without 12 Dec, when Garmin missed
     sleep onset after alcohol; 32 days, 5 of them rest days; 43 paired activities). v1.124 first fit: 10 Dec, 28 nights ----------
     Leave-one-out error in brackets, against WHOOP's own night-to-night SD. Refit with tools/garmin-fit notes in the Project doc. */
  const P = {
    from: '2026-12-15',            // first day without WHOOP (last WHOOP upload 14 Dec, 7 pm); Garmin fills only fields WHOOP didn't score, from this day on
    hrvK: 1.1230,                  // WHOOP HRV = Garmin lastNightAvg × k (3.2 ms vs SD 12.7; 1.120 first fortnight, 1.126 second, so stable)
    rhrShr: -1.06, rhrDay: 2.71,   // WHOOP RHR = Garmin sleep average HR − 1.06 (0.7 bpm, r 0.95); daily resting HR + 2.71 if no sleep HR (1.7)
    rr: 2.01,                      // + rpm (0.26 vs SD 0.6)
    slp: -12.1, bed: 3.6,          // asleep and in-bed minutes (15.5 and 10.3 vs SD 40 and 41); stages are Garmin's own, they don't convert
    snb: 471, debtK: 0.55, debtMin: 10, // sleep need: baseline + debt + strain; debt = 0.55 × last night's shortfall, under 10 min = 0 (94% of 754 WHOOP nights within 15 min)
    sns: [0.29411, -2.50370, 8.14518], // need from strain = a·s² + b·s + c of the day before (0.4 min on 29 WHOOP nights)
    sp: [-41.3803, 0.3626, 0.3369, 0.7431], // WHOOP sleep performance since May 2025 = c + hours-vs-needed % + consistency + efficiency (CV 3.3 on 560 nights)
    recW: [1.5479, 1.5976, -0.6312, 0.0637], recA: [73.6154, 52.9477, 10.6254, -0.5171], // Replica settings "Reference + sleep" (CV 3.53 on WHOOP inputs)
    zw: [0.41, 1, 3.77, 15.1, 68.3, 95.4], aD: 11.29, aC: 0.563, // activity strain: WHOOP's own HR-only fit, on Garmin's zone seconds
    lift: { push1: 1.2, pull: 2.08, push2: -0.84, legs: 4.62 }, // + strain for Garmin Strength by Orbit session (sd 0.24 to 0.75; cardio MAE 0.77)
    dD: 9.897, dK: 15.68, dB: 14.955, hrMax: 180, p0: 0.5, beta: 2, // day strain = 21·ln(ΣT activities + k·background HR + B·(share of day + overnight))/lnD
    nDev: 0.317, nAlc: 3.129, // v1.127 overnight load, as multiples of B: per bpm of sleeping RHR above the median of the 14 nights before, and after alcohol (his Orbit answer).
    // Fitted on 713 WHOOP days (2025 to 14 Dec 2026; day strain vs its own activities): CV 1.37 → 1.26, alcohol mornings −1.07 → +0.02. On the Garmin
    // overlap (B, k, lnD refitted with these fixed): LOO 0.91 → 0.70, rest days 1.89 → 0.56, alcohol bias −0.67 → −0.13. WHOOP's day starts at sleep onset,
    // so this load is there on waking; only end-of-day totals were fitted, so how it splits between night and day is not measured.
  };
  const clockM = s => { if (typeof s !== 'string' || !/^\d\d:\d\d$/.test(s)) return null; const t = +s.slice(0, 2) * 60 + +s.slice(3); return t >= 900 ? t - 1440 : t; };
  const addD = (s, n) => { const t = new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5); return t.toISOString().slice(0, 10); };
  const median = a => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const avg = a => a.reduce((s, x) => s + x, 0) / a.length;
  const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(j => [j, x[j]])) : x);
  const sdev = a => { const m = avg(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const NAMES = [[/strength/i, 'Weightlifting'], [/stair/i, 'Stairmaster'], [/^walking$|_walking|walk/i, 'Walking'], [/treadmill/i, 'Treadmill'], [/running/i, 'Running'], [/cycling|bike/i, 'Cycling']];
  const actName = a => { for (const [re, n] of NAMES) if (re.test(a.k || '') || re.test(a.n || '')) return n; return a.n || 'Activity'; };
  const actT = a => { const z = (a.zs || [0, 0, 0, 0, 0]).map(x => x / 60), zt = z.reduce((s, x) => s + x, 0); return P.zw[0] * Math.max(0, (a.min || 0) - zt) + z.reduce((s, x, i) => s + P.zw[i + 1] * x, 0); };
  function actStrain(a, sess) { // one Garmin activity on WHOOP's scale
    let s = 21 * Math.log(actT(a) + P.aC) / P.aD;
    if (/strength/i.test(a.k || a.n || '') && sess && P.lift[sess] != null) s += P.lift[sess];
    return Math.min(21, Math.max(0, s));
  }
  function bgT(g, rhr) { // HR load outside recorded activities: 2-min samples above p0 of heart-rate reserve, exp(beta·%HRR) minutes
    const h = {}; for (const b in g.hh || {}) h[b] = g.hh[b];
    for (const a of g.acts || []) for (const b in a.hh || {}) h[b] = (h[b] || 0) - a.hh[b];
    let T = 0; for (const b in h) { const p = (+b + HB / 2 - rhr) / (P.hrMax - rhr); if (p > P.p0 && h[b] > 0) T += h[b] * 2 * Math.exp(P.beta * p); }
    return T;
  }
  /* f = share of the waking day so far (1 for a finished day). B is the load of a whole ordinary day, so it builds from wake to
     midnight; at f 1 this is the fitted model exactly. v1.126: B used to count in full from midnight, so Strain read 6.9 on waking. */
  function dayStrain(g, rhr, sess, f = 1, night = 0) { // night: overnight load multiple (v1.127), counted in full from wake
    if (!g.hh && !(g.acts || []).length) return null;
    let T = 0; for (const a of g.acts || []) T += Math.exp(actStrain(a, sess) * P.aD / 21) - P.aC;
    return Math.min(21, Math.max(0, 21 * Math.log(Math.max(1, T + P.dK * bgT(g, rhr) + P.dB * (f + night))) / P.dD));
  }
  function nightLoad(work, d) { // sleeping RHR above the median of the 14 nights before (≥ 7 of them), and alcohol
    const x = work[d] || {}, prev = [];
    for (let i = 1; i <= 14; i++) { const r = work[addD(d, -i)]?.rhr; if (r != null) prev.push(r); }
    const dev = x.rhr != null && prev.length >= 7 ? Math.max(0, x.rhr - median(prev)) : 0;
    return P.nDev * dev + P.nAlc * (x.alc ? 1 : 0);
  }
  function dayShare(g, nowMin) { // wake (g.off) → 0, midnight → 1; before wake, or no sleep yet, the share of the day since midnight
    if (nowMin == null) return 1;
    nowMin = Math.floor(nowMin / 30) * 30; // half-hour steps, so devices a minute apart don't keep re-syncing today's Strain
    const o = typeof g.off === 'string' && /^\d\d:\d\d$/.test(g.off) ? +g.off.slice(0, 2) * 60 + +g.off.slice(3) : null;
    if (o == null || o >= 1440) return Math.min(1, Math.max(0, nowMin / 1440));
    return Math.min(1, Math.max(0, (nowMin - o) / (1440 - o)));
  }
  function cons(days, d) { // sleep consistency (engine.js sleepCons): last night vs each of the 3 before, noon-to-noon minutes in the same state
    const N = []; // v1.145: nights the watch missed are left out (at least one is needed), so one gap doesn't blank the next three days
    for (let i = 3; i >= 0; i--) { const x = days[addD(d, -i)] || {}, a = clockM(x.on), b = clockM(x.off); if (a == null || b == null || b <= a) { if (i) continue; return null; } N.push({ a, b, q: 1 - Math.min(1, (x.aw || 0) / (b - a)) }); }
    const p = (n, m) => m >= n.a && m < n.b ? n.q : 0, L = N.pop(), n = N.length; let s = 0; if (!n) return null;
    for (let i = 0; i < n; i++) for (let m = -720; m < 720; m++) { const x = p(L, m), y = p(N[i], m); s += x * y + (1 - x) * (1 - y); }
    return Math.round(200 * s / (n * 1440) - 100);
  }
  function recovery(days, d, sp) {
    const v = days[d]?.hrv; if (!v || sp == null) return null;
    const prev = n => { const o = []; for (let i = 1; i <= n; i++) { const x = days[addD(d, -i)]?.hrv; if (x > 0) o.push(Math.log(x)); } return o; };
    const p7 = prev(7), p30 = prev(30), p21 = prev(21); if (p7.length < 4 || p30.length < 14 || p21.length < 10) return null;
    const x = Math.log(v), S = P.recW[0] * (x - median(p7)) + P.recW[1] * (x - avg(p30)) + P.recW[2] * sdev(p21) + P.recW[3] * (sp - 85) / 12;
    return Math.round(Math.min(99, Math.max(1, P.recA[0] + P.recA[1] * S + P.recA[2] * S * S + P.recA[3] * S ** 3)));
  }
  const FILL = ['slp', 'deep', 'rem', 'lt', 'aw', 'bed', 'on', 'off', 'rr', 'spo2', 'rhr', 'hrv', 'snb', 'sd', 'sns', 'sn', 'sp', 'se', 'sc', 'rec', 'str', 'stp', 'kb', 'acts'];
  /* Fills WHOOP's day fields from `g` on days from P.from that WHOOP didn't score. Works on a copy and returns
     {date: {fields…, src: 'g', gk: [filled keys]}} for days whose filled values differ from what `days` holds; earlier
     fills (gk) are stripped first, so a fill is always recomputed from the current data. sessOf(date) → Orbit session id. */
  function gfill(days, sessOf = () => null, to = null, from = P.from, nowMin = null) { // nowMin: local minutes since midnight now, for `to` (today) only
    const ds = Object.keys(days).filter(d => d >= from && days[d]?.g && (!to || d <= to)).sort(); if (!ds.length) return {};
    const work = {}; // stripped copies, chained in date order so baselines, debt and consistency see earlier fills
    const strip = x => { if (!x?.gk) return { ...x }; const y = { ...x }; for (const k of x.gk) delete y[k]; delete y.gk; delete y.src; return y; };
    for (const d in days) if (d >= addD(from, -45)) work[d] = strip(days[d]);
    const out = {};
    let snb = P.snb; for (const d of Object.keys(days).sort()) if (d < from && days[d]?.snb) snb = days[d].snb;
    for (const d of ds) {
      const x = work[d], g = x.g, f = {}, has = k => x[k] != null, set = (k, v) => { if (!has(k) && v != null && !(typeof v === 'number' && !Number.isFinite(v))) f[k] = v; };
      const sess = sessOf(d), rhr = g.shr ? g.shr + P.rhrShr : g.rhr ? g.rhr + P.rhrDay : null;
      if (g.slp) {
        const slp = g.slp + P.slp, bed = g.bed ? Math.max(slp, g.bed + P.bed) : null;
        set('slp', Math.round(slp)); set('deep', g.deep); set('rem', g.rem); set('lt', g.lt); set('bed', bed && Math.round(bed)); set('aw', bed && Math.round(bed - slp));
        set('on', g.on); set('off', g.off); set('rr', g.rr != null ? Math.round((g.rr + P.rr) * 10) / 10 : null); set('spo2', g.spo2);
      }
      set('rhr', rhr != null ? Math.round(rhr) : null); set('hrv', g.hrv ? Math.round(g.hrv * P.hrvK * 10) / 10 : null);
      Object.assign(x, f);
      const y = work[addD(d, -1)] || {};
      if (x.slp != null && !has('sn')) { // need: baseline + debt from last night's shortfall + strain of the day before
        /* v1.145: a night without the watch leaves no shortfall and maybe no strain to read. It used to blank this need, and
           through it every later day's need, sleep score and Recovery. Now it counts as no debt, and a missing strain as the
           average of the week before. */
        const debt = y.sn != null && y.slp != null ? P.debtK * Math.max(0, y.sn - y.slp) : 0, sd = debt < P.debtMin ? 0 : Math.round(debt);
        let ys = y.str; if (ys == null) { const wk = [1, 2, 3, 4, 5, 6, 7].map(i => work[addD(d, -i)]?.str).filter(v => v != null); ys = wk.length ? avg(wk) : 0; }
        const sns = Math.round(Math.max(0, P.sns[0] * ys ** 2 + P.sns[1] * ys + P.sns[2]));
        f.snb = snb; f.sd = sd; f.sns = sns; f.sn = snb + sd + sns;
      }
      Object.assign(x, f);
      if (x.slp != null && x.bed) set('se', Math.round(1000 * x.slp / x.bed) / 10);
      Object.assign(x, f);
      if (x.slp != null && !has('sc')) set('sc', cons(work, d));
      Object.assign(x, f);
      if (x.slp != null && x.sn && x.sc != null && x.se != null && !has('sp')) set('sp', Math.round(Math.min(100, Math.max(0, P.sp[0] + P.sp[1] * Math.min(100, 100 * x.slp / x.sn) + P.sp[2] * x.sc + P.sp[3] * x.se))));
      Object.assign(x, f);
      if (!has('rec')) set('rec', recovery(work, d, x.sp));
      if (!has('acts') && (g.acts || []).length) set('acts', g.acts.map(a => {
        const o = { id: 'g' + a.id, n: actName(a), t: a.t, min: a.min, str: Math.round(actStrain(a, sess) * 10) / 10, kcal: a.kcal, ahr: a.ahr, mhr: a.mhr, src: 'g' };
        if (a.zs && a.min) o.z = a.zs.map(s => Math.round(s / 60 / a.min * 1000) / 10);
        for (const k in o) if (o[k] == null) delete o[k]; return o;
      }));
      if (!has('str') && rhr != null) { const s = dayStrain(g, rhr, sess, d === to ? dayShare(g, nowMin) : 1, nightLoad(work, d)); set('str', s == null ? null : Math.round(s * 10) / 10); }
      set('stp', g.stp); set('kb', g.kb);
      Object.assign(x, f);
      const gk = Object.keys(f).filter(k => FILL.includes(k)).sort(), next = gk.length ? { ...f, src: 'g', gk } : null;
      const cur = days[d]?.gk ? Object.fromEntries([...days[d].gk.map(k => [k, days[d][k]]), ['src', days[d].src], ['gk', days[d].gk]]) : null;
      if (canon(next) !== canon(cur)) out[d] = next;
    }
    return out;
  }
  /* WHOOP vs Garmin on paired days (both present): per metric n, mean difference after conversion, mean absolute
     difference, and the same before conversion, for the Body card. */
  function compare(days) {
    const M = [['hrv', 'HRV', g => g.hrv && g.hrv * P.hrvK, g => g.hrv], ['rhr', 'Resting HR', g => g.shr ? g.shr + P.rhrShr : g.rhr && g.rhr + P.rhrDay, g => g.rhr],
      ['rr', 'Resp. rate', g => g.rr && g.rr + P.rr, g => g.rr], ['slp', 'Asleep', g => g.slp && g.slp + P.slp, g => g.slp], ['spo2', 'SpO₂', g => g.spo2, g => g.spo2]];
    return M.map(([k, label, conv, raw]) => {
      const pr = Object.keys(days).sort().filter(d => days[d]?.g && days[d][k] != null && !(days[d].gk || []).includes(k) && conv(days[d].g) != null).map(d => [days[d][k], conv(days[d].g), raw(days[d].g)]);
      if (!pr.length) return { k, label, n: 0 };
      return { k, label, n: pr.length, bias: avg(pr.map(p => p[1] - p[0])), mae: avg(pr.map(p => Math.abs(p[1] - p[0]))), raw: avg(pr.map(p => Math.abs(p[2] - p[0]))), last: pr.slice(-14) };
    });
  }
  /* The same fill run on days WHOOP did score (its scores hidden from `from` on), against WHOOP's own: how close the
     Garmin rebuild is. Returns {field: {n, mae, bias}} and the paired days. */
  function replay(days, sessOf, to) {
    const ds = Object.keys(days).filter(d => days[d]?.g && days[d].rec != null && !(days[d].gk || []).length && (!to || d <= to)).sort(); if (ds.length < 7) return null;
    const from = addD(ds[0], 3), hid = {}, D = {};
    for (const d in days) { if (d >= from && ds.includes(d)) { D[d] = { g: days[d].g }; hid[d] = days[d]; } else D[d] = days[d]; }
    const f = gfill(D, sessOf, to, from), res = {};
    for (const k of ['rec', 'str', 'sp', 'hrv', 'rhr', 'slp', 'sn']) {
      const e = Object.keys(hid).filter(d => hid[d][k] != null && f[d]?.[k] != null).map(d => f[d][k] - hid[d][k]);
      res[k] = e.length ? { n: e.length, mae: avg(e.map(Math.abs)), bias: avg(e) } : { n: 0 };
    }
    return { res, from, to: Object.keys(hid).sort().pop(), fill: f, hid };
  }
  return { gmap, gfill, compare, replay, dayShare, nightLoad, hist, HB, HLO, P, actStrain, dayStrain };
})();
