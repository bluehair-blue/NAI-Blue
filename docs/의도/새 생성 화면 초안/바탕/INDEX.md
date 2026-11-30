# 바탕

모든 블록이 공유하는 공용 모듈이다. 블록들은 서로를 직접 호출하지 않고 여기의 상태 저장소와 입력 시스템만 통해 통신한다. 표의 오른쪽 열은 실제 앱(`src/`)에 이식할 때 대체할 대상이다.

| 파일 | 역할 | 실제 앱 이식 대상 | 상태 |
|---|---|---|---|
| [토큰.css](토큰.css) | 색상·글꼴·모서리 토큰(앱과 이름·값 동일), 면의 범주(`--surface-view` 보는 자리, `--surface-edit` 고치는 자리), 제목 줄 높이·흐린 키·스크롤 표시의 수치, 6단계 글자 크기(`--text-meta`~`--text-head`, 앱 기준보다 +2px), 4단계 간격(`--gap-pair`·`--gap-inline`·`--gap-field`·`--gap-group`), 기본 스타일, 스크롤바 | `src/styles/globals.css` (글자 크기는 DESIGN.md에 먼저 반영) | 검증중 |
| [부품.css](부품.css) | 키 배지, 아이콘, 칩, 버튼(액션·스위치), 입력 필드, 토스트 알림, 모달 오버레이 스타일, 블록 제목 줄 높이, 아래로 더 있다는 스크롤 표시, 메뉴(`.pop`), 떠 있는 카드(`.float-card`), 페이지 넘김(`.pager`) | `src/components/ui` | 검증중 |
| [배치.css](배치.css) | 블록 배치 레이아웃(이미지 화면, 생산 팝업, 편집 시트의 씬·캐릭터 전환, 그 밖의 화면 묶음 `.pg`), 전 화면 하단 대기열 바(`--bar`), 반응형 전환 규칙, 하단 단축키 안내 줄 | 새 생성 화면 페이지 컴포넌트 | 검증중 |
| [부품.js](부품.js) | DOM 유틸리티, 텍스트 포맷, SVG 아이콘, 토스트 알림(되돌리기 지원), 모달 오버레이, 멀티라인 텍스트 자동 높이 조절(`fitText`: 기본 4줄, 편집 시 전체 펼침), 메뉴(`NB.menu`), 떠 있는 카드(`NB.floatCard`), 페이지 넘김(`NB.pager`·`NB.paginate`) | `src/components/ui`, lucide 아이콘, toast | 검증중 |
| [상태.js](상태.js) | 영속 데이터(`db`)와 세션 상태(`session`), 모델 기능 표(`NB.models`), 조회 셀렉터, 액션, 조립 순서, 폴더 트리 계산, 폴더의 이미지 목록, 변경 토픽 배치 렌더링, 지갑과 비용, 대기열 전체 로직(작업 CRUD, 실행, 이미지 간 대기, 받고 멈추는 일시정지, 오류·재시도, 실행 규칙, 생산 팝업의 묶음 조작), 자료 액션(프리셋·캐릭터의 추가·복제·수정·폴더·삭제)과 휴지통(되살리기·영구 삭제) | `src/stores`의 scene·preset·character·queue 스토어와 셀렉터, 휴지통 스토어 | 검증중 |
| [흉내 어댑터.js](흉내%20어댑터.js) | 외부 연동 더미 구현: `load`·`save`(localStorage), `results`(초기 더미 결과), `generate`(`typicalMs` 후 더미 SVG 반환 및 `failRate` 확률 오류 시뮬레이션), `pickFolder`(경로 입력 모달), `picture`(씬이 아닌 것의 대신 그림), `pickImage`·`readImage`·`thumb`(그림 파일 고르기·읽기·줄이기), `pickText`·`saveText`(글 파일 읽기·내려받기), `tool`(스마트 툴 흉내: 캔버스로 색·흐림·모자이크만 입힘), `files`(폴더의 씬 밖 그림 파일 흉내), `suggest`(태그 자동완성 흉내), `NB.tokenize`(토큰 수 흉내). `typicalMs`·`failRate`는 콘솔에서 조정 가능 | 영속 저장소, 생성 서비스, 스마트 툴 서비스, 시스템 폴더·파일 대화상자, 토크나이저, 태그 사전·Danbooru 조회. 이식 시 교체 지점이며 `load`·`results`·`pickFolder`·`pickImage`·`pickText`는 `Promise`, `generate`·`tool`은 `{ done: Promise, cancel() }`을 반환한다. `files`는 초안에서만 바로 돌려준다(앱은 디스크를 비동기로 읽는다) | 검증중 |
| [예시 데이터.js](예시%20데이터.js) | 초기 실행용 프리셋·캐릭터(폴더 셋, 20명, 대표 이미지와 프리셋 연결 일부)·씬·폴더 더미 데이터, 그림 파일 장수를 정해 둔 폴더(`NB.seedFiles`) | 영속 스토어 초기 로드 데이터 | 검증중 |
| [입력.js](입력.js) | 블록 포커스 영역 등록, 단일 키맵(`NB.keymap`으로 설정 화면의 단축키 목록도 여기서 뽑는다), 단축키 표기 방식 3종(`늘 보임`·`Alt 누르는 동안`·`키보드 쓸 때`, `Ctrl+/`), 클릭(`data-do`)·더블클릭(`data-dbl`) 디스패치, 포인터 포커스 유지, 활성 블록 추적과 표시(`body[data-zone]`, 블록의 `data-here`), 블록별 키 배지(`data-zone-only`)를 흐리게 하는 규칙 생성, 하단 단축키 안내 줄 렌더링(보이는 블록 가운데 가장 긴 안내에 높이를 맞춘다) | shortcut 스토어와 `useShortcuts` (클릭은 React `onClick`으로 대체하며, 아래 커스텀 클릭 판정 우회는 React DOM diff에서 불필요해짐) | 검증중 |
| [경계선.js](경계선.js) | 경계선(`data-split`) 드래그 리사이즈(폴더 트리 폭, 시트 폭). 더블클릭 시 기본값 복원 | 레이아웃 스토어(저장 값은 `db.layout`) | 검증중 |
| [고치기 창.js](고치기%20창.js) | 이름·프롬프트·UC·폴더 경로 입력용 공용 편집 모달 | `src/components/ui/dialog` | 검증중 |
| [최종 프롬프트.js](최종%20프롬프트.js) · [최종 프롬프트.css](최종%20프롬프트.css) | 씬·캐릭터 편집(1 프롬프트 · 2 UC)이 함께 쓰는 통합 프롬프트·UC 편집기(`NB.promptFlow`): 한 상자에서 `글쓰기`(베이스/글로벌 UC·프리셋 칩·슬롯별 자유 텍스트, 방향키 경계 이동)와 `순서`(베이스/글로벌 UC·프리셋·콤마 태그·줄바꿈 `↵` 드래그/키보드 재배치)를 `Alt+O`로 전환. 칩 클릭/`Enter`/`F2` 시 제자리 편집 카드(`새 프리셋 저장`·`원본 덮어쓰기`·`풀기`, `UC 프리셋` 풀기)와 카드 내 방향키 연속 통과 지원 | 통합 프롬프트·UC 편집기 공용 컴포넌트(5·7단계) | 검증중 |
| [이미지 메뉴.js](이미지%20메뉴.js) | 갤러리(이미지 보기)와 기록 블록이 함께 쓰는 이미지 우클릭 메뉴(`NB.imageMenu`): 11개 항목 정의와 키보드·포인터 실행 | 이미지 우클릭 메뉴 공용 컴포넌트(6단계) | 검증중 |
| [화면 틀.js](화면%20틀.js) · [화면 틀.css](화면%20틀.css) | 이미지 외 화면들이 함께 쓰는 틀: 왼쪽 목록 블록(`NB.menuBlock`), 값 입력 칸 묶음(`NB.fields`·`NB.form`·`NB.formKeys`, `data-tabstop`과 함수형 `back` 지원), 커서와 여러 개 고르기(`NB.picker`), 진행 순서 안내(`NB.guide`·`NB.helpButton`), 좁은 창에서 겹쳐 뜨는 블록의 여닫기(`NB.openers`·`NB.floatClose`·`NB.floating`), 확인 창(`NB.confirm`). 스타일은 왼쪽 목록·가운데 본문·오른쪽 칸·아래 띠·목록 줄·카드·양식의 공통 모양 | 공용 React 컴포넌트(목록, 폼 필드, 다이얼로그)와 폼 훅 | 검증중 |
| [시작.js](시작.js) | 데이터 로드, HTML에 마운트 지점이 있는 블록 초기화, 입력·리사이즈 리스너 시작 | 페이지 컴포넌트 마운트 훅 | 검증중 |

