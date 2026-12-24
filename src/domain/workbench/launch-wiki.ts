import {
    getNaiModelCapabilityEntry,
    type NaiModelCapabilityEntry,
} from '@/domain/generation/model-capability-table'
import {
    V4_PRECISE_REFERENCE_RULES,
    V5_PRECISE_REFERENCE_RULES,
} from '@/domain/generation/precise-reference'
import type { ActionId } from '@/domain/shortcuts/types'

export type WikiBridgeAction =
    | { readonly kind: 'dock-single-step'; readonly step: 1 | 2 | 3 | 4 | 5; readonly openSettings?: boolean }
    | { readonly kind: 'dock-multi' }
    | { readonly kind: 'center-gallery'; readonly mode: 'scenes' | 'images' }
    | { readonly kind: 'open-history' }
    | { readonly kind: 'navigate'; readonly path: '/presets' | '/characters' | '/tools' | '/style-lab' | '/data' | '/settings'; readonly section?: string }

export interface WikiActionButton {
    readonly label: string
    readonly action: WikiBridgeAction
    readonly shortcutActionId?: ActionId
}

export interface WikiStep {
    readonly id: string
    readonly number: number
    readonly title: string
    readonly summary: string
    readonly details: readonly string[]
    readonly tip?: string
    readonly shortcutActionIds?: readonly ActionId[]
    readonly actions?: readonly WikiActionButton[]
    readonly keywords: readonly string[]
}

export interface WikiPlaybook {
    readonly id: string
    readonly goalIndex: number
    readonly shortTitle: string
    readonly title: string
    readonly subtitle: string
    readonly audience: string
    readonly steps: readonly WikiStep[]
    readonly keywords: readonly string[]
}

export interface WikiGlossaryItem {
    readonly id: string
    readonly term: string
    readonly category: '작업 단위' | '프롬프트 · 참조' | '과금 · 저장'
    readonly summary: string
    readonly detail: string
    readonly shortcutActionId?: ActionId
    readonly keywords: readonly string[]
}

export interface LaunchWikiSearchResult {
    /** Normalized words the user typed. */
    readonly tokens: readonly string[]
    /** `tokens` plus the synonyms they matched through, so a synonym hit is highlighted too. */
    readonly highlightTerms: readonly string[]
    readonly playbooks: readonly WikiPlaybook[]
    readonly matchedStepIds: ReadonlySet<string>
    readonly glossary: readonly WikiGlossaryItem[]
}

function capabilitiesOf(modelId: string): NaiModelCapabilityEntry['capabilities'] {
    const entry = getNaiModelCapabilityEntry(modelId)
    if (!entry) throw new Error(`Launch wiki describes an unknown model: ${modelId}`)
    return entry.capabilities
}

const V5 = capabilitiesOf('nai-diffusion-5-full')
const V5_CURATED = capabilitiesOf('nai-diffusion-5-curated')
const V5_MEDIUM = capabilitiesOf('nai-diffusion-5-full-medium')
const V45 = capabilitiesOf('nai-diffusion-4-5-full')
const V5_STRENGTH_MAX = V5_PRECISE_REFERENCE_RULES.strengthMax
const V45_STRENGTH_MAX = V4_PRECISE_REFERENCE_RULES.strengthMax

const OPUS_FREE_CONDITION = '요청 한 번에 1장, 832×1216 같은 기본 해상도(1,048,576픽셀 이하), 28스텝 이하'

