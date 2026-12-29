# 클라우드 노트

PC와 휴대폰에서 같이 쓰는 가벼운 노트 앱입니다. 글자를 치거나 펜·손가락으로 쓰면 기기에 먼저 저장하고, 설정한 클라우드(Google Drive 또는 SFTP 서버)에 자동으로 올려 다른 기기와 맞춥니다.

- 글자 입력: 굵게·기울임·밑줄·취소선, 글자 크기·색·바탕색, 제목, 인용, 글머리·번호·체크 목록, 정렬, 구분선
- 손글씨 도구: 펜, 만년필, 볼펜, 연필, 붓, 수채, 납작펜, 마커, 형광펜, 크레용, 지우개(획·부분), 자유영역 선택, 레이저 포인터. 도구마다 색·굵기·진하기를 따로 기억하고, 자주 쓰는 펜을 저장해 둘 수 있습니다
- 색: 60색 색상표, 최근 쓴 색, 직접 고르기(색상판·HEX), 화면에서 색 따오기(스포이트)
- 자유영역 선택: 올가미로 묶어 옮기기·크기·회전·복제·복사·색과 굵기 바꾸기·삭제·글자로 바꾸기
- 필기 보조: 도형 자동 보정(선·네모·동그라미), 레이어(최대 6개), 확대 필기창
- 손글씨를 글자로: 선택한 필기나 노트 전체를 글자로 읽고, 읽은 내용으로 손글씨 노트도 검색합니다. 인식은 기기 안에서 합니다 (Android는 ML Kit, 처음 한 번 인식 자료 약 20MB 내려받음. Windows는 설치된 필기 인식기 사용). 브라우저에서는 쓸 수 없습니다
- 노트 배경: 종이 색과 무늬(줄·모눈·점), 템플릿 8종
- 정리: 폴더, 태그, 즐겨찾기, 전체 검색, 휴지통(30일 뒤 비움), 버전 기록(이 기기에만, 노트마다 20개)
- 넣기: 사진, 촬영·문서 스캔(대비 보정), 파일 첨부(8MB까지), PDF를 불러와 그 위에 필기(80쪽까지)
- 내보내기: 그림(PNG)으로 저장, 인쇄·PDF로 저장
- 노트 잠금(비밀번호, Android는 지문·얼굴도 가능)과 어두운 화면
- 앱 스스로 업데이트: 새 버전이 있으면 알려 주고 받아서 설치합니다
- 오류 신고: 설정의 「오류 신고」에서 한두 줄 적어 보냅니다. 함께 가는 것(버전, 기기, 설정의 켜짐·꺼짐, 최근에 누른 단추 이름)을 보내기 전에 보여 주고, 노트 내용은 보내지 않으며 경로와 메일 주소는 지웁니다. 못 보낸 신고는 20건·30일까지만 두고 오래된 것부터 지웁니다
- 필압: S펜 같은 필압 펜으로 쓰면 누르는 힘에 따라 굵기가 달라집니다. 마우스·손가락으로 쓸 때 붓은 속도로 흉내 냅니다
- 팜 리젝션: 펜이 닿아 있거나 화면 가까이 있는 동안, 그리고 뗀 뒤 0.7초 동안은 터치를 무시합니다. 넓게 닿은 터치도 손바닥으로 보고 무시하며, 손바닥이 먼저 닿아 그어진 획은 펜이 닿는 순간 취소합니다
- 글 위에 바로 필기할 수 있고, 형광펜은 글자를 가리지 않습니다
- 펜을 한 번 쓰면 손가락은 화면을 미는 데 쓰입니다 ("손가락으로 쓰기"로 바꿀 수 있음)
- 자동 동기화: 고친 뒤 몇 초 안에, 앱을 열 때, 1분마다. 두 기기에서 같은 노트를 동시에 고치면 최신 것을 남기고 다른 쪽은 "(충돌 사본)"으로 보관합니다. 첨부 파일과 PDF 쪽 그림도 같이 올립니다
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

설정에서 저장 위치를 Google Drive로 고르고 "Google로 로그인"을 누르면 됩니다.

- 휴대폰(Android): 휴대폰에 있는 Google 계정을 고르고 허용을 누르면 끝납니다.
- PC: 브라우저가 열리면 계정을 고르고 허용을 누릅니다.

