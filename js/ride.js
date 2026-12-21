// Ride screen: ERG workout player with trainer, HR and power meter.
import * as M from './model.js';
import { Trainer, HeartRate, PowerMeter, DemoTrainer, hasBluetooth } from './ble.js';
import { kvGet, kvSet } from './store.js';

const DEV = { trainer: null, hr: null, pm: null };
const LIVE = { power: null, cadence: null, hr: null, pmPower: null, pmCad: null, last: 0 };
let R = null; // current ride
let ui = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function bind(dev, kind) {
  dev.on('data', (d) => {
    if (kind === 'pm') { if (d.power != null) LIVE.pmPower = d.power; if (d.cadence != null) LIVE.pmCad = d.cadence; }
    else {
      if (d.power != null) LIVE.power = d.power;
      if (d.cadence != null) LIVE.cadence = d.cadence;
      if (d.hr && (kind === 'hr' || !DEV.hr?.connected)) LIVE.hr = d.hr;
    }
    LIVE.last = Date.now();
  });
  dev.on('state', () => renderDevices());
  dev.on('error', (m) => console.warn(m));
}

export async function connect(kind) {
  try {
    let d;
    if (kind === 'demo') { DEV.trainer?.disconnect(); d = new DemoTrainer(); bind(d, 'trainer'); DEV.trainer = d; }
    else if (kind === 'trainer') { d = new Trainer(); bind(d, 'trainer'); DEV.trainer = d; }
    else if (kind === 'hr') { d = new HeartRate(); bind(d, 'hr'); DEV.hr = d; }
    else if (kind === 'pm') { d = new PowerMeter(); bind(d, 'pm'); DEV.pm = d; }
    await d.connect();
    if (R && kind !== 'hr' && kind !== 'pm') sendTarget(true);
  } catch (e) {
    if (e.name !== 'NotFoundError') alert('Bluetooth: ' + e.message);
  }
  renderDevices();
}

// Power used for recording: power meter if connected (Assioma), else trainer.
const recPower = () => (DEV.pm?.connected && LIVE.pmPower != null ? LIVE.pmPower : LIVE.power);
const recCad = () => (DEV.pm?.connected && LIVE.pmCad != null ? LIVE.pmCad : LIVE.cadence);

export function startRide(w, opts) {
  R = {
    w, total: M.totalTime(w.s), t: 0, state: 'ready', intensity: 100, mode: 'erg', grade: 0,
    ftp: opts.ftp, calId: opts.calId || null, power: [], hr: [], cad: [], target: [], skipped: 0,
    startMs: null, zeroSec: 0, onFinish: opts.onFinish, autoPause: true, autoResume: true, minIntensity: 100,
  };
  openUi();
  sendTarget(true);
  R.timer = setInterval(tick, 1000);
  try { navigator.wakeLock?.request('screen').then((l) => (R.lock = l)).catch(() => {}); } catch (e) { /* no wake lock */ }
}

export async function resumeSaved(opts) {
  const saved = await kvGet('liveRide');
  if (!saved) return false;
  R = { ...saved, onFinish: opts.onFinish };
  R.state = 'paused';
  openUi();
  R.timer = setInterval(tick, 1000);
  return true;
}

function targetW(t) {
  return (M.pctAt(R.w.s, t) * R.ftp * R.intensity) / 10000;
}

function sendTarget(force) {
  if (!R || !DEV.trainer?.connected) return;
  if (R.mode === 'slope') { if (force) DEV.trainer.setGrade(R.grade); return; }
  // Power match: with a power meter, the trainer target is corrected by the trainer/pedal ratio (30 s).
  // Not needed when the KICKR uses the pedals itself (ANT+ setting); then switch it off in the menu.
  let w = targetW(R.t);
  if (R.powerMatch && R.pmRatio) w *= R.pmRatio;
  DEV.trainer.setPower(w);
}

