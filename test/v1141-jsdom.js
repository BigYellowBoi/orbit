// v1.141: JSDOM=/path/to/jsdom node test/v1141-jsdom.js index.html (logic only, no layout)
// A rest range opens to list its days; × on one day takes just that day out.
const { JSDOM, VirtualConsole } = require(process.env.JSDOM || 'jsdom');
const html = require('fs').readFileSync(process.argv[2] || 'index.html', 'utf8'); const vc = new VirtualConsole();
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://x.test/', virtualConsole: vc, beforeParse(w) { w.scrollTo = () => {}; w.matchMedia = () => ({ matches: false, addEventListener() {} }); w.fetch = () => Promise.reject(new Error('offline')); } });
const w = dom.window; let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
setTimeout(() => { try {
  const $ = s => w.document.querySelector(s), $$ = s => [...w.document.querySelectorAll(s)], click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  const chg = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); }, d = n => w.eval(`addDays(today(), ${n})`);
  w.eval("go('today')"); click($('[data-act="restplan"]'));
  chg($('#restadd'), d(3)); chg($('#restto'), d(9)); click($('[data-act="restaddgo"]'));
  ok(w.eval('S().restPlan.length') === 7, 'range of 7');
  ok(!$('.restdays'), 'days hidden until opened');
  click($('[data-act="restrun"]')); ok($$('.restdays .restchip').length === 7 && $('[data-act="restrun"]').getAttribute('aria-expanded') === 'true', 'opens to 7 days');
  click($$('.restdays [data-act="restoff"]').find(b => b.dataset.date === d(5)));
  const rp = w.eval('S().restPlan'); ok(rp.length === 6 && !rp.includes(d(5)), 'single day removed');
  ok($$('.restdays .restchip').length === 6, 'still open with 6 days');
  ok($$('.chips > .restchip').filter(c => !c.closest('.restdays')).length === 2, 'range now two chips');
  ok(w.eval(`upcoming(12).find(u => u.date === '${d(5)}').planned`) !== true, 'that day is a training day again');
  click($('[data-act="restrun"]')); ok(!$('.restdays'), 'closes');
} catch (e) { fail++; console.log('ERR', e.stack); }
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }, 1500);
