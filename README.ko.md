# NAI Blue

<p align="center">
  <img src="public/nai-blue.png" alt="NAI Blue 로고" width="128" height="128">
</p>

<p align="center">
  NovelAI 이미지를 기획하고, 만들고, 정리하는 데스크톱·Android 작업공간
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <a href="./README.ko.md">한국어</a> ·
  <a href="./README.ja.md">日本語</a>
</p>

> NAI Blue는 독립 커뮤니티 클라이언트이며 NovelAI와 제휴하거나 공식 승인을 받은 제품이 아닙니다.

![이미지 만들기: 그림 설명과 장수를 모아 둔 폴더](docs/images/ko-make-images.png)

## 할 수 있는 일

| 화면 | 용도 |
|---|---|
| **이미지** | 3단 작업공간입니다. 왼쪽 상시 **생성 도크** 최상단에서 **단일 \| 다수**(`Alt+I` / `Alt+V`)를 전환하고, 가운데 구획은 앱 실행 시 기본으로 열리는 **목적별 순차 위키 설명서**(`F1`)와 **씬·이미지 갤러리**·**대형 캐릭터 매트릭스**를 오가며, 오른쪽에는 유동적으로 여닫는 **폴더 탐색기**(`Alt+A`)를 둡니다. |
| **단일 모드** | 왼쪽 도크의 5단계(프롬프트·UC·캐릭터·레퍼런스·출력)에서 모델과 설정을 고르고, 선택한 폴더에 한 장씩 바로 생성하거나 선택한 씬을 편집합니다. |
| **다수 모드** | 왼쪽 도크에서 씬을 고르고 가운데 넓은 매트릭스에서 캐릭터를 조합한 뒤, 도크 하단의 **실행 규칙**(`F4`)을 확인하고 우하단 플로팅 실행 레이어(`Ctrl/Cmd+Enter`)로 묶음 생성을 시작합니다. |
| **프리셋 · 캐릭터** | 화풍·구도 프리셋(씬에 연결 또는 풀어쓰기)과 캐릭터 프롬프트·참조 이미지를 폴더별로 관리합니다. |
| **스마트 툴** | 인페인팅, Image to Image, 선화·스케치·색칠·표정·이미지 정리, 업스케일, Enhance, 모자이크, Pixel Snap, 배경 제거, 그림체 분석을 과금·실행 층위(Opus 무료 / Anlas 과금 / 로컬 처리 / 외부 전송)로 정리해 제공합니다. |
| **그림체 연구소** | 작가 태그 조합을 만들고 1:1 블라인드 겨루기와 진화로 취향 화풍을 찾아 프리셋으로 저장합니다. |
| **데이터 · 설정** | 이미지 최대 500장 메타데이터 읽기, 30일 휴지통, 선택형 R2 업로드, 백업·복원, 기기 연결, AI 접속(MCP), 테마·밝기, NovelAI 계정 보관함, 저장 위치, 단축키를 관리합니다. |

앱을 실행하면 가운데 구획에 **목적별 순차 위키 설명서**가 바로 열립니다. 이미지·데이터·설정에서는 `F1`로 위키를(프리셋·캐릭터·스마트 툴·그림체 연구소에서는 각 화면 안내를) 열고, 이미지 화면에서 `Alt+I` / `Alt+V`로 **단일 | 다수**를 전환하며(스마트 툴에서는 `Alt+V`가 거쳐 온 길로 이동), `Ctrl/Cmd+Enter`로 현재 화면의 주 동작을 실행합니다.

![단건 생성: 네 칸으로 나뉜 프롬프트 패널, 모델 설정, 이미지 생성 버튼](docs/images/ko-single.png)

![도구 메뉴: 제작 보조, 보관, 데이터, 패널 항목과 단축키](docs/images/ko-tools.png)

## 설치

