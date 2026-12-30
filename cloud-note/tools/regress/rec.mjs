import { createRequire } from 'module';
const { chromium } = createRequire(import.meta.url)('playwright');
// 녹음·전사·회의록 흐름 검사. 가짜 녹음기를 끼워 화면 쪽만 본다(실제 마이크·음성 인식은 폰에서 확인).
// 쓰는 법: app/ 을 정적 서버로 띄우고  node tools/regress/rec.mjs http://127.0.0.1:포트/
const base = process.argv[2];
const b = await chromium.launch();
const fake = () => {
  const R = { running: false, segs: [], partial: '', t0: 0, pend: [], silenced: false, cur: null };
  window.__R = R;
  window.Capacitor = { isNativePlatform: () => true, convertFileSrc: p => 'file-src:' + p, nativePromise: async (plugin, cmd, req) => {
    if (plugin === 'Recorder') {
      if (cmd === 'start') { R.running = true; R.cur = { ...req }; R.segs = []; R.t0 = Date.now(); return {}; }
      if (cmd === 'poll') return R.running ? { running: true, id: R.cur.id, noteId: R.cur.noteId, subId: R.cur.subId, ms: Date.now() - R.t0 + (R.add || 0), silenced: R.silenced, engine: 'advanced', note: '', error: '', partial: R.partial, segs: R.segs.slice(req.from) } : { running: false, error: '' };
      if (cmd === 'stop') { if (R.running) { R.running = false; R.pend.push({ id: R.cur.id, noteId: R.cur.noteId, subId: R.cur.subId, at: R.t0, ms: 65000, segs: R.segs.slice() }); } return {}; }
      if (cmd === 'pending') return { list: R.pend.slice() };
      if (cmd === 'ack') { R.pend = R.pend.filter(p => p.id !== req.id); return {}; }
      if (cmd === 'check') return { text: '기기: 시험' };
      if (cmd === 'transcribe') { R.redo = { id: req.id, n: 0 }; return {}; }
      if (cmd === 'tpoll') { const j = R.redo; if (!j) return { running: false }; j.n++; return { id: j.id, running: j.n < 2, done: j.n >= 2, pos: j.n * 30000, dur: 60000, engine: 'basic', note: '', trace: '', partial: '', segs: req.from === 0 ? [{ t: 1000, x: '다시 받아쓴 첫 문장입니다' }] : [] }; }
      if (cmd === 'tcancel') { R.redo = null; return {}; }
      if (cmd === 'file') return { exists: !R.running, path: '/x/' + req.id + '.m4a', size: 10 };
      return {};
    }
    if (plugin === 'CloudBridge' && cmd === 'http') { const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body }); return { status: r.status, body: await r.text() }; }
    throw new Error('no ' + plugin + '.' + cmd);
  } };
  localStorage.setItem('cloudnote-settings', JSON.stringify({ ai: { url: location.origin + '/fakeai', token: 'tok' } }));
};
const out = [];
const ok = (name, cond) => { out.push((cond ? 'PASS ' : 'FAIL ') + name); };
process.on("uncaughtException", e => { console.log(out.join("\n")); console.log(String(e).slice(0,600)); process.exit(1); });
for (const [label, vp] of [['phone', { width: 400, height: 860 }], ['pc', { width: 1280, height: 800 }]]) {
  const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 2 });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errs.push(m.text()); });   // 가짜 기기에 없는 파일 주소는 넘어간다
  let asked = null;
  await pg.route('**/fakeai/v1/ask', async r => { asked = JSON.parse(r.request().postData()); await r.fulfill({ json: { text: '## 요약\n- 신제품 출시 일정을 논의했다.\n- 3월 출시로 정했다.\n## 논의 내용\n- 디자인 시안 두 가지를 비교했다.\n## 결정 사항\n- 3월 둘째 주 출시\n## 할 일\n- 견적 받기 (김 과장, 금요일까지)' } }); });
  if (label === 'phone') await pg.addInitScript(fake);
  else await pg.addInitScript(() => localStorage.setItem('cloudnote-settings', JSON.stringify({ ai: { url: location.origin + '/fakeai', token: 'tok' } })));
  await pg.goto(base); await pg.waitForTimeout(800);
  if (label === 'phone') {
    await pg.click('#btn-new'); await pg.fill('#title', '주간 회의'); await pg.click('#text'); await pg.keyboard.type('내가 적는 메모');
    ok('녹음 버튼 보임', await pg.isVisible('#btn-rec'));
    await pg.click('#btn-rec'); await pg.waitForTimeout(900);
    ok('녹음 막대 보임', await pg.isVisible('#rec-bar'));
    ok('전사 칸 열림', await pg.isVisible('#sub-panel'));
    await pg.evaluate(() => { __R.segs.push({ t: 1000, x: '안녕하세요 회의를 시작하겠습니다' }); __R.partial = '오늘 안건은'; });
    await pg.waitForTimeout(900);
    await pg.click('#text'); await pg.keyboard.press('End'); await pg.keyboard.type(' 그리고 더 적음');
    await pg.evaluate(() => { __R.segs.push({ t: 9000, x: '오늘 안건은 신제품 출시 일정입니다' }, { t: 20000, x: '디자인 시안은 두 가지가 있고 삼월 둘째 주에 출시하는 것으로 정하겠습니다' }); __R.partial = '견적은 김 과장이'; });
    await pg.waitForTimeout(1000);
    const main = await pg.innerText('#text'), tr = await pg.innerText('#sub-text');
    ok('받아쓴 글은 본문에 안 들어감', !main.includes('안녕하세요') && main.includes('그리고 더 적음'));
    ok('전사 칸에 받아쓴 글', tr.includes('[00:01] 안녕하세요') && tr.includes('[00:20]'));
    ok('전사 칸은 녹음 중 고칠 수 없음', await pg.getAttribute('#sub-text', 'contenteditable') === 'false');
    // 폰: 녹음 중에는 아래 칸으로 두고 「크게 보기」로 화면 가득, 뒤로 가기는 다시 줄이기만 한다
    const full = () => pg.evaluate(() => document.querySelector('#sub-panel').classList.contains('full'));
    ok('녹음 중 전사 칸은 노트를 가리지 않음', !(await full()) && await pg.isVisible('#sub-size'));
    await pg.click('#sub-size'); await pg.waitForTimeout(300);
    ok('크게 보기는 화면을 가득 채움', await full() && await pg.evaluate(() => document.querySelector('#sub-text').getBoundingClientRect().height > innerHeight * 0.6));
    ok('크게 봐도 녹음 막대가 보임', await pg.evaluate(() => { const r = document.querySelector('#rec-stop').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('#rec-bar') != null; }));
    await pg.goBack(); await pg.waitForTimeout(300);
    ok('뒤로 가기는 전사 칸만 줄임', !(await full()) && await pg.isVisible('#sub-panel') && await pg.isVisible('#text'));
    await pg.evaluate(() => { __R.silenced = true; }); await pg.waitForTimeout(900);
    ok('통화 중 안내', (await pg.innerText('#rec-live')).includes('통화 중'));
    await pg.evaluate(() => { __R.silenced = false; __R.segs.push({ t: 40000, x: '견적은 김 과장이 금요일까지 받아 주세요' }); __R.partial = ''; });
    await pg.waitForTimeout(900);
    // 목록으로 나가도 녹음은 이어지고 목록에 전사 노트가 따로 없다
    await pg.click('#btn-back'); await pg.waitForTimeout(600);
    ok('목록에서도 녹음 막대', await pg.isVisible('#rec-bar'));
    const rows = await pg.$$eval('#list li[data-id]', els => els.map(e => e.innerText));
    ok('목록에 노트 하나만', rows.length === 1 && rows[0].includes('주간 회의'));
    await pg.click('#rec-open'); await pg.waitForTimeout(600);
    ok('전사 보기로 돌아옴', await pg.isVisible('#sub-panel'));
    await pg.click('#rec-stop'); await pg.waitForTimeout(1500);
    ok('녹음 막대 사라짐', !(await pg.isVisible('#rec-bar')));
    ok('AI에 전사를 넘김', asked?.prompt?.includes('견적은 김 과장이') && asked.system.includes('회의록'));
    const chips = await pg.$$eval('#subs button', els => els.map(e => e.innerText));
    ok('딸린 노트 둘(전사, 회의록)', chips.length === 2 && chips[0].startsWith('전사') && chips[1].startsWith('회의록'));
    ok('회의록 칸 열림', (await pg.innerText('#sub-title')).startsWith('회의록') && (await pg.innerText('#sub-text')).includes('3월 둘째 주 출시'));
    await pg.click('#subs button >> nth=0'); await pg.waitForTimeout(500);
    ok('전사 다시 열면 고칠 수 있고 녹음 재생 보임', await pg.getAttribute('#sub-text', 'contenteditable') === 'true' && await pg.isVisible('#sub-audio'));
    await pg.click('#sub-text'); await pg.keyboard.press('Control+End'); await pg.keyboard.type(' (고침)'); await pg.waitForTimeout(1200);
    await pg.click('#btn-back'); await pg.waitForTimeout(400);
    ok('목록은 여전히 하나', (await pg.$$('#list li[data-id]')).length === 1);
    // 다시 켜도 그대로
    await pg.reload(); await pg.waitForTimeout(900);
    ok('다시 켠 뒤 목록 하나', (await pg.$$('#list li[data-id]')).length === 1);
    await pg.click('#list li[data-id]'); await pg.waitForTimeout(500);
    ok('다시 켠 뒤 딸린 노트 둘', (await pg.$$('#subs button')).length === 2);
    await pg.click('#subs button >> nth=0'); await pg.waitForTimeout(400);
    ok('고친 전사가 남음', (await pg.innerText('#sub-text')).includes('(고침)'));
    // 저장된 녹음 다시 받아쓰기: 끝까지 되면 전사 글이 바뀌고, 회의록이 이미 있으면 또 만들지 않는다
    ok('다시 받아쓰기 버튼과 안내 보임', await pg.isVisible('#sub-redo') && await pg.isVisible('#sub-hint'));
    await pg.click('#sub-redo'); await pg.click('#confirm-ok'); await pg.waitForTimeout(2600);
    ok('다시 받아쓴 글로 바뀜', (await pg.innerText('#sub-text')).includes('[00:01] 다시 받아쓴 첫 문장입니다') && !(await pg.innerText('#sub-text')).includes('(고침)'));
    ok('회의록을 또 만들지 않음', (await pg.$$('#subs button')).length === 2);
    // 줄 앞의 시각을 누르면 그 부분부터 재생
    await pg.evaluate(() => { const l = document.querySelector('#sub-text > div'), r = document.createRange(); r.setStart(l.firstChild, 2); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.querySelector('#sub-text').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    ok('시각을 누르면 그 위치로', await pg.evaluate(() => { const a = document.querySelector('#sub-audio'); return a.currentTime === 1 || a.__seek === 1; }));
    // 앱이 죽은 사이 끝난 녹음 되살리기
    const ids = await pg.evaluate(async () => { const d = await new Promise(r => { const q = indexedDB.open('cloudnote'); q.onsuccess = () => r(q.result); }); return new Promise(r => { const q = d.transaction('notes').objectStore('notes').getAll(); q.onsuccess = () => r(q.result.filter(n => !n.parent).map(n => n.id)); }); });
    await pg.addInitScript(id => { __R.pend.push({ id: 'zz1', noteId: id, subId: '', at: Date.now() - 3600e3, ms: 30000, segs: [{ t: 500, x: '죽기 전에 받아쓴 말' }] }); }, ids[0]);
    await pg.reload(); await pg.waitForTimeout(1200);
    await pg.click('#list li[data-id]'); await pg.waitForTimeout(500);
    ok('되살린 전사가 딸린 노트로', (await pg.$$('#subs button')).length === 3);
    // 삭제
    await pg.click('#subs button >> nth=0'); await pg.waitForTimeout(300); await pg.click('#sub-del'); await pg.click('#confirm-ok'); await pg.waitForTimeout(600);
    ok('딸린 노트 삭제', (await pg.$$('#subs button')).length === 2);
    // 원래 노트를 휴지통 → 완전 삭제하면 딸린 노트도 지워진다
    await pg.click('#btn-more'); await pg.click('#btn-del'); await pg.click('#confirm-ok'); await pg.waitForTimeout(600);
    await pg.click('#view-chips button:last-child'); await pg.waitForTimeout(300);
    await pg.click('#list li[data-id]'); await pg.click('#confirm-alt'); await pg.waitForTimeout(300); await pg.click('#confirm-ok'); await pg.waitForTimeout(800);
    const left = await pg.evaluate(async () => { const d = await new Promise(r => { const q = indexedDB.open('cloudnote'); q.onsuccess = () => r(q.result); }); return new Promise(r => { const q = d.transaction('notes').objectStore('notes').getAll(); q.onsuccess = () => r(q.result.filter(n => !n.deleted).length); }); });
    ok('완전 삭제하면 딸린 노트도 삭제', left === 0);
  } else {
    ok('PC에는 녹음 버튼 없음', !(await pg.isVisible('#btn-rec')));
    // 다른 기기에서 동기화돼 온 것처럼 노트와 딸린 노트를 심는다
    await pg.evaluate(async () => {
      const d = await new Promise(r => { const q = indexedDB.open('cloudnote'); q.onsuccess = () => r(q.result); });
      const now = Date.now(), t = d.transaction(['notes'], 'readwrite'), s = t.objectStore('notes');
      s.put({ id: 'p1', title: '주간 회의', html: '<div>내 메모</div>', strokes: [], createdAt: now, updatedAt: now });
      s.put({ id: 's1', parent: 'p1', kind: 'transcript', title: '전사 12. 22. 오후 4:10', html: '<div>[00:01] 안녕하세요 회의를 시작하겠습니다 오늘 안건은 신제품 출시 일정입니다</div>', strokes: [], createdAt: now + 1, updatedAt: now + 1, rec: { id: 'r1', at: now, ms: 65000 } });
      await new Promise(r => { t.oncomplete = r; });
    });
    await pg.reload(); await pg.waitForTimeout(900);
    ok('PC 목록에 하나만', (await pg.$$('#list li[data-id]')).length === 1);
    ok('PC 딸린 노트 줄', (await pg.$$('#subs button')).length === 1);
    await pg.click('#subs button'); await pg.waitForTimeout(400);
    await pg.click('#sub-minutes'); await pg.waitForTimeout(1200);
    ok('PC에서 회의록 만들기', (await pg.$$('#subs button')).length === 2 && (await pg.innerText('#sub-text')).includes('결정 사항'));
  }
  ok(label + ' 콘솔 오류 없음: ' + errs.join(' | ').slice(0, 300), errs.length === 0);
  await ctx.close();
}
await b.close().catch(()=>{});
console.log(out.join('\n'));
