# NAI Blue UI/UX 디자인 고도화 — 진단과 설계 RFC (v2 통합안)

상태: **Phase 2 최종 승인 대기 (Gate v2)**. 프로덕션 UI 코드(`src/`, `index.html`)는 아직 수정하지 않았다.  
기준 커밋: `ecad08d` (`v1.6.1`), RFC v1 검토 반영 및 사용자 5대 피드백 통합: 2026-12-21, 측정 도구: Playwright 1.65.2 + `ui-capture/capture.mjs` + OKLCH sRGB/WCAG 2.1 전수 수학 솔버 검증 (`0..100%` Light/Dark).

---

## 0. Fail-Loud 사전 고지 (기준선 제약 · 실측 버그 · 테스트 갱신 사유)

1. **`ui-craft` 스킬 미설치:** 로컬·전역 스킬 경로에 `ui-craft`가 없어 `DESIGN.md` 불변식, 4대 제어 축, `ui-capture` 실측, Hydrogen 병렬 3기 휴리스틱을 기준선으로 적용했다.
2. **치명적 부트스트랩 테마 버그 (`theme-store` 지연 로드):** `src/stores/theme-store.ts`가 lazy 라우트(`Settings.tsx:49`, `backup-restore-coordinator.ts:44`)에만 import되어 `/` 직접 진입 시 Light·커스텀 밝기가 복원되지 않고 `<html class="dark">` 기본값에 고착된다.
   - **가드레일 (스키마 드리프트 차단):** `nai-blue-theme-sync-v1` 동기 미러 키와 직렬화·파싱 로직을 단일 순수 유틸 모듈(`src/domain/theme/sync-mirror.ts`)로 묶어 `src/bootstrap.ts`(첫 페인트 전 동기 적용)와 `src/stores/theme-store.ts`가 공유하게 하고, `src/main.tsx` `rehydrateCompositionConnectedStores()`에 `useThemeStore.persist.rehydrate()`를 포함한다.
3. **자동 계약 테스트 사각지대 및 유령 토큰:** `tests/architecture/design-contract.test.ts`가 `src/components/workbench/*.tsx`만 검사해 `index.html:17,76,90`(`Inter` 로드·스플래시 보라색 글로우), `src/styles/*.css`의 `backdrop-filter: blur` **5곳**, 원시 `oklch(0 0 0 / ...)` 4곳, 단색 호버 `linear-gradient` 7곳, 패널/카드 1px 보더, `10~12px` 서브스케일 10곳, 그리고 `globals.css`에 미정의된 유령 토큰(`--shadow-overlay`, `--radius-card`, `--shadow-float`)을 놓치고 있었다. Step 3-1에서 `--shadow-overlay`를 `globals.css` 정식 변수로 정의하고 `design-contract.test.ts` 감시를 CSS/`index.html`까지 확장한다(기존 단언 무약화).
4. **Coarse-Pointer `44px` 누락·Specificity 역전·시각 팽창:** `globals.css:279` `@media (pointer: coarse)`에 nav/toolbar `a`와 `<select>`가 누락되었고, 하위 클래스 5곳(`.nb-nav-tab.nb-nav-util`, `.nb-image-more-btn`/`.nb-tree-more-btn`, `.nb-lab-mobile-scroll-cue`, `.nb-ds-mobile-scroll-cue`, `.nb-cols-toggle button`)이 Specificity에서 이겨 `390×844` 화면당 9~12개가 44px 미달이다. 반대로 `.nb-lib-card-check` 등 5곳은 시각 원/썸네일에 `44px`가 직접 걸려 팽창하므로 시각 요소와 투명 `44×44px` 히트 박스를 분리한다.
5. **팔레트 전면 교체에 따른 `theme-brightness.test.ts` 테스트 변경 사유 (Fail-Loud):**
   - **절대 무약화 보존:** Light/Dark `0..100%` 전 구간 sRGB 색역 100%, `primary-foreground` on `primary >= 4.5:1`, 5표면 × 12텍스트 전 쌍 `>= 4.5:1`, `clampBrightness`, `globals.css` `:root`/`.dark` 75% 완전 일치 검증은 단 한 줄도 약화하지 않는다.
   - **갱신 항목:** 구 팔레트(명청색 `H 244..255`, 딥네이비 `H 235..246`, Dark 시안 `H 228..238`)의 색조 범위 단언만 사용자 승인 팔레트 불변식(**Light/Dark 3단 표면 무채색 `C <= 0.004`, Light/Dark 공통 순청색 Primary `H 258..264°`, 명도 단조 증가**)으로 정식 교체한다.

