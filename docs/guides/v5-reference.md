# NovelAI Diffusion V5 Precise Reference 가이드 (NAI Blue MCP 정본)

> MCP 리소스 `nai-blue://guides/v5-reference`(영문 압축본)의 원본 문서다. API 스키마(`artifact.import`, `preciseReferences` 필드, 버킷 중앙 크롭, Anlas 과금)는 `nai-blue://guides/image-source`와 함께 본다.

## 개요: 언제, 어떻게 활용하는가

- **언제 활용하는가**
  - V5 Full / V5 Curated에서 `scene.patch_many`의 `preciseReferences`(Style, Character, Character & Style, Outfit)를 붙여 이미지를 생성·디버깅할 때
  - 캐릭터 디자인을 확정하고 캐릭터 시트·부위별 크롭 레퍼런스 에셋을 제작할 때
  - *(레퍼런스 없이 순수 텍스트로 생성할 때는 [v5-prompting.md](./v5-prompting.md)만 따른다. V5 Full Medium과 V5 인페인트는 Precise Reference를 지원하지 않는다.)*
- **어떻게 활용하는가**
  1. **에셋 준비(신규 캐릭터)**: 4절의 6단계 파이프라인으로 고해상도 캐릭터 시트를 만든 뒤, 컷에 필요한 부위만 잘라 `Pictures/NAI_Blue_Import` → `artifact.import`로 등록한다.
  2. **프롬프트 감산 전환**: 1~2절에 따라 순수 텍스트용 세밀 묘사를 덜어내고, 프롬프트를 **레퍼런스와 결과물을 잇는 창구(브리지)**로 재구성한다.
  3. **강도·구도 튜닝**: 3절의 `strength` 출발값(`1`, `0.5` 단위 증감)과 가시 부위·각도 일치 규칙을 적용하고, `artifact.get_images`로 확인하며 조정한다.

---

## 1. 핵심 전환 원칙: V5 과적합 방지와 프롬프트 감산 모드

V5에서는 Precise Reference의 성능과 개별 레퍼런스 영향력이 크게 높아졌다. 순수 텍스트 생성([v5-prompting.md](./v5-prompting.md))처럼 프롬프트에 화풍·외형 디테일을 빽빽하게 넣은 채 레퍼런스를 함께 붙이면 **이중 신호로 과적합(소품 비대화, 질감 경직, 화풍 충돌)**이 일어나고, 반대로 의상·소품 언급을 전부 빼 버리면 **액세서리가 다른 품목으로 변질되거나 Style 레퍼런스 인물의 특징이 침투**한다.

- **우선순위 (`v5-prompting`과의 관계)**: `preciseReferences`를 붙일 때는 레퍼런스가 담당하는 영역에 한해 **이 문서의 감산 규칙이 [v5-prompting.md](./v5-prompting.md)의 세밀 묘사 규칙(피부색 HEX 필수, 의상·장식 세부 부품 묘사, Base 화풍·작가 블록 등)보다 우선**한다.
- **프롬프트 = 레퍼런스와 결과물을 잇는 창구(브리지)**:
  - 캐릭터 프롬프트(`prompts.character`)에는 **보이는 모든 주요 의상·소품의 범주와 착용 위치**(등장 여부, 포즈·동작·표정·시선, 예: `unbuttoned white collared shirt, black pants, white wired earphone in ear, single wristwatch on one wrist`)를 간결하게 반드시 적는다. 이를 아예 생략하면 이어폰이 목걸이로, 시계가 팔찌로 변질될 수 있다.
  - 반면 세부 형태, 장식 형용사(`large ornate antique...`), 색조·HEX, 재질·광택은 프롬프트에 중복 기술하지 않고 **레퍼런스에 맡긴다.** 중복 기술 시 해당 소품이 비정상적으로 커지거나 경직된다.

---

## 2. 레퍼런스 유형별 프롬프트 규칙

### A. Style 레퍼런스 (`style` / `character&style`)
- **Base 화풍 충돌 금지**: 글로벌 `prompts.base`에서 도출되는 화풍과 Style 레퍼런스의 화풍이 같거나 비슷하면 과적합으로 그림체가 의도와 달리 뭉개지거나 경직된다.
- **`qualityToggle: false` 필수**: `scene.patch_many`의 Scene 기본값이 `qualityToggle: true`이므로, Style 레퍼런스를 쓸 때는 반드시 **`generation.qualityToggle: false`**로 끈다(특히 `style >= 2.0`에서 `true`로 두면 선 꼬임·불필요 소품·과샤픈 노이즈가 생긴다).
- **화풍 관련 프롬프트 최대한 제거**:
  - **사용 불가**: 작가 태그(`artist:`), 퀄리티 태그(`best quality`, `masterpiece` 등 및 `qualityToggle: true`), 선화·채색·매체 화풍 태그, **기존 화풍을 보정하기 위해 넣던 조명·상태 태그**.
  - **사용 가능**: 화풍이 아니라 **장면 자체를 결정하는 요소** — 배경, 공간·구도, 위치, 포즈, 장면 고유의 조명·시간·날씨·상태. *(밝은 낮 원화를 Style 앵커로 써도 야간 네온·역광 등 장면 조명은 프롬프트대로 자연스럽게 적응한다.)*
