#!/usr/bin/env python3
"""오류 접수(계약 v3) 시험. spark-fix 서버 코드를 시험용 DB·포트로 따로 띄워서 쓴다(dev CA, dev·prod DB 는 건드리지 않는다).
화면 코드(app/js/fix.js)를 브라우저에서 돌리고, 기기 키(네이티브 부분)는 이 스크립트가 대신한다."""
import base64, json, os, sqlite3, subprocess, sys, tempfile, time, urllib.request, urllib.error
from pathlib import Path
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / 'app'
FIX = Path.home() / 'workspace/spark-fix'
PUB, WEB = 28392, 28350
DEV = f'http://127.0.0.1:{PUB}'
MAP = {'https://update.sonic.pe.kr/api/fix/enroll': DEV + '/api/fix/enroll', 'https://fix.sonic.pe.kr/api/reports': DEV + '/api/reports'}
PORT = 18462
fails = []
def check(name, ok, more=''):
    print(('통과' if ok else '실패'), name, more)
    if not ok: fails.append(name)

keys = {'k': None}
calls = []
def native(cmd, args):
    args = args or {}
    if cmd == 'fix_key':
        if keys['k'] is None or args.get('reset'): keys['k'] = ec.generate_private_key(ec.SECP256R1())
        n = keys['k'].public_key().public_numbers()
        return {'ok': base64.b64encode(b'\x04' + n.x.to_bytes(32, 'big') + n.y.to_bytes(32, 'big')).decode()}
    if cmd == 'fix_sign':
        r, s = decode_dss_signature(keys['k'].sign(base64.b64decode(args['data']), ec.ECDSA(hashes.SHA256())))
        return {'ok': base64.b64encode(r.to_bytes(32, 'big') + s.to_bytes(32, 'big')).decode()}
    if cmd == 'fix_crash':
        t, native.crash = native.crash, ''
        return {'ok': t}
    if cmd == 'fix_info': return {'ok': {'os': 'Windows (시험)', 'machine': 'TEST-PC'}}
    if cmd == 'update_info': return {'ok': {'versionName': '0.0.1', 'samsung': False}}
    if cmd == 'http':
        q = args['req']; url = MAP.get(q['url'])
        if not url: return {'err': '허용하지 않은 주소입니다.'}
        body = base64.b64decode(q['bodyB64']) if q.get('bodyB64') else (q.get('body') or '').encode()
        calls.append((q['url'].rsplit('/', 1)[-1], dict(q.get('headers') or {})))
        rq = urllib.request.Request(url, data=body, method=q.get('method', 'GET'), headers=q.get('headers') or {})
        try:
            with urllib.request.urlopen(rq, timeout=10) as r: return {'ok': {'status': r.status, 'body': r.read().decode()}}
        except urllib.error.HTTPError as e:
            t = e.read().decode(); print('  HTTP', e.code, t[:200]); return {'ok': {'status': e.code, 'body': t}}
        except urllib.error.HTTPError as e: return {'ok': {'status': e.code, 'body': e.read().decode()}}
    return {'err': '시험에서는 없는 기능: ' + cmd}
native.crash = 'panic: 시험용 네이티브 오류\n  at main.rs:1'

INIT = """window.__fixDebug = true; window.__TAURI__ = { core: { invoke: async (cmd, args) => { const r = await window.__native(cmd, args || {}); if ('err' in r) throw r.err; return r.ok; } } };"""

DB = {'path': ''}
def reports():
    # 서버의 조회 화면은 관리자 로그인이 필요해졌다(spark-fix 0.2.0). 시험용 DB 를 바로 읽는다. 새것이 먼저.
    with sqlite3.connect('file:%s?mode=ro' % DB['path'], uri=True) as c:
        return [{'summary': r[0]} for r in c.execute("select summary from reports where app = 'cloudnote-pc' order by rowid desc")]

