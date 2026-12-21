// 손글씨 층. 획은 종이 기준 좌표(폭 520)로 저장하므로 화면 크기가 달라도 같은 자리에 그려진다.
export const PAGE_W = 520;
// 색상표: 진한 색, 선명한 색, 밝은 색, 파스텔 순서로 8가지 색조씩.
export const COLOR_ROWS = [
  ['#1d1c1a', '#5a3825', '#8c1d18', '#b0581a', '#1f6b3a', '#0f5c78', '#1d3f8f', '#4a2a82'],
  ['#6b6b6b', '#a0522d', '#d93a2b', '#e8862a', '#2f9e5b', '#1ba3c6', '#2a78d6', '#7a4cc2'],
  ['#9e9e9e', '#c98f5a', '#f0655a', '#f2c230', '#6cc24a', '#4fc8e0', '#5b9cf0', '#d9478f'],
  ['#cfcfcf', '#e6c9a8', '#f7b0aa', '#f9e08a', '#b5e3a0', '#a8e4f0', '#b3d0f7', '#f0b3d4'],
];
export const HL_COLORS = ['#ffe14d', '#a5f06a', '#7fdcff', '#ffa3d1', '#ffb870', '#c9a6ff', '#ff8a80', '#b0b0b0'];
export const TOOLS = { pen: '펜', pc: '연필', brush: '붓', nib: '납작펜', hl: '형광펜', eraser: '지우개' };
const DEFAULTS = {
  pen: { c: '#1d1c1a', w: 2.5, a: 1 }, pc: { c: '#6b6b6b', w: 2, a: 0.75 }, brush: { c: '#1d1c1a', w: 9, a: 1 },
  nib: { c: '#1d3f8f', w: 7, a: 1 }, hl: { c: HL_COLORS[0], w: 18, a: 0.45 }, eraser: { w: 14 },
  recent: ['#1d1c1a', '#d93a2b', '#2a78d6', '#2f9e5b', '#e8862a', '#7a4cc2'],
};
const CFG_KEY = 'cloudnote-tools2';
const PALM_SIZE = 50;   // 이보다 넓게 닿은 터치는 손바닥으로 본다 (CSS px)
const PEN_GUARD = 700;  // 펜이 떨어진 뒤 이 시간(ms) 동안은 터치를 무시한다

// 획의 i번째 점에서의 굵기. 필압(0~1)과 도구에 따라 달라진다.
function widthAt(s, i) {
  const p = s.p, pr = p[i * 3 + 2];
  if (s.t === 'brush') return s.w * (0.2 + 1.3 * pr);
  if (s.t === 'pen') return s.w * (0.4 + 1.2 * pr);   // 필압 0.5일 때 설정한 굵기 그대로
  if (s.t === 'nib') {
    // 납작펜: 45도로 기운 펜촉. 긋는 방향에 따라 굵기가 달라진다.
    const n = p.length / 3, a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const th = Math.atan2(p[b * 3 + 1] - p[a * 3 + 1], p[b * 3] - p[a * 3]);
    return s.w * (0.2 + 0.8 * Math.abs(Math.sin(th - Math.PI / 4))) * (0.7 + 0.6 * pr);
  }
  return s.w;
}
const variable = t => t === 'pen' || t === 'brush' || t === 'nib';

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
export function drawStroke(ctx, s) {
  if (!s.p.length) return;
  const a = s.a ?? (s.t === 'hl' ? 0.45 : 1);
  if (a >= 1 || !variable(s.t) || s.p.length === 3) { ctx.globalAlpha = a; paint(ctx, s); ctx.globalAlpha = 1; return; }
  // 굵기가 변하는 반투명 획은 구간이 겹쳐 얼룩지지 않게, 따로 진하게 그린 뒤 한 번에 투명도를 준다.
  const m = ctx.getTransform(), b = bbox(s), c = ctx.canvas;
  const x0 = Math.max(0, Math.floor(b[0] * m.a + m.e) - 2), y0 = Math.max(0, Math.floor(b[1] * m.d + m.f) - 2);
  const x1 = Math.min(c.width, Math.ceil(b[2] * m.a + m.e) + 2), y1 = Math.min(c.height, Math.ceil(b[3] * m.d + m.f) + 2);
  if (x1 <= x0 || y1 <= y0) return;
  scratch ||= document.createElement('canvas');
  if (scratch.width < c.width || scratch.height < c.height) { scratch.width = c.width; scratch.height = c.height; }
  const sx = scratch.getContext('2d');
  sx.setTransform(1, 0, 0, 1, 0, 0); sx.clearRect(x0, y0, x1 - x0, y1 - y0);
  sx.setTransform(m); paint(sx, s);
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = a;
  ctx.drawImage(scratch, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}

const boxes = new WeakMap();
export function bbox(s) {
  let b = boxes.get(s);
  if (!b) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < s.p.length; i += 3) { x0 = Math.min(x0, s.p[i]); x1 = Math.max(x1, s.p[i]); y0 = Math.min(y0, s.p[i + 1]); y1 = Math.max(y1, s.p[i + 1]); }
    const m = s.w * (s.t === 'hl' ? 0.5 : 0.8) + 1;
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
  const p = s.p, lim = r + s.w / 2;
  if (p.length === 3) return Math.hypot(x - p[0], y - p[1]) <= lim;
  for (let i = 3; i < p.length; i += 3) if (segDist(x, y, p[i - 3], p[i - 2], p[i], p[i + 1]) <= lim) return true;
  return false;
}
const r1 = v => Math.round(v * 10) / 10;

