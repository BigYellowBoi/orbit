/* ============================================================
   VIEWS
   ============================================================ */
const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
function pill(tone, text) { return `<span class="pill ${tone || ''}">${esc(text)}</span>`; }
function stat(v, unit, label, extra) { return `<div class="stat" data-live="${esc(label)}"><b>${v}${unit ? `<small>${esc(unit)}</small>` : ''}</b><span>${esc(label)}</span>${extra || ''}</div>`; }
/* Sets · duration · cardio (v1.46): WHOOP strain above each time, start and end below it. Rows hold a blank line where
   another stat has one, so the big numbers and labels stay level. */
function sessStats(w) {
  const st = wStats(w), dur = sessDur(w), wl = whoopLiftMin(w.date) != null;
  const lift = wl ? actSpan(whoopActs(w.date, LIFT_RE)) : null, car = st.cardio && w.cardio?.src === 'whoop' ? actSpan(whoopCardio(w.date, w.cardio.name)) : null;
  const hasStr = [lift, car].some(s => s && s.str != null), hasT = [lift, car].some(s => s && s.from);
  const top = s => hasStr ? (s && s.str != null ? `<em class="sstr">strain ${fmtS(s.str)}</em>` : '<em class="sstr" aria-hidden="true">&nbsp;</em>') : '';
  const under = s => hasT ? (s && s.from ? `<em class="stime">${esc(s.from)}${s.to ? ` – ${esc(s.to)}` : ''}</em>` : '<em class="stime" aria-hidden="true">&nbsp;</em>') : '';
  const cell = (v, unit, label, s) => `<div class="stat" data-live="${esc(label)}">${top(s)}<b>${v}${unit ? `<small>${esc(unit)}</small>` : ''}</b>${under(s)}<span>${esc(label)}</span></div>`;
  return `<div class="stats${st.cardio ? '' : ' two'}">${cell(st.sets, '', 'sets')}${cell(dur ? fmtDur(dur) : '–', '', dur && wl ? whoopActs(w.date, LIFT_RE)[0].n : 'duration', lift)}${st.cardio ? cell(st.cardio, 'min', w.cardio?.name || 'Cardio', car) : ''}</div>`; // v1.64: no cardio, no cardio cell
}
function deltaTxt(v, base, d = 0, unit = '', invert = false) {
  if (v == null || base == null) return '';
  const diff = v - base; if (Math.abs(diff) < 10 ** -d / 2) return `<span class="delta">= 30-day avg</span>`;
  const better = invert ? diff < 0 : diff > 0;
  return `<span class="delta" style="color:var(${better ? '--good-ink' : '--warn-ink'})">${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff), d)}${unit} vs 30-day</span>`;
}
/* Exercise dropdowns (v1.57): grouped by muscle in the app's usual order, like the Body metric picker. `first` puts one
   muscle's group on top (Swap: the lift's own muscle). */
function exOpts(ids, sel, first) {
  const by = {}; for (const id of ids) { const g = GROUPS[exDef(id).g] ? exDef(id).g : 'other'; (by[g] = by[g] || []).push(id); }
  const gs = GROUP_ORDER.filter(g => by[g]).sort((a, b) => (b === first) - (a === first));
  return gs.map(g => `<optgroup label="${esc(GROUPS[g])}">${by[g].sort((a, b) => exDef(a).name.localeCompare(exDef(b).name)).map(id => `<option value="${id}" ${id === sel ? 'selected' : ''}>${esc(exDef(id).name)}</option>`).join('')}</optgroup>`).join('');
}
function rxTxt(it) { const d = exDef(it.ex); return `${defSets(it.ex)} × ${d.lo}${d.hi > d.lo ? '–' + d.hi : ''}`; }
function prevLine(exId, before, sid) { const sg = suggest(exId, before, usualCtx(exId, sid)), l = lastLine(exId, before); return [sg && sg.inj?.act !== 'skip' ? `<b class="aimtxt">Aim ${esc(suggestTxt(exId, sg))}</b>` : '', esc(l)].filter(Boolean).join(' · '); }
function restoreBoxHTML(r) { // what a backup holds and what restoring it would throw away (v1.79)
  const span = r.first ? `${fmtDMY(r.first)} to ${fmtDMY(r.last)}` : 'no sessions', where = window.GH_SYNC && GH.on() ? 'on every device and in your data repo' : 'on this device';
  const loss = r.newer ? `<p class="small" style="color:var(--bad-ink)">You’d lose ${r.newer} session${r.newer === 1 ? '' : 's'} logged after ${r.last ? fmtDMY(r.last) : 'it was made'}.</p>`
    : r.missing ? `<p class="small" style="color:var(--warn-ink)">${r.missing} session${r.missing === 1 ? '' : 's'} here ${r.missing === 1 ? 'isn’t' : 'aren’t'} in the backup and would be lost.</p>` : '';
  return `<div class="prev" id="restorebox"><b>Restore ${esc(r.file || 'this backup')}?</b>
    <p class="small dim">${r.at ? `Saved ${esc(fmtDMY(r.at))} · ` : ''}${r.n} session${r.n === 1 ? '' : 's'}, ${esc(span)}. You have ${r.here} now.</p>
    ${loss}<p class="xs muted">Everything is replaced ${where}: sessions, imported days and settings.</p>
    <div class="btnrow"><button class="btn sm danger" data-act="restoredo">Restore</button><button class="btn sm ghost" data-act="export" data-v="json">Back up current first</button><button class="link dim" data-act="restorecancel">Cancel</button></div></div>`;
}
function lastLine(exId, before) {
  const ix = lixEx(exId), n = nBefore(ix.list, before); // Best counts logged sets only; stated maxes just seed the Aim
  const b = n ? ix.logged[n - 1] : null; // logged sets only, same rule as new bests (v1.50)
  return b ? `Best ${fmtSet(exId, b.s)}` : ''; // v1.79: previews show Aim and Best only (he found last time noise there; the log shows it under each set). Never done: nothing
}

/* ---------- Today: the next session, then today's log once it's started ---------- */
/* Day navigation on Today: ‹ › step through past days (what was logged, with that day's WHOOP numbers) and coming days
   (the planned session with its Aims, or rest, with a toggle to plan rest). Tapping the Today tab comes back. */
const CHEV = d => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
function dayNav(off) { // v1.82: in the header, centred on the logo's row (WHOOP style); the middle button comes back to today
  const d = addDays(today(), off), lab = off === 0 ? 'Today' : off === -1 ? 'Yesterday' : off === 1 ? 'Tomorrow' : `${fmtDow(d)} ${fmtDate(d)}`;
  return `<button class="dn-a" data-act="dayoff" data-n="-1" aria-label="Previous day">${CHEV('M15 5l-7 7 7 7')}</button><span class="dn-slot"><button class="dn-m" data-act="dayoff" data-n="0" aria-label="${esc(off ? `${fmtDow(d)} ${fmtDate(d, { year: 'numeric' })}. Back to today` : 'Today')}">${esc(lab)}</button></span><button class="dn-a" data-act="dayoff" data-n="1" aria-label="Next day">${CHEV('M9 5l7 7-7 7')}</button>`;
}
function vDay(off) {
  const d = addDays(today(), off), h = ''; // the day and its arrows are in the header (v1.82)
  if (off < 0) return h + todayTop(d) + alcRow(d) + pastDayHTML(d) + whoopCard(d); // v1.81: that day's rings, tiles and alcohol answer
  return h + futureDayHTML(d, off) + stripHTML();
}
function pastDayHTML(d) {
  const w = STATE.w[d] && !emptyW(STATE.w[d]) ? STATE.w[d] : null;
  if (!w) return `<section class="card hero"><div class="card-h"><span class="eyebrow">Nothing logged</span></div><p class="dim small">No session or rest day was logged on this day.</p><button class="btn sm ghost" data-act="openlog" data-d="${d}">Log this day</button></section>`;
  if (w.rest) return `<section class="card hero"><div class="card-h"><span class="eyebrow">Rest day</span>${pill('', 'Logged')}</div><div><h1>Rest</h1></div>${w.cardio?.done ? `<p class="small dim">${esc(w.cardio.name)} · ${w.cardio.min || 0} min</p>` : ''}<button class="btn sm ghost" data-act="openlog" data-d="${d}">Open log</button></section>`;
  const st = wStats(w), dur = sessDur(w), prs = prsIn(w), ex = (w.ex || []).filter(e => doneSets(e).length);
  return `<section class="card hero"><div class="card-h"><span class="eyebrow">Logged</span>${pill('good', 'Done')}</div>
    <div><h1>${esc(sessName(w))}</h1><p class="focus">${esc(sessDef(w.s)?.focus || '')}</p></div>
    ${doneActs(w)}
    ${ex.length ? `<ul class="exlist">${ex.map(e => `<li><span>${esc(exDef(e.id).name)}</span><span class="rx">${esc(setsTxt(e.id, doneSets(e)))}</span></li>`).join('')}</ul>` : ''}
    ${prs.length ? `<div class="chips">${prs.slice(0, 6).map(p => `<span class="pill acc">${esc(exDef(p.id).name)} ${esc(fmtSet(p.id, p.s))}</span>`).join('')}</div>` : ''}
    <button class="btn wide ghost" data-act="openlog" data-d="${d}">Open log</button></section>`;
}
function injTag(exId, d) { const p = injPlan(exId, d); return p && p.act !== 'watch' ? ` <span class="injtag ${p.act}">${{ hold: 'Held', light: 'Lighter', skip: 'Skip' }[p.act]}</span>` : ''; } // injury marker on planned lifts (v1.57)
function planList(its, d, sid, cardio = true) {
  return `<ul class="exlist">${its.map(it => `<li><span>${esc(exDef(it.ex).name)}${injTag(it.ex, d)}</span><span class="rx">${rxTxt(it)}</span><span class="lt">${prevLine(it.ex, d, sid)}</span></li>`).join('')}
      ${cardio ? `<li><span>${esc(S().cardio.name)}</span><span class="rx">${S().cardio.min} min</span></li>` : ''}</ul>`;
}
function futureDayHTML(d, off) {
  const u = upcoming(off + 1)[off], sid = u.s, sd = sessDef(sid), o = order(), idx = o.indexOf(sid);
  if (sid === '_rest' || isRestSlot(sid)) return `<section class="card hero"><div class="card-h"><span class="eyebrow">${u.planned ? 'Planned rest' : 'Rest from your rotation'}</span></div>
    <div><h1>Rest</h1><p class="focus">${u.planned ? 'You planned this day off. The rotation waits, so the sessions after it move back a day.' : 'A rest slot in your rotation.'}</p></div>
    ${u.planned ? `<button class="btn sm ghost" data-act="restoff" data-date="${d}">Train this day instead</button>` : ''}</section>`;
  if (!sd) return '';
  return `<section class="card hero shero" style="${heroCol(sid)}"><div class="card-h"><span class="eyebrow">${u.swapped ? 'Swapped' : 'Planned'} · ${idx + 1} of ${o.length}</span></div>
    <div class="rot">${o.map((id, i) => `<i class="${i === idx ? 'on' : ''}"></i>`).join('')}</div>
    <div><h1>${esc(sd.name)}</h1><p class="focus">${esc(sd.focus || '')}</p></div>
    ${planList(sd.items.filter(it => S().ex[it.ex]), d, sid)}
    <div class="btnrow" style="justify-content:space-between"><span class="xs muted">${u.swapped ? 'Swapped for this day.' : 'Assumes you train each day until then.'}</span><span class="btnrow">${u.swapped ? `<button class="link dim" data-act="swapoff" data-date="${d}">Undo swap</button>` : ''}<button class="link dim" data-act="reston" data-date="${d}">Rest this day</button></span></div></section>`;
}
function vToday() {
  if (ui.dayOff) return vDay(ui.dayOff);
  const t = today(), w = STATE.w[t], sid = w ? w.s : sessionFor(t), sd = sessDef(sid), o = order(), idx = o.indexOf(sid);
  let h = ''; // v1.82: the day, its arrows and the streak live in the header
  const injDone = injActive(t).every(i => i.log?.[t] != null), inj = injBannerHTML(t); // v1.82: once today's pain is logged the card moves under Recovery
  if (!injDone) h += inj;
  const top = () => todayTop(t) + alcToday(t) + `<div class="myday"><h2>My day</h2><span class="eyebrow">${sd && !w?.rest ? `${esc(w ? sessName(w) : sd.name)}${idx >= 0 ? ` · ${idx + 1} of ${o.length}` : ''}` : 'Rest day'}</span></div>`; // v1.81; v1.110: on rest days too
  const tail = () => whoopCard() + (injDone ? inj : '') + stripHTML() + weekCard() + (injActive(t).length ? '' : injList().length ? '<button class="link dim" data-act="go" data-tab="injuries" style="align-self:center">Injuries</button>' : '<button class="link dim" data-act="injnew" style="align-self:center">Log an injury</button>');
  if (w && (!w.fin || ui.editToday)) return (ui.nav.length ? wBack() : '') + h + logBody(t) + (injDone ? inj : '') + stripHTML() + weekCard(); // the log; no rings, tiles or Recovery card while logging // the log, until you press Done (no Recovery card while logging, v1.36)
  h += top();
  if (w) return h + doneHero(w, idx, o) + tail();
  if (!sd) return h + `<section class="card"><p>Your programme has no sessions. Add one in Plan.</p><button class="btn" data-act="go" data-tab="plan">Open Plan</button></section>`;
  if (plannedRest(t) && !sd.rest) return h + oneOffRestHero(t, sid) + tail();
  if (sd.rest) return h + plannedRestHero(sid) + tail();
  h += `<section class="card hero shero" style="${heroCol(sid)}"><div class="card-h"><span class="eyebrow">Next up · ${idx + 1} of ${o.length}</span>${S().suggest !== false ? `<button class="pill ${S().goal === 'grow' ? 'acc' : ''}" data-act="goalflip" aria-label="Targets: ${esc(goalLabel())}. Tap to switch">${esc(goalLabel())}</button>` : ''}</div>
    <div class="rot">${o.map((id, i) => `<i class="${i === idx ? 'on' : i < idx ? 'done' : ''}"></i>`).join('')}</div>
    <div><h1>${esc(sd.name)}</h1><p class="focus">${esc(sd.focus || '')}</p></div>
    <button class="btn wide" data-act="start" data-id="${sid}">Log ${esc(sd.name)}</button>
    ${(() => { // v1.57: folded on Today so Recovery sits higher; past and coming days show the list open
      const its = sd.items.filter(it => S().ex[it.ex]), open = !!ui.todayEx, adj = its.filter(it => { const q = injPlan(it.ex, t); return q && q.act !== 'watch'; }).length;
      return `<button class="exsum" data-act="todayex" aria-expanded="${open}"><span>${its.length} exercise${its.length === 1 ? '' : 's'} · ${esc(S().cardio.name)}${adj ? ` · <b class="tn-inj">${adj} adjusted for injury</b>` : ''}</span><span class="chev">${ICON.down}</span></button>
        ${open ? planList(its, t, sid) : ''}`; })()}
    ${ui.pickSess === 'today' ? `<div class="sec"><span class="xs muted">Do a different session today. The rotation carries on from whichever you log.</span><div class="chips">${trainIds().map(id => `<button class="chip ${id === sid ? 'on' : ''}" data-act="setnext" data-id="${id}">${esc(sessDef(id).name)}</button>`).join('')}</div></div>`
      : `<div class="btnrow" style="justify-content:space-between"><button class="link" data-act="picktoday">Change today's session</button><button class="link dim" data-act="restday">Rest day instead</button></div>`}</section>`;
  return h + tail();
}
function doneHero(w, idx, o) { // today after Done: a summary, with the log one tap away
  if (w.rest) return `<section class="card hero"><div class="card-h"><span class="eyebrow">Rest day${isRestSlot(w.s) ? ' · planned' : ''}</span>${pill('', 'Logged')}</div>
    <div><h1>Rest</h1><p class="focus">${isRestSlot(w.s) ? 'Planned rest from your rotation.' : 'The rotation waits.'} Tomorrow: ${esc(slotName(upcoming(2)[1].s))}.</p></div>
    ${w.cardio?.done ? `<p class="small dim">${esc(w.cardio.name)} · ${w.cardio.min || 0} min</p>` : ''}
    <div class="btnrow" style="justify-content:space-between"><button class="btn sm ghost" data-act="edittoday">${w.cardio?.done || w.note ? 'Edit day' : 'Log cardio or notes'}</button><button class="link dim" data-act="unrest">Undo rest day</button></div></section>`;
  const prs = prsIn(w);
  return `<section class="card hero shero${ui.justDone ? ' just' : ''}" style="${heroCol(w.s)}"><div class="card-h"><span class="eyebrow">Logged today${idx >= 0 ? ` · ${idx + 1} of ${o.length}` : ''}</span>${pill('good', 'Done')}</div>
    ${idx >= 0 ? `<div class="rot">${o.map((id, i) => `<i class="${i === idx ? 'on' : i < idx ? 'done' : ''}"></i>`).join('')}</div>` : ''}
    <div><h1>${esc(sessName(w))}</h1><p class="focus">${esc(sessDef(w.s)?.focus || '')}</p></div>
    ${doneActs(w)}
    ${(() => { // v1.70: working sets against their Aims (replaced the tonnage comparison with the last same session)
      const a = aimsMet(w), nb = prs.length ? ` · ${prs.length} new best${prs.length > 1 ? 's' : ''}` : ''; if (!a.n) return nb ? `<p class="small dim">${nb.slice(3)}</p>` : '';
      const sh = a.short.slice(0, 3).map(x => `${exDef(x.id).name} set ${x.k}`).join(', ') + (a.short.length > 3 ? ` +${a.short.length - 3}` : '');
      return `<p class="small dim">Aims: ${a.met === a.n ? `all ${plur(a.n, 'set')} met` : `${a.met} of ${a.n} sets met · ${a.short.length} short (${esc(sh)})`}${nb}</p>`; })()}
    ${prs.length ? `<div class="chips">${prs.slice(0, 6).map(p => `<span class="pill acc">${esc(exDef(p.id).name)} ${esc(fmtSet(p.id, p.s))}</span>`).join('')}</div>` : ''}
    <button class="btn wide ghost" data-act="edittoday">Edit log</button></section>`;
}
const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 864e5);
function restRuns(dates) { // v1.140: sorted planned rest dates → [from, to] runs of consecutive days, so a trip away shows as one chip
  const r = []; for (const d of dates) { const last = r[r.length - 1]; if (last && addDays(last[1], 1) === d) last[1] = d; else r.push([d, d]); } return r;
}
function stripHTML() { // the next days; tap one to plan it as a rest day (or undo that)
  const up = upcoming(Math.max(5, order().length + 1)), t = today(), pick = up.find((u, i) => i > 0 && u.date === ui.restPick);
  const later = (S().restPlan || []).filter(d => d >= t).sort(), lab = d => `${fmtDow(d)} ${fmtDate(d)}`;
  let h = `<section class="sec"><div class="sec-h"><h2 class="wh2 gh">Coming up</h2><button class="link" data-act="restplan">${ui.restPlanOpen ? 'Done' : `Plan rest${later.length ? ` (${later.length})` : ''}`}</button></div><div class="strip">${up.map((u, i) => {
    const cls = `sd ${i === 0 ? (pick ? '' : 'now') + (u.done && isFin(STATE.w[u.date]) ? ' done' : '') : ''} ${u.s === '_rest' || isRestSlot(u.s) ? 'rest' : ''} ${u.planned || u.swapped ? 'planned' : ''} ${pick && pick.date === u.date ? 'pick' : ''}`;
    const inner = `<small>${i === 0 ? 'Today' : i === 1 ? 'Tmrw' : esc(fmtDow(u.date))}</small><b>${esc(slotName(u.s))}</b>`;
    return i > 0 ? `<button class="${cls}" data-act="strippick" data-date="${u.date}" aria-label="${esc(lab(u.date))}: ${esc(slotName(u.s))}">${inner}</button>` : `<div class="${cls}" data-now="1">${inner}</div>`; }).join('')}</div>`;
  if (pick) {
    const open = ui.swapOpen === pick.date, cur = pick.s === '_rest' || isRestSlot(pick.s) ? null : pick.s;
    h += `<div class="pickrow"><span><b>${esc(lab(pick.date))}</b> · ${pick.planned ? 'planned rest' : isRestSlot(pick.s) ? 'rest from your rotation' : esc(slotName(pick.s)) + (pick.swapped ? ' (swapped)' : '')}</span><span class="btnrow">${pick.swapped ? `<button class="btn sm ghost" data-act="swapoff" data-date="${pick.date}">Undo swap</button>` : `<button class="btn sm ghost" data-act="swapopen" data-date="${pick.date}">${open ? 'Close' : 'Change'}</button>`}${pick.planned ? `<button class="btn sm ghost" data-act="restoff" data-date="${pick.date}">Train this day</button>` : isRestSlot(pick.s) ? '' : `<button class="btn sm" data-act="reston" data-date="${pick.date}">Rest</button>`}</span>
      ${open ? `<div class="pickswap"><span class="xs muted">The rotation carries on from it, skipping anything between.</span><div class="chips">${trainIds().map(id => `<button class="chip ${id === cur ? 'on' : ''}" data-act="swapsess" data-date="${pick.date}" data-id="${id}">${esc(sessDef(id).name)}</button>`).join('')}</div></div>` : ''}</div>`;
  }
  if (ui.restPlanOpen) h += `<section class="card"><div class="card-h"><h2>Planned rest days</h2></div>
    ${later.length ? `<div class="chips">${restRuns(later).map(([a, b]) => { const one = a === b, l = one ? lab(a) : `${fmtDate(a)} to ${fmtDate(b)} · ${daysBetween(a, b) + 1} days`, op = !one && ui.restRun && a <= ui.restRun.b && b >= ui.restRun.a;
      return `<span class="pill plain restchip${op ? ' on' : ''}">${one ? esc(l) : `<button class="rr-lab" data-act="restrun" data-from="${a}" data-to="${b}" aria-expanded="${op}">${esc(l)}<span aria-hidden="true">${op ? ' ▴' : ' ▾'}</span></button>`}<button class="ed-x sm" data-act="restoffr" data-from="${a}" data-to="${b}" aria-label="Remove rest ${esc(one ? 'on ' + lab(a) : l)}">${ICON.x}</button></span>`; }).join('')}</div>
    ${ui.restRun ? (ds => ds.length ? `<div class="restdays"><p class="xs muted">Tap × on a day to train that day. The rest of the range stays planned.</p><div class="chips">${ds.map(d => `<span class="pill plain restchip">${esc(lab(d))}<button class="ed-x sm" data-act="restoff" data-date="${d}" aria-label="Train on ${esc(lab(d))} instead">${ICON.x}</button></span>`).join('')}</div></div>` : '')(later.filter(d => d >= ui.restRun.a && d <= ui.restRun.b)) : ''}` : '<p class="xs muted">None yet.</p>'}
    <div class="restadd"><label class="fl">From<input class="in" type="date" id="restadd" data-in="restadd" value="${ui.restDraft || ''}" min="${STATE.w[t] && !emptyW(STATE.w[t]) ? addDays(t, 1) : t}"></label><label class="fl">To<input class="in" type="date" id="restto" data-in="restto" value="${ui.restTo || ''}" min="${ui.restDraft || t}" placeholder="optional"></label><button class="btn" data-act="restaddgo" ${ui.restDraft ? '' : 'disabled'}>Add</button></div>
    <p class="xs muted">Tap a day above for this week, or pick dates here. Leave To blank for one day; a range (a trip away) plans every day in it. On a planned rest day the rotation waits, so the sessions after it move back a day. If a rest slot from your rotation is due that day, the planned rest just fills it.</p></section>`;
  return h + `</section>`;
}
function oneOffRestHero(t, sid) { // today was planned as a rest day
  return `<section class="card hero"><div class="card-h"><span class="eyebrow">Planned rest</span></div>
    <div><h1>Rest</h1><p class="focus">You planned today off. The rotation waits: ${esc(slotName(sid))} is next when you train.</p></div>
    <div class="sec"><span class="xs muted">Train anyway</span><div class="chips">${[sid, ...trainIds().filter(id => id !== sid)].filter(id => sessDef(id)).map(id => `<button class="chip ${id === sid ? 'on' : ''}" data-act="start" data-id="${id}">${esc(sessDef(id).name)}</button>`).join('')}</div></div>
    <div class="btnrow" style="justify-content:space-between"><button class="btn sm ghost" data-act="restday">Log rest day</button><button class="link dim" data-act="restoff" data-date="${t}">Cancel planned rest</button></div></section>`;
}
function plannedRestHero(sid) {
  const o = order(), idx = o.indexOf(sid), sd = sessDef(sid);
  return `<section class="card hero"><div class="card-h"><span class="eyebrow">Planned rest · ${idx + 1} of ${o.length}</span></div>
    <div class="rot">${o.map((id, i) => `<i class="${i === idx ? 'on' : i < idx ? 'done' : ''}"></i>`).join('')}</div>
    <div><h1>${esc(sd.name)}</h1><p class="focus">Nothing to log. If you don't train today, the rotation moves on to ${esc(slotName(nextAfter(sid)))} tomorrow.</p></div>
    <div class="sec"><span class="xs muted">Train anyway</span><div class="chips">${trainIds().map(id => `<button class="chip" data-act="start" data-id="${id}">${esc(sessDef(id).name)}</button>`).join('')}</div></div></section>`;
}
function weekCard() {
  const t = today(), ws = weekStart(t);
  const wk = Object.values(STATE.w).filter(w => w.date >= ws && w.date <= t && !w.rest && !emptyW(w));
  const sets = sum(wk.map(w => wStats(w).sets)), card = sum(wk.map(w => wStats(w).cardio));
  const kg = sum(wk.map(w => wStats(w).kg));
  const prs = wk.flatMap(w => prsIn(w));
  return `<section class="card"><div class="card-h"><h2>This week</h2><span class="eyebrow">from ${esc(fmtDate(ws))}</span></div>
    <div class="wtiles4">${[['Sessions', wk.length, ''], ['Working sets', sets, ''], ['Cardio', card, 'min'], ['Moved', kg ? fmt(kg / 1000, 1) : '–', kg ? 't' : '']].map(([l, v, u]) => `<div data-live="${l}"><span class="wlab">${l}</span><b class="wnum">${v}${u ? `<small>${u}</small>` : ''}</b></div>`).join('')}</div>
    ${prs.length ? `<div class="sec"><span class="xs muted">New bests this week</span><div class="chips">${prs.slice(0, 6).map(p => `<span class="pill acc">${esc(exDef(p.id).name)} ${esc(fmtSet(p.id, p.s))}</span>`).join('')}</div></div>` : ''}</section>`;
}

