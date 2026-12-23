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
- **`qualityToggle: false` 필수**: `scene.patch_many`의 Scene 기본값이 `qualityToggle: true`이므로, Style 레퍼런스를 쓸 때는 반드시 **`generation.qualityToggle: false`**로 끈다(특히 `style` 합계가 `2.0+`일 때 `true`로 두면 선 꼬임·불필요 소품·과샤픈 노이즈가 생긴다).
- **화풍 관련 프롬프트 최대한 제거**:
  - **사용 불가**: 작가 태그(`artist:`), 퀄리티 태그(`best quality`, `masterpiece` 등 및 `qualityToggle: true`), 선화·채색·매체 화풍 태그, **기존 화풍을 보정하기 위해 넣던 조명·상태 태그**.
  - **사용 가능**: 화풍이 아니라 **장면 자체를 결정하는 요소** — 배경, 공간·구도, 위치, 포즈, 장면 고유의 조명·시간·날씨·상태. *(밝은 낮 원화를 Style 앵커로 써도 야간 네온·역광·실내 등 장면 조명은 프롬프트대로 자연스럽게 적응한다.)*
  - **투명 배경 (`generation.transparentBackground: true`)**: 배경이 필요 없는 컷은 레퍼런스를 써도 기본으로 켠다. 이때 베이스 끝에 자동으로 붙는 `transparent background`는 화풍 태그가 아니므로 제거 대상이 아니다.
    - **병용 실측 확인 (V5 Full)**: 6장 레퍼런스(Style 3 + Face 1 + Outfit 2, `ucPreset: 4`, `qualityToggle: false`, `# background` 제거)와 함께 정상 동작했다. 순수 텍스트 투명 배경에서 관측되던 셀채색 플랫화가 사실상 해소되어 불투명 기준본과 동급의 선화·명암·질감을 유지했고, 실제 Straight Alpha로 흰 셔츠·이어폰·잔머리 외곽에 흰 테두리 없이 분리되었다(바깥쪽 흩날리는 머리카락 끝이 미세하게 밝은 쿨그레이 불투명 림톤을 띨 수 있고, 내부 음영에 극소 반투명 틈새가 생기면 경량 내부 flood-fill 보정으로 복구 가능). `planOnly` 기준 추가 과금은 **+0 Anlas**다(레퍼런스 장당 5 Anlas만 적용; 실제 서버 잔액 차감분은 MCP 영수증 미노출).
    - **필수 제약**: 레퍼런스 권장 설정(`qualityToggle: false`, `ucPreset: 4`)이 투명 배경의 필수 조건과 맞물린다. UC(`prompts.negative`·`prompts.characterNegative`)에 `blank page` 같은 빈 배경 배제 태그를 넣지 말고, 모든 슬롯에서 배경 영향 태그와 퀄리티 태그를 제거한다. 켜고 끄는 기준과 상세 주의사항은 [v5-prompting.md](./v5-prompting.md) 2절 C를 따른다.
