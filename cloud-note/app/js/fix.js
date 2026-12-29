// 오류 접수 (spark-fix 계약 v3). 설치한 앱에서만 동작한다.
// 기기마다 키 쌍을 만들고(비밀키는 Android Keystore·Windows CNG 밖으로 나가지 않는다) 인증서를 받아,
// 보관해 둔 오류를 다음 실행 때 서명해서 보낸다. 앱에는 CA 인증서(공개, fix-ca.json)만 들어 있다.
// 신고에는 노트 내용을 넣지 않는다(오류 문구와 코드 위치만). 경로와 메일 주소는 보관하기 전에 지운다.
// 사용자가 설정에서 직접 적어 보내는 「오류 신고」(operation: user-report)도 같은 길로 간다.
// 쌓아 두는 것의 상한: 못 보낸 신고 20건·30일, 최근 동작 30줄. 넘으면 오래된 것부터 지운다.
import { http, platform, fixKey, update } from './bridge.js';

const APP = platform === 'pc' ? 'cloudnote-pc' : 'cloudnote';
const ENROLL = 'https://update.sonic.pe.kr/api/fix/enroll';
const REPORT = 'https://fix.sonic.pe.kr/api/reports';
const K = { device: 'fix.device', cert: 'fix.cert', expires: 'fix.expires', queue: 'fix.queue' };
const MAX_QUEUE = 20, MAX_PER_RUN = 5, RENEW_MS = 30 * 86400e3;
const MAX_AGE = 30 * 86400e3, MAX_MARKS = 30, MAX_TEXT = 2000;

// ---------- 바이트·DER ----------
const te = new TextEncoder();
const b64 = u8 => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s.replace(/\s+/g, '')), c => c.charCodeAt(0));
const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function tlv(tag, ...parts) {
  const body = cat(...parts), n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return cat(Uint8Array.of(tag, ...len), body);
}
const seq = (...p) => tlv(0x30, ...p);
const oid = s => { const a = s.split('.').map(Number), o = [a[0] * 40 + a[1]]; for (const v of a.slice(2)) { const t = [v & 127]; for (let x = v >> 7; x; x >>= 7) t.unshift(x & 127 | 128); o.push(...t); } return tlv(6, Uint8Array.from(o)); };
const uint = u8 => { let i = 0; while (i < u8.length - 1 && !u8[i]) i++; const v = u8.subarray(i); return tlv(2, v[0] & 128 ? cat(Uint8Array.of(0), v) : v); };
const OID = { ec: '1.2.840.10045.2.1', p256: '1.2.840.10045.3.1.7', sha256: '1.2.840.10045.4.3.2', cn: '2.5.4.3', o: '2.5.4.10' };
// 한 항목을 읽는다: { tag, raw(머리 포함), val(내용) }
function read(buf, at = 0) {
  let p = at + 2, n = buf[at + 1];
  if (n & 128) { const k = n & 127; n = 0; for (let i = 0; i < k; i++) n = n * 256 + buf[p++]; }
  if (p + n > buf.length) throw new Error('DER');
  return { tag: buf[at], raw: buf.subarray(at, p + n), val: buf.subarray(p, p + n), end: p + n };
}
function kids(node) { const o = []; for (let p = 0; p < node.val.length;) { const c = read(node.val, p); o.push(c); p = c.end; } return o; }
// r‖s(P1363) <-> DER
const sigDer = p => seq(uint(p.subarray(0, p.length / 2)), uint(p.subarray(p.length / 2)));
function sigRaw(der, size) {
  const part = n => { let v = n.val; while (v.length > size && !v[0]) v = v.subarray(1); if (v.length > size) throw new Error('DER'); return cat(new Uint8Array(size - v.length), v); };
  const [r, s] = kids(read(der)); return cat(part(r), part(s));
}
const pem = (label, der) => `-----BEGIN ${label}-----\n${b64(der).replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END ${label}-----\n`;
const unpem = s => unb64(s.replace(/-----[^-]+-----/g, ''));
// 인증서에서 필요한 부분만 꺼낸다.
function cert(der) {
  const [tbs, , sig] = kids(read(der)), f = kids(tbs), i = f[0].tag === 0xa0 ? 1 : 0;
  const alg = kids(f[i + 1])[0].val, time = t => { const s = String.fromCharCode(...t.val), y = t.tag === 0x17 ? (+s.slice(0, 2) < 50 ? '20' : '19') + s : s; return Date.parse(`${y.slice(0, 4)}-${y.slice(4, 6)}-${y.slice(6, 8)}T${y.slice(8, 10)}:${y.slice(10, 12)}:${y.slice(12, 14)}Z`); };
  const [from, to] = kids(f[i + 3]).map(time), spki = f[i + 5], [algo, key] = kids(spki);
  return { tbs: tbs.raw, sig: sig.val.subarray(1), sha384: hex(alg).endsWith('040303'), issuer: f[i + 2].raw, subject: f[i + 4], from, to, spki: spki.raw, curve384: hex(kids(algo)[1].val) === '2b81040022', pub: key.val.subarray(1) };
}
const hasOrg = (subject, app) => kids(subject).some(set => kids(set).some(a => { const [t, v] = kids(a); return same(t.raw, oid(OID.o)) && new TextDecoder().decode(v.val) === app; }));