/* ---------- WHOOP on Today: only this morning's numbers, so nothing stale shows ---------- */
/* v1.81: the Recovery card (whoopCard) and Today's rings live in whoop.js */

/* ---------- Injuries (v1.57) ---------- */
function injBannerHTML(d) { // Today (v1.58: compact): each active injury, a daily pain check, and how much of today's session changes
  const act = injActive(d); if (!act.length) return '';
  const w = STATE.w[d], sid = w && !w.rest ? w.s : sessionFor(d), ids = w && !w.rest ? (w.ex || []).map(e => e.id) : (sessDef(sid)?.items || []).map(it => it.ex);
  const n = ids.filter(id => { const p = injPlan(id, d); return p && p.act !== 'watch'; }).length;
  const row = (i, k) => { const v = i.log?.[d];
    const next = v === 0 && i.sev !== 'niggle' ? `<button class="link inline" data-act="injstep" data-id="${i.id}">Step it down to a niggle</button>`
      : v === 0 && i.sev === 'niggle' && (() => { const l = Object.entries(i.log || {}).filter(([x]) => x <= d).sort().slice(-2); return l.length === 2 && l.every(([, p]) => p <= 2); })() ? `<button class="link inline" data-act="injheal" data-id="${i.id}">Pain-free twice: mark it healed</button>` : '';
    return `<div class="ib-h"><span><b>${esc(injLabel(i))}</b> · ${esc(INJ_SEV[i.sev]?.[0] || '')}${!k && n ? ` · ${n} lift${n === 1 ? '' : 's'} adjusted` : ''}${v != null ? ` · today ${v === 0 ? 'no pain' : PAIN_LV.find(x => x[0] === v)?.[1] || v}` : ''}</span>${k ? '' : '<button class="link inline" data-act="go" data-tab="injuries">Manage</button>'}</div>
      ${v == null ? injDayChips(i, d) : ''}${next}`; }; // answered: the buttons go; change it under Manage (v1.59)
  return `<section class="card injbanner">${act.map(row).join('')}</section>`;
}
function injDayChips(i, d) { const v = i.log?.[d]; return `<div class="chips four" role="group" aria-label="${esc(injLabel(i))} today">${PAIN_LV.map(([p, l]) => `<button class="chip ${v === p ? 'on' : ''}${p >= 5 ? ' hot' : ''}" data-act="injday" data-id="${i.id}" data-v="${p}" aria-pressed="${v === p}">${p === 0 ? 'No pain' : l}</button>`).join('')}</div>`; }
const INJ_ACT = { watch: 'Pain check', hold: 'No increases', light: 'Lighter', skip: 'Skip' };
function injEffects(inj, d) { // per training session: the lifts this injury changes
  const out = [];
  for (const sid of trainIds()) { const rows = []; for (const it of sessDef(sid).items) { if (!S().ex[it.ex]) continue; const v = injVerdict(it.ex, inj, d, true); if (v) rows.push({ id: it.ex, v }); } if (rows.length) out.push({ sid, rows }); }
  return out;
}
function vInjuries() {
  if (ui.injForm) return injFormHTML();
  const t = today(), all = injList(), act = all.filter(i => !i.end || i.end > t), done = all.filter(i => i.end && i.end <= t);
  let h = `<div class="page-h sub"><span class="eyebrow">Train around it</span><button class="btn sm" data-act="injnew">Log one</button></div>
    ${act.length ? '' : `<section class="card"><p class="small dim">Log where it hurts and how bad it is. Lifts that load it get lighter, held or skipped, with a pain check after each one, and those sessions don\u2019t count against your strength. Sharp, swelling or worsening pain is worth getting checked.</p></section>`}`;
  for (const i of act) {
    const eff = injEffects(i, t), inSess = new Set(eff.flatMap(e => e.rows.map(r => r.id)));
    const others = Object.keys(S().ex).filter(id => S().ex[id].name && !inSess.has(id) && !injVerdict(id, i, t, false));
    const pains = []; for (const id of new Set([...inSess, ...Object.keys(i.ex || {})])) for (const x of painHist(id, i, addDays(t, 1))) pains.push({ id, ...x });
    pains.sort((a, b) => a.date < b.date ? 1 : -1);
    h += `<section class="card"><div class="card-h"><h2>${esc(injLabel(i))}</h2>${pill(i.sev === 'niggle' ? 'warn' : 'inj', INJ_SEV[i.sev]?.[0] || '')}</div>
      <p class="xs muted">Since ${esc(fmtDow(i.start))} ${esc(fmtD(i.start))} · ${diffDays(i.start, t) + 1} day${diffDays(i.start, t) ? 's' : ''}</p>
      ${i.note ? `<p class="small">${esc(i.note)}</p>` : ''}
      <div class="painchk"><span>How it feels today</span>${injDayChips(i, t)}</div>
      ${eff.length ? eff.map(e => `<div class="sec"><span class="xs muted">${esc(sessDef(e.sid).name)}</span><ul class="exlist injfx">${e.rows.map(r => `<li><span>${esc(exDef(r.id).name)}</span><span class="rx"><span class="injtag ${r.v.act}">${INJ_ACT[r.v.act]}</span></span>
        <span class="lt">${i.ex?.[r.id] ? `<button class="link inline" data-act="injex" data-id="${i.id}" data-k="${r.id}" data-v="">${i.ex[r.id] === 'keep' ? 'Adjust it again' : 'Remove'}</button>` : r.v.act !== 'watch' ? `<button class="link inline" data-act="injex" data-id="${i.id}" data-k="${r.id}" data-v="keep">Doesn\u2019t hurt: train it normally</button>` : ''}</span></li>`).join('')}</ul></div>`).join('') : '<p class="small dim">None of your Plan lifts load this area.</p>'}
      ${others.length ? `<label class="fl">Something else hurts?<select class="in" data-in="injadd" data-id="${i.id}"><option value="">Add a lift\u2026</option>${exOpts(others)}</select></label>` : ''}
      ${pains.length ? `<div class="sec"><span class="xs muted">Pain logged after lifts</span><ul class="exlist recent">${pains.slice(0, 8).map(p => `<li><span>${esc(exDef(p.id).name)}<small class="xs muted"> · ${esc(fmtD(p.date))}</small></span><span class="rx"><span class="pp p${p.pain}">${esc(PAIN_LV.find(x => x[0] === p.pain)?.[1] || p.pain)}</span></span></li>`).join('')}</ul></div>` : ''}
      <div class="btnrow" style="justify-content:space-between"><button class="btn sm ghost" data-act="injedit" data-id="${i.id}">Edit</button><button class="btn sm" data-act="injheal" data-id="${i.id}">It\u2019s healed</button></div></section>`;
  }
  if (done.length) h += `<section class="card flat"><div class="card-h"><h2>Healed</h2></div><ul class="exlist">${done.map(i => `<li><span>${esc(injLabel(i))} <small class="xs muted">${esc(INJ_SEV[i.sev]?.[0] || '')}</small></span><span class="rx">${esc(fmtD(i.start))} \u2013 ${esc(fmtD(i.end))}</span>
    <span class="lt"><button class="link inline" data-act="injreopen" data-id="${i.id}">Hurting again</button> · <button class="link inline danger" data-act="injdel" data-id="${i.id}">${ui.confirm === 'injdel' + i.id ? 'Tap again to delete' : 'Delete'}</button></span></li>`).join('')}</ul></section>`;
  return h;
}
function injFormHTML() {
  const f = ui.injForm, t = today(), chip = (k, v, l) => `<button type="button" class="chip ${f[k] === v ? 'on' : ''}" data-act="injset" data-k="${k}" data-v="${v}">${esc(l)}</button>`;
  let h = `<section class="card"><div class="fl"><span>Where</span><div class="chips">${Object.entries(INJ_AREAS).map(([k, l]) => chip('area', k, l)).join('')}</div></div>
    ${INJ_SIDED.has(f.area) ? `<div class="fl"><span>Side</span><div class="chips">${chip('side', 'left', 'Left')}${chip('side', 'right', 'Right')}${chip('side', 'both', 'Both')}</div></div>` : ''}
    <div class="fl"><span>How bad</span><div class="sev">${Object.entries(INJ_SEV).map(([k, [l, d]]) => `<button type="button" class="sevb ${f.sev === k ? 'on' : ''}" data-act="injset" data-k="sev" data-v="${k}"><b>${esc(l)}</b><span>${esc(d)}</span></button>`).join('')}</div></div>
    <div class="fields" style="grid-template-columns:minmax(0,1fr)"><label class="fl">Started<input class="in" type="date" id="injstart" data-in="injstart" value="${f.start}" max="${t}"></label>
    <label class="fl">Notes or physio advice<textarea class="in" id="injnote" data-in="injnote" placeholder="Optional, e.g. no overhead pressing for 2 weeks">${esc(f.note || '')}</textarea></label></div></section>`;
  if (f.area && f.sev) {
    const eff = injEffects({ ...f, ex: f.ex || {} }, t);
    h += `<section class="card flat"><div class="card-h"><h2>What changes</h2></div>${eff.length ? eff.map(e => `<div class="sec"><span class="xs muted">${esc(sessDef(e.sid).name)}</span><ul class="exlist injfx">${e.rows.map(r => `<li><span>${esc(exDef(r.id).name)}</span><span class="rx"><span class="injtag ${r.v.act}">${INJ_ACT[r.v.act]}</span></span></li>`).join('')}</ul></div>`).join('') : '<p class="small dim">None of your Plan lifts load this area.</p>'}
      ${f.sev === 'noload' ? '<p class="xs redflag">If any load on it hurts, it\u2019s worth getting it looked at.</p>' : ''}</section>`;
  }
  return h + `<button class="btn wide" data-act="injsave" ${f.area && f.sev ? '' : 'disabled'}>${f.id ? 'Save changes' : 'Save injury'}</button>`;
}