- **빈 슬롯(Unoccupied Slot) 특징·배경 누수 교정**: Character 레퍼런스에 없는 상태(예: 입을 다문 얼굴 크롭으로 `open mouth smile` 생성 시)를 열면, Style 레퍼런스 인물의 고유 특징(송곳니, 아호게 등)이 빈 슬롯을 채우며 누수될 수 있고, 단색 스튜디오 배경에 `style=2.5`를 쓰면 Style 원화의 배경 실루엣(예: 흰 커튼 세로줄)이 희미하게 비칠 수 있다. 평소 `prompts.characterNegative`는 빈 칸(`""`)으로 출발하되, 관측된 누수 특징만 **무가중치 1~3태그**(예: `fang, fangs, skin fang`)로 추가하거나 단색 배경에서는 `style`을 `2.0`으로 낮추면 화풍 손실 없이 차단된다.

### B. Character / Outfit 레퍼런스 (`character` / `character&style` / `outfit`)
- **동일 화풍 유지 vs 타 화풍 이식 — 구조 선택이 먼저다**:
  - **동일 원화 화풍 유지(Same-Source, 예: 캐릭터 원화의 V4.5 화풍 그대로 V5 확장)**: 해당 원화 **1장을 `character&style` (`strength: 1.0`, 의상 유지 시 `preferSameOutfit: true`, 의상 교체 시 `preferSameOutfit: false`)**로 쓰는 것이 가장 선명하고 포즈 자유도도 높으며 비용도 최저(장당 5 Anlas)다. 같은 원화에서 `style` + `face` + `outfit` + `watch` 크롭을 중복 적층하거나 `1.5~2.5`로 올리면 신호가 가산 과적합되어 소품 복제(쌍시계)·가장자리 톱니 노이즈·과광택이 생긴다. *(원화에 없는 뒷모습/옆모습이나 아주 작은 장식만 별도 크롭으로 보강한다.)*
  - **타 화풍 이식(Cross-Style, Style 앵커 ≠ 캐릭터 원화)**: 캐릭터 원화의 선화·광택·채색이 타깃 Style과 경쟁하므로, 전신 1장 대신 **얼굴 크롭(`character`, `preferSameOutfit: false`, `1.0`) + 의상 크롭(`outfit`, `0.5`)**으로 분리하고 `style`을 `2.0~2.5`로 높여 캐릭터 원본의 화풍 편향을 차단한다.
  - **비가시 부위 레퍼런스 제외 (물리적 상충 제거 원칙 적용)**: 부위별 크롭을 쓸 때는 현재 컷의 구도에 보이지 않는 부위는 제외하고 필요한 부위만 등록한다.
    - **의상 교체(Outfit Swap)**: 동일 화풍이면 `character&style` 1장에 `preferSameOutfit: false` (`strength: 1.0`), 타 화풍이면 `style` + 얼굴 크롭(`character`, `preferSameOutfit: false`, `1.0`)만 쓰고 의상 크롭을 뺀다.
  - **섬세한 소형 디테일 크롭과 복제 주의**: 타 화풍 이식이나 전신 시트에서 작은 디테일(시계·문양 등)이 뭉개질 때만 별도 `outfit` 크롭을 추가한다. 양손목 등 동일 슬롯이 두 개 노출되는 구도에서는 높은 강도(`0.75~1.0`)가 **양쪽 복제(쌍시계 등)**를 유발하므로 강도를 **`0.5`**로 낮추고 프롬프트에 `single ... on one wrist`처럼 단수·위치를 명시한다.
