// v1.142 friend sync in the app: orbit/friend/workouts.json arrives through GitHub sync and shows in History.
// Mocked GitHub API as in test/gh.js. SHOT=<dir> saves screenshots. Run: PLAYWRIGHT=… node test/v1142.js
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const crypto = require('crypto');
const B = require('path').resolve(__dirname, '..');
const sha1 = s => crypto.createHash('sha1').update(s).digest('hex');
const blobSha = buf => sha1(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf]));

const G = { head: null, commits: {}, trees: {}, blobs: {}, calls: [], fail: null, private: true };
function putBlob(text) { const buf = Buffer.from(text, 'utf8'), s = blobSha(buf); G.blobs[s] = buf; return s; }
function putTree(map) { const s = sha1('tree' + JSON.stringify(Object.entries(map).sort())); G.trees[s] = map; return s; }
function putCommit(tree, parents) { const s = sha1('commit' + tree + parents.join() + Math.random()); G.commits[s] = { tree, parents }; return s; }
const files = () => G.head ? G.trees[G.commits[G.head].tree] : {};
const read = p => { const s = files()[p]; return s ? JSON.parse(G.blobs[s].toString('utf8')) : undefined; };

async function api(route) {
  const req = route.request(), u = new URL(req.url()), m = req.method(), path = u.pathname.replace('/repos/BigYellowBoi/orbit-data', '');
  const body = req.postData() ? JSON.parse(req.postData()) : null;
  const send = (status, obj) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(obj) });
  G.calls.push(m + ' ' + path);
  if (req.headers().authorization !== 'Bearer good-token') return send(401, { message: 'Bad credentials' });
  if (!u.pathname.startsWith('/repos/BigYellowBoi/orbit-data')) return send(404, { message: 'Not Found' });
  if (G.fail) { const f = G.fail; G.fail = null; return send(f, { message: 'boom' }); }
  if (m === 'GET' && path === '') return send(200, { private: G.private, default_branch: 'main', permissions: { push: true } });
  if (m === 'GET' && path === '/git/ref/heads/main') { // with ETags, like GitHub: an unchanged ref answers 304
    if (!G.head) return send(409, { message: 'Git Repository is empty.' });
    const tag = '"' + G.head + '"'; G.refAsks = (G.refAsks || 0) + 1;
    if (req.headers()['if-none-match'] === tag) { G.ref304 = (G.ref304 || 0) + 1; return route.fulfill({ status: 304, headers: { 'access-control-allow-origin': '*', etag: tag, 'access-control-expose-headers': 'ETag' } }); }
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', etag: tag, 'access-control-expose-headers': 'ETag' }, body: JSON.stringify({ object: { sha: G.head } }) });
  }
  let mm;
  if (m === 'GET' && (mm = /^\/git\/commits\/(\w+)$/.exec(path))) return send(200, { sha: mm[1], tree: { sha: G.commits[mm[1]].tree } });
  if (m === 'GET' && (mm = /^\/git\/trees\/(\w+)$/.exec(path))) return send(200, { tree: Object.entries(G.trees[mm[1]]).map(([p, s]) => ({ path: p, type: 'blob', sha: s })) });
  if (m === 'GET' && (mm = /^\/git\/blobs\/(\w+)$/.exec(path))) return send(200, { content: G.blobs[mm[1]].toString('base64').replace(/(.{60})/g, '$1\n'), encoding: 'base64' });
  if (!G.head && m !== 'PUT') return send(409, { message: 'Git Repository is empty.' });
  if (m === 'POST' && path === '/git/trees') {
    const map = { ...G.trees[body.base_tree] };
    for (const e of body.tree) { if (e.sha === null) delete map[e.path]; else map[e.path] = putBlob(e.content); }
    return send(201, { sha: putTree(map) });
  }
  if (m === 'POST' && path === '/git/commits') return send(201, { sha: putCommit(body.tree, body.parents) });
  if (m === 'PATCH' && path === '/git/refs/heads/main') {
    if (G.commits[body.sha].parents[0] !== G.head) { G.rejects = (G.rejects || 0) + 1; return send(422, { message: 'Update is not a fast forward' }); }
    G.head = body.sha; return send(200, { object: { sha: G.head } });
  }
  if (m === 'PUT' && (mm = /^\/contents\/(.+)$/.exec(path))) {
    const s = putBlob(Buffer.from(body.content, 'base64').toString('utf8')), map = { ...files(), [mm[1]]: s }, t = putTree(map), c = putCommit(t, G.head ? [G.head] : []);
    G.head = c; return send(201, { content: { sha: s }, commit: { sha: c, tree: { sha: t } } });
  }
  return send(404, { message: 'unmocked ' + m + ' ' + path });
}

