// 손글씨 층. 획은 종이 기준 좌표(폭 520)로 저장하므로 화면 크기가 달라도 같은 자리에 그려진다.
export const PAGE_W = 520;
export const COLORS = ['#1d1c1a', '#d93a2b', '#e8862a', '#f2c230', '#2f9e5b', '#2a78d6', '#7a4cc2', '#d9478f'];
const HL_COLORS = ['#ffe14d', '#a5f06a', '#7fdcff', '#ffa3d1', '#ffb870'];
const DEFAULTS = { pen: { c: COLORS[0], w: 2.5 }, brush: { c: COLORS[0], w: 9 }, hl: { c: HL_COLORS[0], w: 18 }, eraser: { w: 14 } };
const CFG_KEY = 'cloudnote-tools';

export function palette(tool) { return tool === 'hl' ? HL_COLORS : COLORS; }

export function drawStroke(ctx, s) {
  const p = s.p, n = p.length / 3;
  if (!n) return;
  ctx.strokeStyle = ctx.fillStyle = s.c;
  ctx.globalAlpha = s.t === 'hl' ? 0.45 : 1;
  ctx.lineJoin = 'round';
  ctx.lineCap = s.t === 'hl' ? 'butt' : 'round';
  // 필압(0~1)에 따른 굵기. 붓은 변화가 크고, 펜은 필압 0.5일 때 설정한 굵기 그대로다.
  const bw = i => s.t === 'brush' ? s.w * (0.2 + 1.3 * p[i * 3 + 2]) : s.t === 'pen' ? s.w * (0.4 + 1.2 * p[i * 3 + 2]) : s.w;
  if (n === 1) {
    ctx.beginPath(); ctx.arc(p[0], p[1], bw(0) / 2, 0, 7); ctx.fill();
  } else if (s.t !== 'hl') {
    // 펜·붓: 구간마다 필압에 따라 굵기를 바꾼다.
    for (let i = 0; i < n; i++) {
      const x = p[i * 3], y = p[i * 3 + 1];
      const ax = i ? (p[i * 3 - 3] + x) / 2 : x, ay = i ? (p[i * 3 - 2] + y) / 2 : y;
      const bx = i < n - 1 ? (x + p[i * 3 + 3]) / 2 : x, by = i < n - 1 ? (y + p[i * 3 + 4]) / 2 : y;
      ctx.lineWidth = bw(i);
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
  ctx.globalAlpha = 1;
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
    try { this.cfg = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(CFG_KEY)) }; } catch { this.cfg = structuredClone(DEFAULTS); }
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
    if (e.pointerType === 'pen' && !this.penSeen) { this.penSeen = true; this.fingerDraw = false; this.onPen?.(); }
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, [e.clientX, e.clientY]);
      // 펜을 쓰는 중이거나 두 손가락이면 그리지 않고 화면을 민다.
      if (!this.fingerDraw || this.touches.size > 1) { this.cur = null; this.erasing = null; this.eraseAt = null; this.pid = null; this.drawLive(); return; }
    }
    if (this.pid != null) return;
    this.pid = e.pointerId;
    const [x, y] = this.pos(e);
    if (this.tool === 'eraser') { this.erasing = []; this.erase(x, y); return; }
    const c = this.cfg[this.tool];
    this.simP = 0.35; this.penP = null; this.lastT = e.timeStamp;
    this.cur = { t: this.tool, c: c.c, w: c.w, p: [r1(x), r1(y), this.pressure(e, 0)] };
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
    this.drawLive();
  }
  up(e, cancelled) {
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
