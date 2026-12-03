# ADR-021: 새 작업대 데이터 모델, 실제 디스크 폴더 통합, 1.5.1 마이그레이션

- 날짜: 2026-12-03
- 상태: 확정 (2026-12-03, 사용자 권장안 전부 승인)
- 기반: [3단계 문서](../의도/새%20생성%20화면%20적용/03%20데이터%20모델.md), [결정 기록](../의도/새%20생성%20화면%20적용/결정%20기록.md) (결정 4·5·7·8·13·19·21·25·26·27·28), [성능 문샷 인사이트](../의도/새%20생성%20화면%20적용/성능%20문샷%20인사이트.md), ADR-012~020
- 범위: 씬·프리셋·캐릭터·실제 폴더·작업대 전역 상태·휴지통·단축키 저장 모델, 1.5.1 → 새 모델 마이그레이션(영속 스냅샷·write-ahead 롤백 저널·단일 IndexedDB 트랜잭션·대응표), 통합 프롬프트·UC 조립 엔진, MCP/`domain/composition` 불변 계약

## 배경

1.5.1까지의 NAI Blue는 씬의 가상 분류 트리(`ScenePreset`, IndexedDB 내 논리 폴더)와 실제 이미지 출력 경로(`GenerationFolderV2`), 생성 설정과 프롬프트가 섞인 옛 프리셋(`nai-blue-presets` · `nai-blue-prompt-library`), 프롬프트와 레퍼런스 이미지가 분리된 캐릭터 스토어(`nai-blue-character-prompts` / `nai-blue-character-store`), 단건 생성 스토어(`nai-blue-generation`)가 각기 다른 구조로 나뉘어 있다.

새 생성 화면 적용(3단계)에서는 이 구조를 초안(`docs/의도/새 생성 화면 초안/바탕/상태.js`)의 단일 데이터 모델과 **실제 디스크 폴더 원칙(결정 5)**으로 통합하되, 아래 네 제약을 동시에 지켜야 한다.

1. 기존 1.5.1 사용자의 씬·프리셋·캐릭터·이미지·조각 프롬프트가 손실 없이 이전되고, 마이그레이션된 옛 씬의 최종 프롬프트·UC·캐릭터 캡션·생성 파라미터가 1.5.1 `buildSceneGenerationParams` 출력과 동일해야 한다.
2. `src/application/agent`, `src/adapters/agent/mcp`, `src/domain/composition`의 입출력 형식, `SceneDocument.presetId` 문서 경계, 리비전 CAS, `semanticSceneSource` 해시(`sourceHash`), `isSceneAuthoringRecord` strict 검증을 깨뜨리지 않는다.
3. 설치본 1.5.1의 데이터와 출력 폴더는 건드리지 않으며, QA 프로필과 Android 앱 전용 폴더 격리(결정 13·25) 및 백업 봉투 v3(`auto-backup.ts`) 호환을 유지한다.
4. 마이그레이션 중 오류나 강제 종료가 발생해도 데이터와 디스크가 일관되게 복구되어야 한다.

아래 13개 항목은 코드를 쓰기 전에 사용자 확인을 받을 설계 결정이다. 각 항목은 현재 상황, 선택지, 권장안, 이유를 함께 정리했다.

---

## 결정 항목 13건

### 1. 씬·프리셋·캐릭터의 정의를 디스크 폴더 안의 파일로 둘지, 앱 DB에 두고 폴더 경로만 가리킬지

**현재 상황과 이유**
결정 5에 따라 앱의 모든 폴더는 실제 디스크 폴더다. 이때 씬·프리셋·캐릭터의 정의 데이터(프롬프트, UC, 연결 ID, 생성 파라미터)를 각 디스크 폴더 안의 JSON 파일로 흩어 둘지, 앱 내부 영속 DB(IndexedDB)에 모아 두고 폴더 ID/경로만 가리킬지 정해야 한다. 어느 방식을 택하든 씬과 프리셋·캐릭터 간 연결(`flow`의 `presetId`, `characterIds`, 휴지통 복원 `links`)은 경로가 아니라 **고유 ID**로 유지한다.

- **가. 앱 내부 영속 DB(IndexedDB)에 정의를 저장하고, 폴더는 실제 디스크 경로를 가리키는 구조 (권장)**
  - **동작**: 씬·프리셋·캐릭터 정의는 앱의 IndexedDB 저장소에 고유 ID로 보관하고, 각 항목은 자신이 속한 실제 디스크 폴더(`folderId` → `GenerationFolderV2` / 기준 루트 하위 상대 경로)를 가리킨다. 앱에서 폴더를 만들면 디스크에 실제 폴더를 생성하고 DB에 등록한다.
  - **탐색기에서 폴더를 바꿨을 때**:
    - *이름 변경·이동*: 고유 ID 연결(`쓰는 곳`, 휴지통 복원 포함)은 전혀 끊기지 않는다. 기존 경로가 디스크에서 사라지면 폴더 트리에 `폴더를 찾을 수 없음` 상태를 표시하고 **새 경로 연결(재연결)** 또는 **폴더 다시 만들기**를 제공한다(4단계 색인 대조 시 같은 이미지 파일 해시·이름으로 이동된 경로 후보를 제안할 수 있다). 씬이 없는 빈 등록 폴더가 사라졌을 때는 경고 배지와 함께 `목록에서 빼기`도 함께 제공한다.
    - *삭제*: 씬·프리셋·캐릭터 정의와 연결이 DB에 그대로 남아 데이터가 한꺼번에 유실되지 않으며, 사용자가 다른 폴더로 옮기거나 정리할 수 있다.
  - **장점**:
    - 사용자의 이미지 출력 폴더에 앱 내부 JSON 파일(`.naiblue.json` 등)이 섞이지 않아 탐색기·외부 뷰어·R2 업로드가 깨끗하다.
    - 기존 MCP 계약(`SceneDocumentCollection` 리비전 CAS, `scene.resolve_many`·`patch_many`·`generation.plan`), 백업 봉투 v3, 자동 스토어 스냅샷(`store-snapshots.ts`), 웹/테스트 환경과 자연스럽게 맞는다.
    - 앱 시작 시 수십~수백 디스크 폴더를 재귀 스캔·파싱하지 않아 첫 화면 표시가 빠르다([성능 문샷 인사이트](../의도/새%20생성%20화면%20적용/성능%20문샷%20인사이트.md)의 스냅샷 시작 원칙과 일치).
  - **단점**: 탐색기에서 폴더 이름만 바꿨을 때 앱이 자동 추적하지 않으면 1회 재연결이 필요하다.
- **나. 각 디스크 폴더 안에 정의 파일(`.naiblue/meta.json` 등)을 분산 저장**
  - **탐색기에서 폴더를 바꿨을 때**: 이름 변경·이동 시 정의 파일도 함께 따라가지만, 등록된 루트 밖으로 옮기면 앱이 찾지 못하고, 탐색기에서 폴더를 지우면 씬 정의와 연결이 영구 유실된다.
  - **장점**: 폴더 단위 복사 시 정의 파일이 같이 이동한다.
  - **단점**: 시작 시 모든 등록 폴더의 파일을 열어야 해 부팅이 느려지고, 기존 단일 CAS·MCP 리비전·백업 봉투 v3·Android 스코프와 충돌하며, 사용자의 그림 폴더마다 앱 설정 파일이 쌓인다.

---

### 2. 프리셋·캐릭터 폴더의 디스크 위치 (결정 5 적용 재확인)

**현재 상황과 이유**
결정 5의 "앱에서 명명하는 폴더는 모두 실제 디스크 폴더"를 씬(이미지 출력 폴더)뿐 아니라 프리셋과 캐릭터의 폴더 분류에도 적용하는 것이 계획의 해석이다. 프리셋·캐릭터는 이미지를 대량 출력하는 대상이 아니므로, 디스크 폴더를 실제로 만들지와 그 위치를 확인받는다.

