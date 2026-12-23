/* ============================================================
   PERSISTENCE — browser copy + private claude.ai storage
   Cloud layout (per viewer, private): data/users/<id>/settings
   and month buckets data/users/<id>/log/{wk|dy}/<YYYY-MM> = { items: { date: … } }
   ============================================================ */
const LS_KEY = 'rotation-logbook-v1';
const Cloud = { db: null, uid: null, ready: false, failed: false, writing: 0, loaded: { settings: false, wk: false, dy: false }, cloud: { settings: undefined, wk: {}, dy: {} } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lsT, lsDirty = false, lsWarned = false;
function writeLocal() {
  lsDirty = false;
  try { localStorage.setItem(LS_KEY, JSON.stringify({ settings: STATE.settings, w: STATE.w, d: STATE.d })); }
  catch (e) { if (!lsWarned) { lsWarned = true; toast('Couldn’t save to this browser (storage may be full). Recent changes could be lost when the app closes.', 'bad'); } console.warn('local save', e); }
}
function cacheLocal() { lsDirty = true; clearTimeout(lsT); lsT = setTimeout(writeLocal, 250); }
function flushLocal() { if (!lsDirty) return; clearTimeout(lsT); writeLocal(); } // iOS can freeze the page mid-debounce; a pending save goes down before the app does
window.addEventListener('pagehide', flushLocal);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushLocal(); });
function loadLocal() { try { const s = localStorage.getItem(LS_KEY); if (!s) return null; const o = JSON.parse(s); return o && o.settings ? o : null; } catch (e) { return null; } }
function migrateSettings(s) {
  const d = defaultSettings(), out = { ...d, ...(s || {}) };
  out.ex = { ...(s?.ex || d.ex) };
  out.prog = s?.prog && s.prog.order && s.prog.sessions ? s.prog : d.prog;
  for (const sd of Object.values(out.prog.sessions)) for (const it of sd.items) if (!out.ex[it.ex] && EXLIB[it.ex]) out.ex[it.ex] = clone(EXLIB[it.ex]);
  if (s && !s.sets2) { for (const sd of Object.values(out.prog.sessions)) for (const it of sd.items) it.sets = 2; ui.migSave = true; } // v1.24: 2 sets is the default, once
  out.sets2 = 1;
  if (s && !s.sets1x) { // v1.45: one set count per exercise, the same in every session: the one it has in most sessions (ties: the first in rotation order), unless already set
    const cnt = {}; for (const sid of out.prog.order) for (const it of out.prog.sessions[sid]?.items || []) { const c = cnt[it.ex] = cnt[it.ex] || {}; if (!(it.sets in c)) c[it.sets] = { n: 0, at: Object.keys(c).length }; c[it.sets].n++; }
    for (const [id, c] of Object.entries(cnt)) { const x = out.ex[id]; if (!x || x.sets) continue; const n = +Object.entries(c).sort((a, b) => b[1].n - a[1].n || a[1].at - b[1].at)[0][0]; if (n > 0 && n !== 2) x.sets = n; }
    ui.migSave = true;
  }
  out.sets1x = 1;
  out.cardio = { ...d.cardio, ...(s?.cardio || {}) };
  if (!['Stairmaster', 'Treadmill'].includes(out.cardio.name)) out.cardio.name = /tread/i.test(out.cardio.name) ? 'Treadmill' : 'Stairmaster';
  return out;
}
const base = () => `data/users/${Cloud.uid}`;
const setPath = () => `${base()}/settings`;
const monPath = (kind, ym) => `${base()}/log/${kind}/${ym}`;
const KIND = { wk: 'w', dy: 'd' };
function monthItems(kind, ym) { const src = STATE[KIND[kind]], o = {}; for (const k in src) if (k.slice(0, 7) === ym) o[k] = src[k]; return o; }
function docFor(path) {
  if (path === setPath()) return clone(STATE.settings);
  const [kind, ym] = path.split('/').slice(-2); const items = monthItems(kind, ym);
  return Object.keys(items).length ? { items: clone(items) } : null;
}
const Wq = { pending: new Set(), inflight: new Set(), until: new Map(), timer: null, local: [] };
function changed(kind, key, whole) { // kind: 'settings' | 'wk' | 'dy'; key: date or month; whole: the month is replaced outright
  bump(); cacheLocal();
  if (window.GH_SYNC) { GH.changed(kind, key, whole); return; }
  if (!Cloud.uid) { Wq.local.push([kind, key]); return; }
  const p = kind === 'settings' ? setPath() : monPath(kind, key.slice(0, 7));
  Wq.pending.add(p); Wq.until.set(p, Infinity);
  clearTimeout(Wq.timer); Wq.timer = setTimeout(flush, 600);
}
function bump() { STATE.v++; }
function isProtected(p) { const u = Wq.until.get(p); if (u == null) return false; if (u === Infinity || Date.now() < u) return true; Wq.until.delete(p); return false; }
function flush() { if (!Cloud.ready) return; for (const p of [...Wq.pending]) if (!Wq.inflight.has(p)) { Wq.pending.delete(p); writeOne(p); } }
async function writeOne(p) {
  Wq.inflight.add(p); Cloud.writing++; renderSync();
  const ref = Cloud.db.doc(p), op = () => { const data = docFor(p); return data ? ref.set(data) : ref.delete(); };
  try { await op().catch(async e => { if (e && e.code === 'unavailable') { await sleep(400 + Math.random() * 600); return op(); } throw e; }); Cloud.failed = false; }
  catch (e) { Cloud.failed = true; console.warn('save failed', p, e); toast(e?.code === 'quota_exceeded' ? 'Cloud storage is full. Save a backup and delete old data.' : 'Couldn’t save to the cloud. Your data is kept in this browser.', 'bad'); }
  finally { Wq.inflight.delete(p); Cloud.writing--; if (!Wq.pending.has(p)) Wq.until.set(p, Date.now() + 6000); renderSync(); if (Wq.pending.has(p)) flush(); }
}
const saveW = date => { tmTouch(STATE.w[date]); changed('wk', date); }; // v1.131: an edit after a Save restarts the session timer
const saveSettings = () => changed('settings', '');
function saveMonths(kind, months, whole) { for (const m of months) changed(kind, m, whole); }

async function connectCloud() {
  if (!window.claude || typeof window.claude.use !== 'function') { renderSync(); return; }
  let db = null, user = null;
  try { [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]); } catch (e) { }
  if (!db || !user) { renderSync(); return; }
  let uid = null; try { uid = await user.id(); } catch (e) { }
  if (!uid) { renderSync(); return; }
  Cloud.db = db; Cloud.uid = uid;
  // anything changed before the cloud answered gets queued now
  for (const [k, key] of Wq.local) { const p = k === 'settings' ? setPath() : monPath(k, key.slice(0, 7)); Wq.pending.add(p); Wq.until.set(p, Infinity); }
  Wq.local = [];
  const onErr = e => { console.warn('sync error', e); if (e?.code === 'revoked') { Cloud.ready = false; renderSync(); } };
  db.doc(setPath()).onSnapshot(snap => {
    if (snap.metadata.hasPendingWrites) return;
    Cloud.cloud.settings = snap.exists ? clone(snap.data()) : null; Cloud.loaded.settings = true; afterSnap();
  }, onErr);
  for (const kind of ['wk', 'dy']) db.collection(`${base()}/log/${kind}`).limit(1000).onSnapshot(snap => {
    if (snap.metadata.hasPendingWrites) return;
    const m = {}; snap.docs.forEach(d => { if (d.exists) m[d.id] = clone(d.data()); });
    Cloud.cloud[kind] = m; Cloud.loaded[kind] = true; afterSnap();
  }, onErr);
}
function afterSnap() {
  if (!Cloud.ready) {
    if (!(Cloud.loaded.settings && Cloud.loaded.wk && Cloud.loaded.dy)) return;
    Cloud.ready = true; firstSync();
  } else applyCloud();
}
function firstSync() {
  const c = Cloud.cloud;
  if (c.settings && !isProtected(setPath())) STATE.settings = migrateSettings(c.settings);
  else if (!c.settings) { Wq.pending.add(setPath()); Wq.until.set(setPath(), Infinity); }
  for (const kind of ['wk', 'dy']) {
    const tgt = STATE[KIND[kind]], localMonths = new Set(Object.keys(tgt).map(k => k.slice(0, 7)));
    for (const ym in c[kind]) {
      const p = monPath(kind, ym); if (isProtected(p)) continue;
      const items = c[kind][ym].items || {}; let extra = false;
      for (const k of Object.keys(tgt)) if (k.slice(0, 7) === ym && !items[k]) extra = true;
      Object.assign(tgt, clone(items));
      if (extra) { Wq.pending.add(p); Wq.until.set(p, Infinity); }
      localMonths.delete(ym);
    }
    for (const ym of localMonths) { const p = monPath(kind, ym); Wq.pending.add(p); Wq.until.set(p, Infinity); }
  }
  bump(); cacheLocal(); flush(); renderSync(); render();
}
function applyCloud() {
  let ch = false; const c = Cloud.cloud;
  if (c.settings && !isProtected(setPath()) && JSON.stringify(c.settings) !== JSON.stringify(STATE.settings)) { STATE.settings = migrateSettings(c.settings); ch = true; }
  for (const kind of ['wk', 'dy']) {
    const tgt = STATE[KIND[kind]], months = new Set([...Object.keys(c[kind]), ...Object.keys(tgt).map(k => k.slice(0, 7))]);
    for (const ym of months) {
      if (isProtected(monPath(kind, ym))) continue;
      const items = c[kind][ym]?.items || {}, local = monthItems(kind, ym);
      if (JSON.stringify(items) === JSON.stringify(local)) continue;
      for (const k in local) delete tgt[k];
      Object.assign(tgt, clone(items)); ch = true;
    }
  }
  if (ch) { bump(); cacheLocal(); render(); }
}
function renderSync() {
  const el = $('#sync'); if (!el) return;
  const [cls, txt] = Cloud.failed ? ['bad', 'Not synced'] : Cloud.writing ? ['busy', 'Saving'] : Cloud.ready ? ['ok', 'Synced'] : Cloud.uid ? ['busy', 'Connecting'] : ['', 'This device'];
  el.className = 'sync ' + cls; el.textContent = txt;
}

/* ---------- export / import backups ---------- */
function exportJson() { return JSON.stringify({ app: 'orbit', version: 1, exportedAt: new Date().toISOString(), settings: STATE.settings, workouts: STATE.w, days: STATE.d }, null, 1); }
function csvEsc(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function exportCsv() {
  const rows = [['date', 'session', 'exercise', 'set', 'load', 'unit', 'reps', 'e1rm'].join(',')];
  for (const w of workoutsSorted()) for (const e of w.ex || []) doneSets(e).forEach((s, i) => rows.push([w.date, sessName(w), exDef(e.id).name, i + 1, s.w ?? '', exDef(e.id).u, s.r, exDef(e.id).u === 'bw' && !bwScored(e.id) ? '' : r1(setScore(e.id, s, w.date)) || ''].map(csvEsc).join(',')));
  for (const w of workoutsSorted()) if (w.cardio?.done) rows.push([w.date, sessName(w), w.cardio.name, 1, '', 'min', w.cardio.min ?? '', ''].map(csvEsc).join(','));
  return rows.join('\n');
}
async function offerFile(filename, text) {
  let dl = null; try { dl = window.claude && await window.claude.use('downloads'); } catch (e) { }
  if (dl) { try { await dl.save({ filename, data: text }); toast('Saved ' + esc(filename)); ui.exportText = null; return; } catch (e) { if (e?.code === 'declined') return; if (e?.code === 'rate_limited') { toast('A save prompt is already open.'); return; } } }
  if (!window.claude) { // plain web page: a real file
    const type = filename.endsWith('.csv') ? 'text/csv' : 'application/json', blob = new Blob([text], { type });
    const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    if (standalone && navigator.canShare) { try { const file = new File([blob], filename, { type }); if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; } } catch (e) { if (e?.name === 'AbortError') return; } }
    const a = document.createElement('a'), url = URL.createObjectURL(blob); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); toast('Saved ' + esc(filename)); return;
  }
  ui.exportText = text; render(true);
}
/* Restore is two steps (v1.79): checkBackup reads the file and says what it holds and what would be lost; nothing changes
   until Restore is pressed on that preview, since applying it replaces every month here and in orbit-data. */
function checkBackup(o, file) {
  if (!o || !['orbit', 'rotation-logbook'].includes(o.app) || !o.settings || !o.workouts || typeof o.workouts !== 'object' || !o.days || typeof o.days !== 'object') throw new Error('This file isn’t an Orbit backup.');
  const okDate = k => /^\d{4}-\d{2}-\d{2}$/.test(k);
  const w = {}, d = {}; for (const k in o.workouts) if (okDate(k) && o.workouts[k]?.ex) w[k] = o.workouts[k]; for (const k in o.days) if (okDate(k)) d[k] = o.days[k];
  const real = m => Object.keys(m).filter(k => !m[k].rest && !emptyW(m[k])).sort(), bs = real(w), hs = real(STATE.w), last = bs[bs.length - 1] || null;
  return { w, d, settings: o.settings, file, at: typeof o.exportedAt === 'string' ? o.exportedAt.slice(0, 10) : null, n: bs.length, first: bs[0] || null, last,
    here: hs.length, newer: hs.filter(k => !last || k > last).length, missing: hs.filter(k => !w[k]).length };
}
function restoreBackup(o) {
  const { w, d } = checkBackup(o);
  const oldMonths = { wk: new Set(Object.keys(STATE.w).map(k => k.slice(0, 7))), dy: new Set(Object.keys(STATE.d).map(k => k.slice(0, 7))) };
  STATE.settings = migrateSettings(o.settings); STATE.w = w; STATE.d = d;
  saveSettings();
  for (const kind of ['wk', 'dy']) { const ms = new Set([...oldMonths[kind], ...Object.keys(STATE[KIND[kind]]).map(k => k.slice(0, 7))]); saveMonths(kind, ms, true); }
  return Object.keys(w).length;
}
async function resetAll() {
  const months = { wk: new Set([...Object.keys(STATE.w).map(k => k.slice(0, 7)), ...Object.keys(Cloud.cloud.wk)]), dy: new Set([...Object.keys(STATE.d).map(k => k.slice(0, 7)), ...Object.keys(Cloud.cloud.dy)]) };
  if (window.GH_SYNC) for (const p in GH.meta.known) { const o = GH.parse(p); if (o && months[o.kind]) months[o.kind].add(o.ym); }
  const fresh = emptyData(); STATE.settings = fresh.settings; STATE.w = {}; STATE.d = {};
  try { localStorage.removeItem(LS_KEY); } catch (e) { }
  saveSettings(); for (const k of ['wk', 'dy']) saveMonths(k, months[k], true);
}

/* ============================================================
   RENDER
   ============================================================ */
/* Scrolling: in the claude.ai artifact the page scrolls. The home-screen app (Pages) uses the Scroll box layout, html.sbox:
   then only #scroll scrolls and the header and tab bar sit outside it. iOS swallows a tap that stops momentum on the
   page itself (no touch or click event reaches it), so with the page scrolling a tab tap mid-fling only stops the
   scroll. With the content in its own box, the tab bar isn't part of the moving surface and the tap arrives.
   All scroll calls go through these helpers. */