let ok = 0, bad = 0;
const check = (cond, msg) => { if (cond) { ok++; console.log('  ok  ', msg); } else { bad++; console.log('  FAIL', msg); } };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch(), errs = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }), p = await ctx.newPage();
  p.on('pageerror', e => errs.push(e.message));
  await p.route('https://api.github.com/**', api); await p.route('https://fonts.**', r => r.abort());
  const F = 'orbit/friend/workouts.json', put = o => { const map = { ...files() }; if (o) map[F] = putBlob(JSON.stringify(o)); else delete map[F]; G.head = putCommit(putTree(map), [G.head]); };
  const sync = () => p.evaluate(() => GH.sync()).then(() => wait(700)), shot = async n => { if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/${n}.png` }); };
  await p.goto('file://' + B + '/index.html');
  await p.click('#gear'); await p.fill('#gh_t', 'good-token'); await p.click('[data-act="ghconnect"]'); await wait(900);
  await p.evaluate(() => go('history')); check(!(await p.$('[data-v="friend"]')), 'no friend segment before anything arrives');
  const day = n => p.evaluate(n => addDays(today(), -n), n), d1 = await day(1), d9 = await day(9);
  const items = { [d1 + '|upper push']: { d: d1, n: 'Upper <i>Push', t: '17:30', min: 62, ex: [{ n: 'Bench Press', s: [{ w: 80, r: 8 }, { w: 80, r: 7 }] }, { n: 'Plank', s: [{ t: 60 }] }, { n: 'Dips', s: [{ r: 12 }] }, { n: 'DB Row', u: 'each', p: 'arm', s: [{ w: 30, r: 9 }] }, { n: 'Pull-Up', u: 'bw', s: [{ w: -15, r: 6 }, { r: 4 }] }, { n: 'Pulldown', u: 'pin', s: [{ w: 7, r: 11 }] }], c: [{ n: 'Row', min: 10, km: 2 }] }, [d9 + '|run']: { d: d9, n: 'Run', ex: [], c: [{ n: 'Run', min: 30 }] } };
  put({ name: 'Sam', at: 1, items }); await sync();
  check((await p.textContent('[data-v="friend"]').catch(() => '')) === 'Sam', 'his name appears beside Notes without a reload');
  await shot('sessions');
  const box = await p.evaluate(() => { const a = document.querySelector('[data-act="pastlog"]').getBoundingClientRect(), b = document.querySelector('.page-h .seg').getBoundingClientRect(); return { same: Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 3, fits: b.right <= innerWidth && a.right <= b.left, over: document.documentElement.scrollWidth > innerWidth }; });
  check(box.same && box.fits && !box.over, 'the controls stay on one line at 390 px ' + JSON.stringify(box));
  await p.click('[data-v="friend"]'); await p.click('.hrow >> nth=0'); await shot('friend');
  const t = await p.textContent('#view'); check(t.includes('Upper <i>Push') && t.includes('80 kg × 8') && t.includes('60 s') && t.includes('12 reps') && t.includes('30 kg each × 9/arm') && t.includes('BW − 15 kg × 6') && t.includes('BW × 4') && t.includes('Pin 7 × 11') && t.includes('Row 10 min 2 km'), 'a tap opens his sets and cardio, shown as plain text');
  check((await p.$$('.hrow')).length === 2, 'both weeks listed');
  await p.reload(); await wait(900); await p.evaluate(() => go('history')); check(!!(await p.$('[data-v="friend"]')), 'still there after a reload');
  await p.evaluate(() => { localStorage.removeItem('orbit-friend-v2'); }); await p.reload(); await wait(1200); await p.evaluate(() => go('history')); check(!!(await p.$('[data-v="friend"]')), 'a lost local copy is read again');
  await p.evaluate(() => { S().helper = 'https://x.workers.dev'; saveSettings(); }); await wait(2600);
  check(read(F)?.items && Object.keys(read(F).items).length === 2 && read('orbit/settings.json').helper, 'saving settings leaves his file alone');
  await p.evaluate(() => resetAll()); await wait(2600); check(!!read(F), 'Delete all works and leaves his file');
  // roster cycles: one group across two calendar weeks, a workout without its cycle joins by date, older ones stay by week
  const cy = { n: 8, a: await day(12), b: d1 }, W = (n, name, y) => day(n).then(d => ({ d, n: name, ex: [{ n: 'Squat', s: [{ w: 100, r: 5 }] }], c: [], ...(y ? { y } : {}) }));
  const cw = [await W(1, 'C', { ...cy, l: 'Break <5>' }), await W(4, 'Chat', null), await W(11, 'A', { ...cy, l: 'Break 2' }), await W(16, 'B', { n: 7, a: await day(21), b: await day(13) }), await W(40, 'Old', null)];
  put({ name: 'Sam', at: 2, items: Object.fromEntries(cw.map(w => [w.d + '|' + w.n, w])) }); await sync(); await p.evaluate(() => { go('history'); ui.hist = 'friend'; render(true); }); await shot('cycles');
  const heads = await p.$$eval('.sec-h', l => l.map(e => e.textContent)); check(heads.length === 3 && /^Cycle 8 · .+ to .+3 sessions$/.test(heads[0]) && /^Cycle 7 .+1 session$/.test(heads[1]) && /^Week of /.test(heads[2]), 'grouped by roster cycle, by week without one: ' + heads.join(' | '));
  check((await p.textContent('.hrow >> nth=0')).includes('Break <5> · 1 set'), 'the roster day is on the row, as plain text');
  put(null); await sync(); await p.evaluate(() => go('history')); check(!(await p.$('[data-v="friend"]')), 'the segment goes when the file does');
  check(!errs.length, 'no page errors ' + errs.join('; '));
  console.log(`${ok} passed, ${bad} failed`); await browser.close(); process.exit(bad ? 1 : 0);
})();
