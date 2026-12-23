# NovelAI Diffusion V5 프롬프트 가이드 (NAI Blue MCP 정본)

> MCP 리소스 `nai-blue://guides/v5-prompting`(영문 압축본)의 원본 문서다.

## 개요: 언제, 어떻게 활용하는가

- **언제 활용하는가**
  - NAI Blue MCP로 NovelAI Diffusion V5(`V5 Full`, `V5 Curated`, `V5 Full Medium`) Scene 프롬프트나 생성 설정을 새로 작성·수정할 때
  - 생성된 V5 이미지를 `artifact.get_images`로 확인한 뒤 화풍 이탈, 피부색·눈매 표류, 속성 번짐, 좌우·착용 오작동 등을 디버깅할 때
  - *(V4.5 `verbatim` 원문 그대로 전송하는 작업이나 단순 조회·상태 확인에는 적용하지 않는다.)*
- **어떻게 활용하는가**
  1. **작성 전**: 2절(MCP 슬롯·모델 제약)과 3절(요청 분해 참고표: 대분류 16층 + 대상 소분류)로 빠진 시각 요소와 들어갈 슬롯을 정한다.
  2. **작성 시**: 4~7절(어휘 위생·과적합 방지·물리적 상충 제거·요소 형태 세부 구조화·화풍/눈매·V5 마크다운 계층 구조/UC/텍스트 렌더링)을 적용해 `scene.patch_many`에 반영한다.
  3. **생성 후**: `artifact.get_images`(`maxSide`·`region` 확대)로 실제 결과를 보고 8절(원인 4분류·시각 디버깅 9대 패턴·체크리스트)에 따라 한 번에 변수 하나씩 교정한다.

---

## 1. 기본 원칙

1. **범용성과 예시 비강제**: 모든 규칙은 화풍·장르·대상(인간·비인간·메카 등)을 가리지 않는다. 문서 안의 작가명·화풍·체형·색상(`#HEX`)·가중치·의상 예시는 참고용이며 고정 규격이 아니다.
2. **사용자 원문 보존 vs 어휘 위생 경계**:
   - 사용자가 직접 지정하거나 붙여 넣은 단어·태그·표기(순서, 밑줄, 괄호, 가중치, 화풍)는 임의로 고치지 않고 글자 그대로 둔다. 교정이 유리하면 이유와 함께 제안만 한다.
   - 에이전트가 새로 번역·작성하는 부분은 아래 V5 프롬프트 공학 규칙(어휘 위생, 크기 5단계, 피부색 직접 지정, 상세 위치·착용 방식, 눈매 앵커·과적합 방지, 물리적 상충 태그 제거, UC·역가중치 분담)을 기본 적용한다.
3. **비어 있는 큰 층과 불확실성**:
   - 화면·시점·빛처럼 장면에서 자연스럽게 따라 나오는 층은 합리적으로 채우되, 취향이 갈리는 **그림체(화풍·작가)**는 기존 프리셋이나 프로젝트 화풍 잠금이 없으면 임의로 작가명을 지어내지 않고 비워 두거나 묻는다.
   - 고칠 프롬프트·설정이 대화나 Scene에 없으면 지어내지 않고 먼저 확인한다.
   - 상투구·분위기 문장·요청 없는 장면 확장을 덧붙이지 않는다.
4. **결과 우선**: 실제 생성 결과가 사전 지식보다 우선한다. 한 장만으로 실패를 단정하지 않고(시드 운 vs 프롬프트 vs 설정 분리), `artifact.get_images`로 직접 확인해 원인을 좁힌다.

---

## 2. NAI Blue MCP 슬롯 매핑 및 V5 모델 제약

### A. 4대 영역 ↔ `scene.patch_many` 필드 매핑

| 영역 | `scene.patch_many` 필드 | 넣을 것 | 절대 금지 |
| :--- | :--- | :--- | :--- |
| **Base Prompt** | `prompts.base` *(다인물 컷의 공유 배경·조명 등 씬별 전역 델타만 필요 시 `prompts.additional`)* | **늘 고정되는 전역 기준선**: 공통 화풍(작가, 매체, 전역 선화·명암·표면 마감·색감, 메타) | 컷마다 바뀌는 캐릭터 개별 외형·의상, 사물별 표면 흩어놓기 |
| **Global UC** | `prompts.negative` | 고정 화풍·렌더링·연도·품질·인체 결함 방어용 기준선 태그 | 컷마다 추측성 반의어 임의 덧붙이기, 캐릭터 개별 파츠 억제 |
| **Character Prompt** | `prompts.character` | **일러스트마다 유동적으로 변하는 구성 요소 전체**: 프레이밍, 배경/공간 대상(`room:`, `workbench:` 등), 조명, 피부색(필수), 눈매·헤어·연령/체형/분위기, 의상(지지·착용 구조 포함), 소품, 포즈 | 전역 화풍 태그, 불필요 배경·포즈, 현재 컷과 물리적으로 상충하는 비가시 태그 |
| **Character UC** | `prompts.characterNegative` | **초안(1차 생성)은 빈 칸(`""`) 출발 원칙.** 빈 UC로 생성해 실제로 반복 관측된 이탈 요소만 무가중치로 1~2개씩 최소 추가 (소프트 밴) | **생성 전 예방적·추측성 반의어 도배**, 가중치(`::`), 전역 품질·화풍 태그, 목표 명사 자체(동족 포식) |

- V5 Scene은 반드시 `promptTextMode: "standard"`를 사용한다 (`"verbatim"`은 V4.5 전용).
- `scene.patch_many`의 `prompts.character` / `prompts.characterNegative`는 첫 번째 캐릭터 슬롯에 대응한다.

### B. V5 모델별 기준선과 제약

| 모델 ID | 토큰 한도 | 샘플링 권장 기준선 / 제약 | 비고 |
| :--- | :--- | :--- | :--- |
| `nai-diffusion-5-full` | 1,471 | 권장: `sampler: "k_euler"`, `steps: 24~28`, `cfgScale: 5.5~7.2`, `cfgRescale: 0`, `scheduler: "karras"` *(중립·부드러운 묘사는 `5.5~6.0`, 선명한 선화·주름·고밀도 대비는 `steps: 28, cfgScale: 6.5~7.2`)*<br>*(MCP Scene 생략 시 기본값: `k_euler_ancestral`, `steps: 28`, `cfgScale: 5`, `cfgRescale: 0`, `ucPreset: 0`, `qualityToggle: true`)* | 프로젝트 내 모델·샘플러 기준선을 하나로 고정해 비교 |
| `nai-diffusion-5-curated` | 703 | 위와 동일 (`karras` 고정) | 엄선 범위, 토큰 한도가 Full의 절반 이하 |
| `nai-diffusion-5-full-medium` | 1,471 | **필수 명시 제약** *(Scene 경로는 자동 보정되지 않으며 plan 단계에서 거절)*: `steps: 14` 명시 필수(기본 28이라 미지정 시 거절), `sampler: "k_euler_ancestral"`, `cfgRescale: 0`, `ucPreset: 0`(Heavy) | **커스텀 네거티브(`negative`, `characterNegative`) 금지**, Precise Reference 미지원(전역 레퍼런스 상속을 막으려면 `preciseReferences: null` 명시), `ucPreset: 0` 고정으로 투명 배경과 충돌 추정(2절 C, 미실측) |

- V5 공통 미지원: `variety`, `vibeTransfer`.
- V5 Full / Curated의 Precise Reference(`strength` 0~5, `fidelity` 없음, `outfit`·`preferSameOutfit`, 장당 5 Anlas 추가) 사용 시에는 [v5-reference.md](./v5-reference.md)(`nai-blue://guides/v5-reference`, 프롬프트 감산 모드 우선)와 `nai-blue://guides/image-source`를 함께 참고한다.

### C. 투명 배경 (`generation.transparentBackground`)

