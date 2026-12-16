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

V5에서는 Precise Reference의 성능과 개별 레퍼런스 영향력이 크게 높아졌다. 순수 텍스트 생성([v5-prompting.md](./v5-prompting.md))처럼 프롬프트에 화풍·외형 디테일을 빽빽하게 넣은 채 레퍼런스를 함께 붙이면 **이중 신호로 과적합이 일어나 그림체와 디테일이 뭉개진다.**

- **우선순위 (`v5-prompting`과의 관계)**: `preciseReferences`를 붙일 때는 레퍼런스가 담당하는 영역에 한해 **이 문서의 감산 규칙이 [v5-prompting.md](./v5-prompting.md)의 세밀 묘사 규칙(피부색 HEX 필수, 의상·장식 세부 부품 묘사, Base 화풍·작가 블록 등)보다 우선**한다.
- **프롬프트 = 레퍼런스와 결과물을 잇는 창구(브리지)**:
  - 캐릭터 프롬프트(`prompts.character`)에는 **이 캐릭터에게 어떤 큰 요소가 들어가는지(등장 여부, 포즈·동작·표정·시선, 노출되는 의상/소품의 종류)**만 적는다.
  - 세부 형태, 색조·HEX, 재질, 장식 디테일은 프롬프트에 중복 기술하지 않고 **레퍼런스에 맡긴다.**
- **중복 묘사 금지**: 프롬프트에 정의된 세부 요소가 레퍼런스 이미지에도 그대로 나타나면 과적합이 발생한다. 레퍼런스가 담당하는 디테일은 프롬프트에서 제거한다.

---

## 2. 레퍼런스 유형별 프롬프트 규칙

### A. Style 레퍼런스 (`style` / `character&style`)
- **Base 화풍 충돌 금지**: 글로벌 `prompts.base`에서 도출되는 화풍과 Style 레퍼런스의 화풍이 같거나 비슷하면 과적합으로 그림체가 의도와 달리 뭉개진다.
- **`qualityToggle: false` 필수**: `scene.patch_many`의 Scene 기본값이 `qualityToggle: true`이므로, Style 레퍼런스를 쓸 때는 반드시 **`generation.qualityToggle: false`**로 끈다.
- **화풍 관련 프롬프트 최대한 제거**:
  - **사용 불가**: 작가 태그(`artist:`), 퀄리티 태그(`best quality`, `masterpiece` 등 및 `qualityToggle: true`), 선화·채색·매체 화풍 태그, **기존 화풍을 보정하기 위해 넣던 조명·상태 태그**.
  - **사용 가능**: 화풍이 아니라 **장면 자체를 결정하는 요소** — 배경, 공간·구도, 위치, 포즈, 장면 고유의 조명·시간·날씨·상태.

### B. Character / Outfit 레퍼런스 (`character` / `character&style` / `outfit`)
- **전신 1장 고정 금지 → 구도별 동적 부위 크롭**:
  - 한 장의 전신 레퍼런스만 쓰지 않고, 캐릭터 시트에서 **부위별로 크롭한 레퍼런스**로 나누어 적용한다(예: 얼굴 / 상체 / 골반·하체 등).
  - **비가시 부위 레퍼런스 제외 (물리적 상충 제거 원칙 적용)**: 현재 컷의 구도에 보이지 않는 부위는 레퍼런스를 넣지 않고, **그때그때 필요한 부위만 캐릭터 시트에서 잘라 사용한다.**
    - 예: 얼굴–상체–골반만 나오는 구도라면 해당 3부위만 크롭해 등록한다(발·신발·하체 전체 레퍼런스 제외).
  - **섬세한 디테일 추가 크롭**: 액세서리, 문양, 장식 등 작은 디테일이 중요한 컷은 해당 부위 크롭을 별도 레퍼런스로 추가한다.
- **각도 일치 필수**: 캐릭터의 옆모습이 보이는 컷을 생성하려면 레퍼런스 역시 **옆모습이 포함된 캐릭터 시트(또는 옆모습 크롭)**여야 한다.
- **프롬프트 역할**: `prompts.character`는 어떤 요소가 들어가는지(포즈·표정·보이는 품목)만 연결하고, 나머지 디테일은 부위별 크롭 레퍼런스에 맡긴다.

---

## 3. 강도(`strength`), 크롭 비율 및 비용 제약

- **`strength` 튜닝 기준 (V5 범위 `0~5`, `fidelity` 없음)**:
  - **`1`에서 시작**해 결과를 보며 **`0.5` 단위로 늘이거나 줄인다** (예: `0.5`, `1`, `1.5`, `2`...).
  - `preferSameOutfit`: `character` 기본 `false`, `character&style` 기본 `true`. 의상을 유지/변경할 의도에 맞춰 명시한다.
- **V5 버킷 중앙 크롭 대비**: NAI Blue V5는 레퍼런스 이미지를 97개 버킷(한 변 64배수, **1MP 이하**) 중 가장 가까운 비율로 덮어 키운 뒤 **가운데를 자르고 여백을 넣지 않는다**(ADR-020). 부위별 크롭 시 핵심 부위가 **정중앙**에 오도록 여유를 두고 표준 비율에 가깝게 자른다.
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

- [ ] Style 레퍼런스 사용 시 `generation.qualityToggle: false`로 끄고, `prompts.base`에서 작가·퀄리티·화풍·화풍 보정용 조명/상태 태그를 제거했는가?
- [ ] `prompts.character`에서 레퍼런스와 겹치는 세부 외형·장식 묘사를 덜어내고, 어떤 요소가 들어가는지(창구 역할)만 남겼는가?
- [ ] 구도에 보이지 않는 부위의 레퍼런스를 제외하고, 현재 컷에 보이는 부위와 필요한 각도(옆모습 등)·세부 액세서리만 크롭해 넣었는가?
- [ ] `strength`를 `1`에서 시작해 `0.5` 단위로 조정하고 있으며, 레퍼런스 수(최대 10개)와 추가 과금(장당 5 Anlas × 레퍼런스 수)을 확인했는가?
- [ ] V5 Full / V5 Curated를 사용하고 있는가? (V5 Full Medium·V5 인페인트는 Precise Reference 불가)
