// 손글씨 층. 획은 종이 기준 좌표(폭 520)로 저장하므로 화면 크기가 달라도 같은 자리에 그려진다.
export const PAGE_W = 520;
// 색상표: 10가지 색조(회색·빨강·주황·노랑·연두·초록·청록·파랑·보라·분홍)를 진한 색부터 아주 옅은 색까지 6단계로.
function hsl(h, sat, l) {
  const f = n => { const k = (n + h / 30) % 12; return Math.round(255 * (l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
  return '#' + f(0) + f(8) + f(4);
}
const HUES = [null, 4, 26, 46, 88, 140, 184, 214, 266, 326];
const TONES = [[0.75, 0.2, 0.11], [0.75, 0.33, 0.27], [0.8, 0.47, 0.43], [0.85, 0.62, 0.6], [0.85, 0.77, 0.78], [0.9, 0.9, 0.93]];
export const COLOR_ROWS = TONES.map(([sat, l, gray]) => HUES.map(h => h == null ? hsl(0, 0, gray) : hsl(h, sat, l)));
export const HL_COLORS = ['#ffe14d', '#a5f06a', '#7fdcff', '#ffa3d1', '#ffb870', '#c9a6ff', '#ff8a80', '#9ef0d0', '#fff3a0', '#b0b0b0'];
export const TOOLS = { pen: '펜', fp: '만년필', bp: '볼펜', pc: '연필', brush: '붓', wc: '수채', nib: '납작펜', mk: '마커', hl: '형광펜', cr: '크레용', eraser: '지우개', lasso: '선택', laser: '레이저' };
export const TOOL_ICONS = { pen: '🖊', fp: '✒', bp: '🖋', pc: '✏', brush: '🖌', wc: '💧', nib: '▰', mk: '🖍', hl: '▬', cr: '🖍', eraser: '⌫', lasso: '⬚', laser: '✦' };
const DEFAULTS = {
  pen: { c: '#1d1c1a', w: 2.5, a: 1 }, fp: { c: '#1d3f8f', w: 3, a: 1 }, bp: { c: '#1d1c1a', w: 1.8, a: 1 },
  pc: { c: '#6b6b6b', w: 2, a: 0.75 }, brush: { c: '#1d1c1a', w: 9, a: 1 }, wc: { c: '#2a78d6', w: 16, a: 0.35 },
  nib: { c: '#1d3f8f', w: 7, a: 1 }, mk: { c: '#d93a2b', w: 8, a: 0.9 }, hl: { c: HL_COLORS[0], w: 18, a: 0.45 },
  cr: { c: '#e8862a', w: 7, a: 0.95 }, eraser: { w: 14, mode: 'stroke' },
  recent: ['#1d1c1a', '#d93a2b', '#2a78d6', '#2f9e5b', '#e8862a', '#7a4cc2'],
  favs: [],   // 즐겨찾는 펜: { t, c, w, a }
};
const CFG_KEY = 'cloudnote-tools2';
const PALM_SIZE = 50;   // 이보다 넓게 닿은 터치는 손바닥으로 본다 (CSS px)
const PEN_GUARD = 700;  // 펜이 떨어진 뒤 이 시간(ms) 동안은 터치를 무시한다
const MAX_BASE_PX = 12e6;   // 확정 필기 캔버스의 최대 크기(픽셀 수). 이 안에서 스크롤 여유분을 잡는다.

// 획의 i번째 점에서의 굵기. 필압(0~1)과 도구에 따라 달라진다.
function widthAt(s, i) {
  const p = s.p, pr = p[i * 3 + 2];
  if (s.t === 'brush') return s.w * (0.2 + 1.3 * pr);
  if (s.t === 'pen') return s.w * (0.4 + 1.2 * pr);   // 필압 0.5일 때 설정한 굵기 그대로
  if (s.t === 'wc') return s.w * (0.6 + 0.8 * pr);
  if (s.t === 'fp') {
    // 만년필: 필압에 민감하고, 획의 처음과 끝이 가늘게 빠진다.
    const e = Math.min(i, p.length / 3 - 1 - i);
    return s.w * (0.3 + 1.4 * pr) * Math.min(1, 0.35 + e * 0.22);
  }
  if (s.t === 'nib') {
    // 납작펜: 45도로 기운 펜촉. 긋는 방향에 따라 굵기가 달라진다.
    const n = p.length / 3, a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const th = Math.atan2(p[b * 3 + 1] - p[a * 3 + 1], p[b * 3] - p[a * 3]);
    return s.w * (0.2 + 0.8 * Math.abs(Math.sin(th - Math.PI / 4))) * (0.7 + 0.6 * pr);
  }
  return s.w;
}
const variable = t => t === 'pen' || t === 'brush' || t === 'nib' || t === 'fp' || t === 'wc';
// 종이 결이 비치는 도구와 그 세기
const GRAIN = { pc: 0.35, cr: 0.6 };
let grainPat;
function grain(ctx) {
  if (!grainPat) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), im = g.createImageData(128, 128);
    let seed = 20261221;   // 볼 때마다 같은 결이 나오게 고정한 난수
    for (let i = 3; i < im.data.length; i += 4) { seed = (seed * 1664525 + 1013904223) >>> 0; const r = seed / 4294967296; im.data[i] = r * r * 255; }
    g.putImageData(im, 0, 0);
    grainPat = ctx.createPattern(c, 'repeat');
  }
  return grainPat;
}

function paint(ctx, s) {
  const p = s.p, n = p.length / 3;
  ctx.strokeStyle = ctx.fillStyle = s.c;
  ctx.lineJoin = 'round';
  ctx.lineCap = s.t === 'hl' ? 'butt' : 'round';
  if (n === 1) {
    ctx.beginPath(); ctx.arc(p[0], p[1], widthAt(s, 0) / 2, 0, 7); ctx.fill();
  } else if (variable(s.t)) {
    for (let i = 0; i < n; i++) {
      const x = p[i * 3], y = p[i * 3 + 1];
      const ax = i ? (p[i * 3 - 3] + x) / 2 : x, ay = i ? (p[i * 3 - 2] + y) / 2 : y;
      const bx = i < n - 1 ? (x + p[i * 3 + 3]) / 2 : x, by = i < n - 1 ? (y + p[i * 3 + 4]) / 2 : y;
      ctx.lineWidth = widthAt(s, i);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(x, y, bx, by); ctx.stroke();
    }
  } else {
    ctx.lineWidth = s.w;
    ctx.beginPath(); ctx.moveTo(p[0], p[1]);
    for (let i = 1; i < n - 1; i++) {
      const x = p[i * 3], y = p[i * 3 + 1];
      ctx.quadraticCurveTo(x, y, (x + p[i * 3 + 3]) / 2, (y + p[i * 3 + 4]) / 2);
    }
    ctx.lineTo(p[n * 3 - 3], p[n * 3 - 2]);
    ctx.stroke();
  }
}

let scratch;
// 글자 획(t: 'tx'): 손글씨를 글자로 바꾼 것. p 는 글자 상자의 왼쪽 위와 오른쪽 아래, w 는 글자 크기.
export const TEXT_FONT = 'system-ui,"Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",sans-serif';
export function drawStroke(ctx, s) {
  if (!s.p.length) return;
  if (s.t === 'tx') {
    ctx.globalAlpha = s.a ?? 1; ctx.fillStyle = s.c; ctx.font = `${s.w}px ${TEXT_FONT}`; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillText(s.text || '', s.p[0], s.p[1]); ctx.globalAlpha = 1;
    return;
  }
  const a = s.a ?? (s.t === 'hl' ? 0.45 : 1), g = GRAIN[s.t], soft = s.t === 'wc';
  if (!g && !soft && (a >= 1 || !variable(s.t) || s.p.length === 3)) { ctx.globalAlpha = a; paint(ctx, s); ctx.globalAlpha = 1; return; }
  // 굵기가 변하는 반투명 획은 구간이 겹쳐 얼룩지지 않게, 따로 진하게 그린 뒤 한 번에 투명도를 준다.
  // 결이 있는 도구(연필·크레용)와 번지는 도구(수채)도 여기서 따로 그려 효과를 입힌다.
  const m = ctx.getTransform(), b = bbox(s), c = ctx.canvas;
  const x0 = Math.max(0, Math.floor(b[0] * m.a + m.e) - 2), y0 = Math.max(0, Math.floor(b[1] * m.d + m.f) - 2);
  const x1 = Math.min(c.width, Math.ceil(b[2] * m.a + m.e) + 2), y1 = Math.min(c.height, Math.ceil(b[3] * m.d + m.f) + 2);
  if (x1 <= x0 || y1 <= y0) return;
  // 임시 캔버스는 화면 전체가 아니라 이 획이 차지하는 만큼만 쓴다 (모자라면 256px 단위로 키운다).
  const w = x1 - x0, h = y1 - y0;
  scratch ||= document.createElement('canvas');
  if (scratch.width < w || scratch.height < h) { scratch.width = Math.max(scratch.width, Math.ceil(w / 256) * 256); scratch.height = Math.max(scratch.height, Math.ceil(h / 256) * 256); }
  const sx = scratch.getContext('2d');
  sx.setTransform(1, 0, 0, 1, 0, 0); sx.clearRect(0, 0, w, h);
  sx.setTransform(m.a, 0, 0, m.d, m.e - x0, m.f - y0);
  if (soft) { sx.shadowColor = s.c; sx.shadowBlur = s.w * 0.45 * m.a; }
  paint(sx, s);
  sx.shadowBlur = 0; sx.shadowColor = 'transparent';
  if (g) {
    // 결 무늬는 종이에 붙어 있어야 하므로 종이 좌표에 맞춰 깎아 낸다.
    const pat = grain(sx);
    pat.setTransform(new DOMMatrix([m.a / 2, 0, 0, m.d / 2, m.e - x0, m.f - y0]));
    sx.setTransform(1, 0, 0, 1, 0, 0);
    sx.globalCompositeOperation = 'destination-out'; sx.globalAlpha = g; sx.fillStyle = pat;
    sx.fillRect(0, 0, w, h);
    sx.globalCompositeOperation = 'source-over'; sx.globalAlpha = 1;
  }
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = a;
  ctx.drawImage(scratch, 0, 0, w, h, x0, y0, w, h);
  ctx.restore();
}

const boxes = new WeakMap();
export function bbox(s) {
  let b = boxes.get(s);
  if (!b) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < s.p.length; i += 3) { x0 = Math.min(x0, s.p[i]); x1 = Math.max(x1, s.p[i]); y0 = Math.min(y0, s.p[i + 1]); y1 = Math.max(y1, s.p[i + 1]); }
    const m = s.t === 'tx' ? 2 : s.w * (s.t === 'hl' ? 0.5 : s.t === 'wc' ? 1.6 : s.t === 'fp' ? 1.0 : 0.8) + 1;
    boxes.set(s, b = [x0 - m, y0 - m, x1 + m, y1 + m]);
  }
  return b;
}
export function inkBottom(strokes) { let y = 0; for (const s of strokes) y = Math.max(y, bbox(s)[3]); return y; }

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function hit(s, x, y, r) {
  const b = bbox(s);
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  if (s.t === 'tx') return true;
  const p = s.p, lim = r + s.w / 2;
  if (p.length === 3) return Math.hypot(x - p[0], y - p[1]) <= lim;
  for (let i = 3; i < p.length; i += 3) if (segDist(x, y, p[i - 3], p[i - 2], p[i], p[i + 1]) <= lim) return true;
  return false;
}
const r1 = v => Math.round(v * 10) / 10;
function inPoly(x, y, q) {
  let inside = false;
  for (let i = 0, j = q.length - 2; i < q.length; j = i, i += 2) {
    if ((q[i + 1] > y) !== (q[j + 1] > y) && x < (q[j] - q[i]) * (y - q[i + 1]) / (q[j + 1] - q[i + 1]) + q[i]) inside = !inside;
  }
  return inside;
}
const clone = s => ({ ...s, p: s.p.slice() });