const SBOX = document.documentElement.classList.contains('sbox');
const scroller = () => SBOX ? $('#scroll') : window;
const scrollY0 = () => SBOX ? $('#scroll').scrollTop : window.scrollY;
const scrollToY = (top, smooth) => scroller().scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
function reveal(sel, room = 0, end = false) { // bring something just added fully onto the screen, clear of the header and tab bar
  setTimeout(() => {
    const el = typeof sel === 'string' ? $(sel) : sel; if (!el) return;
    const r = el.getBoundingClientRect(), top = ($('.top')?.getBoundingClientRect().bottom || 0) + 12, bot = ($('.tabs')?.getBoundingClientRect().top || innerHeight) - 12;
    if (end && r.height > bot - top) { scrollToY(Math.max(0, scrollY0() + r.bottom - bot), true); return; } // taller than the screen: keep its end (a Save button) in view
    if (r.top < top || r.bottom + room > bot) scrollToY(Math.max(0, scrollY0() + r.top - top), true);
  }, 30);
}
function resetScroll() { // to the top, and stop any momentum still running
  if (SBOX) { // swap in a fresh, empty-handed scroll box: the old one, and any fling it had, goes with it
    const old = $('#scroll'), box = old.cloneNode(false); while (old.firstChild) box.appendChild(old.firstChild); old.replaceWith(box); return;
  }
  // iOS keeps flinging the page unless overflow is cut for a frame
  const de = document.documentElement; de.style.overflow = 'hidden'; window.scrollTo(0, 0); requestAnimationFrame(() => { de.style.overflow = ''; window.scrollTo(0, 0); });
}
let pendingRender = false, drag = null; // drag: a reorder in progress (see the drag section)
function editingInView() { const a = document.activeElement; return a && $('#view')?.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.type !== 'file'; }
/* Background updates (a sync pull, the helper's status, the Traffic card) patch the page in place: only text and attributes
   that differ change, so nothing on screen jumps and a scroll in progress keeps its momentum. iOS has no scroll anchoring,
   so if something above the view still changes height, keepAnchor() moves the scroll by the same amount. */
function morph(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) { a.replaceWith(b); return; }
  if (a.nodeType === 3 || a.nodeType === 8) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  if (a.nodeType !== 1) return;
  if (a.hasAttribute('data-keep')) return; // drawn by script (the Healthspan orb canvas): leave its size and pixels alone
  for (const at of [...a.attributes]) if (!b.hasAttribute(at.name)) a.removeAttribute(at.name);
  for (const at of [...b.attributes]) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
  if (a !== document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(a.nodeName)) { // an edited field ignores its value attribute, so set the live value too
    if (a.type === 'checkbox' || a.type === 'radio') a.checked = b.hasAttribute('checked');
    else if (a.nodeName === 'INPUT') { const v = b.getAttribute('value') ?? ''; if (a.value !== v) a.value = v; }
    else if (a.nodeName === 'TEXTAREA') { if (a.value !== b.textContent) a.value = b.textContent; }
  }
  const ac = [...a.childNodes], bc = [...b.childNodes];
  bc.forEach((n, i) => { if (i < ac.length) morph(ac[i], n); else a.appendChild(n); });
  for (let i = bc.length; i < ac.length; i++) ac[i].remove();
}
function morphHTML(el, html) { const t = document.createElement(el.tagName === 'MAIN' ? 'main' : 'div'); t.innerHTML = html; if (el.id === 'view') morph(el, Object.assign(t, { id: 'view' })); else if (t.firstElementChild) morph(el, t.firstElementChild); }
function keepAnchor(change) {
  const top = ($('.top')?.getBoundingClientRect().bottom || 0) + 4, a = document.elementFromPoint(innerWidth / 2, top) || null, at = a ? a.getBoundingClientRect().top : 0;
  change();
  if (a && a.isConnected && $('#view').contains(a)) { const d = a.getBoundingClientRect().top - at; if (Math.abs(d) > 0.5) scroller().scrollBy(0, d); }
}
let dayShown = null; // the date Today was last drawn for
function dayTurn() { // v1.145: a session still open at midnight carries on as that day's log instead of vanishing from Today
  const d = dayShown, t = today(); dayShown = t; if (!d || d >= t || ui.tab !== 'today' || ui.dayOff) return;
  const w = STATE.w[d]; if (d !== addDays(t, -1) || new Date().getHours() >= 4 || !w || w.rest || w.fin || emptyW(w)) return;
  ui.tab = 'log'; ui.logDate = d; ui.logEdit = d;
}
function render(force) {
  if (!force && (editingInView() || drag)) { pendingRender = true; return; } // a background update waits for the drag to end
  pendingRender = false; dayTurn();
  const v = $('#view'), y = scrollY0(), snap = !force && ui.tab === render.tab ? liveSnap() : null; CHART_REG.clear(); render.tab = ui.tab; pickFor = null;
  if (snap) keepAnchor(() => { morphHTML(v, (VIEWS[ui.tab] || vToday)()); drawCharts(v); }); // a background re-render of the same screen: patch in place
  else {
    v.style.minHeight = v.offsetHeight + 'px'; // hold the page height while the view is swapped, so the scroll position can't be clamped
    v.innerHTML = (VIEWS[ui.tab] || vToday)();
    v.style.minHeight = '';
    drawCharts(v);
    if (Math.abs(scrollY0() - y) > 1) scrollToY(y); // a re-render keeps your place; changing tabs scrolls to the top in go()
  }
  v.classList.toggle('cols', ['strength', 'body', 'data'].includes(ui.tab) || (ui.tab === 'today' && !(STATE.w[today()] && (!STATE.w[today()].fin || ui.editToday)) && !ui.dayOff)); // two columns on wide screens (CSS decides when)
  document.querySelectorAll('.tabs [data-tab]').forEach(b => b.setAttribute('aria-current', b.dataset.tab === ({ log: 'history', injuries: 'today', ...Object.fromEntries(NAV_SCREENS.map(k => [k, 'today'])), healthspan: 'body' }[ui.tab] || ui.tab) ? 'page' : 'false'));
  const g = $('#gear'); g.setAttribute('aria-current', ui.tab === 'data' ? 'page' : 'false'); g.setAttribute('aria-label', ui.tab === 'data' ? 'Back' : 'Settings: sync, imports and backups');
  renderSync(); renderMark(); renderUpdate(); renderFab(); renderReorder(); renderDaybar(); renderHback(); renderHsMini(); layoutRfx(); renderPick();
  fadeCheck();
  if (ui.tab === 'history' && (ui.histQ || ui.histS)) filterHist(); if (ui.pick && ui.pick.q) filterPick(); // in-place filters survive a re-render
  if (snap) flashChanged(snap);
  if (ui.justDone) { ui.justDone = false; setTimeout(() => $('.hero.just')?.classList.remove('just'), 1400); }
}
/* Values that change while you're looking (a sync brought new WHOOP or Health numbers) flash once, so an update is visible. */
/* WHOOP's Today scroll (read off his screen recording): the rings ride up at 62% of the page's speed while shrinking from
   88 to 24 px, their numbers fade, each label slides from under its ring to beside it, the header row fades out, and they
   pin as a bar on the logo's row with the page fading out under it. v1.85: v1.84 drew them in the header and moved them
   from scroll events, which on iOS arrive a frame or more behind the native scroll (worse in the top bounce), so they
   lagged and jumped. Now the row is in the page and sticky (pinning is native), and the motion is CSS keyframes on a
   scroll timeline (no JS per frame); where scroll timelines aren't supported the keyframes are scrubbed from scroll. */
const RFX = { k: 0.62, d1: 24, sw1: 2.5, gap: 8 }, RFX_TL = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('animation-timeline: scroll()');
const smooth = (p, a, b) => Math.max(0, Math.min(1, (p - a) / (b - a)));
const rfx = { on: false, C: 0 };
function layoutRfx() {
  const ph = ui.tab === 'today' ? $('#view .wrings') : null, css = $('#rfxcss') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'rfxcss' }));
  const off = () => { rfx.on = false; css.textContent = ''; hdrFade(0); if (ph) { ph.classList.remove('rfx'); ph.style.top = ph.style.height = ''; } };
  if (!ph || matchMedia('(min-width: 1100px)').matches) return off();
  ph.classList.remove('rfx'); ph.style.top = '';
  const top = $('.top'), pt = parseFloat(getComputedStyle(top).paddingTop) || 0, s0 = Math.max(0, scrollY0()), r = ph.getBoundingClientRect();
  const btns = [...ph.querySelectorAll(':scope > .wring')]; if (btns.length !== 3) return off();
  const lab = btns.map(b => { const l = b.querySelector('.wlab'), cv = l.querySelector('.chev6'), w = l.getBoundingClientRect().width; return { w, h: l.getBoundingClientRect().height, wF: w - (cv ? cv.getBoundingClientRect().width + 6 : 0) }; });
  const H = r.height, top0 = r.top + s0, yPin = pt + 19, trav = top0 + 6 + 44 - yPin; if (trav < 20) return off();
  const C = trav / RFX.k, rtop = top0 - C, sc = RFX.d1 / 88; rfx.on = true; rfx.C = C;
  ph.classList.add('rfx'); ph.style.height = H + 'px'; ph.style.top = rtop.toFixed(1) + 'px';
  // band: solid from above the screen to under the pinned rings, then a 52px fade (in the row's own coordinates when pinned)
  ph.style.setProperty('--bt', (-rtop - 60).toFixed(1) + 'px'); ph.style.setProperty('--bh', (60 + yPin + 12 + 10 + 52).toFixed(1) + 'px');
  btns.forEach(b => { const svg = b.querySelector('.wr svg'); if (b.querySelectorAll('.wr svg').length < 2 && svg) { // a thin-stroke copy to crossfade into, so the small ring keeps a 2.5px line
    const t = svg.cloneNode(true), sw = RFX.sw1 / sc, rr = (88 - sw) / 2, ci = t.querySelector('circle'), v = t.querySelector('.wv');
    ci.setAttribute('r', rr); ci.setAttribute('stroke-width', sw); if (v) v.setAttribute('d', wBand(44, rr, sw, +v.dataset.f, '').match(/ d="([^"]+)"/)[1]); svg.after(t); } });
  const P = [0, .25, .5, .75, 1], pct = p => (p * 100).toFixed(0) + '%', sel = i => `.wrings.rfx > .wring:nth-of-type(${i + 1})`;
  const tl = RFX_TL ? `animation-timeline: scroll(nearest block); animation-range: 0px ${C.toFixed(1)}px;` : 'animation-play-state: paused; animation-delay: calc(var(--rp, 0) * -1s);';
  const run = n => `animation: ${n} 1s linear both; ${tl}`;
  let k = `@keyframes rfxV { 0%, 35% { opacity: 1 } 75%, 100% { opacity: 0 } } @keyframes rfxA { 0%, 20% { opacity: 1 } 100% { opacity: 0 } } @keyframes rfxT { 0%, 20% { opacity: 0 } 100% { opacity: 1 } }
    @keyframes rfxC { 0%, 40% { opacity: 1 } 70%, 100% { opacity: 0 } } @keyframes rfxBand { 0%, 60% { opacity: 0 } 85%, 100% { opacity: 1 } } @keyframes rfxS { from { transform: scale(1) } to { transform: scale(${sc}) } }
    .wrings.rfx .wr { ${run('rfxS')} } .wrings.rfx .wr > svg:first-child { ${run('rfxA')} } .wrings.rfx .wr > svg + svg { ${run('rfxT')} } .wrings.rfx .wr > b { ${run('rfxV')} }
    .wrings.rfx .chev6 { ${run('rfxC')} } .wrings.rfx::before, .wrings.rfx::after { ${run('rfxBand')} }`;
  btns.forEach((b, i) => {
    const col = r.width * (i + .5) / 3, L = lab[i], cxF = col - (RFX.d1 + RFX.gap + L.wF) / 2 + RFX.d1 / 2;
    k += ` ${sel(i)} { left: ${(col - 44).toFixed(1)}px; ${run('rfxB' + i)} } @keyframes rfxB${i} { from { transform: translate(0, 0) } to { transform: translate(${(cxF - col).toFixed(1)}px, ${(C - trav).toFixed(1)}px) } }`;
    k += ` ${sel(i)} > .wlab { ${run('rfxL' + i)} } @keyframes rfxL${i} { ${P.map(p => { const size = 88 + (RFX.d1 - 88) * p, lx = 44 - L.w / 2 * (1 - p) + (size / 2 + RFX.gap) * p, ly = 44 + (size / 2 + 12 + L.h / 2) * (1 - p) - L.h / 2; return `${pct(p)} { transform: translate(${lx.toFixed(1)}px, ${ly.toFixed(1)}px) }`; }).join(' ')} }`;
  });
  if (css.textContent !== k) css.textContent = k;
  scrollRfx();
}
function hdrFade(p) { // the header row and its background fade as the rings arrive; past halfway it lets taps through to them
  const o = 1 - smooth(p, .3, .6), top = $('.top'); if (!top) return;
  ['.brand', '#daybar', '#streak', '#gear', '#reorder'].forEach(q => { const el = $(q); if (el) el.style.opacity = p ? o : ''; });
  top.style.pointerEvents = p > .5 ? 'none' : ''; top.style.setProperty('--hdo', p ? o : 1); top.style.background = p ? `color-mix(in srgb, var(--bg) ${(o * 100).toFixed(1)}%, transparent)` : '';
}
function scrollRfx() {
  if (!rfx.on) return; const p = Math.min(1, Math.max(0, scrollY0()) / rfx.C);
  if (!RFX_TL) $('#view .wrings')?.style.setProperty('--rp', Math.min(.999, p)); hdrFade(p);
}
document.addEventListener('scroll', scrollRfx, { capture: true, passive: true });
window.addEventListener('resize', () => layoutRfx());
document.fonts?.ready.then(() => { renderDaybar.w = 0; renderDaybar(); });
function renderDaybar() { // v1.82: Today's day arrows and streak sit in the header
  const b = $('#daybar'), k = $('#streak'); if (!b) return; const on = ui.tab === 'today';
  b.hidden = !on; k.hidden = true; if (!on) { b.innerHTML = ''; return; }
  const h = dayNav(ui.dayOff || 0); if (b.innerHTML !== h) b.innerHTML = h;
  if (!renderDaybar.w) { // widest label over the whole range (-365..+28 days), measured once (again when fonts arrive)
    const t = today(), labs = ['Today', 'Yesterday', 'Tomorrow']; for (let i = -365; i <= 28; i++) if (Math.abs(i) > 1) labs.push(`${fmtDow(addDays(t, i))} ${fmtDate(addDays(t, i))}`);
    const box = document.createElement('div'); box.style.cssText = 'position:absolute;visibility:hidden;left:-9999px;top:0'; box.innerHTML = labs.map(l => `<button class="dn-m">${esc(l)}</button>`).join(''); b.appendChild(box);
    renderDaybar.w = Math.ceil(Math.max(...[...box.children].map(e => e.getBoundingClientRect().width))); box.remove();
    if (renderDaybar.w) b.style.setProperty('--dnw', renderDaybar.w + 'px');
  }
  const n = streak(); k.hidden = !n; k.className = 'pill plain streak';
  k.title = `${n} day${n === 1 ? '' : 's'} in a row with a session or rest day logged`; k.setAttribute('aria-label', `Streak: ${n} day${n === 1 ? '' : 's'}`);
  const sh = `${ICON.flame}<b>${n}</b>`; if (n && k.innerHTML !== sh) k.innerHTML = sh;
}
function renderReorder() { // the reorder button sits left of the gear on Strength and Body; while reordering it reads Done
  const b = $('#reorder'); if (!b) return; const on = ui.tab === 'strength' || ui.tab === 'body';
  b.hidden = !on; if (!on) return; b.classList.toggle('txt', !!ui.reo);
  b.setAttribute('aria-label', ui.reo ? 'Done reordering' : 'Reorder cards');
  b.innerHTML = ui.reo ? 'Done' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4v16M4.5 7.5 8 4l3.5 3.5M16 20V4M12.5 16.5 16 20l3.5-3.5"/></svg>';
}
function liveSnap() { const m = {}, n = {}; document.querySelectorAll('#view [data-live]').forEach(el => { const k = el.dataset.live, i = n[k] = (n[k] || 0) + 1; m[k + '#' + i] = el.getAttribute('aria-label') || el.textContent; }); return m; }
function flashChanged(before) {
  const n = {}; document.querySelectorAll('#view [data-live]').forEach(el => { const k = el.dataset.live, i = n[k] = (n[k] || 0) + 1, was = before[k + '#' + i];
    if (was == null || was === (el.getAttribute('aria-label') || el.textContent)) return;
    const cls = /^ring-/.test(k) && /no data/.test(was) ? 'pop' : 'flash'; // a blank Today ring getting its first value pops in (v1.111)
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); setTimeout(() => el.classList.remove(cls), 1400); });
}
function pulseMark() { const m = $('#mark'); if (!m) return; m.classList.remove('pulse'); void m.offsetWidth; m.classList.add('pulse'); m.addEventListener('animationend', () => m.classList.remove('pulse'), { once: true }); } // new data arrived
/* Next empty set: a round button above the tab bar while a log is open; it scrolls to the first set without reps,
   hides once tapped, and comes back when you scroll. */
const logOpen = () => { if (ui.tab === 'log') return true; const w = ui.tab === 'today' && !ui.dayOff && STATE.w[today()]; return !!w && !w.rest && (!w.fin || !!ui.editToday); };
const firstEmptySet = () => $('#view .set:not(.hdr):not(.done)');
let fabHid = false, fabQuiet = 0;
function renderFab() {
  let b = $('#nextset'); const left = logOpen() ? document.querySelectorAll('#view .set:not(.hdr):not(.done)').length : 0;
  if (!left || fabHid) { if (b) b.classList.remove('on'); return; }
  if (!b) {
    b = document.createElement('button'); b.id = 'nextset'; b.className = 'fab'; b.dataset.act = 'nextset';
    b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg><i></i>'; // a locate mark: the next empty set can be above or below
    document.body.appendChild(b);
  }
  b.setAttribute('aria-label', `Go to the next empty set, ${left} left`);
  const n = b.querySelector('i'); if (n.textContent !== String(left)) n.textContent = left; // only the count changes: rebuilding the button mid-tap (a set saves on blur) would swallow the tap
  b.classList.add('on');
}
document.addEventListener('scroll', () => { if (!fabHid || Date.now() < fabQuiet) return; fabHid = false; renderFab(); }, true);
function renderUpdate() { // the update prompt floats above the tab bar on every screen
  let el = $('#updp'); const show = ui.update && ui.updLater !== ui.update;
  if (!show) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'updp'; el.className = 'updp'; el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-label', 'Update available'); document.body.appendChild(el); }
  el.innerHTML = `<div><b>Update available</b><span>Orbit v${esc(ui.update)} is ready. Your data stays.</span></div><button class="link dim" data-act="updlater">Later</button><button class="btn sm acc" data-act="update">Update</button>`;
}
function renderMark() { // header ring: where today sits in the rotation, one segment per slot (rest slots included)
  const el = $('#mark'); if (!el) return;
  const o = order(), n = o.length, t = today(), rec = STATE.w[t], sid = rec && sessDef(rec.s) ? rec.s : sessionFor(t), k = Math.max(0, o.indexOf(sid)) + 1;
  // explicit arcs: equal segments, gaps centred on 12 o'clock and every 360/n degrees after it
  const r = 9, gapDeg = n > 1 ? Math.min(25, 360 / n * 0.35) : 0, pt = a => [12 + r * Math.sin(a * Math.PI / 180), 12 - r * Math.cos(a * Math.PI / 180)];
  let arcs = '';
  for (let i = 0; i < n; i++) {
    const a0 = i * 360 / n + gapDeg / 2, a1 = (i + 1) * 360 / n - gapDeg / 2, [x0, y0] = pt(a0), [x1, y1] = pt(a1);
    const d = `M${x0.toFixed(3)} ${y0.toFixed(3)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(3)} ${y1.toFixed(3)}`;
    arcs += `<path d="${d}" fill="none" stroke="${i < k ? 'var(--logo)' : 'var(--line-2)'}" stroke-width="2.4" stroke-linecap="round"/>`;
  }
  if (n === 1) arcs = `<circle cx="12" cy="12" r="${r}" fill="none" stroke="var(--logo)" stroke-width="2.4"/>`;
  const wg = S().wgt; if (!wg || wg.k !== k || wg.n !== n) setTimeout(() => { S().wgt = { k, n }; changed('settings'); }, 0); // the home screen widget draws the same mark (worker /widget)
  el.innerHTML = `<svg class="mark" viewBox="0 0 24 24" fill="none" role="img" aria-label="${esc(sessDef(sid)?.name || '')}, ${k} of ${n} in the rotation"><title>${esc(sessDef(sid)?.name || '')} · ${k} of ${n}</title>${arcs}<circle cx="12" cy="12" r="2.5" fill="var(--ink)"/></svg>`;
}
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !editingInView()) render(); }, 60));
const logging = () => ui.tab === 'log' || (ui.tab === 'today' && !!STATE.w[today()]);
/* v1.60: tab changes start every screen at the top, except today's open log: leaving it keeps where you were (scroll, an
   open note, history or More, the Add exercise list), and coming back from any other screen puts you exactly there. */
