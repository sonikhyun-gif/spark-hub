// 보기 고르기(select#view)를 알약 모양 버튼 줄로 보여 준다. select 는 그대로 두고 값만 바꿔 change 를 보낸다.
const sel = document.getElementById('view'), box = document.getElementById('view-chips'), title = document.getElementById('side-title');
const label = o => {
  const v = o.value, n = (o.textContent.match(/\((\d+)\)\s*$/) || [])[1];
  if (v === 'all') return ['전체' + (n ? ' ' + n : ''), '모든 노트'];
  if (v === 'fav') return ['즐겨찾기', '즐겨찾기'];
  if (v === 'trash') return ['휴지통' + (n > 0 ? ' ' + n : ''), '휴지통'];
  if (v.startsWith('f:')) return [v.slice(2), v.slice(2)];
  if (v.startsWith('t:')) return ['#' + v.slice(2), '#' + v.slice(2)];
  return [o.textContent, o.textContent];
};
function mark() {
  for (const b of box.children) { const on = b.dataset.v === sel.value; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); if (on && title) title.textContent = b.dataset.t; }
  for (const b of document.querySelectorAll('#rail [data-v]')) b.classList.toggle('on', b.dataset.v === sel.value);
}
function render() {
  box.replaceChildren(...[...sel.options].map(o => {
    const b = document.createElement('button'), [chip, head] = label(o);
    b.type = 'button'; b.dataset.v = o.value; b.dataset.t = head; b.textContent = chip; return b;
  }));
  mark();
}
if (sel && box) {
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.dataset.v === sel.value) return;
    sel.value = b.dataset.v; sel.dispatchEvent(new Event('change', { bubbles: true })); mark();
  });
  sel.addEventListener('change', mark);
  new MutationObserver(render).observe(sel, { childList: true });
  box.hidden = false; box.parentElement.classList.add('chips-on'); render();
}

// PC 왼쪽 아이콘 줄: 보기 바꾸기와, 이미 있는 버튼(동기화·설정) 대신 누르기.
document.getElementById('rail')?.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.click) document.getElementById(b.dataset.click)?.click();
  else if (b.dataset.v && sel && b.dataset.v !== sel.value) { sel.value = b.dataset.v; sel.dispatchEvent(new Event('change', { bubbles: true })); mark(); }
});
// 손글씨 도구: 아이콘만 보이므로 이름을 풍선말로 달고, 굵기·레이어 같은 덜 쓰는 것은 접어 둔다.
const tools = document.getElementById('tools'), more = document.getElementById('btn-tool-more'), editor = document.getElementById('editor');
if (tools) for (const b of tools.children) { const n = (b.lastChild?.textContent || b.textContent).trim(); b.title = n; b.setAttribute('aria-label', n); }
more?.addEventListener('click', () => { const on = editor.classList.toggle('opts-open'); more.setAttribute('aria-expanded', on); });
// 목록은 처음 한 번 카드 보기로 시작한다. 그 뒤로는 사용자가 고른 대로 둔다.
try {
  if (!localStorage.getItem('cn-card-default')) {
    localStorage.setItem('cn-card-default', '1');
    if (!document.getElementById('list').classList.contains('grid')) document.getElementById('btn-list-mode').click();
  }
} catch { /* 저장소를 못 쓰면 그대로 둔다 */ }