---

## 1. 색상 팔레트 전면 재설계 (ISO 12646 무채색 + 원색 순청 블루)

녹청색(teal-slate, `H 230~246°`, `C 0.015~0.032`) 기운을 전면 폐기하고, 이미지 색감 판단을 방해하지 않는 **ISO 12646 Color-Critical Neutral (`C <= 0.004`) 3단 명도 위계**와 **원색에 가까운 순청색(Pure Cobalt Blue, `H = 260°` 통일)** 악센트로 재설계한다.

### 1.1 수학 검증 완료 75% 정본 토큰표 (`0..100%` 전 구간 sRGB 100% · `failures = 0`)

| 토큰 | 역할 | Dark 75% OKLCH (sRGB 근사) | Light 75% OKLCH (sRGB 근사) | 채도/대비 불변식 |
|---|---|---|---|---|
| `--canvas` (`--surface-view`) | 중앙 아트워크·갤러리·목록 스테이지 (최심부) | `0.141 0.002 260` (`#09090a`) | `0.914 0.003 260` (`#e1e3e5`) | `C <= 0.004` 순수 무채색 |
| `--background` | 좌측 탐색 레일·하단 대기열 바 (중간 셸) | `0.181 0.002 260` (`#111213`) | `0.942 0.002 260` (`#ebeced`) | `C <= 0.004` 순수 무채색 |
| `--card` (`--surface-edit`) | 상단 Nav·우측 인스펙터/편집 시트 (전경) | `0.220 0.003 260` (`#1a1b1c`) | `0.969 0.001 260` (`#f4f5f5`) | `C <= 0.004` 순수 무채색 |
| `--muted` / `--secondary` | 비활성 컨트롤·보조 표면 | `0.251 0.003 260` (`#222325`) | `0.885 0.003 260` (`#d8dadf`) | `C <= 0.004` 순수 무채색 |
| `--accent` | 다중 선택 틴트·활성 탭/세그먼트 배경 | `0.259 0.046 260` (`#16243a`) | `0.883 0.037 260` (`#cbd9f2`) | `H = 260°` 저채도 순청 틴트 (녹청 0%) |
| `--primary` | 주 CTA·Active `2px` 전체 테두리·포커스 링 | `0.651 0.186 260` (`#458bff`) | `0.484 0.197 260` (`#0054cb`) | **`H = 260°` 순청 블루** (0..100% `H ∈ [258, 264]`) |
| `--primary-foreground` | Primary 버튼 위 텍스트 | `0.115 0.002 260` (`#050506`) | `0.990 0.002 260` (`#fcfcfd`) | Dark **`6.20:1`** · Light **`6.50:1`** (`>= 4.5:1`) |
| `--foreground` | 주 본문·제목 | `0.954 0.002 260` (`#eff0f1`) | `0.188 0.003 260` (`#131315`) | 전 표면 위 `>= 8.0:1` |
| `--muted-foreground` | 보조 메타·라벨 | `0.760 0.004 260` (`#afb1b4`) | `0.443 0.004 260` (`#525356`) | 전 표면 위 `>= 4.6:1` |
| `--border` / `--input` | 1px 구분선 / 입력창 외곽선 | `0.302 0.003 260` / `0.372 0.004 260` | `0.820 0.003 260` / `0.750 0.004 260` | `C <= 0.004` 무채색 |
| **전 구간 최소 대비 (`0..100%`)** | 5표면 × 12텍스트 + 버튼 극성 전수 검사 | **최소 `4.67:1` (실패 0건)** | **최소 `4.60:1` (실패 0건)** | `theme-brightness.test.ts` 100% 통과 |

