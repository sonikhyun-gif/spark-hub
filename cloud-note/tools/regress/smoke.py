#!/usr/bin/env python3
"""화면 회귀 검사. 앱 화면(app/)을 PC·휴대폰 크기로 열어, 전에 잘 되던 것이 그대로인지 본다.
AI·동기화처럼 서버가 필요한 것은 여기서 보지 않는다."""
import subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

APP = Path(__file__).resolve().parents[2] / 'app'
PORT = 18463
fails = []
def check(name, ok, more=''):
    print(('통과' if ok else '실패'), name, more)
    if not ok: fails.append(name)

def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1', '-d', str(APP)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            for vp, name in [({'width': 1280, 'height': 800}, 'PC'), ({'width': 412, 'height': 900}, '휴대폰')]:
                pg = b.new_context(viewport=vp).new_page(); errs = []
                pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: m.type == 'error' and errs.append(m.text))
                pg.goto(f'http://127.0.0.1:{PORT}/')
                pg.click('#btn-new'); pg.fill('#title', '회귀 검사 노트'); pg.click('#text'); pg.keyboard.type('첫 줄입니다.')
                check(f'{name} 글 입력', '첫 줄' in pg.inner_text('#text'))
                pg.click('#mode button[data-mode=draw]'); time.sleep(.3)
                if pg.is_visible('#btn-tool-more') and not pg.is_visible('#snap'): pg.click('#btn-tool-more'); time.sleep(.3)
                check(f'{name} 그리기 도구(도형 보정·글자 보정·글자로 변환)', pg.is_visible('#snap') and pg.is_visible('#live-hand') and pg.is_visible('#btn-hand-draw'))
                box = pg.locator('canvas').first.bounding_box()
                if box:
                    x, y = box['x'] + 80, box['y'] + 120
                    pg.mouse.move(x, y); pg.mouse.down()
                    for i in range(1, 30): pg.mouse.move(x + i * 5, y + (i % 7) * 3)
                    pg.mouse.up()
                time.sleep(1.2)
                if name == '휴대폰' and pg.is_visible('#btn-back'): pg.click('#btn-back')
                check(f'{name} AI 도우미 버튼 있음', pg.locator('#btn-ai').count() == 1)
                pg.click('#rail [data-click=btn-settings]' if name == 'PC' else '#btn-settings'); time.sleep(.3)
                check(f'{name} 설정: 주소 칸에 업데이트·오류 접수 주소 없음', 'update.sonic' not in pg.inner_html('#dlg-settings') and 'fix.sonic' not in pg.inner_html('#dlg-settings'))
                pg.click('#dlg-settings button[value=cancel]')
                if pg.is_visible('#btn-list-mode'): pg.click('#btn-list-mode'); time.sleep(.8)
                pg.reload(); time.sleep(1.5)
                check(f'{name} 다시 열어도 노트가 남아 있음', '회귀 검사 노트' in pg.inner_text('#list'))
                check(f'{name} 화면 오류 없음', not errs, str(errs)[:300])
            b.close()
    finally:
        srv.terminate()
    print('결과:', '모두 통과' if not fails else f'실패 {len(fails)}건')
    return 1 if fails else 0

if __name__ == '__main__': sys.exit(main())
