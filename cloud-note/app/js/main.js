import { getNote, getFile, saveLocal, newId, loadSettings, saveSettings, listVersions, addVersion, dropVersions, loadSummaries, allSummaries, subsOf, plain, getThumb, putThumb } from './store.js';
import { Ink, PAGE_W, COLOR_ROWS, HL_COLORS, TOOLS, TOOL_ICONS, TEXT_FONT, inkBottom, drawStroke, sampleStroke } from './ink.js';
import { onSync, syncNow, scheduleSync, setBeforeSync } from './sync.js';
import { driveBegin, drivePoll, driveLoginMobile, driveLoginPc, driveConnected, driveDisconnect, builtinClient, sftpRun } from './cloud.js';
import { sendToNotion, notionTest } from './notion.js';
import { platform, openUrl, update, inkText, shareText, recorder, fixKey } from './bridge.js';
import { ZoomPad } from './zoom.js';
import { picking, pickFile, addImage, addAttachment, importPdf, hydrate, saveAttachment, exportImage, printNote, renderNote } from './files.js';
import { handAvailable, handReady, recognize, inkSig, groupLines } from './hand.js';
import { fixStart, reportError, noteError, fixFlush, userReport, userReportDraft } from './fix.js';
import { localAudio, downloadAudio, dropAudio } from './audio.js';
import { tipsTick, tipsReset } from './tips.js';
import { TASKS, AI_URL, runAi, sparkCheck, phoneAiStatus, todoLines, readHandImage, makeMinutes, sealAiToken, aiTokenSaved } from './ai.js';

const $ = s => document.querySelector(s);
const app = $('#app'), list = $('#list'), titleEl = $('#title'), text = $('#text'), scroll = $('#scroll'), wrap = $('#wrap'), paper = $('#paper');
let notes = [], cur = null, dirty = false, saveTimer = 0, mode = 'text';

// ---------- 작은 도구들 ----------
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
// 고른 버튼을 돌려준다: 'ok', 'alt'(가운데 버튼, altLabel을 줬을 때만), 그 밖은 취소.
function choiceBox(msg, okLabel = '확인', altLabel = '') {
  const d = $('#dlg-confirm'), alt = $('#confirm-alt');
  $('#confirm-msg').textContent = msg; $('#confirm-ok').textContent = okLabel;
  alt.textContent = altLabel; alt.hidden = !altLabel;
  d.returnValue = ''; d.showModal();
  return new Promise(r => d.addEventListener('close', () => r(d.returnValue), { once: true }));
}
const confirmBox = async (msg, okLabel) => await choiceBox(msg, okLabel) === 'ok';
// 클라우드에서 온 내용도 화면에 넣으므로 허용한 태그만 남긴다.
const OK = new Set(['DIV', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'SPAN', 'BLOCKQUOTE', 'HR', 'FONT', 'IMG', 'A']);
// 서식은 정해 둔 속성만, 값에 주소나 스크립트가 끼어들 수 없는 모양일 때만 남긴다.
const STYLE_OK = ['width', 'color', 'background-color', 'font-size', 'font-family', 'text-align', 'font-weight', 'font-style', 'text-decoration-line', 'margin-left'];
const STYLE_VAL = /^[#\w\s.,%()'"-]{1,120}$/;
function keepFormat(from, to) {
  for (const k of STYLE_OK) {
    const v = from.style.getPropertyValue(k);
    if (v && STYLE_VAL.test(v) && !/url|expression|var\(/i.test(v)) to.style.setProperty(k, v);
  }
  if (from.tagName === 'UL' && from.classList.contains('check')) to.className = 'check';
  if (from.tagName === 'LI' && from.classList.contains('done')) to.className = 'done';
}
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'TEMPLATE', 'SVG', 'MATH']);
function sanitize(html) {
  const src = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html').body;
  const out = document.createDocumentFragment();
  (function walk(n, to) {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) to.append(c.nodeValue);
      else if (c.nodeType === 1) {
        const t = c.tagName.toUpperCase();
        if (DROP.has(t)) continue;
        // 그림과 첨부는 이 앱이 넣은 것(data-f로 기기 저장소의 파일을 가리키는 것)만 남긴다.
        if (t === 'IMG' || t === 'A') {
          if (!/^[a-z0-9]+$/.test(c.dataset.f || '')) { if (t === 'A') walk(c, to); continue; }
          const el = to.appendChild(document.createElement(t)); el.dataset.f = c.dataset.f; keepFormat(c, el);
          if (t === 'A') { el.className = 'file'; el.contentEditable = 'false'; el.textContent = c.textContent; }
          continue;
        }
        if (OK.has(t)) { const el = to.appendChild(document.createElement(t === 'FONT' ? 'SPAN' : t)); keepFormat(c, el); walk(c, el); } else walk(c, to);
      }
    }
  })(src, out);
  return out;
}
// 날짜 표시 틀은 한 번 만들어 두고 다시 쓴다 (목록을 그릴 때마다 노트 수만큼 부른다).
const fmtTime = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit' }), fmtDay = new Intl.DateTimeFormat('ko-KR', { month: 'short', day: 'numeric' });
const fmtDate = (t, today = new Date().toDateString()) => { const d = new Date(t); return d.toDateString() === today ? fmtTime.format(d) : fmtDay.format(d); };
const narrow = () => matchMedia('(max-width:720px)').matches;

