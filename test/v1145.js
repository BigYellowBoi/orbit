// v1.145: PLAYWRIGHT=/path/to/playwright node test/v1145.js (after tools/build.sh)
// Bugs found in the UI edit's bug hunt: times across 3 pm, rounding, a session left open at midnight, swaps, removed
// exercises, minus signs, the picked day in Coming up, the header with a long streak, and tap areas.
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
const url = 'file://' + path.resolve(__dirname, '../index.html');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
(async () => {
  const b = await chromium.launch(), ctx = await b.newContext({ ...devices['iPhone 13 Pro Max'], timezoneId: 'Australia/Brisbane' }), p = await ctx.newPage(), errs = [];
  p.on('pageerror', e => errs.push(e.message)); await p.route(/^https?:/, r => r.abort());
  await p.clock.install({ time: new Date('2026-12-22T23:50:00+10:00') });
  await p.goto(url); await p.waitForFunction(() => typeof render === 'function');

  // numbers
  ok(await p.evaluate(() => hm(59.6)) === '1:00', 'hm: 59.6 minutes is 1:00, not 0:60');
  ok(await p.evaluate(() => fmt(-0.01, 1)) === '0', 'fmt never shows -0');
  ok(await p.evaluate(() => [fmtSg(0.2), fmtSg(3), fmtSg(-3)].join()) === '0,+3,−3', 'a change that rounds to 0 has no sign');

  // an activity that crosses 3 pm keeps its times
  await p.evaluate(() => { STATE.d[today()] = { acts: [{ n: 'Weightlifting', t: '14:30', min: 60, str: 10 }] }; bump(); go('today'); navOpen('activity', { d: today(), i: 0 }); });
  const sub = await p.locator('.wsub').textContent(); ok(/2:30/.test(sub) && /3:30/.test(sub), 'activity times: ' + sub);

  // a session still open at midnight
  await p.evaluate(() => { go('today'); document.querySelector('[data-act="start"]').click(); });
  await p.fill('#r0_0', '8'); await p.press('#r0_0', 'Tab');
  await p.clock.fastForward(15 * 60e3);
  await p.fill('#r0_1', '7'); await p.press('#r0_1', 'Tab');
  ok(await p.evaluate(() => STATE.w['2026-12-22'].ex[0].sets.map(s => s.r).join()) === '8,7', 'a set typed after midnight lands in the open session');
  await p.evaluate(() => { document.activeElement.blur(); render(); });
  ok(await p.evaluate(() => ui.tab === 'log' && ui.logDate === '2026-12-22' && ui.logEdit === '2026-12-22'), 'the session stays open as that day’s log');
  await p.evaluate(() => go('history'));
  ok(await p.locator('[data-act="openlog"][data-d="2026-12-22"]').count() > 0, 'History lists it though Done was never tapped');

  // log edits
  const r = await p.evaluate(() => {
    go('today'); document.querySelector('[data-act="start"]').click(); const w = logW(), out = {};
    w.ex[0].sets = [{ t: 'w', w: 20, r: 10, done: true }, { w: null, r: null }, { w: null, r: null }]; render(true);
    INP.swapex({ value: Object.keys(S().ex).find(id => !w.ex.some(e => e.id === id)), dataset: { e: 0 } }); out.swap = w.ex[0].sets.length;
    ui.exNote = 2; ui.exHist = 0; ACT.remex({ dataset: { e: 0 } }); out.note = ui.exNote; out.hist = ui.exHist;
    w.ex[0].sets = w.ex[0].sets.slice(0, 1); render(true); ACT.delset({ dataset: { e: 0, s: 0 } }); out.left = w.ex[0].sets.length;
    w.ex[0].sets = [{ t: 'w', w: 20, r: 10, done: true }]; render(true); ACT.remwarm({ dataset: { e: 0, s: 0 } }); out.warm = w.ex[0].sets.length === 1 && !w.ex[0].sets[0].t;
    return out;
  });
  ok(r.swap === 2, 'a swap leaves warm-ups out of the new lift’s sets: ' + r.swap);
  ok(r.note === 1 && r.hist === null, 'open note and history follow their exercise after a removal: ' + JSON.stringify(r));
  ok(r.left === 1, 'deleting the only set blanks it');
  ok(r.warm, 'removing the last warm-up leaves one blank working set');
  await p.fill('#w1_0', '-3'); await p.fill('#r1_0', '8'); await p.press('#r1_0', 'Tab');
  ok(await p.evaluate(() => !(logW().ex[1].sets[0].w < 0)), 'a minus isn’t a weight');

  // a picked day in Coming up doesn't outlive the tab
  ok(await p.evaluate(() => { ui.restPick = addDays(today(), 1); go('history'); return ui.restPick; }) === null, 'the picked day is dropped on leaving Today');

  // header: a three-digit streak clears the day switcher at every phone width
  await p.evaluate(() => { for (let i = 1; i <= 150; i++) { const d = addDays(today(), -i); STATE.w[d] = STATE.w[d] || { date: d, s: '_rest', sName: 'Rest day', rest: true, ex: [] }; } bump(); go('today'); });
  for (const width of [375, 390, 428]) {
    await p.setViewportSize({ width, height: 900 }); await p.evaluate(() => render(true));
    const [a, c] = await p.evaluate(() => [document.querySelector('#daybar').getBoundingClientRect().right, document.querySelector('#streak').getBoundingClientRect().left]);
    ok(c >= a, `streak clear of the day switcher at ${width}: ${a} / ${c}`);
  }

  // Coming up's tick waits for a finished session
  const tk = await p.evaluate(() => { const t = today(), w = newWorkout(t, sessionFor(t)); w.date = t; w.ex[0].sets[0] = { w: 40, r: 8, done: true }; STATE.w[t] = w; bump(); go('today'); render(true); const a = !!document.querySelector('.sd.done'); w.fin = true; bump(); render(true); return [a, !!document.querySelector('.sd.done')]; });
  ok(!tk[0] && tk[1], 'today is ticked once finished, not while logging: ' + tk);

  // Strength's tables fit narrow phones (the 4 wk column and this week used to be cut off)
  for (const width of [375, 390]) {
    await p.setViewportSize({ width, height: 900 }); await p.evaluate(() => { go('strength'); render(true); });
    const cut = await p.evaluate(() => [...document.querySelectorAll('.tbl.lifts, table.heat')].filter(t => t.parentElement.scrollWidth > t.parentElement.clientWidth + 1).map(t => t.className));
    ok(!cut.length, `tables fit at ${width}: ${cut}`);
  }

  // Targets table: cells are cells, not activity tiles
  ok(await p.evaluate(() => { S().goal = 'grow'; go('plan'); ui.planTab = 'targets'; render(true); const c = document.querySelector('.tbl.goal td.live'); return !c || getComputedStyle(c).display === 'table-cell'; }), 'Targets cells align in the table');
  ok(!errs.length, 'no page errors ' + errs.join('; '));
  await b.close(); console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})();