- **가. 앱 라이브러리 고정 기준 루트 아래 실제 디스크 폴더(`Presets/<폴더명>`, `Characters/<폴더명>`)를 생성·연동 (권장)**
  - **위치**:
    - 데스크톱 설치본: `<Pictures>/NAI_Blue_Library/Presets/<폴더명>`, `<Pictures>/NAI_Blue_Library/Characters/<폴더명>`
    - QA 빌드 및 Android: `<AppData>/NAI_Blue_Library/Presets/<폴더명>`, `<AppData>/NAI_Blue_Library/Characters/<폴더명>` (결정 13·25 격리 준수)
    - **고정 기준 루트 원칙**: `NAI_Blue_Library`는 `MEDIA_STORAGE_BASE_DIRECTORY`에 고정하며, 사용자가 나중에 이미지 출력 폴더(`savePath`)를 바꾸더라도 프리셋·캐릭터 라이브러리 경로는 흔들리지 않는다.
  - **DB ↔ 디스크 진실 관계**: 프리셋·캐릭터 정의는 1번(권장안 `가`)에 따라 DB에 고유 ID로 두고, `folder`(상대 경로 조각, 예: `그림체`, `주인공`, `미분류`)와 `libFolders`가 디스크 폴더와 1:1 대응한다. 탐색기에서 해당 디스크 폴더가 지워지거나 이름이 바뀌면 1번과 동일하게 `폴더를 찾을 수 없음` 표시 + 재연결/다시 만들기로 처리한다(정의는 유실되지 않음).
  - **기존 `CharacterGroup` 마이그레이션**: `character-prompt-store`의 `groups`는 3번의 OS 금지 문자·대소문자·충돌 정규화 규칙을 거쳐 `Characters/<정규화 그룹명>`으로 옮기고, `groupId`가 없거나 고아인 캐릭터는 `Characters/미분류`에 둔다.
  - **장점**: 이미지·프리셋·캐릭터 전 화면에서 "폴더 = 실제 디스크 폴더" 원칙이 예외 없이 일관되고, 탐색기에서 바로 열거나 백업 상대 경로로 이식하기 쉽다.
  - **단점**: 프리셋·캐릭터 폴더 이름에 OS 금지 문자(`\ / : * ? " < > |`, 제어문자, Windows 예약어)를 쓸 수 없어 입력 검증 및 마이그레이션 정규화가 필요하다.
- **나. 이미지(씬) 폴더만 실제 디스크 폴더로 두고, 프리셋·캐릭터 폴더는 DB 내 논리 폴더(그룹)로 유지**
  - **장점**: 폴더명에 특수문자 제약이 없고 디스크에 빈 폴더가 생기지 않는다.
  - **단점**: 결정 5("앱에서 명명하는 폴더는 모두 실제 디스크 폴더")에 예외가 생긴다.

---

### 3. 기존 1.5.1의 가상 씬 폴더(`ScenePreset`)를 실제 디스크 폴더로 옮기는 규칙과 `presetId` 불변 경계

**현재 상황과 이유**
1.5.1에는 `ScenePreset`(가상 씬 폴더 트리, `parentId` 계층, 보관 `archivedAt`)과 `GenerationFolderV2`(실제 디스크 저장 폴더, 씬 단위 `generationFolderId`로 참조)가 별개로 존재한다. 동시에 기존 MCP 계약(`scene.resolve_many`, `scene.patch_many`, `generation.plan`, `production.create`)은 `SceneDocument.presetId`를 문서 단위·리비전 CAS·리소스 바인딩(`${presetId}:${sceneId}`)의 불변 키로 사용한다. 따라서 **디스크 폴더 소속(씬 단위)**과 **MCP 문서 묶음(`presetId`)**을 충돌 없이 연결하는 규칙이 필요하다.

- **핵심 경계 — `presetId`는 불변 문서 ID로 유지, 폴더 소속은 씬 단위 `generationFolderId`로 표현 (권장)**:
  - 기존 `SceneDocument`들은 마이그레이션 때 **합치거나 쪼개지 않는다**. 각 문서의 `presetId`·`revision`·`sourceHash`와 `DEFAULT_SCENE_PRESET_ID`, 그리고 보관 상태(`archivedAt`)를 관리하는 얇은 메타 레지스트리(기존 `nai-blue-scene-presentation` 호환)가 그대로 유지된다.
  - 새 작업대의 좌측 폴더 트리는 가상 `ScenePreset` 트리가 아니라 **각 씬의 실제 디스크 폴더(`generationFolderId` → `GenerationFolderV2`)**를 기준으로 구성한다.
  - MCP `scene.patch_many`가 새 `presetId`+`expectedRevision: 0`으로 문서를 만들면, 그 안의 씬은 명시한 `generationFolderId`(미지정 시 `DEFAULT_GENERATION_FOLDER_ID`)의 실제 디스크 폴더에 속해 폴더 트리에 바로 표시된다.
  - 새 UI에서 사용자가 특정 실제 폴더 안에 새 씬을 만들 때는 그 폴더에 연결된 `presetId`(없으면 `folder-doc:<folderId>` 발급, 기본 출력 폴더는 `DEFAULT_SCENE_PRESET_ID`)의 `SceneDocument`에 저장한다.

- **이미지 파일 이동 여부**: **이미 저장된 이미지 파일은 절대 옮기지 않는다(권장)**.
  - 이유: 파일 이동 시 용량·권한·잠금 위험이 크고, 4단계 색인 마이그레이션·사이드카·외부 참조와 경로가 어긋난다.

