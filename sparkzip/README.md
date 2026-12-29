# SparkZip

가볍고 빠른 Windows 압축/해제 프로그램. 탐색기 우클릭 메뉴에서 바로 압축하고 풀 수 있습니다.

- **앱**: C# / .NET Framework 4.8 WinForms 단일 exe (Windows 10/11 기본 포함 런타임, 별도 설치 불필요)
- **엔진**: 공식 7-Zip 26.06 `7z.exe` + `7z.dll` (빌드할 때 내려받고 SHA-256으로 검증, 저장소에는 넣지 않음)
- **설치**: 사용자 단위(HKCU, `%LOCALAPPDATA%\Programs\SparkZip`), 관리자 권한 불필요

사용법은 [README.txt](README.txt) (배포 zip에 함께 들어감).

## 구조

| 파일 | 역할 |
|---|---|
| `src/SparkZip/SevenZip.cs` | 7z.exe 실행, 진행률(-bsp) 파싱, 목록(-slt) 파싱, `.tar.gz` 파이프 처리 |
| `src/SparkZip/Engine.cs` | 압축/풀기 동작 (스마트 풀기, 폴더 중첩 방지, 분할, 암호) |
| `src/SparkZip/Jobs.cs` | 작업 단위, 암호 재입력 흐름 |
| `src/SparkZip/ProgressForm.cs` | 진행 창 (작업 큐, 취소, 오류 요약) |
| `src/SparkZip/MainForm.cs` | 압축 파일 탐색 창 (열기, 일부 꺼내기, 끌어서 꺼내기, 추가/삭제, 검사) |
| `src/SparkZip/CompressDialog.cs`, `SettingsForm.cs` | 압축하기 대화상자, 설정 |
| `src/SparkZip/ShellIntegration.cs` | 우클릭 메뉴 등록(계단식 메뉴, `SystemFileAssociations`), Win11 전체 메뉴 옵션 |
| `src/SparkZip/Installer.cs` | 사용자 단위 설치/제거, 시작 메뉴, "앱" 목록 등록 |
| `src/SparkZip/Program.cs` | 명령 처리, 여러 파일 선택 시 프로세스 합치기(named pipe) |
| `src/SparkZip/ErrorReports.cs`, `ReportForm.cs`, `Privacy.cs` | 오류 기록과 보관 상한, 「오류 신고」 창, 신고에서 이름과 경로 지우기 |
| `src/SparkZip/SelfTest.cs` | `SparkZip.exe --selftest <dir>`: 전 형식 왕복, 암호, 분할, 메뉴 등록, 창 스크린샷 |

## 명령줄

```
SparkZip.exe                       메인 창
SparkZip.exe open <archive>        압축 파일 열기
SparkZip.exe x-smart <archives…>   여기에 풀기 (스마트)
SparkZip.exe x-folder <archives…>  압축 파일 이름의 폴더에 풀기
SparkZip.exe x-to <archives…>      다른 위치에 풀기
SparkZip.exe a-dialog <files…>     압축하기 대화상자
SparkZip.exe a-zip|a-7z <files…>   바로 압축
SparkZip.exe --install | --uninstall | --register | --unregister
SparkZip.exe --selftest <dir>
```

## 빌드

Windows: `.github/workflows/sparkzip.yml` 이 빌드 → 자체 테스트 → `SparkZip-<버전>.zip` 아티팩트를 만듭니다.

Linux에서 빌드(실행은 Windows에서):

```
tools/fetch-7zip.sh engine
dotnet build src/SparkZip/SparkZip.csproj -c Release -o out
```

신고 부분만 Linux(mono)에서: `SparkZip.exe --selftest-report <dir>`, spark-fix 서버 코드와 끝까지: `bash sparkzip/tests/e2e.sh`
