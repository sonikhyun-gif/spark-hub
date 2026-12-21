// 첨부(사진·파일·PDF 쪽)와 내보내기(그림 저장·인쇄). 첨부는 기기 저장소의 files에 두고, 노트에는 id만 적는다.
import { getFile, putFile, newId } from './store.js';
import { platform, saveFile, nativePrint } from './bridge.js';
import { drawStroke, PAGE_W } from './ink.js';

export const picking = { on: false };
const MAX_FILE = 8 * 1024 * 1024;
const readUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('그림을 읽지 못했습니다.')); i.src = src; });

// 파일을 고르게 한다. capture를 주면 휴대폰에서 카메라를 바로 연다.
export function pickFile(accept, capture) {
  return new Promise(res => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept;
    if (capture) i.capture = 'environment';
    // 파일 고르는 창이 떠 있는 동안에는 앱이 가려져도 잠긴 노트를 닫지 않게 표시해 둔다.
    picking.on = true; const end = v => { setTimeout(() => { picking.on = false; }, 1500); res(v); };
    i.onchange = () => end(i.files[0] || null);
    i.oncancel = () => end(null);
    i.click();
  });
}
// 사진을 알맞은 크기의 JPEG로 줄여 저장한다. scan이면 문서 스캔처럼 종이는 희게, 글자는 진하게 만든다.
export async function addImage(blob, { scan = false, max = 1600 } = {}) {
  const img = await loadImg(await readUrl(blob));
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
  if (scan) scanLook(c);
  return storeCanvas(c, scan ? 0.8 : 0.85);
}
async function storeCanvas(c, q) {
  const id = newId();
  await putFile({ id, type: 'image/jpeg', name: id + '.jpg', w: c.width, h: c.height, data: c.toDataURL('image/jpeg', q) });
  return { id, w: c.width, h: c.height };
}
// 조명 얼룩을 걷어 낸다: 흐리게 뭉갠 그림을 "종이 밝기"로 보고 그것으로 나눈 뒤 대비를 올린다.
function scanLook(c) {
  const ctx = c.getContext('2d'), w = c.width, h = c.height;
  const b = document.createElement('canvas'); b.width = Math.ceil(w / 8); b.height = Math.ceil(h / 8);
  const bx = b.getContext('2d'); bx.filter = 'blur(6px)'; bx.drawImage(c, 0, 0, b.width, b.height);
  const big = document.createElement('canvas'); big.width = w; big.height = h;
  big.getContext('2d').drawImage(b, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h), bg = big.getContext('2d').getImageData(0, 0, w, h).data, d = src.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2], p = Math.max(40, 0.299 * bg[i] + 0.587 * bg[i + 1] + 0.114 * bg[i + 2]);
    let v = Math.min(1, g / p);
    v = v > 0.92 ? 1 : Math.max(0, (v - 0.35) / 0.57);   // 종이는 완전히 희게, 글자는 더 진하게
    d[i] = d[i + 1] = d[i + 2] = Math.round(v * 255);
  }
  ctx.putImageData(src, 0, 0);
}
export async function addAttachment(blob) {
  if (blob.size > MAX_FILE) throw new Error('첨부 파일은 8MB까지 넣을 수 있습니다.');
  const id = newId();
  await putFile({ id, type: blob.type || 'application/octet-stream', name: blob.name || '파일', data: await readUrl(blob) });
  return { id, name: blob.name || '파일' };
}
// PDF의 각 쪽을 그림으로 바꿔 저장한다. 쪽마다 { f: 파일 id, h: 종이 좌표 높이 }.
export async function importPdf(blob, onProgress) {
  const pdfjs = await import('../vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
  if (doc.numPages > 80) throw new Error('PDF는 80쪽까지 불러올 수 있습니다. (이 파일은 ' + doc.numPages + '쪽)');
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    onProgress?.(n, doc.numPages);
    const page = await doc.getPage(n), v0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: 1100 / v0.width });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const f = await storeCanvas(c, 0.82);
    pages.push({ f: f.id, h: Math.round(PAGE_W * c.height / c.width) });
    page.cleanup();
  }
  await doc.destroy();
  return pages;
}

// 화면에 넣은 첨부 요소(img[data-f])에 실제 그림을 채운다. 없는 것(아직 안 받아진 것)은 건너뛴다.
export async function hydrate(root) {
  for (const el of root.querySelectorAll('img[data-f]')) {
    if (el.src) continue;
    const f = await getFile(el.dataset.f);
    if (f) el.src = f.data; else el.alt = '(그림을 아직 받지 못했습니다)';
  }
}
// 노트가 쓰는 첨부 id 목록
export function fileIds(note) {
  const ids = new Set((note.pages || []).map(p => p.f));
  for (const m of (note.html || '').matchAll(/data-f="([a-z0-9]+)"/g)) ids.add(m[1]);
  return [...ids];
}
export async function saveAttachment(id) {
  const f = await getFile(id);
  if (!f) throw new Error('이 기기에 아직 받아지지 않은 파일입니다. 동기화한 뒤 다시 해 보세요.');
  return saveFile(f.name, f.data);
}

