// 동기화: 노트 하나가 클라우드의 파일 하나(<id>.json). 삭제도 "삭제됨" 표시를 남겨 다른 기기에 전한다.
import { allNotes, allMeta, getNote, getMeta, putMeta, putNoteRaw, saveLocal, newId, loadSettings } from './store.js';
import { backend } from './cloud.js';
import { sendToNotion } from './notion.js';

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

const same = (a, b) => a.updatedAt === b.updatedAt && !!a.deleted === !!b.deleted && a.title === b.title && a.html === b.html && JSON.stringify(a.strokes) === JSON.stringify(b.strokes);
const valid = n => n && typeof n.id === 'string' && typeof n.updatedAt === 'number';

async function run() {
  let be;
  try { be = backend(); } catch (e) { emit({ state: 'error', message: e.message }); return; }
  if (!be) { emit({ state: 'off' }); return; }
  emit({ state: 'syncing' });
  try {
    await beforeSync();
    const changed = [];
    const remote = (await be.list()).filter(f => /^[a-z0-9]+\.json$/.test(f.name));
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
    const notes = await allNotes(), ups = [];
    for (const n of notes) {
      const m = await getMeta(n.id);
      if (m.lc !== m.slc) ups.push({ note: n, m, lc: m.lc, name: n.id + '.json', text: JSON.stringify(n), ref: m.ref || refs.get(n.id + '.json') || null });
    }
    const res = await be.putMany(ups);
    for (let i = 0; i < ups.length; i++) {
      const m = await getMeta(ups[i].note.id);   // 올리는 동안 또 고쳤으면 lc가 달라져 다음에 다시 올라간다.
      m.rev = res[i].rev; m.ref = res[i].ref; m.slc = ups[i].lc;
      await putMeta(m);
    }

    // 3) Notion 자동 전송 (이 기기에서 내용을 고친 노트만)
    const s = loadSettings();
    let notionErr = '';
    if (s.notion?.auto && s.notion.token && s.notion.parent) {
      for (const u of ups) {
        const n = u.note;
        if (n.deleted || n.notion?.at === n.updatedAt) continue;
        try { await sendToNotion(n.id); changed.push(n.id); } catch (e) { notionErr = e.message; }
      }
    }
    emit({ state: 'ok', at: Date.now(), changed, message: notionErr && 'Notion 전송 실패: ' + notionErr });
  } catch (e) {
    console.error(e);
    emit({ state: 'error', message: e.message || String(e) });
  }
}