function go(tab) {
  if (tab === 'trends') tab = 'body';
  flushField(); // v1.61: a field mid-typing is saved before the screen changes (iOS doesn't always fire change when it goes)
  /* v1.81: Settings returns to a ring screen (or Today off its log) exactly where you were: screen, day, back stack, scroll */
  if (tab === 'data' && ui.tab === 'data' && ui.dataBack) { const b = ui.dataBack; ui.dataBack = null;
    Object.assign(ui, { tab: b.tab, np: b.np, dayOff: b.dayOff, nav: b.nav, logDate: b.logDate }); ui.confirm = null; resetScroll(); render(true);
    scrollToY(b.y); requestAnimationFrame(() => { if (Math.abs(scrollY0() - b.y) > 1) scrollToY(b.y); }); return; }
  ui.dataBack = tab === 'data' && ui.tab !== 'data' && (NAV_SCREENS.includes(ui.tab) || ui.nav.length || (ui.tab === 'today' && !logOpen())) ? { tab: ui.tab, np: ui.np, dayOff: ui.dayOff || 0, nav: ui.nav, y: scrollY0(), logDate: ui.logDate } : null;
  if (NAV_SCREENS.includes(ui.tab)) { ui.winfo = null; ui.alcEdit = null; ui.exEnd = null; }
  ui.partOpen = false;
  ui.nav = []; ui.np = null; // any tab (or the gear) clears the back stack
  const leaving = ui.tab === 'today' && tab !== 'today' && logOpen() ? { y: scrollY0(), editToday: ui.editToday, exNote: ui.exNote, exHist: ui.exHist, exMore: ui.exMore, pick: ui.pick, date: today() } : null;
  if (leaving) ui.logPlace = leaving;
  // v1.62: the same for a past day's log being edited (from History): leave it for another tab and the History tab brings you back into it
  if (ui.tab === 'log' && tab !== 'log' && ui.logDate && ui.logEdit === ui.logDate) ui.pastPlace = tab === 'history' ? null : { y: scrollY0(), date: ui.logDate, exNote: ui.exNote, exHist: ui.exHist, exMore: ui.exMore, pick: ui.pick };
  if (tab === 'log' && (!ui.logDate || ui.logDate >= today())) { tab = 'today'; ui.editToday = true; } // today's log lives on Today
  if (ui.tab === 'today' && tab !== 'today') ui.editToday = false;
  if (ui.tab === 'strength' && tab !== 'strength') ui.lift = null; // a picked lift lasts while you stay on Strength
  if (ui.tab === 'log' && ui.logDate && tab !== 'log') dropEmpty(ui.logDate); // an empty past-day log isn't kept
  ui.exNote = null; ui.noteEdit = null; ui.exHist = null; ui.exMore = null;
  if (tab !== ui.tab) { ui.exQ = ''; ui.reo = null; }
  if (tab === 'today') ui.dayOff = 0; // the Today tab always brings you back to today
  ui.restPick = null; // a day picked in Coming up doesn't outlive the screen (this sat inside a comment until v1.145)
  // leaving a tab drops its search and an unfinished reorder; exercise search lasts while you stay on Plan
  if (tab === 'body' && ui.tab !== 'body') { ui.metric = 'rec'; ui.per = 'M'; ui.off = 0; }
  if (tab === 'data' && ui.tab === 'data') tab = ui.prevTab || 'today'; else if (tab === 'data') ui.prevTab = ui.tab;
  let backPast = null; const pp = ui.pastPlace;
  if (pp && ((tab === 'history' && ui.tab !== 'log') || (tab === 'log' && ui.tab === 'data' && ui.logDate === pp.date))) { ui.pastPlace = null; if (STATE.w[pp.date] && !emptyW(STATE.w[pp.date])) { backPast = pp; tab = 'log'; ui.logDate = pp.date; } }
  if (tab === 'today') ui.logDate = null;
  if (tab !== 'log') ui.logEdit = null; // a past log goes back to read-only once you leave it (v1.46)
  if (tab !== 'injuries') ui.injForm = null;
  const prevTab = ui.tab; ui.tab = tab; ui.confirm = null; ui.pickSess = null; ui.editEx = null; ui.volG = null;
  if (backPast) { ui.logEdit = backPast.date; ui.exNote = backPast.exNote; ui.exHist = backPast.exHist; ui.exMore = backPast.exMore; ui.pick = backPast.pick; }
  const back = tab === 'today' && ui.logPlace && !leaving && prevTab !== 'today' && ui.logPlace.date === today() && STATE.w[today()] ? ui.logPlace : null;
  if (back) { ui.editToday = back.editToday; ui.exNote = back.exNote; ui.exHist = back.exHist; ui.exMore = back.exMore; ui.pick = back.pick; }
  if (tab === 'today') ui.logPlace = null;
  resetScroll(); render(true); if (logging()) wakeLock();
  if (backPast || (back && logOpen())) { const y = (backPast || back).y; scrollToY(y); requestAnimationFrame(() => { if (Math.abs(scrollY0() - y) > 1) scrollToY(y); }); }
}
let toastT;
function toast(html, kind) { const t = $('#toast'); t.innerHTML = html; t.className = 'toast show ' + (kind || ''); clearTimeout(toastT); toastT = setTimeout(() => t.className = 'toast', kind === 'pr' ? 4000 : 2600); }
let wl = null; async function wakeLock() { try { if ('wakeLock' in navigator && !wl) { wl = await navigator.wakeLock.request('screen'); wl.addEventListener('release', () => wl = null); } } catch (e) { } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && logging()) wakeLock(); });

/* ============================================================
   ACTIONS
   ============================================================ */
const logW = () => STATE.w[ui.logDate || (ui.tab === 'today' && dayShown) || today()]; // the day on screen, so a set typed after midnight still lands in the session it belongs to (v1.145)
function blankEx(id) { // a "New exercise" made by the old + Exercise (before v1.137) and never saved; one named in the popup is kept
  const x = S().ex[id]; if (!x || !x.fresh || !/^x/.test(id) || x.name !== 'New exercise' || x.g !== 'other' || (x.base && x.base.r) || x.note) return false;
  return !Object.values(S().prog.sessions).some(sd => sd.items.some(it => it.ex === id)) && !Object.values(STATE.w).some(w => (w.ex || []).some(e => e.id === id));
}
function syncSets() { let ch = false; for (const sd of Object.values(S().prog.sessions)) for (const it of sd.items) { const n = defSets(it.ex); if (it.sets !== n) { it.sets = n; ch = true; } } return ch; } // Plan items mirror the exercise's count
function sweepSettings() { // one-off settings migrations to save, and blank exercises left behind (v1.24)
  let ch = !!ui.migSave; ui.migSave = false; if (syncSets()) ch = true;
  for (const id of Object.keys(S().ex)) if (id !== ui.editEx && blankEx(id)) { delete S().ex[id]; ch = true; }
  for (const [id, x] of Object.entries(S().ex)) if (x.base && x.base.r > 0 && !x.bctx && snapBase(id)) ch = true; // v1.44: fix each stated max to the slot it has now, once
  if (S().friends) { delete S().friends; ch = true; } try { localStorage.removeItem('orbit-friends-v1'); } catch (e) { } // v1.133: Friends removed
  if (!S().hsMiles) { S().hsMiles = { 7: { d: '2025-03-18', src: 'whoop' }, 8: { d: '2026-04-05', src: 'whoop' }, 9: { d: '2026-06-28', src: 'whoop' } }; ch = true; } // v1.72: WHOOP's Healthspan milestones so far, once; Orbit adds later ones
  if (ch) saveSettings();
}
function sweepCardio() { // WHOOP's cardio often lands after a session is done (the sync helper brings it in later), so check recent days whenever data arrives
  const from = addDays(today(), -14);
  for (const w of Object.values(STATE.w)) if (w.date >= from && STATE.d[w.date]?.acts && autoCardio(w)) saveW(w.date);
}
/* v1.124 WHOOP → Garmin: from GARMIN_M.P.from (13 Dec 2026) Orbit fills WHOOP's day fields from Garmin (`g`, written by the
   sync helper) on days WHOOP didn't score: converted HRV/RHR/resp/sleep, sleep need, consistency and performance, Recovery
   and Strain from his fitted models (src/garmin.js). Filled keys are listed in `gk` with `src: 'g'`, recomputed from scratch
   whenever data changes, and synced like any edit, so other devices and the widget see the same numbers. */