// ---------- 내보내기 ----------
const TEXT_CSS = `div.t{padding:22px 26px 0;font:16px/1.6 system-ui,"Malgun Gothic","Apple SD Gothic Neo",sans-serif;color:INK;word-break:break-word;overflow-wrap:anywhere}
h1{font-size:24px;margin:.2em 0}h2{font-size:19px;margin:.2em 0}h3{font-size:16.5px;margin:.2em 0}ul,ol{margin:.2em 0;padding-left:1.5em}
blockquote{margin:.3em 0;padding:.1em 0 .1em .8em;border-left:3px solid #b9b5aa}hr{border:0;border-top:1px solid #b9b5aa;margin:.7em 0}
ul.check{list-style:none;padding-left:0}ul.check li{position:relative;padding-left:1.6em}ul.check li::before{content:"☐";position:absolute;left:0}ul.check li.done::before{content:"☑"}ul.check li.done{text-decoration:line-through;opacity:.55}
img{max-width:100%}a.file{display:inline-block;border:1px solid #ccc;border-radius:8px;padding:2px 8px}`;
// 노트 한 장을 캔버스에 그린다: 배경, PDF 쪽, 글자, 손글씨 순서.
export async function renderNote({ textEl, strokes, bg, pages, height, dark }, scale = 2) {
  const c = document.createElement('canvas'); c.width = PAGE_W * scale; c.height = Math.round(height * scale);
  const ctx = c.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = bg?.c || '#ffffff'; ctx.fillRect(0, 0, PAGE_W, height);
  ctx.strokeStyle = ctx.fillStyle = dark ? 'rgba(255,255,255,.16)' : 'rgba(40,60,90,.16)'; ctx.lineWidth = 1;
  if (bg?.p === 'lines') for (let y = 22 + 25.1; y < height; y += 25.6) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(PAGE_W, y); ctx.stroke(); }
  if (bg?.p === 'grid') { for (let y = 0.5; y < height; y += 20) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(PAGE_W, y); ctx.stroke(); } for (let x = 0.5; x < PAGE_W; x += 20) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); } }
  if (bg?.p === 'dots') { ctx.fillStyle = dark ? 'rgba(255,255,255,.4)' : 'rgba(40,60,90,.4)'; for (let y = 10; y < height; y += 20) for (let x = 10; x < PAGE_W; x += 20) { ctx.beginPath(); ctx.arc(x, y, 1.1, 0, 7); ctx.fill(); } }
  let y = 0;
  for (const p of pages || []) { const f = await getFile(p.f); if (f) ctx.drawImage(await loadImg(f.data), 0, y, PAGE_W, p.h); y += p.h + 8; }
  // 글자는 SVG 안에 HTML을 넣어 그린다.
  // 글자는 PDF 쪽 아래에서 시작한다.
  if (textEl.textContent.trim() || textEl.querySelector('img,hr,li')) {
    const body = new XMLSerializer().serializeToString(textEl.cloneNode(true)).replace(/ id="text"| contenteditable="[^"]*"| spellcheck="[^"]*"| style="margin-top:[^"]*"/, '').replace(/ contenteditable="[^"]*"| spellcheck="[^"]*"/g, '').replace(/^<div/, '<div class="t"');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_W}" height="${Math.ceil(height)}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>${TEXT_CSS.replace('INK', dark ? '#f3f1ea' : '#1d1c1a')}</style>${body}</div></foreignObject></svg>`;
    try { ctx.drawImage(await loadImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)), 0, y, PAGE_W, Math.ceil(height)); } catch { /* 글자를 그리지 못하면 손글씨만 내보낸다 */ }
  }
  if (!dark) ctx.globalCompositeOperation = 'multiply';
  for (const s of strokes) drawStroke(ctx, s);
  ctx.globalCompositeOperation = 'source-over';
  return c;
}
export async function exportImage(view, name) {
  const scale = Math.min(2, 16000 / view.height);
  const c = await renderNote(view, scale);
  let data;
  try { data = c.toDataURL('image/png'); } catch { throw new Error('그림으로 만들지 못했습니다.'); }
  return saveFile(name + '.png', data);
}
// 인쇄·PDF 저장: 손글씨를 그림 한 장으로 종이에 얹어 놓고 인쇄 창을 띄운다. (인쇄 창에서 "PDF로 저장"을 고르면 PDF가 된다.)
export async function printNote(view, paper, title) {
  const c = await renderNote({ ...view, textEl: document.createElement('div'), bg: { c: 'rgba(0,0,0,0)' }, pages: [], dark: true }, 2);
  const img = document.createElement('img'); img.id = 'print-ink'; img.src = c.toDataURL('image/png');
  await img.decode().catch(() => {});
  paper.append(img);
  const old = document.title; document.title = title || '클라우드 노트';
  const done = () => { img.remove(); document.title = old; document.body.classList.remove('printing'); };
  document.body.classList.add('printing');
  try {
    if (platform === 'mobile') { await nativePrint(document.title); setTimeout(done, 1500); }
    else { addEventListener('afterprint', done, { once: true }); window.print(); }
  } catch (e) { done(); throw e; }
}
