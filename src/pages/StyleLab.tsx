import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, ChevronRight, Info, Play, Sparkles, Square } from 'lucide-react'
import '@/styles/style-lab.css'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import {
    STYLE_LAB_STEPS,
    buildComboDisplayNumbers,
    hasComboSample,
    totalComboBattles,
    type DuelVoteValue,
    type StyleLabStepId,
} from '@/domain/style-lab/workbench-workflow'
import { styleCombinationIdentity } from '@/domain/style-lab'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { MobileFloatingRemote, type MobileRemoteAction } from '@/components/mobile/MobileFloatingRemote'
import { LabDetailBlock } from '@/components/style-lab/LabDetailBlock'
import { LabMainBlock } from '@/components/style-lab/LabMainBlock'
import { LabMenuBlock } from '@/components/style-lab/LabMenuBlock'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import { useStyleLabWorkbenchRuntime } from '@/hooks/useStyleLabWorkbenchRuntime'
import { DEFAULT_STYLE_LAB_ARTISTS, formatWeightedPromptTags, type WeightedPromptTag } from '@/lib/style-lab'
import { createSampleSettingsSnapshotFromWorkbench } from '@/lib/style-lab/sample-settings-snapshot'
import { toast } from '@/lib/toast'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { getSafeErrorGuidance } from '@/services/diagnostics/error-registry'
import { captureCurrentStyleEvaluationContext } from '@/services/style-lab/capture-evaluation-context'
import { extractArtistsFromImageFiles } from '@/services/style-lab/extract-artists-from-files'
import { saveStyleCombinationAsPreset } from '@/services/style-lab/save-style-preset'
import {
    selectActiveCredentialsAreOpus,
    selectV5OpusAllowanceAvailable,
    useAuthStore,
} from '@/stores/auth-store'
import { useStyleLabStore, type StyleCombination } from '@/stores/style-lab-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