function sweepGarmin() {
  if (typeof GARMIN_M === 'undefined') return 0;
  const nw = new Date(), f = GARMIN_M.gfill(STATE.d, d => STATE.w[d]?.s || null, today(), undefined, nw.getHours() * 60 + nw.getMinutes()); let n = 0; // v1.126: today's baseline load builds from wake
  for (const d in f) { const cur = STATE.d[d] || {}, x = { ...cur }; for (const k of cur.gk || []) delete x[k]; delete x.gk; delete x.src; STATE.d[d] = f[d] ? { ...x, ...f[d] } : x; changed('dy', d); n++; }
  return n;
}
function sweepEmpty() { for (const d of Object.keys(STATE.w)) if (d < today()) dropEmpty(d); } // sessions started and never used on earlier days
function dropEmpty(date) { if (emptyW(STATE.w[date])) { delete STATE.w[date]; saveW(date); return true; } return false; }
function injReturn() { // back to where an injury was logged from (a log card mid-workout), else the Injuries list
  const b = ui.injBack; ui.injBack = null; resetScroll();
  if (b && b.tab && b.tab !== 'injuries') { const { logDate, logEdit, editToday } = b; go(b.tab); if (b.tab === 'log') { ui.logDate = logDate; ui.logEdit = logEdit; } if (b.tab === 'today') ui.editToday = editToday; render(true); return; }
  render(true);
}
const ACT = {
  go: el => go(el.dataset.tab),
  start: el => {
    const date = ui.tab === 'log' ? (ui.logDate || today()) : today(), sid = el.dataset.id;
    const open = () => { if (date === today()) { ui.editToday = true; go('today'); } else { ui.logDate = date; ui.logEdit = date; go('log'); } };
    if (STATE.w[date] && !STATE.w[date].rest) { open(); return; }
    if (!sessDef(sid) || isRestSlot(sid)) return;
    const w = newWorkoutAuto(date, sid); w.nw = 1; // marks a fresh start, so an untouched one can be dropped
    if (date < today()) w.fin = true; // logged after the fact: finished, so History shows it (v1.67)
    else w.tm = { s: 0, at: Date.now() }; // v1.131: the session timer starts with the session
    STATE.w[date] = w; const rp = (S().restPlan || []).filter(d => d !== date && d >= today());
    const sw = S().sessSwap || {}, swGone = Object.keys(sw).filter(d => d <= date || d < today());
    if (S().rotOverride || swGone.length || rp.length !== (S().restPlan || []).length) { S().rotOverride = null; S().restPlan = rp; swGone.forEach(d => delete sw[d]); saveSettings(); } // training on a planned rest day drops the plan; a swap for this day is used up
    saveW(date); open();
  },
  restday: () => { const date = ui.tab === 'log' ? (ui.logDate || today()) : today(); if (STATE.w[date]) return; STATE.w[date] = restRecord(date); if (ui.tab === 'today') STATE.w[date].fin = true; else if (date < today()) ui.logEdit = date; saveW(date); toast('Rest day logged'); render(true); },
  unrest: () => { const date = ui.tab === 'log' ? (ui.logDate || today()) : today(); if (STATE.w[date]?.rest) { delete STATE.w[date]; saveW(date); } render(true); },
  addrest: () => { const id = 'r' + Date.now().toString(36); S().prog.sessions[id] = { name: 'Rest', focus: 'Recovery', items: [], rest: true }; S().prog.order.push(id); saveSettings(); toast('Rest day added to the end of the rotation'); render(true); reveal(`.sess[data-id="${id}"]`); },
  togglesess: el => { const id = el.dataset.id; ui.openSess.has(id) ? ui.openSess.delete(id) : ui.openSess.add(id); ui.confirm = null; render(true); },
  strippick: el => { ui.restPick = ui.restPick === el.dataset.date ? null : el.dataset.date; ui.swapOpen = null; render(true); },
  swapopen: el => { ui.swapOpen = ui.swapOpen === el.dataset.date ? null : el.dataset.date; render(true); if (ui.swapOpen) reveal('.pickswap'); },
  swapsess: el => setSwap(el.dataset.date, el.dataset.id),
  swapoff: el => setSwap(el.dataset.date, null),
  reston: el => setRest(el.dataset.date, true),
  restoff: el => setRest(el.dataset.date, false),
  vo2add: () => { // this week's WHOOP VO2 estimate, dated today (one per day; a second entry the same day replaces it)
    const v = num($('#vo2in')?.value); if (v == null || v < 20 || v > 90) { toast('Enter a VO2 max between 20 and 90.', 'bad'); return; }
    S().vo2 = { ...(S().vo2 || {}), [today()]: { v: r1(v), src: 'whoop' } }; saveSettings(); toast(`VO2 ${fmt(v, 1)} saved`); render(true); },
  hsdob: () => { const v = parseDMY($('#dobin')?.value); if (!v || v > today() || v < '1900-01-01') { toast('Enter your birth date.', 'bad'); return; } S().dob = v; saveSettings(); render(true); },
  hsdobclr: () => { delete S().dob; saveSettings(); render(true); },
  hsrow: el => { const m = el.dataset.m, o = ui.hsOpen || (ui.hsOpen = new Set()); o.has(m) ? o.delete(m) : o.add(m); render(true); },
  hsnow: () => { ui.hsOff = 0; render(true); }, // tap the dates: back to this week
  hsweek: el => { ui.hsOff = Math.max(0, (ui.hsOff || 0) + +el.dataset.d); render(true); }, // 1 = a week further back
  hstrend: el => { navOpen('trend', { m: el.dataset.m, d: today() }); ui.per = '6M'; render(true); }, // WHOOP's View trend: six months
  partial: el => { setPartial(el.dataset.date, el.dataset.v === '1'); ui.partOpen = true; saveSettings(); render(true); }, // the card stays until Done, so a slip can be fixed there and then
  partedit: () => { ui.partOpen = true; render(true); reveal('.partq'); },
  partdone: () => { ui.partOpen = false; render(true); },
  restplan: () => { ui.restPlanOpen = !ui.restPlanOpen; ui.restPick = null; ui.restDraft = null; ui.restTo = null; ui.restRun = null; render(true); },
  restaddgo: () => { const v = $('#restadd')?.value || ui.restDraft, to = $('#restto')?.value || ui.restTo; ui.restDraft = null; ui.restTo = null; if (!v) return; if (to && to !== v) setRestRange(v, to, true); else setRest(v, true); },
  restrun: el => { const a = el.dataset.from, b = el.dataset.to, r = ui.restRun; ui.restRun = r && r.a <= b && r.b >= a ? null : { a, b }; render(true); }, // v1.141: open a range to take single days out of it
  restoffr: el => el.dataset.from === el.dataset.to ? setRest(el.dataset.from, false) : setRestRange(el.dataset.from, el.dataset.to, false),
  picktoday: () => { ui.pickSess = 'today'; render(true); },
  setnext: el => { S().rotOverride = { id: el.dataset.id, from: today() }; if (S().sessSwap) delete S().sessSwap[today()]; ui.pickSess = null; saveSettings(); render(true); },
  picksess: el => { ui.pickSess = el.dataset.id; render(true); },
  logday: el => { if (ui.logDate) dropEmpty(ui.logDate); const d = addDays(ui.logDate || today(), +el.dataset.n); if (d >= today()) { go('today'); return; } ui.logDate = d; ui.logEdit = null; ui.pickSess = null; ui.confirm = null; resetScroll(); render(true); },
  openlog: el => { ui.logDate = el.dataset.d; ui.logEdit = null; go('log'); },
  logedit: () => { ui.logEdit = ui.logDate; render(true); }, // v1.46: past logs open read-only; Edit unlocks, Save locks again
  logsave: () => {
    flushField(); RT.stop(); tmPause(STATE.w[ui.logDate]);
    const d = ui.logDate; if (dropEmpty(d)) { toast('Nothing logged, so the session wasn’t kept'); go('history'); return; }
    if (STATE.w[d] && !STATE.w[d].fin && d < today()) { STATE.w[d].fin = true; saveW(d); } // a past day is finished work (v1.67)
    ui.logEdit = null; ui.exNote = null; ui.exHist = null; ui.exMore = null; ui.pick = null; toast('Saved'); render(true);
  },
  logkeep: () => { flushField(); RT.stop(); const w = logW(); if (w) { tmPause(w); saveW(w.date); } ui.editToday = !!w && !w.fin; toast(w && !w.fin ? 'Saved, still in progress' : 'Saved'); render(true); }, // v1.67: not every set is filled yet
  goal: el => { if (setGoal(el.dataset.v)) saveSettings(); render(true); }, // v1.130: a same-day toggle keeps the Overload start
  goalflip: () => { setGoal(S().goal === 'grow' ? 'hold' : 'grow'); saveSettings(); toast(S().goal === 'grow' ? `Aim set to overload, +${fmt((S().progRate ?? 0.005) * 100, 2)}% a week` : 'Aim set to maintenance'); render(true); },
  prograte: el => { if (setRate(+el.dataset.v)) saveSettings(); render(true); }, // v1.130: the rate already chosen does nothing
  update: () => { location.replace(location.pathname + '?v=' + encodeURIComponent(ui.update || Date.now())); },
  restskip: () => RT.stop(),
  updlater: () => { ui.updLater = ui.update; renderUpdate(); },
  edittoday: () => { ui.editToday = true; render(true); },
  pastlog: () => { ui.logDate = addDays(today(), -1); ui.pickSess = null; go('log'); },
  todayex: () => { ui.todayEx = !ui.todayEx; render(true); },
  exnoterem: el => { const w = logW(), i = +el.dataset.e, e = w?.ex[i]; if (!e) return; delete e.note; ui.exNote = null; saveW(w.date); render(true); }, // v1.57: a note added by mistake
  painask: el => { const w = logW(), e = w?.ex[+el.dataset.e]; if (!e) return; const ip = injPlan(e.id, w.date); if (!ip) return; // v1.112: ask about pain on this lift again
    const inj = S().inj[ip.inj.id]; (inj.ask = inj.ask || {})[e.id] = w.date; if (e.pain === 0) delete e.pain; saveSettings(); saveW(w.date); render(true); },
  expain: el => { const w = logW(), e = w?.ex[+el.dataset.e], v = +el.dataset.v; if (!e) return; if (e.pain === v) delete e.pain; else e.pain = v; saveW(w.date); render(true); if (v >= 5 && e.pain === v) toast('Noted. Next time this lift is lighter.'); },
  injswap: el => { const w = logW(), i = +el.dataset.e, e = w?.ex[i], id = el.dataset.id; if (!e || !id) return; const from = exDef(e.id).name;
    w.ex[i] = { id, sets: prefill(id, e.sets.filter(s => s.t !== 'w').length || defSets(id), w.date) }; saveW(w.date); toast(`Swapped ${esc(from)} for ${esc(exDef(id).name)}`); render(true); },
  injnew: el => { // from a lift that hurts: the area it loads most is picked
    const ex = el.dataset.id; let area = null; if (ex) { let best = 0; for (const a of Object.keys(INJ_AREAS)) { const L = injLvl(ex, a); if (L > best) { best = L; area = a; } } }
    ui.injForm = { area, side: 'right', sev: null, start: today(), note: '', ex: {} }; ui.injBack = ui.tab === 'injuries' ? null : { tab: ui.tab, logDate: ui.logDate, logEdit: ui.logEdit, editToday: ui.editToday };
    if (ui.tab === 'injuries') { resetScroll(); render(true); } else go('injuries'); },
  injset: el => { const f = ui.injForm; if (!f) return; f[el.dataset.k] = el.dataset.v; render(true); },
  injedit: el => { const i = S().inj?.[el.dataset.id]; if (!i) return; ui.injForm = { ...clone(i), id: el.dataset.id, ex: clone(i.ex || {}) }; ui.injBack = null; resetScroll(); render(true); },
  injcancel: () => { ui.injForm = null; injReturn(); },
  injsave: () => {
    const f = ui.injForm; if (!f?.area || !f.sev) return; flushField();
    const id = f.id || 'i' + Date.now().toString(36), old = S().inj?.[id] || {};
    const rec = { ...old, area: f.area, sev: f.sev, start: f.start && f.start <= today() ? f.start : today(), note: (f.note || '').trim(), ex: f.ex || {} };
    if (INJ_SIDED.has(f.area)) rec.side = f.side || 'right'; else delete rec.side; if (!rec.note) delete rec.note;
    S().inj = { ...(S().inj || {}), [id]: rec }; ui.injForm = null; saveSettings();
    toast(f.id ? 'Injury updated' : `${esc(injLabel(rec))} logged. Your Aims are adjusted.`); injReturn(); },
  injday: el => { const i = S().inj?.[el.dataset.id], v = +el.dataset.v, d = today(); if (!i) return; i.log = { ...(i.log || {}) };
    if (i.log[d] === v) delete i.log[d]; else i.log[d] = v; for (const k of Object.keys(i.log)) if (k < addDays(d, -60)) delete i.log[k]; // keep two months
    saveSettings(); render(true); if (i.log[d] >= 5) toast('Noted. Its lifts are lighter today.'); },
  injstep: el => { const i = S().inj?.[el.dataset.id]; if (!i) return; i.sev = 'niggle'; saveSettings(); toast('Now a niggle: full weight, no increases until it’s pain-free twice in a row'); render(true); },
  injheal: el => { const i = S().inj?.[el.dataset.id]; if (!i) return; i.end = today(); saveSettings(); toast(`${esc(injLabel(i))} marked healed. Aims are back to normal.`); render(true); },
  injreopen: el => { const i = S().inj?.[el.dataset.id]; if (!i) return; delete i.end; saveSettings(); render(true); },
  injdel: el => { const id = el.dataset.id; if (ui.confirm !== 'injdel' + id) { ui.confirm = 'injdel' + id; render(true); return; } delete S().inj[id]; if (!Object.keys(S().inj).length) delete S().inj; ui.confirm = null; saveSettings(); render(true); },
  injex: el => { const i = S().inj?.[el.dataset.id]; if (!i) return; i.ex = { ...(i.ex || {}) }; if (el.dataset.v) i.ex[el.dataset.k] = el.dataset.v; else delete i.ex[el.dataset.k]; saveSettings(); render(true); },
  exhist: el => { const i = +el.dataset.e; ui.exHist = ui.exHist === i ? null : i; render(true); },
  exopen: el => { const w = logW(), e = w?.ex[+el.dataset.e]; if (!e) return; const k = exKey(w, e); ui.exOpen.add(k); ui.exFold.delete(k); render(true); }, // v1.76: a folded exercise opens on tap
  exfold: el => { const w = logW(), i = +el.dataset.e, e = w?.ex[i]; if (!e) return; flushField(); const k = exKey(w, e); ui.exOpen.delete(k); ui.exFold.add(k); if (ui.exHist === i) ui.exHist = null; if (ui.exMore === i) ui.exMore = null; if (ui.exNote === i && !(e.note || '').trim()) ui.exNote = null; render(true); },
  liftsel: el => { if (ui.lift === el.dataset.id) { ui.lift = null; render(true); return; } ui.lift = el.dataset.id; render(true); const c = $('#liftchart'); if (c && c.getBoundingClientRect().top < ($('.top')?.getBoundingClientRect().bottom || 0)) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  liftgo: el => { ui.lift = el.dataset.id; go('strength'); // v1.64: wherever the chart card sits in his card order, bring it into view
    const c = $('#liftchart'); if (c) { const top = ($('.top')?.getBoundingClientRect().bottom || 0) + 8; scrollToY(Math.max(0, scrollY0() + c.getBoundingClientRect().top - top)); } },
  extras: () => { ui.extrasOpen = !ui.extrasOpen; render(true); },
  delset: el => { const w = logW(), i = +el.dataset.e, j = +el.dataset.s, e = w?.ex[i]; if (!e?.sets[j]) return; if (e.sets.length > 1) e.sets.splice(j, 1); else e.sets = prefill(e.id, 1, w.date); /* the only set goes back to blank; Remove exercise takes the card */ swOpen = null; saveW(w.date); render(true); },
  addset: el => { const w = logW(), e = w.ex[+el.dataset.e]; const l = e.sets[e.sets.length - 1]; e.sets.push({ w: null, r: null, pw: l ? (l.w ?? l.pw) : null, pr: l ? (l.r ?? l.pr) : null, done: false }); saveW(w.date); render(true); setTimeout(() => $(`#r${el.dataset.e}_${e.sets.length - 1}`)?.focus(), 30); },
  settype: el => { const w = logW(), e = w?.ex[+el.dataset.e], st = e?.sets[+el.dataset.s]; if (!st) return; // Normal → Warm-up → Drop → Normal
    st.t = !st.t ? 'w' : st.t === 'w' ? 'd' : undefined; if (!st.t) delete st.t; saveW(w.date); render(true); },
  setq: el => { // v1.117: reps left on a set, F (failure), 1, 2, 3, 4 and round again; an empty set takes its Aim and counts as done
    const w = logW(), i = +el.dataset.e, j = +el.dataset.s, e = w?.ex[i], s = e?.sets[j]; if (!s) return;
    s.q = (rqVal(e, s) + 1) % 5;
    if (!s.done) { const r = $(`#r${i}_${j}`), wi = $(`#w${i}_${j}`); if (r && r.value === '' && r.placeholder && r.placeholder !== '–') { r.value = r.placeholder; if (wi && wi.value === '' && wi.placeholder !== '–') wi.value = wi.placeholder; setInput(r, true, 1500); } else saveW(w.date); }
    else { saveW(w.date); autoFold(w, e, 1500); }
    const b = $(`#row${i}_${j} .rq`); if (b) b.outerHTML = rqBtn(e, i, j, s); },
  addwarm: el => { const w = logW(), e = w.ex[+el.dataset.e]; const n = e.sets.filter(x => x.t === 'w').length; e.sets.splice(n, 0, { w: null, r: null, done: false, t: 'w' }); saveW(w.date); render(true); }, // warm-ups go before the working sets
  step: el => { // − / + beside a field: weight by the lift's step, reps by one; an empty field starts from its Aim
    const i = +el.dataset.e, j = +el.dataset.s, k = el.dataset.k, inp = $(`#${k}${i}_${j}`), w = logW(), e = w?.ex[i]; if (!inp || !e) return;
    const cur = num(inp.value) ?? num(inp.placeholder) ?? 0, d = +el.dataset.d, st = k === 'w' ? exStep(e.id) : 1;
    const v = Math.max(0, +(cur + (inp.value === '' ? 0 : d * st)).toFixed(3)); inp.value = k === 'w' ? fmt(v, 3).replace(/,/g, '') : String(Math.round(v));
    if (k === 'w' && $(`#r${i}_${j}`)?.value === '') { e.sets[j].w = v; saveW(w.date); return; } // weight alone doesn't tick the set
    setInput(inp, true, 1500); }, // a stepper tap folds the card only after a pause, so a second tap can still land
  remwarm: el => { const w = logW(), e = w?.ex[+el.dataset.e], j = +el.dataset.s; if (e?.sets[j]?.t !== 'w') return; if (e.sets.length > 1) e.sets.splice(j, 1); else e.sets = prefill(e.id, 1, w.date); saveW(w.date); render(true); }, // a warm-up added by mistake (v1.40)
  remset: el => { const w = logW(), e = w.ex[+el.dataset.e]; if (e.sets.length > 1) e.sets.pop(); ui.exMore = null; saveW(w.date); render(true); }, // More closes after it (v1.44)
  remex: el => { const w = logW(), i = +el.dataset.e, e = w.ex[i]; if (doneSets(e).length && ui.confirm !== 'remex' + i) { ui.confirm = 'remex' + i; toast('Tap Remove again to drop logged sets'); return; } w.ex.splice(i, 1); ui.confirm = null; ui.exMore = null; ui.exNote = goneIdx(ui.exNote, i); ui.exHist = goneIdx(ui.exHist, i); saveW(w.date); render(true); },
  cardiotype: el => { const w = logW(), name = el.dataset.v, wm = Math.round(sum(whoopCardio(w.date, name).map(a => a.min || 0)));
    delete w.cardioOff; w.cardio = { ...(w.cardio || { min: S().cardio.min, lvl: null, done: false }), name, manual: true }; if (wm) { w.cardio.min = wm; w.cardio.done = true; w.cardio.src = 'whoop'; }
    saveW(w.date); render(true); },
  cardiorem: () => { const w = logW(); w.cardio = null; w.cardioOff = { at: whoopCardioMin(w.date) }; saveW(w.date); render(true); },
  cardiowhoop: el => { const w = logW(); w.cardio = w.cardio || { name: S().cardio.name }; w.cardio.min = +el.dataset.v; w.cardio.done = true; w.cardio.src = 'whoop'; saveW(w.date); render(true); },
  cardio: () => { const w = logW(); w.cardio = w.cardio || { name: S().cardio.name, min: S().cardio.min }; w.cardio.min = num($('#cmin')?.value) ?? w.cardio.min; w.cardio.done = !w.cardio.done; w.cardio.manual = true; saveW(w.date); render(true); },
  confirm: el => { ui.confirm = el.dataset.v || null; render(true); },
  cancelw: () => { const d = ui.logDate || today(); if (!emptyW(STATE.w[d])) return; delete STATE.w[d]; saveW(d); ui.editToday = false; toast('Session cancelled'); if (ui.tab === 'log') go('history'); else { resetScroll(); render(true); } },
  exmore: el => { const i = +el.dataset.e; ui.exMore = ui.exMore === i ? null : i; ui.confirm = null; render(true); },
  delw: () => { const d = ui.logDate || today(); delete STATE.w[d]; ui.confirm = null; ui.delArm = 0; saveW(d); toast('Session deleted'); render(true); },
  delw1: el => { // two taps: the first arms it for 3 s (v1.36)
    if (ui.delArm && Date.now() - ui.delArm < 3000) { ACT.delw(); return; }
    ui.delArm = Date.now(); el.textContent = 'Tap again to delete'; el.classList.add('armed');
    setTimeout(() => { if (Date.now() - ui.delArm >= 2900) { ui.delArm = 0; el.textContent = 'Delete this session'; el.classList.remove('armed'); } }, 3000); },
  addexid: el => { const id = el.dataset.id, w = logW(); if (!id || !w) return; w.ex.push({ id, sets: prefill(id, defSets(id), w.date) }); ui.pick = null; saveW(w.date); render(true); reveal('#ex' + (w.ex.length - 1)); },
  pickopen: () => { ui.pick = ui.pick ? null : { q: '' }; render(true); if (ui.pick) $('#pickq')?.focus(); }, // focused inside the tap, so iOS raises the keyboard
  per: el => { ui.per = el.dataset.v; ui.off = 0; render(true); },
  poff: el => { ui.off = Math.max(ui.tab === 'trend' ? -60 : 0, (ui.off || 0) + +el.dataset.n); render(true); }, // the Trend screen can start on a past week
  reorder: () => { if (ui.reo) return ACT.reodone(); ui.reo = { tab: ui.tab, cards: cardOrder(ui.tab, CARD_KEYS[ui.tab] || []), cols: wkCols() }; resetScroll(); render(true); },
  reodone: () => { const r = ui.reo; if (!r) return; S().layout = { ...(S().layout || {}), [r.tab]: r.cards, ...(r.tab === 'body' ? { wkcols: r.cols } : {}) }; ui.reo = null; saveSettings(); resetScroll(); render(true); toast('Order saved'); },
  reoreset: () => { if (!ui.reo) return; ui.reo.cards = (CARD_KEYS[ui.reo.tab] || []).slice(); ui.reo.cols = Object.keys(WKCOLS); render(true); },
  plantab: el => { ui.planTab = el.dataset.v; resetScroll(); render(true); },
  liftm: el => { ui.liftM = el.dataset.v; render(true); },
  liftsall: () => { ui.liftsAll = !ui.liftsAll; render(true); },
  calmon: el => { ui.calOff = Math.min(calMax(), (ui.calOff || 0) + +el.dataset.n); render(true); },
  histsess: el => { ui.histS = el.dataset.v || ''; document.querySelectorAll('[data-act="histsess"]').forEach(b => b.classList.toggle('on', (b.dataset.v || '') === ui.histS)); filterHist(); },
  dayoff: el => { const n = +el.dataset.n; ui.dayOff = n === 0 ? 0 : Math.max(-365, Math.min(28, (ui.dayOff || 0) + n)); ui.restPick = null; resetScroll(); render(true); },
  nextset: () => {
    const r = firstEmptySet(); if (!r) return;
    fabHid = true; fabQuiet = Date.now() + 900; renderFab(); // our own scroll doesn't bring it back
    const box = r.getBoundingClientRect(), top = ($('.top')?.getBoundingClientRect().bottom || 0), bot = ($('.tabs')?.getBoundingClientRect().top || innerHeight);
    scrollToY(Math.max(0, scrollY0() + box.top - (top + bot) / 2 + box.height / 2), true);
    r.classList.remove('seek'); void r.offsetWidth; r.classList.add('seek'); setTimeout(() => r.classList.remove('seek'), 1600);
  },
  logdone: () => {
    const a = document.activeElement; if (a && a.blur) a.blur(); // make sure the last edit is saved
    RT.stop(); // v1.121: the session is over
    tmPause(logW()); // v1.131: the timer stops here; once Done, later edits never restart it
    if (dropEmpty(ui.logDate || today())) { toast('Nothing logged, so the session wasn’t kept'); ui.editToday = false; if (ui.tab === 'today') { resetScroll(); render(true); } else go('history'); return; }
    const w = logW(); if (w && !w.rest) { const st = wStats(w); toast(`${esc(sessName(w))} saved · ${st.sets} set${st.sets === 1 ? '' : 's'}`); }
    if (ui.tab === 'today') { if (w) { w.fin = true; saveW(w.date); } ui.editToday = false; ui.justDone = true; resetScroll(); render(true); } else go('history');
  },
  volg: el => { const g = el.dataset.g || null; ui.volG = g && ui.volG !== g ? g : null; render(true); if (ui.volG) reveal('[data-card="volsrc"]'); }, // a Volume bar opens its breakdown; tapped again, or All muscles, shows every muscle (v1.67)
  friendopen: el => { ui.frOpen = ui.frOpen === el.dataset.k ? null : el.dataset.k; render(true); },
  friendall: () => { ui.frAll = !ui.frAll; render(true); },
  histview: el => { ui.hist = el.dataset.v; ui.noteEdit = null; render(true); },
  notefilter: el => { ui.noteG = el.dataset.v; ui.noteEdit = null; render(true); },
  notenew: () => { ui.noteNew = !ui.noteNew; render(true); },
  noteadd: () => { const t = ($('#nt')?.value || '').trim(); if (!t) { toast('Write the note first', 'bad'); return; } notebook().general.push({ id: Date.now().toString(36), g: $('#ng').value, text: t, date: today() }); ui.noteNew = false; saveSettings(); toast('Note added'); render(true); },
  noteedit: el => { ui.noteEdit = el.dataset.k || null; render(true); },
  notesave: el => { const k = el.dataset.k, t = ($('#ne_' + el.dataset.id)?.value || '').trim(), nb = notebook();
    if (k.startsWith('g|')) { const n = nb.general.find(x => 'g|' + x.id === k); if (n) n.text = t || n.text; } else nb.edits[k] = t;
    ui.noteEdit = null; saveSettings(); render(true); },
  notedel: el => { const k = el.dataset.k, nb = notebook();
    if (k.startsWith('g|')) nb.general = nb.general.filter(x => 'g|' + x.id !== k); else { nb.hidden[k] = true; delete nb.edits[k]; toast('Removed from Notes. The session keeps its note.'); }
    ui.noteEdit = null; saveSettings(); render(true); },
  exnote: el => { ui.exNote = +el.dataset.e; render(true); setTimeout(() => $('#xn' + el.dataset.e)?.focus(), 30); },
  weeksall: () => { ui.weeksAll = !ui.weeksAll; render(true); },
  range: el => { ui.range = +el.dataset.v; render(true); },
  preset: el => { if (progSig(PRESETS[el.dataset.id]) === progSig(S().prog)) return; ui.confirm = 'preset:' + el.dataset.id; render(true); }, // already your split exactly: nothing to switch to
  usepreset: el => {
    const p = PRESETS[el.dataset.id]; S().preset = el.dataset.id; S().prog = { order: p.order.slice(), sessions: clone(p.sessions) };
    for (const sd of Object.values(S().prog.sessions)) for (const it of sd.items) if (!S().ex[it.ex] && EXLIB[it.ex]) S().ex[it.ex] = clone(EXLIB[it.ex]);
    S().rotOverride = null; ui.confirm = null; saveSettings(); toast(`Switched to ${esc(p.name)}`); render(true);
  },
  addsess: () => { const id = 's' + Date.now().toString(36); ui.openSess.add(id); S().prog.sessions[id] = { name: 'New session', focus: '', items: [] }; S().prog.order.push(id); saveSettings(); render(true); reveal(`.sess[data-id="${id}"]`); },
  delsess: el => { const id = el.dataset.id; S().prog.order = S().prog.order.filter(x => x !== id); delete S().prog.sessions[id]; ui.confirm = null; saveSettings(); render(true); },
  remitem: el => { sessDef(el.dataset.id).items.splice(+el.dataset.j, 1); saveSettings(); render(true); },
  newex: () => openNewEx(), // v1.137: a popup with the name selected, not a blank editor further down the list
  nxcancel: () => closeNewEx(),
  nxadd: () => addNewEx(),
  exqclear: () => { ui.exQ = ''; const i = $('#exq'); if (i) { i.value = ''; i.blur(); } filterEx(); }, // clearing never brings the keyboard up (v1.44)
  editex: el => { const prev = ui.editEx; ui.editEx = el.dataset.id || null; ui.exMoreOpen = null; if (prev && prev !== ui.editEx && (blankEx(prev) || S().ex[prev]?.fresh)) { delete S().ex[prev]; saveSettings(); } render(true); if (ui.editEx) reveal('#exlist [data-edit]', 0, true); }, // leaving a new exercise unsaved (Discard, or opening another) drops it; an opened editor scrolls fully into view, Save included
  saveex: el => { applyExForm(el.dataset.id, 'xe'); ui.editEx = null; saveSettings(); render(true); },
  delex: el => { // v1.79: never for a lift with logged sessions (they'd lose its name, unit and muscle); two taps otherwise
    const id = el.dataset.id; if (!S().ex[id] || exUses(id) || Object.values(S().prog.sessions).some(s => s.items.some(i => i.ex === id))) return;
    if (ui.confirm !== 'delex' + id) { ui.confirm = 'delex' + id; el.textContent = 'Tap again to delete'; clearTimeout(ui.delexT); ui.delexT = setTimeout(() => { if (ui.confirm === 'delex' + id) { ui.confirm = null; if (el.isConnected) el.textContent = 'Delete exercise'; } }, 3000); return; }
    delete S().ex[id]; ui.confirm = null; ui.editEx = null; saveSettings(); render(true); },
  doimport: el => { const src = el.dataset.v, p = ui.imp[src]; if (!p) return; const months = applyImport(p); saveMonths('dy', months);
    if (src === 'whoop') for (const w of Object.values(STATE.w)) if (p.days[w.date] && autoCardio(w)) saveW(w.date); saveSettings(); delete ui.imp[src]; toast(`Imported ${plur(Object.keys(p.days).length, 'day')} from ${{ whoop: 'WHOOP', mf: 'MacroFactor', ah: 'Apple Health' }[src]}`); render(true); },
  cancelimp: el => { delete ui.imp[el.dataset.v]; render(true); },
  export: el => el.dataset.v === 'csv' ? offerFile(`orbit-sets-${today()}.csv`, exportCsv()) : offerFile(`orbit-backup-${today()}.json`, exportJson()),
  copyexport: async () => { const ta = $('#exporttext'); try { await navigator.clipboard.writeText(ta.value); toast('Copied'); } catch (e) { ta.select(); toast('Selected. Copy it with your keyboard or the share menu.'); } },
  reset: async () => { await resetAll(); ui.confirm = null; toast('Everything deleted'); go('today'); },
  restoredo: () => { const r = ui.restore; if (!r) return; ui.restore = null; try { const n = restoreBackup(r.o); toast(`Restored ${plur(n, 'session')}`); go('today'); } catch (e) { toast(esc(e.message), 'bad'); render(true); } },
  restorecancel: () => { ui.restore = null; render(true); },
};
Object.assign(ACT, WACT); // v1.81: Today redesign actions (whoop.js)
let navAt = 0;
document.addEventListener('pointerdown', ev => {
  const b = ev.target.closest('.tabs [data-tab], #gear'); if (!b || ev.button > 0) return;
  ev.preventDefault(); navAt = Date.now(); go(b.dataset.tab);
}, true);
document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]'); if (!el || el.disabled) return;
  if (el.matches('.tabs [data-tab], #gear') && Date.now() - navAt < 800) { ev.preventDefault(); return; } // already handled on touch-down
  const f = ACT[el.dataset.act]; if (f) { ev.preventDefault(); f(el); }
});

