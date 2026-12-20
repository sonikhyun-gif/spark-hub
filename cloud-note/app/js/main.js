import { getNote, allNotes, saveLocal, newId, loadSettings, saveSettings } from './store.js';
import { Ink, PAGE_W, COLOR_ROWS, HL_COLORS, TOOLS, inkBottom, drawStroke, sampleStroke } from './ink.js';
import { onSync, syncNow, scheduleSync, setBeforeSync } from './sync.js';
import { driveBegin, drivePoll, sftpRun } from './cloud.js';
import { sendToNotion, notionTest } from './notion.js';
import { platform, openUrl } from './bridge.js';

const $ = s => document.querySelector(s);
const app = $('#app'), list = $('#list'), titleEl = $('#title'), text = $('#text'), scroll = $('#scroll'), wrap = $('#wrap'), paper = $('#paper');
let notes = [], cur = null, dirty = false, saveTimer = 0, mode = 'text';

// ---------- 작은 도구들 ----------
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function confirmBox(msg, okLabel = '확인') {
  const d = $('#dlg-confirm');
  $('#confirm-msg').textContent = msg; $('#confirm-ok').textContent = okLabel;
  d.returnValue = ''; d.showModal();
  return new Promise(r => d.addEventListener('close', () => r(d.returnValue === 'ok'), { once: true }));
}
// 클라우드에서 온 내용도 화면에 넣으므로 허용한 태그만 남긴다.
const OK = new Set(['DIV', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'SPAN']);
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
        if (OK.has(t)) walk(c, to.appendChild(document.createElement(t))); else walk(c, to);
      }
    }
  })(src, out);
  return out;
}
const plainCache = new Map();
function plain(n) {
  const k = n.id + ':' + n.updatedAt;
  if (!plainCache.has(k)) {
    const html = (n.html || '').replace(/<\/?(div|p|h[1-3]|li)[^>]*>|<br\s*\/?>/gi, '\n');
    plainCache.set(k, new DOMParser().parseFromString(html, 'text/html').body.textContent.trim());
  }
  return plainCache.get(k);
}
const fmtDate = t => {
  const d = new Date(t), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
};
const narrow = () => matchMedia('(max-width:720px)').matches;

// ---------- 노트 목록 ----------
async function loadList() {
  notes = (await allNotes()).filter(n => !n.deleted).sort((a, b) => b.updatedAt - a.updatedAt);
  renderList();
}
function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  list.replaceChildren();
  const shown = notes.filter(n => !q || (n.title || '').toLowerCase().includes(q) || plain(n).toLowerCase().includes(q));
  if (!shown.length) {
    const li = document.createElement('li'); li.className = 'none';
    li.textContent = q ? '찾는 노트가 없습니다.' : '아직 노트가 없습니다.';
    list.append(li); return;
  }
  for (const n of shown) {
    const body = plain(n), lines = body.split('\n').filter(Boolean);
    const li = document.createElement('li'); li.dataset.id = n.id;
    if (cur?.id === n.id) li.className = 'sel';
    const t = document.createElement('div'); t.className = 't';
    t.textContent = n.title || lines[0] || (n.strokes?.length ? '손글씨 노트' : '새 노트');
    const s = document.createElement('div'); s.className = 's';
    const d = document.createElement('span'); d.textContent = fmtDate(n.updatedAt);
    const p = document.createElement('span'); p.textContent = (n.title ? lines[0] : lines[1]) || (n.strokes?.length ? '✎ 손글씨' : '');
    s.append(d, p); li.append(t, s); list.append(li);
  }
}
list.addEventListener('click', e => { const li = e.target.closest('li[data-id]'); if (li) openNote(li.dataset.id); });
$('#search').addEventListener('input', renderList);

// ---------- 편집기 ----------
const ink = new Ink({
  scroll, wrap, host: $('#ink'),
  onChange: () => { markDirty(); layout(); },
  onPen: () => { $('#finger').checked = false; toast('펜을 감지했습니다. 이제 손가락은 화면을 밀 때만 쓰고, 펜을 쓰는 동안 손바닥은 무시합니다.', 4000); },
});