> **수학적 근거 (Dark Primary 극성):** `H=260°` 순청 블루에서 흰 글자(`#fcfcfd`)와 `>= 4.5:1`을 만족하려면 `L <= 0.56`이어야 하지만, `L <= 0.56`은 Dark `accent`(`L=0.259`) 위에서 대비가 `3.22:1`로 떨어져 `theme-brightness.test.ts`의 "`primary`가 모든 표면 위 텍스트/아이콘으로도 `>= 4.5:1`" 계약을 위반한다. 반면 `L = 0.651, C = 0.186, H = 260` (`#458bff`) + 무채색 옵시디언 글자(`0.115 0.002 260`)는 **단일 `--primary` 계약을 100% 유지하면서 녹청 기운 0%의 선명한 원색 코발트 블루, 버튼 대비 `6.20:1`, 전 표면 위 텍스트 대비 `>= 4.67:1`을 동시에 달성**한다.

- **`DESIGN.md` 동기화:** 정체성 표기를 `Matte ink-blue Cobalt Editorial Instrument`에서 **`Achromatic Obsidian & Pure Cobalt Instrument` (ISO 12646 무채색 3단 표면 + `H 258°~264°` 원색 코발트 블루)** 로 갱신하고, Active 상태의 `2px` Full-Perimeter Ring 규칙을 `DESIGN.md`의 허용 테두리(inputs/dividers/focus rings/active perimeter ring)에 명시한다.

---

## 2. 통합 설계 결정 (1-A+1-B · 2-A+2-B · Full-Perimeter Ring · 몬드리안 그리드)

### 2.1 선택·활성 4상태 시각 문법 (좌측 `3px` 선 전면 폐기 → Full-Perimeter Ring)

좌측 얇은 세로 선(`3px` 레일)을 **모든 카드·행에서 전면 폐기**하고, Layout Shift가 0인 **전체 감싸는 `2px` 원색 블루 테두리**로 통일한다.

| 상태 | 카드 (`.nb-scene-card`, `.nb-lib-card`) | 목록 행 (`.nb-lib-row`, `.nb-scene-row`) | 레이아웃 시프트 |
|---|---|---|---|
| **1. 기본 (Default)** | 외곽선 0, 배경 `transparent` (`--canvas` 직접 안착). 커버 없는 캐릭터 모노그램은 `1:1` 정사각형 `--background` 표면으로 경계 유지 | 외곽선 0, 배경 `transparent` (행 간 1px `var(--border) / 0.35` 구분선 또는 여백) | 0 |
| **2. 호버 (Hover)** | 솔리드 `oklch(var(--foreground) / 0.05)` (그라데이션 제거) + 좌상단 체크 히트 노출 | 솔리드 `oklch(var(--foreground) / 0.05)` | 0 |
| **3. 현재 열림 (Active, `data-current="true"`)** | **`box-shadow: inset 0 0 0 2px oklch(var(--primary))`** (동일 `border-radius`, 카드 전체를 감싸는 선명한 `2px` 원색 블루 링) + 내부 표면 `oklch(var(--card))` 승격 | **`box-shadow: inset 0 0 0 2px oklch(var(--primary))`** + 배경 `oklch(var(--card))` + 제목 `font-weight: 700` | **0 (inset)** |
| **4. 다중 선택 (Selected, `data-selected="true"`)** | 저채도 순청 틴트 `oklch(var(--accent))` + 좌상단 체크 배지 `--primary` 채움 (`20px` 시각 원 + `44px` 투명 히트 박스) | 저채도 순청 틴트 `oklch(var(--accent))` + 좌측 체크박스 `--primary` 채움 | **0** |
| **교집합 (Active + Selected)** | **저채도 블루 틴트(`--accent`) + 체크 배지** 위에 **전체 감싸는 `2px` 원색 블루 링(`inset 0 0 0 2px var(--primary)`)** 이 독립 중첩 | **저채도 블루 틴트(`--accent`) + 체크 채움** + **행 전체 `2px` 원색 블루 링** | **0** |

> `design-contract.test.ts` CSS 검사에서는 `box-shadow: inset 0 0 0 2px oklch(var(--primary))`(Active 링)과 `box-shadow: 0 0 0 1px oklch(var(--primary))`(포커스 링), `var(--shadow-overlay)`(오버레이)만 허용하고 장식용 blur/drop-shadow는 전면 차단한다.