// 꺾이는 점만 남긴다 (Ramer–Douglas–Peucker).
function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  let m = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) { const d = segDist(pts[i][0], pts[i][1], a[0], a[1], b[0], b[1]); if (d > m) { m = d; idx = i; } }
  if (m <= eps) return [a, b];
  return [...rdp(pts.slice(0, idx + 1), eps).slice(0, -1), ...rdp(pts.slice(idx), eps)];
}
// 닫힌 획의 꼭짓점. 시작점이 변 한가운데였으면 꼭짓점에서 뺀다.
function corners(pts, eps) {
  let c = rdp([...pts, pts[0]], eps).slice(0, -1);
  for (let again = true; again && c.length > 3;) {
    again = false;
    for (let i = 0; i < c.length; i++) {
      const a = c[(i + c.length - 1) % c.length], b = c[(i + 1) % c.length];
      if (segDist(c[i][0], c[i][1], a[0], a[1], b[0], b[1]) < eps * 1.2 || Math.hypot(c[i][0] - a[0], c[i][1] - a[1]) < eps * 1.5) { c.splice(i, 1); again = true; break; }
    }
  }
  return c;
}
// 대충 그린 직선·원·타원·사각형·세모·마름모를 반듯한 도형으로 바꾼다. 도형으로 보기 어려우면 null.
export function snapShape(s) {
  const p = s.p, n = p.length / 3;
  if (n < 5) return null;
  const pts = [];
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, len = 0;
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1]; pts.push([x, y]);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    if (i) len += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]);
  }
  const w = x1 - x0, h = y1 - y0, diag = Math.hypot(w, h);
  if (diag < 20) return null;
  const mk = q => ({ ...s, p: q.flatMap(([x, y]) => [r1(x), r1(y), 0.5]) });
  // 꼭짓점을 두 번 넣어 모서리가 둥글려지지 않게 하고, 변 가운데에도 점을 둔다.
  const poly = c => { const q = []; for (let i = 0; i <= c.length; i++) { const a = c[i % c.length], b = c[(i + 1) % c.length]; q.push(a, a); if (i < c.length) q.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); } return mk(q); };
  let [ax, ay] = pts[0], [bx, by] = pts[n - 1];
  const gap = Math.hypot(bx - ax, by - ay);
  // 직선: 거의 곧게 한 방향으로 간 획. 손떨림만큼은 봐준다.
  if (gap > len * 0.85) {
    let dev = 0;
    for (const [x, y] of pts) dev = Math.max(dev, segDist(x, y, ax, ay, bx, by));
    if (dev > gap * 0.11 + 3) return null;
    // 거의 수평·수직이면 딱 맞춘다.
    if (Math.abs(by - ay) < gap * 0.12) ay = by = (ay + by) / 2; else if (Math.abs(bx - ax) < gap * 0.12) ax = bx = (ax + bx) / 2;
    return mk([[ax, ay], [(ax + bx) / 2, (ay + by) / 2], [bx, by]]);
  }
  // 닫힌 도형: 끝이 시작 근처로 돌아왔거나(조금 덜 닫았거나 지나쳐도 된다) 끝이 획의 앞부분에 닿았을 때.
  let near = gap;
  for (let i = 0; i < n * 0.3; i++) near = Math.min(near, Math.hypot(bx - pts[i][0], by - pts[i][1]));
  if (near > diag * 0.38 || w < 10 || h < 10 || len < diag * 1.8) return null;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let eE = 0, eR = 0;
  for (const [x, y] of pts) {
    eE += Math.abs(Math.hypot((x - cx) / (w / 2), (y - cy) / (h / 2)) - 1);
    eR += Math.min(Math.abs(x - x0), Math.abs(x - x1), Math.abs(y - y0), Math.abs(y - y1)) / Math.min(w, h);
  }
  eE /= n; eR /= n;
  const c = corners(pts, diag * 0.08);
  // 꼭짓점을 이은 도형과 실제 획이 얼마나 떨어졌는지 (평균, 크기에 대한 비율)
  const fit = () => { let e = 0; for (const [x, y] of pts) { let d = 1e9; for (let i = 0; i < c.length; i++) { const a = c[i], b = c[(i + 1) % c.length]; d = Math.min(d, segDist(x, y, a[0], a[1], b[0], b[1])); } e += d; } return e / n / diag; };
  if (eR < 0.05 || (c.length === 4 && eR < 0.1)) return poly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  if (c.length === 3 && fit() < 0.045) return poly(c);
  if (eE < (c.length === 4 ? 0.1 : 0.2)) {
    let rx = w / 2, ry = h / 2;
    if (Math.abs(rx - ry) < Math.max(rx, ry) * 0.2) rx = ry = (rx + ry) / 2;   // 거의 둥글면 정원으로
    const q = [];
    for (let i = 0; i <= 48; i++) q.push([cx + rx * Math.cos(i / 48 * Math.PI * 2), cy + ry * Math.sin(i / 48 * Math.PI * 2)]);
    return mk(q);
  }
  if (c.length === 4 && fit() < 0.045) return poly(c);   // 마름모·기울어진 사각형은 그린 모양대로 곧게
  return null;
}
// 점 사이가 먼 획(도형 등)에 점을 채워 넣어, 부분 지우개가 고르게 지울 수 있게 한다.
function dense(p) {
  const o = [p[0], p[1], p[2]];
  for (let i = 3; i < p.length; i += 3) {
    const k = Math.ceil(Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2]) / 3);
    for (let j = 1; j <= k; j++) o.push(r1(p[i - 3] + (p[i] - p[i - 3]) * j / k), r1(p[i - 2] + (p[i + 1] - p[i - 2]) * j / k), p[i + 2]);
  }
  return o;
}

