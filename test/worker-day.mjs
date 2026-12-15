// v1.129: one simulated day of the worker: every-minute check + 10-minute full run, worst-case data (today changes every full run), 3 new activities.
import fs from 'fs'; import os from 'os'; import path from 'path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-')); fs.copyFileSync(process.argv[2] || path.join(path.dirname(new URL(import.meta.url).pathname), '../worker/orbit-sync.js'), path.join(tmp, 'w.mjs'));
const W = (await import(path.join(tmp, 'w.mjs'))).default;
const kv = new Map(); let kvR = 0, kvW = 0, inv = { kv: 0, out: 0 }, maxSub = 0, maxSubWhat = '';
const KV = { async get(k) { kvR++; inv.kv++; return kv.has(k) ? kv.get(k) : null; }, async put(k, v) { kvW++; inv.kv++; kv.set(k, String(v)); }, async delete(k) { inv.kv++; kv.delete(k); } };
const env = { ORBIT_KV: KV, GH_REPO: 'me/d', GH_TOKEN: 't', SYNC_KEY: 'k', TZ_OFFSET: '+10:00', GARMIN_PERSONAL_API_KEY: 'g', WHOOP_END: '2000-01-01' };
const today = new Date(Date.now() + 600 * 60000).toISOString().slice(0, 10);
const jwt = 'h.' + Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 86400 })).toString('base64url') + '.s';
let gar = 0, tok = 0, ghGet = 0, ghPut = 0, tick = 0, acts = []; const putsByHour = {}; let hour = 0; const repo = {};
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
globalThis.fetch = async (u, o = {}) => {
  inv.out++; const url = new URL(u), m = o.method || 'GET';
  if (url.host.startsWith('personal')) {
    if (url.pathname.endsWith('/token')) { tok++; return new Response(jwt); }
    gar++; const p = url.pathname;
    if (p.includes('activitylist')) return J(acts);
    if (p.includes('dailysummaries')) return J({ data: [{ calendarDate: today, movement: { steps: { value: tick } } }] });
    return J({ p });
  }
  const fp = url.pathname;
  if (m === 'GET') { ghGet++; return repo[fp] ? J({ sha: 's', content: Buffer.from(repo[fp]).toString('base64') }) : J({}, 404); }
  ghPut++; putsByHour[hour] = (putsByHour[hour] || 0) + 1; repo[fp] = Buffer.from(JSON.parse(o.body).content, 'base64').toString(); return J({}, 201);
};
const t0 = Date.parse(today + 'T00:00:00+10:00');
const newAct = { [393]: 1, [834]: 2, [912]: 3 }; // minutes into the day an activity reaches Garmin
for (let m = 0; m < 1440; m++) {
  hour = Math.floor(m / 60); if (newAct[m]) acts = [...acts, { activityId: newAct[m], activityName: 'A' + newAct[m], startTimeLocal: today + ' 10:00:00', startTimeGMT: today + ' 00:00:00', duration: 600 }];
  const at = t0 + m * 60e3;
  for (const cron of ['* * * * *', ...(m % 10 === 0 ? ['*/10 * * * *'] : [])]) {
    if (cron === '*/10 * * * *') tick++; // watch data changes every full run (worst case)
    inv = { kv: 0, out: 0 }; const ran = []; await W.scheduled({ cron, scheduledTime: at }, env, { waitUntil(p) { ran.push(p); } }); await Promise.all(ran);
    const sub = inv.kv + inv.out; if (sub > maxSub) { maxSub = sub; maxSubWhat = cron + ' at ' + m; }
  }
}
const R = {
 invocations: 1440 + 144, garminCalls: gar, tokenCalls: tok, ghGet, ghPut, ghTotal: ghGet + ghPut, maxPutsPerHour: Math.max(...Object.values(putsByHour)), kvReads: kvR, kvWrites: kvW, maxSubrequestsInOneRun: maxSub, maxSubWhat };
console.log(JSON.stringify(R, null, 1));
// Limits (free plans): Cloudflare 100k requests/day, 50 subrequests per run (KV counts), KV 100k reads and 1,000 writes/day;
// GitHub 5,000 requests/h, 500 content writes/h; Garmin token endpoint 100 (window unknown). Checked with wide margins:
const checks = [[R.invocations < 10000, 'invocations'], [R.maxSubrequestsInOneRun <= 47, 'subrequests per run'], [R.kvReads < 10000, 'KV reads'], [R.kvWrites < 200, 'KV writes'], [R.ghTotal / 24 < 500 && R.maxPutsPerHour < 100, 'GitHub'], [R.tokenCalls <= 1, 'Garmin tokens']];
let bad = 0; for (const [ok, m] of checks) { console.log((ok ? '  ok  ' : '  FAIL ') + m); if (!ok) bad++; } process.exit(bad ? 1 : 0);
if (0) console.log(JSON.stringify({ invocations: 1440 + 144, garminCalls: gar, tokenCalls: tok, ghGet, ghPut, ghTotal: ghGet + ghPut, maxPutsPerHour: Math.max(...Object.values(putsByHour)), kvReads: kvR, kvWrites: kvW, maxSubrequestsInOneRun: maxSub, maxSubWhat }, null, 1));
