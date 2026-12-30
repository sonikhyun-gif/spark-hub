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
export const getMeta = async id => (await tx('meta', 'readonly', s => s.get(id))) || { id, lc: 0, slc: -1, rev: null, ref: null };
export const allMeta = () => tx('meta', 'readonly', s => s.getAll());
// 동기화가 받은 노트를 그대로 넣는다. 바로 뒤에 putMeta 가 따라온다.
export async function putNoteRaw(n) {
  await tx('notes', 'readwrite', s => s.put(n));
  await setSummary(n, summaries.get(n.id));
}
export async function putMeta(m) {
  await tx('meta', 'readwrite', s => s.put(m));
  const e = summaries.get(m.id);
  if (e && (e.lc !== m.lc || e.rev !== m.rev)) { e.lc = m.lc; e.rev = m.rev; await idxPut('idx', e); }
}

// 사용자가 고친 내용을 저장한다. lc(로컬 변경 횟수)가 slc(동기화된 횟수)와 다르면 올릴 것이 있다는 뜻.
// 노트와 변경 횟수를 한 번의 거래로 적는다.
export async function saveLocal(note, { touch = true } = {}) {
  if (touch) note.updatedAt = Date.now();
  const d = await db();
  const m = await new Promise((res, rej) => {
    const t = d.transaction(['notes', 'meta'], 'readwrite'), M = t.objectStore('meta');
    let m;
    t.objectStore('notes').put(note);
    M.get(note.id).onsuccess = e => { m = e.target.result || { id: note.id, lc: 0, slc: -1, rev: null, ref: null }; m.lc++; M.put(m); };
    t.oncomplete = () => res(m);
    t.onerror = t.onabort = () => rej(t.error);
  });
  await setSummary(note, m);
}