### 2.2 화면 1 (`/`) 통합안 — `1-A + 1-B` (접이식 폴더 레일 + 압축 EditSheet + 몬드리안 그리드)
- **기본 구조 (1-A):** 3단 무채색 톤(`--background` 폴더 / `--canvas` 갤러리 / `--card` EditSheet), 폴더 헤더 1행 고정(`폴더` + `+ 추가`), 플로팅 `2|4|8`(`blur`+`shadow`)·`▼`(`shadow`) 제거 후 헤더 인라인 편입, 그리드 `padding-top: 40px → 12px` 회수, 단일 Primary 예산, `EditSheet` 상단 330px→~176px 압축(`.nb-editor-head`와 스텝 바 통합 + `모델·Mode·Quality` 1줄 컴팩트 스트립 → 프롬프트 + 토큰 게이지 + `2 UC` 헤더까지 첫 화면 노출, `nb-fp-box` 이중 테두리 제거).
- **접이식 폴더 레일 (1-B 통합):**
  - `1440px+`: 기본 펼침(폴더 드래그·상시 탐색 유지). 갤러리 헤더 좌측의 `[폴더 접기/펼치기]` 버튼(또는 `Alt+A` 재입력 토글, `aria-expanded` 대칭성 준수)으로 사용자가 언제든 레일을 접어 중앙 갤러리를 **3열+ 광폭 캔버스**로 확장 가능(상태는 `workbench-shell-store`에 저장).
  - `<=1200px`: 기존 반응형 규칙대로 EditSheet 열림 시 자동 접힘, 헤더 버튼/`Alt+A`로 즉시 오버레이 재호출.
  - 레일 접힘 시 하단 `QueueBar` `--tray-offset` 점프를 완화하기 위해 `QueueBar` 좌측 정렬은 고정 패딩(`16px`)으로 통일해 CLS·가로 튐을 0으로 만든다.

### 2.3 화면 2 (`/characters` & `/presets`) 통합안 — `2-A + 2-B`
- **양면 뷰 영속화:** 2-A 카드 뷰(캐릭터는 몬드리안 직교 비례 모자이크, 커버 없는 모노그램은 `1:1` 정사각형 기본)와 2-B 고밀도 썸네일 목록 뷰(`44px` 썸네일 포함 1행 스캔)를 상단 `목록 | 카드` 토글로 양쪽 모두 제공하며, 마지막 선택 뷰를 `localStorage`(`nai-blue-lib-view-preset-v1` / `nai-blue-lib-view-character-v1`)에 라우트별 영속 저장한다.
- **인스펙터 & 툴바 개선:** 보더 없는 3단 무채색 톤, Full-Perimeter `2px` 원색 블루 Active 링, 중복 메타 제거 + **In-Place 배치 바 치환(CLS=0, 검색어 활성 시 검색 해제 칩 유지)**, `LibraryFoldersBlock` 추가 버튼 텍스트(`추가`) 복원, 우측 `PageSide` 상단 정체성 앵커(`[항목명 · 폴더 · 핵심 수치]`) 고정 + 캐릭터 5스텝 탭 1행 고정(`300px` 최소 폭 `@container` 패딩 축소 + `overflow-x: auto` 폴백).

### 2.4 메인(`/`) & 캐릭터(`/characters`) 몬드리안 직교 비례 모자이크 (De Stijl Orthogonal Justified Row Layout)

세로(`2:3`, `832×1216`), 정사각형(`1:1`, `1024×1024`, 커버 없는 캐릭터 모노그램), 가로(`3:2`, `1216×832`) 이미지가 혼재된 실제 NAI 워크벤치 특성을 반영해 고정 비율 크롭과 CSS `columns` 매이슨리(읽기 순서·방향키 탐색 붕괴)를 모두 금지하고, **직교 행 맞춤 알고리즘(Aspect-Ratio-Aware Justified Row Layout)** 을 도입한다.