export class Ink {
  constructor({ scroll, wrap, host, onChange, onPen, onSelect }) {
    Object.assign(this, { scroll, wrap, host, onChange, onPen, onSelect });
    this.sel = []; this.drag = null; this.picking = null;
    this.layer = 0; this.hiddenLayers = new Set(); this.snap = false; this.laser = null; this.zoomRect = null;
    // base 는 화면보다 크게 그려 두므로, 화면 크기 상자 안에 넣어 넘치는 부분이 스크롤 범위를 늘리지 않게 한다.
    this.clip = host.appendChild(document.createElement('div'));
    this.clip.style.cssText = 'position:absolute;top:0;left:0;overflow:hidden;pointer-events:none';
    this.base = this.clip.appendChild(document.createElement('canvas'));
    this.live = host.appendChild(document.createElement('canvas'));
    this.strokes = []; this.undoStack = []; this.redoStack = [];
    this.scale = 1; this.tool = 'pen'; this.fingerDraw = true; this.penSeen = false;
    this.cfg = structuredClone(DEFAULTS);
    try { Object.assign(this.cfg, JSON.parse(localStorage.getItem(CFG_KEY))); } catch { /* 기본값 사용 */ }
    this.palms = new Set(); this.penAt = -1e9; this.penDown = false;
    this.cur = null; this.touches = new Map(); this.raf = 0;
    const c = this.live;
    c.addEventListener('pointerdown', e => this.down(e));
    c.addEventListener('pointermove', e => this.move(e));
    c.addEventListener('pointerup', e => this.up(e));
    c.addEventListener('pointercancel', e => this.up(e, true));
    c.addEventListener('wheel', e => { scroll.scrollTop += e.deltaY; scroll.scrollLeft += e.deltaX; }, { passive: true });
    c.addEventListener('contextmenu', e => e.preventDefault());
    scroll.addEventListener('scroll', () => this.scrolled(), { passive: true });
    this.pad = 0; this.at = null;
  }
  saveCfg() { localStorage.setItem(CFG_KEY, JSON.stringify(this.cfg)); }
  load(strokes) { this.strokes = strokes; this.undoStack = []; this.redoStack = []; this.cur = null; this.drag = null; this.setSel([]); this.redraw(); }
  setTool(t) { this.tool = t; if (t !== 'lasso') this.setSel([]); }
  setSel(list) { this.sel = list; this.onSelect?.(list.length); this.drawLive(); }
  // 그리던 획·지우기·선택 끌기를 모두 없던 일로 한다 (손바닥이 닿았을 때 등).
  abort() {
    if (this.drag?.orig) for (const [s, o] of this.drag.orig) { s.p = o.p; s.w = o.w; boxes.delete(s); }
    if (this.eraseBefore) { this.strokes.splice(0, this.strokes.length, ...this.eraseBefore); this.eraseBefore = null; }
    this.cur = null; this.erasing = null; this.eraseAt = null; this.drag = null; this.pid = null;
    this.draw();
  }
  setEnabled(on) { this.host.classList.toggle('draw', on); }