## 내부 규약

- 상태 변경은 `상태.js`의 액션을 통해서만 수행하며, 블록은 조회 함수가 반환한 객체를 직접 수정하지 않는다. 액션은 변경된 토픽을 발행하고, 각 블록은 구독 중인 토픽이 바뀔 때만 재렌더링된다. 같은 틱의 변경은 마이크로태스크에서 한 번에 합쳐 렌더링한다
- 토픽 목록: `data`(영속 데이터), `typing`(텍스트 입력 중), `folders`(폴더 구조), `select`(현재 씬·폴더), `view`(보기 설정), `queue`(대기열 작업과 실행 규칙), `results`(생성 결과 목록), `shot`(현재 선택 결과), `sheet`, `history`(기록 블록), `layout`(리사이즈 크기), `step`, `page`, `zone`, `trash`(휴지통), `wallet`(Anlas·Opus), `production`(생산 팝업), `fresh`(씬별 새 결과 수), `legend`(안내 줄 조건 변경). 블록 내부 커서 상태는 각자의 토픽(`tree`, `board`, `tray`)으로 알리고, 그 밖의 화면은 화면마다 토픽 하나(`lib`, `tools`, `lab`, `datahub`, `settings`)와 왼쪽 목록 블록의 이름을 쓴다
- 대기열 변경은 `data` 토픽을 발행하지 않고 `saved` 경로를 탄다. 저장은 수행하되 갤러리 같은 무거운 블록이 이미지 생성마다 재렌더링되는 것을 막기 위해서다
- 블록은 특정 페이지에 소속된다. 등록 시 `page`를 지정하며(기본값 `images`, `'*'`는 편집 시트가 뜨는 페이지인 이미지, `'any'`는 화면과 상관없이 떠 있는 밝은 테마 조절 패널), 같은 `Alt+문자` 단축키를 페이지마다 다른 블록에 배정한다. 페이지마다 기본 포커스 블록(`home`)을 하나 두고 `NB.goHome()`으로 복귀한다
- 텍스트 입력 중에는 `typing`만 즉시 발행해 편집 블록의 요약과 최종 프롬프트만 갱신하고, 갤러리·조합 같은 무거운 블록과 영속 저장은 입력 멈춤 0.25초 뒤 `data` 토픽에서 반영한다. 씬 선택만 바뀔 때 갤러리는 카드를 재생성하지 않고 활성 표시 속성만 옮긴다
- 상태 저장소는 UI 컴포넌트를 직접 참조하지 않는다. 사용자 알림 메시지는 `onNotice` 콜백으로 내보내고, 실제 토스트 표시는 `시작.js`가 연결한다
- 단축키는 각 블록이 `NB.bind(블록, [{ on, run, label }])`으로 키맵에 등록한다. `label`이 있는 항목만 하단 안내 줄에 표시되며, `run`이 `false`를 반환하면 다음 바인딩이나 브라우저 기본 동작으로 이벤트를 넘긴다
- 클릭 액션은 마크업의 `data-do="이름"`과 `NB.on('이름', 함수)`로 연결한다. 더블클릭은 `data-dbl="이름"`을 사용하며(두 번째 클릭 시 커서 아래 요소가 바뀌었더라도 처음 클릭한 대상에 실행), 재렌더링 후에도 동일 대상을 가리키도록 `data-arg`에는 배열 인덱스가 아니라 고유 ID를 넣는다. 클릭해도 입력 포커스를 빼앗지 않아야 하는 버튼에는 `data-keep-focus`를 붙인다
- 클릭 판정은 브라우저 네이티브 `click` 대신 `mousedown`과 `mouseup`이 같은 액션·인자를 가리키는지 비교한다. 다른 블록에서 클릭할 때 `mousedown` 시점에 블록 전환과 재렌더링이 일어나 원본 DOM 요소가 교체되면 `click` 이벤트가 발생하지 않기 때문이다
- 토글 닫기 구현: 오버레이로 열리는 블록은 등록 시 `leave()`를 제공한다. 사용자가 이미 해당 블록에 포커스를 둔 상태에서 트리거(`NB.go(이름, true)`: 블록 단축키 또는 `data-do="go"`)를 다시 누를 때만 `leave()`로 닫는다. 다른 동작에 의해 프로그래밍적으로 포커스를 이동하는 `NB.go(이름)` 호출은 닫지 않는다. 단축키로 연 모달도 같은 키를 다시 누르면 닫히되, 모달의 `onKey`가 `true`를 반환해 키를 직접 소비한 경우에는 닫지 않는다
- 포인터 포커스 규칙: 클릭한 블록이 활성 블록이 된다. 블록 바깥(내비게이션, 안내 줄, 경계선)이나 현재 활성 블록의 빈 영역을 클릭해도 입력 중인 필드의 포커스는 유지된다. 다른 블록의 빈 영역을 클릭하면 해당 블록의 `rest()`가 포커스를 받는다
- 포인터 전용 편의 기능: 클릭 가능 요소(`data-do`)는 호버 시 하이라이트된다. 일반 UI 텍스트는 선택을 막고 입력 필드와 `data-select` 영역만 텍스트 선택·복사를 허용한다. 가로 스크롤 영역(`data-wheel-x`)은 세로 마우스 휠로 스크롤할 수 있다. 하단 안내 줄의 단일 키 항목은 클릭 시 해당 단축키와 동일하게 실행된다
- 그 밖의 화면의 값 칸은 `data-f="키"`로 값과 이어지고, 블록이 `NB.form(루트, { read, write })`로 읽기·쓰기만 정한다. 블록은 대상이 바뀔 때만 칸을 새로 만들고 평소에는 값만 다시 적는다(`form.paint()`). 포커스가 있는 칸은 다시 적지 않으므로, 칸을 새로 만든 직후에는 값을 적은 뒤 포커스를 돌려놓는다
- 화면별 저장 데이터는 그 화면의 블록 파일이 기본값을 채운다(`db.tools`, `db.lab`, `db.data`, `db.settings`). 자료 폴더와 휴지통(`db.libFolders`, `db.trash`)은 `상태.js`가 채운다
- 스크립트 로드 순서는 `옆 시트 초안.html`의 선언 순서를 따른다(부품 → 상태 → 어댑터 → 예시 → 입력 → 경계선 → 고치기 창 → 최종 프롬프트 → 이미지 메뉴 → 화면 틀 → 블록들 → 시작). 로컬 `file://` 프로토콜에서 바로 열 수 있도록 ES 모듈 대신 전역 네임스페이스 `NB`를 사용한다