function tick() {
  if (!R) return;
  const p = LIVE.power ?? 0;
  const active = Date.now() - LIVE.last < 3000 && (recPower() > 0 || (recCad() || 0) > 0);
  if (R.state === 'ready' && active) { R.state = 'riding'; R.startMs = Date.now(); }
  if (R.state === 'riding' && R.autoPause) {
    R.zeroSec = active ? 0 : R.zeroSec + 1;
    if (R.zeroSec >= 3) R.state = 'paused';
  } else if (R.state === 'paused' && active && R.autoResume && !R.manualPause) R.state = 'riding';
  if (R.state === 'riding') {
    R.power.push(Math.round(recPower() ?? 0));
    R.hr.push(LIVE.hr ?? null);
    R.cad.push(recCad() != null ? Math.round(recCad()) : null);
    R.target.push(Math.round(targetW(R.t)));
    R.minIntensity = Math.min(R.minIntensity, R.intensity);
    // power match ratio
    if (DEV.pm?.connected && LIVE.pmPower != null && LIVE.power != null) {
      R.pmT = (R.pmT || []).concat([[LIVE.power, LIVE.pmPower]]).slice(-30);
      const a = R.pmT.reduce((s, x) => s + x[0], 0), b = R.pmT.reduce((s, x) => s + x[1], 0);
      if (b > 500) R.pmRatio = Math.max(0.85, Math.min(1.15, a / b));
    }
    R.t++;
    if (R.t >= R.total) { finish(true); return; }
    if (R.t % 15 === 0) kvSet('liveRide', { ...R, timer: null, lock: null, onFinish: null });
  }
  sendTarget(false);
  render();
}

async function finish(completedAll) {
  clearInterval(R.timer);
  R.lock?.release?.();
  const r = R;
  R = null;
  await kvSet('liveRide', null);
  closeUi();
  if (!r.power.length) return;
  r.onFinish?.({
    w: r.w, calId: r.calId, startMs: r.startMs || Date.now() - r.power.length * 1000,
    power: r.power, hr: r.hr.some((x) => x) ? r.hr : null, cad: r.cad, completed: completedAll && r.skipped === 0 && r.minIntensity >= 100,
  });
}

// ---------- UI ----------
function openUi() {
  ui = document.createElement('div');
  ui.id = 'ride';
  ui.innerHTML = `
  <div class="rtop"><div class="rname">${esc(R.w.n)}</div><div class="rdev" id="rdev"></div><button class="rbtn" data-r="menu">☰</button></div>
  <div class="rmetrics">
    <div class="m"><div class="lab">Interval time</div><div class="val" id="mInt">0:00</div><div class="sub" id="mIntSub"></div></div>
    <div class="m"><div class="lab">Target</div><div class="val" id="mTgt">0</div><div class="sub">W</div></div>
    <div class="m big"><div class="lab">Power (3 s)</div><div class="val" id="mPow">–</div><div class="sub" id="mPowSub">W</div></div>
    <div class="m"><div class="lab">Cadence</div><div class="val" id="mCad">–</div><div class="sub">rpm</div></div>
    <div class="m"><div class="lab">Heart rate</div><div class="val" id="mHr">–</div><div class="sub">bpm</div></div>
  </div>
  <div class="rsub"><span>Elapsed <b id="mEl">0:00</b></span><span>Left <b id="mLeft"></b></span><span>kJ <b id="mKj">0</b></span><span>Intensity <b id="mInt2">100 %</b></span><span id="mState"></span></div>
  <div class="rgraph"><canvas id="rc"></canvas></div>
  <div class="rnext" id="mNext"></div>
  <div class="rctl">
    <button class="rbtn" data-r="int-">− 1 %</button><button class="rbtn" data-r="int+">+ 1 %</button>
    <button class="rbtn" data-r="pause" id="bPause">Pause</button>
    <button class="rbtn" data-r="skip">Skip interval ⏭</button>
    <button class="rbtn" data-r="mode" id="bMode">ERG</button>
    <span id="gradeCtl" style="display:none"><button class="rbtn" data-r="g-">− 0.5 %</button><b id="mGrade" style="padding:0 8px">0 %</b><button class="rbtn" data-r="g+">+ 0.5 %</button></span>
    <span class="grow"></span>
    <button class="rbtn end" data-r="end">End ride</button>
  </div>
  <div class="rmenu" id="rmenu" hidden>
    <h3>Devices</h3>
    ${hasBluetooth() ? '' : '<p class="warn">This browser has no Web Bluetooth. Use Chrome on Windows/Android or Bluefy on iPhone.</p>'}
    <button class="rbtn" data-r="c-trainer">Connect trainer (KICKR)</button>
    <button class="rbtn" data-r="c-hr">Connect heart rate</button>
    <button class="rbtn" data-r="c-pm">Connect power meter</button>
    <button class="rbtn" data-r="c-demo">Demo trainer (no hardware)</button>
    <h3>Options</h3>
    <label><input type="checkbox" data-r="opt-auto" ${R.autoResume ? 'checked' : ''}> Resume when I pedal again</label>
    <label><input type="checkbox" data-r="opt-pm" ${R.powerMatch ? 'checked' : ''}> Power match with power meter (not needed if the KICKR uses the Assioma ANT+ setting)</label>
    <p class="small">FTP ${R.ftp} W. The ride starts when you pedal and pauses when you stop.</p>
    <button class="rbtn" data-r="menu">Close</button>
  </div>`;
  document.body.appendChild(ui);
  document.body.classList.add('riding');
  ui.addEventListener('click', onClick);
  ui.addEventListener('change', (e) => {
    if (e.target.dataset.r === 'opt-auto') R.autoResume = e.target.checked;
    if (e.target.dataset.r === 'opt-pm') R.powerMatch = e.target.checked;
  });
  window.addEventListener('resize', render);
  renderDevices();
  render();
  if (!DEV.trainer?.connected) ui.querySelector('#rmenu').hidden = false;
}
function closeUi() {
  ui?.remove();
  ui = null;
  document.body.classList.remove('riding');
  window.removeEventListener('resize', render);
}