let lastSize = '';
function layout() {
  if (!cur) return;
  const w = Math.min(scroll.clientWidth - (narrow() ? 16 : 28), 728), s = w / PAGE_W;
  const H = Math.ceil(Math.max((scroll.clientHeight - 30) / s, text.offsetHeight, inkBottom(ink.strokes) + 300));
  paper.style.height = H + 'px'; paper.style.transform = `scale(${s})`;
  wrap.style.width = w + 'px'; wrap.style.height = H * s + 'px';
  const size = [scroll.clientWidth, scroll.clientHeight, s, devicePixelRatio].join();
  if (size !== lastSize) { lastSize = size; ink.resize(s); } else ink.redraw();
}
new ResizeObserver(layout).observe(scroll);

function show(note) {
  cur = note; dirty = false;
  titleEl.value = note.title || '';
  text.replaceChildren(sanitize(note.html));
  ink.load(note.strokes ||= []);
  $('#editor').hidden = false; $('#empty').hidden = true;
  app.classList.add('editing');
  if (narrow() && !history.state?.ed) history.pushState({ ed: 1 }, '');
  scroll.scrollTop = 0;
  layout(); renderList();
}
async function openNote(id) {
  if (cur?.id === id) { app.classList.add('editing'); if (narrow() && !history.state?.ed) history.pushState({ ed: 1 }, ''); return; }
  await flush();
  const n = await getNote(id);
  if (n) show(n);
}
async function newNote() {
  await flush();
  const now = Date.now();
  show({ id: newId(), title: '', html: '', strokes: [], createdAt: now, updatedAt: now });
  if (mode === 'text') titleEl.focus();
}
function closeEditor() {
  cur = null; $('#editor').hidden = true; $('#empty').hidden = false;
  app.classList.remove('editing'); renderList();
}
function markDirty() { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 700); }
async function flush() {
  clearTimeout(saveTimer);
  if (!cur || !dirty) return;
  dirty = false;
  cur.title = titleEl.value.trim();
  cur.html = text.textContent.trim() || text.querySelector('li') ? text.innerHTML : '';
  cur.strokes = ink.strokes;
  await saveLocal(cur);
  await loadList();
  scheduleSync();
}
setBeforeSync(flush);

titleEl.addEventListener('input', markDirty);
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
}
$('#mode').addEventListener('click', e => { const m = e.target.closest('button')?.dataset.mode; if (m) setMode(m); });

// 글자 도구: 버튼을 눌러도 선택 영역이 풀리지 않게 pointerdown을 막는다.
$('#text-tools').addEventListener('pointerdown', e => e.preventDefault());
$('#text-tools').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  text.focus();
  if (b.dataset.cmd) document.execCommand(b.dataset.cmd);
  else document.execCommand('formatBlock', false, `<${b.dataset.block}>`);
  markDirty(); layout();
});