**켜고 끄는 기준**
- **켠다(`true`)**: 사용자가 투명 배경을 요청했거나, 캐릭터·사물만 따로 쓸 그림(누끼, 합성 소재, 스탠딩, 아이콘·소품 에셋 등)일 때. **배경 관련 프롬프트가 필요 없는 컷은 기본으로 켠다.**
- **끈다(`false`)**: 장소·풍경·날씨가 그림의 일부이거나, 사용자가 흰색·단색 등 불투명한 배경을 원할 때.
- 앱 기본값은 꺼짐이므로 켤 때 반드시 명시한다. `scene.patch_many`는 적지 않은 설정을 이전 값으로 유지하므로, 투명 배경 Scene을 배경 있는 컷으로 바꿀 때도 `false`를 명시한다.
- V5 모델에서만 쓴다(V4.5 이하에서 켜면 거절). 다만 `nai-diffusion-5-full-medium`은 `ucPreset: 0`(Heavy)이 필수라 아래 UC 제약(`blank page` 포함) 때문에 투명 배경과 맞지 않을 가능성이 높다(**코드 기준 추정, 미실측**). 투명 배경은 `V5 Full` / `V5 Curated`를 사용한다.

**필수 설정과 프롬프트·UC 제약 (프롬프트 조건으로 동작)**
투명 배경은 알파 채널 플래그(`straight_alpha`, `tag_hint_transparent_background`)가 켜져 있어도 **UC나 프롬프트에 충돌 태그가 남아 있으면 무력화**된다.
- **`ucPreset: 4` 명시 및 UC에서 빈 배경 배제 태그 제거**: MCP Scene의 생략 시 기본값은 `ucPreset: 0`(Heavy)이며, V5 UC 프리셋 `0`(Heavy)과 `3`(Human Focus)에는 `negative space, blank page`가 들어 있다(`src/domain/generation/nai-preset-text.ts`). UC에 `blank page`처럼 빈 배경을 배제하는 태그가 있으면 완전 불투명으로 출력되므로(실측 확인), 투명 배경을 켤 때는 반드시 **`generation.ucPreset: 4`(None)**를 명시하고 `prompts.negative`·`prompts.characterNegative`에서도 빈 배경 배제 태그를 모두 뺀다.
- **`qualityToggle: false` 명시 및 퀄리티 태그 제거**: MCP Scene 기본값은 `qualityToggle: true`이므로 **`generation.qualityToggle: false`**를 명시하고, 베이스·캐릭터 프롬프트에서도 퀄리티 태그(`very aesthetic`, `masterpiece`, `best quality` 등)를 뺀다. *(작가 태그와 메타 태그는 예외다.)*
- **배경에 영향을 주는 태그 전부 제거**: `prompts.base`, `prompts.additional`, `prompts.character`와 폴더 공통 프롬프트에서 배경에 조금이라도 영향을 주는 태그를 모두 지운다. 장소·풍경·날씨, `# background` 섹션, `simple background`·`white background` 같은 배경색 태그뿐 아니라 `blurry background`(완전 불투명 실패 실측), `landscape`(풍경이 남고 양옆만 투명해지는 부분 실패 실측), 실내·공간·스튜디오 배경 태그까지 배제한다. 고정 화풍 블록에 섞인 배경 태그도 확인한다.
  - **예외**: 작가 태그(`artist:`)와 메타 태그(`meta:`)는 유지할 수 있고, 배경을 끌어들이지 않으면서 피사체 명암만 정하는 조명은 남겨도 된다.
- **자동 태그 주입과 마지막 줄 규칙**: 켜면 NAI Blue가 조립을 마친 베이스 프롬프트(공통 + `prompts.base` + `prompts.additional`)의 **맨 끝**(품질 태그와 직접 쓴 `Text:` 앞)에 `transparent background`를 자동으로 붙이고 알파 채널 요청 값을 함께 보낸다.
  - **태그를 직접 쓰지 않는다.** 옵션과 함께 쓰면 태그가 중복되고, 태그만 쓰면 알파 채널 요청 값이 빠진다.
  - 태그는 마지막 줄 뒤에 이어 붙는다. 마지막 줄이 `- surface: matte,`이면 `- surface: matte, transparent background`가 되어 그 Key의 값처럼 읽힐 수 있으므로 `- meta:`처럼 전역 성격의 줄을 마지막에 둔다(`#` 제목으로 끝나면 다음 줄에 따로 붙는다).
  - 베이스는 모든 캐릭터에 영향을 주므로 캐릭터별로 켜고 끌 수 없다.

**실측 품질 · 화풍 영향 · Precise Reference 병용**
- **가장자리와 알파 품질 (실측 확인)**: Premultiplied가 아닌 실제 **Straight Alpha**로 출력된다. 흰 셔츠·흰 이어폰 같은 밝은 피사체도 어두운 배경이나 마젠타에 합성했을 때 흰 테두리(white halo) 없이 분리되며, 잔머리·손가락·이어폰 선 사이도 깔끔하다. 드물게 캐릭터 내부(앞머리 끝, 턱·머리카락 틈새, 쇄골 음영 등)에 수 px~백여 px 규모의 미세 알파 핀홀·반투명 틈새가 생길 수 있으나, 외부 배경과 닿지 않은 내부 홀만 채우는 경량 후처리(flood-fill)로 간단히 복구된다.
- **화풍 영향 (실측 확인)**:
  - 회화·수채·스케치 질감이 강한 작가 태그 조합에서는 캐릭터 내부(앞머리·의상 등)까지 반투명 구멍이 넓게 생길 수 있다(실측에서 반투명 픽셀 약 28% 사례 관측). 질감이 강한 화풍은 저장된 원본의 알파 분포와 내부 구멍을 반드시 검수한다.
  - 순수 텍스트 생성에서는 불투명 컷 대비 셀채색처럼 다소 플랫해지는 경향이 관측되었으나, Precise Reference를 함께 쓰면 사실상 해소된다.
- **Precise Reference 병용 및 비용 (실측 확인)**: V5 Full에서 6장 레퍼런스(Style 3 + Face 1 + Outfit 2, `ucPreset: 4`, `qualityToggle: false`, `# background` 제거)와 함께 정상 동작함을 실측 확인했다. 선화·주름 명암·하이라이트·홍조·질감이 불투명 기준본과 동급으로 유지된다(바깥쪽 흩날리는 머리카락 끝이 미세하게 밝은 쿨그레이 불투명 림톤을 띨 수 있는 정도). `planOnly` 기준 추가 비용은 **+0 Anlas**다(실제 서버 잔액 차감분은 MCP 영수증에 노출되지 않아 미확인).

**결과 확인과 저장 주의**
- `artifact.get_images`의 미리보기는 JPEG라서 투명한 부분이 **흰색으로 보인다.** 흰 배경으로 보여도 실패로 단정하지 말고, 투명 여부와 내부 구멍은 저장된 원본 파일의 알파 채널로 확인한다.
- 앱의 메타데이터 저장 방식이 제거 모드이면 저장할 때 투명한 부분이 **불투명한 검은색으로 채워진다**(코드 확인). 투명 배경을 쓸 때는 기본값인 내장(`embedded`) 방식으로 둔다.

---

## 3. 요청 분해 참고표 (대분류 16층 · 대상 소분류)

추상적이거나 감정적인 요청을 시각 요소로 옮길 때 머릿속 점검표로 쓴다(출력에 나열하지 않는다). 각 층에는 '무엇이 있나'와 '어떻게 그렸나'가 있고, 그림체는 각 층의 '어떻게'를 모은 것이다. **인간·의상·소품·사물·비인간은 모두 동등한 '대상'**이며, 대분류 표에서는 대상·자세·표면/질감을 범용 축으로 분리하고, 한 대상 안에 덧입혀지는 세부 항목은 아래 소분류 예시로 분해한다.