export class Ink {
  constructor({ scroll, wrap, host, onChange, onPen }) {
    Object.assign(this, { scroll, wrap, host, onChange, onPen });
    this.base = host.appendChild(document.createElement('canvas'));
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
    scroll.addEventListener('scroll', () => this.redraw(), { passive: true });
  }
  saveCfg() { localStorage.setItem(CFG_KEY, JSON.stringify(this.cfg)); }
  load(strokes) { this.strokes = strokes; this.undoStack = []; this.redoStack = []; this.cur = null; this.redraw(); }
  setEnabled(on) { this.host.classList.toggle('draw', on); }

  resize(scale) {
    this.scale = scale;
    const dpr = window.devicePixelRatio || 1, w = this.scroll.clientWidth, h = this.scroll.clientHeight;
    for (const c of [this.base, this.live]) {
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      c.style.width = w + 'px'; c.style.height = h + 'px';
    }
    this.draw();
  }
  // 종이 좌표 -> 캔버스 픽셀 변환을 건다.
  prep(ctx) {
    const dpr = window.devicePixelRatio || 1, k = dpr * this.scale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(k, 0, 0, k, dpr * (this.wrap.offsetLeft - this.scroll.scrollLeft), dpr * (this.wrap.offsetTop - this.scroll.scrollTop));
  }
  redraw() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  draw() {
    const ctx = this.base.getContext('2d');
    this.prep(ctx);
    const top = (this.scroll.scrollTop - this.wrap.offsetTop) / this.scale, bot = top + this.scroll.clientHeight / this.scale;
    for (const s of this.strokes) { const b = bbox(s); if (b[3] >= top && b[1] <= bot) drawStroke(ctx, s); }
    this.drawLive();
  }
  drawLive() {
    const ctx = this.live.getContext('2d');
    this.prep(ctx);
    if (this.cur) drawStroke(ctx, this.cur);
    if (this.eraseAt) {
      ctx.strokeStyle = '#888'; ctx.lineWidth = 1 / this.scale;
      ctx.beginPath(); ctx.arc(this.eraseAt[0], this.eraseAt[1], this.cfg.eraser.w, 0, 7); ctx.stroke();
    }
  }
  pos(e) {
    const r = this.wrap.getBoundingClientRect();
    return [(e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale];
  }

  down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    this.live.setPointerCapture(e.pointerId);
    if (e.pointerType === 'pen') {
      if (!this.penSeen) { this.penSeen = true; this.fingerDraw = false; this.onPen?.(); }
      this.penAt = e.timeStamp; this.penDown = true;
      // 손바닥이 펜보다 먼저 닿아 획이나 밀기가 시작됐다면 취소하고, 닿아 있는 터치는 모두 손바닥으로 돌린다.
      if (this.pid != null && this.pidType === 'touch') { this.cur = null; this.erasing = null; this.eraseAt = null; this.pid = null; }
      for (const id of this.touches.keys()) this.palms.add(id);
      this.touches.clear();
    }
    if (e.pointerType === 'touch') {
      // 팜 리젝션: 펜이 닿아 있거나 방금까지 화면 가까이 있었거나, 닿은 면이 넓으면 손바닥이다.
      if (this.penDown || e.timeStamp - this.penAt < PEN_GUARD || Math.max(e.width, e.height) > PALM_SIZE) { this.palms.add(e.pointerId); return; }
      this.touches.set(e.pointerId, [e.clientX, e.clientY]);
      // 펜을 쓰는 사람이거나 두 손가락이면 그리지 않고 화면을 민다.
      if (!this.fingerDraw || this.touches.size > 1) { this.cur = null; this.erasing = null; this.eraseAt = null; this.pid = null; this.drawLive(); return; }
    }
    if (this.pid != null) return;
    this.pid = e.pointerId; this.pidType = e.pointerType;
    const [x, y] = this.pos(e);
    if (this.tool === 'eraser') { this.erasing = []; this.erase(x, y); return; }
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
    if (this.tool !== 'brush') return 0.5;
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
      if (this.pid === e.pointerId) { this.pid = null; this.cur = null; this.erasing = null; this.eraseAt = null; this.drawLive(); }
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
    if (this.erasing) { const [x, y] = this.pos(e); this.erase(x, y); return; }
    if (!this.cur) return;
    const p = this.cur.p;
    for (const ev of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) {
      const [x, y] = this.pos(ev), n = p.length;
      const d = Math.hypot(x - p[n - 3], y - p[n - 2]);
      if (d < 0.6) continue;
      p.push(r1(x), r1(y), this.pressure(ev, d));
    }
    boxes.delete(this.cur);   // 획이 자랐으니 범위를 다시 계산하게 한다
    this.drawLive();
  }
  up(e, cancelled) {
    if (e.pointerType === 'pen') { this.penDown = false; this.penAt = e.timeStamp; }
    this.palms.delete(e.pointerId);
    this.touches.delete(e.pointerId);
    if (this.pid !== e.pointerId) return;
    this.pid = null;
    if (this.erasing) {
      if (this.erasing.length) { this.undoStack.push({ erase: this.erasing }); this.redoStack = []; this.onChange(); }
      this.erasing = null; this.eraseAt = null; this.drawLive();
      return;
    }
    const s = this.cur; this.cur = null;
    if (s && !cancelled) {
      this.strokes.push(s); this.undoStack.push({ add: s }); this.redoStack = [];
      const ctx = this.base.getContext('2d'); drawStroke(ctx, s);
      this.onChange();
    }
    this.drawLive();
  }
  erase(x, y) {
    this.eraseAt = [x, y];
    const r = this.cfg.eraser.w;
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      if (hit(this.strokes[i], x, y, r)) this.erasing.push({ i, s: this.strokes.splice(i, 1)[0] });
    }
    this.draw();
  }
  undo() {
    const op = this.undoStack.pop(); if (!op) return;
    if (op.add) this.strokes.splice(this.strokes.indexOf(op.add), 1);
    else for (const { i, s } of [...op.erase].reverse()) this.strokes.splice(Math.min(i, this.strokes.length), 0, s);
    this.redoStack.push(op); this.draw(); this.onChange();
  }
  redo() {
    const op = this.redoStack.pop(); if (!op) return;
    if (op.add) this.strokes.push(op.add);
    else for (const { s } of op.erase) { const k = this.strokes.indexOf(s); if (k >= 0) this.strokes.splice(k, 1); }
    this.undoStack.push(op); this.draw(); this.onChange();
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
  for (let i = 0; i <= 24; i++) { const t = i / 24; p.push(6 + t * (w - 12), h / 2 + Math.sin(t * Math.PI * 2) * h * 0.22, tool === 'hl' || tool === 'pc' ? 0.5 : 0.15 + 0.85 * Math.sin(t * Math.PI)); }
  return { t: tool, c: cfg.c, w: Math.min(cfg.w, h * 0.7), a: cfg.a, p };
}
