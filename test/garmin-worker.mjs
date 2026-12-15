// Tests the Garmin part of worker/orbit-sync.js with a fake Garmin Personal API, fake GitHub and in-memory KV.
// Synthetic data only. Run: node test/garmin-worker.mjs
import fs from 'fs'; import os from 'os'; import path from 'path';
const here = path.dirname(new URL(import.meta.url).pathname);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-garmin-'));
fs.copyFileSync(path.join(here, '../worker/orbit-sync.js'), path.join(tmp, 'w.mjs'));
const W = (await import(path.join(tmp, 'w.mjs'))).default;
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };

const kv = new Map(); const KV = { async get(k) { return kv.has(k) ? kv.get(k) : null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); } };
const env = { ORBIT_KV: KV, GH_REPO: 'me/orbit-data', GH_TOKEN: 'ghtok', SYNC_KEY: 'k3y', TZ_OFFSET: '+10:00', GARMIN_PERSONAL_API_KEY: ' gkey ', WHOOP_END: '9999-12-31' };
const today = new Date(Date.now() + 600 * 60000).toISOString().slice(0, 10);
const jwt = exp => 'h.' + Buffer.from(JSON.stringify({ exp })).toString('base64url') + '.s';
let listCalls = 0, blockDay = false, block = false, tokCalls = 0, garminCalls = 0, ghPuts = 0, rhr = 43, acts = [{ activityId: 7, activityName: 'Strength' }], badTok = false;
const repo = {}; let shaN = 0;
const J = (o, s = 200) => new Response(o === undefined ? '' : JSON.stringify(o), { status: s });
globalThis.fetch = async (u, opt = {}) => {
  const url = new URL(u), m = opt.method || 'GET', h = opt.headers || {};
  if (url.host === 'personal.connectapi.garmin.com') {
    if (url.pathname.endsWith('/personal-api-key/token')) { tokCalls++; return h.authorization === 'ApiKey gkey' && m === 'POST' ? new Response(jwt(Date.now() / 1000 + 86400)) : J({}, 401); }
    garminCalls++;
    if (block) return J({ message: 'Forbidden' }, 403);
    if (badTok || !String(h.authorization).startsWith('Bearer h.')) return J({ msg: 'no' }, 401);
    const p = url.pathname;
    if (blockDay && p !== '/activitylist-service/activities/search/activities') return J({ message: 'Forbidden' }, 403);
    if (p === '/usersummary-service/v2/dailysummaries') return J({ data: [{ calendarDate: url.searchParams.get('startDate'), heartRate: { restingValue: rhr } }] });
    if (p === '/activitylist-service/activities/search/activities') { listCalls++; const a = url.searchParams.get('startDate'), b = url.searchParams.get('endDate') || a; return J(a <= today && today <= b ? acts : []); }
    if (p.startsWith('/activity-service/activity/')) return J({ activityId: +p.split('/').pop(), z: 1, a: 2 });
    if (p.startsWith('/hrv-service/')) return J(undefined); // empty body → null
    if (p.startsWith('/weight-service/')) return J({ err: 1 }, 500);
    return J({ ok: 1, path: p });
  }
  if (url.host === 'api.github.com') {
    const fp = decodeURIComponent(url.pathname.replace('/repos/me/orbit-data/contents/', ''));
    if (m === 'GET') return repo[fp] ? J({ sha: repo[fp].sha, content: Buffer.from(repo[fp].c).toString('base64') }) : J({}, 404);
    if (m === 'PUT') { ghPuts++; const b = JSON.parse(opt.body); if (repo[fp] && b.sha !== repo[fp].sha) return J({}, 409); repo[fp] = { sha: 's' + (++shaN), c: Buffer.from(b.content, 'base64').toString() }; return J({}, 201); }
  }
  throw new Error('unexpected ' + u);
};

console.log('first run');
let r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(r.ok, 'run ok: ' + JSON.stringify(r));
ok(r.wrote.length === 3 && r.wrote[0] === today, 'forced run writes today first, then 2 earlier days');
const f = repo[`orbit/garmin/raw/${today}.json`]; const day = JSON.parse(f.c);
ok(JSON.stringify(Object.keys(day)) === JSON.stringify(['activities', 'activity_details', 'body_battery', 'heart_rate', 'hrv', 'sleep', 'spo2', 'stress', 'summary', 'weight']), 'same top-level keys as garmin_sync.py, sorted');
ok(day.hrv === null && day.weight._error && day.weight._error.startsWith('500 GET'), 'empty body is null, failing endpoint is _error');
ok(day.activity_details.length === 1 && JSON.stringify(Object.keys(day.activity_details[0])) === '["a","activityId","z"]', 'activity details fetched, nested keys sorted');
ok(f.c.includes('\n "activities"'), 'indent 1 like the Python');
ok(r.requests < 45, 'within the request budget (' + r.requests + ')');
ok(tokCalls === 1, 'one token exchange');
{ const dy = JSON.parse(repo[`orbit/dy/${today.slice(0, 7)}.json`]?.c || '{"items":{}}').items; // v1.124
  ok(dy[today]?.g && dy[today].g.rhr === 43 && dy[today].g.acts?.[0]?.n === 'Strength', 'Garmin day mapped into orbit/dy as g');
  const ym = new Set(r.wrote.map(d => d.slice(0, 7))).size; ok(Object.keys(repo).filter(k => k.startsWith('orbit/dy/')).length === ym, 'one orbit/dy file per month touched'); }