function setRest(date, on) { // plan or unplan a one-off rest day; past dates drop off the list
  const t = today(); if (!date || date < t) return;
  if (on && STATE.w[date] && !emptyW(STATE.w[date])) { toast('That day is already logged'); const i = $('#restadd'); if (i) i.value = ''; return; } // v1.55: planned rest is for days ahead, not a logged day
  const a = (S().restPlan || []).filter(d => d >= t && d !== date); if (on) { a.push(date); if (S().sessSwap) delete S().sessSwap[date]; }
  S().restPlan = a.sort(); ui.restPick = null; saveSettings();
  toast(on ? `Rest planned for ${esc(fmtDow(date))} ${esc(fmtDate(date))}` : 'Planned rest removed'); render(true);
}
function setRestRange(from, to, on) { // v1.140: plan or unplan every day from..to (a trip away); logged days are left alone
  const t = today(); if (to < from) [from, to] = [to, from]; if (to < t) return; if (from < t) from = t;
  const n = daysBetween(from, to) + 1; if (on && n > 120) { toast('Pick a range of 120 days or less'); return; }
  const days = []; for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const logged = on ? days.filter(d => STATE.w[d] && !emptyW(STATE.w[d])) : [], add = days.filter(d => !logged.includes(d));
  const a = (S().restPlan || []).filter(d => d >= t && !days.includes(d)); if (on) { a.push(...add); if (S().sessSwap) add.forEach(d => delete S().sessSwap[d]); }
  S().restPlan = a.sort(); ui.restPick = null; saveSettings();
  toast(on ? `Rest planned for ${add.length} day${add.length === 1 ? '' : 's'}, ${esc(fmtDate(from))} to ${esc(fmtDate(to))}${logged.length ? ` (${logged.length} logged day${logged.length === 1 ? '' : 's'} left out)` : ''}` : 'Planned rest removed'); render(true);
}
function setSwap(date, id) { // v1.70: a different session on one day ahead (id null undoes it); the rotation carries on from it
  const t = today(); if (!date || date < t) return;
  if (id && STATE.w[date] && !emptyW(STATE.w[date])) { toast('That day is already logged'); return; }
  const m = S().sessSwap = Object.fromEntries(Object.entries(S().sessSwap || {}).filter(([d]) => d >= t && d !== date));
  if (id) { m[date] = id; S().restPlan = (S().restPlan || []).filter(d => d >= t && d !== date); }
  ui.swapOpen = null; ui.restPick = null; saveSettings();
  toast(id ? `${esc(sessDef(id).name)} on ${esc(fmtDow(date))} ${esc(fmtDate(date))}` : 'Back to your rotation'); render(true);
}
const INP = {
  restadd: el => { ui.restDraft = el.value || null; const b = $('[data-act="restaddgo"]'); if (b) b.disabled = !el.value; const to = $('#restto'); if (to) to.min = el.value || today(); }, // v1.120: iOS fills today and fires change as its picker opens, so the pick waits for Add (no re-render here, or the picker closes)
  restto: el => { ui.restTo = el.value || null; }, // v1.140: no re-render here either (iOS date picker)
  injstart: el => { if (ui.injForm) ui.injForm.start = el.value; },
  injnote: el => { if (ui.injForm) ui.injForm.note = el.value; },
  injadd: el => { const i = S().inj?.[el.dataset.id], id = el.value; if (!i || !id) return; i.ex = { ...(i.ex || {}), [id]: 'adj' }; saveSettings(); toast(`${esc(exDef(id).name)} added`); render(true); },
  w: el => setInput(el, true),
  r: el => setInput(el, true),
  swapex: el => { const id = el.value, w = logW(), e = w?.ex[+el.dataset.e]; if (!id || !e) return; const from = exDef(e.id).name;
    w.ex[+el.dataset.e] = { id, sets: prefill(id, e.sets.filter(s => s.t !== 'w').length || defSets(id), w.date) }; ui.exMore = null; ui.exHist = null; saveW(w.date); toast(`Swapped ${esc(from)} for ${esc(exDef(id).name)}`); render(true); },
  addex: el => { const id = el.value; if (!id) return; const w = logW(); w.ex.push({ id, sets: prefill(id, defSets(id), w.date) }); saveW(w.date); render(true); reveal('#ex' + (w.ex.length - 1)); },
  note: el => { const w = logW(); w.note = el.value; saveW(w.date); },
  exnote: el => { const w = logW(), e = w.ex[+el.dataset.e]; const v = el.value.trim(); if (v) e.note = el.value; else delete e.note; ui.exNote = null; saveW(w.date); },
  durmin: el => { const w = logW(), n = parseInt(el.value, 10); if (n > 0) w.durMin = n; else delete w.durMin; saveW(w.date); render(); },
  cmin: el => { const w = logW(); w.cardio = w.cardio || { name: S().cardio.name, done: false }; const mn = num(el.value); w.cardio.min = mn > 0 ? mn : null; w.cardio.manual = true; saveW(w.date); },
  clvl: el => { const w = logW(); w.cardio = w.cardio || { name: S().cardio.name, min: S().cardio.min, done: false }; w.cardio.lvl = el.value.trim() || null; saveW(w.date); },
  lift: el => { ui.lift = el.value; render(true); },
  proglift: el => { ui.progLift = el.value; render(true); },
  metric: el => { ui.metric = el.value; ui.off = 0; render(true); },
  sname: el => { const sd = sessDef(el.dataset.id); sd.name = el.value.trim() || sd.name; saveSettings(); },
  sfocus: el => { sessDef(el.dataset.id).focus = el.value.trim(); saveSettings(); },
  isets: el => { const n = parseInt(el.value, 10), it = sessDef(el.dataset.id).items[+el.dataset.j], x = S().ex[it?.ex]; if (!x || !(n >= 1 && n <= 12)) return; if (n !== 2) x.sets = n; else delete x.sets; syncSets(); saveSettings(); render(); }, // the exercise's count, in every session and the editor (v1.45)
  additem: el => { if (!el.value) return; const sid = el.dataset.id; sessDef(sid).items.push({ ex: el.value, sets: defSets(el.value) }); saveSettings(); render(true); reveal(`#sa_${sid}`, 0); },
  cname: el => { S().cardio.name = el.value; saveSettings(); },
  cmindef: el => { const n = parseInt(el.value, 10); if (n > 0) { S().cardio.min = n; saveSettings(); } },
  platekg: el => { const n = num(el.value); if (n > 0) { S().plateKg = n; saveSettings(); } },
  suggest: el => { S().suggest = el.value === '1'; saveSettings(); },
  resttimer: el => { S().restT = el.value; saveSettings(); if (el.value === 'off') RT.stop(); },
  proteint: el => { const n = num(el.value); S().proteinT = n > 0 ? n : null; saveSettings(); },
  fwhoop: el => readFiles(el, readWhoopFiles),
  fmf: el => readFiles(el, readMfFiles),
  fah: el => readFiles(el, readAhFiles),
  fbackup: async el => {
    const f = el.files?.[0]; if (!f) return;
    try { let o; try { o = JSON.parse(await f.text()); } catch (e) { throw new Error('That file couldn’t be read.'); } ui.restore = { o, ...checkBackup(o, f.name) }; render(true); reveal('#restorebox', 0, true); }
    catch (e) { toast(esc(e.message || 'That file couldn’t be read.'), 'bad'); }
    el.value = ''; // the same file can be picked again after Cancel
  },
};
async function readFiles(el, reader) {
  const files = [...(el.files || [])]; if (!files.length) return;
  toast('Reading…');
  try { const p = await reader(files); ui.imp[p.src] = p; $('#toast').className = 'toast'; render(true); setTimeout(() => $('#imp-' + p.src)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }
  catch (e) { console.warn(e); toast(esc(e.message || 'That file couldn’t be read.'), 'bad'); el.value = ''; }
}
/* ---------- drag to reorder (sessions, exercises within a session, exercises in a day's log) ----------
   Positions are worked out in content space (pointer travel plus how far the page has scrolled since the drag began),
   so the list can auto-scroll under a still finger at the header or tab bar edge and the maths stays right. */
let flushedEl = null; // a field saved by hand as a drag starts: its own change event (fired on blur) is skipped
function flushField() { // save whatever field is being typed in, against the order it was typed in, then let go of it
  const a = document.activeElement; if (!editingInView()) return;
  const f = a.matches('.set .in') ? () => setInput(a, true) : INP[a.dataset?.in];
  if (f) { f(a); flushedEl = a; }
  a.blur();
}
document.addEventListener('pointerdown', ev => {
  const g = ev.target.closest('[data-grip]'); if (!g || ev.button > 0) return;
  const el = g.closest('[data-dragitem]'), list = el?.parentElement; if (!el || !list) return;
  const sibs = [...list.children].filter(c => c.hasAttribute('data-dragitem')); if (sibs.length < 2) return;
  ev.preventDefault();
  let shut = false;
  if (g.dataset.grip === 'ex') { flushField(); // a set or note mid-typing is saved before anything moves (v1.39)
    // v1.133: every card shows only its header line while rearranging; the grabbed card stays under the finger
    const t0 = el.getBoundingClientRect().top; list.classList.add('reo-shut'); shut = true;
    const d = el.getBoundingClientRect().top - t0; if (Math.abs(d) > 1) scrollToY(scrollY0() + d); }
  const rects = sibs.map(s => s.getBoundingClientRect());
  const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 8;
  drag = { el, list, sibs, rects, gap, from: sibs.indexOf(el), to: sibs.indexOf(el), y0: ev.clientY, y: ev.clientY, sy0: scrollY0(), kind: g.dataset.grip, pid: ev.pointerId, raf: 0, shut };
  try { g.setPointerCapture(ev.pointerId); } catch (e) { }
  el.classList.add('dragging'); document.body.classList.add('is-dragging');
});
function dragLayout() {
  const { rects, from, sibs, el, gap } = drag;
  const top = rects[0].top, bot = rects[rects.length - 1].bottom;
  const dy = Math.max(top - rects[from].top, Math.min(bot - rects[from].bottom, drag.y - drag.y0 + scrollY0() - drag.sy0));
  el.style.transform = `translateY(${dy}px)`;
  const mid = i => rects[i].top + rects[i].height / 2; // the dragged edge passing a neighbour's middle swaps them, so cards of any height can reach either end
  let to = from;
  for (let i = from + 1; i < rects.length; i++) if (rects[from].bottom + dy > mid(i)) to = i;
  for (let i = from - 1; i >= 0; i--) if (rects[from].top + dy < mid(i)) to = i;
  drag.to = to;
  const shift = rects[from].height + gap;
  sibs.forEach((s, i) => { if (i === from) return; const t = from < to && i > from && i <= to ? -shift : from > to && i >= to && i < from ? shift : 0; s.style.transform = t ? `translateY(${t}px)` : ''; });
}
function dragEdge() { // auto-scroll while the finger rests at the header or the tab bar
  if (!drag) return; drag.raf = 0;
  const hb = $('.top')?.getBoundingClientRect().bottom || 60, tb = Math.min(window.innerHeight - 90, ($('.tabs')?.getBoundingClientRect().top || window.innerHeight) - 24);
  const v = drag.y < hb + 24 ? -Math.min(16, 4 + (hb + 24 - drag.y) / 3) : drag.y > tb ? Math.min(16, 4 + (drag.y - tb) / 3) : 0;
  if (!v) return;
  const y = scrollY0(); scroller().scrollBy(0, v); if (scrollY0() === y) return; // at the end already
  dragLayout(); drag.raf = requestAnimationFrame(dragEdge);
}
document.addEventListener('pointermove', ev => {
  if (!drag || ev.pointerId !== drag.pid) return;
  drag.y = ev.clientY; dragLayout();
  if (!drag.raf) drag.raf = requestAnimationFrame(dragEdge);
});
function endDrag(ev) {
  if (!drag || (ev && ev.pointerId !== drag.pid)) return;
  const { from, to, kind, list, sibs, raf, shut, el } = drag; drag = null; cancelAnimationFrame(raf); flushedEl = null;
  let y = scrollY0(), keep = () => { if (Math.abs(scrollY0() - y) > 1) scrollToY(y); };
  if (shut) { // v1.133: cards open again as they were (filled ones stay folded); the card just dropped keeps its place on screen
    const at = el.getBoundingClientRect().top, idx = ev && ev.type !== 'pointercancel' ? to : from;
    keep = () => { const c = $(`#ex${idx}`); if (!c) return; const d = c.getBoundingClientRect().top - at; if (Math.abs(d) > 1) scrollToY(scrollY0() + d); };
    list.classList.remove('reo-shut'); }
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  requestAnimationFrame(keep); setTimeout(keep, 80); setTimeout(keep, 250); // iOS can jump to the top after the dragged row is replaced
  document.body.classList.remove('is-dragging'); sibs.forEach(s => { s.style.transform = ''; s.classList.remove('dragging'); });
  if (from === to || !ev || ev.type === 'pointercancel') { render(true); return; }
  if (kind === 'card' || kind === 'col') { // reorder mode: a draft until Done
    const keys = sibs.map(s => s.dataset.k), [m] = keys.splice(from, 1); keys.splice(to, 0, m);
    if (kind === 'col') ui.reo.cols = keys; else ui.reo.cards = [...keys, ...ui.reo.cards.filter(k => !keys.includes(k))];
    render(true); return;
  }
  if (kind === 'ex') { // that day's log only; open history, More and note fields follow their exercise
    const w = logW(); if (!w || !moveEx(w, from, to)) { render(true); return; }
    ui.exHist = movedIdx(ui.exHist, from, to); ui.exMore = movedIdx(ui.exMore, from, to); ui.exNote = movedIdx(ui.exNote, from, to);
    if (/^remex\d+$/.test(ui.confirm || '')) ui.confirm = null;
    saveW(w.date); render(true); return;
  }
  if (kind === 'sess') { const ids = sibs.map(s => s.dataset.id); const [m] = ids.splice(from, 1); ids.splice(to, 0, m); S().prog.order = ids; }
  else { const items = sessDef(list.dataset.id).items; const [m] = items.splice(from, 1); items.splice(to, 0, m); }
  saveSettings(); render(true);
}
document.addEventListener('pointerup', endDrag); document.addEventListener('pointercancel', endDrag);

/* ---------- set rows: saved and counted as you type ---------- */
/* v1.76: once a set commit fills the exercise's last empty set, its card folds in place (no full render, so a field focused
   in the next card keeps the keyboard). Waits until focus has left the card; a stepper tap waits 1.5 s, reset by each tap. */
const foldT = {};
function autoFold(w, e, delay) {
  const key = exKey(w, e);
  if (!exFilled(e)) { ui.exOpen.delete(key); return; } // emptied again: it folds next time it's filled
  if (ui.exOpen.has(key)) return; // opened by hand: stays open
  clearTimeout(foldT[key]);
  foldT[key] = setTimeout(() => {
    delete foldT[key];
    if (Date.now() - rqDownAt < 700) { autoFold(w, e, 1200); return; } // v1.117: a tap on a Left button is landing: fold after it
    const lw = logW(); if (!lw || lw.date !== w.date || drag) return;
    const i = lw.ex.indexOf(e), card = $(`#ex${i}`); if (i < 0 || !card || card.classList.contains('shut')) return;
    const a = document.activeElement; if (a && card.contains(a) && a.matches('input, textarea, select')) return; // still typing in this card: the next commit tries again
    ui.exFold.add(key); if (!exShut(lw, e, i)) { ui.exFold.delete(key); return; }
    const hb = ($('.top')?.getBoundingClientRect().bottom || 0) + 8, top = card.getBoundingClientRect().top;
    const tmp = document.createElement('div'); tmp.innerHTML = exCard(lw, e, i, new Set(prsIn(lw).map(p => p.s)));
    const nc = tmp.firstElementChild; card.replaceWith(nc);
    if (top < hb) scroller().scrollBy(0, nc.getBoundingClientRect().top - hb); // its top was under the header: bring the folded line into view
    renderFab();
  }, delay || 0);
}
/* ============================================================
   REST TIMER (v1.117; counts up since v1.119)
   Starts when a set is logged on today's session and counts up from 0, so you see how long you've rested (nothing is
   recorded). The lift's rest (exercise editor, library default, else 90 s; warm-ups up to 60 s) is the target: the bar fills
   toward it, and reaching it beeps once (Plan → Settings → Rest timer: sound, silent or off) and turns green, but the count
   carries on until the next set is logged or Stop. None before a drop set. The start time is saved, so leaving the app or
   reloading keeps it; it clears itself after 30 min. iOS pauses web apps in the background, so the beep only sounds with
   Orbit open.
   ============================================================ */
let rqDownAt = 0; // a Left button's pointerdown comes before the reps field's change, so a fold can wait for its tap
document.addEventListener('pointerdown', ev => { if (ev.target.closest?.('.rq')) rqDownAt = Date.now(); }, true);
const RT = {
  K: 'orbit-rest', MAX: 30 * 60, st: null, iv: null, ac: null,
  load() { try { const v = JSON.parse(localStorage.getItem(this.K) || 'null'); if (v && v.start && (Date.now() - v.start) / 1000 < this.MAX) { this.st = v; this.tick(); } else localStorage.removeItem(this.K); } catch (e) {} },
  save() { try { this.st ? localStorage.setItem(this.K, JSON.stringify(this.st)) : localStorage.removeItem(this.K); } catch (e) {} },
  secsFor(e, j) { const s = e.sets[j], d = exDef(e.id), base = d.rest > 0 ? d.rest : 90; return s.t === 'w' ? Math.min(60, base) : base; },
  fromSet(w, e, j) {
    if ((S().restT || 'sound') === 'off' || w.date !== today()) return;
    const key = w.date + '|' + e.id + '|' + j; if (this.st && this.st.key === key) return; // the same set retyped: keep counting
    if (e.sets[j + 1]?.t === 'd') { this.stop(); return; } // a drop set follows straight on
    if (allFilled(w)) { this.stop(); return; } // v1.121: the last set of the session, nothing left to rest for
    this.start(this.secsFor(e, j), exDef(e.id).name, key);
  },
  start(secs, name, key) { this.st = { start: Date.now(), target: secs, name, key, rung: false }; this.save(); this.tick(); },
  stop() { this.st = null; this.save(); this.tick(); },
  el() { return this.st ? Math.max(0, Math.floor((Date.now() - this.st.start) / 1000)) : 0; },
  tick() {
    const st = this.st; if (!st) { clearInterval(this.iv); this.iv = null; $('#restt')?.remove(); return; }
    if (!this.iv) this.iv = setInterval(() => this.tick(), 250);
    const el = this.el();
    if (el >= this.MAX) { this.stop(); return; }
    if (el >= st.target && !st.rung) { st.rung = true; this.save(); if (el - st.target < 5) this.ring(); }
    if (kbUp()) { $('#restt')?.remove(); return; } // v1.121: no fixed bar redrawn 4x a second under the keyboard (it made typing jumpy)
    this.draw(el);
  },
  draw(secs) {
    let el = $('#restt');
    if (!el) { el = document.createElement('div'); el.id = 'restt'; el.className = 'restt'; el.setAttribute('role', 'timer');
      el.innerHTML = `<i class="rtbar"></i><div class="rtt"><span class="rtl"></span><b class="rtn"></b></div><button class="rtb skip" data-act="restskip">Stop</button>`;
      document.body.appendChild(el); }
    const st = this.st, done = secs >= st.target, txt = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    el.classList.toggle('done', done);
    const n = el.querySelector('.rtn'); if (n.textContent !== txt) n.textContent = txt;
    const t = `${Math.floor(st.target / 60)}:${String(st.target % 60).padStart(2, '0')}`;
    const l = `Rest · ${st.name} · ${t}`, ll = el.querySelector('.rtl'); if (ll.textContent !== l) ll.textContent = l;
    el.querySelector('.rtbar').style.transform = `scaleX(${Math.min(1, (Date.now() - st.start) / (st.target * 1000))})`;
  },
  unlock() { // iOS lets a page make sound only after a tap: make the audio context on the first one
    if (this.ac) { if (this.ac.state === 'suspended') this.ac.resume().catch(() => {}); return; }
    try { const C = window.AudioContext || window.webkitAudioContext; if (C) this.ac = new C(); } catch (e) {}
  },
  ring() {
    try { navigator.vibrate?.([200, 100, 200]); } catch (e) {}
    if ((S().restT || 'sound') !== 'sound' || !this.ac) return;
    try { const ac = this.ac; if (ac.state === 'suspended') ac.resume(); const t0 = ac.currentTime + 0.02;
      [0, 0.22, 0.44].forEach((dt, k) => { const o = ac.createOscillator(), g = ac.createGain(); o.type = 'sine'; o.frequency.value = k === 2 ? 1320 : 880;
        g.gain.setValueAtTime(0.0001, t0 + dt); g.gain.exponentialRampToValueAtTime(0.35, t0 + dt + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.18);
        o.connect(g).connect(ac.destination); o.start(t0 + dt); o.stop(t0 + dt + 0.2); }); } catch (e) {}
  },
};
/* v1.123: the audio is only woken by a tap on a set row's buttons (steppers, Left), never on a text field. Waking it on every
   tap started an iOS audio session as he tapped the Add exercise search (AirPods and music playing), and the keyboard dropped
   about a second later, which began with the timer (v1.117). */
document.addEventListener('pointerdown', ev => { const t = ev.target; if ((S().restT || 'sound') !== 'sound' || !t.closest?.('.set') || t.closest('input, textarea, select')) return; RT.unlock(); }, true);
function kbUp() { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|file|range|date|time)$/.test(a.type))); }
document.addEventListener('focusin', () => { if (RT.st && kbUp()) $('#restt')?.remove(); });
document.addEventListener('focusout', () => setTimeout(() => { if (RT.st && !kbUp()) RT.tick(); }, 0));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && RT.st) RT.tick(); });
function setInput(el, final, foldDelay) {
  const w = logW(); if (!w) return; const i = +el.dataset.e, j = +el.dataset.s, e = w.ex[i], s = e?.sets[j]; if (!s) return;
  const def = exDef(e.id), wasDone = s.done;
  const aim = rowAim(e, j, w.date, aimIn(w, i));
  const pos = v => v >= 0 ? v : null, wv = num($(`#w${i}_${j}`)?.value); // v1.145: a minus typed by mistake isn't a weight or a rep count
  setFromInputs(s, wv == null ? null : pos(wv), pos(parseInt($(`#r${i}_${j}`)?.value, 10)), def.u, aim?.w);
  stampAim(s, aim); autoPain({ date: w.date, ex: [e] }); // v1.112: keep the Aim shown; a pain check that's off saves 0
  if (!wasDone && s.done) RT.fromSet(w, e, j);
  const row = $(`#row${i}_${j}`); if (row) row.classList.toggle('done', s.done);
  if (final && s.done && s.w != null && $(`#w${i}_${j}`) && $(`#w${i}_${j}`).value === '') $(`#w${i}_${j}`).value = fmt(s.w, 2).replace(/,/g, '');
  const sm = $('.sess-top .t small'); if (sm) sm.textContent = sessTopTxt(w);
  saveW(w.date); renderFab(); // the count of empty sets changes as you fill them
  const end = $('#logend'); if (end) { const b = allFilled(w) ? ['logdone', 'Done'] : ['logkeep', 'Save']; if (end.dataset.act !== b[0]) { end.dataset.act = b[0]; end.textContent = b[1]; } } // Done appears once every set is filled
  if (final) { // v1.52: re-mark every set of this exercise, so a set corrected below the best loses its purple
    const now = new Set(prsIn({ date: w.date, ex: [e] }).map(p => p.s)), was = !!row?.classList.contains('pr');
    e.sets.forEach((x, k) => $(`#row${i}_${k}`)?.classList.toggle('pr', now.has(x)));
    if (now.has(s) && !was) toast(`New best · ${esc(def.name)} ${esc(fmtSet(e.id, s))}`, 'pr');
    autoFold(w, e, foldDelay);
  }
  else if (final && row && !s.done) row.classList.remove('pr');
}
document.addEventListener('input', ev => { const el = ev.target; if (el.matches && el.matches('.set .in')) setInput(el, false); });
setInterval(() => { const el = document.getElementById('sesstm'); if (el && el.dataset.run) el.textContent = fmtClock(tmSec(logW())); }, 1000); // v1.131: the running session timer
/* ---------- swipe a set row left to delete it (v1.64, touch only; iOS style) ----------
   The row slides with the finger once the move is clearly sideways; past halfway it stays open on a Delete button.
   Rows have touch-action: pan-y, so vertical moves still scroll. Any other tap closes an open row. */
