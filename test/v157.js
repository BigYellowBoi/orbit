// v1.57: PLAYWRIGHT=/path/to/playwright node test/v157.js (after tools/build.sh)
// Today's folded exercise list, injuries (form, log card, pain check, swap), removing an exercise note, exercise dropdowns
// grouped by muscle, alcohol mornings in Recovery the morning after. (Friends was removed in v1.133.)
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path'), fs = require('fs'), os = require('os');
const url = 'file://' + path.resolve(__dirname, '../index.html');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ ...devices['iPhone 13 Pro Max'], timezoneId: 'Australia/Brisbane' }), errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.route(/^https?:/, r => r.abort());
  await p.goto(url); await p.waitForFunction(() => typeof STATE === 'object' && typeof render === 'function');
  await p.evaluate(() => { S().rotOverride = { id: 'push2', from: today() }; render(true); });

  // 1. Today: the list is folded, past and coming days show it open
  ok(await p.locator('#view .hero .exlist').count() === 0 && await p.locator('.exsum').count() === 1, 'Today: exercises folded behind a toggle');
  await p.click('.exsum'); ok(await p.locator('#view .hero .exlist li').count() >= 7, 'Today: tap opens the list');
  await p.click('.exsum'); ok(await p.locator('#view .hero .exlist').count() === 0, 'Today: tap again folds it');
  await p.evaluate(() => { ui.dayOff = 1; render(true); }); ok(await p.locator('#view .hero .exlist li').count() > 0, 'tomorrow: list open');
  await p.evaluate(() => { ui.dayOff = 0; render(true); });

  // 2. injury: log a painful right shoulder from Today
  await p.click('text=Log an injury'); await p.waitForSelector('.sevb');
  await p.click('.chip[data-k="area"][data-v="shoulder"]'); await p.click('.chip[data-k="side"][data-v="right"]'); await p.click('.sevb[data-v="painful"]');
  ok(await p.locator('.injfx .injtag.light').count() > 3, 'form previews lighter lifts');
  await p.click('[data-act="injsave"]');
  const inj = await p.evaluate(() => Object.values(S().inj || {})[0]);
  ok(inj && inj.area === 'shoulder' && inj.side === 'right' && inj.sev === 'painful', 'injury saved in settings');
  ok(await p.evaluate(() => ui.tab) === 'today' && await p.locator('.injbanner').count() === 1, 'back on Today with the injury banner');
  ok(/adjusted for injury/.test(await p.locator('.exsum').innerText()), 'folded list says how many lifts are adjusted');

  // log the session: shoulder press card shows the injury note, a lighter Aim and the pain check
  await p.click('[data-act="start"]'); await p.waitForSelector('.card.ex');
  const i = await p.evaluate(() => STATE.w[today()].ex.findIndex(e => e.id === 'shoulder_press'));
  const card = p.locator(`#ex${i}`);
  ok(await card.locator('.injnote.light').count() === 1, 'shoulder press: injury note');
  ok(/% for the injury/.test(await card.locator('.aim').innerText()), 'shoulder press: Aim says it is lighter');
  await card.locator('[data-act="expain"][data-v="5"]').click();
  ok(await p.evaluate(i => STATE.w[today()].ex[i].pain, i) === 5, 'pain 4–5 saved on the exercise');
  const legI = await p.evaluate(() => STATE.w[today()].ex.findIndex(e => e.id === 'pushdown'));
  ok(await p.locator(`#ex${legI} .injnote`).count() === 0, 'pushdowns: no injury note');

  // 3. note: add one by mistake, then remove it
  await p.locator(`#ex${legI} [data-act="exnote"]`).click();
  await p.fill(`#xn${legI}`, 'oops'); await p.locator(`#ex${legI} [data-act="exnoterem"]`).click();
  ok(await p.evaluate(i => STATE.w[today()].ex[i].note, legI) === undefined && await p.locator(`#xn${legI}`).count() === 0, 'Remove note clears it and closes the box');
  await p.locator(`#ex${legI} [data-act="exnote"]`).click(); await p.locator(`#ex${legI} [data-act="exnoterem"]`).click();
  ok(await p.locator(`#xn${legI}`).count() === 0, 'Remove note closes an empty box too');

  // 4. dropdowns grouped by muscle: Swap lists the lift's own muscle first
  await p.locator(`#ex${legI} [data-act="exmore"]`).click();
  const groups = await p.locator(`#swap${legI} optgroup`).evaluateAll(gs => gs.map(g => g.label));
  const ord = ['Chest', 'Back', 'Front delts', 'Side delts', 'Rear delts', 'Biceps', 'Triceps', 'Quads', 'Hamstrings', 'Calves', 'Abs', 'Other'];
  ok(groups.length >= 5 && !groups.includes('Everything else') && groups.every((g, k) => !k || ord.indexOf(g) > ord.indexOf(groups[k - 1])), `swap grouped by muscle (${groups.join(', ')})`);
  ok(await p.evaluate(() => /^<optgroup label="Back">/.test(exOpts(['incline_db', 'tbar', 'pulldown'], null, 'back'))), 'swap puts the lift\'s own muscle first');
  await p.evaluate(() => { go('strength'); });
  ok((await p.locator('#liftpick optgroup').count()) >= 5, 'Strength Lift dropdown grouped by muscle');

  // can't load it: skip with gentler swaps
  await p.evaluate(() => { const id = Object.keys(S().inj)[0]; S().inj[id].sev = 'noload'; saveSettings(); go('today'); });
  const sk = await p.evaluate(() => STATE.w[today()].ex.findIndex(e => e.id === 'lat_raise'));
  ok(await p.locator(`#ex${sk} .injnote.skip`).count() === 1 && await p.locator(`#ex${sk} .aim`).count() === 0, 'cannot load it: skip note, no Aim');

  // v1.58: daily check on the Today card, step down, then heal
  await p.evaluate(() => { const id = Object.keys(S().inj)[0]; S().inj[id].sev = 'painful'; saveSettings(); go('today'); });
  await p.click('.injbanner [data-act="injday"][data-v="0"]');
  ok(await p.evaluate(() => Object.values(S().inj)[0].log[today()]) === 0, 'daily check saved');
  ok(await p.locator('.injbanner [data-act="injday"]').count() === 0 && /today no pain/.test(await p.locator('.injbanner').innerText()), 'answered: buttons gone, answer in the line');
  await p.evaluate(() => go('injuries')); await p.click('[data-act="injday"][data-v="2"]');
  ok(await p.evaluate(() => Object.values(S().inj)[0].log[today()]) === 2, 'changed under Manage');
  await p.click('[data-act="injday"][data-v="0"]'); await p.evaluate(() => go('today'));
  await p.click('[data-act="injstep"]'); ok(await p.evaluate(() => Object.values(S().inj)[0].sev) === 'niggle', 'stepped down to a niggle');
  ok((await p.locator('.injbanner').boundingBox()).height < 130, 'injury card is compact');
  // heal it from the Injuries screen
  await p.evaluate(() => go('injuries')); await p.click('[data-act="injheal"]');
  ok(await p.evaluate(() => Object.values(S().inj)[0].end) === await p.evaluate(() => today()), 'healed today');
  ok(await p.locator('text=Hurting again').count() === 1, 'healed list');
  await p.evaluate(() => { const w = STATE.w[today()]; delete STATE.w[today()]; saveW(today()); go('today'); globalThis._w = w; }); ok(await p.locator('#view [data-act="go"][data-tab="injuries"]').count() === 1, 'healed: Injuries link at the bottom of Today');

  // 5. alcohol: mornings after a drink are left out of Recovery the morning after
  const rows = await p.evaluate(() => {
    const t = today(); for (let k = 2; k <= 30; k += 2) { const d = addDays(t, -k), m = addDays(d, 1); STATE.w[d] = { date: d, s: k % 4 ? 'push1' : 'pull', ex: [{ id: 'crunch', sets: [{ w: 60, r: 12, done: true }] }] }; STATE.d[m] = { rec: k <= 10 ? 30 : 80, alc: k <= 10 }; }
    bump(); return recoveryAfter(); });
  ok(rows.every(r => r.avg === 80) && rows.reduce((a, r) => a + r.alc, 0) === 5, 'alcohol mornings out of the averages, counted apart');
  await p.evaluate(() => go('body'));
  ok(await p.locator('.alcrow').count() === 1, 'Body card shows After alcohol on its own row');

  ok(!errs.length, 'no page errors: ' + errs.join(' | '));
  await b.close();
  console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