- **배경색 vs 피사체 색조**: 레퍼런스의 단색 검은 배경 자체는 밝은 야외·단색 스튜디오 장면으로 번지지 않는다. 그러나 피사체 픽셀 자체에 밴 미세 색조(예: 머리카락 끝 녹색 기, 소품의 민트 반사)는 그대로 이식되며, 원본 크롭의 약한 픽셀 보정보다 **`prompts.characterNegative`에 관측된 색조 태그(예: `green hair, green tint, green cord`)를 무가중치로 추가하는 편이 훨씬 확실하게 색조를 정돈**한다.
- **각도와 비대칭 일관성**: V5 Full은 정면 얼굴 크롭만으로도 옆모습·뒤돌아보기·전신·눈 감은 표정까지 상당히 유연하게 일반화하지만, 정면 기준만으로는 비대칭 요소(이어폰 쪽, 앞머리 방향, 시계 손목)가 시드마다 좌우 반전될 수 있다. 엄격한 옆모습·뒷모습·좌우 고정이 필요한 멀티컷은 해당 각도가 담긴 캐릭터 시트/크롭을 넣는다.
- **프롬프트 역할**: `prompts.character`는 어떤 요소가 들어가는지(포즈·표정·보이는 의상/소품 범주)만 연결하고, 나머지 디테일은 부위별 크롭 레퍼런스에 맡긴다.

---

## 3. 강도(`strength`), 생성 파라미터, 크롭 비율 및 비용 제약

- **`strength` 튜닝 기준 (V5 범위 `0~5`, `fidelity` 없음)**:
  - 단독 레퍼런스나 첫 탐색은 **`1`에서 시작**해 **`0.5` 단위로 늘이거나 줄인다** (예: `0.5`, `1`, `1.5`, `2`...).
  - **경우 ① 동일 화풍 유지 (`character&style` 단독 1장, V5 Full 실측)**:
    - **`1.0` 최적** (`preferSameOutfit: true` 기본 / 의상 교체 시 `false`, 장당 5 Anlas). `1.25` 이상부터 원화 포즈 경직·가장자리 노이즈가 시작되고 `2.0+`는 소품 복제·과적합이 심해진다. 동일 원화의 크롭을 `style`과 중복 적층하지 않는다.
  - **경우 ② 타 화풍 이식 (`style` ≠ 캐릭터 원화, V5 Full 실측 비대칭 강도)**:
    - `style` (다른 원화의 V4.5 화풍 이식 등): **`2.0 ~ 2.5`** (`1.0`은 캐릭터 원본 화풍에 밀려 이식이 약하고, `3.0+`는 보라 음영·색 번짐 등 과적합 발생. 단색 배경에서는 커튼 등 배경 잔상 방지를 위해 `2.0` 권장).
    - `character` (얼굴 크롭, `preferSameOutfit: false`): **`1.0` 유지** (`0.5`로 낮춰 `style:character >= 3:1`이 되면 Style 이미지의 얼굴·눈색·앞머리가 캐릭터 정체성을 탈취함. `1.5+`는 소품 중복·과적합 유발).
    - `outfit` (의상 크롭): **`0.5`** (`1.0`은 캐릭터 원본의 선화 두께·광택 질감까지 끌고 와 타깃 화풍을 해침).
    - 소형 디테일 `outfit` 크롭(시계·장식 등): **`0.5`** (단일 슬롯이 강조되는 컷에서만 최대 `0.75`).
  - `preferSameOutfit`: `character` 기본 `false`, `character&style` 기본 `true`. 의상을 유지/변경할 의도에 맞춰 명시한다.
- **권장 생성 파라미터 (V5 Full + Precise Reference 실측)**:
  - `sampler: "k_euler"`, `scheduler: "karras"`, `steps: 28`, **`cfgScale: 6.5 ~ 7.0`**, `cfgRescale: 0`, `qualityToggle: false`, **`ucPreset: 4`(None)**.
  - `cfgScale: 5.0~6.0`보다 `6.5~7.0`에서 소형 크롭 디테일 선명도와 선화 정밀도가 높고 아호게 등 경계 누수가 줄어든다. `ucPreset: 0`(Heavy)은 미세 소품 디테일을 무디게 할 수 있으므로 `4`(None)로 두고, 관측된 누수만 `prompts.characterNegative`에 최소 추가한다.
- **V5 버킷 중앙 크롭 대비**: NAI Blue V5는 레퍼런스 이미지를 97개 버킷(한 변 64배수, **1MP 이하**) 중 가장 가까운 비율로 덮어 키운 뒤 **가운데를 자르고 여백을 넣지 않는다**(ADR-020). 부위별 크롭 시 핵심 부위가 **정중앙**에 오도록 여유를 두고 표준 비율(1:1, 4:5 등)에 가깝게 자른다.
- **개수·비용 경계**:
  - `preciseReferences`는 Scene당 **최대 10개**(`artifactId` 중복 불가).
  - NovelAI는 **레퍼런스 1장당 이미지 1장마다 5 Anlas**를 추가 과금하며, NAI Blue(1.6.1 기준)는 이 금액을 `generation.plan`의 `estimatedAnlas`와 `budget.maxAnlas` 검사에 포함한다. 구도에 꼭 필요한 부위만 선별해 과적합과 비용(`5 × 레퍼런스 수 × 장수`)을 함께 관리한다.

---

