// v1.133: PLAYWRIGHT=/path/to/playwright node test/v1133.js (after tools/build.sh)
// Design tidy: tab titles in the header, capsule actions with centred text, Friends gone (Log a past day beside Sessions/Notes),
// and rearranging a log mid-workout: every card folds to its header while dragging, then opens again as it was
// (a filled card that was folded stays folded). Synthetic data only.
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
(async () => {
  const b = await chromium.launch(), p = await b.newPage({ ...devices['iPhone 13 Pro Max'], hasTouch: false, isMobile: false }), errs = [];
  p.on('pageerror', e => errs.push(e.message)); await p.route(/^https?:/, r => r.abort());
  await p.goto('file://' + path.resolve(__dirname, '../index.html')); await p.waitForFunction(() => typeof render === 'function');
  const title = () => p.evaluate(() => $('#hday').hidden ? '' : $('#hday').textContent);
  for (const [t, n] of [['history', 'History'], ['strength', 'Strength'], ['body', 'Body'], ['plan', 'Plan'], ['data', 'Settings']]) {
    await p.evaluate(t => go(t), t); ok(await title() === n, `${n}: title in the header (${await title()})`);
    ok(!(await p.$('#view .page-h h1')), `${n}: no big page title`);
  }
  await p.evaluate(() => go('today')); ok(await title() === '', 'Today keeps its day switcher, no title');
  await p.evaluate(() => go('history'));
  ok(await p.$$eval('#view .page-h.ctl > *', els => els.map(e => e.dataset.act || e.className).join()) === 'pastlog,seg', 'History: Log a past day beside Sessions/Notes');
  ok(!(await p.$('[data-tab="friends"]')), 'no Friends link');
  const cap = await p.$eval('#view [data-act="pastlog"]', el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return { h: r.height, rad: s.borderRadius, jc: s.justifyContent, ai: s.alignItems }; });
  ok(cap.h === 32 && cap.jc === 'center' && cap.ai === 'center' && parseFloat(cap.rad) >= 16, 'action capsule: 32 high, text centred both ways ' + JSON.stringify(cap));
  // settings left over from Friends are cleared
  const fr = await p.evaluate(() => { S().friends = { f1: { name: 'X' } }; localStorage.setItem('orbit-friends-v1', '{}'); sweepSettings(); return [S().friends, localStorage.getItem('orbit-friends-v1')]; });
  ok(fr[0] === undefined && fr[1] === null, 'old Friends data cleared');

  // a log with 4 exercises: the first filled and folded, the rest open
  await p.evaluate(() => { const t = today(); const w = newWorkout(t, sessionFor(t)); w.ex = w.ex.slice(0, 4); while (w.ex.length < 4) w.ex.push({ id: w.ex[0].id, sets: [{ w: null, r: null }] });
    w.ex[0].sets.forEach(s => { s.w = 40; s.r = 8; s.done = true; }); STATE.w[t] = w; bump(); go('today'); render(true); });
  const shut = () => p.$$eval('#view .exs > .ex', cs => cs.map(c => c.classList.contains('shut') ? 'S' : c.querySelector('.sets') && getComputedStyle(c.querySelector('.sets')).display !== 'none' ? 'O' : 'h'));
  ok((await shut()).join('') === 'SOOO', 'before: first folded, others open ' + (await shut()).join(''));
  const ids = () => p.evaluate(() => logW().ex.map(e => e.id + e.sets.length));
  const before = await ids();
  const g = await p.$eval('#ex3 .grip', el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await p.mouse.move(g.x, g.y); await p.mouse.down(); await p.waitForTimeout(50);
  const g2 = await p.$eval('#ex3 .grip', el => { const r = el.getBoundingClientRect(); return { y: r.y + r.height / 2 }; });
  ok(Math.abs(g2.y - g.y) < 6, `the grabbed card stays under the finger (${g.y.toFixed(0)} → ${g2.y.toFixed(0)})`);
  ok((await shut()).join('') === 'Shhh', 'while dragging: every card shows its header only ' + (await shut()).join(''));
  const top = await p.$eval('#ex0', el => el.getBoundingClientRect().top);
  for (let k = 1; k <= 12; k++) await p.mouse.move(g.x, g.y + (top + 5 - g.y) * k / 12);
  await p.mouse.up(); await p.waitForTimeout(400);
  const after = await ids();
  ok(after.join() === [before[3], ...before.slice(0, 3)].join(), 'the fourth exercise moved to the top');
  ok((await shut()).join('') === 'OSOO', 'after: open again, the filled one still folded ' + (await shut()).join(''));
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  console.log(`${passes} passed, ${fails} failed`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
