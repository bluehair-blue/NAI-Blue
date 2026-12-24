import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import {
    Download,
    FolderOpen,
    Loader2,
    Monitor,
    Moon,
    RefreshCw,
    RotateCcw,
    Save,
    Sun,
} from 'lucide-react'
import '@/styles/data-settings.css'
import { ApiTokenSettingsCard } from '@/components/credentials/ApiTokenSettingsCard'
import { SettingsMenuBlock } from '@/components/settings/SettingsMenuBlock'
import { ShortcutEditorSection } from '@/components/settings/ShortcutEditorSection'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/use-toast'
import { MobileUnsupportedNotice } from '@/components/workbench/MobileUnsupportedNotice'
import { overflowNote, OverflowRow } from '@/components/workbench/OverflowRow'
import { PageFrame, PageMain, ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { DEFAULT_THEME_BRIGHTNESS, getThemeBaseColor } from '@/domain/theme/brightness'
import {
    buildDataSectionUrl,
    parseSettingsSection,
    SETTINGS_SECTIONS,
    type SettingsSectionId,
} from '@/domain/workbench/section-routes'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { runtimeCapabilities } from '@/platform/capabilities'
import { getNativeAppVersion } from '@/platform/native-app'
import { openNativeFileDialog } from '@/platform/native-file-dialog'
import { checkForNativeUpdate } from '@/platform/native-update'
import { isMobileRuntime } from '@/platform/runtime'
import { useAuthStore } from '@/stores/auth-store'
import { useSettingsStore } from '@/stores/settings-store'
import { SHORTCUT_HINT_MODES, useShortcutStore } from '@/stores/shortcut-store'
import { useThemeStore, type ThemeMode } from '@/stores/theme-store'
import { installPendingUpdate, setCurrentUpdateObject, useUpdateStore } from '@/stores/update-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

const LANGUAGES = [
    { code: 'ko', name: '한국어' },
    { code: 'en', name: 'English' },
    { code: 'ja', name: '日本語' },
] as const

const METADATA_MODES = [
    { value: 'embedded', label: '이미지에 포함', desc: '생성 프롬프트와 세팅을 이미지 파일 안에 함께 저장해요.' },
    { value: 'sidecar-only', label: '사이드카 파일만', desc: '이미지는 깨끗하게 두고 같은 이름의 JSON 파일로 남겨요.' },
    { value: 'strip-and-sidecar', label: '깨끗한 이미지 + 사이드카', desc: '이미지 메타데이터를 지우고 JSON 파일로 따로 보관해요.' },
    { value: 'strip-all', label: '깨끗한 이미지만', desc: '생성 정보를 남기지 않고 이미지만 저장해요.' },
] as const

function isAbsoluteFolderPath(value: string): boolean {
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/')
}

export default function Settings() {
    const { t, i18n } = useTranslation()
    const navigate = useNavigate()
    const { search } = useLocation()
    const [searchParams, setSearchParams] = useSearchParams()

    const lastSettingsSection = useWorkbenchShellStore(state => state.lastSettingsSection)
    const setLastSettingsSection = useWorkbenchShellStore(state => state.setLastSettingsSection)

    // Legacy deep-link redirect: `/settings?section=backup` moved to Data > 백업 · 복원.
    // Decision 26: on mobile, `?section=shortcuts` redirects to `general` while preserving desktop shortcut overrides.
    const rawSectionParam = searchParams.get('section')
    const parsedSection: SettingsSectionId = rawSectionParam
        ? parseSettingsSection(rawSectionParam)
        : lastSettingsSection
    useEffect(() => {
        if (rawSectionParam?.trim().toLowerCase() === 'backup') {
            navigate(buildDataSectionUrl('backup', search), { replace: true })
            return
        }
        if (isMobileRuntime && parsedSection === 'shortcuts') {
            const next = new URLSearchParams(searchParams)
            next.delete('section')
            setSearchParams(next, { replace: true })
            setLastSettingsSection('general')
        }
    }, [rawSectionParam, parsedSection, navigate, search, searchParams, setSearchParams, setLastSettingsSection])

    // URL `?section=` wins when explicit; otherwise remember the user's last visited Settings section across tab switches.
    const activeSection: SettingsSectionId = isMobileRuntime && parsedSection === 'shortcuts'
        ? 'general'
        : parsedSection

    useEffect(() => {
        setLastSettingsSection(activeSection)
    }, [activeSection, setLastSettingsSection])

    const visibleSections = isMobileRuntime
        ? SETTINGS_SECTIONS.filter(item => item.id !== 'shortcuts')
        : SETTINGS_SECTIONS

    const selectSection = useCallback((nextSection: SettingsSectionId) => {
        setLastSettingsSection(nextSection)
        const next = new URLSearchParams(searchParams)
        if (nextSection === 'general') next.delete('section')
        else next.set('section', nextSection)
        setSearchParams(next, { replace: true })
    }, [searchParams, setSearchParams, setLastSettingsSection])

    const {
        theme,
        resolvedTheme,
        lightBrightness,
        darkBrightness,
        setTheme,
        setActiveBrightness,
        resetBrightness,
    } = useThemeStore()
    const activeBrightness = resolvedTheme === 'dark' ? darkBrightness : lightBrightness
    const activeBaseColor = getThemeBaseColor(resolvedTheme, activeBrightness)

    const {
        savePath,
        useAbsolutePath,
        sceneSavePath,
        useAbsoluteScenePath,
        styleLabSavePath,
        useAbsoluteStyleLabPath,
        toolsSavePath,
        useAbsoluteToolsPath,
        autoSave,
        imageFormat,
        metadataMode,
        promptFontSize,
        useStreaming,
        generationDelay,
        remoteTagAutocompleteEnabled,
        mobileKeepScreenOn,
        setSavePath,
        setSceneSavePath,
        setStyleLabSavePath,
        setToolsSavePath,
        setAutoSave,
        setImageFormat,
        setMetadataMode,
        setPromptFontSize,
        setUseStreaming,
        setGenerationDelay,
        setRemoteTagAutocompleteEnabled,
        setMobileKeepScreenOn,
    } = useSettingsStore()

    const {
        overrides: shortcutOverrides,
        hintMode,
        setHintMode,
    } = useShortcutStore()

    const token1 = useAuthStore(state => state.token)
    const token2 = useAuthStore(state => state.token2)
    const accountConnected = Boolean(token1 || token2)

    const [localSavePath, setLocalSavePath] = useState(savePath)
    const [localSaveAbs, setLocalSaveAbs] = useState(useAbsolutePath)
    const [localScenePath, setLocalScenePath] = useState(sceneSavePath)
    const [localSceneAbs, setLocalSceneAbs] = useState(useAbsoluteScenePath)
    const [localStylePath, setLocalStylePath] = useState(styleLabSavePath)
    const [localStyleAbs, setLocalStyleAbs] = useState(useAbsoluteStyleLabPath)
    const [localToolsPath, setLocalToolsPath] = useState(toolsSavePath)
    const [localToolsAbs, setLocalToolsAbs] = useState(useAbsoluteToolsPath)

    const [appVersion, setAppVersion] = useState('')
    const [isCheckingUpdate, setIsCheckingUpdate] = useState(false)
    const { pendingUpdate, isDownloading, downloadProgress, setPendingUpdate, setIsDownloading, setDownloadProgress } = useUpdateStore()

    useEffect(() => {
        setLocalSavePath(savePath)
        setLocalSaveAbs(useAbsolutePath)
    }, [savePath, useAbsolutePath])

    useEffect(() => {
        setLocalScenePath(sceneSavePath)
        setLocalSceneAbs(useAbsoluteScenePath)
    }, [sceneSavePath, useAbsoluteScenePath])

    useEffect(() => {
        setLocalStylePath(styleLabSavePath)
        setLocalStyleAbs(useAbsoluteStyleLabPath)
    }, [styleLabSavePath, useAbsoluteStyleLabPath])

    useEffect(() => {
        setLocalToolsPath(toolsSavePath)
        setLocalToolsAbs(useAbsoluteToolsPath)
    }, [toolsSavePath, useAbsoluteToolsPath])

    useEffect(() => {
        getNativeAppVersion().then(setAppVersion).catch(() => setAppVersion('dev'))
    }, [])

    const mainBlockRef = useRef<HTMLElement | null>(null)
    const mainBodyRef = useRef<HTMLDivElement | null>(null)

    const focusMain = useCallback(() => {
        mainBodyRef.current?.focus()
    }, [])

    const currentSectionMeta = SETTINGS_SECTIONS.find(s => s.id === activeSection) ?? SETTINGS_SECTIONS[0]

    useFocusZone({
        id: 'set-main',
        title: currentSectionMeta.label,
        slot: 'main',
        page: 'settings',
        home: true,
        ref: mainBlockRef,
        onFocus: focusMain,
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('set-menu', false)
            return true
        },
    })

    const modifiedShortcutCount = Object.keys(shortcutOverrides).length
    const headStatus = activeSection === 'account'
        ? (accountConnected ? t('settingsPage.accountConnected', '연결됨') : t('settingsPage.accountMissing', '미등록'))
        : activeSection === 'shortcuts' && modifiedShortcutCount > 0
            ? t('settingsPage.shortcutsModified', '바꾼 키 {{count}}개', { count: modifiedShortcutCount })
            : null
    const footNote = activeSection === 'account'
        ? t('settingsPage.api.backupExclusionNote', '토큰은 백업과 기기 연결에 담기지 않아요. 새 기기에서는 다시 등록해 주세요.')
        : activeSection === 'storage'
            ? t('settingsPage.storageSaveHint', '폴더 경로는 저장 버튼을 눌러야 적용되고, 나머지는 바꾸면 바로 저장돼요.')
            : t('settingsPage.instantSave', '바꾸면 바로 저장돼요.')

    const handleLanguageChange = (code: string) => {
        void i18n.changeLanguage(code)
        try {
            localStorage.setItem('i18nextLng', code)
        } catch {
            // Ignore storage restrictions.
        }
    }

    const handleCheckUpdate = async () => {
        if (isCheckingUpdate) return
        setIsCheckingUpdate(true)
        try {
            const update = await checkForNativeUpdate()
            if (update) {
                setCurrentUpdateObject(update)
                setPendingUpdate({
                    version: update.version,
                    downloadedAt: Date.now(),
                })
                toast({
                    title: t('settingsPage.update.available', '새 버전 {{version}}이 있어요', { version: update.version }),
                    variant: 'success',
                })
            } else {
                toast({ title: t('settingsPage.update.upToDate', '최신 버전이에요') })
            }
        } catch {
            toast({
                title: t('settingsPage.update.checkFailed', '업데이트를 확인하지 못했어요'),
                variant: 'destructive',
            })
        } finally {
            setIsCheckingUpdate(false)
        }
    }

    const handleInstallUpdate = async () => {
        if (!pendingUpdate || isDownloading) return
        setIsDownloading(true)
        setDownloadProgress(0)
        try {
            await installPendingUpdate()
        } catch {
            setIsDownloading(false)
            toast({
                title: t('settingsPage.update.installFailed', '업데이트를 설치하지 못했어요'),
                variant: 'destructive',
            })
        }
    }

    const browseAndApplyPath = async (
        title: string,
        setter: (value: string, isAbs: boolean) => void | Promise<void>,
        setLocal: (value: string) => void,
        setAbs: (isAbs: boolean) => void,
    ) => {
        if (!runtimeCapabilities.absoluteOutputPath.supported) return
        try {
            const selected = await openNativeFileDialog({ directory: true, multiple: false, title })
            if (selected && typeof selected === 'string') {
                setLocal(selected)
                setAbs(true)
                await setter(selected, true)
                toast({ title: t('settingsPage.saved', '저장했어요'), variant: 'success' })
            }
        } catch {
            toast({ title: t('common.error', '저장하지 못했습니다.'), variant: 'destructive' })
        }
    }

    const saveTypedPath = async (
        rawValue: string,
        isAbs: boolean,
        setter: (value: string, abs: boolean) => void | Promise<void>,
    ) => {
        const trimmed = rawValue.trim()
        if (!trimmed) return
        const resolvedAbs = isMobileRuntime ? false : (isAbs || isAbsoluteFolderPath(trimmed))
        try {
            await setter(trimmed, resolvedAbs)
            toast({ title: t('settingsPage.saved', '저장했어요'), variant: 'success' })
        } catch {
            toast({ title: t('common.error', '저장하지 못했습니다.'), variant: 'destructive' })
        }
    }

    const resetPath = async (
        defaultRel: string,
        setter: (value: string, abs: boolean) => void | Promise<void>,
        setLocal: (value: string) => void,
        setAbs: (isAbs: boolean) => void,
    ) => {
        setLocal(defaultRel)
        setAbs(false)
        try {
            await setter(defaultRel, false)
            toast({ title: t('settingsPage.saved', '저장했어요'), variant: 'success' })
        } catch {
            toast({ title: t('common.error', '저장하지 못했습니다.'), variant: 'destructive' })
        }
    }

    const renderPathRow = (options: {
        id: string
        label: string
        value: string
        isAbs: boolean
        defaultRel: string
        onChange: (value: string, isAbs: boolean) => void
        onCommit: (value: string, isAbs: boolean) => Promise<void>
        onReset: () => Promise<void>
        onBrowse: () => Promise<void>
    }) => (
        <div key={options.id} className="nb-ds-field">
            <div className="nb-ds-field-label">
                <label htmlFor={`path-${options.id}`}>{options.label}</label>
                <span className="nb-ds-note">
                    {options.isAbs ? t('settingsPage.save.absolutePath', '직접 지정한 폴더') : `Pictures/${options.value}`}
                </span>
            </div>
            <div className="flex flex-wrap gap-2">
                <Input
                    id={`path-${options.id}`}
                    value={options.value}
                    onChange={event => {
                        const next = event.target.value
                        options.onChange(next, isMobileRuntime ? false : isAbsoluteFolderPath(next))
                    }}
                    className="min-w-[200px] flex-1"
                    spellCheck={false}
                />
                {runtimeCapabilities.absoluteOutputPath.supported && (
                    <Button type="button" variant="outline" onClick={() => void options.onBrowse()}>
                        <FolderOpen className="h-4 w-4" aria-hidden="true" />
                        {t('settingsPage.save.browse', '찾아보기')}
                    </Button>
                )}
                <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void options.onCommit(options.value, options.isAbs)}
                >
                    <Save className="h-4 w-4" aria-hidden="true" />
                    {t('common.save', '저장')}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    title={t('settingsPage.save.resetDefault', '기본 위치로')}
                    onClick={() => void options.onReset()}
                >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                </Button>
            </div>
        </div>
    )

    return (
        <PageFrame columns={2}>
            <SettingsMenuBlock
                section={activeSection}
                accountConnected={accountConnected}
                modifiedShortcutCount={modifiedShortcutCount}
                onSelectSection={selectSection}
            />

            <PageMain blockId="set-main" elementRef={mainBlockRef} light>
                <div className="nb-ds-mobile-tabs" role="tablist" aria-label={t('settingsPage.menuAria', '설정 섹션')}>
                    {visibleSections.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={item.id === activeSection}
                            data-current={item.id === activeSection ? 'true' : undefined}
                            className="nb-ds-mobile-tab"
                            onClick={() => selectSection(item.id)}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>

                <header className="nb-ds-head">
                    <ZoneHead title={currentSectionMeta.label} zoneId="set-main" slot="main" />
                    <OverflowRow label={currentSectionMeta.label}>
                        {headStatus && overflowNote(headStatus)}
                    </OverflowRow>
                </header>

                <div ref={mainBodyRef} tabIndex={-1} className="nb-ds-body">
                    {activeSection === 'general' && (
                        <div className="nb-ds-form" data-testid="settings-section-general">
                            <section className="nb-ds-sect">
                                <div className="nb-ds-field">
                                    <span className="nb-ds-field-label">{t('settingsPage.language.title', '언어')}</span>
                                    <div className="nb-ds-choice" role="radiogroup" aria-label={t('settingsPage.language.title', '언어')}>
                                        {LANGUAGES.map(lang => {
                                            const current = i18n.language.startsWith(lang.code)
                                            return (
                                                <button
                                                    key={lang.code}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={current}
                                                    data-current={current ? 'true' : undefined}
                                                    className="nb-ds-choice-btn"
                                                    onClick={() => handleLanguageChange(lang.code)}
                                                >
                                                    {lang.name}
                                                </button>
                                            )
                                        })}
                                    </div>
                                </div>
                            </section>

                            <section className="nb-ds-sect">
                                <h3 className="nb-ds-sect-title">{t('settingsPage.generation.title', '생성')}</h3>

                                <div className="nb-ds-row nb-ds-toggle-row">
                                    <div>
                                        <div className="nb-ds-field-label">
                                            {t('settingsPage.generation.streaming', '만드는 중인 그림 미리 보기 (Streaming)')}
                                        </div>
                                        <p className="nb-ds-note">
                                            {t('settingsPage.generation.streamingDesc', '만드는 과정을 실시간으로 보여줘요. 이미지 기반 생성에서는 쓰지 않아요.')}
                                        </p>
                                    </div>
                                    <Switch
                                        className="shrink-0"
                                        checked={useStreaming}
                                        onChange={event => setUseStreaming(event.target.checked)}
                                        aria-label={t('settingsPage.generation.streaming', '만드는 중인 그림 미리 보기 (Streaming)')}
                                    />
                                </div>

                                <div className="nb-ds-field">
                                    <div className="nb-ds-field-label">
                                        <span>{t('settingsPage.generation.delay', '요청 사이 기본 대기')}</span>
                                        <span className="tabular-nums text-xs text-muted-foreground">{generationDelay} ms</span>
                                    </div>
                                    <Slider
                                        value={[generationDelay]}
                                        min={0}
                                        max={5000}
                                        step={100}
                                        onValueChange={([val]) => setGenerationDelay(val)}
                                        aria-label={t('settingsPage.generation.delay', '요청 사이 기본 대기')}
                                    />
                                    <p className="nb-ds-note">
                                        {t(
                                            'settingsPage.generation.delayPriorityNote',
                                            '다수 생성과 그림체 연구소에서는 그 화면에서 정한 대기를 먼저 써요.',
                                        )}
                                    </p>
                                </div>

                                <div className="nb-ds-row nb-ds-toggle-row">
                                    <div>
                                        <div className="nb-ds-field-label">
                                            {t('settingsPage.generation.remoteTagAutocomplete', '원격 태그 자동 완성 (NovelAI suggest-tags)')}
                                        </div>
                                        <p className="nb-ds-note">
                                            {t('settingsPage.generation.remoteTagAutocompleteDesc', '입력할 때 NovelAI 서버의 연관 태그도 불러와요. 끄면 내장 목록만 써요.')}
                                        </p>
                                    </div>
                                    <Switch
                                        className="shrink-0"
                                        checked={remoteTagAutocompleteEnabled}
                                        onChange={event => setRemoteTagAutocompleteEnabled(event.target.checked)}
                                        aria-label={t('settingsPage.generation.remoteTagAutocomplete', '원격 태그 자동 완성')}
                                    />
                                </div>

                                {isMobileRuntime && (
                                    <div className="nb-ds-row nb-ds-toggle-row" data-testid="settings-mobile-keep-screen-on">
                                        <div>
                                            <div className="nb-ds-field-label">
                                                {t('settingsPage.generation.mobileKeepScreenOn', '생성 중 화면 켜짐 유지')}
                                            </div>
                                            <p className="nb-ds-note">
                                                {t(
                                                    'settingsPage.generation.mobileKeepScreenOnDesc',
                                                    '이미지를 만드는 동안에만 화면이 꺼지지 않게 해요.',
                                                )}
                                            </p>
                                        </div>
                                        <Switch
                                            className="shrink-0"
                                            checked={mobileKeepScreenOn}
                                            onChange={event => setMobileKeepScreenOn(event.target.checked)}
                                            aria-label={t('settingsPage.generation.mobileKeepScreenOn', '생성 중 화면 켜짐 유지')}
                                        />
                                    </div>
                                )}
                            </section>

                            <section className="nb-ds-sect">
                                <h3 className="nb-ds-sect-title">{t('settingsPage.app.title', '앱')}</h3>
                                <div className="nb-ds-row">
                                    <div>
                                        <div className="nb-ds-field-label">NAI Blue {appVersion || 'dev'}</div>
                                        {pendingUpdate && (
                                            <p className="nb-ds-note">
                                                {t('settingsPage.update.ready', '새 버전 {{version}}을 설치할 수 있어요.', { version: pendingUpdate.version })}
                                            </p>
                                        )}
                                    </div>
                                    {!isMobileRuntime && (
                                        <div className="flex flex-wrap gap-2">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                disabled={isCheckingUpdate}
                                                onClick={() => void handleCheckUpdate()}
                                            >
                                                {isCheckingUpdate
                                                    ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                                    : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                                                {t('settingsPage.update.check', '업데이트 확인')}
                                            </Button>
                                            {pendingUpdate && (
                                                <Button
                                                    type="button"
                                                    disabled={isDownloading}
                                                    onClick={() => void handleInstallUpdate()}
                                                >
                                                    <Download className="h-4 w-4" aria-hidden="true" />
                                                    {isDownloading
                                                        ? `${Math.round(downloadProgress)}%`
                                                        : t('settingsPage.update.install', '지금 설치')}
                                                </Button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </section>
                        </div>
                    )}

                    {activeSection === 'display' && (
                        <div className="nb-ds-form" data-testid="settings-section-display">
                            <section className="nb-ds-sect">
                                <div className="nb-ds-field">
                                    <span className="nb-ds-field-label">{t('settingsPage.appearance.theme', '테마')}</span>
                                    <div className="nb-ds-choice" role="radiogroup" aria-label={t('settingsPage.appearance.theme', '테마')}>
                                        {([
                                            ['dark', '어둡게', Moon],
                                            ['light', '밝게', Sun],
                                            ['system', '시스템', Monitor],
                                        ] as const).map(([mode, label, Icon]) => {
                                            const current = theme === mode
                                            return (
                                                <button
                                                    key={mode}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={current}
                                                    data-current={current ? 'true' : undefined}
                                                    className="nb-ds-choice-btn"
                                                    onClick={() => setTheme(mode as ThemeMode)}
                                                >
                                                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                                                    <span>{label}</span>
                                                </button>
                                            )
                                        })}
                                    </div>
                                </div>

                                <div className="nb-brightness-track" data-testid="theme-brightness-control">
                                    <div className="nb-ds-row">
                                        <div className="flex items-center gap-2.5">
                                            <span
                                                className="nb-brightness-swatch"
                                                style={{ background: `oklch(${activeBaseColor.l} ${activeBaseColor.c} ${activeBaseColor.h})` }}
                                                aria-hidden="true"
                                            />
                                            <div>
                                                <div className="nb-ds-field-label">
                                                    {resolvedTheme === 'dark'
                                                        ? t('settingsPage.appearance.darkBrightness', '어두운 테마 밝기 (L)')
                                                        : t('settingsPage.appearance.lightBrightness', '밝은 테마 밝기 (L)')}
                                                </div>
                                                <p className="nb-ds-note">
                                                    {t('settingsPage.appearance.brightnessDesc', '어두운 테마와 밝은 테마의 밝기를 따로 기억해요.')}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <span className="tabular-nums text-xs text-muted-foreground">
                                                {Math.round(activeBrightness)}%
                                            </span>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                disabled={Math.abs(activeBrightness - DEFAULT_THEME_BRIGHTNESS) < 0.5}
                                                onClick={() => resetBrightness()}
                                            >
                                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                                {t('common.reset', '기본값')}
                                            </Button>
                                        </div>
                                    </div>
                                    <Slider
                                        value={[activeBrightness]}
                                        min={0}
                                        max={100}
                                        step={1}
                                        onValueChange={([val]) => setActiveBrightness(val)}
                                        aria-label={t('settingsPage.appearance.brightnessSlider', '테마 밝기')}
                                    />
                                </div>
                            </section>

                            <section className="nb-ds-sect">
                                <div className="nb-ds-field">
                                    <div className="nb-ds-field-label">
                                        <span>{t('settingsPage.appearance.promptFontSize', '프롬프트 글자 크기')}</span>
                                        <span className="tabular-nums text-xs text-muted-foreground">{promptFontSize} px</span>
                                    </div>
                                    <Slider
                                        value={[promptFontSize]}
                                        min={12}
                                        max={24}
                                        step={1}
                                        onValueChange={([val]) => setPromptFontSize(val)}
                                        aria-label={t('settingsPage.appearance.promptFontSize', '프롬프트 글자 크기')}
                                    />
                                </div>
                                <div className="nb-ds-field">
                                    <span className="nb-ds-field-label">{t('settingsPage.appearance.preview', '미리 보기')}</span>
                                    <textarea
                                        className="nb-prompt-preview"
                                        readOnly
                                        rows={2}
                                        tabIndex={-1}
                                        value="masterpiece, very aesthetic, 1girl, silver hair, reading book, warm window light"
                                        aria-label={t('settingsPage.appearance.preview', '미리 보기')}
                                    />
                                </div>
                            </section>

                            <section className="nb-ds-sect">
                                <h3 className="nb-ds-sect-title">{t('settingsPage.appearance.shortcutHints', '단축키 표기')}</h3>
                                <div className="nb-ds-choice" role="radiogroup" aria-label={t('settingsPage.appearance.shortcutHints', '단축키 표기')}>
                                    {SHORTCUT_HINT_MODES.map(mode => {
                                        const current = hintMode === mode.id
                                        return (
                                            <button
                                                key={mode.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={current}
                                                data-current={current ? 'true' : undefined}
                                                className="nb-ds-choice-btn"
                                                onClick={() => setHintMode(mode.id)}
                                            >
                                                {t(mode.labelKey, mode.fallback)}
                                            </button>
                                        )
                                    })}
                                </div>
                                <p className="nb-ds-note">
                                    {t(
                                        'settingsPage.appearance.shortcutHintsDesc',
                                        '화면 맨 아래 오른쪽이나 Ctrl+/로도 바꿀 수 있어요.',
                                    )}
                                </p>
                            </section>
                        </div>
                    )}

                    {activeSection === 'account' && (
                        <div className="nb-ds-form" data-testid="settings-section-account">
                            <section className="nb-ds-sect">
                                <ApiTokenSettingsCard />
                            </section>
                        </div>
                    )}

                    {activeSection === 'storage' && (
                        <div className="nb-ds-form" data-testid="settings-section-storage">
                            {!runtimeCapabilities.absoluteOutputPath.supported && (
                                <MobileUnsupportedNotice
                                    title={isMobileRuntime
                                        ? t('settingsPage.save.mobilePathTitle', '모바일에서는 앱 기본 저장 폴더를 써요')
                                        : t('settingsPage.save.nonDesktopPathTitle', '이 실행 환경에서는 임의의 로컬 폴더를 지정할 수 없어요')}
                                    reason={isMobileRuntime
                                        ? t('settingsPage.save.mobilePathReason', '모바일 OS의 저장소 정책상 임의의 절대 폴더 경로를 직접 지정할 수 없어요.')
                                        : t('settingsPage.save.nonDesktopPathReason', '데스크톱 앱이 아닌 브라우저 환경에서는 운영체제의 임의 절대 경로에 직접 쓸 수 없어요.')}
                                    alternative={t('settingsPage.save.mobilePathAlt', 'Pictures 하위 폴더 이름만 정해 저장하거나 데스크톱 앱에서 절대 경로를 지정해 주세요.')}
                                />
                            )}

                            <section className="nb-ds-sect">
                                <h3 className="nb-ds-sect-title">{t('settingsPage.save.foldersTitle', '폴더')}</h3>
                                {renderPathRow({
                                    id: 'output',
                                    label: t('settingsPage.save.outputFolder', '기본 출력'),
                                    value: localSavePath,
                                    isAbs: localSaveAbs,
                                    defaultRel: 'NAI_Blue_Output',
                                    onChange: (val, abs) => { setLocalSavePath(val); setLocalSaveAbs(abs) },
                                    onCommit: (val, abs) => saveTypedPath(val, abs, setSavePath),
                                    onReset: () => resetPath('NAI_Blue_Output', setSavePath, setLocalSavePath, setLocalSaveAbs),
                                    onBrowse: () => browseAndApplyPath(t('settingsPage.save.selectFolder', '기본 출력 폴더 선택'), setSavePath, setLocalSavePath, setLocalSaveAbs),
                                })}
                                {renderPathRow({
                                    id: 'scenes',
                                    label: t('settingsPage.save.scenesFolder', '씬'),
                                    value: localScenePath,
                                    isAbs: localSceneAbs,
                                    defaultRel: 'NAI_Blue_Scenes',
                                    onChange: (val, abs) => { setLocalScenePath(val); setLocalSceneAbs(abs) },
                                    onCommit: (val, abs) => saveTypedPath(val, abs, setSceneSavePath),
                                    onReset: () => resetPath('NAI_Blue_Scenes', setSceneSavePath, setLocalScenePath, setLocalSceneAbs),
                                    onBrowse: () => browseAndApplyPath(t('settingsPage.save.selectSceneFolder', '씬 폴더 선택'), setSceneSavePath, setLocalScenePath, setLocalSceneAbs),
                                })}
                                {renderPathRow({
                                    id: 'style',
                                    label: t('settingsPage.save.styleLabFolder', '그림체 연구소'),
                                    value: localStylePath,
                                    isAbs: localStyleAbs,
                                    defaultRel: 'NAI_Blue_StyleLab',
                                    onChange: (val, abs) => { setLocalStylePath(val); setLocalStyleAbs(abs) },
                                    onCommit: (val, abs) => saveTypedPath(val, abs, setStyleLabSavePath),
                                    onReset: () => resetPath('NAI_Blue_StyleLab', setStyleLabSavePath, setLocalStylePath, setLocalStyleAbs),
                                    onBrowse: () => browseAndApplyPath(t('settingsPage.save.selectStyleLabFolder', '그림체 연구소 폴더 선택'), setStyleLabSavePath, setLocalStylePath, setLocalStyleAbs),
                                })}
                                {renderPathRow({
                                    id: 'tools',
                                    label: t('settingsPage.save.toolsFolder', '스마트 툴'),
                                    value: localToolsPath,
                                    isAbs: localToolsAbs,
                                    defaultRel: 'NAI_Blue_Tools',
                                    onChange: (val, abs) => { setLocalToolsPath(val); setLocalToolsAbs(abs) },
                                    onCommit: (val, abs) => saveTypedPath(val, abs, setToolsSavePath),
                                    onReset: () => resetPath('NAI_Blue_Tools', setToolsSavePath, setLocalToolsPath, setLocalToolsAbs),
                                    onBrowse: () => browseAndApplyPath(t('settingsPage.save.selectToolsFolder', '스마트 툴 폴더 선택'), setToolsSavePath, setLocalToolsPath, setLocalToolsAbs),
                                })}
                            </section>

                            <section className="nb-ds-sect">
                                <h3 className="nb-ds-sect-title">{t('settingsPage.save.filesTitle', '파일')}</h3>

                                <div className="nb-ds-row nb-ds-toggle-row">
                                    <div>
                                        <div className="nb-ds-field-label">{t('settingsPage.save.autoSave', '자동 저장')}</div>
                                        <p className="nb-ds-note">
                                            {t('settingsPage.save.autoSaveDesc', '이미지가 만들어지면 위 폴더에 바로 저장해요.')}
                                        </p>
                                    </div>
                                    <Switch
                                        className="shrink-0"
                                        checked={autoSave}
                                        onChange={event => setAutoSave(event.target.checked)}
                                        aria-label={t('settingsPage.save.autoSave', '자동 저장')}
                                    />
                                </div>

                                <div className="nb-ds-pair">
                                    <div className="nb-ds-field">
                                        <span className="nb-ds-field-label">{t('settingsPage.save.imageFormat', '이미지 형식')}</span>
                                        <Select
                                            value={imageFormat}
                                            onValueChange={value => setImageFormat(value as 'png' | 'webp')}
                                        >
                                            <SelectTrigger aria-label={t('settingsPage.save.imageFormat', '이미지 형식')}>
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="png">PNG</SelectItem>
                                                <SelectItem value="webp">WebP</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>

                                    <div className="nb-ds-field">
                                        <span className="nb-ds-field-label">{t('settingsPage.save.metadataMode', '생성 정보 (메타데이터)')}</span>
                                        <Select
                                            value={metadataMode}
                                            onValueChange={value => setMetadataMode(value as typeof metadataMode)}
                                        >
                                            <SelectTrigger aria-label={t('settingsPage.save.metadataMode', '생성 정보 (메타데이터)')}>
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {METADATA_MODES.map(mode => (
                                                    <SelectItem key={mode.value} value={mode.value}>
                                                        {mode.label}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                </div>

                                <p className="nb-ds-note">
                                    {METADATA_MODES.find(m => m.value === metadataMode)?.desc}
                                </p>
                            </section>
                        </div>
                    )}

                    {!isMobileRuntime && activeSection === 'shortcuts' && <ShortcutEditorSection />}

                    <p className="nb-ds-foot-note">{footNote}</p>
                </div>
            </PageMain>
        </PageFrame>
    )
}