## 보완에서 더한 저장소 API

[초안 보완](../../새%20생성%20화면%20초안%20보완.md)의 완료 기준을 블록이 그리도록 `바탕`에 더한 것이다. 아래에서 `store`는 `NB.store`, `kind`는 `'scene' | 'character'`, 씬 id·캐릭터 id·프리셋 id는 문자열, `characterId`의 `null`은 `씬 그대로`(캐릭터를 바꾸지 않음)다. 바뀌는 액션은 모두 저장되고 적힌 토픽을 알린다.

### 데이터 모양

- `scene.order`·`character.order`: 조립 순서. 프리셋 id들과 자기 프롬프트 표지 `store.SELF`(`'self'`) 한 칸으로 된 배열이다. 자기 칸은 늘 하나 있고 옮길 수 있으며 지울 수 없다. 글로벌 베이스는 씬에서만 맨 앞에 고정이라 순서에 없다
  - 옛 저장본(`scene.presetIds`만 있음)은 불러올 때 `[...presetIds, 'self']`, 캐릭터는 `['self']`가 된다. `presetIds`는 이제 `order`에서 프리셋만 뽑은 읽기 전용 값이다(지금 블록들이 읽으므로 남겨 둔 것이며 쓰지 않는다)
- `scene.positions`: `{ 캐릭터 id: 'A1'…'E5' }`. 없으면 `'auto'`(자동). 표기는 열 A~E, 행 1~5
- 씬 설정(`own`·`shared`, `공통 · 이 씬만` 규칙 그대로)에 더한 칸
  - 세팅 파트(`settings`): `model`(모델 id, 기본 `'v4.5-full'`), `mode`(`store.MODES`), `quality`(품질 태그 프리셋 id, 기본 `'none'`), `transparent`(불), `ucPreset`(UC 프리셋 id, 기본 `'none'`), `noise`(`store.NOISES`), `variety`(불). 기존 `steps`·`guidance`·`sampler`·`rescale`도 이 파트다
  - 레퍼런스 파트(`refs`): `preciseImages`·`vibeImages`·`i2iImages` — `[{ id, name, src(썸네일 data URL) }]`. 기존 켜기·끄기(`precise`·`vibe`·`i2i`)와 강도(`…Strength`)는 그대로다
  - 해상도 파트(`size`): `size`는 공식 프리셋 글(`'832×1216 세로'`)이거나 직접 입력한 `'1280×1280'`이다
