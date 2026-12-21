// FIT file reader (rides) and writer (structured workouts), plus .zwo/.mrc/.erg export.
const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z in unix seconds

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
function crc16(bytes, start = 0, end = bytes.length) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    let tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[b & 0xf];
    tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf];
  }
  return crc;
}

// ---------- Reader ----------
// Returns { start: Date, sport, subSport, power[], hr[], cad[] } at 1 s (gaps filled with 0 / null), plus session data.
export function readFit(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const hdrSize = u8[0];
  if (String.fromCharCode(u8[8], u8[9], u8[10], u8[11]) !== '.FIT') throw new Error('Not a FIT file');
  const dataSize = dv.getUint32(4, true);
  let p = hdrSize;
  const end = hdrSize + dataSize;
  const defs = {};
  let lastTs = 0;
  const recs = [];
  const sessions = [];
  const readVal = (off, size, bt, little) => {
    const t = bt & 0x1f;
    switch (t) {
      case 0: case 2: case 10: case 13: return size === 1 ? u8[off] : null; // enum, uint8, uint8z, byte
      case 1: return size === 1 ? dv.getInt8(off) : null;
      case 3: return size === 2 ? dv.getInt16(off, little) : null;
      case 4: case 11: return size === 2 ? dv.getUint16(off, little) : null;
      case 5: return size === 4 ? dv.getInt32(off, little) : null;
      case 6: case 12: return size === 4 ? dv.getUint32(off, little) : null;
      default: return null;
    }
  };
  const INVALID = { 0: 0xff, 2: 0xff, 4: 0xffff, 6: 0xffffffff, 1: 0x7f, 3: 0x7fff, 5: 0x7fffffff, 10: 0, 11: 0, 12: 0, 13: 0xff };
  while (p < end) {
    const h = u8[p++];
    if (h & 0x80) {
      // compressed timestamp header
      const local = (h >> 5) & 0x3;
      const off = h & 0x1f;
      let ts = (lastTs & 0xffffffe0) + off;
      if (off < (lastTs & 0x1f)) ts += 0x20;
      lastTs = ts;
      const d = defs[local];
      const v = parseData(d, ts);
      continue;
    }
    const local = h & 0x0f;
    if (h & 0x40) {
      const hasDev = !!(h & 0x20);
      const little = u8[p + 1] === 0;
      const gmn = little ? dv.getUint16(p + 2, true) : dv.getUint16(p + 2, false);
      const nf = u8[p + 4];
      p += 5;
      const fields = [];
      for (let i = 0; i < nf; i++) { fields.push([u8[p], u8[p + 1], u8[p + 2]]); p += 3; }
      let devSize = 0;
      if (hasDev) {
        const nd = u8[p++];
        for (let i = 0; i < nd; i++) { devSize += u8[p + 1]; p += 3; }
      }
      defs[local] = { gmn, little, fields, devSize };
    } else {
      parseData(defs[local], null);
    }
  }
  function parseData(d, tsOverride) {
    if (!d) throw new Error('FIT: data before definition');
    const m = {};
    for (const [num, size, bt] of d.fields) {
      const v = readVal(p, size, bt, d.little);
      if (v != null && v !== INVALID[bt & 0x1f]) m[num] = v;
      p += size;
    }
    p += d.devSize;
    if (m[253] != null) lastTs = m[253];
    if (tsOverride != null) m[253] = tsOverride;
    if (d.gmn === 20) recs.push(m);
    else if (d.gmn === 18) sessions.push(m);
    return m;
  }
  if (!recs.length) throw new Error('FIT: no records');
  const t0 = recs.find((r) => r[253] != null)[253];
  const t1 = recs[recs.length - 1][253];
  const n = Math.min(Math.max(1, t1 - t0 + 1), 24 * 3600);
  const power = new Array(n).fill(0), hr = new Array(n).fill(null), cad = new Array(n).fill(null);
  let hasPower = false;
  for (const r of recs) {
    if (r[253] == null) continue;
    const i = r[253] - t0;
    if (i < 0 || i >= n) continue;
    if (r[7] != null) { power[i] = r[7]; hasPower = true; }
    if (r[3] != null) hr[i] = r[3];
    if (r[4] != null) cad[i] = r[4];
  }
  const s = sessions[0] || {};
  return {
    start: new Date((t0 + FIT_EPOCH) * 1000),
    sport: s[5], subSport: s[6],
    timer: s[8] != null ? s[8] / 1000 : n,
    power: hasPower ? power : null, hr, cad, hasPower,
  };
}

