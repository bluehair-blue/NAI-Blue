/**
 * Static default keymap catalog and fixed/reserved key tables (Decision 24 & 26).
 *
 * Dependencies: types.ts (pure domain).
 * Interacts with: conflicts.ts, shortcut-store.ts, useShortcuts.ts, Settings.tsx.
 * Why: one authoritative ActionId registry drives runtime matching, ShortcutBadge,
 * bottom shortcut legend, F1 guide text, and Settings shortcut list without drift.
 */

import type {
    ActionDefinition,
    ActionId,
    FixedShortcutDefinition,
    KeyChord,
    WorkbenchPageId,
    ZoneSlot,
} from './types'

export const CENTER_PAGER_BLOCKS: ReadonlySet<string> = new Set([
    'gallery',
    'history',
    'production',
    'lib-list',
    'lab-main',
    'data-main',
])

export const ZONE_SLOT_ACTION_ID: Readonly<Record<ZoneSlot, ActionId>> = Object.freeze({
    left: 'zone.left',
    main: 'zone.main',
    board: 'zone.board',
    edit: 'zone.edit',
    side: 'zone.side',
    bottom: 'zone.bottom',
})

type ActionRow = readonly [
    id: ActionId,
    defaultKey: KeyChord | null,
    defaultLabel: string,
    flags?: Partial<Pick<ActionDefinition, 'allowInInput' | 'allowRepeat' | 'precedence' | 'exclusiveGroup' | 'zoneSlot'>>,
]

const IN_INPUT = { allowInInput: true } as const
const REPEAT = { allowRepeat: true } as const

/**
 * Expands rows that share scope, page, block and block title. Every action is
 * customizable and its labelKey is `shortcuts.v2.` + the camel-cased id
 * (the `global.` prefix is dropped), so search locales by that name.
 */
function actionGroup(
    scope: ActionDefinition['scope'],
    page: ActionDefinition['page'],
    blockId: ActionDefinition['blockId'],
    blockTitle: string,
    defaultBlockTitle: string,
    rows: readonly ActionRow[],
): ActionDefinition[] {
    return rows.map(([id, defaultKey, defaultLabel, flags]) => ({
        id,
        scope,
        page,
        blockId,
        defaultKey,
        customizable: true,
        ...flags,
        labelKey: `shortcuts.v2.${id.replace(/^global\./, '').replace(/\.(\w)/g, (_, c: string) => c.toUpperCase())}`,
        defaultLabel,
        blockTitleKey: `shortcuts.v2.blocks.${blockTitle}`,
        defaultBlockTitle,
    }))
}

