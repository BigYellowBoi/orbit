// v1.120: planning rest from the date field waits for Add (iOS fires change as its picker opens).
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
let passes = 0, fails = 0; const ok = (c, m) => { if (c) passes++; else { fails++; console.log('FAIL ' + m); } };
(async () => {
  const b = await chromium.launch(), p = await b.newPage(), errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(__dirname, '../dist/artifact.html'));
  await p.waitForFunction(() => typeof setRest === 'function');
  await p.evaluate(() => { ui.restPlanOpen = true; render(true); });
  const d = await p.evaluate(() => addDays(today(), 5));
  const before = await p.evaluate(() => document.querySelector('#restadd'));
  await p.fill('#restadd', d); await p.dispatchEvent('#restadd', 'change');
  ok(await p.evaluate(() => !(S().restPlan || []).length), 'change alone plans nothing');
  ok(await p.evaluate(() => document.querySelector('#restadd') === document.activeElement || document.body.contains(document.querySelector('#restadd'))), 'field stays in place');
  ok(await p.evaluate(() => !document.querySelector('[data-act="restaddgo"]').disabled), 'Add enabled');
  await p.click('[data-act="restaddgo"]');
  ok(await p.evaluate(x => (S().restPlan || []).includes(x), d), 'Add plans the day');
  ok(await p.evaluate(() => document.querySelector('[data-act="restaddgo"]').disabled && !document.querySelector('#restadd').value), 'field clears after Add');
  ok(!errs.length, 'no page errors: ' + errs.join(' | '));
  await b.close(); console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})();