// ---------- 노트 목록 ----------
// notes 는 노트 전체가 아니라 목록용 요약이다 (제목, 첫 줄, 폴더, 태그, 검색용 글 등). 전체가 필요하면 getNote 로 읽는다.
async function loadList() {
  // 딸린 노트(전사·회의록)는 목록에 내지 않는다. 원래 노트가 완전히 지워졌으면 함께 지운다.
  const every = allSummaries(), gone = new Set(every.filter(n => n.deleted).map(n => n.id));
  for (const n of every) if (n.parent && !n.deleted && gone.has(n.parent)) await purge(n);
  const top = () => allSummaries().filter(n => !n.deleted && !n.parent);
  const all = top();
  // 휴지통에 넣은 지 30일이 지난 노트는 완전히 지운다.
  let purged = false;
  for (const n of all) if (n.trashed && Date.now() - n.trashed > TRASH_DAYS * 864e5) { await purge(n); purged = true; }
  notes = (purged ? top() : all).sort((a, b) => b.updatedAt - a.updatedAt);
  renderViews(); renderList();
}
const TRASH_DAYS = 30;
// 완전 삭제: 내용은 비우고 "지워졌다"는 표시만 남겨 다른 기기에서도 지워지게 한다.
async function purge(n) {
  for (const c of subsOf(n.id)) await purge(c);
  if (n.rec?.id) { dropAudio(n.rec.id); recorder?.remove(n.rec.id).catch(() => {}); }
  await saveLocal({ id: n.id, deleted: true, title: '', html: '', strokes: [], createdAt: n.createdAt, updatedAt: Date.now() }, { touch: false });
  await dropVersions(n.id);
  scheduleSync(500);
}
// 보기 고르기: 모든 노트, 즐겨찾기, 폴더별, 태그별, 휴지통
let view = 'all', viewsSig = '';
function renderViews() {
  const live = notes.filter(n => !n.trashed), sel = $('#view');
  const folders = [...new Set(live.map(n => n.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  const tags = [...new Set(live.flatMap(n => n.tags || []))].sort((a, b) => a.localeCompare(b, 'ko'));
  const opts = [['all', `모든 노트 (${live.length})`], ['fav', '★ 즐겨찾기'], ...folders.map(f => ['f:' + f, '📁 ' + f]), ...tags.map(t => ['t:' + t, '# ' + t]), ['trash', `🗑 휴지통 (${notes.length - live.length})`]];
  if (!opts.some(o => o[0] === view)) view = 'all';
  // 보기 목록이 그대로면 다시 만들지 않는다.
  const sig = JSON.stringify(opts);
  if (sig === viewsSig) { sel.value = view; return; }
  viewsSig = sig;
  sel.replaceChildren(...opts.map(([v, label]) => { const o = document.createElement('option'); o.value = v; o.textContent = label; return o; }));
  sel.value = view;
  $('#folder-list').replaceChildren(...folders.map(f => { const o = document.createElement('option'); o.value = f; return o; }));
}
const inView = n => view === 'trash' ? !!n.trashed : !n.trashed && (view === 'all' || (view === 'fav' && n.fav) || (view[1] === ':' && (view[0] === 'f' ? n.folder === view.slice(2) : (n.tags || []).includes(view.slice(2)))));
// 목록 보기 방식: 줄 목록 또는 썸네일(노트 윗부분을 작게 그린 카드).
let listMode = loadSettings().listMode === 'grid' ? 'grid' : 'rows';
const THUMB_W = 240, THUMB_H = 300, THUMB_SCALE = THUMB_W / PAGE_W;
const THUMB_V = 1;   // 썸네일 그리는 방법이 바뀌면 올린다. 적어 둔 그림을 다시 그리게 된다.
function drawThumb(n) {
  const c = document.createElement('canvas'); c.width = THUMB_W; c.height = THUMB_H;
  const ctx = c.getContext('2d'), bg = /^#[0-9a-f]{6}$/i.test(n.bg?.c || '') ? n.bg.c : '#ffffff', dark = isDark(bg);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, THUMB_W, THUMB_H);
  if (n.locked) { ctx.font = '64px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('🔒', THUMB_W / 2, THUMB_H / 2); }
  else {
    ctx.setTransform(THUMB_SCALE, 0, 0, THUMB_SCALE, 0, 0);
    // 글자는 줄 단위로 간단히 그린다 (서식은 생략).
    ctx.fillStyle = dark ? '#f3f1ea' : '#1d1c1a'; ctx.font = '16px system-ui,"Malgun Gothic",sans-serif'; ctx.textBaseline = 'top';
    let y = 22 + (n.pages || []).reduce((h, pg) => h + pg.h + 8, 0);
    const maxW = PAGE_W - 52, bottom = THUMB_H / THUMB_SCALE;
    for (const line of plain(n).split('\n')) {
      if (y > bottom) break;
      let rest = line || ' ';
      while (rest && y <= bottom) {
        let k2 = rest.length;
        while (k2 > 1 && ctx.measureText(rest.slice(0, k2)).width > maxW) k2 = Math.ceil(k2 * 0.8) - (k2 < 6 ? 1 : 0);
        ctx.fillText(rest.slice(0, k2), 26, y); rest = rest.slice(k2); y += 25.6;
      }
    }
    if (!dark) ctx.globalCompositeOperation = 'multiply';
    for (const st of n.strokes || []) { if (st.p[1] < bottom + 40) try { drawStroke(ctx, st); } catch { /* 그리지 못한 획은 건너뛴다 */ } }
  }
  try { return c.toDataURL('image/webp', 0.8); } catch { return ''; /* 빈 썸네일로 둔다 */ }
}
// 썸네일은 한 번 그리면 기기에 적어 두고, 노트가 바뀔 때까지 다시 쓴다. 최근 것은 메모리에도 둔다.
const thumbMem = new Map();   // id -> [표식, 그림 주소]
async function thumbFor(n) {
  const k = THUMB_V + ':' + n.updatedAt + ':' + (n.locked ? 1 : 0), m = thumbMem.get(n.id);
  if (m && m[0] === k) return m[1];
  let url = '';
  const saved = await getThumb(n.id);
  if (saved?.k === k) url = saved.url;
  else {
    const full = await getNote(n.id);
    if (full) { url = drawThumb(full); if (url) putThumb({ id: n.id, k, url }); }
  }
  thumbMem.delete(n.id); thumbMem.set(n.id, [k, url]);
  if (thumbMem.size > 300) thumbMem.delete(thumbMem.keys().next().value);
  return url;
}
// 화면에 들어온 카드만, 한 번에 하나씩 그린다 (여러 장을 한꺼번에 그리면 화면이 멈칫한다).
const thumbQueue = [];
let thumbBusy = false;
async function thumbPump() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const im = thumbQueue.shift(), li = im.closest('li');
    if (!im.isConnected || im.dataset.ok) continue;
    const n = notes.find(x => x.id === li?.dataset.id);
    if (!n) continue;
    try { const url = await thumbFor(n); if (im.isConnected && li.dataset.id === n.id) { if (url) im.src = url; im.dataset.ok = 1; } } catch { /* 다음에 다시 그린다 */ }
    await new Promise(r => setTimeout(r));
  }
  thumbBusy = false;
}
const thumbSeen = new IntersectionObserver(es => {
  for (const e of es) {
    if (!e.isIntersecting) continue;
    thumbSeen.unobserve(e.target);
    thumbQueue.push(e.target);
  }
  thumbPump();
}, { root: list, rootMargin: '300px' });
function setListMode(m) {
  listMode = m; list.classList.toggle('grid', m === 'grid');
  const b = $('#btn-list-mode'); b.textContent = m === 'grid' ? '☰' : '▦'; b.title = m === 'grid' ? '목록으로 보기' : '썸네일로 보기'; b.setAttribute('aria-label', b.title);
}
$('#btn-list-mode').addEventListener('click', () => {
  setListMode(listMode === 'grid' ? 'rows' : 'grid');
  const st = loadSettings(); st.listMode = listMode; saveSettings(st);
  renderList();
});
setListMode(listMode);
// 카드(줄)는 노트마다 하나씩 만들어 두고, 보이는 내용이 바뀐 것만 새로 만든다.
const rows = new Map();   // id -> { key, li }
function rowFor(n, today) {
  const date = fmtDate(n.updatedAt, today);
  const key = [listMode, n.updatedAt, date, n.fav ? 1 : 0, n.locked ? 1 : 0, n.hasInk ? 1 : 0, n.title, n.l0, n.l1, n.folder, (n.tags || []).join('\u0001')].join('\u0002');
  let r = rows.get(n.id);
  if (r?.key === key) return r.li;
  const li = document.createElement('li'); li.dataset.id = n.id;
  if (listMode === 'grid') { const im = document.createElement('img'); im.className = 'thumb'; im.alt = ''; im.width = THUMB_W; im.height = THUMB_H; li.append(im); }
  const t = document.createElement('div'); t.className = 't';
  if (n.fav) { const st = document.createElement('span'); st.className = 'star'; st.textContent = '★'; t.append(st); }
  t.append(n.locked ? '🔒 잠긴 노트' : n.title || n.l0 || (n.hasInk ? '손글씨 노트' : '새 노트'));
  const s = document.createElement('div'); s.className = 's';
  const d = document.createElement('span'); d.textContent = date;
  const p = document.createElement('span'); p.textContent = n.locked ? '' : (n.title ? n.l0 : n.l1) || (n.hasInk ? '✎ 손글씨' : '');
  s.append(d, p); li.append(t, s);
  const meta = [n.folder && '📁 ' + n.folder, ...(n.tags || []).map(x => '#' + x)].filter(Boolean).join('  ');
  if (meta) { const m = document.createElement('div'); m.className = 'tags'; m.textContent = meta; li.append(m); }
  rows.set(n.id, { key, li });
  return li;
}
function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  thumbSeen.disconnect(); thumbQueue.length = 0;
  // 검색할 때는 폴더를 가리지 않고 (휴지통만 따로) 전체에서 찾는다.
  const shown = notes.filter(n => q ? (view === 'trash') === !!n.trashed && n.hay.includes(q) : inView(n));
  if (!shown.length) {
    const li = document.createElement('li'); li.className = 'none';
    li.textContent = q ? '찾는 노트가 없습니다.' : view === 'trash' ? '휴지통이 비어 있습니다.' : '아직 노트가 없습니다.';
    list.replaceChildren(li); return;
  }
  const today = new Date().toDateString(), els = shown.map(n => rowFor(n, today));
  for (const li of els) li.classList.toggle('sel', cur?.id === li.dataset.id);
  // 순서와 구성이 그대로면 손대지 않는다.
  if (els.length !== list.children.length || els.some((li, i) => li !== list.children[i])) list.replaceChildren(...els);
  if (listMode === 'grid') for (const li of els) { const im = li.firstChild; if (!im.dataset.ok) thumbSeen.observe(im); }
  // 없어진 노트의 카드는 버린다.
  if (rows.size > notes.length + 50) { const live = new Set(notes.map(n => n.id)); for (const id of rows.keys()) if (!live.has(id)) rows.delete(id); }
}
list.addEventListener('click', async e => {
  const li = e.target.closest('li[data-id]'); if (!li) return;
  const n = notes.find(x => x.id === li.dataset.id);
  if (!n?.trashed) { openNote(li.dataset.id); return; }
  const left = Math.max(0, TRASH_DAYS - Math.floor((Date.now() - n.trashed) / 864e5));
  const r = await choiceBox(`휴지통에 있는 노트입니다. ${left}일 뒤 완전히 지워집니다.`, '복원', '완전 삭제');
  if (r === 'ok') { const full = await getNote(n.id); if (full) { delete full.trashed; await saveLocal(full); scheduleSync(500); toast('복원했습니다.'); } }
  else if (r === 'alt' && await confirmBox('완전히 삭제할까요? 되돌릴 수 없고, 연결된 다른 기기에서도 지워집니다.', '삭제')) await purge(n);
  await loadList();
});
$('#view').addEventListener('change', e => { view = e.target.value; renderList(); });
$('#search').addEventListener('input', renderList);

// ---------- 편집기 ----------
const ink = new Ink({
  scroll, wrap, host: $('#ink'),
  onChange: () => { markDirty(); layout(); },
  onSelect: () => renderTools(),
  onPen: () => { $('#finger').checked = false; toast('펜을 감지했습니다. 이제 손가락은 화면을 밀 때만 쓰고, 펜을 쓰는 동안 손바닥은 무시합니다.', 4000); },
});

let lastSize = '';
function layout() {
  if (!cur) return;
  const w = Math.min(scroll.clientWidth - (narrow() ? 16 : 28), 728), s = w / PAGE_W;
  const H = Math.ceil(Math.max((scroll.clientHeight - 30) / s, text.offsetHeight + pagesHeight(), inkBottom(ink.strokes) + 300));
  paper.style.height = H + 'px'; paper.style.transform = `scale(${s})`;
  wrap.style.width = w + 'px'; wrap.style.height = H * s + 'px';
  const size = [scroll.clientWidth, scroll.clientHeight, s, devicePixelRatio].join();
  if (size !== lastSize) { lastSize = size; ink.resize(s); pad.layout(); } else ink.redrawIfMoved();
}
new ResizeObserver(layout).observe(scroll);

function show(note) {
  cur = note; dirty = false; textDirty = true;
  titleEl.value = note.title || '';
  $('#folder').value = note.folder || ''; $('#tags').value = (note.tags || []).join(', ');
  $('#btn-lock').textContent = note.locked ? '노트 잠금 풀기' : '노트 잠그기';
  $('#btn-fav').textContent = note.fav ? '★' : '☆'; $('#btn-fav').classList.toggle('on', !!note.fav);
  text.replaceChildren(sanitize(note.html));
  hydrate(text).then(layout); renderPages();
  ink.load(note.strokes ||= []);
  ink.layer = 0; syncLayers();
  applyBg();
  $('#editor').hidden = false; $('#empty').hidden = true;
  app.classList.add('editing');
  if (narrow() && !history.state?.ed) history.pushState({ ed: 1 }, '');
  scroll.scrollTop = 0;
  if (sub && sub.parent !== note.id) closeSub();
  renderSubs();
  layout(); renderList();
}
async function openNote(id) {
  if (cur?.id === id) { app.classList.add('editing'); if (narrow() && !history.state?.ed) history.pushState({ ed: 1 }, ''); return; }
  await flush();
  const n = await getNote(id);
  if (n && await unlock(n)) show(n);
}
async function newNote() {
  await flush();
  const now = Date.now();
  show({ id: newId(), title: '', html: '', strokes: [], folder: view.startsWith('f:') ? view.slice(2) : undefined, createdAt: now, updatedAt: now });
  if (mode === 'text') titleEl.focus();
}
function closeEditor() {
  closeSub();
  cur = null; $('#editor').hidden = true; $('#empty').hidden = false;
  app.classList.remove('editing'); renderList();
}
const lastSnap = new Map();
// 저장할 때는 그림 내용(src)을 빼고 파일 id만 남긴다.
function textHtml() {
  const c = text.cloneNode(true);
  for (const im of c.querySelectorAll('img[data-f]')) { im.removeAttribute('src'); im.removeAttribute('alt'); }
  return c.innerHTML;
}
// PDF에서 온 쪽 그림을 종이에 차례로 깐다.
const pagesBox = $('#pages');
const pagesHeight = () => (cur?.pages || []).reduce((y, p) => y + p.h + 8, 0);
async function renderPages() {
  const note = cur, els = [];
  for (const p of note?.pages || []) {
    const im = document.createElement('img'); im.style.height = p.h + 'px'; im.alt = '';
    const f = await getFile(p.f); if (f) im.src = f.data;
    els.push(im);
  }
  if (note === cur) { pagesBox.replaceChildren(...els); text.style.marginTop = pagesHeight() ? pagesHeight() + 'px' : ''; layout(); }
}
function markDirty() { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 700); }
async function flush() {
  clearTimeout(saveTimer);
  if (!cur || !dirty) return;
  dirty = false;
  // 고치기 전 상태를 5분에 한 번꼴로 버전 기록에 남긴다. 남길 때가 됐을 때만 예전 내용을 읽는다.
  if (Date.now() - (lastSnap.get(cur.id) || 0) > 5 * 60e3) {
    const prev = await getNote(cur.id);
    if (prev && !prev.deleted) { lastSnap.set(cur.id, Date.now()); await addVersion(prev); }
  }
  cur.title = titleEl.value.trim();
  cur.folder = $('#folder').value.trim() || undefined;
  const tg = [...new Set($('#tags').value.split(/[,#]+/).map(x => x.trim()).filter(Boolean))];
  cur.tags = tg.length ? tg : undefined;
  // 글자 영역이 바뀌었을 때만 다시 글로 옮긴다 (필기만 고쳤으면 건너뛴다).
  if (textDirty) { textDirty = false; cur.html = text.textContent.trim() || text.querySelector('li,img,hr,a') ? textHtml() : ''; }
  cur.strokes = ink.strokes;
  await saveLocal(cur);
  await loadList();
  scheduleSync();
  queueInkIndex(cur);
}
// 글자 영역의 내용이 조금이라도 바뀌면 표시해 둔다.
let textDirty = true;
new MutationObserver(() => { textDirty = true; }).observe(text, { subtree: true, childList: true, characterData: true, attributes: true });
setBeforeSync(async () => { await flush(); await flushSub(); });

titleEl.addEventListener('input', markDirty);
$('#folder').addEventListener('input', markDirty); $('#tags').addEventListener('input', markDirty);
$('#btn-fav').addEventListener('click', () => { if (!cur) return; cur.fav = cur.fav ? undefined : true; $('#btn-fav').textContent = cur.fav ? '★' : '☆'; $('#btn-fav').classList.toggle('on', !!cur.fav); markDirty(); });
text.addEventListener('input', () => { markDirty(); layout(); });
text.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
paper.addEventListener('click', e => {
  if (e.target !== paper || mode !== 'text') return;
  text.focus(); const r = document.createRange(); r.selectNodeContents(text); r.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
});
document.execCommand('defaultParagraphSeparator', false, 'div');

function setMode(m) {
  mode = m;
  for (const b of $('#mode').children) b.classList.toggle('on', b.dataset.mode === m);
  $('#text-tools').hidden = m !== 'text'; $('#draw-tools').hidden = m !== 'draw';
  text.contentEditable = m === 'text';
  ink.setEnabled(m === 'draw');
  if (m === 'draw') { getSelection().removeAllRanges(); document.activeElement?.blur(); }
  else { ink.setSel([]); $('#sel-bar').hidden = true; if (pad.isOpen) { pad.close(); $('#btn-zoom').classList.remove('on'); } }
}
$('#mode').addEventListener('click', e => { const m = e.target.closest('button')?.dataset.mode; if (m) setMode(m); });

// 글자 도구: 버튼을 눌러도 선택 영역이 풀리지 않게 pointerdown을 막는다. (목록 상자는 막으면 안 열리므로 선택 영역을 기억해 둔다.)
document.execCommand('styleWithCSS', false, true);
let savedRange = null;
function keepSel() {
  const sel = getSelection();
  if (sel.rangeCount && text.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
}
document.addEventListener('selectionchange', keepSel);
for (const ev of ['keyup', 'pointerup', 'blur']) text.addEventListener(ev, keepSel);
$('#text-tools').addEventListener('pointerdown', keepSel, true);
$('#text-tools').addEventListener('focusin', keepSel, true);
function restoreSel() {
  keepSel();
  text.focus();
  if (savedRange && text.contains(savedRange.startContainer)) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(savedRange); }
}
function fmt(cmd, val) { restoreSel(); document.execCommand(cmd, false, val); markDirty(); layout(); }
// 글자 크기: 브라우저 명령은 7단계뿐이라, 일단 표시를 해 두고 원하는 px 크기로 바꿔 쓴다.
function setFontSize(px) {
  restoreSel();
  document.execCommand('styleWithCSS', false, false);
  document.execCommand('fontSize', false, '7');
  document.execCommand('styleWithCSS', false, true);
  const made = [];
  for (const f of text.querySelectorAll('font[size="7"]')) {
    const sp = document.createElement('span'); sp.style.fontSize = px + 'px';
    for (const inner of f.querySelectorAll('[style*="font-size"]')) inner.style.fontSize = '';
    sp.append(...f.childNodes); f.replaceWith(sp); made.push(sp);
  }
  // 바꿔 넣은 글자를 다시 선택해 두어, 이어서 색 등을 바로 입힐 수 있게 한다.
  if (made.length) {
    const r = document.createRange(); r.setStartBefore(made[0]); r.setEndAfter(made[made.length - 1]);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); savedRange = r.cloneRange();
  }
  markDirty(); layout();
}
function toggleCheck() {
  restoreSel();
  const li = () => getSelection().anchorNode && (getSelection().anchorNode.nodeType === 1 ? getSelection().anchorNode : getSelection().anchorNode.parentElement)?.closest('#text li');
  let cur = li();
  if (cur && cur.parentElement.tagName === 'UL' && cur.parentElement.classList.contains('check')) { cur.parentElement.classList.remove('check'); for (const x of cur.parentElement.children) x.classList.remove('done'); }
  else {
    if (!cur || cur.parentElement.tagName !== 'UL') { document.execCommand('insertUnorderedList'); cur = li(); }
    cur?.parentElement.classList.add('check');
  }
  markDirty(); layout();
}
$('#text-tools').addEventListener('pointerdown', e => { if (!e.target.closest('select')) e.preventDefault(); });
$('#text-tools').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'btn-check') toggleCheck();
  else if (b.id === 'btn-fore' || b.id === 'btn-back-color') openTextPop(b);
  else if (b.dataset.cmd) fmt(b.dataset.cmd);
  else if (b.dataset.block) fmt('formatBlock', `<${b.dataset.block}>`);
});
$('#font-size').addEventListener('change', e => { if (e.target.value) setFontSize(+e.target.value); e.target.value = ''; });
$('#font-name').addEventListener('change', e => { if (e.target.value) fmt('fontName', e.target.value); e.target.value = ''; });
// 체크리스트: 줄 앞의 네모를 누르면 완료 표시를 바꾼다.
text.addEventListener('click', e => {
  const li = e.target.closest?.('ul.check > li');
  if (li && e.target === li && e.offsetX < 26) { li.classList.toggle('done'); markDirty(); }
});

// 글자색·글자 배경색 창
const TEXT_COLORS = ['#1d1c1a', '#6b6b6b', '#9e9e9e', '#8c1d18', '#d93a2b', '#e8862a', '#b58a00', '#2f9e5b', '#1f6b3a', '#1ba3c6', '#2a78d6', '#1d3f8f', '#7a4cc2', '#d9478f', '#a0522d', '#ffffff'];
const textPop = $('#text-pop'), textGrid = $('#text-grid');
let textKind = 'fore';
function placePop(el, anchor) {
  el.hidden = false;
  const ed = $('#editor').getBoundingClientRect(), r = anchor.getBoundingClientRect();
  el.style.top = r.bottom - ed.top + 6 + 'px';
  el.style.left = Math.max(8, Math.min(r.left - ed.left - 8, ed.width - el.offsetWidth - 8)) + 'px';
}
function openTextPop(btn) {
  const kind = btn.id === 'btn-fore' ? 'fore' : 'back';
  if (!textPop.hidden && textKind === kind) { textPop.hidden = true; return; }
  textKind = kind;
  const none = document.createElement('button'); none.type = 'button'; none.className = 'none'; none.textContent = '✕'; none.dataset.c = ''; none.title = kind === 'fore' ? '기본 글자색' : '배경색 없음';
  textGrid.replaceChildren(none, ...(kind === 'fore' ? TEXT_COLORS : HL_COLORS).map(c => swatch(c)));
  placePop(textPop, btn);
}
textPop.addEventListener('pointerdown', e => e.preventDefault());
textGrid.addEventListener('click', e => {
  const c = e.target.dataset.c; if (c == null) return;
  if (textKind === 'fore') { fmt('foreColor', c || '#1d1c1a'); $('#fore-bar').style.background = c || '#1d1c1a'; }
  else { fmt('hiliteColor', c || 'transparent'); $('#back-chip').style.background = c || 'transparent'; }
  textPop.hidden = true;
});

// ---------- 노트 배경 ----------
const BG_COLORS = ['#ffffff', '#fbf7ea', '#f3ecd9', '#fde9e7', '#fff3c9', '#e8f5e1', '#e2f3f6', '#e6edfb', '#f0e8fa', '#ececec', '#2b2b2b', '#12233a'];
const bgPop = $('#bg-pop');
const isDark = c => { const n = parseInt(c.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) < 128; };
function applyBg() {
  const bg = cur?.bg || {}, c = /^#[0-9a-f]{6}$/i.test(bg.c || '') ? bg.c : '#ffffff', dark = isDark(c);
  const line = dark ? 'rgba(255,255,255,.16)' : 'rgba(40,60,90,.16)';
  // 줄은 글자 줄 간격(25.6px)에 맞춘다.
  const pat = {
    lines: [`linear-gradient(transparent 24.6px, ${line} 24.6px)`, '100% 25.6px', '0 22px'],
    grid: [`linear-gradient(${line} 1px, transparent 1px), linear-gradient(90deg, ${line} 1px, transparent 1px)`, '20px 20px', '0 0'],
    dots: [`radial-gradient(${line.replace('.16', '.4')} 1.1px, transparent 1.4px)`, '20px 20px', '0 0'],
  }[bg.p] || ['none', 'auto', '0 0'];
  Object.assign(paper.style, { backgroundColor: c, backgroundImage: pat[0], backgroundSize: pat[1], backgroundPosition: pat[2] });
  scroll.classList.toggle('dark', dark);
  for (const b of $('#bg-grid').children) b.classList.toggle('on', b.dataset.c === c);
  for (const b of $('#bg-pattern').children) b.classList.toggle('on', b.dataset.p === (bg.p || ''));
}
function setBg(patch) { if (!cur) return; cur.bg = { ...(cur.bg || {}), ...patch }; applyBg(); markDirty(); }
$('#btn-bg').addEventListener('click', () => { placePop(bgPop, $('#btn-more')); });
$('#bg-grid').addEventListener('click', e => { if (e.target.dataset.c) setBg({ c: e.target.dataset.c }); });
$('#bg-pattern').addEventListener('click', e => { if (e.target.dataset.p != null) setBg({ p: e.target.dataset.p }); });

