// Aim replay on real data: node test/aimreplay.mjs <orbit-data/orbit folder> [ENGINE=path]
// 1) Recomputes the Aim for every set that stored one (v1.112 aw/ar) and reports matches.
// 2) Follow-the-Aim from today: every lift in the Plan, logged exactly at its Aim for 12 weeks;
//    lists lifts whose load never rises, and those that ask for less than the last session.
// Real data is read from the path given; nothing from it is written or committed.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.argv[2]; if (!dir) { console.log('usage: node test/aimreplay.mjs <orbit-data/orbit>'); process.exit(1); }
const core = fs.readFileSync(path.join(root, 'src/core.js'), 'utf8');
const engine = fs.readFileSync(process.env.ENGINE || path.join(root, 'src/engine.js'), 'utf8');
const readMonths = k => { const o = {}; for (const f of fs.readdirSync(path.join(dir, k))) if (/\.json$/.test(f)) Object.assign(o, JSON.parse(fs.readFileSync(path.join(dir, k, f), 'utf8')).items || {}); return o; };

function load(now) {
  let t = now; const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } }
  const ctx = vm.createContext({ console, Date: FakeDate, Intl, document: undefined });
  vm.runInContext(core + '\n' + engine + '\nglobalThis.E = { STATE, S, suggest, aimIn, sessionFor, setAim, exDef, exStep, doneSets, today, addDays, bump: () => { STATE.v++; } };', ctx, { timeout: 60000 });
  const E = ctx.E; E.setNow = x => { t = x; };
  E.STATE.settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  E.STATE.w = readMonths('wk'); E.STATE.d = readMonths('dy'); E.bump();
  return E;
}
const at = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 2);
const quiet = process.argv.includes('--quiet');

// 1) stored Aims
{
  let n = 0, same = 0; const miss = [];
  const W = readMonths('wk');
  for (const date of Object.keys(W).sort()) {
    const w = W[date]; if (!(w.ex || []).some(e => e.sets?.some(s => s.aw != null))) continue;
    const E = load(at(date));
    w.ex.forEach((e, i) => { const s = (e.sets || []).find(x => x.t !== 'w' && x.aw != null); if (!s) return;
      const a = E.aimIn(E.STATE.w[date], i); n++;
      if (a && Math.abs(a.w - s.aw) < 1e-6 && a.r === s.ar) same++; else miss.push(`${date} ${e.id}: stored ${s.aw}x${s.ar}, now ${a ? a.w + 'x' + a.r : 'none'}`); });
  }
  console.log(`stored Aims reproduced: ${same}/${n}`); if (!quiet) miss.slice(0, 12).forEach(m => console.log('  ', m));
}

// 2) follow the Aim: whole sessions in Plan order, every working set logged at its Aim, rotation as planned (rest every 5th day)
{
  const start = process.env.FROM || '2026-12-01', weeks = +(process.env.WEEKS || 12);
  const E = load(at(start)), S = E.S(), ids = [...new Set(S.prog.order.flatMap(id => S.prog.sessions[id].items.map(it => it.ex)))].filter(id => E.exDef(id).u !== 'bw');
  const hist = {}; let d = start, k = 0, si = S.prog.order.indexOf(E.sessionFor(start));
  for (let day = 0; day < weeks * 7; day++, d = E.addDays(d, 1)) {
    if (day % 5 === 4) continue; // a rest day every rotation and a bit
    E.setNow(at(d)); const sid = S.prog.order[si % S.prog.order.length]; si++;
    const items = S.prog.sessions[sid].items.filter(it => S.ex[it.ex]);
    const w = { date: d, s: sid, fin: true, ex: items.map(it => ({ id: it.ex, sets: [] })) }; E.STATE.w[d] = w;
    items.forEach((it, i) => { const a = E.aimIn(w, i); if (!a) return; const n = E.exDef(it.ex).sets || 2;
      w.ex[i].sets = Array.from({ length: n }, (_, j) => { const x = E.setAim(it.ex, d, j, a); return { w: x.w, r: x.r, done: true }; });
      (hist[it.ex] = hist[it.ex] || []).push(a); if (process.env.TRACE === it.ex) console.log(d, a.w + "x" + a.r); });
    E.bump();
  }
  const stuck = [], lower = [], sc = a => a.w * (1 + (a.r + a.rir) / 30);
  for (const id of ids) { const h = hist[id]; if (!h || !h.length) continue; const name = E.exDef(id).name, f = h[0], l = h[h.length - 1];
    const drops = h.filter((a, i) => i && sc(a) < sc(h[i - 1]) - 1e-9).length;
    if (!quiet) console.log('  ', name.padEnd(28), (f.w + 'x' + f.r).padStart(9), '->', (l.w + 'x' + l.r).padStart(9), `${h.length} sessions${drops ? ', ' + drops + ' lower' : ''}`);
    if (!(l.w > f.w + 1e-9)) stuck.push(name); if (drops) lower.push(name); }
  console.log(`load never rises in ${weeks} weeks: ${stuck.length}${stuck.length ? ' (' + stuck.join(', ') + ')' : ''}`);
  console.log(`an Aim lower than the session before: ${lower.length}${lower.length ? ' (' + lower.join(', ') + ')' : ''}`);
  if (process.env.STRICT && (stuck.length || lower.length)) process.exitCode = 1;
}
