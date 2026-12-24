// v1.131 push notifications in worker/orbit-sync.js: VAPID + RFC 8291 payloads decrypt with the phone's keys, subscribe needs SYNC_KEY,
// the first run announces nothing, then Recovery once a day and each new Garmin activity once. Synthetic data. Run: node test/v1131-push.mjs
import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto';
// v1.135: a fixed clock, 8 pm Brisbane today, since only activities that ended in the last 3 h are announced
{ const RD = Date, d0 = new RD(RD.now() + 600 * 60000).toISOString().slice(0, 10), FIX = RD.parse(d0 + 'T20:00:00+10:00');
  globalThis.Date = class extends RD { constructor(...a) { super(...(a.length ? a : [FIX])); } static now() { return FIX; } }; }
const here = path.dirname(new URL(import.meta.url).pathname);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-push-'));
fs.copyFileSync(path.join(here, '../worker/orbit-sync.js'), path.join(tmp, 'w.mjs'));
const W = (await import(path.join(tmp, 'w.mjs'))).default;
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const kv = new Map(); const KV = { async get(k) { return kv.has(k) ? kv.get(k) : null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); } };
const env = { ORBIT_KV: KV, GH_REPO: 'me/orbit-data', GH_TOKEN: 'ghtok', SYNC_KEY: 'k3y', TZ_OFFSET: '+10:00', GARMIN_PERSONAL_API_KEY: 'gkey', WHOOP_END: '2026-12-14' };
const today = new Date(Date.now() + 600 * 60000).toISOString().slice(0, 10);
const addD = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const jwt = exp => 'h.' + Buffer.from(JSON.stringify({ exp })).toString('base64url') + '.s';
// history: 40 WHOOP-like days before today, so Recovery has its baselines
const repo = {}; let shaN = 0; const put = (p, o) => repo[p] = { sha: 's' + (++shaN), c: JSON.stringify(o) };
const dy = {}; for (let i = 40; i >= 1; i--) { const d = addD(today, -i); dy[d] = { hrv: 110 + (i % 5) * 4, rhr: 42, slp: 440, sn: 560, sp: 82, sc: 75, se: 93, str: 11, on: '22:30', off: '06:00', aw: 30, bed: 470 }; }
for (const ym of new Set(Object.keys(dy).map(d => d.slice(0, 7)))) put(`orbit/dy/${ym}.json`, { items: Object.fromEntries(Object.entries(dy).filter(([d]) => d.startsWith(ym))) });
put(`orbit/wk/${today.slice(0, 7)}.json`, { items: { [today]: { date: today, s: 'push1', sName: 'Push 1' } } });
let sleepOn = false, acts = [{ activityId: 7, activityName: 'Strength', activityType: { typeKey: 'strength_training' }, startTimeLocal: today + ' 07:00:00', startTimeGMT: today + ' 21:00:00', duration: 3000, calories: 300, averageHR: 110, hrTimeInZone_1: 600, hrTimeInZone_2: 900 }];
const sent = []; let gone = false;
const J = (o, s = 200) => new Response(o === undefined ? '' : JSON.stringify(o), { status: s });
globalThis.fetch = async (u, opt = {}) => {
  const url = new URL(u), m = opt.method || 'GET';
  if (url.host === 'personal.connectapi.garmin.com') {
    const p = url.pathname, d = url.searchParams.get('date') || url.searchParams.get('startDate');
    if (p.endsWith('/token')) return new Response(jwt(Date.now() / 1000 + 86400));
    if (p === '/usersummary-service/v2/dailysummaries') return J({ data: [{ calendarDate: d, heartRate: { restingValue: 44 } }] });
    if (p === '/sleep-service/sleep/dailySleep') return J(sleepOn && d === today ? { sleepTimeSeconds: 26400, deepSleepSeconds: 5000, remSleepSeconds: 6000, lightSleepSeconds: 15400, awakeSleepSeconds: 1200, sleepStartTimestampLocal: Date.parse(addD(today, -1) + 'T22:30:00Z'), sleepEndTimestampLocal: Date.parse(today + 'T06:00:00Z'), sleepStartTimestampGMT: 1e12, sleepEndTimestampGMT: 1e12 + 27600000, avgHeartRate: 43 } : null);
    if (p.startsWith('/hrv-service/')) return J(sleepOn && p.endsWith(today) ? { hrvSummary: { lastNightAvg: 100 } } : null);
    if (p === '/activitylist-service/activities/search/activities') { const a = url.searchParams.get('startDate'), b = url.searchParams.get('endDate') || a; return J(a <= today && today <= b ? acts : []); }
    return J(null);
  }
  if (url.host === 'api.github.com') {
    const fp = decodeURIComponent(url.pathname.replace('/repos/me/orbit-data/contents/', ''));
    if (m === 'GET') return repo[fp] ? J({ sha: repo[fp].sha, content: Buffer.from(repo[fp].c).toString('base64') }) : J({}, 404);
    if (m === 'PUT') { const b = JSON.parse(opt.body); repo[fp] = { sha: 's' + (++shaN), c: Buffer.from(b.content, 'base64').toString() }; return J({}, 201); }
  }
  if (url.host === 'push.example') { sent.push(opt); return new Response('', { status: gone ? 410 : 201 }); }
  throw new Error('unexpected ' + u);
};
const call = async (p, body) => { const r = await W.fetch(new Request('https://w' + p, body ? { method: 'POST', body: JSON.stringify(body) } : {}), env, { waitUntil() { } }); return { s: r.status, j: await r.json().catch(() => null), h: r.headers }; };
// a phone: ECDH key pair + auth secret
const ua = crypto.createECDH('prime256v1'); ua.generateKeys(); const auth = crypto.randomBytes(16);
const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
function decrypt(body) { // RFC 8291, as a browser does it
  body = Buffer.from(body); const salt = body.subarray(0, 16), asPub = body.subarray(21, 86), ct = body.subarray(86);
  const shared = ua.computeSecret(asPub), hk = (s, k, info, n) => Buffer.from(crypto.hkdfSync('sha256', k, s, info, n));
  const ikm = hk(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32);
  const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const dc = crypto.createDecipheriv('aes-128-gcm', cek, nonce); dc.setAuthTag(ct.subarray(ct.length - 16));
  const p = Buffer.concat([dc.update(ct.subarray(0, ct.length - 16)), dc.final()]); return JSON.parse(p.subarray(0, p.lastIndexOf(2)).toString());
}

