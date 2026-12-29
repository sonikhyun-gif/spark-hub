import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import crypto from 'crypto';
const { chromium } = createRequire(import.meta.url)('playwright');
// 「오류 신고」와 상한 검사. 가짜 PC 다리(__TAURI__)와 이 스크립트가 만든 시험용 CA·서버를 쓴다(실제 서버에는 닿지 않는다).
// 쓰는 법: app/ 을 정적 서버로 띄우고  node tools/regress/report.mjs http://127.0.0.1:포트/
const base = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), 'cn-report-'));
const ssl = (...a) => execFileSync('openssl', a, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
ssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'ca.key');
ssl('req', '-x509', '-new', '-key', 'ca.key', '-sha256', '-days', '2', '-subj', '/CN=test-ca', '-out', 'ca.pem');
const caDer = ssl('x509', '-in', 'ca.pem', '-outform', 'DER').toString('base64');

const out = [];
const ok = (name, cond) => out.push((cond ? 'PASS ' : 'FAIL ') + name);
const dev = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const got = [];          // 서버가 받은 신고
let online = true, n = 0;
async function native(cmd, args) {
  if (cmd === 'fix_key') { const j = dev.publicKey.export({ format: 'jwk' }); return Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')]).toString('base64'); }
  if (cmd === 'fix_sign') return crypto.sign('sha256', Buffer.from(args.data, 'base64'), { key: dev.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  if (cmd === 'fix_crash') return '';
  if (cmd === 'fix_info') return { os: 'Windows (시험)', machine: 'TEST-PC' };
  if (cmd === 'update_info') return { versionName: '9.9.9', samsung: false };
  if (cmd === 'update_check') return { update: false };
  if (cmd === 'http') {
    const q = args.req;
    if (!online) throw '연결할 수 없습니다.';
    if (q.url === 'https://update.sonic.pe.kr/api/fix/enroll') {
      const f = `r${++n}.csr`; writeFileSync(join(dir, f), JSON.parse(q.body).csr);
      ssl('x509', '-req', '-in', f, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '90', '-sha256', '-out', f + '.pem');
      return { status: 201, body: JSON.stringify({ cert: readFileSync(join(dir, f + '.pem'), 'utf8') }) };
    }
    if (q.url === 'https://fix.sonic.pe.kr/api/reports') { got.push({ raw: Buffer.from(q.bodyB64, 'base64').toString('utf8'), headers: q.headers }); return { status: 201, body: '{}' }; }
    throw '허용하지 않은 주소: ' + q.url;
  }
  throw '시험에 없는 기능: ' + cmd;
}
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : {});   // Spark 에서는 CHROME=/usr/bin/google-chrome
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.exposeFunction('__native', async (cmd, args) => { try { return { ok: await native(cmd, args || {}) }; } catch (e) { return { err: String(e) }; } });
await ctx.addInitScript(() => { window.__TAURI__ = { core: { invoke: async (cmd, args) => { const r = await window.__native(cmd, args); if ('err' in r) throw r.err; return r.ok; } } }; });
await ctx.route('**/fix-ca.json', r => r.fulfill({ json: { der: caDer } }));
const pg = await ctx.newPage();
const errs = []; pg.on('pageerror', e => errs.push(e.message));
const ready = () => pg.waitForFunction(() => document.documentElement.dataset.fix === 'done');
const queue = () => pg.evaluate(() => JSON.parse(localStorage.getItem('fix.queue') || '[]'));
await pg.goto(base); await ready();

// 노트를 하나 써 둔다. 이 글은 신고에 실리면 안 된다.
await pg.click('#btn-new'); await pg.fill('#title', '비밀회의제목'); await pg.click('#text'); await pg.keyboard.type('노트본문은나가면안됨'); await pg.waitForTimeout(700);
await pg.click('#rail [data-click=btn-settings]');
ok('설정에 오류 신고가 보임', await pg.isVisible('#btn-report'));
ok('설정 화면에 서버 주소가 없음', !/(update|fix)\.sonic/.test(await pg.innerHTML('#dlg-settings') + await pg.innerHTML('#dlg-report')));
await pg.click('#btn-report');
ok('신고 창이 열림', await pg.isVisible('#dlg-report'));
ok('적지 말라는 안내가 있음', (await pg.innerText('#dlg-report')).includes('이름, 전화번호, 노트 내용은 적지 마세요'));
await pg.click('#btn-report-send');
ok('빈 글은 보내지 않음', got.length === 0 && await pg.isVisible('#dlg-report'));
const typed = '동기화가 멈춰요. hong@example.com 에게 물어봄. C:\\Users\\hong\\Documents\\계약서.docx 와 /storage/emulated/0/Download/통화녹음.m4a 를 열었음';
await pg.fill('#report-text', typed);
const pre = await pg.innerText('#report-preview');
ok('함께 보내는 것이 같은 화면에 보임(버전, 기기, 상태, 최근 단추)', pre.includes('9.9.9') && pre.includes('TEST-PC') && pre.includes('저장 위치') && pre.includes('btn-report'));
ok('미리 보기에서도 경로와 메일이 지워져 있음', !pre.includes('hong') && !pre.includes('계약서') && pre.includes('[메일]') && pre.includes('[경로]'));
await pg.click('#btn-report-send'); await pg.waitForFunction(() => !document.querySelector('#dlg-report').open);
ok('서버가 받으면 「보냈습니다」', (await pg.innerText('#report-state')) === '보냈습니다.' && got.length === 1);
const r1 = JSON.parse(got[0]?.raw || '{}');
ok('직접 신고 형식(operation user-report, kind operation)', r1.operation === 'user-report' && r1.kind === 'operation' && r1.app === 'cloudnote-pc' && r1.version === '9.9.9');
ok('summary 는 300자 이하, detail 에 상태 요약', r1.summary?.length <= 301 && r1.summary.startsWith('동기화가 멈춰요') && r1.detail.includes('[상태]') && r1.detail.includes('노트 수: 1'));
ok('log 에 최근 동작 이름', /\d\d:\d\d:\d\d btn-settings/.test(r1.log) && r1.log.includes('btn-report'));
ok('이름·경로·파일 이름·메일이 실려 가지 않음', !/hong|계약서|통화녹음|Documents|storage|example\.com/.test(got[0].raw));
ok('노트 제목과 본문이 실려 가지 않음', !/비밀회의제목|노트본문은나가면안됨/.test(got[0].raw));
ok('보낸 것은 보관함에서 지워짐', (await queue()).length === 0);

// 연결이 안 될 때: 멈추지 않고 보관했다가 다음에 켤 때 보낸다
online = false;
await pg.click('#btn-report'); await pg.fill('#report-text', '연결이 없을 때 보낸 신고'); await pg.click('#btn-report-send');
await pg.waitForFunction(() => !document.querySelector('#dlg-report').open);
ok('연결 안 되면 「연결되면 보냅니다」', (await pg.innerText('#report-state')) === '연결되면 보냅니다.' && got.length === 1);
ok('못 보낸 신고는 보관됨', (await queue()).some(x => x.summary === '연결이 없을 때 보낸 신고'));
online = true;
await pg.reload(); await ready();
ok('다음에 켤 때 보내짐', got.length === 2 && JSON.parse(got[1].raw).summary === '연결이 없을 때 보낸 신고' && (await queue()).length === 0);

// 자동 기록도 경로를 지운다
online = false;
await pg.evaluate(() => { setTimeout(() => { throw new Error('파일을 못 엶 C:\\Users\\kim\\secret\\a.txt (kim@corp.co.kr)'); }, 0); }); await pg.waitForTimeout(300);
const auto = (await queue()).find(x => x.kind === 'crash');
ok('자동 기록에서도 경로와 메일을 지움', !!auto && !/kim|secret/.test(JSON.stringify(auto)) && auto.summary.includes('[경로]') && auto.summary.includes('[메일]'));

// 상한: 20건, 30일. 넘으면 오래된 것부터 지운다
await pg.evaluate(() => {
  const iso = ms => new Date(Date.now() - ms).toISOString();
  const q = [];
  for (let i = 0; i < 5; i++) q.push({ id: 'old' + i, time: iso(40 * 86400e3), kind: 'operation', operation: 'x', summary: '오래된 ' + i, detail: '', log: '' });
  for (let i = 0; i < 30; i++) q.push({ id: 'new' + i, time: iso((30 - i) * 60e3), kind: 'operation', operation: 'x', summary: '새 ' + i, detail: '', log: '' });
  localStorage.setItem('fix.queue', JSON.stringify(q));
});
await pg.click('#rail [data-click=btn-settings]'); await pg.click('#btn-report'); await pg.fill('#report-text', '상한 시험'); await pg.click('#btn-report-send');
await pg.waitForFunction(() => !document.querySelector('#dlg-report').open);
const q2 = await queue();
ok('못 보낸 신고는 20건까지, 30일 넘은 것은 지움', q2.length === 20 && !q2.some(x => x.id.startsWith('old')) && q2[0].id === 'new11' && q2[19].summary === '상한 시험');
await pg.click('#btn-report');
for (let i = 0; i < 45; i++) await pg.evaluate(() => document.querySelector('#btn-report-send').dispatchEvent(new MouseEvent('click', { bubbles: true })));
await pg.fill('#report-text', 'x');
const lines = (await pg.innerText('#report-preview')).split('[최근에 누른 단추]')[1].trim().split('\n');
ok('최근 동작은 30줄까지', lines.length === 30);
ok('화면 오류 없음', errs.filter(e => !e.includes('파일을 못 엶')).length === 0);
if (errs.length > 1) console.log(errs);
console.log(out.join('\n'));
await b.close();
process.exit(out.some(l => l.startsWith('FAIL')) ? 1 : 0);
