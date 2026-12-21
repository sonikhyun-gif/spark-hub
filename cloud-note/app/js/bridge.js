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