1. **화면**: 비율, 실제 크기(해상도), 화질 인상, 프레이밍(얼굴~전신·넓게)
2. **매체**: 실사, 3D, 셀화, 수채, 유화, 연필 등 재료의 결
3. **시점**: 눈높이, 거리, 각도 / 원근(사실·과장·납작)
4. **공간**: 깊이(앞·중간·뒤), 장소
5. **배치**: 화면 위치(좌우·상하·크기), 공간 위치(무엇의 앞·뒤·옆·거리), 겹침
6. **선**: 외곽선 유무, 굵기, 거칠기
7. **대상**: 무엇이 있는가(인물·의상·사물·장비·크리처 등 각 대상의 구성 요소와 결합·부착 관계) / 모양·비례·과장·단순화
8. **자세·상태**: 인물의 자세·동작·손과 물건·시선·표정(닿는 행동은 누가 누구에게인지 방향 명시) / 사물의 놓임·열림·닫힘·변형·작동 상태
9. **빛**: 광원·방향·세기, 시간·날씨 / 명암 단계, 그림자 색
10. **색**: 색감, 채도, 대비 / 팔레트 범위
11. **표면·질감**: 재질·촉감(피부, 천, 가죽, 금속, 나무 등)과 표면 상태(땀, 젖음, 광택, 녹, 오염, 홍조) / 묘사 정도
12. **공기**: 안개, 연기, 비, 먼지
13. **초점**: 선명한 곳과 흐린 곳
14. **움직임**: 흩날림, 잔상, 속도선
15. **밀도**: 디테일이 몰린 곳
16. **덧그림**: 효과선, 빛 입자, 만화 기호, 글자

### 대상 소분류 예시 (한 대상 안에 덧입히는 하위 요소)
- **인물 대상**: 정체(성별·나이대·역할·종족) · 얼굴(형·눈매·눈썹·코·입·점·화장) · 머리(전체 컷 스타일·길이·질감·앞머리 형태·`sidelocks` 등 세부 부위·묶음·색) · 몸(체형·피부색) · 의상 대상(겉옷·상의·원피스·하의·레그웨어·착용 방식) · 장신구·신발
- **사물·장비·비인간 대상**: 본체와 크기(5단계) · 기하학적 형태와 세부 부품 · 결합/부착 지점 · 재질·마감·색상 · 현재 상태(놓임·열림·손상·작동)

- **직접 못 옮기는 것**: 소리, 냄새, 시간의 흐름, 속마음, 정확한 수치 → 반드시 눈에 보이는 단서로 번역한다.
  - 예: "비 오는 밤 쓸쓸하게" → `solo, looking down, wet hair, wet clothes, night, rain, wide shot, backlighting`

---

## 4. 프롬프트 공학 핵심 규칙

### 1) V5 행동 모델, 영향력 위계, 과적합 방지 및 물리적 상충 제거
- **V5 행동 모델 (비추론 단발 조건 인코더)**: V5는 단계적으로 추론하는 Thinking LLM이 아니라 프롬프트를 **단발(single-pass) 조건 임베딩**으로 변환해 확산 모델(신규 32-channel VAE, Qwen 3.5 계열 토크나이저; 내부 백본·학습 목적함수는 공식 미공개)에 전달한다.
  - 따라서 부정 조건("A 말고 B만"), 복잡한 좌우/양팔 분배, `scope: face only` 같은 논리 제약문을 LLM처럼 추론해 풀지 못한다.
  - 앞쪽 토큰과 상위 헤더가 뒤쪽 문맥을 묶는 **앞→뒤 순서 편향**과 문자열 라벨이 지역 마스크로 격리되지 않는 **전역 어텐션** 특성을 가진다. 중요한 앵커·상위 구조를 앞에 두고, 실제 인물·영역 격리는 `Character Prompt` / `Positioning`으로 처리한다.
- 영향력 순위: **`모델 내부 재현 강도 > 상대적 순서 ≥ 숫자 가중치 > 문자열 라벨`**
- **유사 고빈도 태그 연달아 쓰기 금지 (과적합 방지)**: V5는 개별 토큰 영향력이 매우 크므로 뜻이 겹치는 고빈도 태그를 연달아 쓰면 과적합으로 디자인이 오히려 흔들린다. 핵심 고빈도 앵커를 두고, 세부 뉘앙스는 학습량이 과하지 않은 일상적 용어나 짧은 자연어로 덧붙인다(일상에서 쓰지 않는 고급·문학 어휘는 금지).
- **고유 외견 특성 vs 일시적 상태 구분**: 예를 들어 `jitome`는 캐릭터의 고정된 외견 특성이고 `half-closed eyes`는 일시적 눈 상태에 가깝다. `pale skin`도 단순 색명이 아니라 '아파서 창백한 상태' 꾸러미로 수렴한다. 두 축을 섞거나 색 지정에 상태 태그를 쓰지 않는다.
- **물리적으로 상충·비가시인 태그 제거 (필수)**: 고정 캐릭터 프롬프트를 컷에 재사용할 때 현재 자세·각도·표정에서 물리적으로 보이거나 동시에 성립할 수 없는 태그는 반드시 지운다.
  - **눈을 감은 표정(`closed eyes`)**: 홍채 색, 동공, 눈매(`tsurime`/`tareme` 등) 관련 태그 삭제
  - **뒷모습(`from behind`)**: 눈, 얼굴, 앞머리, 가슴, 앞면 장식 등 앞에서만 보이는 요소 태그 삭제
  - 그 밖에 옷·소품·프레이밍에 완전히 가려진 부위도 생략
- 극단적 왜곡을 유발하는 태그(예: 특수 체형이 아닐 때의 `skinny`)는 피하고, 대표 단어가 의도와 다른 형태를 강하게 끌고 오면 동의어나 우회 묘사어로 교체한다.

### 2) 어휘 위생: 4대 금지 vs 3대 예외

