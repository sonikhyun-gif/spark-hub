# 클라우드 노트

PC와 휴대폰에서 같이 쓰는 가벼운 노트 앱입니다. 글자를 치거나 펜·손가락으로 쓰면 기기에 먼저 저장하고, 설정한 클라우드(Google Drive 또는 SFTP 서버)에 자동으로 올려 다른 기기와 맞춥니다.

- 글자 입력: 굵게·기울임·밑줄·취소선, 제목, 글머리·번호 목록
- 손글씨 도구: 펜, 연필, 붓, 납작펜(긋는 방향에 따라 굵기 변화), 형광펜, 지우개. 도구마다 색·굵기·진하기를 따로 기억하고, 지금 설정으로 그은 견본을 미리 보여 줍니다
- 색: 40색 색상표(진한 색부터 파스텔, 형광색까지), 최근 쓴 색 6개, 직접 고르기
- 필압: S펜 같은 필압 펜으로 쓰면 누르는 힘에 따라 펜·붓·납작펜의 굵기가 달라집니다. 마우스·손가락으로 쓸 때 붓은 속도로 흉내 냅니다
- 팜 리젝션: 펜이 닿아 있거나 화면 가까이 있는 동안, 그리고 뗀 뒤 0.7초 동안은 터치를 무시합니다. 넓게 닿은 터치도 손바닥으로 보고 무시하며, 손바닥이 먼저 닿아 그어진 획은 펜이 닿는 순간 취소합니다
- 글 위에 바로 필기할 수 있고, 형광펜은 글자를 가리지 않습니다
- 펜을 한 번 쓰면 손가락은 화면을 미는 데 쓰입니다 ("손가락으로 쓰기"로 바꿀 수 있음)
- 자동 동기화: 고친 뒤 몇 초 안에, 앱을 열 때, 1분마다. 두 기기에서 같은 노트를 동시에 고치면 최신 것을 남기고 다른 쪽은 "(충돌 사본)"으로 보관합니다
- Notion: 노트를 Notion 페이지로 보냅니다 (글은 블록, 손글씨는 그림)

## 구조

화면 코드는 하나(`app/`, 프레임워크 없는 HTML·CSS·JS, 100KB 이하)이고 이것을 두 가지로 포장합니다.

| 폴더 | 내용 |
| --- | --- |
| `app/` | 공용 화면 코드. 브라우저에서 그대로 열어도 동작합니다 (SFTP 제외) |
| `desktop/` | PC 프로그램. Tauri로 포장해 Windows 설치 파일을 만듭니다. Electron과 달리 브라우저를 통째로 넣지 않아 작습니다 |
| `mobile/` | Android 앱. Capacitor로 포장합니다 (APK 약 4MB) |

SFTP 접속과 Notion·Google 요청은 웹 화면이 직접 못 하므로 PC는 Rust(`desktop/src-tauri/src/main.rs`), Android는 Java(`mobile/android/app/src/main/java/com/sparkhub/cloudnote/CloudBridgePlugin.java`)가 같은 모양의 `http`, `sftp` 명령으로 대신합니다.

## 설치 파일 받기

GitHub의 Actions 탭에서 "Cloud Note build" 실행 결과를 열면 아래 두 파일을 받을 수 있습니다.

- `cloud-note-windows`: Windows 설치 파일 (`CloudNote_..._x64-setup.exe`)
- `cloud-note-android`: Android 설치 파일 (`app-debug.apk`). 휴대폰에서 "출처를 알 수 없는 앱 설치"를 허용해야 합니다

## 클라우드 설정

앱 왼쪽 위 ⚙ 설정에서 고릅니다. PC와 휴대폰에 같은 값을 넣으면 서로 맞춰집니다.

### SFTP 서버