// ---------- 목록용 요약 ----------
// 목록·검색·동기화는 노트 전체(필기 포함)가 아니라 요약만 본다. 요약은 따로 둔 저장소(cloudnote-idx)에 적어 두고
// 앱을 켤 때 그것만 읽는다. 요약에 적힌 lc·rev 가 노트의 것과 다르면(예전 버전이 고쳤거나 도중에 꺼진 경우) 그 노트만 다시 읽어 고친다.
const toPlain = html => new DOMParser().parseFromString((html || '').replace(/<\/?(div|p|h[1-3]|li|blockquote|hr)[^>]*>|<br\s*\/?>/gi, '\n'), 'text/html').body.textContent.trim();
export const plain = n => toPlain(n.html);
// 노트가 쓰는 첨부 id 목록
export function fileIds(note) {
  const ids = new Set((note.pages || []).map(p => p.f));
  for (const m of (note.html || '').matchAll(/data-f="([a-z0-9]+)"/g)) ids.add(m[1]);
  return [...ids];
}
const SUMMARY_V = 3;   // 요약 모양이 바뀌면 올린다. 다르면 다시 만든다.
function summarize(n, m) {
  const body = toPlain(n.html), lines = body.split('\n').filter(Boolean), strokes = n.strokes || [];
  // 검색은 제목, 본문, 폴더, 태그, 글자로 바꿔 둔 손글씨까지 본다. 잠긴 노트는 검색되지 않는다.
  const hay = n.locked ? '' : [n.title, body, n.folder, (n.tags || []).join(' '), n.inkText, ...strokes.filter(x => x.t === 'tx').map(x => x.text)].filter(Boolean).join('\n').toLowerCase();
  return { id: n.id, v: SUMMARY_V, lc: m?.lc ?? 0, rev: m?.rev ?? null, updatedAt: n.updatedAt, createdAt: n.createdAt, deleted: n.deleted, trashed: n.trashed, fav: n.fav, locked: n.locked,
    title: n.title, folder: n.folder, tags: n.tags, parent: n.parent, kind: n.kind, src: n.src, rec: n.rec?.id ? { id: n.rec.id, size: n.rec.size, parts: n.rec.parts, sha256: n.rec.sha256 } : undefined, by: n.by, l0: lines[0], l1: lines[1], hasInk: strokes.length > 0, hay, files: n.deleted ? [] : fileIds(n) };
}
const summaries = new Map();
let idbp;
function idxDb() {
  return idbp ||= new Promise(res => {
    try {
      const r = indexedDB.open('cloudnote-idx', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('idx', { keyPath: 'id' }); r.result.createObjectStore('thumbs', { keyPath: 'id' }); };
      r.onsuccess = () => res(r.result);
      r.onerror = r.onblocked = () => res(null);   // 못 열면 요약을 켤 때마다 새로 만든다 (느릴 뿐 동작은 같다).
    } catch { res(null); }
  });
}
async function idxTx(store, mode, fn) {
  const d = await idxDb();
  if (!d) return undefined;
  return new Promise(res => {
    try {
      const t = d.transaction(store, mode), rq = fn(t.objectStore(store));
      t.oncomplete = () => res(rq?.result);
      t.onerror = t.onabort = () => res(undefined);
    } catch { res(undefined); }
  });
}
const idxPut = (store, v) => idxTx(store, 'readwrite', s => s.put(v));
async function setSummary(n, m) {
  const e = summarize(n, m);
  summaries.set(n.id, e);
  await idxPut('idx', e);
}
// 딸린 노트(전사, 회의록): parent 에 원래 노트의 id 가 적힌 노트. 목록에는 나오지 않고 원래 노트 안에서만 연다.
export const subsOf = id => [...summaries.values()].filter(e => e.parent === id && !e.deleted).sort((a, b) => a.createdAt - b.createdAt);
// 앱을 켤 때 한 번: 적어 둔 요약을 읽고, 노트와 어긋난 것만 다시 만든다.
export async function loadSummaries() {
  const [saved, metas, keys] = await Promise.all([idxTx('idx', 'readonly', s => s.getAll()), allMeta(), tx('notes', 'readonly', s => s.getAllKeys())]);
  const old = new Map((saved || []).map(e => [e.id, e])), meta = new Map(metas.map(m => [m.id, m])), stale = [];
  summaries.clear();
  for (const id of keys) {
    const e = old.get(id), m = meta.get(id);
    if (e && e.v === SUMMARY_V && e.lc === (m?.lc ?? 0) && e.rev === (m?.rev ?? null)) summaries.set(id, e); else stale.push(id);
    old.delete(id);
  }
  // 어긋난 노트는 조금씩 나눠 읽어, 한꺼번에 메모리에 올리지 않는다.
  for (let i = 0; i < stale.length; i += 20) {
    const part = stale.slice(i, i + 20), d = await db();
    const got = await new Promise((res, rej) => {
      const t = d.transaction('notes', 'readonly'), s = t.objectStore('notes'), out = [];
      for (const id of part) s.get(id).onsuccess = e => { if (e.target.result) out.push(e.target.result); };
      t.oncomplete = () => res(out); t.onerror = t.onabort = () => rej(t.error);
    });
    const made = got.map(n => summarize(n, meta.get(n.id)));
    for (const e of made) summaries.set(e.id, e);
    await idxTx('idx', 'readwrite', s => { for (const e of made) s.put(e); });
  }
  // 없어진 노트의 요약과 썸네일은 치운다.
  if (old.size) { await idxTx('idx', 'readwrite', s => { for (const id of old.keys()) s.delete(id); }); await idxTx('thumbs', 'readwrite', s => { for (const id of old.keys()) s.delete(id); }); }
}
export const allSummaries = () => [...summaries.values()];
// 썸네일: 한 번 그린 그림을 적어 두고 노트가 바뀔 때까지 다시 쓴다. { id, k, url }
export const getThumb = id => idxTx('thumbs', 'readonly', s => s.get(id));
export const putThumb = t => idxPut('thumbs', t);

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
