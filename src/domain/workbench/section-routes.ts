/**
 * Canonical section IDs, query-param parsing, and deep-link builders for
 * Phase 11 Data (`/data?section=...`) and Settings (`/settings?section=...`).
 *
 * Pure domain helpers: URL search params are the single source of truth so
 * deep-links from Phase 12 diagnostics, top-bar wallet, and legacy route redirects
 * never fight local component state.
 */

export type DataSectionId =
    | 'info'
    | 'trash'
    | 'r2'
    | 'backup'
    | 'sync'
    | 'agents'
    | 'logs'

export type SettingsSectionId =
    | 'general'
    | 'display'
    | 'account'
    | 'storage'
    | 'shortcuts'

export const DEFAULT_DATA_SECTION: DataSectionId = 'trash'
export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = 'general'

export const DATA_SECTIONS: readonly {
    readonly id: DataSectionId
    readonly label: string
    readonly group: '이미지' | '보관' | '연결' | '점검'
}[] = Object.freeze([
    { id: 'info', label: '이미지 정보 읽기', group: '이미지' },
    { id: 'trash', label: '휴지통', group: '이미지' },
    { id: 'r2', label: 'R2 업로드', group: '이미지' },
    { id: 'backup', label: '백업 · 복원', group: '보관' },
    { id: 'sync', label: '기기 연결', group: '연결' },
    { id: 'agents', label: 'AI 접속', group: '연결' },
    { id: 'logs', label: '진단 기록', group: '점검' },
])

export const SETTINGS_SECTIONS: readonly {
    readonly id: SettingsSectionId
    readonly label: string
}[] = Object.freeze([
    { id: 'general', label: '일반' },
    { id: 'display', label: '화면' },
    { id: 'account', label: 'NovelAI 계정' },
    { id: 'storage', label: '저장 위치' },
    { id: 'shortcuts', label: '단축키' },
])

const DATA_SECTION_ALIASES: Readonly<Record<string, DataSectionId>> = Object.freeze({
    info: 'info',
    metadata: 'info',
    trash: 'trash',
    r2: 'r2',
    backup: 'backup',
    restore: 'backup',
    sync: 'sync',
    lan: 'sync',
    agents: 'agents',
    agent: 'agents',
    mcp: 'agents',
    logs: 'logs',
    diagnostics: 'logs',
})

const SETTINGS_SECTION_ALIASES: Readonly<Record<string, SettingsSectionId>> = Object.freeze({
    general: 'general',
    display: 'display',
    appearance: 'display',
    look: 'display',
    theme: 'display',
    account: 'account',
    token: 'account',
    api: 'account',
    storage: 'storage',
    paths: 'storage',
    shortcuts: 'shortcuts',
    keys: 'shortcuts',
    keymap: 'shortcuts',
})

export function parseDataSection(raw: string | null | undefined): DataSectionId {
    if (!raw) return DEFAULT_DATA_SECTION
    const normalized = raw.trim().toLowerCase()
    return DATA_SECTION_ALIASES[normalized] ?? DEFAULT_DATA_SECTION
}

export function parseSettingsSection(raw: string | null | undefined): SettingsSectionId {
    if (!raw) return DEFAULT_SETTINGS_SECTION
    const normalized = raw.trim().toLowerCase()
    return SETTINGS_SECTION_ALIASES[normalized] ?? DEFAULT_SETTINGS_SECTION
}

function buildSectionUrl(
    basePath: string,
    section: string,
    defaultSection: string,
    currentSearch?: string,
): string {
    const params = new URLSearchParams(currentSearch ?? '')
    const next = new URLSearchParams()
    const backend = params.get('backend')
    if (backend) next.set('backend', backend)
    if (section !== defaultSection) next.set('section', section)
    const qs = next.toString()
    return qs ? `${basePath}?${qs}` : basePath
}

export function buildDataSectionUrl(section: DataSectionId, currentSearch?: string): string {
    return buildSectionUrl('/data', section, DEFAULT_DATA_SECTION, currentSearch)
}

export function buildSettingsSectionUrl(section: SettingsSectionId, currentSearch?: string): string {
    return buildSectionUrl('/settings', section, DEFAULT_SETTINGS_SECTION, currentSearch)
}