export const LAUNCH_WIKI_PLAYBOOKS: readonly WikiPlaybook[] = Object.freeze<WikiPlaybook[]>([
    {
        id: 'first-shot',
        goalIndex: 1,
        shortTitle: '첫 한 장 뽑기',
        title: '첫 한 장 빠르게 뽑고 화풍·시드 기준점 잡기',
        subtitle: '단일 생성 기본기',
        audience: 'NAI Blue를 처음 켰거나, 새 그림의 방향부터 정하고 싶을 때',
        keywords: ['단일', '시작', '처음', '기본', '입문', '화풍', '시드', '기준점'],
        steps: [
            {
                id: 'first-shot-model',
                number: 1,
                title: '단일 모드에서 모델 고르기',
                summary: '왼쪽 생성 도크를 단일로 두고, 1 프롬프트 위쪽의 모델·옵션 카드에서 이미지 모델을 정해요.',
                details: [
                    `V5 Full은 문장으로 쓴 설명을 이해하고, 캐릭터를 ${V5.maxCharacters}명까지 나눠 쓰며, 투명 배경을 바로 만들어요.`,
                    'V4.5 Full은 Vibe Transfer로 참조 그림의 분위기를 옮길 때 골라요.',
                    `V5 Full Medium은 절약 모드예요. ${V5_MEDIUM.steps.defaultValue}스텝, Euler Ancestral, CFG Rescale 0, Heavy UC로 고정돼요.`,
                ],
                tip: '단일 바로 생성은 씬을 만들지 않아요. 결과 이미지는 고른 폴더에 바로 저장돼요.',
                shortcutActionIds: ['images.single', 'editor.enterSettings'],
                actions: [
                    { label: '모델·옵션 열기', action: { kind: 'dock-single-step', step: 1, openSettings: true } },
                ],
                keywords: ['모델', 'v5', 'v4.5', 'medium', '절약', '투명 배경', '자연어', '단일 바로 생성'],
            },
            {
                id: 'first-shot-prompt',
                number: 2,
                title: '프롬프트 쓰기',
                summary: '1 프롬프트에 그리고 싶은 장면을 태그나 문장으로 적어요.',
                details: [
                    '인물, 구도, 배경, 화풍 순으로 적으면 나중에 한 부분만 바꾸기 쉬워요.',
                    `쓸 수 있는 길이는 모델마다 달라요. V5 Full ${V5.maxTokens.toLocaleString('en-US')}토큰, V5 Curated ${V5_CURATED.maxTokens}토큰, V4.5 ${V45.maxTokens}토큰이에요.`,
                    '토큰 분해 보기에서 어느 구절이 길이를 많이 쓰는지 볼 수 있어요.',
                ],
                shortcutActionIds: ['editor.step1', 'editor.tokenDetails'],
                actions: [
                    { label: '1 프롬프트 열기', action: { kind: 'dock-single-step', step: 1 }, shortcutActionId: 'editor.step1' },
                ],
                keywords: ['프롬프트', '태그', '토큰', '문장', '길이', '화풍'],
            },
            {
                id: 'first-shot-uc',
                number: 3,
                title: '제외할 요소 정하기',
                summary: '2 UC에서 모델 UC 프리셋을 고르고, 더 빼고 싶은 것만 직접 적어요.',
                details: [
                    'V5 Full에는 Heavy, Light, Furry Focus, Human Focus, None이 있어요.',
                    'Medium은 모델에 내장된 Heavy UC만 보내요. 씬에 적어 둔 UC는 지워지지 않고 그대로 남아요.',
                ],
                shortcutActionIds: ['editor.step2'],
                actions: [
                    { label: '2 UC 열기', action: { kind: 'dock-single-step', step: 2 }, shortcutActionId: 'editor.step2' },
                ],
                keywords: ['uc', '네거티브', '제외', 'heavy', 'light'],
            },
            {
                id: 'first-shot-output',
                number: 4,
                title: '해상도·스텝·장수 정하고 생성하기',
                summary: '5 출력에서 크기와 장수, 저장 폴더를 확인한 다음 생성해요.',
                details: [
                    `Opus 구독이면 ${OPUS_FREE_CONDITION}일 때 기본 생성에 0 Anlas가 들어요.`,
                    '여러 장을 뽑아도 앱이 1장짜리 요청으로 나눠 보내서 장마다 같은 조건으로 계산해요.',
                    'V5는 이 조건에 더해 Opus 무료 한도 바가 남아 있어야 0 Anlas예요.',
                ],
                tip: '처음에는 1~4장만 뽑아 방향을 확인하세요. 장수는 마음에 드는 설정을 찾은 다음에 늘려도 늦지 않아요.',
                shortcutActionIds: ['editor.step5', 'global.generate'],
                actions: [
                    { label: '5 출력 열기', action: { kind: 'dock-single-step', step: 5 }, shortcutActionId: 'editor.step5' },
                ],
                keywords: ['해상도', '스텝', '장수', '무료', 'opus', 'anlas', '생성', '저장 폴더'],
            },
            {
                id: 'first-shot-seed',
                number: 5,
                title: '마음에 든 시드를 기준점으로 잡기',
                summary: '기록에서 잘 나온 그림을 골라 이 시드 적용을 누르면 다음 생성이 같은 시드에서 출발해요.',
                details: [
                    '시드를 고정하고 화풍 태그만 바꿔 보면 무엇이 그림을 바꿨는지 분명해져요.',
                    '이 설정으로 편집을 누르면 그 그림의 프롬프트와 옵션을 편집기로 다시 불러와요.',
                    '시드 칸을 비우면 다시 무작위로 돌아가요.',
                ],
                shortcutActionIds: ['history.applySeed'],
                actions: [
                    { label: '기록 열기', action: { kind: 'open-history' }, shortcutActionId: 'zone.side' },
                ],
                keywords: ['시드', 'seed', '기록', '비교', '고정', '화풍', '설정 불러오기'],
            },
        ],
    },
    {
        id: 'character-style-lock',
        goalIndex: 2,
        shortTitle: '캐릭터·화풍 고정',
        title: '같은 캐릭터 외형과 화풍을 흔들림 없이 고정하기',
        subtitle: 'V5 다중 캐릭터·정밀 참조와 V4.5 분위기 이식',
        audience: '같은 인물이나 같은 그림체로 여러 장을 이어 그려야 할 때',
        keywords: ['캐릭터', '화풍', '고정', '일관성', '참조', '레퍼런스', 'vibe', '정밀 참조'],
        steps: [
            {
                id: 'character-style-lock-choose',
                number: 1,
                title: '무엇을 고정할지에 맞춰 모델 고르기',
                summary: '인물이나 의상이면 V5, 그림의 분위기라면 V4.5가 알맞아요.',
                details: [
                    'V5 Full과 Curated는 정밀 참조(Precise Reference)를 쓰고 Vibe Transfer는 쓰지 않아요.',
                    'V4.5 Full과 Curated는 Vibe Transfer와 정밀 참조를 모두 지원해요.',
                    'V5 Full Medium에서는 두 참조를 모두 쓸 수 없어요.',
                ],
                shortcutActionIds: ['editor.enterSettings'],
                actions: [
                    { label: '모델·옵션 열기', action: { kind: 'dock-single-step', step: 1, openSettings: true } },
                ],
                keywords: ['모델', 'v5', 'v4.5', 'medium', '비교', '분위기 이식'],
            },
            {
                id: 'character-style-lock-characters',
                number: 2,
                title: '캐릭터마다 프롬프트 나눠 쓰기',
                summary: '3 캐릭터에서 인물별로 외형과 UC를 따로 적고 화면 속 위치를 정해요.',
                details: [
                    `한 장에 V5는 최대 ${V5.maxCharacters}명, V4.5는 최대 ${V45.maxCharacters}명까지 넣을 수 있어요.`,
                    '머리색, 눈색, 의상처럼 바뀌면 안 되는 특징은 캐릭터 칸에, 장면 설명은 1 프롬프트에 둬요.',
                    '자주 쓰는 인물은 캐릭터 화면에 저장해 두고 씬마다 연결해요.',
                ],
                shortcutActionIds: ['editor.step3', 'editor.charPosition'],
                actions: [
                    { label: '3 캐릭터 열기', action: { kind: 'dock-single-step', step: 3 }, shortcutActionId: 'editor.step3' },
                    { label: '캐릭터 화면 열기', action: { kind: 'navigate', path: '/characters' } },
                ],
                keywords: ['캐릭터', '다중', '위치', '인원', '외형', '의상'],
            },
            {
                id: 'character-style-lock-precise-v5',
                number: 3,
                title: 'V5 정밀 참조로 인물·의상 붙잡기',
                summary: '4 레퍼런스에 기준 그림을 넣고 Character, Style, Character & Style, Outfit 가운데 무엇을 가져올지 골라요.',
                details: [
                    `강도는 0에서 ${V5_STRENGTH_MAX}까지 올릴 수 있고, V5에는 충실도(Fidelity) 조절이 없어요.`,
                    '의상만 가져오려면 Outfit을 골라요. Character와 Character & Style에서는 같은 의상 우선(Prefer Same Outfit)을 켜고 끌 수 있어요.',
                    '참조 1장마다 생성 이미지 한 장에 5 Anlas가 들어요. 기본 생성이 무료여도 따로 계산돼요.',
                ],
                tip: 'V5에서는 인페인팅하는 동안 정밀 참조를 쓸 수 없어요.',
                shortcutActionIds: ['editor.step4'],
                actions: [
                    { label: '4 레퍼런스 열기', action: { kind: 'dock-single-step', step: 4 }, shortcutActionId: 'editor.step4' },
                ],
                keywords: ['정밀 참조', 'precise reference', '의상', 'outfit', '강도', '인페인트', 'anlas'],
            },
            {
                id: 'character-style-lock-precise-v45',
                number: 4,
                title: 'V4.5 정밀 참조로 충실도 맞추기',
                summary: 'V4.5에서는 강도와 충실도(Fidelity)를 함께 움직여 기준 그림에 얼마나 붙을지 정해요.',
                details: [
                    `강도와 충실도 모두 0에서 ${V45_STRENGTH_MAX} 사이예요.`,
                    '의상만 따로 가져오는 Outfit 참조는 없어요.',
                    '인페인팅 중에도 정밀 참조가 적용돼요.',
                ],
                shortcutActionIds: ['editor.step4'],
                actions: [
                    { label: '4 레퍼런스 열기', action: { kind: 'dock-single-step', step: 4 }, shortcutActionId: 'editor.step4' },
                ],
                keywords: ['정밀 참조', '충실도', 'fidelity', '강도', '인페인트', 'v4.5'],
            },
            {
                id: 'character-style-lock-vibe',
                number: 5,
                title: 'V4.5 Vibe Transfer로 분위기 옮기기',
                summary: '색감, 질감, 빛 같은 화풍을 참조 그림에서 옮겨 와요.',
                details: [
                    '처음 인코딩할 때 1장에 2 Anlas가 들어요. 모델과 정보 추출량이 같으면 저장된 인코딩을 다시 써서 0 Anlas예요.',
                    'Vibe를 4장 넘게 넣으면 5장째부터 1장마다 생성 이미지 한 장에 2 Anlas가 더해져요.',
                    '정밀 참조가 켜져 있으면 Vibe Transfer는 함께 적용되지 않아요.',
                ],
                tip: '여러 장을 뽑기 전에 4 레퍼런스에서 인코딩을 먼저 눌러 두세요. 그러지 않으면 장수만큼 인코딩 비용이 잡혀요.',
                shortcutActionIds: ['editor.step4'],
                actions: [
                    { label: '4 레퍼런스 열기', action: { kind: 'dock-single-step', step: 4 }, shortcutActionId: 'editor.step4' },
                ],
                keywords: ['vibe', 'vibe transfer', '분위기', '화풍', '인코딩', '캐시', '정보 추출량', 'anlas'],
            },
            {
                id: 'character-style-lock-pin',
                number: 6,
                title: '정한 값을 공통으로 묶기',
                summary: '모델·옵션, 레퍼런스, 해상도 옆의 공통 · 이 씬만 전환으로 여러 씬이 같은 값을 쓰게 해요.',
                details: [
                    '공통으로 두면 한 번 고친 값이 공통을 쓰는 모든 씬에 함께 적용돼요.',
                    '예외가 필요한 씬만 이 씬만으로 바꾸면 나머지 씬은 그대로예요.',
                ],
                shortcutActionIds: ['editor.toggleScope'],
                actions: [
                    { label: '씬 목록 보기', action: { kind: 'center-gallery', mode: 'scenes' } },
                ],
                keywords: ['공통', '이 씬만', '핀', 'pin', '고정', '범위'],
            },
        ],
    },
    {
        id: 'batch-production',
        goalIndex: 3,
        shortTitle: '씬 × 캐릭터 양산',
        title: '상황(씬) × 캐릭터 조합으로 시리즈·스탠딩 대량 양산하기',
        subtitle: '다수 생성 매트릭스',
        audience: '표정·포즈 세트, 스탠딩, 연작처럼 조합이 많은 작업을 한 번에 돌릴 때',
        keywords: ['다수', '대량', '양산', '매트릭스', '씬', '캐릭터', '스탠딩', '시리즈', '대기열'],
        steps: [
            {
                id: 'batch-production-scenes',
                number: 1,
                title: '상황마다 씬 만들기',
                summary: '포즈, 장소, 표정처럼 달라지는 상황 하나를 씬 하나로 만들어요.',
                details: [
                    '씬 이름이 저장 폴더 이름이 되니 나중에 찾기 쉬운 말로 지어요.',
                    '모든 씬에 들어갈 화풍과 품질 태그는 프리셋으로 연결해 두면 한 곳만 고치면 돼요.',
                ],
                shortcutActionIds: ['gallery.newScene', 'gallery.selectMode'],
                actions: [
                    { label: '씬 목록 보기', action: { kind: 'center-gallery', mode: 'scenes' } },
                ],
                keywords: ['씬', 'scene', '상황', '폴더', '이름', '프리셋'],
            },
            {
                id: 'batch-production-link',
                number: 2,
                title: '다수 모드에서 캐릭터 연결하기',
                summary: '도크를 다수로 바꾸고 왼쪽에서 씬을 고른 다음, 가운데 캐릭터 매트릭스에서 넣을 캐릭터를 켜요.',
                details: [
                    '씬을 여러 개 고르면 캐릭터 하나를 켤 때 고른 씬 전부에 연결돼요.',
                    '캐릭터를 바꾸지 않고 씬 구성대로 뽑으려면 씬 그대로를 켜요.',
                    '한 조합만 다르게 하려면 그 캐릭터의 옵션에서 이 조합에만 쓰는 값을 열어요.',
                ],
                shortcutActionIds: ['zone.bottom', 'production.editPair'],
                actions: [
                    { label: '다수 모드 열기', action: { kind: 'dock-multi' }, shortcutActionId: 'zone.bottom' },
                ],
                keywords: ['다수', '매트릭스', '캐릭터 연결', '조합', '씬 그대로'],
            },
            {
                id: 'batch-production-rules',
                number: 3,
                title: '실행 규칙과 비용 확인하기',
                summary: '실행 규칙에서 기본 장수, 실행 순서, 이미지 간 대기, 오류 처리를 정해요.',
                details: [
                    '빼고 채우기를 고르면 이미 있는 이미지를 세어 모자란 장수만 만들어요.',
                    '씬 폴더 안을 캐릭터별 폴더로 나눠 저장할 수도 있어요.',
                    `Opus 무료 조건은 장마다 따로 봐요. ${OPUS_FREE_CONDITION}예요.`,
                ],
                shortcutActionIds: ['production.toggleRules'],
                actions: [
                    { label: '다수 모드 열기', action: { kind: 'dock-multi' }, shortcutActionId: 'zone.bottom' },
                ],
                keywords: ['실행 규칙', '장수', '순서', '대기', '재시도', '무료', 'anlas', '비용', '빼고 채우기'],
            },
            {
                id: 'batch-production-run',
                number: 4,
                title: '돌려 놓고 진행 상황 지켜보기',
                summary: '생성을 시작하면 진행 상황에서 씬 × 캐릭터 칸마다 완료, 생성 중, 대기, 오류가 보여요.',
                details: [
                    '대기열은 중간에 일시정지했다가 이어서 돌릴 수 있어요.',
                    '실패한 작업은 오류 목록에서 이유를 확인하고 모두 다시 시도할 수 있어요.',
                ],
                shortcutActionIds: ['global.generate', 'global.queuePause', 'production.toggleView', 'production.retryAllErrors'],
                actions: [
                    { label: '다수 모드 열기', action: { kind: 'dock-multi' }, shortcutActionId: 'zone.bottom' },
                ],
                keywords: ['대기열', '진행', '일시정지', '오류', '재시도', '생성'],
            },
            {
                id: 'batch-production-files',
                number: 5,
                title: '저장된 폴더에서 결과 고르기',
                summary: '결과는 <선택 폴더>/<씬 이름>/<읽기 쉬운 파일명>(PNG 또는 WebP)으로 저장돼요.',
                details: [
                    '폴더는 그 씬의 첫 이미지가 저장될 때 만들어져요.',
                    '앱에서 씬 이름을 바꾸면 저장 폴더도 함께 옮겨져요.',
                    '마음에 들지 않는 결과를 기록에서 제외해 두면 빼고 채우기가 그만큼 다시 만들어요.',
                ],
                shortcutActionIds: ['history.excludeResult'],
                actions: [
                    { label: '이미지 목록 보기', action: { kind: 'center-gallery', mode: 'images' } },
                    { label: '기록 열기', action: { kind: 'open-history' }, shortcutActionId: 'zone.side' },
                ],
                keywords: ['폴더', '저장', '경로', '파일명', '제외', '기록'],
            },
        ],
    },
    {
        id: 'smart-tools',
        goalIndex: 4,
        shortTitle: '부분 수정·업스케일',
        title: '뽑은 그림의 부분 수정 · 고해상도 업스케일 · 선화/표정 변환',
        subtitle: '스마트 툴 후가공',
        audience: '거의 마음에 드는 그림을 다시 뽑지 않고 다듬고 싶을 때',
        keywords: ['스마트 툴', '후가공', '인페인트', '업스케일', '선화', '표정', '모자이크', '배경 제거'],
        steps: [
            {
                id: 'smart-tools-open',
                number: 1,
                title: '그림을 작업대로 보내기',
                summary: '이미지 메뉴에서 스마트 툴로 보내기를 누르거나, 스마트 툴 화면의 작업대에 파일을 끌어다 놓아요.',
                details: [
                    '왼쪽 툴 목록은 Opus 무료, Anlas 과금, 로컬 처리, 외부 전송으로 나뉘어 있어 비용을 먼저 확인할 수 있어요.',
                    '원본 파일은 바뀌지 않고, 결과는 따로 저장돼요.',
                ],
                shortcutActionIds: ['gallery.contextMenu', 'tools.openImage'],
                actions: [
                    { label: '스마트 툴 열기', action: { kind: 'navigate', path: '/tools' } },
                    { label: '이미지 목록 보기', action: { kind: 'center-gallery', mode: 'images' } },
                ],
                keywords: ['열기', '보내기', '작업대', '비용', '무료', 'anlas'],
            },
            {
                id: 'smart-tools-fix',
                number: 2,
                title: '틀린 부분만 다시 그리기',
                summary: 'Inpainting에서 고칠 자리를 붓으로 칠하고 채울 내용을 적어요.',
                details: [
                    '손이나 눈처럼 작은 부분은 선택 영역 확대를 켜세요. 칠한 곳을 1MP로 키워 그린 뒤 원본에 합쳐요.',
                    '캔버스 확장은 그림 바깥쪽을 이어 그려요.',
                    '구도는 두고 전체를 다시 그리려면 Image to Image를 써요.',
                    '모자이크는 칠한 자리를 내 컴퓨터에서 바로 가려서 비용이 들지 않아요.',
                ],
                shortcutActionIds: ['tools.brushSmaller', 'tools.brushLarger', 'tools.clearMask'],
                actions: [
                    { label: '스마트 툴 열기', action: { kind: 'navigate', path: '/tools' } },
                ],
                keywords: ['인페인트', 'inpaint', '부분 수정', '붓', '마스크', '아웃페인트', '캔버스 확장', 'i2i', '모자이크'],
            },
            {
                id: 'smart-tools-upscale',
                number: 3,
                title: '크게 키우기',
                summary: '그대로 키우려면 업스케일, 세부 묘사까지 다시 다듬으려면 Enhance MAX를 골라요.',
                details: [
                    '업스케일은 가로·세로 2배로 키우고, 3MP 이하 이미지에서 쓸 수 있어요.',
                    'Enhance MAX는 V5 계열 모델로 3MP 크기를 목표로 다시 그려요.',
                    '두 툴 모두 Opus 무료 대상이 아니라 Anlas가 들어요.',
                ],
                tip: '큰 해상도로 여러 번 뽑기보다, 기본 해상도에서 고른 한 장만 키우는 쪽이 Anlas가 적게 들어요.',
                actions: [
                    { label: '스마트 툴 열기', action: { kind: 'navigate', path: '/tools' } },
                ],
                keywords: ['업스케일', 'upscale', 'enhance max', '고해상도', '키우기', 'anlas', '3mp'],
            },
            {
                id: 'smart-tools-transform',
                number: 4,
                title: '선화·색칠·표정으로 바꾸기',
                summary: '왼쪽 도구 목록에서 라인아트 추출, 스케치 변환, 색칠하기, 표정 변경, 이미지 정리를 골라요.',
                details: [
                    '표정 변경은 24종 표정과 6단계 강도를 지원하고, 무표정 그림에서 시작할 때 가장 자연스러워요.',
                    '이 다섯 가지는 Opus 구독에서 1,048,576픽셀 이하 이미지면 0 Anlas예요.',
                    'Pixel Snap은 픽셀 아트의 격자와 팔레트를 내 컴퓨터에서 정리해요.',
                ],
                actions: [
                    { label: '스마트 툴 열기', action: { kind: 'navigate', path: '/tools' } },
                ],
                keywords: ['선화', '라인아트', '스케치', '색칠', '표정', '이미지 정리', 'pixel snap', '무료', 'opus'],
            },
            {
                id: 'smart-tools-extract',
                number: 5,
                title: '배경 떼어 내기와 스타일 읽기',
                summary: '배경 제거는 투명한 결과 3종을 저장하고, 스타일 분석은 그림에서 작가·그림체 태그를 읽어요.',
                details: [
                    '배경 제거는 Blend, Masked, Generated를 모두 저장해요. Opus 구독이어도 Anlas가 들어요.',
                    '새로 뽑는 그림이라면 V5 모델·옵션의 투명 배경을 켜는 편이 간단해요.',
                    '스타일 분석은 이미지를 외부 서버(Hugging Face)로 보내므로 동의해야 실행돼요.',
                ],
                actions: [
                    { label: '스마트 툴 열기', action: { kind: 'navigate', path: '/tools' } },
                    { label: '투명 배경 옵션 열기', action: { kind: 'dock-single-step', step: 1, openSettings: true } },
                ],
                keywords: ['배경 제거', '투명', '누끼', '스타일 분석', '태그', '외부 전송', '화풍'],
            },
            {
                id: 'smart-tools-compare',
                number: 6,
                title: '원본과 비교하고 이어서 고치기',
                summary: '작업대에서 나란히, 결과, 원본을 바꿔 보고 괜찮으면 그 결과에 다음 툴을 이어서 써요.',
                details: [
                    '거쳐 온 길에서 이전 단계의 그림으로 돌아갈 수 있어요.',
                    '결과는 생성 정보와 함께 자동으로 저장돼요.',
                ],
                shortcutActionIds: ['tools.compareView', 'tools.saveImage'],
                actions: [
                    { label: '스마트 툴 열기', action: { kind: 'navigate', path: '/tools' } },
                ],
                keywords: ['비교', '원본', '거쳐 온 길', '되돌리기', '저장'],
            },
        ],
    },
    {
        id: 'style-lab-presets',
        goalIndex: 5,
        shortTitle: '화풍 실험·프리셋',
        title: '나만의 화풍 배합을 실험해 재사용 프리셋으로 굳히기',
        subtitle: '그림체 연구소 & 프리셋',
        audience: '작가 태그 배합을 감으로 고르지 않고 비교해서 정하고 싶을 때',
        keywords: ['화풍', '그림체', '연구소', '작가', '프리셋', '배합', '조합', '가중치'],
        steps: [
            {
                id: 'style-lab-presets-collect',
                number: 1,
                title: '작가를 모아 조합 만들기',
                summary: '1 작가 모으기에 작가 태그를 붙여 넣고, 2 조합 만들기에서 작가 수와 가중치 범위를 정해요.',
                details: [
                    '마음에 드는 그림이 있으면 이미지에서 뽑기로 메타데이터 속 작가 태그를 가져와요.',
                    '작가가 둘 이상 있어야 조합을 만들 수 있어요.',
                ],
                shortcutActionIds: ['lab.addOrGenerate', 'lab.openImage'],
                actions: [
                    { label: '그림체 연구소 열기', action: { kind: 'navigate', path: '/style-lab' } },
                ],
                keywords: ['작가', '조합', '가중치', '태그', '메타데이터'],
            },
            {
                id: 'style-lab-presets-sample',
                number: 2,
                title: '같은 조건으로 견본 뽑기',
                summary: '3 견본 뽑기에서 견본 프롬프트를 정하면 조합마다 한 장씩 뽑아요.',
                details: [
                    '프롬프트의 {조합} 자리에 각 조합의 작가 태그가 들어가요.',
                    '모든 조합이 같은 프롬프트와 시드를 써서 화풍 차이만 비교할 수 있어요.',
                ],
                actions: [
                    { label: '그림체 연구소 열기', action: { kind: 'navigate', path: '/style-lab' } },
                ],
                keywords: ['견본', '시드', '프롬프트', '비교'],
            },
            {
                id: 'style-lab-presets-duel',
                number: 3,
                title: '겨루고 키워서 좁히기',
                summary: '4 겨루기에서 두 장 중 나은 쪽을 고르면 순위가 쌓이고, 5 키우기가 상위 조합을 섞어 다음 세대를 만들어요.',
                details: [
                    '새 세대의 견본을 뽑아 다시 겨루면 취향에 맞는 배합으로 좁혀져요.',
                    '지키고 싶은 조합은 잠그거나 즐겨찾기에 담으세요. 자동 정리에서도 남아요.',
                ],
                shortcutActionIds: ['lab.undoDuel', 'lab.toggleLock', 'lab.toggleFavorite'],
                actions: [
                    { label: '그림체 연구소 열기', action: { kind: 'navigate', path: '/style-lab' } },
                ],
                keywords: ['겨루기', '순위', '세대', '잠금', '즐겨찾기'],
            },
            {
                id: 'style-lab-presets-save',
                number: 4,
                title: '고른 조합을 프리셋으로 저장하기',
                summary: '6 고르기에서 마음에 드는 조합을 프리셋으로 저장하면 그림체 폴더에 들어가요.',
                details: [
                    '프리셋 화면에서 프롬프트와 UC를 함께 다듬을 수 있어요.',
                    '쓰는 곳에서 이 프리셋을 연결한 씬과 캐릭터를 확인해요.',
                ],
                shortcutActionIds: ['lab.savePreset', 'lab.copyTags'],
                actions: [
                    { label: '프리셋 화면 열기', action: { kind: 'navigate', path: '/presets' } },
                ],
                keywords: ['프리셋', '저장', '그림체 폴더', '쓰는 곳', '재사용'],
            },
            {
                id: 'style-lab-presets-link',
                number: 5,
                title: '씬에 프리셋 연결하기',
                summary: '1 프롬프트에서 프리셋 연결을 누르면 태그를 복사하지 않고 프리셋 자체를 이어 붙여요.',
                details: [
                    '연결된 프리셋의 원본을 고치면 연결한 모든 씬에 새 내용이 반영돼요.',
                    '한 씬에서만 고치려면 이 씬에 풀기로 일반 태그로 바꿔요.',
                    '원본을 남기고 변형하려면 새 프리셋으로 저장(자동 교체)을 써요.',
                ],
                shortcutActionIds: ['editor.savePreset', 'editor.toggleFlowMode'],
                actions: [
                    { label: '1 프롬프트 열기', action: { kind: 'dock-single-step', step: 1 }, shortcutActionId: 'editor.step1' },
                ],
                keywords: ['프리셋 연결', '풀기', '원본 덮어쓰기', '씬', '화풍'],
            },
        ],
    },
    {
        id: 'metadata-backup',
        goalIndex: 6,
        shortTitle: '설정 복원·백업',
        title: '외부 NovelAI PNG 설정 복원 및 작업물 안전 백업·전송',
        subtitle: '메타데이터 & 데이터 허브',
        audience: '예전 그림의 설정을 되살리거나, 다른 기기로 옮기기 전에 백업할 때',
        keywords: ['메타데이터', 'png', '복원', '백업', '데이터', '전송', '동기화', '휴지통'],
        steps: [
            {
                id: 'metadata-backup-read',
                number: 1,
                title: 'PNG에 담긴 생성 정보 읽기',
                summary: '데이터 화면의 이미지 정보 읽기에 NovelAI PNG를 넣으면 프롬프트, UC, 시드, 옵션을 보여 줘요.',
                details: [
                    '한 번에 500장까지 읽고 결과를 JSON으로 내보낼 수 있어요.',
                    '메신저나 사이트를 거치며 생성 정보가 지워진 그림은 설정을 되살릴 수 없어요.',
                ],
                shortcutActionIds: ['data.openFile', 'data.export'],
                actions: [
                    { label: '이미지 정보 읽기 열기', action: { kind: 'navigate', path: '/data', section: 'info' } },
                ],
                keywords: ['메타데이터', '이미지 정보', 'png', '시드', '프롬프트', 'json'],
            },
            {
                id: 'metadata-backup-import',
                number: 2,
                title: '읽은 설정을 다시 쓰기',
                summary: 'PNG를 이미지 화면에 끌어다 놓으면 씬, 프리셋, 캐릭터 가운데 무엇으로 저장할지 물어봐요.',
                details: [
                    '생성 정보가 없는 그림도 고른 폴더에 사본으로 가져올 수 있어요. 원본 파일은 그대로예요.',
                    '이미 앱에 있는 그림은 기록의 이 설정으로 편집으로 바로 불러와요.',
                ],
                actions: [
                    { label: '이미지 목록 보기', action: { kind: 'center-gallery', mode: 'images' } },
                    { label: '기록 열기', action: { kind: 'open-history' }, shortcutActionId: 'zone.side' },
                ],
                keywords: ['가져오기', '끌어다 놓기', '씬으로 저장', '프리셋', '캐릭터', '복원', '폴더'],
            },
            {
                id: 'metadata-backup-backup',
                number: 3,
                title: '작업공간을 파일 하나로 백업하기',
                summary: '백업 · 복원에서 폴더, 씬, 프리셋, 캐릭터, 설정을 JSON 파일 하나로 내보내요.',
                details: [
                    'API 토큰과 R2 비밀 키는 백업에 들어가지 않아요. 복원한 다음 다시 입력해야 해요.',
                    '이미지 파일도 들어가지 않으니 저장 폴더는 따로 복사해 두세요.',
                    '생성 중이거나 대기열이 돌고 있으면 복원할 수 없어요.',
                ],
                actions: [
                    { label: '백업 · 복원 열기', action: { kind: 'navigate', path: '/data', section: 'backup' } },
                ],
                keywords: ['백업', '복원', 'json', '토큰', '내보내기'],
            },
            {
                id: 'metadata-backup-transfer',
                number: 4,
                title: '다른 기기나 클라우드로 보내기',
                summary: '기기 연결은 프리셋과 생성 설정을, R2 업로드는 이미지를 옮겨요.',
                details: [
                    '기기 연결은 같은 Wi-Fi에 있는 기기끼리 써요. 토큰, 이미지, 폴더 경로는 보내지 않아요.',
                    'R2 업로드는 내 Cloudflare R2 저장소를 연결해야 쓸 수 있어요.',
                ],
                actions: [
                    { label: '기기 연결 열기', action: { kind: 'navigate', path: '/data', section: 'sync' } },
                    { label: 'R2 업로드 열기', action: { kind: 'navigate', path: '/data', section: 'r2' } },
                ],
                keywords: ['기기 연결', '동기화', 'r2', '클라우드', '업로드', '전송', 'wi-fi'],
            },
            {
                id: 'metadata-backup-trash',
                number: 5,
                title: '지운 항목 되살리기',
                summary: '휴지통에서 지운 항목을 골라 원래 자리로 되돌려요.',
                details: [
                    '휴지통에는 30일 동안 보관돼요.',
                ],
                shortcutActionIds: ['data.restoreTrash', 'data.filterTrash'],
                actions: [
                    { label: '휴지통 열기', action: { kind: 'navigate', path: '/data', section: 'trash' } },
                ],
                keywords: ['휴지통', '삭제', '복원', '되돌리기', '30일'],
            },
        ],
    },
])

