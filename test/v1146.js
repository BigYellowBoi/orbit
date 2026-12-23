// v1.146: PLAYWRIGHT=/path/to/playwright node test/v1146.js (after tools/build.sh)
// Partly logged answers: dropped when the day's calories change, yesterday asked from noon, editable after the last answer.
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
const url = 'file://' + path.resolve(__dirname, '../index.html');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
(async () => {
  const b = await chromium.launch(), p = await b.newPage({ ...devices['iPhone 13 Pro Max'] }), errs = [];
  p.on('pageerror', e => errs.push(e.message)); await p.route(/^https?:/, r => r.abort());
  await p.clock.setFixedTime(new Date(2026, 11, 24, 8, 0));
  await p.goto(url); await p.waitForFunction(() => typeof render === 'function');
  await p.evaluate(() => {
    for (let i = 1; i <= 30; i++) STATE.d[addDays(today(), -i)] = { kcal: 2600, wt: 88 };
    STATE.d[addDays(today(), -1)].kcal = 700; STATE.d[addDays(today(), -4)].kcal = 1500;
    bump(); go('body');
  });
  const rows = () => p.locator('.partq li').count(), edit = p.locator('[data-act="partedit"]'), done = p.locator('[data-act="partdone"]');
  ok(await rows() === 1, '8 am: yesterday is not asked about, the older low day is');
  await p.clock.setFixedTime(new Date(2026, 11, 24, 12, 0)); await p.evaluate(() => render(true));
  ok(await rows() === 2, 'noon: yesterday is asked about');
  ok(await done.count() === 0 && await edit.count() === 0, 'no Done or reopen button while a day is unanswered');
  await p.locator('.partq [data-v="1"]').nth(0).click(); await p.locator('.partq [data-v="1"]').nth(1).click();
  ok(await rows() === 2 && await done.count() === 1, 'the card stays after the last answer, with Done');
  await p.screenshot({ path: '/tmp/v1146-open.png' });
  await done.click(); ok(await rows() === 0 && await edit.count() === 1, 'Done closes it and Energy offers it again');
  await p.screenshot({ path: '/tmp/v1146-shut.png' });
  await edit.click(); await p.locator('.partq [data-v="0"]').nth(1).click();
  ok(await p.evaluate(() => S().partial[addDays(today(), -4)] === false), 'an old answer can be changed');
  await p.evaluate(() => go('today')); await p.evaluate(() => go('body')); ok(await rows() === 0, 'leaving Body closes it');
  await p.evaluate(() => { STATE.d[addDays(today(), -1)].kcal = 2638; bump(); render(true); });
  ok(await p.evaluate(() => !(addDays(today(), -1) in partialMarks()) && partialFlags().length === 1), 'food caught up: the Partly answer no longer applies');
  await p.evaluate(() => { STATE.d[addDays(today(), -4)].kcal = 1000; bump(); render(true); });
  ok(await rows() === 1 && await p.locator('.partq .on').count() === 0, 'still low with new calories: asked again');
  ok(!errs.length, 'no page errors ' + errs.join('; '));
  console.log(`${passes} passed, ${fails} failed`); await b.close(); process.exit(fails ? 1 : 0);
})();
