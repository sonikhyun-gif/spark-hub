// 클라우드 저장소 두 가지(Google Drive, SFTP)를 같은 모양으로 감싼다.
//   list()            -> [{ name, rev, ref, size }]  (size: 바이트 수)
//   getMany(items)    -> [text | null]
//   putMany([{ name, text, ref }]) -> [{ rev, ref }]
import { http, json, sftp, platform, google } from './bridge.js';
import { GOOGLE } from './oauth.js';
import { loadSettings, saveSettings } from './store.js';

const GAPI = 'https://www.googleapis.com';
const OAUTH = 'https://oauth2.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'CloudNote';
const form = o => ({ headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

function patchSettings(key, patch) {
  const s = loadSettings();
  s[key] = { ...s[key], ...patch };
  saveSettings(s);
  return s[key];
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// ---- Google Drive 로그인 ----
// 휴대폰: 기기의 Google 계정 (mode 'account'). PC: 브라우저 로그인 (mode 'pkce'). 그 밖에는 기기 코드 방식.
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const builtinClient = () => !!GOOGLE.clientId;
// 설정에 직접 넣은 값이 있으면 그것을, 없으면 앱에 든 값을 쓴다.
const client = d => d.clientId ? { id: d.clientId, secret: d.clientSecret || '' } : { id: GOOGLE.clientId, secret: GOOGLE.clientSecret };
export async function driveLoginMobile() {
  const account = await google.pick();
  await google.token(account);   // 처음이면 여기서 권한 동의 화면이 뜬다.
  return patchSettings('drive', { mode: 'account', account, refreshToken: null, accessToken: null, exp: 0, folderId: null });
}
export async function driveLoginPc(d) {
  const c = client(d);
  if (!c.id) throw new Error('Google 클라이언트 ID가 없습니다. 아래 "직접 넣기"에 값을 넣어 주세요.');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48))), state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const r = await google.loginPc({ clientId: c.id, scope: SCOPE, challenge, state });
  const t = await json({ method: 'POST', url: OAUTH + '/token', ...form({ client_id: c.id, client_secret: c.secret, code: r.code, code_verifier: verifier, redirect_uri: r.redirectUri, grant_type: 'authorization_code' }) });
  if (!t.refresh_token) throw new Error('Google이 계속 쓸 수 있는 권한을 주지 않았습니다. 다시 시도하세요.');
  return patchSettings('drive', { mode: 'pkce', account: null, refreshToken: t.refresh_token, accessToken: t.access_token, exp: Date.now() + t.expires_in * 1000, folderId: null });
}
export function driveConnected(d = loadSettings().drive || {}) { return d.mode === 'account' ? !!d.account : !!d.refreshToken; }
export function driveDisconnect() { return patchSettings('drive', { mode: null, account: null, refreshToken: null, accessToken: null, exp: 0, folderId: null }); }

