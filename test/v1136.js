// v1.136: PLAYWRIGHT=/path/to/playwright node test/v1136.js (after tools/build.sh)
// History's calendar shows coming planned rest days (one-off and rotation rest slots) and can step ahead to them.
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
const url = 'file://' + path.resolve(__dirname, '../index.html');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
(async () => {
  const b = await chromium.launch(), p = await b.newPage({ ...devices['iPhone 13 Pro Max'] }), errs = [];
  p.on('pageerror', e => errs.push(e.message)); await p.route(/^https?:/, r => r.abort());
  await p.goto(url); await p.waitForFunction(() => typeof render === 'function');
  const [d1, d2, dNext] = await p.evaluate(() => {
    const t = today(), y = addDays(t, -1);
    STATE.w[y] = { date: y, s: order().find(id => !isRestSlot(id)), fin: 1, ex: [{ id: Object.keys(S().ex)[0], sets: [{ w: 20, r: 8, done: true }] }] };
    const [yy, mm] = t.split('-').map(Number), nm = `${mm === 12 ? yy + 1 : yy}-${String(mm % 12 + 1).padStart(2, '0')}-15`;
    const d1 = addDays(t, 1), d2 = addDays(t, 2);
    S().restPlan = [d1, d2, nm]; saveSettings(); bump(); return [d1, d2, nm];
  });
  await p.evaluate(() => go('history')); await p.waitForSelector('.cal');
  const vis = await p.evaluate(() => [...document.querySelectorAll('.calg .cd.prest')].map(e => e.title));
  const thisMonth = [d1, d2].filter(d => d.slice(0, 7) === (new Date().toISOString().slice(0, 7))).length;
  ok(vis.length >= Math.min(1, thisMonth), `planned rest shows this month (${vis.length})`);
  ok(await p.locator('.calk i.prest').count() === (vis.length ? 1 : 0), 'legend has Planned rest');
  ok(!(await p.locator('[data-act="calmon"][data-n="1"]').isDisabled()), 'next month is reachable');
  await p.click('[data-act="calmon"][data-n="1"]');
  const days = await p.evaluate(() => [...document.querySelectorAll('.calg .cd.prest b')].map(e => +e.textContent));
  ok(days.includes(15), `next month shows the 15th as planned rest (${days})`);
  ok(await p.locator('[data-act="calmon"][data-n="1"]').isDisabled(), 'stops at the last planned month');
  await p.screenshot({ path: '/tmp/v1136.png' });
  ok(!errs.length, 'no page errors ' + errs.join('; '));
  console.log(`${passes} passed, ${fails} failed`); await b.close(); process.exit(fails ? 1 : 0);
})();