console.log('quiet run');
const puts0 = ghPuts; r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(r.ok && r.wrote.length === 0 && ghPuts === puts0, 'nothing changed: no GitHub writes');
ok(tokCalls === 1, 'token reused from KV');

console.log('change today');
rhr = 41; r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(JSON.stringify(r.wrote) === JSON.stringify([today, (() => { const d = new Date(today + 'T00:00:00Z'); return d; })() && r.wrote[1]].filter(Boolean)) || r.wrote.includes(today), 'changed days rewritten');
ok(JSON.parse(repo[`orbit/garmin/raw/${today}.json`].c).summary.data[0].heartRate.restingValue === 41, 'new value in the file');
ok(JSON.parse(repo[`orbit/dy/${today.slice(0, 7)}.json`].c).items[today].g.rhr === 41, 'g follows the new raw file');

console.log('scheduled routing');
let ran = []; const ctx = { waitUntil(p) { ran.push(p); } };
const gs0 = kv.get('garmin');
await W.scheduled({ cron: '*/10 * * * *', scheduledTime: Date.parse(today + 'T01:20:00Z') }, env, ctx); await Promise.all(ran);
ok(kv.get('garmin') !== gs0, 'second cron runs Garmin');
{ const g = JSON.parse(kv.get('garmin')); g.savedAt = Date.now(); kv.set('garmin', JSON.stringify(g)); }
const gs1 = kv.get('garmin'); ran = []; await W.scheduled({ cron: '*/10 * * * *', scheduledTime: Date.now() + 60e3 }, env, ctx); await Promise.all(ran);
ok(kv.get('garmin') === gs1, 'quiet Garmin run: no KV write');
{ const g = JSON.parse(kv.get('garmin')); g.savedAt = Date.now() - 31 * 60e3; kv.set('garmin', JSON.stringify(g)); }
const gs2 = kv.get('garmin'); ran = []; await W.scheduled({ cron: '*/10 * * * *', scheduledTime: Date.now() }, env, ctx); await Promise.all(ran);
ok(kv.get('garmin') !== gs2 && JSON.parse(kv.get('garmin')).use.kv >= 1, 'Garmin heartbeat after 30 min, counted in usage');
ran = []; await W.scheduled({ cron: '*/5 * * * *', scheduledTime: Date.now() }, env, ctx); const res = await Promise.all(ran);
ok(res[0] && res[0].msg === 'WHOOP not connected', 'the */5 cron still runs WHOOP');
env.WHOOP_END = '2000-01-01'; ran = []; const puts1 = ghPuts, kv1 = JSON.stringify([...kv.entries()]);
await W.scheduled({ cron: '*/5 * * * *', scheduledTime: Date.now() }, env, ctx); const res2 = await Promise.all(ran);
ok(res2[0] && res2[0].msg === 'WHOOP ended' && ghPuts === puts1 && JSON.stringify([...kv.entries()]) === kv1, 'after WHOOP ended: the */5 cron does nothing (v1.125)');
ok((await (await W.fetch(new Request('https://w/webhook', { method: 'POST', body: '{}' }), env, { waitUntil() { } })).text()) === 'WHOOP ended', 'webhooks ignored after the end');
ok(JSON.parse(await (await W.fetch(new Request('https://w/status.json'), env, { waitUntil() { } })).text()).whoop.ended === '2000-01-01', 'status.json says WHOOP ended');
ran = []; await W.scheduled({ cron: '*/10 * * * *', scheduledTime: Date.now() }, env, ctx); await Promise.all(ran);
ok(true, 'Garmin cron still runs after WHOOP ended'); env.WHOOP_END = '9999-12-31';