function makeMockPreviewSvg(label: string, tagsText: string, seed: number): string {
    const hue = Math.abs(seed * 137) % 360
    const hue2 = (hue + 52) % 360
    const safeTitle = label.replace(/[<>&"]/g, '')
    const safeTags = tagsText.slice(0, 44).replace(/[<>&"]/g, '')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="640" viewBox="0 0 512 640"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="oklch(0.34 0.12 ${hue})"/><stop offset="100%" stop-color="oklch(0.22 0.09 ${hue2})"/></linearGradient></defs><rect width="512" height="640" fill="url(#g)"/><circle cx="256" cy="240" r="126" fill="oklch(0.72 0.15 ${hue})" fill-opacity="0.30"/><circle cx="220" cy="210" r="66" fill="oklch(0.82 0.14 ${hue2})" fill-opacity="0.36"/><rect x="24" y="486" width="464" height="126" rx="14" fill="oklch(0.14 0.02 250 / 0.80)"/><text x="44" y="532" fill="oklch(0.96 0.01 250)" font-family="sans-serif" font-size="24" font-weight="700">${safeTitle}</text><text x="44" y="566" fill="oklch(0.82 0.05 245)" font-family="sans-serif" font-size="14">${safeTags}</text><text x="44" y="594" fill="oklch(0.70 0.09 245)" font-family="monospace" font-size="13">seed ${seed}</text></svg>`
    const bytes = new TextEncoder().encode(svg)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i])
    return `data:image/svg+xml;base64,${btoa(bin)}`
}

function seedMockStyleLabIfEmpty(): void {
    const store = useStyleLabStore.getState()
    if (store.combinations.length > 0) return
    const isDefaultArtistsOnly = store.artists.length === DEFAULT_STYLE_LAB_ARTISTS.length
        && store.artists.every((artist, idx) => artist === DEFAULT_STYLE_LAB_ARTISTS[idx])
    if (!isDefaultArtistsOnly && store.artists.length > 0) return

    const mockArtists = 'abcdefghijkl'.split('').map(letter => `artist_${letter}`)
    const samplePicks: readonly (readonly number[])[] = [
        [0, 3, 10],
        [2, 3],
        [0, 1, 5],
        [6, 10],
        [1, 7],
        [4, 9],
        [8, 11, 2],
        [5, 6],
    ]
    const baseTime = Date.now() - 80_000
    const sampleSettings = createSampleSettingsSnapshotFromWorkbench(
        useWorkbenchDataStore.getState().state,
        '{조합}, 1girl, upper body, looking at viewer, simple background',
    )
    const sharedCtx = captureCurrentStyleEvaluationContext([9000], baseTime, sampleSettings)

    const seeded: StyleCombination[] = samplePicks.map((picks, index) => {
        const tags: WeightedPromptTag[] = picks.map((artistIdx, order) => ({
            tag: mockArtists[artistIdx],
            artist: mockArtists[artistIdx],
            kind: 'artist',
            weight: Math.round((1.2 - order * 0.2) * 10) / 10,
        }))
        const identity = styleCombinationIdentity(tags)
        const sampled = index < 6
        const seed = 9000 + index * 37
        const wins = sampled ? Math.max(0, 5 - index) : 0
        const losses = sampled ? Math.min(index, 4) : 0
        const ties = sampled ? index % 2 : 0
        const battles = wins + losses + ties
        const elo = sampled ? 1200 + (4 - index) * 16 : 1200
        const tagsText = formatWeightedPromptTags(tags)
        return {
            id: `mock-lab-${index + 1}`,
            tags,
            ...identity,
            lifecycle: sampled ? 'eligible' : 'draft',
            elo,
            legacyElo: elo,
            wins,
            losses,
            ties,
            battles,
            legacyBattles: battles,
            favorite: index === 0,
            legacyFavorite: index === 0,
            locked: false,
            note: index === 0 ? '선이 가늘고 색이 맑음' : '',
            generation: 0,
            createdAt: baseTime + index * 1000,
            updatedAt: baseTime + index * 1000,
            ...(sampled
                ? {
                    previewThumbnail: makeMockPreviewSvg(`조합 ${index + 1}`, tagsText, seed),
                    previewSeed: seed,
                    previewContextId: sharedCtx.id,
                    previewPrompt: `${tagsText}, 1girl, upper body, looking at viewer, simple background`,
                }
                : {}),
        }
    })

    useStyleLabStore.setState(prev => ({
        artists: mockArtists,
        combinations: seeded,
        settings: {
            ...prev.settings,
            minTags: 2,
            maxTags: 3,
            minWeight: 0.8,
            maxWeight: 1.2,
            randomBatchCount: 4,
            promptTemplate: '{조합}, 1girl, upper body, looking at viewer, simple background',
            previewDelayMs: 2000,
            evolutionParentCount: 4,
            evolutionChildrenCount: 4,
            mutationRate: 0.2,
        },
    }))
}

function isNarrowViewport(): boolean {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia === 'function') {
        return window.matchMedia('(max-width: 900px)').matches
    }
    return window.innerWidth <= 900
}

export default function StyleLab() {
    const backend = useWorkbenchBackend()
    const isMockMode = backend.mode === 'mock'
    const { runtime, snapshot } = useStyleLabWorkbenchRuntime()
    const [mobileDetailOpen, setMobileDetailOpen] = useState(false)
    const [hasMoreStepsRight, setHasMoreStepsRight] = useState(false)
    const mobileStepsRef = useRef<HTMLDivElement | null>(null)

    const mountLeftPane = useWorkbenchShellStore(state => state.mountLeftPane)
    const mountSidePane = useWorkbenchShellStore(state => state.mountSidePane)

    const artists = useStyleLabStore(state => state.artists)
    const combinations = useStyleLabStore(state => state.combinations)
    const evolutionLogs = useStyleLabStore(state => state.evolutionLogs)
    const settings = useStyleLabStore(state => state.settings)
    const addArtists = useStyleLabStore(state => state.addArtists)
    const removeArtist = useStyleLabStore(state => state.removeArtist)
    const updateSettings = useStyleLabStore(state => state.updateSettings)
    const generateRandomCombinations = useStyleLabStore(state => state.generateRandomCombinations)
    const removeCombination = useStyleLabStore(state => state.removeCombination)
    const restoreCombinations = useStyleLabStore(state => state.restoreCombinations)
    const updateCombinationTagWeight = useStyleLabStore(state => state.updateCombinationTagWeight)
    const toggleFavorite = useStyleLabStore(state => state.toggleFavorite)
    const toggleLock = useStyleLabStore(state => state.toggleLock)
    const updateNote = useStyleLabStore(state => state.updateNote)
    const evolve = useStyleLabStore(state => state.evolve)
    const cleanupRemovable = useStyleLabStore(state => state.cleanupRemovable)

    // Subscribe to shared workbench settings & auth tier so Anlas preview updates reactively.
    const sharedSettings = useWorkbenchDataStore(state => state.state.shared)
    const activeOpus = useAuthStore(selectActiveCredentialsAreOpus)
    const v5OpusAvailable = useAuthStore(selectV5OpusAllowanceAvailable)

    useLayoutEffect(() => {
        const unmountLeft = mountLeftPane()
        const unmountSide = mountSidePane()
        return () => {
            unmountLeft()
            unmountSide()
        }
    }, [mountLeftPane, mountSidePane])

    useEffect(() => {
        if (isMockMode) {
            seedMockStyleLabIfEmpty()
        } else if (useStyleLabStore.getState().combinations.length === 0 && runtime.getSnapshot().step === 'duel') {
            // Start first-time users at Step 1 (작가 모으기) instead of an empty Duel arena.
            runtime.setStep('artists')
        }
        return () => {
            runtime.dismissPendingConsent()
        }
    }, [isMockMode, runtime])

    useEffect(() => {
        return runtime.subscribeNotices(notice => {
            toast({
                title: notice.title,
                description: notice.description,
                variant: notice.variant,
                undoLabel: notice.undoLabel,
                onUndo: notice.onUndo,
            })
        })
    }, [runtime])

    const displayNumbers = useMemo(() => buildComboDisplayNumbers(combinations), [combinations])

    const selectedCombo = useMemo(
        () => combinations.find(c => c.id === snapshot.selectedComboId) ?? combinations[0] ?? null,
        [combinations, snapshot.selectedComboId],
    )

    const closeMobileDetail = useCallback(() => {
        setMobileDetailOpen(false)
        workbenchFocusRegistry.goToZone('lab-main', false)
    }, [])

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
        const mql = window.matchMedia('(max-width: 900px)')
        const onChange = (event: MediaQueryListEvent) => {
            if (!event.matches) setMobileDetailOpen(false)
        }
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
    }, [])

    // Register mobile combo detail sheet with Android Back LIFO stack.
    useEffect(() => {
        if (!mobileDetailOpen) return
        return mobileBackStack.push({
            id: 'style-lab-detail-sheet',
            kind: 'sheet',
            onClose: () => {
                setMobileDetailOpen(false)
                workbenchFocusRegistry.goToZone('lab-main', false)
            },
        })
    }, [mobileDetailOpen])

    // Register guide overlay with Android Back LIFO stack.
    useEffect(() => {
        if (!snapshot.helpOpen) return
        return mobileBackStack.push({
            id: 'style-lab-guide-overlay',
            kind: 'overlay',
            onClose: () => {
                runtime.closeHelp()
            },
        })
    }, [snapshot.helpOpen, runtime])

    useEffect(() => {
        const el = mobileStepsRef.current
        if (!el) return
        const updateCue = () => {
            setHasMoreStepsRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 8)
        }
        updateCue()
        el.addEventListener('scroll', updateCue, { passive: true })
        window.addEventListener('resize', updateCue)
        return () => {
            el.removeEventListener('scroll', updateCue)
            window.removeEventListener('resize', updateCue)
        }
    }, [snapshot.step])

    const handleSelectCombo = useCallback((id: string | null) => {
        runtime.selectCombo(id)
    }, [runtime])

    const handleOpenComboDetail = useCallback((id: string) => {
        runtime.selectCombo(id)
        if (isNarrowViewport()) {
            setMobileDetailOpen(true)
        }
    }, [runtime])

    const handleSelectStep = useCallback((nextStep: StyleLabStepId) => {
        runtime.setStep(nextStep)
        setMobileDetailOpen(false)
    }, [runtime])

    const sampleEstimate = useMemo(
        () => runtime.estimateSampleRun(isMockMode),
        [runtime, isMockMode, combinations, settings.promptTemplate, sharedSettings, activeOpus, v5OpusAvailable],
    )

    const stepMeta = useMemo<Readonly<Record<StyleLabStepId, string>>>(() => {
        const unsampledCount = combinations.filter(c => !hasComboSample(c)).length
        const totalVotes = Math.round(combinations.reduce((sum, c) => sum + totalComboBattles(c), 0) / 2)
        const currentGen = combinations.reduce((max, c) => Math.max(max, c.generation), 0) + 1
        const favCount = combinations.filter(c => c.favorite).length
        return {
            artists: `${artists.length}명`,
            combos: `${combinations.length}개`,
            sample: unsampledCount > 0 ? `${unsampledCount}개 남음` : '',
            duel: totalVotes > 0 ? `${totalVotes}판` : '',
            evolve: `${currentGen}세대`,
            pick: favCount > 0 ? `★ ${favCount}` : '',
            stats: '',
        }
    }, [artists.length, combinations])

    const handleAddArtists = useCallback((rawText: string) => {
        const beforeCount = useStyleLabStore.getState().artists.length
        addArtists(rawText)
        const added = Math.max(0, useStyleLabStore.getState().artists.length - beforeCount)
        if (added > 0) {
            toast({ title: `작가 ${added}명을 더했어요` })
        } else {
            toast({ title: '새로 추가할 작가가 없어요 (이미 목록에 있거나 비어 있음)' })
        }
        return added
    }, [addArtists])

    const handleRemoveArtist = useCallback((artist: string, _index: number) => {
        removeArtist(artist)
        toast({
            title: `'${artist}'을(를) 목록에서 뺐어요`,
            undoLabel: '되돌리기',
            onUndo: () => { addArtists(artist) },
        })
    }, [removeArtist, addArtists])

    const handleExtractImages = useCallback(async (files: readonly File[]) => {
        const result = await extractArtistsFromImageFiles(files)
        if (result.extractedArtists.length === 0) {
            toast({
                title: result.failedFiles > 0
                    ? `이미지를 읽지 못했어요 (${result.failedFiles}개 실패)`
                    : '이미지 긍정 프롬프트에서 작가 태그를 찾지 못했어요',
                variant: result.failedFiles > 0 ? 'destructive' : 'default',
            })
            return
        }
        const beforeCount = useStyleLabStore.getState().artists.length
        addArtists(result.extractedArtists.join('\n'))
        const added = Math.max(0, useStyleLabStore.getState().artists.length - beforeCount)
        toast({
            title: added > 0
                ? `이미지 ${result.processedFiles}장에서 작가 ${added}명을 더했어요`
                : `추출한 작가 ${result.extractedArtists.length}명이 이미 목록에 있어요`,
            description: result.failedFiles > 0 ? `읽지 못한 파일 ${result.failedFiles}개는 건너뛰었어요.` : undefined,
            variant: added > 0 ? 'success' : 'default',
        })
    }, [addArtists])

    const handleGenerateRandom = useCallback(() => {
        if (useStyleLabStore.getState().artists.length < 2) {
            toast({ title: '작가가 둘 이상 있어야 조합을 만들 수 있어요' })
            return
        }
        const created = generateRandomCombinations()
        if (created > 0) {
            const first = useStyleLabStore.getState().combinations[0]
            if (first) runtime.selectCombo(first.id)
            toast({ title: `조합 ${created}개를 만들었어요 · 견본을 뽑아야 겨룰 수 있어요` })
        } else {
            toast({ title: '새로운 조합을 만들지 못했어요 (중복이거나 작가 수가 부족해요)' })
        }
    }, [generateRandomCombinations, runtime])

    const handleToggleSampling = useCallback(() => {
        void runtime.requestToggleSampling(isMockMode)
    }, [runtime, isMockMode])

    const handleVoteDuel = useCallback((value: DuelVoteValue) => {
        runtime.voteDuel(value, isMockMode)
    }, [runtime, isMockMode])

    const handleUndoDuel = useCallback(() => {
        if (!runtime.undoLastDuel()) {
            toast({ title: '되돌릴 판이 없어요' })
        }
    }, [runtime])

    const handleEvolve = useCallback(() => {
        const createdIds = evolve()
        if (createdIds.length === 0) {
            toast({ title: '겨뤄 본 조합이 둘 이상 있어야 키울 수 있어요' })
            return
        }
        runtime.selectCombo(createdIds[0])
        const nextGen = useStyleLabStore.getState().combinations.reduce((m, c) => Math.max(m, c.generation), 0) + 1
        toast({
            title: `${nextGen}세대 조합 ${createdIds.length}개를 만들었어요 · 견본을 뽑고 다시 겨뤄요`,
            variant: 'success',
        })
    }, [evolve, runtime])

    const handleUpdateWeight = useCallback((comboId: string, tagIndex: number, weight: number) => {
        const res = updateCombinationTagWeight(comboId, tagIndex, weight)
        if (res === 'locked') {
            toast({ title: '잠근 조합은 가중치를 고칠 수 없어요' })
        } else if (res === 'busy') {
            toast({ title: '견본을 뽑는 중에는 가중치를 고칠 수 없어요' })
        } else if (res === 'duplicate') {
            toast({ title: '이미 같은 구성의 조합이 있어요', variant: 'destructive' })
        }
    }, [updateCombinationTagWeight])

    const handleSavePreset = useCallback((combo: StyleCombination) => {
        const num = displayNumbers.get(combo.id) ?? 1
        void saveStyleCombinationAsPreset({ combo, displayNumber: num, isMockMode })
            .then(record => {
                toast({
                    title: `프리셋 '${record.name}'로 저장했어요`,
                    description: `프리셋 화면의 '${record.folder}' 폴더에서 씬에 연결할 수 있어요.`,
                    variant: 'success',
                })
            })
            .catch(err => {
                const { guidance } = getSafeErrorGuidance(err, { operation: 'style-lab.save-preset', category: 'persistence' })
                toast({
                    title: '프리셋 저장에 실패했어요',
                    description: guidance.cause,
                    variant: 'destructive',
                })
            })
    }, [displayNumbers, isMockMode])

    const handleCopyTags = useCallback((combo: StyleCombination) => {
        const text = formatWeightedPromptTags(combo.tags)
        if (!text) return
        void navigator.clipboard?.writeText(text)
            .then(() => { toast({ title: '태그를 복사했어요' }) })
            .catch(() => { toast({ title: '클립보드 복사에 실패했어요', variant: 'destructive' }) })
    }, [])

    const handleDeleteCombo = useCallback((combo: StyleCombination) => {
        if (combo.locked) {
            toast({ title: '잠근 조합은 지워지지 않아요' })
            return
        }
        if (combo.isPreviewing) {
            toast({ title: '견본을 뽑는 중인 조합은 지울 수 없어요' })
            return
        }
        const currentList = useStyleLabStore.getState().combinations
        const index = currentList.findIndex(c => c.id === combo.id)
        if (index < 0) return
        removeCombination(combo.id)
        runtime.clearDuelHistory()
        const num = displayNumbers.get(combo.id)
        toast({
            title: num ? `조합 ${num}을(를) 지웠어요` : '조합 1개를 지웠어요',
            undoLabel: '되돌리기',
            onUndo: () => {
                restoreCombinations([{ combo, index }])
                runtime.selectCombo(combo.id)
            },
        })
    }, [displayNumbers, removeCombination, restoreCombinations, runtime])

    const handleRunCleanup = useCallback((minBattles: number, eloBelow: number) => {
        const removed = cleanupRemovable(minBattles, eloBelow)
        if (removed.length === 0) {
            toast({ title: '정리할 조합이 없어요 (잠금 · 즐겨찾기 · 생성 중 조합은 남겨요)' })
            return
        }
        runtime.clearDuelHistory()
        toast({
            title: `조합 ${removed.length}개를 정리했어요`,
            undoLabel: '되돌리기',
            onUndo: () => { restoreCombinations(removed) },
        })
    }, [cleanupRemovable, restoreCombinations, runtime])

    const consent = snapshot.pendingConsent
    const selectedDisplayNumber = selectedCombo ? (displayNumbers.get(selectedCombo.id) ?? null) : null

    const remoteBlocks = useMemo<readonly MobileRemoteAction[]>(() => STYLE_LAB_STEPS.map(item => ({
        id: item.id,
        label: item.number ? `${item.number} ${item.label}` : item.label,
        active: !mobileDetailOpen && snapshot.step === item.id,
        onTrigger: () => handleSelectStep(item.id),
    })), [mobileDetailOpen, snapshot.step, handleSelectStep])

    const remoteActions = useMemo<readonly MobileRemoteAction[]>(() => [
        {
            id: 'detail',
            label: selectedDisplayNumber ? `조합 ${selectedDisplayNumber} 상세` : '조합 상세',
            icon: <Info className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobileDetailOpen,
            disabled: !selectedCombo,
            onTrigger: () => setMobileDetailOpen(prev => !prev),
        },
        {
            id: 'random',
            label: '랜덤 조합',
            icon: <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />,
            disabled: artists.length < 2,
            onTrigger: () => {
                setMobileDetailOpen(false)
                handleGenerateRandom()
            },
        },
        {
            id: 'sample',
            label: snapshot.sampling ? '견본 멈추기' : '견본 뽑기',
            icon: snapshot.sampling
                ? <Square className="h-4 w-4 shrink-0" aria-hidden="true" />
                : <Play className="h-4 w-4 shrink-0" aria-hidden="true" />,
            disabled: combinations.length === 0,
            onTrigger: () => {
                setMobileDetailOpen(false)
                handleToggleSampling()
            },
        },
        {
            id: 'save-preset',
            label: '프리셋 저장',
            icon: <BookmarkPlus className="h-4 w-4 shrink-0" aria-hidden="true" />,
            disabled: !selectedCombo,
            onTrigger: () => {
                if (selectedCombo) handleSavePreset(selectedCombo)
            },
        },
    ], [
        selectedDisplayNumber,
        mobileDetailOpen,
        selectedCombo,
        artists.length,
        handleGenerateRandom,
        snapshot.sampling,
        combinations.length,
        handleToggleSampling,
        handleSavePreset,
    ])

    return (
        <div
            className="nb-lab-grid"
            data-page="style-lab"
            data-mobile-detail={mobileDetailOpen ? 'true' : undefined}
        >
            <div className="nb-lab-mobile-bar">
                <div
                    ref={mobileStepsRef}
                    className="nb-lab-mobile-tabs"
                    role="tablist"
                    aria-label="그림체 연구소 단계"
                >
                    {STYLE_LAB_STEPS.map(item => {
                        const active = item.id === snapshot.step
                        return (
                            <button
                                key={item.id}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                data-current={active ? 'true' : undefined}
                                data-testid={`lab-mobile-step-${item.id}`}
                                className="nb-lab-mobile-tab"
                                onClick={() => handleSelectStep(item.id)}
                            >
                                {item.number !== undefined && (
                                    <span className="nb-lab-mobile-step-num">{item.number}</span>
                                )}
                                <span>{item.label}</span>
                            </button>
                        )
                    })}
                </div>
                {hasMoreStepsRight && (
                    <button
                        type="button"
                        className="nb-lab-mobile-scroll-cue"
                        aria-label="오른쪽 단계 더 보기"
                        onClick={() => mobileStepsRef.current?.scrollBy({ left: 160, behavior: 'smooth' })}
                    >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                )}
                {selectedCombo && (
                    <button
                        type="button"
                        className="nb-lab-mobile-detail-btn"
                        aria-expanded={mobileDetailOpen}
                        data-current={mobileDetailOpen ? 'true' : undefined}
                        data-testid="lab-mobile-detail-trigger"
                        onClick={() => setMobileDetailOpen(prev => !prev)}
                    >
                        <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>상세</span>
                    </button>
                )}
            </div>

            <LabMenuBlock
                step={snapshot.step}
                stepMeta={stepMeta}
                onSelectStep={handleSelectStep}
            />

            <LabMainBlock
                step={snapshot.step}
                artists={artists}
                combinations={combinations}
                evolutionLogs={evolutionLogs}
                settings={settings}
                selectedComboId={selectedCombo?.id ?? null}
                displayNumbers={displayNumbers}
                filter={snapshot.filter}
                helpOpen={snapshot.helpOpen}
                duelPair={snapshot.duelPair}
                nextDuelPair={snapshot.nextDuelPair}
                lastDuelEntry={snapshot.lastDuelEntry}
                canUndoDuel={snapshot.canUndoDuel}
                sampling={snapshot.sampling}
                stopping={snapshot.stopping}
                samplingTotal={snapshot.samplingTotal}
                samplingDone={snapshot.samplingDone}
                activeSampleComboId={snapshot.activeSampleComboId}
                perImageAnlas={sampleEstimate.perImageAnlas}
                totalEstimateAnlas={sampleEstimate.totalAnlas}
                isMockMode={isMockMode}
                onSelectCombo={handleSelectCombo}
                onOpenComboDetail={handleOpenComboDetail}
                onSetFilter={filter => runtime.setFilter(filter)}
                onCycleFilter={() => runtime.cycleFilter()}
                onToggleHelp={() => runtime.toggleHelp()}
                onCloseHelp={() => runtime.closeHelp()}
                onUpdateSettings={updateSettings}
                onAddArtists={handleAddArtists}
                onRemoveArtist={handleRemoveArtist}
                onExtractImages={handleExtractImages}
                onGenerateRandom={handleGenerateRandom}
                onToggleSampling={handleToggleSampling}
                onVoteDuel={handleVoteDuel}
                onUndoDuel={handleUndoDuel}
                onEvolve={handleEvolve}
                onToggleFavorite={toggleFavorite}
                onToggleLock={toggleLock}
                onSavePreset={handleSavePreset}
                onCopyTags={handleCopyTags}
                onDeleteCombo={handleDeleteCombo}
                onRunCleanup={handleRunCleanup}
            />

            <LabDetailBlock
                combo={selectedCombo}
                displayNumber={selectedDisplayNumber}
                displayNumbers={displayNumbers}
                onUpdateWeight={handleUpdateWeight}
                onUpdateNote={updateNote}
                onToggleFavorite={toggleFavorite}
                onToggleLock={toggleLock}
                onSavePreset={handleSavePreset}
                onCopyTags={handleCopyTags}
                onDeleteCombo={handleDeleteCombo}
                onCloseMobileDetail={closeMobileDetail}
            />

            <MobileFloatingRemote
                title="그림체 연구소"
                blocks={remoteBlocks}
                actions={remoteActions}
                testId="mobile-remote-style-lab"
            />

            <AnlasConsentDialog
                open={Boolean(consent)}
                title="유료 견본 뽑기 확인"
                description={consent
                    ? `견본 ${consent.count}장을 차례로 생성해요. 실행 중 멈추면 이미 보낸 1장만 받아 저장하고 나머지는 보내지 않아요.`
                    : ''}
                totalAnlas={consent?.totalAnlas ?? 0}
                lines={consent ? [
                    { label: '대상 조합', value: `${consent.count}장` },
                    { label: '해상도 · 스텝', value: `${consent.width}×${consent.height} · ${consent.steps}스텝` },
                    { label: '장당 예상 비용', value: `${consent.perImageAnlas} Anlas` },
                    { label: '최대 총 예상 비용', value: `${consent.totalAnlas} Anlas` },
                ] : []}
                confirmLabel="동의하고 견본 뽑기"
                onConfirm={() => { void runtime.confirmPendingConsent() }}
                onCancel={() => runtime.dismissPendingConsent()}
            />
        </div>
    )
}
