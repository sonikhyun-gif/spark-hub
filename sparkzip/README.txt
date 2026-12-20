SparkZip - 가볍고 빠른 Windows 압축 프로그램
================================================

[설치]
1. SparkZip-Setup-<버전>.exe 를 실행합니다. (처음엔 SmartScreen 경고 → "추가 정보 → 실행")
2. "설치할까요?" 에서 [예] 를 누르면 끝입니다. (관리자 권한 필요 없음)
   - 설치 위치: %LOCALAPPDATA%\Programs\SparkZip
   - 탐색기 우클릭 메뉴, 시작 메뉴 바로 가기가 추가됩니다.
   - [아니요] 를 누르면 설치 없이 그 자리에서 실행합니다.

[우클릭 메뉴]
- 파일/폴더 → SparkZip 압축하기
    · 압축하기...        : 이름, 형식(ZIP/7Z/TAR/TAR.GZ/TAR.BZ2/TAR.XZ), 레벨, 암호, 분할 크기 지정
    · ZIP으로 바로 압축  : 대화상자 없이 바로 이름.zip 생성
    · 7Z로 바로 압축     : 대화상자 없이 바로 이름.7z 생성
- 압축 파일 → SparkZip 압축 풀기
    · 여기에 풀기                 : 안에 항목이 하나면 그대로, 여러 개면 압축 파일 이름의 폴더를 만들어 풂
    · 압축 파일 이름의 폴더에 풀기 : 항상 폴더를 만들어 풂 (폴더 안에 같은 이름 폴더가 또 생기지 않게 정리)
    · 다른 위치에 풀기...          : 위치를 골라서 풂
    · 압축 파일 열기               : 내용 보기, 일부만 꺼내기, 끌어서 꺼내기, 추가/삭제, 검사
- 여러 개를 한꺼번에 선택해도 한 창에서 차례로 처리합니다.
- Windows 11 에서는 우클릭 후 "더 많은 옵션 표시"(Shift+F10) 안에 있습니다.
  SparkZip [설정] 에서 "Windows 11: 바로 보이게"를 켜면 전체 메뉴가 바로 나옵니다.

[지원 형식]
- 압축: ZIP(AES-256 암호), 7Z(암호 + 파일 이름 암호화), TAR, TAR.GZ, TAR.BZ2, TAR.XZ, 분할 압축
- 풀기: 7Z, ZIP, ZIPX, RAR(RAR5 포함), TAR, GZ, TGZ, BZ2, XZ, LZMA, ZST, Z, ISO, IMG, CAB, ARJ, LZH/LHA,
        CPIO, RPM, DEB, WIM, XAR, DMG, VHD/VHDX, 분할 파일(.001, .part1.rar, .z01 등)
- 지원하지 않음: ALZ, EGG (국내 전용 형식)

[업데이트]
- 도구 모음의 [업데이트] 버튼, 또는 시작할 때 하루 한 번 자동 확인 (상태 표시줄에 "새 버전" 표시)
- Spark portal(Tailscale, http://100.100.251.31:1156)에서 새 버전을 받아 SHA-256 확인 후 자동 설치·재시작
- portal 주소는 [설정]에서 바꿀 수 있습니다. Tailscale이 꺼져 있으면 조용히 넘어갑니다.

[오류 신고]
- 작업이 실패하거나 프로그램이 비정상 종료되면 그 작업의 로그를 %LOCALAPPDATA%\SparkZip\logs\pending 에 남깁니다.
  (성공한 작업의 로그는 바로 지웁니다. 암호는 기록하지 않습니다.)
- 다음에 SparkZip을 실행하면 오류 접수 서버로 보내고 지웁니다. [설정]에서 끌 수 있습니다.

[제거]
Windows 설정 > 앱 > 설치된 앱 > SparkZip > 제거

[압축 엔진]
7-Zip 26.06 (Copyright (C) Igor Pavlov) 의 7z.exe / 7z.dll 을 그대로 사용합니다 (설치 파일 안에 포함).
라이선스: GNU LGPL + unRAR 제한 (License-7zip.txt 참고). 소스: https://www.7-zip.org