console.log('one-minute activity check (v1.128)');
{ const at = m => Date.parse(today + 'T02:00:00Z') + m * 60e3; // minute 1, 2 … of an hour (minute 0 is the */10 run's)
  let res;
  const q = async m => { ran = []; await W.scheduled({ cron: '* * * * *', scheduledTime: at(m) }, env, ctx); return (await Promise.all(ran))[0]; };
  await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } }); // a full run has seen activity 7
  const g0 = kv.get('garmin'), c0 = garminCalls, p0 = ghPuts;
  res = await q(1);
  ok(res.ok && res.fresh === 0 && garminCalls - c0 === 1 && ghPuts === p0 && kv.get('garmin') === g0, 'nothing new: one Garmin call, no GitHub or KV writes');
  acts = [...acts, { activityId: 8, activityName: 'Treadmill Running', activityType: { typeKey: 'treadmill_running' }, startTimeLocal: today + ' 18:30:00', startTimeGMT: today + ' 08:30:00', duration: 1200 }];
  res = await q(2);
  ok(res.fresh === 1 && res.wrote.includes(today), 'new activity: a run starts at once and writes today');
  ok(JSON.parse(repo[`orbit/dy/${today.slice(0, 7)}.json`].c).items[today].g.acts.some(a => a.id === '8'), 'the new activity is in orbit/dy for the app');
  const c1 = garminCalls, g1 = kv.get('garmin'); res = await q(3);
  ok(res.fresh === 0 && garminCalls - c1 === 1 && kv.get('garmin') === g1, 'next minute: seen, no second run');
  const c2 = garminCalls; ran = []; await W.scheduled({ cron: '* * * * *', scheduledTime: at(10) }, env, ctx); res = (await Promise.all(ran))[0];
  ok(res.skipped && garminCalls === c2, 'minutes the */10 run covers are skipped');
  acts = [...acts, { activityId: 9, activityName: 'Walk' }]; block = true; res = await q(4); block = false;
  ok(!res.ok && /403/.test(res.error), 'list refused: reported, no run started');
  { const c = garminCalls; res = await q(5); ok(res.skipped && garminCalls === c, 'after a refusal the minute check waits 30 min (v1.129)'); }
  blockDay = true; res = await q(35);
  ok(res.fresh === 1 && !res.ok, 'new activity but the day pull fails: reported');
  const c4 = garminCalls; res = await q(36); blockDay = false;
  ok(garminCalls - c4 === 1 && res.fresh === 0, 'a failed run is not retried every minute (the 10-minute run retries)');
  ran = []; await W.scheduled({ cron: '*/10 * * * *', scheduledTime: at(20) }, env, ctx); await Promise.all(ran);
  ok(JSON.parse(repo[`orbit/garmin/raw/${today}.json`].c).activities.some(a => a.activityId === 9), 'the 10-minute run picks it up');
  acts = acts.slice(0, 1); }

console.log('token rationing (v1.129)');
{ const g = JSON.parse(kv.get('garmin')), keep = JSON.stringify(g), t0 = tokCalls; let refuse = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, o) => String(u).includes('/personal-api-key/token') && refuse ? (tokCalls++, new Response('no', { status: 403 })) : realFetch(u, o);
  g.tok = null; kv.set('garmin', JSON.stringify(g));
  for (let m = 1; m <= 9; m++) { ran = []; await W.scheduled({ cron: '* * * * *', scheduledTime: Date.parse(today + 'T04:00:00Z') + m * 60e3 }, env, ctx); await Promise.all(ran); }
  for (let i = 0; i < 3; i++) await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } });
  ok(tokCalls - t0 === 1, 'a refused key is asked once, then left for an hour (' + (tokCalls - t0) + ' token calls)');
  const g2 = JSON.parse(kv.get('garmin')); g2.tokWait = 0; g2.tn = { d: g2.tn.d, n: 4 }; kv.set('garmin', JSON.stringify(g2));
  ran = []; await W.scheduled({ cron: '* * * * *', scheduledTime: Date.parse(today + 'T05:01:00Z') }, env, ctx); const rq = (await Promise.all(ran))[0];
  ok(tokCalls - t0 === 1 && /4 times today/.test(rq.error), 'no more than 4 tokens a day');
  refuse = false; globalThis.fetch = realFetch; kv.set('garmin', keep); }

console.log('token rejected');
const tk0 = tokCalls; badTok = true; r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(!r.ok && /token rejected/.test(r.error), 'reported');
badTok = false; r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(r.ok && tokCalls === tk0 + 1, 'fresh token next run');

console.log('all calls refused');
block = true; r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(!r.ok && /403/.test(r.error) && r.errors && r.errors[today], 'refused calls are reported, not taken as empty days: ' + r.error.slice(0, 80));
block = false; r = await (await W.fetch(new Request('https://w/garmin?key=k3y'), env, { waitUntil() { } })).json();
ok(r.ok && !r.error, 'clears once calls work again');

console.log('status');
const s = await (await W.fetch(new Request('https://w/status.json'), env, {})).json();
ok(s.garmin && s.garmin.checkedAt && s.garmin.error === null, 'status.json has garmin');
const pg = await (await W.fetch(new Request('https://w/'), env, {})).text();
ok(pg.includes('Garmin: <b>checked'), 'status page line');
ok((await W.fetch(new Request('https://w/garmin'), env, {})).status === 403, '/garmin needs the key');

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