def main():
    py = FIX / '.venv/bin/python'
    tmp = tempfile.mkdtemp(prefix='cloudnote-fix-')
    DB['path'] = tmp + '/reports.db'
    env = {**os.environ, 'APP_ENV': 'dev', 'WEB_PORT': str(WEB), 'PUBLIC_PORT': str(PUB), 'REPORTS_DB': tmp + '/reports.db', 'CA_DIR': str(FIX / 'data/state/ca'), 'ENROLL_PER_IP_DAY': '1000', 'LOG_DIR': tmp}
    subprocess.run([py, FIX / 'tools/fix_certs.py', '--db', tmp + '/reports.db', 'app-add', 'cloudnote-pc'], env=env, cwd=FIX, check=True, stdout=subprocess.DEVNULL)
    fixsrv = subprocess.Popen([py, '-m', 'backend.app'], env=env, cwd=FIX, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    der = subprocess.run([py, FIX / 'tools/fix_certs.py', '--ca-dir', FIX / 'data/state/ca', 'ca-show', '--der-b64'], capture_output=True, text=True).stdout.strip()
    prod = subprocess.run([py, FIX / 'tools/fix_certs.py', '--ca-dir', Path.home() / '.config/spark-fix/ca', 'ca-show', '--der-b64'], capture_output=True, text=True).stdout.strip()
    ca_file = APP / 'fix-ca.json'; keep = ca_file.read_text() if ca_file.exists() else None
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1', '-d', str(APP)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            ctx = b.new_context(viewport={'width': 1280, 'height': 800})
            ctx.expose_function('__native', native); ctx.add_init_script(INIT)
            pg = ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: m.type == 'warning' and print('  ', m.text[:300]))
            ls = lambda k: pg.evaluate('k => localStorage.getItem(k)', k)
            def run():
                pg.goto(f'http://127.0.0.1:{PORT}/'); pg.wait_for_function("document.documentElement.dataset.fix === 'done'", timeout=60000)
            before = len(reports())

            # 1) CA 없이 빌드한 앱: 등록·전송을 하지 않고 보관만 한다
            ca_file.unlink(missing_ok=True); run()
            check('CA 없음: 등록 안 함', not ls('fix.cert') and not calls)
            check('CA 없음: 네이티브 오류는 보관', len(json.loads(ls('fix.queue') or '[]')) == 1)

            # 2) 다른 CA(prod)를 넣은 앱은 dev 서버가 준 인증서를 믿지 않는다
            ca_file.write_text(json.dumps({'der': prod})); run()
            check('다른 CA: 받은 인증서를 저장하지 않음', not ls('fix.cert') and any(c[0] == 'enroll' for c in calls))
            pg.evaluate("localStorage.removeItem('fix.device')"); keys['k'] = None; calls.clear()

            # 3) 맞는 CA: 등록하고 보관해 둔 신고를 보낸다
            ca_file.write_text(json.dumps({'der': der})); run()
            check('등록: 인증서 저장', bool(ls('fix.cert')) and int(ls('fix.expires') or 0) > time.time() * 1000 + 300 * 86400e3)
            check('신고: 보관함 비움', json.loads(ls('fix.queue') or '[]') == [])
            got = reports()
            check('서버: 신고 1건 더 들어옴', len(got) == before + 1, got[0].get('summary', '') if got else '')
            rep = [c for c in calls if c[0] == 'reports']
            check('신고 헤더', bool(rep) and all(k in rep[0][1] for k in ['X-Fix-App', 'X-Fix-Time', 'X-Fix-Nonce', 'X-Fix-Cert', 'X-Fix-Signature']) and len(base64.b64decode(rep[0][1]['X-Fix-Signature'])) == 64)

            # 4) 화면 오류를 잡아 보관하고, 다음 실행 때 보낸다. 다시 등록하지는 않는다
            calls.clear()
            pg.evaluate("setTimeout(() => { throw new Error('시험용 화면 오류'); }, 0)"); time.sleep(.5)
            pg.evaluate("void setTimeout(() => { Promise.reject(new Error('시험용 약속 오류')); }, 0)"); time.sleep(.5)
            pg.evaluate("setTimeout(() => { throw new Error('시험용 화면 오류'); }, 0)"); time.sleep(.5)
            q = json.loads(ls('fix.queue') or '[]')
            check('오류 보관(같은 오류는 한 번)', len(q) == 2, str([r['summary'] for r in q]))
            run()
            check('다음 실행: 2건 보냄, 재등록 없음', json.loads(ls('fix.queue') or '[]') == [] and [c[0] for c in calls] == ['reports', 'reports'], str([c[0] for c in calls]))
            check('서버: 모두 3건', len(reports()) == before + 3)

            # 5) 서버가 인증서를 모른다고 하면(401) 다시 등록해 보낸다: 키를 바꿔 인증서와 어긋나게 한다
            calls.clear(); keys['k'] = None
            pg.evaluate("setTimeout(() => { throw new Error('시험용 오류 3'); }, 0)"); time.sleep(.5); run()
            check('키가 바뀌면 새 장치로 다시 등록해 보냄', json.loads(ls('fix.queue') or '[]') == [] and 'enroll' in [c[0] for c in calls], str([c[0] for c in calls]))
            check('화면 오류 없음', [e for e in errs if '시험용' not in e] == [], str(errs))
            b.close()
    finally:
        srv.terminate(); fixsrv.terminate()
        if keep is None: ca_file.unlink(missing_ok=True)
        else: ca_file.write_text(keep)
    print('결과:', '모두 통과' if not fails else f'실패 {len(fails)}건')
    return 1 if fails else 0

if __name__ == '__main__': sys.exit(main())
