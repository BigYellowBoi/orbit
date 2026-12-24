/* ============================================================
   ORBIT SYNC: a Cloudflare Worker that keeps Orbit's day data filled in automatically.
   WHOOP API v2 → orbit-data repo (orbit/dy/YYYY-MM.json), and Apple Health numbers posted by
   an iPhone Shortcut → the same files. Orbit's GitHub sync then picks them up like any other change.

   Routes
     GET  /                 status page (no secrets shown)
     GET  /status.json      the same as JSON, readable from any page (Orbit's Data screen shows it)
     GET  /auth?key=…       connect WHOOP (key = SYNC_KEY), redirects to WHOOP's consent page
     GET  /callback         WHOOP sends you back here; tokens are stored in KV, history backfill starts
     POST /webhook          WHOOP event (signature checked); marks data as changed for the next run
     GET  /sync?key=…       run a sync now
     GET  /backfill?key=…&from=YYYY-MM   redo the history backfill from a month
     POST /health?key=…     Apple Health numbers from the Shortcut or Health Auto Export (see worker/README.md)
     GET  /push/key          v1.131 web push: the public VAPID key (made on first use, kept in KV push)
     POST /push/subscribe?key=…, /push/unsubscribe?key=…, /push/test?key=…   this phone's subscription; /push/resubscribe (old endpoint)
     GET  /widget?key=…     today's numbers for the home screen widget (tools/orbit-widget.js in Scriptable): recovery,
                            strain, HRV, calories, the Orbit streak, the rotation mark and Garmin Body Battery; read from orbit-data, cached 2 min
     POST /mcp              v1.142 friend sync: a Claude connector (MCP) a friend adds to his own Claude, with FRIEND_KEY as a Bearer token.
                            It can send his workouts (orbit/friend/workouts.json) and read the owner's sessions; nothing else
   WHOOP notification (webhook): sync the last 3 days straight away.
   Cron (every 5 min): sync the last 3 days at fixed local times (00:00, 03:00 … 21:00) or if a notification sync failed; otherwise refresh today's
   steps and strain (WHOOP has no webhook for those), and fill in history a month or two at a time.
   Daily budget: ~288 cron runs x 1 WHOOP call + ~8 full syncs and a few notification syncs x ~6 calls, well inside
   WHOOP's 10,000 a day and 100 a minute (one run uses at most 45).
   KV writes (free plan: 1,000 a day): a run saves its status only when something that matters changed (sync slot,
   notification, error, token, history), else at most every 30 min as a heartbeat (BEAT). Before 15 Nov 2026 every WHOOP and
   Garmin run wrote (~290 + 144 + tokens a day), which hit Cloudflare's 50% warning on 15 Nov 2026. Now ~150 a day.

   Settings (Cloudflare → Worker → Settings)
     Variables: WHOOP_CLIENT_ID, GH_REPO (e.g. BigYellowBoi/orbit-data), optional GH_BRANCH (main),
                TZ_OFFSET (+10:00), BACKFILL_FROM (2024-11)
     Secrets:   WHOOP_CLIENT_SECRET, GH_TOKEN (fine-grained, orbit-data only, Contents read/write), SYNC_KEY
                FRIEND_KEY (optional: turns on /mcp; give it to the friend, never SYNC_KEY). Variable FRIEND_NAME: his name in Orbit
     KV binding: ORBIT_KV
   The free plan allows 50 outside requests per run, so every run counts its requests and stops early.
   ============================================================ */
const WHOOP = 'https://api.prod.whoop.com', SCOPES = 'offline read:recovery read:cycles read:sleep read:workout';
const BUDGET = 45;
const BEAT = 30 * 60e3; // longest a cron run goes without saving its status (only check times and counters would be lost)
const QUIET = ['todayAt', 'use', 'net', 'ghRate', 'savedAt', 'today', 'dataAt', 'dataWhat', 'log', 'errAt', 'at', 'h']; // fields that change every run and don't force a save
const sig = o => JSON.stringify(o, (k, v) => QUIET.includes(k) ? undefined : v);
const mustSave = (prevSig, doc, now, forced) => forced || sig(doc) !== prevSig || !doc.savedAt || now - doc.savedAt >= BEAT || now < doc.savedAt;

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), key = url.searchParams.get('key') || req.headers.get('x-sync-key'), authed = env.SYNC_KEY && key === env.SYNC_KEY; // the key can also come as a header (Health Auto Export)
    try {
      if (url.pathname === '/' && req.method === 'GET') return statusPage(env);
      if (url.pathname === '/status.json' && req.method === 'GET') return statusJson(env);
      if (url.pathname === '/auth' && req.method === 'GET') { if (!authed) return text('Add ?key= with your SYNC_KEY.', 403); return startAuth(env, url); }
      if (url.pathname === '/callback' && req.method === 'GET') return finishAuth(env, url, ctx);
      if (url.pathname === '/webhook' && req.method === 'POST') return whoopEnded(env) ? text('WHOOP ended', 200) : webhook(env, req, ctx);
      if (url.pathname === '/sync' && req.method === 'GET') { if (!authed) return text('Forbidden', 403); const r = await run(env, { force: true }); return json(r); }
      if (url.pathname === '/backfill' && req.method === 'GET') {
        if (!authed) return text('Forbidden', 403);
        const st = await getJ(env, 'status') || {}, from = /^\d{4}-\d{2}$/.test(url.searchParams.get('from') || '') ? url.searchParams.get('from') : (env.BACKFILL_FROM || '2024-11');
        st.bf = { next: from, done: false }; await putJ(env, 'status', st); return text(`History backfill restarts from ${from}; it runs a month or two every 5 minutes.`);
      }
      if (url.pathname === '/health' && req.method === 'POST') { if (!authed) return text('Forbidden', 403); return health(env, req); }
      if (url.pathname === '/widget' && req.method === 'GET') { if (!authed) return text('Forbidden', 403); return json(await widgetData(env)); }
      if (url.pathname.startsWith('/push/')) return pushRoute(env, req, url, authed);
      if (url.pathname === '/garmin' && req.method === 'GET') { if (!authed) return text('Forbidden', 403); return json(await garminRun(env, { force: true })); }
      if (url.pathname === '/mcp') return mcpRoute(env, req);
      return text('Not found', 404);
    } catch (e) { return text('Error: ' + (e.message || e), 500); }
  },
  async scheduled(ev, env, ctx) { // */5 is WHOOP, * * * * * Garmin's new-activity check, any other trigger a full Garmin run (each its own run, with the full 50-request allowance)
    const cron = (ev.cron || '').trim();
    if (cron === '* * * * *') { ctx.waitUntil(garminQuick(env, { at: ev.scheduledTime })); return; }
    if (cron && cron !== '*/5 * * * *') { ctx.waitUntil(garminRun(env, { at: ev.scheduledTime })); return; }
    if (whoopEnded(env)) { ctx.waitUntil(Promise.resolve({ ok: true, msg: 'WHOOP ended' })); return; } // v1.125: no WHOOP calls, GitHub or KV writes after the membership; the */5 trigger can be deleted
    ctx.waitUntil(run(env, { at: ev.scheduledTime })); // stamped with the scheduled minute, not the start time, so times stay round
  },
};

/* ---------- home screen widget (Scriptable): today's numbers, read straight from orbit-data ----------
   Recovery, strain, HRV and calories are today's WHOOP day (yesterday's until today's cycle has any); the streak is
   Orbit's (days in a row with a log or a rest day; today only adds once logged, never breaks it), counted from the
   wk month files the same way engine.js streak() does; the rotation mark comes from settings.wgt, which the app keeps
   up to date. Reads only (no KV writes), and the result is kept 2 minutes in memory. */
let widgetMemo = null;
async function readFile(env, b, path) {
  const g = await ghReq(env, b, 'GET', `/contents/${path}?ref=${env.GH_BRANCH || 'main'}`);
  if (g.status === 404) return null; if (!g.ok) throw new Error('GitHub read ' + g.status);
  return JSON.parse(b64dec((await g.json()).content));
}
const emptyW = w => !!w && !!w.nw && !w.rest && !(w.ex || []).some(e => (e.sets || []).some(s => s.done) || (e.note || '').trim()) && !w.cardio?.done && !(w.note || '').trim() && !w.durMin;
async function widgetData(env) {
  if (widgetMemo && Date.now() - widgetMemo.t < 120e3) return widgetMemo.v;
  const b = budget(), t = todayLocal(env), y = addDays(t, -1), months = {}, wk = {};
  const month = async (kind, ym) => { const k = kind + ym; if (!(k in months)) months[k] = (await readFile(env, b, `orbit/${kind}/${ym}.json`))?.items || {}; return months[k]; };
  const ym = t.slice(0, 7), pm = addDays(ym + '-01', -1).slice(0, 7), dy = { ...await month('dy', pm), ...await month('dy', ym) };
  if (t >= GARMIN_M.P.from) { // v1.124: after WHOOP, the same Garmin rebuild as the app, so the widget doesn't wait for the app to sync it
    const wk = { ...await month('wk', pm), ...await month('wk', ym) }, hm = local(new Date().toISOString(), null, env).hm, f = GARMIN_M.gfill(dy, day => wk[day]?.s || null, t, undefined, +hm.slice(0, 2) * 60 + +hm.slice(3));
    for (const day in f) { const x = { ...dy[day] }; for (const k of x.gk || []) delete x[k]; delete x.gk; delete x.src; dy[day] = f[day] ? { ...x, ...f[day] } : x; }
  }
  let d = dy[t];
  if (!d || (d.rec == null && d.str == null)) d = dy[y] || d || {};
  const used = async day => { const w = (await month('wk', day.slice(0, 7)))[day]; return !!w && !emptyW(w); };
  let n = 0, day = await used(t) ? t : y;
  while (b.left() > 2 && await used(day)) { n++; day = addDays(day, -1); }
  const st = await readFile(env, b, 'orbit/settings.json').catch(() => null), wg = st?.wgt;
  let bb = null; // Garmin Body Battery: the latest reading in today's raw file (yesterday's before today's has any)
  for (const day of [t, y]) { if (bb) break; const g = await readFile(env, b, `orbit/garmin/raw/${day}.json`).catch(() => null);
    const vals = (Array.isArray(g?.body_battery) ? g.body_battery : []).flatMap(x => x?.bodyBatteryValuesArray || []).filter(v => Array.isArray(v) && v[1] != null).sort((p, q) => p[0] - q[0]);
    if (vals.length) { const v = vals[vals.length - 1]; bb = { v: v[1], at: v[0] }; } }
  const v = { d: t, rec: d.rec ?? null, str: d.str ?? null, hrv: d.hrv != null ? Math.round(d.hrv) : null, kb: d.kb ?? null, streak: n,
    rot: wg && wg.n > 0 ? { k: wg.k, n: wg.n } : null, bb: bb?.v ?? null, bbAt: bb?.at ?? null, at: Date.now() };
  widgetMemo = { t: Date.now(), v }; return v;
}

/* ---------- friend sync (v1.142): a Claude connector ----------
   A friend logs by chatting to his own Claude. He adds <helper>/mcp as a custom connector with FRIEND_KEY, and his Claude
   calls log_workouts after each log. Stateless MCP over HTTP, written out by hand because this file is pasted into
   Cloudflare without a build: one JSON-RPC message in, one JSON answer out, no sessions or streams.
   FRIEND_KEY opens only this route. What he sends is checked and trimmed here; what he can read is sessions, sets and cardio
   (no body weight, recovery, food, injuries or notes).
   v1.143: his app's own workout objects are accepted as they are (appWorkout), so his page can send one itself. His app keeps
   changing: unknown exercises get a readable name, unknown fields are ignored, and a workout that can't be read is reported
   without holding up the others. */
