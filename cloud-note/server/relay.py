#!/usr/bin/env python3
"""클라우드 노트 AI 중계 서버.

앱이 보낸 글을 이 컴퓨터(Spark)에 로그인된 Claude CLI 에 넘기고 답을 돌려준다.
API 키를 앱에 넣지 않으려고 둔 다리이며, 파이썬 기본 라이브러리만 쓴다.

  POST /v1/ask   {"system": "...", "prompt": "...", "image": "<base64, 선택>"}  ->  {"text": "..."}
  GET  /health   ->  {"ok": true}

- 127.0.0.1 에만 붙는다. 밖에서는 Cloudflare 터널 같은 앞단을 거쳐 들어온다.
- 요청마다 Authorization: Bearer <접속 암호> 가 맞아야 한다. 암호는 처음 실행할 때
  만들어 data/state/token 에 둔다(본인만 읽기).
- Claude 는 도구 없이(파일·명령·웹 접근 불가) 빈 폴더에서 글만 쓴다.

환경 변수: NOTE_AI_PORT(18460) NOTE_AI_MODEL(sonnet) NOTE_AI_CLAUDE(claude)
           NOTE_AI_STATE(이 파일 옆 data/state) NOTE_AI_PER_MIN(30)
"""
import hmac
import json
import os
import secrets
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = int(os.environ.get("NOTE_AI_PORT", "18460"))
MODEL = os.environ.get("NOTE_AI_MODEL", "sonnet")
CLAUDE = os.environ.get("NOTE_AI_CLAUDE", "claude")
STATE = Path(os.environ.get("NOTE_AI_STATE", Path(__file__).resolve().parent / "data" / "state"))
PER_MIN = int(os.environ.get("NOTE_AI_PER_MIN", "30"))
MAX_BODY = 6_000_000      # 요청 본문 상한(바이트). 그림(손글씨 읽기)이 들어올 수 있다
MAX_SYSTEM = 4_000        # 지시문 상한(글자)
TIMEOUT = 80              # 앱과 터널의 대기 시간(90~100초)보다 짧게
slots = threading.Semaphore(2)   # 동시에 돌리는 Claude 수
recent, recent_lock = [], threading.Lock()


def load_token() -> str:
    STATE.mkdir(parents=True, exist_ok=True)
    f = STATE / "token"
    if not f.exists():
        fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as w:
            w.write(secrets.token_urlsafe(24))
    return f.read_text().strip()


TOKEN = load_token()
WORK = STATE / "empty"
WORK.mkdir(exist_ok=True)


def too_many() -> bool:
    now = time.time()
    with recent_lock:
        recent[:] = [t for t in recent if now - t < 60]
        if len(recent) >= PER_MIN:
            return True
        recent.append(now)
        return False


def ask(system: str, prompt: str, image: str = "", mime: str = "image/png") -> str:
    cmd = [CLAUDE, "-p", "--model", MODEL, "--tools", "", "--system-prompt", system,
           "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config",
           "--disable-slash-commands", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
    content = [{"type": "text", "text": prompt}]
    if image:   # 그림은 파일로 두지 않고 요청에 실어 보낸다(도구가 필요 없다)
        content.insert(0, {"type": "image", "source": {"type": "base64", "media_type": mime, "data": image}})
    msg = json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n"
    r = subprocess.run(cmd, input=msg, capture_output=True, text=True, timeout=TIMEOUT, cwd=WORK)
    d = None
    for line in r.stdout.splitlines():
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if isinstance(o, dict) and o.get("type") == "result":
            d = o
    if d is None:
        raise RuntimeError("Claude 가 답하지 못했습니다. Spark 에서 Claude 로그인을 확인해 주세요.")
    if d.get("is_error") or not isinstance(d.get("result"), str):
        raise RuntimeError("Claude 오류: " + str(d.get("result") or d.get("subtype") or "알 수 없음")[:300])
    return d["result"].strip()


class Handler(BaseHTTPRequestHandler):
    server_version = "CloudNoteAI/1"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):   # 노트 내용은 남기지 않고 요청 줄만 남긴다
        sys.stderr.write("%s %s\n" % (time.strftime("%F %T"), fmt % args))

    def send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def authed(self) -> bool:
        got = self.headers.get("Authorization", "")
        ok = hmac.compare_digest(got.encode(), ("Bearer " + TOKEN).encode())
        if not ok:
            time.sleep(1)   # 암호 대입을 늦춘다
        return ok

    def do_GET(self):
        if self.path == "/health":
            return self.send(200, {"ok": True})
        if self.path == "/v1/check":   # 앱의 "연결 테스트": 암호까지 맞는지 본다
            return self.send(200, {"ok": True, "model": MODEL}) if self.authed() else self.send(401, {"error": "접속 암호가 맞지 않습니다."})
        self.send(404, {"error": "없는 주소입니다."})

    def do_POST(self):
        if self.path != "/v1/ask":
            return self.send(404, {"error": "없는 주소입니다."})
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            n = -1
        if n <= 0 or n > MAX_BODY:
            self.close_connection = True
            return self.send(413, {"error": "글이 너무 깁니다."})
        raw = self.rfile.read(n)
        if not self.authed():
            return self.send(401, {"error": "접속 암호가 맞지 않습니다."})
        try:
            d = json.loads(raw)
            system, prompt = d["system"], d["prompt"]
            image, mime = d.get("image") or "", d.get("mime") or "image/png"
            if not (isinstance(system, str) and isinstance(prompt, str) and prompt.strip() and len(system) <= MAX_SYSTEM
                    and isinstance(image, str) and mime in ("image/png", "image/jpeg")):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            return self.send(400, {"error": "요청 형식이 맞지 않습니다."})
        if too_many():
            return self.send(429, {"error": "요청이 너무 많습니다. 잠시 뒤에 다시 해 주세요."})
        if not slots.acquire(timeout=30):
            return self.send(503, {"error": "지금 다른 요청을 처리하고 있습니다. 잠시 뒤에 다시 해 주세요."})
        try:
            self.send(200, {"text": ask(system, prompt, image, mime)})
        except subprocess.TimeoutExpired:
            self.send(504, {"error": "Claude 의 답이 너무 오래 걸렸습니다. 글을 줄여서 다시 해 주세요."})
        except (RuntimeError, OSError) as e:
            self.send(502, {"error": str(e)})
        finally:
            slots.release()


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    srv.daemon_threads = True
    print(f"클라우드 노트 AI 중계: http://127.0.0.1:{PORT} (모델 {MODEL}, 접속 암호는 {STATE / 'token'})", file=sys.stderr)
    srv.serve_forever()
