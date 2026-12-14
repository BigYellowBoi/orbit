// v1.124: PLAYWRIGHT=/path/to/playwright node test/v1124.js (after tools/build.sh)
// WHOOP → Garmin: days WHOOP didn't score are filled from Garmin (`g`) and synced; WHOOP's own values are never touched;
// the Body card compares the two on overlap nights. Synthetic data only.
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
(async () => {
  const b = await chromium.launch(), p = await b.newPage({ ...devices['iPhone 13 Pro Max'] }), errs = [];
  p.on('pageerror', e => errs.push(e.message)); await p.route(/^https?:/, r => r.abort());
  await p.goto('file://' + path.resolve(__dirname, '../index.html')); await p.waitForFunction(() => typeof render === 'function');
  const r = await p.evaluate(() => {
    const t = today(), from = addDays(t, -2); GARMIN_M.P.from = from;
    const hh = { 60: 300, 65: 120, 70: 60, 80: 40, 100: 20, 120: 10, 140: 12, 150: 8 };
    const g = i => ({ slp: 450 + (i % 5) * 6, deep: 90, rem: 100, lt: 260, aw: 5, on: '22:15', off: '06:05', bed: 470, rr: 12, spo2: 98, shr: 42 + (i % 3), rhr: 40, hrv: 100 + (i % 7) * 2, stp: 9000, kb: 3000, hh,
      acts: [{ id: '9' + i, n: 'Strength', k: 'strength_training', t: '15:00', min: 60, ahr: 110, mhr: 165, zs: [1300, 900, 300, 60, 0], hh: { 100: 10, 120: 10, 140: 6 } }] });
    for (let i = -40; i <= 0; i++) {
      const d = addDays(t, i);
      STATE.d[d] = i < -2 ? { hrv: 112 + (i % 7) * 2, rhr: 42, rr: 14, slp: 440, sn: 600, sd: 80, snb: 471, str: 15, on: '22:00', off: '06:00', aw: 30, bed: 470, sp: 80, sc: 75, se: 93, rec: 70 + (i % 9), spo2: 97, ...(i >= -25 ? { g: g(i) } : {}) } : { g: g(i), alc: false, alcSrc: 'me' };
      STATE.w[d] = { date: d, s: ['push1', 'pull', 'push2', 'legs'][(i + 40) % 4], ex: [], fin: 1 };
    }
    bump(); const n = sweepGarmin(); const x = STATE.d[t], before = STATE.d[addDays(t, -3)];
    const n2 = sweepGarmin(); // nothing new: no change, nothing marked
    STATE.d[t].g = { ...STATE.d[t].g, hrv: 60 }; const n3 = sweepGarmin();
    return { n, n2, n3, src: x.src, gk: x.gk, rec: x.rec, rec2: STATE.d[t].rec, str: x.str, sp: x.sp, hrv: STATE.d[t].hrv, hrvExp: Math.round(60 * GARMIN_M.P.hrvK * 10) / 10, alc: STATE.d[t].alc, acts: x.acts.map(a => a.n + ':' + a.src).join(), whoop: before.rec, whoopSrc: before.src, from };
  });
  ok(r.n === 3, '3 days filled from the switch day to today: ' + r.n);
  ok(r.src === 'g' && r.gk.includes('rec') && r.gk.includes('str') && !r.gk.includes('alc'), 'filled keys tagged; his own alcohol answer kept');
  ok(r.rec >= 1 && r.rec <= 99 && r.str > 0 && r.str <= 21 && r.sp > 0, `recovery ${r.rec}, strain ${r.str}, sleep ${r.sp}`);
  ok(r.acts === 'Weightlifting:g', 'Garmin Strength shows as Weightlifting');
  ok(r.n2 === 0, 'running again with no new data changes nothing');
  ok(r.n3 >= 1 && r.hrv === r.hrvExp && r.rec2 < r.rec, 'new Garmin HRV recomputes recovery (' + r.rec + ' → ' + r.rec2 + ')');
  ok(r.whoop != null && r.whoopSrc === undefined, 'WHOOP days before the switch untouched');
  ok(await p.evaluate(() => typeof GH === 'undefined' || !!GH.meta), 'sync loaded');
  await p.evaluate(() => { go('today'); render(true); }); await p.waitForTimeout(300);
  ok(await p.evaluate(() => /\d/.test($('#view .wring[data-live="ring-recovery"]')?.textContent || '')), 'Today recovery ring shows the Garmin rebuild');
  await p.evaluate(() => { go('body'); render(true); }); await p.waitForTimeout(300);
  const card = await p.evaluate(() => { const c = [...document.querySelectorAll('#view .card')].find(e => /WHOOP vs Garmin/.test(e.textContent)); return c ? c.textContent : ''; });
  ok(/Recovery/.test(card) && /Strain/.test(card) && /Converted/.test(card), 'Body has the WHOOP vs Garmin card');
  ok(/Garmin since/.test(card), 'card says Garmin is in use');
  // merge: the repo's g wins over a stale local copy, local edits still win per field
  const m = await p.evaluate(() => {
    if (typeof GH === 'undefined') return 'nogh';
    const t = today(), ym = t.slice(0, 7), pth = GH.path('dy', ym);
    STATE.d[t] = { ...STATE.d[t], g: { ...STATE.d[t].g, stp: 1 }, alc: true };
    GH.meta.dirty[pth] = [t]; GH.meta.first = false;
    const items = {}; for (const d in STATE.d) if (d.slice(0, 7) === ym) items[d] = { ...STATE.d[d] }; items[t] = { ...items[t], g: { ...items[t].g, stp: 777 }, alc: false };
    GH.merge(pth, { items }); return [STATE.d[t].g.stp, STATE.d[t].alc].join();
  });
  ok(m === 'nogh' || m === '777,true', 'merge: repo g wins, local field edits win: ' + m);
  // v1.125: after WHOOP, the labels follow the device
  const v = await p.evaluate(() => {
    const t = today(); go('health'); ui.np = { d: t }; render(true);
    const skt = /Skin temp/.test($('#view').textContent);
    const fresh = freshHTML();
    let sync = '';
    if (typeof Helper !== 'undefined') { const now = Date.now(); Helper.url = () => 'https://h.example'; Helper.refresh = () => {}; Helper.st = { whoop: { connected: true, ended: '2026-12-14', dataAt: now - 864e5 }, garmin: { checkedAt: now - 5 * 60e3, dataAt: now - 6e5 }, health: { at: now } }; sync = Helper.card(); }
    return { skt, fresh, sync, src: wSrc(t) };
  });
  ok(!v.skt, 'Health monitor drops skin temperature on Garmin days');
  ok(/>Garmin</.test(v.fresh) && !/>WHOOP</.test(v.fresh), 'Body freshness pill is Garmin after the switch');
  ok(/Garmin · /.test(v.src), 'source line names Garmin');
  ok(!v.sync || (/Garmin<\/span><span class="pill good">Running/.test(v.sync) && /Ended/.test(v.sync) && /Membership ended/.test(v.sync)), 'sync card: Garmin running, WHOOP ended');
  ok(!errs.length, 'no page errors: ' + errs.join(' | '));
  console.log(`${passes} passed, ${fails} failed`); await b.close(); process.exit(fails ? 1 : 0);
})();