- **Style 앵커 선정 — 동일 캐릭터 과적합 방지와 다중 앵커 조합 (V5 Full 실측 핵심)**:
  - **동일 캐릭터 같은 이미지의 Style 겸용 지양**: 생성할 대상 캐릭터와 **같은 이미지**를 `character&style` 또는 `style`로 쓰면(단독 `1.0`이라도) 원화의 선화 굵기·광택·표면 질감이 과적합되어 원래 그림체와 다른 경직된 화풍(두꺼운 먹선, 과도한 원형 하이라이트, 라텍스 광택 등)으로 튈 수 있다. 같은 원화에서 `style` + `face` + `outfit` 크롭을 중복 적층하는 것도 가산 과적합(쌍시계 등 소품 복제·가장자리 톱니 노이즈)을 부른다.
  - **기본 해법 ① — 같은 화풍·같은 성별/렌더링 문법의 '다른 캐릭터' 2~3장 다중 조합 (권장)**: 같은 화풍(예: 동일 V4.5 화풍 프롬프트)으로 만든 이미지라도 캐릭터의 외형·배색·조명에 따라 V5가 해석하는 화풍이 달라진다. 단일 앵커로 원하는 그림체가 한 번에 나오지 않거나 특정 캐릭터의 버릇(머리색, 커튼, 니트 질감, 홍조 등)이 튈 때는 **서로 다른 캐릭터 2~3장을 `style`로 함께 조합**(예: `1.0 + 1.0`, 또는 주 앵커 2장 `1.0 + 1.0` + 보조 앵커 `0.75`)하면 개별 캐릭터의 외형 편향이 상쇄되고 공통 화풍만 순수하게 추출된다.
  - **기본 해법 ② — 이성(異性)·렌더링 문법 불일치 시 하이브리드 앵커**: 부드러운 여성 스타일 앵커만 근육질·강한 명암의 남성 캐릭터에 적용하면 UC로 막아도 **인상 연화·여성 체형 누출·flat color 화**가 일어난다. 같은 성별·질감 문법의 타 캐릭터가 없을 때는 대상 캐릭터의 **다른 포즈·구도 원화**를 주 `style` 앵커(`1.0`)로 분리 투입하고, 프로젝트 전체의 피부톤·선화 결을 맞추고 싶다면 타 캐릭터 `style`을 약하게(`0.5`씩) 섞는 **하이브리드 조합**(예: `다른 포즈 동성 1.0 + 공통 타캐릭터 0.5 + 0.5`)을 쓴다.
- **Style 앵커 편향(색감·눈매/인상·체형·빈 슬롯) 교정**:
  - **지배색 누수**: Style 앵커가 대상과 다른 강한 머리색(예: 파란 머리)을 가지면 `prompts.character`에 대상 머리색(`black hair`)을 명시하고 `prompts.characterNegative`에 앵커 색(`blue hair`)을 무가중치로 추가한다.
  - **눈매·인상 보정**: Style 앵커들의 인상이 대상보다 순하거나 다르면(특히 웃는 포즈 등), 대상 고유의 눈매·표정 태그(예: `droopy narrowed eyes`, `tsurime`, `tareme`, `unsmiling, cold stoic expression`)를 `prompts.character`에 **무가중치**로 적는다(`1.15::` 같은 가중치 부스트는 이어폰 선 갈라짐 등 부작용 유발). 단, **`prompts.characterNegative`에 캐릭터 원화의 자연스러운 눈꺼풀 높이를 거스르는 태그(`narrowed eyes`, `half-closed eyes` 등)를 넣으면 눈이 억지로 커지므로 눈매 교정에는 UC 대신 긍정 태그만 쓴다.**
  - **체형·성별 누수**: 특히 얼굴 크롭만 쓰는 의상 교체에서는 Style 앵커들의 체형(글래머·여성 실루엣)이 그대로 전이된다. 대상 체형(`small breasts`, `medium breasts`, `broad shoulders, flat masculine chest`)을 `prompts.character`에 적고, 누출되는 앵커 특성만 `prompts.characterNegative`에 추가한다(예: `large breasts, huge breasts, busty`, `blush, feminine`, 무표정 캐릭터의 `smile, grin, smirk, open mouth`).
  - **빈 슬롯·배경 잔상**: Character 레퍼런스에 없는 상태(입을 다문 얼굴 크롭으로 `open mouth smile` 생성 등)를 열면 Style 인물의 특징(송곳니, 아호게 등)이 누수될 수 있고, 단일 Style 앵커 `2.5` + 단색 배경에서는 배경 실루엣(흰 커튼 세로줄 등)이 비칠 수 있다. `prompts.characterNegative`는 빈 칸(`""`)으로 출발해 관측된 누수만 **무가중치 최소 태그**(예: `fang, fangs, skin fang`, `gloves`)로 차단한다.