console.log('routes');
const k = await call('/push/key'); ok(k.s === 200 && /^[A-Za-z0-9_-]{87}$/.test(k.j.key) && k.h.get('access-control-allow-origin') === '*', 'public key, readable from the app');
ok((await call('/push/key')).j.key === k.j.key, 'the same key every time (kept in KV)');
ok((await W.fetch(new Request('https://w/push/subscribe', { method: 'OPTIONS' }), env, {})).status === 204, 'CORS preflight answered');
ok((await call('/push/subscribe?key=nope', { device: 'd1', sub })).s === 403, 'subscribe needs the sync key');
ok((await call('/push/subscribe?key=k3y', { device: 'd1', sub: { endpoint: 'http://x' } })).s === 400, 'a bad subscription is refused');
ok((await call('/push/subscribe?key=k3y', { device: 'd1', name: 'iPhone', sub })).j.ok, 'subscribed');
const t = await call('/push/test?key=k3y', { device: 'd1' }); ok(t.j.ok && sent.length === 1, 'test push sent');
const h0 = sent[0].headers; ok(h0['content-encoding'] === 'aes128gcm' && h0.ttl, 'aes128gcm, with a TTL');
ok(decrypt(sent[0].body).body === 'Recovery and workouts will arrive like this.', 'payload decrypts with the phone’s keys');
{ const [, tk, kk] = /^vapid t=([^,]+), k=(.+)$/.exec(h0.authorization), [hd, bd, sg] = tk.split('.');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(kk, 'base64url').subarray(1, 33).toString('base64url'), y: Buffer.from(kk, 'base64url').subarray(33).toString('base64url') }, format: 'jwk' });
  ok(crypto.verify('sha256', Buffer.from(hd + '.' + bd), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sg, 'base64url')), 'VAPID JWT signature verifies');
  const cl = JSON.parse(Buffer.from(bd, 'base64url')); ok(cl.aud === 'https://push.example' && /^https:/.test(cl.sub), 'VAPID audience and subject'); }

