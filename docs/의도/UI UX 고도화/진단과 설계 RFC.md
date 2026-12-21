# NAI Blue UI/UX 디자인 고도화 — 진단과 설계 RFC

상태: **Phase 2 승인 대기 (Gate)**. 프로덕션 UI 코드(`src/`, `index.html`)는 수정하지 않았다.  
기준 커밋: `ecad08d` (`v1.6.1`), 실측 일시: 2026-12-21, 측정 도구: Playwright 1.65.2 + `ui-capture/capture.mjs` (데스크톱 `1440×900`, `1600×960`, 모바일 coarse-pointer `390×844`, Dark/Light 75%, `ko-KR`).

---

## 0. Fail-Loud 사전 고지 (기준선 제약 및 충돌)

1. **`ui-craft` 스킬 미설치:** 지시에서 언급한 `ui-craft` 스킬은 현재 워크스페이스와 전역 스킬 경로(`tools/agent-settings/skills`, `~/.agents/skills`, `~/.claude/skills`, `~/.gemini/...`) 어디에도 설치되어 있지 않다. 대신 요청에 명시된 `DESIGN.md` 불변식, 4개 고도화 제어 축(Subtractive Clarity · Tonal Surface Hierarchy · Typographic & Dense Ergonomics · Anti-AI-Slop), `ui-capture` 실측, Phase 1 Hydrogen 병렬 3기 레퍼런스 휴리스틱을 기준선으로 삼았다.
2. **치명적 부트스트랩 테마 버그 실측 (`theme-store` 지연 로드):** `src/stores/theme-store.ts`를 import하는 지점이 lazy 라우트인 `src/pages/Settings.tsx:49`와 `src/services/backup/backup-restore-coordinator.ts:44`뿐이다. 사용자가 Light 테마나 커스텀 밝기(0~100%)를 저장해 두고 앱을 재시작해 `/`로 진입하면 `/settings`를 방문하기 전까지 `index.html:2`의 `<html class="dark">` 기본값에 고착된다(실측 확인: `localStorage`에 `theme: "light"`가 있어도 `/` 직접 진입 시 `html.className === "dark"`, `bg === oklch(0.202 0.025 239)`). Phase 3의 첫 번째 원자 작업에서 FOUC를 막기 위해 **`src/bootstrap.ts` 최상단에서 동기 미러(`nai-blue-theme-sync-v1`)를 첫 페인트 전에 적용**하고, `src/main.tsx`의 `rehydrateCompositionConnectedStores()`에 `useThemeStore.persist.rehydrate()`를 포함한다.
3. **자동 계약 테스트 사각지대 및 미정의 유령 토큰 (`src/styles/*.css` 및 `index.html`):**
   - `tests/architecture/design-contract.test.ts:111-128`은 `src/components/workbench/*.tsx`만 검사해 CSS 파일과 `index.html`의 계약 위반을 놓치고 있다.
   - **미정의 유령 토큰:** `--shadow-overlay`는 `tailwind.config.js`에만 정의돼 있고 `src/styles/globals.css` `:root`/`.dark`에는 선언돼 있지 않아 fallback 없는 CSS 사용처(`library-workbench.css:503`, `style-lab.css:957`, `data-settings.css:1152`)에서 이미 무효화 상태다(`--radius-card`, `--shadow-float` 등 포함). Step 3-1에서 `--shadow-overlay`를 `globals.css` 정식 CSS 변수로 정의한다.
   - **실측된 계약 위반 전수:** `index.html:17,76,90`(Google Fonts `Inter` 로드·참조, 보라색 `drop-shadow` + `linear-gradient`), `backdrop-filter: blur` **5곳**(`images-workbench.css:229,1692,1906`, `production-popup.css:170`, `workbench.css:1369`), 원시 `oklch(0 0 0 / ...)` 4곳(`images-workbench.css:1471,1637,1691,1702` → `--scrim` 토큰화), `.nb-scroll-cue` 그림자(`images-workbench.css:263`), 단색 호버 `linear-gradient` 꼼수(`workbench.css:136,171,457,775,804,1087`, `library-workbench.css:28`), 패널/카드 1px 보더(`library-workbench.css:220,233`, `smart-tools.css:26,48,156`, `style-lab.css:26,37,169,180`), `.nb-ds-choice-btn` 미세 그림자(`data-settings.css:373`), 미사용 `.shimmer`(`globals.css:227`), 13px 미만 서브스케일(`10~12px`: `images-workbench.css:128,1358,1508-1623,1753,1859`, `LibraryListBlock.tsx:597,653`, `CharacterEditorPanel.tsx:468`, `production-popup.css:1177`).
4. **Coarse-Pointer `44px` 계약 누락·Specificity 역전·시각 팽창 (`globals.css:279` 외):**
   - `@media (pointer: coarse)` 규칙에 nav/toolbar 링크(`a`)와 `<select>`가 누락되어 `390×844` 전 라우트에서 화면당 9~12개 요소가 44px 미만으로 실측되었다. 게다가 단순 태그 셀렉터 `a`(`0,0,1`)를 추가해도 하위 클래스 오버라이드(`.nb-nav-tab.nb-nav-util` 38px, `.nb-image-more-btn`/`.nb-tree-more-btn` 36px, `.nb-lab-mobile-scroll-cue`/`.nb-ds-mobile-scroll-cue` 32px, `.nb-cols-toggle button` 38×36px)가 Specificity에서 이기므로, 문장 내 인라인 링크는 건드리지 않고 nav/toolbar 인터랙티브 링크와 하위 클래스 오버라이드를 직접 44px 이상으로 교정한다.
   - 반대로 작은 시각 원/썸네일 버튼에 `min-width/height: 44px`가 직접 걸려 44×44로 흉하게 팽창하는 **5곳**(`.nb-lib-card-check`, `LibraryListBlock.tsx:580` 목록 체크박스, `production-popup.css:1287` `.nb-scene-pick-btn`, `images-workbench.css:517` `.nb-sheet-thumb`, `production-popup.css:28` `.nb-tray-shots > button`)은 **시각 요소 크기와 투명 `44×44px` 히트 박스를 분리**한다.