- `db.wallet = { anlas: 10000, opus: 100 }`
- 캐릭터: `folder`(자료 폴더, 예시는 `주인공`·`조연`·`배경 인물`), `cover`(대표 이미지 data URL, 없으면 `''`), `order`
- 결과(`session.results`의 한 장): `at`(만든 시각 ms)과, 대기열에서 만든 장이면 `cost`(쓴 Anlas)가 더해졌다. 스냅샷(`result.state`)에는 `order`와, 모델이 지원하는 설정만 들어간다(예: V5면 `variety`·`noise`·`vibe…`가 없다). `state.characters`는 `[{ id, name, prompt, uc, position }]`이며 `prompt`·`uc`는 캐릭터의 순서대로 조립한 최종 글이다
- 세션: `session.sheet = { open, view, kind: 'scene' | 'character', characterId, from: '' | 'production' }`, `session.production = { open, view: 'plan' | 'run' }`, `session.queue.stopping`(불), `session.queue.recent`(이번 실행의 결과, 최신이 앞), `session.fresh`(`Map` 씬 id → 새 결과 수)

### 모델 기능 표

- `NB.models` = `store.MODELS`: `[{ id, name, tokens, steps, guidance, samplers, noises, modes, quality, ucPresets, features }]` 여섯 개(`v5-curated`, `v5-full`, `v4.5-curated`, `v4.5-full`, `v4-curated`, `v4-full`). `features`는 `{ mode, quality, transparent, ucPreset, variety, noise, precise, vibe, i2i, opus }` 불 값이다. `quality`는 `[{ id, name, prompt }]`, `ucPresets`는 `[{ id, name, uc }]`. 값은 `상태.js` 맨 위 한 덩어리에 모여 있고, 공식 웹과 대조해 고칠 자리다
- `store.model(id)` → 표의 한 줄(없으면 `undefined`). `store.modelOf(scene)` → 그 씬이 쓰는 모델의 줄
- `store.supports(기능, 모델 id)` → 불. `store.fieldSupported(설정 칸 이름, 모델 id)` → 그 칸을 그 모델이 쓰는지(기능과 무관한 칸은 늘 참). 화면은 이것으로 칸을 숨긴다
- `store.LISTS`에 `models`(id), `modes`, `noises`, `quality`(id), `ucPresets`(id)를 더했다. `store.NOISES`, `store.MODES`, `store.QUALITY`, `store.UC_PRESETS`, `store.REF_TYPES`(`['precise', 'vibe', 'i2i']`)도 있다
- `store.SIZE_GROUPS`: 공식 웹의 해상도 분류 `[{ id: 'normal' | 'large' | 'wallpaper' | 'small', name, sizes: ['832×1216 세로', …] }]`. `store.SIZES`는 Normal의 세 값이다. 직접 입력은 `store.setSize`
- 품질 태그 프리셋 id는 `standard` · `light`(V5만) · `none`, UC 프리셋 id는 `heavy` · `light` · `furry` · `human` · `none`이다. Transparent BG는 V5에만, Variety+와 Noise Schedule은 V4.5 이하에만 있다

