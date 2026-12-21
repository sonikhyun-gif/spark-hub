// 기기 안 저장소: 노트는 IndexedDB, 설정은 localStorage.
let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('cloudnote', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('notes', { keyPath: 'id' }); r.result.createObjectStore('meta', { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const rq = fn(t.objectStore(store));
    t.oncomplete = () => res(rq?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
export const getNote = id => tx('notes', 'readonly', s => s.get(id));
export const allNotes = () => tx('notes', 'readonly', s => s.getAll());
export const putNoteRaw = n => tx('notes', 'readwrite', s => s.put(n));
export const getMeta = async id => (await tx('meta', 'readonly', s => s.get(id))) || { id, lc: 0, slc: -1, rev: null, ref: null };
export const allMeta = () => tx('meta', 'readonly', s => s.getAll());
export const putMeta = m => tx('meta', 'readwrite', s => s.put(m));

// 사용자가 고친 내용을 저장한다. lc(로컬 변경 횟수)가 slc(동기화된 횟수)와 다르면 올릴 것이 있다는 뜻.
export async function saveLocal(note, { touch = true } = {}) {
  if (touch) note.updatedAt = Date.now();
  await putNoteRaw(note);
  const m = await getMeta(note.id);
  m.lc++;
  await putMeta(m);
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const KEY = 'cloudnote-settings';
export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
export function saveSettings(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