export const DEFAULT_ACTIONS: readonly ActionDefinition[] = Object.freeze([
    ...actionGroup('global', '*', '*', 'global', '공통', [
        ['global.toggleHintMode', 'Ctrl+/', '키 표기 방식 전환', IN_INPUT],
        ['global.generate', 'Ctrl+Enter', '생성 · 대기열 시작', IN_INPUT],
        ['global.queuePause', 'Ctrl+.', '대기열 일시정지', IN_INPUT],
        ['global.undoToast', 'Ctrl+Z', '알림 되돌리기', { allowInInput: false, precedence: 'fallback' }],
        ['global.help', 'F1', '진행 순서 안내', IN_INPUT],
    ]),
    ...actionGroup('zone-jump', '*', '*', 'zones', '블록 이동', [
        ['zone.left', 'Alt+A', '폴더 · 목록으로 이동', { zoneSlot: 'left', allowInInput: true }],
        ['zone.main', 'Alt+G', '가운데 블록으로 이동 (갤러리 · 본문)', { zoneSlot: 'main', allowInInput: true }],
        ['zone.board', 'Alt+X', '조합 보드로 이동', { zoneSlot: 'board', allowInInput: true }],
        ['zone.edit', 'Alt+C', '생성 도크 편집으로 이동', { zoneSlot: 'edit', allowInInput: true }],
        ['zone.side', 'Alt+S', '기록 · 옵션 · 상세 블록으로 이동', { zoneSlot: 'side', allowInInput: true }],
        ['zone.bottom', 'Alt+V', '다수 생성 모드 · 거쳐 온 길', { zoneSlot: 'bottom', allowInInput: true }],
    ]),
    ...actionGroup('block', '*', 'center-pager', 'pager', '가운데 목록 페이지', [
        ['pager.prev', 'Ctrl+ArrowLeft', '이전 페이지', { allowRepeat: true, allowInInput: false }],
        ['pager.next', 'Ctrl+ArrowRight', '다음 페이지', { allowRepeat: true, allowInInput: false }],
    ]),
    ...actionGroup('block', 'images', 'folders', 'folders', '폴더', [
        ['folders.add', 'Alt+Shift+N', '폴더 추가', IN_INPUT],
        ['folders.search', '/', '폴더 검색'],
    ]),
    ...actionGroup('global', 'images', '*', 'gallery', '이미지', [
        ['images.single', 'Alt+I', '단일 생성 모드로 전환', IN_INPUT],
    ]),
    ...actionGroup('block', 'images', 'gallery', 'gallery', '이미지', [
        ['gallery.newScene', 'Alt+N', '새 씬', IN_INPUT],
        ['gallery.toggleView', 'V', '그리드 · 리스트 전환'],
        ['gallery.toggleMode', 'I', '갤러리 목록 전환 (씬 · 이미지)'],
        ['gallery.selectMode', 'S', '씬 선택 모드', { exclusiveGroup: 'gallery:scenes' }],
        ['gallery.sortImage', 'S', '이미지 정렬 전환', { exclusiveGroup: 'gallery:images' }],
        ['gallery.selectAll', 'Ctrl+A', '현재 씬 전체 선택'],
        ['gallery.search', '/', '검색'],
        ['gallery.contextMenu', 'M', '이미지 메뉴 열기', { exclusiveGroup: 'gallery:images' }],
        ['gallery.prevFolder', 'PageUp', '이전 폴더', REPEAT],
        ['gallery.nextFolder', 'PageDown', '다음 폴더', REPEAT],
    ]),
    ...actionGroup('block', 'images', 'editor', 'editor', '편집', [
        ['editor.savePreset', 'Ctrl+S', '프리셋으로 저장', IN_INPUT],
        ['editor.toggleFlowMode', 'Alt+O', '글쓰기 · 순서 전환', IN_INPUT],
        ['editor.tokenDetails', 'Alt+T', '토큰 분해 보기', IN_INPUT],
        ['editor.enterSettings', 'Alt+M', '설정 상자 들어가기 · 나오기', IN_INPUT],
        ['editor.toggleScope', null, '공통 · 이 씬만 전환', IN_INPUT],
        ['editor.charPosition', 'Alt+P', '캐릭터 위치 고르기', IN_INPUT],
        ['editor.step1', 'Alt+1', '편집 1단계로 이동', IN_INPUT],
        ['editor.step2', 'Alt+2', '편집 2단계로 이동', IN_INPUT],
        ['editor.step3', 'Alt+3', '편집 3단계로 이동', IN_INPUT],
        ['editor.step4', 'Alt+4', '편집 4단계로 이동', IN_INPUT],
        ['editor.step5', 'Alt+5', '편집 5단계로 이동', IN_INPUT],
    ]),
    ...actionGroup('block', 'images', 'history', 'history', '기록', [
        ['history.toggleView', 'V', '한 장 · 전체 전환'],
        ['history.toggleScope', 'Q', '이 씬 · 대기열 결과 전환'],
        ['history.toggleZoom', 'Z', '원본 크기(1:1) 전환'],
        ['history.applySeed', 'S', '이 시드 적용'],
        ['history.excludeResult', 'X', '대기열 결과 제외 토글'],
        ['history.contextMenu', 'M', '이미지 메뉴 열기'],
    ]),
    ...actionGroup('block', 'images', 'production', 'production', '다수 생성', [
        ['production.toggleRules', 'F4', '실행 규칙 펼치기 · 접기'],
        ['production.editPair', 'F2', '조합 전용 값 편집'],
        ['production.toggleView', 'V', '캐릭터 연결 · 진행 상황 전환'],
        ['production.retryAllErrors', 'Shift+R', '오류 전체 재시도'],
    ]),
    ...actionGroup('block', 'presets', 'lib-folders', 'libFolders', '자료 폴더', [
        ['lib.newFolder', 'Alt+Shift+N', '폴더 추가', IN_INPUT],
        ['lib.renameFolder', 'F2', '폴더 이름 변경'],
    ]),
    ...actionGroup('block', 'presets', 'lib-list', 'libList', '프리셋 · 캐릭터 목록', [
        ['lib.newItem', 'Alt+N', '새 항목 추가', IN_INPUT],
        ['lib.search', '/', '찾기'],
        ['lib.toggleView', 'V', '목록 · 카드 전환'],
        ['lib.moveFolder', 'M', '폴더 옮기기'],
        ['lib.duplicate', 'Ctrl+D', '복제'],
        ['lib.delete', 'Delete', '삭제'],
        ['lib.import', 'Ctrl+I', '가져오기'],
        ['lib.export', 'Ctrl+E', '내보내기'],
    ]),
    ...actionGroup('block', 'tools', 'tool-stage', 'toolStage', '스마트 툴 작업대', [
        ['tools.openImage', 'Ctrl+O', '이미지 열기', IN_INPUT],
        ['tools.saveImage', 'Ctrl+S', '결과 저장', IN_INPUT],
        ['tools.compareView', 'C', '나란히 · 결과 · 원본 전환'],
        ['tools.brushSmaller', '[', '붓 크기 줄이기', REPEAT],
        ['tools.brushLarger', ']', '붓 크기 키우기', REPEAT],
        ['tools.clearMask', 'X', '마스크 칠 지우기'],
    ]),
    ...actionGroup('block', 'tools', 'tool-trail', 'toolTrail', '거쳐 온 길', [
        ['tools.deleteStep', 'Delete', '선택한 단계 삭제'],
    ]),
    ...actionGroup('block', 'stylelab', 'lab-main', 'labMain', '그림체 연구소 본문', [
        ['lab.addOrGenerate', 'N', '작가 추가 · 조합 생성'],
        ['lab.openImage', 'Ctrl+O', '이미지에서 뽑기'],
        ['lab.undoDuel', 'Ctrl+Z', '겨루기 되돌리기'],
        ['lab.toggleFavorite', 'Space', '즐겨찾기 토글'],
        ['lab.toggleLock', 'L', '잠금 토글'],
        ['lab.cycleFilter', 'F', '걸러 보기 전환'],
        ['lab.savePreset', 'Ctrl+S', '프리셋으로 저장'],
        ['lab.copyTags', 'Ctrl+C', '태그 복사'],
    ]),
    ...actionGroup('block', 'data', 'data-main', 'dataMain', '데이터 본문', [
        ['data.openFile', 'Ctrl+O', '파일 열기 · 복원'],
        ['data.export', 'Ctrl+E', '내보내기 · 백업'],
        ['data.copySummary', 'Ctrl+C', '요약 복사'],
        ['data.restoreTrash', 'R', '휴지통 항목 되살리기'],
        ['data.filterTrash', 'F', '종류별 걸러 보기'],
        ['data.newConnection', 'Alt+N', 'AI 접속 등록', IN_INPUT],
    ]),
    ...actionGroup('block', 'settings', 'set-main', 'setMain', '설정 본문', [
        ['settings.searchKeys', '/', '단축키 찾기'],
    ]),
])

