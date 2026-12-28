// The scanned account in this browser's own storage.
const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open('raid-remote', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function run(mode, work) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction('files', mode), result = work(t.objectStore('files'));
      t.oncomplete = () => resolve(result?.result);
      t.onerror = t.onabort = () => reject(t.error ?? new Error('This phone could not save the data.'));
    });
  } finally { db.close(); }
}
export const files = {
  async all() { const names = await run('readonly', s => s.getAllKeys()), texts = await run('readonly', s => s.getAll()); return names.map((n, i) => [n, texts[i]]); },
  has: async () => (await run('readonly', s => s.count('account'))) > 0,
  put: list => run('readwrite', s => { for (const [name, text] of list) s.put(text, name); }),
  /** Everything at once, so a failure leaves the old data whole. */
  replace: list => run('readwrite', s => { s.clear(); for (const [name, text] of list) s.put(text, name); }),
  clear: () => run('readwrite', s => { s.clear(); }),
};