export function driveBegin(d) {
  return json({ method: 'POST', url: OAUTH + '/device/code', ...form({ client_id: d.clientId, scope: SCOPE }) });
}
export async function drivePoll(d, start, signal) {
  let wait = (start.interval || 5) * 1000;
  const until = Date.now() + start.expires_in * 1000;
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, wait));
    if (signal.aborted) throw new Error('취소했습니다.');
    try {
      const t = await json({ method: 'POST', url: OAUTH + '/token', ...form({ client_id: d.clientId, client_secret: d.clientSecret, device_code: start.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
      return patchSettings('drive', { mode: 'device', account: null, refreshToken: t.refresh_token, accessToken: t.access_token, exp: Date.now() + t.expires_in * 1000, folderId: null });
    } catch (e) {
      const code = e.data?.error;
      if (code === 'slow_down') wait += 5000;
      else if (code !== 'authorization_pending') throw e;
    }
  }
  throw new Error('시간이 지나 코드가 만료됐습니다. 다시 시도하세요.');
}

function drive() {
  let d = loadSettings().drive || {};
  if (!driveConnected(d)) throw new Error('Google 계정을 먼저 연결하세요.');
  let fresh = false;
  async function token() {
    if (!fresh && d.accessToken && d.exp > Date.now() + 60000) return d.accessToken;
    let t;
    if (d.mode === 'account') t = { access_token: await google.token(d.account, fresh), expires_in: 1800 };
    else { const c = client(d); t = await json({ method: 'POST', url: OAUTH + '/token', ...form({ client_id: c.id, client_secret: c.secret, refresh_token: d.refreshToken, grant_type: 'refresh_token' }) }); }
    fresh = false;
    d = patchSettings('drive', { accessToken: t.access_token, exp: Date.now() + t.expires_in * 1000 });
    return d.accessToken;
  }
  async function api(method, path, extra = {}) {
    const go = async () => json({ method, url: GAPI + path, ...extra, headers: { Authorization: 'Bearer ' + await token(), ...extra.headers } });
    // 토큰이 도중에 못 쓰게 됐으면 한 번만 새로 받아 다시 해 본다.
    try { return await go(); } catch (e) { if (e.status !== 401) throw e; fresh = true; return go(); }
  }
  async function folder() {
    if (d.folderId) return d.folderId;
    const q = encodeURIComponent(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const found = await api('GET', `/drive/v3/files?q=${q}&orderBy=createdTime&fields=files(id)`);
    const id = found.files[0]?.id || (await api('POST', '/drive/v3/files?fields=id', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).id;
    d = patchSettings('drive', { folderId: id });
    return id;
  }
  return {
    async list() {
      const fid = await folder(), out = [];
      let page = '';
      do {
        const q = encodeURIComponent(`'${fid}' in parents and trashed=false`);
        const r = await api('GET', `/drive/v3/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,md5Checksum,size)${page && '&pageToken=' + page}`);
        for (const f of r.files) out.push({ name: f.name, rev: f.md5Checksum, ref: f.id, size: f.size == null ? null : +f.size });
        page = r.nextPageToken || '';
      } while (page);
      return out;
    },
    getMany(items) {
      return pool(items, 4, async it => {
        const r = await http({ method: 'GET', url: `${GAPI}/drive/v3/files/${it.ref}?alt=media`, headers: { Authorization: 'Bearer ' + await token() } });
        return r.status < 400 ? r.body : null;
      });
    },
    putMany(items) {
      return pool(items, 3, async it => {
        let r;
        if (it.ref) {
          r = await api('PATCH', `/upload/drive/v3/files/${it.ref}?uploadType=media&fields=id,md5Checksum`, { headers: { 'Content-Type': 'application/json' }, body: it.text });
        } else {
          const b = 'cloudnote' + Math.random().toString(36).slice(2);
          const meta = JSON.stringify({ name: it.name, parents: [await folder()] });
          const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${it.text}\r\n--${b}--`;
          r = await api('POST', '/upload/drive/v3/files?uploadType=multipart&fields=id,md5Checksum', { headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
        }
        return { rev: r.md5Checksum, ref: r.id };
      });
    },
  };
}

// ---- SFTP: 네이티브 쪽에서 한 번 접속해 여러 작업을 묶어 처리한다 ----
export async function sftpRun(cfg, ops) {
  if (platform === 'web') throw new Error('SFTP는 설치한 앱에서만 쓸 수 있습니다.');
  const r = await sftp({ host: cfg.host, port: +cfg.port || 22, user: cfg.user, password: cfg.password || '', key: cfg.key || '', fingerprint: cfg.fingerprint || '', dir: cfg.dir || 'cloudnote', ops });
  // 처음 접속한 서버의 지문을 기억해 두고, 다음부터 달라지면 네이티브 쪽에서 거부한다.
  if (!cfg.fingerprint && r.fingerprint) patchSettings('sftp', { fingerprint: r.fingerprint });
  return r.results;
}
function sftpBackend() {
  const cfg = () => loadSettings().sftp || {};
  const rev = f => f.mtime + ':' + f.size;
  return {
    async list() { return (await sftpRun(cfg(), [{ op: 'list' }]))[0].files.map(f => ({ name: f.name, rev: rev(f), ref: f.name, size: f.size })); },
    async getMany(items) { return items.length ? (await sftpRun(cfg(), items.map(i => ({ op: 'get', name: i.name })))).map(r => r.data ?? null) : []; },
    async putMany(items) { return items.length ? (await sftpRun(cfg(), items.map(i => ({ op: 'put', name: i.name, data: i.text })))).map((r, k) => ({ rev: rev(r), ref: items[k].name })) : []; },
  };
}

export function backend() {
  const kind = loadSettings().cloud;
  return kind === 'drive' ? drive() : kind === 'sftp' ? sftpBackend() : null;
}