- **씬별 실제 폴더 배정 규칙**:
  1. **명시적 저장 폴더가 이미 있던 씬(`generationFolderId`가 유효하고 기본 출력 폴더가 아님)**: 그 `GenerationFolderV2`가 가리키는 **실제 디스크 폴더를 그대로 유지**한다. (한 가상 폴더 안의 씬들이 서로 다른 저장 폴더를 쓰고 있었더라도 각 씬이 자기 이미지가 쌓인 실제 폴더에 남으며, `SceneDocument.presetId`는 쪼개지 않고 그대로 유지된다.)
  2. **저장 폴더가 미지정이거나 기본 출력 폴더(`generation-folder-default`)를 쓰던 씬**:
     - 기본 가상 폴더(`DEFAULT_SCENE_PRESET_ID`)의 씬은 기본 출력 폴더(`<기본 출력 루트>`)에 그대로 둔다.
     - 사용자 가상 폴더(`ScenePreset`, 보관되지 않은 폴더)에 속한 씬은 기본 출력 폴더 아래에 가상 폴더 계층대로 실제 하위 폴더(예: `<기본 출력 루트>/포토부스/나하린`)를 만들고 `GenerationFolderV2` 항목을 등록해 그 `folderId`를 씬에 배정한다.
     - 보관된(`archivedAt` 있음) 가상 폴더는 활성 디스크 폴더를 새로 만들지 않고 보관 상태를 유지한다(복원 시 필요하면 폴더 생성).
  3. **여러 가상 폴더가 같은 실제 저장 폴더를 공유하던 경우**:
     - **가. 이미지 파일과 `SceneDocument`를 건드리지 않고, 같은 실제 폴더에 함께 표시 (권장)**: 두 가상 폴더의 씬들이 모두 같은 `GenerationFolderV2` 폴더 아래에 나타나고, 각 문서의 `presetId`와 리비전은 그대로 보존된다. 같은 실제 폴더 안에서 씬 이름이 겹칠 때만 UI/표시 구분이 가능하도록 필요 시 `씬이름 (옛폴더명)`으로 정리하고, 대응표(`nai-blue-folder-migration-map`)에 원래 `legacyPresetId → folderId`를 기록한다.
     - *나. 대표 가상 폴더 하나만 그 폴더에 두고 나머지는 새 하위 폴더로 분리*: 이미 저장된 이미지 위치와 씬 폴더가 어긋나 4단계 색인 연결이 끊어지므로 비권장.
  4. **OS 금지 문자·예약어·경로 안전 정규화**:
     - 기존 `src/domain/generation-folders.ts` 규칙을 공유한다: 제어문자 및 `\ / : * ? " < > |` → `_`, 앞뒤 공백·끝 `.` 제거, Windows 예약어(`CON`, `PRN`, `AUX`, `NUL`, `COM1~9`, `LPT1~9`) → `_folder` 접미사, 빈 문자열 → `untitled`, 조각당 최대 96자.
     - `parentId` 순환 참조는 기존 `scene-store.ts` 방어 로직대로 끊고 루트 아래에 배치하며, 전체 경로 길이가 안전 한도(220자)를 넘으면 중간 조상을 평탄화해 단축한다.
  5. **이름·대소문자·기존 폴더 충돌 규칙**:
     - Windows 파일시스템의 대소문자 비구분을 반영해 경로 비교는 소문자(`toLowerCase()`) 기준으로 충돌을 판정한다.
     - 서로 다른 가상 폴더가 정규화 후 같은 경로에 겹치거나, 생성하려는 위치에 이미 무관한 디스크 폴더가 존재하면 `-2`, `-3` 순번 접미사를 붙여 기존 사용자 폴더와 섞이지 않게 한다.
  6. **영속 스냅샷 · Write-Ahead 롤백 저널 · 단일 트랜잭션 커밋**:
     - **영속 스냅샷 선행**: 마이그레이션 시작 전 대상 IndexedDB 키 전체의 영속 스냅샷을 `nai-blue-workbench-migration-snapshot`(백업 제외)에 기록한다. 스냅샷 쓰기가 실패하면 마이그레이션을 시작하지 않고 즉시 중단한다.
     - **Write-Ahead 디스크 저널**: `nai-blue-workbench-migration-journal`(백업 제외)에 **폴더를 만들기 전에 먼저** `{ path, existedBefore: boolean, status: 'planned' }`를 기록하고, `mkdir` 성공 직후 `'created'`로 갱신한다.
     - **단일 IndexedDB 트랜잭션**: 모든 스토어 갱신(`nai-blue-workbench-state`, `nai-blue-workbench-scenes`, `nai-blue-prompt-presets`, `nai-blue-character-prompts`, `nai-blue-generation-folder-documents`, `nai-blue-folder-migration-map`, `nai-blue-scene-documents`의 `옛 프리셋` 추가분, 저널 `committed` 표식)을 `keyval` 오브젝트 스토어의 **단일 `readwrite` 트랜잭션**으로 원자적 커밋한다.
     - **오류 롤백 및 크래시 복구**: 트랜잭션 커밋 전에 오류나 프로세스 강제 종료가 발생하면, 다음 시작 시 저널을 읽어 `existedBefore === false`이면서 **현재 비어 있는 폴더만** 역순으로 제거하고(그사이 파일이 들어간 폴더나 원래 있던 폴더는 절대 삭제하지 않음) 영속 스냅샷으로 IndexedDB를 원복한다. 커밋 완료 뒤에는 저널과 스냅샷을 정리한다.
     - **대응표**: `nai-blue-folder-migration-map`에 `{ legacyPresetId → folderId, legacyGenerationFolderId → folderId, mergedPresets, renamedFolders }`를 **절대 경로가 아닌 `folderId` 기준**으로 저장해 4단계 이미지 색인과 백업 이식성을 동시에 확보한다.
     - **원본 키 보존**: 기존 V1 키(`nai-blue-scenes`, `nai-blue-presets`, `nai-blue-prompt-library`, `nai-blue-generation-folder-v1-preimage`)는 읽기 전용 원본으로 남겨 둔다.

---

### 4. `옛 프리셋` 폴더를 만들 디스크 위치와 생성 규칙 (결정 7)

**현재 상황과 이유**
결정 7에 따라 1.5.1 생성 프리셋(`nai-blue-presets`)의 프롬프트·UC는 새 프리셋으로 옮기고, 생성 설정(모델·Steps·Guidance·Sampler·해상도 등)은 `옛 프리셋` 폴더의 같은 이름 씬으로 보존한다. 아울러 기존 `nai-blue-prompt-library`에 저장돼 있던 프롬프트 프리셋도 함께 이관해야 한다.

- **가. 기본 출력 폴더 바로 아래 `<기본 출력 루트>/옛 프리셋` 생성 (권장)**
  - 데스크톱 설치본: `<기본 출력 루트>/옛 프리셋` (`sceneSavePath`가 따로 지정돼 있으면 `<sceneSavePath>/옛 프리셋`)
  - QA 빌드 및 Android: `<AppData>/NAI_Blue_Output/옛 프리셋`
  - **충돌 방지**: 해당 위치에 무관한 사용자 폴더 `옛 프리셋`이 이미 있으면 `옛 프리셋 (마이그레이션)`으로 생성하고 실행 전 확인 목록에 알린다.
  - **대상 및 개수 일치 규칙**:
    - `nai-blue-presets`의 모든 프리셋(프롬프트가 비어 있어도 생성 설정 보존을 위해 1:1 이전)을 대상으로 하되, 사용자가 한 번도 수정하지 않은 내장 공장 기본 프리셋 1종(기본 ID + 공장 기본 해시 일치)만 있는 경우에는 빈 `옛 프리셋` 폴더를 만들지 않는다(사용자가 기본 프리셋을 수정했다면 이전한다).
    - 이름이 겹치면 `(2)`, `(3)`을 붙여 모든 옛 프리셋마다 `옛 프리셋` 폴더에 씬이 정확히 1개씩 대응되게 한다.
    - 이 씬들은 전용 문서 ID `presetId: 'legacy-presets-scene-doc'`에 저장해 기존 `SceneDocument`의 `presetId`·리비전과 충돌하지 않게 한다.
  - **`nai-blue-prompt-library` 함께 이관**: `nai-blue-prompt-library`(옛 별칭 `novelaiPromptEditorState`, `prompt-presets`, `promptPresets` 포함)의 프롬프트 항목도 새 `nai-blue-prompt-presets`의 `기존 프롬프트` 폴더로 옮기고, 이름 충돌 시 `(2)` 접미사를 붙인다. 원본 키는 읽기 전용으로 남긴다.
  - **장점**: 이미지 화면 좌측 폴더 트리에서 평소 작업 폴더 바로 옆에 나타나 확인과 정리가 쉽다.
- **나. `NAI_Blue_Library/옛 프리셋` 아래에 분리**
  - **장점**: 출력 폴더 목록이 깨끗하다.
  - **단점**: 씬 폴더 트리에 별도 루트가 생겨 눈에 덜 띈다.

---

### 5. 조각 프롬프트(`<이름>`) 처리 방안과 `<a|b>` · `||a|b||` 평가 순서

**현재 상황과 이유**
결정 8에서 프리셋 화면에 `조각` 유형을 추가하지 않기로 했다. 현재 앱에는 조각 저장소(`nai-blue-wildcards` + 별도 DB `nai-blue-wildcard-content`)와 결정적 치환 엔진(`domain/composition/fragment-resolver.ts`, `lib/fragment-processor.ts`)이 있으며, 결정 4로 공식 웹 Prompt Randomizer(`||a|b||`)를 추가해야 한다.

