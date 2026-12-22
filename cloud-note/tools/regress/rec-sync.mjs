// 녹음 파일의 클라우드 동기화 검사: 휴대폰(가짜 녹음기)이 조각으로 올리고, PC가 받아서 튼다. 클라우드는 가짜 SFTP.
// 쓰는 법: app/ 을 정적 서버로 띄우고  node tools/regress/rec-sync.mjs http://127.0.0.1:포트/
import { createRequire } from 'module';
const { chromium } = createRequire(import.meta.url)('playwright');
const base = process.argv[2];
const cloud = new Map();   // name -> { data, mtime }
let failPut = 1, puts = 0;
async function sftp(req) {
  const results = [];
  for (const op of req.ops) {
    if (op.op === 'list') results.push({ files: [...cloud].map(([name, f]) => ({ name, mtime: f.mtime, size: Buffer.byteLength(f.data) })) });
    else if (op.op === 'get') results.push({ data: cloud.get(op.name)?.data ?? null });
    else if (op.op === 'put') {
      if (/^a-.*-0001\.dat$/.test(op.name) && failPut-- > 0) { cloud.set(op.name, { data: op.data.slice(0, 1000), mtime: Date.now() }); throw new Error('연결이 끊겼습니다(시험)'); }   // 도중에 끊겨 덜 올라간 조각
      puts++; const f = { data: op.data, mtime: Date.now() }; cloud.set(op.name, f); results.push({ mtime: f.mtime, size: Buffer.byteLength(f.data) });
    }
  }
  return { fingerprint: 'fp', results };
}
const SIZE = 4 * 1024 * 1024 + 12345;
const settings = { cloud: 'sftp', sftp: { host: 'h', user: 'u', password: 'p', fingerprint: 'fp' } };
const phone = ([SIZE, settings]) => {
  const R = { running: false, segs: [], pend: [], cur: null, files: new Set() }; window.__R = R;
  const byte = p => (p * 31 + 7) & 255;
  window.Capacitor = { isNativePlatform: () => true, convertFileSrc: p => 'data:audio/mp4;base64,AAAA', nativePromise: async (plugin, cmd, req) => {
    if (plugin === 'Recorder') {
      if (cmd === 'start') { R.running = true; R.cur = { ...req }; R.segs = []; R.t0 = Date.now(); return {}; }
      if (cmd === 'poll') return R.running ? { running: true, id: R.cur.id, noteId: R.cur.noteId, subId: R.cur.subId, ms: Date.now() - R.t0, silenced: false, engine: 'advanced', note: '', error: '', partial: '', segs: R.segs.slice(req.from) } : { running: false, error: '' };
      if (cmd === 'stop') { if (R.running) { R.running = false; R.files.add(R.cur.id); R.pend.push({ id: R.cur.id, noteId: R.cur.noteId, subId: R.cur.subId, at: R.t0, ms: 65000, segs: R.segs.slice() }); } return {}; }
      if (cmd === 'pending') return { list: R.pend.slice() };
      if (cmd === 'ack') { R.pend = R.pend.filter(p => p.id !== req.id); return {}; }
      if (cmd === 'file') return R.files.has(req.id) ? { exists: true, path: '/x/' + req.id + '.m4a', size: SIZE } : { exists: false };
      if (cmd === 'read') { let s = ''; for (let p = req.offset; p < req.offset + req.len; p++) s += String.fromCharCode(byte(p)); return { b64: btoa(s) }; }
      return {};
    }
    if (plugin === 'CloudBridge' && cmd === 'sftp') return window.__sftp(req);
    throw new Error('no ' + plugin + '.' + cmd);
  } };
  localStorage.setItem('cloudnote-settings', JSON.stringify(settings));
};
const pc = settings => {
  window.__TAURI__ = { core: { invoke: async (cmd, a) => { if (cmd === 'sftp') return window.__sftp(a.req); throw new Error('no ' + cmd); } } };
  localStorage.setItem('cloudnote-settings', JSON.stringify(settings));
};
const out = []; const ok = (n, c) => out.push((c ? 'PASS ' : 'FAIL ') + n);
process.on('uncaughtException', e => { console.log(out.join('\n')); console.log(String(e).slice(0, 800)); process.exit(1); });
const b = await chromium.launch();
const mk = async (vp, init, arg) => { const c = await b.newContext({ viewport: vp }); await c.exposeFunction('__sftp', sftp); const p = await c.newPage(); await p.addInitScript(init, arg); await p.goto(base); await p.waitForTimeout(900); return p; };
const ph = await mk({ width: 400, height: 860 }, phone, [SIZE, settings]);
await ph.click('#btn-new'); await ph.fill('#title', '주간 회의'); await ph.click('#btn-rec'); await ph.waitForTimeout(900);
await ph.evaluate(() => { __R.segs.push({ t: 1000, x: '클라우드로 올라가야 하는 말' }); }); await ph.waitForTimeout(900);
await ph.click('#rec-stop');
const names = () => [...cloud.keys()].filter(n => n.startsWith('a-')).sort();
const full = () => { const a = names(); return a.length === 3 && Buffer.byteLength(cloud.get(a[1]).data) > 1000; };
for (let i = 0; i < 40 && !(full() && [...cloud.values()].some(f => f.data.includes('"parts":3'))); i++) { await ph.waitForTimeout(500); if (i % 6 === 5) await ph.click('#sync-status').catch(() => {}); }
ok('녹음 파일이 조각 3개로 올라감: ' + names().join(','), full());
ok('끊긴 조각을 다시 올림(올리기 ' + puts + '번)', failPut <= 0 && Buffer.byteLength(cloud.get(names()[1]).data) === 4 * Math.ceil(1536 * 1024 / 3));
const notes = [...cloud].filter(([n]) => n.endsWith('.json')).map(([, f]) => JSON.parse(f.data));
const tr = notes.find(n => n.kind === 'transcript');
ok('전사 노트도 올라가고 조각 수가 적힘', tr?.rec?.parts === 3 && tr.rec.size === SIZE && !!tr.parent && tr.html.includes('클라우드로 올라가야'));
const before = puts; await ph.click('#btn-back').catch(() => {}); await ph.click('#sync-status').catch(() => {}); await ph.waitForTimeout(2500);
ok('다 올린 뒤에는 조각을 다시 올리지 않음', names().length === 3 && [...cloud.keys()].filter(n => n.startsWith('a-')).length === 3 && puts - before <= 2);
// PC
const p2 = await mk({ width: 1280, height: 800 }, pc, settings);
for (let i = 0; i < 20 && !(await p2.$$('#list li[data-id]')).length; i++) await p2.waitForTimeout(500);
ok('PC 목록에 원래 노트 하나', (await p2.$$('#list li[data-id]')).length === 1);
await p2.click('#list li[data-id]'); await p2.waitForTimeout(500);
ok('PC 딸린 노트 줄에 전사', (await p2.$$('#subs button')).length >= 1);
await p2.click('#subs button >> nth=0'); await p2.waitForTimeout(600);
const label = await p2.innerText('#sub-fetch');
ok('PC 녹음 받기 버튼: ' + label, label.includes('녹음 받기') && label.includes('4.0MB'));
await p2.click('#sub-fetch');
for (let i = 0; i < 30 && !(await p2.isVisible('#sub-audio')); i++) await p2.waitForTimeout(300);
const got = await p2.evaluate(async () => { const src = document.querySelector('#sub-audio').src; const u = new Uint8Array(await (await fetch(src)).arrayBuffer()); let bad = 0; for (let p = 0; p < u.length; p++) if (u[p] !== ((p * 31 + 7) & 255)) bad++; return { n: u.length, bad, blob: src.startsWith('blob:') }; });
ok('PC에서 받은 녹음이 원본과 같음', got.blob && got.n === SIZE && got.bad === 0);
await p2.click('#sub-close'); await p2.click('#subs button >> nth=0'); await p2.waitForTimeout(600);
ok('다시 열면 받지 않고 바로 재생', await p2.isVisible('#sub-audio') && !(await p2.isVisible('#sub-fetch')));
await b.close();
console.log(out.join('\n'));