/* ---------- Log: one day's session. Today's renders inside Today; past days open from History ---------- */
function vLog() {
  const d = ui.logDate || today(), t = today();
  // v1.110: back chevron and the day in the header; day stepping like Healthspan's week nav
  return `<div class="hsnav lognav"><button class="iconbtn" data-act="logday" data-n="-1" aria-label="Previous day">${HS_CHEV(1)}</button><b>${esc(fmtDate(d, { weekday: 'long', year: 'numeric' }))}</b><button class="iconbtn" data-act="logday" data-n="1" aria-label="Next day">${HS_CHEV(0)}</button></div>` + logBody(d);
}
function sessTopTxt(w) { // the session bar's line: done working sets of all working sets, and tonnage (v1.51: warm-ups out of both, rebuilt whole on every change)
  const sd = sessDef(w.s), st = wStats(w), n = sum((w.ex || []).map(e => e.sets.filter(x => x.t !== 'w').length));
  return `${sd?.focus ? sd.focus + ' · ' : ''}${st.sets} / ${plur(n, 'set')}${st.kg ? ` · ${fmt(st.kg / 1000, 1)} t moved` : ''}`;
}
// v1.67: today's log offers Done only once every set has weight and reps; until then Save keeps it in progress
function endBtn(w) { return allFilled(w) ? `<button class="btn wide" id="logend" data-act="logdone">Done</button>` : `<button class="btn wide" id="logend" data-act="logkeep">Save</button>`; }
function logBody(d) {
  const w = STATE.w[d], t = today(), past = d < t;
  let h = '';
  if (past && w && !emptyW(w) && ui.logEdit !== d) return readLogHTML(w); // v1.46: a past day opens read-only; Edit unlocks it
  const saveBtn = `<button class="btn sm" data-act="logsave">Save</button>`, doneBtn = past ? `<button class="btn wide" data-act="logsave">Save</button>` : endBtn(w);
  if (w && w.rest) {
    if (autoCardio(w)) saveW(w.date);
    h += `<section class="card"><div class="card-h"><h2>Rest day</h2>${past ? saveBtn : isRestSlot(w.s) ? pill('', 'Planned') : pill('', 'Logged')}</div><p class="small dim">No lifting logged.${d === t ? ` ${isRestSlot(w.s) ? 'Planned rest from your rotation.' : 'The rotation waits.'} Tomorrow: ${esc(slotName(sessionFor(addDays(d, 1))))}.` : ''} Cardio and notes are optional.</p>
      <div class="btnrow"><button class="link" data-act="unrest">Undo rest day</button></div></section>`;
    h += cardioCard(w);
    h += `<section class="card"><label class="fl">Notes<textarea class="in" id="wnote" data-in="note" placeholder="Optional">${esc(w.note || '')}</textarea></label></section>`;
    h += doneBtn;
    return h;
  }
  if (!w) {
    const o = trainIds(), due = sessionFor(d), sid = ui.pickSess && sessDef(ui.pickSess) ? ui.pickSess : nextTraining(due), sd = sessDef(sid);
    if (!sd) return h + `<section class="card"><p>Add a session in Plan first.</p></section>`;
    h += `<section class="card"><div class="card-h"><span class="eyebrow">No session on this day</span>${isRestSlot(due) ? pill('', 'Planned rest') : ''}</div>
      <div class="chips">${o.map(id => `<button class="chip ${id === sid ? 'on' : ''}" data-act="picksess" data-id="${id}">${esc(sessDef(id).name)}</button>`).join('')}</div>
      ${planList(sd.items.filter(it => S().ex[it.ex]), d, sid, false)}
      <button class="btn wide" data-act="start" data-id="${sid}">Log ${esc(sd.name)}</button>
      <button class="link dim" data-act="restday" style="align-self:flex-start">Mark as a rest day</button></section>`;
    return h;
  }
  const sd = sessDef(w.s), st = wStats(w), dur = sessDur(w), wl = whoopLiftMin(w.date);
  const empty = emptyW(w);
  h += `<div class="sess-top"><div class="t"><b>${esc(sessName(w))}</b><small>${esc(sessTopTxt(w))}</small></div>
    ${past && !empty ? saveBtn : w.tm && !w.fin ? `<span class="pill acc tmr${w.tm.at ? '' : ' paused'}" id="sesstm"${w.tm.at ? ' data-run="1"' : ''} aria-label="Session time">${fmtClock(tmSec(w))}</span>` : dur ? pill('acc', fmtDur(dur)) : ''}</div>`;
  if (empty) h += `<div class="btnrow" style="justify-content:space-between"><span class="xs muted">Nothing logged yet.</span><button class="link dim" data-act="cancelw">Not training? Cancel session</button></div>`;
  const ln = lastSessionNote(w);
  if (ln) h += `<section class="card flat lastnote"><span class="eyebrow">Last ${esc(sessName(ln))} · ${esc(fmtDate(ln.date))}</span><p class="small">${esc(ln.note.trim())}</p></section>`;
  const lifts = whoopActs(w.date, LIFT_RE);
  if (lifts.length) h += actChips(w.date, lifts);
  normSets(w); if (autoCardio(w)) saveW(w.date);
  const prSet = new Set(prsIn(w).map(p => p.s));
  h += `<div class="exs" data-list="logex">${w.ex.map((e, i) => exCard(w, e, i, prSet)).join('')}</div>`; // drag handles reorder this day's exercises (v1.39)
  h += pickerHTML(w);
  h += extrasHTML(w, wl);
  h += `<section class="card"><label class="fl">Session notes<textarea class="in" id="wnote" data-in="note" placeholder="Anything worth remembering next time">${esc(w.note || '')}</textarea></label></section>`;
  h += doneBtn;
  h += `<button class="link danger delw" data-act="delw1" style="align-self:flex-start">Delete this session</button>`; // two taps (v1.36)
  return h;
}
/* v1.64: cardio and workout duration fold into one row (WHOOP fills both); open it to pick the cardio type or type minutes. */
function extrasHTML(w, wl) {
  const c = w.cardio, open = !!ui.extrasOpen, dur = sessDur(w);
  const bits = [c === null ? 'no cardio' : c?.done ? `${c.name} ${fmt(c.min || 0, 0)} min${c.src === 'whoop' ? ` (${devName(w.date)})` : ''}` : `${(c?.name || S().cardio.name)} not logged`, dur ? `${fmtDur(dur)}${wl != null ? ` (${devName(w.date)})` : ''}` : ''].filter(Boolean);
  let h = `<button class="exsum" data-act="extras" aria-expanded="${open}"><span>Cardio and duration · ${esc(bits.join(' · '))}</span><span class="chev">${ICON.down}</span></button>`;
  if (!open) return h;
  return h + cardioCard(w) + `<section class="card">${wl != null ? `<div class="fl"><span>Workout duration</span><b class="roval">${esc(fmtDur(wl * 60))} <small>${devName(w.date)}</small></b></div>` : `<label class="fl">Workout duration (min)<input class="in" id="wdur" inputmode="numeric" data-in="durmin" value="${w.durMin ?? ''}" placeholder="optional"></label>`}</section>`;
}
function readLogHTML(w) { // a past day's log to look at: nothing here can be changed until Edit
  const edit = `<button class="btn sm ghost" data-act="logedit">Edit</button>`, note = (w.note || '').trim();
  const noteCard = note ? `<section class="card flat"><span class="eyebrow">Session notes</span><p class="small">${esc(note)}</p></section>` : '';
  if (w.rest) return `<section class="card hero"><div class="card-h"><span class="eyebrow">Rest day${isRestSlot(w.s) ? ' · planned' : ''}</span>${edit}</div><div><h1>Rest</h1></div>
    ${w.cardio?.done ? doneActs(w) : '<p class="small dim">No cardio logged.</p>'}</section>` + noteCard + whoopCard(w.date);
  const prs = prsIn(w), prSet = new Set(prs.map(p => p.s)), acts = [...whoopActs(w.date, LIFT_RE), ...(w.cardio?.done && w.cardio.src === 'whoop' ? whoopCardio(w.date, w.cardio.name) : [])];
  const ex = (w.ex || []).filter(e => doneSets(e).length || (e.note || '').trim());
  const row = e => { // one set per line, tagged W (warm-up), D (drop) or its working-set number (v1.47)
    let k = 0; const ls = (e.sets || []).filter(s => s.done && s.r > 0).map(s => { const tag = s.t === 'w' ? 'W' : s.t === 'd' ? 'D' : String(++k);
      return `<span class="rs${prSet.has(s) ? ' rpr' : ''}${s.t === 'w' ? ' rw' : ''}"><i>${tag}</i><span>${esc(fmtSet(e.id, s))}</span></span>`; });
    const nt = (e.note || '').trim();
    return `<li><span>${esc(exDef(e.id).name)}</span><span class="rx">${ls.join('') || '–'}</span>${nt ? `<span class="lt">${esc(nt)}</span>` : ''}</li>`; };
  return `<section class="card hero"><div class="card-h"><span class="eyebrow">Logged${sessDef(w.s)?.focus ? ` · ${esc(sessDef(w.s).focus)}` : ''}</span>${edit}</div>
    <div><h1>${esc(sessName(w))}</h1></div>
    ${doneActs(w)}
    ${prs.length ? `<div class="chips">${prs.slice(0, 6).map(p => `<span class="pill acc">${esc(exDef(p.id).name)} ${esc(fmtSet(p.id, p.s))}</span>`).join('')}</div>` : ''}</section>
    ${ex.length ? `<section class="card"><div class="card-h"><h2>Exercises</h2><span class="eyebrow">${ex.length}</span></div><ul class="exlist ro">${ex.map(row).join('')}</ul></section>` : ''}` + noteCard + whoopCard(w.date);
}
/* Add exercise (v1.36): a searchable list ranked for the day: the session's own muscles, then muscles its lifts also work
   and the same movement pattern (push, pull, legs), then abs, then the rest; most recently used first within each. */
// PATTERN (push, pull, legs by muscle) lives in engine.js since v1.57
function pickerHTML(w) { // v1.122: the list opens as a sheet over the page (renderPick in boot.js); the log only holds the button
  pickFor = w;
  return `<button class="btn ghost wide" data-act="pickopen">+ Exercise</button>`;
}
function pickSheetHTML(w) {
  const inW = new Set(w.ex.map(e => e.id)), sd = sessDef(w.s);
  const ids = [...(sd?.items || []).map(it => it.ex), ...w.ex.map(e => e.id)];
  const G = new Set(ids.map(id => exDef(id).g)), G2 = new Set(ids.flatMap(id => exDef(id).g2 || SECONDARY[id] || []));
  const P = new Set([...G].map(g => PATTERN[g]).filter(Boolean)); // push, pull, legs: the day's movement patterns
  const rank = x => G.has(x.g) ? 0 : G2.has(x.g) || P.has(PATTERN[x.g]) ? 1 : x.g === 'abs' ? 2 : 3;
  const used = id => { const l = lixEx(id).list; return l.length ? l[l.length - 1].date : ''; };
  const all = Object.entries(S().ex).filter(([id, x]) => !inW.has(id) && x.name).map(([id, x]) => ({ id, x, u: used(id), k: rank(x) }))
    .sort((a, b) => (a.k - b.k) || (b.u > a.u ? 1 : b.u < a.u ? -1 : 0) || a.x.name.localeCompare(b.x.name));
  all.forEach(r => { r.day = r.k <= 1; });
  const row = r => `<li data-q="${esc(exHay(r.x))}"><button data-act="addexid" data-id="${r.id}"><span>${esc(r.x.name)}</span><small>${esc(GROUPS[r.x.g] || '')}${r.u ? ` · last ${esc(fmtDate(r.u))}` : ''}</small></button></li>`;
  const day = all.filter(r => r.day), rest = all.filter(r => !r.day);
  return `<div class="psheet" role="dialog" aria-modal="true" aria-label="Add exercise"><div class="ps-h"><h3>Add exercise</h3><button class="link dim" data-act="pickopen">Close</button></div>
    <div class="srch">${ICON.search}<input class="in left" id="pickq" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search by name or muscle" aria-label="Search exercises" value="${esc(ui.pick.q || '')}"></div>
    <ul class="picklist">${day.length ? `<li class="pg">For ${esc(sessName(w))}</li>${day.map(row).join('')}` : ''}${rest.length ? `<li class="pg">Everything else</li>${rest.map(row).join('')}` : ''}</ul>
    <p class="xs muted pickempty" hidden>No match.</p></div>`;
}
function exHistHTML(exId, before) { // the last few sessions of a lift, for a quick look mid-workout
  const rows = [];
  for (const w of workoutsSorted().reverse()) { if (w.date >= before) continue; const e = (w.ex || []).find(x => x.id === exId && doneSets(x).length); if (e) rows.push({ date: w.date, sets: doneSets(e), note: e.note }); if (rows.length >= 6) break; }
  if (!rows.length) return `<div class="exhist"><p class="xs muted">No earlier sessions of this lift yet.</p></div>`;
  return `<div class="exhist"><ul>${rows.map(r => `<li><span class="mono xs">${esc(fmtDate(r.date))}</span><span>${esc(setsTxt(exId, r.sets))}${r.note && r.note.trim() ? `<small>${esc(r.note.trim())}</small>` : ''}</span></li>`).join('')}</ul>
    <button class="link" data-act="liftgo" data-id="${exId}">Strength trend</button></div>`;
}
function exMoreHTML(w, e, i) { // swap keeps the slot and set count; same muscle group listed first
  const inW = new Set(w.ex.map(x => x.id)), ids = Object.keys(S().ex).filter(id => !inW.has(id) && S().ex[id].name);
  return `<div class="ex-more"><label class="fl">Swap for<select class="in" id="swap${i}" data-in="swapex" data-e="${i}"><option value="">Choose…</option>${exOpts(ids, null, exDef(e.id).g)}</select></label>
    ${doneSets(e).length ? `<p class="xs muted">Swapping clears the sets logged for ${esc(exDef(e.id).name)}.</p>` : ''}
    <div class="btnrow" style="justify-content:space-between">${e.sets.length > 1 ? `<button class="link dim" data-act="remset" data-e="${i}">Remove last set</button>` : '<span></span>'}<button class="link danger" data-act="remex" data-e="${i}">Remove exercise</button></div>
    ${injPlan(e.id, w.date) ? '' : `<button class="link dim" data-act="injnew" data-id="${e.id}" style="align-self:flex-start">Hurts? Log an injury</button>`}</div>`;
}
function orderLine(w, i) { // v1.43: the lift is in another slot than usual, and the Aim allows for it
  const id = w.ex[i].id, f = ordNote(id, ctxLog(w, i), w.s); if (!f) return '';
  const us = usualSid(id, w.s), slot = us ? sessDef(us).items.filter(it => S().ex[it.ex]).findIndex(it => it.ex === id) + 1 : 0, other = us && us !== w.s ? ` in ${esc(sessDef(us).name)}` : ''; // another split's slot when it isn't in this one's Plan
  return `<p class="ex-order">${ordinal(i + 1)} today${slot ? `, usually ${ordinal(slot)}${other}` : ''} · Aim ${f > 0 ? '+' : '−'}${fmt(Math.abs(f) * 100, 0)}% for that</p>`;
}
/* v1.76: an exercise folds to one line once every set is filled, so the log stays readable. Tap it to open; an opened card
   stays open (ui.exOpen, by date and lift) until folded again or a set is emptied. Not while More or a note is open, or the
   injury pain check is unanswered. A past log being edited starts open; its cards fold as they're filled or folded (ui.exFold). */