let sw = null, swOpen = null, swSkip = 0;
const SW_W = 76;
function swSet(row, x, anim) { const r = row.querySelector('.set'); if (!r) return; r.style.transition = anim ? 'transform .18s ease' : 'none'; r.style.transform = x ? `translateX(${x}px)` : ''; row.classList.toggle('open', x < 0); }
function swClose(except) { if (swOpen && swOpen !== except && swOpen.isConnected) swSet(swOpen, 0, true); if (swOpen !== except) swOpen = null; }
document.addEventListener('pointerdown', ev => {
  const row = ev.target.closest('.swr');
  if (swOpen && (!row || row !== swOpen) && !ev.target.closest('.setdel')) { swClose(); swSkip = Date.now(); } // a tap elsewhere just closes the open row
  if (!row || ev.pointerType === 'mouse' || ev.target.closest('.setdel')) { sw = null; return; }
  sw = { row, x0: ev.clientX, y0: ev.clientY, base: row === swOpen ? -SW_W : 0, on: false, pid: ev.pointerId };
}, true);
document.addEventListener('pointermove', ev => {
  if (!sw || ev.pointerId !== sw.pid) return; const dx = ev.clientX - sw.x0, dy = ev.clientY - sw.y0;
  if (!sw.on) { if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { sw = null; return; } if (Math.abs(dx) < 10) return; sw.on = true; swClose(sw.row); const a = document.activeElement; if (a && sw.row.contains(a)) a.blur(); }
  swSet(sw.row, Math.max(-SW_W - 30, Math.min(0, sw.base + dx)), false);
});
function swEnd(ev) {
  if (!sw || (ev && ev.pointerId !== sw.pid)) return; const s0 = sw; sw = null; if (!s0.on) return;
  const dx = (ev?.clientX ?? s0.x0) - s0.x0, open = ev && ev.type !== 'pointercancel' ? s0.base + dx < -SW_W / 2 : s0.base < 0;
  swSet(s0.row, open ? -SW_W : 0, true); swOpen = open ? s0.row : null; swSkip = Date.now();
}
document.addEventListener('pointerup', swEnd, true); document.addEventListener('pointercancel', swEnd, true);
document.addEventListener('click', ev => { if (Date.now() - swSkip < 400 && !ev.target.closest('.setdel')) { ev.preventDefault(); ev.stopPropagation(); } }, true); // the tap that ended a swipe or closed a row does nothing else
document.addEventListener('focusin', ev => { if (Date.now() - swSkip < 400 && ev.target.closest?.('.swr')) ev.target.blur(); });
/* ---------- a picked day in Coming up: any other tap drops it and today is highlighted again ----------
   Done in place (no re-render) and only once the tap's click has landed, so whatever you tapped still works. */