  resize(scale) {
    this.scale = scale;
    const dpr = window.devicePixelRatio || 1, w = this.scroll.clientWidth, h = this.scroll.clientHeight;
    // 확정된 필기(base)는 화면 위아래로 여유분(pad)을 두고 그려 둔다. 조금 스크롤할 때는 다시 그리지 않고 옮기기만 한다.
    // 여유분은 화면 높이의 절반까지, 캔버스가 너무 커지지 않는 만큼만 둔다.
    this.pad = Math.max(0, Math.min(Math.round(h / 2), Math.floor((MAX_BASE_PX / Math.max(1, w * dpr * dpr) - h) / 2)));
    for (const c of [this.base, this.live]) {
      const ch = c === this.base ? h + this.pad * 2 : h;
      c.width = Math.round(w * dpr); c.height = Math.round(ch * dpr);
      c.style.width = w + 'px'; c.style.height = ch + 'px';
    }
    this.base.style.top = -this.pad + 'px';
    this.clip.style.width = w + 'px'; this.clip.style.height = h + 'px';
    this.draw();
  }
  // 종이 좌표 -> 캔버스 픽셀 변환을 건다.
  prep(ctx, pad = 0) {
    const dpr = window.devicePixelRatio || 1, k = dpr * this.scale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(k, 0, 0, k, dpr * (this.wrap.offsetLeft - this.scroll.scrollLeft), dpr * (this.wrap.offsetTop - this.scroll.scrollTop + pad));
  }
  // base 를 그릴 때의 자리. 이것이 그대로면 다시 그릴 필요가 없다.
  place() { return { x: this.wrap.offsetLeft - this.scroll.scrollLeft, y: this.wrap.offsetTop, top: this.scroll.scrollTop, k: this.scale }; }
  // 스크롤: 여유분 안에서는 그려 둔 그림을 옮기기만 하고, 벗어나면 다시 그린다.
  scrolled() {
    const a = this.at, p = this.place();
    if (a && p.x === a.x && p.y === a.y && p.k === a.k && Math.abs(p.top - a.top) <= this.pad) {
      const dpr = window.devicePixelRatio || 1;
      this.base.style.transform = p.top === a.top ? '' : `translateY(${Math.round((a.top - p.top) * dpr) / dpr}px)`;
      if (!this.liveRaf) this.liveRaf = requestAnimationFrame(() => { this.liveRaf = 0; this.drawLive(); this.onDraw?.(); });
    } else this.redraw();
  }
  // 종이 크기 등이 바뀐 뒤: 필기 자리가 실제로 달라졌을 때만 다시 그린다.
  redrawIfMoved() {
    const a = this.at, p = this.place();
    if (!a || p.x !== a.x || p.y !== a.y || p.k !== a.k || Math.abs(p.top - a.top) > this.pad) this.redraw();
    else if (p.top !== a.top) this.scrolled();
  }
  // 레이어 순서대로, 숨긴 레이어는 빼고.
  ordered() {
    if (!this.strokes.some(s => s.l)) return this.strokes;
    return this.strokes.filter(s => !this.hiddenLayers.has(s.l || 0)).sort((a, b) => (a.l || 0) - (b.l || 0));
  }
  // 지금 레이어의 획만 지우거나 고를 수 있다.
  mine(s) { return (s.l || 0) === this.layer; }
  // 획 하나를 확정해 넣는다 (확대 필기창 등 바깥에서도 쓴다).
  commit(s, shape) {
    if (this.layer) s.l = this.layer;
    this.strokes.push(s); this.pushOp({ add: s });
    // 더 위 레이어가 없으면 새 획만 덧그린다 (base 에는 마지막으로 그릴 때의 좌표 변환이 걸려 있다).
    if (!this.at || this.strokes.some(x => (x.l || 0) > this.layer)) this.draw(); else { drawStroke(this.base.getContext('2d'), s); this.onDraw?.(); }
    this.onChange();
    this.onStroke?.(s, !!shape);
  }
  // 획 여러 개를 다른 획으로 바꾼다 (손글씨 → 글자). 되돌리기 한 번으로 돌아간다.
  replace(old, add) {
    const before = this.strokes.slice(), gone = new Set(old);
    if (!before.some(x => gone.has(x))) return false;
    const at = before.findIndex(x => gone.has(x)), after = before.filter(x => !gone.has(x));
    after.splice(Math.min(at, after.length), 0, ...add);
    this.strokes.splice(0, this.strokes.length, ...after);
    this.pushOp({ swap: { b: before, a: after } });
    this.setSel(this.sel.filter(x => !gone.has(x))); this.draw(); this.onChange();
    return true;
  }
  redraw() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  draw() {
    const ctx = this.base.getContext('2d'), pad = this.pad;
    this.prep(ctx, pad);
    this.at = this.place(); this.base.style.transform = '';
    const top = (this.at.top - pad - this.at.y) / this.scale, bot = top + (this.scroll.clientHeight + pad * 2) / this.scale;
    // 끌고 있는 선택 필기는 live 에 따로 그리므로 여기서는 뺀다.
    const lifted = this.drag?.lifted;
    for (const s of this.ordered()) { if (lifted?.has(s)) continue; const b = bbox(s); if (b[3] >= top && b[1] <= bot) drawStroke(ctx, s); }
    this.drawLive();
    this.onDraw?.();
  }
  drawLive() {
    const ctx = this.live.getContext('2d');
    this.prep(ctx);
    if (this.drag?.lifted) for (const s of this.ordered()) if (this.drag.lifted.has(s)) drawStroke(ctx, s);
    if (this.cur) drawStroke(ctx, this.cur);
    ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';   // 안내선(지우개 원, 선택 테두리 등)은 방금 그린 획의 선 모양을 물려받지 않게 한다
    if (this.eraseAt) {
      ctx.strokeStyle = '#888'; ctx.lineWidth = 1 / this.scale;
      ctx.beginPath(); ctx.arc(this.eraseAt[0], this.eraseAt[1], this.cfg.eraser.w, 0, 7); ctx.stroke();
    }
    const u = 1 / this.scale;
    if (this.laser) {
      const q = this.laser.p;
      ctx.globalAlpha = this.laser.a; ctx.strokeStyle = '#ff2a2a'; ctx.shadowColor = '#ff2a2a'; ctx.shadowBlur = 10; ctx.lineWidth = 3.5 * u; ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(q[0], q[1]);
      for (let i = 2; i < q.length; i += 2) ctx.lineTo(q[i], q[i + 1]);
      if (q.length === 2) ctx.lineTo(q[0] + 0.1, q[1]);
      ctx.stroke(); ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    }
    if (this.zoomRect) {
      const z = this.zoomRect;
      ctx.strokeStyle = '#2a78d6'; ctx.lineWidth = 1.5 * u; ctx.strokeRect(z.x, z.y, z.w, z.h);
    }
    if (this.drag?.kind === 'lasso') {
      const q = this.drag.path;
      ctx.strokeStyle = '#2f6f5e'; ctx.lineWidth = 1.5 * u; ctx.setLineDash([5 * u, 4 * u]);
      ctx.beginPath(); ctx.moveTo(q[0], q[1]);
      for (let i = 2; i < q.length; i += 2) ctx.lineTo(q[i], q[i + 1]);
      ctx.stroke(); ctx.setLineDash([]);
    }
    const b = this.selBox();
    if (b) {
      // 선택 테두리와 손잡이: 네 모서리는 크기, 위쪽 동그라미는 회전.
      ctx.strokeStyle = '#2f6f5e'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5 * u;
      ctx.setLineDash([5 * u, 4 * u]); ctx.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]); ctx.setLineDash([]);
      const cx = (b[0] + b[2]) / 2;
      ctx.beginPath(); ctx.moveTo(cx, b[1]); ctx.lineTo(cx, b[1] - 26 * u); ctx.stroke();
      for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]], [cx, b[1] - 26 * u]]) {
        ctx.beginPath(); ctx.arc(x, y, 6 * u, 0, 7); ctx.fill(); ctx.stroke();
      }
    }
  }
  selBox() {
    if (!this.sel.length) return null;
    const r = [1e9, 1e9, -1e9, -1e9];
    for (const s of this.sel) { const b = bbox(s); r[0] = Math.min(r[0], b[0]); r[1] = Math.min(r[1], b[1]); r[2] = Math.max(r[2], b[2]); r[3] = Math.max(r[3], b[3]); }
    return r;
  }
  // 화면의 한 점에 있는 필기 색을 읽는다 (스포이트). 필기가 없으면 null.
  pickAt(e) {
    const dpr = window.devicePixelRatio || 1, r = this.base.getBoundingClientRect();
    const d = this.base.getContext('2d').getImageData(Math.round((e.clientX - r.left) * dpr), Math.round((e.clientY - r.top) * dpr), 1, 1).data;
    if (d[3] < 8) return null;
    const a = d[3] / 255;
    return '#' + [0, 1, 2].map(i => Math.round(d[i] * a + 255 * (1 - a)).toString(16).padStart(2, '0')).join('');
  }

  // ---------- 선택(올가미) ----------
  lassoDown(x, y) {
    const b = this.selBox(), u = 1 / this.scale;
    if (b) {
      const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, near = (hx, hy) => Math.hypot(x - hx, y - hy) <= 16 * u;
      let kind = null, ax = 0, ay = 0;
      if (near(cx, b[1] - 26 * u)) kind = 'rotate';
      else for (const [hx, hy, ox, oy] of [[b[0], b[1], b[2], b[3]], [b[2], b[1], b[0], b[3]], [b[0], b[3], b[2], b[1]], [b[2], b[3], b[0], b[1]]]) {
        if (near(hx, hy)) { kind = 'scale'; ax = ox; ay = oy; break; }
      }
      if (!kind && x >= b[0] - 6 * u && x <= b[2] + 6 * u && y >= b[1] - 6 * u && y <= b[3] + 6 * u) kind = 'move';
      if (kind) {
        this.drag = { kind, x0: x, y0: y, ax, ay, cx, cy, moved: false, orig: new Map(this.sel.map(s => [s, { p: s.p, w: s.w }])) };
        return;
      }
    }
    this.setSel([]);
    this.drag = { kind: 'lasso', path: [x, y] };
    this.drawLive();
  }
  lassoMove(x, y) {
    const d = this.drag;
    if (d.kind === 'lasso') { d.path.push(x, y); this.drawLive(); return; }
    // 처음 움직일 때 선택한 필기를 뺀 나머지를 한 번만 그려 둔다. 끄는 동안에는 선택한 필기만 다시 그린다.
    const first = !d.lifted;
    if (first) d.lifted = new Set(d.orig.keys());
    d.moved = true;
    let f;
    if (d.kind === 'move') { const dx = x - d.x0, dy = y - d.y0; f = (px, py) => [px + dx, py + dy]; d.k = 1; }
    else if (d.kind === 'scale') {
      const k = Math.max(0.1, Math.min(10, Math.hypot(x - d.ax, y - d.ay) / Math.max(1, Math.hypot(d.x0 - d.ax, d.y0 - d.ay))));
      f = (px, py) => [d.ax + (px - d.ax) * k, d.ay + (py - d.ay) * k]; d.k = k;
    } else {
      const th = Math.atan2(y - d.cy, x - d.cx) - Math.atan2(d.y0 - d.cy, d.x0 - d.cx), co = Math.cos(th), si = Math.sin(th);
      f = (px, py) => [d.cx + (px - d.cx) * co - (py - d.cy) * si, d.cy + (px - d.cx) * si + (py - d.cy) * co]; d.k = 1;
    }
    for (const [s, o] of d.orig) {
      const p = new Array(o.p.length);
      for (let i = 0; i < p.length; i += 3) { const q = f(o.p[i], o.p[i + 1]); p[i] = r1(q[0]); p[i + 1] = r1(q[1]); p[i + 2] = o.p[i + 2]; }
      s.p = p; s.w = Math.max(0.5, r1(o.w * d.k)); boxes.delete(s);
    }
    if (first) this.draw(); else { this.drawLive(); this.onDraw?.(); }
  }
  lassoUp() {
    const d = this.drag; this.drag = null;
    if (d.kind !== 'lasso') {
      if (d.moved) { this.pushOp({ mod: [...d.orig].map(([s, o]) => ({ s, b: o, a: { p: s.p, w: s.w } })) }); this.draw(); this.onChange(); }
      else this.drawLive();
      return;
    }
    const q = d.path;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < q.length; i += 2) { x0 = Math.min(x0, q[i]); x1 = Math.max(x1, q[i]); y0 = Math.min(y0, q[i + 1]); y1 = Math.max(y1, q[i + 1]); }
    let picked = [];
    if (x1 - x0 < 6 / this.scale && y1 - y0 < 6 / this.scale) {
      // 그냥 톡 누르면 그 자리의 획 하나를 고른다.
      for (let i = this.strokes.length - 1; i >= 0; i--) if (this.mine(this.strokes[i]) && hit(this.strokes[i], q[0], q[1], 6 / this.scale)) { picked = [this.strokes[i]]; break; }
    } else {
      // 점의 절반 넘게 올가미 안에 들어온 획을 고른다.
      picked = this.strokes.filter(s => {
        if (!this.mine(s)) return false;
        const b = bbox(s);
        if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) return false;
        let n = 0;
        for (let i = 0; i < s.p.length; i += 3) if (inPoly(s.p[i], s.p[i + 1], q)) n++;
        return n * 2 > s.p.length / 3;
      });
    }
    this.setSel(picked);
  }
  pushOp(op) { this.undoStack.push(op); this.redoStack = []; }
  deleteSel() {
    if (!this.sel.length) return;
    const gone = [], set = new Set(this.sel);
    for (let i = this.strokes.length - 1; i >= 0; i--) if (set.has(this.strokes[i])) gone.push({ i, s: this.strokes.splice(i, 1)[0] });
    this.pushOp({ erase: gone }); this.setSel([]); this.draw(); this.onChange();
  }
  // 획 묶음을 dx, dy만큼 옮겨 새로 넣고 그것을 선택한다 (복제·붙여넣기).
  insert(list, dx, dy) {
    if (!list.length) return;
    const add = list.map(s => { const c = clone(s); if (this.layer) c.l = this.layer; else delete c.l; for (let i = 0; i < c.p.length; i += 3) { c.p[i] = r1(c.p[i] + dx); c.p[i + 1] = r1(c.p[i + 1] + dy); } return c; });
    this.strokes.push(...add); this.pushOp({ adds: add }); this.setSel(add); this.draw(); this.onChange();
  }
  duplicateSel() { this.insert(this.sel, 14, 14); }
  copySel() { return this.sel.map(clone); }
  // 복사해 둔 획을 지금 보이는 화면 가운데에 붙인다.
  paste(list) {
    if (!list?.length) return;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const s of list) { const b = bbox(s); x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
    const cy = (this.scroll.scrollTop - this.wrap.offsetTop + this.scroll.clientHeight / 2) / this.scale;
    this.insert(list, PAGE_W / 2 - (x0 + x1) / 2, Math.max(-y0 + 4, cy - (y0 + y1) / 2));
  }
  // 선택한 획의 색·굵기 등을 바꾼다.
  restyleSel(props) {
    if (!this.sel.length) return;
    const keys = Object.keys(props);
    this.pushOp({ mod: this.sel.map(s => ({ s, b: Object.fromEntries(keys.map(k => [k, s[k]])), a: { ...props } })) });
    for (const s of this.sel) { Object.assign(s, props); boxes.delete(s); }
    this.draw(); this.onChange();
  }
  pos(e) {
    const r = this.wrap.getBoundingClientRect();
    return [(e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale];
  }

  down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (this.picking) { const cb = this.picking; this.picking = null; cb(this.pickAt(e)); return; }
    this.live.setPointerCapture(e.pointerId);
    if (e.pointerType === 'pen') {
      if (!this.penSeen) { this.penSeen = true; this.fingerDraw = false; this.onPen?.(); }
      this.penAt = e.timeStamp; this.penDown = true;
      // 손바닥이 펜보다 먼저 닿아 획이나 밀기가 시작됐다면 취소하고, 닿아 있는 터치는 모두 손바닥으로 돌린다.
      if (this.pid != null && this.pidType === 'touch') this.abort();
      for (const id of this.touches.keys()) this.palms.add(id);
      this.touches.clear();
    }
    if (e.pointerType === 'touch') {
      // 팜 리젝션: 펜이 닿아 있거나 방금까지 화면 가까이 있었거나, 닿은 면이 넓으면 손바닥이다.
      if (this.penDown || e.timeStamp - this.penAt < PEN_GUARD || Math.max(e.width, e.height) > PALM_SIZE) { this.palms.add(e.pointerId); return; }
      this.touches.set(e.pointerId, [e.clientX, e.clientY]);
      // 펜을 쓰는 사람이거나 두 손가락이면 그리지 않고 화면을 민다.
      if (!this.fingerDraw || this.touches.size > 1) { this.abort(); return; }
    }
    if (this.pid != null) return;
    this.pid = e.pointerId; this.pidType = e.pointerType;
    const [x, y] = this.pos(e);
    if (this.tool === 'lasso') { this.lassoDown(x, y); return; }
    if (this.tool === 'laser') { clearInterval(this.laserFade); this.laser = { p: [x, y], a: 1 }; this.drawLive(); return; }
    if (this.tool === 'eraser') { this.erasing = []; this.eraseBefore = this.cfg.eraser.mode === 'part' ? this.strokes.slice() : null; this.erase(x, y); return; }
    const c = this.cfg[this.tool];
    this.simP = 0.35; this.penP = null; this.lastT = e.timeStamp;
    this.cur = { t: this.tool, c: c.c, w: c.w, a: c.a, p: [r1(x), r1(y), this.pressure(e, 0)] };
    this.drawLive();
  }
  pressure(e, dist) {
    // 펜 입력은 실제 필압을 쓴다. 값이 튀지 않게 조금 부드럽게 따라간다.
    if (e.pointerType === 'pen' && e.pressure > 0) {
      this.penP = this.penP == null ? e.pressure : this.penP + (e.pressure - this.penP) * 0.6;
      return Math.round(this.penP * 100) / 100;
    }
    // 필압이 없는 입력(마우스·손가락): 펜 도구는 일정한 굵기, 붓은 속도로 흉내 낸다. 빠를수록 가늘게.
    if (this.tool !== 'brush' && this.tool !== 'fp' && this.tool !== 'wc') return 0.5;
    const dt = Math.max(1, e.timeStamp - this.lastT);
    const target = Math.max(0.15, Math.min(1, 1 - dist / dt / 1.6));
    this.simP += (target - this.simP) * 0.3;
    this.lastT = e.timeStamp;
    return Math.round(this.simP * 100) / 100;
  }
  move(e) {
    if (e.pointerType === 'pen') this.penAt = e.timeStamp;   // 펜이 화면 위에 떠 있기만 해도 터치를 막는다
    if (this.palms.has(e.pointerId)) return;
    if (e.pointerType === 'touch' && Math.max(e.width, e.height) > PALM_SIZE) {
      // 쓰다가 손바닥이 눌린 경우: 그리던 것을 버린다.
      this.palms.add(e.pointerId); this.touches.delete(e.pointerId);
      if (this.pid === e.pointerId) this.abort();
      return;
    }
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId) && this.pid !== e.pointerId) {
      const t = this.touches.get(e.pointerId);
      const k = this.touches.size || 1;
      this.scroll.scrollTop -= (e.clientY - t[1]) / k; this.scroll.scrollLeft -= (e.clientX - t[0]) / k;
      t[0] = e.clientX; t[1] = e.clientY;
      return;
    }
    if (this.pid !== e.pointerId) return;
    if (this.touches.has(e.pointerId)) { const t = this.touches.get(e.pointerId); t[0] = e.clientX; t[1] = e.clientY; }
    if (this.drag) { const [x, y] = this.pos(e); this.lassoMove(x, y); return; }
    if (this.laser && this.tool === 'laser') { this.laser.p.push(...this.pos(e)); this.drawLive(); return; }
    if (this.erasing) { const [x, y] = this.pos(e); this.erase(x, y); return; }
    if (!this.cur) return;
    const p = this.cur.p;
    for (const ev of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) {
      const [x, y] = this.pos(ev), n = p.length;
      const d = Math.hypot(x - p[n - 3], y - p[n - 2]);
      if (d < 0.6) continue;
      p.push(r1(x), r1(y), this.pressure(ev, d));
      // 펜 끝이 조금 떨려도 멈춘 것으로 본다. 꽤 움직였을 때만 멈춤 시간을 새로 잰다.
      if (!this.holdAt || Math.hypot(x - this.holdAt[0], y - this.holdAt[1]) > 5) { this.holdAt = [x, y]; this.movedAt = e.timeStamp; }
    }
    boxes.delete(this.cur);   // 획이 자랐으니 범위를 다시 계산하게 한다
    this.drawLive();
  }
  up(e, cancelled) {
    if (e.pointerType === 'pen') { this.penDown = false; this.penAt = e.timeStamp; }
    this.palms.delete(e.pointerId);
    this.touches.delete(e.pointerId);
    if (this.pid !== e.pointerId) return;
    if (this.drag) { if (cancelled) this.abort(); else { this.pid = null; this.lassoUp(); } return; }
    this.pid = null;
    if (this.laser) {
      // 레이저 포인터: 떼면 잠깐 뒤 사라진다. 노트에는 남지 않는다.
      const l = this.laser;
      this.laserFade = setInterval(() => { l.a -= 0.08; if (l.a <= 0) { clearInterval(this.laserFade); if (this.laser === l) this.laser = null; } this.drawLive(); }, 60);
      return;
    }
    if (this.erasing) {
      if (this.eraseBefore) {
        if (this.erasing.length) { this.pushOp({ swap: { b: this.eraseBefore, a: this.strokes.slice() } }); this.onChange(); }
        this.eraseBefore = null;
      } else if (this.erasing.length) { this.undoStack.push({ erase: this.erasing }); this.redoStack = []; this.onChange(); }
      this.erasing = null; this.eraseAt = null; this.drawLive();
      return;
    }
    let s = this.cur, shape = false; this.cur = null;
    if (s && !cancelled) {
      // 도형 보정: 켜 두었거나, 다 그리고 잠깐 멈췄다 떼면 반듯한 도형으로 바꾼다.
      if (s.t !== 'hl' && (this.snap || e.timeStamp - (this.movedAt ?? e.timeStamp) > 350)) { const sh = snapShape(s); if (sh) { s = sh; shape = true; } }
      this.holdAt = null;
      this.commit(s, shape);
    }
    this.drawLive();
  }
  erase(x, y) {
    this.eraseAt = [x, y];
    const r = this.cfg.eraser.w;
    let changed = false;
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      const s = this.strokes[i];
      if (!this.mine(s) || this.hiddenLayers.has(s.l || 0) || !hit(s, x, y, r)) continue;
      if (!this.eraseBefore) { this.erasing.push({ i, s: this.strokes.splice(i, 1)[0] }); changed = true; continue; }
      // 부분 지우개: 지우개에 닿은 점만 빼고 남은 조각들로 나눈다.
      const p = dense(s.p), lim = r + s.w / 2, parts = [];
      let run = [];
      for (let k = 0; k < p.length; k += 3) {
        if (Math.hypot(p[k] - x, p[k + 1] - y) > lim) run.push(p[k], p[k + 1], p[k + 2]);
        else if (run.length) { parts.push(run); run = []; }
      }
      if (run.length) parts.push(run);
      if (parts.length === 1 && parts[0].length === p.length) continue;
      this.strokes.splice(i, 1, ...parts.filter(q => q.length > 3).map(q => ({ ...s, p: q })));
      this.erasing.push(1); changed = true;
    }
    if (changed) this.draw(); else this.drawLive();
  }
  // 되돌리기 기록: add(획 하나), adds(여러 획), erase(지운 획과 자리), mod(획 속성의 앞뒤 값)
  undo() {
    const op = this.undoStack.pop(); if (!op) return;
    if (op.add) this.strokes.splice(this.strokes.indexOf(op.add), 1);
    else if (op.adds) for (const x of op.adds) { const k = this.strokes.indexOf(x); if (k >= 0) this.strokes.splice(k, 1); }
    else if (op.mod) for (const m of op.mod) { Object.assign(m.s, m.b); boxes.delete(m.s); }
    else if (op.swap) this.strokes.splice(0, this.strokes.length, ...op.swap.b);
    else for (const { i, s } of [...op.erase].reverse()) this.strokes.splice(Math.min(i, this.strokes.length), 0, s);
    this.redoStack.push(op); this.afterHistory();
  }
  redo() {
    const op = this.redoStack.pop(); if (!op) return;
    if (op.add) this.strokes.push(op.add);
    else if (op.adds) this.strokes.push(...op.adds);
    else if (op.mod) for (const m of op.mod) { Object.assign(m.s, m.a); boxes.delete(m.s); }
    else if (op.swap) this.strokes.splice(0, this.strokes.length, ...op.swap.a);
    else for (const { s } of op.erase) { const k = this.strokes.indexOf(s); if (k >= 0) this.strokes.splice(k, 1); }
    this.undoStack.push(op); this.afterHistory();
  }
  afterHistory() {
    this.setSel(this.sel.filter(s => this.strokes.includes(s)));
    this.draw(); this.onChange();
  }
}

