// Kadans training planner: views and state.
import * as M from './model.js';
import { profileSvg, powerSvg, stripSvg } from './graph.js';
import { kvGet, kvSet, rideAll, ridePut, rideDel, rideGet } from './store.js';
import { readFit, workoutToFit, workoutToZwo, workoutToMrc, workoutToErg, parseZwo } from './fit.js';
import { makeZip } from './zip.js';
import { startRide, resumeSaved } from './ride.js';
import { rideToFit } from './fit.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DAYN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------- dates (local) ----------
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const monday = (s) => { const d = parse(s); const k = (d.getDay() + 6) % 7; d.setDate(d.getDate() - k); return iso(d); };
const todayIso = () => iso(new Date());
const nice = (s) => { const d = parse(s); return `${DAYN[(d.getDay() + 6) % 7]} ${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`; };

// ---------- state ----------
let LIB = null; // {workouts, plans, history}
let W = new Map(); // id -> workout
let S = null; // app state
let RIDES = []; // rides (with 1 s data)
let FIT = null; // computed fitness {fs, sig, perRide, proposals}

function defaultState() {
  return {
    v: 1, ftp: 228, weight: 73,
    levels: { end: 2.75, tem: 1.75, ss: 3.0, thr: 3.25, vo2: 4.25, ana: 4.0 },
    levelLog: [], ftpLog: [{ date: todayIso(), ftp: 228, why: 'Start value' }],
    fitness0: M.initialFitness(), bt: {}, ftpDismiss: null,
    calendar: [], custom: [], nextId: 1, aiMode: true,
  };
}
async function save() { await kvSet('state', S); }
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}
function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const fileBase = (w) => String(w.n || w.name).replace(/[^\w+-]+/g, '_');

// ---------- library ----------
async function loadLibrary() {
  LIB = await kvGet('library');
  try {
    const r = await fetch('data/library.json', { cache: 'no-cache' });
    if (r.ok) {
      const fresh = await r.json();
      if (!LIB || LIB.made !== fresh.made || LIB.workouts.length !== fresh.workouts.length) {
        LIB = fresh;
        await kvSet('library', LIB);
      }
    }
  } catch (e) { /* offline: use stored copy */ }
  indexLibrary();
}
function indexLibrary() {
  W = new Map();
  for (const w of LIB?.workouts || []) W.set(w.id, w);
  for (const w of S.custom) W.set(w.id, w);
  for (const w of W.values()) if (!w.z && w.s?.length) w.zGuess = M.guessZone(w.s);
}
const zoneOf = (w) => w.z || w.zGuess;
function stats(w) {
  if (!w._st || w._ftp !== S.ftp) { w._st = M.workoutStats(w, S.ftp); w._ftp = S.ftp; }
  return w._st;
}

// ---------- fitness replay ----------
function computeFitness() {
  const fs = structuredClone(S.fitness0);
  const perRide = {}, proposals = [];
  const rides = RIDES.filter((r) => r.power && r.date.slice(0, 10) >= fs.date).sort((a, b) => a.date.localeCompare(b.date));
  for (const r of rides) {
    M.advance(fs, r.date.slice(0, 10));
    const sig = M.signature(fs);
    const st = M.rideStrain(r.power, sig);
    perRide[r.id] = { ...st, sigBefore: sig };
    M.addRide(fs, st);
    const ev = S.bt[r.id];
    if (ev?.status === 'accepted') M.acceptBreakthrough(fs, ev, r.date.slice(0, 10));
    else if (st.breakthrough && !ev) {
      const p = M.breakthroughProposal(r.power, sig);
      if (p) proposals.push({ ride: r, ...p });
    }
  }
  const t = todayIso();
  if (t > fs.date) M.advance(fs, t);
  const sig = M.signature(fs);
  FIT = { fs, sig, perRide, proposals, predFtp: Math.round(sig.tp * fs.ftpPerTp) };
}

// ---------- calendar helpers ----------
const calOn = (d) => S.calendar.filter((c) => c.date === d);
const ridesOn = (d) => RIDES.filter((r) => r.date.slice(0, 10) === d);
let HISTBY = null;
function histOn(d) {
  if (!HISTBY) {
    HISTBY = new Map();
    for (const h of LIB?.history || []) {
      const k = h.t.slice(0, 10);
      if (!HISTBY.has(k)) HISTBY.set(k, []);
      HISTBY.get(k).push(h);
    }
  }
  const own = ridesOn(d);
  return (HISTBY.get(d) || []).filter((h) => !own.some((r) => Math.abs(Date.parse(r.date) - Date.parse(h.t)) < 20 * 60000));
}
function weekLoad(mon) {
  let doneT = 0, doneS = 0, planT = 0, planS = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    for (const r of ridesOn(d)) { doneT += r.dur; doneS += r.stats?.tss || 0; }
    for (const h of histOn(d)) { doneT += h.dur; doneS += h.tss; }
    for (const c of calOn(d)) {
      if (c.done) continue;
      const w = W.get(c.wid);
      if (w) { const st = stats(w); planT += st.dur; planS += st.tss; }
    }
  }
  return { doneT, doneS, planT, planS };
}
function addToCalendar(date, wid, extra = {}) {
  const e = { id: S.nextId++, date, wid, ...extra };
  S.calendar.push(e);
  return e;
}