let pickTap = null, pickT = null;
function unpick() {
  clearTimeout(pickT); pickT = null; if (!ui.restPick) return; ui.restPick = null;
  $('.pickrow')?.remove(); document.querySelectorAll('.strip .sd.pick').forEach(e => e.classList.remove('pick'));
  document.querySelectorAll('.strip .sd[data-now]').forEach(e => e.classList.add('now'));
}
document.addEventListener('pointerdown', ev => { pickTap = ui.restPick ? { x: ev.clientX, y: ev.clientY } : null; }, true);
document.addEventListener('pointerup', ev => {
  const p = pickTap; pickTap = null; if (!p || !ui.restPick || Math.hypot(ev.clientX - p.x, ev.clientY - p.y) > 10) return; // a scroll isn't a tap
  if (ev.target.closest('.strip button.sd, .pickrow [data-act]')) return; // other days and the row's own button handle themselves
  clearTimeout(pickT); pickT = setTimeout(unpick, 350); // fallback when the tap lands on something with no click
}, true);
document.addEventListener('click', () => { if (pickT) unpick(); }, true);
/* ---------- a picked lift on Strength: tapping it again or anywhere outside the chart card drops it; a scroll doesn't ---------- */
let liftTap = null, liftT = null;
function unpickLift() { clearTimeout(liftT); liftT = null; if (!ui.lift || ui.tab !== 'strength') return; ui.lift = null; render(true); }
document.addEventListener('pointerdown', ev => { liftTap = ui.tab === 'strength' && ui.lift ? { x: ev.clientX, y: ev.clientY } : null; }, true);
document.addEventListener('pointerup', ev => {
  const p = liftTap; liftTap = null; if (!p || !ui.lift || Math.hypot(ev.clientX - p.x, ev.clientY - p.y) > 10) return; // a scroll isn't a tap
  if (ev.target.closest('#liftchart, .tbl.lifts tr[data-act], .tabs, #gear')) return; // the chart card, rows (they toggle) and navigation handle themselves
  clearTimeout(liftT); liftT = setTimeout(unpickLift, 350); // fallback when the tap lands on something with no click
}, true);
document.addEventListener('click', () => { if (liftT) setTimeout(unpickLift, 0); }, true); // after the tap's own click has run
/* ---------- exercise search (Plan): filters rows in place so the input keeps focus ---------- */
function filterEx() {
  const list = $('#exlist'); if (!list) return; let n = 0;
  for (const li of list.children) { const on = !!li.dataset.edit || exMatch(li.dataset.q || '', ui.exQ); li.hidden = !on; if (on) n++; }
  const x = $('#exqx'); if (x) x.hidden = !ui.exQ; const none = $('#exnone'); if (none) none.hidden = n > 0;
}
document.addEventListener('input', ev => { if (ev.target.id === 'exq') { ui.exQ = ev.target.value; filterEx(); } });
/* Swipe the Today header left or right to step a day (v1.36); vertical moves are scrolls and are ignored. */
let swipe0 = null;
document.addEventListener('touchstart', ev => { const h = ev.target.closest && ev.target.closest('.top'); swipe0 = h && ev.touches.length === 1 ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY } : null; }, { passive: true });
document.addEventListener('touchend', ev => { if (!swipe0 || ui.tab !== 'today') return; const t = ev.changedTouches[0], dx = t.clientX - swipe0.x, dy = t.clientY - swipe0.y; swipe0 = null;
  if (Math.abs(dx) > 50 && Math.abs(dy) < 30) ACT.dayoff({ dataset: { n: dx < 0 ? '1' : '-1' } }); }, { passive: true });
