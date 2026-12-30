// 동기화: 노트 하나가 클라우드의 파일 하나(<id>.json). 삭제도 "삭제됨" 표시를 남겨 다른 기기에 전한다.
import { allMeta, allSummaries, getNote, getMeta, putMeta, putNoteRaw, saveLocal, newId, loadSettings, allFileIds, getFile, putFile } from './store.js';
import { backend } from './cloud.js';
import { sendToNotion } from './notion.js';
import { uploadAudio } from './audio.js';
import { hubSync } from './hub.js';
import { recorder } from './bridge.js';

const listeners = new Set();
export const onSync = fn => listeners.add(fn);
const emit = ev => listeners.forEach(fn => fn(ev));

let running = null, again = false, timer = 0;
export let beforeSync = async () => {};
export const setBeforeSync = fn => { beforeSync = fn; };

export function scheduleSync(ms = 4000) { clearTimeout(timer); timer = setTimeout(syncNow, ms); }
export function syncNow() {
  clearTimeout(timer);
  if (running) { again = true; return running; }
  running = run().finally(() => { running = null; if (again) { again = false; scheduleSync(1000); } });
  return running;
}

// 내용이 같은지: Notion 전송 기록만 빼고 통째로 견준다.
const strip = n => JSON.stringify({ ...n, notion: undefined });
const same = (a, b) => strip(a) === strip(b);
const valid = n => n && typeof n.id === 'string' && typeof n.updatedAt === 'number';

async function run() {
  let be;
  try { be = backend(); } catch (e) { emit({ state: 'error', message: e.message }); return; }
  if (!be) { emit({ state: 'off' }); return; }
  emit({ state: 'syncing' });
  if (document.hidden) recorder?.hold?.();   // 화면이 꺼져 있어도 끝까지 올리게 붙든다
  try {
    await beforeSync();
    const changed = [];
    const listing = await be.list();
    const remote = listing.filter(f => /^[a-z0-9]+\.json$/.test(f.name));
    const metas = new Map((await allMeta()).map(m => [m.id, m]));

    // 1) 클라우드에서 바뀐 것 받기
    const toGet = remote.filter(f => metas.get(f.name.slice(0, -5))?.rev !== f.rev);
    const texts = await be.getMany(toGet);
    for (let i = 0; i < toGet.length; i++) {
      let rn = null;
      try { rn = JSON.parse(texts[i]); } catch { /* 다른 기기가 쓰는 중일 수 있다. 다음 차례에 다시 받는다. */ }
      const id = toGet[i].name.slice(0, -5);
      if (!valid(rn) || rn.id !== id) continue;
      const local = await getNote(id), m = await getMeta(id);
      m.rev = toGet[i].rev; m.ref = toGet[i].ref;
      const dirty = local && m.lc !== m.slc;
      if (!dirty || same(local, rn)) {
        await putNoteRaw(rn); m.slc = m.lc; changed.push(id);
      } else {
        // 양쪽에서 같은 노트를 고쳤다. 최신 것을 남기고 밀린 쪽은 사본으로 살린다.
        const [win, lose] = rn.updatedAt >= local.updatedAt ? [rn, local] : [local, rn];
        if (!lose.deleted) {
          const copy = { ...lose, id: newId(), title: (lose.title || '제목 없음') + ' (충돌 사본)', notion: undefined };
          await saveLocal(copy, { touch: false }); changed.push(copy.id);
        }
        if (win === rn) { await putNoteRaw(rn); m.slc = m.lc; changed.push(id); }
      }
      await putMeta(m);
    }

    // 2) 이 기기에서 바뀐 것 올리기
    const refs = new Map(remote.map(f => [f.name, f.ref]));
    // 바뀐 노트만 읽는다 (변경 횟수는 작은 표에 따로 있어, 노트 전체를 읽지 않고도 안다).
    const ups = [];
    for (const m of await allMeta()) {
      if (m.lc === m.slc) continue;
      const n = await getNote(m.id);
      if (n) ups.push({ note: n, m, lc: m.lc, name: n.id + '.json', text: JSON.stringify(n), ref: m.ref || refs.get(n.id + '.json') || null });
    }
    const res = await be.putMany(ups);
    for (let i = 0; i < ups.length; i++) {
      const m = await getMeta(ups[i].note.id);   // 올리는 동안 또 고쳤으면 lc가 달라져 다음에 다시 올라간다.
      m.rev = res[i].rev; m.ref = res[i].ref; m.slc = ups[i].lc;
      await putMeta(m);
    }

    // 2-1) 첨부(사진·PDF 쪽·파일): 한 번 올리면 바뀌지 않으므로, 없는 쪽에만 채운다.
    const need = new Set();
    for (const n of allSummaries()) if (!n.deleted) for (const id of n.files) need.add(id);
    const have = new Set(await allFileIds());
    const far = new Map(listing.filter(f => /^f-[a-z0-9]+\.dat$/.test(f.name)).map(f => [f.name.slice(2, -4), f]));
    let gotFiles = false;
    for (const id of need) {
      if (have.has(id) && !far.has(id)) await be.putMany([{ name: `f-${id}.dat`, text: JSON.stringify(await getFile(id)), ref: null }]);
      else if (!have.has(id) && far.has(id)) {
        const [t] = await be.getMany([far.get(id)]);
        try { const f = JSON.parse(t); if (f?.id === id && typeof f.data === 'string' && f.data.startsWith('data:')) { await putFile(f); gotFiles = true; } } catch { /* 올리는 중인 파일. 다음에 다시 받는다. */ }
      }
    }

    // 2-2) 녹음 파일: 이 휴대폰이 녹음한 것을 조각으로 나눠 올린다. 크니까 한 차례에 몇 조각씩만 올리고 이어 간다.
    let audioErr = '';
    try {
      const a = await uploadAudio(be, listing, allSummaries().filter(n => !n.deleted && n.rec?.id), 6, message => emit({ state: 'syncing', message }));
      for (const u of a.updates) {
        const n = await getNote(u.id);
        if (n?.rec) { n.rec = { ...n.rec, ...u.rec }; await saveLocal(n, { touch: false }); changed.push(n.id); }
      }
      if (a.left || a.updates.length) again = true;   // 남은 조각, 또는 방금 적은 조각 수를 곧 이어서 올린다
    } catch (e) { audioErr = e.message || String(e); }

    // 2-3) 통합검색 연동: 결과 파일을 만들어 두고, 채워진 결과를 전사·회의록에 옮긴다.
    let hubNote = '';
    try {
      const h = await hubSync(be, listing);
      if (h.changed.length) { changed.push(...h.changed); again = true; }
      hubNote = h.note;
    } catch (e) { console.error(e); }

    // 3) Notion 자동 전송 (이 기기에서 내용을 고친 노트만)
    const s = loadSettings();
    let notionErr = '';
    if (s.notion?.auto && s.notion.token && s.notion.parent) {
      for (const u of ups) {
        const n = u.note;
        if (n.deleted || n.trashed || n.locked || n.parent || n.notion?.at === n.updatedAt) continue;   // 딸린 노트(전사·회의록)는 따로 보내지 않는다
        try { await sendToNotion(n.id); changed.push(n.id); } catch (e) { notionErr = e.message; }
      }
    }
    emit({ state: 'ok', at: Date.now(), changed, more: again, files: gotFiles, message: notionErr ? 'Notion 전송 실패: ' + notionErr : audioErr ? '녹음 파일을 올리지 못했습니다(다음 동기화 때 이어서 올립니다): ' + audioErr : hubNote });
  } catch (e) {
    console.error(e);
    emit({ state: 'error', message: e.message || String(e) });
  }
}