- **핵심 알고리즘 (순수 도메인 함수 `src/domain/workbench/justified-rows.ts`):**
  1. **종횡비 결정 & 안전 클램프:** 각 항목의 원본 종횡비 `r_i = width / height`를 사용하되, 극단적 파노라마/초세로로 행이 깨지지 않도록 `r_i ∈ [0.60, 1.80]`으로 클램프(또는 대표 직교 버킷 `[2/3, 3/4, 1/1, 4/3, 3/2]` 스냅 옵션). **커버 이미지가 없는 캐릭터 모노그램 카드는 `r_i = 1.0` (`1:1` 정사각형) 고정.**
  2. **행 분할 & 직각 정렬:** `ResizeObserver`로 실측한 컨테이너 폭 `W`와 밀도 프리셋별 목표 이미지 높이 `H_target`(`넓게`: ~300px / `표준`: ~210px / `촘촘히`: ~135px; 모바일 `390px`는 `180px`/`125px`) 및 균일 거터 `gap` (`12px` / 촘촘히 `8px`)을 입력받아, 누적 폭 `sum(r_i * H_target) + (k-1)*gap`이 `W`에 가장 가까워지는 지점에서 행을 분할한다.
  3. **행 높이 확정:** 완성된 행의 이미지 높이를 `H_row = (W - (k-1)*gap) / sum(r_i)`로 계산해 **매 행의 좌·우 끝이 1px 오차 없이 직각으로 맞물리게** 배치한다(각 카드의 이미지 영역 높이는 행 내 동일, 카드 하단 캡션 영역 높이도 동일하므로 카드 전체가 완벽한 직교 블록을 이룸). 마지막 불완전 행은 과도한 확대를 막기 위해 `min(H_row, H_target * 1.15)`로 클램프하고 좌측 정렬한다.
  4. **키보드 방향키 탐색 (Spatial Nearest-X Navigation):** 행마다 항목 수 `k`가 다르므로, `justified-rows`가 반환하는 2D 행 구조 `rows[rowIdx][colIdx]`와 각 항목의 수평 중심 좌표 `centerX`를 사용해:
     - `ArrowLeft` / `ArrowRight`: 선형 읽기 순서(좌→우, 행 끝에서 다음 행 첫 칸)로 ±1 이동.
     - `ArrowUp` / `ArrowDown`: 인접 행에서 현재 항목의 `centerX`와 가장 가까운 항목으로 점프(고정 `stepCols` 2~4줄 건너뛰기 회귀 원천 차단).
  5. **레이아웃 안정성 (CLS = 0):** 이미지 색인(`width`, `height`)에 이미 저장된 메타데이터 종횡비를 즉시 사용해 이미지 디코딩 전에도 행 높이와 폭이 0px 흔들림으로 확정된다(메타 미확인 씬/이미지는 `2:3` 또는 `1:1` 기본 비율 예약 후 `ResizeObserver` 동기화).

---

## 3. 모바일(`390×844`) 3-B 채택 + 8대 기능 완결성(Feature-Parity) 감사 매트릭스

**후보 3-B (상단 6탭 가로 스트립 유지 + 2단 컴팩트 액션 바, 총 상단 140px / -45%)** 를 채택한다.
- **우측 스크롤 페이드 큐 강화:** 기존 `AppShell.tsx:1218-1235`의 `canScrollNavRight` (`data-scroll-right="true"`)를 활용해 `.nb-nav-pages-wrap` 우측 끝 `44px` 구간에 `mask-image` 페이드(장식 그라데이션 대신 CSS 알파 마스크로 `DESIGN.md` 무충돌) + 탭 가능한 `44×44px` `>` 스크롤 어포던스 버튼을 배치해, 잘린 `그림체 연구소`·`데이터` 탭을 즉시 인지하고 1탭으로 넘길 수 있게 한다.
- **전 타깃 `>=44px`:** 1단(`46px` 브랜드·Anlas·설정) + 탭 스트립(`46px`, 각 탭 `min-height: 44px`) + 2단 액션 바(`48px`, 모든 버튼 `min-width/height: 44px`).

### 3.1 모바일(`390×844`) 8대 기능 완결성 감사 매트릭스