export const LAUNCH_WIKI_GLOSSARY: readonly WikiGlossaryItem[] = Object.freeze<WikiGlossaryItem[]>([
    {
        id: 'scene-vs-single',
        term: '씬(Scene) vs 단일 바로 생성',
        category: '작업 단위',
        summary: '씬은 설정과 결과를 함께 간직하는 작업 단위이고, 단일 바로 생성은 씬 없이 한 장씩 뽑는 방식이에요.',
        detail: '다시 뽑거나 캐릭터를 바꿔 가며 쓸 구성은 씬으로 만들고, 화풍이나 태그를 시험할 때는 단일 바로 생성을 써요. 씬 결과는 <선택 폴더>/<씬 이름>/<읽기 쉬운 파일명>에, 단일 결과는 <선택 폴더>/<읽기 쉬운 파일명>(PNG 또는 WebP)에 저장돼요.',
        shortcutActionId: 'images.single',
        keywords: ['씬', 'scene', '단일', '저장 경로', '폴더', '파일명'],
    },
    {
        id: 'pin-vs-scene-only',
        term: '공통 고정(Pin) vs 이 씬만',
        category: '작업 단위',
        summary: '공통은 여러 씬이 함께 쓰는 값이고, 이 씬만은 그 씬에만 저장되는 값이에요.',
        detail: '모델·옵션, 레퍼런스, 해상도마다 따로 고를 수 있어요. 공통을 켠 상태에서 값을 바꾸면 공통을 쓰는 다른 씬에도 함께 적용되니, 한 씬만 다르게 할 때는 먼저 이 씬만으로 바꾸세요. 단일 모드에서는 이 씬만 자리에 "단일 이미지만"이 보여요.',
        shortcutActionId: 'editor.toggleScope',
        keywords: ['공통', '핀', 'pin', '범위', '씬', '고정', '단일'],
    },
    {
        id: 'preset-link-vs-unpack',
        term: '프리셋 연결(Link) vs 풀어쓰기(Unpack)',
        category: '프롬프트 · 참조',
        summary: '연결은 프리셋 원본을 계속 따라가고, 풀어쓰기는 그 순간의 태그를 일반 글로 바꿔 넣어요.',
        detail: '원본을 고쳤을 때 모든 씬이 따라오길 바라면 연결로 둬요. 이 씬에서만 태그를 고치고 싶으면 풀어 써요. 풀어 쓴 태그에는 나중에 원본을 고쳐도 반영되지 않아요.',
        shortcutActionId: 'editor.savePreset',
        keywords: ['프리셋', 'preset', 'link', 'unpack', '연결', '풀기', '원본'],
    },
    {
        id: 'uc',
        term: 'UC (제외할 요소)',
        category: '프롬프트 · 참조',
        summary: 'Undesired Content의 줄임말로, 그림에 나오지 않게 할 것을 적는 칸이에요.',
        detail: '모델 UC 프리셋이 흔한 결함을 먼저 걸러 주니 직접 적는 칸에는 이번 그림에서 뺄 것만 적어요. 캐릭터마다 UC를 따로 둘 수도 있어요. V5 Full Medium은 내장 Heavy UC만 보내고 직접 적은 UC는 보내지 않아요.',
        shortcutActionId: 'editor.step2',
        keywords: ['uc', 'undesired content', '네거티브', '제외', 'heavy', '캐릭터'],
    },
    {
        id: 'vibe-strength-vs-information',
        term: 'Vibe 강도(Strength) vs 정보 추출량',
        category: '프롬프트 · 참조',
        summary: '강도는 참조를 얼마나 세게 반영할지, 정보 추출량은 참조에서 얼마나 많은 특징을 읽을지 정해요.',
        detail: '강도(Reference Strength)는 바꿔도 다시 인코딩하지 않아요. 정보 추출량(Information Extracted)은 처음 쓰는 값이면 새로 인코딩해서 1장에 2 Anlas가 들어요. 그래서 정보 추출량을 먼저 정하고 강도로 다듬는 순서가 좋아요. V4 계열에서만 쓰고 V5에는 없어요.',
        shortcutActionId: 'editor.step4',
        keywords: ['vibe', 'strength', 'information extracted', '강도', '분위기', '인코딩', '화풍', 'anlas'],
    },
    {
        id: 'precise-reference',
        term: '정밀 참조 (V5 vs V4.5 차이)',
        category: '프롬프트 · 참조',
        summary: `V5는 강도를 ${V5_STRENGTH_MAX}까지 올리고 의상도 따로 참조해요. V4.5는 충실도를 조절하고 인페인팅 중에도 쓸 수 있어요.`,
        detail: `V5는 강도 0~${V5_STRENGTH_MAX}, Outfit 참조와 같은 의상 우선을 지원하고 충실도 조절은 없어요. V4.5는 강도와 충실도가 각각 0~${V45_STRENGTH_MAX}이고 Outfit 참조가 없어요. 두 모델 모두 참조 1장마다 생성 이미지 한 장에 5 Anlas가 들어요. V5 Full Medium은 지원하지 않아요.`,
        shortcutActionId: 'editor.step4',
        keywords: ['정밀 참조', 'precise reference', 'outfit', '의상', 'fidelity', '충실도', '인페인트', '캐릭터', 'anlas'],
    },
    {
        id: 'opus-free-vs-anlas',
        term: 'Opus 무료 한도 & Anlas 과금 경계',
        category: '과금 · 저장',
        summary: `Opus 구독에서 ${OPUS_FREE_CONDITION}이면 기본 생성이 0 Anlas예요.`,
        detail: 'V5는 별도의 Opus 무료 한도 바가 남아 있을 때만 0 Anlas이고, 한도를 다 쓰면 Anlas로 계산해요. 정밀 참조(참조 1장마다 생성 이미지 한 장에 5 Anlas), Vibe 인코딩(1장에 2 Anlas), Vibe 4장 초과분은 무료 조건에서도 따로 들어요. 업스케일, Enhance MAX, 배경 제거도 Anlas를 써요.',
        shortcutActionId: 'editor.step5',
        keywords: ['opus', '무료', 'anlas', '과금', '비용', '한도', '해상도', '스텝', '업스케일'],
    },
])