호스트, 포트, 사용자, 비밀번호(또는 개인 키), 서버 폴더를 넣고 "연결 테스트"를 누릅니다. 폴더가 없으면 만듭니다. 처음 접속한 서버의 호스트 키를 기억해 두고, 나중에 달라지면 비밀번호를 보내기 전에 멈추고 알려 줍니다.

### Google Drive

Google이 앱마다 자기 "OAuth 클라이언트"를 요구하므로 한 번만 만들어 주세요.

1. [Google Cloud 콘솔](https://console.cloud.google.com/)에서 프로젝트를 만들고 "Google Drive API"를 사용 설정합니다.
2. "OAuth 동의 화면"을 만들고 게시 상태를 "프로덕션"으로 바꿉니다. "테스트" 상태로 두면 7일마다 다시 로그인해야 합니다. 이 앱이 쓰는 권한(`drive.file`, 앱이 만든 파일만 접근)은 Google 심사가 필요 없습니다.
3. "사용자 인증 정보"에서 OAuth 클라이언트 ID를 만듭니다. 유형은 "TV 및 입력 제한 기기"입니다.
4. 앱 설정에 클라이언트 ID와 보안 비밀번호를 넣고 "Google 계정 연결"을 누른 뒤, 화면에 나온 코드를 안내된 주소에 입력합니다.

노트는 내 드라이브의 `CloudNote` 폴더에 노트마다 JSON 파일 하나로 저장됩니다.

### Notion

1. [Notion 통합 만들기](https://www.notion.so/profile/integrations)에서 내부 통합을 만들고 토큰을 복사합니다.
2. 노트를 모아 둘 Notion 페이지를 열어 "연결"에 그 통합을 추가합니다.
3. 앱 설정에 토큰과 그 페이지 주소를 넣습니다.

편집 화면의 "Notion" 버튼으로 노트 하나를 보내거나, "자동으로 보내기"를 켜 두면 동기화할 때 고친 노트를 함께 보냅니다. 다시 보내면 예전 페이지는 Notion 휴지통으로 옮기고 새 페이지를 만듭니다. Notion에서 고친 내용을 앱으로 가져오지는 않습니다.

## 직접 빌드

```bash
# PC (Rust와 Node 필요). 결과: desktop/src-tauri/target/release/bundle/nsis/
cd desktop && npm ci && npx tauri build

# Android (JDK 17과 Android SDK 필요). 결과: mobile/android/app/build/outputs/apk/debug/
cd mobile && npm ci && npm run apk

# SFTP 시험 (실제 SSH 서버 필요)
cd desktop/src-tauri && SFTP_TEST=호스트:포트:사용자:비밀번호 cargo test
```

### Spark(Linux ARM64)에서 한 번에 빌드

```bash
./build-spark.sh            # APK + Windows 설치 파일 → dist/
./build-spark.sh android    # APK 만
./build-spark.sh windows    # Windows 설치 파일만
```

sudo 없이 동작합니다. Windows용은 Rust `x86_64-pc-windows-gnullvm` 대상과 llvm-mingw, NSIS로 교차 빌드하며, 도구는 처음 실행할 때 `.buildenv/`(약 2GB, git 제외)에 받습니다. Android는 `~/Android/Sdk`와 ARM용 aapt2(`ARM_AAPT2`, 기본은 doc-viewer의 것)를 씁니다. 교차 빌드한 설치 파일에는 `WebView2Loader.dll`이 함께 들어갑니다.

## 알아 둘 점

- 클라우드 비밀번호와 토큰은 각 기기의 앱 저장소에 평문으로 저장됩니다. 기기 잠금을 쓰는 것을 권합니다.
- Android 앱은 저장소에 들어 있는 개발용 키(`mobile/android/app/debug.keystore`)로 서명합니다. 덮어 설치가 되게 하려는 것이며, 스토어에 올릴 때는 별도 키가 필요합니다.
- iPhone·Mac용은 만들지 않았습니다. 같은 코드로 가능하지만 Apple 개발자 계정과 Mac이 필요합니다.