| # | 기존 기능 영역 | 3-B 진입점 및 위치 | 도달 탭 수 | 현행 대비 누락/은닉 점검 및 3-B 보완 해결책 |
|---|---|---|---:|---|
| **1** | **폴더 탐색 · 추가 · 이름변경/이동** | 2단 좌측 `[📁 기본 출력 · 10 ▾]` 버튼(`flex: 1`, `44px`) → 기존 `FoldersBlock` 전체 화면 시트 오픈 | 1탭 (추가 2탭) | **누락 없음.** 시트 내부 상단에 `[+ 추가]` 버튼(`44px`)·검색창·트리·드라이브/작업폴더 전환·행 더보기(`44px`) 모두 보존. |
| **2** | **씬 / 이미지 모드 전환** | 2단 중앙 `[씬 \| 사진]` 2-way 세그먼트(`44px` 높이) 직접 노출 | **1탭** | **초안 3-B 결함 보완:** v1 3-B 초안에서 오버플로로 밀렸던 모드 전환을 2단 바에 직접 복원(`160+96+44+44=368px <= 390px`). 이미지 모드 전환 시 `＋` 버튼이 `가져오기`로 자동 스위칭. |
| **3** | **새 씬 생성 (이미지 모드: 가져오기)** | 2단 우측 `[＋]` 버튼(`44×44px`, `aria-label="새 씬"` / `"이미지 가져오기"`) 직접 노출 | **1탭** | **누락 없음.** 가장 빈번한 생성 진입점을 1탭 거리로 유지. |
| **4** | **보기 설정 · 검색 · 정렬 · 한 손 리모컨** | 2단 맨 우측 `[☰]` (`보기·리모컨`, `44×44px`, `aria-expanded`) → **하단 정렬 바텀 시트** 오픈 | 1탭 (조작 2탭) | **부유 FAB 차폐 해결 + 원핸드 보존:** 기존 `MobileFloatingRemote`의 화면 영역 전환(`폴더·갤러리·편집·기록`)·빠른 동작(`생산·씬 선택·보관함 내보내기`)과 보기 옵션(`카드\|목록`, `밀도 넓게/표준/촘촘히`, `이미지 검색·정렬`, `폴더 보관함 내보내기`)을 단일 엄지 도달 바텀 시트로 통합. |
| **5** | **다중 선택 배치 바 (씬 선택 · 이미지 선택)** | `씬 선택` ON 또는 이미지 1장 이상 선택 시 **2단 액션 바를 In-Place 배치 바로 제자리 치환** (`CLS=0`) | 1~2탭 | **누락 없음.** 씬 선택 시 `[N개 고름 · 모두 · −1 · +1 · +5 · 완료]`, 이미지 선택 시 `[N장 · 이동 · 이름 · 보관함 · 휴지통 · 해제]`를 `44px` 가로 스크롤/2줄 없이 컴팩트하게 제공. 선택 해제 시 2단 바 즉시 복귀. |
| **6** | **대기열 QueueBar 조작** | 화면 최하단 `BottomQueueBar` (`52px + safe-area-bottom`) 단독 도킹 유지 | **1탭** | **요약 공간 100% 보호:** 리모컨을 하단에 넣지 않아 `[대기열 요약] + [일시정지/재시도] + [생산 세팅]`이 390px에서 안정적으로 표시됨. 오류/진행 상태 모두 원형 유지. |
| **7** | **Anlas 잔액 확인 · 설정 접근** | 1단 우측 `[Anlas]` (`min-height: 44px`) + `[⚙ 설정]` (`44×44px`) 상시 고정 | **1탭** | **44px 미달 해소:** 현행 `28px`/`34px` 링크를 `44px` 터치 타깃으로 상향하고, `Anlas` 클릭 시 계정 설정 딥링크 유지. |
| **8** | **`mobileBackStack` LIFO 뒤로가기 & 토글 대칭성** | 모든 시트·드로어·다이얼로그(`폴더 시트`, `보기·리모컨 바텀 시트`, `EditSheet`, `History`, `ProductionPopup`, `선택 배치 모드`) 등록 | Android Back / `Escape` | **완전 대칭:** 열면 `aria-expanded="true"` + `mobileBackStack.push()`, 닫으면 최상위 레이어만 LIFO 팝 + 트리거 버튼으로 포커스 복귀. |

