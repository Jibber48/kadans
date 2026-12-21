// Web Bluetooth: smart trainer (FTMS), heart rate strap, power meter (Cycling Power, e.g. Assioma).
// Also a demo trainer for testing without hardware.
const FTMS = 0x1826, BIKE_DATA = 0x2ad2, CONTROL = 0x2ad9;
const CPS = 0x1818, CP_MEAS = 0x2a63;
const HRS = 0x180d, HR_MEAS = 0x2a37;

export const hasBluetooth = () => !!navigator.bluetooth;

class Emitter {
  constructor() { this.h = {}; }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); }
  emit(ev, x) { for (const f of this.h[ev] || []) f(x); }
}

// Serial GATT writes (one at a time, else "GATT operation already in progress").
class Queue {
  constructor() { this.p = Promise.resolve(); }
  run(fn) { this.p = this.p.then(fn, fn); return this.p; }
}

export class Trainer extends Emitter {
  constructor() { super(); this.q = new Queue(); this.name = ''; this.connected = false; this.lastTarget = null; }
  async connect() {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [FTMS] }], optionalServices: [CPS] });
    this.dev = dev;
    dev.addEventListener('gattserverdisconnected', () => { this.connected = false; this.emit('state', 'disconnected'); this.reconnect(); });
    await this.setup();
  }
  async setup() {
    const gatt = await this.dev.gatt.connect();
    const svc = await gatt.getPrimaryService(FTMS);
    this.cp = await svc.getCharacteristic(CONTROL);
    await this.cp.startNotifications();
    this.cp.addEventListener('characteristicvaluechanged', (e) => {
      const v = e.target.value;
      if (v.getUint8(0) === 0x80 && v.getUint8(2) !== 1) this.emit('error', `Trainer refused command 0x${v.getUint8(1).toString(16)} (code ${v.getUint8(2)})`);
    });
    const data = await svc.getCharacteristic(BIKE_DATA);
    await data.startNotifications();
    data.addEventListener('characteristicvaluechanged', (e) => this.emit('data', parseBikeData(e.target.value)));
    await this.write([0x00]); // request control
    await this.write([0x07]); // start or resume
    this.name = this.dev.name || 'Trainer';
    this.connected = true;
    this.emit('state', 'connected');
    if (this.lastTarget != null) { const t = this.lastTarget; this.lastTarget = null; this.setPower(t); }
  }
  async reconnect() {
    for (let i = 0; i < 5 && !this.connected; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      try { await this.setup(); } catch (e) { /* retry */ }
    }
  }
  write(bytes) { return this.q.run(() => this.cp.writeValueWithResponse(Uint8Array.from(bytes))); }
  setPower(w) {
    w = Math.max(0, Math.min(2000, Math.round(w)));
    if (w === this.lastTarget || !this.connected) { this.lastTarget = w; return; }
    this.lastTarget = w;
    this.mode = 'erg';
    return this.write([0x05, w & 0xff, (w >> 8) & 0xff]).catch((e) => this.emit('error', e.message));
  }
  // Slope mode (resistance mode): grade in %, sent as indoor bike simulation.
  setGrade(g) {
    this.lastTarget = null;
    this.mode = 'slope';
    const gi = Math.round(g * 100);
    return this.write([0x11, 0, 0, gi & 0xff, (gi >> 8) & 0xff, 40, 51]).catch((e) => this.emit('error', e.message));
  }
  disconnect() { this.dev?.gatt?.disconnect(); }
}

// FTMS Indoor Bike Data (0x2AD2)
export function parseBikeData(v) {
  const flags = v.getUint16(0, true);
  let o = 2;
  const out = {};
  if (!(flags & 0x1)) { out.speed = v.getUint16(o, true) / 100; o += 2; }
  if (flags & 0x2) o += 2;
  if (flags & 0x4) { out.cadence = v.getUint16(o, true) / 2; o += 2; }
  if (flags & 0x8) o += 2;
  if (flags & 0x10) o += 3;
  if (flags & 0x20) o += 2;
  if (flags & 0x40) { out.power = v.getInt16(o, true); o += 2; }
  if (flags & 0x80) o += 2;
  if (flags & 0x100) o += 5;
  if (flags & 0x200) { out.hr = v.getUint8(o); o += 1; }
  return out;
}

