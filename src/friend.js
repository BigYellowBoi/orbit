/* ============================================================
   FRIEND SYNC (v1.142): a friend's workouts, read-only, under History.
   His Claude sends each workout to the sync helper (worker/ POST /mcp), which writes orbit/friend/workouts.json in
   orbit-data; gh.js pulls that file like any other. The app never writes it. Shown only once something has arrived.
   File: {name, at, items: {"date|name": {d, n, t, min, ex: [{n, u, p, s: [{w, r, t, m}]}], c: [{n, min, km}], y: {n, a, b, l}}}}
   y is his roster cycle (v1.144): number, first and last day, and the roster day's name. He trains by shift cycles, not weeks.
   u says what w is: each (kg per hand), bw (kg added to body weight), pin (machine pin); none = kg. p: reps per side, leg or arm (v1.143)
   ============================================================ */
const FRIEND_KEY_LS = 'orbit-friend-v2';
const Friend = {
  data: undefined,
  get() { if (this.data === undefined) { try { this.data = JSON.parse(localStorage.getItem(FRIEND_KEY_LS) || 'null'); } catch (e) { this.data = null; } } return this.data; },
  set(o) { // from a pull; true when it changed
    const next = o && o.items && typeof o.items === 'object' ? o : null; if (JSON.stringify(next) === JSON.stringify(this.get())) return false;
    this.data = next; try { if (next) localStorage.setItem(FRIEND_KEY_LS, JSON.stringify(next)); else localStorage.removeItem(FRIEND_KEY_LS); } catch (e) { }
    return true;
  },
  list() { return Object.values(this.get()?.items || {}).filter(w => w && /^\d{4}-\d{2}-\d{2}$/.test(w.d)).sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : String(b.t || '') < String(a.t || '') ? -1 : 1); },
  name() { return String(this.get()?.name || '').trim() || 'Friend'; },
};
function friendSet(s, e = {}) {
  const kg = s.w == null ? '' : `${fmt(s.w, 2)} kg`, per = e.p ? `/${e.p}` : '';
  const load = e.u === 'bw' ? (s.w ? `BW ${s.w < 0 ? '−' : '+'} ${fmt(Math.abs(s.w), 2)} kg` : 'BW') : !kg ? '' : e.u === 'pin' ? `Pin ${fmt(s.w, 2)}` : e.u === 'each' ? `${kg} each` : kg;
  const n = s.t ? `${fmt(s.t, 0)} s` : s.m ? `${fmt(s.m, 0)} m` : load ? fmt(s.r, 0) : `${fmt(s.r, 0)} reps`;
  return (load ? load + ' × ' : '') + n + per;
}
function friendGroup(w, all) { // his roster cycle when known, or the one another workout says this day is in; otherwise the calendar week
  const y = w.y?.n && w.y.a && w.y.b ? w.y : all.find(x => x.y?.n && x.y.a <= w.d && x.y.b >= w.d)?.y;
  return y ? { k: 'c' + y.n, t: `Cycle ${y.n} · ${fmtDate(y.a)} to ${fmtDate(y.b)}` } : { k: weekStart(w.d), t: `Week of ${fmtDate(weekStart(w.d))}` };
}
function vFriend() { // History → his name: grouped by his roster cycles, rows as in Sessions; tap one for its sets
  const all = Friend.list(), grp = new Map(all.map(w => [w, friendGroup(w, all)])), n = ui.frAll ? all.length : Math.min(all.length, 30); let h = '', wk = null;
  for (const w of all.slice(0, n)) {
    const g = grp.get(w);
    if (g.k !== wk) { if (wk) h += '</div>'; wk = g.k; const inW = all.filter(x => grp.get(x).k === g.k).length; h += `<div class="sec-h"><span class="eyebrow">${esc(g.t)}</span><span class="xs muted">${inW} session${inW === 1 ? '' : 's'}</span></div><div class="hist">`; }
    const key = w.d + '|' + w.n, on = ui.frOpen === key, ex = Array.isArray(w.ex) ? w.ex : [], c = Array.isArray(w.c) ? w.c : [], sets = sum(ex.map(e => (e.s || []).length));
    const cardio = c.map(x => `${x.n}${x.min ? ` ${fmt(x.min, 0)} min` : ''}${x.km ? ` ${fmt(x.km, 2)} km` : ''}`);
    const meta = [w.y?.l || '', sets ? `${sets} set${sets === 1 ? '' : 's'}` : '', w.min ? fmtDur(w.min * 60) : '', ...cardio].filter(Boolean).join(' · ');
    h += `<button class="hrow fr" data-act="friendopen" data-k="${esc(key)}" aria-expanded="${on}"><span class="hdate"><b>${esc(w.d.slice(8))}</b><small>${esc(fmtDow(w.d))}</small></span><span class="hmain"><b>${esc(w.n)}</b><small>${esc(meta)}</small></span><span class="chev">${ICON.down}</span></button>`;
    if (on) h += `<section class="frbody">${ex.length ? `<ul class="exlist ro">${ex.map(e => `<li><span>${esc(e.n)}</span><span class="rx">${(e.s || []).map((x, i) => `<span class="rs"><i>${i + 1}</i><span>${esc(friendSet(x, e))}</span></span>`).join('')}</span></li>`).join('')}</ul>` : ''}${cardio.length ? `<p class="small dim">${esc(cardio.join(' · '))}</p>` : ''}</section>`;
  }
  if (wk) h += '</div>';
  if (all.length > 30) h += `<button class="link" data-act="friendall" style="align-self:flex-start">${ui.frAll ? 'Show the last 30' : `Show all ${all.length}`}</button>`;
  return h;
}
