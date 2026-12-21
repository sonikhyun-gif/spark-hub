// 기기 안 저장소: 노트는 IndexedDB, 설정은 localStorage.
let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('cloudnote', 2);
    r.onupgradeneeded = () => {
      const d = r.result, has = n => d.objectStoreNames.contains(n);
      if (!has('notes')) d.createObjectStore('notes', { keyPath: 'id' });
      if (!has('meta')) d.createObjectStore('meta', { keyPath: 'id' });
      if (!has('versions')) d.createObjectStore('versions', { keyPath: 'k' });   // 이전 상태 기록 (이 기기에만)
      if (!has('files')) d.createObjectStore('files', { keyPath: 'id' });        // 사진·PDF 쪽 등 첨부
    };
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

// 버전 기록: 노트마다 최근 20개까지, 이 기기에만 둔다.
const vRange = id => IDBKeyRange.bound(id + ':', id + ':\uffff');
export const listVersions = async id => (await tx('versions', 'readonly', s => s.getAll(vRange(id)))).reverse();
export async function addVersion(note) {
  await tx('versions', 'readwrite', s => s.put({ k: note.id + ':' + String(Date.now()).padStart(15, '0'), at: Date.now(), note }));
  const keys = await tx('versions', 'readonly', s => s.getAllKeys(vRange(note.id)));
  for (const k of keys.slice(0, Math.max(0, keys.length - 20))) await tx('versions', 'readwrite', s => s.delete(k));
}
export const dropVersions = id => tx('versions', 'readwrite', s => s.delete(vRange(id)));
export const getFile = id => tx('files', 'readonly', s => s.get(id));
export const putFile = f => tx('files', 'readwrite', s => s.put(f));
export const allFileIds = () => tx('files', 'readonly', s => s.getAllKeys());

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const KEY = 'cloudnote-settings';
export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
export function saveSettings(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
