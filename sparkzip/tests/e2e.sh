#!/usr/bin/env bash
# End-to-end test of error reports against the real spark-fix server code, started here with a throwaway CA and
# database in a temp folder. Running servers, their data and the real CA are not touched.
#   bash tests/e2e.sh      (SPARK_FIX_DIR: default ~/workspace/spark-fix)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
FIX="${SPARK_FIX_DIR:-$HOME/workspace/spark-fix}"; PY="$FIX/.venv/bin/python"
DOTNET="${DOTNET:-$(command -v dotnet || echo "$HOME/.dotnet/dotnet")}"
T="$(mktemp -d)"; PID=""
trap '[ -n "$PID" ] && kill "$PID" 2>/dev/null; rm -r "$T"' EXIT
export APP_ENV=dev SIDE_EFFECTS=off DATA_DIR="$T/data" DB_DIR="$T/data/db" STATE_DIR="$T/data/state" LOG_DIR="$T/logs" RUN_DIR="$T/run" \
  REPORTS_DB="$T/data/db/reports.db" CA_DIR="$T/ca" PYTHONDONTWRITEBYTECODE=1 XDG_DATA_HOME="$T/home"
mkdir -p "$DB_DIR" "$STATE_DIR" "$LOG_DIR" "$RUN_DIR" "$XDG_DATA_HOME"
read -r P1 P2 < <("$PY" -c 'import socket
s=[socket.socket() for _ in range(2)]
[x.bind(("127.0.0.1",0)) for x in s]
print(*[x.getsockname()[1] for x in s])')
C=("$PY" "$FIX/tools/fix_certs.py" --ca-dir "$CA_DIR" --db "$REPORTS_DB")
"${C[@]}" ca-init >/dev/null
"${C[@]}" app-add sparkzip --note test >/dev/null
(cd "$FIX" && exec "$PY" -m backend.app --port "$P1" --public-port "$P2") >"$T/server.log" 2>&1 & PID=$!
for _ in $(seq 50); do (exec 3<>"/dev/tcp/127.0.0.1/$P2") 2>/dev/null && break; sleep 0.2; done
FixCaCert="$("${C[@]}" ca-show --der-b64)"; export FixCaCert
"$DOTNET" build "$HERE/fix-e2e.csproj" -c Release -o "$T/out" -p:BaseIntermediateOutputPath="$T/obj/" -nologo -v q >"$T/build.log" 2>&1 || { cat "$T/build.log"; exit 1; }
"$DOTNET" "$T/out/fix-e2e.dll" "http://127.0.0.1:$P2" "$T" || { tail -20 "$T/server.log"; exit 1; }
# What the server really holds: the report is recognised as written by the user, and no name got through.
"$PY" - "$REPORTS_DB" <<'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1]); db.row_factory = sqlite3.Row
rows = [dict(r) for r in db.execute("select * from reports")]
text = "\n".join(str(v) for r in rows for v in r.values())
users = [r for r in rows if r["operation"] == "user-report"]
bad = [w for w in ("급여", "kim", "SECRET", "/home/") if w in text]
print("server holds", len(rows), "reports,", len(users), "written by the user; names found:", bad or "none")
sys.exit(0 if len(rows) == 3 and len(users) == 2 and not bad else 1)
PY
