import { createRequire } from 'module';
const { chromium } = createRequire(import.meta.url)('playwright');
// 녹음 중 AI 제안 검사. 가짜 녹음기와 가짜 AI로 화면 쪽만 본다.
// 쓰는 법: app/ 을 정적 서버로 띄우고  node tools/regress/tips.mjs http://127.0.0.1:포트/
const base = process.argv[2];
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const fake = on => {
  const R = { running: false, segs: [], partial: '', t0: 0, pend: [], add: 0, cur: null, gen: 0 };
  window.__R = R;
  window.Capacitor = { isNativePlatform: () => true, convertFileSrc: p => 'file-src:' + p, nativePromise: async (plugin, cmd, req) => {
    if (plugin === 'Recorder') {
      if (cmd === 'start') { R.running = true; R.cur = { ...req }; R.segs = []; R.t0 = Date.now(); return {}; }
      if (cmd === 'poll') return R.running ? { running: true, id: R.cur.id, noteId: R.cur.noteId, subId: R.cur.subId, ms: Date.now() - R.t0 + R.add, silenced: false, engine: 'advanced', note: '', error: '', partial: '', segs: R.segs.slice(req.from) } : { running: false, error: '' };
      if (cmd === 'stop') { if (R.running) { R.running = false; R.pend.push({ id: R.cur.id, noteId: R.cur.noteId, subId: R.cur.subId, at: R.t0, ms: 65000, segs: R.segs.slice() }); } return {}; }
      if (cmd === 'pending') return { list: R.pend.slice() };
      if (cmd === 'ack') { R.pend = R.pend.filter(p => p.id !== req.id); return {}; }
      if (cmd === 'file') return { exists: !R.running, path: '/x/' + req.id + '.m4a', size: 10 };
      return {};
    }
    if (plugin === 'PhoneAi') { if (cmd === 'status') return { status: 'available' }; R.gen++; return { text: '폰 AI 답' }; }
    if (plugin === 'CloudBridge' && cmd === 'http') { const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body }); return { status: r.status, body: await r.text() }; }
    throw new Error('no ' + plugin + '.' + cmd);
  } };
  if (!localStorage.getItem('cloudnote-settings')) localStorage.setItem('cloudnote-settings', JSON.stringify({ ai: { url: location.origin + '/fakeai', token: 'tok' }, ...(on ? {} : { recTips: false }) }));
};
const out = [];
const ok = (name, cond) => { out.push((cond ? 'PASS ' : 'FAIL ') + name); };
process.on('uncaughtException', e => { console.log(out.join('\n')); console.log(String(e).slice(0, 600)); process.exit(1); });
const talk = (t, x) => ({ t, x: x.repeat(16) });
for (const on of [true, false]) {
  const ctx = await b.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 1 });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errs.push(m.text()); });
  const asks = []; let mode = 'tips';
  await pg.route('**/fakeai/v1/ask', async r => {
    const q = JSON.parse(r.request().postData()); asks.push(q);
    if (q.system.includes('회의록')) return r.fulfill({ json: { text: '## 요약\n- 요약 줄\n## 논의 내용\n- 없음\n## 결정 사항\n- 없음\n## 할 일\n- 없음' } });
    if (mode === 'fail') return r.fulfill({ status: 500, json: { error: '서버 오류' } });
    if (mode === 'none') return r.fulfill({ json: { text: '흐름: 출시 일정 이야기가 이어졌다.' } });
    const n = asks.filter(a => !a.system.includes('회의록')).length;
    await r.fulfill({ json: { text: n === 1 ? '흐름: 신제품 출시 일정을 논의하고 있다.\n아이디어: 출시 전에 <b>시범 고객</b> 세 곳에 먼저 써 보게 하면 어떨까요\n질문: 3월 둘째 주 출시면 견적은 언제까지 확정돼야 하나요?' : '흐름: 주제가 예산으로 넘어갔다.\n- **질문**: 예산이 줄면 어떤 기능부터 뺄지 기준이 있나요?\n아이디어: 없음' } });
  });
  await pg.addInitScript(fake, on);
  await pg.goto(base); await pg.waitForTimeout(800);
  await pg.click('#btn-new'); await pg.fill('#title', '주간 회의'); await pg.click('#text'); await pg.keyboard.type('내가 적는 메모');
  await pg.click('#btn-rec'); await pg.waitForTimeout(900);
  // 말이 조금뿐이면 묻지 않는다
  await pg.evaluate(() => { __R.add = 70000; __R.segs.push({ t: 1000, x: '안녕하세요' }); }); await pg.waitForTimeout(1600);
  ok((on ? '켬' : '끔') + ': 말이 적으면 묻지 않음', asks.length === 0);
  await pg.evaluate(t => { __R.segs.push(...t); }, [talk(9000, '오늘 안건은 신제품 출시 일정입니다 '), talk(30000, '삼월 둘째 주에 출시하는 것으로 하고 견적은 김 과장이 받습니다 ')]);
  await pg.waitForTimeout(1800);
  if (!on) {
    ok('끔: AI에 묻지 않음', asks.length === 0);
    ok('끔: 본문 그대로', (await pg.innerText('#text')).trim() === '내가 적는 메모');
    ok('끔 콘솔 오류 없음: ' + errs.join(' | ').slice(0, 300), errs.length === 0);
    await ctx.close(); continue;
  }
  ok('AI에 새로 들은 내용과 메모를 넘김', asks.length === 1 && asks[0].prompt.includes('[새로 들은 내용]') && asks[0].prompt.includes('[00:09] 오늘 안건은') && asks[0].prompt.includes('[노트 제목] 주간 회의') && asks[0].prompt.includes('내가 적는 메모'));
  ok('폰 AI가 아니라 Spark의 Claude로', await pg.evaluate(() => __R.gen === 0));
  let main = await pg.innerText('#text');
  ok('제안이 본문에 적힘', main.includes('AI 제안 · ') && main.includes('아이디어 [01:1') && main.includes('시범 고객') && main.includes('질문 [01:1') && main.startsWith('내가 적는 메모'));
  ok('AI 답의 태그는 글자로만', await pg.evaluate(() => document.querySelector('#text blockquote').innerHTML.includes('&lt;b&gt;시범 고객')));
  ok('전사 칸에는 제안이 없음', !(await pg.innerText('#sub-text')).includes('시범 고객'));
  ok('알림으로도 보임', await pg.isVisible('#toast') && (await pg.innerText('#toast')).includes('질문: 3월 둘째 주'));
  // 제안 칸 아래에 이어서 쓸 수 있다
  await pg.click('#text'); await pg.keyboard.press('Control+End'); await pg.keyboard.type('제안 아래 메모');
  // 1분이 안 지나면 다시 묻지 않는다
  await pg.evaluate(t => { __R.segs.push(...t); }, [talk(80000, '그런데 예산이 이번 분기에 이십 퍼센트 줄어듭니다 '), talk(95000, '어디에서 줄일지 정해야 합니다 ')]);
  await pg.waitForTimeout(1600);
  ok('1분 안에는 다시 묻지 않음', asks.length === 1);
  // 상황이 바뀌면 이어서 제안한다. 지난 흐름과 이미 한 제안을 함께 보내고, 이미 보낸 전사는 다시 보내지 않는다
  await pg.evaluate(() => { __R.add += 61000; }); await pg.waitForTimeout(1800);
  ok('1분 뒤 새 내용만 다시 물음', asks.length === 2 && asks[1].prompt.includes('[지금까지 흐름] 신제품 출시 일정을 논의하고 있다.') && asks[1].prompt.includes('- 질문: 3월 둘째 주') && asks[1].prompt.includes('예산이 이번 분기에') && !asks[1].prompt.includes('오늘 안건은'));
  main = await pg.innerText('#text');
  ok('새 제안이 같은 칸에 덧붙음', await pg.evaluate(() => document.querySelectorAll('#text blockquote').length === 1 && document.querySelectorAll('#text blockquote > div').length === 4) && main.includes('어떤 기능부터 뺄지'));
  ok('"없음"은 적지 않음', !main.includes('없음'));
  ok('내가 쓴 글은 그대로', main.includes('내가 적는 메모') && main.includes('제안 아래 메모') && main.indexOf('제안 아래 메모') > main.indexOf('어떤 기능부터'));
  // 덧붙일 것이 없으면 아무것도 적지 않는다
  mode = 'none';
  await pg.evaluate(t => { __R.add += 61000; __R.segs.push(...t); }, [talk(150000, '출시 일정은 아까 말한 대로 갑니다 ')]);
  await pg.waitForTimeout(1800);
  ok('덧붙일 것이 없으면 적지 않음', asks.length === 3 && await pg.evaluate(() => document.querySelectorAll('#text blockquote > div').length === 4));
  // 목록으로 나가 있어도(노트가 닫혀 있어도) 노트에 적힌다
  mode = 'tips';
  await pg.click('#btn-back'); await pg.waitForTimeout(500);
  await pg.click('#btn-new'); await pg.fill('#title', '다른 노트'); await pg.waitForTimeout(900);
  await pg.evaluate(t => { __R.add += 61000; __R.segs.push(...t); }, [talk(200000, '마지막으로 일정표를 다음 주에 공유하겠습니다 ')]);
  await pg.waitForTimeout(2200);
  ok('다른 노트를 보는 중에도 물음', asks.length === 4);
  ok('보고 있는 다른 노트에는 안 적힘', !(await pg.innerText('#text')).includes('AI 제안'));
  // AI가 안 되면 한 번만 알리고 녹음은 계속
  mode = 'fail';
  await pg.evaluate(t => { __R.add += 61000; __R.segs.push(...t); }, [talk(260000, '다음 회의는 다음 주 수요일입니다 ')]);
  await pg.waitForTimeout(1800);
  ok('실패하면 알리고 녹음은 계속', (await pg.innerText('#toast')).includes('AI 제안을 받지 못했습니다') && await pg.isVisible('#rec-bar'));
  await pg.evaluate(() => { __R.add += 61000; }); await pg.waitForTimeout(1600);
  ok('실패 뒤에는 간격을 늘림', asks.length === 5);
  mode = 'tips';
  await pg.click('#rec-stop'); await pg.waitForTimeout(1500);
  await pg.click('#btn-back'); await pg.waitForTimeout(400);
  await pg.click('#list li[data-id] >> text=주간 회의'); await pg.waitForTimeout(600);
  main = await pg.innerText('#text');
  ok('닫혀 있던 노트에도 제안이 저장됨', await pg.evaluate(() => document.querySelectorAll('#text blockquote').length === 1 && document.querySelectorAll('#text blockquote > div').length === 5) && main.includes('제안 아래 메모'));
  ok('딸린 노트는 전사와 회의록뿐', (await pg.$$('#subs button')).length === 2);
  await pg.screenshot({ path: process.argv[3] || '/tmp/tips-phone.png' });
  await pg.reload(); await pg.waitForTimeout(900);
  await pg.click('#list li[data-id] >> text=주간 회의'); await pg.waitForTimeout(500);
  ok('다시 켜도 제안이 남음', (await pg.innerText('#text')).includes('어떤 기능부터 뺄지'));
  ok('켬 콘솔 오류 없음: ' + errs.join(' | ').slice(0, 300), errs.length === 0);
  await ctx.close();
}
await b.close().catch(() => {});
console.log(out.join('\n'));
if (out.some(l => l.startsWith('FAIL'))) process.exit(1);