function onClick(e) {
  const b = e.target.closest('[data-r]');
  if (!b || !R || b.tagName === 'INPUT') return;
  const k = b.dataset.r;
  if (k === 'menu') { const m = ui.querySelector('#rmenu'); m.hidden = !m.hidden; }
  if (k.startsWith('c-')) connect(k.slice(2));
  if (k === 'int-') R.intensity = Math.max(50, R.intensity - 1);
  if (k === 'int+') R.intensity = Math.min(150, R.intensity + 1);
  if (k === 'pause') { R.manualPause = R.state !== 'paused'; R.state = R.manualPause ? 'paused' : 'riding'; }
  if (k === 'skip') { const st = M.stepIndexAt(R.w.s, R.t); R.t = Math.min(st.t1, R.total - 1); R.skipped++; }
  if (k === 'mode') { R.mode = R.mode === 'erg' ? 'slope' : 'erg'; sendTarget(true); }
  if (k === 'g-') { R.grade = Math.max(-5, R.grade - 0.5); sendTarget(true); }
  if (k === 'g+') { R.grade = Math.min(20, R.grade + 0.5); sendTarget(true); }
  if (k === 'end') {
    if (confirm(R.power.length ? 'End the ride and save it?' : 'Leave the ride screen?')) { finish(false); return; }
  }
  sendTarget(true);
  render();
}

function renderDevices() {
  const el = ui?.querySelector('#rdev');
  if (!el) return;
  const s = (d, l) => `<span class="dv ${d?.connected ? 'on' : ''}">${l}${d?.connected ? ': ' + esc(d.name) : ''}</span>`;
  el.innerHTML = s(DEV.trainer, 'Trainer') + s(DEV.hr, 'HR') + s(DEV.pm, 'Power meter');
}

function avgLast(a, n) {
  const s = a.slice(-n);
  return s.length ? s.reduce((x, y) => x + (y || 0), 0) / s.length : 0;
}