function exKey(w, e) { return w.date + '|' + e.id; }
function exShut(w, e, i) { const k = exKey(w, e); return exFilled(e) && !ui.exOpen.has(k) && (w.date >= today() || ui.exFold.has(k)) && ui.exMore !== i && ui.exNote !== i && !(painAsk(e.id, w.date) && e.pain == null); }
function exShutHTML(w, e, i, prSet) {
  const def = exDef(e.id), ds = doneSets(e), nw = e.sets.filter(s => s.t === 'w').length, pr = e.sets.some(s => prSet.has(s));
  const sub = (ds.length ? setsTxt(e.id, ds) : 'Warm-ups only') + (nw ? ` · ${nw} warm-up${nw > 1 ? 's' : ''}` : '');
  return `<section class="card ex shut${pr ? ' pr' : ''}" id="ex${i}" data-dragitem data-i="${i}"><div class="ex-h">${w.ex.length > 1 ? `<span class="grip" data-grip="ex" aria-label="Drag to reorder ${esc(def.name)}" role="button" tabindex="-1">${ICON.grip}</span>` : ''}<button class="ex-sum" data-act="exopen" data-e="${i}" aria-expanded="false" aria-label="${esc(def.name)}, done. Tap to open"><span class="mark" aria-hidden="true">${ICON.tick}</span><span class="t"><h3>${esc(def.name)}</h3><small>${pr ? '<b>New best</b> · ' : ''}${esc(sub)}</small></span><span class="chev">${ICON.down}</span></button></div></section>`;
}
/* Reps left (v1.117): one button per working set, F (to failure) or 1-4. Blank sets count as the lift's reserve (0 unless
   the lift sets one), shown faint; a tap cycles F, 1, 2, 3, 4 and stores s.q. It also marks the set done, as the tick did. */
function rirTxt(n) { return n ? `${n} rep${n === 1 ? '' : 's'} in reserve` : 'to failure'; }
function rqVal(e, s) { return s.q != null ? s.q : exRir(e.id); }
function rqBtn(e, i, j, s) { const v = rqVal(e, s), set = s.q != null;
  return `<button class="rq${set ? ' on' : ''}" data-act="setq" data-e="${i}" data-s="${j}" aria-label="Set ${j + 1}: ${v ? plur(v, 'rep') + ' left' : 'to failure'}${set ? '' : ', the default'}. Tap to change">${v ? v : 'F'}</button>`; }
function exCard(w, e, i, prSet) {
  if (exShut(w, e, i)) return exShutHTML(w, e, i, prSet);
  const def = exDef(e.id), u = UNITS[def.u] || UNITS.kg, open = ui.exHist === i;
  const ph = (v, dflt) => v != null ? fmt(v, 2).replace(/,/g, '') : dflt, sg = aimIn(w, i), back = setAim(e.id, w.date, 1, sg);
  const last = lastFor(e.id, w.date), nWork = e.sets.filter(s => s.t !== 'w').length;
  let k = 0; // working-set number
  const rows = e.sets.map((s, j) => {
    const warm = s.t === 'w', a = rowAim(e, j, w.date, sg), kk = warm ? null : k++, prev = !warm && last ? last.sets[kk] : null;
    const tag = warm ? 'W' : s.t === 'd' ? 'D' : String(kk + 1), lbl = warm ? 'warm-up' : s.t === 'd' ? 'drop set' : 'working set';
    const box = (key, val, phv, im, aria) => `<div class="stp"><button class="sb" data-act="step" data-e="${i}" data-s="${j}" data-k="${key}" data-d="-1" tabindex="-1" aria-label="${aria} down">−</button><input class="in" id="${key}${i}_${j}" inputmode="${im}" enterkeyhint="next" data-in="${key}" data-e="${i}" data-s="${j}" value="${val ?? ''}" placeholder="${phv}" aria-label="Set ${j + 1} ${aria}"><button class="sb" data-act="step" data-e="${i}" data-s="${j}" data-k="${key}" data-d="1" tabindex="-1" aria-label="${aria} up">+</button></div>`;
    return `<div class="swr" data-e="${i}" data-s="${j}"><button class="setdel" data-act="delset" data-e="${i}" data-s="${j}" tabindex="-1" aria-label="Delete set ${j + 1}">${ICON.trash}</button><div class="set ${s.done ? 'done' : ''} ${prSet.has(s) ? 'pr' : ''} ${warm ? 'warm' : ''} ${s.t === 'd' ? 'dset' : ''}" id="row${i}_${j}"><button class="sn" data-act="settype" data-e="${i}" data-s="${j}" aria-label="Set ${j + 1}: ${lbl}. Tap to change">${tag}</button>
      ${box('w', s.w, ph(a ? a.w : s.pw, def.u === 'bw' ? '0' : '–'), 'decimal', esc(u.label))}
      ${box('r', s.r, ph(a ? a.r : s.pr, '–'), 'numeric', 'reps')}
      ${warm ? `<button class="mark rmw" data-act="remwarm" data-e="${i}" data-s="${j}" tabindex="-1" aria-label="Remove this warm-up">×</button>` : rqBtn(e, i, j, s)}${prev ? `<span class="lastset">Last ${esc(fmtSet(e.id, prev))}</span>` : ''}</div></div>`;
  }).join('');
  const meta = def.note ? esc(def.note) : ""; // v1.56: Last and Best live under each set row now, not here
  return `<section class="card ex" id="ex${i}" data-dragitem data-i="${i}"><div class="ex-h">${w.ex.length > 1 ? `<span class="grip" data-grip="ex" aria-label="Drag to reorder ${esc(def.name)}" role="button" tabindex="-1">${ICON.grip}</span>` : ''}<button class="ex-name" data-act="exhist" data-e="${i}" aria-expanded="${open}"><h3>${esc(def.name)}</h3><span class="chev">${ICON.down}</span></button>${exFilled(e) ? `<button class="iconbtn fold" data-act="exfold" data-e="${i}" aria-label="Fold ${esc(def.name)}">${ICON.up}</button>` : `<span class="rx">${def.lo}${def.hi > def.lo ? '–' + def.hi : ''} reps</span>`}</div>
    ${open ? exHistHTML(e.id, w.date) : ''}
    ${injCardHTML(w, e, i)}
    ${sg && sg.inj?.act !== 'skip' ? `<p class="aim"><b>Aim ${esc(suggestTxt(e.id, sg))}</b>${nWork > 1 && back?.back ? `, then ${esc(fmtLoad(e.id, back.w))}${def.u === 'kg' ? ' kg' : ''}` : ''} · ${esc(rirTxt(sg.rir))}${sg.inj ? (sg.f < 1 ? ` · ${fmt(sg.f * 100, 0)}% for the injury` : sg.inj.act === 'hold' ? ' · held for the injury' : '') : S().goal === 'grow' ? ' · overload' : ''}</p>` : ''}
    ${sg ? orderLine(w, i) : ''}
    ${meta ? `<p class="ex-meta">${meta}</p>` : ''}
    ${(() => { const ln = e.note == null ? lastExerciseNote(e.id, w.date) : null; return ln ? `<p class="ex-lastnote">Note from ${esc(fmtDate(ln.date))}: ${esc(ln.note)}</p>` : ''; })()}
    <div class="sets"><div class="set hdr"><span>Set</span><span>${esc(u.col)}</span><span>Reps</span><span>Left</span></div>${rows}</div>
    ${e.note != null || ui.exNote === i ? `<div class="fl"><span class="flrow"><label for="xn${i}">Exercise note</label><button class="link dim xnrem" data-act="exnoterem" data-e="${i}">Remove note</button></span><textarea class="in exnote" id="xn${i}" data-in="exnote" data-e="${i}" placeholder="Seat height, grip, how it felt">${esc(e.note || '')}</textarea></div>` : ''}
    <div class="ex-foot"><button class="link acc" data-act="addset" data-e="${i}">+ Set</button>${sg && sg.w > 0 && def.u !== 'bw' ? `<button class="link dim" data-act="addwarm" data-e="${i}">+ Warm-up</button>` : ''}${e.note == null && ui.exNote !== i ? `<button class="link dim" data-act="exnote" data-e="${i}">+ Note</button>` : ''}<button class="link quiet more" data-act="exmore" data-e="${i}" aria-expanded="${ui.exMore === i}" aria-label="More for ${esc(def.name)}">${ui.exMore === i ? 'Close' : 'More'}</button></div>
    ${ui.exMore === i ? exMoreHTML(w, e, i) : ''}</section>`;
}
/* Injury on a log card (v1.57): what changed and why, a pain check after the lift, and gentler swaps when it's skipped. */
function injCardHTML(w, e, i) {
  const ip = injPlan(e.id, w.date); if (!ip) return '';
  const off = painOff(e.id, ip, w.date); // v1.112: None twice in a row, so no pain check
  let h = `<p>${esc(off ? ip.why.replace(/ ?Log pain after it\./, '') : ip.why)}${ip.lastPain >= 5 && ip.act !== 'skip' ? ' It hurt last time, so lighter again.' : ''}</p>`;
  if (ip.act === 'skip') { const sw = injSwaps(e.id, w.date, new Set(w.ex.map(x => x.id)));
    h += sw.length ? `<div class="chips">${sw.map(id => `<button class="chip" data-act="injswap" data-e="${i}" data-id="${id}">Swap for ${esc(exDef(id).name)}</button>`).join('')}</div>` : '<p class="xs">No gentler lift for this muscle in your list, so leave it out today.</p>'; }
  if (off) h += `<p class="xs painoff">No pain the last two times, so not asking. <button class="link inline" data-act="painask" data-e="${i}">Ask again</button></p>`;
  else h += `<div class="painchk"><span>Pain during it?</span><div class="chips four">${PAIN_LV.map(([v, l]) => `<button class="chip ${e.pain === v ? 'on' : ''}${v >= 5 ? ' hot' : ''}" data-act="expain" data-e="${i}" data-v="${v}" aria-pressed="${e.pain === v}">${l}</button>`).join('')}</div></div>`;
  if (e.pain >= 7) h += '<p class="xs redflag">Stop this lift for today. Sharp or worsening pain is worth getting checked.</p>';
  return `<div class="injnote ${ip.act}">${h}</div>`;
}
function actChips(d, list) { // v1.110: WHOOP activities as the Done hero's tiles (each opens Activity detail); was a line of chips
  const all = STATE.d[d]?.acts || [], t = list.map(a => all.indexOf(a)).filter(i => i >= 0).map(i => actTile(d, i)).join('');
  return t ? `<div class="acts">${t}</div>` : '';
}
function cardioTypes() { return Object.keys(CARDIO_RE); }
function cardioCard(w) {
  if (w.cardio === null) return `<section class="card flat"><div class="card-h"><h2>Cardio</h2>${pill('', 'Removed')}</div><p class="small dim">No cardio for this session.</p>
    <div class="chips">${cardioTypes().map(n => `<button class="chip" data-act="cardiotype" data-v="${esc(n)}">+ ${esc(n)}</button>`).join('')}</div></section>`;
  const c = w.cardio || { name: S().cardio.name, min: S().cardio.min };
  const acts = whoopCardio(w.date, c.name), wmin = Math.round(sum(acts.map(a => a.min || 0))), fromW = c.done && c.src === 'whoop' && wmin > 0;
  return `<section class="card"><div class="card-h"><h2>${esc(c.name)}</h2>${c.done ? pill('good', fromW ? 'From ' + devName(w.date) : 'Done') : pill('', 'After lifting')}</div>
    <div class="chips" role="group" aria-label="Cardio type">${cardioTypes().map(n => `<button class="chip ${n === c.name ? 'on' : ''}" data-act="cardiotype" data-v="${esc(n)}">${esc(n)}</button>`).join('')}</div>
    <div class="fields" style="grid-template-columns:repeat(2,minmax(0,1fr))">${fromW ? `<div class="fl"><span>Minutes</span><b class="roval">${fmt(c.min, 0)} min</b></div>` : `<label class="fl">Minutes<input class="in" id="cmin" inputmode="numeric" data-in="cmin" value="${c.min ?? ''}"></label>`}<label class="fl">Level or note<input class="in" id="clvl" data-in="clvl" value="${esc(c.lvl ?? '')}" placeholder="optional"></label></div>
    ${actChips(w.date, acts)}
    <div class="btnrow">${fromW ? '' : `<button class="btn ${c.done ? 'ghost' : ''}" data-act="cardio">${c.done ? 'Mark not done' : `Log ${esc(c.name.toLowerCase())}`}</button>`}<button class="link danger" data-act="cardiorem" style="margin-left:auto">Remove</button></div></section>`;
}

/* ---------- History ---------- */
function vHistory() {
  const ws = workoutsSorted().reverse().filter(w => !emptyW(w) && isFin(w)), nNotes = noteEntries().length;
  const fr = Friend.list().length; if (ui.hist === 'friend' && !fr) ui.hist = 'sessions'; // v1.142: his segment shows only once workouts have arrived
  let h = `<div class="page-h ctl"><button class="link" data-act="pastlog">+ Log a past day</button>
    <div class="seg" role="group" aria-label="View"><button class="${ui.hist !== 'notes' && ui.hist !== 'friend' ? 'on' : ''}" aria-pressed="${ui.hist !== 'notes' && ui.hist !== 'friend'}" data-act="histview" data-v="sessions">Sessions</button><button class="${ui.hist === 'notes' ? 'on' : ''}" aria-pressed="${!!(ui.hist === 'notes')}" data-act="histview" data-v="notes">Notes${nNotes && !fr ? ` ${nNotes}` : ''}</button>${fr ? `<button class="segname ${ui.hist === 'friend' ? 'on' : ''}" aria-pressed="${ui.hist === 'friend'}" data-act="histview" data-v="friend">${esc(Friend.name())}</button>` : ''}</div></div>`;
  if (ui.hist === 'notes') return h + vNotes();
  if (ui.hist === 'friend') return h + vFriend();
  if (!ws.length) return h + `<section class="card"><p class="dim">Sessions you log appear here, grouped by week. Tap one to open or edit it.</p></section>`;
  h += calendarHTML(ws);
  // search and session filter, applied in place (filterHist in boot.js) so the keyboard stays up
  const sids = [...new Set(ws.filter(w => !w.rest).map(w => w.s))].filter(id => sessDef(id)).sort((a, b) => order().indexOf(a) - order().indexOf(b));
  h += `<div class="srch">${ICON.search}<input class="in left" id="hq" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search exercises and notes" aria-label="Search history" value="${esc(ui.histQ || '')}"></div>
    <div class="chips" role="group" aria-label="Session">${[['', 'All'], ...sids.map(id => [id, sessDef(id).name])].map(([id, n]) => `<button class="chip ${(ui.histS || '') === id ? 'on' : ''}" data-act="histsess" data-v="${id}">${id ? `<i class="sesslg" style="background:${sessCol(id)}"></i>` : ''}${esc(n)}</button>`).join('')}</div>
    <p class="xs muted histempty" hidden>No sessions match.</p>`;
  let wk = null;
  for (const w of ws) {
    const s = weekStart(w.date);
    if (s !== wk) {
      if (wk) h += `</div>`;
      wk = s; const inW = ws.filter(x => weekStart(x.date) === s && !x.rest);
      h += `<div class="sec-h"><span class="eyebrow">Week of ${esc(fmtDate(s))}</span><span class="xs muted">${plur(inW.length, 'session')} · ${plur(sum(inW.map(x => wStats(x).sets)), 'set')}</span></div><div class="hist">`;
    }
    const st = wStats(w), prs = prsIn(w).length, rec = dayVal(w.date, 'rec'), str = dayVal(w.date, 'str');
    const hq = [sessName(w), ...(w.ex || []).filter(e => doneSets(e).length).map(e => exDef(e.id).name), w.note || '', ...(w.ex || []).map(e => e.note || '')].join(' ').toLowerCase();
    h += `<button class="hrow" data-act="openlog" data-d="${w.date}" data-q="${esc(hq)}" data-s="${esc(w.rest ? '_rest' : w.s)}"><span class="hdate"><b>${esc(w.date.slice(8))}</b><small>${esc(fmtDow(w.date))}</small></span>
      <span class="hmain"><b${w.rest ? ' class="dim"' : ''}>${w.rest ? '' : `<i class="sesslg" style="background:${sessCol(w.s)}"></i>`}${esc(sessName(w))}</b><small>${w.rest ? (st.cardio ? `${st.cardio} min ${esc(w.cardio.name.toLowerCase())}` : 'No training') : plur(st.sets, 'set')}${sessDur(w) ? ` · ${fmtDur(sessDur(w))}` : ''}${!w.rest && st.cardio ? ` · ${st.cardio} min ${esc(w.cardio.name.toLowerCase())}` : ''}${prs ? ` · ${prs} best${prs > 1 ? 's' : ''}` : ''}</small></span>
      ${rec != null || str != null ? `<span class="hwh">${rec != null ? `<b class="tn-${recTone(rec)}" aria-label="Recovery ${Math.round(rec)}%">${Math.round(rec)}%</b>` : ''}${str != null ? `<b class="strain" aria-label="Strain ${fmtS(str)}">${fmtS(str)}</b>` : ''}</span>` : '<span></span>'}${w.note && w.note.trim() ? `<span class="hnote">${esc(w.note.trim())}</span>` : ''}</button>`;
  }
  return h + `</div>`;
}