// ---------- 손글씨 도구와 팔레트 ----------
const pop = $('#color-pop'), grid = $('#color-grid'), sv = $('#sv');
for (const [t, label] of Object.entries(TOOLS)) {
  const b = document.createElement('button'); b.type = 'button'; b.dataset.tool = t;
  const ic = document.createElement('span'); ic.textContent = TOOL_ICONS[t];
  b.append(ic, label); $('#tools').append(b);
}
function swatch(col, cur) { const b = document.createElement('button'); b.type = 'button'; b.style.background = col; b.dataset.c = col; b.title = col; b.classList.toggle('on', col === cur); return b; }
$('#bg-grid').replaceChildren(...BG_COLORS.map(c => swatch(c)));
const WIDTH_STEPS = [0.4, 0.7, 1, 1.7, 2.8];
const BASE_W = { pen: 2.5, fp: 3, bp: 1.8, pc: 2, brush: 9, wc: 16, nib: 7, mk: 8, hl: 18, cr: 7, eraser: 14 };
let clip = null;   // 복사해 둔 획 (다른 노트에도 붙일 수 있다)
let popTarget = 'tool';   // 색 창이 바꾸는 대상: 지금 도구 또는 선택한 필기
const curColor = () => popTarget === 'sel' ? (ink.sel[0]?.c || '#1d1c1a') : ink.cfg[ink.tool].c;

function renderTools() {
  const t = ink.tool, lasso = t === 'lasso', laser = t === 'laser', eraser = t === 'eraser', c = ink.cfg[t] || {};
  for (const b of $('#tools').children) b.classList.toggle('on', b.dataset.tool === t);
  $('#tool-opts').hidden = lasso || laser; $('#sel-tools').hidden = !lasso; $('#laser-info').hidden = !laser;
  $('#eraser-mode').hidden = !eraser;
  for (const b of $('#eraser-mode').children) b.classList.toggle('on', b.dataset.m === (ink.cfg.eraser.mode || 'stroke'));
  $('#snap').checked = ink.snap;
  if (laser) { pop.hidden = true; return; }
  if (!lasso) $('#sel-bar').hidden = true;
  $('#finger').checked = ink.fingerDraw;
  if (lasso) {
    const n = ink.sel.length;
    $('#sel-info').textContent = n ? `획 ${n}개 선택: 끌어서 옮기기, 모서리로 크기, 위 동그라미로 회전` : '필기 둘레에 선을 그리거나 획을 톡 눌러 고르세요.';
    $('#sel-bar').hidden = !n;
    $('#sel-paste').hidden = !clip?.length;
    if (n) $('#sel-color').style.background = ink.sel[0].c;
    else if (popTarget === 'sel') pop.hidden = true;
    return;
  }
  for (const id of ['#btn-color', '#swatches', '#alpha-wrap', '#preview', '#favs']) $(id).hidden = eraser;
  if (eraser) pop.hidden = true;
  $('#width').value = c.w; $('#width-val').textContent = c.w;
  $('#wdots').replaceChildren(...WIDTH_STEPS.map((k, i) => {
    const w = Math.round(BASE_W[t] * k * 2) / 2, b = document.createElement('button'), dot = document.createElement('i');
    b.type = 'button'; b.dataset.w = w; b.title = `굵기 ${w}`; b.classList.toggle('on', w === c.w);
    dot.style.width = dot.style.height = 4 + i * 4 + 'px'; b.append(dot); return b;
  }));
  if (eraser) return;
  $('#btn-color').style.background = c.c;
  $('#alpha').value = Math.round(c.a * 100); $('#alpha-val').textContent = Math.round(c.a * 100) + '%';
  // 도구 막대에는 최근 쓴 색(형광펜은 형광색) 몇 개만 둔다.
  $('#swatches').replaceChildren(...(t === 'hl' ? HL_COLORS.slice(0, 6) : ink.cfg.recent.slice(0, 6)).map(col => swatch(col, c.c)));
  // 즐겨찾는 펜
  const favs = ink.cfg.favs.map((f, i) => {
    const b = document.createElement('button'), dot = document.createElement('i');
    b.type = 'button'; b.dataset.fav = i; dot.style.background = f.c; b.title = `${TOOLS[f.t]} · 굵기 ${f.w} · 길게 누르면 지웁니다`;
    b.classList.toggle('on', f.t === t && f.c === c.c && f.w === c.w && f.a === c.a);
    b.append(dot, TOOLS[f.t] + ' ' + f.w); return b;
  });
  const add = document.createElement('button'); add.type = 'button'; add.dataset.fav = 'add'; add.textContent = '＋ 펜 저장'; add.title = '지금 도구·색·굵기를 즐겨찾는 펜으로 저장';
  $('#favs').replaceChildren(...favs, add);
  // 미리보기: 지금 설정으로 그은 견본 획
  const pv = $('#preview'), ctx = pv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, pv.width, pv.height); ctx.setTransform(2, 0, 0, 2, 0, 0);
  drawStroke(ctx, sampleStroke(c, t, pv.width / 2, pv.height / 2));
  if (!pop.hidden) renderPop();
}

// --- 색 창: 최근 색, 색상표, 직접 만들기(명도·채도 판 + 색조 띠 + 색 코드), 스포이트 ---
const hsv = { h: 0, s: 0, v: 0 };
function toHsv(hex) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: mx ? d / mx : 0, v: mx };
}
function toHex({ h, s, v }) {
  const f = n => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, '0'); };
  return '#' + f(5) + f(3) + f(1);
}
function drawSv() {
  const ctx = sv.getContext('2d'), w = sv.width, h = sv.height;
  ctx.fillStyle = `hsl(${hsv.h},100%,50%)`; ctx.fillRect(0, 0, w, h);
  let g = ctx.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  g = ctx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, '#000'); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  const x = hsv.s * w, y = (1 - hsv.v) * h;
  ctx.lineWidth = 2; ctx.strokeStyle = hsv.v > 0.6 && hsv.s < 0.5 ? '#000' : '#fff';
  ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.stroke();
}
function renderPop(keepHsv) {
  const col = curColor(), hl = popTarget === 'tool' && ink.tool === 'hl';
  $('#recent-row').replaceChildren(...ink.cfg.recent.map(c => swatch(c, col)));
  grid.replaceChildren();
  const rows = hl ? [HL_COLORS, ...COLOR_ROWS] : [...COLOR_ROWS, HL_COLORS];
  rows.forEach((row, i) => {
    if ((hl && i === 1) || (!hl && i === rows.length - 1)) { const g = document.createElement('div'); g.className = 'gap'; grid.append(g); }
    grid.append(...row.map(c => swatch(c, col)));
  });
  if (!keepHsv) Object.assign(hsv, toHsv(col));
  $('#hue').value = Math.round(hsv.h); $('#hex').value = col; $('#hex-chip').style.background = col;
  drawSv();
}
// 색을 적용한다. commit이 아니면(판을 끄는 중) 최근 색에는 넣지 않는다.
function setColor(col, commit = true, keepHsv = false) {
  if (popTarget === 'sel') {
    if (commit) ink.restyleSel({ c: col });
    $('#hex').value = col; $('#hex-chip').style.background = col; $('#sel-color').style.background = col;
    if (!commit) { drawSv(); return; }
  } else ink.cfg[ink.tool].c = col;
  if (commit) ink.cfg.recent = [col, ...ink.cfg.recent.filter(x => x !== col)].slice(0, 10);
  ink.saveCfg(); renderTools();
  if (!pop.hidden) renderPop(keepHsv);
}
function openPop(target, anchor) {
  if (!pop.hidden && popTarget === target) { pop.hidden = true; return; }
  popTarget = target; placePop(pop, anchor); renderPop(); placePop(pop, anchor);
  if (target === 'sel') { pop.style.top = 'auto'; pop.style.bottom = '64px'; } else pop.style.bottom = 'auto';
}
$('#btn-color').addEventListener('click', e => openPop('tool', e.currentTarget));
$('#sel-color').addEventListener('click', e => openPop('sel', e.currentTarget));
grid.addEventListener('click', e => { if (e.target.dataset.c) { setColor(e.target.dataset.c); pop.hidden = true; } });
$('#recent-row').addEventListener('click', e => { if (e.target.dataset.c) { setColor(e.target.dataset.c); pop.hidden = true; } });
function svAt(e) {
  const r = sv.getBoundingClientRect();
  hsv.s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); hsv.v = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
}
sv.addEventListener('pointerdown', e => { sv.setPointerCapture(e.pointerId); svAt(e); setColor(toHex(hsv), false, true); });
sv.addEventListener('pointermove', e => { if (sv.hasPointerCapture(e.pointerId)) { svAt(e); setColor(toHex(hsv), false, true); } });
sv.addEventListener('pointerup', e => { svAt(e); setColor(toHex(hsv), true, true); });
$('#hue').addEventListener('input', e => { hsv.h = +e.target.value; if (!hsv.s) hsv.s = 1; if (!hsv.v) hsv.v = 1; setColor(toHex(hsv), false, true); });
$('#hue').addEventListener('change', () => setColor(toHex(hsv), true, true));
function applyHex() {
  let v = $('#hex').value.trim().replace(/^#?/, '#');
  if (/^#[0-9a-f]{3}$/i.test(v)) v = '#' + [...v.slice(1)].map(x => x + x).join('');
  if (/^#[0-9a-f]{6}$/i.test(v)) setColor(v.toLowerCase()); else toast('색 코드는 #1d3f8f 같은 모양으로 넣어 주세요.');
}
$('#btn-hex-ok').addEventListener('click', applyHex);
$('#hex').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyHex(); } });
$('#btn-pick').addEventListener('click', () => {
  pop.hidden = true; toast('색을 가져올 필기를 누르세요.', 5000);
  ink.picking = col => { if (col) { setColor(col); toast('색을 가져왔습니다.'); } else toast('그 자리에는 필기가 없습니다.'); };
});
addEventListener('pointerdown', e => {
  if (!pop.hidden && !e.target.closest('#color-pop,#btn-color,#sel-color')) pop.hidden = true;
  if (!layerPop.hidden && !e.target.closest('#layer-pop,#btn-layers')) layerPop.hidden = true;
  if (!morePop.hidden && !e.target.closest('#more-pop,#btn-more')) morePop.hidden = true;
  if (!textPop.hidden && !e.target.closest('#text-pop,#btn-fore,#btn-back-color')) textPop.hidden = true;
  if (!bgPop.hidden && !e.target.closest('#bg-pop,#btn-bg')) bgPop.hidden = true;
}, true);

$('#tools').addEventListener('click', e => { const t = e.target.closest('button')?.dataset.tool; if (t) { ink.picking = null; popTarget = 'tool'; pop.hidden = true; ink.setTool(t); renderTools(); } });
$('#swatches').addEventListener('click', e => { if (e.target.dataset.c) { popTarget = 'tool'; ink.cfg[ink.tool].c = e.target.dataset.c; ink.saveCfg(); renderTools(); } });
$('#wdots').addEventListener('click', e => { const w = e.target.closest('button')?.dataset.w; if (w) { ink.cfg[ink.tool].w = +w; ink.saveCfg(); renderTools(); } });
$('#width').addEventListener('input', e => { ink.cfg[ink.tool].w = +e.target.value; ink.saveCfg(); renderTools(); });
$('#alpha').addEventListener('input', e => { ink.cfg[ink.tool].a = e.target.value / 100; ink.saveCfg(); renderTools(); });
$('#finger').addEventListener('change', e => { ink.fingerDraw = e.target.checked; });
$('#snap').addEventListener('change', e => { ink.snap = e.target.checked; });
$('#eraser-mode').addEventListener('click', e => { const m = e.target.dataset.m; if (m) { ink.cfg.eraser.mode = m; ink.saveCfg(); renderTools(); } });

// ---------- 레이어 ----------
// 노트에 layers가 없으면 레이어 하나로 본다. 획의 l이 레이어 번호(0부터, 클수록 위).
const layerPop = $('#layer-pop');
const getLayers = () => cur?.layers?.length ? cur.layers : [{}];
function syncLayers() {
  const ls = getLayers();
  if (ink.layer >= ls.length) ink.layer = 0;
  ink.hiddenLayers = new Set(ls.map((l, i) => l.h ? i : -1).filter(i => i >= 0));
  $('#btn-layers').textContent = ls.length > 1 ? `레이어 ${ink.layer + 1}/${ls.length}` : '레이어';
  const rows = [];
  for (let i = ls.length - 1; i >= 0; i--) {
    const row = document.createElement('div'); row.className = 'lrow';
    const pick = document.createElement('button'); pick.type = 'button'; pick.dataset.act = 'pick'; pick.textContent = `레이어 ${i + 1}` + (i === ink.layer ? ' (쓰는 중)' : ''); pick.classList.toggle('on', i === ink.layer);
    const eye = document.createElement('button'); eye.type = 'button'; eye.dataset.act = 'eye'; eye.textContent = ls[i].h ? '숨김' : '보임'; eye.title = '보이기/숨기기';
    const del = document.createElement('button'); del.type = 'button'; del.dataset.act = 'del'; del.textContent = '삭제'; del.hidden = ls.length < 2;
    for (const b of [pick, eye, del]) b.dataset.i = i;
    row.append(pick, eye, del); rows.push(row);
  }
  $('#layer-list').replaceChildren(...rows);
  $('#layer-add').hidden = ls.length >= 6;
  ink.setSel([]); ink.draw();
}
$('#btn-layers').addEventListener('click', e => { if (!layerPop.hidden) { layerPop.hidden = true; return; } placePop(layerPop, e.currentTarget); });
$('#layer-add').addEventListener('click', () => { cur.layers = [...getLayers(), {}]; ink.layer = cur.layers.length - 1; markDirty(); syncLayers(); });
$('#layer-list').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const i = +b.dataset.i, ls = getLayers();
  if (b.dataset.act === 'pick') { if (ls[i].h) { toast('숨긴 레이어에는 쓸 수 없습니다. 먼저 보이게 해 주세요.'); return; } ink.layer = i; }
  else if (b.dataset.act === 'eye') {
    if (i === ink.layer && !ls[i].h) { toast('쓰고 있는 레이어는 숨길 수 없습니다.'); return; }
    cur.layers = ls.map((l, k) => k === i ? { ...l, h: !l.h } : l); markDirty();
  } else if (b.dataset.act === 'del') {
    if (!await confirmBox(`레이어 ${i + 1}과 그 안의 필기를 지울까요? 되돌릴 수 없습니다.`, '지우기')) return;
    for (let k = ink.strokes.length - 1; k >= 0; k--) { const s = ink.strokes[k], l = s.l || 0; if (l === i) ink.strokes.splice(k, 1); else if (l > i) s.l = l - 1; }
    cur.layers = ls.filter((_, k) => k !== i); ink.undoStack = []; ink.redoStack = [];
    if (ink.layer >= i && ink.layer > 0) ink.layer--;
    markDirty();
  }
  syncLayers();
});

// ---------- 확대 필기창 ----------
const pad = new ZoomPad({ ink, el: $('#zoompad'), canvas: $('#zp-canvas'), scroll, wrap, toast });
ink.onDraw = () => pad.draw();
$('#btn-zoom').addEventListener('click', () => { pad.isOpen ? pad.close() : pad.open(); $('#btn-zoom').classList.toggle('on', pad.isOpen); layout(); });
$('#zp-close').addEventListener('click', () => { pad.close(); $('#btn-zoom').classList.remove('on'); layout(); });
$('#zp-zoom').addEventListener('change', e => { pad.z = +e.target.value; pad.layout(); });
$('.zp-bar').addEventListener('click', e => {
  const mv = e.target.closest('button')?.dataset.mv; if (!mv) return;
  if (mv === 'nl') pad.nextLine(); else { const [dx, dy] = mv.split(',').map(Number); pad.place(dx, dy); }
});

// 즐겨찾는 펜: 누르면 그 펜으로 바꾸고, 길게(또는 오른쪽 단추로) 누르면 지운다.
let favHold = 0, favHeld = false;
async function removeFav(i) {
  if (await confirmBox('이 펜을 즐겨찾기에서 지울까요?', '지우기')) { ink.cfg.favs.splice(i, 1); ink.saveCfg(); renderTools(); }
}
$('#favs').addEventListener('pointerdown', e => {
  const i = e.target.closest('button')?.dataset.fav; favHeld = false; clearTimeout(favHold);
  if (i != null && i !== 'add') favHold = setTimeout(() => { favHeld = true; removeFav(+i); }, 600);
});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('#favs').addEventListener(ev, () => clearTimeout(favHold));
$('#favs').addEventListener('contextmenu', e => { const i = e.target.closest('button')?.dataset.fav; if (i != null && i !== 'add') { e.preventDefault(); clearTimeout(favHold); if (!favHeld) removeFav(+i); } });
$('#favs').addEventListener('click', e => {
  const i = e.target.closest('button')?.dataset.fav; if (i == null || favHeld) return;
  if (i === 'add') {
    const t = ink.tool, { c, w, a } = ink.cfg[t];
    if (ink.cfg.favs.some(f => f.t === t && f.c === c && f.w === w && f.a === a)) { toast('이미 저장한 펜입니다.'); return; }
    if (ink.cfg.favs.length >= 12) { toast('즐겨찾는 펜은 12개까지 저장할 수 있습니다.'); return; }
    ink.cfg.favs.push({ t, c, w, a }); toast('즐겨찾는 펜으로 저장했습니다.');
  } else {
    const f = ink.cfg.favs[+i];
    Object.assign(ink.cfg[f.t], { c: f.c, w: f.w, a: f.a }); ink.setTool(f.t);
  }
  ink.saveCfg(); renderTools();
});

