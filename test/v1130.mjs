// v1.130: an Overload/Maintenance toggle on the same day keeps the Overload start date. Run: node test/v1130.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let t = Date.UTC(2026, 11, 15, 8); class FD extends Date { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } }
const ctx = vm.createContext({ console, Date: FD, Intl, document: undefined });
vm.runInContext(fs.readFileSync(path.join(root, 'src/core.js'), 'utf8') + '\n' + fs.readFileSync(path.join(root, 'src/engine.js'), 'utf8') + '\nglobalThis.E = { STATE, S, setGoal, setRate };', ctx);
const E = ctx.E; let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? '  ok  ' : '  FAIL ') + m); };
const S = E.S(); S.goal = 'grow'; S.progRate = 0.01; S.growFrom = '2026-12-02';
E.setGoal('hold'); E.setGoal('grow'); ok(S.goal === 'grow' && S.growFrom === '2026-12-02' && S.holdAt === undefined, 'Maintenance and back the same day keeps 2 Dec');
ok(!E.setGoal('grow') && S.growFrom === '2026-12-02', 'tapping Overload again changes nothing');
ok(!E.setRate(0.01) && S.growFrom === '2026-12-02', 'tapping the chosen rate changes nothing');
E.setGoal('hold'); t += 864e5; E.setGoal('grow'); ok(S.growFrom === '2026-12-16', 'a day on Maintenance starts Overload afresh');
ok(E.setRate(0.005) && S.progRate === 0.005 && S.growFrom === '2026-12-16', 'a different rate starts from today');
S.goal = undefined; S.growFrom = undefined; E.setGoal('grow'); ok(S.goal === 'grow' && S.growFrom === '2026-12-16', 'first switch to Overload starts today');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
