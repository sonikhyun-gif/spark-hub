#!/usr/bin/env bash
# Spark(Linux ARM64)에서 클라우드 노트를 빌드한다. sudo 없이 동작한다.
#   ./build-spark.sh            Android APK + Windows 설치 파일
#   ./build-spark.sh android    APK 만
#   ./build-spark.sh windows    Windows 설치 파일만
# 도구(Rust, llvm-mingw, NSIS)는 처음 실행할 때 .buildenv/ 에 받는다(약 2GB, git 제외).
# 결과물은 dist/ 에 모은다.
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
B=$ROOT/.buildenv
WHAT=${1:-all}
TARGET=x86_64-pc-windows-gnullvm
LLVM_MINGW_VER=${LLVM_MINGW_VER:-20261215}
ANDROID_SDK=${ANDROID_HOME:-$HOME/Android/Sdk}
# Google 이 주는 aapt2 는 x86-64 용이라 ARM64 에서 안 돈다. ARM 용 aapt2 를 지정한다.
ARM_AAPT2=${ARM_AAPT2:-$HOME/workspace/doc-viewer/tools/buildenv/sdk/build-tools/aapt2}
mkdir -p "$B/dl" dist

# 배포 서명. 서명 키는 저장소 밖(기본 ~/.config/cloud-note)에 있다.
# 1.9 까지는 저장소에 있던 개발용 키로 서명했다. 그 위에 그대로 업데이트되도록, 예전 키에서 새 키로 넘어가는
# 증명(lineage, APK 서명 v3 키 교체)을 붙여 서명한다. Android 9(API 28) 이상은 새 키를 보고, 그 아래는 예전 키를 본다.
# 증명에서 예전 키의 되돌리기(rollback) 권한은 꺼져 있어, 예전 키만으로 서명한 APK 는 새 버전을 덮어쓰지 못한다.
sign_android() {
  local in=$1 out=$2 dir=${CLOUDNOTE_SIGN_DIR:-$HOME/.config/cloud-note}
  local signer; signer=$(ls "$ANDROID_SDK"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)
  if [ -f "$dir/keystore.properties" ] && [ -f "$dir/lineage.bin" ] && [ -f "$dir/legacy-debug.keystore" ] && [ -n "$signer" ]; then
    KSPASS=$(sed -n 's/^storePassword=//p' "$dir/keystore.properties") "$signer" sign \
      --ks "$dir/legacy-debug.keystore" --ks-pass pass:android --ks-key-alias androiddebugkey \
      --next-signer --ks "$dir/release.jks" --ks-pass env:KSPASS --ks-key-alias "$(sed -n 's/^keyAlias=//p' "$dir/keystore.properties")" \
      --lineage "$dir/lineage.bin" --rotation-min-sdk-version 28 --out "$out" "$in"
    rm -f "$out.idsig"
    echo "Android 서명: 배포 키(키 교체 증명 포함)"
  else
    cp "$in" "$out"
    echo "Android 서명: 배포 키 없음 (이 빌드는 게시하지 않는다)"
  fi
}

build_android() {
  [ -x "$ARM_AAPT2" ] || { echo "ARM용 aapt2 없음: $ARM_AAPT2 (ARM_AAPT2 로 지정)" >&2; exit 1; }
  [ -d "$ANDROID_SDK/platforms" ] || { echo "Android SDK 없음: $ANDROID_SDK" >&2; exit 1; }
  cd "$ROOT/mobile"
  echo "sdk.dir=$ANDROID_SDK" > android/local.properties
  npm ci
  npx cap sync android
  (cd android && ./gradlew assembleDebug --no-daemon -Pandroid.aapt2FromMavenOverride="$ARM_AAPT2")
  sign_android android/app/build/outputs/apk/debug/app-debug.apk "$ROOT/dist/CloudNote.apk"
  cd "$ROOT"
}