Google은 앱마다 자기 "OAuth 클라이언트"를 요구하므로, 앱을 만드는 사람이 Google Cloud 콘솔에서 아래를 한 번 해 둬야 합니다. PC와 휴대폰이 같은 파일을 보려면 **둘을 같은 프로젝트에** 만들어야 합니다.

1. [Google Cloud 콘솔](https://console.cloud.google.com/)에서 프로젝트를 만들고 "Google Drive API"를 사용 설정합니다.
2. "OAuth 동의 화면"을 만들고 게시 상태를 "프로덕션"으로 바꿉니다. "테스트" 상태로 두면 7일마다 다시 로그인해야 합니다. 이 앱이 쓰는 권한(`drive.file`, 앱이 만든 파일만 접근)은 Google 심사가 필요 없습니다.
3. "사용자 인증 정보"에서 OAuth 클라이언트 ID를 두 개 만듭니다.
   - 유형 "Android": 패키지 이름 `com.sparkhub.cloudnote`, SHA-1 지문 `83:57:A6:C2:97:F9:E7:89:50:FA:91:3F:41:08:56:F5:28:35:F3:C5` (저장소의 개발용 키). 앱에 넣을 값은 없습니다.
   - 유형 "데스크톱 앱": 받은 클라이언트 ID와 보안 비밀번호를 `app/js/oauth.js`에 넣고 PC 프로그램을 다시 빌드합니다. 다시 빌드하지 않으려면 PC 설정의 "직접 넣기"에 적어도 됩니다.

"직접 넣기"의 "코드를 입력해서 연결"은 예전 방식(유형 "TV 및 입력 제한 기기" 클라이언트)이며 그대로 쓸 수 있습니다.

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

- 노트 잠금은 이 기기에서 열 때 비밀번호를 묻는 가림막이며 내용을 암호화하지 않습니다. 비밀번호는 기기마다 따로 정합니다.
- 노트에서 지운 첨부 파일은 클라우드에 남습니다(자동 정리 없음).
- Android 앱은 손글씨 인식 라이브러리 때문에 64비트 ARM 기기용으로만 만듭니다.
- Windows에서 손글씨를 글자로 바꾸려면 해당 언어의 "필기" 기능이 Windows에 설치돼 있어야 합니다(한국어 Windows에는 보통 들어 있음).
- 클라우드 비밀번호와 토큰은 각 기기의 앱 저장소에 평문으로 저장됩니다. 기기 잠금을 쓰는 것을 권합니다.
- Android 앱의 서명 키는 비밀값이라 저장소에 없습니다. Spark 의 `~/.config/cloud-note/`(release.jks, keystore.properties)에 있고 빌드가 그것으로 서명합니다. 이 키를 잃으면 덮어 설치(업데이트)를 못 하므로 따로 백업해 둡니다. 키가 없는 곳에서 빌드하면 개발용 키로 서명되며 그런 빌드는 게시하지 않습니다(`tools/release.sh` 가 `mobile/android/signing-cert.sha256` 과 비교해 막습니다).
- 1.9 까지는 저장소에 있던 개발용 키로 서명했습니다. 2.0 부터는 예전 키에서 새 키로 넘어가는 증명(APK 서명 v3 키 교체, `lineage.bin`)을 붙여 서명하므로 1.9 위에 그대로 업데이트됩니다. Android 9 이상은 새 키를, Android 8 은 예전 키를 봅니다. Google 로그인용 Android 클라이언트에는 예전 키와 새 키의 SHA-1 을 모두 등록합니다.
- iPhone·Mac용은 만들지 않았습니다. 같은 코드로 가능하지만 Apple 개발자 계정과 Mac이 필요합니다.

## AI 도우미

노트 위쪽의 **AI 도우미** 버튼을 누르면 요약, 할 일 뽑기(체크리스트), 맞춤법·문장 다듬기, 공손하게, 간결하게, 번역을 쓸 수 있다. 글자 영역에서 글을 골라 두면 그 글만, 아니면 노트 전체(읽어 둔 손글씨 포함)를 처리한다. 결과는 고친 뒤 노트에 넣거나 고른 글과 바꾼다.

- **휴대폰**: 1,500자 이하의 글은 기기 안의 AI(Gemini Nano, ML Kit GenAI Prompt API)가 먼저 처리한다. 무료이고 글이 기기 밖으로 나가지 않는다. Galaxy S24 이후 같은 지원 기기에서만 되며, 안 되거나 글이 길면 Spark 로 넘어간다.
- **PC 와 그 밖**: 내 Spark 서버의 중계(`server/relay.py`)가 그 컴퓨터에 로그인된 Claude CLI 를 불러 처리한다. API 키는 앱에 없다.
- **AI 앱으로 보내기**: 휴대폰은 공유 창으로 Claude·Gemini·ChatGPT 앱에 글을 넘기고, PC 는 글을 복사해 둔다.

손글씨 도구의 **글자로 변환**(도형 보정 옆)은 펜으로 쓴 글씨를 읽어 글자로 넣는다. 기기의 손글씨 인식(Android ML Kit, Windows 필기 인식)을 먼저 쓰고, 없거나 실패하면 필기를 그림으로 만들어 Spark 의 Claude 가 읽는다.

### 중계 서버 (Spark)

```
NOTE_AI_PORT=8460 python3 server/relay.py     # 127.0.0.1 에만 붙는다
python3 server/relay.py --new-token            # 접속 암호(64자)를 새로 만든다. 이때 한 번만 보인다
```

밖에서는 Cloudflare 터널의 서브도메인(기본 `https://api.sonic.pe.kr` → `http://localhost:8460`)으로 들어온다. 서버는 접속 암호의 SHA-256 해시만 보관하고, 앱은 암호를 기기의 보안 저장소(Android Keystore, Windows DPAPI)로 암호화해 둔다. 앱은 요청마다 접속 암호를 보내야 하고, 서버는 암호가 틀리면 401, 1분에 30번을 넘으면 429 로 막는다. Claude 는 도구 없이(파일·명령·웹 접근 불가) 빈 폴더에서 글만 쓴다. 서비스로 띄우는 예시는 `server/cloud-note-ai.service`.

## 업데이트와 오류 접수 (Spark 공통 규칙)

Spark `~/workspace/_template/PROCESS.md` 의 「공통 앱 업데이트」와 「공통 오류 접수」를 따른다. 상세는 `_template/guides/APP-UPDATE.md`, portal `docs/07-ops/FIX-SONIC.md`.

### 업데이트 (update.sonic.pe.kr)
- 주소는 코드에 고정이고 화면에 주소 칸이 없다. 앱 id 는 Android `cloudnote`, Windows `cloudnote-pc`.
- 켤 때 한 번 확인하고(닿지 않으면 조용히 넘어감) 새 버전이 있으면 알림 창과 띠로 알린다. 받은 파일의 SHA-256 이 맞을 때만 설치한다.
- Android 는 「이 출처 허용」이 꺼져 있으면 내려받기 전에 안내하고 설정으로 보낸다. 삼성 폰은 「자동 차단」 안내도 띄운다.

### 오류 접수 (fix.sonic.pe.kr, 계약 v3)
- 예상 못 한 오류(화면 오류, 앱이 죽은 기록)와 PDF 불러오기·업데이트 설치 실패를 기기에 보관했다가 다음 실행 때 보낸다. 노트 내용은 넣지 않는다.
- 기기마다 키 쌍을 만든다. 비밀키는 Android Keystore, Windows 키 저장소(CNG) 밖으로 나가지 않는다. 앱에는 CA 인증서(공개)만 들어 있다.
- 코드: `app/js/fix.js`(등록 요청서, 받은 인증서 확인, 서명한 신고), `FixPlugin.java`·`main.rs` 의 `fixkey`(공개키 알려 주기와 서명만).
- `build-spark.sh` 가 CA 인증서를 `app/fix-ca.json`(git 제외)에 넣는다. 없으면 앱은 오류를 보관만 한다. GitHub Actions 빌드에는 들어가지 않는다.
- 서버에 앱 등록(한 번, Prod DB 쓰기라 사용자 승인 필요): `cd ~/Prod/spark-fix && APP_ENV=prod .venv/bin/python tools/fix_certs.py app-add cloudnote` 와 `cloudnote-pc`.

### 게시
`publish_app.py` 를 직접 부르지 않고 `tools/release.sh` 를 쓴다. 빌드하고, 회귀 검사(`tools/regress/`: 도형 보정, 화면, 오류 접수)와 빌드 결과 검사(버전, prod CA 포함, 포털보다 큰 versionCode)를 통과할 때만 게시한 뒤 `update:true` 와 sha256 을 확인한다.

```bash
tools/release.sh --dry                 # 게시 없이 빌드와 검사만
tools/release.sh --notes '변경 내용'    # 사용자가 게시를 승인했을 때
```