[GitHub Releases](https://github.com/bluehair-blue/NAI-Blue/releases/latest)에서 운영체제에 맞는 설치 파일을 받으세요.

- Windows: `x64-setup.exe`를 사용합니다. 관리형 환경을 위한 MSI도 제공합니다.
- macOS: Apple Silicon은 `aarch64`, Intel Mac은 `x64` 빌드를 사용합니다. Gatekeeper가 손상되었다는 경고를 띄우면 이 저장소에서 받은 파일인지 확인한 뒤 터미널에서 `xattr -cr "/Applications/NAI Blue.app"`을 실행하세요.
- Android: 서명된 universal APK를 설치합니다. APK를 연 앱에 '알 수 없는 앱 설치' 권한을 허용해야 할 수 있습니다.

## 처음 쓰기

본인의 NovelAI 계정이 필요합니다. 앱을 켜면 가운데 구획에 **목적별 순차 위키 설명서**(`F1`, `/` 즉시 검색)가 바로 열려 목적별로 1단계부터 안내합니다.

1. **설정 → NovelAI 계정**에서 Credential Vault 잠금을 풀고 NovelAI 토큰을 넣어 검증합니다. 토큰은 운영체제의 보관소로 암호화됩니다.
2. **설정 → 저장 위치**(또는 왼쪽 도크 **5 출력**)에서 이미지 저장 위치와 형식, 메타데이터 처리 방식을 고릅니다: **메타데이터 포함**, **사이드카만 작성**, **이미지 메타데이터 제거 후 사이드카 작성**.
3. 한 장씩 바로 뽑을 때는 왼쪽 도크 **단일**(`Alt+I`)에서 생성하고, 씬×캐릭터를 대량 양산할 때는 **다수**(`Alt+V`)로 전환해 `Ctrl/Cmd+Enter`로 시작합니다.
4. 하단 대기열 트레이나 **다수 → 진행 상황**에서 진행률을 확인합니다.

Cloudflare R2 업로드는 선택 사항입니다. 원격 저장이 필요할 때만 **데이터 → R2 업로드**에서 설정하세요.

## 메타데이터 가져오기

**이미지** 화면에 이미지를 끌어다 놓으면 생성 설정을 씬·프리셋·캐릭터로 바로 복원합니다. **데이터 → 이미지 정보 읽기**에서는 한 번에 500개까지 읽습니다. PNG·WebP·JPEG 이미지(NAIS2·NAIS3로 만든 이미지 포함), `.nai-blue.json` 사이드카, 지원되는 외부 사이드카 JSON을 읽습니다.

## 폴더, 기기, 개인정보

- 폴더마다 저장 위치, 공통 그림 설명, R2 업로드 여부를 따로 둡니다.
- **데이터 허브 → 기기 연결**에서 데스크톱과 모바일 앱을 연결해 데이터를 옮깁니다.
- **스마트 툴**의 배경 제거와 그림체 분석은 선택한 이미지를 외부 Hugging Face Spaces로 보냅니다. NovelAI 토큰은 보내지 않습니다.
- Android에서 데스크톱 전용 기능은 이유와 대안과 함께 그대로 표시됩니다.

## AI 에이전트

**데이터 허브 → AI 편집**에서 등록한 AI 에이전트의 요청을 받을 수 있습니다. 등록된 에이전트는 이 저장소의 MCP 어댑터(`scripts/run-agent-mcp-stdio.mjs`)로 프롬프트, 생성 설정, 저장 위치를 읽고, 검증된 편집을 제출하고, 생성을 요청합니다. 편집과 생성을 매번 승인할지는 등록한 접속마다 직접 정합니다.

연결 방법은 [ADR-013](docs/architecture/ADR-013-agent-folder-production.md)에, 자동화 에이전트가 지킬 규칙은 [AGENTS.md](AGENTS.md)에 있습니다.

## 문제 해결과 오류 제보

제보 전 다음을 확인하세요.

1. 같은 입력으로 한 번 다시 시도하고 실패한 정확한 단계를 기록합니다.
2. **도구 → 진단 로그 열기**를 고릅니다.
3. 관련 이벤트에서 **정제된 로그 복사**나 **JSON 내보내기**를 씁니다.
4. 최신 릴리즈 안내와 기존 [이슈](https://github.com/bluehair-blue/NAI-Blue/issues)를 확인합니다.

[버그 리포트](https://github.com/bluehair-blue/NAI-Blue/issues/new?template=bug_report.yml)에는 다음을 포함하세요.

- NAI Blue 버전, 운영체제, 설치 방식
- 가장 짧은 재현 순서
- 기대한 결과와 실제 결과
- 표시된 `DiagnosticCode`와 정제된 로그
- 토큰·경로·프롬프트·비공개 메타데이터를 가린 스크린샷

NovelAI 토큰, Cloudflare secret, 서명 키, 원본 자격 증명 백업, 검토하지 않은 비공개 사이드카는 첨부하지 마세요. 보안 취약점은 공개 이슈 대신 저장소의 비공개 Security Advisory로 제보하세요.

## 소스 빌드

Node.js 24 LTS, npm, Rust 1.93 이상, Tauri용 네이티브 빌드 도구가 필요합니다. 태거 sidecar를 다시 빌드할 때는 Python 3.11도 필요합니다.

```bash
git clone https://github.com/bluehair-blue/NAI-Blue.git
cd NAI-Blue
npm ci
npm run tauri dev
```

주요 검사 명령:

```bash
npm run lint
npm run test:composition
npm run build
npm run tauri build
```

`npm run tauri build`는 데스크톱 앱을 만듭니다. Android 빌드와 릴리즈 절차는 [RELEASING.md](./RELEASING.md)에, 디자인 계약은 [DESIGN.md](./DESIGN.md)에, 구조 결정 기록은 [docs/README.md](./docs/README.md)에 있습니다.

## 크레딧 및 라이선스

NAI Blue는 [NAIS2](https://github.com/sunanakgo/NAIS2)에서 출발했고, 와일드카드와 씬 작업 흐름은 [NAIA2.0](https://github.com/DNT-LAB/NAIA2.0)과 [SDStudio](https://github.com/sunho/SDStudio)도 참고했습니다.

[GPL-3.0](./LICENSE) 라이선스로 배포합니다.