// Notion 등으로 내보낼 때 쓰는 PNG. 손글씨가 있는 영역만 잘라 그린다.
export function strokesToPng(strokes) {
  if (!strokes.length) return null;
  let y0 = 1e9, y1 = 0;
  for (const s of strokes) { const b = bbox(s); y0 = Math.min(y0, b[1]); y1 = Math.max(y1, b[3]); }
  y0 = Math.max(0, y0 - 12); y1 += 12;
  const k = Math.min(2, 8000 / (y1 - y0));
  const c = document.createElement('canvas');
  c.width = Math.round(PAGE_W * k); c.height = Math.round((y1 - y0) * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(k, 0, 0, k, 0, -y0 * k);
  // 형광펜을 먼저 깔고 그 위에 펜·붓을 그린다.
  for (const s of strokes) if (s.t === 'hl') drawStroke(ctx, s);
  for (const s of strokes) if (s.t !== 'hl') drawStroke(ctx, s);
  return c.toDataURL('image/png').split(',')[1];
}

// 도구 미리보기용 견본 획 (가운데로 갈수록 세게 누른 물결선)
export function sampleStroke(cfg, tool, w, h) {
  const p = [];
  for (let i = 0; i <= 24; i++) { const t = i / 24; p.push(6 + t * (w - 12), h / 2 + Math.sin(t * Math.PI * 2) * h * 0.22, !variable(tool) ? 0.5 : 0.15 + 0.85 * Math.sin(t * Math.PI)); }
  return { t: tool, c: cfg.c, w: Math.min(cfg.w, h * 0.7), a: cfg.a, p };
}
