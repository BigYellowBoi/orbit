// v1.137: PLAYWRIGHT=/path/to/playwright node test/v1137.js (after tools/build.sh)
// Plan → Exercises → + Exercise opens a popup: name selected so typing replaces it, Cancel left, Add right,
// Enter adds, Escape and a tap outside cancel, Add scrolls the new row into view.
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');
const url = 'file://' + path.resolve(__dirname, '../index.html');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
(async () => {
  const b = await chromium.launch();
  for (const [label, dev] of [['phone', devices['iPhone 13 Pro Max']], ['desktop', { viewport: { width: 1280, height: 800 } }]]) {
    const p = await b.newPage(dev), errs = [];
    p.on('pageerror', e => errs.push(e.message)); await p.route(/^https?:/, r => r.abort());
    await p.goto(url); await p.waitForFunction(() => typeof render === 'function');
    await p.evaluate(() => { ui.planTab = 'exercises'; go('plan'); });
    await p.waitForSelector('#exlist');
    const n0 = await p.evaluate(() => Object.keys(S().ex).length);
    const open = async () => { await p.click('[data-act="newex"]'); await p.waitForSelector('#nxdlg.on'); };

    // opens as a popup, name selected, nothing made yet
    await open();
    ok(await p.evaluate(() => document.activeElement?.id === 'nx_n'), `${label}: name field has focus`);
    const sel = await p.evaluate(() => { const i = $('#nx_n'); return [i.selectionStart, i.selectionEnd, i.value.length]; });
    ok(sel[0] === 0 && sel[1] === sel[2] && sel[2] > 0, `${label}: name starts fully selected (${sel})`);
    ok(await p.evaluate(() => !$('#exlist [data-edit]')), `${label}: no editor box opened in the list`);
    ok(await p.evaluate(() => ['g', 'u', 'lo', 'hi', 'sets', 'rest', 'note'].every(k => $('#nxdlg #nx_' + k))), `${label}: the whole form is in the popup (v1.138)`);
    ok(await p.evaluate(() => { const b = $('#nxdlg .dlg-b'); return getComputedStyle(b).overflowY === 'auto' && $('.dlg').getBoundingClientRect().bottom <= innerHeight; }), `${label}: popup fits the screen and its body scrolls`);
    ok(await p.evaluate(n => Object.keys(S().ex).length === n, n0), `${label}: nothing made before Add`);
    const pos = await p.evaluate(() => { const c = $('[data-act="nxcancel"]').getBoundingClientRect(), a = $('[data-act="nxadd"]').getBoundingClientRect(), d = $('.dlg').getBoundingClientRect();
      return { cl: c.left - d.left, ar: d.right - a.right, cBelow: c.top > $('#nx_n').getBoundingClientRect().bottom, same: Math.abs(c.top - a.top) < 1, aRight: a.left > c.right }; });
    ok(pos.cBelow && pos.same && pos.aRight && pos.cl < 30 && pos.ar < 30, `${label}: Cancel bottom left, Add bottom right ${JSON.stringify(pos)}`);
    await p.screenshot({ path: `/tmp/v1137-${label}-open.png` });

    // typing replaces the selected text
    await p.keyboard.type('Cable fly');
    ok(await p.inputValue('#nx_n') === 'Cable fly', `${label}: typing replaced the name`);

    // Escape cancels and makes nothing
    await p.keyboard.press('Escape');
    ok(await p.locator('#nxdlg').count() === 0, `${label}: Escape closes`);
    ok(await p.evaluate(n => Object.keys(S().ex).length === n, n0), `${label}: Escape made nothing`);

    // tap outside cancels
    await open(); await p.mouse.click(5, 5);
    ok(await p.locator('#nxdlg').count() === 0, `${label}: tap outside closes`);

    // Cancel button
    await open(); await p.click('[data-act="nxcancel"]');
    ok(await p.locator('#nxdlg').count() === 0, `${label}: Cancel closes`);
    ok(await p.evaluate(n => Object.keys(S().ex).length === n, n0), `${label}: Cancel made nothing`);

    // empty name can't be added
    await open(); await p.keyboard.press('Backspace');
    ok(await p.locator('[data-act="nxadd"]').isDisabled(), `${label}: Add is off with no name`);
    await p.keyboard.press('Enter');
    ok(await p.locator('#nxdlg').count() === 1, `${label}: Enter on an empty name does nothing`);
    await p.keyboard.press('Escape');

    // a search that would hide the new row, then Enter adds
    await p.fill('#exq', 'zzzz'); await p.evaluate(() => { ui.exQ = 'zzzz'; filterEx(); });
    await open(); await p.keyboard.type(`Zottman curl ${label}`); await p.keyboard.press('Enter');
    ok(await p.locator('#nxdlg').count() === 0, `${label}: Enter adds and closes`);
    const id = await p.evaluate(nm => Object.keys(S().ex).find(k => S().ex[k].name === nm), `Zottman curl ${label}`);
    ok(!!id && !(await p.evaluate(id => S().ex[id].fresh, id)), `${label}: exercise saved (${id})`);
    await p.waitForTimeout(700);
    const vis = await p.evaluate(id => { const r = $(`#exlist li.exrow[data-id="${id}"]`); if (!r || r.hidden) return 'missing';
      const b = r.getBoundingClientRect(), top = $('.top').getBoundingClientRect().bottom, bot = $('.tabs').getBoundingClientRect().top; return b.top >= top - 1 && b.bottom <= bot + 1 ? 'in view' : `out (${b.top}, ${b.bottom}, ${top}, ${bot})`; }, id);
    ok(vis === 'in view', `${label}: new row scrolled into view (${vis})`);
    ok(await p.evaluate(id => $(`#exlist li.exrow[data-id="${id}"]`).classList.contains('justadded'), id), `${label}: new row is highlighted`);
    await p.screenshot({ path: `/tmp/v1137-${label}-added.png` });

    // kept by the blank sweep even with the default name
    await open(); await p.click('[data-act="nxadd"]');
    const kept = await p.evaluate(() => { sweepSettings(); return Object.values(S().ex).some(x => x.name === 'New exercise'); });
    ok(kept, `${label}: an exercise added as "New exercise" isn't swept`);
    // audit fixes: editor folds extra fields, switches say which option is on
    await p.click(`#exlist li.exrow[data-id="${id}"] [data-act="editex"]`); await p.waitForSelector('#exlist [data-edit] details.xmore');
    ok(!(await p.evaluate(() => $('#exlist details.xmore').open)), `${label}: More options starts closed`);
    ok(await p.evaluate(() => !!$('#xe_note') && !!$('#xe_rest')), `${label}: folded fields are still in the editor`);
    await p.click('#exlist details.xmore > summary'); await p.waitForFunction(() => ui.exMoreOpen); // the toggle event comes a moment after the tap
    await p.evaluate(() => render(true));
    ok(await p.evaluate(() => $('#exlist details.xmore').open), `${label}: More options stays open through a render`);
    await p.evaluate(() => { ui.planTab = 'targets'; render(true); });
    ok(await p.evaluate(() => [...document.querySelectorAll('.seg[role="group"] button')].every(b => b.getAttribute('aria-pressed') === String(b.classList.contains('on')))), `${label}: seg buttons carry aria-pressed`);
    ok(!errs.length, `${label}: no page errors ` + errs.join('; '));
    await p.close();
  }
  console.log(`${passes} passed, ${fails} failed`); await b.close(); process.exit(fails ? 1 : 0);
})();
