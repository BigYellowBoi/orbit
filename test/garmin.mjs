// Garmin mapping and fill (src/garmin.js). Synthetic checks always; with a path, a replay on real data:
//   node test/garmin.mjs [<orbit-data/orbit>]
// The replay hides WHOOP's scores from FROM (default 2026-11-16) on, fills them from Garmin and reports the error per field
// against WHOOP's, day by day in a chain (debt, consistency and baselines see earlier fills, as after the switch).
import fs from 'fs'; import path from 'path';
const here = path.dirname(new URL(import.meta.url).pathname);
const G = new Function(fs.readFileSync(path.join(here, '../src/garmin.js'), 'utf8') + ';return GARMIN_M;')();
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };

/* ---------- gmap ---------- */
const L = (d, h, m) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8), h, m); // a local wall clock as ms
const raw = d => ({
  sleep: { sleepTimeSeconds: 27000, deepSleepSeconds: 5400, remSleepSeconds: 6000, lightSleepSeconds: 15600, awakeSleepSeconds: 600,
    sleepStartTimestampLocal: L(d, -2, 0) + 0, sleepEndTimestampLocal: L(d, 6, 0), sleepStartTimestampGMT: L(d, -12, 0), sleepEndTimestampGMT: L(d, -4, 0) - 0,
    averageRespirationValue: 12, averageSpO2Value: 98, avgHeartRate: 42, sleepScores: { overall: { value: 85 } } },
  hrv: { hrvSummary: { lastNightAvg: 100, weeklyAvg: 98, status: 'BALANCED' } },
  heart_rate: { restingHeartRate: 40, maxHeartRate: 160, heartRateValues: [[L(d, -4, 0), 50], [L(d, 0, 0), 150], [L(d, 0, 2), 151], [L(d, 2, 0), null]] },
  summary: { data: [{ movement: { steps: { value: 9000 } }, calories: { burnedTotal: 3000 }, intensityMinutes: { moderate: 20, vigorous: 5 } }] },
  body_battery: [{ bodyBatteryValuesArray: [[1, 90], [2, 30]] }],
  activities: [{ activityId: 5, activityName: 'Strength', activityType: { typeKey: 'strength_training' }, startTimeGMT: new Date(L(d, 0, 0)).toISOString().slice(0, 19).replace('T', ' '),
    startTimeLocal: d + ' 10:00:00', duration: 3600, calories: 400, averageHR: 110, maxHR: 170, hrTimeInZone_1: 1200, hrTimeInZone_2: 600, hrTimeInZone_3: 300, hrTimeInZone_4: 60, hrTimeInZone_5: 0, vO2MaxValue: 45 }],
  weight: { _error: '500 GET …' },
});
const g = G.gmap(raw('2026-12-20'));
ok(g.slp === 450 && g.deep === 90 && g.rem === 100 && g.lt === 260 && g.aw === 10, 'sleep minutes');
ok(g.on === '22:00' && g.off === '06:00' && g.bed === 480, 'sleep times (local wall clock) and time in bed');
ok(g.hrv === 100 && g.shr === 42 && g.rhr === 40 && g.rr === 12 && g.spo2 === 98 && g.ss === 85, 'HRV, sleep HR, RHR, respiration, SpO2, sleep score');
ok(g.stp === 9000 && g.kb === 3000 && g.im[0] === 20 && g.bb[0] === 90 && g.bb[1] === 30, 'steps, calories, intensity minutes, Body Battery');
ok(g.hh && g.hh['150'] === 2 && !g.hh['50'] && g.hn === 3, 'HR histogram: 5 bpm bins from 60, null samples skipped');
ok(g.acts.length === 1 && g.acts[0].k === 'strength_training' && g.acts[0].t === '10:00' && g.acts[0].min === 60 && g.acts[0].zs.join() === '1200,600,300,60,0', 'activity mapped');
ok(g.acts[0].hh && g.acts[0].hh['150'] === 2 && g.vo2 === 45, 'activity HR samples in its window, VO2 max');
ok(G.gmap({ weight: { _error: 'x' } }) === null && G.gmap(null) === null, 'nothing usable → null');

