// v1.133: node test/design.mjs. Guards docs/design.md: the rules that can be checked from the CSS in src/head.html.
// Screens matched to WHOOP's from his screenshots (ring screens, Today's rings and tiles, Healthspan) are exempt by selector.
import { readFileSync } from 'fs';
const src = readFileSync(new URL('../src/head.html', import.meta.url), 'utf8');
const css = src.slice(src.indexOf('<style'), src.lastIndexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');
export const EXEMPT = /\.(hs|wr|wbr|wcard|wring|wtile|wlab|hm|act|rc3|rt3|wz|wsrc|wbig|wtitle|wkv|alc|wsheet|wpt|wrow|hday|wh2|dnav|mark|roval|tri|wico)|#hs|hsorb/;
const TEXT = [12, 13, 15, 17, 22, 32, 34], RADIUS = [8, 12, 16, 20, 999];
let fails = 0, passes = 0; const bad = [];
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const sel = m[1].replace(/\s+/g, ' ').trim(), body = m[2];
  if (/@keyframes|^(from|to|\d+%)/.test(sel) || EXEMPT.test(sel)) continue;
  for (const [, v] of body.matchAll(/font-size:\s*([\d.]+)px/g)) if (!TEXT.includes(+v)) bad.push(`${sel}: font-size ${v}px`);
  for (const [, v] of body.matchAll(/(?:^|;|\s)font:\s*\d{3}\s+([\d.]+)px/g)) if (!TEXT.includes(+v)) bad.push(`${sel}: font ${v}px`);
  for (const [, v] of body.matchAll(/border-radius:\s*([\d.]+)px\s*(?:;|$|!)/g)) if (!RADIUS.includes(+v) && +v > 4) bad.push(`${sel}: radius ${v}px`); // ≤4: marks (bars, ticks), not UI
  for (const d of body.split(';')) if (/#[0-9a-f]{3,8}\b/i.test(d) && !/^\s*--/.test(d) && !/mask/.test(d)) bad.push(`${sel}: hex colour (${d.trim().slice(0, 50)})`);
  if (/^\.top \.iconbtn/.test(sel) && /box-shadow:\s*0 0 \d+px/.test(body)) bad.push(`${sel}: glow on a header icon`);
}
for (const [, y1, y2] of css.matchAll(/cubic-bezier\(\s*[\d.]+\s*,\s*(-?[\d.]+)\s*,\s*[\d.]+\s*,\s*(-?[\d.]+)\s*\)/g)) if (+y1 > 1 || +y2 > 1 || +y1 < 0 || +y2 < 0) bad.push(`overshoot curve (${y1}, ${y2})`);
// v1.134: an older rule that resets a capsule's padding, height or fill outranks the design block (.notes .btnrow .link did)
const dsAt = css.indexOf('v1.133 design system') >= 0 ? css.length : 0; // comments are stripped, so find the block by its first rule
const blockAt = css.indexOf('.top .iconbtn { position: relative');
for (const m of css.slice(0, blockAt).matchAll(/([^{}]+)\{([^{}]*)\}/g)) { const sel = m[1].replace(/\s+/g, ' ').trim();
  if (/\.(link|chip)\b/.test(sel) && !/\.inline|^\.(link|chip)(\.[a-z]+)*$/.test(sel.split(',').pop().trim()) && /(^|;)\s*(padding|min-height|height|background|border)\s*:/.test(m[2])) bad.push(`${sel}: overrides a capsule's shape outside the design block`); }
ok(!bad.length, 'off-scale or off-system values:\n  ' + bad.join('\n  '));
ok(/prefers-reduced-motion: reduce\)\s*\{\s*\*:not/.test(css), 'Reduce Motion stops every animation');
const js = ['views', 'boot', 'whoop', 'hspan', 'notes', 'gh'].map(f => readFileSync(new URL(`../src/${f}.js`, import.meta.url), 'utf8')).join('\n');
ok(!/class="page-h"><div><div class="eyebrow">/.test(js), 'no big page titles: tab titles live in the header');
ok(!/frFetch|vFriends|'friends'/.test(js), 'the old Friends screen stays gone (v1.142 friend sync lives in History)');
console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