| 구분 | 대상 및 예시 | 치환·적용 원칙 |
| :--- | :--- | :--- |
| **금지 ① 미학 형용사·약한 부사·저효력/색온도 유발어** | `minimalist`, `subtle`, `sleek`, `refined`, `modern`, `stylish`, `sophisticated`, `clean`, `intricate`, `crisp`, `gentle`, `gently`, `slightly`, `softly`, `faintly`, `barely`, `gaze` *(효과 미미)*<br>주의: `warm`, `cold` *(분위기 묘사에는 쓸 수 있으나 조명 색온도까지 바꿀 위험이 커 정확한 색상·디자인 의도 시 지양)* | 삭제하거나 물리 태그·낮은 가중치로 대체<br>`[X] minimalist dress` → `[O] simple plain dress`<br>`[X] subtle blush` → `[O] light blush` 또는 `0.7::blush::`<br>*(참고: `muted`는 `muted color` 등에서 작동하므로 금지 목록에서 제외)* |
| **금지 ② 단순 물품 나열의 허사·소유 분사 (자연어 구절·단문에서는 완화)** | 단순 나열에서의 `wearing`, `featuring`, `showing`, `having`, `decorated with`, `adorned with` 및 불필요한 `and`/`a`/`the` 남발 | 단순 품목 나열은 `,`로 분리하고 소유 분사를 뺀다.<br>`[X] wearing a black coat and boots` → `[O] black coat, black boots`<br>*(완화: 아래 예외 ①의 자연어 구절·단문 안에서 문법·관계 연결에 필요한 `a`/`the`/`and`/`with` 등은 허용)* |
| **금지 ③ 비정규 하이픈·소설식 치수/핏** | `chin-length`, `shoulder-length`, `waist-length`, `floor-length`, `form-fitting`, `tailored`, `sculpted`, `flowing`, `cascading`, `matte-black` | 고빈도 정규 태그로 치환<br>`[X] chin-length hair` → `[O] short hair, bob cut`<br>`[X] waist-length hair` → `[O] very long hair`<br>`[X] form-fitting` → `[O] tight` / `[X] matte-black` → `[O] matte black` |
| **금지 ④ 추상·포괄 명사** | `build`, `aesthetic`, `vibe`, `design`, `style`, `look`, `appearance`, `elements`, `features`, `details`, `finish`, `palette`, `aura`, `silhouette` | 구체적 시각 태그로 치환<br>`[X] matte finish` → `[O] matte`<br>`[X] pastel palette` → `[O] pastel colors`<br>`[X] intricate details` → `[O] detailed` |
| **예외 ① V5 자연어 구절·단문 허용 규칙 (복잡한 디자인 · 분위기/뉘앙스 · 행동)** | **구절(불릿 내 태그 혼용)**: `camel cashmere wrap wrapped around upper body and arms, huge asymmetrical knot at chest, long fabric tails hanging down`, `functional tailor basting stitches along hems`, `leaning over workbench examining a brass mechanism`<br>**단문(하위 헤더 전체 통일)**: `## atmosphere` / `## action` 블록 전체를 짧은 일상 영어 단문 1~2문장으로 작성 | **한 프롬프트 내 구절과 단문 모두 허용 (스코프 분리 필수)**:<br>1. 불릿(`- key:`) 안에서 단어·숙어·태그와 혼용할 때는 **구절(phrase)**만 사용한다.<br>2. 완전한 **단문(주어+동사)**을 쓸 때는 **해당 하위 헤더(`## ...`) 범위 전체를 단문으로 통일**한다(한 줄에 태그와 단문 혼재 금지).<br>3. **강점 vs 한계(초기 V5 54장 실측)**: 자연어는 **실루엣·아우라·독특한 대형 의상 구조·재질감·분위기·행동**에서 매우 강하지만, **가방·악세서리·소형 파츠·넥라인 여밈·비대칭 소매 유무** 같은 미세 디테일은 시드마다 뭉개지거나 표류하기 쉽다. 고빈도 앵커 + 이너/노출 경계 명시를 병행하고, 세부 디테일 고정이 필수이면 초기 디자인 탐색 후 **캐릭터 시트 + 크롭 Precise Reference**([v5-reference.md](./v5-reference.md))로 잠근다.<br>*(화풍 `prompts.base`, 피부/눈 `#HEX`, UC에는 자연어 문장 비권장. V4.5 이하는 Danbooru 정규 태그 사용)* |
| **예외 ② 외관상 나이·체구·분위기 (선택)** | 나이/체구: `mature female`, `mature male`, `older woman` *(60~70대 노년층 전용)*, `old man`, `tall`, `short`, `muscular`, `curvy`, `petite`, `plump` 등<br>분위기: `elegant`, `noble`, `cute`, `cool` *(효과가 크지 않으나 텍스트로 다 못 담는 미묘한 뉘앙스에 선택 사용)*, `stern`, `aloof`, `delicate`, `tomboy`, `regal`, `gloomy` 등 | **지정이 필요할 때만** `subject:`/`face:` 등에 선택 사용(기본 체형이면 생략). **30~40대 성숙한 여성**은 `older woman`(노년층으로 쏠림)을 쓰지 말고 **`mature female` 단독 + 빈 UC**로 먼저 생성한 뒤, 미소녀로 쏠리는 것이 확인되면 검증된 Character UC(**`youthful, teenager, baby face, girlish`**; `girl` 금지)를 추가한다. 의상·소품의 구체 묘사를 분위기 단어로 대체 금지 |
| **예외 ③ 물리 상태 분사·공간 전치사** | `wrapped`, `tied`, `hanging`, `draped`, `tucked`, `unbuttoned`, `rolled up` / `with`, `on`, `at`, `over`, `under`, `above`, `around`, `from`, `into` | 의상·장식의 **착용·고정 방식과 상세 위치**를 확정하는 최소 범위로 허용 |

### 3) 사물·부위 크기 5단계 표준
- 크기는 **`small` | `medium` | `large` | `huge` | `gigantic`** 5단계로 통일한다.
- 그 외 크기 태그(`tiny`, `miniature`, `massive`, `enormous`, `colossal`, `oversized`, `giant` 등)는 고유 복합 태그가 아닌 한 5단계로 치환한다.
  - `[X] tiny silver earrings, massive sword, oversized hoodie`
  - `[O] small silver earrings, huge sword, large hoodie` *(의상 핏이 핵심이면 `baggy hoodie`)*

### 4) 필수 고정 요소 및 생략 원칙
- **피부색 직접 지정(필수)**: `pale skin`, `fair skin`, `tan`, `dark skin`처럼 학습량이 많은 태그는 피부 색조가 아니라 하나의 '상태'로 수렴해 시드마다 피부색이 표류한다. 색을 직접 고정할 때는 반드시 **`{색상명} (#HEX) skin`** 형식으로 명시한다(예: `light ivory (#F4E4D7) skin`, `light beige (#DFC2A9) skin`). `pale skin` 같은 상태 태그는 '아파서 창백해 보이는 상태'처럼 실제 상태를 묘사할 때만 사용한다(다른 색·상태 태그에도 같은 원리 적용).
- **대표 어휘 + 부착 위치, 비대칭 대조 기법 및 텍스트 한계**: 헤어핀·귀걸이·슬릿·장식·옆머리는 고빈도 명칭과 **부착 부위**(`at temple`, `at front collar`, `at outer ankles`) 및 **단수/비대칭 여부**(`single`, `asymmetrical`)를 함께 적는다.
  - **비대칭 대조 기법 (`asymmetrical, single thin, single thick`)**: 옆머리(`sidelocks`)처럼 양쪽의 밀도·굵기 차이를 뚜렷하게 주고 싶을 때 `asymmetrical, single thin, single thick`처럼 대비되는 형용사를 짝지으면 시각적 비대칭 재현율이 크게 높아진다(4/4 실증).
  - **명시적 한계 (좌우 방향 & 세부 크기·굵기 제어 불가)**: 실측 결과 V5 텍스트 프롬프트는 **좌우 방향(`left`/`right`, `left side`/`right side`, 성공률 ~6:4)**을 안정적으로 고정하지 못하며, 비대칭 대조 기법을 써도 **어느 쪽(좌/우)이 굵거나 가늘지, 정확한 크기·굵기 비율이 어느 정도인지**까지는 텍스트만으로 정밀 조절할 수 없다. 정확한 좌우 방향이나 세부 크기·굵기 비율이 필수라면 **생성 후 좌우 반전**, **Image2Image**, 또는 **Precise Reference**로 고정한다.
  - `[X] hairpin, earring, ribbon`
  - `[O] single silver hairpin on bangs, single small cross earring, black bow ribbon at front collar`
  - `[O] - sidelocks: short cropped, asymmetrical, single thin, single thick,` *(좌우 방향·정밀 굵기 비율 고정 필요 시 후처리/레퍼런스 사용)*
- **착용·고정 방식 및 상·하부 지지 구조 구체화**: `around`, `on`, `at` 같은 전치사 단독 표기나 지지 구조 생략은 시드마다 형태가 갈린다. 감김·묶임·매달림·걸침·여밈·넣어 입기·걷기 등 물리 상태와 **어깨끈·가슴받이·허리끈 같은 상·하부 지지 구조**를 함께 명시한다.
  - `[X] sheer red hip scarf around waist` → `[O] 감김: sheer red hip scarf wrapped around waist, tied at hip` / `[O] 매달림: sheer red hip scarf hanging from belt`
  - `[X] leather apron tied at waist` *(실측 2/10 가슴받이 없는 허리 앞치마로 이탈)* → `[O] 풀 앞치마: full brown leather bib apron, shoulder straps, tied at waist` / `[O] 허리 앞치마: brown leather waist apron tied at waist`
  - `[X] black jacket on shoulders` → `[O] open black jacket draped over shoulders, empty sleeves`
  - `[X] white shirt, black skirt` → `[O] white shirt tucked into high-waist black skirt` *(또는 `untucked white shirt over black skirt`)*
  - `[X] dress shirt` → `[O] white dress shirt, top button undone, rolled up sleeves`