### B. Character / Outfit 레퍼런스 (`character` / `outfit`)
- **역할 분리(얼굴 vs 의상 vs 소형 디테일)**: 캐릭터 원화의 선화·광택·채색이 타깃 Style과 경쟁하지 않도록 전신 1장 대신 **얼굴 크롭(`character`, `preferSameOutfit: false`, `1.0`) + 의상 크롭(`outfit`, `0.5`)**으로 분리한다.
  - **비가시 부위 제외 (물리적 상충 제거)**: 현재 컷의 구도에 보이지 않는 부위는 제외하고 필요한 부위만 등록한다.
  - **의상 교체(Outfit Swap)**: `style` 앵커(들) + 얼굴 크롭(`character`, `preferSameOutfit: false`, `1.0`)만 두고 `outfit` 크롭을 뺀다. (`preferSameOutfit: false`만으로 겨울 파카·목도리·설경 배경까지 깔끔하게 떨어져 나간다.)
  - **섬세한 소형 디테일 크롭과 복제 주의**: 작은 디테일(시계·문양 등)이 뭉개질 때만 별도 `outfit` 크롭을 추가한다. 양손목 등 동일 슬롯이 두 개 노출되는 구도에서는 `0.75~1.0`이 **양쪽 복제(쌍시계 등)**를 유발하므로 강도를 **`0.5`**로 낮추고 프롬프트에 `single ... on one wrist`처럼 단수·착용 위치를 명시한다. 머리장식 등도 위치(`tied with gold beads on the left side`)를 적어야 앞머리 등 엉뚱한 곳에 복제되지 않는다.
- **배경색 vs 피사체 색조**: 레퍼런스의 단색 검은 배경이나 의상 크롭 뒤 야외 설경 자체는 `outfit: 0.5` 기준 단색 스튜디오 배경으로 잘 번지지 않는다. 그러나 피사체 픽셀 자체에 밴 미세 색조(머리카락 끝 녹색 기, 소품의 민트 반사 등)는 그대로 이식되며, 원본 크롭의 약한 픽셀 보정보다 **`prompts.characterNegative`에 관측된 색조 태그(예: `green hair, green tint, green cord`)를 무가중치로 추가하는 편이 훨씬 확실하게 색조를 정돈**한다.
- **각도와 비대칭 일관성**: V5 Full은 정면 얼굴 크롭만으로도 옆모습·뒤돌아보기·전신·눈 감은 표정까지 유연하게 일반화하지만, 정면 기준만으로는 비대칭 요소(이어폰 쪽, 앞머리 방향, 시계 손목)가 시드마다 좌우 반전될 수 있다. 엄격한 옆모습·뒷모습·좌우 고정이 필요한 멀티컷은 해당 각도가 담긴 캐릭터 시트/크롭을 넣는다.
- **프롬프트 역할**: `prompts.character`는 포즈·표정·눈매·체형과 보이는 의상/소품 범주·위치만 연결하고, 나머지 세부 형태·재질은 부위별 크롭 레퍼런스에 맡긴다.

---

## 3. 강도(`strength`), 생성 파라미터, 크롭 비율 및 비용 제약

- **`strength` 튜닝 기준 (V5 범위 `0~5`, `fidelity` 없음)**:
  - 단독 레퍼런스나 첫 탐색은 **`1`에서 시작**해 **`0.5` 단위로 늘이거나 줄인다** (예: `0.5`, `1`, `1.5`, `2`...).
  - **V5 Full 실측 비대칭 강도표**:
    - **다중 Style 앵커(권장, 타 캐릭터 2~3장)**: 각 **`0.75 ~ 1.0`** (2장 `1.0 + 1.0`, 또는 3장 `1.0 + 1.0 + 0.75`, 합계 `2.0~2.75`). 개별 편향을 상쇄하면서 단일 앵커 고강도 과적합을 피한다.
    - **하이브리드 Style 앵커(동성 타 캐릭터 부재 시)**: 대상 캐릭터의 **다른 포즈 원화 `1.0`** + 프로젝트 공통 타 캐릭터 **`0.5` × 1~2장**.
    - **단일 Style 앵커(부득이 1장만 쓸 때)**: **`2.0 ~ 2.5`** (`1.0`은 캐릭터 원본 화풍에 밀리고, `3.0+`는 과적합·색 번짐 발생. 단색 배경에서는 배경 잔상 방지를 위해 `2.0` 권장).
    - `character` (얼굴 크롭, `preferSameOutfit: false`): **`1.0` 유지** (`0.5`로 낮춰 Style 대비 비율이 밀리면 Style 인물의 얼굴·눈색·앞머리가 정체성을 탈취함. `1.5+`는 소품 중복·과적합 유발).
    - `outfit` (의상 크롭): **`0.5`** (`1.0`은 캐릭터 원본의 선화 두께·광택 질감까지 끌고 와 타깃 화풍을 해침).
    - 소형 디테일 `outfit` 크롭(시계·장식 등): **`0.5`** (단일 슬롯이 강조되는 컷에서만 최대 `0.75`).
  - `preferSameOutfit`: `character` 기본 `false`, `character&style` 기본 `true`. 의상을 유지/변경할 의도에 맞춰 명시한다.
