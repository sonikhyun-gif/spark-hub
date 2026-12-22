#!/usr/bin/env bash
# 빌드 → 회귀 검사 → 통과할 때만 포털(update.sonic.pe.kr)에 게시한다. Spark 에서 쓴다.
#   tools/release.sh --notes '변경 내용'     빌드·검사 후 Android 와 Windows 를 게시
#   tools/release.sh --dry                   게시 없이 빌드와 검사만
#   tools/release.sh --dry --no-build        이미 빌드한 dist/ 를 검사만
# 게시는 공용 폴더에 쓰는 일이라 사용자의 게시 요청(승인)이 있을 때만 --dry 없이 돌린다.
# publish_app.py 를 직접 부르지 말고 이 명령을 쓴다.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
NOTES="" DRY=0 BUILD=1
while [ $# -gt 0 ]; do
  case $1 in
    --notes) NOTES=$2; shift 2 ;;
    --dry) DRY=1; shift ;;
    --no-build) BUILD=0; shift ;;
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
  ./build-spark.sh all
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

echo "== 빌드 결과 검사 =="
[ -s "$APK" ] && [ -s "$EXE" ] && ok "설치 파일 있음 (Android $VER_A/$CODE_A, Windows $VER_W/$CODE_W)" || bad "설치 파일 없음: $APK, $EXE"
BADGE=$("$AAPT2" dump badging "$APK" 2>/dev/null | head -1 || true)
echo "$BADGE" | grep -q "versionCode='$CODE_A' versionName='$VER_A'" && ok "APK 버전이 build.gradle 과 같음" || bad "APK 버전이 build.gradle 과 다름"
grep -q "\"version\": \"$VER_W\"" desktop/src-tauri/tauri.conf.json && grep -q "\"version\": \"$VER_W\"" desktop/package.json && ok "Windows 버전 세 곳이 같음" || bad "Windows 버전이 파일마다 다름"
# 서명: 정해 둔 배포 키로 서명한 APK 만 게시한다(인증서 지문은 공개값)
APKSIGNER=$(ls "${ANDROID_HOME:-$HOME/Android/Sdk}"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)
SIGNED=$("$APKSIGNER" verify --print-certs "$APK" 2>/dev/null | sed -n 's/^Signer #1 certificate SHA-256 digest: //p' || true)
[ -n "$SIGNED" ] && [ "$SIGNED" = "$(cat mobile/android/signing-cert.sha256)" ] && ok "APK 가 배포 키로 서명됨" || bad "APK 서명이 배포 키가 아님 (${SIGNED:-확인 못 함})"
# 오류 접수 CA(공개 인증서): 배포 빌드에는 prod CA 가 들어 있어야 한다
CA=$("$FIXPY" "$FIXTOOL" --ca-dir "$HOME/.config/spark-fix/ca" ca-show --der-b64 2>/dev/null || true)
IN_APK=$(unzip -p "$APK" assets/public/fix-ca.json 2>/dev/null | python3 -c "import sys,json; print(json.load(sys.stdin)['der'])" 2>/dev/null || true)
IN_APP=$(python3 -c "import json; print(json.load(open('app/fix-ca.json'))['der'])" 2>/dev/null || true)
[ -n "$CA" ] && [ "$IN_APK" = "$CA" ] && ok "APK 에 오류 접수 prod CA 가 들어 있음" || bad "APK 에 오류 접수 prod CA 가 없음"
[ -n "$CA" ] && [ "$IN_APP" = "$CA" ] && ok "Windows 빌드에 쓴 화면 폴더에 prod CA 가 있음" || bad "화면 폴더(app/fix-ca.json)에 prod CA 가 없음"
# 포털의 최신보다 버전이 커야 받아 준다
NOW_A=$(latest cloudnote 0 versionCode); NOW_W=$(latest cloudnote-pc 0 versionCode)
[ "${NOW_A:-0}" -lt "$CODE_A" ] && ok "Android versionCode $CODE_A > 게시된 ${NOW_A:-없음}" || bad "Android versionCode 를 올려야 함 (게시된 $NOW_A)"
[ "${NOW_W:-0}" -lt "$CODE_W" ] && ok "Windows versionCode $CODE_W > 게시된 ${NOW_W:-없음}" || bad "Windows 버전을 올려야 함 (게시된 $NOW_W)"

echo "== 회귀 검사 =="
node tools/regress/shapes.mjs | tail -1 | grep -q "모두 통과" && ok "도형 보정" || bad "도형 보정"
python3 tools/regress/smoke.py && ok "화면" || bad "화면"
python3 tools/regress/fix_test.py && ok "오류 접수" || bad "오류 접수"
# 시험이 화면 폴더의 CA 파일을 잠깐 바꾸므로 끝난 뒤에도 prod CA 인지 다시 본다
[ "$(python3 -c "import json; print(json.load(open('app/fix-ca.json'))['der'])" 2>/dev/null || true)" = "$CA" ] || bad "검사 뒤 app/fix-ca.json 이 바뀜"

if [ $fail = 1 ]; then echo "검사 실패: 게시하지 않습니다."; exit 1; fi
if [ $DRY = 1 ]; then echo "검사 통과 (--dry: 게시하지 않음)"; exit 0; fi

echo "== 게시 =="
(cd "$PORTAL" && python3 tools/publish_app.py "$ROOT/$APK" --id cloudnote --notes "$NOTES" >/dev/null)
(cd "$PORTAL" && python3 tools/publish_app.py "$ROOT/$EXE" --platform windows --version "$VER_W" --id cloudnote-pc --notes "$NOTES" >/dev/null)
for pair in "cloudnote:$APK:$CODE_A" "cloudnote-pc:$EXE:$CODE_W"; do
  IFS=: read -r id file code <<<"$pair"
  want=$(sha256sum "$file" | cut -d' ' -f1)
  [ "$(latest "$id" $((code - 1)) update)" = "True" ] && [ "$(latest "$id" 0 sha256)" = "$want" ] && ok "$id 게시 확인 (update:true, sha256 같음)" || bad "$id 게시 확인 실패"
done
exit $fail