- **요소 형태의 세부 구조화 (헤어·의상·사물 공통)**: 뭉뚱그린 인상어(`messy short`, `parted bangs`, `swept bangs` 단독, `long coat` 등)만 쓰면 시드마다 해석이 크게 엇나간다. 일관성이 중요한 요소는 **실루엣·볼륨 성향 + 구체 세부 파츠의 길이·형태·노출 정도**까지 분해한다 *(단, Precise Reference로 덮는 부위는 [v5-reference.md](./v5-reference.md)의 감산 원칙을 우선한다)*.
  - **헤어스타일 5요소 분해 + V5 `## hair style` 3줄 분리 (권장)**:
    1. **전체 컷 유형**: `bob cut`, `mullet`, `wolf cut`, `hime cut`, `pixie cut` 등
    2. **볼륨·실루엣 성향**: 같은 단발이라도 여성적인 풍성한 단발(`voluminous bob cut`, `fluffy rounded bob`, `inward curled ends`)인지, 가벼운 톰보이 숏컷(`tomboyish short hair`, `cropped nape`, `flat layered cut`)인지 명시
    3. **앞머리 구체 유형 + 이마 노출 정도 (필수)**: `parted bangs` 단독은 어떤 가르마인지 갈리고, `swept bangs` 단독도 '이마를 덮은 비스듬한 앞머리'와 '이마가 훤히 드러나게 넘긴 머리'가 약 50:50으로 갈린다(실측 10장 확인). **① 가르마/방향 유형 + ② 이마 덮음/드러냄 여부**를 반드시 함께 쓴다.
       - *이마 덮음*: `diagonal bangs covering forehead`, `heavy side-swept bangs covering forehead`, `blunt bangs`, `wispy bangs covering forehead`
       - *이마 드러냄*: `hair swept back, bare forehead`, `center part, curtain bangs, visible forehead`
    4. **세부 파츠 길이·형태**: `long layered sidelocks`, `short straight sidelocks`, `asymmetrical, single thin, single thick`, `ahoge`, `hair intakes`, 묶음 위치/형태 등
    5. **머리색·질감**: `straight`, `wavy`, `messy hair` 등
    - **V5 3줄 분리 권장 (`## hair style`)**: V5에서는 머리를 한 줄에 몰아 적는 대신 `## hair style` 아래 **`- back hair:` / `- front hair:` / `- sidelocks:`** 3줄로 나누면 앞머리 이마 노출 50:50 표류가 사라지고 각 부위 일관성이 뚜렷하게 오른다.
    ```text
    ## hair style
    - back hair: short black wolf cut, tomboyish flat layered hair, messy hair,
    - front hair: heavy diagonal bangs covering forehead, parted bangs,
    - sidelocks: short cropped, asymmetrical, single thin, single thick,
    ```
  - **의상·사물 적용 및 희소 복합 사물·형상 수식어 원칙**: 의상은 칼라·소매·밑단·단추 구조를 명시한다. `mechanical heart`처럼 학습량이 낮은 복합/창작 사물은 이름만 적으면 고빈도 인접 개념(상자·오르골, 위로 열리는 뚜껑 등)으로 끌려간다. 이때 **`anatomical heart-shaped`처럼 희소한 전문 수식어를 형상어 앞에 붙이면 오히려 타원·알 모양으로 뭉개지므로(4/4 실측), 가장 고빈도인 단순 기하 형상어(`heart-shaped brass case`)를 우선** 사용한다. 텍스트만으로 특이 개폐 방향·복잡한 소품 형태가 안 잡히면 별도 생성·편집 후 **Precise Reference**로 고정한다.
- **포즈 단순화 및 불필요 배경·포즈 생략**: 컷 의도상 필요하지 않으면 `pose:`·`background:`는 생략한다. 배경을 생략한 컷은 투명 배경을 기본으로 켠다(2절 C). 포즈가 필요할 때도 한 줄에 양팔의 서로 다른 동작과 사물 접촉(`left elbow on X, right hand beside Y`)을 복합 지시하면 팔 할당이 무너진다(턱 괴기, 한 손 쏠림 등). 포즈는 고빈도 단일 동작 앵커로 단순화하고, 정밀한 양팔 배치·상호작용이 필요하면 **Image2Image 또는 레퍼런스**를 사용한다.

---

## 5. 그림체 설계 (Base Prompt & Global UC)

1. **작가·매체 배합과 순서 원리**:
   - `artist:` 태그와 매체는 어느 Key 아래 두어도 **그림 전역에 영향**을 미친다. `hair:`, `face:`, `body:`, `clothes:` 같은 부위별 1단어 Key(또는 통합 `artists:`, `medium:`)는 **완전 격리 마스크가 아니라 관리성과 속성 인접성을 높이는 정리 도구**로 사용한다.
   - 다수 작가 배합에서는 **상대 순서**가 중요하다: 앞쪽이 얼굴·머리카락·전반 화풍, 중간이 의상·소품·선화, 뒤쪽이 배경·마감에 상대적으로 더 강하게 드러난다. 따라서 **`주 화풍 → 보조 디테일 → 배경·마감`** 순으로 배치한다.
   - 특정 축에 작가 방향을 유도할 때는 상단·중단 작가에 한해 `render face by artist:<이름>`·`render coloring by artist:<이름>`이 유효하다(`like`보다 `by` 우선). 선화·명암은 역할 문구 대신 직접 선화·광원 태그로 제어한다.
   - Danbooru 정식 작가명은 `artist:` 접두사로 통일하고, 특정 매체가 전체를 덮지 않도록 상대 가중치를 맞춘다.
   ```text
   hair: 0.58::artist:wanke::, 0.6::artist:kurono mitsuki::,
   face: 0.6::artist:turisasu::, 0.58::artist:mumu muw::,
   body: 0.54::artist:kitou sakeru::, 0.54::artist:freng::,
   clothes: 0.75::ballpoint pen (medium), gouache (medium)::,
   ```
2. **렌더링 모듈화와 Global UC의 섬세한 운용**:
   - 목표 화풍을 `lineart:`, `shading:`, `surface:`, `color:`, `meta:`로 구조화한다.
     - *고밀도 광택 예*: `lineart: thin lineart, sharp focus, detailed` / `shading: high contrast, soft shading, rim lighting` / `surface: shiny skin, glossy, highlights` / `color: vibrant colors, dark shadows`
     - *매트 파스텔 수채 예*: `lineart: thin brown lineart, delicate lines` / `shading: soft shading, low contrast` / `surface: matte, paper texture, watercolor (medium)` / `color: pastel colors, muted color`
   - `prompts.base`의 `surface:`는 **화풍 전역의 렌더링 마감**(예: `matte, paper texture` 또는 `shiny skin, glossy`)에만 쓴다. 개별 사물·배경 요소의 재질·표면 상태(`weathered wood`, `wet glass`, `oil stains` 등)는 `surface:`에 흩어놓지 말고 반드시 **해당 대상 줄(`workbench:`, `window:` 등) 안에 직접 통합**한다.
   - **Global UC 원칙**: UC는 특정 속성을 완전히 차단하는 스위치가 아니라 **의도하지 않은 방향이 나올 확률을 낮추는 conditioning 입력**이다. V5에서는 UC의 영향력이 상당히 커져 **화풍·색감·밀도·마감까지 통째로 흔들 수 있으므로**, 반대 렌더링어를 기계적으로 많이 채우지 말고 실제로 원치 않는 경향(예: 광택 목표인데 `flat color`가 섞이거나, 수채 목표인데 `glossy`·`neon`이 튈 때)만 **소수로 섬세하게** 넣는다.

---

