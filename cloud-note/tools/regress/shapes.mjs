// 도형 보정 회귀 검사. 브라우저용 모듈(ink.js)을 node 가 읽게 .mjs 로 복사해서 불러온다.
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const tmp = join(mkdtempSync(join(tmpdir(), 'cloudnote-ink-')), 'ink.mjs');
copyFileSync(fileURLToPath(new URL('../../app/js/ink.js', import.meta.url)), tmp);
const { snapShape } = await import(tmp);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
const mkS = pts => ({ t: 'pen', w: 2, p: pts.flatMap(([x, y]) => [x, y, 0.5]) });
const along = (c, step, j, closed = true) => { const o = []; const m = closed ? c.length : c.length - 1; for (let i = 0; i < m; i++) { const a = c[i], b = c[(i + 1) % c.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); for (let d = 0; d < L; d += step) o.push([a[0] + (b[0] - a[0]) * d / L + rnd() * j, a[1] + (b[1] - a[1]) * d / L + rnd() * j]); } return o; };
const kind = r => !r ? 'none' : r.p.length / 3 === 3 ? 'line' : r.p.length / 3 === 49 ? 'ellipse' : 'poly' + Math.round((r.p.length / 3 - 2) / 3);
const circle = (r, j, over = 1, e = 1) => { const o = []; for (let a = 0.3; a < 0.3 + Math.PI * 2 * over; a += 0.08) o.push([200 + r * (1 + rnd() * j) * Math.cos(a), 200 + r * e * (1 + rnd() * j) * Math.sin(a)]); return o; };
const T = [
  ['직선 흔들림', along([[10, 10], [300, 40]], 4, 6, false), 'line'],
  ['직선 약간 휨', Array.from({ length: 60 }, (_, i) => [i * 5, 100 + Math.sin(i / 60 * Math.PI) * 18]), 'line'],
  ['원 대충', circle(60, 0.12), 'ellipse'],
  ['원 덜 닫음', circle(60, 0.08, 0.9), 'ellipse'],
  ['원 지나침', circle(60, 0.08, 1.15), 'ellipse'],
  ['타원', circle(90, 0.1, 1, 0.5), 'ellipse'],
  ['작은 원', circle(16, 0.1), 'ellipse'],
  ['사각형 대충', along([[50, 50], [260, 58], [252, 190], [44, 182]], 5, 7), 'poly4'],
  ['사각형 둥근 모서리', along([[50, 60], [60, 50], [250, 50], [260, 60], [260, 180], [250, 190], [60, 190], [50, 180]], 5, 4), 'poly4'],
  ['세모', along([[150, 40], [260, 200], [50, 190]], 5, 6), 'poly3'],
  ['마름모', along([[150, 40], [250, 130], [150, 220], [50, 130]], 5, 5), 'poly4'],
  ['글자 ㄹ 같은 획', along([[0, 0], [60, 0], [60, 30], [0, 30], [0, 60], [60, 60]], 4, 2, false), 'none'],
  ['물결', Array.from({ length: 80 }, (_, i) => [i * 4, 100 + Math.sin(i / 6) * 25]), 'none'],
  ['ㄴ 모양', along([[0, 0], [0, 80], [90, 80]], 4, 2, false), 'none'],
  ['나선', Array.from({ length: 120 }, (_, i) => [200 + i * 0.7 * Math.cos(i / 8), 200 + i * 0.7 * Math.sin(i / 8)]), 'none'],
];
let bad = 0;
for (const [name, pts, want] of T) { const got = kind(snapShape(mkS(pts))); if (got !== want) bad++; console.log(got === want ? 'ok ' : 'XX ', name, '→', got, '(기대', want + ')'); }
console.log(bad ? bad + '개 실패' : '모두 통과');
process.exit(bad ? 1 : 0);