### 조립 순서

- `store.orderRows(kind, id)` → `[{ key, kind: 'preset' | 'self', presetId, name, folder, prompt, uc }]`. 자기 칸의 `name`은 `씬 프롬프트`·`캐릭터 프롬프트`, 씬의 자기 칸 `uc`는 `''`
- `store.isLinked(kind, id, presetId)` → 불
- `store.linkPreset(kind, id, presetId, after?)` → 새 줄의 위치. `after`(줄 번호) 바로 아래에, 없으면 끝에 넣는다. 이미 연결됐거나 없는 프리셋이면 `-1`. 토픽 `data`
- `store.unlinkPreset(kind, id, presetId)` → 불(끊었는지). 자기 칸은 끊을 수 없다. 토픽 `data`
- `store.moveOrder(kind, id, 줄 번호, -1 | 1)` → 옮긴 뒤의 줄 번호, 못 옮기면 `-1`. 토픽 `data`
- `store.presetsOf(씬 또는 캐릭터)` → 연결한 프리셋 객체를 순서대로. `store.characterText(캐릭터)` → `{ prompt, uc }`(캐릭터의 순서로 조립한 글)
- `store.resolve(씬)`: 최종 프롬프트 = 글로벌 베이스 → 씬의 순서 → 품질 태그, 최종 UC = UC 프리셋 → 글로벌 UC → 순서의 프리셋 UC. 캐릭터 프롬프트는 캐릭터의 순서를 따른다. `restoreResult`와 `undoRestore`는 순서와 캐릭터 위치까지 되돌린다
- `store.toggleLink('preset', id)`(조합 보드)는 새 프리셋을 마지막 프리셋 뒤(없으면 자기 칸 앞)에 넣어 예전과 같은 결과를 낸다
- `store.usedBy(kind, id)` → 그것을 쓰는 씬들 다음에 캐릭터들(프리셋일 때). `store.usedIn(kind, id)` → `{ scenes, characters }`. 프리셋을 지우면 씬과 캐릭터의 순서에서 함께 빠지고, 되살리면 같은 자리로 돌아온다(휴지통 항목의 `links: [{ kind, id, at }]`)
- `store.selectScene(id)`는 씬이 아닌 id(예: `usedBy`가 준 캐릭터)를 무시한다

