// v1.131: session timer. Starts with the session, pauses on Save, runs again on the next edit, stops on Done and stays put when a finished log is edited.
// PLAYWRIGHT=/path/to/playwright node test/v1131.js (after tools/build.sh)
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
  const tm = () => p.evaluate(() => ({ ...STATE.w[today()].tm }));
  let t = await tm(); ok(t.s === 0 && t.at > 0, 'starts with the session');
  ok(!!(await p.$('#sesstm[data-run]')), 'running timer shown in the session bar');
  await p.evaluate(() => { STATE.w[today()].tm.at -= 600e3; }); // 10 min in
  await p.waitForTimeout(1100);
  ok(/^10:0\d$/.test(await p.textContent('#sesstm')), 'ticks live: ' + await p.textContent('#sesstm'));
  const fill = (i, j) => p.evaluate(([i, j]) => { const el = document.querySelector(`#r${i}_${j}`), w = document.querySelector(`#w${i}_${j}`); if (w && !w.value) w.value = '20'; el.value = '8'; setInput(el, true); }, [i, j]);
  await fill(0, 0); await p.waitForTimeout(200);
  await p.tap('[data-act="logkeep"]'); await p.waitForTimeout(200);
  t = await tm(); ok(t.at == null && t.s >= 600 && t.s < 610, 'Save pauses: ' + t.s);
  ok(!(await p.$('#sesstm[data-run]')) && !!(await p.$('#sesstm.paused')), 'paused look');
  await p.evaluate(() => { render(true); saveW(today()); }); t = await tm();
  ok(t.at == null, 'a save with no change (sync, render) keeps it paused');
  await p.evaluate(() => { ui.editToday = true; render(true); });
  await fill(0, 1); t = await tm(); ok(t.at > 0, 'the next edit runs it again');
  await p.evaluate(() => { STATE.w[today()].tm.at -= 300e3; });
  await p.evaluate(() => { const w = STATE.w[today()]; for (const e of w.ex) for (const s of e.sets) { if (s.w == null) s.w = 20; s.r = s.r || 8; s.done = true; } saveW(today()); });
  await p.evaluate(() => render(true)); await p.tap('[data-act="logdone"]'); await p.waitForTimeout(200);
  t = await tm(); ok(t.at == null && t.s >= 900 && t.s < 915, 'Done stops it: ' + t.s);
  const s0 = t.s;
  ok(await p.evaluate(() => sessDur(STATE.w[today()])) === s0, 'duration comes from the timer (no watch, no minutes typed)');
  // edit the finished log later
  await p.evaluate(() => { STATE.w[today()].tm.at = null; ui.editToday = true; render(true); });
  await p.evaluate(() => { const w = STATE.w[today()]; w.ex[0].sets[0].r = 12; saveW(today()); });
  await p.waitForTimeout(1100);
  t = await tm(); ok(t.at == null && t.s === s0, 'editing after Done leaves the timer alone');
  await p.evaluate(() => render(true)); const end = await p.$('#logend'); if (end) await end.tap(); await p.waitForTimeout(200);
  t = await tm(); ok(t.s === s0, 'Done again leaves it too');
  ok(await p.evaluate(() => tmSec({ tm: { s: 0, at: Date.now() - 20 * 3600e3 } })) === 4 * 3600, 'a stretch left running counts 4 h at most');
  ok(!errs.length, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})();