/* Calendar (v1.36): a month of training days, a dot per session coloured by its place in the rotation; tap to open. */
/* Session colours (v1.110, his pick): Push 1 magenta, Pull teal, Push 2 orange, Legs white, chosen to stand apart from each other and from
   the recovery green/yellow/red and strain blue in the same History row; any other session takes violet, then slate. */
function heroCol(sid) { return `--sc:${sessCol(sid)}`; } // v1.112: session heroes take the session's colour (rotation pip, corner glow)
const SESS_COL = { push1: '#ff4fd8', pull: '#2ccfc0', push2: '#ff9a2e', legs: '#eef0f4' }, SESS_PAL = ['#9f7aea', '#94a3b8'];
function sessCol(id) { if (SESS_COL[id]) return SESS_COL[id]; const others = order().filter(x => !SESS_COL[x] && !isRestSlot(x)); return SESS_PAL[Math.max(0, others.indexOf(id)) % SESS_PAL.length]; }
/* v1.136: the calendar can step ahead to the month of the last one-off planned rest day, and one month ahead when the rotation has a rest slot */
function calMax() { const t = today(), mi = d => +d.slice(0, 4) * 12 + +d.slice(5, 7), rp = (S().restPlan || []).filter(d => d > t).sort();
  return Math.min(12, Math.max(order().some(isRestSlot) ? 1 : 0, rp.length ? mi(rp[rp.length - 1]) - mi(t) : 0)); }