export const ACTION_BY_ID: Readonly<Record<ActionId, ActionDefinition>> = Object.freeze(
    Object.fromEntries(DEFAULT_ACTIONS.map(action => [action.id, action])) as Record<ActionId, ActionDefinition>,
)

export const DEFAULT_KEYMAP: Readonly<Record<ActionId, KeyChord | null>> = Object.freeze(
    Object.fromEntries(DEFAULT_ACTIONS.map(action => [action.id, action.defaultKey])) as Record<ActionId, KeyChord | null>,
)

/** Fixed (non-customizable) shortcut families shown with a '고정' badge in Settings. */
export const FIXED_SHORTCUTS: readonly FixedShortcutDefinition[] = Object.freeze([
    {
        id: 'fixed.navTabs',
        page: '*',
        blockId: '*',
        displayKeys: ['Ctrl + 1~7'],
        labelKey: 'shortcuts.v2.fixedNavTabs',
        defaultLabel: '상단 화면 전환 (이미지 ~ 설정)',
        blockTitleKey: 'shortcuts.v2.blocks.global',
        defaultBlockTitle: '공통',
    },
    {
        id: 'fixed.navCycle',
        page: '*',
        blockId: '*',
        displayKeys: ['Ctrl + PgUp', 'Ctrl + PgDn'],
        labelKey: 'shortcuts.v2.fixedNavCycle',
        defaultLabel: '이전 · 다음 화면으로 이동',
        blockTitleKey: 'shortcuts.v2.blocks.global',
        defaultBlockTitle: '공통',
    },
    {
        id: 'fixed.basicNav',
        page: '*',
        blockId: '*',
        displayKeys: ['Tab', 'Shift + Tab', '↑ ↓ ← →', 'Enter', 'Esc'],
        labelKey: 'shortcuts.v2.fixedBasicNav',
        defaultLabel: '기본 포커스 탐색 · 확인 · 닫기',
        blockTitleKey: 'shortcuts.v2.blocks.global',
        defaultBlockTitle: '공통',
    },
    {
        id: 'fixed.galleryCount',
        page: 'images',
        blockId: 'gallery',
        displayKeys: ['0~9'],
        labelKey: 'shortcuts.v2.fixedGalleryCount',
        defaultLabel: '선택한 씬 장수 직접 입력',
        blockTitleKey: 'shortcuts.v2.blocks.gallery',
        defaultBlockTitle: '이미지',
    },
    {
        id: 'fixed.boardIndex',
        page: 'images',
        blockId: 'board',
        displayKeys: ['1~9', 'A~Z', 'Shift + A~Z'],
        labelKey: 'shortcuts.v2.fixedBoardIndex',
        defaultLabel: '조합 보드 빠른 행 선택',
        blockTitleKey: 'shortcuts.v2.blocks.board',
        defaultBlockTitle: '조합 보드',
    },
    {
        id: 'fixed.inputEditing',
        page: '*',
        blockId: 'input',
        displayKeys: ['Ctrl + A/C/V/X/Z/Y', 'Ctrl + ← →', 'Home', 'End'],
        labelKey: 'shortcuts.v2.fixedInputEditing',
        defaultLabel: '입력 칸 기본 편집 (입력 중 우선)',
        blockTitleKey: 'shortcuts.v2.blocks.input',
        defaultBlockTitle: '입력 칸',
    },
])