function fadeCheck(el) { (el ? [el] : document.querySelectorAll('.tblwrap.fade')).forEach(w => w.classList.toggle('end', w.scrollLeft + w.clientWidth >= w.scrollWidth - 2)); } // the fade marks more columns to the right
document.addEventListener('scroll', ev => { const t = ev.target; if (t && t.classList && t.classList.contains('fade')) fadeCheck(t); }, true);
window.addEventListener('resize', () => fadeCheck());
function filterHist() { // History search and session filter, in place; a week heading hides with its last visible row
  const q = ui.histQ || '', sid = ui.histS || ''; let any = false;
  document.querySelectorAll('#view .hist').forEach(g => { let n = 0;
    g.querySelectorAll('.hrow').forEach(r => { const hit = (!sid || r.dataset.s === sid) && exMatch(r.dataset.q || '', q); r.hidden = !hit; if (hit) n++; });
    g.hidden = !n; const h = g.previousElementSibling; if (h && h.classList.contains('sec-h')) h.hidden = !n; if (n) any = true; });
  const e = $('.histempty'); if (e) e.hidden = any;
}
document.addEventListener('input', ev => { if (ev.target.id === 'hq') { ui.histQ = ev.target.value; filterHist(); } });
function filterPick() { // in place, so the keyboard stays up; a group label hides when none of its rows match
  const q = ui.pick?.q || ''; let any = false, lab = null, labAny = false;
  const done = () => { if (lab) lab.hidden = !labAny; };
  document.querySelectorAll('.picklist > li').forEach(li => { if (li.classList.contains('pg')) { done(); lab = li; labAny = false; return; } const hit = exMatch(li.dataset.q || '', q); li.hidden = !hit; if (hit) { any = true; labAny = true; } });
  done(); const e = $('.pickempty'); if (e) e.hidden = any;
}
document.addEventListener('input', ev => { if (ev.target.id === 'pickq' && ui.pick) { ui.pick.q = ev.target.value; filterPick(); } });
/* v1.122: Add exercise is a sheet on <body>, outside #view. In the page, the search field lost the keyboard on his iPhone
   about a second after it came up (screen recording, 10 Dec 2026; not reproducible in Chromium). Out here no render of the
   log, fold or layout change under it can touch the field: the sheet is built once when opened and only removed on close. */
let pickFor = null; // the log whose + Exercise button the last render drew (set by pickerHTML)
function renderPick() {
  const bg = $('#picksheet'), w = ui.pick && pickFor;
  if (!w) { if (bg) { bg.remove(); pickKb(false); } return; }
  if (bg && bg.dataset.d === w.date) return; // already open: left alone, so the search keeps its keyboard
  bg?.remove();
  const el = document.createElement('div'); el.id = 'picksheet'; el.className = 'psheet-bg'; el.dataset.d = w.date;
  el.innerHTML = pickSheetHTML(w); document.body.appendChild(el);
  el.addEventListener('click', ev => { if (ev.target === el) { ui.pick = null; el.remove(); pickKb(false); } }); // a tap above the sheet closes it
  pickKb(true); if (ui.pick.q) filterPick();
}
function pickKb(on) { // keep the sheet's bottom on the keyboard's top, so the whole list stays reachable
  const vv = window.visualViewport; if (!vv) return;
  const f = pickKb.f || (pickKb.f = () => { const s = $('#picksheet'); if (s) s.style.setProperty('--kb', Math.max(0, innerHeight - vv.height - vv.offsetTop) + 'px'); });
  vv.removeEventListener('resize', f); vv.removeEventListener('scroll', f); if (on) { vv.addEventListener('resize', f); vv.addEventListener('scroll', f); f(); }
}
/* v1.137: + Exercise on Plan → Exercises opens a popup on <body> (outside #view, so no render touches it): the name starts
   selected, so typing replaces it. Cancel (bottom left) or Add (bottom right); Enter adds, Escape or a tap outside cancels.
   The exercise is only made on Add, then the list scrolls to its row, which glows briefly. */
function openNewEx() {
  if ($('#nxdlg')) { $('#nx_n')?.focus(); return; }
  const bg = document.createElement('div'); bg.id = 'nxdlg'; bg.className = 'dlg-bg';
  bg.innerHTML = `<form class="dlg" role="dialog" aria-modal="true" aria-labelledby="nx_t" novalidate>
    <h3 id="nx_t">New exercise</h3>
    <div class="dlg-b">${exFields('', X('New exercise', 'other', 'kg', 90, 8, 12, null, null), 'nx', true)}</div>
    <div class="dlg-f"><button type="button" class="btn ghost" data-act="nxcancel">Cancel</button><button type="submit" class="btn" data-act="nxadd">Add</button></div>
  </form>`;
  document.body.appendChild(bg);
  bg.addEventListener('click', ev => { if (ev.target === bg) closeNewEx(); }); // a tap outside the popup cancels
  bg.addEventListener('submit', ev => { ev.preventDefault(); addNewEx(); });
  const i = $('#nx_n'), go = $('[data-act="nxadd"]', bg);
  i.setAttribute('autocomplete', 'off'); i.setAttribute('enterkeyhint', 'done'); i.maxLength = 60;
  i.addEventListener('input', () => { go.disabled = !i.value.trim(); });
  $('#nx_u').addEventListener('change', ev => { const u = ev.target.value; $('.maxlab', bg).textContent = 'Max ' + maxLab(u); $('.bwf', bg).hidden = u !== 'bw'; }); // the form follows the unit, as the editor does after a save
  i.focus(); i.select(); try { i.setSelectionRange(0, i.value.length); } catch (e) { } // inside the tap, so iOS raises the keyboard with the text selected
  dlgKb(true); requestAnimationFrame(() => bg.classList.add('on'));
}
function applyExForm(id, p) { // read the exercise form (inline editor 'xe' or the popup 'nx') into S().ex[id]
  const x = S().ex[id]; if (!x) return; const x0 = clone(x); delete x.fresh; const f = k => $(`#${p}_${k}`);
    x.name = (f('n').value || '').trim() || x.name; x.g = f('g').value; x.u = f('u').value;
    const lo = parseInt(f('lo').value, 10), hi = parseInt(f('hi').value, 10), bw = num(f('bw').value), br = parseInt(f('br').value, 10);
    if (lo > 0) x.lo = lo; if (hi >= x.lo) x.hi = hi; else x.hi = x.lo; x.note = (f('note').value || '').trim();
    x.base = br > 0 ? { w: bw ?? (x.u === 'bw' ? 0 : null), r: br } : null;
    const bpos = parseInt(f('bpos')?.value, 10), b0 = JSON.stringify([x0.base, x0.bpos]); if (x.base && bpos > 0 && bpos <= 20) x.bpos = bpos; else delete x.bpos; // where in the session the max was set (v1.43)
    if (b0 !== JSON.stringify([x.base, x.bpos]) || (x.base && !x.bctx)) snapBase(id); // its context is fixed now, so reordering the Plan later can't change it (v1.44)
    const ns = parseInt(f('sets')?.value, 10), oldN = x.sets || 2; if (ns >= 1 && ns <= 12 && ns !== 2) x.sets = ns; else delete x.sets;
    syncSets(); // every session shows the exercise's one count (v1.45)
    const inc = num(f('inc').value), rir = parseInt(f('rir').value, 10);
    if (inc > 0) x.inc = inc; else delete x.inc;
    if (rir >= 0 && rir <= 5) x.rir = rir; else delete x.rir;
    const rest = parseInt(f('rest')?.value, 10); if (rest >= 15 && rest <= 600) x.rest = rest; // blank keeps the library's rest (or 90)
    const bwf = f('bwf') ? num(f('bwf').value) : null; if (x.u === 'bw' && bwf > 0 && bwf <= 100) x.bwf = bwf / 100; else if (f('bwf') || x.u !== 'bw') delete x.bwf;
}
function closeNewEx() {
  const bg = $('#nxdlg'); if (!bg) return; bg.remove(); dlgKb(false);
  const b = $('[data-act="newex"]'); if (b) b.focus({ preventScroll: true }); // focus goes back to + Exercise
}
function addNewEx() {
  const name = ($('#nx_n')?.value || '').trim(); if (!name) return;
  const id = 'x' + Date.now().toString(36); S().ex[id] = X(name, 'other', 'kg', 90, 8, 12, null, null); applyExForm(id, 'nx');
  closeNewEx(); saveSettings();
  ui.exQ = ''; render(true); // a search that would hide the new row is cleared
  const row = $(`#exlist li.exrow[data-id="${id}"]`); if (!row) return;
  reveal(row, 0); row.classList.add('justadded'); setTimeout(() => row.classList.remove('justadded'), 1600);
}
function dlgKb(on) { // keep the popup centred in the space above the keyboard
  const vv = window.visualViewport; if (!vv) return;
  const f = dlgKb.f || (dlgKb.f = () => { const d = $('#nxdlg'); if (d) d.style.setProperty('--kb', Math.max(0, innerHeight - vv.height - vv.offsetTop) + 'px'); });
  vv.removeEventListener('resize', f); vv.removeEventListener('scroll', f); if (on) { vv.addEventListener('resize', f); vv.addEventListener('scroll', f); f(); }
}
document.addEventListener('keydown', ev => {
  const bg = $('#nxdlg'); if (!bg) return;
  if (ev.key === 'Escape') { ev.preventDefault(); closeNewEx(); return; }
  if (ev.key === 'Tab') { // focus stays inside the popup
    const f = [...bg.querySelectorAll('input, button:not([disabled])')], k = f.indexOf(document.activeElement);
    if (ev.shiftKey ? k <= 0 : k === f.length - 1) { ev.preventDefault(); f[ev.shiftKey ? f.length - 1 : 0].focus(); }
  }
});
document.addEventListener('toggle', ev => { const d = ev.target; if (d.matches?.('details[data-xmore]')) ui.exMoreOpen = d.open ? d.dataset.xmore : null; }, true); // v1.137: the editor's More options stays as left through re-renders
document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && $('#picksheet')) { ui.pick = null; $('#picksheet').remove(); pickKb(false); } });
document.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.id === 'exq') { ev.preventDefault(); ev.target.blur(); } });
document.addEventListener('input', ev => { const el = ev.target; if (el.matches?.('select[data-in="swapex"]')) INP.swapex(el); }); // iOS: act on the pick itself; the re-render detaches the select, so its later change event goes nowhere
document.addEventListener('change', ev => { const el = ev.target.closest('[data-in]'); if (!el) return; if (el === flushedEl) { flushedEl = null; return; } const f = INP[el.dataset.in]; if (f) f(el); });
document.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter' || !ev.target.matches('.set .in')) return;
  ev.preventDefault(); const all = [...document.querySelectorAll('.set .in')], k = all.indexOf(ev.target);
  if (all[k + 1]) all[k + 1].focus(); else ev.target.blur();
});

/* ============================================================
   BOOT
   ============================================================ */
(function boot() {
  try { history.scrollRestoration = 'manual'; } catch (e) { }
  const top = () => { window.scrollTo(0, 0); if (SBOX) scrollToY(0); }; // opening the app always starts at the top
  // iOS home-screen launches can sit at an offset that a plain scrollTo(0, 0) treats as already done; a 1px nudge forces a real scroll
  window.addEventListener('load', () => setTimeout(() => { window.scrollTo(0, 1); window.scrollTo(0, 0); }, 60));
  window.addEventListener('pageshow', top); window.addEventListener('load', top);
  const loc = loadLocal();
  if (loc) { STATE.settings = migrateSettings(loc.settings); STATE.w = loc.w || {}; STATE.d = loc.d || {}; }
  const h = (location.hash || '').slice(1), hh = h === 'trends' ? 'body' : h; if (VIEWS[hh] && hh !== 'log') ui.tab = hh;
  render(true); top(); requestAnimationFrame(top); RT.load(); // a rest timer running before a reload carries on (v1.117)
  connectCloud();
  setTimeout(() => { sweepEmpty(); sweepGarmin(); sweepCardio(); sweepSettings(); render(); }, 0); // after sync code has loaded, so the deletes sync too
})();