const FRIEND_FILE = 'orbit/friend/workouts.json', FRIEND_MAX = 1000;
const MCP_VERS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const isHm = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const N = (d, max) => ({ type: 'number', minimum: 0, maximum: max, description: d });
const LOADS = { kg: null, kg_each_hand: 'each', added_to_body_weight: 'bw', pin: 'pin' }, PERS = ['side', 'leg', 'arm']; // LOADS: as sent → as stored in u
const MCP_TOOLS = [
  { name: 'log_workouts', title: 'Send workouts to Louis',
    description: 'Send the user\'s finished workouts to his friend Louis\'s Orbit app. Call it after every workout the user logs or corrects, with the whole workout. Sending the same date and name again replaces that workout, so it is safe to repeat. Up to 50 at once, for past workouts. Each workout is either in the form below, or an object exactly as the user\'s Recomp Logbook app stores or exports it (date, session, exercises with key, unit and sets): pass those unchanged except for leaving out notes, pain and injury fields. Send only training: no body weight, food, health or personal notes.',
    inputSchema: { type: 'object', required: ['workouts'], properties: { workouts: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', required: ['date'], properties: {
      date: { type: 'string', description: 'The day of the workout where the user is, YYYY-MM-DD' }, name: { type: 'string', maxLength: 60, description: 'Session name, e.g. Upper Push. Needed unless this is an app object with session. Two sessions on one day need different names' },
      session: { type: 'string', description: 'App objects only: the session code, e.g. A' },
      cycle: { type: 'object', description: 'Where the day falls in the user\'s roster cycle, when his training follows one instead of calendar weeks. Orbit groups by it. Left out: a cycle sent earlier for the workout is kept', properties: { number: { type: 'integer', minimum: 1, maximum: 9999, description: 'Which cycle, counted from the start of the programme' },
        start: { type: 'string', description: 'First day of that cycle, YYYY-MM-DD' }, end: { type: 'string', description: 'Last day of that cycle, YYYY-MM-DD' }, label: { type: 'string', maxLength: 30, description: 'The roster day, e.g. Break 2 or Shift 3' } } },
      start: { type: 'string', description: 'Local start time, 24-hour HH:MM' }, duration_min: N('Length in minutes', 1440),
      exercises: { type: 'array', maxItems: 40, items: { type: 'object', required: ['sets'], properties: { name: { type: 'string', maxLength: 80, description: 'Needed unless this is an app object with key' },
        load: { type: 'string', enum: Object.keys(LOADS), description: 'What weight_kg means: total kg (default), kg in each hand, kg added to body weight (negative for assistance), or a machine\'s pin number' },
        per: { type: 'string', enum: PERS, description: 'When reps or meters are counted per side, leg or arm' },
        sets: { type: 'array', maxItems: 30, description: 'Working sets in order, no warm-ups', items: { type: 'object', properties: { weight_kg: { type: 'number', minimum: -500, maximum: 2000, description: 'Load in kg. Leave out for body weight' }, reps: N('Reps', 1000), seconds: N('For timed sets', 86400), meters: N('For carries', 100000) } } } } } },
      cardio: { description: 'A list; an app object\'s own cardio object is fine too', anyOf: [{ type: 'array', maxItems: 10, items: { type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 60 }, minutes: N('Minutes', 1440), km: N('Distance in km', 1000) } } }, { type: 'object' }] } } } } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'delete_workout', title: 'Remove a sent workout', description: 'Remove one workout the user sent earlier, e.g. after it was logged on the wrong day. Use the exact date and name from list_sent_workouts.',
    inputSchema: { type: 'object', required: ['date', 'name'], properties: { date: { type: 'string' }, name: { type: 'string' } } }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
  { name: 'list_sent_workouts', title: 'List sent workouts', description: 'Dates and names of the workouts the user has already sent, newest first. Use it to find any that are missing.',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 400, description: 'How far back, default 30' } } }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'get_louis_workouts', title: 'See Louis\'s workouts', description: 'Louis\'s own recent workouts from Orbit: sessions, exercises, working sets and cardio, newest first.',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 60, description: 'How far back, default 14' } } }, annotations: { readOnlyHint: true, openWorldHint: false } },
];
class Bad extends Error { }
class Skip extends Error { } // nothing wrong, just nothing to save
const str1 = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, n) : '';
const num1 = (v, lo, hi, what) => { if (v == null) return null; if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Bad(`${what} should be a number from ${lo} to ${hi}.`); return Math.round(v * 100) / 100; };
const list1 = (v, max, what) => { if (v == null) return []; if (!Array.isArray(v) || v.length > max) throw new Bad(`${what} should be a list of at most ${max}.`); return v; };
const wkKey = (d, n) => d + '|' + n.toLowerCase();
/* His app's exercise keys and session codes, so Orbit shows names. One not listed here still works: my_new_lift → My New Lift.
   Weights are per dumbbell for APP_EACH and added to body weight for APP_BW. */
const APP_EX = { bench: 'Bench Press', ohp_db: 'Seated DB Overhead Press', ohp_seat_bb: 'Seated Barbell Overhead Press', ohp_stand: 'Standing Barbell Overhead Press', incline_db: 'Incline DB Press', incline_bb: 'Incline Barbell Press',
  lat_raise: 'Cable Lateral Raise', pec_fly: 'Pec Deck / Cable Fly', oh_tri: 'Overhead Cable Tricep Extension', lh_fly: 'Low-to-High Cable Fly', pushdown: 'Tricep Pushdown', skull: 'Skull Crusher', ab_wheel: 'Ab Wheel Rollout', db_fly: 'DB Fly', cgbp: 'Close-Grip Bench Press',
  w_plank: 'Weighted Plank', squat: 'Back Squat', rdl: 'Romanian Deadlift', db_rdl: 'DB Romanian Deadlift', lunge: 'Walking Lunges', seat_calf: 'Seated Calf Raise', knee_raise: 'Hanging Knee Raise', seat_curl: 'Seated Leg Curl', lying_curl: 'Lying Leg Curl', bss: 'Bulgarian Split Squat',
  stand_calf: 'Standing Calf Raise', pull_through: 'Cable Pull-Through', hip_thrust: 'Barbell Hip Thrust', hack: 'Hack Squat', nordic: 'Nordic Hamstring Curl', pulldown: 'Lat Pulldown', row_v: 'Seated Cable Row (V-bar)', cs_row: 'Chest-Supported DB Row', db_curl: 'DB Curl', hammer: 'Hammer Curl',
  pallof: 'Pallof Press', pullup: 'Pull-Up', row_wide: 'Seated Cable Row (wide)', sa_row: 'Single-Arm DB Row', ez_curl: 'EZ Bar Curl', hang_leg: 'Hanging Leg Raise', bb_row: 'Barbell Row', pullover: 'Cable Pullover', spider: 'Spider Curl', rev_curl: 'Reverse Curl', carry: 'Suitcase Carry',
  floor_press: 'DB Floor Press', machine_chest: 'Machine Chest Press', landmine_press: 'Landmine Press', neutral_pulldown: 'Neutral-Grip Lat Pulldown', trap_bar: 'Trap Bar Deadlift', glute_bridge: 'Barbell Glute Bridge' };