const GLOBAL_RESERVED_KEYS: ReadonlySet<KeyChord> = new Set([
    'Ctrl+1', 'Ctrl+2', 'Ctrl+3', 'Ctrl+4', 'Ctrl+5', 'Ctrl+6', 'Ctrl+7',
    'Ctrl+PageUp', 'Ctrl+PageDown',
    'Tab', 'Shift+Tab', 'Escape', 'Enter',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
])

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']
const LETTERS = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i))
const ALT_DIGITS = ['Alt+1', 'Alt+2', 'Alt+3', 'Alt+4', 'Alt+5', 'Alt+6', 'Alt+7', 'Alt+8', 'Alt+9']

const EDITOR_INPUT_RESERVED_KEYS: ReadonlySet<KeyChord> = new Set([
    'Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Y',
    'Ctrl+ArrowLeft', 'Ctrl+ArrowRight', 'Ctrl+Shift+ArrowLeft', 'Ctrl+Shift+ArrowRight',
    'Ctrl+Backspace', 'Ctrl+Delete', 'Ctrl+Home', 'Ctrl+End', 'Home', 'End',
])

const BLOCK_RESERVED_KEYS: Readonly<Record<string, ReadonlySet<KeyChord>>> = {
    gallery: new Set(DIGITS),
    board: new Set([
        ...DIGITS.slice(1),
        ...LETTERS,
        ...LETTERS.map(letter => `Shift+${letter}`),
    ]),
    editor: EDITOR_INPUT_RESERVED_KEYS,
    'lib-edit': EDITOR_INPUT_RESERVED_KEYS,
}

export function isReservedChordForAction(action: ActionDefinition, chord: KeyChord): boolean {
    if (GLOBAL_RESERVED_KEYS.has(chord)) return true
    if (action.scope === 'global' || action.scope === 'zone-jump') {
        if (ALT_DIGITS.includes(chord)) return true
        return false
    }
    const blockReserved = BLOCK_RESERVED_KEYS[action.blockId]
    return blockReserved ? blockReserved.has(chord) : false
}

export function isValidActionId(value: string): value is ActionId {
    return Object.prototype.hasOwnProperty.call(ACTION_BY_ID, value)
}

export const PAGE_LABELS: Readonly<Record<WorkbenchPageId | '*', { readonly key: string; readonly fallback: string }>> = Object.freeze({
    '*': { key: 'shortcuts.v2.pages.global', fallback: '공통' },
    images: { key: 'nav.images', fallback: '이미지' },
    presets: { key: 'nav.presets', fallback: '프리셋' },
    characters: { key: 'nav.characters', fallback: '캐릭터' },
    tools: { key: 'nav.workbenchTools', fallback: '스마트 툴' },
    stylelab: { key: 'nav.workbenchStyleLab', fallback: '그림체 연구소' },
    data: { key: 'nav.data', fallback: '데이터' },
    settings: { key: 'nav.settings', fallback: '설정' },
})
