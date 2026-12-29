// PC(Tauri)와 모바일(Capacitor)의 네이티브 기능을 같은 모양으로 부른다.
// 브라우저에서는 http만 fetch로 대신하고 SFTP는 쓸 수 없다.
const tauri = window.__TAURI__?.core;
const cap = window.Capacitor?.isNativePlatform?.() ? window.Capacitor : null;
export const platform = tauri ? 'pc' : cap ? 'mobile' : 'web';

function call(cmd, req) {
  if (tauri) return tauri.invoke(cmd, { req });
  if (cap) return cap.nativePromise('CloudBridge', cmd, req);
  return Promise.reject(new Error('이 기능은 앱에서만 쓸 수 있습니다.'));
}
const msg = e => new Error(typeof e === 'string' ? e : e?.message || String(e));

// { method, url, headers, body | bodyB64 } -> { status, body }
export async function http(req) {
  if (platform === 'web') {
    const body = req.bodyB64 ? Uint8Array.from(atob(req.bodyB64), c => c.charCodeAt(0)) : req.body;
    const r = await fetch(req.url, { method: req.method || 'GET', headers: req.headers, body });
    return { status: r.status, body: await r.text() };
  }
  try { return await call('http', { method: 'GET', headers: {}, ...req }); } catch (e) { throw msg(e); }
}
// { host, port, user, password, key, fingerprint, dir, ops:[{op,name,data}] } -> { fingerprint, results:[] }
export async function sftp(req) {
  try { return await call('sftp', req); } catch (e) { throw msg(e); }
}
export function openUrl(url) {
  if (tauri) return tauri.invoke('open_url', { url });
  window.open(url, '_blank');
}
export async function json(req) {
  const r = await http(req);
  let data = null;
  try { data = r.body ? JSON.parse(r.body) : null; } catch { /* 본문이 JSON이 아님 */ }
  if (r.status >= 400) {
    const e = new Error(data?.error_description || data?.error?.message || (typeof data?.error === 'string' && data.error) || data?.message || `HTTP ${r.status}`);
    e.status = r.status; e.data = data;
    throw e;
  }
  return data;
}

// 앱 스스로 업데이트 (설치한 앱에서만). check() -> { update, versionName, notes, ... }
// PC는 install()이 설치 프로그램을 띄우고 앱을 끝낸다. 보안 설정 열기는 Android에만 있다.
const upd = cmd => (tauri ? tauri.invoke('update_' + cmd) : cap.nativePromise('AppUpdate', cmd, {})).catch(e => { throw msg(e); });
export const update = tauri || cap ? {
  info: () => upd('info'),
  check: () => upd('check'),
  install: () => upd('install'),
  openSecuritySettings: () => cap ? upd('openSecuritySettings') : Promise.resolve(),
  openInstallSources: () => cap ? upd('openInstallSources') : Promise.resolve(),
  biometric: cap ? () => upd('biometric') : null,   // 지문·얼굴 확인 (Android)
} : null;

// 파일을 기기의 다운로드 폴더에 저장한다. data는 data: 주소. 저장한 위치(또는 이름)를 돌려준다.
export async function saveFile(name, data) {
  const [head, b64] = data.split(','), mime = head.slice(5).split(';')[0] || 'application/octet-stream';
  try {
    if (tauri) return (await tauri.invoke('save_file', { name, b64 }));
    if (cap) return (await cap.nativePromise('AppUpdate', 'saveFile', { name, b64, mime })).path;
  } catch (e) { throw msg(e); }
  const a = document.createElement('a'); a.href = data; a.download = name; a.click();
  return name;
}
// 휴대폰은 웹 화면의 인쇄 명령이 없어 네이티브 인쇄 창을 부른다.
export const nativePrint = title => cap.nativePromise('AppUpdate', 'print', { title }).catch(e => { throw msg(e); });

// Google 로그인. PC는 브라우저로 로그인해 승인 코드를 받고, 휴대폰은 기기에 있는 Google 계정을 쓴다.
const gcall = (cmd, req) => cap.nativePromise('GoogleAuth', cmd, req).catch(e => { throw msg(e); });
export const google = {
  loginPc: req => tauri.invoke('google_login', { req }).catch(e => { throw msg(e); }),
  pick: () => gcall('pick', {}).then(r => r.account),
  token: (account, fresh = false) => gcall('token', { account, fresh }).then(r => r.token),
};

// 손글씨 인식 (설치한 앱에서만). lines: [[ [x,y,x,y,…], … ], …] -> 줄마다 읽은 글자
export const inkText = tauri ? {
  ready: lang => tauri.invoke('ink_ready', { lang }),
  recognize: (lang, lines) => tauri.invoke('ink_recognize', { req: { lang, lines } }).catch(e => { throw msg(e); }),
} : cap ? {
  ready: lang => cap.nativePromise('InkText', 'ready', { lang }).then(r => r.ready),
  recognize: (lang, lines) => cap.nativePromise('InkText', 'recognize', { lang, lines }).then(r => r.texts).catch(e => { throw msg(e); }),
} : null;

