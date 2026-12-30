// 녹음 파일의 클라우드 동기화와 재생.
// 녹음 파일은 크기 때문에 1.5MB 조각으로 나눠 올린다(조각 하나가 클라우드의 글자 파일 하나: a-<녹음 id>-0000.dat, base64).
// 한 번에 조각 하나만 메모리에 올리고, 도중에 끊기면 올라간 조각은 두고 빠진 조각부터 이어 올린다.
// 다 올라가면 전사 노트의 rec 에 조각 수(parts)와 크기(size)를 적어, 다른 기기가 받을 수 있음을 알린다.
// 녹음한 휴대폰은 자기 파일로 재생하고, 그 밖의 기기는 「녹음 받기」를 눌렀을 때 조각을 받아 기기 저장소(cloudnote-audio)에 둔다.
import { backend } from './cloud.js';
import { recorder } from './bridge.js';

export const CHUNK = 1536 * 1024;   // 3의 배수라 조각마다 base64 가 딱 떨어진다
const b64len = n => 4 * Math.ceil(n / 3);
const partName = (id, i) => `a-${id}-${String(i).padStart(4, '0')}.dat`;
const partSize = (size, i) => Math.min(CHUNK, size - i * CHUNK);

let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('cloudnote-audio', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('parts', { keyPath: 'k' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('parts', mode), rq = fn(t.objectStore('parts'));
    t.oncomplete = () => res(rq?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
const range = id => IDBKeyRange.bound(id + ':', id + ':\uffff');

// 이 기기에서 휴대폰이 녹음한 파일 가운데 아직 클라우드에 다 올라가지 않은 것을 올린다. 한 번에 max 조각까지만 올리고 나머지는 다음 차례로 넘긴다.
// recs: [{ id: 전사 노트 id, rec: { id, size, parts } }] -> { left: 남은 조각이 있는지, updates: [{ id, rec }] 노트에 적을 값 }
export async function uploadAudio(be, listing, recs, max, onStep) {
  const out = { left: false, updates: [] };
  if (!recorder || !recs.length) return out;
  let liveId = null;
  try { const p = await recorder.poll(0); if (p.running) liveId = p.id; } catch { /* 녹음 기능이 없는 예전 앱 */ }
  const far = new Map(listing.map(f => [f.name, f]));
  let sent = 0;
  for (const n of recs) {
    const id = n.rec.id;
    if (id === liveId) continue;
    const f = await recorder.file(id);
    if (!f || !f.size) continue;   // 이 기기에서 녹음한 것이 아니다
    const parts = Math.ceil(f.size / CHUNK);
    if (n.rec.parts === parts && n.rec.size === f.size) continue;   // 다 올렸다고 적어 둔 것
    let missing = 0;
    for (let i = 0; i < parts; i++) {
      const name = partName(id, i), want = b64len(partSize(f.size, i)), there = far.get(name);
      // 크기를 아는 저장소에서는 덜 올라간 조각(도중에 끊긴 것)을 다시 올린다.
      if (there && (there.size == null || there.size === want)) continue;
      if (sent >= max) { missing++; continue; }
      onStep?.(`녹음 파일 올리는 중 ${i + 1}/${parts}`);
      const text = await recorder.read(id, i * CHUNK, partSize(f.size, i));
      if (text.length !== want) throw new Error('녹음 파일을 읽지 못했습니다.');
      await be.putMany([{ name, text, ref: there?.ref || null }]);
      sent++;
    }
    if (missing) out.left = true;
    else out.updates.push({ id: n.id, rec: { parts, size: f.size, mime: f.path.endsWith('.m4a') ? 'audio/mp4' : 'audio/aac' } });
  }
  return out;
}

// 이 기기에서 바로 틀 수 있으면 { url, native }. native 면 휴대폰이 녹음한 원본 파일이다.
export async function localAudio(rec) {
  if (recorder) { const f = await recorder.file(rec.id).catch(() => null); if (f) return { url: f.url, native: true }; }
  if (!rec.parts) return null;
  const got = await tx('readonly', s => s.getAll(range(rec.id))).catch(() => []);
  if (got.length !== rec.parts) return null;
  got.sort((a, b) => a.i - b.i);
  return { url: URL.createObjectURL(new Blob(got.map(p => p.buf), { type: rec.mime || 'audio/mp4' })), native: false };
}
// 클라우드에서 조각을 받아 기기에 둔다. 이미 받은 조각은 건너뛰므로 끊겨도 이어 받는다.
export async function downloadAudio(rec, onStep) {
  const be = backend();
  if (!be) throw new Error('클라우드가 연결돼 있지 않습니다.');
  if (!rec.parts) throw new Error('녹음 파일이 아직 클라우드에 올라오지 않았습니다.');
  const far = new Map((await be.list()).map(f => [f.name, f]));
  const have = new Set(await tx('readonly', s => s.getAllKeys(range(rec.id))));
  for (let i = 0; i < rec.parts; i++) {
    const k = `${rec.id}:${String(i).padStart(4, '0')}`;
    if (have.has(k)) continue;
    onStep?.(i + 1, rec.parts);
    const f = far.get(partName(rec.id, i));
    if (!f) throw new Error('녹음 파일의 일부가 아직 클라우드에 없습니다. 녹음한 휴대폰에서 동기화가 끝난 뒤 다시 해 주세요.');
    const [text] = await be.getMany([f]);
    if (!text || text.length !== b64len(partSize(rec.size, i))) throw new Error('녹음 파일을 받지 못했습니다. 다시 해 주세요.');
    const bin = atob(text), buf = new Uint8Array(bin.length);
    for (let j = 0; j < bin.length; j++) buf[j] = bin.charCodeAt(j);
    await tx('readwrite', s => s.put({ k, i, buf: buf.buffer }));
  }
  return localAudio(rec);
}
export const dropAudio = id => tx('readwrite', s => s.delete(range(id))).catch(() => {});