> **타 라우트 3-B 정렬:** `/presets`·`/characters`는 2단 바에 `[📁 폴더 ▾ | 검색 아이콘 | ＋ | ☰]`, `/style-lab`은 2단 바에 6단계 가로 스트립(`data-scroll-right` 페이드 포함) + `[상세/리모컨]`, `/tools`는 4탭(`도구·작업대·옵션·거쳐 온 길`), `/data`·`/settings`는 기존 섹션 가로 스트립(`44px` 높이 + `44px` 스크롤 큐)으로 일관되게 정렬한다. Android 가로 모드 `(max-height: 500px)` 1단 규칙과 safe-area inset은 그대로 보존한다.

---

## 4. 전 화면 Delta vs. Boundary 및 Status Quo 요약

| 영역 / 라우트 | 핵심 Delta (바꾸는 것) | Boundary / Status Quo (안 건드리는 것) |
|---|---|---|
| **전역 쉘 · 토큰 · 계약** | 무채색(`C<=0.004`)+원색 블루(`H=260°`) 팔레트 전면 교체, `sync-mirror.ts` 공유 유틸 + `bootstrap.ts`/`main.tsx` 부트 테마 복원, `index.html` `Inter`/글로우 제거, `globals.css` `--shadow-overlay` 정의·coarse `44px` 교정·5곳 44px 시각 팽창 분리, 굵기 3종·`13px` 하한·`tabular-nums`, `design-contract.test.ts` 확장 | 7개 탭 순서·`Ctrl+1~7` 단축키, `BottomQueueBar` 상태 머신, `BottomShortcutLegend` `Ctrl+/` 3모드, `Anlas` 동의 게이트, `theme-brightness.test.ts` `0..100%` sRGB & `>= 4.5:1` 대비 검증 |
| **`/` Images** | 3단 무채색 톤 + **1-A+1-B 접이식 폴더 레일(`Alt+A`/헤더 토글)** + **몬드리안 직교 비례 모자이크(Spatial Nearest-X 키보드 탐색)** + Full-Perimeter `2px` 원색 블루 Active 링 + 플로팅 `blur`/`shadow` 제거 + `EditSheet` 176px 압축 + `ProductionPopup` 오버레이 토큰 정리 | 5단계 편집 흐름, `PromptFlowEditor` 칩 조립·순서 모드, `ProductionPopup` 2열 매트릭스 구조(**Status Quo**), 드래그&드롭·로컬 폴더 감시 |
| **`/presets` · `/characters`** | **2-A+2-B `목록\|카드` 토글 영속화** + 캐릭터 카드 몬드리안 직교 모자이크(무커버 `1:1` 정사각형 `--background`) + Full-Perimeter `2px` 원색 블루 Active 링 + In-Place 배치 바(CLS=0) + 우측 정체성 앵커 + 5탭 1행 고정 + `추가` 라벨 복원 | 3열 마스터-디테일 탐색, `Alt+A/G/C`, JSON 가져오기/내보내기, Precise Reference 최대 10장·시험 생성, `쓰는 곳` 딥링크 |
| **`/tools` · `/style-lab`** | **양쪽 공통 하단 `QueueBar` 우측 120px 끊김 계단 버그 수정(`mountSidePane()` 해제)** + 3단 무채색 톤(자식 타일/겨루기 카드 `--background` 동반 재배정으로 면 증발 방지) + 패널/카드 1px 보더 제거 + 비활성 실행 버튼 `opacity: 1` 대비 보존 + 가중치 `tabular-nums` 소수점 2자리 정렬 | 13개 스마트 툴 카탈로그·캔버스 마스크·거쳐 온 길(**Status Quo**), 그림체 연구소 6단계 흐름·Elo 진화(**Status Quo**) |
| **`/data` · `/settings`** | `/data` 3단 무채색 톤 분리·모바일 44px 스크롤 큐 보정 / `/settings` **Status Quo 대표 유지**(미세 그림자 제거·밝기 스와치 1px 링·`tabular-nums`·모바일 44px만 보정) | 7개 데이터 섹션·부모 우선 휴지통 복원, 설정 2열 폼·OKLCH 밝기 슬라이더·단축키 편집기 |