/** Words that find the same help text. Typing any one of them searches for the whole group. */
const SYNONYM_GROUPS: readonly (readonly string[])[] = [
    ['무료', '공짜', '0 anlas'],
    ['anlas', '안라스', '과금', '비용', '요금'],
    ['opus', '오푸스'],
    ['화풍', '그림체', '스타일', 'style'],
    ['vibe', '바이브', '분위기 이식', '분위기'],
    ['시드', 'seed'],
    ['인페인트', '인페인팅', 'inpaint', 'inpainting', '부분 수정'],
    ['표정', '감정', 'emotion'],
    ['폴더', 'folder', '저장 경로', '경로'],
    ['백업', 'backup'],
    ['복원', '복구', 'restore'],
    ['투명', 'transparent', '배경 제거', '누끼'],
    ['다수', '대량', '양산', '배치', 'batch', '매트릭스', 'matrix'],
    ['단일', '한 장', 'single'],
    ['프리셋', 'preset'],
    ['캐릭터', '인물', 'character'],
    ['업스케일', '업스케일링', 'upscale', '고해상도'],
    ['모자이크', 'mosaic', '검열'],
    ['참조', '레퍼런스', 'reference'],
    ['의상', '옷', 'outfit'],
    ['선화', '라인아트', 'lineart'],
    ['uc', '네거티브', 'negative', '제외'],
    ['메타데이터', 'metadata', 'exif', '생성 정보', '이미지 정보'],
    ['씬', 'scene', '장면'],
    ['대기열', '큐', 'queue'],
    ['동기화', 'sync', '기기 연결'],
    ['휴지통', 'trash'],
]