// ---------- Writer ----------
class FitWriter {
  constructor() { this.bytes = []; }
  u8(v) { this.bytes.push(v & 0xff); }
  u16(v) { this.u8(v); this.u8(v >> 8); }
  u32(v) { this.u16(v & 0xffff); this.u16(v >>> 16); }
  // fields: [[num, size, baseType], ...]
  def(local, gmn, fields) {
    this.u8(0x40 | local); this.u8(0); this.u8(0); this.u16(gmn); this.u8(fields.length);
    for (const f of fields) { this.u8(f[0]); this.u8(f[1]); this.u8(f[2]); }
    this.defs = this.defs || {};
    this.defs[local] = fields;
  }
  data(local, values) {
    this.u8(local);
    const fields = this.defs[local];
    fields.forEach((f, i) => {
      const v = values[i];
      const [, size, bt] = f;
      if (bt === 0x07) { // string
        const enc = new TextEncoder().encode(String(v ?? ''));
        for (let k = 0; k < size; k++) this.u8(k < enc.length && k < size - 1 ? enc[k] : 0);
      } else if (size === 1) this.u8(v ?? 0xff);
      else if (size === 2) this.u16(v ?? 0xffff);
      else this.u32(v ?? 0xffffffff);
    });
  }
  finish() {
    const data = Uint8Array.from(this.bytes);
    const out = new Uint8Array(14 + data.length + 2);
    const dv = new DataView(out.buffer);
    out[0] = 14; out[1] = 0x20; dv.setUint16(2, 2132, true); dv.setUint32(4, data.length, true);
    out.set([46, 70, 73, 84], 8);
    dv.setUint16(12, crc16(out, 0, 12), true);
    out.set(data, 14);
    dv.setUint16(14 + data.length, crc16(out, 0, 14 + data.length), true);
    return out;
  }
}

// Make Garmin-friendly steps: split ramps into 1 min (or shorter) flat steps, merge equal neighbours,
// then compress repeats into repeat steps.
export function flatSteps(steps, rampChunk = 60) {
  const out = [];
  for (const [d, a, b] of steps) {
    if (a === b || d <= 30) { out.push([d, Math.round((a + b) / 2)]); continue; }
    const n = Math.max(1, Math.round(d / rampChunk));
    let used = 0;
    for (let k = 0; k < n; k++) {
      const dd = k === n - 1 ? d - used : Math.round(d / n);
      used += dd;
      const mid = a + ((b - a) * (k + 0.5)) / n;
      out.push([dd, Math.round(mid)]);
    }
  }
  const merged = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (last && last[1] === s[1]) last[0] += s[0]; else merged.push([...s]);
  }
  return merged;
}

// Returns a list of items: {step:[dur,pct]} or {repeat: n, body:[[dur,pct],...]}
export function compressRepeats(fl) {
  const items = [];
  let i = 0;
  const eq = (x, y) => x[0] === y[0] && x[1] === y[1];
  while (i < fl.length) {
    let best = null;
    for (let L = 1; L <= 4; L++) {
      let n = 1;
      while (i + (n + 1) * L <= fl.length) {
        let ok = true;
        for (let k = 0; k < L; k++) if (!eq(fl[i + k], fl[i + n * L + k])) { ok = false; break; }
        if (!ok) break;
        n++;
      }
      if (n >= 2 && (!best || n * L > best.n * best.L)) best = { L, n };
    }
    if (best && best.L * best.n >= 3) {
      items.push({ repeat: best.n, body: fl.slice(i, i + best.L) });
      i += best.L * best.n;
    } else items.push({ step: fl[i++] });
  }
  return items;
}

function intensityOf(pct, idx, count) {
  if (idx === 0 && pct < 75) return 2; // warmup
  if (idx === count - 1 && pct < 75) return 3; // cooldown
  return pct < 60 ? 1 : 0; // rest : active
}

