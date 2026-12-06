/* IndexedDB storage. Data never leaves the browser unless the user exports it. */
(function (root) {
  'use strict';
  const DB_NAME = 'nse-trap-tracker';
  const VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('participants')) db.createObjectStore('participants', { keyPath: 'date' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      const out = fn(s);
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
      t.onerror = () => reject(t.error);
    });
  }

  const snapId = s => `${s.symbol}|${s.expiry}|${s.ts}`;

  const api = {
    snapId,
    putSnapshot: s => tx('snapshots', 'readwrite', st => st.put(Object.assign(s, { id: snapId(s) }))),
    allSnapshots: () => tx('snapshots', 'readonly', st => st.getAll()),
    deleteSnapshot: id => tx('snapshots', 'readwrite', st => st.delete(id)),
    putParticipant: p => tx('participants', 'readwrite', st => st.put(p)),
    allParticipants: () => tx('participants', 'readonly', st => st.getAll()),
    deleteParticipant: d => tx('participants', 'readwrite', st => st.delete(d)),
    async clearAll() {
      await tx('snapshots', 'readwrite', st => st.clear());
      await tx('participants', 'readwrite', st => st.clear());
    },
    async exportAll() {
      return { app: DB_NAME, version: VERSION, exportedAt: new Date().toISOString(),
        snapshots: await api.allSnapshots(), participants: await api.allParticipants() };
    },
    async importAll(data) {
      if (!data || !Array.isArray(data.snapshots)) throw new Error('Not a valid backup file.');
      for (const s of data.snapshots) await api.putSnapshot(s);
      for (const p of data.participants || []) await api.putParticipant(p);
      return data.snapshots.length;
    }
  };
  root.NTTStore = api;
})(window);