// 선택한 필기 다루기
const copySel = () => { if (ink.sel.length) { clip = ink.copySel(); toast(`획 ${clip.length}개를 복사했습니다.`); renderTools(); } };
const scaleSelWidth = k => { for (const s of ink.sel) s._w = Math.max(0.5, Math.round(s.w * k * 10) / 10); const one = ink.sel; ink.pushOp({ mod: one.map(s => ({ s, b: { w: s.w }, a: { w: s._w } })) }); for (const s of one) { s.w = s._w; delete s._w; } ink.restyleSel({}); };
$('#sel-dup').addEventListener('click', () => ink.duplicateSel());
$('#sel-copy').addEventListener('click', copySel);
$('#sel-paste').addEventListener('click', () => ink.paste(clip));
$('#sel-thin').addEventListener('click', () => scaleSelWidth(0.8));
$('#sel-thick').addEventListener('click', () => scaleSelWidth(1.25));
$('#sel-del').addEventListener('click', () => ink.deleteSel());
$('#sel-none').addEventListener('click', () => ink.setSel([]));

// ---------- 손글씨를 글자로 ----------
const handLang = () => loadSettings().handLang || 'ko';
$('#sel-text').hidden = $('#btn-hand-all').hidden = !handAvailable();
let handBusy = false;
async function readHand(strokes, removable) {
  if (handBusy) return;
  if (!strokes.length) { toast('글자로 바꿀 손글씨가 없습니다.'); return; }
  handBusy = true;
  try {
    if (platform === 'mobile' && !await handReady(handLang())) toast('처음 한 번 인식 자료(약 20MB)를 내려받습니다. 잠시 기다려 주세요.', 8000);
    else toast('손글씨를 읽는 중…');
    const t = await recognize(strokes, handLang());
    if (!t) { toast('읽은 글자가 없습니다.'); return; }
    const pick = await choiceBox('읽은 글자\n\n' + t, removable ? '글자로 바꾸기' : '글자 영역에 넣기', '복사');
    if (pick === 'alt') { await navigator.clipboard?.writeText(t).catch(() => {}); toast('복사했습니다.'); }
    else if (pick === 'ok') {
      for (const line of t.split('\n')) { const d = document.createElement('div'); d.textContent = line; text.append(d); }
      if (removable) ink.deleteSel();
      markDirty(); layout();
      toast(removable ? '손글씨를 글자로 바꿨습니다. 되돌리기로 필기를 되살릴 수 있습니다.' : '글자 영역에 넣었습니다.', 4000);
    }
  } catch (e) { toast(e.message, 6000); }
  finally { handBusy = false; }
}
$('#sel-text').addEventListener('click', () => readHand(ink.sel.slice(), true));
$('#btn-hand-all').addEventListener('click', () => { $('#more-pop').hidden = true; readHand(ink.strokes.filter(s => !ink.hiddenLayers?.has?.(s.l || 0)), false); });
// 검색용: 필기가 바뀐 노트는 잠깐 뒤에 조용히 읽어 inkText에 적어 둔다. 인식 자료가 준비된 기기에서만 한다.
let inkIndexTimer = 0;
function queueInkIndex(note) {
  if (!handAvailable() || note.locked) return;
  const sig = inkSig(note.strokes || []);
  if (note.inkSig === sig) return;
  clearTimeout(inkIndexTimer);
  inkIndexTimer = setTimeout(async () => {
    try {
      if (handBusy || !await handReady(handLang())) return;
      const strokes = (note.strokes || []).slice(), s2 = inkSig(strokes);
      const t = strokes.length ? await recognize(strokes, handLang()) : '';
      const n = cur?.id === note.id ? cur : await getNote(note.id);
      if (!n || n.deleted) return;
      const changed = (n.inkText || '') !== t;
      n.inkText = t || undefined; n.inkSig = s2;
      await saveLocal(n, { touch: changed });
      if (changed) { await loadList(); scheduleSync(); }
    } catch { /* 검색용이므로 실패해도 넘어간다 */ }
  }, 5000);
}

const undo = () => mode === 'draw' ? ink.undo() : (text.focus(), document.execCommand('undo'));
const redo = () => mode === 'draw' ? ink.redo() : (text.focus(), document.execCommand('redo'));
$('#btn-undo').addEventListener('click', undo);
$('#btn-redo').addEventListener('click', redo);
addEventListener('keydown', e => {
  if (mode !== 'draw' || !cur || e.target.matches('input,textarea,select')) return;
  if (ink.tool === 'lasso' && ink.sel.length && !(e.ctrlKey || e.metaKey)) {
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); ink.deleteSel(); }
    else if (e.key === 'Escape') ink.setSel([]);
    return;
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  if (ink.tool === 'lasso' && 'cvd'.includes(k)) {
    e.preventDefault();
    if (k === 'c') copySel(); else if (k === 'v') ink.paste(clip); else ink.duplicateSel();
    return;
  }
  if (k === 'z') { e.preventDefault(); e.shiftKey ? ink.redo() : ink.undo(); } else if (k === 'y') { e.preventDefault(); ink.redo(); }
});

$('#btn-new').addEventListener('click', newNote);
$('#btn-back').addEventListener('click', () => history.state?.ed ? history.back() : backToList());
async function backToList() { await flush(); app.classList.remove('editing'); }
// 폰에서는 전사·회의록이 화면을 가득 채워 열린다. 뒤로 가기는 그 창만 닫는다.
let skipPop = false;
addEventListener('popstate', () => {
  if (skipPop) { skipPop = false; return; }
  if (sub && subPanel.classList.contains('full') && !history.state?.sub) {
    // 녹음 중 받아쓰는 칸은 닫지 않고 아래로 줄여 노트로 돌아간다.
    if (live?.subId === sub.id) { setSubFull(false, true); layout(); } else closeSub(true);
    return;
  }
  backToList();
});

// 더보기 메뉴
const morePop = $('#more-pop');
$('#btn-more').addEventListener('click', () => { morePop.hidden = !morePop.hidden; });
$('#btn-meta').addEventListener('click', () => { $('#editor').classList.toggle('show-meta'); layout(); if (!narrow()) $('#folder').focus(); });
morePop.addEventListener('click', e => { if (e.target.closest('button')) morePop.hidden = true; });

$('#btn-del').addEventListener('click', async () => {
  if (!cur || !await confirmBox(`이 노트를 휴지통으로 옮길까요?\n${TRASH_DAYS}일 동안 휴지통에서 되살릴 수 있습니다.`, '휴지통으로')) return;
  await flush();
  const n = cur;
  if (await getNote(n.id)) { n.trashed = Date.now(); await saveLocal(n); scheduleSync(500); }
  closeEditor(); await loadList();
  if (history.state?.ed) history.back();
});

// ---------- 사진·파일·PDF 넣기, 내보내기 ----------
function insertHtml(html) {
  if (mode !== 'text') setMode('text');
  restoreSel(); document.execCommand('insertHTML', false, html);
  markDirty(); hydrate(text).then(layout);
}
async function insertPhoto(capture) {
  if (!cur) return;
  const f = await pickFile('image/*', capture); if (!f) return;
  try {
    const scan = capture && await confirmBox('문서 스캔처럼 종이는 희게, 글자는 진하게 바꿀까요?\n(취소를 누르면 찍은 그대로 넣습니다.)', '스캔처럼');
    toast('그림을 넣는 중…', 20000);
    const im = await addImage(f, { scan });
    insertHtml(`<div><img data-f="${im.id}" style="width: 100%;"></div><div><br></div>`);
    toast('그림을 넣었습니다. 그림을 누르면 크기가 바뀝니다.');
  } catch (e) { toast('그림을 넣지 못했습니다: ' + e.message, 6000); }
}
$('#btn-photo').addEventListener('click', () => insertPhoto(false));
$('#btn-scan').addEventListener('click', () => insertPhoto(true));
$('#btn-attach').addEventListener('click', async () => {
  if (!cur) return;
  const f = await pickFile('*/*'); if (!f) return;
  try {
    const a = await addAttachment(f), el = document.createElement('a');
    el.dataset.f = a.id; el.className = 'file'; el.contentEditable = 'false'; el.textContent = '📎 ' + a.name;
    insertHtml(el.outerHTML + '&nbsp;');
  } catch (e) { toast(e.message, 6000); }
});
$('#btn-pdf').addEventListener('click', async () => {
  if (!cur) return;
  const f = await pickFile('application/pdf,.pdf'); if (!f) return;
  try {
    const pages = await importPdf(f, (n, all) => toast(`PDF를 불러오는 중… ${n}/${all}쪽`, 60000));
    cur.pages = [...(cur.pages || []), ...pages];
    if (!titleEl.value) titleEl.value = f.name.replace(/\.pdf$/i, '');
    markDirty(); await renderPages();
    toast(`PDF ${pages.length}쪽을 넣었습니다. 손글씨 도구로 그 위에 쓸 수 있습니다.`, 5000);
  } catch (e) { console.error(e); toast('PDF를 불러오지 못했습니다: ' + e.message, 6000); reportError('pdf-import', e); }
});
// 그림을 누르면 크기를 바꾸고, 첨부를 누르면 기기에 저장한다.
text.addEventListener('click', async e => {
  const im = e.target.closest?.('img[data-f]'), a = e.target.closest?.('a.file[data-f]');
  if (im && mode === 'text') { const w = { '100%': '66%', '66%': '33%', '33%': '100%' }[im.style.width] || '100%'; im.style.width = w; markDirty(); layout(); }
  if (a) { e.preventDefault(); try { toast('저장했습니다: ' + await saveAttachment(a.dataset.f), 5000); } catch (err) { toast(err.message, 6000); } }
});
function noteView() {
  const bottom = Math.max(text.textContent.trim() || text.querySelector('img,li,hr') ? pagesHeight() + text.offsetHeight - 90 : 0, inkBottom(ink.ordered()) + 24, pagesHeight(), 200);
  const c = cur.bg?.c && /^#[0-9a-f]{6}$/i.test(cur.bg.c) ? cur.bg.c : '#ffffff';
  return { textEl: text, strokes: ink.ordered(), bg: { ...cur.bg, c }, pages: cur.pages, height: bottom, dark: isDark(c) };
}
const fileName = () => (titleEl.value.trim() || '노트').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
$('#btn-export-img').addEventListener('click', async () => {
  if (!cur) return;
  try { toast('그림을 만드는 중…', 20000); toast('저장했습니다: ' + await exportImage(noteView(), fileName()), 6000); }
  catch (e) { toast('저장하지 못했습니다: ' + e.message, 6000); }
});
$('#btn-print').addEventListener('click', async () => {
  if (!cur) return;
  try { await printNote(noteView(), paper, fileName()); } catch (e) { toast('인쇄 창을 열지 못했습니다: ' + e.message, 6000); }
});

// ---------- 화면 테마와 노트 잠금 ----------
function applyTheme() { const t = loadSettings().theme; if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; }
applyTheme();
// 잠금은 이 기기에서 노트를 열 때 비밀번호(또는 지문)를 묻는 가림막이다. 내용을 암호화하지는 않는다.
const unlocked = new Set();
function askPin(title, hint = '') {
  const d = $('#dlg-pin'), inp = $('#pin');
  $('#pin-title').textContent = title; $('#pin-hint').textContent = hint; inp.value = '';
  d.returnValue = ''; d.showModal(); inp.focus();
  return new Promise(r => d.addEventListener('close', () => r(d.returnValue === 'ok' ? inp.value : null), { once: true }));
}
$('#pin').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#dlg-pin').close('ok'); } });
async function pinHash(pin, salt) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function setPin() {
  const s = loadSettings();
  if (s.lock && !await checkPin('지금 잠금 비밀번호')) return false;
  const a = await askPin('새 잠금 비밀번호', '숫자나 글자 4자 이상. 잊으면 잠긴 노트를 이 기기에서 열 수 없으니 꼭 기억해 두세요.');
  if (a == null) return false;
  if (a.length < 4) { toast('4자 이상으로 정해 주세요.'); return false; }
  if (await askPin('한 번 더 입력') !== a) { toast('두 번 입력한 값이 다릅니다.'); return false; }
  const salt = newId(), s2 = loadSettings();
  s2.lock = { salt, hash: await pinHash(a, salt) }; saveSettings(s2);
  toast('잠금 비밀번호를 정했습니다.');
  return true;
}
async function checkPin(title) {
  const lock = loadSettings().lock; if (!lock) return true;
  const a = await askPin(title); if (a == null) return false;
  if (await pinHash(a, lock.salt) === lock.hash) return true;
  toast('비밀번호가 맞지 않습니다.'); return false;
}
// 잠긴 노트를 열어도 되는지 묻는다. 지문을 켜 두었으면 지문 먼저.
async function unlock(note) {
  if (!note.locked || unlocked.has(note.id)) return true;
  const s = loadSettings();
  if (!s.lock) { toast('이 노트는 다른 기기에서 잠근 노트입니다. 설정에서 잠금 비밀번호를 정하면 열 수 있습니다.', 6000); return false; }
  let ok = false;
  if (s.bio && update?.biometric) { try { await update.biometric(); ok = true; } catch { /* 지문이 안 되면 비밀번호로 */ } }
  if (!ok) ok = await checkPin('잠긴 노트 열기');
  if (ok) unlocked.add(note.id);
  return ok;
}
$('#btn-lock').addEventListener('click', async () => {
  if (!cur) return;
  if (cur.locked) { if (!await checkPin('잠금을 풀려면 비밀번호를 입력하세요')) return; cur.locked = undefined; unlocked.delete(cur.id); toast('잠금을 풀었습니다.'); }
  else {
    if (!loadSettings().lock && !await setPin()) return;
    cur.locked = true; unlocked.add(cur.id); toast('노트를 잠갔습니다. 다음에 열 때 비밀번호를 묻습니다.', 5000);
  }
  $('#btn-lock').textContent = cur.locked ? '노트 잠금 풀기' : '노트 잠그기';
  markDirty();
});
$('#btn-pin').addEventListener('click', async () => { await setPin(); $('#pin-state').textContent = loadSettings().lock ? '설정됨' : '아직 없음'; });
// 앱을 떠났다 돌아오면 잠긴 노트는 다시 잠근다.
document.addEventListener('visibilitychange', () => { if (document.hidden && !picking.on && !document.body.classList.contains('printing')) { unlocked.clear(); if (cur?.locked) { flush().then(() => { if (document.hidden) closeEditor(); }); } } });