**1) 조각 데이터와 치환 기능 처리**
- **가. 조각 저장소와 전송 직전 치환 엔진은 유지하되, 편집 화면은 두지 않음 (권장)**
  - `<이름>`(무작위 1줄), `<*이름>`(순차 1줄), `<a|b>`(인라인 무작위), `(a/b)`, `a/b` 문법이 1.5.1과 동일하게 동작한다.
  - 구조화 프롬프트 모듈(`src/stores/prompt-module-library-store.ts`, `nai-blue-structured-prompt-modules`)은 3단계에서 제거하되, 13번/백업 규칙에 따라 옛 백업 복원 시 `declared-ignored`로 안전 무시한다.
  - **장점**: 다중 줄 무작위 선택과 순차 카운터는 정적 텍스트 묶음인 프리셋으로 손실 없이 옮길 수 없으므로 기존 프롬프트가 깨지지 않고 3단계 완료 기준을 그대로 충족한다.
  - **단점**: 앱 UI 안에서 조각 정의를 새로 편집할 수는 없다.
- **나. 조각을 프리셋으로 옮기고 프롬프트 참조를 풀어 쓴 뒤 조각 기능 제거**
  - **단점**: 무작위/순차 선택 동작 자체가 소실되어 기존 씬 결과가 달라진다.

**2) `<이름>`·`<a|b>`·`a/b` (조각)와 `||a|b||` (Prompt Randomizer) 평가 순서 및 시드 결정성**
- **충돌 지점**: 단순하게 "조각 전체 → Randomizer" 순서로만 돌리면, `||<*x>|<*y>||`에서 선택되지 않은 갈래 `<*y>`의 순차 카운터까지 올라가고, `||1girl/solo|x||`에서 슬래시 선택이 `||...||`보다 먼저 갈래를 축소하며, `<a||b|c||>`가 `<...>` 인라인 선택으로 오해석된다. 반대로 "Randomizer만 먼저" 돌리면 조각 파일 `<outfit>` 안에 들어 있는 `||red|blue||`가 평가되지 않는다.
- **권장 3패스 결정적 파이프라인 (전부 `domain/composition`의 `createDeterministicRandom` + `randomTrace`에 통합)**:
  1. **패스 1 — 바깥 `||...||` 선택**: `<...>` 바깥의 `||...||` 구간을 먼저 평가해 선택된 **한 갈래만** 남긴다(선택되지 않은 갈래의 `<*이름>` 카운터 미소비, `||1girl/solo|x||` 보존).
  2. **패스 2 — 기존 조각 치환(`resolveFragments`)**: `<이름>`, `<*이름>`, `<a|b>`, `(a/b)`, 슬래시 선택을 수행한다.
  3. **패스 3 — 확장된 `||...||` 후평가**: 패스 2에서 조각 파일 본문이 펼쳐지며 새로 나타난 `||...||`만 한 번 더 평가한다.
- **문법 경계·예외 규칙**:
  - `promptTextMode === 'verbatim'`인 씬은 1.5.1 계약대로 조각·Randomizer 치환을 모두 건너뛴다.
  - NovelAI 가중치 문법(`2::tag::`, `1.5::a, b::`, 음수 가중치)은 `||...||` 경계 파서에서 정확히 구분하며, 닫히지 않은 `||`는 오류를 내지 않고 원문 그대로 보낸다. 빈 갈래(`||a|||`)와 중첩 `||...||`는 공식 웹 동작을 단위 테스트로 고정한다.
  - 시드 결정성: Randomizer도 `createDeterministicRandom`(전용 스트림 키 `prompt-randomizer`)을 사용해 `generation.plan` 해시·`seedPolicy.replay`·`randomTrace`와 미리보기(`peekSelect`)·토큰 수 계산이 실제 전송 값과 일치하게 한다. 순차 카운터 커밋은 기존 `prepareWildcardResolution` / `commitSequence`대로 생성 성공 후에만 반영한다.

---

### 6. 초안에만 있는 자리(글로벌 베이스·UC, 공통 세팅, 실행 규칙, 휴지통 등)의 저장 위치

**현재 상황과 이유**
초안 `db`에는 현재 앱의 단일 스토어에 딱 맞지 않는 작업대 전역 값(`base`, `uc`, `shared`, `pins`, `count`, `seed`, `run`, `folders`, `libFolders`, `view`, `cols`, `collapsed`)과 씬별 작업대 확장 값(`flow`, `ucFlow`, `own`, `positions` 등)이 있다.

- **가. 작업대 전용 영속 키 2종(`nai-blue-workbench-state`, `nai-blue-workbench-scenes`) 신설 + `nai-blue-trash` 확장 (권장)**
  - **`nai-blue-workbench-state`** (schemaVersion: 1, `BACKUP_STORE_KEYS`·`SUPPORTED_BACKUP_STORE_VERSIONS`·`CRITICAL_PERSISTENCE_KEYS` 등록):
    - `base`(글로벌 베이스), `uc`(글로벌 UC)
    - `shared`(공통 세팅 3파트 값), `pins`(`('settings' | 'refs' | 'size')[]`, 기본 `['settings', 'refs']`)
    - `count`(기본 장수, 기본 `1`), `seed`(생성 시드 문자열, 기본 `''`)
    - `run`(실행 규칙: `order`, `delay`, `fixed`, `min`, `max`, `retry`, `streak`, `sub`)
    - `registeredFolderIds`(사용자가 명시적으로 추가한 씬 폴더 ID 목록), `libFolders`(`{ preset: string[], character: string[] }`)
    - 보기·선택 상태: `activeFolderId`, `activeSceneId`, `view` (`'grid' | 'list'`), `galleryMode` (`'scenes' | 'images'`), `galleryCols` (`2 | 4 | 8`, 기본 `4`), `collapsedFolderIds`
    - 초기 마이그레이션 시 `nai-blue-generation`의 `basePrompt`·`negativePrompt`·현재 생성 설정을 `base`·`uc`·`shared`의 초기값으로 복사한다(단, 기존 1.5.1 씬에는 자동 주입하지 않음 — 11번 참조).
  - **`nai-blue-workbench-scenes`** (schemaVersion: 1, `BACKUP_STORE_KEYS`·`SUPPORTED_BACKUP_STORE_VERSIONS`·`CRITICAL_PERSISTENCE_KEYS` 등록):
    - `Record<sceneId, SceneWorkbenchRecord>` (`flow`, `ucFlow`, `baseUnpacked`, `globalUcUnpacked`, `ucUnpacked`, `characterIds`, `positions`, `own`, `syncedDocumentRevision`).
    - 씬 변경 시 `nai-blue-scene-documents`와 **단일 IndexedDB `readwrite` 트랜잭션**으로 원자적 커밋한다.
    - **선택 근거(별도 키 vs `SceneAuthoringRecord` 내부 `workbench?` 필드)**: 기존 `indexeddb-scene-repository.ts`의 `isSceneAuthoringRecord`가 `hasOnlyKeys` strict 검증을 강제하고 `plan-scene-batch.ts`의 `semanticSceneSource`가 씬 레코드 전체를 해시하므로, 씬 레코드 안에 필드를 넣으면 기존 생산 요청이 `PRODUCTION_SOURCE_CHANGED`로 막히고 1.5.1 설치본으로 내려갈 때 컬렉션 전체가 읽기 거부된다. 별도 키로 분리하면 기존 `SceneDocument` 계약·해시·다운그레이드 안전성을 100% 보존할 수 있다.
  - **`nai-blue-trash`** (기존 `src/services/trash/trash-store.ts`, 30일 보관 유지):
    - 기존 `TrashItem` 유니온(`image | scene | folder | library`)에 `preset`·`character` 두 종류를 추가하고, 복원용 `links: Array<{ ownerKind: 'scene' | 'character'; ownerId: string; flowIndex: number; ucFlowIndex?: number; wasUcUnpacked?: boolean }>`를 저장한다.
  - **쓰는 곳이 없어진 스토어와 백업 키 정리**:
    - 코드 참조가 0건인 `generation-draft-store.ts`, `generation-session-store.ts`, `layout-store.ts`(`nai-blue-layout`, 2단계 `workbench-shell-store.ts`가 대체)와 `prompt-module-library-store.ts`(`nai-blue-structured-prompt-modules`)를 제거한다.
    - `auto-backup.ts`와 `indexed-db.ts`에 `RETIRED_IGNORED_BACKUP_KEYS` (`['nai-blue-layout', 'nai-blue-structured-prompt-modules']`)를 명시해, 옛 1.5.1 백업 복원 시 `unknown-store-key` 오류가 아니라 `declared-ignored`로 안전하게 건너뛰고 봉투 해시·개수 검증을 통과하게 한다.
    - `nai-blue-scene-presentation`은 MCP의 `archivedAt`·`presets` 메타 조회 호환을 위해 11단계 정리 전까지 읽기·쓰기 호환을 유지한다.
