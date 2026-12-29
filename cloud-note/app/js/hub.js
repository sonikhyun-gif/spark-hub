// 통합검색(ai-search-hub) 연동, 규격 v1.
// 녹음이 클라우드에 다 올라가면 녹음한 휴대폰이 결과 파일 h-<전사 노트 id>.json 을 한 번 만들어 둔다.
// 통합검색이 녹음을 화자를 구분해 다시 받아쓰고 회의록을 만들어 그 파일을 채우면, 앱이 전사·회의록 노트에 옮겨 적는다.
// 노트 파일은 앱만 쓴다. 사람이 고친 글(by: 'user')은 덮지 않고, 덮기 전 글은 prevHtml 에 남겨 되돌릴 수 있게 한다.
import { allSummaries, getNote, saveLocal, addVersion, subsOf, newId } from './store.js';
import { recorder } from './bridge.js';
import { CHUNK } from './audio.js';

const SEEN = 'cloudnote.hub.seen', MADE = 'cloudnote.hub.made';
const load = k => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clock = sec => { const x = Math.max(0, Math.floor(sec)); return (x >= 3600 ? Math.floor(x / 3600) + ':' : '') + String(Math.floor(x % 3600 / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

// 원본 녹음 파일 전체의 sha256. 통합검색이 받은 조각을 이어 붙인 것이 원본과 같은지 확인하는 데 쓴다.
async function fileSha256(id, size) {
  const all = new Uint8Array(size);
  for (let off = 0; off < size; off += CHUNK) {
    const bin = atob(await recorder.read(id, off, Math.min(CHUNK, size - off)));
    if (off + bin.length > size) throw new Error('녹음 파일 크기가 다릅니다.');
    for (let j = 0; j < bin.length; j++) all[off + j] = bin.charCodeAt(j);
  }
  return hex(await crypto.subtle.digest('SHA-256', all));
}

// 서버가 준 전사를 전사 칸의 모양(줄 앞에 [시각])으로 만든다. 시각을 누르면 그 부분부터 들린다.
export function transcriptHtml(t) {
  if (t.turns?.length) return t.turns.map(u => `<div>[${clock(u.s)}] ${u.who ? esc(u.who) + ': ' : ''}${esc(u.x)}</div>`).join('');
  return String(t.text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => `<div>${esc(l)}</div>`).join('');
}
export function minutesHtml(m) {
  const out = [];
  let list = false;
  const close = () => { if (list) { out.push('</ul>'); list = false; } };
  for (const raw of String(m.markdown || '').split('\n')) {
    const l = raw.trim(); if (!l) continue;
    const h = l.match(/^#{1,4}\s*(.+)$/), li = l.match(/^[-*•]\s+(.+)$/), clean = s => esc(s.replace(/\*\*/g, ''));
    if (h) { close(); out.push(`<h2>${clean(h[1])}</h2>`); }
    else if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${clean(li[1])}</li>`); }
    else { close(); out.push(`<div>${clean(l)}</div>`); }
  }
  close();
  return out.join('');
}
const hasText = n => !!String(n.html || '').replace(/<[^>]*>/g, '').trim();
// 결과를 노트에 넣는다. 넣기 전 글은 버전 기록과 prevHtml 에 남긴다.
async function put(n, html, rev) {
  if (hasText(n)) { await addVersion(n); n.prevHtml = n.html; n.prevBy = n.by || 'device'; }
  n.html = html; n.by = 'hub'; n.hubRev = rev;
  if (n.rec) delete n.rec.why;
  await saveLocal(n);
}

/** 동기화 한 차례에서 부른다. { changed: [노트 id], note: 알릴 말 } */
export async function hubSync(be, listing) {
  const changed = [];
  let note = '';
  const far = new Map(listing.filter(f => /^h-[a-z0-9]+\.json$/.test(f.name)).map(f => [f.name, f]));

  // 1) 이 휴대폰이 녹음해 다 올린 것: sha256 을 적고 결과 파일을 만들어 둔다(한 번만).
  if (recorder) {
    const made = load(MADE);
    for (const s of allSummaries()) {
      if (s.deleted || s.kind !== 'transcript' || !s.rec?.id || !s.rec.parts) continue;
      const name = `h-${s.id}.json`;
      if (s.rec.sha256 && (far.has(name) || made[s.id])) continue;
      const f = await recorder.file(s.rec.id).catch(() => null);
      if (!f || f.size !== s.rec.size) continue;   // 이 기기에서 녹음한 것이 아니다
      if (!s.rec.sha256) {
        const sha256 = await fileSha256(s.rec.id, f.size);
        const n = await getNote(s.id);
        if (!n?.rec || n.deleted) continue;
        n.rec = { ...n.rec, sha256 }; await saveLocal(n, { touch: false }); changed.push(n.id);
      }
      if (!far.has(name) && !made[s.id]) {
        await be.putMany([{ name, text: JSON.stringify({ v: 1, note: s.id }), ref: null }]);
        made[s.id] = Date.now(); save(MADE, made);
      }
    }
  }

  // 2) 통합검색이 채운 결과를 전사·회의록 노트에 옮긴다.
  const seen = load(SEEN), todo = [...far.values()].filter(f => seen[f.name] !== f.rev);
  if (!todo.length) return { changed, note };
  const texts = await be.getMany(todo);
  for (let i = 0; i < todo.length; i++) {
    let r = null;
    try { r = JSON.parse(texts[i]); } catch { continue; /* 쓰는 중일 수 있다. 다음 차례에 다시 본다 */ }
    seen[todo[i].name] = todo[i].rev;
    const id = todo[i].name.slice(2, -5);
    if (r?.v !== 1 || r.note !== id || r.state !== 'done' || typeof r.rev !== 'number') continue;
    const t = await getNote(id);
    if (!t || t.deleted || t.kind !== 'transcript' || !t.rec?.id || r.rec?.id !== t.rec.id) continue;
    if (r.rev <= (t.hubRev || 0)) continue;
    let did = false, kept = false;
    if (r.transcript && r.transcript.source !== 'app') {
      const html = transcriptHtml(r.transcript);
      if (!html) { /* 빈 결과는 넣지 않는다 */ }
      else if (t.by === 'user') kept = true;
      else { await put(t, html, r.rev); changed.push(t.id); did = true; }
    }
    if (r.minutes && r.minutes.source !== 'app') {
      const html = minutesHtml(r.minutes);
      const old = subsOf(t.parent).find(x => x.kind === 'minutes' && x.src === t.id), m = old && await getNote(old.id);
      if (!html) { /* 빈 결과는 넣지 않는다 */ }
      else if (m?.by === 'user') kept = true;
      else if (m) { await put(m, html, r.rev); changed.push(m.id); did = true; }
      else {
        const now = Date.now();
        const nm = { id: newId(), parent: t.parent, kind: 'minutes', title: '회의록 ' + (t.title || '').replace(/^전사\s*/, ''), html, strokes: [], createdAt: now, updatedAt: now, src: t.id, by: 'hub', hubRev: r.rev };
        await saveLocal(nm); changed.push(nm.id); did = true;
      }
    }
    if (kept || (!did && t.by === 'user')) {
      // 직접 고친 글은 그대로 둔다. 같은 결과를 다시 묻지 않게 판 번호만 적어 둔다.
      const cur = await getNote(id);
      if (cur && cur.by === 'user' && (cur.hubRev || 0) < r.rev) { cur.hubRev = r.rev; await saveLocal(cur, { touch: false }); changed.push(cur.id); }
      note = '서버가 다시 받아쓴 결과가 있지만, 직접 고친 글은 그대로 두었습니다.';
    } else if (did) note = '서버가 다시 받아쓴 전사와 회의록을 넣었습니다.';
  }
  save(SEEN, seen);
  return { changed, note };
}