## 4. 캐릭터 디자인 및 레퍼런스 에셋 제작 워크플로우 (6단계)

섬세한 부위 크롭(얼굴·액세서리 등)의 해상도를 확보하기 위해 아래 순서를 따른다.

1. **디자인 프롬프트 작성**: [v5-prompting.md](./v5-prompting.md) 순수 텍스트 규칙으로 원하는 캐릭터 디자인을 완성한다 (`preciseReferences: null`).
2. **다각도·세부 소스 이미지 생성**: NAI Blue MCP(`scene.patch_many` → `generation.run` → `artifact.get_images`)로 **옆모습, 뒷모습, 주요 세부 요소**가 선명하게 드러난 소스 이미지를 확보한다.
3. **소스 업스케일링**: `advanced.call { command: "artifact.upscale", requestId, input: { artifactId, contentChecksum, maxAnlas } }`로 선택한 소스 이미지를 업스케일해 세부 해상도를 끌어올린다.
   - *동작·제약*: NovelAI `/ai/upscale`을 경유해 `Pictures/NAI_Blue_Upscale`에 비덮어쓰기 PNG로 저장하고 새 `artifactId`·`contentChecksum`을 반환한다. 입력은 3MP 이하(1MP 이하 1 Anlas, 1~3MP 앱 추정 상한 `ceil(px/1MP × 7)`, 3MP 초과 거절)이며, 활성 `generationApproval`(또는 앱 내 건별 승인)이 필요하다. 같은 원본 체크섬은 재호출 시 0 Anlas로 기존 결과를 재사용하며, `requestId`가 필수다(미상 결과 시 새 `requestId`로 재시도 금지).
4. **캐릭터 시트로 합성**: `nanobanana`(Nano Banana 3 / Google Flow) 등 고성능 이미지 편집 모델을 사용해 다각도·세부 소스를 한 장의 캐릭터 시트로 합친다.
   - **원본 화풍이 유지되도록** 결과를 직접 눈으로 대조하며 반복 시도한다.
5. **완성된 캐릭터 시트 재업스케일링**: 합쳐진 캐릭터 시트를 `Pictures/NAI_Blue_Import`에 두고 `artifact.import`로 등록한 뒤, 입력이 3MP 이하라면 3단계와 동일하게 `artifact.upscale`로 다시 업스케일해 고해상도화한다(출력 PNG가 25MB를 넘으면 디스크 저장은 완료되며 `exceedsPreviewLimit: true`가 반환된다).
6. **구도별 부위 크롭 → 등록 → 레퍼런스 적용**:
   - 현재 생성할 컷에 실제로 보이는 부위(예: 얼굴·상체·골반 + 필요 시 액세서리·옆모습)만 고해상도 시트에서 중앙 정렬로 크롭해 PNG/WebP로 저장한다.
   - 크롭 파일을 `Pictures/NAI_Blue_Import`에 두고 `artifact.import { fileName }`으로 `artifactId`·`contentChecksum`을 발급받아 `scene.patch_many`의 `preciseReferences`에 연결한다(파일은 Scene이 쓰는 동안 해당 폴더에 유지).

---

## 5. 적용 전 체크리스트

- [ ] Style 레퍼런스 사용 시 `generation.qualityToggle: false`, `ucPreset: 4`, `cfgScale: 6.5~7.0`으로 두고, `prompts.base`에서 작가·퀄리티·화풍·화풍 보정용 조명/상태 태그를 제거했는가?
- [ ] `prompts.character`에 보이는 모든 의상·소품의 **범주와 착용 위치**는 남기되, 레퍼런스와 겹치는 세부 형태·색조·재질 형용사는 덜어냈는가?
- [ ] 전신 1장 대신 얼굴(`character`, `preferSameOutfit: false`, `1.0`) + 의상(`outfit`, `0.5`) + 필요 시 소형 디테일(`outfit`, `0.5`)로 분리하고, 비가시 부위는 제외했는가?
- [ ] Style+Character 병용 시 `style: 2.0~2.5` vs `character(face): 1.0` 비율을 지켰으며(`character`를 `0.5` 이하로 낮춰 Style 인물 탈취가 일어나지 않도록), 소형 크롭 복제 시 `0.5` + 단수 명시를 적용했는가?
- [ ] Character 레퍼런스에 없는 상태(입 벌림 등)에서 Style 인물의 고유 특징(송곳니·아호게 등)이 누수되면 `prompts.characterNegative`에 무가중치 1~2태그로만 차단했는가?
- [ ] V5 Full / V5 Curated를 사용하고 있으며, 레퍼런스 수(최대 10개)와 추가 과금(장당 5 Anlas × 레퍼런스 수)을 확인했는가? (V5 Full Medium·V5 인페인트는 Precise Reference 불가)