### 씬 설정

- `store.read`·`store.write`는 새 칸을 그대로 읽고 쓴다. `write('model', id)`는 `setModel`을 탄다. `read('char.N.position')`·`write('char.N.position', 'C3')`는 지금 씬의 N번째 캐릭터 위치다
- `store.setModel(id)` → 불. 그 모델의 Steps·Guidance 기본값을 넣고, 그 모델에 없는 Sampler·Noise는 첫 값으로 바꾼다. 토픽 `data`, `queue`
- `store.setSize(가로, 세로)` → 적힌 값(`'1280×1280'`, 64의 배수, 64~2048). 토픽 `data`, `queue`. `store.sizeOf(값)` → `{ width, height }`
- `store.positionOf(sceneId, characterId)` → `'auto'` 또는 `'C3'`. `store.setPosition(sceneId, characterId, 'auto' | 'C3')` → 불. 토픽 `data`
- `store.addRefImage(종류, { name, src })` → 더한 `{ id, name, src }`. 그 종류를 켠다. `store.removeRefImage(종류, imageId)`. 종류는 `'precise' | 'vibe' | 'i2i'`, 지금 씬의 레퍼런스 파트(공통이면 공통 값)에 적는다. 토픽 `data`, `queue`

### 지갑과 비용

- `store.cost(스냅샷)` → 한 장의 예상 Anlas(정수). 넓이 1024×1024 이하이고 Steps 28 이하이면 0, 넘으면 `round(20 × 넓이/1024² × Steps/28)`(최소 1), 여기에 Precise 이미지 한 장당 5, Vibe 이미지가 4장을 넘으면 넘는 장마다 2
- `store.pairCost(sceneId, characterId = null)` → 그 조합 한 장의 예상 Anlas(`이 씬 생성` 버튼, 생산 팝업)
- 대기열에서 한 장이 끝나면 그 비용만큼 `db.wallet.anlas`가 줄고, Opus 한도가 적용되는 모델(V5)이면 `opus`가 0.2 줄어든다. 토픽 `wallet`. 잔액이 모자라면 재시도 없이 그 작업이 `Anlas가 부족해요` 오류가 되고 대기열이 멈춘다
- 비용에 닿는 칸(`steps`, `size`, `precise`, `vibe`, 모델, 레퍼런스 이미지, 파트 전환)을 바꾸면 토픽 `queue`도 알린다
- `store.queueStats()`에 `cost`(남은 장의 예상 합), `scenes`(끝나지 않은 작업이 걸린 씬 수), `characters`(끝나지 않은 작업이 걸린, 바꿔 넣는 캐릭터 수)를 더했다