## 6. 눈매 & 표정 설계 (Eye Shape & Micro-Expression)

1. **고빈도 앵커 + 가벼운 일상 수식어 조합 (과적합 금지)**:
   - `face:`(또는 `eyes:`) 상단에 둔다. 기본 무가중치이며, 작가 경합·각도 변화로 흔들릴 때만 소폭 상향(`1.05~1.2::`)한다.
   - **유사 고빈도 태그를 나열하지 않는다**: `jitome`(고정 외견)과 `half-closed eyes`(눈 상태)처럼 학습량이 높고 의미가 겹치는 태그를 함께 쓰면 과적합으로 눈매가 고정되지 않는다.
   - **단일 앵커 + 가벼운 일상 수식어**: `narrowed eyes`처럼 한 묶음으로 강하게 학습된 정규 태그를 겹쳐 쓰는 대신, `narrow` 같은 일상 단어를 앵커 앞에 얹어 뉘앙스를 연하게 보강할 수 있다.
     - *검증된 예시*: `droopy narrow half-closed eyes` (단일 눈매 스타일로 일관성이 매우 높음)
   - **경험적 검증 필수 (공식화 금지)**: 겉보기에 비슷한 조합이라도 V5에서 효과가 크게 갈린다(예: `droopy jitome`, `jitome, droopy eyes`, `droopy narrowed eyes`는 효과가 미미하고 일관성이 무너짐). 새 눈매 조합은 공식을 추정하지 말고 독립 시드로 확인한다.
   - `gaze`(효과 미미), `warm`·`cold`(조명 색온도 변질 위험), `gentle`/`slightly`/`softly`(약한 부사)는 눈매 묘사에 쓰지 않는다.
2. **홍채·동공·눈가 특징**: 홍채 색(`{색상명} (#HEX) eyes`), 동공(`small pupils`, `large pupils`, `slit pupils`, `ringed eyes`), 속눈썹(`long eyelashes`, `thick eyelashes`), 실제 디자인에 있는 눈가 특징만 상세 위치와 함께 기입(`mole under left side eye`, `red eyeshadow`). **눈을 감은 컷(`closed eyes`)에서는 홍채·동공·눈매 태그를 반드시 제거한다.**
3. **반대 눈매 이탈 제어**: 반대 눈매로 자주 쏠리면 `prompts.characterNegative`(소프트 밴)에 해당 태그를 무가중치로 소수 넣어 확률을 낮춘다. 그래도 안 잡히는 강한 이탈만 역가중치(하드 밴)를 시험한다.
4. **표정 변화 시 눈매 보존**: `angry`, `happy`, `sad` 같은 포괄 감정 태그는 눈꺼풀 곡선을 변형시킨다. 눈매 태그는 유지한 채 **눈썹 + 입 + 시선 방향**으로 표정을 제어한다 *(눈 형태 자체가 바뀌는 `closed eyes`, `wide-eyed` 등은 예외 — 이때 상충하는 눈매·동공 태그는 제거)*.
   - 화남: `v-shaped eyebrows, furrowed brow, clenched teeth`
   - 여유: `smirk, raised eyebrow, sidelong glance`
   - 미소: `light smile, closed mouth, relaxed eyebrows`
   - 경계: `furrowed brow, frown, looking at viewer`

---

## 7. V5 구조화 문법(마크다운 계층 · KV) & UC · 역가중치 · 텍스트 렌더링

### A. V5 구조화 5대 문법 및 구문 주의
1. **형태·색상·표면의 대상별 한 줄 통합(분리 금지)**: `[X] top: jacket \n top color: black` 또는 `[X] workbench: ... \n surface: matte weathered wood, wet glass reflections`처럼 한 대상의 색상·표면·질감을 별도 줄로 떼어놓지 않는다. 각 대상의 재질·표면 상태·오염까지 **해당 대상의 줄(`- outer wear:`, `- workbench:`, `- window:` 등)에 직접 귀속**한다(`surface:`는 Base Prompt의 전역 화풍 마감에만 사용).
   - 단일 명사구 구성: `[색상 (+ #HEX) + 재질/표면 상태 + 크기(5단계) + 대표 명칭 + 착용·고정/작동 방식 + 부착 위치/세부 파츠]`
2. **Hex 표준 표기 & 중복 금지**: `{색상명} (#HEX) {대상}` 형식으로 통일한다(예: `light ivory (#F4E4D7) skin`, `deep blue (#1B3B6F) eyes`). HEX는 정확한 픽셀 RGB 보증이 아니라 색상 앵커이며, 피부색은 상시 병기하고 의상·소품은 고유 색조가 필요한 핵심 부위에만 쓴다. 동일 색상이 여러 파츠에 반복되면 Hex는 중복 기입하지 않고 색명만 쓴다.
3. **V5 마크다운 계층 구조 (`#`, `##`, `- key:`) — V5 전용 정식 권장 구조**:
   - **V5 전용 권장 구조**: V5(`nai-diffusion-5-*`, `promptTextMode: "standard"`)에서는 **`# 대분류` → `## 소분류` → `- key: value,`** 마크다운 계층 구조를 정식 권장한다. 실측(30장 비교)에서 점 결합 Key(`top.shirt:`)와 달리 화풍 이탈이 없으면서 소품·장식·앞치마 끈 등의 누락률이 크게 낮아졌다.
   - **NAI Blue 모델별 `#` 처리 차이 (필수 숙지)**: NAI Blue는 **V5 모델(`nai-diffusion-5-*`)에 한해** `standard` 모드에서 `#`/`##` 제목 줄과 단일 빈 줄·`- ` 불릿 계층을 주석으로 지우지 않고 유지해 전송한다(연속 빈 줄 축약, 같은 줄 내부 중복 토큰 정리, `qualityToggle: true` 시 품질 태그 부착은 계속 적용). **V4 / V4.5 모델에서는 `#` 줄이 여전히 주석으로 제거되므로 마크다운 `#` 제목은 반드시 V5에서만 사용한다.**
   - **마크다운 아래 2단어 소분류 Key 허용**: `## hair style` 아래 `- back hair:`, `- front hair:`, `- sidelocks:`, `## tops` 아래 `- outer wear:`, `- inner wear:`처럼 해당 섹션에 종속된 짧은 1~2단어 불릿 Key를 사용한다.
   - **짧은 컷의 대안(평탄화 1단어 Key)**: 요소가 적은 단순 컷에서는 마크다운 제목 없이 구체 대상 1단어 Key(`framing:`, `subject:`, `eyes:`, `hair:`, `shirt:`, `skirt:`, `boots:` 등)만 줄바꿈 배치해도 된다.
   - **구절 vs 단문 스코프 분리 (V5 자연어 혼용 시)**: 한 프롬프트 안에서 태그 불릿과 단문 섹션을 함께 쓸 수 있다. `- key:` 불릿 안에서 태그·숙어와 섞을 때는 **구절(phrase)**로 적고, 주어+동사의 **단문**을 쓸 때는 **해당 하위 헤더(`## atmosphere`, `## action` 등) 한 개 범위 전체를 단문으로 작성**한다.
   - **금지 구문 (JSON · XML · 점 결합 Key 등)**:
     - **JSON 금지**: `{}`(강화 가중치), `[]`(약화 가중치), `"..."`(V5 텍스트 렌더링 `teXt:` 트리거) 3중 문법 충돌로 즉시 파손된다.
     - **XML (`<tag>...</tag>`) 금지**: NAI Blue `standard` 모드의 프래그먼트·와일드카드 구문(`<...>`)과 정면 충돌(`E_FRAGMENT_MISSING` 차단/경고)하고 닫는 태그가 토큰을 낭비한다.
     - **점 결합 계층 Key 금지 (`top.shirt:`, `face.eyes:` 등 — 화풍 튐 부작용 실측 확인)**, `Note - ...` 같은 서술형 라벨 금지, YAML식 들여쓰기 중첩 의존 금지.
   - *V5 Character 마크다운 표준 골격*: `# composition` → `# background`(투명 배경이면 생략) → `# character appearance` (`- subject:`, `- eyes:`, `- expression:`, `## hair style` [`- back hair:`, `- front hair:`, `- sidelocks:`], `## headwears` / `## accessories`, `## tops` [`- outer wear:`, `- inner wear:`], `## bottoms`, `## footwear`, `## action`) → `# props`