function normalizeSearchText(text: string): string {
    return text.normalize('NFC').toLowerCase()
}

function variantsOf(token: string): readonly string[] {
    const variants = new Set([token])
    for (const group of SYNONYM_GROUPS) {
        if (group.includes(token)) group.forEach(word => variants.add(word))
    }
    return [...variants]
}

const haystack = (parts: readonly (string | undefined)[]): string => (
    normalizeSearchText(parts.filter(Boolean).join('\n'))
)

const PLAYBOOK_INDEX = LAUNCH_WIKI_PLAYBOOKS.map(playbook => ({
    playbook,
    text: haystack([playbook.shortTitle, playbook.title, playbook.subtitle, playbook.audience, ...playbook.keywords]),
    steps: playbook.steps.map(step => ({
        id: step.id,
        text: haystack([step.title, step.summary, ...step.details, step.tip, ...step.keywords]),
    })),
}))

const GLOSSARY_INDEX = LAUNCH_WIKI_GLOSSARY.map(item => ({
    item,
    text: haystack([item.term, item.category, item.summary, item.detail, ...item.keywords]),
}))

/**
 * Every typed word has to match. A step may borrow words from its playbook's heading as long as at least
 * one word is its own, so "다수 폴더" finds the folder step of the batch playbook. An empty query returns all.
 */