### 대기열과 생산 팝업

- 일시정지(`store.stopQueue()`): 만들던 1장이 있으면 `session.queue.stopping`이 참이 되고(토픽 `queue`), 그 장을 받아 저장한 뒤 멈춘다. 이미 멈추는 중이거나 돌고 있지 않으면 `false`를 돌려주므로, 시작·일시정지 토글은 두 번째 누름에 이어 간다. 멈추는 중에 `store.startQueue()`나 `store.produceScene()`을 부르면 멈춤이 풀린다. 즉시 취소는 없다
- 만드는 중인 작업을 대기열에서 빼도(`dropJobs`, `unqueue`, `togglePairs` 등) 만들던 1장은 받아서 결과에 남는다
- `store.pairState(sceneIds, characterId)` → `'all'`(고른 씬 전부에 끝나지 않은 작업이 있음) · `'some'` · `''`. 끝난 작업은 없는 것으로 본다(다시 넣으면 기본 장수만큼 더 만든다)
- `store.togglePairs(sceneIds, characterId)` → 바뀐 뒤의 상태. `'all'`이면 모두 빼고(이미 만든 장이 있으면 만든 만큼으로 줄여 끝냄), 아니면 빠진 것을 기본 장수(`db.count`)로 채운다. 토픽 `queue`
- `store.folderPairState(sceneIds, 캐릭터 폴더 이름)`, `store.toggleFolderPairs(sceneIds, 캐릭터 폴더 이름)` → 그 폴더의 캐릭터 전부에 같은 규칙
- `store.setPairs(sceneIds, characterId, { count?, extra?, folder? })` → 고친 작업 수. 이미 있는 작업(끝난 작업 포함, 장수를 늘리면 다시 대기)에만 장수·추가 프롬프트·저장 폴더(`null`은 씬 폴더)를 적는다. 씬과 캐릭터의 원본은 바뀌지 않는다. 토픽 `queue`
- 갤러리에서 씬을 고르는 것은 `store.toggleQueue(sceneId)`이며 `togglePairs([sceneId], null)`과 같은 뜻이다
- `store.openProduction()`, `store.closeProduction()`, `store.setProductionView('plan' | 'run')`. 토픽 `production`. 생산을 시작하면(`startQueue`, `produceScene`으로 새로 돌 때) view가 `run`이 된다
- `store.freshOf(sceneId)` → 아직 보지 않은 새 결과 수. 그 씬의 기록을 열면(`openHistory`, 기록이 열린 채 그 씬을 고를 때도) 0이 된다. 기록이 열린 채 그 씬에서 나온 결과는 세지 않는다. 토픽 `fresh`
- `store.recentShots(n = 8)` → 이번 실행에서 만든 결과 n장(최신이 앞)