export class HeartRate extends Emitter {
  async connect() {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [HRS] }] });
    this.dev = dev;
    dev.addEventListener('gattserverdisconnected', () => { this.connected = false; this.emit('state', 'disconnected'); });
    const ch = await (await (await dev.gatt.connect()).getPrimaryService(HRS)).getCharacteristic(HR_MEAS);
    await ch.startNotifications();
    ch.addEventListener('characteristicvaluechanged', (e) => {
      const v = e.target.value;
      const hr = v.getUint8(0) & 1 ? v.getUint16(1, true) : v.getUint8(1);
      this.emit('data', { hr });
    });
    this.name = dev.name || 'HR';
    this.connected = true;
    this.emit('state', 'connected');
  }
  disconnect() { this.dev?.gatt?.disconnect(); }
}

// Power meter (Cycling Power Service), e.g. Assioma. Power and cadence from crank revolutions.
export class PowerMeter extends Emitter {
  async connect() {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [CPS] }] });
    this.dev = dev;
    dev.addEventListener('gattserverdisconnected', () => { this.connected = false; this.emit('state', 'disconnected'); });
    const ch = await (await (await dev.gatt.connect()).getPrimaryService(CPS)).getCharacteristic(CP_MEAS);
    await ch.startNotifications();
    let lastRev = null, lastT = null;
    ch.addEventListener('characteristicvaluechanged', (e) => {
      const v = e.target.value;
      const flags = v.getUint16(0, true);
      const power = v.getInt16(2, true);
      let o = 4;
      if (flags & 0x1) o += 1; // pedal power balance
      if (flags & 0x4) o += 2; // accumulated torque
      if (flags & 0x10) o += 6; // wheel revolution data
      const out = { power };
      if (flags & 0x20) {
        const rev = v.getUint16(o, true), t = v.getUint16(o + 2, true);
        if (lastRev != null) {
          const dr = (rev - lastRev + 65536) % 65536, dt = ((t - lastT + 65536) % 65536) / 1024;
          if (dt > 0) out.cadence = Math.round((dr / dt) * 60);
          else if (dr === 0) out.cadence = undefined;
        }
        lastRev = rev; lastT = t;
      }
      this.emit('data', out);
    });
    this.name = dev.name || 'Power meter';
    this.connected = true;
    this.emit('state', 'connected');
  }
  disconnect() { this.dev?.gatt?.disconnect(); }
}

// Demo trainer: follows the ERG target with a short lag and noise. For testing without hardware.
export class DemoTrainer extends Emitter {
  constructor() { super(); this.name = 'Demo trainer'; this.target = 100; this.p = 0; this.hr = 95; }
  async connect() {
    this.connected = true;
    this.emit('state', 'connected');
    this.timer = setInterval(() => {
      const goal = this.mode === 'slope' ? 150 + this.grade * 25 : this.target;
      this.p += (goal - this.p) * 0.35 + (Math.random() - 0.5) * 8;
      this.hr += ((90 + this.p * 0.32) - this.hr) * 0.03;
      this.emit('data', { power: Math.round(Math.max(0, this.p)), cadence: 88 + Math.round(Math.random() * 4), hr: Math.round(this.hr) });
    }, 1000);
  }
  setPower(w) { this.mode = 'erg'; this.target = w; this.lastTarget = w; }
  setGrade(g) { this.mode = 'slope'; this.grade = g; }
  disconnect() { clearInterval(this.timer); this.connected = false; this.emit('state', 'disconnected'); }
}
