// v1.121: rest timer leaves on the last set, Save and Done, and hides while typing; the Add exercise list holds its height while filtering.
// PLAYWRIGHT=/path/to/playwright node test/v1121.js (after tools/build.sh)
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
  const fill = (i, j) => p.evaluate(([i, j]) => { const el = document.querySelector(`#r${i}_${j}`), w = document.querySelector(`#w${i}_${j}`); if (w && !w.value) w.value = '20'; el.value = '8'; setInput(el, true); }, [i, j]);
  await fill(0, 0); await p.waitForTimeout(300);
  ok(!!(await p.$('#restt')), 'a set starts the timer');
  // typing hides it
  await p.evaluate(() => { const t = document.createElement('input'); t.type = 'text'; t.id = 'tmpq'; document.querySelector('#view').appendChild(t); t.focus(); });
  await p.waitForTimeout(400);
  ok(!(await p.$('#restt')) && await p.evaluate(() => !!RT.st), 'hidden while a text field has focus, still counting');
  await p.evaluate(() => { document.activeElement.blur(); document.querySelector('#tmpq').remove(); }); await p.waitForTimeout(400);
  ok(!!(await p.$('#restt')), 'back after the keyboard closes');
  // Save stops it
  const viaBtn = await p.$('[data-act="logkeep"]');
  if (viaBtn) { await p.evaluate(() => RT.start(90, 'x', 'k')); await viaBtn.tap(); }
  await p.waitForTimeout(300);
  ok(!(await p.$('#restt')) && await p.evaluate(() => !RT.st), 'Save stops the timer');
  // the last set stops it
  await p.evaluate(() => { ui.editToday = true; render(true); });
  const n = await p.evaluate(() => STATE.w[today()].ex.map(e => e.sets.length));
  for (let i = 0; i < n.length; i++) for (let j = 0; j < n[i]; j++) { if (i === n.length - 1 && j === n[i] - 1) break; await fill(i, j); }
  ok(await p.evaluate(() => !!RT.st), 'timer running before the last set');
  await fill(n.length - 1, n[n.length - 1] - 1); await p.waitForTimeout(300);
  ok(await p.evaluate(() => !RT.st) && !(await p.$('#restt')), 'the last set of the session stops it');
  // Done stops it
  await p.evaluate(() => { RT.start(90, 'x', 'k'); render(true); });
  await p.tap('[data-act="logdone"]'); await p.waitForTimeout(300);
  ok(await p.evaluate(() => !RT.st), 'Done stops the timer');
  // picker holds its height
  await p.evaluate(() => { delete STATE.w[today()].fin; ui.editToday = true; ui.pick = { q: '' }; render(true); });
  const h0 = await p.evaluate(() => document.querySelector('.picklist').offsetHeight);
  await p.fill('#pickq', 'calf'); await p.waitForTimeout(100);
  const h1 = await p.evaluate(() => document.querySelector('.picklist').offsetHeight), vis = await p.evaluate(() => [...document.querySelectorAll('.picklist li:not(.pg)')].filter(l => !l.hidden).length);
  ok(vis > 0 && h1 >= h0, `list keeps its height while filtering (${h0} → ${h1}, ${vis} shown)`);
  ok(!errs.length, 'no page errors: ' + errs.join('; '));
  console.log(`${passes} passed, ${fails} failed`); await b.close(); process.exit(fails ? 1 : 0);
})();