---

## 1. Phase 0 기준선 실측 요약 (36+8건 캡처 · DOM 감사)

### 1.1 핵심 정량 실측표

| 화면 (프로필) | 크롬 점유 | 가로 넘침 | 계약 위반 장식 (blur / shadow / panel border) | 텍스트 잘림 | `tabular-nums` 비율 | 44px 미만 터치 | 핵심 병목 |
|---|---:|---:|---|---:|---:|---:|---|
| `/` 기본 (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 1 · shadow 2 · border 0 | 0 | 0/21 | — | 좌측 폴더↔갤러리 톤 경계 0, 폴더 `추가` 줄바꿈, 플로팅 `2\|4\|8`+40px 허공, Primary 4중 점등 |
| `/` + EditSheet (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 1 · shadow 3 · border 1 | **14건** | 0/32 | — | 중앙 490px에서 **4열 유지 → 카드 폭 77px 폭망**, 시트 상단 크롬 330px 적층, 프롬프트 이중 테두리 |
| `/` + EditSheet (`1600 Dark`) | 150px (15.6%) | 0 | blur 1 · shadow 3 · border 1 | 5건 | 0/32 | — | 1600px에서도 4열 유지로 링크 요약 5건 잘림 |
| `/` + Production (`1440 Dark`) | 150px (16.7%) | 0 | blur 1 · shadow 3 · border 1 | 0 | 0/27 | — | 밀도·구조 우수(**Status Quo 우세**), 팝업 외곽 1px 보더+하드코딩 그림자만 보정 필요 |
| `/presets` (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 0 · shadow 0 · border 1 | 2건 | 9/20 | — | 폴더 `추가` 라벨 누락(아이콘+단축키만), 좌측↔중앙 톤 경계 0, 배치 바 삽입 시 CLS |
| `/characters` (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 0 · shadow 1 · border **4** | 0 | 4/23 | — | 카드 1px 테두리+box-shadow, 5단계 스텝 탭 **2줄 고아(`5 쓰는 씬`)**, 커버 없는 거대 모노그램 |
| `/tools` (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 0 · shadow 0 · border 0(CSS 1px 구분선 3곳) | 0 | 0/11 | — | 4블록 구조 우수(**Status Quo 우세**), **`StyleLab`과 동일한 하단 QueueBar 우측 120px 끊김 계단 버그**(`mountSidePane()` + 340px 고정열), 좌측/중앙 동일 톤+패널 보더 의존, 비활성 Primary 버튼 |
| `/style-lab` (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 0 · shadow 0 · border **3** | 0 | 0/21 | — | **하단 QueueBar 우측 120px 끊김 계단 버그**(`--side` 460px vs `.nb-lab-grid` 340px), 겨루기 카드 보더, 가중치 자릿수 불일치(`1.2/1/0.8`) |
| `/data` (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 0 · shadow 0 · border 0 | 0 | 0/4 | — | 구조 단정(**Status Quo 우세**), 좌측↔중앙 동일 톤, 빈 상세 패널 460px 공백 |
| `/settings` (`1440 Dark/Light`) | 150px (16.7%) | 0 | blur 0 · shadow 3(`choice-btn` 1px) · border 0 | 0 | 0/3 | — | **최우수 2열 톤 분리(Status Quo 대표)**, `choice-btn` 미세 그림자·`tabular-nums`만 최소 정리 |
| `/` (`390×844` coarse) | 상단 **255~295px** + 하단 52px (**36%+**) | 0 | blur 1 · shadow 3 | 1건(대기열) | 0/21 | **12건** | **상단 7단 크롬 적층**, 리모컨 FAB+`▼`+`1\|2\|4` 썸네일 차폐, `a` 태그 44px 미달, 좁은 창 `<kbd>` 줄바꿈 폭발 |
| `/characters` (`390×844` coarse) | 상단 **360px** (**43%**) | 0 | blur 0 · shadow 2 · border 3 | 1건 | 4/23 | **9건** | 상단 6단 크롬 적층, `.nb-lib-card-check`가 44×44 거대 빈 원으로 팽창 |

### 1.2 전사 공통 결함 (Cross-Cutting Findings)
- **타이포 굵기 파편화:** `ui-capture` 실측상 한 화면에 `400, 450, 500, 550, 600, 650, 700` **7종 굵기**와 `11px` 서브스케일(`.nb-tree-missing`, `.nb-lib-row-meta`)이 혼재한다. 굵기를 **3단계(`400` 본문 · `550/600` 컨트롤/강조 · `700` 제목)** 로 정규화하고 모든 메타 텍스트를 `--text-meta`(`13px`) 하한으로 끌어올린다.
- **수치 `tabular-nums` 미적용:** 전 라우트 수치의 대부분(`/` 0/21, `/tools` 0/11, `/style-lab` 0/21, `/settings` 0/3)이 `tabular-nums` 없이 렌더되어 진행률·카운트·가중치 변화 시 가로 흔들림이 발생한다.
- **Primary 강조색 과잉 점등:** 기본 진입 상태에서도 `Alt+G` 활성 구역 배지 + 세그먼트 활성(`씬`, `카드`, `4`) + `작업 폴더부터` + 시트 `생성` 버튼 등 **동시에 4~6곳**이 Solid `--primary`로 발광해 다음 행동 초점이 분산된다.

---

## 2. Phase 1 Hydrogen 병렬 레퍼런스 조사 — 이식할 구조적 휴리스틱

3개 Hydrogen(`high`) 병렬 에이전트가 Capture One, Adobe Lightroom, DaVinci Resolve, Figma, Linear, Eagle, Material 3 Adaptive, Apple HIG에서 추출한 **무경계 3단 톤 계약 이식용 휴리스틱**과 **Fail-Loud 폐기 패턴**을 통합한다.

### 2.1 채택하는 구조적 휴리스틱 (10원칙)
1. **3단 매트 명도 계단 (Luminance-Stepped Zone Separation — Lightroom / Capture One):** 좌측 탐색 레일은 `--background`, 중앙 캔버스·목록은 가장 깊은 `--canvas`(`--surface-view`), 우측 인스펙터·편집 시트는 전경 `--card`(`--surface-edit`)로 배정해 1px 패널 보더 없이도 영역을 분리한다.
2. **스테이지 무침범 원칙 (Zero-Float Stage Integrity — Capture One / Lightroom):** 열 수 전환(`2|4|8`)과 스크롤 큐(`▼`)를 캔버스 위에 띄우지 않고 헤더 인라인 컨트롤과 푸터 `Pager`로 수렴시켜 `padding-top: 40px` 허공과 `backdrop-filter`/그림자를 제거한다.
3. **단일 Primary 초점 예산 (Single-Primary Attention Budget — DaVinci Resolve):** 뷰포트 전체에서 Solid `--primary`는 현재 포커스 구역의 **단일 주 실행 CTA 1곳**(`생성`, `생산 시작`, `실행`, `프리셋 저장`)에만 허용한다. 활성 탭·세그먼트·활성 구역 배지는 `--accent` + `--accent-foreground`(또는 `3px` 좌측 `--primary` 레일)로 절제한다.
4. **고정 라벨 + 가변 트랙 + 우측 정렬 고정폭 수치 (Figma / Lightroom Develop):** 고밀도 파라미터 행을 `[라벨 | 트랙/인풋 | 우측 정렬 tabular-nums]`로 맞추고, 4단계 간격(`10/12/28/36px`)과 1px 상단 `divider`만으로 파트를 구분한다.
5. **보더 없는 4상태 시각 문법 (Linear / Figma + NAI Blue 3단 톤):**
   - `기본`: 투명(`--canvas` 위 직접 안착, 외곽 보더 0)
   - `호버`: `oklch(var(--foreground) / 0.05)` 단색(그라데이션 제거)
   - `현재 편집 대상(Active)`: `oklch(var(--card))`(`--surface-edit`와 동일 면 승격) + 좌측 `3px` `--primary` 레일(`::before`)
   - `일괄 선택됨(Selected)`: `oklch(var(--accent) / 0.65)` 채도 틴트 + 체크박스 `--primary` 채움 (Active+Selected 공존 시 틴트+체크+좌측 레일이 직교 결합)
6. **In-Place 배치 바 치환 (CLS = 0 — Linear):** 항목 선택 시 새 줄을 삽입해 목록을 아래로 밀지 않고, 기존 검색/툴바 슬롯(`.nb-lib-head-bar`)을 일괄 액션 바로 제자리 치환한다.
7. **인스펙터 상시 정체성 앵커 (Lightroom / Figma):** 우측 편집기 상단에 현재 편집 대상의 `[이름 · 폴더 · 핵심 수치]`를 고정해 스텝(1~5)을 넘겨도 맥락이 끊기지 않게 한다.
8. **Canvas-First 2단 상단 크롬 상한 (Lightroom Mobile / Linear Mobile):** `<=640px` 초협소 폭·모바일에서 7단 헤더 적층을 **2단(~96–104px, 화면의 ~12%)** 으로 압축하고 `flex-wrap: nowrap`을 강제한다(`700~900px` 데스크톱 분할 창에서는 6탭 1줄 유지 + Android 가로 모드 `max-height: 500px` 1단 규칙·safe-area inset 보존).
9. **Capability와 Visual Chrome Density 분리 (Material 3 / Apple HIG):** `supportsKeyboardShortcuts`는 단축키 동작 활성화만 제어한다. 모바일 런타임(`!supportsKeyboardShortcuts`)은 이미 `:root[data-no-shortcuts]`로 `<kbd>`를 숨기며, `<=900px` 데스크톱 분할 창에서는 `.nb-legend`가 꺼지므로 모든 `<kbd>`를 일괄 삭제하지 않고 **헤더 인라인 줄바꿈이 발생하는 초협소 폭(`<=640px`)에서만** 오버플로 시트 내부 우측으로 `<kbd>`를 이동해 데스크톱 분할 창의 단축키 발견성을 보존한다.
10. **단일 하단 앵커 & 상단 2단 우측 리모컨 도킹 (Lightroom Mobile):** `MobileFloatingRemote`를 캔버스 위 부유 FAB에서 빼내되, `390px` `BottomQueueBar` 요약 공간과 라우트별 로컬 state 클로저·왼손/오른손 전환을 침범하지 않도록 **각 페이지의 2단 상단 바 우측(또는 `보기·도구` 시트 내 블록 전환 탭)으로 통합 도킹**해 썸네일 차폐를 제거한다.

### 2.2 계약 충돌로 폐기한 외부 패턴 (Fail-Loud)
| 외부 패턴 | 출처 | 폐기 사유 (`DESIGN.md` 충돌) |
|---|---|---|
| 아코디언/서브패널 중첩 카드 박스 | Capture One / Lightroom | 패널 테두리 및 카드 안의 카드(Nested Card) 금지 |
| 글래스모피즘 블러·플로팅 필 HUD | Figma / Apple Liquid Glass | `backdrop-filter: blur` 및 장식 `box-shadow` 금지 |
| `11px` 아이콘 전용 토글 · 다색 필 배지 | Figma / Linear / Notion | `--text-meta` 13px 하한, `기능 이름 → 단축키` 순서, 색상 단독 상태 금지 |
| 단일 영문자 글로벌 핫키(`J/K/P/S`) | Linear / Raycast | 한국어 IME 조합 및 프롬프트 입력창과의 충돌, 기존 `Alt` 존 체계 보존 |
| 영구 하단 내비게이션 탭바 이중 추가 | Apple HIG / Linear Mobile | 상시 도킹 `BottomQueueBar`와 2중 하단 크롬 충돌 |
| 제스처 전용 은닉 · 36px 이하 축소 타깃 | 일부 모바일 갤러리 앱 | `44px` coarse-pointer 타깃 및 `aria-expanded`/대칭 토글 계약 위반 |

---

## 3. 전 화면 Delta vs. Boundary 및 Status Quo Approval

### 3.1 유지 승인(Status Quo Approval) 판단
억지 개편을 피하기 위해, 실측상 정보 위계·손맛·톤 분리가 이미 성숙한 화면/영역은 **구조 유지(Status Quo)** 로 고정하고 계약 위반과 실측 버그만 외과적으로 보정한다:
- **`/settings` (전면 Status Quo 대표):** 2열(`--surface-view` 메뉴 | `--surface-edit` 폼) 톤 대비, 780px 읽기 폭, 토글/슬라이더 정렬 리듬이 전 라우트 중 가장 완성도가 높다. 구조는 일절 건드리지 않고 `.nb-ds-choice-btn` 미세 그림자 제거, `tabular-nums` 보강, 모바일 44px 보정만 적용한다.
- **`/` 내 `ProductionPopup` (구조 Status Quo):** 2열 매트릭스(씬 선택 | 캐릭터 칩)와 하단 범례, 상단 실행 규칙 1줄 요약의 정보 밀도가 이미 검증되었다. 외곽 1px 패널 보더·하드코딩 `box-shadow`를 `--shadow-overlay`와 톤 분리로 정리하는 것만 반영한다.
- **`/tools` 4블록 레이아웃 & `/data` 3열 정보 구조 (구조 Status Quo):** 작업 흐름(도구→작업대→옵션→거쳐 온 길, 데이터 섹션→본문→상세)은 유지하되, 패널 경계 1px 보더→3단 톤 전환과 비활성 버튼/빈 상태 균형만 교정한다.

### 3.2 화면별 Delta vs. Boundary 매트릭스

| 영역 / 라우트 | 바꾸는 것 (Delta) | 안 건드리는 것 (Boundary) |
|---|---|---|
| **전역 `AppShell` & `globals.css` & `index.html`** | ① `src/bootstrap.ts` 최상단 동기 테마 적용 + `src/main.tsx` `useThemeStore.persist.rehydrate()`(Light/밝기 부트 FOUC 제거)<br>② `index.html` `Inter`·보라색 글로우 제거(코발트 매트 스플래시), `globals.css`에 `--shadow-overlay` 정식 변수 정의 및 미사용 `.shimmer`·원시 `oklch(0 0 0)`·5곳 `backdrop-filter` 정리<br>③ coarse-pointer `44px` 보정(nav/toolbar `a`, `<select>`, 하위 클래스 오버라이드 5곳 교정 + 체크/썸네일 5곳 시각 크기 vs 44px 히트 박스 분리)<br>④ 굵기 7종→3종 정규화, `10~12px` 10곳→`13px(--text-meta)` 상향, 전역 수치 `tabular-nums`<br>⑤ 호버 `linear-gradient`→솔리드 `oklch(var(--foreground) / 0.06)` 통일<br>⑥ 단일 Primary 초점 예산: 주 CTA만 Solid `--primary`, `.nb-switch-opt[data-current]`는 면 대비 `1.13:1` 저하를 막기 위해 `--accent` + `1px solid oklch(var(--primary) / 0.65)`(또는 2px 하단 인디케이터)로 명확한 2상태 구분 보장<br>⑦ `<=640px`/모바일 2단 상단 압축(후보 A/B) + `mobileBackStack` LIFO·`aria-expanded`·`Escape`·포커스 복귀 등록(`700~900px` 데스크톱 분할 창 6탭 유지, 가로 모드 `max-height: 500px` 보존) | 7개 최상위 탭 순서 및 `Ctrl+1~7`/`Ctrl+PgUp/PgDn` 단축키 체계, `BottomQueueBar` 상태 머신(진행/대기/오류/AI 텔레메트리), `BottomShortcutLegend` 동적 표시 및 `Ctrl+/` 3모드, `Anlas` 비용 안내 및 동의 게이트, `theme-brightness.ts` 0~100% 솔버 수학 |
| **`/` Images (`FoldersBlock`, `GalleryBlock`, `EditSheet`, `EditorBlock`)** | ① 3단 톤 재배정: `FoldersBlock`=`--background`, `GalleryBlock`=`--canvas`, `EditSheet`=`--card`(`border-left` 제거)<br>② `FoldersBlock` 헤더 1행 고정(`폴더` + `+ 추가` 줄바꿈 제거), 트리 커서 외곽선은 키보드 포커스 시에만 노출<br>③ 플로팅 `.nb-cols-float`(`blur`+`shadow`)·`.nb-scroll-cue`(`shadow` 원형 버튼) 제거 → `2\|4\|8`을 갤러리 헤더 인라인 편입, 그리드 `padding-top: 40px`→`12px` 회수(단, 단일 페이지 하단 스크롤 인지를 위한 가벼운 tonal 힌트 또는 푸터 `Pager` 유지)<br>④ **EditSheet 열림 시 `ResizeObserver` + `@container` 연동 JS `clampedCols` 동기화**(컨테이너 `<680px`→2열, `<360px`→1열로 렌더 열 수와 `ArrowUp`/`ArrowDown` `stepCols`·`scenePageSize`를 함께 클램프해 77px 잘림 14건→0건 + 방향키 보폭 회귀 방지)<br>⑤ `EditSheet` 상단 330px 적층 해소 명세(`--sheet` 662px가 `@container (min-width: 760px)` 미달로 1열 폴백되는 구조 교정): `.nb-editor-head`(`Alt+C`)를 시트 헤더·가로 스텝 바와 통합하고 `Alt+X`(`board`) 요약 스트립과 `모델·Mode·Quality`를 1줄 컴팩트 컨트롤로 묶어 프롬프트+토큰 게이지+2단계 UC까지 첫 화면 노출(`kind === 'character'` 임베디드 시트 호환 보존), `nb-fp-box` 이중 테두리 제거<br>⑥ `ProductionPopup` 외곽 1px 보더·하드코딩 그림자 → `--shadow-overlay` 토큰 통일 | 5단계 편집 흐름(`프롬프트→UC→캐릭터→레퍼런스→해상도·장수·AI 세팅`), `PromptFlowEditor` 칩 조립·순서 모드·프리셋 연결, `AnlasConsentDialog`, 드래그&드롭 가져오기, 컨텍스트 메뉴 및 로컬 폴더 감시 배너 |
| **`/presets` & `/characters` (`LibraryWorkbenchPage`)** | ① 좌측 폴더=`--background`, 중앙 목록=`--canvas`, 우측 편집=`--card`(`border-left` 제거; 빈 가이드 `light` 모드에서도 중앙은 `--background`로 두어 우측 `--card`와의 경계 소멸 방지)<br>② `LibraryFoldersBlock` 추가 버튼에 `추가` 텍스트 복원(`기능 이름 → 단축키` 준수)<br>③ 보더 없는 4상태 시각 문법(`.nb-lib-card` 1px 보더+`box-shadow` 제거, 커버 없는 `.nb-lib-card-cover` 배경을 `--background`로 올려 `--canvas` 위 경계 증발 방지, Active=`--card`+좌측 `3px` `--primary` 레일, Selected=`--accent`+체크, 동시 적용 시 `--accent` 우선+좌측 레일 공존)<br>④ `.nb-lib-head-bar` 중복 메타 제거 + 선택 시 **In-Place 배치 바 치환(CLS=0, 검색어 활성 중에는 검색 필터 해제 칩 유지)**, `가져오기`/`내보내기`를 단일 `더보기` 메뉴로 압축<br>⑤ 우측 `PageSide` 상단 정체성 앵커(`[항목명 · 폴더]`) 고정 + 캐릭터 5단계 스텝 탭 **1행 고정**(`300px` 최소 폭·`EmbeddedCharacterSheetHost` 대응 `@container` 패딩 축소 + `overflow-x: auto` 폴백)<br>⑥ 커버 유무 혼합 그리드 행 정합성 유지 + 모바일 `.nb-lib-card-check`·목록 체크박스 44px 시각 팽창 수정 | 3열 마스터-디테일 탐색, `Alt+A/G/C` 존 전환, JSON 가져오기/내보내기, 캐릭터 시험 생성·Precise Reference 최대 10장, `쓰는 곳` 딥링크(`?openScene=`, `?openCharacter=`) |
| **`/tools` (`ToolsMode`)** | ① **하단 QueueBar 우측 120px 끊김 계단 버그 동종 수정:** `ToolsMode.tsx:77`의 `mountSidePane()`을 해제해 전체 폭 `QueueBar`로 통일하거나 우측 옵션을 `PageSide` 기하 계약으로 정렬(권장: `StyleLab`과 동일하게 `mountSidePane()` 해제로 92px 바닥 구멍과 120px 계단을 동시 제거)<br>② 좌측 `ToolListBlock`=`--background`, 중앙 `ToolStageBlock`=`--canvas`(빈 가이드 시에도 `--background`로 두어 우측 `--card`와 경계 유지), 우측 `ToolOptionsBlock`=`--card`, 하단 `ToolTrailBlock`=`--background`로 3단 톤 분리하고 패널 1px `border-right/left` 제거<br>③ 비활성 실행 버튼은 `--muted` + `--muted-foreground` + **`opacity: 1`** 로 교정(기존 `opacity: 0.55` 중첩으로 인한 `2.1:1` 대비 추락 방지)<br>④ `표정 24종` 칩 톤 경량화, `강도` 스테퍼 폭 정규화(`max-width: 240px`), 전체 수치 `tabular-nums` | 13개 스마트 툴 카탈로그·비용 견적·원격 처리 동의, 캔버스 페인트/마스크/확장 편집기, 전후 비교 3뷰(`C`), `거쳐 온 길` 타임라인 |
| **`/style-lab` (`StyleLab`)** | ① **하단 QueueBar 우측 120px 끊김 계단 버그 수정:** `StyleLab.tsx:183`의 `mountSidePane()`을 해제해(`PageSide` `position: fixed`가 아니므로) 하단 `QueueBar`·`ShortcutLegend`가 전체 폭을 쓰게 통일해 120px 계단과 92px 바닥 구멍을 원천 제거<br>② 3단 톤 및 자식 면 역전 방지: 좌측 `LabMenuBlock`=`--background`, 중앙 `LabMainBlock`=`--canvas`, **내부 타일·겨루기 카드·통계(`.nb-lab-tile`, `.nb-lab-duel figure`, `.nb-lab-kv`)는 `--background`(호버/선택 시 `--card`)로 동반 재배정**해 `1.00:1` 경계 증발 방지 + 우측 `LabDetailBlock`=`--card` + 1px 패널/카드 보더 제거<br>③ 비활성 버튼 `opacity: 1` 대비 보존 + 가중치 입력·ELO·전적 수치 `tabular-nums` 및 소수점 2자리 정규화(`1.20 / 1.00 / 0.80`) | 6단계 연구소 흐름(작가 모으기→조합→견본→겨루기→키우기→고르기), Elo 계산·세대 진화·프리셋 저장, `AnlasConsentDialog` |
| **`/data` (`DataHub`)** | ① 좌측 `DataMenuBlock`=`--background`, 중앙 `PageMain`=`--canvas`, 우측 `DataDetailBlock`=`--card`로 3단 톤 분리하고 패널 보더 제거<br>② 항목이 비어 있을 때(예: `이미지 정보 읽기` 초기 상태) 우측 빈 `상세` 패널의 불필요한 공백을 줄이거나 안내 밀도를 중앙과 균형 있게 정리<br>③ 모바일 `.nb-ds-mobile-scroll-cue` 폭 32px→44px 보정 | 7개 섹션(`정보 읽기·휴지통·R2·백업·기기 연결·AI 접속·진단 기록`), 부모 우선 휴지통 복원 순서, LAN/R2/MCP 계약 |
| **`/settings` (`Settings`)** | **Status Quo 유지** — `.nb-ds-choice-btn` 미세 그림자 제거, 밝기 스와치 가독성 1px 링 추가, `ms`/`%`/`px` 수치 `tabular-nums`, 모바일 44px 터치 타깃 보정만 적용 | 2열 레이아웃, 5개 섹션, OKLCH 0~100% 밝기 슬라이더, 언어/저장경로/단축키 편집기 |

---

## 4. 상태별 매트릭스 (전 라우트 공통 불변식)

| 상태 | 현행 결함 (실측) | 고도화 설계 규칙 |
|---|---|---|
| **빈 상태 (Empty)** | `/data` 우측 `상세`가 460px 공백으로 비어 있고, `/characters` 커버 없는 카드가 거대 빈 모노그램 사각형으로 면적 점유 | 빈 상태는 항상 **구체적 다음 행동 1개**(버튼 또는 키 가이드)를 제시하고 데이터가 생기면 즉시 사라짐(`DESIGN.md`). 커버 없는 캐릭터 카드는 모노그램 영역 비율을 `16/10` 또는 컴팩트 썸네일 행으로 절제(후보 A/B) |
| **로딩 (Loading)** | `globals.css:227`에 미사용 `.shimmer`(`bg-gradient-to-r`) 정의 잔존, 라우트 로딩은 스피너만 표시 | 그라데이션 쉬머 제거. 로딩은 정적 톤 플레이스홀더(`--muted`) + `aria-busy="true"` + 텍스트 상태로 표현(`prefers-reduced-motion` 준수, CLS=0) |
| **오류 (Error)** | 일부 인라인 오류가 색상 강조에 치우치거나 좁은 폭에서 QueueBar 오류 요약이 3글자 만에 잘림 | 모든 오류·경고는 **아이콘 + `--destructive-text`/`--warning-text` + 구체적 복구 액션** 3요소 쌍 유지. 모바일 QueueBar 오류 상태는 복구 버튼 1개만 남기고 요약 우선 표시 |
| **긴 텍스트 (Long Text)** | EditSheet 열림 시 갤러리 카드 14건 잘림, 폴더명/프리셋 요약 말줄임표, 모바일 대기열 `비어 있음 · 씬 선...` | `@container` 기반 열 수 자동 클램프로 카드 최소 폭 `>=160px` 보장, 한국어 `word-break: keep-all; overflow-wrap: anywhere` 유지, 잘린 제목은 `title` 또는 우측 정체성 앵커에서 전문 노출 |
| **고밀도 목록 (Dense List)** | 선택 시 `.nb-lib-batch-bar` 삽입으로 목록 점프(CLS), 숫자 자릿수 변동 시 열 흔들림 | In-Place 배치 바 치환(CLS=0), 모든 카운트·시드·해상도·ELO·Anlas에 `JetBrains Mono + tabular-nums` 강제, `scrollbar-gutter: stable` 유지 |

---

## 5. 핵심 화면 파레토 후보 비교 (Preview Gate)

프리뷰 파일: [`프리뷰-핵심화면-후보비교.html`](프리뷰-핵심화면-후보비교.html) (실제 `globals.css` OKLCH Light/Dark 75% 토큰 적용, 인터랙티브 테마 전환 지원)  
렌더링 스크린샷:
- [`프리뷰-이미지-1440-dark.png`](프리뷰-이미지-1440-dark.png) / [`프리뷰-이미지-1440-light.png`](프리뷰-이미지-1440-light.png)
- [`프리뷰-라이브러리-1440-dark.png`](프리뷰-라이브러리-1440-dark.png)
- [`프리뷰-모바일-390-dark.png`](프리뷰-모바일-390-dark.png)

### 5.1 핵심 화면 1 — `/` Images + EditSheet (`1440×900`)

| 항목 | 후보 A: Subtractive Instrument (권장) | 후보 B: Auto-Collapse Rail (초광폭 캔버스) | 후보 C: Contract-Fix Only (최소 변경) |
|---|---|---|---|
| **핵심 구조** | 3단 톤(`--background` 폴더 / `--canvas` 갤러리 / `--card` 시트) + 플로팅 `2\|4\|8`·`▼` 헤더 통합 + 시트 열림 시 갤러리 **4→2열 자동 압축** + 시트 상단 크롬 압축(330px→176px) + 단일 Primary | 후보 A + EditSheet 열림 시 좌측 폴더 트리를 자동 접어(헤더 `폴더` 버튼으로 즉시 재호출) 갤러리에 770px 확보(**3열 유지**) | 현행 레이아웃·시트 헤더 유지, `blur`/`shadow`/보더 제거 + 톤 분리 + 4→2열 자동 압축만 적용 |
| **첫 화면 프롬프트 가시성** | 모델·모드·프롬프트·**토큰 게이지 + 2단계 UC 헤더**까지 스크롤 없이 노출 | 후보 A와 동일 (갤러리 카드 1열 더 보임) | 현행과 동일 (토큰 게이지가 스크롤 아래로 밀림) |
| **장점** | 폴더↔갤러리↔편집 3영역 상시 동시 작업 유지, 카드 잘림 14→0건, 시선 초점 단일화 | 1440px에서도 갤러리 카드가 넉넉해 대량 씬 비교에 유리 | 코드 변경량 최소, 기존 사용자 근육 기억 100% 유지 |
| **트레이드오프** | 1440px에서 EditSheet 열림 시 중앙 갤러리는 2열(카드 폭 ~215px) | EditSheet 열린 채 폴더 변경 시 1클릭 추가, 시트 개폐 시 하단 `--tray-offset`(288↔0px) 점프 및 폴더 드래그 이동 차단(이미 `<=1200px`에서 자동 적용 중) | EditSheet 상단 330px 적층·Primary 다중 점등 병목이 남음 |
| **`DESIGN.md` 충족** | **100% 충족** | **100% 충족** | **부분 충족** (잔존 `10~12px`·시트 중첩 크롬 미해소 시 별도 정리 필요) |

### 5.2 핵심 화면 2 — `/characters` & `/presets` 3열 라이브러리 (`1440×900`)

| 항목 | 후보 A: Tonal 4-State + Pinned Inspector (권장) | 후보 B: Unified Dense List-First |
|---|---|---|
| **핵심 구조** | 보더 없는 4상태 시각 문법(Active=`--card`+좌측 `3px` `--primary` 레일, Selected=`--accent`+체크), In-Place 배치 바(CLS=0), 우측 상시 정체성 앵커 + 5탭 1행 고정, 커버 없는 카드 모노그램 컴팩트화(`16/10`) | 캐릭터도 기본 뷰를 44px 썸네일 포함 **고밀도 목록 행**으로 통일하고 카드 뷰는 선택 토글로 전환 + 후보 A의 4상태·인스펙터 적용 |
| **장점** | 캐릭터의 시각적 대표 이미지 탐색성과 프리셋의 텍스트 스캔을 각 성격에 맞게 보존, 5탭 고아 줄 제거 | 커버 이미지가 없는 초기 라이브러리에서 1화면에 12+ 캐릭터 스캔 가능 |
| **트레이드오프** | 커버가 없는 캐릭터가 많을 때 카드 뷰는 여전히 목록보다 1화면 항목 수가 적음 | 커버 이미지가 풍부해진 라이브러리에서는 시각 미리보기 크기가 작아짐 |
| **`DESIGN.md` 충족** | **100% 충족** | **100% 충족** |

### 5.3 핵심 화면 3 — `390×844` 초협소 창(`<=640px`) / Android Coarse-Pointer (`/`)

| 항목 | 후보 A: 2-Tier Chrome + Top-Bar Remote (권장) | 후보 B: Persistent Tab Strip + Compact Bar |
|---|---|---|
| **핵심 구조** | **1단(`50px`):** `NAI Blue · 이미지 ▾` 페이지 전환 시트(`mobileBackStack` LIFO·`aria-expanded`·`Escape`·포커스 복귀 등록) + `Anlas` + `설정` / **2단(`50px`):** `폴더 · 10개 ▾` + `씬\|이미지` + `+` + `보기·리모컨` 시트(기존 `MobileFloatingRemote`의 블록 이동·빠른 동작 통합, 부유 FAB 제거) / **하단:** 기존 `BottomQueueBar` 요약 공간 100% 보존. 상단 총 **100px(11.8%)** (`700~900px` 데스크톱 분할 창은 6탭 1줄 유지, 가로 모드 `max-height: 500px` 1단 규칙 보존) | **1단(`44px`):** 브랜드+Anlas+설정 / **2단(`46px`):** 6탭 가로 스크롤 유지 / **3단(`50px`):** 폴더+`+`+`보기·리모컨` 시트 / 하단 `BottomQueueBar` 보존. 상단 총 **140px(16.6%)** |
| **장점** | 상단 크롬 **255px→100px(-61%)** 대폭 절감, 썸네일 차폐 0, 하단 QueueBar 오류/진행 요약 보존, 전 타깃 ≥44px | 최상위 탭 이동이 1탭(드롭다운 열기 불필요) |
| **트레이드오프** | 최상위 페이지 전환이 1탭→2탭(드롭다운 시트 열기→탭 선택; `/characters`·`/style-lab`·`/tools`·`/data`도 동일 2단으로 정렬) | 6탭 가로 스크롤 잘림(`그림체 ...`)이 남고 상단이 A안보다 40px 더 높음 |
| **`DESIGN.md` 충족** | **100% 충족** (capability 분기 보존, 기능 삭제 0, Android Back LIFO 준수) | **100% 충족** |

---

## 5.4 독립 검토 반영 내역 (Carbon `medium` 교차 검토)

- **검토자 한계 고지:** 모델 배정 규칙상 1차 검토 비서인 Claude Fable 5.2(`xhigh`)가 한도 소진(14:40 리셋), 2차 대체인 Claude Opus 5.5(`xhigh`)가 401 인증 오류(`invalid x-api-key`)로 모두 불가해, 규칙의 장기 장애 우회 절차에 따라 **Gemini Carbon (`medium`, 읽기 전용)** 으로 독립 교차 검토를 수행했다(다른 계열 Claude 미검토 한계 있음).
- **코드 교차 확인 후 RFC에 반영한 지적 10건 (전건 수용):**
  1. `QueueBar` 우측 120px 끊김 버그의 `/tools` 동종 누락 및 `mountSidePane()` 해제 해결책 정정
  2. `/style-lab` 중앙 `--canvas` 전환 시 내부 카드·`/characters` 무커버 모노그램·빈 가이드 `light` 모드의 `1.00:1` 면 증발 방지 동반 재배정
  3. `<=900px` 일괄 `<kbd>` 숨김 철회 → `<=640px` 초협소/모바일 한정 + `700~900px` 데스크톱 분할 창 6탭·단축키 보존
  4. `GalleryBlock` 열 수 클램프를 CSS `@container` 단독이 아닌 JS `ResizeObserver` `clampedCols` + 방향키 `stepCols` 동기화로 보강
  5. `theme-store` 초기화를 `bootstrap.ts` 최상단 동기 적용 + `main.tsx` `rehydrate()`로 고정(FOUC 제거)
  6. `--shadow-overlay` 미정의 유령 토큰 신설, 누락 `backdrop-filter` 4곳·원시 `oklch(0 0 0)` 4곳·`10~12px` 10곳 전수 포함
  7. 비활성 버튼 `opacity: 1` 대비 보존 및 2상태 스위치 `--accent` 저대비(`1.13:1`) 보완(`1px --primary` 인디케이터)
  8. `globals.css` `pointer: coarse` Specificity 역전 5곳 직접 교정 + 44px 시각 팽창 5곳 히트 박스 분리
  9. `MobileFloatingRemote` 도킹 위치를 `BottomQueueBar` → 2단 상단 바 우측(`보기·리모컨`)으로 변경(390px 대기열 요약 보호)
  10. `EditSheet` 330px 적층 원인(`@container (min-width: 760px)` 미달) 명시 및 구체적 통합 명세 + 모바일 `mobileBackStack` LIFO·혼합 카드 높이 정합성 보완
- **버린 지적:** 없음(10건 + 4건 보완 모두 실제 소스 대조 결과 타당함 확인).

---

## 6. Phase 3 원자적 구현 계획 (승인 후 진행)

승인된 후보 조합 기준으로 아래 6개 원자 단위(각 단계마다 `lint` · `tsc --noEmit` · `test:architecture` · `test:design-contract` · `theme-brightness.test.ts` · Playwright 전/후 캡처 및 DOM/오버플로/포커스/CLS 검증 + 로컬 커밋)로 반영한다:

1. **Step 3-1 (전역 기반 & 계약 보강):** `theme-store` 부트스트랩 수화 버그 수정, `index.html` `Inter`/글로우 제거, `globals.css` coarse-pointer `a` 44px + 굵기/tabular-nums 정리, `design-contract.test.ts` CSS/index.html 감시 강화(기존 단언 무약화)
2. **Step 3-2 (`AppShell` & 모바일/좁은 창 2단 압축):** 상단 Nav·QueueBar·ShortcutLegend 단일 Primary 예산 적용, 선택된 모바일/좁은 창 후보(A/B) 반영, `MobileFloatingRemote` 도킹
3. **Step 3-3 (`/` Images 워크벤치):** 3단 톤 분리, 폴더 헤더 1행 고정, 플로팅 `2|4|8`·`▼` 제거 및 헤더 편입, `@container` 열 압축, 선택된 EditSheet 후보(A/B/C) 반영, `ProductionPopup` 오버레이 토큰 정리
4. **Step 3-4 (`/presets` & `/characters` 라이브러리):** 보더 없는 4상태 시각 문법, In-Place 배치 바(CLS=0), 우측 상시 정체성 앵커 + 5탭 1행 고정, coarse-pointer 44px 체크 원형 결함 수정
5. **Step 3-5 (`/style-lab` & `/tools`):** Style Lab 하단 QueueBar 120px 끊김 버그 수정 + 무경계 톤 분리 + 가중치 `tabular-nums`, Smart Tools 3단 톤 분리 + 비활성 Primary 강등
6. **Step 3-6 (`/data` & `/settings` 미세 보정 + 최종 통합 회귀 검증):** Data 3단 톤·모바일 44px, Settings 미세 그림자/tabular-nums, 전 라우트 Dark/Light·1440/1600/390 전/후 비교 및 `ui-capture --evidence` 완료 증거 저장
