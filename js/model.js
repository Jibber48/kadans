// Workout metrics, levels, difficulty and the fitness signature model.
// Rules come from /xert_models/MODEL_SPEC.md (sections 2.1-2.10).

export const ZONES = [
  { id: 'end', name: 'Endurance', color: '#5b8def' },
  { id: 'tem', name: 'Tempo', color: '#2bb3a3' },
  { id: 'ss', name: 'Sweet Spot', color: '#8bc34a' },
  { id: 'thr', name: 'Threshold', color: '#f2c12e' },
  { id: 'vo2', name: 'VO2 Max', color: '#f28c28' },
  { id: 'ana', name: 'Anaerobic', color: '#e5484d' },
];
export const zoneName = (z) => (ZONES.find((x) => x.id === z) || { name: 'Other' }).name;
export const zoneColor = (z) => (ZONES.find((x) => x.id === z) || { color: '#8a94a6' }).color;

// Colour of a power target (% FTP), used for the workout graph.
export function pctColor(p) {
  if (p < 56) return '#9fd0f2';
  if (p < 76) return '#6bb8ea';
  if (p < 88) return '#3fa2e0';
  if (p < 95) return '#2a8fd2';
  if (p < 106) return '#1f7bc0';
  if (p < 121) return '#1866a6';
  return '#11508a';
}

export const totalTime = (steps) => steps.reduce((a, s) => a + s[0], 0);

// Target % FTP at time t (s). steps = [[durS, startPct, endPct], ...]
export function pctAt(steps, t) {
  let t0 = 0;
  for (const s of steps) {
    if (t < t0 + s[0]) return s[1] + ((s[2] - s[1]) * (t - t0)) / s[0];
    t0 += s[0];
  }
  return steps.length ? steps[steps.length - 1][2] : 0;
}

export function stepIndexAt(steps, t) {
  let t0 = 0;
  for (let i = 0; i < steps.length; i++) {
    if (t < t0 + steps[i][0]) return { i, t0, t1: t0 + steps[i][0] };
    t0 += steps[i][0];
  }
  return { i: steps.length - 1, t0: t0 - (steps.at(-1)?.[0] || 0), t1: t0 };
}

export function trace(steps) {
  const n = totalTime(steps);
  const out = new Float32Array(n);
  let k = 0;
  for (const s of steps) for (let j = 0; j < s[0]; j++) out[k++] = s[1] + ((s[2] - s[1]) * j) / s[0];
  return out;
}

// NP, IF, TSS, kJ from a 1 s power array (W) and FTP.
export function powerStats(p, ftp) {
  const n = p.length;
  if (!n) return { dur: 0, avg: 0, np: 0, if: 0, tss: 0, kj: 0 };
  let sum = 0, roll = 0, s4 = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    sum += p[i];
    roll += p[i];
    if (i >= 30) roll -= p[i - 30];
    if (i >= 29) { s4 += (roll / 30) ** 4; cnt++; }
  }
  const avg = sum / n;
  const np = cnt ? (s4 / cnt) ** 0.25 : avg;
  const IF = np / ftp;
  return { dur: n, avg, np, if: IF, tss: (n / 3600) * IF * IF * 100, kj: sum / 1000 };
}

export function workoutStats(w, ftp) {
  const tr = trace(w.s);
  const p = Array.from(tr, (x) => (x * ftp) / 100);
  return powerStats(p, ftp);
}

// Fallback zone if the library does not give one (spec 2.9, v1 rule).
export function guessZone(steps) {
  const lim = [[76, 'end'], [88, 'tem'], [95, 'ss'], [106, 'thr'], [121, 'vo2'], [1e9, 'ana']];
  const acc = {};
  for (const x of trace(steps)) {
    if (x < 60) continue;
    const z = lim.find((l) => x < l[0])[1];
    acc[z] = (acc[z] || 0) + (x / 100) ** 4;
  }
  let best = 'end', bv = 0;
  for (const [z, v] of Object.entries(acc)) if (v > bv) { bv = v; best = z; }
  return best;
}

