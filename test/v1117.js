// v1.117: reps left per set (Left button) and the rest timer.
// PLAYWRIGHT=/path/to/playwright node test/v1117.js (after tools/build.sh)
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
const url = 'file://' + path.resolve(__dirname, '../index.html');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ ...devices['iPhone 13 Pro Max'] }), errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.route(/^https?:/, r => r.abort());
  await p.goto(url); await p.waitForFunction(() => typeof STATE === 'object' && typeof render === 'function');
  await p.evaluate(() => { S().rotOverride = { id: 'push1', from: today() }; render(true); });
  await p.tap('[data-act="start"]');
  const set = (i, j) => p.evaluate(([i, j]) => { const s = STATE.w[today()].ex[i].sets[j]; return { w: s.w, r: s.r, q: s.q, done: s.done }; }, [i, j]);

  // engine: default reserve is 0, and a logged q counts
  ok(await p.evaluate(() => exRir(STATE.w[today()].ex[0].id)) === 0, 'default reserve is 0 (to failure)');
  ok(await p.evaluate(() => refScore('incline_db', { w: 40, r: 8, q: 2 }, 0, null) > refScore('incline_db', { w: 40, r: 8 }, 0, null)), 'reps left add strength');
  ok(/to failure/.test(await p.textContent('#ex0 .aim')), 'Aim says to failure');

  // Left button on an empty set: takes the Aim, counts as done, stores q=1
  await p.tap('#row0_0 .rq');
  let s = await set(0, 0);
  ok(s.done && s.r > 0 && s.w > 0 && s.q === 1, 'Left on an empty set logs the Aim with 1 left ' + JSON.stringify(s));
  ok((await p.textContent('#row0_0 .rq')).trim() === '1', 'button shows 1');
  ok(!!(await p.$('#restt')), 'logging a set starts the rest timer');
  const rest0 = await p.evaluate(() => exDef(STATE.w[today()].ex[0].id).rest || 90);
  ok(await p.evaluate(r => RT.el() <= 2 && RT.st.target === r, rest0), `timer counts up from 0 toward the lift's rest (${rest0})`);
  for (let k = 0; k < 4; k++) await p.tap('#row0_0 .rq');
  ok(await p.evaluate(() => { const b = document.querySelector('#row0_0 .rq'), r = b.getBoundingClientRect(), t = document.createRange(); t.selectNodeContents(b); const c = t.getBoundingClientRect(); return getComputedStyle(b).display !== 'grid' && Math.abs((c.left + c.right) / 2 - (r.left + r.right) / 2) < 2; }), 'Left text stays centred after cycling');
  ok(await p.evaluate(() => !document.querySelector('.rq.set')), 'Left button never takes the set-row class');
  ok((await set(0, 0)).q === 0 && (await p.textContent('#row0_0 .rq')).trim() === 'F', 'cycles round to F (0)');

  // counts up past the target (v1.119)
  await p.evaluate(() => { RT.st.start = Date.now() - (RT.st.target + 3) * 1000; RT.save(); }); await p.waitForTimeout(700);
  ok(await p.evaluate(() => document.querySelector('#restt')?.classList.contains('done') && RT.el() > RT.st.target), 'past the target: green and still counting');
  ok(!(await p.$('#restt [data-act="restadj"]')), 'no ±10 buttons');
  await p.tap('#restt .skip'); ok(!(await p.$('#restt')), 'Stop closes it');

  // reload keeps a running timer, including one past its target
  await p.evaluate(() => { RT.start(80, 'Test', 'k'); RT.st.start -= 120000; RT.save(); }); await p.reload(); await p.waitForFunction(() => typeof RT === 'object');
  ok(!!(await p.$('#restt')) && await p.evaluate(() => RT.el()) >= 120, 'a timer past its target survives a reload');
  await p.evaluate(() => { RT.st.start = Date.now() - 31 * 60000; RT.tick(); });
  ok(!(await p.$('#restt')), 'clears itself after 30 min');

  // drop set next: no timer; off setting: no timer
  await p.evaluate(() => { S().rotOverride = { id: 'push1', from: today() }; const w = STATE.w[today()]; w.ex[1].sets[1].t = 'd'; saveW(w.date); render(true); });
  await p.fill('#r1_0', '8'); await p.dispatchEvent('#r1_0', 'change');
  ok(!(await p.$('#restt')), 'no timer before a drop set');
  await p.evaluate(() => { S().restT = 'off'; render(true); });
  await p.fill('#r1_1', '6'); await p.dispatchEvent('#r1_1', 'change');
  ok(!(await p.$('#restt')), 'timer off: none starts');

  ok(!errs.length, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})();
