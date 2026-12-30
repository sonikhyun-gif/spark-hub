#!/usr/bin/env bash
# 빌드 → 회귀 검사 → 통과할 때만 포털(update.sonic.pe.kr)에 게시한다. Spark 에서 쓴다.
#   tools/release.sh --notes '변경 내용'     빌드·검사 후 Android 와 Windows 를 게시
#   tools/release.sh --dry                   게시 없이 빌드와 검사만
#   tools/release.sh --dry --no-build        이미 빌드한 dist/ 를 검사만
#   tools/release.sh --only android --notes '…'   Android 만 (Windows 만은 --only windows)
# 게시는 공용 폴더에 쓰는 일이라 사용자의 게시 요청(승인)이 있을 때만 --dry 없이 돌린다.
# publish_app.py 를 직접 부르지 말고 이 명령을 쓴다.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
NOTES="" DRY=0 BUILD=1 ONLY=all
while [ $# -gt 0 ]; do
  case $1 in
    --notes) NOTES=$2; shift 2 ;;
    --dry) DRY=1; shift ;;
    --no-build) BUILD=0; shift ;;
    --only) ONLY=$2; shift 2 ;;   # android | windows: 그쪽만 빌드·게시(다른 쪽 버전은 그대로 둘 때)
    *) echo "사용법: $0 --notes '변경 내용' | --dry [--no-build]" >&2; exit 2 ;;
  esac
done
[ $DRY = 1 ] || [ -n "$NOTES" ] || { echo "--notes 가 필요합니다" >&2; exit 2; }
PORTAL=${PORTAL:-$HOME/workspace/portal}
AAPT2=${ARM_AAPT2:-$HOME/workspace/doc-viewer/tools/buildenv/sdk/build-tools/aapt2}
UPDATE=https://update.sonic.pe.kr
FIXPY=$HOME/workspace/spark-fix/.venv/bin/python
FIXTOOL=$HOME/workspace/spark-fix/tools/fix_certs.py

if [ $BUILD = 1 ]; then
  rm -f dist/*
  ./build-spark.sh "$ONLY"
fi

VER_A=$(sed -n 's/.*versionName "\(.*\)".*/\1/p' mobile/android/app/build.gradle)
CODE_A=$(sed -n 's/.*versionCode \([0-9]*\).*/\1/p' mobile/android/app/build.gradle)
VER_W=$(sed -n 's/^version = "\(.*\)"/\1/p' desktop/src-tauri/Cargo.toml | head -1)
CODE_W=$(echo "$VER_W" | awk -F. '{print $1*10000+$2*100+$3}')
APK=dist/CloudNote.apk
EXE=dist/CloudNote_${VER_W}_x64-setup.exe
fail=0
ok() { echo "통과 $1"; }
bad() { echo "실패 $1"; fail=1; }
latest() { curl -s -m 15 "$UPDATE/api/apps/$1/latest?current=$2" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('$3',''))" 2>/dev/null || true; }
want() { [ "$ONLY" = all ] || [ "$ONLY" = "$1" ]; }
CA=$("$FIXPY" "$FIXTOOL" --ca-dir "$HOME/.config/spark-fix/ca" ca-show --der-b64 2>/dev/null || true)
ca_in_app() { python3 -c "import json; print(json.load(open('app/fix-ca.json'))['der'])" 2>/dev/null || true; }

echo "== 빌드 결과 검사 =="
if want android; then
  [ -s "$APK" ] && ok "APK 있음 (Android $VER_A/$CODE_A)" || bad "APK 없음: $APK"
  BADGE=$("$AAPT2" dump badging "$APK" 2>/dev/null | head -1 || true)
  echo "$BADGE" | grep -q "versionCode='$CODE_A' versionName='$VER_A'" && ok "APK 버전이 build.gradle 과 같음" || bad "APK 버전이 build.gradle 과 다름"
  # 서명: 정해 둔 배포 키로 서명한 APK 만 게시한다(인증서 지문은 공개값)
  APKSIGNER=$(ls "${ANDROID_HOME:-$HOME/Android/Sdk}"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)
  SIGNED=$("$APKSIGNER" verify --min-sdk-version 28 --print-certs "$APK" 2>/dev/null | sed -n 's/^Signer #1 certificate SHA-256 digest: //p' || true)
  [ -n "$SIGNED" ] && [ "$SIGNED" = "$(cat mobile/android/signing-cert.sha256)" ] && ok "APK 가 배포 키로 서명됨" || bad "APK 서명이 배포 키가 아님 (${SIGNED:-확인 못 함})"
  # 1.9 까지 쓰던 예전 키에서 넘어오는 증명이 있어야 지우지 않고 업데이트된다. 예전 키의 되돌리기 권한은 꺼져 있어야 한다
  LIN=$("$APKSIGNER" lineage --in "$APK" --print-certs 2>/dev/null || true)
  echo "$LIN" | grep -q "Signer #1 in lineage certificate SHA-256 digest: 7a16ca46b8e19f0f2c53b20e76b95381e17941a43ba551671f27d0f0d53ae3ec" && [ "$(echo "$LIN" | grep -c "Has rollback capability      : false")" = 2 ] && ok "APK 에 예전 키에서 넘어오는 증명이 있음(되돌리기 꺼짐)" || bad "APK 에 키 교체 증명이 없거나 다름"
  # 오류 접수 CA(공개 인증서): 배포 빌드에는 prod CA 가 들어 있어야 한다
  IN_APK=$(unzip -p "$APK" assets/public/fix-ca.json 2>/dev/null | python3 -c "import sys,json; print(json.load(sys.stdin)['der'])" 2>/dev/null || true)
  [ -n "$CA" ] && [ "$IN_APK" = "$CA" ] && ok "APK 에 오류 접수 prod CA 가 들어 있음" || bad "APK 에 오류 접수 prod CA 가 없음"
  # 포털의 최신보다 버전이 커야 받아 준다
  NOW_A=$(latest cloudnote 0 versionCode)
  [ "${NOW_A:-0}" -lt "$CODE_A" ] && ok "Android versionCode $CODE_A > 게시된 ${NOW_A:-없음}" || bad "Android versionCode 를 올려야 함 (게시된 $NOW_A)"