// Predicted difficulty (spec 2.10): d = workout level - progression level in the zone.
export const DIFF = [
  { id: 'rec', name: 'Recovery', color: '#7c8aa5' },
  { id: 'ach', name: 'Achievable', color: '#3fb27f' },
  { id: 'pro', name: 'Productive', color: '#2f9bd8' },
  { id: 'str', name: 'Stretch', color: '#f2a93b' },
  { id: 'brk', name: 'Breakthrough', color: '#e5484d' },
  { id: 'nr', name: 'Not recommended', color: '#8b2d6b' },
];
export function difficulty(w, levels, ftp) {
  if (w.l == null || !w.z) return null;
  const d = w.l - (levels[w.z] ?? 1);
  let id;
  if (d <= 0) {
    id = 'ach';
    if (w.z === 'end') {
      const st = workoutStats(w, ftp || 100);
      if (st.if <= 0.57 && st.dur <= 5400) id = 'rec';
    }
  } else if (d <= 1) id = 'pro';
  else if (d <= 2.5) id = 'str';
  else if (d <= 4.5) id = 'brk';
  else id = 'nr';
  return { ...DIFF.find((x) => x.id === id), d };
}

// Own progression rule (TrainerRoad does not publish its rule).
// Completed ride: PL = max(PL, level + bonus by survey). Fail or not completed: no change.
export const SURVEY = [
  { v: 1, name: 'Easy', bonus: 0.3 },
  { v: 2, name: 'Moderate', bonus: 0.1 },
  { v: 3, name: 'Hard', bonus: 0 },
  { v: 4, name: 'Very hard', bonus: -0.1 },
  { v: 5, name: 'All out', bonus: -0.3 },
];
export function newLevel(oldPl, w, survey, completed) {
  if (!completed || !w.z || w.l == null || !survey) return oldPl;
  const b = (SURVEY.find((s) => s.v === survey) || { bonus: 0 }).bonus;
  const v = Math.max(oldPl, Math.min(10, w.l + b));
  return Math.round(v * 100) / 100;
}

// ---------- Fitness signature (Xert-like), spec 2.1-2.6 ----------
const TAU = { low: 61, high: 22, peak: 22 };
const K = { tp: 0.598, hie: 750, pp: 80 };
export const R_RECOVERY = 0.5;

export function signature(fs) {
  return {
    tp: fs.base.tp + K.tp * fs.tl.low,
    hie: fs.base.hie + K.hie * fs.tl.high,
    pp: fs.base.pp + K.pp * fs.tl.peak,
  };
}
export const ltp = (sig) => sig.tp - 0.0025 * sig.hie;
export const mpa = (sig, wb) => sig.pp - (sig.pp - sig.tp) * ((sig.hie - wb) / sig.hie) ** 2;

// Power you can hold for t seconds when fresh (spec 2.1), by bisection.
export function powerForDuration(sig, t) {
  let lo = sig.tp, hi = sig.pp;
  for (let k = 0; k < 60; k++) {
    const P = (lo + hi) / 2;
    const f = ((P - sig.tp) * t) / sig.hie - Math.sqrt((sig.pp - P) / (sig.pp - sig.tp));
    if (f > 0) hi = P; else lo = P;
  }
  return (lo + hi) / 2;
}

const dayNum = (iso) => Math.floor(Date.parse(iso.slice(0, 10) + 'T00:00:00Z') / 86400000);
const isoDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);

// Move the state forward to the date (YYYY-MM-DD). TL decays, base decays for 30 days after a breakthrough.
export function advance(fs, date) {
  const target = dayNum(date);
  let cur = dayNum(fs.date);
  while (cur < target) {
    cur++;
    for (const k of ['low', 'high', 'peak']) fs.tl[k] *= Math.exp(-1 / TAU[k]);
    if (fs.btDate && cur - dayNum(fs.btDate) <= 30) {
      const sig = signature(fs);
      fs.base.tp -= 0.00112 * sig.tp;
      fs.base.hie -= 0.00112 * sig.hie;
      fs.base.pp -= 0.00112 * sig.pp;
    }
  }
  fs.date = isoDay(target);
  return fs;
}