### 편집 자리

- `store.editCharacter(id, from = '')` → 불. 편집 자리를 캐릭터로 연다(`kind: 'character'`, `characterId`, `from`). 토픽 `sheet`
- `store.editScene(id, from = '')`: 그 씬을 골라 편집으로 연다. `store.openSheet(view, from?)`는 `kind`를 `'scene'`으로 되돌린다. `from`은 시트가 닫혀 있다가 열릴 때 `''`가 되고, 열린 채 다시 부를 때는 주어질 때만 바뀐다
- `store.closeSheet()` → 연 곳(`''` 또는 `'production'`). 닫혀도 `session.sheet.from`은 남는다. 생산 팝업으로 포커스를 돌리는 것은 블록이 한다

### 입력 보조와 이미지 보기(더미)

- `NB.tokenize(글, 모델 id)` → `{ count, limit, pieces: [{ text, tokens }] }`. 쉼표와 공백으로 나눈 조각마다 네 글자에 1토큰. `limit`은 모델의 토큰 한도
- `NB.backend.suggest(찾는 말)` → `{ local: 후보[], remote: Promise<후보[]> }`. 후보는 `{ tag, count(게시물 수), source: 'local' | 'danbooru' }`. local은 내장 태그 60개에서 바로(최대 8개), remote는 0.4초 뒤에 local에 없던 후보 최대 5개
- `store.imageList(폴더 경로, { sort: 'new' | 'name', page = 1, size = 0 })` → `{ items, page, pages, total }`. `items`는 `[{ id, name, folder, at, sceneId, result, image }]`이며 그 폴더에 저장된 씬 결과와 씬 밖 그림 파일(`NAIS_000123.png`, `result`와 `sceneId`가 `null`)이 섞인다. `size` 0은 한 페이지에 전부. `nais-output` 폴더는 300장을 넘는다(`NB.seedFiles`)

### 공용 부품(`부품.js`)

- `NB.menu(items, at, options)` → `{ el, close(), key(event), update(items) }`. `items`는 `{ label, hint?, keys?, disabled? }` 또는 `'-'`(구분선). `at`은 `{ x, y }`(포인터) 또는 요소(그 아래). options: `onPick(item, index)`, `onClose()`, `search`(위에 찾기 칸, `placeholder`, `empty`), `modal`(기본 참). 모달이면 기존 모달처럼 `NB.overlayOpen()`이 참이 되어 키맵이 잠기고 `↑ ↓ Home End Enter Esc`와 클릭을 메뉴가 받는다(찾기 칸이 있거나 비모달이면 `Home End`는 글 칸에 남긴다. 한글 조합 중인 키는 받지 않는다). 목록이 바뀌면 창 안에 들도록 자리를 다시 잡는다. `modal: false`면 포커스를 가져가지 않으므로 부른 쪽이 keydown을 `handle.key(event)`에 넘긴다(쓴 키면 `true`). 바깥을 누르면 닫힌다
- `NB.floatCard(anchor, html, className?)` → 카드 요소. 요소의 왼쪽(자리가 없으면 오른쪽)에 하나만 뜬다. 안의 `data-do`는 평소처럼 동작한다. `NB.hideCard()`, `NB.cardOpen()`
- `NB.pager({ page, pages, action, prevKey?, nextKey? })` → HTML. 이전·`지금 / 전체`·다음 버튼이며 버튼은 `data-do="action"`, `data-arg`=갈 페이지 번호(1부터). 한 페이지뿐이면 `''`. `NB.paginate(list, page, size)` → `{ items, page, pages, total }`
- `NB.openOverlay(html, onKey, onClose, className = 'overlay')`: 네 번째 인자로 바탕의 클래스를 바꿀 수 있다(메뉴는 `overlay clear`)