- **나. `SceneAuthoringRecord`에 `workbench?` 필드를 직접 추가하고 `nai-blue-settings`/`nai-blue-generation`에 전역 값 분산**
  - **단점**: `isSceneAuthoringRecord` strict 검증·`semanticSceneSource` 해시 변경·다운그레이드 시 컬렉션 전체 거부·레거시 스토어 결합도 증가 문제가 한꺼번에 생긴다.

---

### 7. 폴더 트리에 보이는 범위와 앱 밖에서 만든 하위 폴더 처리

**현재 상황과 이유**
초안은 디스크 전체를 탐색하지 않고 ① 씬이 속한 폴더, ② 사용자가 추가한 폴더, ③ 그 조상 폴더만 트리에 표시한다. 탐색기(앱 밖)에서 작업 폴더 안에 새 하위 폴더를 만들었을 때 어떻게 다룰지 정해야 한다.

- **가. 등록된 폴더(씬 소속 폴더 + 사용자가 추가한 폴더 + 그 조상)만 트리에 표시하고, 앱 밖 하위 폴더는 자동 스캔하지 않음 (권장)**
  - 탐색기에서 만든 폴더를 앱에 넣고 싶을 때는 `폴더 추가(Alt+N)`로 고르거나, 폴더 우클릭 메뉴의 `하위 폴더 불러오기`(선택한 폴더 바로 아래 1단계 하위 폴더를 확인 후 편입)를 쓴다.
  - 트리 루트는 초안의 `작업 폴더부터`(`parent`: 등록 폴더의 바로 상위 폴더를 루트로 삼고, 상위 폴더가 없는 드라이브는 드라이브 그대로) 방식을 기본으로 쓴다.
  - 씬이 없는 빈 등록 폴더가 탐색기에서 지워졌을 때는 경고 배지 + `다시 만들기` / `트리에서 빼기`를 제공한다.
  - **장점**: 상위 루트를 추가해도 무관한 하위 폴더(`node_modules`, `.git`, 백업 등)가 트리를 오염시키지 않고 앱 시작 시 디스크 재귀 스캔 I/O가 0이다.
  - **단점**: 탐색기에서 만든 빈 폴더는 1회 추가 전까지 트리에 자동으로 나타나지 않는다.
- **나. 등록된 루트 아래 모든 디스크 하위 폴더를 시작·포커스마다 자동 스캔해 표시**
  - **단점**: 무관한 하위 폴더가 대량 유입되고 시작 지연이 커진다.

---

### 8. Android에서의 폴더 규칙 (결정 13)

**현재 상황과 이유**
결정 13에 따라 Android(`s24-ultra`)에서는 공용 저장소(SAF) 대신 앱 전용 폴더 저장 + 사진 보관함 내보내기를 사용한다.

- **권장 설계 (단일 플랫폼 경계 유지)**:
  - `src/platform/storage.ts`의 `MEDIA_STORAGE_BASE_DIRECTORY` (`isMobileRuntime || IS_QA_BUILD ? BaseDirectory.AppData : BaseDirectory.Picture`)와 `shouldUseAbsoluteMediaPath` (`requested && !isMobileRuntime`)를 단일 출처로 유지한다.
  - **Android**: 모든 씬 폴더는 `AppData/NAI_Blue_Output/...`, 프리셋·캐릭터 폴더는 `AppData/NAI_Blue_Library/Presets/...`·`Characters/...` 아래 상대 경로로만 생성·접근한다. 임의 절대 경로 추가 UI는 비활성화하고 사유를 안내한다.
  - **QA 데스크톱 빌드**: 기본 출력·라이브러리·백업 루트는 `AppData`로 격리하되(설치본 1.5.1 비침범), 데스크톱 기능 QA를 위해 사용자가 명시적으로 고른 테스트 폴더 추가는 허용한다(`shouldUseAbsoluteMediaPath`는 `isMobileRuntime`만 차단).
  - 사진 보관함(갤러리)으로 내보내기는 13단계에서 별도 내보내기 액션으로 제공하며 원본 폴더 트리를 변경하지 않는다.

---

### 9. 백업·복원과 기기 연결(LAN 동기화)에서의 폴더 경로 표현 및 1.5.1 백업 복원 흐름

**현재 상황과 이유**
데스크톱은 PC의 절대 경로(`E:/...`)를 쓰고 Android는 앱 전용 폴더 아래만 쓴다. 백업을 다른 PC나 Android에서 복원할 때, 옛 1.5.1 백업을 새 앱에 복원할 때, 그리고 기기 연결로 프리셋·생성 세팅을 동기화할 때 폴더 경로와 마이그레이션이 안전하게 동작해야 한다.

- **가. 백업 직렬화 계층에서 이식용 상대 경로 참조(`PortableFolderRef`)로 변환·복원 (권장)**
  - **런타임 vs 백업 분리**: 런타임 저장소(`GenerationFolderDocument`)는 기존 `rootDirectory` + `useAbsolutePath` + `pathSegment` 계약을 그대로 유지하고, 백업 내보내기/복원(`auto-backup.ts`) 시에만 아래 `PortableFolderRef` 매니페스트를 함께 직렬화·해석한다.
    - 기본 출력 루트 아래 폴더: `{ kind: 'relative', root: 'output', relPath: '포토부스/나하린' }`
    - 프리셋·캐릭터 폴더: `{ kind: 'relative', root: 'presets' | 'characters', relPath: '그림체' }`
    - 데스크톱에서 기본 출력 루트 밖의 절대 경로를 쓴 폴더: `{ kind: 'external', originalPath: 'D:/Work/CharA', fallbackRelPath: 'imported/CharA' }`
  - **복원 규칙**:
    - `relative` 항목은 대상 기기(데스크톱·QA·Android)의 기준 루트 아래에 그대로 결합한다.
    - `external` 항목은 **복원 확인 창**에서 "원래 경로 유지(대상 데스크톱에 해당 경로가 있을 때만 선택 가능)" vs "`<기본 출력 루트>/<fallbackRelPath>`로 재매핑"을 명시해, 다른 PC에 우연히 같은 이름의 남의 폴더가 있어도 자동 덮어쓰기를 방지한다. Android에서는 자동으로 `<AppData>/NAI_Blue_Output/<fallbackRelPath>`로 재매핑하며 `fallbackRelPath` 충돌 시 `-2`, `-3`을 붙인다.
  - **1.5.1 백업을 새 앱에 복원할 때의 흐름**:
    - 복원 대상 봉투에 `nai-blue-workbench-state`가 없으면 1.5.1 백업으로 판별한다.
    - 복원 직후 기존 `committed` 저널·대응표를 초기화하고, 3번의 마이그레이션 미리보기(새로 생길 디스크 폴더 목록)를 확인받은 뒤 1.5.1 → 새 모델 마이그레이션을 1회 실행한다.
  - **기기 연결(LAN 동기화)**:
    - 기존 `src/services/sync/sanitizer.ts` 원칙대로 로컬 절대 경로(`originalPath`, `rootDirectory`)는 절대 전송하지 않는다.
    - 프리셋·캐릭터 동기화 시 `folder` 이름(상대 폴더명)을 전송하되, 수신 측에서 3번의 경로 조각 정규화 규칙으로 검증하고 해당 폴더가 없으면 `Presets/`·`Characters/` 아래에 생성한다. 생성 세팅은 경로 없이 논리 값만 동기화한다.
  - **장점**: Windows ↔ 다른 Windows PC ↔ Android 간 백업·복원이 안전하고, 1.5.1 백업 복원 및 LAN 동기화 보안 경계도 깨지지 않는다.