// Garmin workout FIT file. Targets are % FTP (custom target value 0-1000 = % FTP).
export function workoutToFit(w, opts = {}) {
  const tol = opts.tolerance ?? 0; // +/- % around the target
  const items = compressRepeats(flatSteps(w.s));
  const f = new FitWriter();
  const now = Math.floor(Date.now() / 1000) - FIT_EPOCH;
  f.def(0, 0, [[0, 1, 0x00], [1, 2, 0x84], [2, 2, 0x84], [3, 4, 0x8c], [4, 4, 0x86]]);
  f.data(0, [5, 255, 0, (w.id >>> 0) || 1, now]); // type 5 = workout, manufacturer 255 = development
  const name = (w.n || 'Workout').slice(0, 15);
  let count = 0;
  for (const it of items) count += it.step ? 1 : it.body.length + 1;
  f.def(1, 26, [[4, 1, 0x00], [6, 2, 0x84], [8, 16, 0x07]]);
  f.data(1, [2, count, name]); // sport 2 = cycling
  f.def(2, 27, [[254, 2, 0x84], [1, 1, 0x00], [2, 4, 0x86], [3, 1, 0x00], [4, 4, 0x86], [5, 4, 0x86], [6, 4, 0x86], [7, 1, 0x00]]);
  let idx = 0;
  const flatCount = items.length;
  items.forEach((it, k) => {
    const put = ([d, pct], intensity) => {
      f.data(2, [idx++, 0, d * 1000, 4, 0, Math.max(0, pct - tol), pct + tol, intensity]);
    };
    if (it.step) put(it.step, intensityOf(it.step[1], k, flatCount));
    else {
      const first = idx;
      it.body.forEach((s) => put(s, s[1] < 60 ? 1 : 0));
      // repeat step: duration_type 6 = repeat_until_steps_cmplt, duration_value = first step index, target_value = count
      f.data(2, [idx++, 6, first, 0xff, it.repeat, 0xffffffff, 0xffffffff, 0xff]);
    }
  });
  return { bytes: f.finish(), steps: count };
}

export function workoutToZwo(w) {
  const esc = (s) => String(s || '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  const rows = w.s.map(([d, a, b]) => a === b
    ? `    <SteadyState Duration="${d}" Power="${(a / 100).toFixed(3)}"/>`
    : `    <Ramp Duration="${d}" PowerLow="${(a / 100).toFixed(3)}" PowerHigh="${(b / 100).toFixed(3)}"/>`);
  return `<workout_file>\n  <author>Personal planner</author>\n  <name>${esc(w.n)}</name>\n  <description>${esc(w.d)}</description>\n  <sportType>bike</sportType>\n  <workout>\n${rows.join('\n')}\n  </workout>\n</workout_file>\n`;
}

function courseRows(w, scale) {
  const rows = [];
  let t = 0;
  for (const [d, a, b] of w.s) {
    rows.push(`${(t / 60).toFixed(2)}\t${Math.round(a * scale)}`);
    t += d;
    rows.push(`${(t / 60).toFixed(2)}\t${Math.round(b * scale)}`);
  }
  return rows.join('\n');
}
export function workoutToMrc(w) {
  return `[COURSE HEADER]\nVERSION = 2\nUNITS = ENGLISH\nDESCRIPTION = ${w.n}\nFILE NAME = ${w.n}\nMINUTES PERCENT\n[END COURSE HEADER]\n[COURSE DATA]\n${courseRows(w, 1)}\n[END COURSE DATA]\n`;
}
export function workoutToErg(w, ftp) {
  return `[COURSE HEADER]\nVERSION = 2\nUNITS = ENGLISH\nDESCRIPTION = ${w.n}\nFILE NAME = ${w.n}\nFTP = ${ftp}\nMINUTES WATTS\n[END COURSE HEADER]\n[COURSE DATA]\n${courseRows(w, ftp / 100)}\n[END COURSE DATA]\n`;
}

// Parse a .zwo file (own workouts) into steps [[dur, startPct, endPct]].
export function parseZwo(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const name = doc.querySelector('name')?.textContent?.trim() || 'Imported workout';
  const desc = doc.querySelector('description')?.textContent?.trim() || '';
  const steps = [];
  const pc = (v) => Math.round(parseFloat(v) * 1000) / 10;
  for (const el of doc.querySelector('workout')?.children || []) {
    const g = (a) => el.getAttribute(a);
    const d = parseInt(g('Duration') || '0', 10);
    switch (el.tagName) {
      case 'SteadyState': steps.push([d, pc(g('Power')), pc(g('Power'))]); break;
      case 'Ramp': case 'Warmup': case 'Cooldown': steps.push([d, pc(g('PowerLow')), pc(g('PowerHigh'))]); break;
      case 'FreeRide': steps.push([d, 50, 50]); break;
      case 'IntervalsT': {
        const n = parseInt(g('Repeat') || '1', 10);
        for (let i = 0; i < n; i++) {
          steps.push([parseInt(g('OnDuration'), 10), pc(g('OnPower')), pc(g('OnPower'))]);
          steps.push([parseInt(g('OffDuration'), 10), pc(g('OffPower')), pc(g('OffPower'))]);
        }
        break;
      }
    }
  }
  return { n: name, d: desc, s: steps.filter((s) => s[0] > 0) };
}