// XSS from 1 s power (spec 2.5) plus a simple split into Low/High/Peak by work share.
// The split is an approximation (spec open item 1).
export function rideStrain(power, sig) {
  let wb = sig.hie, xss = 0, wl = 0, wh = 0, wp = 0, minWb = sig.hie, maxRatio = 0;
  const peakLim = sig.tp + 0.5 * (sig.pp - sig.tp);
  for (const P0 of power) {
    const P = Math.max(0, P0 || 0);
    if (P > sig.tp) wb -= P - sig.tp;
    else wb = Math.min(sig.hie, wb + R_RECOVERY * (sig.tp - P));
    const m = mpa(sig, Math.max(wb, 0));
    if (P > sig.tp) maxRatio = Math.max(maxRatio, P / m);
    minWb = Math.min(minWb, wb);
    const d = (sig.hie - Math.max(wb, 0)) / sig.hie;
    const x = P / sig.tp;
    xss += (x * (0.628 + 0.393 * x + 1.236 * d - 0.425 * d * d)) / 36;
    wl += Math.min(P, sig.tp);
    wh += Math.min(Math.max(P - sig.tp, 0), peakLim - sig.tp);
    wp += Math.max(P - peakLim, 0);
  }
  const wt = wl + wh + wp || 1;
  return {
    xss,
    low: (xss * wl) / wt,
    high: (xss * wh) / wt,
    peak: (xss * wp) / wt,
    minWb,
    maxRatio,
    breakthrough: maxRatio >= 0.98 || minWb < 0,
  };
}

// Add a ride to the state (call advance(date) first).
export function addRide(fs, strain) {
  for (const k of ['low', 'high', 'peak']) fs.tl[k] += strain[k] * (1 - Math.exp(-1 / TAU[k]));
  return fs;
}

// Best mean power for a set of durations (s).
export const MMP_DUR = [5, 15, 30, 60, 120, 180, 300, 480, 600, 900, 1200, 1800, 2400, 3600];
export function mmp(power, durs = MMP_DUR) {
  const n = power.length, c = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) c[i + 1] = c[i] + (power[i] || 0);
  const out = {};
  for (const d of durs) {
    if (d > n) continue;
    let best = 0;
    for (let i = d; i <= n; i++) best = Math.max(best, c[i] - c[i - d]);
    out[d] = best / d;
  }
  return out;
}

// Breakthrough proposal (own rule, spec 2.6 says do not copy Xert's jump):
// find the effort that is most above the fresh power curve. Short (<= 30 s): raise PP.
// 1-10 min: raise HIE (max +15 %), then TP. Longer: raise TP (max +3 %). The new curve passes through that effort.
// User must accept.
export function breakthroughProposal(power, sig) {
  const m = mmp(power);
  let best = null;
  for (const [d, p] of Object.entries(m)) {
    const r = p / powerForDuration(sig, Number(d));
    if (r > 1.005 && (!best || r > best.r)) best = { d: Number(d), p, r };
  }
  if (!best) return null;
  const s = { ...sig };
  const solve = (key, lo, hi) => {
    for (let k = 0; k < 50; k++) {
      s[key] = (lo + hi) / 2;
      if (powerForDuration(s, best.d) < best.p) lo = s[key]; else hi = s[key];
    }
    s[key] = hi;
  };
  if (best.d <= 30) solve('pp', sig.pp, sig.pp * 1.5);
  else if (best.d <= 600) {
    solve('hie', sig.hie, sig.hie * 1.15); // max +15 % HIE, then TP (max +3 %)
    if (powerForDuration(s, best.d) < best.p - 0.5) solve('tp', sig.tp, sig.tp * 1.03);
  }
  else { solve('tp', sig.tp, Math.min(best.p, sig.tp * 1.03)); }
  return { tp: s.tp - sig.tp, hie: s.hie - sig.hie, pp: s.pp - sig.pp, newSig: s, effort: best };
}

export function acceptBreakthrough(fs, prop, date) {
  fs.base.tp += prop.tp;
  fs.base.hie += prop.hie;
  fs.base.pp += prop.pp;
  fs.btDate = date;
  return fs;
}

// Start state from Xert values of 2026-12-21 (TP 216.7 W, HIE 18.85 kJ, PP 845 W; TL 32.1/3.28/0.75).
export function initialFitness() {
  const tl = { low: 32.0887, high: 3.2779, peak: 0.7493 };
  return {
    date: '2026-12-21',
    tl,
    base: { tp: 216.668 - K.tp * tl.low, hie: 18846.1 - K.hie * tl.high, pp: 845.19 - K.pp * tl.peak },
    btDate: null,
    ftpPerTp: 228 / 216.668, // calibration: app FTP vs signature TP
  };
}