// ---------- 저장 ----------
const get = k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const put = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* 저장 못 하면 다음에 다시 */ } };
const queue = () => { try { return JSON.parse(get(K.queue) || '[]'); } catch { return []; } };
const fresh = r => !(Date.now() - Date.parse(r.time) > MAX_AGE);   // 시각을 못 읽으면 남긴다
const saveQueue = q => put(K.queue, JSON.stringify(q.filter(fresh).slice(-MAX_QUEUE)));

// ---------- 내용 가리기 · 최근 동작 ----------
// 경로, 파일 주소, 메일 주소를 지운다. 코드 위치(https://localhost/js/main.js:12)는 남긴다.
export function scrub(s) {
  return String(s ?? '')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[메일]')
    .replace(/\b(content|file):\/\/[^\s"'<>)]+/gi, '[경로]')
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>|*?]*/g, '[경로]')
    .replace(/\\\\[^\s"'<>|*?]+/g, '[경로]')
    .replace(/(^|[^\w/.:])\/(storage|sdcard|data|mnt|home|Users|private|var)\/[^\s"'<>)]*/g, '$1[경로]');
}
// 최근에 한 동작의 이름(단추 id 같은 것)만 시각과 함께 남긴다. 내용은 남기지 않는다. 메모리에만 있고 앱을 끄면 사라진다.
const marks = [];
export function mark(name) {
  marks.push(new Date().toTimeString().slice(0, 8) + ' ' + String(name).slice(0, 40));
  if (marks.length > MAX_MARKS) marks.splice(0, marks.length - MAX_MARKS);
}
const recent = () => marks.join('\n');
addEventListener('click', ev => { const b = ev.target?.closest?.('button[id],[data-click]'); if (b) mark(b.id || b.dataset.click); }, true);

// ---------- 오류 기록 ----------
let info = { version: '', os: '', machine: '' }, noted = 0;
const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
function isoNow() {
  const d = new Date(), z = -d.getTimezoneOffset(), p = n => String(Math.abs(n)).padStart(2, '0');
  return new Date(d.getTime() + z * 60000).toISOString().slice(0, 19) + (z < 0 ? '-' : '+') + p(Math.trunc(z / 60)) + ':' + p(z % 60);
}
// 오류 하나를 보관한다. kind: 'crash'(예상 못 한 오류) | 'operation'(하던 작업 실패)
export function noteError(kind, operation, summary, detail = '') {
  if (!fixKey || noted >= MAX_PER_RUN) return;
  summary = cut(scrub(summary), 200).trim();
  if (!summary) return;
  const q = queue();
  if (q.some(r => r.summary === summary && r.operation === operation)) return;   // 같은 오류는 한 번만
  noted++;
  q.push({ id: crypto.randomUUID(), app: APP, version: info.version, os: info.os, machine: info.machine, time: isoNow(), kind, operation, summary, detail: cut(scrub(detail), 8000), log: recent() });
  saveQueue(q);
}
// 사용자가 직접 보내는 신고. state 는 화면이 주는 상태 요약(설정의 켜짐·꺼짐 정도)이다.
// 보낼 것을 그대로 만들어 돌려주므로, 보내기 전에 같은 것을 화면에 보여 줄 수 있다.
export function userReportDraft(text, state = '') {
  const t = cut(scrub(text).trim(), MAX_TEXT);
  return { id: crypto.randomUUID(), app: APP, version: info.version, os: info.os, machine: info.machine, time: isoNow(), kind: 'operation', operation: 'user-report',
    summary: cut(t.replace(/\s+/g, ' '), 300), detail: cut(t + (state ? '\n\n[상태]\n' + scrub(state) : ''), 8000), log: recent() };
}
// 돌려주는 값: 'sent'(서버가 받았다고 답함) | 'queued'(보관해 두었고 연결되면 보냄)
export async function userReport(text, state = '') {
  if (!fixKey) throw new Error('설치한 앱에서만 보낼 수 있습니다.');
  const r = userReportDraft(text, state);
  if (!r.summary) throw new Error('내용을 적어 주세요.');
  saveQueue([...queue(), r]);
  try {
    if (!ca || !pub) return 'queued';
    await ensureCert();
    let st = await send(r);
    if (st === 401) { await ensureCert(true); st = await send(r); }
    if (st !== 200 && st !== 201) return 'queued';
    saveQueue(queue().filter(x => x.id !== r.id));
    return 'sent';
  } catch { return 'queued'; }
}
// 보관해 둔 것을 지금 보낸다(보통은 다음에 앱을 켤 때 보낸다). 등록이 끝난 뒤에만 된다.
export const fixFlush = () => (ca && pub ? flush() : Promise.resolve()).catch(() => {});
export const reportError = (operation, e) => noteError('operation', operation, e?.message || String(e), e?.stack || '');
if (fixKey) {
  addEventListener('error', ev => noteError('crash', 'script', ev.message || String(ev.error), ev.error?.stack || `${ev.filename || ''}:${ev.lineno || 0}`));
  addEventListener('unhandledrejection', ev => { const r = ev.reason; noteError('crash', 'promise', r?.message || String(r), r?.stack || ''); });
}

// ---------- 등록 ----------
let ca = null, pub = null;
const sign = async bytes => unb64(await fixKey.sign(b64(bytes)));   // SHA-256 + ECDSA P-256, r‖s 64바이트
async function checkCert(certPem) {
  const c = cert(unpem(certPem)), now = Date.now();
  if (!same(c.issuer, ca.subject.raw)) throw new Error('issuer');
  const key = await crypto.subtle.importKey('spki', ca.spki, { name: 'ECDSA', namedCurve: ca.curve384 ? 'P-384' : 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: c.sha384 ? 'SHA-384' : 'SHA-256' }, key, sigRaw(c.sig, ca.curve384 ? 48 : 32), c.tbs);
  if (!ok) throw new Error('signature');
  if (!same(c.pub, pub)) throw new Error('key');
  if (!hasOrg(c.subject, APP)) throw new Error('app');
  if (!(c.from - 300e3 <= now && now < c.to)) throw new Error('expired');
  return c;
}
async function enroll(retry = true) {
  let device = get(K.device);
  if (!device) put(K.device, device = crypto.randomUUID());
  const name = seq(tlv(0x31, seq(oid(OID.cn), tlv(0x0c, te.encode(device)))), tlv(0x31, seq(oid(OID.o), tlv(0x0c, te.encode(APP)))));
  const spki = seq(seq(oid(OID.ec), oid(OID.p256)), tlv(3, Uint8Array.of(0), pub));
  const cri = seq(tlv(2, Uint8Array.of(0)), name, spki, Uint8Array.of(0xa0, 0));
  const csr = seq(cri, seq(oid(OID.sha256)), tlv(3, Uint8Array.of(0), sigDer(await sign(cri))));
  const r = await http({ method: 'POST', url: ENROLL, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: APP, csr: pem('CERTIFICATE REQUEST', csr), machine: info.machine, version: info.version }) });
  if (r.status === 409 && retry) {   // 이 장치 id가 다른 키로 등록돼 있다: 장치 id와 키를 새로 만든다
    put(K.device, ''); pub = unb64(await fixKey.pub(true));
    return enroll(false);
  }
  if (r.status !== 201) throw new Error('enroll ' + r.status);
  const certPem = JSON.parse(r.body).cert, c = await checkCert(certPem);
  put(K.cert, certPem); put(K.expires, String(c.to));
}
async function ensureCert(force = false) {
  const have = get(K.cert);
  if (have && !force && +get(K.expires) - Date.now() > RENEW_MS) {
    try { await checkCert(have); return; } catch { /* 키나 CA가 바뀌었으면 다시 받는다 */ }
  }
  try { await enroll(); } catch (e) { if (!have || force) throw e; await checkCert(have); }   // 갱신에 실패해도 남은 기간에는 쓴다
}

// ---------- 신고 ----------
async function send(report) {
  const body = te.encode(JSON.stringify(report));
  const ts = String(Math.floor(Date.now() / 1000)), nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', body)));
  const sig = await sign(te.encode(`${APP}\n${ts}\n${nonce}\n${hash}`));
  const r = await http({ method: 'POST', url: REPORT, bodyB64: b64(body), headers: {
    'Content-Type': 'application/json', 'X-Fix-App': APP, 'X-Fix-Time': ts, 'X-Fix-Nonce': nonce,
    'X-Fix-Cert': b64(unpem(get(K.cert))), 'X-Fix-Signature': b64(sig) } });
  return r.status;
}
async function flush() {
  let renewed = false;
  for (const r of queue()) {
    const report = { ...r, app: APP, version: r.version || info.version, os: r.os || info.os, machine: r.machine || info.machine };
    let st = await send(report);
    if (st === 401 && !renewed) { renewed = true; await ensureCert(true); st = await send(report); }   // 인증서 문제면 다시 등록해 한 번 더
    if (![200, 201, 400, 413].includes(st)) return;   // 그 밖에는 보관해 두고 다음 실행 때 다시 보낸다
    saveQueue(queue().filter(x => x.id !== r.id));
  }
}

// 앱을 켤 때 한 번 부른다. 실패해도 앱 사용을 막지 않고 조용히 넘어간다.
export async function fixStart() {
  if (!fixKey || !crypto?.subtle) return;
  try {
    try { const i = await fixKey.info(); info = { version: (await update.info()).versionName || '', os: i.os || '', machine: i.machine || '' }; } catch { /* 모르면 비워 둔다 */ }
    try { const crash = await fixKey.crash(); if (crash) noteError('crash', 'native', crash.split('\n')[0], crash); } catch { /* 없음 */ }
    const res = await fetch('fix-ca.json', { cache: 'no-store' }).catch(() => null);
    const der = res?.ok ? (await res.json()).der : '';
    if (!der) return;   // CA 인증서 없이 빌드한 앱은 보관만 한다
    const c = cert(unb64(der)); ca = { subject: c.subject, spki: c.spki, curve384: c.curve384 };
    pub = unb64(await fixKey.pub(false));
    await ensureCert();
    await flush();
  } catch (e) { if (globalThis.__fixDebug) console.warn('fix', e); }   // 다음 실행 때 다시
  finally { document.documentElement.dataset.fix = 'done'; }   // 시험에서 끝났는지 볼 때 쓴다
}