- **나. 절대 경로 문자열을 그대로 백업·복원**
  - **단점**: 다른 PC나 Android에 복원할 때 `E:/...` 경로가 무효가 되어 저장과 폴더 트리가 깨진다.

---

### 10. 초안의 `db`와 현재 앱 문서·스토어 1:1 대응표

| 초안 `db` 항목 | 현재 앱 저장 키 / 모듈 (1.5.1) | 3단계 이후 저장 자리 (권장안) | 백업 등록 | 비고 |
|---|---|---|---|---|
| `db.base`, `db.uc` | `nai-blue-generation` (`basePrompt`, `negativePrompt`) | `nai-blue-workbench-state` (`base`, `uc`) | 등록 | 신규 씬 기본값(옛 씬에는 미주입) |
| `db.shared`, `db.pins` | `nai-blue-generation` + 씬별 개별 값 | `nai-blue-workbench-state` (`shared`, `pins`) | 등록 | 3파트(`settings`·`refs`·`size`) 전환 |
| `db.count`, `db.seed`, `db.run` | `nai-blue-settings` (`generationDelay` 등) | `nai-blue-workbench-state` (`count`, `seed`, `run`) | 등록 | 실행 규칙 통합 |
| `db.scenes[]` (MCP·v1 권위) | `nai-blue-scene-documents` (V1 원본 `nai-blue-scenes`) | `nai-blue-scene-documents` (스키마·해시 불변) | 등록 | `presetId`·`revision`·`sourceHash` 유지 |
| `db.scenes[]` (작업대 확장) | *(신규)* | `nai-blue-workbench-scenes` (`sceneId → 확장`) | 등록 | `flow`·`ucFlow`·`own`·`positions`, 단일 IDB 트랜잭션 커밋 |
| `db.folders[]`, `db.folder` | `nai-blue-generation-folder-documents` + `ScenePreset` | `nai-blue-generation-folder-documents` + `nai-blue-workbench-state` (`registeredFolderIds`, `activeFolderId`) | 등록 | 대응표 `nai-blue-folder-migration-map` 등록 |
| `db.presets[]` | `nai-blue-presets` + `nai-blue-prompt-library` | `nai-blue-prompt-presets` (v1, 신규) | 등록 | 옛 `nai-blue-presets` 설정은 `옛 프리셋` 씬으로 보존 |
| `db.characters[]` | `nai-blue-character-prompts` + `nai-blue-character-store` | `nai-blue-character-prompts` (v3 확장) | 등록 | `folder`·`cover`·`flow`·`ucFlow`·캐릭터별 레퍼런스, 이미지 파일은 `AppData/references/` 재사용 |
| `db.libFolders` | `CharacterGroup` | `nai-blue-workbench-state` (`libFolders`) + 디스크 `Presets/`·`Characters/` | 등록 | 빈 폴더 유지 |
| `db.trash` | `nai-blue-trash` | `nai-blue-trash` 확장 (`preset`·`character` + `links`) | 제외(기존 유지) | 30일 보관 |
| `db.view`, `db.cols`, `db.collapsed`, `db.sceneId` | `nai-blue-scene-presentation` | `nai-blue-workbench-state` (보기/선택) + `nai-blue-scene-presentation` (`archivedAt`·`presets` 호환 유지) | 등록 | 11단계에서 프레젠테이션 키 정리 |
| `db.layout` | `nai-blue-layout` (미사용) | 2단계 `workbench-shell-store.ts` (`nai-blue-workbench-splits-v1`) | `declared-ignored` | `layout-store.ts` 제거 |
| `db.wallet` | `auth-store.ts` (실시간 API) | `auth-store.ts` 유지 | 제외 | 더미 지갑 미사용 |
| `db.jobs` | `nai-blue-queue-repository` | 8단계에서 통합 (3단계 범위 밖) | 제외(기존 유지) | 1단계 단일 관문 유지 |
| `db.tools`, `db.lab`, `db.settings` | 기존 키 4종 | 기존 키 유지 | 등록 | 9·10·11단계에서 화면 교체 |
| *(초안 없음)* 조각 프롬프트 | `nai-blue-wildcards` + `nai-blue-wildcard-content` | 유지 (편집 화면 없음) | 등록(기존 유지) | 전송 직전 치환 유지 |
| *(초안 없음)* 단축키 오버라이드 | `nai-blue-shortcuts` (v2) | `nai-blue-shortcuts` (v2 유지) | 등록(기존 유지) | 13번 참조 |
| *(내부)* 마이그레이션 저널·스냅샷 | *(신규)* | `nai-blue-workbench-migration-journal`, `nai-blue-workbench-migration-snapshot` | **제외** | 로컬 복구 전용(백업 비포함) |
| *(제거)* 구 스토어·구조화 모듈 | `generation-draft-store.ts`, `generation-session-store.ts`, `layout-store.ts`, `prompt-module-library-store.ts` | 제거 | `declared-ignored` | 옛 백업 복원 시 오류 없이 무시 |

---

### 11. 프롬프트·UC 흐름(`flow`·`ucFlow`) 저장, 1.5.1 동등성, MCP 형식 변환 (결정 21)

**현재 상황과 이유**
결정 21에 따라 씬과 캐릭터는 프롬프트 흐름(`flow`)과 UC 흐름(`ucFlow`) 배열을 가진다. 코드 대조 결과 1.5.1의 실제 씬 조립(`build-scene-params.ts:636-641`, `resolve-scenes.ts:135-140`)은 글로벌 베이스·글로벌 UC를 섞지 않고 `[폴더 commonPrompt, 씬 prompts.base]` + `additional ?? scenePrompt`로 결합하며, `prompts.character`·`characterNegative`는 메인 프롬프트가 아니라 **캐릭터 캡션**으로 보낸다. 이를 놓치지 않고 1.5.1과 100% 동일한 출력을 보장해야 한다.

**1) 흐름 데이터 구조**
- `PromptFlowEntry`: `{ kind: 'base' }` *(씬 전용)* | `{ kind: 'preset', presetId: string }` | `{ kind: 'tag', text: string }` | `{ kind: 'break' }`
- `UcFlowEntry`: `{ kind: 'globalUc' }` *(씬 전용)* | `{ kind: 'preset', presetId: string }` | `{ kind: 'tag', text: string }` | `{ kind: 'break' }`
- 씬(`SceneWorkbenchRecord`)은 `flow`, `ucFlow`, `baseUnpacked`, `globalUcUnpacked`, `ucUnpacked`, `rawLegacyBlock?: boolean`을 가진다.
- 캐릭터는 `flow`, `ucFlow`, `ucUnpacked`를 가진다(`base`·`globalUc` 없음).