// ---------- 템플릿 ----------
const today = () => new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const todo = n => '<ul class="check">' + '<li><br></li>'.repeat(n) + '</ul>';
const TEMPLATES = [
  { name: '줄 노트', desc: '줄이 그어진 빈 노트', bg: { p: 'lines' }, html: () => '' },
  { name: '모눈 노트', desc: '도형·표를 그리기 좋은 모눈', bg: { p: 'grid' }, html: () => '' },
  { name: '회의록', desc: '일시, 참석자, 안건, 결정 사항, 할 일', title: () => '회의록 ' + new Date().toLocaleDateString('ko-KR'), html: () => `<h2>회의 정보</h2><div>일시: ${today()}</div><div>참석자: </div><div>장소: </div><h2>안건</h2><ol><li><br></li></ol><h2>논의 내용</h2><div><br></div><h2>결정 사항</h2><ul><li><br></li></ul><h2>할 일</h2>${todo(3)}` },
  { name: '코넬 노트', desc: '핵심어, 필기, 요약으로 나눠 정리', bg: { p: 'lines' }, html: () => `<h2>주제</h2><div><br></div><h2>핵심어 · 질문</h2><ul><li><br></li></ul><h2>필기</h2><div><br></div><div><br></div><div><br></div><hr><h2>요약</h2><div><br></div>` },
  { name: '일일 플래너', desc: '오늘 할 일, 일정, 메모', title: () => today(), html: () => `<h2>가장 중요한 일 3가지</h2>${todo(3)}<h2>일정</h2><div>오전 </div><div>오후 </div><div>저녁 </div><h2>할 일</h2>${todo(4)}<h2>메모</h2><div><br></div>` },
  { name: '주간 계획', desc: '요일별 계획과 이번 주 목표', title: () => '주간 계획 ' + new Date().toLocaleDateString('ko-KR'), html: () => `<h2>이번 주 목표</h2>${todo(3)}` + ['월', '화', '수', '목', '금', '토', '일'].map(d => `<h3>${d}요일</h3><div><br></div>`).join('') },
  { name: '할 일 목록', desc: '체크리스트만 있는 간단한 노트', html: () => todo(5) },
  { name: '독서 노트', desc: '책 정보, 인상 깊은 구절, 느낀 점', html: () => `<div>제목: </div><div>지은이: </div><div>읽은 날: ${today()}</div><h2>인상 깊은 구절</h2><blockquote><br></blockquote><h2>느낀 점</h2><div><br></div>` },
];
$('#template-list').replaceChildren(...TEMPLATES.map((t, i) => {
  const b = document.createElement('button'), sm = document.createElement('small');
  b.type = 'button'; b.dataset.i = i; sm.textContent = t.desc; b.append(t.name, sm); return b;
}));
$('#btn-template').addEventListener('click', () => $('#dlg-templates').showModal());
$('#template-list').addEventListener('click', async e => {
  const t = TEMPLATES[e.target.closest('button')?.dataset.i]; if (!t) return;
  $('#dlg-templates').close();
  await flush();
  const now = Date.now(), f = view.startsWith('f:') ? view.slice(2) : undefined;
  show({ id: newId(), title: t.title?.() || '', html: t.html(), strokes: [], bg: t.bg, folder: f, createdAt: now, updatedAt: now });
  markDirty();
});

// ---------- 버전 기록 ----------
$('#btn-versions').addEventListener('click', async () => {
  if (!cur) return;
  await flush();
  const vs = await listVersions(cur.id), box = $('#version-list');
  box.replaceChildren(...vs.map((v, i) => {
    const b = document.createElement('button'), sm = document.createElement('small');
    b.type = 'button'; b.dataset.i = i;
    const body = plain(v.note);
    sm.textContent = (v.note.title || body.split('\n')[0] || '(내용 없음)').slice(0, 60) + ` · 글자 ${body.length}자 · 획 ${v.note.strokes?.length || 0}개`;
    b.append(new Date(v.note.updatedAt).toLocaleString('ko-KR'), sm); return b;
  }));
  if (!vs.length) box.textContent = '아직 남은 기록이 없습니다. 노트를 고치면 고치기 전 상태가 여기에 쌓입니다.';
  box.onclick = async e => {
    const v = vs[e.target.closest('button')?.dataset.i]; if (!v) return;
    if (!await confirmBox('이 시점의 내용으로 되돌릴까요? 지금 내용은 기록에 남습니다.', '되돌리기')) return;
    $('#dlg-versions').close();
    await addVersion(await getNote(cur.id) || cur);
    const back = { ...v.note, id: cur.id, trashed: undefined, updatedAt: Date.now() };
    cur = null; show(back); dirty = true; await flush(); toast('되돌렸습니다.');
  };
  $('#dlg-versions').showModal();
});

$('#btn-notion').addEventListener('click', async () => {
  if (!cur) return;
  const b = $('#btn-notion'); b.disabled = true; toast('Notion으로 보내는 중…', 20000);
  try {
    dirty = true; await flush();
    const id = cur.id, url = await sendToNotion(id);
    if (cur?.id === id) cur.notion = (await getNote(id)).notion;
    toast('Notion에 보냈습니다.'); scheduleSync();
    if (url && await confirmBox('Notion에 보냈습니다. 페이지를 열어 볼까요?', '열기')) openUrl(url);
  } catch (e) { toast('Notion 전송 실패: ' + e.message, 6000); }
  b.disabled = false;
});

// ---------- AI 도우미 ----------
// 글자 영역에서 고른 글이 있으면 그 글을, 없으면 노트 전체(읽어 둔 손글씨 포함)를 넘긴다.
const aiDlg = $('#dlg-ai');
let aiSrc = null, aiTask = null;
const esc = t => t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function aiSource() {
  const r = savedRange && text.contains(savedRange.startContainer) && !savedRange.collapsed ? savedRange : null;
  const picked = r ? r.toString().trim() : '';
  if (picked) return { text: picked, range: r.cloneRange() };
  const body = [titleEl.value.trim(), text.innerText.trim(), cur.inkText].filter(Boolean).join('\n');
  return { text: body, range: null };
}
// 손글씨를 글자로: 고른 필기가 있으면 그것만, 없으면 보이는 필기 전체. 기기의 인식기를 먼저 쓰고, 없거나 실패하면 Spark의 Claude가 그림을 읽는다.
const HAND_TASK = { id: 'hand', label: '손글씨를 글자로', hint: '펜으로 쓴 글씨를 읽어 글자로 넣습니다 (필기를 골라 두면 그것만)' };
const aiHandStrokes = () => (ink.sel?.length ? ink.sel : ink.strokes.filter(s => !ink.hiddenLayers?.has?.(s.l || 0))).filter(s => s.t !== 'hl' && s.t !== 'tx');
async function aiReadHand() {
  const strokes = aiHandStrokes().slice();
  if (handAvailable()) {
    try { const t = await recognize(strokes, handLang()); if (t) return { text: t, by: 'device' }; } catch { /* Spark로 넘어간다 */ }
  }
  return { text: await readHandImage(await handImage(strokes)), by: 'spark' };
}
// 글자 보정: 쓰고 잠깐 멈추면 방금 쓴 획을 줄별로 읽어 그 자리에 글자로 바꿔 놓는다 (도형 보정처럼 쓰는 동안 동작).
const LIVE_WAIT = 900;
let livePending = [], liveTimer = 0, liveBusy = false, liveNote = null, liveWarned = false;
const measure = document.createElement('canvas').getContext('2d');
function textStroke(line, textStr) {
  let x0 = Infinity, y0 = Infinity, y1 = -Infinity;
  for (const st of line) for (let k = 0; k < st.p.length; k += 3) { x0 = Math.min(x0, st.p[k]); y0 = Math.min(y0, st.p[k + 1]); y1 = Math.max(y1, st.p[k + 1]); }
  const size = Math.round(Math.max(13, Math.min(72, (y1 - y0) * 0.9)));
  measure.font = `${size}px ${TEXT_FONT}`;
  const w = measure.measureText(textStr).width, top = (y0 + y1) / 2 - size * 0.6;
  const first = line[0], r = v => Math.round(v * 10) / 10;
  const t = { t: 'tx', c: first.c, w: size, text: textStr, p: [r(x0), r(top), 0.5, r(x0 + w), r(top + size * 1.2), 0.5] };
  if (first.l) t.l = first.l;
  return t;
}
async function liveConvert() {
  if (liveBusy) { liveTimer = setTimeout(liveConvert, 400); return; }
  if (ink.cur) { liveTimer = setTimeout(liveConvert, LIVE_WAIT); return; }   // 아직 쓰는 중
  const batch = livePending.filter(st => ink.strokes.includes(st)); livePending = [];
  if (!batch.length || !cur || cur.id !== liveNote) return;
  liveBusy = true;
  try {
    const lines = groupLines(batch);
    if (!lines.length) return;
    let texts = null;
    if (inkText) { try { texts = await inkText.recognize(handLang(), lines.map(l => l.map(st => { const o = []; for (let k = 0; k < st.p.length; k += 3) o.push(st.p[k], st.p[k + 1]); return o; }))); } catch { texts = null; } }
    if (!texts) {
      // 기기에 인식기가 없으면 Spark의 Claude가 그림을 읽는다. 줄 수가 맞으면 줄별로, 아니면 첫 줄 자리에 한 덩어리로 넣는다.
      const got = (await readHandImage(await handImage(batch))).split('\n').map(x => x.trim()).filter(Boolean);
      texts = got.length === lines.length ? got : got.length ? [got.join(' ')] : [];
      if (texts.length === 1 && lines.length > 1) lines.splice(0, lines.length, lines.flat());
    }
    if (!cur || cur.id !== liveNote) return;
    const old = [], add = [];
    lines.forEach((line, i) => { const tx = (texts[i] || '').trim(); if (tx) { old.push(...line); add.push(textStroke(line, tx)); } });
    if (add.length) ink.replace(old, add);
  } catch (e) {
    if (!liveWarned) { liveWarned = true; toast('글자 보정 실패: ' + e.message, 6000); }
  } finally { liveBusy = false; }
}
ink.onStroke = (st, shape) => {
  if (!$('#live-hand').checked || shape || st.t === 'hl' || st.t === 'tx' || !cur) return;
  if (liveNote !== cur.id) { livePending = []; liveNote = cur.id; }
  livePending.push(st);
  clearTimeout(liveTimer); liveTimer = setTimeout(liveConvert, LIVE_WAIT);
};
// 다시 쓰기 시작하면 멈춤 시간을 새로 잰다.
$('#ink').addEventListener('pointerdown', () => { if (livePending.length) { clearTimeout(liveTimer); liveTimer = setTimeout(liveConvert, LIVE_WAIT + 600); } }, true);
$('#live-hand').checked = !!loadSettings().liveHand;
$('#live-hand').addEventListener('change', e => {
  const st = loadSettings(); st.liveHand = e.target.checked; saveSettings(st);
  liveWarned = false; if (!e.target.checked) { clearTimeout(liveTimer); livePending = []; }
  else toast(platform === 'mobile' ? '쓰고 잠깐 멈추면 글자로 바뀝니다.' : '쓰고 잠깐 멈추면 글자로 바뀝니다. 기기에 필기 인식이 없으면 Spark가 읽어 몇 초 걸립니다.', 4000);
});
// 필기를 흰 바탕 그림으로 만든다 (Spark의 Claude가 읽을 때 쓴다).
async function handImage(strokes) {
  let y0 = Infinity, y1 = 0;
  for (const s of strokes) for (let k = 1; k < s.p.length; k += 3) { y0 = Math.min(y0, s.p[k]); y1 = Math.max(y1, s.p[k]); }
  const top = Math.max(0, y0 - 30), height = Math.min(y1 - top + 30, 6000);
  const moved = strokes.map(s => ({ ...s, p: s.p.map((v, k) => k % 3 === 1 ? v - top : v) }));
  const c = await renderNote({ textEl: document.createElement('div'), strokes: moved, bg: { c: '#ffffff' }, pages: [], height, dark: false }, Math.min(1.5, 7000 / height));
  return c.toDataURL('image/jpeg', 0.85);
}
function aiStage(result) {
  $('#ai-tasks').hidden = result; $('#ai-result').hidden = !result;
  for (const id of ['ai-copy', 'ai-insert']) $('#' + id).hidden = !result;
  $('#ai-replace').hidden = !(result && aiSrc?.range && aiTask?.edit);
  $('#ai-again').hidden = !result || aiTask?.id === 'hand';
  $('#dlg-ai h2').textContent = aiTask?.id === 'hand' ? '손글씨를 글자로' : 'AI 도우미';
  $('#ai-insert').textContent = aiTask?.out === 'todos' ? '체크리스트로 넣기' : '노트에 넣기';
}
$('#btn-ai').addEventListener('click', () => {
  if (!cur) return;
  aiSrc = aiSource(); aiTask = null;
  $('#ai-src').textContent = !aiSrc.text ? '노트에 글이 없습니다. 글을 쓰거나 손글씨를 글자로 읽은 뒤에 써 주세요.'
    : aiSrc.range ? `고른 글 ${aiSrc.text.length}자를 처리합니다.` : `노트 전체 ${aiSrc.text.length}자를 처리합니다. 일부만 하려면 글을 먼저 골라 주세요.`;
  const box = $('#ai-tasks'); box.replaceChildren();
  const hasInk = aiHandStrokes().length > 0;
  if (!aiSrc.text && hasInk) $('#ai-src').textContent = '손글씨만 있는 노트입니다. 먼저 손글씨 도구의 「글자로 변환」으로 읽어 넣으면 요약 같은 다른 작업도 쓸 수 있습니다.';
  for (const t of [...TASKS, { id: 'share', label: 'AI 앱으로 보내기', hint: platform === 'mobile' ? 'Claude, Gemini, ChatGPT 앱 등으로 글을 넘깁니다' : '글을 복사해 두니 쓰는 AI에 붙여 넣으세요' }]) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.task = t.id; b.disabled = !aiSrc.text;
    const s = document.createElement('small'); s.textContent = t.hint;
    b.append(t.label, s); box.append(b);
  }
  aiDlg.classList.remove('busy'); aiStage(false); aiDlg.showModal();
});
// 손글씨 도구의 「글자로 변환」: 읽은 글자를 같은 창에서 고친 뒤 노트에 넣는다.
$('#btn-hand-draw').addEventListener('click', () => {
  if (!cur) return;
  if (!aiHandStrokes().length) { toast('글자로 바꿀 손글씨가 없습니다.'); return; }
  aiSrc = { text: '', range: null }; aiTask = null;
  $('#ai-tasks').replaceChildren(); $('#ai-src').textContent = '';
  aiDlg.classList.remove('busy'); aiStage(false); aiDlg.showModal();
  aiRun(HAND_TASK);
});
$('#ai-tasks').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b || aiDlg.classList.contains('busy')) return;
  if (b.dataset.task === 'share') {
    try { if (await shareText(titleEl.value.trim() || '노트', aiSrc.text) === 'copied') toast('글을 복사했습니다. 쓰는 AI에 붙여 넣으세요.', 4000); aiDlg.close(); }
    catch (err) { toast(err.message, 6000); }
    return;
  }
  aiRun(TASKS.find(t => t.id === b.dataset.task));
});
async function aiRun(task) {
  aiTask = task;
  const src = aiSrc, hint = $('#ai-src'), was = hint.textContent;
  aiDlg.classList.add('busy'); hint.textContent = `「${aiTask.label}」 처리 중… 길면 1분쯤 걸릴 수 있습니다.`;
  try {
    const r = aiTask.id === 'hand' ? await aiReadHand() : await runAi(aiTask.id, src.text);
    if (!aiDlg.open || aiSrc !== src) return;
    if (!r.text) throw new Error('읽은 글자가 없습니다.');
    $('#ai-out').value = aiTask.out === 'todos' ? (todoLines(r.text).join('\n') || '할 일을 찾지 못했습니다.') : r.text;
    $('#ai-by').textContent = (r.by === 'device' ? '기기 안에서 읽었습니다.' : r.by === 'phone' ? '폰 AI가 기기 안에서 처리했습니다.' : 'Spark의 Claude가 처리했습니다.') + ' 고쳐서 넣을 수 있습니다.';
    hint.textContent = was; aiStage(true);
  } catch (err) { if (aiDlg.open) hint.textContent = '실패: ' + err.message; }
  finally { aiDlg.classList.remove('busy'); }
}
$('#ai-again').addEventListener('click', () => aiStage(false));
$('#ai-copy').addEventListener('click', async () => { await navigator.clipboard?.writeText($('#ai-out').value).catch(() => {}); toast('복사했습니다.'); });
$('#ai-insert').addEventListener('click', () => {
  const out = $('#ai-out').value.trim(); if (!out || !cur) return;
  const lines = out.split('\n').map(l => l.trim()).filter(Boolean);
  if (mode !== 'text') setMode('text');
  if (aiTask?.out === 'todos') {
    const ul = document.createElement('ul'); ul.className = 'check';
    for (const l of lines) ul.append(Object.assign(document.createElement('li'), { textContent: l }));
    text.append(ul);
  } else {
    if (aiTask.id !== 'hand') { const head = document.createElement('div'); head.append(Object.assign(document.createElement('b'), { textContent: aiTask.label })); text.append(head); }
    for (const l of lines) text.append(Object.assign(document.createElement('div'), { textContent: l }));
  }
  markDirty(); layout(); aiDlg.close(); scroll.scrollTop = scroll.scrollHeight;
  toast('노트 끝에 넣었습니다.');
});
$('#ai-replace').addEventListener('click', () => {
  const out = $('#ai-out').value.trim(); if (!out || !aiSrc?.range || !text.contains(aiSrc.range.startContainer)) return;
  aiDlg.close(); if (mode !== 'text') setMode('text');
  text.focus(); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(aiSrc.range);
  document.execCommand('insertHTML', false, esc(out).replace(/\n/g, '<br>'));
  markDirty(); layout(); toast('고른 글을 바꿨습니다. 실행 취소로 되돌릴 수 있습니다.', 4000);
});