/* ---------- gfill ---------- */
const x0g = () => G.gmap(raw('2026-12-20'));
const from = G.P.from, days = {};
for (let i = -40; i < 3; i++) { // WHOOP up to the day before `from`, then Garmin only
  const d = new Date(Date.parse(from + 'T00:00:00Z') + i * 864e5).toISOString().slice(0, 10);
  days[d] = i < 0 ? { hrv: 110 + (i % 3), rhr: 42, slp: 440, sn: 600, sd: 80, snb: 471, str: 15, on: '22:00', off: '06:00', aw: 30, sp: 80, rec: 70 } : { g: G.gmap(raw(d)) };
}
const f = G.gfill(days, () => 'legs');
const d0 = from, x = f[d0];
ok(x && x.src === 'g' && x.gk.includes('rec') && x.gk.includes('str'), 'first Garmin day filled and tagged');
const P = G.P; ok(x.hrv === Math.round(100 * P.hrvK * 10) / 10 && x.rhr === Math.round(42 + P.rhrShr) && x.slp === Math.round(450 + P.slp) && x.rr === Math.round((12 + P.rr) * 10) / 10, `conversions: HRV × ${P.hrvK}, RHR from sleep HR ${P.rhrShr}, asleep ${P.slp}, resp +${P.rr}`);
ok(x.sd === Math.round(0.55 * (600 - 440)) && x.sns === Math.round(0.29411 * 225 - 2.5037 * 15 + 8.14518) && x.sn === 471 + x.sd + x.sns, 'need = baseline + debt (0.55 of the shortfall) + strain');
ok(x.sp >= 0 && x.sp <= 100 && x.rec >= 1 && x.rec <= 99, 'sleep performance and recovery in range');
ok(x.acts[0].n === 'Weightlifting' && x.acts[0].src === 'g' && x.acts[0].z.length === 5 && x.str > x.acts[0].str - 0.01, 'activity named for Orbit, zones as %, day ≥ activity');
const legs = x.acts[0].str, push2 = G.gfill(days, () => 'push2')[d0].acts[0].str;
ok(Math.abs(legs - push2 - (P.lift.legs - P.lift.push2)) < 0.11, 'lifting add follows the session');
const day1 = new Date(Date.parse(from + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
ok(f[day1].sd === Math.round(0.55 * Math.max(0, x.sn - x.slp)) || (f[day1].sd === 0 && 0.55 * (x.sn - x.slp) < 10), 'debt chains from the filled day before');
const applied = {}; for (const d in days) applied[d] = { ...days[d], ...(f[d] || {}) };
ok(!Object.keys(G.gfill(applied, () => 'legs')).length, 'idempotent: applying the fill and running again changes nothing');
const w = { ...applied, [d0]: { ...applied[d0], rec: 55 } }; delete w[d0].gk; w[d0].gk = applied[d0].gk.filter(k => k !== 'rec');
ok(G.gfill(w, () => 'legs')[d0] === undefined || G.gfill(w, () => 'legs')[d0].rec === undefined, 'a WHOOP value (not in gk) is never replaced');
const changed = { ...applied, [d0]: { ...applied[d0], g: { ...applied[d0].g, hrv: 80 } } };
const r2 = G.gfill(changed, () => 'legs');
ok(r2[d0] && r2[d0].hrv === Math.round(80 * P.hrvK * 10) / 10 && r2[d0].rec < x.rec, 'new Garmin data recomputes the fill');
{ // v1.126: today's baseline load builds from wake (g.off 06:00 here), not in full from midnight
  const gq = { ...x0g(), acts: [], hh: { 60: 100 } }, sh = n => G.dayShare(gq, n);
  ok(sh(5 * 60) === 0 && sh(6 * 60 + 20) === 0 && sh(15 * 60) === 0.5 && sh(1439) === (1410 - 360) / 1080 && sh(null) === 1, 'day share: 0 before and at wake, 0.5 mid way, half-hour steps, 1 for a finished day');
  ok(G.dayStrain(gq, 41, null, 0) === 0, 'no load at wake reads 0 strain (was 6.9)');
  ok(Math.abs(G.dayStrain(gq, 41, null, 1) - 21 * Math.log(G.P.dB) / G.P.dD) < 1e-9, 'a finished day is the fitted model exactly');
  const td = Object.keys(days).sort().pop(), rd = { ...days, [td]: { g: { ...days[td].g, acts: [], hh: { 60: 100, 90: 6 } } } }, early = G.gfill(rd, () => 'legs', td, undefined, 6 * 60 + 5)[td], late = G.gfill(rd, () => 'legs', td, undefined, 23 * 60 + 59)[td], none = G.gfill(rd, () => 'legs', td)[td];
  ok(early.str < late.str && late.str <= none.str + 1e-9, `today's strain grows through the day (${early.str} at 6:05, ${late.str} at 23:59)`);
}
{ // v1.127: overnight load (sleeping RHR above usual, alcohol) is there on waking
  const td = Object.keys(days).sort().pop(), rd = { ...days, [td]: { g: { ...days[td].g, acts: [], hh: { 60: 100 } } } }, wake = 6 * 60;
  const at = dd => G.gfill(dd, () => null, td, undefined, wake)[td].str;
  const calm = at(rd), drank = at({ ...rd, [td]: { ...rd[td], alc: true } }), hot = at({ ...rd, [td]: { ...rd[td], g: { ...rd[td].g, shr: rd[td].g.shr + 8 } } });
  ok(calm === 0, 'a usual night: 0 on waking');
  ok(drank > 5 && hot > 3 && drank > hot, `after alcohol ${drank}, sleeping HR +8 bpm ${hot} on waking`);
  const W = { [td]: { rhr: 50, alc: false } }; for (let i = 1; i <= 14; i++) W[new Date(Date.parse(td) - i * 864e5).toISOString().slice(0, 10)] = { rhr: 42 };
  ok(Math.abs(G.nightLoad(W, td) - G.P.nDev * 8) < 1e-9 && G.nightLoad({ [td]: { rhr: 50 } }, td) === 0, 'night load: bpm above the 14-night median, none without 7 nights');
}
const before = Object.keys(days).filter(d => d < from);
ok(before.every(d => !f[d]), 'days before the switch are never filled');

{ // v1.145: one night without the watch must not blank the need, sleep score and Recovery of every day after it
  const dd = i => new Date(Date.parse(from + 'T00:00:00Z') + i * 864e5).toISOString().slice(0, 10), D = {};
  for (let i = -40; i < 8; i++) D[dd(i)] = i < 0 ? { ...days[dd(-1)], hrv: 110 + (i % 3) } : { g: G.gmap(raw(dd(i))) };
  const n = D[dd(3)].g; for (const k of ['slp', 'deep', 'rem', 'lt', 'aw', 'on', 'off', 'bed', 'hrv', 'shr']) delete n[k];
  let q = G.gfill(D); ok(q[dd(3)].rec == null && q[dd(3)].str != null, 'no sleep that night: no Recovery, Strain still there');
  ok([4, 5, 6, 7].every(i => q[dd(i)].sn > 0 && q[dd(i)].sp > 0 && q[dd(i)].rec > 0), 'the days after it are scored again');
  ok(q[dd(4)].sd === 0, 'the missed night leaves no debt');
  delete D[dd(3)]; q = G.gfill(D); ok(q[dd(4)].rec > 0 && q[dd(4)].sns > 0, 'the same with no Garmin file at all that day; strain need from the week before');
}

/* ---------- real-data replay ---------- */
const root = process.argv[2];
if (root) {
  const FROM = process.env.FROM || '2026-11-16', TO = process.env.TO || '2026-12-09', D = {};
  for (const fn of fs.readdirSync(path.join(root, 'dy')).sort()) Object.assign(D, JSON.parse(fs.readFileSync(path.join(root, 'dy', fn), 'utf8')).items);
  const W = {}; for (const fn of fs.readdirSync(path.join(root, 'wk')).sort()) Object.assign(W, JSON.parse(fs.readFileSync(path.join(root, 'wk', fn), 'utf8')).items);
  const KEYS = ['hrv', 'rhr', 'rr', 'slp', 'bed', 'sd', 'sn', 'sc', 'se', 'sp', 'rec', 'str'], hid = {};
  for (const d in D) if (d >= FROM && d <= TO && D[d].g) { hid[d] = {}; for (const k of [...KEYS, 'deep', 'rem', 'lt', 'aw', 'on', 'off', 'spo2', 'snb', 'sns', 'acts', 'stp', 'kb']) { hid[d][k] = D[d][k]; delete D[d][k]; } }
  G.P.from = FROM;
  const fill = G.gfill(D, d => W[d]?.s, TO);
  console.log(`\nreplay ${FROM} to ${TO}: field, n, MAE, bias (Garmin-filled minus WHOOP)`);
  for (const k of KEYS) {
    const e = Object.keys(hid).filter(d => hid[d][k] != null && fill[d]?.[k] != null).map(d => fill[d][k] - hid[d][k]);
    if (e.length) console.log(`  ${k.padEnd(5)} ${String(e.length).padStart(3)}  ${(e.reduce((s, v) => s + Math.abs(v), 0) / e.length).toFixed(2).padStart(6)}  ${(e.reduce((s, v) => s + v, 0) / e.length).toFixed(2).padStart(6)}`);
  }
  if (process.env.DAYS) for (const d of Object.keys(hid).sort()) console.log(d, KEYS.map(k => `${k} ${hid[d][k] ?? '–'}/${fill[d]?.[k] ?? '–'}`).join('  '));
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
