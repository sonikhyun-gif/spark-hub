// 손글씨를 글자로 읽는다. 인식은 기기 안에서 한다 (Android: ML Kit, Windows: Windows 필기 인식).
// 획을 줄 단위로 묶어 한 줄씩 넘기고, 줄마다 읽은 글자를 돌려받는다.
import { inkText } from './bridge.js';

export const handAvailable = () => !!inkText;

// 세로로 겹치는 획끼리 같은 줄로 본다. 줄 안에서는 쓴 순서를 그대로 둔다.
export function groupLines(strokes) {
  const items = [];
  strokes.forEach((s, i) => {
    if (s.t === 'hl' || s.t === 'tx' || s.p.length < 3) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < s.p.length; k += 3) { x0 = Math.min(x0, s.p[k]); x1 = Math.max(x1, s.p[k]); y0 = Math.min(y0, s.p[k + 1]); y1 = Math.max(y1, s.p[k + 1]); }
    items.push({ s, i, x0, y0, x1, y1, cy: (y0 + y1) / 2 });
  });
  // 큰 획(글자의 몸통)부터 줄을 잡고, 점이나 짧은 획은 가까운 줄에 붙인다.
  const lines = [];
  for (const it of [...items].sort((a, b) => (b.y1 - b.y0) - (a.y1 - a.y0))) {
    const L = lines.find(l => it.cy > l.y0 && it.cy < l.y1 && (it.y1 - it.y0) < (l.y1 - l.y0) * 1.8);
    if (L) { L.items.push(it); continue; }
    lines.push({ y0: it.y0, y1: it.y1, items: [it] });
  }
  // 줄에 못 든 아주 작은 줄(점 하나 등)은 가장 가까운 줄에 합친다.
  const big = lines.filter(l => l.y1 - l.y0 >= 8), small = lines.filter(l => l.y1 - l.y0 < 8);
  for (const s of small) {
    const near = big.slice().sort((a, b) => Math.abs((a.y0 + a.y1) / 2 - s.items[0].cy) - Math.abs((b.y0 + b.y1) / 2 - s.items[0].cy))[0];
    if (near) near.items.push(...s.items); else big.push(s);
  }
  return big.sort((a, b) => a.y0 - b.y0).map(l => l.items.sort((a, b) => a.i - b.i).map(it => it.s));
}

const flat = s => { const o = []; for (let k = 0; k < s.p.length; k += 3) o.push(Math.round(s.p[k] * 10) / 10, Math.round(s.p[k + 1] * 10) / 10); return o; };

// 인식 자료가 기기에 준비돼 있는지 (Android는 처음 한 번 내려받는다).
export const handReady = lang => inkText ? inkText.ready(lang).catch(() => false) : Promise.resolve(false);

export async function recognize(strokes, lang = 'ko') {
  if (!inkText) throw new Error('손글씨 인식은 설치한 앱(Android, Windows)에서만 쓸 수 있습니다.');
  const lines = groupLines(strokes).map(l => l.map(flat));
  if (!lines.length) return '';
  const texts = await inkText.recognize(lang, lines);
  return texts.map(t => (t || '').trim()).filter(Boolean).join('\n');
}

// 획이 바뀌었는지 싸게 알아보는 표식.
export const inkSig = strokes => strokes.length + ':' + strokes.reduce((n, s) => n + s.p.length, 0);