4. **가중치 규격**:
   - Value 내부에만 적용 (`[O] - eyes: 1.15::...::,` / `[X] 1.15::- eyes: ...::,`).
   - **`1.0::` 금지.** 기본 무가중치가 원칙이며, 발현 보강(`1.05~1.2::`)이나 일반 모듈 점유 조절(`0.7~0.9::`, 다수 작가 배합 시에는 `0.5~0.65::`처럼 더 낮은 상대 가중치 가능)에만 최소 사용한다(강한 실험도 가중치 값 `3` 이하).
   - **가중 대상이 숫자로 끝나면 닫는 `::` 앞에 공백을 둔다** (`2::year 2026 ::`).
5. **V5 텍스트·말풍선 렌더링 및 예약어 주의**:
   - **비텍스트 컷**: `Text:`(대소문자 무관, `- sign text:`처럼 `text:`로 끝나는 Key 포함) 및 값 내부 큰따옴표(`"..."`)는 V5 텍스트 렌더링 전처리 트리거이므로, **실제 이미지 안에 글자를 넣을 때가 아니면 사용하지 않는다.**
   - **텍스트·말풍선 컷 (V5 한글·다국어 지원)**: 실제 대사·문구를 넣을 때는 Character(또는 Base) 프롬프트에 매체와 따옴표 문구를 함께 적는다(예: `1.1::white speech bubble:"대사 문구"::`). NAI Blue의 V5 전처리(`assembleV5TextPrompt`)가 따옴표 안 문구를 자동 추출해 `base_caption` 끝에 `, teXt: ...`를 덧붙이므로 수동 `Text:`를 중복 기입하지 않는다(수동 순서·배치 제어가 필요할 때만 직접 `Text:` 사용).
   - 텍스트 컷에서는 **반드시 `no text`를 제외**한다(`qualityToggle: false`로 두고 필요 시 `no text`를 뺀 품질 태그만 수동 기입). 긴 한글 문장에서는 간헐적 단어 중복(예: 같은 단어 2회 반복)이 생길 수 있으므로 생성 후 반드시 `artifact.get_images`로 글자를 확대 검수한다.

### B. UC(소프트 밴) vs 역가중치(하드 밴)

| 구분 | 역할 | 작성 규칙 및 사용 기준 | 예시 |
| :--- | :--- | :--- | :--- |
| **Character UC (소프트 밴)** | **실제로 관측된** 의도치 않은 이탈의 **확률을 낮추는** 부드러운 제어 | **초안 빈 칸(`""`) 출발 원칙(Zero-UC First).** 양수 태그의 반의어를 생성 전에 미리 추측해 채우지 않는다(V5에서는 불필요한 UC가 일관성을 오히려 떨어뜨림). 빈 UC로 2장 이상 생성해 **실제 반복 관측된 이탈 항목만** 무가중치 순수 태그로 1~2개씩 점진 추가하고, 효과가 없거나 역효과면 즉시 제거 | 빈 UC 생성 후 `hoodie` 후드가 자꾸 올라오면 → `hood up`<br>30~40대(`mature female`)가 미소녀로 쏠리면 → `youthful, teenager, baby face, girlish` (검증 완료)<br>풀머리가 반복 묶이면 → `ponytail, braid` |
| **역가중치 (하드 밴)** | 소프트 밴으로 확률이 충분히 안 내려가는 요소의 강한 억제 | **양수 슬롯 최하단, Key 없이 무라벨 음수 가중치**(`-0.5::...::`). `exclude:` 등 Key 부착 시 양수로 오작동하므로 절대 금지. 같은 개념을 UC와 동시 중복하지 말고 한 경로씩 비교 | UC에 `hollow ring halo`를 넣어도 링이 계속 생길 때 → 최하단 `-0.5::hollow ring halo::` |

- **동족 포식 금지(양쪽 공통)**: 살려야 할 목표 명사 자체나 상위 개념을 넣지 않는다. 소프트 밴(UC)은 정상 파츠를 약화·왜곡하고, 하드 밴(역가중치)은 파츠 전체를 지운다.
  - `[X]` 복부 벨트를 살리면서 골반 벨트를 막으려 `hip belt, beltless` 기입 (`belt` 전체 억제)
  - `[O]` 양수에 `high-waist belt at waist`, UC에는 경쟁 구조인 `lowleg skirt`만 기입

---

## 8. 결과 확인 및 시각 디버깅

### A. 확인과 원인 분리 절차
1. 생성이 끝나면 `artifact.get_images`로 결과를 직접 본다. 눈매·손·장식·소품 같은 미세 부위는 `maxSide`(최대 1536) 확대나 `region` 줌인을 활용한다.
2. 중요한 비교나 판단은 한 장으로 단정하지 말고 **독립 무작위 시드 2장 이상**으로 경향을 확인한다(고정 시드는 미세 디버깅 보조용).
3. 어긋남이 보이면 원인을 **의도 오해 / 프롬프트(모호함·금지 어휘·과적합·물리 상충·누락) / 모델(딸려옴·속성 번짐·경합·자리 이탈) / 설정(모델·스텝·CFG·해상도)** 중 어디인지 짚고, 한 번에 변수 하나씩 바꾼다.

### B. 시각 디버깅 9대 패턴
1. **1부위 = 1확정 구조 & 과적합 제거**: 양립 불가 중복 태그와 의미가 겹치는 고빈도 동의어를 제거한다 (`[X] tailcoat, cropped jacket` → `[O] cropped jacket`, `[X] jitome, half-closed eyes` → 하나만 앵커로).
2. **물리적 상충·비가시 태그 제거**: 눈 감음(`closed eyes`) 시 눈매·홍채·동공 삭제, 뒷모습(`from behind`) 시 눈·얼굴·앞머리·가슴·앞면 장식 삭제.
3. **비대칭·부착 위치 명시 (좌우 및 세부 크기·굵기 한계 인지)**: 부착 지점과 단수/비대칭 여부(`single`, `asymmetrical`, `at outer ankles` 등; 대칭이면 `symmetrical`)를 명시하고, 대비되는 비대칭 요소에는 `asymmetrical, single thin, single thick` 대조 기법을 활용한다. 단, V5 텍스트만으로는 **좌우 방향(`left`/`right`, `left side`/`right side`, ~6:4)**과 **세부 크기·굵기 비율**까지 정밀하게 고정할 수 없으므로, 정확한 좌우나 정밀 비율이 필수이면 **좌우 반전·Precise Reference·Image2Image**로 해결한다.
   - `[X] side slit, hairpin on one side` → `[O] single high side slit on thigh, single silver hairpin at temple` / `[O] - sidelocks: short cropped, asymmetrical, single thin, single thick,` *(좌우·세부 굵기 고정 필요 시 후처리/레퍼런스)*
4. **해석 분기·수량 오해석 확률 낮추기**: 복제·파생되는 경쟁 태그를 Character UC에 무가중치로 소수 배치해 확률을 낮추고, 안 잡히면 역가중치를 시험한다 (`1쌍 뿔 증식` → `Character UC: multiple horns, four horns`).
5. **인접 파츠 속성 번짐 방화벽**: 한쪽에만 `sheer`·`glossy`·패턴이 있으면 인접 파츠에 `opaque`·`matte`·`plain`으로 격리한다. `glowing`은 핵심 소수 지점에만 제한하고, 올블랙/올화이트 인접 부위는 서로 다른 재질어(`matte leather`, `glossy latex`, `knit`)로 분리한다.
6. **동족 포식 차단**: 목표 파츠와 같은 명사·상위 개념을 UC·역가중치에서 즉시 제거한다.
7. **노출 태그 경계 한정**: `bare midriff`, `bare shoulders` 단독 선언은 인접 벨트·하의·끈을 밀어낸다. 노출 구간을 물리적으로 한정한다.
   - `[X] crop top, high-waist belt, bare midriff` → `[O] crop top, high-waist belt, narrow bare midriff above belt`