// Activity FIT file from a recorded ride (1 s samples). ride: {date (local ISO), startMs, power[], hr[], cad[], stats, dur}
export function rideToFit(ride, ftp) {
  const f = new FitWriter();
  const t0 = Math.floor((ride.startMs ?? Date.parse(ride.date)) / 1000) - FIT_EPOCH;
  const n = ride.power ? ride.power.length : ride.dur;
  const tEnd = t0 + n;
  const pw = ride.power || [], hr = ride.hr || [], cad = ride.cad || [];
  let maxP = 0, maxH = 0, sumH = 0, cH = 0, sumC = 0, cC = 0;
  for (let i = 0; i < n; i++) {
    maxP = Math.max(maxP, pw[i] || 0);
    if (hr[i]) { maxH = Math.max(maxH, hr[i]); sumH += hr[i]; cH++; }
    if (cad[i]) { sumC += cad[i]; cC++; }
  }
  const st = ride.stats || {};
  f.def(0, 0, [[0, 1, 0x00], [1, 2, 0x84], [2, 2, 0x84], [3, 4, 0x8c], [4, 4, 0x86]]);
  f.data(0, [4, 255, 1, (t0 >>> 0) || 1, t0]);
  f.def(1, 21, [[253, 4, 0x86], [0, 1, 0x00], [1, 1, 0x00]]);
  f.data(1, [t0, 0, 0]); // timer start
  f.def(2, 20, [[253, 4, 0x86], [7, 2, 0x84], [3, 1, 0x02], [4, 1, 0x02]]);
  for (let i = 0; i < n; i++) f.data(2, [t0 + i, pw[i] != null ? Math.round(pw[i]) : null, hr[i] || null, cad[i] != null ? Math.round(cad[i]) : null]);
  f.data(1, [tEnd, 0, 4]); // timer stop all
  const ms = n * 1000;
  f.def(3, 19, [[253, 4, 0x86], [2, 4, 0x86], [7, 4, 0x86], [8, 4, 0x86], [0, 1, 0x00], [1, 1, 0x00], [19, 2, 0x84], [20, 2, 0x84], [15, 1, 0x02], [16, 1, 0x02], [17, 1, 0x02]]);
  f.data(3, [tEnd, t0, ms, ms, 9, 1, Math.round(st.avg || 0), maxP, cH ? Math.round(sumH / cH) : null, maxH || null, cC ? Math.round(sumC / cC) : null]);
  f.def(4, 18, [[253, 4, 0x86], [2, 4, 0x86], [7, 4, 0x86], [8, 4, 0x86], [0, 1, 0x00], [1, 1, 0x00], [5, 1, 0x00], [6, 1, 0x00], [20, 2, 0x84], [21, 2, 0x84], [16, 1, 0x02], [17, 1, 0x02], [18, 1, 0x02], [34, 2, 0x84], [35, 2, 0x84], [36, 2, 0x84], [45, 2, 0x84], [25, 2, 0x84], [26, 2, 0x84], [48, 4, 0x86]]);
  f.data(4, [tEnd, t0, ms, ms, 8, 1, 2, 6, Math.round(st.avg || 0), maxP, cH ? Math.round(sumH / cH) : null, maxH || null, cC ? Math.round(sumC / cC) : null,
    Math.round(st.np || 0), Math.round((st.tss || 0) * 10), Math.round((st.if || 0) * 1000), ftp || null, 0, 1, Math.round((st.kj || 0) * 1000)]);
  const tzOff = -new Date((t0 + FIT_EPOCH) * 1000).getTimezoneOffset() * 60;
  f.def(5, 34, [[253, 4, 0x86], [0, 4, 0x86], [1, 2, 0x84], [2, 1, 0x00], [3, 1, 0x00], [4, 1, 0x00], [5, 4, 0x86]]);
  f.data(5, [tEnd, ms, 1, 0, 26, 1, tEnd + tzOff]);
  return f.finish();
}
