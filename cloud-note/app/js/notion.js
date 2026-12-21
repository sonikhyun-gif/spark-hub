// Notion 연동: 노트를 상위 페이지 아래의 새 페이지로 보낸다. 글은 블록으로, 손글씨는 그림으로 올린다.
import { http, json } from './bridge.js';
import { getNote, saveLocal, loadSettings } from './store.js';
import { strokesToPng } from './ink.js';

const API = 'https://api.notion.com/v1';
const VERSION = '2022-06-28';

export function parsePageId(v) {
  const m = (v || '').replace(/-/g, '').match(/[0-9a-f]{32}(?=[^0-9a-f]*(\?|#|$))/i) || (v || '').replace(/-/g, '').match(/[0-9a-f]{32}/i);
  if (!m) throw new Error('Notion 페이지 주소에서 ID를 찾지 못했습니다.');
  return m[0].replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
}
function api(token, method, path, body) {
  return json({ method, url: API + path, headers: { Authorization: 'Bearer ' + token, 'Notion-Version': VERSION, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
}
export async function notionTest({ token, parent }) {
  const p = await api(token, 'GET', '/pages/' + parsePageId(parent));
  const t = Object.values(p.properties || {}).find(x => x.type === 'title');
  return t?.title?.map(x => x.plain_text).join('') || '(제목 없음)';
}

// 편집기 HTML -> Notion 블록
export function htmlToBlocks(html) {
  const root = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html').body.firstChild;
  const blocks = [];
  const BLOCK = { H1: 'heading_1', H2: 'heading_2', H3: 'heading_3' };
  function rich(node, ann = {}, out = []) {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) {
        for (let t = c.nodeValue; t; t = t.slice(2000)) out.push({ type: 'text', text: { content: t.slice(0, 2000) }, annotations: { ...ann } });
      } else if (c.nodeType === 1) {
        if (c.tagName === 'BR') { out.push({ type: 'text', text: { content: '\n' }, annotations: {} }); continue; }
        const a = { ...ann };
        if (/^(B|STRONG)$/.test(c.tagName)) a.bold = true;
        if (/^(I|EM)$/.test(c.tagName)) a.italic = true;
        if (c.tagName === 'U') a.underline = true;
        if (/^(S|STRIKE|DEL)$/.test(c.tagName)) a.strikethrough = true;
        rich(c, a, out);
      }
    }
    return out;
  }
  const push = (type, rt) => {
    while (rt.length && rt[rt.length - 1].text.content === '\n') rt.pop();
    if (rt.length || type === 'paragraph') blocks.push({ object: 'block', type, [type]: { rich_text: rt.slice(0, 100) } });
  };
  let inline = [];
  const flush = () => { if (inline.length) { const d = document.createElement('div'); d.append(...inline); push('paragraph', rich(d)); inline = []; } };
  function walk(node) {
    for (const c of [...node.childNodes]) {
      const tag = c.nodeType === 1 ? c.tagName : '';
      if (BLOCK[tag]) { flush(); push(BLOCK[tag], rich(c)); }
      else if (tag === 'UL' || tag === 'OL') { flush(); for (const li of c.children) push(tag === 'UL' ? 'bulleted_list_item' : 'numbered_list_item', rich(li)); }
      else if (tag === 'DIV' || tag === 'P') { flush(); if ([...c.children].some(x => /^(DIV|P|UL|OL|H[1-3])$/.test(x.tagName))) walk(c); else push('paragraph', rich(c)); }
      else inline.push(c.cloneNode(true));
    }
    flush();
  }
  walk(root);
  while (blocks.length && blocks[blocks.length - 1].type === 'paragraph' && !blocks[blocks.length - 1].paragraph.rich_text.length) blocks.pop();
  return blocks;
}

async function uploadPng(token, b64, filename) {
  const up = await api(token, 'POST', '/file_uploads', {});
  const b = 'cloudnote' + Math.random().toString(36).slice(2);
  const enc = new TextEncoder();
  const head = enc.encode(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`);
  const tail = enc.encode(`\r\n--${b}--\r\n`);
  const png = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const all = new Uint8Array(head.length + png.length + tail.length);
  all.set(head); all.set(png, head.length); all.set(tail, head.length + png.length);
  let bin = '';
  for (let i = 0; i < all.length; i += 0x8000) bin += String.fromCharCode.apply(null, all.subarray(i, i + 0x8000));
  const r = await http({ method: 'POST', url: `${API}/file_uploads/${up.id}/send`, headers: { Authorization: 'Bearer ' + token, 'Notion-Version': VERSION, 'Content-Type': 'multipart/form-data; boundary=' + b }, bodyB64: btoa(bin) });
  if (r.status >= 400) throw new Error('손글씨 그림 업로드 실패 (HTTP ' + r.status + ')');
  return up.id;
}

// 노트를 Notion에 보낸다. 이미 보낸 적이 있으면 예전 페이지는 휴지통으로 옮기고 새로 만든다.
export async function sendToNotion(id) {
  const { token, parent } = loadSettings().notion || {};
  if (!token || !parent) throw new Error('설정에서 Notion 토큰과 상위 페이지를 먼저 넣어 주세요.');
  const note = await getNote(id);
  const blocks = htmlToBlocks(note.html);
  const png = strokesToPng(note.strokes || []);
  if (png) {
    const fid = await uploadPng(token, png, 'handwriting.png');
    blocks.push({ object: 'block', type: 'image', image: { type: 'file_upload', file_upload: { id: fid } } });
  }
  const page = await api(token, 'POST', '/pages', {
    parent: { page_id: parsePageId(parent) },
    properties: { title: { title: [{ type: 'text', text: { content: (note.title || '제목 없음').slice(0, 200) } }] } },
    children: blocks.slice(0, 100),
  });
  for (let i = 100; i < blocks.length; i += 100) await api(token, 'PATCH', `/blocks/${page.id}/children`, { children: blocks.slice(i, i + 100) });
  const old = note.notion?.pageId;
  if (old) await api(token, 'PATCH', '/pages/' + old, { archived: true }).catch(() => {});
  const fresh = await getNote(id);
  fresh.notion = { pageId: page.id, at: note.updatedAt, url: page.url };
  await saveLocal(fresh, { touch: false });
  return page.url;
}