8. **추상·희소 사물의 고빈도 단순 실루엣 및 기하학적 부품화**: 학습량이 낮은 복합 사물(`mechanical heart` 등)은 이름만 적으면 고빈도 인접 개념(상자·오르골 등)으로 끌려가고, `anatomical heart-shaped`처럼 희소한 전문 수식어를 붙이면 타원·알 형태로 무너진다. **고빈도 단순 기하 형상어(`heart-shaped`)로 외형 실루엣을 먼저 못 박고**, 명칭 + 크기(5단계) + 결합 부품 + 위치 + 마감 + 색상으로 분해한다(텍스트로 안 잡히는 특이 개폐 구조·복잡한 소품은 별도 제작 후 Precise Reference로 고정).
   - `[X] ring halo` → `[O] small matte black (#0A0A0C) sphere above head, glowing white horizontal spikes` (+ `Character UC: hollow ring halo`)
   - `[X] boot straps` → `[O] white criss-cross ankle straps, small silver (#C0C5CE) buckles at outer ankles`
   - `[X] railgun` → `[O] large angular matte black railgun, carrying handle, pistol grip, split barrel` (+ `Character UC: cylindrical barrel, small rifle`)
   - `[X] anatomical heart-shaped mechanical heart, hinged shell half-open` → `[O] medium heart-shaped rusted matte brass mechanical case, vertically split shell, exposed small copper gears inside` *(정밀 구조 고정 시 레퍼런스 권장)*
9. **착용·고정 방식 잠금**: 위치 전치사만 쓴 모호한 착장을 물리 상태 분사로 단일화한다.

### C. 적용 전 검열 체크리스트
- [ ] 사용자가 직접 지정한 태그·표기·화풍을 임의로 훼손하지 않았는가?
- [ ] `subject:`에 피부색이 **`{색상명} (#HEX) skin`** 형태로 들어갔는가? (상태 묘사가 아닌데 `pale skin`/`fair skin` 등 상태 태그만 쓰지 않았는가?)
- [ ] 현재 컷의 각도·표정(눈 감음, 뒷모습 등)과 **물리적으로 상충하거나 보이지 않는 태그**를 지웠는가?
- [ ] 눈매에 유사 고빈도 태그를 중복 나열하지 않았고, `gaze`·`warm`·`cold`·약한 부사를 배제했는가?
- [ ] 사물·부위 크기가 **`small | medium | large | huge | gigantic`** 5단계로 통일되었는가?
- [ ] `prompts.base`에 늘 고정되는 전역 화풍만 두고, 컷마다 바뀌는 프레이밍·배경·조명·인물·소품·포즈는 `prompts.character`에 배치했는가? (다인물 공유 배경만 `prompts.additional` 분리)
- [ ] 배경이 필요 없는 컷이면 `transparentBackground: true`를, 배경이 있는 컷이면 `false`를 명시했는가? 켰다면 `ucPreset: 4`와 `qualityToggle: false`를 명시하고, UC의 빈 배경 배제 태그(`blank page` 등)·퀄리티 태그·배경에 영향을 주는 태그를 모두 뺐으며(작가·메타 예외), `transparent background`를 직접 쓰지 않았고 베이스 마지막 줄이 안전한가? (2절 C)
- [ ] 헤어스타일(`## hair style` 3줄 분리: `- back hair:` / `- front hair:` / `- sidelocks:`, 볼륨·이마 덮음/노출 여부)과 핵심 의상(어깨끈·가슴받이·허리끈 등 지지 구조 포함)·사물의 고빈도 단순 실루엣(`heart-shaped` 등, 희소 전문 수식어 배제)이 구체화되었는가?
- [ ] 30~40대 성숙한 여성 목표 시 `older woman`(노년층용)을 넣지 않고 `mature female` + 빈 UC로 출발했으며, 미소녀 이탈 관측 시 `youthful, teenager, baby face, girlish`를 적용했는가?
- [ ] V5에서는 마크다운 계층(`#`, `##`, `- key:`) 또는 구체 대상 1단어 Key에 상태·표면을 귀속시켰는가? (`surface:`에 사물별 표면을 흩어놓지 않았고, V4.5에는 `#` 제목을 쓰지 않았는가?)
- [ ] V5 텍스트의 한계(좌우 방향, 비대칭의 세부 크기·굵기 비율, 복합 양팔 포즈, 희소 복합 사물의 특이 개폐)를 억지 장문으로 밀어붙이지 않고 단순화하거나 레퍼런스/i2i/반전으로 분리했는가?
- [ ] 금지 어휘, 중복 Hex, `1.0::`, 숫자 끝 닫는 `::` 공백 누락, 점 결합 Key(`top.shirt:` 등)·들여쓰기 중첩·`[]`/`{}` 제목, 불필요 배경/포즈가 제거되었는가? (텍스트/말풍선 컷이면 `no text`를 뺐고 생성 후 `artifact.get_images`로 오타·단어 중복을 검수했는가? 비텍스트 컷이면 `Text:`/`"..."`를 제거했는가?)
- [ ] **초안(생성 전) `prompts.characterNegative`가 비어 있는가?** UC에 들어간 태그가 있다면 모두 실제 생성 결과에서 반복 관측된 이탈에 근거한 최소 선별 무가중치 태그이며, 양수 반의어를 예방적으로 미리 채워 넣거나 동족 포식을 일으키지 않았는가?
- [ ] V5 Full Medium 사용 시 커스텀 네거티브가 비어 있고 `steps: 14`·`k_euler_ancestral`·`cfgRescale: 0`·`ucPreset: 0`·`preciseReferences: null` 조건을 만족하는가?

### D. 종합 예시 (V5 전용 마크다운 계층 구조 참고용 — 비강제)

**`prompts.base`**: 프로젝트·프리셋 고정 화풍/렌더링 블록만 유지한다.

**`prompts.character`** (컷마다 유동적으로 변하는 일러스트 구성 요소 전체 — V5 전용):
```text
# composition
- shot: cowboy shot, eye level,

# background
- courtyard: quiet pale stone courtyard, overcast sky,
- lighting: diffused daylight, soft shadows,

# character appearance
- subject: 1girl, light ivory (#F4E4D7) skin, tall, cool,
- eyes: droopy narrow half-closed eyes, deep blue (#1B3B6F) eyes, small pupils, long eyelashes, small mole under eye,
- expression: closed mouth, relaxed eyebrows,
## hair style
- back hair: short black voluminous rounded bob cut, messy hair,
- front hair: side part, heavy diagonal bangs covering forehead, single silver hairpin on bangs,
- sidelocks: short cropped, asymmetrical, single thin, single thick,
## tops
- outer wear: open dark navy coat draped over shoulders, empty sleeves,
- inner wear: opaque white dress shirt tucked into skirt, pointed collar, top button undone, rolled up sleeves,
## bottoms
- skirt: tight matte black high-waist pencil skirt, single high side slit on thigh,
- scarf: sheer red (#A81C24) hip scarf wrapped around waist, tied at hip,
- legs: opaque black pantyhose,
## footwear
- boots: glossy black heeled ankle boots, small silver buckles at outer ankles,
```

**`prompts.characterNegative`**: 초안은 빈 문자열(`""`)로 시작하고, 2장 이상에서 반복 이탈이 관측될 때만 1~2개씩 최소 추가한다.
