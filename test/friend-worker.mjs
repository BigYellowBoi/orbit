// v1.142 friend sync: the worker's /mcp connector against a fake GitHub. Synthetic data only. Run: node test/friend-worker.mjs
// SERVE=1 keeps it listening on http://localhost:8787/mcp (key fr1end) for a real MCP client.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http';
const here = path.dirname(new URL(import.meta.url).pathname), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-friend-'));
fs.copyFileSync(path.join(here, '../worker/orbit-sync.js'), path.join(tmp, 'w.mjs'));
const W = (await import(path.join(tmp, 'w.mjs'))).default;
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const env = { ORBIT_KV: { get: async () => null, put: async () => { throw new Error('no KV writes expected'); } }, GH_REPO: 'me/orbit-data', GH_TOKEN: 'ghtok', SYNC_KEY: 'k3y', TZ_OFFSET: '+10:00', FRIEND_KEY: 'fr1end', FRIEND_NAME: 'Sam' };
const addD = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const today = new Date(Date.now() + 600 * 60000).toISOString().slice(0, 10), y = addD(today, -1), old = addD(today, -30);
const F = 'orbit/friend/workouts.json', repo = {}; let n = 0, conflicts = 0, puts = 0;
const put = (p, o) => { repo[p] = { sha: 's' + (++n), text: typeof o === 'string' ? o : JSON.stringify(o) }; };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
globalThis.fetch = async (u, opt = {}) => {
  const url = new URL(u); if (url.host !== 'api.github.com') throw new Error('unexpected fetch ' + u);
  const p = url.pathname.replace('/repos/me/orbit-data/contents/', ''), f = repo[p];
  if ((opt.method || 'GET') === 'GET') return f ? J({ sha: f.sha, content: Buffer.from(f.text).toString('base64') }) : J({}, 404);
  const b = JSON.parse(opt.body); if (conflicts > 0) { conflicts--; return J({}, 409); } if ((f?.sha) !== b.sha) return J({}, 409);
  puts++; put(p, Buffer.from(b.content, 'base64').toString('utf8')); return J({ content: {} });
};
const months = {}; const wk = (d, w) => { (months[d.slice(0, 7)] ||= { items: {} }).items[d] = w; };
wk(y, { s: 'push1', fin: 1, note: 'SECRETNOTE', cardio: { done: true, name: 'Stairmaster', min: 30 }, ex: [{ id: 'bench', note: 'SECRETNOTE', sets: [{ w: 40, r: 10, done: true, t: 'w' }, { w: 100, r: 5, done: true }, { w: 100, r: 5, done: false }] }, { id: 'pull', sets: [{ w: 10, r: 8, done: true }] }] });
wk(today, { s: 'pull', ex: [{ id: 'pull', sets: [{ r: 8, done: true }] }] }); wk(old, { s: 'push1', fin: 1, ex: [{ id: 'bench', sets: [{ w: 90, r: 5, done: true }] }] });
for (const ym in months) put(`orbit/wk/${ym}.json`, months[ym]);
put('orbit/settings.json', { ex: { bench: { name: 'Bench Press', u: 'kg' }, pull: { name: 'Pull-up', u: 'bw' } }, inj: { a: 'SECRETNOTE' }, prog: { sessions: { push1: { name: 'Push 1' } } } });
if (process.env.SERVE) http.createServer(async (q, r) => { const c = []; for await (const x of q) c.push(x); const res = await W.fetch(new Request('http://localhost:8787' + q.url, { method: q.method, headers: q.headers, ...(c.length ? { body: Buffer.concat(c) } : {}) }), env, {}); r.writeHead(res.status, Object.fromEntries(res.headers)); r.end(Buffer.from(await res.arrayBuffer())); }).listen(8787);
else {
  const post = (body, h = { authorization: 'Bearer fr1end' }, e = env) => W.fetch(new Request('https://x.workers.dev/mcp', { method: 'POST', headers: h, body: typeof body === 'string' ? body : JSON.stringify(body) }), e, {});
  const rpc = async (method, params) => (await post({ jsonrpc: '2.0', id: 1, method, params })).json();
  const call = async (name, args) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return { err: !!r.isError, text: r.content[0].text }; };
  const items = () => JSON.parse(repo[F].text).items;
  // keys
  ok((await post({}, {})).status === 401 && (await post({}, { authorization: 'Bearer nope' })).status === 401, 'no key or a wrong key is refused');
  ok((await post({}, { authorization: 'Bearer k3y' })).status === 401, 'SYNC_KEY does not open the friend route');
  ok((await post({}, undefined, { ...env, FRIEND_KEY: undefined })).status === 404 && (await post({}, { authorization: 'Bearer k3y' }, { ...env, FRIEND_KEY: 'k3y' })).status === 404, 'off without FRIEND_KEY, or when it equals SYNC_KEY');
  for (const p of ['/sync', '/garmin', '/widget', '/auth', '/backfill']) ok((await W.fetch(new Request(`https://x.workers.dev${p}?key=fr1end`), env, {})).status === 403, `FRIEND_KEY does not open ${p}`);
  // protocol
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' }); ok(init.result.protocolVersion === '2025-06-18' && init.result.capabilities.tools, 'initialize agrees a version');
  ok((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status === 202, 'notifications get 202');
  ok((await rpc('tools/list')).result.tools.length === 4 && (await rpc('nope')).error.code === -32601 && (await post('{')).status === 400, 'tools list, unknown method, bad JSON');
  // sending
  const push = { date: y, name: 'Upper Push', start: '17:30', duration_min: 62, exercises: [{ name: 'Bench <b>', sets: [{ weight_kg: 80, reps: 8 }, { weight_kg: 80, reps: 7 }] }, { name: 'Plank', sets: [{ seconds: 60 }] }], cardio: [{ name: 'Row', minutes: 10, km: 2 }], bodyweight: 90 };
  let r = await call('log_workouts', { workouts: [push] }); ok(!r.err && /3 sets, cardio/.test(r.text), 'a workout is saved and read back in the answer');
  ok(JSON.stringify(Object.values(items())[0]) === JSON.stringify({ d: y, n: 'Upper Push', t: '17:30', min: 62, ex: [{ n: 'Bench <b>', s: [{ w: 80, r: 8 }, { w: 80, r: 7 }] }, { n: 'Plank', s: [{ t: 60 }] }], c: [{ n: 'Row', min: 10, km: 2 }] }), 'stored fields only: extras such as body weight are dropped');
  ok(JSON.parse(repo[F].text).name === 'Sam', 'FRIEND_NAME is stored');
  const p0 = puts; await call('log_workouts', { workouts: [push] }); ok(puts === p0, 'the same workout again writes nothing');
  await call('log_workouts', { workouts: [{ ...push, name: 'upper push', duration_min: 70 }] }); ok(Object.keys(items()).length === 1 && Object.values(items())[0].min === 70, 'a correction replaces it');
  conflicts = 2; r = await call('log_workouts', { workouts: [{ date: today, name: 'Legs', exercises: [{ name: 'Squat', sets: [{ weight_kg: 100, reps: 5 }] }] }] }); ok(!r.err && Object.keys(items()).length === 2, 'retries when Orbit saves at the same moment');
  const before = repo[F].text;
  for (const [w, why] of [[{ ...push, date: '2026-02-30' }, 'impossible date'], [{ ...push, date: addD(today, 5) }, 'future date'], [{ ...push, name: ' ' }, 'no name'], [{ date: y, name: 'Empty' }, 'nothing in it'], [{ ...push, exercises: [{ name: 'X', sets: [{ weight_kg: '80', reps: 8 }] }] }, 'text as a number'], [{ ...push, start: '5pm' }, 'bad time']]) { r = await call('log_workouts', { workouts: [w] }); ok((r.err || /^Nothing to save/.test(r.text)) && repo[F].text === before, `not saved: ${why}`); }
  r = await call('log_workouts', { workouts: [{ ...push, start: '5pm' }, { ...push, name: 'upper push', duration_min: 71 }] }); ok(!r.err && /NOT saved.*HH:MM/.test(r.text) && Object.values(items()).some(w => w.min === 71), 'one bad workout is reported and the rest are saved');
  r = await call('list_sent_workouts', {}); ok(JSON.parse(r.text).map(x => x.name).join() === 'Legs,upper push', 'list is newest first');
  ok((await call('delete_workout', { date: today, name: 'Arms' })).err && !(await call('delete_workout', { date: today, name: 'legs' })).err && Object.keys(items()).length === 1, 'delete needs an exact match');
  const good = repo[F].text; repo[F].text = '{oops'; r = await call('log_workouts', { workouts: [push] }); ok(r.err && repo[F].text === '{oops', 'an unreadable file is never overwritten'); repo[F].text = good;
  // his app's own objects
  const ms = Date.parse(y + 'T09:05:00+10:00'), S1 = (w, r, done = true) => ({ w, r, rpe: 8, done, t: ms });
  const app = { id: y + '_A', date: y, session: 'A', week: 3, block: 'P1', done: true, startedAt: ms, durationSec: 3600, notes: 'SECRETNOTE', userOrder: true, brandNew: { x: 1 }, exercises: [
    { key: 'bench', unit: 'reps', sets: [S1(80, 8), S1(80, 8, false), S1(80, null)], pain: { note: 'SECRETNOTE' } }, { key: 'ohp_db', unit: 'reps', sets: [S1(20, 10)] }, { key: 'plank', unit: 'sec', sets: [S1(null, 45)] }, { key: 'carry', unit: 'm/side', sets: [S1(24, 20)] },
    { key: 'pulldown', unit: 'reps', u: 'pin', sets: [S1(7, 12)] }, { key: 'pullup', unit: 'reps', sets: [S1(-15, 6)] }, { key: 'dead_bug', unit: 'reps/side', sets: [S1(null, 8)] }, { key: 'my_new_lift', unit: 'reps', sets: [S1(30, 9)] }, { key: 'squat', unit: 'reps', sets: [S1(100, 5, false)] }, { key: 'constructor', unit: 'reps', sets: [S1(1, 1)] }] };
  const cond = { id: y + '_COND', date: y, session: 'COND', done: true, cardio: {}, exercises: [] }, z2 = { date: y, session: 'NEWCODE', done: true, cardio: { min: 30, dist: 3.35, hr: 131, mobility: [true] }, exercises: [] };
  r = await call('log_workouts', { workouts: [app, cond, z2, { ...app, date: today, done: false }] }); const it = items(), A = it[y + '|session a · upper push'];
  ok(!r.err && /Skipped: .*COND \(no sets or cardio\); .*not finished yet/.test(r.text) && A && Object.keys(it).length === 3, 'app objects: an empty or unfinished session is skipped, not a failure');
  ok(A.t === '09:05' && A.min === 60 && JSON.stringify(A.ex) === JSON.stringify([{ n: 'Bench Press', s: [{ w: 80, r: 8 }] }, { n: 'Seated DB Overhead Press', u: 'each', s: [{ w: 20, r: 10 }] }, { n: 'Plank', s: [{ t: 45 }] }, { n: 'Suitcase Carry', p: 'side', s: [{ w: 24, m: 20 }] }, { n: 'Lat Pulldown', u: 'pin', s: [{ w: 7, r: 12 }] }, { n: 'Pull-Up', u: 'bw', s: [{ w: -15, r: 6 }] }, { n: 'Dead Bug', p: 'side', s: [{ r: 8 }] }, { n: 'My New Lift', s: [{ w: 30, r: 9 }] }, { n: 'Constructor', s: [{ w: 1, r: 1 }] }]), 'ticked sets only; seconds, metres, pins, per hand, per side and new exercises all read right');
  ok(JSON.stringify(it[y + '|newcode']) === JSON.stringify({ d: y, n: 'NEWCODE', ex: [], c: [{ n: 'Cardio', min: 30, km: 3.35 }] }), 'a new session code works, and heart rate is left out');
  ok(!repo[F].text.includes('SECRETNOTE'), 'his notes and pain never reach the file');
  await call('log_workouts', { workouts: [{ ...app, startedAt: ms + 864e5 }] }); ok(!('t' in items()[y + '|session a · upper push']), 'a session logged on another day gets no start time');
  r = await call('log_workouts', { workouts: [{ date: y, name: 'Pull', exercises: [{ name: 'Chin-up', load: 'added_to_body_weight', sets: [{ weight_kg: 5, reps: 5 }] }, { name: 'Row', load: 'kg_each_hand', per: 'arm', sets: [{ weight_kg: 30, reps: 8 }] }] }] }); ok(JSON.stringify(items()[y + '|pull'].ex.map(e => [e.u, e.p])) === '[["bw",null],["each","arm"]]' && (await call('log_workouts', { workouts: [{ date: y, name: 'Q', exercises: [{ name: 'X', load: 'lb', sets: [] }] }] })).err, 'the plain form can say what a weight means');
  // his roster cycle
  const cyc = { number: 8, start: addD(y, -8), end: today, label: 'Break 4' }, ky = y + '|session a · upper push';
  r = await call('log_workouts', { workouts: [{ ...app, cycle: cyc }] }); ok(/cycle 8/.test(r.text) && JSON.stringify(items()[ky].y) === JSON.stringify({ n: 8, a: addD(y, -8), b: today, l: 'Break 4' }), 'a roster cycle is stored');
  await call('log_workouts', { workouts: [{ ...app, durationSec: 4000 }] }); ok(items()[ky].min === 66.67 && items()[ky].y.n === 8, 'a later copy without the cycle keeps it');
  for (const c of [{ ...cyc, number: '8' }, { ...cyc, end: addD(y, -1) }, { ...cyc, start: addD(y, -90) }, 'Cycle 8']) { r = await call('log_workouts', { workouts: [{ date: y, name: 'C' + JSON.stringify(c).length, cardio: [{ name: 'Row', minutes: 5 }], cycle: c }] }); ok(!r.err && !/cycle/.test(r.text), 'a cycle that makes no sense is dropped, not the workout'); }
  // reading Louis's
  r = await call('get_louis_workouts', {}); const l = JSON.parse(r.text);
  ok(l.length === 1 && l[0].date === y && l[0].session === 'Push 1' && l[0].cardio.minutes === 30, 'his last 14 days, without today\'s unfinished session');
  ok(l[0].exercises[0].name === 'Bench Press' && l[0].exercises[0].sets.join() === '100 kg x 5' && l[0].exercises[1].sets.join() === 'BW+10 kg x 8', 'working sets done only, no warm-ups');
  ok(!r.text.includes('SECRETNOTE'), 'notes and injuries never leave');
  ok(JSON.parse((await call('get_louis_workouts', { days: 40 })).text).length === 2 && (await call('get_louis_workouts', { days: 999 })).err, 'days reaches back, up to 60');
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
}