console.log('runs');
sent.length = 0;
let r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json(); ok(r.ok, 'first run ok ' + (r.error || ''));
ok(sent.length === 0, 'first run after setup announces nothing (activity already there)');
acts = [...acts, { activityId: 8, activityName: 'Stair Stepper', activityType: { typeKey: 'stair_climbing' }, startTimeLocal: today + ' 19:00:00', startTimeGMT: today + ' 09:00:00', duration: 1200, calories: 200, averageHR: 140, hrTimeInZone_2: 300, hrTimeInZone_3: 900 }];
r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
let m = sent.map(o => decrypt(o.body)); ok(m.length === 1 && /^Stairmaster/.test(m[0].title) && /Strain \d/.test(m[0].body) && /20 min/.test(m[0].body), 'new activity announced: ' + JSON.stringify(m[0]));
sent.length = 0; sleepOn = true;
r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
m = sent.map(o => decrypt(o.body)); ok(m.length === 1 && /^Recovery \d+%$/.test(m[0].title) && /HRV 11\d ms/.test(m[0].body), 'Recovery announced once sleep is in: ' + JSON.stringify(m[0]));
sent.length = 0; r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(sent.length === 0, 'nothing twice');
{ const st = await call('/status.json'); ok(st.j.push?.last?.what?.[0]?.startsWith('Recovery'), 'status.json shows the last notification'); }
// lifting: Orbit's session name
acts = [...acts, { activityId: 9, activityName: 'Strength', activityType: { typeKey: 'strength_training' }, startTimeLocal: today + ' 17:00:00', startTimeGMT: today + ' 07:00:00', duration: 2400, calories: 250, averageHR: 105, hrTimeInZone_1: 600 }];
r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
m = sent.map(o => decrypt(o.body)); ok(m.length === 1 && m[0].title === 'Weightlifting · Push 1', 'weightlifting names the session: ' + JSON.stringify(m[0]));
// turned off for activities
sent.length = 0; await call('/push/subscribe?key=k3y', { device: 'd1', name: 'iPhone', sub, kinds: { rec: true, act: false } });
acts = [...acts, { activityId: 10, activityName: 'Walk', activityType: { typeKey: 'walking' }, startTimeLocal: today + ' 18:00:00', startTimeGMT: today + ' 08:00:00', duration: 600 }];
await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } }); ok(sent.length === 0, 'activities off: not sent');
// dead subscription removed
await call('/push/subscribe?key=k3y', { device: 'd1', name: 'iPhone', sub });
// v1.135: walks and activities that ended over 3 h ago are recorded, not announced
sent.length = 0; acts = [...acts, { activityId: 12, activityName: 'Walk', activityType: { typeKey: 'walking' }, startTimeLocal: today + ' 19:30:00', startTimeGMT: today + ' 09:30:00', duration: 1560 },
  { activityId: 13, activityName: 'Stair Stepper', activityType: { typeKey: 'stair_climbing' }, startTimeLocal: today + ' 12:00:00', startTimeGMT: today + ' 02:00:00', duration: 1800 }];
await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } }); ok(sent.length === 0, 'a walk and a 7-hour-old Stairmaster: no notification');
{ const g = JSON.parse(kv.get('garmin')); ok(['12', '13'].every(id => g.pn.a.includes(id)), 'both recorded, so never announced later'); }
// v1.147: only what the workout log takes: no swims, rides or lone runs; a run straight after lifting counts
sent.length = 0; const act = (id, n, k, hm, min) => ({ activityId: id, activityName: n, activityType: { typeKey: k }, startTimeLocal: `${today} ${hm}:00`, startTimeGMT: new Date(Date.parse(`${today}T${hm}:00+10:00`)).toISOString().slice(0, 19).replace('T', ' '), duration: min * 60, averageHR: 123 });
acts = [...acts, act(20, 'Pool Swim', 'lap_swimming', '19:40', 2), act(21, 'Cycling', 'cycling', '19:20', 20), act(22, 'Brisbane Running', 'running', '18:45', 20)];
await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } }); ok(sent.length === 0, 'a swim, a ride and a lone run: no notification');
{ const g = JSON.parse(kv.get('garmin')); ok(['20', '21', '22'].every(id => g.pn.a.includes(id)), 'all three recorded, so never announced later'); }
acts = [...acts, act(23, 'Brisbane Running', 'running', '17:45', 20), act(24, 'Treadmill', 'treadmill_running', '19:10', 20)];
for (let i = 0; i < 2; i++) await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } });
m = sent.map(o => decrypt(o.body)); ok(m.length === 2 && m.some(x => /^Running/.test(x.title)) && m.some(x => /^Treadmill/.test(x.title)), 'a run straight after lifting and a treadmill: announced ' + JSON.stringify(m.map(x => x.title)));
gone = true; acts = [...acts, { activityId: 11, activityName: 'Stair Stepper', activityType: { typeKey: 'stair_climbing' }, startTimeLocal: today + ' 19:30:00', startTimeGMT: today + ' 09:30:00', duration: 600 }];
await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } });
if (JSON.parse(kv.get('garmin')).pn.pend) await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } }); // short of budget: the next run sends it
ok(JSON.parse(kv.get('push')).subs.length === 0, 'a 410 removes the subscription');
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