export function fmtTime(s, long) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  if (h || long) return `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
  return `${m}:${String(x).padStart(2, '0')}`;
}

// ---------- AI-like difficulty (own model, fitted on TrainerRoad's AI predictions for Jan, 21 Dec 2026) ----------
// Features are relative to the fitness signature, so the prediction changes when fitness changes.
export function aiFeatures(steps, ftp, sig) {
  const pct = trace(steps);
  const n = pct.length;
  const p = new Float64Array(n);
  for (let i = 0; i < n; i++) p[i] = (pct[i] * ftp) / 100;
  let wb = sig.hie, minwb = sig.hie, xss = 0, above = 0, nltp = 0, ntp = 0;
  const lt = sig.tp - 0.0025 * sig.hie;
  for (let i = 0; i < n; i++) {
    const P = p[i];
    if (P > sig.tp) { wb -= P - sig.tp; above += P - sig.tp; } else wb = Math.min(sig.hie, wb + R_RECOVERY * (sig.tp - P));
    minwb = Math.min(minwb, wb);
    const d = (sig.hie - Math.max(wb, 0)) / sig.hie, x = P / sig.tp;
    xss += (x * (0.628 + 0.393 * x + 1.236 * d - 0.425 * d * d)) / 36;
    if (P > lt) nltp++;
    if (P > sig.tp) ntp++;
  }
  let s4 = 0, roll = 0, c = 0;
  for (let i = 0; i < n; i++) { roll += p[i]; if (i >= 30) roll -= p[i - 30]; if (i >= 29) { s4 += (roll / 30) ** 4; c++; } }
  const np = c ? (s4 / c) ** 0.25 : 0;
  const IF = np / ftp;
  const m = mmp(Array.from(p), [60, 300, 1200, 3600]);
  const r = (d) => (n >= d ? m[d] / powerForDuration(sig, d) : 0);
  return { dur: n / 3600, if: IF, tss: (n / 3600) * IF * IF, xss: xss / 100, dmax: 1 - minwb / sig.hie, wexp: above / sig.hie,
    fltp: nltp / n, ftp_: ntp / n, r1: r(60), r5: r(300), r20: r(1200), r60: r(3600) };
}
export const AI_MODEL = {"names": ["dur", "if", "tss", "xss", "dmax", "wexp", "fltp", "ftp_", "r1", "r5", "r20", "r60"], "mu": [1.398148, 0.783797, 0.830355, 1.020607, 0.213944, 1.248718, 0.394685, 0.166924, 0.474085, 0.723865, 0.765177, 0.668183, 2.433406, 0.624024, 0.780334, 1.215472, 1.067532], "sd": [0.6918, 0.098416, 0.301404, 0.416933, 0.240039, 1.613391, 0.241362, 0.181225, 0.090412, 0.107697, 0.093919, 0.235951, 3.375899, 0.14532, 0.582533, 1.172908, 0.428088], "coef": [0.004265, -0.272404, 0.252183, -0.040195, 0.191884, 0.049657, -0.016509, -0.028481, -0.012143, -0.094541, 0.038754, 0.016191, 0.081456, 0.467908, 0.157691, -0.138788, -0.114486], "b": 0.705785};
// Ridge regression on standardised features. Fit on TrainerRoad's AI predictions for Jan for 29 Dec 2026
// (planned date, normal fatigue), 441 workouts: CV MAE 0.08, R2 0.93, Easy/Moderate/Hard 97.7 % same.
// Score = expected TrainerRoad AI rating: 0 Easy, 1 Moderate, 2 Hard, 3 Very hard, 4 Max effort, 5 Fail.
export function aiScore(f) {
  const x = AI_MODEL.names.map((n) => f[n]);
  const e = [...x, x[0] ** 2, x[1] ** 2, x[2] ** 2, x[3] ** 2, x[0] * x[1]];
  let s = AI_MODEL.b;
  for (let i = 0; i < e.length; i++) s += AI_MODEL.coef[i] * ((e[i] - AI_MODEL.mu[i]) / AI_MODEL.sd[i]);
  return Math.max(0, s);
}
export const AI_CATS = [
  { id: 'easy', name: 'Easy', color: '#3fb27f', max: 0.55 },
  { id: 'mod', name: 'Moderate', color: '#2f9bd8', max: 1.65 },
  { id: 'hard', name: 'Hard', color: '#f2a93b', max: 2.5 },
  { id: 'vh', name: 'Very hard', color: '#e5484d', max: 3.4 },
  { id: 'max', name: 'Max effort', color: '#8b2d6b', max: 99 },
];
export const aiCategory = (s) => AI_CATS.find((c) => s < c.max);
// Plan targets (TrainerRoad's own AI plan for Jan on 29 Dec: Dolly Varden 1.15, Sailer 1.96).
export const AI_TARGET = { min: 0.9, max: 1.5 };
