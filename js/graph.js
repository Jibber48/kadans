// SVG graphs: workout profile (mini and large), power overlay, weekly load strip.
import { pctColor, totalTime } from './model.js';

const NS = 'http://www.w3.org/2000/svg';

// Workout profile as SVG string. opts: {w, h, dark, ftp, overlay: [W...], ftpW}
export function profileSvg(steps, opts = {}) {
  const W = opts.w || 600, H = opts.h || 160;
  const T = totalTime(steps) || 1;
  const maxP = Math.max(130, ...steps.map((s) => Math.max(s[1], s[2]))) * 1.05;
  const x = (t) => (t / T) * W;
  const y = (p) => H - (p / maxP) * H;
  let out = '';
  let t = 0;
  for (const [d, a, b] of steps) {
    const col = pctColor((a + b) / 2);
    out += `<path d="M${x(t).toFixed(1)},${H} L${x(t).toFixed(1)},${y(a).toFixed(1)} L${x(t + d).toFixed(1)},${y(b).toFixed(1)} L${x(t + d).toFixed(1)},${H} Z" fill="${col}" stroke="${col}" stroke-width="0.6"/>`;
    t += d;
  }
  let extra = '';
  if (!opts.mini) {
    const yf = y(100).toFixed(1);
    extra += `<line x1="0" x2="${W}" y1="${yf}" y2="${yf}" stroke="${opts.dark ? '#fff' : '#333'}" stroke-dasharray="4 4" stroke-width="1" opacity=".6"/>`;
    if (opts.ftp) extra += `<text x="${W - 4}" y="${(y(100) - 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${opts.dark ? '#fff' : '#333'}">${opts.ftp} W FTP</text>`;
    const stepMin = T > 5400 ? 1800 : T > 2400 ? 600 : 300;
    for (let m = stepMin; m < T; m += stepMin) {
      extra += `<text x="${x(m).toFixed(1)}" y="${H - 3}" font-size="10" text-anchor="middle" fill="${opts.dark ? '#9aa3b2' : '#6b7486'}">${Math.round(m / 60)}m</text>`;
    }
  }
  if (opts.overlay && opts.ftpW) {
    const pw = opts.overlay;
    const n = pw.length;
    const k = Math.max(1, Math.floor(n / W));
    let d = '';
    for (let i = 0; i < n; i += k) {
      let s = 0, c = 0;
      for (let j = i; j < Math.min(n, i + k); j++) { s += pw[j] || 0; c++; }
      const pct = (s / c / opts.ftpW) * 100;
      d += `${i ? 'L' : 'M'}${((i / Math.max(T, n)) * W).toFixed(1)},${y(Math.min(pct, maxP)).toFixed(1)}`;
    }
    extra += `<path d="${d}" fill="none" stroke="#ffd43b" stroke-width="1.4"/>`;
  }
  return `<svg class="graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" ${opts.mini ? '' : `style="height:${H}px"`}>${out}${extra}</svg>`;
}

// Power trace only (for rides without a planned workout).
export function powerSvg(power, ftp, opts = {}) {
  const W = opts.w || 900, H = opts.h || 180;
  const n = power.length || 1;
  const maxP = Math.max(ftp * 1.5, ...sample(power, 2000)) * 1.05;
  const k = Math.max(1, Math.floor(n / W));
  let d = `M0,${H}`;
  for (let i = 0; i < n; i += k) {
    let s = 0, c = 0;
    for (let j = i; j < Math.min(n, i + k); j++) { s += power[j] || 0; c++; }
    d += ` L${((i / n) * W).toFixed(1)},${(H - (s / c / maxP) * H).toFixed(1)}`;
  }
  d += ` L${W},${H} Z`;
  const yf = (H - (ftp / maxP) * H).toFixed(1);
  return `<svg class="graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px"><path d="${d}" fill="#2a8fd2" fill-opacity=".75" stroke="#3fa2e0" stroke-width="1"/><line x1="0" x2="${W}" y1="${yf}" y2="${yf}" stroke="#fff" stroke-dasharray="4 4" opacity=".6"/></svg>`;
}
function sample(a, m) {
  const k = Math.max(1, Math.floor(a.length / m));
  const out = [];
  for (let i = 0; i < a.length; i += k) out.push(a[i] || 0);
  return out;
}

// Weekly TSS bars. weeks: [{label, done, planned, isNow}]
export function stripSvg(weeks, opts = {}) {
  const W = opts.w || 1100, H = opts.h || 70;
  const n = weeks.length;
  const max = Math.max(300, ...weeks.map((w) => w.done + w.planned)) * 1.05;
  const bw = W / n;
  let s = '';
  weeks.forEach((w, i) => {
    const x = i * bw + 1;
    const hd = (w.done / max) * (H - 14);
    const hp = (w.planned / max) * (H - 14);
    s += `<rect x="${x.toFixed(1)}" y="${(H - 14 - hd).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${hd.toFixed(1)}" fill="#3fb27f"><title>${w.title}</title></rect>`;
    if (hp) s += `<rect x="${x.toFixed(1)}" y="${(H - 14 - hd - hp).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${hp.toFixed(1)}" fill="#3fb27f" fill-opacity=".3" stroke="#3fb27f" stroke-width=".6"><title>${w.title}</title></rect>`;
    if (w.isNow) s += `<rect x="${(i * bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H - 14}" fill="#12a39a" fill-opacity=".12"/>`;
    if (w.month) s += `<text x="${x.toFixed(1)}" y="${H - 2}" font-size="10" fill="#6b7486">${w.month}</text>`;
  });
  return `<svg class="graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px">${s}</svg>`;
}
