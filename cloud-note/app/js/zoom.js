// 확대 필기창: 종이의 한 구역을 아래쪽 창에 크게 보여 주고, 거기에 크게 쓰면 종이에는 작게 들어간다.
import { drawStroke, bbox, snapShape, PAGE_W } from './ink.js';

const DRAW_TOOLS = new Set(['pen', 'fp', 'bp', 'pc', 'brush', 'wc', 'nib', 'mk', 'hl', 'cr']);
const r1 = v => Math.round(v * 10) / 10;

export class ZoomPad {
  constructor({ ink, el, canvas, scroll, wrap, toast }) {
    Object.assign(this, { ink, el, canvas, scroll, wrap, toast });
    this.z = 3; this.x = 16; this.y = 16; this.cur = null; this.pid = null;
    canvas.addEventListener('pointerdown', e => this.down(e));
    canvas.addEventListener('pointermove', e => this.move(e));
    canvas.addEventListener('pointerup', e => this.up(e));
    canvas.addEventListener('pointercancel', e => { if (e.pointerId === this.pid) { this.pid = null; this.cur = null; this.draw(); } });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
  }
  get isOpen() { return !this.el.hidden; }
  open() {
    this.el.hidden = false;
    this.y = Math.max(8, (this.scroll.scrollTop - this.wrap.offsetTop) / this.ink.scale + 24);
    this.x = 16;
    this.layout();
  }
  close() { this.el.hidden = true; this.ink.zoomRect = null; this.ink.drawLive(); }
  layout() {
    if (!this.isOpen) return;
    const dpr = window.devicePixelRatio || 1, w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.w = PAGE_W / this.z; this.k = w / this.w; this.h = h / this.k;
    this.place(0, 0);
  }
  // 보는 구역을 옮긴다 (구역 크기의 배수만큼).
  place(dx, dy) {
    this.x = Math.max(0, Math.min(PAGE_W - this.w, this.x + dx * this.w * 0.8));
    this.y = Math.max(0, this.y + dy * this.h * 0.8);
    this.ink.zoomRect = { x: this.x, y: this.y, w: this.w, h: this.h };
    // 구역이 화면 밖이면 따라간다.
    const top = this.wrap.offsetTop + this.y * this.ink.scale, view = this.scroll.clientHeight;
    if (top < this.scroll.scrollTop + 10 || top + this.h * this.ink.scale > this.scroll.scrollTop + view - 10) this.scroll.scrollTop = Math.max(0, top - view / 3);
    this.ink.drawLive(); this.draw();
  }
  nextLine() { this.x = 16; this.place(0, 1.1); }
  draw() {
    if (!this.isOpen || !this.canvas.width) return;
    const ctx = this.canvas.getContext('2d'), dpr = window.devicePixelRatio || 1, k = dpr * this.k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(k, 0, 0, k, -this.x * k, -this.y * k);
    for (const s of this.ink.ordered()) { const b = bbox(s); if (b[2] >= this.x && b[0] <= this.x + this.w && b[3] >= this.y && b[1] <= this.y + this.h) drawStroke(ctx, s); }
    if (this.cur) drawStroke(ctx, this.cur);
  }
  pos(e) { const r = this.canvas.getBoundingClientRect(); return [this.x + (e.clientX - r.left) / this.k, this.y + (e.clientY - r.top) / this.k]; }
  down(e) {
    if (this.pid != null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.pointerType === 'pen') this.penSeen = true;
    if (e.pointerType === 'touch' && this.penSeen) return;   // 펜을 쓰는 동안 손바닥은 무시
    e.preventDefault();
    const t = this.ink.tool;
    if (!DRAW_TOOLS.has(t)) { this.toast('확대 필기창에서는 펜 종류 도구로 쓸 수 있습니다.'); return; }
    this.canvas.setPointerCapture(e.pointerId); this.pid = e.pointerId; this.movedAt = e.timeStamp;
    const c = this.ink.cfg[t], [x, y] = this.pos(e);
    this.cur = { t, c: c.c, w: c.w, a: c.a, p: [r1(x), r1(y), this.pr(e)] };
    this.draw();
  }
  pr(e) { return e.pointerType === 'pen' && e.pressure > 0 ? Math.round(e.pressure * 100) / 100 : 0.5; }
  move(e) {
    if (e.pointerId !== this.pid || !this.cur) return;
    const p = this.cur.p;
    for (const ev of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) {
      const [x, y] = this.pos(ev), n = p.length;
      if (Math.hypot(x - p[n - 3], y - p[n - 2]) < 0.3) continue;
      p.push(r1(x), r1(y), this.pr(ev)); this.movedAt = e.timeStamp;
    }
    this.draw();
  }
  up(e) {
    if (e.pointerId !== this.pid) return;
    this.pid = null;
    let s = this.cur; this.cur = null;
    if (s) {
      if (s.t !== 'hl' && (this.ink.snap || e.timeStamp - this.movedAt > 450)) s = snapShape(s) || s;
      this.ink.commit(s);
    }
    this.draw();
  }
}
