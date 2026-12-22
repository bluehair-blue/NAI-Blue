# NAI Blue 문서 인덱스

저장소와 문서를 찾는 시작점이다. 제품 소개는 루트 [README](../README.ko.md)에, 변경 이력과 검증 근거는 Git 커밋 메시지에 있다.

## 지금 상태

- 사용본: 등록된 Windows 설치 `E:/AI_Project_Library/projects/nais/NAI Blue/NAI-Blue.exe` 하나만 쓴다. 1.6.1 로컬 설치본(`2026-12-21`, SHA-256 `630b5b5818cec320df15637c200743dd8de47c71047d01c0c199744db42ec890`, 소스 `a7358c7` — ISO 12646 무채색+원색 블루 팔레트, 타이포 스케일 +45%, 2D 몬드리안 복합 그리드, EditSheet 블록 정렬·프롬프트 하단 밀착, 모바일 3-B 및 390px 바 수정 포함). `scripts/inspect-agent-runtime.ps1`로 다시 확인한다.
- 릴리즈: 1.6.1(태그 `v1.6.1`, 커밋 `8ebaffd`)이 2026-12-08에 게시됐다(Windows·macOS 설치 파일과 Android APK). 같은 날 1.6.0(`78130ea`)도 게시됐다. 절차는 [RELEASING.md](../RELEASING.md).
- MCP 어댑터는 이 체크아웃의 최신 커밋을 쓴다. 소스가 바뀌면 기존 MCP 연결을 다시 연결한다.

| 주제 | 문서 | 상태 |
|---|---|---|
| MCP 토큰 효율 재설계 | [ADR-016](./architecture/ADR-016-mcp-token-efficiency.md) | 검증중. 실제 에이전트의 생성 한 바퀴는 미측정 |
| MCP 호출 마감·재개·실행 이력 | [ADR-017](./architecture/ADR-017-mcp-call-deadline-and-execution-history.md) | 사용본 |
| 요청별 구간 시간, 프리뷰, 로컬 이미지 등록 | [ADR-018](./architecture/ADR-018-agent-timings-previews-import-location.md) | 사용본 |
| Scene의 Precise Reference와 프리셋 보관 | [ADR-019](./architecture/ADR-019-scene-precise-references-and-preset-archive.md) | 사용본. 보관함 화면과 레퍼런스를 묶은 실제 생성은 미확인 |
| 씬 폴더와 파일 이름 규칙, 단일 이미지 | [ADR-023](./architecture/ADR-023-scene-folders-and-file-names.md) | 검증중. QA 창에서 저장·덮어쓰기·이름 변경을 확인했고 설치본과 실제 생성은 미확인 |
| V5 Precise Reference | [ADR-020](./architecture/ADR-020-v5-precise-reference.md) | 사용본. NovelAI에 실제로 보낸 생성과 설정 창은 미확인 |
| 화면 감사 개선 | [의도](./의도/화면%20감사%20개선.md), [구현 계획](./의도/화면%20감사%20개선%20구현%20계획.md) | 사용본. 영어·일본어 헤더 보완은 1.5.0부터 |
| 의존성 일괄 갱신(Rust 1.93, Tauri 2.12) | 커밋 `f369055`~`18ef534` | 사용본(2026-11-27 설치, 사용자가 이미지 2장 생성 확인, 공개 MCP 읽기 응답 확인). macOS와 Android는 1.5.1 릴리즈 실행에서 빌드가 성공했고 실행 동작은 미확인, 1.5.1부터 |
| 생성 화면 다시 만들기 | [새 생성 화면 적용](./의도/새%20생성%20화면%20적용/INDEX.md) | 사용본(1.6.0→1.6.1 출시·설치). 0~13단계 구현·Android 15 가상 기기 검증·14단계 데스크톱 QA(342/2,000 Anlas)·`main` 병합·`v1.6.1` 출시와 설치본 교체를 마쳤다. `s24-ultra` 실기 최종 검증·다국어 번역·1.6.1 실앱 육안 확인이 남았다 |
| 영어·일본어 다국어 정비 | `src/i18n/locales/` | 검증중. 1.6.x 새 화면에서 참조하는 `t(...)` 키 636개 중 235개가 `ko`/`en`/`ja`에 미등록 상태이며(한국어 폴백), UI 파일 63곳의 문구 정리와 번역이 남았다 |

진행 중인 큰 작업은 [의도 인덱스](./의도/INDEX.md)에 있다.

## 문서

| 경로 | 내용 |
|---|---|
| `architecture/` | 결정 기록 ADR-001~023, [영속화 지도](./architecture/persistence-map.md), import graph |
| `guides/` | [V5 프롬프트 가이드](./guides/v5-prompting.md) (`v5-prompting`), [V5 Precise Reference 가이드](./guides/v5-reference.md) (`v5-reference`) |
| `research/` | V5 프롬프트와 작가 태그 연구, 프롬프트 메타데이터 빈도 정렬 |
| `의도/` | 큰 작업의 의도와 구현 계획 |
| [AGENTS.md](../AGENTS.md) | 에이전트 MCP 사용 규칙, Windows 실행 환경, 검증 명령 |
| `images/` | README 스크린샷. 걷어낸 옛 생성 화면을 찍은 것이고, 새 화면이 생기면 다시 찍는다 |
| `releases/evidence/queue-edge-benchmark.json` | 대기열 벤치마크 기준선. 테스트와 벤치마크 스크립트가 이 경로를 참조한다 |
| `local/`, `_trash/` | Git에 넣지 않는 로컬 자료. 현재 동작의 기준은 소스 코드와 추적된 문서다 |

2026-11-27에 9월의 phase 검증 기록, 1.0.0 인수인계 문서, 지난 릴리즈 기록과 성능 보고서를 저장소에서 내렸다. ADR의 `git show fd72fc3:…` 표기가 그 파일을 Git 이력에서 꺼내는 명령이다. `refs/archive/tasks/startup-responsiveness/initial-worktree`(`9df1790`)는 시작 응답성 작업 전의 미커밋 소스를 보존한 ref이고, 이 PC의 체크아웃에만 있다(원격에는 없다).

## 코드

| 경로 | 용도 |
|---|---|
| `src/` | 웹 UI, 도메인, 애플리케이션, 어댑터와 상태 관리 |
| `src-tauri/` | Rust/Tauri 데스크톱·Android 런타임 |
| `cloudflare/` | Cloudflare transfer worker |
| `public/` | Vite가 그대로 배포하는 정적 자산 |
| `tests/` | 단위·계약·특성화·마이그레이션 테스트 |
| `scripts/` | 검증, QA, 빌드와 릴리즈 자동화 |
| `.github/` | CI와 릴리즈 workflow |

루트에는 저장소 진입점(`README*.md`, `LICENSE`, `AGENTS.md`)과 제품·릴리즈 계약(`DESIGN.md`, `RELEASING.md`, `android-release-policy.json`), 각 도구가 표준 위치에서 찾는 설정 파일을 둔다.