// 손글씨 도구와 팔레트
const pop = $('#color-pop'), grid = $('#color-grid');
for (const [t, label] of Object.entries(TOOLS)) { const b = document.createElement('button'); b.dataset.tool = t; b.textContent = label; $('#tools').append(b); }
const swatch = (col, cur) => { const b = document.createElement('button'); b.type = 'button'; b.style.background = col; b.dataset.c = col; b.title = col; b.classList.toggle('on', col === cur); return b; };
function renderTools() {
  const t = ink.tool, c = ink.cfg[t], eraser = t === 'eraser';
  for (const b of $('#tools').children) b.classList.toggle('on', b.dataset.tool === t);
  for (const id of ['#btn-color', '#swatches', '#alpha-wrap', '#preview']) $(id).hidden = eraser;
  if (eraser) pop.hidden = true;
  $('#width').value = c.w;
  $('#finger').checked = ink.fingerDraw;
  if (eraser) return;
  $('#btn-color').style.background = c.c;
  $('#alpha').value = Math.round(c.a * 100);
  $('#color').value = c.c;
  // 도구 막대에는 최근 쓴 색, 펼친 색상표에는 전체 색.
  $('#swatches').replaceChildren(...(t === 'hl' ? HL_COLORS.slice(0, 5) : ink.cfg.recent).map(col => swatch(col, c.c)));
  grid.replaceChildren();
  const rows = t === 'hl' ? [HL_COLORS, ...COLOR_ROWS] : [...COLOR_ROWS, HL_COLORS];
  rows.forEach((row, i) => {
    if ((t === 'hl' && i === 1) || (t !== 'hl' && i === rows.length - 1)) { const g = document.createElement('div'); g.className = 'gap'; grid.append(g); }
    grid.append(...row.map(col => swatch(col, c.c)));
  });
  // 미리보기: 지금 설정으로 그은 견본 획
  const pv = $('#preview'), ctx = pv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, pv.width, pv.height); ctx.setTransform(2, 0, 0, 2, 0, 0);
  drawStroke(ctx, sampleStroke(c, t, pv.width / 2, pv.height / 2));
}
function setColor(col) {
  const t = ink.tool;
  ink.cfg[t].c = col;
  if (t !== 'hl') ink.cfg.recent = [col, ...ink.cfg.recent.filter(x => x !== col)].slice(0, 6);
  ink.saveCfg(); renderTools();
}
$('#tools').addEventListener('click', e => { const t = e.target.closest('button')?.dataset.tool; if (t) { ink.tool = t; renderTools(); } });
$('#swatches').addEventListener('click', e => { if (e.target.dataset.c) { ink.cfg[ink.tool].c = e.target.dataset.c; ink.saveCfg(); renderTools(); } });
grid.addEventListener('click', e => { if (e.target.dataset.c) { setColor(e.target.dataset.c); pop.hidden = true; } });
$('#btn-color').addEventListener('click', e => {
  pop.hidden = !pop.hidden;
  if (pop.hidden) return;
  // 색 버튼 바로 아래에 펼친다. 화면 밖으로 나가면 안쪽으로 당긴다.
  const ed = $('#editor').getBoundingClientRect(), r = e.currentTarget.getBoundingClientRect();
  pop.style.top = r.bottom - ed.top + 6 + 'px';
  pop.style.left = Math.max(8, Math.min(r.left - ed.left - 8, ed.width - pop.offsetWidth - 8)) + 'px';
});
$('#color').addEventListener('change', e => setColor(e.target.value));
addEventListener('pointerdown', e => { if (!pop.hidden && !e.target.closest('#color-pop,#btn-color')) pop.hidden = true; }, true);
$('#width').addEventListener('input', e => { ink.cfg[ink.tool].w = +e.target.value; ink.saveCfg(); renderTools(); });
$('#alpha').addEventListener('input', e => { ink.cfg[ink.tool].a = e.target.value / 100; ink.saveCfg(); renderTools(); });
$('#finger').addEventListener('change', e => { ink.fingerDraw = e.target.checked; });

const undo = () => mode === 'draw' ? ink.undo() : (text.focus(), document.execCommand('undo'));
const redo = () => mode === 'draw' ? ink.redo() : (text.focus(), document.execCommand('redo'));
$('#btn-undo').addEventListener('click', undo);
$('#btn-redo').addEventListener('click', redo);
addEventListener('keydown', e => {
  if (mode !== 'draw' || !cur || !(e.ctrlKey || e.metaKey) || e.target.matches('input,textarea')) return;
  const k = e.key.toLowerCase();
  if (k === 'z') { e.preventDefault(); e.shiftKey ? ink.redo() : ink.undo(); } else if (k === 'y') { e.preventDefault(); ink.redo(); }
});

$('#btn-new').addEventListener('click', newNote);
$('#btn-back').addEventListener('click', () => history.state?.ed ? history.back() : backToList());
async function backToList() { await flush(); app.classList.remove('editing'); }
addEventListener('popstate', backToList);