// 휴대폰 안의 AI(Gemini Nano, ML Kit). 글을 기기 밖으로 보내지 않는다. 지원하는 Android 기기에서만 있다.
const pcall = (cmd, req = {}) => cap.nativePromise('PhoneAi', cmd, req);
export const phoneAi = cap ? {
  status: () => pcall('status').then(r => r.status).catch(() => 'unavailable'),
  download: () => pcall('download').catch(() => {}),
  generate: prompt => pcall('generate', { prompt }).then(r => r.text).catch(e => { throw msg(e); }),
} : null;
// 녹음과 받아쓰기 (Android). 녹음은 화면과 따로 도는 서비스가 하고, 화면은 poll 로 상태와 새 문장을 읽어 간다.
const rcall = (cmd, req = {}) => cap.nativePromise('Recorder', cmd, req).catch(e => { throw msg(e); });
export const recorder = cap ? {
  start: req => rcall('start', req),                       // { id, noteId, subId, lang }
  poll: from => rcall('poll', { from }),                   // { running, ms, silenced, engine, note, partial, segs }
  stop: () => rcall('stop'),
  pending: () => rcall('pending').then(r => r.list || []), // 끝났지만 아직 노트에 옮기지 않은 녹음
  ack: id => rcall('ack', { id }),
  file: id => rcall('file', { id }).then(r => r.exists ? { ...r, url: cap.convertFileSrc(r.path) } : null),
  read: (id, offset, len) => rcall('read', { id, offset, len }).then(r => r.b64),   // 녹음 파일의 한 부분(base64)
  share: (id, title) => rcall('share', { id, title }),
  remove: id => rcall('remove', { id }),
  // 저장된 녹음을 폰 안에서 다시 받아쓴다. 원본 파일은 읽기만 한다.
  transcribe: (id, lang) => rcall('transcribe', { id, lang }),
  tpoll: from => rcall('tpoll', { from }),
  tcancel: () => rcall('tcancel', {}),
  // 화면을 떠난 뒤에도 클라우드에 올리기를 마칠 때까지 앱을 살려 둔다.
  autoHold: on => rcall('autoHold', { on }).catch(() => {}),
  hold: () => rcall('hold', {}).catch(() => {}),
  release: () => rcall('release', {}).catch(() => {}),
  check: lang => rcall('check', { lang }).then(r => r.text),   // 이 폰에서 쓸 수 있는 받아쓰기를 살핀 결과(글)
} : null;
// 글을 다른 앱(Claude, Gemini, ChatGPT 등)으로 넘긴다. 휴대폰은 공유 창을 띄우고, 그 밖은 복사해 둔다. 'shared' | 'copied'
export async function shareText(title, text) {
  if (cap) { try { await pcall('share', { title, text }); return 'shared'; } catch (e) { throw msg(e); } }
  if (navigator.share) { try { await navigator.share({ title, text }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'shared'; } }
  await navigator.clipboard.writeText(text);
  return 'copied';
}

// 비밀값을 기기의 보안 저장소 키로 암호화한다 (Android Keystore, Windows DPAPI). 브라우저에는 없다.
export const secret = tauri ? {
  seal: text => tauri.invoke('secret_seal', { text }).catch(e => { throw msg(e); }),
  open: data => tauri.invoke('secret_open', { data }).catch(e => { throw msg(e); }),
} : cap ? {
  seal: text => cap.nativePromise('CloudBridge', 'seal', { text }).then(r => r.data).catch(e => { throw msg(e); }),
  open: data => cap.nativePromise('CloudBridge', 'open', { data }).then(r => r.text).catch(e => { throw msg(e); }),
} : null;

// 오류 접수용 기기 키 (Android Keystore, Windows CNG). 비밀키는 꺼낼 수 없고 서명만 시킨다. 값은 모두 base64.
export const fixKey = tauri ? {
  pub: reset => tauri.invoke('fix_key', { reset: !!reset }),            // 공개키 65바이트(04‖X‖Y). 없으면 만든다
  sign: data => tauri.invoke('fix_sign', { data }),                     // SHA-256 + ECDSA 서명, r‖s 64바이트
  crash: () => tauri.invoke('fix_crash'),                               // 지난 실행이 죽으며 남긴 기록(읽으면 지운다)
  info: () => tauri.invoke('fix_info'),                                 // { os, machine }
} : cap ? {
  pub: reset => cap.nativePromise('Fix', 'key', { reset: !!reset }).then(r => r.pub),
  sign: data => cap.nativePromise('Fix', 'sign', { data }).then(r => r.sig),
  crash: () => cap.nativePromise('Fix', 'crash', {}).then(r => r.text),
  info: () => cap.nativePromise('Fix', 'info', {}),
} : null;