const APP_EACH = new Set(['ohp_db', 'incline_db', 'db_fly', 'db_rdl', 'lunge', 'bss', 'cs_row', 'db_curl', 'hammer', 'sa_row', 'spider', 'floor_press']), APP_BW = new Set(['pullup']);
const APP_SESS = { A: 'Session A · Upper Push', B: 'Session B · Lower Body', C: 'Session C · Upper Pull + Core', COND: 'Conditioning', Z2: 'Zone 2 + Mobility', AR: 'Active recovery', WALK: 'Walk + Mobility', THR: 'Tempo / Threshold', EZS: 'Easy + Strides + Core', LONG: 'Long Easy', INT: 'Intervals' };
const own = (o, k) => Object.hasOwn(o, k) ? o[k] : null;
const tidyKey = k => { const t = str1(k, 80).replace(/[_-]+/g, ' ').trim(); return t.replace(/(^| )[a-z]/g, c => c.toUpperCase()); };
const isApp = w => !!w && typeof w === 'object' && typeof w.session === 'string' && (!w.name || !!w.exercises?.some?.(e => e?.key) || (!!w.cardio && !Array.isArray(w.cardio)));
function appWorkout(w, env) { // his app's stored workout → the form friendWorkout takes. Only ticked sets count; the rest are prefilled plans
  if (w.done === false && w.date === todayLocal(env)) throw new Skip('not finished yet');
  const amt = v => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null, at = amt(w.startedAt) && w.startedAt < 1e14 ? local(new Date(w.startedAt).toISOString(), null, env) : null, sec = amt(w.durationSec), c = w.cardio && !Array.isArray(w.cardio) ? w.cardio : {};
  return { date: w.date, cycle: w.cycle, name: str1(w.name, 60) || own(APP_SESS, w.session) || tidyKey(w.session), start: at?.date === w.date ? at.hm : null, duration_min: sec && sec <= 86400 ? sec / 60 : null,
    exercises: list1(w.exercises, 40, 'exercises').map(e => { const [unit, per] = String(e?.unit || 'reps').split('/'), k = str1(e?.key, 80);
      return { name: str1(e?.name, 80) || own(APP_EX, k) || tidyKey(k), load: e?.u === 'pin' ? 'pin' : APP_BW.has(k) ? 'added_to_body_weight' : APP_EACH.has(k) ? 'kg_each_hand' : 'kg', per: PERS.includes(per) ? per : null,
        sets: list1(e?.sets, 30, 'sets').filter(s => s?.done === true && amt(s.r)).map(s => ({ weight_kg: s.w || null, [unit === 'sec' ? 'seconds' : unit === 'm' ? 'meters' : 'reps']: s.r })) }; }).filter(e => e.sets.length), // s.t is when a set was ticked, not a length
    cardio: Array.isArray(w.cardio) ? w.cardio : amt(c.min) || amt(c.dist) ? [{ name: c.intervals ? 'Intervals' : 'Cardio', minutes: amt(c.min), km: amt(c.dist) }] : [] };
}
function friendCycle(c, d) { // {number, start, end, label} → {n, a, b, l}. It only sets the grouping, so one that makes no sense is dropped, never the workout
  if (!c || !Number.isInteger(c.number) || c.number < 1 || c.number > 9999 || !isDate(c.start) || !isDate(c.end) || c.start > d || c.end < d || c.end > addDays(c.start, 60)) return null;
  return clean({ n: c.number, a: c.start, b: c.end, l: str1(c.label, 30) || null });
}
function friendWorkout(w, env) { // one workout as sent → as stored: {d, n, t, min, ex:[{n, u, p, s:[{w,r,t,m}]}], c:[{n,min,km}], y:{n,a,b,l}}; y roster cycle, u each|bw|pin, p side|leg|arm
  if (!isDate(w?.date)) throw new Bad('Each workout needs a date as YYYY-MM-DD.');
  if (w.date > addDays(todayLocal(env), 1)) throw new Bad(`${w.date} is in the future.`);
  const n = str1(w.name, 60); if (!n) throw new Bad('Each workout needs a name.');
  if (w.start != null && !isHm(w.start)) throw new Bad('start should be HH:MM, 24-hour.');
  const ex = list1(w.exercises, 40, 'exercises').map(e => { const en = str1(e?.name, 80); if (!en) throw new Bad('Each exercise needs a name.');
    if (e.load != null && !Object.hasOwn(LOADS, e.load)) throw new Bad(`load should be one of ${Object.keys(LOADS).join(', ')}.`);
    if (e.per != null && !PERS.includes(e.per)) throw new Bad(`per should be one of ${PERS.join(', ')}.`);
    return clean({ n: en, u: LOADS[e.load], p: e.per ?? null, s: list1(e.sets, 30, 'sets').map(s => clean({ w: num1(s?.weight_kg, -500, 2000, 'weight_kg'), r: num1(s?.reps, 0, 1000, 'reps'), t: num1(s?.seconds, 0, 86400, 'seconds'), m: num1(s?.meters, 0, 100000, 'meters') })).filter(s => s.r || s.t || s.m) }); }).filter(e => e.s.length);
  const c = list1(w.cardio, 10, 'cardio').map(x => { const cn = str1(x?.name, 60); if (!cn) throw new Bad('Each cardio entry needs a name.'); return clean({ n: cn, min: num1(x.minutes, 0, 1440, 'minutes'), km: num1(x.km, 0, 1000, 'km') }); });
  if (!ex.length && !c.length) throw new Skip('no sets or cardio');
  return clean({ d: w.date, n, t: w.start ?? null, min: num1(w.duration_min, 0, 1440, 'duration_min'), ex, c, y: friendCycle(w.cycle, w.date) });
}
async function friendFile(env, b, mutate, msg) { // read, change, write back; the same rules as writeMonth
  const branch = env.GH_BRANCH || 'main';
  for (let attempt = 0; attempt < 4; attempt++) {
    const g = await ghReq(env, b, 'GET', `/contents/${FRIEND_FILE}?ref=${branch}`); let sha, data = { items: {} };
    if (g.status === 200) { const j = await g.json(); sha = j.sha; try { data = JSON.parse(b64dec(j.content)); } catch (e) { data = null; }
      if (!data || typeof data.items !== 'object' || !data.items) throw new Error(`${FRIEND_FILE} is unreadable; leaving it alone`); }
    else if (g.status !== 404) throw new Error('GitHub read ' + g.status);
    if (!mutate) return data;
    const name = str1(env.FRIEND_NAME, 30), before = JSON.stringify([data.items, data.name]); mutate(data.items); if (name) data.name = name;
    const keys = Object.keys(data.items).sort(); for (const k of keys.slice(0, Math.max(0, keys.length - FRIEND_MAX))) delete data.items[k]; // keys start with the date: oldest go first
    if (JSON.stringify([data.items, data.name]) === before) return data;
    data.at = Date.now();
    const p = await ghReq(env, b, 'PUT', `/contents/${FRIEND_FILE}`, { message: msg, content: b64enc(JSON.stringify(data)), branch, ...(sha ? { sha } : {}) });
    if (p.ok) return data;
    if (p.status !== 409 && p.status !== 422) throw new Error('GitHub write ' + p.status);
  }
  throw new Error('Orbit was busy saving something else. Try again.');
}
async function ownerWorkouts(env, b, days) { // today's only once it's done; built field by field so nothing else in the files can slip out
  const t = todayLocal(env), from = addDays(t, 1 - days), out = [], st = await readFile(env, b, 'orbit/settings.json') || {};
  for (let ym = t.slice(0, 7); ym >= from.slice(0, 7); ym = addDays(ym + '-01', -1).slice(0, 7)) {
    const items = (await readFile(env, b, `orbit/wk/${ym}.json`))?.items || {};
    for (const [d, w] of Object.entries(items)) {
      if (d < from || d > t || !w || w.rest || (d === t && !w.fin)) continue;
      const exercises = (w.ex || []).map(e => { const x = st.ex?.[e.id] || {};
        return { name: x.name || e.id, sets: (e.sets || []).filter(s => s && s.done && s.r > 0 && s.t !== 'w').map(s => x.u === 'bw' ? `${s.w ? `BW${s.w > 0 ? '+' : ''}${s.w} kg` : 'BW'} x ${s.r}` : s.w == null ? `${s.r} reps` : `${s.w} ${x.u === 'plates' ? 'plates' : 'kg'} x ${s.r}`) }; }).filter(e => e.sets.length);
      const cardio = w.cardio?.done ? clean({ name: w.cardio.name || 'Cardio', minutes: w.cardio.min ?? null }) : null;
      if (exercises.length || cardio) out.push({ date: d, session: st.prog?.sessions?.[w.s]?.name || w.sName || w.s || 'Workout', exercises, ...(cardio ? { cardio } : {}) });
    }
  }
  return out.sort((a, x) => a.date < x.date ? 1 : -1);
}
const daysArg = (v, def, max) => { if (v == null) return def; if (!Number.isInteger(v) || v < 1 || v > max) throw new Bad(`days should be a whole number from 1 to ${max}.`); return v; };
async function mcpCall(env, name, a) {
  const b = budget(20);
  if (name === 'log_workouts') {
    const sent = list1(a.workouts, 50, 'workouts'), ws = [], skipped = [], bad = []; if (!sent.length) throw new Bad('No workouts were given.');
    for (const w of sent) { const id = [str1(w?.date, 10) || 'no date', str1(w?.name ?? w?.session, 60)].join(' ').trim();
      try { ws.push(friendWorkout(isApp(w) ? appWorkout(w, env) : w, env)); } catch (e) { if (e instanceof Skip) skipped.push(`${id} (${e.message})`); else if (e instanceof Bad) bad.push(`${id}: ${e.message}`); else throw e; } }
    const rest = (skipped.length ? ` Skipped: ${skipped.join('; ')}.` : '') + (bad.length ? ` NOT saved, fix and send again: ${bad.join(' ')}` : '');
    if (!ws.length) { if (bad.length) throw new Bad(rest.trim()); return 'Nothing to save.' + rest; }
    await friendFile(env, b, items => { for (const w of ws) { const k = wkKey(w.d, w.n); if (!w.y && items[k]?.y) w.y = items[k].y; items[k] = w; } }, `Friend: ${ws.length} workout${ws.length === 1 ? '' : 's'}`);
    return 'Saved to Louis\'s Orbit: ' + ws.map(w => `${w.d} ${w.n} (${w.ex.reduce((n, e) => n + e.s.length, 0)} sets${w.c.length ? ', cardio' : ''}${w.y ? `, cycle ${w.y.n}` : ''})`).join('; ') + '.' + rest;
  }
  if (name === 'delete_workout') {
    if (!isDate(a.date) || !str1(a.name, 60)) throw new Bad('Give the date (YYYY-MM-DD) and the name.');
    let hit = false; const k = wkKey(a.date, str1(a.name, 60)); await friendFile(env, b, items => { hit = k in items; delete items[k]; }, 'Friend: workout removed');
    if (!hit) throw new Bad('No sent workout has that date and name. Check list_sent_workouts.'); return 'Removed.';
  }
  if (name === 'list_sent_workouts') {
    const from = addDays(todayLocal(env), 1 - daysArg(a.days, 30, 400)), l = Object.values((await friendFile(env, b)).items).filter(w => w.d >= from).sort((x, y) => x.d < y.d ? 1 : -1);
    return JSON.stringify(l.map(w => ({ date: w.d, name: w.n })));
  }
  return JSON.stringify(await ownerWorkouts(env, b, daysArg(a.days, 14, 60)));
}
async function sameKey(a, b) { return typeof a === 'string' && await sha256(a) === await sha256(b); } // hashes, so timing says nothing about the key
async function mcpRoute(env, req) {
  if (!env.FRIEND_KEY || env.FRIEND_KEY === env.SYNC_KEY) return text('Friend sync is off. Set FRIEND_KEY to a key of its own.', 404);
  if (!await sameKey(/^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') || '')?.[1]?.trim(), env.FRIEND_KEY)) return json({ error: 'Wrong or missing key.' }, 401);
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const raw = await req.text(), err = (id, code, message, status = 200) => json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, status);
  if (raw.length > 500e3) return err(null, -32600, 'Too large', 413);
  let m; try { m = JSON.parse(raw); } catch (e) { return err(null, -32700, 'Parse error', 400); }
  if (!m || Array.isArray(m) || typeof m !== 'object' || m.jsonrpc !== '2.0') return err(null, -32600, 'Invalid request', 400);
  if (m.id == null || typeof m.method !== 'string') return new Response(null, { status: 202 }); // a notification
  const res = result => json({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return res({ protocolVersion: MCP_VERS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : MCP_VERS[0], capabilities: { tools: {} }, serverInfo: { name: 'orbit-friend', title: 'Orbit friend sync', version: '1.0.0' },
    instructions: 'After the user logs or corrects a workout, send it with log_workouts. Use get_louis_workouts when he asks how Louis is training.' });
  if (m.method === 'ping') return res({});
  if (m.method === 'tools/list') return res({ tools: MCP_TOOLS });
  if (m.method !== 'tools/call') return err(m.id, -32601, 'Method not found');
  if (!MCP_TOOLS.some(t => t.name === m.params?.name)) return err(m.id, -32602, 'Unknown tool');
  const a = m.params.arguments && typeof m.params.arguments === 'object' ? m.params.arguments : {};
  try { return res({ content: [{ type: 'text', text: await mcpCall(env, m.params.name, a) }] }); }
  catch (e) { return res({ content: [{ type: 'text', text: e instanceof Bad ? e.message : 'Orbit couldn\'t do that just now: ' + e.message }], isError: true }); }
}

/* ---------- small helpers ---------- */
const text = (s, status = 200) => new Response(s, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
const json = (o, status = 200) => new Response(JSON.stringify(o, null, 1), { status, headers: { 'content-type': 'application/json' } });
const html = s => new Response(s, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const getJ = async (env, k) => { const v = await env.ORBIT_KV.get(k); return v ? JSON.parse(v) : null; };
const putJ = (env, k, v, opt) => env.ORBIT_KV.put(k, JSON.stringify(v), opt);
const pad = n => String(n).padStart(2, '0');
const r1 = x => x == null ? null : Math.round(x * 10) / 10;
const mins = ms => ms == null ? null : Math.round(ms / 60000);
function offMin(off, env) { const m = /^([+-])(\d{2}):?(\d{2})$/.exec(off || env.TZ_OFFSET || '+10:00'); return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : 600; }
function local(iso, off, env) { const d = new Date(Date.parse(iso) + offMin(off, env) * 60000), s = d.toISOString(); return { date: s.slice(0, 10), hm: s.slice(11, 16), h: d.getUTCHours() }; }
/* v1.125: WHOOP's membership ended; its last upload was 14 Dec 2026 (7 pm). After that day the WHOOP trigger and webhooks do
   nothing, status.json says so, and /sync and /backfill still work for history. env.WHOOP_END overrides (tests). */
const WHOOP_END = '2026-12-14';
function whoopEnded(env) { return todayLocal(env) > (env.WHOOP_END || WHOOP_END); }
function addDays(date, n) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function localMidnightISO(date, env) { return new Date(Date.parse(date + 'T00:00:00Z') - offMin(null, env) * 60000).toISOString(); }
function fullSlot(ms, env) { // fixed full-sync times, local: every 3 h on the hour (00:00, 03:00 … 21:00); the 5-minute cron hits each one
  const l = local(new Date(ms).toISOString(), null, env); return l.h % 3 === 0 && +l.hm.slice(3) < 5 ? l.date + 'T' + l.hm.slice(0, 2) : null;
}
function todayLocal(env) { return local(new Date().toISOString(), null, env).date; }
const clean = o => { for (const k in o) if (o[k] == null || Number.isNaN(o[k])) delete o[k]; return o; };
function b64enc(str) { const by = new TextEncoder().encode(str); let s = ''; for (let i = 0; i < by.length; i += 0x8000) s += String.fromCharCode.apply(null, by.subarray(i, i + 0x8000)); return btoa(s); }
function b64dec(b) { const bin = atob(b.replace(/\s/g, '')); return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))); }

/* ---------- request budget (Cloudflare free plan: 50 outside requests per run) ---------- */
function budget(max = BUDGET) { let used = 0; return { take() { if (++used > max) throw new Error('request budget used up'); }, left: () => max - used, get used() { return used; }, net: {}, kv: 0, ghRate: null }; }
/* Traffic meter for the Data screen: per service, requests, total time (to the end of the body) and bytes each way.
   Neither a Worker nor a browser can time the upload on its own, so speed is only worked out for downloads. */
async function mfetch(b, svc, url, opts = {}) {
  const t0 = Date.now(), r = await fetch(url, opts); let down = 0;
  try { down = (await r.clone().arrayBuffer()).byteLength; } catch (e) { }
  const ms = Date.now() - t0, up = opts.body ? new TextEncoder().encode(String(opts.body)).length : 0;
  if (b) {
    const x = b.net[svc] = b.net[svc] || { n: 0, ms: 0, up: 0, down: 0 }; x.n++; x.ms += ms; x.up += up; x.down += down;
    if (svc === 'gh' && r.headers.get('x-ratelimit-remaining') != null) b.ghRate = { left: +r.headers.get('x-ratelimit-remaining'), limit: +(r.headers.get('x-ratelimit-limit') || 5000), reset: +(r.headers.get('x-ratelimit-reset') || 0) * 1000, at: Date.now() };
  }
  return r;
}
/* Sync log: a newer entry takes the place of an older one it supersedes (the same kind; notifications only for the same
   thing; a full check also replaces earlier steps-and-strain polls). History steps each stand. The app applies the same rule. */
const logKey = e => e.k === 'notify' ? 'notify:' + e.w : e.k === 'history' ? null : e.k;
const supersedes = (n, o) => { const k = logKey(o); return k != null && (k === logKey(n) || (n.k === 'full' && o.k === 'steps')); };
const logEv = (doc, e, max = 25) => { const n = { t: Date.now(), ...e }; doc.log = [n, ...(doc.log || []).filter(o => !supersedes(n, o))].slice(0, max); };

/* ---------- WHOOP sign-in ---------- */
function redirectUri(url) { return `${url.origin}/callback`; }
async function startAuth(env, url) {
  const state = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
  await env.ORBIT_KV.put('state:' + state, '1', { expirationTtl: 900 });
  const q = new URLSearchParams({ client_id: env.WHOOP_CLIENT_ID, redirect_uri: redirectUri(url), response_type: 'code', scope: SCOPES, state });
  return Response.redirect(`${WHOOP}/oauth/oauth2/auth?${q}`, 302);
}
async function finishAuth(env, url, ctx) {
  const code = url.searchParams.get('code'), state = url.searchParams.get('state');
  if (url.searchParams.get('error')) return text('WHOOP said: ' + (url.searchParams.get('error_description') || url.searchParams.get('error')), 400);
  if (!code || !state || !(await env.ORBIT_KV.get('state:' + state))) return text('This sign-in link has expired. Open /auth?key=… again.', 400);
  await env.ORBIT_KV.delete('state:' + state);
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(url), client_id: env.WHOOP_CLIENT_ID, client_secret: env.WHOOP_CLIENT_SECRET });
  const r = await fetch(`${WHOOP}/oauth/oauth2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) return text('Token exchange failed: ' + (j.error_description || j.error || r.status), 400);
  if (!j.refresh_token) return text('WHOOP did not return a refresh token. Make sure the app has the "offline" scope ticked.', 400);
  await putJ(env, 'tok', { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (j.expires_in || 3600) * 1000 });
  const st = await getJ(env, 'status') || {};
  st.connectedAt = Date.now(); st.lastSync = null; st.bf = { next: env.BACKFILL_FROM || '2024-11', done: false }; st.lastError = null;
  await putJ(env, 'status', st);
  ctx.waitUntil(run(env, { force: true }));
  return html(page('WHOOP connected', `<p>Orbit now syncs WHOOP automatically. The last few days are syncing now; your history fills in over the next few hours.</p><p><a href="/">Status</a></p>`));
}
async function refreshTok(env, t, b) {
  b.take();
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: env.WHOOP_CLIENT_ID, client_secret: env.WHOOP_CLIENT_SECRET, scope: 'offline' });
  const r = await mfetch(b, 'whoop', `${WHOOP}/oauth/oauth2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const now = await getJ(env, 'tok'); // another run may have just rotated it: use theirs
    if (now && now.refresh !== t.refresh) return now;
    throw new Error('WHOOP sign-in expired (' + (j.error_description || j.error || r.status) + '). Open /auth?key=… to reconnect.');
  }
  const n = { access: j.access_token, refresh: j.refresh_token || t.refresh, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  await putJ(env, 'tok', n); b.kv++; return n; // WHOOP rotates the refresh token on every use, so the new one is saved straight away
}
async function accessToken(env, b, force) {
  let t = await getJ(env, 'tok'); if (!t) throw new Error('WHOOP is not connected yet');
  if (force || Date.now() > t.exp - (b.hook ? 60e3 : 900e3)) t = await refreshTok(env, t, b); // scheduled runs (every 5 min) renew 15 min early, so syncs started by a WHOOP notification don't renew at the same moment (WHOOP refresh tokens work once)
  return t.access;
}
async function whoopList(env, b, path, start, end) {
  const out = []; let next = null, tok = await accessToken(env, b), retried = false;
  do {
    const q = new URLSearchParams({ limit: '25', start, end }); if (next) q.set('nextToken', next);
    b.take();
    const r = await mfetch(b, 'whoop', `${WHOOP}/developer${path}?${q}`, { headers: { authorization: 'Bearer ' + tok } });
    if (r.status === 401 && !retried) { retried = true; tok = await accessToken(env, b, true); continue; }
    if (!r.ok) throw new Error(`WHOOP ${path}: ${r.status}`);
    const j = await r.json(); out.push(...(j.records || [])); next = j.next_token || null;
  } while (next);
  return out;
}

/* ---------- WHOOP → Orbit day fields (same keys the CSV import uses) ---------- */
const title = s => String(s || 'Activity').replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
async function pullWhoop(env, b, from, to) { // local dates [from, to)
  // Sleeps, cycles and recoveries start the evening before the day they belong to, so those are fetched from 36 h earlier;
  // anything that lands outside [from, to) is dropped (the neighbouring run owns it).
  const start = localMidnightISO(from, env), early = new Date(Date.parse(start) - 36 * 3600e3).toISOString(), end = localMidnightISO(to, env);
  const [sleeps, recs, cycles, wos] = [await whoopList(env, b, '/v2/activity/sleep', early, end), await whoopList(env, b, '/v2/recovery', early, end), await whoopList(env, b, '/v2/cycle', early, end), await whoopList(env, b, '/v2/activity/workout', start, end)];
  const days = {}, D = d => days[d] || (days[d] = {}), sleepDate = {}, cycleDate = {};
  for (const s of sleeps) {
    if (s.nap || s.score_state !== 'SCORED' || !s.score) continue;
    const e = local(s.end, s.timezone_offset, env), st = local(s.start, s.timezone_offset, env), ss = s.score.stage_summary || {}, n = s.score.sleep_needed || {};
    sleepDate[s.id] = e.date;
    const asleep = (ss.total_light_sleep_time_milli || 0) + (ss.total_slow_wave_sleep_time_milli || 0) + (ss.total_rem_sleep_time_milli || 0);
    const need = ['baseline_milli', 'need_from_sleep_debt_milli', 'need_from_recent_strain_milli', 'need_from_recent_nap_milli'].reduce((a, k) => a + (n[k] || 0), 0);
    Object.assign(D(e.date), clean({ slp: mins(asleep), deep: mins(ss.total_slow_wave_sleep_time_milli), rem: mins(ss.total_rem_sleep_time_milli), lt: mins(ss.total_light_sleep_time_milli),
      aw: mins(ss.total_awake_time_milli), bed: mins(ss.total_in_bed_time_milli), sn: need ? mins(need) : null, sd: mins(n.need_from_sleep_debt_milli),
      snb: mins(n.baseline_milli), sns: n.need_from_recent_strain_milli != null || n.need_from_recent_nap_milli != null ? mins((n.need_from_recent_strain_milli || 0) + (n.need_from_recent_nap_milli || 0)) : null, // v1.81: sleep need parts for Sleep detail (naps fold into strain)
      sp: s.score.sleep_performance_percentage, se: r1(s.score.sleep_efficiency_percentage), sc: s.score.sleep_consistency_percentage, rr: r1(s.score.respiratory_rate), on: st.hm, off: e.hm,
      dst: ss.disturbance_count, cyc: ss.sleep_cycle_count })); // dst/cyc: for the recovery model
  }
  for (const c of cycles) {
    const st = local(c.start, c.timezone_offset, env), date = st.h >= 15 ? addDays(st.date, 1) : st.date; // a cycle starts at sleep onset; it belongs to the day you wake up
    cycleDate[c.id] = date;
    if (c.score_state === 'SCORED' && c.score) Object.assign(D(date), clean({ str: r1(c.score.strain), kb: c.score.kilojoule != null ? Math.round(c.score.kilojoule / 4.184) : null }));
    if (typeof c.step_count === 'number') D(date).stp = c.step_count;
  }
  for (const r of recs) {
    if (r.score_state !== 'SCORED' || !r.score) continue;
    const date = sleepDate[r.sleep_id] || cycleDate[r.cycle_id]; if (!date) continue;
    Object.assign(D(date), clean({ rec: r.score.recovery_score, hrv: r.score.hrv_rmssd_milli, /* full precision (recovery model); the app rounds for display */ rhr: r.score.resting_heart_rate, spo2: r1(r.score.spo2_percentage), skt: r1(r.score.skin_temp_celsius) }));
  }
  const acts = {};
  for (const w of wos) {
    if (w.score_state !== 'SCORED' || !w.score) continue;
    const st = local(w.start, w.timezone_offset, env), dur = Date.parse(w.end) - Date.parse(w.start), z = w.score.zone_durations || {};
    const a = clean({ id: w.id, n: title(w.sport_name), t: st.hm, min: r1(dur / 60000), str: r1(w.score.strain), kcal: w.score.kilojoule != null ? Math.round(w.score.kilojoule / 4.184) : null, ahr: w.score.average_heart_rate, mhr: w.score.max_heart_rate });
    if (dur > 0) a.z = ['zone_one_milli', 'zone_two_milli', 'zone_three_milli', 'zone_four_milli', 'zone_five_milli'].map(k => r1((z[k] || 0) / dur * 100));
    (acts[st.date] = acts[st.date] || []).push(a);
  }
  for (const d in days) if (d < from || d >= to) delete days[d];
  for (const d in acts) if (d < from || d >= to) delete acts[d];
  return { days, acts };
}

/* ---------- orbit-data repo ---------- */
async function ghReq(env, b, method, path, body) {
  b.take();
  return mfetch(b, 'gh', `https://api.github.com/repos/${env.GH_REPO}${path}`, { method, headers: { authorization: 'Bearer ' + env.GH_TOKEN, accept: 'application/vnd.github+json', 'user-agent': 'orbit-sync', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
}
async function writeMonth(env, b, ym, mutate, msg) { // read, change, write back; a concurrent commit (409/422) means read again
  const path = `orbit/dy/${ym}.json`, branch = env.GH_BRANCH || 'main';
  for (let attempt = 0; attempt < 3; attempt++) {
    const g = await ghReq(env, b, 'GET', `/contents/${path}?ref=${branch}`);
    let sha, data = { items: {} };
    if (g.status === 200) { const j = await g.json(); sha = j.sha;
      try { data = JSON.parse(b64dec(j.content)); } catch (e) { data = null; }
      if (!data || typeof data !== 'object') throw new Error(`${path} is unreadable; leaving it alone`); // never treat a bad read as an empty month: writing back would wipe it
      data.items = data.items || {}; }
    else if (g.status !== 404) throw new Error('GitHub read ' + g.status + (g.status === 401 || g.status === 403 ? ' (check GH_TOKEN can read and write orbit-data)' : ''));
    const before = JSON.stringify(data.items); mutate(data.items);
    if (JSON.stringify(data.items) === before) return false;
    const p = await ghReq(env, b, 'PUT', `/contents/${path}`, { message: msg, content: b64enc(JSON.stringify({ items: data.items })), branch, ...(sha ? { sha } : {}) });
    if (p.ok) return true;
    if (p.status !== 409 && p.status !== 422) throw new Error('GitHub write ' + p.status);
  }
  throw new Error('GitHub kept changing under us; will retry next run');
}
async function saveDays(env, b, days, acts, covered, msg) {
  const months = new Set([...Object.keys(days), ...covered].map(d => d.slice(0, 7)));
  let wrote = 0;
  for (const ym of [...months].sort()) {
    const ok = await writeMonth(env, b, ym, items => {
      for (const d in days) if (d.slice(0, 7) === ym) items[d] = { ...(items[d] || {}), ...days[d] };
      for (const d of covered) if (d.slice(0, 7) === ym) { // every workout of this day was fetched, so the day's list is replaced (keeps deletions in step)
        const list = (acts[d] || []).sort((a, x) => a.t < x.t ? -1 : 1);
        if (list.length) items[d] = { ...(items[d] || {}), acts: list }; else if (items[d]?.acts) { delete items[d].acts; if (!Object.keys(items[d]).length) delete items[d]; }
      }
    }, msg);
    if (ok) wrote++;
  }
  return wrote;
}

/* ---------- runs ---------- */
async function syncRecent(env, b) {
  const t = todayLocal(env), from = addDays(t, -3);
  const { days, acts } = await pullWhoop(env, b, from, addDays(t, 1));
  const covered = []; for (let d = from; d <= t; d = addDays(d, 1)) covered.push(d);
  return saveDays(env, b, days, acts, covered, `WHOOP sync ${t}`);
}
async function pollToday(env, b, st) { // today's cycle: steps and strain grow all day and WHOOP sends no event for them
  const t = todayLocal(env), cycles = await whoopList(env, b, '/v2/cycle', new Date(Date.parse(localMidnightISO(t, env)) - 36 * 3600e3).toISOString(), new Date().toISOString());
  let vals = null;
  for (const c of cycles) {
    const st0 = local(c.start, c.timezone_offset, env), date = st0.h >= 15 ? addDays(st0.date, 1) : st0.date; if (date !== t) continue;
    vals = clean({ stp: typeof c.step_count === 'number' ? c.step_count : null, str: c.score_state === 'SCORED' && c.score ? r1(c.score.strain) : null, kb: c.score_state === 'SCORED' && c.score?.kilojoule != null ? Math.round(c.score.kilojoule / 4.184) : null });
  }
  if (!vals || !Object.keys(vals).length) return false;
  const key = JSON.stringify([t, vals]); if (st.today === key) return false; // unchanged since the last look: no GitHub calls
  const wrote = await writeMonth(env, b, t.slice(0, 7), items => { items[t] = { ...(items[t] || {}), ...vals }; }, `WHOOP today ${t}`);
  st.today = key; return wrote; // st.today may not be saved (see BEAT); writeMonth skips identical content, so a lost key costs one GitHub read
}
async function backfillStep(env, b, st) {
  let done = 0;
  while (st.bf && !st.bf.done && b.left() > 22) { // one month needs roughly 8 WHOOP requests and 2 GitHub ones
    const ym = st.bf.next, first = ym + '-01', nextYm = (() => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`; })();
    const lastDay = addDays(nextYm + '-01', -1), today = todayLocal(env);
    if (first > today) { st.bf.done = true; break; }
    const { days, acts } = await pullWhoop(env, b, first, nextYm + '-01');
    const covered = []; for (let d = first; d <= lastDay && d <= today; d = addDays(d, 1)) covered.push(d);
    await saveDays(env, b, days, acts, covered, `WHOOP history ${ym}`);
    st.bf.next = nextYm; done++;
    if (nextYm + '-01' > today) st.bf.done = true;
  }
  return done;
}
const KIND = { sleep: 'sleep', recovery: 'recovery', workout: 'workout' };
async function run(env, { force, hook, at, kind } = {}) {
  const st = await getJ(env, 'status') || {}, b = budget(), sig0 = sig(st); b.hook = !!hook;
  if (!(await env.ORBIT_KV.get('tok'))) return { ok: false, msg: 'WHOOP not connected' };
  const now = at || Date.now(), slot = hook ? null : fullSlot(now, env); // scheduled runs carry their round scheduled time
  const dirty = hook ? null : await env.ORBIT_KV.get('dirty'), due = force || dirty || !st.lastSync || (slot && st.fullSlot !== slot) || now - st.lastSync > 3.25 * 3600e3; // fixed times; the fallback only if a slot was missed
  const out = { ok: true }, what = hook ? (KIND[kind] || 'WHOOP update') : due ? 'full check' : 'steps and strain';
  try {
    if (due) {
      out.wrote = await syncRecent(env, b); st.today = null; if (dirty || hook) { await env.ORBIT_KV.delete('dirty'); b.kv++; }
      if (hook) st.hookAt = Date.now(); else { st.lastSync = st.todayAt = now; if (slot) st.fullSlot = slot; } // a notification sync doesn't move the shown (round) times
      logEv(st, { k: hook ? 'notify' : 'full', w: what, ch: out.wrote > 0, rq: b.used });
      if (out.wrote > 0) { st.dataAt = Date.now(); st.dataWhat = what; }
    }
    else { // every run looks at today's steps and strain (WHOOP sends no event for them)
      out.today = await pollToday(env, b, st); st.todayAt = now;
      if (out.today) { logEv(st, { k: 'steps', w: what, ch: true, rq: b.used }); st.dataAt = Date.now(); st.dataWhat = what; }
    }
    if (!hook && st.bf && !st.bf.done && b.left() > 22) { out.months = await backfillStep(env, b, st); if (out.months) logEv(st, { k: 'history', w: `${out.months} month${out.months === 1 ? '' : 's'} of history`, ch: true, rq: b.used }); }
    st.lastError = null;
  } catch (e) { st.lastError = String(e.message || e); st.errAt = Date.now(); out.ok = false; out.error = st.lastError; logEv(st, { k: 'error', w: st.lastError }); if (hook) { await env.ORBIT_KV.put('dirty', '1'); b.kv++; } }
  if (b.kv === 0 && !mustSave(sig0, st, now, force || hook)) { out.requests = b.used; out.saved = false; return out; } // nothing that matters changed: skip the KV write (counters for this run are dropped)
  // today's usage against the free limits; counts saved runs
  st.savedAt = now; const day = todayLocal(env); if (!st.use || st.use.day !== day) st.use = { day, whoop: 0, gh: 0, kv: 0, runs: 0, hooks: 0 };
  const u = st.use; u.whoop += b.net.whoop?.n || 0; u.gh += b.net.gh?.n || 0; u.kv += b.kv + 1 + (hook ? 1 : 0); if (hook) u.hooks++; else u.runs++; // +1 this status write, +1 the notification's flag
  st.net = st.net || {}; for (const k in b.net) st.net[k] = { ...b.net[k], at: Date.now() }; if (b.ghRate) st.ghRate = b.ghRate;
  out.requests = b.used; await putJ(env, 'status', st); return out;
}

/* ---------- Garmin (Personal API) → orbit-data/orbit/garmin/raw/YYYY-MM-DD.json ----------
   Same raw files the old GitHub Action (scripts/garmin_sync.py) wrote: one per day, the API responses as they come,
   keys sorted. Not mapped into orbit/dy yet (calibration against WHOOP first).
   Each run pulls today and yesterday (and the day before at hh:00 for hh % 3 == 0, since sleep and HRV can firm up late),
   newest first so today always lands inside the request budget. A day is written to GitHub only when its content changed
   (hash kept in KV), so a quiet run costs Garmin calls only.
   Settings: secret GARMIN_PERSONAL_API_KEY; a second Cron Trigger, every 10 minutes. */
const GARMIN = 'https://personal.connectapi.garmin.com';
const TOK_DAY = 4; // new Garmin tokens a day at most (v1.129)
const GARMIN_TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
async function garminToken(env, b, gs) {
  const now = Date.now() / 1000;
  if (gs.tok && gs.tok.exp - now > 3600) return gs.tok.t; // reuse until an hour before expiry, as the official client does
  /* v1.129: the token endpoint has its own limit (100, window not published) and Garmin has blocked keys that went far past it
     with no way back, so new tokens are rationed: at most TOK_DAY a day (one is normal: tokens last 24 h) and none for an hour
     after a refusal. While the old token still works it is used instead. */
  const old = gs.tok && gs.tok.exp - now > 60 ? gs.tok.t : null, day = todayLocal(env);
  if (!gs.tn || gs.tn.d !== day) gs.tn = { d: day, n: 0 };
  if (gs.tokWait && Date.now() < gs.tokWait) { if (old) return old; throw new Error('Garmin refused the key; the next try is after ' + new Date(gs.tokWait).toISOString().slice(11, 16) + ' UTC'); }
  if (gs.tn.n >= TOK_DAY) { if (old) return old; throw new Error(`Garmin token already asked for ${TOK_DAY} times today; waiting for tomorrow so the key isn't blocked`); }
  gs.tn.n++; b.take();
  const r = await mfetch(b, 'garmin', GARMIN + GARMIN_TOKEN_PATH, { method: 'POST', headers: { accept: '*/*', authorization: 'ApiKey ' + String(env.GARMIN_PERSONAL_API_KEY).trim() } });
  const t = (await r.text()).trim();
  if (!r.ok) { gs.tokWait = Date.now() + 3600e3; if (old) return old; throw new Error('Garmin key refused (' + r.status + '). Check GARMIN_PERSONAL_API_KEY.'); }
  gs.tokWait = null;
  let exp; try { const p = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); exp = +JSON.parse(atob(p + '='.repeat((4 - p.length % 4) % 4))).exp; } catch (e) { }
  if (!Number.isFinite(exp)) throw new Error('Garmin token had no expiry');
  gs.tok = { t, exp }; return t;
}
async function gget(b, tok, path, params) {
  b.take();
  const q = params ? '?' + new URLSearchParams(params) : '';
  const r = await mfetch(b, 'garmin', GARMIN + path + q, { headers: { accept: 'application/json', authorization: 'Bearer ' + tok } });
  const body = await r.text();
  if (!r.ok) return { _error: `${r.status} GET ${GARMIN + path}: ${body}`.slice(0, 500) };
  if (!body) return null;
  try { return JSON.parse(body); } catch (e) { return { _error: 'bad JSON from ' + path }; }
}
async function garminDay(b, tok, d) { // the same calls, in the same shape, as garmin_sync.py's pull_day
  const out = {
    summary: await gget(b, tok, '/usersummary-service/v2/dailysummaries', { startDate: d, endDate: d }),
    sleep: await gget(b, tok, '/sleep-service/sleep/dailySleep', { date: d }),
    hrv: await gget(b, tok, `/hrv-service/hrv/${d}`),
    body_battery: await gget(b, tok, '/wellness-service/wellness/bodyBattery/reports/daily', { startDate: d, endDate: d }),
    stress: await gget(b, tok, `/usersummary-service/stats/stress/daily/${d}/${d}`),
    heart_rate: await gget(b, tok, '/wellness-service/wellness/dailyHeartRate', { date: d }),
    spo2: await gget(b, tok, `/wellness-service/wellness/daily/spo2acclimation/${d}`),
    weight: await gget(b, tok, `/weight-service/weight/range/${d}/${d}`, { includeAll: 'true' }),
  };
  const acts = await gget(b, tok, '/activitylist-service/activities/search/activities', { start: 0, limit: 50, startDate: d, endDate: d });
  const details = [];
  if (Array.isArray(acts)) for (const a of acts) if (a && a.activityId != null) details.push(await gget(b, tok, `/activity-service/activity/${a.activityId}`));
  out.activities = acts; out.activity_details = details;
  return out;
}
const sortKeys = v => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v;
const garminEmpty = day => !(day.summary && typeof day.summary === 'object' && Array.isArray(day.summary.data) && day.summary.data.length) && !(Array.isArray(day.activities) && day.activities.length);
async function sha256(s) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(x => x.toString(16).padStart(2, '0')).join(''); }
async function writeRaw(env, b, d, content) { // read for the sha, skip if identical, write; a concurrent commit (409/422) means read again
  const path = `orbit/garmin/raw/${d}.json`, branch = env.GH_BRANCH || 'main';
  for (let attempt = 0; attempt < 3; attempt++) {
    const g = await ghReq(env, b, 'GET', `/contents/${path}?ref=${branch}`); let sha;
    if (g.status === 200) { const j = await g.json(); sha = j.sha; try { if (b64dec(j.content) === content) return false; } catch (e) { } }
    else if (g.status !== 404) throw new Error('GitHub read ' + g.status);
    const p = await ghReq(env, b, 'PUT', `/contents/${path}`, { message: `Garmin sync ${d}`, content: b64enc(content), branch, ...(sha ? { sha } : {}) });
    if (p.ok) return true;
    if (p.status !== 409 && p.status !== 422) throw new Error('GitHub write ' + p.status);
  }
  throw new Error('GitHub kept changing under us; will retry next run');
}
async function garminRun(env, { force, at, qa, max, gs: gsIn, sig0: s0 } = {}) {
  if (!env.GARMIN_PERSONAL_API_KEY) return { ok: false, msg: 'GARMIN_PERSONAL_API_KEY not set' };
  const gs = gsIn || await getJ(env, 'garmin') || {}, b = budget(max), now = at || Date.now(), out = { ok: true, wrote: [] }, sig0 = s0 ?? sig(gs);
  gs.h = gs.h || {};
  const t = todayLocal(env), l = local(new Date(now).toISOString(), null, env), deep = force || (l.h % 3 === 0 && +l.hm.slice(3) < 10);
  const days = [t, addDays(t, -1)], gq = {}, cap = {}; if (deep) days.push(addDays(t, -2));
  try {
    const tok = await garminToken(env, b, gs), seen = [];
    for (const d of days) {
      if (b.left() < 16) break; // a day needs ~10 Garmin calls plus 2 GitHub ones, and its month in orbit/dy 2 more; the rest waits for the next run
      const day = await garminDay(b, tok, d);
      if (Array.isArray(day.activities) && d >= addDays(t, -1)) { seen.push(...actIds(day.activities)); seen.n = (seen.n || 0) + 1; }
      if (Object.values(day).some(v => v && v._error && /^401 /.test(v._error))) { gs.tok = null; throw new Error('Garmin token rejected; a new one is fetched next run'); }
      const errs = Object.entries(day).filter(([, v]) => v && v._error).map(([k, v]) => k + ': ' + v._error.slice(0, 200));
      if (errs.length) (out.errors = out.errors || {})[d] = errs;
      if (garminEmpty(day)) { if (errs.length && !out.blocked) out.blocked = `${d} ${errs[0]}`; continue; } // no data and errors: report it, don't pass it off as an empty day
      const content = JSON.stringify(sortKeys(day), null, 1), h = await sha256(content);
      if (gs.h[d] === h) continue;
      await writeRaw(env, b, d, content); out.wrote.push(d);
      gq[d] = { g: GARMIN_M.gmap(day), h }; // v1.124: Orbit's compact day (orbit/dy …g), written below; the app rebuilds WHOOP's scores from it after 13 Dec
    }
    for (const ym of [...new Set(Object.keys(gq).map(d => d.slice(0, 7)))].sort()) { // one orbit/dy write per month; a day's hash is kept only once its g is in, so a missed write is redone next run
      if (b.left() < 2) break;
      const ds = Object.keys(gq).filter(d => d.slice(0, 7) === ym);
      await writeMonth(env, b, ym, items => { for (const d of ds) { const x = { ...(items[d] || {}) }; if (gq[d].g) x.g = gq[d].g; else delete x.g; if (Object.keys(x).length) items[d] = x; else delete items[d]; } cap[ym] = items; }, `Garmin ${ds.sort().join(', ')}`);
      for (const d of ds) gs.h[d] = gq[d].h;
    }
    try { await notifyStep(env, b, gs, { t, gq: Object.fromEntries(Object.entries(gq).filter(([d]) => gs.h[d] === gq[d].h)), cap, now }); } // v1.131: push notifications; a problem here never fails the sync
    catch (e) { gs.pn = { ...(gs.pn || {}), err: String(e.message || e).slice(0, 200), errAt: Date.now() }; }
    if (!qa && seen.n === 2) gs.qa = [...new Set(seen)].sort(); // v1.128: activities the quick check has seen, so it doesn't start this run again
    for (const d in gs.h) if (d < addDays(t, -7)) delete gs.h[d];
    if (out.blocked) { gs.err = out.error = out.blocked; gs.errAt = Date.now(); out.ok = false; delete out.blocked; } else gs.err = null;
  } catch (e) { gs.err = String(e.message || e); gs.errAt = Date.now(); out.ok = false; out.error = gs.err; }
  if (qa) gs.qa = qa; // even after a failure, so the minute check can't loop; the */10 run retries
  gs.at = now; if (out.wrote.length) gs.dataAt = Date.now();
  gs.net = b.net.garmin ? { ...b.net.garmin, at: Date.now() } : gs.net;
  out.requests = b.used;
  if (!mustSave(sig0, gs, now, force)) { out.saved = false; return out; } // day hashes are only a shortcut: writeRaw compares with GitHub anyway
  gs.savedAt = now; const day = todayLocal(env); if (!gs.use || gs.use.day !== day) gs.use = { day, kv: 0 }; gs.use.kv++;
  await putJ(env, 'garmin', gs); return out;
}
/* v1.128: new activities within a minute. Garmin's Personal API can't push, so a third Cron Trigger (* * * * *) asks for
   the activity list of yesterday and today (1 Garmin call) and starts a normal run only when an activity id appears that
   the last run hasn't seen (gs.qa). A quiet check writes nothing (KV only when the token renews), so ~1,440 small calls
   a day and no GitHub or KV traffic. Minutes the 10-minute full run covers are skipped. The id list is stored after any run it
   starts, even a failed one, so a Garmin or GitHub problem can't make it rerun every minute: the 10-minute run retries. */
const actIds = list => (Array.isArray(list) ? list : []).filter(a => a && a.activityId != null).map(a => String(a.activityId));
async function garminQuick(env, { at } = {}) {
  if (!env.GARMIN_PERSONAL_API_KEY) return { ok: false, msg: 'GARMIN_PERSONAL_API_KEY not set' };
  const now = at || Date.now();
  if (new Date(now).getUTCMinutes() % 10 === 0) return { ok: true, skipped: 'full run this minute' };
  const gs = await getJ(env, 'garmin') || {}, b = budget(), t = todayLocal(env), sig0 = sig(gs);
  if (gs.qWait && now < gs.qWait) return { ok: true, skipped: 'Garmin pushed back; waiting' }; // v1.129
  const keep = () => JSON.stringify([gs.tok, gs.tn, gs.tokWait, gs.qWait]), k0 = keep(); // what must be saved if it changes (token, token count, waits)
  const save = async () => { if (keep() !== k0) { await putJ(env, 'garmin', gs); return true; } return false; };
  let list;
  try {
    const tok = await garminToken(env, b, gs);
    list = await gget(b, tok, '/activitylist-service/activities/search/activities', { start: 0, limit: 50, startDate: addDays(t, -1), endDate: t });
  } catch (e) { await save(); return { ok: false, error: String(e.message || e) }; }
  if (list && list._error) { // 401: a new token next time; 403/429 or a server error: no more checks for 30 min (the 10-minute run carries on)
    if (/^401 /.test(list._error)) gs.tok = null; else gs.qWait = now + 30 * 60e3;
    await save(); return { ok: false, error: list._error.slice(0, 200), requests: b.used };
  }
  const ids = actIds(list).sort(), known = new Set(gs.qa || []), fresh = ids.filter(id => !known.has(id));
  if (!fresh.length) { await save(); return { ok: true, fresh: 0, requests: b.used }; }
  // the run carries on with this copy (KV allows one write a second per key, so no save here); one invocation may make
  // 50 outside calls with KV counted: this check's calls, its KV read, the run's KV write and spares come off the run's 45
  const r = await garminRun(env, { at: now, qa: ids, max: BUDGET - b.used - 3, gs, sig0 });
  return { ...r, fresh: fresh.length, quick: b.used };
}

/* ---------- WHOOP webhook: verify, then sync straight away (the flag lets the next scheduled run retry if this one fails) ---------- */
async function webhook(env, req, ctx) {
  const raw = await req.text(), sig = req.headers.get('x-whoop-signature'), ts = req.headers.get('x-whoop-signature-timestamp');
  if (!sig || !ts) return text('missing signature', 401);
  if (!(Math.abs(Date.now() - +ts) < 5 * 60e3)) return text('stale signature', 401); // a captured request can't be replayed later to burn the KV budget
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.WHOOP_CLIENT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(ts + raw)));
  const want = btoa(String.fromCharCode(...mac));
  if (want !== sig) return text('bad signature', 401);
  await env.ORBIT_KV.put('dirty', '1');
  let kind = null; try { kind = String(JSON.parse(raw).type || '').split('.')[0]; } catch (e) { } // "sleep.updated" → sleep
  ctx.waitUntil(run(env, { force: true, hook: true, kind }));
  return text('ok');
}

/* ---------- Apple Health (from the iPhone Shortcut) ---------- */
const num = s => s.trim() === '' ? NaN : Number(s.replace(/[,\s]|kcal|kJ|kg|dB(ASPL)?|steps?|min/gi, '')); // Shortcuts may send "9,421" or "95.6 kg"
function headphones(raw) { // "level,start,end" per sample (ISO dates) → time-weighted energy average in dB and minutes listened
  const rows = (Array.isArray(raw) ? raw : String(raw).split(/[\n|;]+/)).map(x => String(x).split(',').map(t => t.trim()));
  let e = 0, sec = 0;
  for (const [v, a, b] of rows) { const L = Number(v), d = (Date.parse(b) - Date.parse(a)) / 1000; if (!Number.isFinite(L) || !(d > 0) || d > 86400) continue; e += d * 10 ** (L / 10); sec += d; }
  return sec >= 60 ? { hp: 10 * Math.log10(e / sec), hpm: sec / 60 } : {};
}
/* Health Auto Export (REST API automation, JSON): data.metrics[] = { name, units, data: [{ qty, date: 'yyyy-MM-dd HH:mm:ss Z' }] }.
   Meant for Summarize Data on with Time Grouping Day (one total per day); unsummarised samples also add up right.
   Names are matched loosely ("weight_&_body_mass", "Dietary Energy"). Headphones: the day's level as given (or the energy
   average of the samples); minutes listened aren't in this format, so hpm only comes from the Shortcut or an export. */
const HAE = { stepcount: 'stpi', dietaryenergy: 'kcal', protein: 'p', carbohydrates: 'c', totalfat: 'f', weightbodymass: 'wt', bodymass: 'wt', weight: 'wt', headphoneaudioexposure: 'hp' };
function fromHae(metrics) {
  const days = {}, wtAt = {}, hp = {};
  for (const m of metrics) {
    const k = HAE[String(m?.name || '').toLowerCase().replace(/[^a-z]/g, '')], u = String(m?.units || '').toLowerCase();
    if (!k || !Array.isArray(m.data)) continue;
    for (const pt of m.data) {
      const at = String(pt?.date || pt?.startDate || ''), date = at.slice(0, 10), q = Number(pt?.qty ?? pt?.Avg);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(q)) continue;
      const o = days[date] = days[date] || {};
      if (k === 'hp') (hp[date] = hp[date] || []).push(q);
      else if (k === 'wt') { if (!(wtAt[date] >= at)) { wtAt[date] = at; o.wt = /^lb/.test(u) ? q * 0.45359237 : q; } } // the day's last reading
      else if (k === 'kcal') o.kcal = (o.kcal || 0) + (u === 'kj' ? q / 4.184 : u === 'j' ? q / 4184 : q);
      else o[k] = (o[k] || 0) + (u === 'mg' ? q / 1000 : q);
    }
  }
  for (const d in hp) days[d].hp = 10 * Math.log10(hp[d].reduce((a, v) => a + 10 ** (v / 10), 0) / hp[d].length);
  return days;
}
const HEALTH_KEYS = { kcal: 0, p: 0, c: 0, f: 0, wt: 2, stpi: 0, hp: 1, hpm: 0 }; // key → decimals kept
async function health(env, req) {
  let body; try { body = await req.json(); } catch (e) { return text('Send JSON', 400); }
  const days = {}, put = (date, o) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const kj = typeof o.kj === 'string' ? num(o.kj) : o.kj; // Health in kilojoules: converted here
    if (o.kcal == null && Number.isFinite(kj)) o = { ...o, kcal: kj / 4.184 };
    if (o.hp == null && o.hpraw) o = { ...o, ...headphones(o.hpraw) };
    for (const k in HEALTH_KEYS) { const v = typeof o[k] === 'string' ? num(o[k]) : o[k]; if (typeof v === 'number' && Number.isFinite(v) && v > 0) { const p = 10 ** HEALTH_KEYS[k]; (days[date] = days[date] || {})[k] = Math.round(v * p) / p; } }
  };
  const hae = Array.isArray(body?.data?.metrics);
  if (hae) { const dd = fromHae(body.data.metrics); for (const d in dd) put(d, dd[d]); }
  else if (body && body.days && typeof body.days === 'object') for (const d in body.days) put(d, body.days[d] || {});
  else put(String(body.date || todayLocal(env)).slice(0, 10), body || {});
  if (!Object.keys(days).length && hae) return json({ ok: true, days: 0 }); // nothing new since the last run is fine
  if (!Object.keys(days).length) return text('No recognised values. Keys: ' + Object.keys(HEALTH_KEYS).join(', ') + ', kj, hpraw', 400);
  const b = budget(), wrote = await saveDays(env, b, days, {}, [], 'Apple Health ' + Object.keys(days).sort().pop());
  // its own key (hlog), so it can't race the cron's status write; one KV write per post, as before
  const hl = await getJ(env, 'hlog') || {}, day = todayLocal(env); if (hl.day !== day) { hl.day = day; hl.n = 0; hl.kv = 0; hl.gh = 0; }
  hl.n++; hl.kv++; hl.gh += b.net.gh?.n || 0; hl.at = Date.now(); if (wrote) hl.dataAt = hl.at; if (b.net.gh) hl.net = { ...b.net.gh, at: hl.at }; if (b.ghRate) hl.ghRate = b.ghRate;
  logEv(hl, { k: 'health', w: `Apple Health, ${Object.keys(days).length} day${Object.keys(days).length === 1 ? '' : 's'}`, ch: wrote > 0, rq: b.used }, 10);
  await putJ(env, 'hlog', hl);
  return json({ ok: true, days: Object.keys(days).length });
}