function calendarHTML(ws) {
  const t = today(), [y, m] = t.split('-').map(Number), off = ui.calOff || 0, mm = ((m - 1 + off) % 12 + 12) % 12, yy = y + Math.floor((m - 1 + off) / 12);
  const first = `${yy}-${pad(mm + 1)}-01`, days = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate(), lead = dowMon(first), by = {};
  for (const w of ws) if (w.date.startsWith(first.slice(0, 7))) by[w.date] = w;
  const o = order(), pc = sessCol, col = w => pc(w.s), last = `${first.slice(0, 8)}${pad(days)}`;
  // v1.136: coming rest days (one-off planned rest and the rotation's rest slots), from upcoming() up to this month's end
  const prest = new Set(last < t ? [] : upcoming(Math.min(400, Math.round((Date.parse(last) - Date.parse(t)) / 864e5) + 1)).filter(u => !u.done && (u.s === '_rest' || isRestSlot(u.s))).map(u => u.date));
  let cells = Array.from({ length: lead }, () => '<span></span>').join('');
  for (let i = 1; i <= days; i++) { const d = `${first.slice(0, 8)}${pad(i)}`, w = by[d];
    cells += w ? `<button class="cd${d === t ? ' now' : ''}${w.rest ? ' rest' : ''}" data-act="openlog" data-d="${d}" title="${esc(sessName(w))}"><b>${i}</b><i${w.rest ? '' : ` style="background:${col(w)}"`}></i></button>`
      : prest.has(d) ? `<span class="cd prest${d === t ? ' now' : ''}" title="Planned rest"><b>${i}</b><i></i></span>`
      : `<span class="cd${d === t ? ' now' : ''}${d > t ? ' fut' : ''}"><b>${i}</b></span>`; }
  const name = new Date(Date.UTC(yy, mm, 1)).toLocaleDateString('en-AU', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const legend = o.filter(id => !isRestSlot(id)).map(id => `<span><i style="background:${pc(id)}"></i>${esc(sessDef(id).name)}</span>`).join('') + (Object.values(by).some(w => w.rest) ? '<span><i class="rest"></i>Rest</span>' : '') + (prest.size ? '<span><i class="prest"></i>Planned rest</span>' : '');
  return `<section class="card cal"><div class="card-h"><h2>${esc(name)}</h2><div class="ex-nav"><button class="iconbtn sm" data-act="calmon" data-n="-1" aria-label="Previous month">${HS_CHEV(1)}</button><button class="iconbtn sm" data-act="calmon" data-n="1" aria-label="Next month" ${off >= calMax() ? 'disabled' : ''}>${HS_CHEV(0)}</button></div></div>
    <div class="calg">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => `<span class="cdh">${d}</span>`).join('')}${cells}</div><div class="calk">${legend}</div></section>`;
}

/* ---------- Strength: every lift in one table, one chart ---------- */
function liftIds() {
  const ids = [...new Set(order().flatMap(id => sessDef(id).items.map(it => it.ex)))].filter(id => S().ex[id]);
  const others = Object.keys(S().ex).filter(id => !ids.includes(id) && records(id)?.logged);
  return [...ids, ...others].filter(id => records(id));
}
/* v1.110: explanations live behind an (i) in the card header and open WHOOP's bottom sheet (infoSheet), never inline */
function iBtn(key, title, p, ...n) { INFO_TXT[key] = { t: title, p, n }; return `<button class="winfo" data-act="winfo" data-k="${key}" aria-label="About ${esc(title)}" aria-haspopup="dialog">${INFO}</button>`; }
const iH2 = (title, key, p, ...n) => `<span class="ch-t"><h2>${esc(title)}</h2>${iBtn(key, title, p, ...n)}</span>`;
/* A short "About" toggle for explanations, so the copy stays out of the way (v1.36) */
const infoHTML = txt => `<details class="info"><summary>About this</summary><p class="xs muted">${txt}</p></details>`;
/* Lift chart metrics: estimated 1RM (the default), heaviest set, reps at that heaviest load, session volume (load × reps over
   working sets) and relative strength (e1RM ÷ trend body weight at the date, kg lifts only). v1.36–v1.37 */
const LIFT_M = { e1rm: 'e1RM', top: 'Heaviest', reps: 'Reps', vol: 'Volume', rel: '×BW' };
function liftMetricsFor(id) { const u = exDef(id).u, scored = !(u === 'bw' && !bwScored(id)); if (!scored) return []; return Object.keys(LIFT_M).filter(k => k !== 'rel' || ((u === 'kg' || u === 'bw') && bwAt(null) != null)); }
function liftMetric(id, m) {
  return lixEx(id).list.map(x => {
    const mw = Math.max(...x.sets.map(s => s.w || 0)), atTop = x.sets.filter(s => (s.w || 0) === mw);
    const y = m === 'top' ? mw : m === 'reps' ? Math.max(...atTop.map(s => s.r)) : m === 'vol' ? (sum(x.sets.map(s => (s.w || 0) * s.r)) || sum(x.sets.map(s => s.r))) : m === 'rel' ? (bwAt(x.date) ? x.sc / bwAt(x.date) : null) : x.sc;
    return { date: x.date, top: x.top, sets: x.sets, y, mw };
  }).filter(p => p.y != null);
}
/* Rep maxes (v1.37): the heaviest load you've lifted for at least each rep count, with the date, beside what your best
   e1RM predicts for that count (Epley, the same formula as everywhere else), rounded down to the lift's step. */
/* Rep maxes (v1.64, rewritten to read plainly): one line per rep count. Best = heaviest you've lifted for at least that
   many reps (dim when it came from a set with more reps); Estimate = what your best set says you could do. Best in green
   when it already beats the estimate. Rows: 1 rep, then 2 below your range to 2 above. */
function repMaxHTML(id) {
  const d = exDef(id), list = lixEx(id).list; if (!list.length || (d.u === 'bw' && !bwScored(id))) return '';
  const all = list.flatMap(x => x.sets.map(s => ({ ...s, date: x.date })));
  const best = list.reduce((a, x) => !a || x.sc > a.sc ? x : a, null), st = exStep(id), bwk = d.u === 'bw' ? (bwAt(null) || 0) * bwShare(id) : 0;
  const est = r => { const w = best.sc / (1 + r / 30) - bwk; return w > 0 ? Math.floor(w / st + 1e-6) * st : 0; };
  const lo = Math.max(2, d.lo - 2), reps = [1, ...Array.from({ length: Math.min(15, d.hi + 2) - lo + 1 }, (_, k) => lo + k)];
  const ld = w => `${fmtLoad(id, w)}${d.u === 'kg' ? ' kg' : d.u === 'plates' ? ' pl' : ''}`, inRange = r => r >= d.lo && r <= d.hi;
  const rows = reps.map(r => { const c = all.filter(s => s.r >= r).sort((a, b) => (b.w || 0) - (a.w || 0) || (a.date < b.date ? -1 : 1))[0], e = est(r);
    const cls = !c ? '' : (c.w || 0) >= e ? 'better' : c.r > r ? 'muted' : '';
    return `<tr class="${inRange(r) ? 'rng' : ''}"><td>${r}</td><td class="n${cls ? ' ' + cls : ''}"${c ? ` title="${esc(fmtSet(id, c))} on ${esc(fmtD(c.date))}"` : ''}>${c ? esc(ld(c.w || 0)) : '<span class="muted">–</span>'}</td><td class="n dim">${esc(ld(e))}</td></tr>`; }).join('');
  return `<section class="card"><div class="card-h">${iH2('Rep maxes', 'repmax', "Best: the heaviest you've lifted for that many reps (grey when it came from a set with more reps).", 'Estimate: what your best set says you could do. Green: already past the estimate.')}<span class="eyebrow">${esc(d.name)}</span></div>
    <div class="tblwrap"><table class="tbl repmax"><thead><tr><th>Reps</th><th class="n">Best</th><th class="n">Estimate</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}
/* Weekly sets per muscle (v1.37): a heatmap of the last 12 weeks, same counting as Volume, coloured by the research bands */
function heatHTML() {
  const t = today(), n = 12, wks = []; for (let k = n - 1; k >= 0; k--) { const ws = addDays(weekStart(t), -7 * k); wks.push({ ws, cur: k === 0, v: doneByGroup(ws, addDays(ws, 6)) }); }
  const gs = GROUP_ORDER.filter(g => wks.some(w => w.v[g])); if (!gs.length) return '';
  const tone = v => !v ? 'h0' : v < 3 ? 'h1' : v < 10 ? 'h2' : v <= 20 ? 'h3' : 'h4';
  return `<section class="card"><div class="card-h">${iH2('Weekly sets by muscle', 'heat', 'Hard sets per muscle each week (Monday start), compounds counting half for the muscles they also work, warm-ups left out.', 'The colours follow the Volume bands: about 3 a week holds, 10–20 grows. This week so far is outlined.')}<span class="eyebrow">by week</span></div>
    <div class="tblwrap"><table class="heat"><thead><tr><th></th>${wks.map((w, i) => `<th class="${i < 4 ? 'old' : ''}" title="Week of ${esc(fmtDate(w.ws))}">${esc(fmtDate(w.ws).split(' ')[0])}<br><span>${esc(fmtDate(w.ws).split(' ')[1] || '')}</span></th>`).join('')}</tr></thead><tbody>
    ${gs.map(g => `<tr><th>${esc(GROUPS[g])}</th>${wks.map((w, i) => { const v = w.v[g] || 0; return `<td class="${tone(v)}${w.cur ? ' cur' : ''}${i < 4 ? ' old' : ''}" title="${esc(GROUPS[g])}, week of ${esc(fmtDate(w.ws))}: ${fmt(v, 1)} set${v === 1 ? '' : 's'}">${v ? fmt(v, v % 1 ? 1 : 0) : ''}</td>`; }).join('')}</tr>`).join('')}
    </tbody></table></div><div class="legend heatk"><span><i class="h1"></i>under 3</span><span><i class="h2"></i>3–10</span><span><i class="h3"></i>10–20</span><span><i class="h4"></i>over 20</span></div></section>`;
}
/* Recovery vs performance (v1.37): each session's lifts against the median of that lift's previous 3 sessions (top e1RM),
   averaged, plotted against that morning's WHOOP recovery. Bucket means by recovery colour sit underneath. */
function recPerfData() {
  const out = [];
  for (const w of workoutsSorted()) { if (w.rest) continue; const rec = dayVal(w.date, 'rec'); if (rec == null) continue;
    const rs = []; for (const e of w.ex || []) { const list = lixEx(e.id).list, i = list.findIndex(x => x.date === w.date); if (i < 3) continue; const ref = median(list.slice(i - 3, i).map(x => freshSc(e.id, x))); if (ref > 0) rs.push(freshSc(e.id, list[i]) / ref - 1); } // fresh scale (v1.43): a lift moved later isn't a bad day
    if (rs.length) out.push({ date: w.date, rec, p: mean(rs) * 100, n: rs.length, s: sessName(w) }); }
  return out;
}
function recPerfHTML() {
  const pts = recPerfData(); if (pts.length < 3) return `<section class="card"><div class="card-h"><h2>Recovery and performance</h2></div><p class="small dim">Needs a few sessions on days with a recovery score, and lifts with 3 sessions behind them.</p></section>`;
  const bk = [['good', 'Green', p => p.rec >= 67], ['warn', 'Yellow', p => p.rec >= 34 && p.rec < 67], ['bad', 'Red', p => p.rec < 34]].map(([tone, l, f]) => { const v = pts.filter(f); return { tone, l, n: v.length, m: v.length ? mean(v.map(p => p.p)) : null }; });
  const n = pts.length, mx = mean(pts.map(p => p.rec)), my = mean(pts.map(p => p.p)), sxx = sum(pts.map(p => (p.rec - mx) ** 2)), b = sxx ? sum(pts.map(p => (p.rec - mx) * (p.p - my))) / sxx : 0, a = my - b * mx;
  const r = sxx && pts.some(p => p.p !== my) ? sum(pts.map(p => (p.rec - mx) * (p.p - my))) / Math.sqrt(sxx * sum(pts.map(p => (p.p - my) ** 2))) : 0;
  const series = [{ color: 'var(--ink-3)', pts: [{ x: 0, y: a }, { x: 100, y: a + b * 100 }], w: 1.5, faint: true }];
  for (const [tone, f] of [['good', p => p.rec >= 67], ['warn', p => p.rec >= 34 && p.rec < 67], ['bad', p => p.rec < 34]]) series.push({ color: `var(--${tone})`, pts: pts.filter(f).map(p => ({ x: p.rec, y: p.p })), line: false, dots: true, r: 4 });
  const byX = {}; for (const p of pts) (byX[Math.round(p.rec)] = byX[Math.round(p.rec)] || []).push(p);
  return `<section class="card"><div class="card-h">${iH2('Recovery and performance', 'recperf', "Lifts against their last 3 sessions (%), by that morning's recovery.", `Each dot is a session: the average of its lifts' best estimated 1RM against the median of that lift's previous 3 sessions, so 0% is a typical day for you.`, `Line: the straight-line fit (r = ${fmt(r, 2)}${n < 15 ? '; with under 15 sessions treat it as a hint' : ''}).`)}<span class="eyebrow">${plur(n, 'session')}</span></div>
    ${chartHTML({ h: 180, x0: 0, x1: 100, xTicks: [0, 33, 67, 100], xFmt: x => x + '%', yFmt: v => (v > 0 ? '+' : '') + fmt(v, 0) + '%', yPad: 1, refY: { v: 0 }, series, hoverXs: Object.keys(byX).map(Number), tip: x => (byX[x] || []).map(p => `<b>${esc(fmtDate(p.date))}</b> ${esc(p.s)}<br>${fmt(p.rec, 0)}% recovery · ${fmtSg(p.p, 1)}%`).join('<br>'), label: 'Recovery against performance' })}
    <div class="rtiles">${bk.map(x => `<div class="rt"><span><i class="dot" style="background:var(--${x.tone})"></i>${x.l}</span>${x.m == null ? '<b class="nil">–</b>' : `<b>${fmtSg(x.m, 1)}<small>%</small></b>`}<em>${x.n} session${x.n === 1 ? '' : 's'}</em></div>`).join('')}</div></section>`;
}
/* Exercise order (v1.43): what the model has learned, per lift (see EXERCISE ORDER in engine.js) */
/* Exercise order (v1.64, rewritten as a list): how much weaker each lift is in its usual place than if done first, and
   what that comes from. */
function orderHTML() {
  const M = ordModel(), ids = liftIds().filter(id => M.by[id]); if (!ids.length) return '';
  const rows = ids.map(id => { const b = M.by[id], cost = 1 - ordFactor(id, usualCtx(id)), s = usualSid(id), slot = s ? sessDef(s).items.filter(it => S().ex[it.ex]).findIndex(it => it.ex === id) + 1 : 0;
    const v = slot <= 1 ? '<span class="muted">done first</span>' : cost >= 0.0005 ? `−${fmt(cost * 100, 1)}%` : '<span class="muted">no cost</span>';
    return `<li><span>${esc(exDef(id).name)}</span><span class="rx">${v}</span><span class="lt">${slot ? `Usually ${ordinal(slot)} · ` : ''}${b.chg ? `learned from ${b.chg} move${b.chg === 1 ? '' : 's'}` : 'never moved, so the average'}</span></li>`; }).join('');
  return `<section class="card"><div class="card-h">${iH2('Exercise order', 'order', 'How much weaker each lift is in its usual spot than if you did it first.', "Learned from the times you've done lifts in a different order; Aims adjust when you change it.")}<span class="eyebrow">vs doing it first</span></div>
    <ul class="exlist recent ordl">${rows}</ul></section>`;
}
/* New bests over time (v1.37): count per week for 12 weeks, then the latest ones with how far each beat the old best */
function prTimelineHTML() {
  const t = today(), from = addDays(weekStart(t), -7 * 11), prs = [];
  for (const w of workoutsSorted()) { if (w.date < addDays(from, -200)) continue; const seen = {}; for (const p of prsIn(w)) { const prev = seen[p.id] ?? bestBefore(p.id, w.date), sc = setScore(p.id, p.s, w.date); prs.push({ date: w.date, id: p.id, s: p.s, up: prev > 0 ? sc / prev - 1 : null }); seen[p.id] = sc; } }
  if (!prs.length) return `<section class="card"><div class="card-h"><h2>New bests</h2><span class="eyebrow">none yet</span></div><p class="small dim">A set shows here when its estimated 1RM beats your best for that lift, including the max you entered in Plan.</p></section>`; // always shown, so the card is findable (v1.38)
  const bars = []; for (let k = 0; k < 12; k++) { const ws = addDays(from, 7 * k), we = addDays(ws, 6); bars.push({ x: k, v: prs.filter(p => p.date >= ws && p.date <= we).length, ws }); }
  const last = prs.slice(-10).reverse();
  return `<section class="card"><div class="card-h"><h2>New bests</h2><span class="eyebrow">${prs.filter(p => p.date >= from).length} in 12 weeks</span></div>
    ${chartHTML({ h: 120, x0: 0, x1: 11, xTicks: [0, 4, 8, 11], xFmt: k => fmtDate(bars[k].ws), bars: bars.map(b => ({ x: b.x, v: b.v, color: 'var(--accent)' })), barMax: 16, yMin: 0, yTicks: 2, yFmt: v => fmt(v, 0), hoverXs: bars.map(b => b.x), tip: k => `<b>Week of ${esc(fmtDate(bars[k].ws))}</b><br>${bars[k].v} new best${bars[k].v === 1 ? '' : 's'}`, label: 'New bests per week' })}
    <ul class="exlist recent">${last.map(p => `<li><span>${esc(exDef(p.id).name)}<small class="xs muted"> · ${esc(fmtD(p.date))}</small></span><span class="rx">${esc(fmtSet(p.id, p.s))}${p.up != null ? ` <span class="tn-good">+${fmt(p.up * 100, 1)}%</span>` : ''}</span></li>`).join('')}</ul></section>`;
}
function vStrength() {
  const t = today(), ids = liftIds();
  let h = '';
  if (!ids.length) return h + `<section class="card"><p class="dim small">Log a session, or add your maxes under Plan → Exercises, and your lifts show up here.</p></section>`;
  const pick = ui.lift && ids.includes(ui.lift) ? ui.lift : (ids.find(id => liftSeries(id).length) || ids[0]);
  const u = exDef(pick).u, mets = liftMetricsFor(pick), scored = mets.length > 0, m = mets.includes(ui.liftM) ? ui.liftM : 'e1rm';
  const ser = liftMetric(pick, m), from = ser.length && diffDays(ser[0].date, t) > 27 ? ser[0].date : addDays(t, -27), ax = dateAxis(from, t), xi = d => diffDays(from, d);
  const unit = u === 'plates' ? 'pl' : 'kg', ys = ser.map(p => p.y), lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo, padY = Math.max(m === 'rel' ? .02 : m === 'reps' ? 1 : u === 'plates' ? .1 : 1, ys.length ? (span < Math.abs(hi) * .04 ? Math.abs(hi) * .04 : span * .15) : 1); // one point or a flat run still gets a sensible axis
  const yLab = !scored ? 'Best reps per session' : m === 'reps' ? 'Reps at the heaviest load of each session' : m === 'rel' ? 'Estimated 1RM ÷ trend body weight' : m === 'top' ? `Heaviest set per session (${u === 'plates' ? 'plates / side' : u === 'bw' ? 'kg added' : 'kg'})` : m === 'vol' ? `Session volume (${unit} × reps, working sets)` : `Estimated 1RM per session (${u === 'plates' ? 'plates / side' : u === 'bw' ? 'kg, body weight included' : 'kg'})`;
  const recent = lixEx(pick).list.slice(-6).reverse();
  const cards = [];
  cards.push({ k: 'chart', t: 'Lift chart', h: `<section class="card" id="liftchart"><label class="fl">Lift<select class="in" id="liftpick" data-in="lift">${exOpts(ids, pick)}</select></label>
    ${scored ? `<div class="seg full" role="group" aria-label="Measure">${mets.map(k => `<button class="${k === m ? 'on' : ''}" aria-pressed="${!!(k === m)}" data-act="liftm" data-v="${k}">${LIFT_M[k]}</button>`).join('')}</div>` : ''}<span class="small dim">${esc(yLab)}</span>
    ${chartHTML({ h: 170, ...ax, refY: null, yPad: padY, yFmt: v => m === 'rel' ? fmt(v, 2) + '×' : fmt(v, u === 'plates' && m !== 'vol' && m !== 'reps' ? 2 : 0), series: [{ color: 'var(--s1)', pts: ser.map(p => ({ x: xi(p.date), y: p.y })), dots: true, r: 3.5, end: true }], hoverXs: ser.map(p => xi(p.date)), tip: x => { const p = ser.find(q => xi(q.date) === x); return p ? `<b>${esc(fmtDate(p.date))}</b><br>${esc(fmtSet(pick, p.top))} · ${esc(m === 'e1rm' ? scoreTxt(pick, p.y) : m === 'vol' ? fmt(p.y, 0) + ' ' + unit + ' × reps' : m === 'reps' ? plur(p.y, 'rep') + ' at ' + fmtLoad(pick, p.mw) + (u === 'kg' ? ' kg' : '') : m === 'rel' ? fmt(p.y, 2) + '× body weight' : fmtLoad(pick, p.y) + (u === 'kg' ? ' kg' : ''))}` : ''; }, empty: 'No sets logged for this lift yet', label: 'Lift trend' })}
    ${recent.length ? `<div class="sec"><span class="eyebrow">Recent sessions</span><ul class="exlist recent">${recent.map(x => `<li><span class="mono xs">${esc(fmtD(x.date))}</span><span class="rx">${esc(setsTxt(pick, x.sets))}</span></li>`).join('')}</ul></div>` : ''}</section>` });
  const bestLogged = id => lixEx(id).list.reduce((a, x) => !a || x.sc > a.sc ? x : a, null); // stated maxes are only a starting point for the Aim, so Best waits for real sets
  const row = id => { const mm = maintenance(id), [tone, word] = MSTATE[mm.state]; return `<tr class="${id === pick && ui.lift ? 'sel' : ''}" data-act="liftsel" data-id="${id}"><td>${esc(exDef(id).name)}</td>
      <td class="n">${(b => b ? `${esc(fmtSet(id, b.top))}<br><span class="xs muted">${esc(fmtD(b.date))}</span>` : '<span class="muted">–</span>')(bestLogged(id))}</td>
      <td class="n">${mm.last ? `${esc(fmtSet(id, mm.last.top))}<br><span class="xs muted">${esc(fmtD(mm.last.date))}</span>` : '<span class="muted">–</span>'}</td>
      <td class="n">${tone ? `<span class="pill plain ${tone}" title="${word}">${fmtSg(mm.ch, 1)}%</span>` : `<span class="xs muted">${mm.state === 'new' ? 'Too new' : '–'}</span>`}</td></tr>`; };
  // grouped by session in rotation order; lifts never logged wait behind Show all (v1.36)
  const logged = id => lixEx(id).list.length > 0, groups = [], seen = new Set();
  for (const sid of order()) { const sd = sessDef(sid); if (!sd || isRestSlot(sid)) continue; const g = sd.items.map(it => it.ex).filter(id => ids.includes(id) && !seen.has(id)); g.forEach(id => seen.add(id)); if (g.length) groups.push([sd.name, g]); }
  const other = ids.filter(id => !seen.has(id)); if (other.length) groups.push(['Other lifts', other]);
  const hidden = ui.liftsAll ? 0 : ids.filter(id => !logged(id)).length;
  cards.push({ k: 'lifts', t: 'Lifts table', h: `<section class="card"><div class="card-h">${iH2('Lifts', 'lifts', 'Best: strongest logged set.', '4 wk: your typical session over the last 4 weeks against the 2 months before; green is within 2.5% or up, amber down to 5%, red further. Too new: nothing older to compare yet.')}</div><div class="tblwrap"><table class="tbl lifts"><thead><tr><th>Lift</th><th class="n">Best</th><th class="n">Last</th><th class="n">4 wk</th></tr></thead>
    ${groups.map(([n, g]) => { const vis = g.filter(id => ui.liftsAll || logged(id)); return vis.length ? `<tbody><tr class="grp"><th colspan="4" scope="rowgroup">${esc(n)}</th></tr>${vis.map(row).join('')}</tbody>` : ''; }).join('')}
    </table></div>
    <div class="btnrow" style="justify-content:space-between">${hidden || ui.liftsAll ? `<button class="link dim" data-act="liftsall">${ui.liftsAll ? 'Hide lifts not logged yet' : `Show all (${hidden} not logged yet)`}</button>` : '<span></span>'}</div></section>` });
  // Bands from research, not from the plan: ~3 hard sets a week held size and strength in younger adults (Bickel et al., 2011:
  // a ninth of the training dose, one set of each of three exercises once a week); 10-20 a week is the usual growth range,
  // with diminishing returns above it (Schoenfeld et al., 2017; Pelland et al., 2024).
  const vw = volWeek(t), wk = vw.span / 7, HOLD = 3 * wk, GLO = 10 * wk, GHI = 20 * wk, rng = `last ${vw.back} day${vw.back === 1 ? '' : 's'} + next ${vw.ahead}`, plan = planWeekly(S().prog), gs = GROUP_ORDER.filter(g => plan[g] || vw.by[g]);
  const V = g => vw.by[g] || { dir: 0, ind: 0, plan: 0 };
  const mx = Math.max(GHI + 2, ...gs.map(g => V(g).dir + V(g).ind + V(g).plan)), pc = v => v / mx * 100;
  // v1.67/68: the last 3 days, today and the next 3, with what's still to come projected. Solid = done, lighter = done at half credit, outlined = planned.
  // The band stays soft: no warning colour below it, the bar's place against it says enough.
  const seg = (cls, from, n) => n > 0 ? `<span class="${cls}" style="left:${pc(from)}%;width:${pc(Math.min(n, mx - from))}%"></span>` : '';
  const dayLab = d => d === t ? 'Today' : fmtDow(d);
  const capt = vw.sess.length ? `Planned: ${vw.sess.map(x => `${dayLab(x.date)} ${esc(slotName(x.s))}`).join(', ')}` : 'Nothing planned ahead';
  cards.push({ k: 'volume', t: 'Volume, two rotations', h: `<section class="card" data-card="volume"><div class="card-h">${iH2('Volume', 'volume', `Hard sets per muscle over two full rotations (${vw.span} days: the ${rng}), so every session counts twice whatever day it is.`, `Compounds count half for the muscles they also work, and warm-ups don't count. Planned is the rest of today's sets and the sessions your rotation puts on the days ahead, at each exercise's set count; it turns solid as you tick sets. Tap a bar for its exercises.`, `The bands are the weekly ones stretched to ${vw.span} days: about 3 a week holds (Bickel et al., 2011); 10–20 a week grows (Schoenfeld et al., 2017; Pelland et al., 2024).`)}<span class="eyebrow">${esc(fmtDate(vw.ws))} – ${esc(fmtDate(vw.we))}</span></div><div class="legend"><span><i class="vk dir"></i>Done</span><span><i class="vk ind"></i>Done, half credit</span><span><i class="vk plan"></i>Planned</span><span><i class="tk"></i>Hold, ~${fmt(HOLD, 1)}</span><span><i class="bandk"></i>Grow, ${fmt(GLO, 1)}–${fmt(GHI, 1)}</span></div>
    <ul class="hbars proj">${gs.map(g => { const v = V(g), done = v.dir + v.ind;
      return `<li data-act="volg" data-g="${g}" role="button" tabindex="0" class="${ui.volG === g ? 'on' : ''}" aria-label="${esc(GROUPS[g])}: ${fmt(done, 1)} done, ${fmt(v.plan, 1)} planned. Show breakdown"><span class="lab">${esc(GROUPS[g])}</span><span class="v">${fmt(done, 1)} done${v.plan ? ` <span class="pl">+ ${fmt(v.plan, 1)} planned</span>` : ''}</span>
        <span class="trk"><span class="band" style="left:${pc(GLO)}%;width:${pc(GHI) - pc(GLO)}%"></span>${seg('fill', 0, v.dir)}${seg('fill ind', v.dir, v.ind)}${seg('fill plan', done, v.plan)}<span class="tgt" style="left:calc(${pc(HOLD)}% - 1px)"></span></span></li>`; }).join('')}</ul>
    <p class="xs muted vcap">${capt}</p></section>` });
  cards.push({ k: 'repmax', t: 'Rep maxes', h: repMaxHTML(pick) });
  cards.push({ k: 'heat', t: 'Weekly sets by muscle', h: heatHTML() });
  cards.push({ k: 'prs', t: 'New bests', h: prTimelineHTML() });
  cards.push({ k: 'recperf', t: 'Recovery and performance', h: recPerfHTML() });
  cards.push({ k: 'order', t: 'Exercise order', h: orderHTML() });
  // the breakdown behind the Volume bars: the window's exercises per muscle, the day each is done or planned, direct or half
  const det = vw.detail, dg = GROUP_ORDER.filter(g => det[g] && (!ui.volG || ui.volG === g));
  const kindLab = r => r.kind === 'done' ? dayLab(r.date) : `${dayLab(r.date)}, planned`;
  if (dg.length) cards.push({ k: 'volsrc', t: 'Volume breakdown', h: `<section class="card" data-card="volsrc"><div class="card-h"><h2>Volume breakdown</h2>${ui.volG ? '<button class="link" data-act="volg" data-g="">All muscles</button>' : `<span class="eyebrow">${esc(fmtDate(vw.ws))} – ${esc(fmtDate(vw.we))}</span>`}</div><div class="tblwrap"><table class="tbl volsrc"><thead><tr><th>Exercise</th><th>Day</th><th class="n">Sets</th><th class="n">Counts</th></tr></thead>
    ${dg.map(g => { const v = V(g); return `<tbody><tr class="grp"><th scope="rowgroup" colspan="2">${esc(GROUPS[g])}</th><td></td><td class="n">${fmt(v.dir + v.ind, 1)}${v.plan ? `<span class="pl"> + ${fmt(v.plan, 1)}</span>` : ''}</td></tr>
      ${det[g].map(r => `<tr class="${r.sec ? 'sec2' : ''}${r.kind !== 'done' ? ' plan' : ''}"><td>${esc(exDef(r.id).name)} <span class="xs muted">· ${r.sec ? 'half' : 'direct'}</span></td><td class="dy">${esc(kindLab(r))}</td><td class="n">${r.sets}</td><td class="n">${fmt(r.credit, 1)}</td></tr>`).join('')}</tbody>`; }).join('')}
    </table></div></section>` });
  return h + arrange('strength', cards);
}

/* ---------- card order on Strength and Body (the reorder button left of the gear) ---------- */
const WKCOLS = { sessions: 'Sessions', sets: 'Sets', cardio: 'Cardio', rec: 'Recovery', hrv: 'HRV', slp: 'Sleep', kcal: 'kcal', p: 'Protein', dtw: 'Weight Δ' };
function wkCols() { const all = Object.keys(WKCOLS), saved = (S().layout?.wkcols || []).filter(k => WKCOLS[k]); return [...saved, ...all.filter(k => !saved.includes(k))]; }
function cardOrder(tab, keys) { const saved = (S().layout?.[tab] || []).filter(k => keys.includes(k)); return [...saved, ...keys.filter(k => !saved.includes(k))]; }
const CARD_KEYS = {};
function arrange(tab, cards) { // cards: [{ k, t, h }] in default order; h is '' when a card has nothing to show
  CARD_KEYS[tab] = cards.map(c => c.k);
  if (ui.reo?.tab !== tab) return cardOrder(tab, CARD_KEYS[tab]).map(k => cards.find(c => c.k === k)?.h || '').join('');
  const shown = ui.reo.cards.filter(k => cards.some(c => c.k === k && c.h));
  return `<p class="xs muted">Drag the handles to change the order, then tap Done.</p><div class="dlist reo" data-list="cards">${shown.map(k => `<div class="reo-item" data-dragitem data-k="${k}"><div class="reo-h"><span class="grip" data-grip="card" aria-label="Drag to move ${esc(cards.find(c => c.k === k).t)}" role="button" tabindex="-1">${ICON.grip}</span><b>${esc(cards.find(c => c.k === k).t)}</b></div>
    ${k === 'weekly' ? `<span class="xs muted">Columns, left to right</span><div class="dlist reo-cols" data-list="cols">${ui.reo.cols.map(col => `<div class="reo-item sm" data-dragitem data-k="${col}"><span class="grip" data-grip="col" aria-label="Drag to move ${esc(WKCOLS[col])}" role="button" tabindex="-1">${ICON.grip}</span><span>${esc(WKCOLS[col])}</span></div>`).join('')}</div>` : ''}</div>`).join('')}</div>
    <div class="btnrow" style="justify-content:space-between"><button class="link dim" data-act="reoreset">Reset to default</button><button class="btn sm" data-act="reodone">Done</button></div>`;
}

/* ---------- Body: WHOOP and MacroFactor ---------- */
function freshHTML() { // how current each source is, so lagging data is obvious
  const t = today(), wd = latestWith('rec') || latestWith('slp'), md = latestWith('kcal') || latestWith('tw') || latestWith('wt');
  // Colour alone shows freshness (green: today or yesterday, grey: 2-3 days, amber: older or none); the dates are on the Data screen.
  // "MacroFactor" means intake and weight from any route: MacroFactor writes them to Apple Health, so Health Auto Export keeps it fresh without an upload.
  const one = (name, d) => { const age = d ? diffDays(d, t) : null, tone = d == null ? 'warn' : age <= 1 ? 'good' : age <= 3 ? '' : 'warn'; return `<span class="pill plain ${tone}" title="${esc(d ? `${name}: latest ${fmtDate(d)}` : `${name}: nothing yet`)}" aria-label="${esc(d ? `${name}, latest ${fmtDate(d)}` : `${name}, nothing yet`)}">${esc(name)}</span>`; };
  const hd = latestWith('stpi') || latestWith('hp');
  const gEnd = typeof GARMIN_M !== 'undefined' && t >= GARMIN_M.P.from; // v1.125: after WHOOP, the pill is Garmin's
  return `<div class="chips one" aria-label="Latest data from each source">${gEnd ? one('Garmin', latestWith('g')) : one('WHOOP', wd)}${one('MacroFactor', md)}${hd ? one('Apple Health', hd) : ''}</div>`;
}
/* Partly logged days (v1.35): MacroFactor's prompt, here. Shown while any flagged day in the last 3 weeks is unanswered;
   answered ones stay listed with their answer so a slip can be undone. v1.146: it stays after the last answer until Done or
   leaving Body, and Energy's Partly logged days button reopens it. */
function partialCard() {
  const f = partialFlags(), left = f.some(x => x.ans == null); if (!f.length || (!left && !ui.partOpen)) return '';
  return `<section class="card"><div class="card-h"><h2>Partly logged?</h2><span class="eyebrow">expenditure</span></div>
    <ul class="rows partq">${f.map(x => `<li><span>${esc(fmtDow(x.d))} ${esc(fmtDate(x.d))}</span><div class="seg" role="group" aria-label="${esc(fmtDate(x.d))}">${[['1', 'Partly'], ['0', 'Complete']].map(([v, l]) => `<button class="${x.ans === (v === '1') ? 'on' : ''}" aria-pressed="${!!(x.ans === (v === '1'))}" data-act="partial" data-date="${x.d}" data-v="${v}">${l}</button>`).join('')}</div><span class="sub">${fmt(x.kcal, 0)} kcal, ${fmt(x.pct * 100, 0)}% of the days before${x.ans == null ? ` · treated as ${x.part ? 'partly logged' : 'complete'}` : ''}</span></li>`).join('')}</ul>${left ? '' : '<div class="btnrow"><button class="link" data-act="partdone">Done</button></div>'}</section>`;
}
/* Energy (v1.36): trend weight and its rate, expenditure, and the week's intake, in one place */
function energyCard() {
  const t = today(), twD = latestWith('tw'), exD = latestWith('exp'); if (!twD && !exD) return '';
  const pf = partialFlags();
  const wr = weightRate(), k7 = []; for (let i = 1; i <= 7; i++) { const v = dayVal(addDays(t, -i), 'kcal'); if (v > 0) k7.push(v); }
  const ex = exD ? dayVal(exD, 'exp') : null, ik = k7.length >= 4 ? mean(k7) : null;
  const tile = (label, v, unit, sub) => `<div class="rt" data-live="${esc(label)}"><span>${esc(label)}</span>${v == null ? '<b class="nil">–</b>' : `<b>${v}${unit ? `<small>${esc(unit)}</small>` : ''}</b>`}${sub ? `<em>${sub}</em>` : ''}</div>`;
  return `<section class="card rcard"><div class="card-h"><h2>Energy</h2><span class="eyebrow">${exD && STATE.d[exD]?.exp != null ? 'MacroFactor' : 'Orbit estimate'}</span></div><div class="rtiles e4">
    ${tile('Trend weight', twD ? fmt(dayVal(twD, 'tw'), 1) : null, 'kg', twD && twD !== t ? esc(fmtD(twD)) : '')}
    ${tile('Rate', wr ? fmtSg(wr.wk, 2) : null, 'kg/wk', wr ? `${fmtSg(wr.pct, 2)}% a week` : '')}
    ${tile('Expenditure', ex != null ? fmt(ex, 0) : null, 'kcal', '')}
    ${tile('Intake, 7 days', ik != null ? fmt(ik, 0) : null, 'kcal', ik != null && ex != null ? `${fmtSg(ik - ex, 0)} vs expenditure` : '')}</div>${pf.length && !ui.partOpen && pf.every(x => x.ans != null) ? '<div class="btnrow"><button class="link" data-act="partedit">Partly logged days</button></div>' : ''}</section>`;
}
/* Healthspan: the Body card, its screen, orb and bars live in hspan.js (v1.107). */
function recAfterCard() { // v1.81: also its own screen, from Recovery detail
  const raAll = recoveryAfter(), ra = raAll.filter(r => r.n >= 2).sort((a, b) => b.avg - a.avg), nAlc = sum(raAll.map(r => r.alc));
  const alcAvg = nAlc ? sum(raAll.map(r => r.alc * (r.alcAvg || 0))) / nAlc : null; // any session, then a drink: for comparison
  if (ra.length < 2) return '';
  return `<section class="card"><div class="card-h">${iH2('Recovery the morning after', 'recafter', 'Average next-day recovery after each session type. Small samples move a lot; read it as a hint.', ...(nAlc ? ['Mornings after alcohol are left out and shown on their own.'] : []))}<span class="eyebrow">all time</span></div>
    <ul class="hbars">${ra.map(r => `<li><span class="lab">${esc(r.k)}</span><span class="trk"><span class="fill" style="width:${Math.max(2, r.avg)}%;background:var(--${recTone(r.avg)})"></span></span><span class="v">${fmt(r.avg, 0)}% <span class="muted">${r.n}×</span></span></li>`).join('')}${nAlc >= 2 ? `<li class="aftalc"><span class="lab">After alcohol</span><span class="trk"><span class="fill" style="width:${Math.max(2, alcAvg)}%;background:var(--${recTone(alcAvg)})"></span></span><span class="v">${fmt(alcAvg, 0)}% <span class="muted">${nAlc}×</span></span></li>` : ''}</ul></section>`;
}
function vBody() {
  let h = '';
  h += freshHTML() + partialCard() + energyCard();
  const cards = [{ k: 'healthspan', t: 'Healthspan', h: healthspanCard() }, { k: 'trends', t: 'Trends', h: explorerHTML() }, { k: 'alcohol', t: 'Alcohol and recovery', h: alcoholCard() }];
  { const gc = garminCard(); if (gc) cards.push({ k: 'garmin', t: 'WHOOP vs Garmin', h: gc }); }
  { const ra = recAfterCard(); if (ra) cards.push({ k: 'recafter', t: 'Recovery the morning after', h: ra }); }
  const nW = ui.weeksAll ? 26 : 8, wrows = weekRows(nW).filter(r => r.sessions || r.rec != null || r.kcal != null || r.tw != null);
  if (wrows.length) {
    const c = (v, d = 0, u = '') => v == null ? '<span class="muted">–</span>' : fmt(v, d) + u;
    const cols = ui.reo?.tab === 'body' ? ui.reo.cols : wkCols(), m = '<span class="muted">–</span>';
    const cell = { sessions: r => r.sessions || m, sets: r => r.sets || m, cardio: r => r.cardio ? r.cardio + ' min' : m, rec: r => r.rec != null ? `<span style="color:var(--${recTone(r.rec)}-ink)">${fmt(r.rec, 0)}%</span>` : m,
      hrv: r => c(r.hrv, 0), slp: r => r.slp != null ? hm(r.slp) : m, kcal: r => c(r.kcal, 0), p: r => c(r.p, 0, ' g'), dtw: r => r.dtw != null ? fmtSg(r.dtw, 2) : m };
    cards.push({ k: 'weekly', t: 'Weekly summary', h: `<section class="card"><div class="card-h">${iH2('Weekly summary', 'weekly', 'Weeks start on Monday. Numbers are daily averages; sessions, sets and cardio are totals.', 'Weight Δ is the change in trend weight.')}</div><div class="tblwrap fade"><table class="tbl wk"><thead><tr><th>Week</th>${cols.map(k => `<th class="n">${esc(WKCOLS[k])}</th>`).join('')}</tr></thead><tbody>
      ${wrows.map(r => `<tr><td>${esc(fmtDate(r.ws))}${r.cur ? ' <span class="xs muted">so far</span>' : ''}</td>${cols.map(k => `<td class="n">${cell[k](r)}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div><div class="btnrow"><button class="link" data-act="weeksall">${ui.weeksAll ? 'Show 8 weeks' : 'Show 26 weeks'}</button></div></section>` });
  }
  return h + arrange('body', cards);
}

/* ---------- Plan ---------- */
/* Exercise search: every word has to appear in the name, muscle group or load unit. Typing filters the rendered rows
   in place (filterEx in boot.js) so the keyboard stays up; ui.exQ keeps the filter across re-renders, e.g. Edit and Save. */
function exHay(x) { return `${x.name} ${GROUPS[x.g] || ''} ${UNITS[x.u]?.label || ''}`.toLowerCase(); }
function exMatch(hay, q) { return String(q || '').toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w)); }
function progSig(p) { return JSON.stringify({ o: p.order, s: Object.fromEntries(Object.entries(p.sessions).map(([k, v]) => [k, v.items.map(i => i.ex)])) }); }
function vPlan() {
  const cur = S().prog, sig = progSig(cur), o = order();
  const match = Object.keys(PRESETS).find(k => progSig(PRESETS[k]) === sig);
  // Edited (order, an exercise swapped; set counts belong to the exercises since v1.45): the closest preset stays selected, marked edited, rather than none
  const pairs = p => new Set(Object.entries(p.sessions).flatMap(([sid, sd]) => sd.items.map(i => sid + ':' + i.ex)));
  const mine = pairs(cur), near = match || Object.keys(PRESETS).map(k => { const ps = pairs(PRESETS[k]); return { k, sc: [...ps].filter(x => mine.has(x)).length / Math.max(ps.size, mine.size, 1) }; }).sort((a, b) => b.sc - a.sc).find(x => x.sc >= 0.5)?.k;
  let h = '';
  const pt = ['split', 'targets', 'sessions', 'exercises'].includes(ui.planTab) ? ui.planTab : 'sessions'; // one part at a time (v1.36)
  h += `<div class="seg plantabs" role="tablist" aria-label="Plan">${[['split', 'Split'], ['targets', 'Targets'], ['sessions', 'Sessions'], ['exercises', 'Exercises']].map(([k, l]) => `<button role="tab" aria-selected="${k === pt}" class="${k === pt ? 'on' : ''}" data-act="plantab" data-v="${k}">${l}</button>`).join('')}</div>`;
  if (pt === 'split') {
  h += `<section class="sec"><div class="sec-h"><span class="eyebrow">Split</span></div><div class="grid2">${Object.entries(PRESETS).map(([k, p]) => `<button class="opt ${near === k ? 'on' : ''}" data-act="preset" data-id="${k}"><b>${esc(p.name)}${near === k && !match ? ' <span class="xs muted">· edited</span>' : ''}</b><span class="seqs">${p.order.map(id => esc(p.sessions[id].name)).join(' → ')}</span><span>${esc(p.blurb)}</span></button>`).join('')}</div>
    ${ui.confirm && ui.confirm.startsWith('preset:') ? `<div class="prev"><p>${ui.confirm.slice(7) === near && !match ? `Reset to the original <b>${esc(PRESETS[near].name)}</b>? Your edits to the session lists are undone` : `Switch to <b>${esc(PRESETS[ui.confirm.slice(7)].name)}</b>? Your session lists are replaced`}; logged sessions and history stay as they are.</p><div class="btnrow"><button class="btn sm" data-act="usepreset" data-id="${ui.confirm.slice(7)}">${ui.confirm.slice(7) === near && !match ? 'Reset' : 'Switch'}</button><button class="link dim" data-act="confirm" data-v="">Cancel</button></div></div>` : ''}</section>`;

  }
  if (pt === 'targets') {
  h += progressionCard();

  }
  if (pt === 'split') {
  // weekly sets comparison
  const cols = [['ppl4', PRESETS.ppl4], ['ulppl5', PRESETS.ulppl5]]; if (!match) cols.push(['yours', cur]);
  const vols = cols.map(([, p]) => planWeekly(p));
  const gs = GROUP_ORDER.filter(g => vols.some(v => v[g]));
  h += `<section class="card"><div class="card-h">${iH2('Weekly sets by muscle', 'planwk', 'Sets a week if you train every day, counted like Volume on Strength: compounds give half a set to the muscles they also work.', 'Growth needs about 10–20; holding far less.')}<span class="eyebrow">training daily</span></div>
    <div class="tblwrap"><table class="tbl"><thead><tr><th>Muscle</th>${cols.map(([k, p]) => `<th class="n">${k === 'yours' ? 'Yours' : k === 'ppl4' ? 'Current' : 'U/L/PPL'}</th>`).join('')}</tr></thead><tbody>
    ${gs.map(g => `<tr><td>${esc(GROUPS[g])}</td>${vols.map((v, i) => { const base = vols[0][g] || 0, x = v[g] || 0; const tag = i && x > base + .5 ? ' <span class="xs" style="color:var(--accent)">▲</span>' : i && x < base - .5 ? ' <span class="xs muted">▼</span>' : ''; return `<td class="n">${fmt(x, 1)}${tag}</td>`; }).join('')}</tr>`).join('')}
    </tbody></table></div></section>`;

  }
  if (pt === 'sessions') {
  // sessions editor
  h += `<section class="sec"><div class="sec-h"><span class="eyebrow">Sessions, in rotation order</span><span class="btnrow"><button class="link" data-act="addrest">+ Rest day</button><button class="link" data-act="addsess">+ Session</button></span></div>`;
  const delBtn = sid => ui.confirm === 'dels:' + sid ? `<span class="btnrow"><button class="btn danger sm" data-act="delsess" data-id="${sid}">${sessDef(sid).rest ? 'Remove' : 'Delete'}</button><button class="link dim" data-act="confirm" data-v="">Keep</button></span>` : `<button class="link danger" data-act="confirm" data-v="dels:${sid}">${sessDef(sid).rest ? 'Remove rest day' : 'Delete session'}</button>`;
  h += `<div class="dlist" data-list="sess">`;
  o.forEach(sid => {
    const sd = sessDef(sid), open = ui.openSess.has(sid), nSets = sum(sd.items.map(i => i.sets));
    const meta = sd.rest ? 'Rest slot' : `${esc(sd.focus || '')}${sd.focus ? ' · ' : ''}${plur(sd.items.length, 'exercise')} · ${plur(nSets, 'set')}`;
    h += `<section class="card sess ${open ? 'open' : ''} ${sd.rest ? 'flat' : ''}" data-dragitem data-id="${sid}">
      <div class="sess-h"><span class="grip" data-grip="sess" aria-label="Drag to reorder ${esc(sd.name)}" role="button" tabindex="-1">${ICON.grip}</span>
        <button class="sess-t" data-act="togglesess" data-id="${sid}" aria-expanded="${open}"><span><b>${esc(sd.name)}</b><small>${meta}</small></span><span class="chev">${ICON.down}</span></button></div>`;
    if (open) {
      if (sd.rest) h += `<div class="sess-b"><p class="xs muted">Any day you don't log a session fills this slot, and the rotation moves on. Train on the day instead and it's skipped.</p><div class="btnrow" style="justify-content:flex-end">${delBtn(sid)}</div></div>`;
      else h += `<div class="sess-b"><div class="fields" style="grid-template-columns:minmax(0,1fr) minmax(0,1.4fr)"><label class="fl">Name<input class="in left" id="sn_${sid}" data-in="sname" data-id="${sid}" value="${esc(sd.name)}"></label><label class="fl">Focus<input class="in left" id="sf_${sid}" data-in="sfocus" data-id="${sid}" value="${esc(sd.focus || '')}"></label></div>
        <div class="dlist" data-list="item" data-id="${sid}">${sd.items.map((it, j) => { const d = exDef(it.ex); return `<div class="ed-item" data-dragitem data-j="${j}"><span class="grip" data-grip="item" aria-label="Drag to reorder ${esc(d.name)}" role="button" tabindex="-1">${ICON.grip}</span><span class="nm">${esc(d.name)}<small>${esc(GROUPS[d.g] || '')} · ${d.lo}–${d.hi} reps</small></span>
          <input class="in" id="ss_${sid}_${j}" inputmode="numeric" data-in="isets" data-id="${sid}" data-j="${j}" value="${defSets(it.ex)}" aria-label="Sets for ${esc(d.name)}">
          <button class="ed-x" data-act="remitem" data-id="${sid}" data-j="${j}" aria-label="Remove ${esc(d.name)}">${ICON.x}</button></div>`; }).join('')}</div>
        <label class="fl">Add exercise<select class="in" id="sa_${sid}" data-in="additem" data-id="${sid}"><option value="">Choose…</option>${exOpts(Object.keys(S().ex).filter(id => S().ex[id].name))}</select></label>
        <div class="btnrow" style="justify-content:flex-end">${delBtn(sid)}</div></div>`;
    }
    h += `</section>`;
  });
  h += `</div><p class="xs muted">Drag the handles to reorder.</p>`;
  h += `</section>`;

  }
  if (pt === 'exercises') {
  // exercise library
  const exs = Object.entries(S().ex).sort((a, b) => GROUP_ORDER.indexOf(a[1].g) - GROUP_ORDER.indexOf(b[1].g) || a[1].name.localeCompare(b[1].name));
  const q = ui.exQ || '', shown = exs.filter(([id, x]) => ui.editEx === id || exMatch(exHay(x), q)).length;
  h += `<section class="sec"><div class="sec-h"><span class="eyebrow">Exercises</span><button class="link" data-act="newex">+ Exercise</button></div><section class="card">
    <div class="srch">${ICON.search}<input class="in left" id="exq" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search by name or muscle" aria-label="Search exercises" value="${esc(q)}"><button class="srch-x" id="exqx" data-act="exqclear" aria-label="Clear search" ${q ? '' : 'hidden'}>${ICON.x}</button></div>
    <ul class="rows exlist" id="exlist">
    ${exs.map(([id, x]) => { const hide = ui.editEx !== id && !exMatch(exHay(x), q) ? ' hidden' : '', hay = ` data-q="${esc(exHay(x))}"`; return ui.editEx === id ? `<li style="display:block" data-edit="1"${hay}>${exEditor(id, x)}</li>` : `<li class="exrow" data-act="editex" data-id="${id}"${hay}${hide}><span>${esc(x.name)}</span><button class="rowgo" data-act="editex" data-id="${id}" aria-label="Edit ${esc(x.name)}">${CHEV6}</button><span class="sub">${esc(GROUPS[x.g] || '')} · ${esc(UNITS[x.u]?.label || x.u)} · ${x.lo}–${x.hi} reps${x.base && x.base.r ? ` · max ${esc(fmtSet(id, x.base))}` : ''}</span></li>`; }).join('')}
  </ul><p class="xs muted" id="exnone" ${shown ? 'hidden' : ''}>No exercises match.</p></section></section>`;

  }
  if (pt === 'split') {
  // settings
  h += `<section class="sec"><div class="sec-h"><span class="eyebrow">Settings</span></div><section class="card"><div class="fields">
    <label class="fl">Cardio after lifting<select class="in" id="st_cn" data-in="cname">${cardioTypes().map(n => `<option value="${n}" ${n === S().cardio.name ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="fl">Cardio minutes<input class="in" id="st_cm" inputmode="numeric" data-in="cmindef" value="${S().cardio.min}"></label>
    <label class="fl">Plate weight (kg)<input class="in" id="st_pk" inputmode="decimal" data-in="platekg" value="${S().plateKg}"></label>
    <label class="fl">Protein target (g)<input class="in" id="st_pt" inputmode="numeric" data-in="proteint" value="${S().proteinT ?? ''}" placeholder="Auto"></label>
    <label class="fl">Rest timer<select class="in" id="st_rt" data-in="resttimer">${[['sound', 'On, with sound'], ['quiet', 'On, silent'], ['off', 'Off']].map(([v, l]) => `<option value="${v}" ${(S().restT || 'sound') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="fl">Suggested Aims<select class="in" id="st_sg" data-in="suggest"><option value="1" ${S().suggest !== false ? 'selected' : ''}>On</option><option value="0" ${S().suggest === false ? 'selected' : ''}>Off</option></select></label>
  </div><p class="xs muted">Plate weight converts plate machines to kg for tonnage.</p>
  <p class="xs muted">Aims follow Targets above. Change a lift's weight step, reps in reserve or rest time under Exercises. The rest timer starts when you log a set.</p></section></section>`;
  }
  return h;
}
function goalLabel() { return S().goal === 'grow' ? `Overload +${fmt((S().progRate ?? 0.005) * 100, 2)}%/wk` : 'Maintenance'; }
function progressionCard() {
  const ids = [...new Set(order().flatMap(id => sessDef(id).items.map(it => it.ex)))].filter(id => S().ex[id] && strengthRef(id, today()));
  if (!ids.length) return '';
  const grow = S().goal === 'grow', pick = ui.progLift && ids.includes(ui.progLift) ? ui.progLift : ids[0], rate = S().progRate ?? 0.005;
  const plan = progression(pick, 8, rate), hold = holdTarget(pick, today()), d = exDef(pick), rir = exRir(pick);
  const rates = [[0.0025, '0.25%'], [0.005, '0.5%'], [0.01, '1%']];
  return `<section class="sec"><div class="sec-h"><span class="eyebrow">Targets · next 8 weeks</span></div><section class="card">
    <div class="btnrow" style="justify-content:space-between"><span class="xs muted">Today's Aim follows</span><div class="seg" role="group" aria-label="Goal"><button class="${grow ? '' : 'on'}" aria-pressed="${!grow}" data-act="goal" data-v="hold">Maintenance</button><button class="${grow ? 'on' : ''}" aria-pressed="${grow}" data-act="goal" data-v="grow">Overload</button></div></div>
    <div class="btnrow" style="justify-content:space-between"><span class="xs muted">Overload gain a week</span><div class="seg" role="group" aria-label="Weekly gain">${rates.map(([r, l]) => `<button class="${Math.abs(rate - r) < 1e-9 ? 'on' : ''}" aria-pressed="${!!(Math.abs(rate - r) < 1e-9)}" data-act="prograte" data-v="${r}">${l}</button>`).join('')}</div></div>
    ${grow && cutCheck() ? (() => { const c = cutCheck(); return `<p class="small warnnote">Your trend weight is falling about ${fmt(Math.abs(c.wk), 2)} kg a week (${fmt(Math.abs(c.pct), 1)}%). In a deficit like that strength usually holds but gains slow down (Murphy &amp; Koehler, 2022), so Overload at +${fmt(rate * 100, 2)}%/wk may outrun you. Maintenance, or the 0.25% rate, fits better until the cut ends.</p>`; })() : ''}
    <label class="fl">Lift<select class="in" id="proglift" data-in="proglift">${exOpts(ids, pick)}</select></label>
    ${plan ? `<div class="tblwrap"><table class="tbl goal"><thead><tr><th>Week</th><th class="n ${grow ? '' : 'live'}">Maintenance</th><th class="n ${grow ? 'live' : ''}">Overload</th><th class="n">Gain</th></tr></thead><tbody>
      ${plan.map(p => `<tr><td>Week ${p.k}</td><td class="n ${grow ? '' : 'live'}">${hold ? esc(suggestTxt(pick, hold)) : '–'}</td><td class="n ${grow ? 'live' : ''}">${esc(suggestTxt(pick, p))}</td><td class="n">+${(p.g * 100).toFixed(1)}%</td></tr>`).join('')}
    </tbody></table></div>` : ''}
    <p class="xs muted">Both aim ${rir ? `for ${rir} rep${rir === 1 ? '' : 's'} in reserve` : 'to failure'} and update from your logged sets. Overload adds reps before load.</p></section></section>`;
}
const maxLab = u => u === 'bw' ? 'added kg' : u === 'plates' ? 'plates / side' : 'kg';
function exFields(id, x, p, all = false) { // the exercise form: p prefixes the field ids ('xe' inline editor, 'nx' the + Exercise popup); all opens More options and keeps the body weight field ready for a unit change
  return `<div class="fields">
    <label class="fl full">Name<input class="in left" id="${p}_n" value="${esc(x.name)}"></label>
    <label class="fl">Muscle<select class="in" id="${p}_g">${GROUP_ORDER.map(g => `<option value="${g}" ${g === x.g ? 'selected' : ''}>${GROUPS[g]}</option>`).join('')}</select></label>
    <label class="fl">Load unit<select class="in" id="${p}_u">${Object.entries(UNITS).map(([k, u]) => `<option value="${k}" ${k === x.u ? 'selected' : ''}>${u.label}</option>`).join('')}</select></label>
    <label class="fl">Reps from<input class="in" id="${p}_lo" inputmode="numeric" value="${x.lo}"></label>
    <label class="fl">Reps to<input class="in" id="${p}_hi" inputmode="numeric" value="${x.hi}"></label>
    <label class="fl">Sets<input class="in" id="${p}_sets" inputmode="numeric" value="${x.sets ?? ''}" placeholder="2"></label>
  </div><details class="more xmore" data-xmore="${id}"${all || ui.exMoreOpen === id ? ' open' : ''}><summary><span class="xm-more">More options</span><span class="xm-less">Less options</span>${(n => n ? ` <span class="muted">· ${n} filled</span>` : '')([x.base?.r, x.bpos, x.inc, x.rir != null, x.bwf, x.note].filter(Boolean).length)}</summary><div class="fields">
    <label class="fl"><span class="maxlab">Max ${maxLab(x.u)}</span><input class="in" id="${p}_bw" inputmode="decimal" value="${x.base?.w ?? ''}" placeholder="optional"></label>
    <label class="fl">Max reps<input class="in" id="${p}_br" inputmode="numeric" value="${x.base?.r ?? ''}" placeholder="optional"></label>
    <label class="fl full">Max set as exercise no.<input class="in" id="${p}_bpos" inputmode="numeric" value="${x.bpos ?? ''}" placeholder="blank = in your usual order"></label>
    <label class="fl">Weight step<input class="in" id="${p}_inc" inputmode="decimal" value="${x.inc ?? ''}" placeholder="${fmt(exStep(id), 3)}"></label>
    <label class="fl">Reps in reserve<input class="in" id="${p}_rir" inputmode="numeric" value="${x.rir ?? ''}" placeholder="0 = failure"></label>
    <label class="fl">Rest (seconds)<input class="in" id="${p}_rest" inputmode="numeric" value="${x.rest ?? ''}" placeholder="90"></label>
    ${x.u === 'bw' || all ? `<label class="fl bwf"${x.u === 'bw' ? '' : ' hidden'}>Body weight counted %<input class="in" id="${p}_bwf" inputmode="numeric" value="${x.bwf ? Math.round(x.bwf * 100) : ''}" placeholder="0 = reps only"></label>` : ''}
    <label class="fl full">Note<input class="in left" id="${p}_note" value="${esc(x.note || '')}" placeholder="optional"></label>
  </div></details>`;
}
function exEditor(id, x) {
  return `<div class="sec">${exFields(id, x, 'xe')}${x.fresh ? `<div class="btnrow"><button class="btn sm" data-act="saveex" data-id="${id}">Add exercise</button><button class="link dim" data-act="editex" data-id="">Discard</button></div></div>` // new and unsaved: one way in, one way out
  : `<div class="btnrow"><button class="btn sm" data-act="saveex" data-id="${id}">Save</button><button class="link dim" data-act="editex" data-id="">Cancel</button>
  ${Object.values(S().prog.sessions).some(s => s.items.some(i => i.ex === id)) || exUses(id) ? '' : `<button class="link danger" data-act="delex" data-id="${id}" style="margin-left:auto">${ui.confirm === 'delex' + id ? 'Tap again to delete' : 'Delete exercise'}</button>`}</div>
  ${exUses(id) && !Object.values(S().prog.sessions).some(s => s.items.some(i => i.ex === id)) ? `<p class="xs muted">In ${exUses(id)} logged session${exUses(id) === 1 ? '' : 's'}, so it stays to keep that history right.</p>` : ''}</div>`}`;
}

/* ---------- Data ---------- */
function vData() {
  const im = S().imports || {};
  const last = k => im[k] ? `Last import ${new Date(im[k].at).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })} · ${plur(im[k].n, 'day')} · ${esc(im[k].range)}` : 'Not imported yet';
  let h = '';
  if (window.GH_SYNC) h += GH.card() + Helper.card() + Push.card() + Helper.traffic() + Helper.explain(); else h += `<section class="card"><div class="card-h"><h2>Where your data lives</h2><span id="sync2">${Cloud.ready ? pill('good', 'Synced') : pill('', 'This browser')}</span></div><p class="small dim">${Cloud.ready ? 'Saved to your private storage for this app on claude.ai, so it follows you between phone and desktop. A copy is also kept in this browser.' : 'Saving in this browser only. Cloud sync starts when the app is opened from claude.ai while signed in.'}</p></section>`;
  const impBox = src => { const p = ui.imp[src]; if (!p) return '';
    return `<div class="prev" id="imp-${src}"><div class="card-h"><b>Ready to import</b></div><p><b>${esc(p.summary)}</b></p><p class="dim">${esc(previewRange(p.days))}</p><p class="xs muted">From ${esc(p.files.join(', '))}.</p>
      <div class="btnrow"><button class="btn" data-act="doimport" data-v="${src}">Import</button><button class="link dim" data-act="cancelimp" data-v="${src}">Cancel</button></div></div>`; };
  h += `<section class="card"><div class="card-h"><h2>WHOOP</h2><span class="eyebrow">history · to 14 Dec 2026</span></div>
    <details class="info"><summary>How to export</summary><ol class="steps"><li>In the WHOOP app, open the menu and choose <b>Data Export</b>.</li><li>WHOOP emails you a download link, usually within minutes.</li><li>Choose the .zip below. Only needed for the journal (alcohol); everything else syncs by itself.</li></ol></details>
    <div class="drop" data-drop="whoop"><label class="btn sm ghost filebtn">Choose file<input type="file" class="vh" id="f_whoop" accept=".zip,.csv,text/csv,application/zip" multiple data-in="fwhoop"></label><span class="xs muted">${last('whoop')}</span></div>${impBox('whoop')}</section>`;
  h += `<section class="card"><div class="card-h"><h2>MacroFactor</h2><span class="eyebrow">intake · weight · expenditure</span></div>
    <details class="info"><summary>How to export</summary><ol class="steps"><li>In MacroFactor, go to <b>More → Data Management → Data Export</b>.</li><li>Include nutrition, scale weight, weight trend and expenditure, choose a time frame, then save the spreadsheet.</li><li>Choose it below. Re-importing is safe.</li></ol></details>
    <div class="drop" data-drop="mf"><label class="btn sm ghost filebtn">Choose file<input type="file" class="vh" id="f_mf" accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple data-in="fmf"></label><span class="xs muted">${last('mf')}</span></div>${impBox('mf')}</section>`;
  h += `<section class="card"><div class="card-h"><h2>Apple Health</h2><span class="eyebrow">steps · headphones · MacroFactor</span></div>
    <p class="small dim">New days arrive through Health Auto Export. For older days, import an Orbit Health file (.json).</p>
    <div class="drop" data-drop="ah"><label class="btn sm ghost filebtn">Choose file<input type="file" class="vh" id="f_ah" accept=".json,application/json" data-in="fah"></label><span class="xs muted">${last('ah')}</span></div>${impBox('ah')}</section>`;
  h += `<section class="card"><div class="card-h"><h2>Backups</h2></div>
    <div class="btnrow"><button class="btn sm ghost" data-act="export" data-v="json">Save full backup (.json)</button><button class="btn sm ghost" data-act="export" data-v="csv">Save sets (.csv)</button></div>
    ${ui.exportText ? `<div class="exportbox sec"><span class="xs muted">Saving files isn't available here. Copy this instead.</span><textarea class="in" id="exporttext" readonly>${esc(ui.exportText)}</textarea><button class="btn sm" data-act="copyexport">Copy</button></div>` : ''}
    ${ui.restore ? restoreBoxHTML(ui.restore) : `<label class="btn sm ghost filebtn" style="align-self:flex-start">Restore from a backup<input type="file" class="vh" id="f_backup" accept=".json,application/json" data-in="fbackup"></label>`}</section>`;
  h += `<section class="card"><div class="card-h"><h2>Start over</h2></div>
    ${ui.confirm === 'reset' ? `<p class="small">This deletes every session, import and setting, here and in cloud storage. Save a backup first if you might want it.</p><div class="btnrow"><button class="btn danger sm" data-act="reset">Delete everything</button><button class="link dim" data-act="confirm" data-v="">Cancel</button></div>`
      : `<button class="link danger" data-act="confirm" data-v="reset" style="align-self:flex-start">Delete all data</button>`}</section>`;
  h += `<p class="xs muted" style="text-align:center">Orbit v${esc(APP_VERSION)}${ui.update ? ` · <button class="link" data-act="update">v${esc(ui.update)} is ready, update</button>` : ''}</p>`;
  return h;
}
const VIEWS = { today: vToday, log: vLog, history: vHistory, strength: vStrength, body: vBody, plan: vPlan, data: vData, injuries: vInjuries };