**2) 1.5.1 데이터 마이그레이션 규칙 (출력 100% 동등성 보장)**
- **글로벌 칩 미주입**: 1.5.1 씬은 글로벌 베이스·글로벌 UC를 쓰지 않았으므로, **마이그레이션되는 모든 옛 씬은 `baseUnpacked: true`, `globalUcUnpacked: true`로 설정**하고 `{ kind: 'base' }`·`{ kind: 'globalUc' }` 칩을 넣지 않는다. (새로 만드는 씬만 기본으로 `[{ kind: 'base' }]`·`[{ kind: 'globalUc' }]`로 시작한다.)
- **원문 덩어리 보존(왕복 변형 방지)**: 1.5.1 씬의 `prompts.base`, `prompts.additional ?? scenePrompt`, `prompts.negative`는 마이그레이션 시 `parsePrompt`로 콤마 분해·재결합하지 않고(중복 콤마·줄바꿈·`#` 주석·끝 공백·`verbatim` 원문이 바뀌는 것을 방지), 비어 있지 않은 구간을 원문 그대로 `tag` 항목으로 보존한다.
- **`GenerationFolder.commonPrompt` 유지**: 폴더에 `commonPrompt`가 설정돼 있으면 1.5.1과 동일하게 조립 맨 앞(씬 `flow` 앞)에 결합해 기존 씬 출력과 `agent-workflow-guide.ts`의 verbatim 계약을 그대로 유지한다.
- **`prompts.character` · `characterNegative` · `characterCaptions`**: 메인 씬 `flow`에 섞지 않고 캐릭터 캡션 경로로 그대로 유지한다. 연속 좌표 `{ x, y }`와 `enabled`·`characterPositionEnabled` 원값을 보존하고, UI 5×5 격자(`A1..E5`)를 사용자가 조작할 때만 대응 좌표로 갱신한다.
- **`compositionRef`와 `excludePinned`**: `SceneAuthoringRecord`의 `compositionRef`(`sceneContributions`, `paramsOverride`, `characterOverrides`)와 `excludePinned`는 그대로 보존한다(전자는 기존 컴포지션 결합 그대로 동작, 후자는 저장·해시 호환용으로 보존하되 실행에는 미사용).
- **`qualityToggle` · `ucPreset` 변환 표**:
  - `qualityToggle: true` → `quality: 'standard'`, `false` → `quality: 'none'` (새 UI에서 V5 전용 `'light'`를 고르면 `SceneWorkbenchRecord.own.settings.quality = 'light'`로 저장하고, v1 투영에는 `qualityToggle: true`를 기록해 MCP 호환 유지).
  - `ucPreset` 숫자(`0..4`) ↔ 문자열 ID(`heavy`·`light`·`furry`·`human`·`none`)는 1단계 `model-capability-table.ts`의 모델별 공식 매핑 표를 단일 출처로 변환한다.
- **골든 회귀 테스트 선행**: 구현 시작 전 1.5.1 표본 씬 4종(`commonPrompt` 포함, `sceneContributions` replace 포함, `promptTextMode: 'verbatim'`, `characterCaptions` + 연속 좌표 포함)의 `buildSceneGenerationParams` 출력과 `contentHash`를 골든으로 고정해 마이그레이션 전후 100% 일치를 검증한다.

**3) UC에서만 프리셋을 풀었을 때(`ucUnpacked`)**
- `unpackPreset(owner, presetId, customText, 'uc')` 시 긍정 `flow`의 `{ kind: 'preset', presetId }`는 유지하고, `ucFlow`의 해당 프리셋 칩을 `parsePrompt(customText)`로 치환한 뒤 `ucUnpacked`에 `presetId`를 기록한다. `syncUcPresets`는 `ucUnpacked`에 든 프리셋을 `ucFlow`에 자동 재삽입하지 않으며, 긍정 `flow`에서 연결을 끊었다가 다시 연결하면 `ucUnpacked`에서 제거한다.

**4) 단일 최종 프롬프트·UC 조립 함수**
- 통합 편집기(5·7단계), 스냅샷/기록, 요청 본문 생성이 하나의 순수 조립 함수(`assembleScenePrompts` / `assembleCharacterPrompts`)를 공유한다.
  - 씬 프롬프트: `[폴더 commonPrompt] → assembleFlow(scene.flow, 'prompt') → [모델 품질 태그 프리셋] → [조합 전용 extra]`
  - 씬 UC: `[모델 내장 UC 프리셋] → assembleFlow(scene.ucFlow, 'uc')`
  - 캐릭터 프롬프트·UC: `assembleFlow(character.flow, 'prompt')` / `assembleFlow(character.ucFlow, 'uc')`
- 전송 직전(`verbatim` 제외) 5번의 3패스 결정적 치환(바깥 `||...||` → 조각 → 확장된 `||...||`)을 적용한다.

**5) MCP · `domain/composition` 변환 규칙 (입출력 형식 불변)**
- **권위 분리**: `SceneDocument`의 v1 필드가 MCP의 권위 값으로 남고, 작업대 UI에서 편집할 때는 단일 IndexedDB 트랜잭션으로 `SceneWorkbenchRecord`와 `SceneDocument`의 v1 투영(`prompts`, `generation`, `width`, `height`, `characterCaptions`, `preciseReferences`, `imageSource`)을 함께 갱신한다(`syncedDocumentRevision = document.revision`).
- **읽기/계획(`scene.resolve_many`, `generation.plan`)**: 기존 `SceneDocument`를 그대로 읽어 응답하므로 `presetId`, `revision`, `sourceHash`, 응답 스키마가 1.5.1과 완전히 같다.
- **쓰기(`scene.patch_many`)**: MCP가 `SceneDocument`를 수정해 `document.revision > workbench.syncedDocumentRevision`이 되면, 다음 작업대 읽기/동기화 시 MCP가 바꾼 필드를 감지해 해당 채널의 `flow`/`ucFlow`를 MCP 원문으로 갱신(해당 채널에 연결돼 있던 프리셋 칩은 풀어 반영하고 진단 로그에 기록)한 뒤 `syncedDocumentRevision`을 맞춘다.

---

### 12. 씬에 새로 생긴 값의 저장 자리와 `공통 · 이 씬만` 파트 분류

초안(`바탕/상태.js` `PARTS`)의 3파트 분류를 그대로 따른다. 공통으로 묶인 파트(`pins`에 포함)는 `nai-blue-workbench-state.shared`에서, `이 씬만`으로 분리된 파트는 `nai-blue-workbench-scenes[sceneId].own`에서 읽고 쓴다.

| 분류 | 저장 항목 | 저장 자리 |
|---|---|---|
| **씬 고유** (공통 묶음 불가) | `id`, `name`, `generationFolderId`(실제 폴더 ID), `prompt`, `uc`, `flow`, `ucFlow`, `baseUnpacked`, `globalUcUnpacked`, `ucUnpacked`, `characterIds`, `positions` (`Record<characterId, 'auto' \| 'A1'..'E5' \| { x: number; y: number }>`), `artifactRefs`, `createdAt` | `SceneAuthoringRecord`(v1 권위) + `SceneWorkbenchRecord`(`nai-blue-workbench-scenes`) |
| **`settings` 파트** (`공통 · 이 씬만`) | `model`, `mode` (`'Anime' \| 'Furry'`), `quality` (`'standard' \| 'light' \| 'none'`), `transparent` (`boolean`), `ucPreset` (`'heavy' \| 'light' \| 'furry' \| 'human' \| 'none'`), `steps`, `guidance`, `sampler`, `noise`, `variety`, `rescale` | `shared.settings` 또는 `own.settings` |
| **`refs` 파트** (`공통 · 이 씬만`) | `precise`, `preciseStrength`, `preciseImages[]`, `vibe`, `vibeStrength`, `vibeImages[]`, `i2i`, `i2iStrength`, `i2iImages[]` *(이미지 바이트는 기존 `AppData/references/` 파일 참조, DB에는 메타·경로·160px 썸네일만 저장)* | `shared.refs` 또는 `own.refs` |
| **`size` 파트** (`공통 · 이 씬만`) | `width`, `height` (공식 해상도 프리셋 또는 64배수 직접 입력) | `shared.size` 또는 `own.size` |
| **작업대 보기 설정** | 갤러리 그리드 열 수 `galleryCols` (`2 \| 4 \| 8`, 기본 `4`), `view` (`'grid' \| 'list'`), `galleryMode` (`'scenes' \| 'images'`) | `nai-blue-workbench-state` |