setup_windows_tools() {
  export RUSTUP_HOME=$B/rustup CARGO_HOME=$B/cargo
  if [ ! -x "$CARGO_HOME/bin/cargo" ]; then
    curl -sSf https://sh.rustup.rs -o "$B/dl/rustup-init.sh"
    sh "$B/dl/rustup-init.sh" -y --no-modify-path --profile minimal --default-toolchain stable -t $TARGET
  fi
  if [ ! -x "$B/llvm-mingw/bin/x86_64-w64-mingw32-clang" ]; then
    curl -sfL -o "$B/dl/llvm-mingw.tar.xz" \
      "https://github.com/mstorsjo/llvm-mingw/releases/download/$LLVM_MINGW_VER/llvm-mingw-$LLVM_MINGW_VER-ucrt-ubuntu-22.04-aarch64.tar.xz"
    mkdir -p "$B/llvm-mingw"
    tar -xJf "$B/dl/llvm-mingw.tar.xz" -C "$B/llvm-mingw" --strip-components=1
  fi
  if [ ! -x "$B/nsis/usr/bin/makensis" ]; then
    # ESM 판은 인증이 필요하므로 일반 저장소 판을 받는다.
    (cd "$B/dl" && apt-get download nsis=3.09-4ubuntu1 nsis-common=3.09-4ubuntu1)
    mkdir -p "$B/nsis"
    for d in "$B"/dl/nsis*.deb; do dpkg -x "$d" "$B/nsis"; done
  fi
  export NSISDIR=$B/nsis/usr/share/nsis
  export PATH=$CARGO_HOME/bin:$B/llvm-mingw/bin:$B/nsis/usr/bin:$PATH
  export CC_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-clang
  export CXX_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-clang++
  export AR_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-llvm-ar
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=x86_64-w64-mingw32-clang
}

build_windows() {
  setup_windows_tools
  cd "$ROOT/desktop"
  npm ci
  # 이 대상(gnullvm)은 실행 파일이 WebView2Loader.dll 을 옆에서 찾는데 Tauri 가 설치 파일에
  # 넣어 주지 않는다. 받아 둔 크레이트에서 꺼내 리소스로 함께 설치한다.
  (cd src-tauri && cargo fetch --target $TARGET)
  DLL=$(find "$CARGO_HOME/registry/src" -path '*webview2-com-sys-*/x64/WebView2Loader.dll' | sort | tail -1)
  [ -n "$DLL" ] || { echo "WebView2Loader.dll 을 찾지 못함" >&2; exit 1; }
  mkdir -p src-tauri/target/spark
  cp "$DLL" src-tauri/target/spark/WebView2Loader.dll
  npx tauri build --target $TARGET \
    --config '{"bundle":{"resources":{"target/spark/WebView2Loader.dll":"WebView2Loader.dll"}}}'
  cp src-tauri/target/$TARGET/release/bundle/nsis/*-setup.exe "$ROOT/dist/"
  cd "$ROOT"
}

# 오류 접수(fix.sonic.pe.kr) CA 인증서를 앱에 넣는다. 공개값이다. 없으면 앱은 오류를 보관만 하고 보내지 않는다.
# 배포 빌드는 prod CA(기본), dev 시험 빌드는 FIX_CA_DIR=~/workspace/spark-fix/data/state/ca 로 한다.
write_fix_ca() {
  local tool=$HOME/workspace/spark-fix der=${FIX_CA_CERT:-}
  if [ -z "$der" ] && [ -x "$tool/.venv/bin/python" ]; then
    der=$("$tool/.venv/bin/python" "$tool/tools/fix_certs.py" --ca-dir "${FIX_CA_DIR:-$HOME/.config/spark-fix/ca}" ca-show --der-b64 2>/dev/null || true)
  fi
  if [ -n "$der" ]; then
    printf '{"der":"%s"}\n' "$der" > "$ROOT/app/fix-ca.json"
    echo "오류 접수 CA: 넣음"
  else
    rm -f "$ROOT/app/fix-ca.json"
    echo "오류 접수 CA: 없음 (이 빌드는 오류를 보내지 않는다)"
  fi
}
write_fix_ca

case $WHAT in
  android) build_android ;;
  windows) build_windows ;;
  all) build_android; build_windows ;;
  *) echo "사용법: $0 [android|windows|all]" >&2; exit 1 ;;
esac
ls -lh dist