/* ---------- status page ---------- */
const ago = t => { if (!t) return 'never'; const s = (Date.now() - t) / 1000; return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
function page(h1, body) { return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orbit sync</title><style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;background:#0a0c0f;color:#e8ebef;margin:0;padding:28px 20px;max-width:560px}h1{font-size:22px;margin:0 0 12px}a{color:#b388ff}p,li{color:#a5adb8}b{color:#e8ebef}</style><h1>${h1}</h1>${body}`; }
async function status(env) {
  const st = await getJ(env, 'status') || {}, hl = await getJ(env, 'hlog') || {}, h = hl.at || +(await env.ORBIT_KV.get('healthAt')) || null; // healthAt: before v1.29
  return { st, hl, conn: !!(await env.ORBIT_KV.get('tok')), checked: Math.max(st.lastSync || 0, st.todayAt || 0) || null, healthAt: h };
}
async function statusJson(env) { // no secrets: connection state, times and the last problem
  const { st, hl, conn, checked, healthAt } = await status(env);
  const o = { v: 2, whoop: { connected: conn, checkedAt: checked, error: st.lastError || null, errAt: st.lastError ? st.errAt || null : null, history: !st.bf ? null : st.bf.done ? 'complete' : st.bf.next, dataAt: st.dataAt || null, dataWhat: st.dataWhat || null, ended: whoopEnded(env) ? (env.WHOOP_END || WHOOP_END) : null }, health: { at: healthAt, dataAt: hl.dataAt || null } };
  const g = await getJ(env, 'garmin'), gk = g?.use && g.use.day === (st.use || {}).day ? g.use.kv : 0;
  const u = st.use || {}, same = hl.day && hl.day === u.day, ghr = [st.ghRate, hl.ghRate].filter(Boolean).sort((a, x) => x.at - a.at)[0] || null;
  o.usage = { day: u.day || hl.day || null, whoop: u.whoop || 0, whoopLimit: 10000, kv: (u.kv || 0) + gk + (same ? hl.kv || 0 : 0), kvLimit: 1000, gh: (u.gh || 0) + (same ? hl.gh || 0 : 0), runs: u.runs || 0, hooks: u.hooks || 0, health: same ? hl.n || 0 : 0, ghLeft: ghr ? ghr.left : null, ghLimit: ghr ? ghr.limit : null, ghReset: ghr ? ghr.reset : null };
  const gh = [st.net?.gh, hl.net].filter(Boolean).sort((a, x) => x.at - a.at)[0] || null;
  o.net = { whoop: st.net?.whoop || null, gh }; // the latest run's totals per service
  o.log = [...(st.log || []), ...(hl.log || [])].sort((a, x) => x.t - a.t).slice(0, 20);
  o.garmin = g ? { checkedAt: g.at || null, dataAt: g.dataAt || null, error: g.err || null, errAt: g.err ? g.errAt || null : null } : null;
  o.push = g?.pn ? { last: g.pn.last || null, error: g.pn.err || null, errAt: g.pn.err ? g.pn.errAt || null : null } : null; // v1.131
  return new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });
}
async function garminLine(env) { const g = await getJ(env, 'garmin'); return g ? `<li>Garmin: <b>checked ${ago(g.at)}${g.dataAt ? ', new data ' + ago(g.dataAt) : ''}</b>${g.err ? ' · problem: ' + g.err.replace(/</g, '&lt;') : ''}</li>` : ''; }
async function statusPage(env) {
  const { st, conn, checked, healthAt } = await status(env);
  return html(page('Orbit sync', `<ul><li>WHOOP: <b>${conn ? 'connected' : 'not connected'}</b></li><li>Last sync: <b>${ago(checked)}</b></li>
    ${await garminLine(env)}<li>Apple Health: <b>${healthAt ? 'last received ' + ago(healthAt) : 'nothing received yet'}</b></li>
    <li>History: <b>${!st.bf ? 'not started' : st.bf.done ? 'complete' : 'filling in, next ' + st.bf.next}</b></li>
    ${st.lastError ? `<li>Last problem (${ago(st.errAt)}): <b>${st.lastError.replace(/</g, '&lt;')}</b></li>` : ''}</ul>`));
}

