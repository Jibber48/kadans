// Local storage in IndexedDB. Store "kv" holds the library and app state; "rides" holds rides with 1 s data.
const DB = 'planner';
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('kv');
      r.result.createObjectStore('rides', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
function tx(store, mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : out);
    t.onerror = () => rej(t.error);
  }));
}
export const kvGet = (k) => tx('kv', 'readonly', (s) => s.get(k));
export const kvSet = (k, v) => tx('kv', 'readwrite', (s) => s.put(v, k));
export const rideAll = () => tx('rides', 'readonly', (s) => s.getAll());
export const ridePut = (r) => tx('rides', 'readwrite', (s) => s.put(r));
export const rideDel = (id) => tx('rides', 'readwrite', (s) => s.delete(id));
export const rideGet = (id) => tx('rides', 'readonly', (s) => s.get(id));