// ---------- 딸린 노트 (전사 · 회의록) ----------
// 노트에 parent(원래 노트 id)와 kind 가 적힌 노트다. 목록에는 나오지 않고, 원래 노트를 열면 위쪽 줄에서 골라 아래 칸에서 본다.
const subsBox = $('#subs'), subPanel = $('#sub-panel'), subText = $('#sub-text'), subAudio = $('#sub-audio');
const KIND = { transcript: '전사', minutes: '회의록' };
let sub = null, subDirty = false, subTimer = 0;
const stamp = t => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtMs = ms => { const x = Math.floor(ms / 1000); return (x >= 3600 ? Math.floor(x / 3600) + ':' : '') + String(Math.floor(x % 3600 / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
function renderSubs() {
  const items = cur ? subsOf(cur.id) : [];
  subsBox.hidden = !items.length;
  subsBox.replaceChildren(...items.map(n => {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.id = n.id;
    if (live?.subId === n.id) b.append(Object.assign(document.createElement('i'), { className: 'rec-dot' }));
    b.append(`${KIND[n.kind] || '노트'} · ${stamp(n.createdAt)}`);
    b.classList.toggle('on', sub?.id === n.id);
    return b;
  }));
}
subsBox.addEventListener('click', e => { const b = e.target.closest('button'); if (b) sub?.id === b.dataset.id ? closeSub() : openSub(b.dataset.id); });
function showSub(n) {
  sub = n; subDirty = false;
  const recording = live?.subId === n.id;
  $('#sub-title').textContent = (n.title || KIND[n.kind] || '딸린 노트') + (n.by === 'hub' ? ' · 서버가 고침' : '');
  $('#sub-undo').hidden = !(n.by === 'hub' && n.prevHtml) || recording;
  subText.contentEditable = recording ? 'false' : 'true';
  subText.dataset.empty = recording ? '말하면 여기에 받아쓴 글이 적힙니다. 위 노트에는 계속 필기할 수 있습니다.' : n.kind === 'transcript' ? '받아쓴 내용이 없습니다.' + (n.rec?.why ? '\n\n받아쓰기가 되지 않은 까닭\n' + n.rec.why + '\n\n설정의 「받아쓰기 점검」을 눌러 보세요.' : '') : '';
  subText.replaceChildren(sanitize(recording ? segsHtml(live.segs) : n.html));
  $('#sub-partial').hidden = true;
  $('#sub-minutes').hidden = n.kind !== 'transcript' || recording;
  $('#sub-redo').hidden = true; $('#sub-hint').hidden = true; showRx();
  $('#sub-del').hidden = recording;
  $('#sub-share').hidden = true; $('#sub-fetch').hidden = true; clearAudio();
  if (n.rec?.id && !recording) localAudio(n.rec).then(a => { if (sub === n) playAudio(n, a); }).catch(() => {});
  // 폰: 화면 가득. 다만 녹음 중 받아쓰는 칸은 노트에 계속 적을 수 있게 아래에 두고, 「크게 보기」로 넓힌다.
  if (subPanel.hidden) setSubFull(narrow() && !(recording && live?.subId === n.id));
  subPanel.hidden = false;
  renderSubs(); layout();
  if (recording) subText.scrollTop = subText.scrollHeight;
}
async function openSub(id) {
  await flushSub();
  const n = await getNote(id);
  if (!n || n.deleted) { renderSubs(); return; }
  showSub(n);
}
function setSubFull(on, fromPop) {
  subPanel.classList.toggle('full', on);
  $('#sub-size').hidden = !narrow();
  $('#sub-size').textContent = on ? '작게 보기' : '크게 보기';
  if (on && !history.state?.sub) history.pushState({ ed: 1, sub: 1 }, '');
  else if (!on && fromPop !== true && history.state?.sub) { skipPop = true; history.back(); }
}
$('#sub-size').addEventListener('click', () => { setSubFull(!subPanel.classList.contains('full')); layout(); if (live?.subId === sub?.id) subText.scrollTop = subText.scrollHeight; });
function closeSub(fromPop) {
  if (!sub) return;
  flushSub();
  sub = null; subPanel.hidden = true; clearAudio();
  setSubFull(false, fromPop);
  renderSubs(); layout();
}
async function flushSub() {
  clearTimeout(subTimer);
  if (!sub || !subDirty) return;
  subDirty = false;
  sub.html = subText.textContent.trim() ? subText.innerHTML : '';
  sub.by = 'user';   // 사람이 고친 글. 서버 결과가 와도 덮지 않는다
  await saveLocal(sub);
  scheduleSync();
}
// 녹음 듣기: 녹음한 휴대폰은 자기 파일을, 다른 기기는 클라우드에서 받아 둔 것을 튼다.
let audioUrl = '';
function clearAudio() {
  subAudio.pause(); subAudio.removeAttribute('src'); subAudio.hidden = true;
  if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = ''; }
}
function playAudio(n, a) {
  const fetchBtn = $('#sub-fetch');
  if (a) {
    clearAudio(); if (!a.native) audioUrl = a.url;
    subAudio.src = a.url; subAudio.hidden = false; fetchBtn.hidden = true; $('#sub-share').hidden = !a.native;
    $('#sub-hint').hidden = n.kind !== 'transcript';
    $('#sub-redo').hidden = !(a.native && recorder?.transcribe && n.kind === 'transcript'); showRx();
    return;
  }
  fetchBtn.hidden = false; fetchBtn.disabled = !n.rec.parts;
  fetchBtn.textContent = n.rec.parts ? `녹음 받기 (${(n.rec.size / 1048576).toFixed(1)}MB)` : '녹음 파일이 아직 클라우드에 없습니다';
}
$('#sub-fetch').addEventListener('click', async () => {
  const n = sub, b = $('#sub-fetch'); if (!n?.rec?.parts) return;
  b.disabled = true;
  try {
    const a = await downloadAudio(n.rec, (i, total) => { b.textContent = `받는 중 ${i}/${total}`; });
    if (sub === n) playAudio(n, a);
  } catch (e) { toast(e.message, 7000); if (sub === n) playAudio(n, null); }
});
// 들으면서 고치기: 줄 맨 앞의 [시각]을 누르면 녹음을 그 부분부터 튼다. 글은 그대로 고칠 수 있다.
subText.addEventListener('click', () => {
  if (subAudio.hidden || sub?.kind !== 'transcript') return;
  const sel = getSelection(); if (!sel.isCollapsed || !sel.anchorNode || !subText.contains(sel.anchorNode)) return;
  let line = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
  while (line && line.parentElement !== subText) line = line.parentElement;
  const m = line?.textContent.match(/^\[(?:(\d+):)?(\d{1,2}):(\d{2})\]/); if (!m) return;
  const r = document.createRange(); r.setStart(line, 0); r.setEnd(sel.anchorNode, sel.anchorOffset);
  if (r.toString().length > m[0].length) return;   // 시각이 아니라 글을 눌렀다
  subAudio.currentTime = (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3];
  subAudio.play().catch(() => {});
});
// ---------- 저장된 녹음 다시 받아쓰기 (Android) ----------
// 받아쓰지 못했거나 잘못 받아쓴 녹음을 폰 안의 받아쓰기로 처음부터 다시 옮긴다. 녹음 파일은 그대로 두고, 끝까지 되었을 때만 전사 글을 바꾼다.
let rx = null, rxTimer = 0;   // { subId, recId, segs }
function showRx(r) {
  const b = $('#sub-redo'), mine = rx && sub?.id === rx.subId;
  b.textContent = mine ? '받아쓰기 멈추기' : '다시 받아쓰기';
  b.disabled = !!rx && !mine;
  if (!mine) return;
  const p = $('#sub-partial'); p.hidden = false;
  p.textContent = r ? `다시 받아쓰는 중 ${fmtMs(r.pos)} / ${fmtMs(r.dur)} · ${rx.segs.length}문장` + (r.engine === 'downloading' ? ' · 받아쓰기 모델을 받는 중' : '') + (r.partial || rx.segs.at(-1)?.x ? '\n' + (r.partial || rx.segs.at(-1).x) : r.note ? '\n' + r.note : '')
    : '다시 받아쓰기를 준비하는 중… 앱을 켜 둔 채로 두세요.';
}
$('#sub-redo').addEventListener('click', async () => {
  const n = sub; if (!n?.rec?.id) return;
  if (rx) { if (rx.subId !== n.id) return; clearTimeout(rxTimer); rx = null; await recorder.tcancel().catch(() => {}); showSub(n); toast('다시 받아쓰기를 멈췄습니다. 전사 글은 그대로입니다.', 4000); return; }
  if (live) { toast('녹음 중에는 다시 받아쓸 수 없습니다.', 4000); return; }
  await flushSub();
  const min = Math.max(1, Math.round((n.rec.ms || 0) / 120000));
  if (!await confirmBox((plain(n).trim() ? '끝까지 받아쓰면 지금 적힌 글이 새로 받아쓴 글로 바뀝니다. 직접 고친 내용도 바뀝니다.\n' : '') + `녹음 길이의 절반쯤(약 ${min}분) 걸리고, 그동안 앱을 켜 두어야 합니다. 소리는 휴대폰 밖으로 나가지 않고 녹음 파일은 그대로 둡니다.`, '다시 받아쓰기')) return;
  try { await recorder.transcribe(n.rec.id, loadSettings().recLang || 'ko-KR'); } catch (e) { toast(e.message, 6000); return; }
  rx = { subId: n.id, recId: n.rec.id, segs: [] };
  showRx(); pollRx();
});
async function pollRx() {
  clearTimeout(rxTimer);
  if (!rx) return;
  let r;
  try { r = await recorder.tpoll(rx.segs.length); } catch { rxTimer = setTimeout(pollRx, 2000); return; }
  if (!rx) return;
  if (r.id !== rx.recId) { rx = null; if (sub) showSub(sub); return; }
  if (r.segs?.length) rx.segs.push(...r.segs);
  if (r.running) { showRx(r); rxTimer = setTimeout(pollRx, 1000); return; }
  const job = rx; rx = null;
  const n = await getNote(job.subId);
  if (n && !n.deleted) {
    if (r.done && job.segs.length) {
      await addVersion(n);   // 바꾸기 전 글은 버전 기록에 남긴다
      n.html = segsHtml(job.segs); n.by = 'device'; n.rec = { ...n.rec }; delete n.rec.why;
      await saveLocal(n); scheduleSync(1000);
      toast(`다시 받아썼습니다. (${job.segs.length}문장)`, 5000);
      if (!subsOf(n.parent).some(x => x.kind === 'minutes' && x.src === n.id)) minutesFor(n.id);
    } else {
      const why = [r.note, r.trace].filter(Boolean).join('\n').slice(0, 1500) || '받아쓰기 엔진이 아무 글도 내지 않았습니다.';
      if (!plain(n).trim()) { n.rec = { ...n.rec, why }; await saveLocal(n); }
      noteError('operation', 'stt-redo', `다시 받아쓰기 실패 (${fmtMs(r.pos)} / ${fmtMs(r.dur)}, ${job.segs.length}문장, 엔진 ${r.engine || '?'}) ${stamp(Date.now())}`, why); fixFlush();
      toast('다시 받아쓰지 못했습니다. 전사 글은 그대로 두었습니다. ' + (r.note || ''), 9000);
    }
    if (sub?.id === n.id) showSub(n);
  }
}
subText.addEventListener('input', () => { if (!sub || live?.subId === sub.id) return; subDirty = true; clearTimeout(subTimer); subTimer = setTimeout(flushSub, 800); });
// 서버 결과를 넣기 전의 글로 되돌린다. 되돌린 글은 직접 고친 글로 쳐서, 서버 결과가 다시 와도 덮이지 않는다.
$('#sub-undo').addEventListener('click', async () => {
  const n = sub; if (!n?.prevHtml) return;
  if (!await confirmBox('서버가 고치기 전의 글로 되돌릴까요? 지금 글은 버전 기록에 남습니다.', '되돌리기')) return;
  subDirty = false; await addVersion(n);
  n.html = n.prevHtml; n.by = 'user'; delete n.prevHtml; delete n.prevBy;
  await saveLocal(n); scheduleSync(1000); showSub(n);
});
$('#sub-close').addEventListener('click', closeSub);
$('#sub-del').addEventListener('click', async () => {
  if (!sub) return;
  const n = sub, hasRec = n.kind === 'transcript' && n.rec?.id;
  if (!await confirmBox(`이 ${KIND[n.kind] || '노트'} 노트를 지울까요?` + (hasRec ? '\n이 기기에 있는 녹음 파일도 함께 지웁니다.' : '') + '\n되돌릴 수 없습니다.', '삭제')) return;
  subDirty = false; closeSub();
  await purge(n); await loadList(); renderSubs();
});
$('#sub-share').addEventListener('click', () => { if (sub?.rec?.id) recorder.share(sub.rec.id, sub.title || '녹음').catch(e => toast(e.message, 5000)); });
$('#sub-minutes').addEventListener('click', async () => { if (!sub) return; await flushSub(); minutesFor(sub.id); });

// ---------- 녹음하면서 받아쓰기 (Android) ----------
// 받아쓴 글은 쓰고 있던 노트가 아니라 그 노트에 딸린 전사 노트에 적힌다. 녹음이 끝나면 전사를 AI가 회의록 노트로 정리한다.
// 녹음은 화면과 따로 도는 서비스가 한다. 화면은 0.7초마다 상태와 새 문장을 읽어 오고, 화면이 닫혀 있던 동안의 문장도 다시 열면 따라잡는다.
let live = null;   // { id, noteId, subId, segs:[{t,x}], saved }
let recTimer = 0, liveSaveAt = 0;
const recBar = $('#rec-bar');
const segsHtml = segs => segs.map(g => `<div>[${fmtMs(g.t)}] ${esc(g.x)}</div>`).join('');
$('#btn-rec').hidden = !recorder;
async function startRec() {
  if (!recorder || !cur) return;
  if (live) { toast('이미 녹음 중입니다. 위의 「녹음 끝내기」로 먼저 끝내 주세요.', 4000); return; }
  dirty = true; await flush();   // 아직 저장한 적 없는 새 노트도 딸린 노트가 붙을 수 있게 저장해 둔다
  const parent = cur, now = Date.now();
  const t = { id: newId(), parent: parent.id, kind: 'transcript', title: '전사 ' + stamp(now), html: '', strokes: [], createdAt: now, updatedAt: now, by: 'device', rec: { id: newId(), at: now } };
  try { await recorder.start({ id: t.rec.id, noteId: parent.id, subId: t.id, lang: loadSettings().recLang || 'ko-KR' }); }
  catch (e) { toast(e.message, 6000); return; }
  await saveLocal(t);
  live = { id: t.rec.id, noteId: parent.id, subId: t.id, at: now, segs: [], saved: 0 };
  $('#btn-rec').disabled = true;
  if (cur === parent) showSub(t);
  pollRec();
}
$('#btn-rec').addEventListener('click', startRec);
async function pollRec() {
  clearTimeout(recTimer);
  if (!live) return;
  let r;
  try { r = await recorder.poll(live.segs.length); } catch { recTimer = setTimeout(pollRec, 1500); return; }
  if (!live) return;
  if (!r.running || r.id !== live.id) {   // 알림의 「녹음 끝내기」를 눌렀거나 녹음이 스스로 끝났다
    if (r.error) toast(r.error, 6000);
    await collectRecs(); return;
  }
  if (r.segs?.length) live.segs.push(...r.segs);
  if (loadSettings().recTips !== false && !r.silenced) { const l = live; tipsTick(l, r.ms, () => tipsContext(l.noteId), (items, ms) => addTips(l, items, ms), msg => toast('AI 제안을 받지 못했습니다: ' + msg + ' 녹음과 받아쓰기는 계속됩니다.', 7000)); }
  const here = sub?.id === live.subId;
  if (here) {
    const near = subText.scrollHeight - subText.scrollTop - subText.clientHeight < 80;
    if (r.segs?.length) subText.append(sanitize(segsHtml(r.segs)));
    const p = $('#sub-partial'); p.textContent = r.partial || ''; p.hidden = !r.partial;
    if (near) subText.scrollTop = subText.scrollHeight;
  }
  recBar.hidden = false; recBar.classList.toggle('quiet', !!r.silenced);
  $('#rec-time').textContent = fmtMs(r.ms);
  $('#rec-live').textContent = r.silenced ? '통화 중이라 소리가 담기지 않습니다. 통화가 끝나면 이어집니다.'
    : r.engine === 'starting' ? '받아쓰기 준비 중…'
    : r.engine === 'downloading' ? '받아쓰기 모델을 받는 중… 녹음은 되고 있습니다.'
    : r.engine === 'none' ? '받아쓰기를 쓸 수 없어 녹음만 합니다. ' + (r.note || '')
    : r.partial || live.segs.at(-1)?.x || (r.note ? '받아쓰기가 아직 안 됩니다: ' + r.note : '듣는 중…');
  // 받아쓴 글은 5초마다 전사 노트에 적는다.
  if (live.segs.length > live.saved && Date.now() - liveSaveAt > 5000) {
    liveSaveAt = Date.now(); live.saved = live.segs.length;
    const n = await getNote(live.subId);
    if (n && live) { n.html = segsHtml(live.segs); n.rec = { ...n.rec, ms: r.ms }; await saveLocal(n); scheduleSync(); }
  }
  recTimer = setTimeout(pollRec, 700);
}
$('#rec-open').addEventListener('click', async () => { if (!live) return; const l = live; await openNote(l.noteId); if (cur?.id === l.noteId) openSub(l.subId); });
$('#rec-stop').addEventListener('click', async () => {
  if (!live) return;
  const b = $('#rec-stop'); b.disabled = true; $('#rec-live').textContent = '녹음을 마무리하는 중…';
  clearTimeout(recTimer);
  try { await recorder.stop(); } catch (e) { toast(e.message, 5000); }
  b.disabled = false;
  await collectRecs();
});
// ---------- 녹음 중 AI 제안 ----------
// 회의를 들으며 AI가 고른 아이디어와 질문을 전사 칸이 아니라 쓰고 있던 노트의 본문에 적는다(묻는 때와 내용은 tips.js).
// 본문 끝에 「AI 제안 · 녹음 시각」 인용 칸을 하나 두고 그 안에 차례로 덧붙인다. 보통 글이라 고치거나 지울 수 있다.
const tipsHead = l => 'AI 제안 · ' + stamp(l.at);
const tipsBlocks = root => [...root.querySelectorAll('blockquote')].filter(b => b.firstElementChild?.textContent.startsWith('AI 제안 · '));
function tipsContext(noteId) {
  if (cur?.id !== noteId) return {};
  const c = text.cloneNode(true); for (const b of tipsBlocks(c)) b.remove();
  return { title: titleEl.value.trim(), memo: c.innerText.trim() };
}
function putTips(root, l, items, ms) {
  const head = tipsHead(l);
  let box = tipsBlocks(root).find(b => b.firstElementChild.textContent === head);
  if (!box) {
    box = document.createElement('blockquote');
    box.append(Object.assign(document.createElement('div'), { innerHTML: `<b>${esc(head)}</b>` }));
    root.append(box, Object.assign(document.createElement('div'), { innerHTML: '<br>' }));   // 칸 아래에 이어 쓸 빈 줄
  }
  for (const i of items) box.append(Object.assign(document.createElement('div'), { innerHTML: `<b>${esc(i.k)}</b> [${fmtMs(ms)}] ${esc(i.x)}` }));
  return box;
}
async function addTips(l, items, ms) {
  if (cur?.id === l.noteId) {
    const box = putTips(text, l, items, ms); markDirty(); layout();
    // 노트 끝 가까이를 보고 있었으면 새 제안이 보이게 따라 내린다. 다른 곳을 읽거나 쓰는 중이면 건드리지 않는다.
    const r = box.getBoundingClientRect(); if (r.bottom > innerHeight && r.bottom - innerHeight < 240 && !sub) box.lastElementChild.scrollIntoView({ block: 'nearest' });
  } else {
    const n = await getNote(l.noteId); if (!n || n.deleted) return;
    const root = document.createElement('div'); root.append(sanitize(n.html));
    putTips(root, l, items, ms); n.html = root.innerHTML;
    await saveLocal(n); scheduleSync();
  }
  toast(items.map(i => `${i.k}: ${i.x}`).join('\n'), 9000);
}
// 끝난 녹음의 받아쓴 글을 전사 노트에 옮겨 적는다. 앱이 꺼져 있던 동안 끝난 녹음도 여기서 되살린다.
async function collectRecs() {
  const was = live; live = null; tipsReset();
  clearTimeout(recTimer); recBar.hidden = true; $('#btn-rec').disabled = false;
  let list = [];
  try { list = await recorder.pending(); } catch { /* 다음에 켤 때 다시 본다 */ }
  const done = [];
  for (const p of list) {
    let n = p.subId ? await getNote(p.subId) : null;
    if (!n || n.deleted) {
      const par = p.noteId ? await getNote(p.noteId) : null;
      if (!par || par.deleted) { await recorder.ack(p.id); continue; }
      n = { id: p.subId || newId(), parent: p.noteId, kind: 'transcript', title: '전사 ' + stamp(p.at), html: '', strokes: [], createdAt: p.at, updatedAt: p.at, by: 'device' };
    }
    n.html = segsHtml(p.segs); n.rec = { ...n.rec, id: p.id, at: n.rec?.at || p.at, ms: p.ms };
    if (!p.segs.length) {
      // 한 줄도 받아쓰지 못했다. 까닭을 전사 노트에 남기고 오류 접수로도 보낸다(녹음 내용은 보내지 않는다).
      n.rec.why = [p.note, p.trace].filter(Boolean).join('\n').slice(0, 1500) || '받아쓰기 엔진이 아무 글도 내지 않았습니다.';
      noteError('operation', 'stt-empty', `받아쓴 글 없음 (녹음 ${fmtMs(p.ms)}, 엔진 ${p.engine || '?'}) ${stamp(Date.now())}`, n.rec.why); fixFlush();
    } else delete n.rec.why;
    await saveLocal(n); await recorder.ack(p.id);
    done.push(n);
  }
  if (done.length) scheduleSync(1000);
  await loadList(); renderSubs();
  const mine = was && done.find(n => n.rec.id === was.id);
  if (sub && done.some(n => n.id === sub.id)) showSub(done.find(n => n.id === sub.id));
  if (mine) minutesFor(mine.id);
  else if (done.length) toast('지난 녹음에서 받아쓴 글을 전사 노트에 옮겼습니다.', 5000);
  if (was && sub?.id === was.subId && !mine) { const n = await getNote(sub.id); if (n) showSub(n); }
}
// 전사 노트를 AI로 정리해 회의록 노트를 만든다. 원래 노트에 딸린 또 하나의 노트가 된다.
const minutesBusy = new Set();
function minutesHtml(out, t) {
  const box = document.createElement('div');
  box.append(Object.assign(document.createElement('div'), { textContent: new Date(t.rec?.at || t.createdAt).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' }) + (t.rec?.ms ? ` · 녹음 ${fmtMs(t.rec.ms)}` : '') }));
  let ul = null;
  for (const raw of out.split('\n')) {
    const l = raw.trim(); if (!l) continue;
    const h = l.match(/^#{1,3}\s*(.+)$/), li = l.match(/^[-*•]\s+(.+)$/);
    if (h) { ul = null; box.append(Object.assign(document.createElement('h2'), { textContent: h[1].replace(/\*\*/g, '') })); }
    else if (li) { if (!ul) { ul = document.createElement('ul'); box.append(ul); } ul.append(Object.assign(document.createElement('li'), { textContent: li[1].replace(/\*\*/g, '') })); }
    else { ul = null; box.append(Object.assign(document.createElement('div'), { textContent: l.replace(/\*\*/g, '') })); }
  }
  return box.innerHTML;
}
async function minutesFor(id) {
  if (minutesBusy.has(id)) { toast('이 전사의 회의록을 만들고 있습니다.'); return; }
  const t = await getNote(id); if (!t) return;
  const body = plain(t);
  if (body.replace(/\[[\d:]+\]/g, '').replace(/\s/g, '').length < 20) { toast('받아쓴 내용이 거의 없어 회의록은 만들지 않았습니다. 까닭은 전사 노트에 적어 두었습니다.', 7000); return; }
  minutesBusy.add(id);
  toast('회의록을 만드는 중… 길면 1~2분 걸립니다.', 180000);
  try {
    const r = await makeMinutes(body, (i, n) => toast(`회의록을 만드는 중… (${i}/${n})`, 180000));
    const now = Date.now();
    const m = { id: newId(), parent: t.parent, kind: 'minutes', title: '회의록 ' + stamp(t.rec?.at || t.createdAt), html: minutesHtml(r.text, t), strokes: [], createdAt: now, updatedAt: now, src: t.id, by: 'device' };
    await saveLocal(m); scheduleSync(1000);
    await loadList(); renderSubs();
    if (cur?.id === t.parent) showSub(m);
    toast(r.by === 'phone' ? '회의록을 만들었습니다. (폰 AI)' : '회의록을 만들었습니다.', 4000);
  } catch (e) { toast('회의록을 만들지 못했습니다: ' + e.message + ' 전사 노트의 「회의록 만들기」로 다시 할 수 있습니다.', 9000); }
  finally { minutesBusy.delete(id); }
}

// 설정의 「받아쓰기 점검」: 이 폰에서 어떤 받아쓰기를 쓸 수 있는지 보여 주고, 같은 내용을 오류 접수로 보낸다.
$('#stt-box').hidden = !recorder;
$('#btn-stt-check').addEventListener('click', async () => {
  const st = $('#stt-state'), out = $('#stt-out'), b = $('#btn-stt-check');
  b.disabled = true; st.textContent = '살펴보는 중… 1분쯤 걸릴 수 있습니다.';
  try {
    const text = await recorder.check(loadSettings().recLang || 'ko-KR');
    out.textContent = text; out.hidden = false;
    noteError('operation', 'stt-check', '받아쓰기 점검 ' + new Date().toLocaleString('ko-KR'), text); await fixFlush();
    st.textContent = '결과를 오류 접수로 보냈습니다.';
  } catch (e) { st.textContent = '실패: ' + e.message; }
  b.disabled = false;
});

// ---------- 동기화 상태 ----------
const statusEl = $('#sync-status');
onSync(async ev => {
  statusEl.classList.toggle('err', ev.state === 'error');
  statusEl.textContent = {
    off: '클라우드 미설정 · 이 기기에만 저장됩니다',
    syncing: ev.message || '동기화 중…',
    ok: '동기화됨 · ' + fmtDate(ev.at || Date.now()),
    error: '동기화 실패: ' + ev.message,
  }[ev.state];
  if (ev.state === 'ok' && ev.message) toast(ev.message, 6000);
  // 화면을 떠난 뒤에도 올리기가 이어지게 붙들어 둔 것을, 더 올릴 것이 없으면 푼다(실패하면 다음에 켤 때 이어 올린다).
  if (recorder?.release) { recorder.autoHold(ev.state !== 'off'); if (ev.state === 'off' || ev.state === 'error' || (ev.state === 'ok' && !ev.more)) recorder.release(); }
  if (ev.files && cur) { hydrate(text).then(layout); renderPages(); }
  if (!ev.changed?.length) return;
  await loadList();
  renderSubs();
  // 열어 둔 전사·회의록이 밖에서 바뀌었으면(서버 결과 등) 고치던 중이 아닐 때 새 글을 보여 준다.
  if (sub && ev.changed.includes(sub.id) && !subDirty && live?.subId !== sub.id) { const n = await getNote(sub.id); if (n && !n.deleted && n.html !== sub.html) showSub(n); else if (n) Object.assign(sub, n); }
  if (sub && ev.changed.includes(sub.id) && !subDirty && live?.subId !== sub.id) { const n = await getNote(sub.id); if (!n || n.deleted) closeSub(); else showSub(n); }
  if (cur && ev.changed.includes(cur.id)) {
    const n = await getNote(cur.id);
    if (!n || n.deleted) { closeEditor(); toast('다른 기기에서 이 노트를 삭제했습니다.'); }
    else if (dirty || (n.html === cur.html && n.title === cur.title && JSON.stringify(n.strokes) === JSON.stringify(cur.strokes))) { cur.notion = n.notion; }
    else { const y = scroll.scrollTop; show(n); scroll.scrollTop = y; }
  }
});
statusEl.addEventListener('click', () => loadSettings().cloud ? syncNow() : openSettings());
document.addEventListener('visibilitychange', () => { if (document.hidden) flush().then(flushSub).then(() => syncNow()); else { syncNow(); if (live) pollRec(); } });
addEventListener('online', () => syncNow());
setInterval(() => { if (!document.hidden) syncNow(); }, 60000);

// ---------- 설정 ----------
const form = $('#settings-form'), dlg = $('#dlg-settings'), F = form.elements;
let driveAbort = null;
function showCloudFields() { for (const el of form.querySelectorAll('[data-show]')) el.hidden = el.dataset.show !== F.cloud.value; }
F.cloud.addEventListener('change', showCloudFields);
function openSettings() {
  const s = loadSettings(), d = s.drive || {}, f = s.sftp || {}, n = s.notion || {};
  F.cloud.value = s.cloud || ''; F.theme.value = s.theme || ''; F.bio.checked = !!s.bio; F.handLang.value = s.handLang || 'ko'; $('#hand-wrap').hidden = !handAvailable();
  $('#pin-state').textContent = s.lock ? '설정됨' : '아직 없음'; $('#bio-wrap').hidden = platform !== 'mobile';
  F.driveClientId.value = d.clientId || ''; F.driveClientSecret.value = d.clientSecret || '';
  F.sftpHost.value = f.host || ''; F.sftpPort.value = f.port || 22; F.sftpUser.value = f.user || ''; F.sftpPassword.value = f.password || ''; F.sftpKey.value = f.key || ''; F.sftpDir.value = f.dir || 'cloudnote';
  F.notionToken.value = n.token || ''; F.notionParent.value = n.parent || ''; F.notionAuto.checked = !!n.auto;
  const a = s.ai || {}; F.aiUrl.value = a.url || ''; F.aiToken.value = ''; F.aiToken.placeholder = aiTokenSaved() ? '저장됨 (바꾸려면 새 암호를 넣으세요)' : ''; F.aiPhoneFirst.checked = a.phoneFirst !== false; F.recTips.checked = s.recTips !== false; $('#rec-tips-wrap').hidden = !recorder; aiSettingsState();
  driveState();
  $('#sftp-state').textContent = platform === 'web' ? 'SFTP는 설치한 앱에서만 쓸 수 있습니다.' : '';
  $('#notion-state').textContent = ''; $('#drive-code').hidden = true;
  showCloudFields(); dlg.showModal();
}
const sftpForm = () => ({ host: F.sftpHost.value.trim(), port: +F.sftpPort.value || 22, user: F.sftpUser.value.trim(), password: F.sftpPassword.value, key: F.sftpKey.value.trim(), dir: F.sftpDir.value.trim().replace(/\/+$/, '') || 'cloudnote' });
function collect() {
  const s = loadSettings(), old = s.sftp || {}, f = sftpForm();
  s.cloud = F.cloud.value; s.theme = F.theme.value; s.recTips = F.recTips.checked; s.bio = F.bio.checked; s.handLang = F.handLang.value;
  const d = s.drive || {};
  if ((d.clientId || '') !== F.driveClientId.value.trim() && d.mode !== 'account') Object.assign(d, { refreshToken: null, accessToken: null, folderId: null });
  s.drive = { ...d, clientId: F.driveClientId.value.trim(), clientSecret: F.driveClientSecret.value.trim() };
  s.sftp = { ...f, fingerprint: old.host === f.host && +old.port === f.port ? old.fingerprint : '' };
  s.notion = { token: F.notionToken.value.trim(), parent: F.notionParent.value.trim(), auto: F.notionAuto.checked };
  // 접속 암호 칸을 비워 두면 저장해 둔 암호를 그대로 쓴다. 새로 넣은 암호는 저장 직후 암호화한다.
  const af = aiForm(), oldAi = s.ai || {};
  s.ai = af.token ? { url: af.url, phoneFirst: af.phoneFirst, token: af.token } : { ...oldAi, url: af.url, phoneFirst: af.phoneFirst };
  saveSettings(s);
  sealAiToken().catch(e => toast('접속 암호를 암호화하지 못했습니다: ' + e.message, 6000));
  return s;
}
sealAiToken().catch(() => {});   // 예전 버전이 그대로 저장해 둔 암호가 있으면 암호화해 둔다
const aiForm = () => ({ url: F.aiUrl.value.trim().replace(/\/+$/, ''), token: F.aiToken.value.trim(), phoneFirst: F.aiPhoneFirst.checked });
async function aiSettingsState() {
  $('#ai-state').textContent = ''; $('#ai-phone-wrap').hidden = platform !== 'mobile';
  const hint = $('#ai-hint'), base = '요약, 할 일 뽑기, 글 다듬기, 번역을 노트 위쪽의 AI 도우미 버튼으로 씁니다. ';
  hint.textContent = base + (platform === 'mobile' ? '폰 AI 상태를 확인하는 중…' : '내 Spark 서버의 Claude가 처리합니다.');
  if (platform !== 'mobile') return;
  const st = await phoneAiStatus();
  hint.textContent = base + ({ available: '이 휴대폰의 AI(Gemini Nano)를 쓸 수 있습니다. 긴 글은 Spark의 Claude가 처리합니다.', downloading: '폰 AI를 내려받는 중입니다. 그동안은 Spark의 Claude가 처리합니다.', downloadable: '폰 AI를 처음 쓸 때 한 번 내려받습니다. 그동안은 Spark의 Claude가 처리합니다.' }[st] || '이 휴대폰은 폰 AI를 지원하지 않아 Spark의 Claude가 처리합니다.');
}
$('#btn-ai-test').addEventListener('click', async () => {
  const st = $('#ai-state'), a = aiForm();
  if (!a.token && !aiTokenSaved()) { st.textContent = '접속 암호를 먼저 넣어 주세요.'; return; }
  st.textContent = '연결하는 중…';
  try { const r = await sparkCheck(a); st.textContent = `연결 성공 (Claude ${r.model})`; }
  catch (e) { st.textContent = '실패: ' + (e.status ? `${e.message} (응답 ${e.status})` : `${a.url || AI_URL} 에 연결하지 못했습니다 (${e.message})`); }
});
$('#btn-settings').addEventListener('click', openSettings);
dlg.addEventListener('close', () => {
  driveAbort?.abort();
  if (dlg.returnValue === 'save') { collect(); applyTheme(); toast('저장했습니다.'); syncNow(); }
});

function driveState(msg) {
  const d = loadSettings().drive || {}, on = driveConnected(d);
  $('#drive-state').textContent = msg || (on ? (d.account ? d.account + ' 연결됨' : '연결됨') : '아직 연결 안 됨');
  $('#btn-drive-logout').hidden = !on;
  $('#btn-drive-login').hidden = platform === 'web';
  $('#drive-hint').textContent = platform === 'mobile' ? '휴대폰에 있는 Google 계정을 고르면 바로 연결됩니다.'
    : platform === 'pc' ? (builtinClient() || F.driveClientId.value.trim() ? '브라우저가 열리면 계정을 고르고 허용을 누르세요.' : '이 프로그램에는 Google 클라이언트가 들어 있지 않습니다. 아래 "직접 넣기"에 값을 넣고 로그인하세요.')
    : '브라우저에서는 아래 "직접 넣기"로만 연결할 수 있습니다.';
}
$('#btn-drive-login').addEventListener('click', async () => {
  const btn = $('#btn-drive-login'); btn.disabled = true;
  try {
    driveState(platform === 'pc' ? '브라우저에서 로그인해 주세요…' : '계정을 확인하는 중…');
    if (platform === 'mobile') await driveLoginMobile(); else await driveLoginPc(collect().drive);
    F.cloud.value = 'drive'; driveState(); toast('Google Drive에 연결했습니다.');
  } catch (e) { driveState('실패: ' + e.message); }
  btn.disabled = false;
});
$('#btn-drive-logout').addEventListener('click', () => { driveDisconnect(); driveState(); });
$('#btn-drive-connect').addEventListener('click', async () => {
  const st = $('#drive-state'), box = $('#drive-code');
  if (!F.driveClientId.value.trim() || !F.driveClientSecret.value.trim()) { st.textContent = '클라이언트 ID와 보안 비밀번호를 먼저 넣어 주세요.'; return; }
  const d = collect().drive;
  driveAbort?.abort(); driveAbort = new AbortController();
  try {
    st.textContent = '코드를 받는 중…';
    const start = await driveBegin(d);
    box.replaceChildren();
    const a = document.createElement('button'); a.type = 'button'; a.textContent = start.verification_url + ' 열기';
    a.addEventListener('click', () => openUrl(start.verification_url));
    const code = document.createElement('b'); code.textContent = start.user_code;
    box.append('아래 주소를 열고 이 코드를 입력하세요. ', document.createElement('br'), code, document.createElement('br'), a);
    box.hidden = false; st.textContent = '승인을 기다리는 중…';
    await drivePoll(d, start, driveAbort.signal);
    box.hidden = true; F.cloud.value = 'drive'; driveState();
  } catch (e) { st.textContent = '실패: ' + e.message; }
});
$('#btn-sftp-test').addEventListener('click', async () => {
  const st = $('#sftp-state'), old = loadSettings().sftp || {}, f = sftpForm();
  f.fingerprint = old.host === f.host && +old.port === f.port ? old.fingerprint || '' : '';
  st.textContent = '접속 중…';
  for (let retry = 0; ; retry++) {
    try {
      const r = await sftpRun(f, [{ op: 'list' }]);
      st.textContent = `연결 성공 (파일 ${r[0].files.length}개)`; return;
    } catch (e) {
      if (!retry && /FINGERPRINT_MISMATCH/.test(e.message) && await confirmBox('서버의 호스트 키가 지난번과 다릅니다.\n서버를 새로 설치했다면 정상입니다. 새 키를 믿고 계속할까요?', '계속')) {
        const s = loadSettings(); s.sftp = { ...s.sftp, fingerprint: '' }; saveSettings(s); f.fingerprint = ''; continue;
      }
      st.textContent = '실패: ' + e.message; return;
    }
  }
});
$('#btn-notion-test').addEventListener('click', async () => {
  const st = $('#notion-state'); st.textContent = '확인 중…';
  try { st.textContent = '연결됨: ' + await notionTest({ token: F.notionToken.value.trim(), parent: F.notionParent.value.trim() }); }
  catch (e) { st.textContent = '실패: ' + e.message; }
});

// ---------- 앱 업데이트 (설치한 앱) ----------
// 삼성 폰은 「자동 차단」이 켜져 있으면 앱이 받은 업데이트 설치를 막는다. 설치 전에 끄라고 알리고 설정 화면으로 보낸다.
const AUTO_BLOCKER_MSG = '삼성 「자동 차단」이 켜져 있으면 업데이트 설치가 막힙니다.\n설정 › 보안 및 개인정보 보호 › 자동 차단을 끈 뒤 돌아와 주세요. 설치가 끝나면 다시 켜도 됩니다.';
let samsung = false, updating = false;
async function autoBlockerGuide(head) {
  const r = await choiceBox(head + '\n' + AUTO_BLOCKER_MSG, '설정 열기', '이미 껐어요');
  if (r === 'alt') return true;
  if (r !== 'ok') return false;
  try { await update.openSecuritySettings(); } catch (e) { toast(e.message); return false; }
  // 설정에서 돌아오면 바로 이어서 설치할지 묻는다.
  await backToApp();
  return confirmBox('자동 차단을 껐으면 업데이트를 설치할까요?', '업데이트');
}
// 돌아올 때까지(화면이 다시 보일 때까지) 기다린다.
const backToApp = async () => {
  await new Promise(res => { const f = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', f); res(); } }; document.addEventListener('visibilitychange', f); });
  await new Promise(res => setTimeout(res, 300));
};
// 「이 출처 허용」이 꺼져 있으면 내려받기 전에 알리고 설정 화면으로 보낸다. 돌아오면 이어서 진행한다.
async function installSourceGuide() {
  let i; try { i = await update.info(); } catch { return true; }
  if (i.canInstall !== false) return true;
  if (!await confirmBox('이 앱이 업데이트를 설치하려면 허용이 필요합니다.\n설정 화면에서 「이 출처 허용」을 켠 뒤 돌아와 주세요.', '설정 열기')) return false;
  try { await update.openInstallSources(); } catch (e) { toast(e.message); return false; }
  await backToApp();
  try { if ((await update.info()).canInstall === false) { toast('허용하지 않아 업데이트를 멈췄습니다.', 5000); return false; } } catch { /* 모르면 진행 */ }
  return true;
}
async function runUpdate() {
  if (updating) return;
  updating = true;
  try {
    if (!await installSourceGuide()) return;
    if (samsung && !await autoBlockerGuide('업데이트 전에 확인해 주세요.')) return;
    await flush();
    toast('업데이트를 내려받는 중…', 60000);
    await update.install();
    if (platform === 'mobile') toast('설치 화면이 뜨면 "업데이트"를 눌러 주세요.', 6000);
  } catch (e) { toast('업데이트 실패: ' + e.message, 6000); if (!/연결|네트워크/.test(e.message)) reportError('update', e); }
  finally { updating = false; }
}
function showUpdate(r) {
  const b = $('#update-banner');
  if (!r?.update) { b.hidden = true; return; }
  const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = '업데이트';
  btn.addEventListener('click', runUpdate);
  const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', '닫기');
  x.addEventListener('click', () => { b.hidden = true; });
  const t = document.createElement('span'); t.textContent = `새 버전 ${r.versionName}이 있습니다.`;
  b.replaceChildren(t, btn, x); b.hidden = false;
}
// 앱을 켤 때 한 번 확인하고, 새 버전이 있으면 띠와 알림 창으로 알린다. 서버에 닿지 않으면 조용히 넘어간다.
async function startupUpdateCheck() {
  if (!update) return;
  try { samsung = !!(await update.info()).samsung; } catch { /* 모르면 삼성이 아닌 것으로 본다 */ }
  let r;
  try { r = await update.check(); } catch { return; }
  showUpdate(r);
  if (r.update && await confirmBox(`새 버전 ${r.versionName}이 있습니다.` + (r.notes ? '\n' + r.notes : '') + '\n지금 업데이트할까요?', '업데이트')) runUpdate();
}
if (update) {
  $('#update-box').hidden = false;
  $('#btn-settings').addEventListener('click', async () => {
    $('#update-state').textContent = '';
    try { const i = await update.info(); samsung = !!i.samsung; $('#update-version').textContent = `지금 버전 ${i.versionName}`; $('#update-security').hidden = !samsung; } catch { /* 버전 표시만 생략 */ }
  });
  $('#btn-update-check').addEventListener('click', async () => {
    const st = $('#update-state'); st.textContent = '확인 중…';
    try {
      const r = await update.check(); showUpdate(r);
      if (!r.update) { st.textContent = '최신 버전입니다.'; return; }
      st.textContent = `새 버전 ${r.versionName}이 있습니다.`;
      if (await confirmBox(`새 버전 ${r.versionName}이 있습니다.` + (r.notes ? '\n' + r.notes : '') + '\n지금 업데이트할까요?', '업데이트')) runUpdate();
    } catch (e) { st.textContent = '실패: ' + e.message; }
  });
  $('#btn-update-security').addEventListener('click', () => update.openSecuritySettings().catch(e => toast(e.message)));
  addEventListener('appInstallFailed', async ev => {
    const m = ev.message || '';
    reportError('update-install', new Error(m || '설치 실패'));
    if (samsung) { if (await autoBlockerGuide('업데이트를 설치하지 못했습니다. ' + m)) runUpdate(); }
    else toast('업데이트를 설치하지 못했습니다: ' + m, 6000);
  });
}

// ---------- 오류 신고 ----------
// 사용자가 직접 적어 보내는 신고. 함께 가는 것(버전, 기기, 설정의 켜짐·꺼짐, 최근에 누른 단추 이름)을 같은 창에서 보여 준다.
if (fixKey) {
  $('#report-box').hidden = false;
  const onoff = v => v ? '켜짐' : '꺼짐';
  const state = () => {
    const s = loadSettings();
    return [`저장 위치: ${s.cloud === 'drive' ? 'Google Drive' : s.cloud === 'sftp' ? 'SFTP' : '이 기기만'}`, `동기화 오류: ${statusEl.classList.contains('err') ? '있음' : '없음'}`,
      `Notion 자동 보내기: ${onoff(s.notion?.auto)}`, `AI 주소 설정: ${onoff(s.ai?.url)}`, `잠금 비밀번호: ${onoff(s.lock)}`,
      `화면 테마: ${s.theme || '기기 설정'}`, `노트 수: ${notes.length}`, `화면: ${innerWidth}x${innerHeight}`, `녹음 중: ${onoff(live)}`, `인터넷: ${onoff(navigator.onLine)}`].join('\n');
  };
  const preview = () => {
    const r = userReportDraft($('#report-text').value, state());
    $('#report-preview').textContent = `적은 글: ${r.summary || '(아직 없음)'}\n앱: ${r.app} ${r.version}\n기기: ${r.machine} · ${r.os}\n시각: ${r.time}\n\n[상태]\n${state()}\n\n[최근에 누른 단추]\n${r.log || '(없음)'}`;
  };
  $('#btn-report').addEventListener('click', () => { $('#report-text').value = ''; $('#report-state').textContent = ''; preview(); $('#dlg-report').showModal(); });
  $('#report-text').addEventListener('input', preview);
  $('#btn-report-send').addEventListener('click', async () => {
    const text = $('#report-text').value.trim(), b = $('#btn-report-send');
    if (!text) { toast('어떤 문제인지 한두 줄 적어 주세요.'); return; }
    b.disabled = true; b.textContent = '보내는 중…';
    try {
      const r = await userReport(text, state());
      $('#report-state').textContent = r === 'sent' ? '보냈습니다.' : '연결되면 보냅니다.';
      $('#dlg-report').close(); toast(r === 'sent' ? '신고를 보냈습니다.' : '지금은 연결되지 않아 보관했습니다. 연결되면 보냅니다.', 4000);
    } catch (e) { toast(e.message); }
    finally { b.disabled = false; b.textContent = '보내기'; }
  });
}

// ---------- 시작 ----------
setMode('text'); renderTools();
await loadSummaries();
await loadList();
if (!narrow() && notes[0]) openNote(notes[0].id);
syncNow();
startupUpdateCheck();
fixStart();
// 앱이 다시 떴을 때 녹음이 돌고 있으면 이어서 보여 주고, 그사이 끝난 녹음이 있으면 전사 노트에 옮긴다.
if (recorder) recorder.poll(0).then(r => {
  if (r.running) { live = { id: r.id, noteId: r.noteId, subId: r.subId, at: Date.now() - (r.ms || 0), segs: r.segs || [], saved: 0 }; $('#btn-rec').disabled = true; pollRec(); }
  else collectRecs();
}).catch(() => {});