/* ---------- v1.131 push notifications: Recovery each morning and each new Garmin activity, to Orbit on the phone ----------
   Web push from this Worker, the way command-centre does it (worker/src/webpush.ts there): VAPID (RFC 8292) and payload
   encryption (RFC 8291, aes128gcm) on WebCrypto, no library. The key pair is made on first use and kept in KV `push` with
   the subscriptions (one per device; a 404/410 from the push service removes one). The phone subscribes from Data →
   Notifications with SYNC_KEY. What has been sent is kept in the Garmin state (gs.pn): the day Recovery went out and the
   activity ids already announced, so a run only notifies what is new. The first run after setup only records what is
   there, so nothing old is announced. Cost: KV writes only on subscribe/unsubscribe and when a subscription dies; a run
   with something new reads the push doc (1 KV read) and 2 to 4 GitHub files for the numbers, and sends 1 request a device. */
const te8 = new TextEncoder();
const b64uEnc = b => { const u = b instanceof Uint8Array ? b : new Uint8Array(b); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const b64uDec = s => { const t = s.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(t + '='.repeat((4 - t.length % 4) % 4)), c => c.charCodeAt(0)); };
const cat8 = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function pushDoc(env, make) {
  let d = await getJ(env, 'push');
  if (!d?.v && make) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    d = { ...(d || {}), v: { publicKey: b64uEnc(await crypto.subtle.exportKey('raw', kp.publicKey)), privateJwk: await crypto.subtle.exportKey('jwk', kp.privateKey) }, subs: d?.subs || [] };
    await putJ(env, 'push', d);
  }
  return d;
}
async function vapidAuth(v, endpoint, nowS) {
  const head = b64uEnc(te8.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), body = b64uEnc(te8.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowS + 12 * 3600, sub: 'https://bigyellowboi.github.io/orbit/' })));
  const { key_ops, ...jwk } = v.privateJwk, key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te8.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64uEnc(sig)}, k=${v.publicKey}`;
}
async function hkdf8(salt, ikm, info, n) { const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']); return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, n * 8)); }
async function pushEncrypt(p256dh, auth, plain, salt = crypto.getRandomValues(new Uint8Array(16))) { // body: salt | record size | key length | sender key | ciphertext
  const ua = b64uDec(p256dh), as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey)), uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf8(b64uDec(auth), shared, cat8(te8.encode('WebPush: info\0'), ua, asPub), 32);
  const cek = await hkdf8(salt, ikm, te8.encode('Content-Encoding: aes128gcm\0'), 16), nonce = await hkdf8(salt, ikm, te8.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat8(plain, new Uint8Array([2]))));
  const head = new Uint8Array(86); head.set(salt, 0); new DataView(head.buffer).setUint32(16, 4096); head[20] = 65; head.set(asPub, 21);
  return cat8(head, ct);
}
async function sendPush(b, v, sub, msg, now = Date.now()) {
  try {
    b.take();
    const r = await mfetch(b, 'push', sub.endpoint, { method: 'POST', body: await pushEncrypt(sub.p256dh, sub.auth, te8.encode(JSON.stringify(msg))), headers: {
      authorization: await vapidAuth(v, sub.endpoint, Math.floor(now / 1000)), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream',
      ttl: '21600', urgency: 'normal', ...(msg.tag ? { topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}) } });
    if (r.ok) return { ok: true };
    return { ok: false, gone: r.status === 404 || r.status === 410, error: `HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 120)}`.trim() };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 160) }; }
}
async function pushAll(env, b, doc, msgs, now) { // msgs: [{kind, title, body, tag, url}]; returns devices reached
  let sent = 0, dead = false; const errs = [];
  for (const s of doc.subs || []) for (const m of msgs) {
    if (m.kind && s.k && s.k[m.kind] === false) continue;
    if (b.left() < 1) { errs.push('request budget'); break; }
    const r = await sendPush(b, doc.v, s, m, now);
    if (r.ok) sent++; else if (r.gone) { s.gone = true; dead = true; break; } else errs.push(`${s.name || 'device'}: ${r.error}`);
  }
  if (dead) { doc.subs = doc.subs.filter(s => !s.gone); await putJ(env, 'push', doc); }
  return { sent, errs };
}
const corsH = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'cache-control': 'no-store' };
const cj = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...corsH } });
async function pushRoute(env, req, url, authed) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsH });
  const p = url.pathname;
  if (p === '/push/key' && req.method === 'GET') return cj({ key: (await pushDoc(env, true)).v.publicKey });
  if (req.method !== 'POST') return cj({ error: 'Not found' }, 404);
  let body = {}; try { body = JSON.parse(await req.text()); } catch (e) { return cj({ error: 'bad body' }, 400); }
  const subOf = x => { const e = x?.endpoint, k = x?.keys || {}; return typeof e === 'string' && /^https:\/\//.test(e) && e.length < 1000 && /^[A-Za-z0-9_-]{80,100}$/.test(k.p256dh || '') && /^[A-Za-z0-9_-]{16,32}$/.test(k.auth || '') ? { endpoint: e, p256dh: k.p256dh, auth: k.auth } : null; };
  if (p === '/push/resubscribe') { // from the service worker when the browser swaps a subscription: the old endpoint stands in for the key
    const doc = await pushDoc(env, false), s = doc?.subs?.find(x => x.endpoint === body.old), n = subOf(body.sub);
    if (!s || !n) return cj({ error: 'unknown subscription' }, 404);
    Object.assign(s, n, { at: Date.now() }); await putJ(env, 'push', doc); return cj({ ok: true });
  }
  if (!authed) return cj({ error: 'Wrong or missing sync key.' }, 403);
  const dev = typeof body.device === 'string' ? body.device.slice(0, 64) : ''; if (!dev) return cj({ error: 'device id missing' }, 400);
  const doc = await pushDoc(env, true);
  if (p === '/push/subscribe') {
    const n = subOf(body.sub); if (!n) return cj({ error: 'This phone gave an unusable subscription. Try again.' }, 400);
    const k = { rec: body.kinds?.rec !== false, act: body.kinds?.act !== false };
    doc.subs = [...(doc.subs || []).filter(x => x.id !== dev && x.endpoint !== n.endpoint), { id: dev, name: String(body.name || '').slice(0, 60), ...n, k, at: Date.now() }];
    await putJ(env, 'push', doc); return cj({ ok: true, n: doc.subs.length });
  }
  if (p === '/push/unsubscribe') { doc.subs = (doc.subs || []).filter(x => x.id !== dev); await putJ(env, 'push', doc); return cj({ ok: true }); }
  if (p === '/push/test') {
    const s = (doc.subs || []).find(x => x.id === dev); if (!s) return cj({ error: 'This phone isn’t subscribed.' }, 404);
    const r = await pushAll(env, budget(5), { ...doc, subs: [s] }, [{ title: 'Test notification', body: 'Recovery and workouts will arrive like this.', tag: 'test', url: './' }]);
    return r.sent ? cj({ ok: true }) : cj({ error: r.errs[0] || 'The push service refused it.' }, 502);
  }
  return cj({ error: 'Not found' }, 404);
}
/* After a Garmin run: Recovery for today once it can be worked out (sleep and HRV in), and each activity id not announced
   yet (today and yesterday). Numbers are the app's own: the same gfill over the last two months, as /widget does. */
const NOTE_AGE = 180; // v1.135: minutes after an activity ends that it is still news
const actLine = a => [a.str != null ? `Strain ${Number(a.str).toFixed(1)}` : null, a.min ? `${Math.round(a.min)} min` : null, a.kcal ? `${a.kcal} kcal` : null, a.ahr ? `avg ${a.ahr} bpm` : null].filter(Boolean).join(' · ');
/* v1.147: only what the workout log takes is announced (LIFT_RE, CARDIO_RE and whoopCardio in src/engine.js; keep in step):
   lifting, Stairmaster, treadmill, and a run that starts within 20 min of lifting ending. Swims, rides, walks and the rest are not. */
function isWorkout(a, acts) {
  if (!a) return false;
  const s = x => `${x.k || ''} ${x.n || ''}`, lift = x => /weight|strength|lift|function/i.test(s(x)), at = x => { const m = /^(\d\d):(\d\d)$/.exec(x.t || ''); return m ? +m[1] * 60 + +m[2] : null; };
  if (/walk|hik/i.test(s(a))) return false;
  if (lift(a) || /stair|climb|tread/i.test(s(a))) return true;
  return /run/i.test(s(a)) && at(a) != null && acts.some(x => lift(x) && at(x) != null && at(a) >= at(x) + (x.min || 0) - 10 && at(a) <= at(x) + (x.min || 0) + 20);
}
async function notifyStep(env, b, gs, { t, gq, cap, now }) {
  const y = addDays(t, -1), pn = gs.pn ? { ...gs.pn } : null, months = { ...Object.fromEntries(Object.entries(cap).map(([k, v]) => ['dy' + k, v])) };
  if (!pn?.pend && !gq[t] && !gq[y]) return;
  const month = async (kind, ym) => { const k = kind + ym; if (!(k in months)) months[k] = (await readFile(env, b, `orbit/${kind}/${ym}.json`))?.items || {}; return months[k]; };
  const gOf = async d => gq[d]?.g || (pn?.pend ? (await month('dy', d.slice(0, 7)))[d]?.g : null) || null;
  const gt = await gOf(t), gy = await gOf(y) || (!pn ? (await month('dy', y.slice(0, 7)))[y]?.g : null), ids = [...(gy?.acts || []), ...(gt?.acts || [])].map(a => a.id);
  /* v1.135: announce only activities that are worth a ping now: workouts (isWorkout, v1.147), and ended in the last
     NOTE_AGE minutes. Anything else new is recorded without a notification. 17 Dec: the first run only saw the days that
     run wrote, so yesterday's lift and Stairmaster went out as "(yesterday)" with today's when yesterday's file next changed. */
  const lm = local(new Date(now).toISOString(), null, env).hm, nowM = +lm.slice(0, 2) * 60 + +lm.slice(3);
  const tell = (a, d) => { if (!isWorkout(a, (d === t ? gt : gy)?.acts || [])) return false; const m = /^(\d\d):(\d\d)$/.exec(a.t || ''); if (!m) return false;
    return nowM + (d === t ? 0 : 1440) - (+m[1] * 60 + +m[2] + (a.min || 0)) <= NOTE_AGE; };
  const actOf = id => { const at = (gt?.acts || []).find(a => a.id === id); return at ? [at, t] : [(gy?.acts || []).find(a => a.id === id), y]; };
  const recC = t >= GARMIN_M.P.from && !!(gt?.hrv && gt?.slp) && pn?.rec !== t, newIds = pn ? ids.filter(id => !(pn.a || []).includes(id)) : [], fresh = newIds.filter(id => tell(...actOf(id)));
  const keep = a => [...new Set(a)].slice(-40);
  if (!pn) { gs.pn = { rec: recC ? t : null, a: keep(ids) }; return; } // first run: note what's there, announce nothing
  if (!recC && !fresh.length) { if (pn.pend || newIds.length) { delete pn.pend; gs.pn = { ...pn, a: keep([...(pn.a || []), ...newIds]) }; } return; }
  b.take(); const doc = await getJ(env, 'push');
  if (!doc?.subs?.length) { gs.pn = { ...pn, rec: recC ? t : pn.rec, a: keep([...(pn.a || []), ...newIds]) }; delete gs.pn.pend; return; } // nobody to tell: just keep up
  if (b.left() < 5 + doc.subs.length * (fresh.length + 1)) { gs.pn = { ...pn, pend: 1 }; return; } // not enough of this run left: the next full run does it
  const ym = t.slice(0, 7), pm = addDays(ym + '-01', -1).slice(0, 7), dy = { ...await month('dy', pm), ...await month('dy', ym) }, wk = { ...await month('wk', pm), ...await month('wk', ym) };
  const hm = local(new Date(now).toISOString(), null, env).hm, f = GARMIN_M.gfill(dy, d => wk[d]?.s || null, t, undefined, +hm.slice(0, 2) * 60 + +hm.slice(3));
  for (const d in f) { const x = { ...dy[d] }; for (const k of x.gk || []) delete x[k]; delete x.gk; delete x.src; dy[d] = f[d] ? { ...x, ...f[d] } : x; }
  const msgs = [], x = dy[t] || {};
  if (recC && x.rec != null) msgs.push({ kind: 'rec', title: `Recovery ${x.rec}%`, body: [x.hrv != null ? `HRV ${Math.round(x.hrv)} ms` : null, x.rhr != null ? `RHR ${x.rhr} bpm` : null, x.sp != null ? `Sleep ${x.sp}%` : null].filter(Boolean).join(' · '), tag: 'rec-' + t, url: './' });
  for (const id of fresh) {
    const d = (gt?.acts || []).some(a => a.id === id) ? t : y, a = (dy[d]?.acts || []).find(o => o.id === 'g' + id) || (d === t ? gt : gy)?.acts?.find(o => o.id === id); if (!a) continue;
    const lift = /weightlifting|strength/i.test(a.n || a.k || ''), sess = lift ? wk[d]?.sName : null;
    msgs.push({ kind: 'act', title: `${a.n || 'Activity'}${sess ? ' · ' + sess : ''}${d === y ? ' (yesterday)' : ''}`, body: actLine(a) || 'Synced from Garmin', tag: 'act-' + id, url: './' });
  }
  const r = msgs.length ? await pushAll(env, b, doc, msgs, now) : { sent: 0, errs: [] };
  gs.pn = { rec: recC && x.rec != null ? t : pn.rec, a: keep([...(pn.a || []), ...newIds]), last: msgs.length ? { at: Date.now(), what: msgs.map(m => m.title), sent: r.sent } : pn.last };
  if (r.errs.length) { gs.pn.err = r.errs[0]; gs.pn.errAt = Date.now(); }
}

/* GARMIN-MODEL BEGIN: copied from src/garmin.js by tools/build.sh; edit it there */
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
/* GARMIN-MODEL END */
