// Writes Garmin's compact day object (`g`, from src/garmin.js gmap) into orbit/dy/YYYY-MM.json for every raw file.
// The worker does the same for new days; this catches up history. Run: node tools/garmin-backfill.mjs <orbit-data/orbit>
// Only `g` is touched; every other day field stays as it is. Prints the days changed.
import fs from 'fs'; import path from 'path';
const here = path.dirname(new URL(import.meta.url).pathname);
const G = new Function(fs.readFileSync(path.join(here, '../src/garmin.js'), 'utf8') + ';return GARMIN_M;')();
const root = process.argv[2]; if (!root) { console.error('usage: node tools/garmin-backfill.mjs <orbit-data/orbit>'); process.exit(1); }
const rawDir = path.join(root, 'garmin/raw'), months = {}, changed = [];
for (const f of fs.readdirSync(rawDir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()) {
  const d = f.slice(0, 10), ym = d.slice(0, 7), g = G.gmap(JSON.parse(fs.readFileSync(path.join(rawDir, f), 'utf8')));
  const file = path.join(root, 'dy', ym + '.json');
  const m = months[ym] || (months[ym] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { items: {} });
  const day = m.items[d] || {}, before = JSON.stringify(day.g ?? null);
  if (g) day.g = g; else delete day.g;
  if (JSON.stringify(day.g ?? null) !== before) { changed.push(d); m.items[d] = day; m._dirty = true; }
}
for (const ym in months) if (months[ym]._dirty) { delete months[ym]._dirty; fs.writeFileSync(path.join(root, 'dy', ym + '.json'), JSON.stringify({ items: months[ym].items })); }
console.log(changed.length ? 'g written: ' + changed.join(' ') : 'no change');