- **권장 생성 파라미터 (V5 Full + Precise Reference 실측)**:
  - `sampler: "k_euler"`, `scheduler: "karras"`, `steps: 28`, **`cfgScale: 6.5 ~ 7.0`**, `cfgRescale: 0`, `qualityToggle: false`, **`ucPreset: 4`(None)**.
  - `cfgScale: 5.0~6.0`보다 `6.5~7.0`에서 소형 크롭 디테일 선명도와 선화 정밀도가 높고 경계 누수가 줄어든다. `ucPreset: 0`(Heavy)은 미세 소품 디테일을 무디게 할 뿐 아니라 `blank page`를 주입해 투명 배경도 무력화하므로 `4`(None)로 두고, 관측된 누수만 `prompts.characterNegative`에 최소 추가한다.
- **V5 버킷 중앙 크롭 대비**: NAI Blue V5는 레퍼런스 이미지를 97개 버킷(한 변 64배수, **1MP 이하**) 중 가장 가까운 비율로 덮어 키운 뒤 **가운데를 자르고 여백을 넣지 않는다**(ADR-020). 부위별 크롭 시 핵심 부위가 **정중앙**에 오도록 여유를 두고 표준 비율(1:1, 4:5 등)에 가깝게 자른다. 이미 `832×1216`·`1024×1024` 이상으로 선명한 원화는 별도 업스케일 없이 직접 크롭해도 `<=1MP` 버킷 스케일링 특성상 충분한 품질이 나온다.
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
- [ ] 배경이 필요 없는 컷이면 `generation.transparentBackground: true`를 켰는가? 켰다면 `ucPreset: 4`·`qualityToggle: false`를 유지하고, UC의 빈 배경 배제 태그(`blank page` 등)와 모든 슬롯의 배경 영향·퀄리티 태그를 제거했으며 `transparent background`를 직접 쓰지 않았는가?
- [ ] 대상 캐릭터와 **같은 이미지**를 Style로 재사용하지 않고, 같은 성별·질감 문법의 타 캐릭터 2~3장(`0.75~1.0`씩) 또는 동성 타 캐릭터 부재 시 다른 포즈 원화(`1.0`) + 공통 타 캐릭터(`0.5`씩) 하이브리드로 구성했는가?
- [ ] `prompts.character`에 보이는 모든 의상·소품의 **범주와 착용 위치**, 그리고 대상 고유의 **머리색·눈매/표정(무가중치)·체형**을 남기되, 레퍼런스와 겹치는 세부 형태·색조·재질 형용사는 덜어냈는가?
- [ ] 얼굴(`character`, `preferSameOutfit: false`, `1.0`) + 의상(`outfit`, `0.5`) + 필요 시 소형 디테일(`outfit`, `0.5` + 단수 명시)로 분리하고, 의상 교체·비가시 부위는 제외했는가?
- [ ] `prompts.characterNegative`는 관측된 누수(지배색, 체형·성별·홍조, 미소, 송곳니 등)만 무가중치 최소 태그로 차단하고, 캐릭터 원화의 자연스러운 눈꺼풀 형태를 거스르는 눈매 UC(`narrowed eyes`, `half-closed eyes` 등)는 피했는가?
- [ ] V5 Full / V5 Curated를 사용하고 있으며, 레퍼런스 수(최대 10개)와 추가 과금(장당 5 Anlas × 레퍼런스 수)을 확인했는가? (V5 Full Medium·V5 인페인트는 Precise Reference 불가)