function render() {
  if (!ui || !R) return;
  const $ = (id) => ui.querySelector('#' + id);
  const st = M.stepIndexAt(R.w.s, R.t);
  const step = R.w.s[st.i];
  $('mInt').textContent = M.fmtTime(st.t1 - R.t);
  $('mIntSub').textContent = `of ${M.fmtTime(step[0])}`;
  $('mTgt').textContent = R.mode === 'erg' ? Math.round(targetW(R.t)) : '–';
  const p3 = R.state === 'riding' ? avgLast(R.power, 3) : recPower() ?? 0;
  $('mPow').textContent = LIVE.last ? Math.round(p3) : '–';
  const tg = targetW(R.t);
  $('mPow').style.color = !LIVE.last || R.mode !== 'erg' ? '' : Math.abs(p3 - tg) <= Math.max(10, tg * 0.05) ? '#fff' : p3 < tg ? '#ffb020' : '#7fd3ff';
  $('mCad').textContent = recCad() != null ? Math.round(recCad()) : '–';
  $('mHr').textContent = LIVE.hr ?? '–';
  $('mEl').textContent = M.fmtTime(R.t, true);
  $('mLeft').textContent = M.fmtTime(R.total - R.t, true);
  $('mKj').textContent = Math.round(R.power.reduce((a, b) => a + b, 0) / 1000);
  $('mInt2').textContent = `${R.intensity} %`;
  $('mState').textContent = R.state === 'ready' ? 'Start pedaling to begin' : R.state === 'paused' ? 'PAUSED' : '';
  $('bPause').textContent = R.state === 'paused' ? 'Resume' : 'Pause';
  $('bMode').textContent = R.mode === 'erg' ? 'ERG on' : 'Slope mode';
  $('gradeCtl').style.display = R.mode === 'slope' ? '' : 'none';
  $('mGrade').textContent = `${R.grade} %`;
  // next interval
  const nx = R.w.s[st.i + 1];
  $('mNext').innerHTML = nx ? `Next: <b>${M.fmtTime(nx[0])}</b> at <b>${Math.round((nx[1] * R.ftp * R.intensity) / 10000)}${nx[1] !== nx[2] ? '–' + Math.round((nx[2] * R.ftp * R.intensity) / 10000) : ''} W</b> (${Math.round(nx[1])}${nx[1] !== nx[2] ? '–' + Math.round(nx[2]) : ''} % FTP)` : 'Last interval';
  drawGraph($('rc'));
}

function drawGraph(cv) {
  const box = cv.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const Wd = Math.max(100, box.width - 16), H = Math.max(80, box.height - 8);
  if (cv.width !== Math.round(Wd * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(Wd * dpr); cv.height = Math.round(H * dpr); }
  cv.style.width = Wd + 'px'; cv.style.height = H + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, Wd, H);
  const T = R.total;
  const maxPct = Math.max(130, ...R.w.s.map((s) => Math.max(s[1], s[2]))) * (R.intensity / 100) * 1.08;
  const x = (t) => (t / T) * Wd;
  const y = (pct) => H - (pct / maxPct) * H;
  let t = 0;
  for (const [d, a, b] of R.w.s) {
    g.fillStyle = M.pctColor((a + b) / 2);
    g.globalAlpha = t + d <= R.t ? 0.45 : 0.95;
    g.beginPath();
    g.moveTo(x(t), H); g.lineTo(x(t), y(a * R.intensity / 100)); g.lineTo(x(t + d), y(b * R.intensity / 100)); g.lineTo(x(t + d), H);
    g.fill();
    t += d;
  }
  g.globalAlpha = 1;
  // FTP line
  g.strokeStyle = 'rgba(255,255,255,.5)'; g.setLineDash([4, 4]);
  g.beginPath(); g.moveTo(0, y(100)); g.lineTo(Wd, y(100)); g.stroke(); g.setLineDash([]);
  // actual power
  if (R.power.length) {
    g.strokeStyle = '#ffd43b'; g.lineWidth = 1.5; g.beginPath();
    const k = Math.max(1, Math.floor(R.power.length / Wd));
    for (let i = 0; i < R.power.length; i += k) {
      let s = 0, c = 0;
      for (let j = i; j < Math.min(R.power.length, i + k); j++) { s += R.power[j]; c++; }
      const yy = y(Math.min(maxPct, (s / c / R.ftp) * 100));
      i ? g.lineTo(x(i), yy) : g.moveTo(x(i), yy);
    }
    g.stroke();
    // HR
    if (R.hr.some((v) => v)) {
      g.strokeStyle = 'rgba(255,90,90,.85)'; g.lineWidth = 1; g.beginPath();
      let started = false;
      for (let i = 0; i < R.hr.length; i += k) {
        if (!R.hr[i]) continue;
        const yy = H - (R.hr[i] / 200) * H;
        started ? g.lineTo(x(i), yy) : g.moveTo(x(i), yy);
        started = true;
      }
      g.stroke();
    }
  }
  // cursor
  g.fillStyle = '#fff';
  g.fillRect(x(R.t) - 1, 0, 2, H);
}