---

### 13. 단축키 오버라이드 저장 자리와 1.5.1 백업 호환 (결정 26)

**현재 상황과 이유**
결정 26에 따라 2단계에서 `actionId` 기반 단일 키맵과 사용자 오버라이드 저장소(`src/stores/shortcut-store.ts`, `version: 2`)를 구현했다. 이를 기존 백업 등록 키 `nai-blue-shortcuts`에 그대로 둘지, 설정 문서에 합칠지와 1.5.1 레거시 데이터·백업 처리 규칙을 확정해야 한다.

- **가. 기존 백업 등록 키 `nai-blue-shortcuts` (v2)에 독립 유지 + v0/v1 레거시 자동 초기화 (권장)**
  - **저장 모양**: `{ version: 2, state: { enabled: boolean, hintMode: 'always' | 'alt' | 'keyboard', overrides: Record<ActionId, KeyChord | null> } }`.
  - **이미 구축된 호환성**: `nai-blue-shortcuts`는 `BACKUP_STORE_KEYS`(`src/lib/indexed-db.ts:50`)와 `SUPPORTED_BACKUP_STORE_VERSIONS`(`src/lib/auto-backup.ts:115`, `{ version: 2, schemaVersion: 2 }`)에 등록되어 있으며, 2단계 `migrateShortcutState`·`sanitizeShortcutOverrides`로 검증을 마쳤다.
  - **1.5.1(v0/v1) 데이터·백업 처리 규칙**: `version < 2`이거나 v0/v1 레거시 형식(`shortcuts` 19개 전역 키 목록)을 만나면 `enabled` 불리언만 승계하고 레거시 키 바인딩은 자동 이식하지 않는다(`overrides: {}`, `hintMode: 'always'`, 새 `DEFAULT_KEYMAP`으로 초기화). 백업 복원 시에도 `sanitizeShortcutOverrides`가 유효한 v2 `ActionId`·비충돌 키만 수용하고 레거시/알 수 없는 키는 안전하게 버린다.
  - **모바일 보존**: 모바일(13단계)에서는 단축키 편집 UI만 숨기고 백업 속 `nai-blue-shortcuts` v2 오버라이드는 손실 없이 유지한다.
  - **장점**: 2단계에서 이미 검증된 저장·마이그레이션·백업 경로를 재작업 없이 그대로 쓰고, 설정 변경과 단축키 변경의 쓰기·스냅샷 경계가 깔끔하다.
- **나. `nai-blue-settings` 또는 `nai-blue-workbench-state` 안에 통합**
  - **단점**: 이미 완료된 2단계 `shortcut-store.ts`와 백업 등록을 다시 이관해야 하고, 1.5.1 백업 복원 시 별도 키 매핑 분기가 늘어난다.

---

## 마이그레이션이 디스크에 새로 만드는 폴더 요약 (사용자 확인 대상)

위 권장안대로 진행할 때 3단계 마이그레이션이 디스크에 **새로 생성할 수 있는 폴더**는 아래 세 곳뿐이며, 기존 이미지 파일은 한 장도 이동하거나 삭제하지 않는다. (QA 검증은 설치본 데이터를 읽기 전용 복사해 QA 전용 `AppData` 안에서만 실행한다.)

1. **가상 씬 폴더 대응 폴더**: 저장 폴더가 지정되지 않았거나 기본 출력 폴더를 쓰던(보관되지 않은) 사용자 가상 씬 폴더(`ScenePreset`)에 한해 `<기본 출력 루트>/<정규화된 가상폴더 계층>` 생성 (이미 명시적 저장 폴더가 있던 씬은 그 폴더를 그대로 사용; 이름 충돌·기존 폴더 충돌 시 `-2`, `-3`).
2. **`옛 프리셋` 폴더**: 1.5.1 생성 프리셋(`nai-blue-presets`)에 사용자 저장/수정 항목이 1개 이상 있을 때만 `<기본 출력 루트>/옛 프리셋` 생성 (0개면 만들지 않음; 동일 이름의 무관한 폴더가 있으면 `옛 프리셋 (마이그레이션)`).
3. **프리셋·캐릭터 폴더**: `<기준 루트>/NAI_Blue_Library/Presets/<폴더명>`, `<기준 루트>/NAI_Blue_Library/Characters/<폴더명>` 생성 (데스크톱 설치본 기준 루트는 `Pictures`, QA 빌드·Android는 `AppData`).

실제 마이그레이션 실행 전에는 합류되는 가상 폴더 목록, 정규화로 이름이 바뀌는 폴더 목록, 새로 생성될 경로 목록을 요약해 확인할 수 있게 한다.

---

## 검토 비서(`Claude Fable 5.2 high`) 설계 검토 반영 기록

코드 대조로 사실 확인을 거친 두 갈래 검토(갈래 A: 폴더·마이그레이션·백업·이식성, 갈래 B: MCP 계약·프롬프트 흐름 동등성)의 지적을 모두 검토해 아래처럼 반영했다.

- **반영한 핵심 지적**:
  - `SceneDocument.presetId` 불변 유지 및 가상 폴더 합류/분산 시 문서를 합치거나 쪼개지 않고 씬 단위 `generationFolderId`로 표현(갈래 A #1~3, 갈래 B #2).
  - `SceneAuthoringRecord` strict `hasOnlyKeys` 및 `semanticSceneSource` 해시(`PRODUCTION_SOURCE_CHANGED`) 보호를 위해 작업대 확장을 별도 키 `nai-blue-workbench-scenes`(단일 IndexedDB 트랜잭션 원자 커밋)로 분리하고 MCP `scene.patch_many` 역동기화 규칙(`syncedDocumentRevision`)을 정의(갈래 A #4, 갈래 B #1·#6·#7).
  - 영속 스냅샷 선행(실패 시 중단), `mkdir` 전 write-ahead 저널(`existedBefore` + 빈 폴더만 롤백), 단일 IndexedDB `readwrite` 트랜잭션, 대응표의 `folderId` 저장, 1.5.1 백업 복원 후 재마이그레이션, `RETIRED_IGNORED_BACKUP_KEYS`(`declared-ignored`) 명시(갈래 A #5·#8·#9·#10).
  - `nai-blue-prompt-library` 이관, `옛 프리셋` 내장 기본값·빈 프롬프트·중복명·기존 폴더 충돌 규칙, `CharacterGroup` 이관, `NAI_Blue_Library` 고정 루트, Windows 대소문자/경로 길이/순환 방어, QA 데스크톱 vs Android 구분(갈래 A #6·#7·#11·#12·#14·#16·#17).
  - 1.5.1 마이그레이션 씬에 글로벌 베이스·글로벌 UC 미주입(`baseUnpacked: true`, `globalUcUnpacked: true`), 원문 덩어리 보존(왕복 변형 방지), `GenerationFolder.commonPrompt`·`prompts.character`/`characterNegative`·`characterCaptions` 연속 좌표·`compositionRef`·`excludePinned`·`verbatim` 보존, `qualityToggle`/`ucPreset` 변환 표, 골든 테스트 4종 선행 고정(갈래 B #3·#4·#5·#8·#9·#10·#15).
  - Prompt Randomizer 3패스 결정적 평가(`createDeterministicRandom` + `randomTrace`, 바깥 `||...||` → 조각 → 확장된 `||...||`)로 `<*이름>` 비선택 갈래 소비 및 `||a/b|c||` 조기 절단 방지, `verbatim` 건너뜀 및 가중치 경계 테스트 명시(갈래 B #11~14).
- **참고 유지**: `listPresets`의 `presetId` 사전순 정렬(갈래 B #16)은 기존 `indexeddb-scene-repository.ts` 동작 그대로 유지한다.