// ---------- shared bits ----------
let AIC = { key: '', map: new Map() };
function aiScore(w) {
  if (!FIT) computeFitness();
  const key = `${S.ftp}|${FIT.sig.tp.toFixed(1)}|${FIT.sig.hie.toFixed(0)}|${FIT.sig.pp.toFixed(0)}`;
  if (AIC.key !== key) AIC = { key, map: new Map() };
  if (!AIC.map.has(w.id)) AIC.map.set(w.id, M.aiScore(M.aiFeatures(w.s, S.ftp, FIT.sig)));
  return AIC.map.get(w.id);
}
function diffOf(w) {
  if (S.aiMode !== false) { const sc = aiScore(w); return { ...M.aiCategory(sc), d: sc, ai: true }; }
  return M.difficulty({ ...w, z: zoneOf(w) }, S.levels, S.ftp);
}
function diffChip(w) {
  const d = diffOf(w);
  if (!d) return '';
  return `<span class="chip" style="background:${d.color}" title="${d.ai ? `AI-like score ${d.d.toFixed(2)}` : `level ${w.l} vs your ${M.zoneName(zoneOf(w))} level ${S.levels[zoneOf(w)]}`}">${d.name}</span>`;
}
function zoneLabel(w) {
  const z = zoneOf(w);
  return `<span class="zbar" style="background:${M.zoneColor(z)}"></span>${M.zoneName(z)} ${w.l != null ? w.l.toFixed(1) : ''}`;
}
const hm = (s) => { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}:${String(m).padStart(2, '0')}` : `${m} min`; };

// AI-like plan: keep each day's zone and duration, pick the workout whose AI-like score is nearest
// to a target that rises over the build weeks. Recovery weeks and endurance days aim lower.
function adaptPlan(p) {
  const nonRec = p.weeks.map((w, i) => (w.r ? -1 : i)).filter((i) => i >= 0);
  const used = new Set();
  const byZone = new Map();
  for (const w of W.values()) {
    if (!w.s?.length || w.o || w.custom || w.l == null) continue;
    const z = zoneOf(w);
    if (!byZone.has(z)) byZone.set(z, []);
    byZone.get(z).push(w);
  }
  return p.weeks.map((wk, i) => wk.days.map((d) => {
    const o = d[1] ? W.get(d[1]) : null;
    if (!o) return d[1];
    const z = zoneOf(o), dur = stats(o).dur;
    const k = nonRec.indexOf(i);
    const prog = nonRec.length > 1 && k >= 0 ? k / (nonRec.length - 1) : 0;
    let target = z === 'end' ? 0.3 : M.AI_TARGET.min + (M.AI_TARGET.max - M.AI_TARGET.min) * prog;
    if (wk.r) target = z === 'end' ? 0.15 : M.AI_TARGET.min - 0.3;
    let best = o, bv = Infinity;
    for (const w of byZone.get(z) || []) {
      const dd = Math.abs(stats(w).dur - dur);
      if (dd > 900) continue;
      const v = Math.abs(aiScore(w) - target) + dd / 1800 + (used.has(w.id) ? 0.6 : 0) - (w.id === o.id ? 0.2 : 0);
      if (v < bv) { bv = v; best = w; }
    }
    used.add(best.id);
    return best.id;
  }));
}

// ---------- views ----------
const views = {};

views.calendar = (q) => {
  const t = todayIso();
  const start = q.from || addDays(monday(t), -7);
  // Fitness strip: 52 weeks back, 16 forward
  const weeks = [];
  const m0 = monday(t);
  for (let k = -52; k <= 16; k++) {
    const mon = addDays(m0, k * 7);
    const L = weekLoad(mon);
    const d = parse(mon);
    weeks.push({ done: L.doneS, planned: L.planS, isNow: k === 0, month: d.getDate() <= 7 ? MON[d.getMonth()] : '', title: `Week of ${nice(mon)}: done ${Math.round(L.doneS)} TSS, planned ${Math.round(L.planS)} TSS` });
  }
  const tw = calOn(t).map((c) => ({ c, w: W.get(c.wid) })).filter((x) => x.w && !x.c.done);
  const todayCard = tw.length
    ? tw.map(({ c, w }) => `<div class="card today"><div><div class="muted small">Workout of the day</div><h2 style="margin:4px 0"><a href="#/w/${w.id}?c=${c.id}">${esc(w.n)}</a></h2><div class="row small">${zoneLabel(w)} · ${hm(stats(w).dur)} · ${Math.round(stats(w).tss)} TSS ${diffChip(w)}</div></div><div class="row"><button class="btn" data-act="exp" data-fmt="fit" data-w="${w.id}">.FIT</button><button class="btn" data-act="exp" data-fmt="zwo" data-w="${w.id}">.zwo</button><button class="btn pri" data-act="ride" data-w="${w.id}" data-c="${c.id}">▶ Ride</button></div></div>`).join('')
    : `<div class="card today"><div><div class="muted small">Today, ${nice(t)}</div><h2 style="margin:4px 0">No workout planned</h2></div><div class="row"><a class="btn" href="#/browse?date=${t}">Add workout</a><a class="btn pri" href="#/plans">Choose a plan</a></div></div>`;
  let cells = DAYN.map((d) => `<div class="hd">${d}</div>`).join('') + '<div class="hd wkh">Week</div>';
  for (let k = 0; k < 6; k++) {
    const mon = addDays(start, k * 7);
    for (let i = 0; i < 7; i++) {
      const d = addDays(mon, i);
      const dd = parse(d);
      let items = '';
      for (const h of histOn(d)) items += `<div class="ev hist" title="${esc(h.n)}"><div class="nm">${esc(h.n)}</div><div class="meta muted">${hm(h.dur)} · ${h.tss} TSS</div></div>`;
      for (const r of ridesOn(d)) items += `<a class="ev done" href="#/ride/${r.id}" style="border-left-color:#3fb27f"><div class="nm">✓ ${esc(r.name)}</div><div class="meta muted">${hm(r.dur)} · ${Math.round(r.stats?.tss || 0)} TSS</div></a>`;
      for (const c of calOn(d)) {
        if (c.done) continue;
        const w = W.get(c.wid);
        if (!w) { items += `<div class="ev other"><div class="nm">${esc(c.title || 'Activity')}</div><div class="meta muted">${esc(c.kind || '')}</div></div>`; continue; }
        const dif = diffOf(w);
        items += `<a class="ev" href="#/w/${w.id}?c=${c.id}" style="border-left-color:${M.zoneColor(zoneOf(w))}"><div class="nm">${esc(w.n)}</div><div class="meta muted">${hm(stats(w).dur)} · ${Math.round(stats(w).tss)} TSS${dif ? ` · <b style="color:${dif.color}">${dif.name}</b>` : ''}</div>${profileSvg(w.s, { mini: true, w: 200, h: 22 })}</a>`;
      }
      cells += `<div class="day ${d < t ? 'past' : ''} ${d === t ? 'now' : ''}"><div class="dn"><span>${dd.getDate() === 1 || (k === 0 && i === 0) ? MON[dd.getMonth()] + ' ' : ''}${dd.getDate()}</span><a class="add" href="#/browse?date=${d}" title="Add workout">+</a></div>${items}</div>`;
    }
    const L = weekLoad(mon);
    cells += `<div class="wk"><b>Week ${isoWeek(mon)}</b>Done ${hm(L.doneT)} · ${Math.round(L.doneS)} TSS<br>Planned ${hm(L.planT)} · ${Math.round(L.planS)} TSS<div style="margin-top:6px"><button class="btn sm" data-act="expweek" data-mon="${mon}">Export week</button></div></div>`;
  }
  return `<div class="wrap">
    <div class="row" style="justify-content:space-between"><h1>Calendar</h1><div class="muted">${S.ftp} W FTP · ${S.weight} kg · ${(S.ftp / S.weight).toFixed(2)} W/kg</div></div>
    <div class="strip">${stripSvg(weeks)}</div>
    ${todayCard}
    <div class="row" style="margin-bottom:10px"><a class="btn" href="#/calendar?from=${addDays(monday(t), -7)}">Today</a><a class="btn" href="#/calendar?from=${addDays(start, -28)}">↑ Earlier</a><a class="btn" href="#/calendar?from=${addDays(start, 28)}">↓ Later</a><span class="grow"></span><span class="muted small">Grey: rides from Xert history. Green: imported rides.</span></div>
    <div class="cal">${cells}</div></div>`;
};
function isoWeek(s) {
  const d = parse(s); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
}

views.w = (q, id) => {
  const w = W.get(Number(id));
  if (!w) return `<div class="wrap"><h1>Workout not found</h1></div>`;
  const st = stats(w);
  const c = q.c ? S.calendar.find((x) => x.id === Number(q.c)) : null;
  const z = zoneOf(w);
  const dif = diffOf(w);
  const difL = M.difficulty({ ...w, z }, S.levels, S.ftp);
  // Alternates: same zone, duration within 15 min, sorted by distance to your level
  const alts = [...W.values()].filter((x) => x.id !== w.id && zoneOf(x) === z && x.l != null && Math.abs(stats(x).dur - st.dur) <= 900)
    .sort((a, b) => S.aiMode !== false ? Math.abs(aiScore(a) - aiScore(w)) - Math.abs(aiScore(b) - aiScore(w)) : Math.abs(a.l - (w.l ?? 0)) - Math.abs(b.l - (w.l ?? 0))).slice(0, 8);
  return `<div class="whead"><div class="top"><h1>${esc(w.n)}</h1><div class="small" style="color:#9aa3b2">${M.zoneName(z)} ${w.l != null ? w.l.toFixed(1) : '(no level)'} · ${esc(w.pr || '')}${w.z ? '' : ' · zone estimated'}</div></div>
    <div class="body"><div style="padding:14px 14px 6px">${profileSvg(w.s, { dark: true, ftp: S.ftp, h: 210, w: 900 })}</div>
    <div class="stats"><div><span>Duration</span><span class="num">${M.fmtTime(st.dur, true)}</span></div><div><span>NP</span><span class="num">${Math.round(st.np)} W</span></div><div><span>TSS</span><span class="num">${Math.round(st.tss)}</span></div><div><span>IF</span><span class="num">${st.if.toFixed(2)}</span></div><div><span>kJ</span><span class="num">${Math.round(st.kj)}</span></div></div></div></div>
    <div class="wrap"><div class="grid2" style="grid-template-columns:2fr 1fr">
      <div>
        <div class="card" style="margin-bottom:16px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Predicted difficulty</h2><label class="row small"><input type="checkbox" data-act="aimode" ${S.aiMode !== false ? 'checked' : ''}> AI-like model</label></div>
        <div class="row" style="margin-top:10px"><span class="chip" style="background:${dif?.color || '#999'};font-size:14px;padding:4px 12px">${dif?.name || 'Unknown'}</span>
        <span class="muted">${dif?.ai ? `Score ${dif.d.toFixed(2)} (0 easy … 5 fail), from your fitness signature and FTP.` : difL ? `Workout level ${w.l.toFixed(1)} − your ${M.zoneName(z)} level ${S.levels[z].toFixed(1)} = ${difL.d >= 0 ? '+' : ''}${difL.d.toFixed(1)}` : 'No level for this workout.'}</span></div>
        ${dif?.ai && difL ? `<p class="small muted" style="margin-bottom:0">Level rule: ${difL.name} (workout ${w.l.toFixed(1)} vs your level ${S.levels[z].toFixed(1)}).</p>` : ''}</div>
        <div class="card" style="margin-bottom:16px"><h2>Description</h2><p style="margin:0;line-height:1.5">${esc(w.d) || '<span class="muted">No description.</span>'}</p></div>
        <div class="card"><h2>Alternates</h2><table class="t">${alts.map((a) => `<tr class="click" data-go="#/w/${a.id}${c ? `?c=${c.id}&swap=1` : ''}"><td style="width:120px">${profileSvg(a.s, { mini: true, w: 120, h: 24 })}</td><td><b>${esc(a.n)}</b><br><span class="small muted">${zoneLabel(a)} · ${hm(stats(a).dur)}</span></td><td>${diffChip(a)}</td>${c ? `<td><button class="btn sm" data-act="swap" data-c="${c.id}" data-w="${a.id}">Use</button></td>` : ''}</tr>`).join('') || '<tr><td class="muted">None</td></tr>'}</table></div>
      </div>
      <div>
        <div class="card" style="margin-bottom:16px">
          ${c ? `<div class="muted small">Planned on</div><div class="row" style="margin:4px 0 10px"><input type="date" value="${c.date}" data-act="move" data-c="${c.id}"><button class="btn sm danger" data-act="rmcal" data-c="${c.id}">Remove</button></div>${c.plan ? `<div class="small muted" style="margin-bottom:10px">From plan: ${esc(c.plan)}${c.orig && c.orig !== c.wid && W.get(c.orig) ? ` · original workout: <a href="#/w/${c.orig}?c=${c.id}">${esc(W.get(c.orig).n)}</a> <button class="btn sm" data-act="swap" data-c="${c.id}" data-w="${c.orig}">Use original</button>` : ''}</div>` : ''}`
            : `<div class="muted small">Add to calendar</div><div class="row" style="margin:4px 0 10px"><input type="date" id="adddate" value="${q.date || todayIso()}"><button class="btn pri" data-act="addcal" data-w="${w.id}">Add</button></div>`}
          <button class="btn pri" style="width:100%;padding:11px;margin-bottom:14px;font-size:16px" data-act="ride" data-w="${w.id}" ${c ? `data-c="${c.id}"` : ''}>▶ Ride this workout</button>
          <div class="muted small" style="margin-bottom:6px">Download for other apps or devices</div>
          <div class="row"><button class="btn" data-act="exp" data-fmt="fit" data-w="${w.id}">Garmin .FIT</button><button class="btn" data-act="exp" data-fmt="zwo" data-w="${w.id}">.zwo</button><button class="btn" data-act="exp" data-fmt="mrc" data-w="${w.id}">.mrc</button><button class="btn" data-act="exp" data-fmt="erg" data-w="${w.id}">.erg</button></div>
          <p class="small muted" style="margin-bottom:0">.FIT, .zwo and .mrc use % FTP. .erg uses watts at ${S.ftp} W.</p>
        </div>
        <div class="card"><h2>Your levels</h2>${M.ZONES.map((zz) => `<div class="row" style="justify-content:space-between;padding:3px 0;${zz.id === z ? 'font-weight:700' : ''}"><span><span class="zbar" style="background:${zz.color}"></span>${zz.name}</span><span class="num">${S.levels[zz.id].toFixed(1)}</span></div>`).join('')}</div>
      </div></div></div>`;
};

let BROWSE = { q: '', zones: [], dmin: 0, dmax: 600, diff: '' };
views.browse = (q) => {
  const f = BROWSE;
  let list = [...W.values()].filter((w) => w.s?.length && !w.o);
  if (f.q) { const s = f.q.toLowerCase(); list = list.filter((w) => w.n.toLowerCase().includes(s)); }
  if (f.zones.length) list = list.filter((w) => f.zones.includes(zoneOf(w)));
  list = list.filter((w) => { const m = stats(w).dur / 60; return m >= f.dmin && m <= f.dmax; });
  if (f.diff) list = list.filter((w) => diffOf(w)?.id === f.diff);
  list.sort((a, b) => (zoneOf(a) || '').localeCompare(zoneOf(b) || '') || (a.l ?? 0) - (b.l ?? 0));
  const shown = list.slice(0, 250);
  return `<div class="wrap"><h1>Browse workouts</h1>
    ${q.date ? `<div class="prop">Pick a workout for <b>${nice(q.date)}</b>.</div>` : ''}
    <div class="card" style="margin-bottom:12px"><div class="row"><input type="search" placeholder="Search name" value="${esc(f.q)}" data-act="bq" style="min-width:200px">
      ${M.ZONES.map((z) => `<button class="pill ${f.zones.includes(z.id) ? 'on' : ''}" data-act="bz" data-z="${z.id}"><span class="zbar" style="background:${z.color}"></span>${z.name}</button>`).join('')}</div>
      <div class="row" style="margin-top:10px">Duration <input type="number" value="${f.dmin}" data-act="bdmin"> – <input type="number" value="${f.dmax}" data-act="bdmax"> min
      <select data-act="bdiff"><option value="">Any difficulty</option>${(S.aiMode !== false ? M.AI_CATS : M.DIFF).map((d) => `<option value="${d.id}" ${f.diff === d.id ? 'selected' : ''}>${d.name}</option>`).join('')}</select>
      <span class="muted small">${list.length} workouts${list.length > shown.length ? `, first ${shown.length} shown` : ''}</span></div></div>
    <div class="card"><table class="t"><tr><th></th><th>Workout</th><th>Duration</th><th>TSS</th><th>Difficulty</th>${q.date ? '<th></th>' : ''}</tr>
    ${shown.map((w) => `<tr class="click" data-go="#/w/${w.id}${q.date ? `?date=${q.date}` : ''}"><td style="width:140px">${profileSvg(w.s, { mini: true, w: 140, h: 28 })}</td><td><b>${esc(w.n)}</b><br><span class="small muted">${zoneLabel(w)}</span></td><td class="num">${hm(stats(w).dur)}</td><td class="num">${Math.round(stats(w).tss)}</td><td>${diffChip(w)}</td>${q.date ? `<td><button class="btn sm pri" data-act="pick" data-w="${w.id}" data-date="${q.date}">Add</button></td>` : ''}</tr>`).join('')}</table></div></div>`;
};

let PLANF = { vol: '', masters: false, tri: false };
views.plans = () => {
  const f = PLANF;
  const list = (LIB?.plans || []).filter((p) => (f.tri || !p.tri) && (f.masters === p.m) && (!f.vol || p.n.includes(f.vol)));
  const groups = { base: 'Base', build: 'Build', specialty: 'Specialty' };
  const mine = (LIB?.plans || []).filter((p) => p.ai);
  return `<div class="wrap"><h1>Training plans</h1>
    <div class="card" style="margin-bottom:12px"><label class="row"><input type="checkbox" data-act="aimode" ${S.aiMode !== false ? 'checked' : ''}> <b>AI-like plans</b> <span class="muted small">On: each plan day keeps its zone and duration, but Kadans picks the workout that fits your fitness (week by week a bit harder, recovery weeks easy). Off: the original fixed plan workouts.</span></label></div>
    <div class="card" style="margin-bottom:12px"><div class="row">${['', 'Low Volume', 'Mid Volume', 'High Volume'].map((v) => `<button class="pill ${f.vol === v ? 'on' : ''}" data-act="pv" data-v="${v}">${v || 'All volumes'}</button>`).join('')}
    <label class="row small"><input type="checkbox" ${f.masters ? 'checked' : ''} data-act="pm"> Masters</label><label class="row small"><input type="checkbox" ${f.tri ? 'checked' : ''} data-act="pt"> Show triathlon</label></div></div>
    ${mine.length ? `<h2 style="margin-top:20px">Copied from your TrainerRoad calendar</h2><div class="card"><table class="t"><tr><th>Plan</th><th>Weeks</th><th>Hours / week</th><th>TSS / week</th></tr>${mine.map((p) => `<tr class="click" data-go="#/plan/${p.id}"><td><b>${esc(p.n)}</b></td><td>${p.weeks.length}</td><td class="num">${p.h.toFixed(1)}</td><td class="num">${p.tss}</td></tr>`).join('')}</table></div>` : ''}
    ${Object.entries(groups).map(([k, name]) => {
      const ps = list.filter((p) => p.ph === k && !p.ai);
      if (!ps.length) return '';
      return `<h2 style="margin-top:20px">${name}</h2><div class="card"><table class="t"><tr><th>Plan</th><th>Weeks</th><th>Hours / week</th><th>TSS / week</th></tr>${ps.map((p) => `<tr class="click" data-go="#/plan/${p.id}"><td><b>${esc(p.n)}</b>${p.pol ? ' <span class="chip ghost">Polarized</span>' : ''}</td><td>${p.weeks.length}</td><td class="num">${p.h.toFixed(1)}</td><td class="num">${p.tss}</td></tr>`).join('')}</table></div>`;
    }).join('')}</div>`;
};

views.plan = (q, id) => {
  const p = (LIB?.plans || []).find((x) => x.id === Number(id));
  if (!p) return `<div class="wrap"><h1>Plan not found</h1></div>`;
  const nextMon = addDays(monday(todayIso()), 7);
  const picks = S.aiMode !== false && !p.ai ? adaptPlan(p) : null;
  return `<div class="wrap"><div class="muted small"><a href="#/plans">Training plans</a> / ${esc(p.c)}</div><h1>${esc(p.n)}</h1>
    <div class="grid2" style="grid-template-columns:2fr 1fr"><div class="card"><p style="margin-top:0;line-height:1.5">${esc(p.d)}</p><div class="row small muted">${p.weeks.length} weeks · ${p.h.toFixed(1)} h/week · ${p.tss} TSS/week</div></div>
    <div class="card"><h2>Add plan to calendar</h2><div class="row"><label>Start Monday <input type="date" id="pstart" value="${p.start || nextMon}"></label></div>
    <label class="row small" style="margin-top:8px"><input type="checkbox" id="preplace" checked> Remove other planned workouts in these weeks</label>
    <div class="row" style="margin-top:10px"><button class="btn pri" data-act="addplan" data-p="${p.id}">Add ${p.weeks.length} weeks</button></div>
    <p class="small muted">Swim and run days are added as notes.</p></div></div>
    ${p.weeks.map((wk, i) => `<div class="card" style="margin-top:14px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(wk.n)}${wk.r ? ' <span class="chip ghost">Recovery</span>' : ''}</h2></div>${wk.d ? `<p class="small muted" style="line-height:1.45">${esc(wk.d)}</p>` : ''}
      <table class="t">${wk.days.map((d, j) => {
        const w = d[1] ? W.get(picks ? picks[i][j] : d[1]) : null;
        const orig = picks && d[1] && picks[i][j] !== d[1] ? W.get(d[1]) : null;
        if (!w) return `<tr><td style="width:50px">${DAYN[d[0]]}</td><td colspan="4" class="muted">${esc(d[2] || '')} (${esc(d[4] || '')})</td></tr>`;
        return `<tr class="click" data-go="#/w/${w.id}"><td style="width:50px">${DAYN[d[0]]}</td><td style="width:130px">${profileSvg(w.s, { mini: true, w: 130, h: 24 })}</td><td><b>${esc(w.n)}</b><br><span class="small muted">${zoneLabel(w)}${orig ? ` · original: ${esc(orig.n)}` : ''}</span></td><td class="num">${hm(stats(w).dur)} · ${Math.round(stats(w).tss)} TSS</td><td>${diffChip(w)}</td></tr>`;
      }).join('')}</table></div>`).join('')}</div>`;
};

views.career = () => {
  computeFitness();
  const { sig, fs, proposals, predFtp } = FIT;
  const ftpDiff = predFtp - S.ftp;
  const showFtpProp = Math.abs(ftpDiff) >= Math.max(3, S.ftp * 0.015) && S.ftpDismiss !== predFtp;
  const curve = [5, 60, 300, 1200, 3600].map((t) => [t, t >= 3600 ? sig.tp : M.powerForDuration(sig, t)]);
  const recent = [...RIDES].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);
  return `<div class="wrap"><div class="row" style="justify-content:space-between"><h1>Career</h1><div class="muted">${S.ftp} W FTP · ${S.weight} kg · ${(S.ftp / S.weight).toFixed(2)} W/kg</div></div>
  ${proposals.map((p) => `<div class="prop"><b>Breakthrough</b> in ${esc(p.ride.name)} (${nice(p.ride.date)}). ${p.effort ? `Best effort ${Math.round(p.effort.p)} W for ${M.fmtTime(p.effort.d)} is ${((p.effort.r - 1) * 100).toFixed(1)} % above your curve. ` : ''}Proposed change: TP ${p.tp >= 0 ? '+' : ''}${p.tp.toFixed(1)} W, HIE ${p.hie >= 0 ? '+' : ''}${(p.hie / 1000).toFixed(2)} kJ, PP ${p.pp >= 0 ? '+' : ''}${p.pp.toFixed(0)} W.
     <div class="row" style="margin-top:6px"><button class="btn sm pri" data-act="btok" data-r="${p.ride.id}" data-tp="${p.tp}" data-hie="${p.hie}" data-pp="${p.pp}">Accept</button><button class="btn sm" data-act="btno" data-r="${p.ride.id}">Ignore</button></div></div>`).join('')}
  ${showFtpProp ? `<div class="prop"><b>FTP proposal:</b> the model gives ${predFtp} W (now ${S.ftp} W, ${ftpDiff > 0 ? '+' : ''}${ftpDiff} W).<div class="row" style="margin-top:6px"><button class="btn sm pri" data-act="ftpok" data-v="${predFtp}">Set FTP to ${predFtp} W</button><button class="btn sm" data-act="ftpno" data-v="${predFtp}">Ignore</button></div></div>` : ''}
  <div class="grid2">
    <div class="card"><h2>FTP and weight</h2>
      <div class="row"><label>FTP <input type="number" id="ftp" value="${S.ftp}"> W</label><label>Weight <input type="number" id="weight" step="0.1" value="${S.weight}"> kg</label><button class="btn pri" data-act="saveftp">Save</button></div>
      <p class="small muted">Workout levels do not change with FTP (tested on TrainerRoad). Your athlete levels also stay the same.</p>
      <table class="t small">${S.ftpLog.slice(-6).reverse().map((x) => `<tr><td>${nice(x.date)}</td><td class="num">${x.ftp} W</td><td class="muted">${esc(x.why)}</td></tr>`).join('')}</table></div>
    <div class="card"><h2>Athlete levels</h2>
      ${M.ZONES.map((z) => `<div class="lvrow"><span><span class="zbar" style="background:${z.color}"></span>${z.name}</span><b class="num">${S.levels[z.id].toFixed(1)}</b><div class="lvtrack"><div class="bar" style="width:${S.levels[z.id] * 10}%;background:${z.color}"></div></div><input type="number" step="0.1" min="1" max="10" value="${S.levels[z.id]}" data-act="lvl" data-z="${z.id}"></div>`).join('')}
      <p class="small muted">Levels go up when you complete a workout above your level (set on the ride page). You can also edit them here.</p></div>
    <div class="card"><h2>Fitness signature (FTP predictor)</h2>
      <div class="grid3"><div><div class="muted small">Threshold power</div><b style="font-size:22px" class="num">${sig.tp.toFixed(0)} W</b></div><div><div class="muted small">High intensity energy</div><b style="font-size:22px" class="num">${(sig.hie / 1000).toFixed(1)} kJ</b></div><div><div class="muted small">Peak power</div><b style="font-size:22px" class="num">${sig.pp.toFixed(0)} W</b></div></div>
      <p>Predicted FTP: <b>${predFtp} W</b> <span class="muted small">(TP × ${fs.ftpPerTp.toFixed(3)}, calibrated on your FTP of 228 W)</span><br>LTP ${M.ltp(sig).toFixed(0)} W · Training load Low ${fs.tl.low.toFixed(1)}, High ${fs.tl.high.toFixed(1)}, Peak ${fs.tl.peak.toFixed(2)}</p>
      <table class="t small"><tr><th>Duration</th>${curve.map(([t]) => `<th>${t < 60 ? t + ' s' : t / 60 + ' min'}</th>`).join('')}</tr><tr><td>Fresh power</td>${curve.map(([, p]) => `<td class="num">${Math.round(p)} W</td>`).join('')}</tr></table>
      <p class="small muted">Start: Xert values of 21 Dec 2026. Training load falls when you ride less, so TP also falls. A breakthrough gives a proposal that you accept or ignore.</p></div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Recent rides</h2><a class="btn sm" href="#/import">Import rides</a></div>
      <table class="t" style="margin-top:8px">${recent.map((r) => `<tr class="click" data-go="#/ride/${r.id}"><td>${nice(r.date)}</td><td><b>${esc(r.name)}</b></td><td class="num">${hm(r.dur)}</td><td class="num">${Math.round(r.stats?.tss || 0)} TSS</td></tr>`).join('') || '<tr><td class="muted">No rides yet. Import .FIT files from your device or Garmin Connect.</td></tr>'}</table></div>
  </div>
  <div class="card" style="margin-top:16px"><h2>Level history</h2><table class="t small">${S.levelLog.slice(-10).reverse().map((x) => `<tr><td>${nice(x.date)}</td><td>${M.zoneName(x.zone)}</td><td class="num">${x.old.toFixed(1)} → ${x.new.toFixed(1)}</td><td class="muted">${esc(x.why)}</td></tr>`).join('') || '<tr><td class="muted">No changes yet.</td></tr>'}</table></div></div>`;
};

views.ride = (q, id) => {
  const r = RIDES.find((x) => x.id === id);
  if (!r) return `<div class="wrap"><h1>Ride not found</h1></div>`;
  if (!FIT) computeFitness();
  const st = r.stats || {};
  const cal = S.calendar.filter((c) => c.date === r.date.slice(0, 10) && W.get(c.wid));
  const lw = r.calId ? W.get(S.calendar.find((c) => c.id === r.calId)?.wid) : null;
  const strain = FIT.perRide[r.id];
  const avgHr = r.hr ? avgOf(r.hr) : null;
  return `<div class="whead"><div class="top"><h1>${esc(r.name)}</h1><div class="small" style="color:#9aa3b2">${nice(r.date)} · ${esc(r.source || '')}</div></div>
    <div class="body"><div style="padding:14px 14px 6px">${lw ? profileSvg(lw.s, { dark: true, ftp: S.ftp, h: 210, w: 900, overlay: r.power, ftpW: S.ftp }) : r.power ? powerSvg(r.power, S.ftp, { h: 210 }) : '<p>No power data.</p>'}</div>
    <div class="stats"><div><span>Time</span><span class="num">${M.fmtTime(r.dur, true)}</span></div><div><span>Avg power</span><span class="num">${Math.round(st.avg || 0)} W</span></div><div><span>NP</span><span class="num">${Math.round(st.np || 0)} W</span></div><div><span>TSS</span><span class="num">${Math.round(st.tss || 0)}</span></div><div><span>IF</span><span class="num">${(st.if || 0).toFixed(2)}</span></div><div><span>kJ</span><span class="num">${Math.round(st.kj || 0)}</span></div>${avgHr ? `<div><span>Avg HR</span><span class="num">${Math.round(avgHr)}</span></div>` : ''}${strain ? `<div><span>XSS</span><span class="num">${Math.round(strain.xss)}</span></div>` : ''}</div></div></div>
    <div class="wrap"><div class="grid2">
      <div class="card"><h2>Planned workout</h2>
        <select id="rcal"><option value="">Not linked</option>${cal.map((c) => `<option value="${c.id}" ${r.calId === c.id ? 'selected' : ''}>${esc(W.get(c.wid).n)}</option>`).join('')}</select>
        <h2 style="margin-top:16px">How did it feel?</h2>
        <div class="row">${M.SURVEY.map((s) => `<label class="pill ${r.survey === s.v ? 'on' : ''}"><input type="radio" name="survey" value="${s.v}" ${r.survey === s.v ? 'checked' : ''} hidden>${s.name}</label>`).join('')}</div>
        <label class="row" style="margin-top:10px"><input type="checkbox" id="rcomp" ${r.completed !== false ? 'checked' : ''}> I completed the workout as planned (no intensity cut, no skipped intervals)</label>
        <div class="row" style="margin-top:12px"><button class="btn pri" data-act="saveride" data-r="${r.id}">Save and update levels</button></div>
        ${r.levelApplied ? `<p class="small muted">Level change: ${M.zoneName(r.levelApplied.zone)} ${r.levelApplied.old.toFixed(1)} → ${r.levelApplied.new.toFixed(1)}</p>` : ''}
      </div>
      <div class="card"><h2>Ride data</h2>
        ${strain ? `<p>Strain: XSS ${strain.xss.toFixed(0)} (Low ${strain.low.toFixed(0)}, High ${strain.high.toFixed(0)}, Peak ${strain.peak.toFixed(0)}).<br>Lowest energy reserve: ${(strain.minWb / 1000).toFixed(1)} of ${(strain.sigBefore.hie / 1000).toFixed(1)} kJ. ${strain.breakthrough ? '<b>Breakthrough</b> (see Career).' : 'No breakthrough.'}</p>` : '<p class="muted">Not used in the FTP model (no power, or before 21 Dec 2026).</p>'}
        <div class="row"><input type="text" id="rname" value="${esc(r.name)}" style="flex:1"><button class="btn" data-act="rename" data-r="${r.id}">Rename</button></div>
        <div class="row" style="margin-top:10px">${r.power ? `<button class="btn" data-act="ridefit" data-r="${r.id}">Download .FIT</button>` : ''}<button class="btn danger" data-act="delride" data-r="${r.id}">Delete ride</button></div></div>
    </div></div>`;
};
const avgOf = (a) => { let s = 0, c = 0; for (const v of a) if (v) { s += v; c++; } return c ? s / c : 0; };

views.import = () => `<div class="wrap"><h1>Import and export</h1>
  <div class="grid2">
  <div class="card"><h2>Rides (.FIT)</h2><div class="drop" id="dropfit">Drop .FIT files here, or <label class="btn sm">choose files<input type="file" accept=".fit,.FIT" multiple hidden data-act="fitfiles"></label></div>
    <p class="small muted">Get the files from Garmin Connect (activity → ⚙ → Export original) or from the Wahoo app. Power, heart rate and cadence are read. A ride on a day with a planned workout is linked to it.</p></div>
  <div class="card"><h2>Own workouts (.zwo)</h2><label class="btn">Choose .zwo files<input type="file" accept=".zwo" multiple hidden data-act="zwofiles"></label>
    <p class="small muted">${S.custom.length} own workouts. They show in Browse.</p></div>
  <div class="card"><h2>Backup</h2><div class="row"><button class="btn" data-act="backup">Download backup</button><label class="btn">Restore backup<input type="file" accept=".json" hidden data-act="restore"></label></div>
    <p class="small muted">Backup holds FTP, levels, calendar, own workouts and rides. Data stays on this device only.</p></div>
  <div class="card"><h2>Workout library</h2><p>${LIB ? `${LIB.workouts.length} workouts, ${LIB.plans.length} plans, ${LIB.history.length} history rides (made ${LIB.made}).` : 'Not loaded.'}</p>
    <label class="btn">Load library.json<input type="file" accept=".json" hidden data-act="libfile"></label></div>
  </div></div>`;

// ---------- router ----------
function route() {
  const h = location.hash.slice(2) || 'calendar';
  const [path, qs] = h.split('?');
  const [name, id] = path.split('/');
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  const v = views[name] || views.calendar;
  for (const a of document.querySelectorAll('nav.side a')) a.classList.toggle('on', a.getAttribute('href').slice(2).split('?')[0] === (name === 'w' ? 'browse' : name === 'plan' ? 'plans' : name === 'ride' ? 'career' : name));
  if (!LIB && !['import', 'career'].includes(name)) {
    $('#view').innerHTML = `<div class="wrap"><h1>Load the workout library</h1><div class="card"><p>The library file (data/library.json) was not found. Choose it from your computer.</p><label class="btn pri">Load library.json<input type="file" accept=".json" hidden data-act="libfile"></label></div></div>`;
    return;
  }
  $('#view').innerHTML = v(q, id);
  if (!h.includes('#')) window.scrollTo(0, 0);
  const drop = $('#dropfit');
  if (drop) {
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); importFits([...e.dataTransfer.files]); });
  }
}

// ---------- actions ----------
function exportWorkout(w, fmt) {
  const b = fileBase(w);
  if (fmt === 'fit') { const { bytes, steps } = workoutToFit(w); download(b + '.fit', bytes); if (steps > 100) toast(`Note: ${steps} steps. Some Garmin devices allow 100 at most.`); }
  if (fmt === 'zwo') download(b + '.zwo', workoutToZwo(w), 'application/xml');
  if (fmt === 'mrc') download(b + '.mrc', workoutToMrc(w), 'text/plain');
  if (fmt === 'erg') download(b + '.erg', workoutToErg(w, S.ftp), 'text/plain');
}

async function importFits(files) {
  let n = 0, skipped = 0;
  for (const f of files) {
    try {
      const d = readFit(await f.arrayBuffer());
      const date = isoLocal(d.start);
      const id = 'r' + d.start.getTime();
      if (RIDES.some((r) => r.id === id)) { skipped++; continue; }
      const day = date.slice(0, 10);
      const c = S.calendar.find((x) => x.date === day && !x.done && W.get(x.wid));
      const ride = {
        id, date, source: 'FIT file', name: c ? W.get(c.wid).n : `Ride ${nice(day)}`,
        dur: Math.round(d.timer || d.hr.length), power: d.power, hr: d.hr.some((x) => x) ? d.hr : null, cad: d.cad,
        stats: d.power ? M.powerStats(d.power, S.ftp) : null, calId: c?.id || null,
      };
      if (c) c.done = id;
      await ridePut(ride);
      RIDES.push(ride);
      n++;
    } catch (e) { toast(`${f.name}: ${e.message}`); }
  }
  await save();
  FIT = null;
  toast(`${n} rides imported${skipped ? `, ${skipped} already there` : ''}.`);
  route();
}
const isoLocal = (d) => `${iso(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;

document.addEventListener('click', async (e) => {
  const go = e.target.closest('[data-go]');
  const a = e.target.closest('[data-act]');
  if (a && a.tagName !== 'INPUT' && a.tagName !== 'SELECT') {
    e.stopPropagation();
    const d = a.dataset;
    switch (d.act) {
      case 'exp': exportWorkout(W.get(Number(d.w)), d.fmt); break;
      case 'addcal': { const date = $('#adddate').value; addToCalendar(date, Number(d.w)); await save(); toast(`Added on ${nice(date)}`); break; }
      case 'pick': addToCalendar(d.date, Number(d.w)); await save(); location.hash = `#/calendar?from=${addDays(monday(d.date), -7)}`; break;
      case 'rmcal': S.calendar = S.calendar.filter((c) => c.id !== Number(d.c)); await save(); history.back(); break;
      case 'swap': { const c = S.calendar.find((x) => x.id === Number(d.c)); c.wid = Number(d.w); await save(); location.hash = `#/w/${d.w}?c=${c.id}`; break; }
      case 'bz': BROWSE.zones = BROWSE.zones.includes(d.z) ? BROWSE.zones.filter((z) => z !== d.z) : [...BROWSE.zones, d.z]; route(); break;
      case 'pv': PLANF.vol = d.v; route(); break;
      case 'addplan': {
        const p = LIB.plans.find((x) => x.id === Number(d.p));
        const start = monday($('#pstart').value);
        const end = addDays(start, p.weeks.length * 7 - 1);
        if ($('#preplace').checked) S.calendar = S.calendar.filter((c) => c.done || c.date < start || c.date > end);
        const picks = S.aiMode !== false && !p.ai ? adaptPlan(p) : null;
        p.weeks.forEach((wk, i) => wk.days.forEach((x, j) => {
          const date = addDays(start, i * 7 + x[0]);
          if (x[1]) addToCalendar(date, picks ? picks[i][j] : x[1], { plan: p.n, week: i + 1, orig: x[1] });
          else addToCalendar(date, 0, { plan: p.n, week: i + 1, title: x[2], kind: x[4] === 'bike' ? `${x[3]} min ride` : `${x[4]} ${x[3]} min` });
        }));
        await save(); toast(`${p.n} added from ${nice(start)}`); location.hash = `#/calendar?from=${addDays(start, -7)}`; break;
      }
      case 'expweek': {
        const files = [];
        for (let i = 0; i < 7; i++) {
          const date = addDays(d.mon, i);
          for (const c of calOn(date)) {
            const w = W.get(c.wid);
            if (!w || c.done) continue;
            const b = `${date}_${fileBase(w)}`;
            files.push({ name: `fit/${b}.fit`, data: workoutToFit(w).bytes }, { name: `zwo/${b}.zwo`, data: workoutToZwo(w) }, { name: `mrc/${b}.mrc`, data: workoutToMrc(w) }, { name: `erg/${b}.erg`, data: workoutToErg(w, S.ftp) });
          }
        }
        if (!files.length) { toast('No planned workouts in this week.'); break; }
        download(`week_${d.mon}.zip`, makeZip(files));
        break;
      }
      case 'saveftp': {
        const f = Math.round(Number($('#ftp').value)), wt = Number($('#weight').value);
        if (f !== S.ftp) S.ftpLog.push({ date: todayIso(), ftp: f, why: 'Set by hand' });
        S.ftp = f; S.weight = wt; await save(); toast('Saved'); route(); break;
      }
      case 'ftpok': S.ftpLog.push({ date: todayIso(), ftp: Number(d.v), why: 'Model proposal accepted' }); S.ftp = Number(d.v); await save(); route(); break;
      case 'ftpno': S.ftpDismiss = Number(d.v); await save(); route(); break;
      case 'btok': S.bt[d.r] = { status: 'accepted', tp: Number(d.tp), hie: Number(d.hie), pp: Number(d.pp) }; await save(); route(); break;
      case 'btno': S.bt[d.r] = { status: 'ignored' }; await save(); route(); break;
      case 'saveride': await saveRide(d.r); break;
      case 'rename': { const r = RIDES.find((x) => x.id === d.r); r.name = $('#rname').value; await ridePut(r); route(); break; }
      case 'delride': {
        if (!confirm('Delete this ride from this device?')) break;
        const r = RIDES.find((x) => x.id === d.r);
        if (r.levelApplied) S.levels[r.levelApplied.zone] = r.levelApplied.old;
        for (const c of S.calendar) if (c.done === r.id) c.done = null;
        await rideDel(r.id); RIDES = RIDES.filter((x) => x !== r); await save(); FIT = null; location.hash = '#/career'; break;
      }
      case 'ride': {
        const w = W.get(Number(d.w));
        startRide(w, { ftp: S.ftp, calId: d.c ? Number(d.c) : null, onFinish: rideDone });
        break;
      }
      case 'ridefit': { const r = RIDES.find((x) => x.id === d.r); download(`${r.date.slice(0, 10)}_${fileBase(r)}.fit`, rideToFit(r, S.ftp)); break; }
      case 'backup': download(`kadans_backup_${todayIso()}.json`, JSON.stringify({ state: S, rides: RIDES }), 'application/json'); break;
    }
    return;
  }
  if (go && !e.target.closest('a,button,input,select,label')) location.hash = go.dataset.go;
});

document.addEventListener('change', async (e) => {
  const d = e.target.dataset;
  if (e.target.name === 'survey') {
    for (const l of e.target.closest('.row').querySelectorAll('label')) l.classList.toggle('on', l.contains(e.target));
    return;
  }
  switch (d.act) {
    case 'move': { const c = S.calendar.find((x) => x.id === Number(d.c)); c.date = e.target.value; await save(); toast(`Moved to ${nice(c.date)}`); break; }
    case 'bdmin': BROWSE.dmin = Number(e.target.value); route(); break;
    case 'bdmax': BROWSE.dmax = Number(e.target.value); route(); break;
    case 'bdiff': BROWSE.diff = e.target.value; route(); break;
    case 'aimode': S.aiMode = e.target.checked; await save(); route(); break;
    case 'pm': PLANF.masters = e.target.checked; route(); break;
    case 'pt': PLANF.tri = e.target.checked; route(); break;
    case 'lvl': {
      const v = Math.round(Number(e.target.value) * 10) / 10;
      S.levelLog.push({ date: todayIso(), zone: d.z, old: S.levels[d.z], new: v, why: 'Set by hand' });
      S.levels[d.z] = v; await save(); route(); break;
    }
    case 'fitfiles': importFits([...e.target.files]); break;
    case 'zwofiles': {
      for (const f of e.target.files) {
        const w = parseZwo(await f.text());
        w.id = 900000000 + S.nextId++;
        w.custom = 1;
        S.custom.push(w);
      }
      await save(); indexLibrary(); toast(`${e.target.files.length} workouts added`); route(); break;
    }
    case 'restore': {
      const b = JSON.parse(await e.target.files[0].text());
      if (!b.state) { toast('Not a backup file'); break; }
      if (!confirm('Replace all data on this device with the backup?')) break;
      S = b.state; await save();
      for (const r of RIDES) await rideDel(r.id);
      RIDES = b.rides || [];
      for (const r of RIDES) await ridePut(r);
      indexLibrary(); FIT = null; toast('Backup restored'); route(); break;
    }
    case 'libfile': {
      LIB = JSON.parse(await e.target.files[0].text());
      await kvSet('library', LIB); HISTBY = null; indexLibrary(); toast('Library loaded'); route(); break;
    }
  }
});
document.addEventListener('input', (e) => {
  if (e.target.dataset.act === 'bq') {
    BROWSE.q = e.target.value;
    clearTimeout(window._bq);
    window._bq = setTimeout(() => { route(); const i = $('[data-act=bq]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250);
  }
});

async function saveRide(id) {
  const r = RIDES.find((x) => x.id === id);
  const calId = Number($('#rcal').value) || null;
  for (const c of S.calendar) if (c.done === r.id && c.id !== calId) c.done = null;
  r.calId = calId;
  if (calId) S.calendar.find((c) => c.id === calId).done = r.id;
  const sv = document.querySelector('input[name=survey]:checked');
  r.survey = sv ? Number(sv.value) : null;
  r.completed = $('#rcomp').checked;
  // undo an earlier level change of this ride, then apply again
  if (r.levelApplied) {
    S.levels[r.levelApplied.zone] = r.levelApplied.old;
    S.levelLog = S.levelLog.filter((x) => x.ride !== r.id);
    r.levelApplied = null;
  }
  const w = calId ? W.get(S.calendar.find((c) => c.id === calId).wid) : null;
  if (w) {
    r.name = w.n;
    const z = zoneOf(w);
    const old = S.levels[z];
    const nv = M.newLevel(old, { ...w, z }, r.survey, r.completed);
    if (nv !== old) {
      S.levels[z] = nv;
      r.levelApplied = { zone: z, old, new: nv };
      S.levelLog.push({ date: r.date.slice(0, 10), zone: z, old, new: nv, why: `${w.n} (${M.SURVEY.find((s) => s.v === r.survey)?.name})`, ride: r.id });
    }
  }
  await ridePut(r); await save();
  toast(r.levelApplied ? `${M.zoneName(r.levelApplied.zone)} level ${r.levelApplied.old.toFixed(1)} → ${r.levelApplied.new.toFixed(1)}` : 'Saved. No level change.');
  route();
}

async function rideDone(x) {
  const start = new Date(x.startMs);
  const id = 'r' + x.startMs;
  const ride = {
    id, date: isoLocal(start), startMs: x.startMs, source: 'Kadans ride', name: x.w.n, dur: x.power.length,
    power: x.power, hr: x.hr, cad: x.cad, stats: M.powerStats(x.power, S.ftp), calId: null, completed: x.completed,
  };
  let c = x.calId ? S.calendar.find((e) => e.id === x.calId) : null;
  if (!c) c = addToCalendar(ride.date.slice(0, 10), x.w.id);
  c.done = id;
  ride.calId = c.id;
  await ridePut(ride);
  RIDES.push(ride);
  await save();
  FIT = null;
  location.hash = `#/ride/${id}`;
  toast('Ride saved. Say how it felt to update your level.');
}

// ---------- start ----------
async function start() {
  S = (await kvGet('state')) || defaultState();
  RIDES = (await rideAll()) || [];
  await loadLibrary();
  window.addEventListener('hashchange', route);
  route();
  const live = await kvGet('liveRide');
  if (live?.power?.length && confirm(`Continue the ride "${live.w.n}" that stopped at ${M.fmtTime(live.t)}?`)) resumeSaved({ onFinish: rideDone });
  else if (live) await kvSet('liveRide', null);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();