---

## 5. 업데이트된 프리뷰 v2 (무채색 블랙/화이트 + 원색 블루 + 몬드리안 + 3-B)

- 인터랙티브 HTML 프리뷰 (다크/라이트 75% 전환 + 폴더 레일 접기/펼치기 + 목록/카드 토글 체험 가능): [`프리뷰-핵심화면-후보비교.html`](프리뷰-핵심화면-후보비교.html)
- 렌더링 비교 PNG:
  - [`프리뷰-이미지-1440-dark.png`](프리뷰-이미지-1440-dark.png) · [`프리뷰-이미지-1440-light.png`](프리뷰-이미지-1440-light.png)
  - [`프리뷰-라이브러리-1440-dark.png`](프리뷰-라이브러리-1440-dark.png) · [`프리뷰-라이브러리-1440-light.png`](프리뷰-라이브러리-1440-light.png)
  - [`프리뷰-모바일-390-dark.png`](프리뷰-모바일-390-dark.png) · [`프리뷰-모바일-390-light.png`](프리뷰-모바일-390-light.png)

---

## 6. Phase 3 원자적 구현 계획 및 가드레일 (승인 후 진행)

승인 즉시 아래 6개 원자 단위로 구현하며, 매 단계마다 `npm run lint`, `npx tsc --noEmit`, `npm run test:architecture`, `npm run test:design-contract`, `npx vitest run tests/domain/theme-brightness.test.ts` 및 Playwright 전/후 DOM·오버플로·포커스·CLS 검증을 통과시킨다:

1. **Step 3-1 (팔레트·부트·계약 기반):** `src/domain/theme/sync-mirror.ts` 단일 공유 유틸 신설 → `bootstrap.ts`/`main.tsx`/`theme-store.ts` 연결, `brightness.ts` 무채색(`C<=0.004`)+원색 블루(`H=260°`) 솔버 교체 및 `globals.css`/`DESIGN.md`/`theme-brightness.test.ts` 동기화, `index.html` `Inter`/글로우 제거, `globals.css` `--shadow-overlay`·coarse `44px`·시각 팽창 분리, `design-contract.test.ts` CSS/`index.html` 감시 확장.
2. **Step 3-2 (`AppShell` & 모바일 3-B):** 단일 Primary 예산, 모바일 3-B 상단 6탭(`44px`, 우측 스크롤 페이드+`>` 어포던스) + 2단 컴팩트 바 + `보기·리모컨` 바텀 시트 + `mobileBackStack` LIFO 등록.
3. **Step 3-3 (`/` Images 워크벤치):** 1-A+1-B 접이식 폴더 레일, `src/domain/workbench/justified-rows.ts` 몬드리안 직교 모자이크 + Spatial Nearest-X 방향키 탐색, Full-Perimeter `2px` 원색 블루 Active 링, 플로팅 `blur`/`shadow` 제거, `EditSheet` 176px 압축, `ProductionPopup` 오버레이 토큰 정리.
4. **Step 3-4 (`/presets` & `/characters` 라이브러리):** 2-A+2-B `목록|카드` 토글 + `localStorage` 영속화, 캐릭터 몬드리안 모자이크(무커버 `1:1`), Full-Perimeter `2px` Active 링, In-Place 배치 바(CLS=0), 우측 정체성 앵커 + 5탭 1행 고정.
5. **Step 3-5 (`/style-lab` & `/tools`):** 양쪽 `mountSidePane()` 해제(QueueBar 120px 끊김 수정), 3단 무채색 톤 + 자식 면 재배정, 패널/카드 1px 보더 제거, 비활성 버튼 `opacity: 1`, 가중치 `tabular-nums` 2자리 정규화.
6. **Step 3-6 (`/data` & `/settings` 보정 + 최종 검증):** `/data` 3단 톤·모바일 44px, `/settings` 미세 정리, `ui-capture --evidence` 전/후 완료 증거 저장, **Claude 이종 모델 최종 Diff 교차 검토**(복구 시 실행, 여전히 불가 시 사유 명시).