$('#btn-del').addEventListener('click', async () => {
  if (!cur || !await confirmBox('이 노트를 삭제할까요?\n연결된 다른 기기에서도 지워집니다.', '삭제')) return;
  clearTimeout(saveTimer); dirty = false;
  const n = cur;
  if (await getNote(n.id)) { await saveLocal({ id: n.id, deleted: true, title: '', html: '', strokes: [], createdAt: n.createdAt, updatedAt: Date.now() }, { touch: false }); scheduleSync(500); }
  closeEditor(); await loadList();
  if (history.state?.ed) history.back();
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

// ---------- 동기화 상태 ----------
const statusEl = $('#sync-status');
onSync(async ev => {
  statusEl.classList.toggle('err', ev.state === 'error');
  statusEl.textContent = {
    off: '클라우드 미설정 · 이 기기에만 저장됩니다',
    syncing: '동기화 중…',
    ok: '동기화됨 · ' + fmtDate(ev.at || Date.now()),
    error: '동기화 실패: ' + ev.message,
  }[ev.state];
  if (ev.state === 'ok' && ev.message) toast(ev.message, 6000);
  if (!ev.changed?.length) return;
  await loadList();
  if (cur && ev.changed.includes(cur.id)) {
    const n = await getNote(cur.id);
    if (!n || n.deleted) { closeEditor(); toast('다른 기기에서 이 노트를 삭제했습니다.'); }
    else if (dirty || (n.html === cur.html && n.title === cur.title && JSON.stringify(n.strokes) === JSON.stringify(cur.strokes))) { cur.notion = n.notion; }
    else { const y = scroll.scrollTop; show(n); scroll.scrollTop = y; }
  }
});
statusEl.addEventListener('click', () => loadSettings().cloud ? syncNow() : openSettings());
document.addEventListener('visibilitychange', () => { if (document.hidden) flush().then(() => syncNow()); else syncNow(); });
addEventListener('online', () => syncNow());
setInterval(() => { if (!document.hidden) syncNow(); }, 60000);

// ---------- 설정 ----------
const form = $('#settings-form'), dlg = $('#dlg-settings'), F = form.elements;
let driveAbort = null;
function showCloudFields() { for (const el of form.querySelectorAll('[data-show]')) el.hidden = el.dataset.show !== F.cloud.value; }
F.cloud.addEventListener('change', showCloudFields);
function openSettings() {
  const s = loadSettings(), d = s.drive || {}, f = s.sftp || {}, n = s.notion || {};
  F.cloud.value = s.cloud || '';
  F.driveClientId.value = d.clientId || ''; F.driveClientSecret.value = d.clientSecret || '';
  F.sftpHost.value = f.host || ''; F.sftpPort.value = f.port || 22; F.sftpUser.value = f.user || ''; F.sftpPassword.value = f.password || ''; F.sftpKey.value = f.key || ''; F.sftpDir.value = f.dir || 'cloudnote';
  F.notionToken.value = n.token || ''; F.notionParent.value = n.parent || ''; F.notionAuto.checked = !!n.auto;
  $('#drive-state').textContent = d.refreshToken ? '연결됨' : '아직 연결 안 됨';
  $('#sftp-state').textContent = platform === 'web' ? 'SFTP는 설치한 앱에서만 쓸 수 있습니다.' : '';
  $('#notion-state').textContent = ''; $('#drive-code').hidden = true;
  showCloudFields(); dlg.showModal();
}
const sftpForm = () => ({ host: F.sftpHost.value.trim(), port: +F.sftpPort.value || 22, user: F.sftpUser.value.trim(), password: F.sftpPassword.value, key: F.sftpKey.value.trim(), dir: F.sftpDir.value.trim().replace(/\/+$/, '') || 'cloudnote' });
function collect() {
  const s = loadSettings(), old = s.sftp || {}, f = sftpForm();
  s.cloud = F.cloud.value;
  const d = s.drive || {};
  if (d.clientId !== F.driveClientId.value.trim()) Object.assign(d, { refreshToken: null, accessToken: null, folderId: null });
  s.drive = { ...d, clientId: F.driveClientId.value.trim(), clientSecret: F.driveClientSecret.value.trim() };
  s.sftp = { ...f, fingerprint: old.host === f.host && +old.port === f.port ? old.fingerprint : '' };
  s.notion = { token: F.notionToken.value.trim(), parent: F.notionParent.value.trim(), auto: F.notionAuto.checked };
  saveSettings(s);
  return s;
}
$('#btn-settings').addEventListener('click', openSettings);
dlg.addEventListener('close', () => {
  driveAbort?.abort();
  if (dlg.returnValue === 'save') { collect(); toast('저장했습니다.'); syncNow(); }
});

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
    box.hidden = true; st.textContent = '연결됨'; F.cloud.value = 'drive';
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

// ---------- 시작 ----------
setMode('text'); renderTools();
await loadList();
if (!narrow() && notes[0]) openNote(notes[0].id);
syncNow();
