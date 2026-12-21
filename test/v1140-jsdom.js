// v1.140: JSDOM=/path/to/jsdom node test/v1140-jsdom.js index.html (logic only; Playwright's Chromium couldn't be downloaded in that session)
const { JSDOM, VirtualConsole } = require(process.env.JSDOM || 'jsdom');
const html = require('fs').readFileSync(process.argv[2], 'utf8'); const vc = new VirtualConsole(); const errs = []; vc.on('jsdomError', e => errs.push(e.message));
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://x.test/', virtualConsole: vc, beforeParse(w) { w.scrollTo = () => {}; w.matchMedia = () => ({ matches: false, addEventListener() {} }); w.fetch = () => Promise.reject(new Error('offline')); } });
const w = dom.window; let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
setTimeout(() => { try {
  const $ = s => w.document.querySelector(s), click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  const chg = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const t = w.eval('today()'), d = n => w.eval(`addDays(today(), ${n})`);
  w.eval("go('today')"); click($('[data-act="restplan"]'));
  ok(!!$('#restadd') && !!$('#restto'), 'From and To fields');
  ok($('[data-act="restaddgo"]').disabled, 'Add off until From');
  // a logged day inside the range
  w.eval(`STATE.w['${d(5)}'] = { date: '${d(5)}', s: order()[0], fin: 1, ex: [{ id: Object.keys(S().ex)[0], sets: [{ w: 20, r: 8, done: true }] }] }; bump();`);
  chg($('#restadd'), d(3)); ok(!$('[data-act="restaddgo"]').disabled && $('#restto').min === d(3), 'Add on, To min follows From');
  chg($('#restto'), d(16)); click($('[data-act="restaddgo"]'));
  const rp = w.eval('S().restPlan'); ok(rp.length === 13 && !rp.includes(d(5)) && rp[0] === d(3) && rp[rp.length - 1] === d(16), 'range planned, logged day skipped ' + rp.length);
  ok(/13 days/.test($('#toast').textContent) && /1 logged day left out/.test($('#toast').textContent), 'toast: ' + $('#toast').textContent);
  const chips = [...w.document.querySelectorAll('.restchip')].map(c => c.textContent.trim()); ok(chips.length === 2 && /· 11 days/.test(chips[1]), 'runs grouped ' + JSON.stringify(chips));
  ok(w.eval(`upcoming(20).filter(u => u.planned).length`) >= 10, 'upcoming treats them as rest');
  // single day still works
  chg($('#restadd'), d(20)); click($('[data-act="restaddgo"]')); ok(w.eval('S().restPlan').includes(d(20)) && w.eval('S().restPlan').length === 14, 'single day');
  // reversed range
  chg($('#restadd'), d(30)); chg($('#restto'), d(28)); click($('[data-act="restaddgo"]')); ok(['28','29','30'].every(k => w.eval('S().restPlan').includes(d(+k))), 'reversed range');
  // remove a run with one tap
  const x = [...w.document.querySelectorAll('[data-act="restoffr"]')].find(b => b.dataset.from === d(6)); click(x);
  ok(!w.eval('S().restPlan').some(v => v >= d(6) && v <= d(16)), 'run removed with one tap'); ok(w.eval('S().restPlan').includes(d(3)), 'other days kept');
  // over 120 days refused
  chg($('#restadd'), d(1)); chg($('#restto'), d(200)); const n1 = w.eval('S().restPlan.length'); click($('[data-act="restaddgo"]')); ok(w.eval('S().restPlan.length') === n1, 'over 120 days refused');
  ok(w.eval('calMax()') >= 0, 'calendar max ok');
} catch (e) { fail++; console.log('ERR', e.stack); }
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }, 1500);