export function searchLaunchWiki(query: string): LaunchWikiSearchResult {
    const tokens = [...new Set(normalizeSearchText(query).split(/\s+/).filter(Boolean))]
    if (tokens.length === 0) {
        return {
            tokens,
            highlightTerms: [],
            playbooks: LAUNCH_WIKI_PLAYBOOKS,
            matchedStepIds: new Set(PLAYBOOK_INDEX.flatMap(entry => entry.steps.map(step => step.id))),
            glossary: LAUNCH_WIKI_GLOSSARY,
        }
    }

    const wanted = tokens.map(variantsOf)
    const hits = (text: string) => (variants: readonly string[]) => variants.some(word => text.includes(word))

    const playbooks: WikiPlaybook[] = []
    const matchedStepIds = new Set<string>()
    for (const entry of PLAYBOOK_INDEX) {
        const inHeading = hits(entry.text)
        const steps = entry.steps.filter(step => {
            const inStep = hits(step.text)
            return wanted.some(inStep) && wanted.every(variants => inStep(variants) || inHeading(variants))
        })
        steps.forEach(step => matchedStepIds.add(step.id))
        if (steps.length > 0 || wanted.every(inHeading)) playbooks.push(entry.playbook)
    }

    return {
        tokens,
        highlightTerms: [...new Set(wanted.flat())],
        playbooks,
        matchedStepIds,
        glossary: GLOSSARY_INDEX.filter(entry => wanted.every(hits(entry.text))).map(entry => entry.item),
    }
}