fi
if want windows; then
  [ -s "$EXE" ] && ok "설치 파일 있음 (Windows $VER_W/$CODE_W)" || bad "설치 파일 없음: $EXE"
  grep -q "\"version\": \"$VER_W\"" desktop/src-tauri/tauri.conf.json && grep -q "\"version\": \"$VER_W\"" desktop/package.json && ok "Windows 버전 세 곳이 같음" || bad "Windows 버전이 파일마다 다름"
  [ -n "$CA" ] && [ "$(ca_in_app)" = "$CA" ] && ok "Windows 빌드에 쓴 화면 폴더에 prod CA 가 있음" || bad "화면 폴더(app/fix-ca.json)에 prod CA 가 없음"
  NOW_W=$(latest cloudnote-pc 0 versionCode)
  [ "${NOW_W:-0}" -lt "$CODE_W" ] && ok "Windows versionCode $CODE_W > 게시된 ${NOW_W:-없음}" || bad "Windows 버전을 올려야 함 (게시된 $NOW_W)"
fi

echo "== 회귀 검사 =="
node tools/regress/shapes.mjs | tail -1 | grep -q "모두 통과" && ok "도형 보정" || bad "도형 보정"
python3 tools/regress/smoke.py && ok "화면" || bad "화면"
python3 tools/regress/fix_test.py && ok "오류 접수" || bad "오류 접수"
# 직접 보내는 「오류 신고」와 상한(시험용 CA 와 가짜 서버를 쓰고 실제 서버에는 닿지 않는다)
python3 -m http.server 18471 --bind 127.0.0.1 -d app >/dev/null 2>&1 & SRV=$!
sleep 1
CHROME=${CHROME:-$(command -v google-chrome || true)} node tools/regress/report.mjs http://127.0.0.1:18471/ >/dev/null 2>&1 && ok "오류 신고" || bad "오류 신고 (tools/regress/report.mjs)"
CHROME=${CHROME:-$(command -v google-chrome || true)} node tools/regress/tips.mjs http://127.0.0.1:18471/ >/dev/null 2>&1 && ok "녹음 중 AI 제안" || bad "녹음 중 AI 제안 (tools/regress/tips.mjs)"
kill $SRV 2>/dev/null || true
# 시험이 화면 폴더의 CA 파일을 잠깐 바꾸므로 끝난 뒤에도 prod CA 인지 다시 본다
[ "$(ca_in_app)" = "$CA" ] || bad "검사 뒤 app/fix-ca.json 이 바뀜"

if [ $fail = 1 ]; then echo "검사 실패: 게시하지 않습니다."; exit 1; fi
if [ $DRY = 1 ]; then echo "검사 통과 (--dry: 게시하지 않음)"; exit 0; fi

echo "== 게시 =="
confirm() {   # 앱id 파일 versionCode
  local sum; sum=$(sha256sum "$2" | cut -d' ' -f1)
  [ "$(latest "$1" $(($3 - 1)) update)" = "True" ] && [ "$(latest "$1" 0 sha256)" = "$sum" ] && ok "$1 게시 확인 (update:true, sha256 같음)" || bad "$1 게시 확인 실패"
}
if want android; then
  (cd "$PORTAL" && python3 tools/publish_app.py "$ROOT/$APK" --id cloudnote --notes "$NOTES" >/dev/null)
  confirm cloudnote "$APK" "$CODE_A"
fi
if want windows; then
  (cd "$PORTAL" && python3 tools/publish_app.py "$ROOT/$EXE" --platform windows --version "$VER_W" --id cloudnote-pc --notes "$NOTES" >/dev/null)
  confirm cloudnote-pc "$EXE" "$CODE_W"
fi
exit $fail
