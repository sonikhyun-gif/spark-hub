// 클라우드 저장소 두 가지(Google Drive, SFTP)를 같은 모양으로 감싼다.
//   list()            -> [{ name, rev, ref }]
//   getMany(items)    -> [text | null]
//   putMany([{ name, text, ref }]) -> [{ rev, ref }]
import { http, json, sftp, platform } from './bridge.js';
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

// ---- Google Drive: 기기 코드 방식 로그인 (PC·모바일 모두 같은 절차) ----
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
      return patchSettings('drive', { refreshToken: t.refresh_token, accessToken: t.access_token, exp: Date.now() + t.expires_in * 1000, folderId: null });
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
  if (!d.refreshToken) throw new Error('Google 계정을 먼저 연결하세요.');
  async function token() {
    if (d.accessToken && d.exp > Date.now() + 60000) return d.accessToken;
    const t = await json({ method: 'POST', url: OAUTH + '/token', ...form({ client_id: d.clientId, client_secret: d.clientSecret, refresh_token: d.refreshToken, grant_type: 'refresh_token' }) });
    d = patchSettings('drive', { accessToken: t.access_token, exp: Date.now() + t.expires_in * 1000 });
    return d.accessToken;
  }
  async function api(method, path, extra = {}) {
    return json({ method, url: GAPI + path, ...extra, headers: { Authorization: 'Bearer ' + await token(), ...extra.headers } });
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
        const r = await api('GET', `/drive/v3/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,md5Checksum)${page && '&pageToken=' + page}`);
        for (const f of r.files) out.push({ name: f.name, rev: f.md5Checksum, ref: f.id });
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
    async list() { return (await sftpRun(cfg(), [{ op: 'list' }]))[0].files.map(f => ({ name: f.name, rev: rev(f), ref: f.name })); },
    async getMany(items) { return items.length ? (await sftpRun(cfg(), items.map(i => ({ op: 'get', name: i.name })))).map(r => r.data ?? null) : []; },
    async putMany(items) { return items.length ? (await sftpRun(cfg(), items.map(i => ({ op: 'put', name: i.name, data: i.text })))).map((r, k) => ({ rev: rev(r), ref: items[k].name })) : []; },
  };
}

export function backend() {
  const kind = loadSettings().cloud;
  return kind === 'drive' ? drive() : kind === 'sftp' ? sftpBackend() : null;
}
