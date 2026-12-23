import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Folder, LayoutGrid, List, Pencil, Plus, X } from 'lucide-react'
import '@/styles/images-workbench.css'
import '@/styles/library-workbench.css'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { MobileFloatingRemote, type MobileRemoteAction } from '@/components/mobile/MobileFloatingRemote'
import {
    PageFrame,
    PageSide,
    useFocusZone,
    ZoneHead,
} from '@/components/workbench/PageFrame'
import { EditModal, WorkbenchConfirmDialog } from '@/components/workbench/WorkbenchModals'
import {
    CharacterEditorPanel,
    type CharacterEditStep,
} from '@/components/library-workbench/CharacterEditorPanel'
import { LibraryFoldersBlock } from '@/components/library-workbench/LibraryFoldersBlock'
import {
    LibraryListBlock,
    type LibraryListRowItem,
} from '@/components/library-workbench/LibraryListBlock'
import {
    PresetEditorPanel,
    type PresetEditStep,
} from '@/components/library-workbench/PresetEditorPanel'
import { mobileBackStack } from '@/domain/mobile/back-stack'
import { displayItemName } from '@/domain/workbench/item-name'
import type { LibraryItemKind } from '@/domain/workbench/library-json-codec'
import { assembleCharacterPrompts } from '@/domain/workbench/prompt-flow'
import { buildPresetLookup } from '@/application/workbench/workbench-commands'
import {
    resolveCharacterCoverUrl,
    useLibraryWorkbenchRuntime,
} from '@/hooks/useLibraryWorkbenchRuntime'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { getSafeErrorGuidance } from '@/services/diagnostics/error-registry'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

type MobileLibraryPane = 'list' | 'folders' | 'edit'

function isNarrowViewport(): boolean {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia === 'function') {
        return window.matchMedia('(max-width: 900px)').matches
    }
    return window.innerWidth <= 900
}

export function LibraryWorkbenchPage({ kind }: { readonly kind: LibraryItemKind }) {
    const pageId = kind === 'preset' ? 'presets' : 'characters'
    const navigate = useNavigate()
    const location = useLocation()
    const rt = useLibraryWorkbenchRuntime(kind)

    const sideRef = useRef<HTMLElement | null>(null)
    const nameInputRef = useRef<HTMLInputElement | null>(null)
    const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null)
    const mobileMoreTriggerRef = useRef<HTMLButtonElement | null>(null)

    const [presetStep, setPresetStep] = useState<PresetEditStep>(1)
    const [charStep, setCharStep] = useState<CharacterEditStep>(1)
    const [mobilePane, setMobilePane] = useState<MobileLibraryPane>('list')
    const [mobileRemoteOpen, setMobileRemoteOpen] = useState(false)

    // Modal states
    const [newFolderOpen, setNewFolderOpen] = useState(false)
    const [renameFolderTarget, setRenameFolderTarget] = useState<string | null>(null)
    const [deleteFolderTarget, setDeleteFolderTarget] = useState<string | null>(null)
    const [moveItemIds, setMoveItemIds] = useState<readonly string[] | null>(null)

    const {
        characters,
        filteredPresets,
        filteredCharacters,
        presets,
        activePreset,
        activeCharacter,
        setActiveFolder,
        setSearchQuery,
        setActiveItemId,
        createNewItem,
        getUsedIn,
        estimateTestCostFor,
    } = rt

    const closeMobilePane = useCallback(() => {
        setMobilePane('list')
        workbenchFocusRegistry.goToZone('lib-list', false)
    }, [])

    // Reset mobile overlay pane when switching between Presets and Characters or widening viewport.
    useEffect(() => {
        setMobilePane('list')
    }, [kind])

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
        const mql = window.matchMedia('(max-width: 900px)')
        const onChange = (event: MediaQueryListEvent) => {
            if (!event.matches) {
                setMobilePane('list')
                setMobileRemoteOpen(false)
            }
        }
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
    }, [])

    // Register open mobile folders overlay or edit slideover with Android Back LIFO stack.
    useEffect(() => {
        if (mobilePane === 'list') return
        const layerId = `library-${kind}-pane-${mobilePane}`
        return mobileBackStack.push({
            id: layerId,
            kind: mobilePane === 'folders' ? 'overlay' : 'sheet',
            onClose: () => {
                setMobilePane('list')
                workbenchFocusRegistry.goToZone('lib-list', false)
            },
        })
    }, [mobilePane, kind])

    // Handle `?openCharacter=<id>` deep-link from Preset `3 쓰는 곳` (strip param cleanly, keep backend=mock!)
    useEffect(() => {
        if (kind !== 'character') return
        const params = new URLSearchParams(location.search)
        const targetCharId = params.get('openCharacter')
        if (!targetCharId) return
        if (characters.some(c => c.id === targetCharId)) {
            setActiveFolder('ALL')
            setSearchQuery('')
            setActiveItemId(targetCharId)
            setCharStep(1)
            if (isNarrowViewport()) setMobilePane('edit')
            params.delete('openCharacter')
            const cleanSearch = params.toString()
            navigate(`${location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}`, { replace: true })
            requestAnimationFrame(() => workbenchFocusRegistry.goToZone('lib-edit', false))
        }
    }, [kind, location.pathname, location.search, navigate, characters, setActiveFolder, setSearchQuery, setActiveItemId])

    useFocusZone({
        id: 'lib-edit',
        title: '편집',
        slot: 'edit',
        page: pageId,
        ref: sideRef,
        onFocus: () => {
            if (promptTextareaRef.current) promptTextareaRef.current.focus()
            else if (nameInputRef.current) nameInputRef.current.focus()
            else sideRef.current?.focus()
        },
        onLeave: () => {
            setMobilePane('list')
            workbenchFocusRegistry.goToZone('lib-list', false)
            return true
        },
        canLeave: () => true,
    })

    const buildNavigationSearch = useCallback((extraKey: string, extraValue: string) => {
        const params = new URLSearchParams(location.search)
        params.delete('openScene')
        params.delete('openCharacter')
        params.set(extraKey, extraValue)
        return `?${params.toString()}`
    }, [location.search])

    const handleOpenScene = useCallback((sceneId: string) => {
        navigate(`/${buildNavigationSearch('openScene', sceneId)}`)
    }, [navigate, buildNavigationSearch])

    const handleOpenCharacter = useCallback((characterId: string) => {
        navigate(`/characters${buildNavigationSearch('openCharacter', characterId)}`)
    }, [navigate, buildNavigationSearch])

    const handleSelectFolder = useCallback((folder: string) => {
        setActiveFolder(folder)
        if (mobilePane === 'folders') {
            closeMobilePane()
        }
    }, [setActiveFolder, mobilePane, closeMobilePane])

    const handleTapItem = useCallback((id: string) => {
        setActiveItemId(id)
        if (isNarrowViewport()) {
            setMobilePane('edit')
        }
    }, [setActiveItemId])

    const handleOpenEditor = useCallback((id: string, target: 'prompt' | 'name') => {
        setActiveItemId(id)
        if (kind === 'preset') setPresetStep(1)
        else setCharStep(1)
        if (isNarrowViewport()) setMobilePane('edit')
        requestAnimationFrame(() => {
            if (target === 'name') {
                nameInputRef.current?.focus()
                nameInputRef.current?.select()
            } else if (promptTextareaRef.current) {
                promptTextareaRef.current.focus()
            } else {
                workbenchFocusRegistry.goToZone('lib-edit', false)
            }
        })
    }, [setActiveItemId, kind])

    const handleNewItem = useCallback(async () => {
        const id = await createNewItem()
        if (kind === 'preset') setPresetStep(1)
        else setCharStep(1)
        if (isNarrowViewport()) setMobilePane('edit')
        // Focus Name field directly so `Alt+N, 이름, Tab, Tab, 프롬프트` matches draft keystroke table!
        requestAnimationFrame(() => {
            setActiveItemId(id)
            nameInputRef.current?.focus()
            nameInputRef.current?.select()
        })
    }, [createNewItem, setActiveItemId, kind])

    const presetById = useMemo(() => buildPresetLookup(presets), [presets])

    const listItems = useMemo<readonly LibraryListRowItem[]>(() => {
        if (kind === 'preset') {
            return filteredPresets.map(p => {
                const used = getUsedIn('preset', p.id)
                return {
                    id: p.id,
                    name: p.name,
                    folder: p.folder,
                    summary: p.prompt,
                    usedCount: used.scenes.length + used.characters.length,
                }
            })
        }
        return filteredCharacters.map(c => {
            const used = getUsedIn('character', c.id)
            const assembled = assembleCharacterPrompts({ character: c, presetById })
            const activeRefCount = c.precise ? c.refImages.filter(r => r.enabled !== false).length : 0
            // Prefer the character's own appearance prompt on the card so attached style presets do not hide who the character is.
            const ownSummary = c.prompt.trim()
            return {
                id: c.id,
                name: c.name,
                folder: c.folder,
                summary: ownSummary || assembled.prompt,
                cover: resolveCharacterCoverUrl(c.cover),
                usedCount: used.scenes.length,
                ...(activeRefCount > 0 ? { badgeText: `Ref ${activeRefCount}` } : {}),
            }
        })
    }, [kind, filteredPresets, filteredCharacters, getUsedIn, presetById])

    const activePresetUsedIn = useMemo(
        () => (activePreset ? getUsedIn('preset', activePreset.id) : { scenes: [], characters: [] }),
        [activePreset, getUsedIn],
    )
    const activeCharUsedIn = useMemo(
        () => (activeCharacter ? getUsedIn('character', activeCharacter.id) : { scenes: [], characters: [] }),
        [activeCharacter, getUsedIn],
    )
    const activeCharTestCost = useMemo(
        () => (activeCharacter ? estimateTestCostFor(activeCharacter) : null),
        [activeCharacter, estimateTestCostFor],
    )

    const totalItemCount = kind === 'preset' ? rt.presets.length : rt.characters.length
    const hasActiveItem = kind === 'preset' ? Boolean(rt.activePreset) : Boolean(rt.activeCharacter)
    const remoteTitle = kind === 'preset' ? '프리셋' : '캐릭터'

    const remoteBlocks = useMemo<readonly MobileRemoteAction[]>(() => [
        {
            id: 'folders',
            label: '폴더',
            icon: <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobilePane === 'folders',
            onTrigger: () => setMobilePane('folders'),
        },
        {
            id: 'list',
            label: '목록',
            icon: <List className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobilePane === 'list',
            onTrigger: closeMobilePane,
        },
        {
            id: 'edit',
            label: '편집',
            icon: <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />,
            active: mobilePane === 'edit',
            disabled: !hasActiveItem,
            onTrigger: () => setMobilePane('edit'),
        },
    ], [mobilePane, closeMobilePane, hasActiveItem])

    const remoteActions = useMemo<readonly MobileRemoteAction[]>(() => [
        {
            id: 'new-item',
            label: kind === 'preset' ? '+ 새 프리셋' : '+ 새 캐릭터',
            icon: <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />,
            onTrigger: () => {
                setMobilePane('edit')
                void handleNewItem()
            },
        },
        {
            id: 'toggle-view',
            label: rt.viewMode === 'list' ? '카드 보기' : '목록 보기',
            icon: rt.viewMode === 'list'
                ? <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden="true" />
                : <List className="h-4 w-4 shrink-0" aria-hidden="true" />,
            onTrigger: () => {
                rt.setViewMode(rt.viewMode === 'list' ? 'card' : 'list')
                closeMobilePane()
            },
        },
    ], [kind, handleNewItem, rt, closeMobilePane])

    return (
        <PageFrame
            columns={3}
            className={cn(
                'nb-lib-frame',
                mobilePane === 'folders' && 'nb-lib-mobile-folders-open',
                mobilePane === 'edit' && 'nb-lib-mobile-edit-open',
            )}
        >
            <LibraryFoldersBlock
                pageId={pageId}
                totalCount={totalItemCount}
                folders={rt.folderStatuses}
                activeFolder={rt.activeFolder}
                onSelectFolder={handleSelectFolder}
                onAddFolder={() => setNewFolderOpen(true)}
                onRenameFolder={name => setRenameFolderTarget(name)}
                onDeleteFolder={name => setDeleteFolderTarget(name)}
                onRecreateMissingFolder={name => void rt.recreateMissingFolder(name)}
                onCloseMobileFolders={closeMobilePane}
            />

            <LibraryListBlock
                kind={kind}
                pageId={pageId}
                activeFolder={rt.activeFolder}
                items={listItems}
                activeItemId={rt.activeItemId}
                viewMode={rt.viewMode}
                searchQuery={rt.searchQuery}
                page={rt.page}
                selectedIds={rt.selectedIds}
                onSelectItem={rt.setActiveItemId}
                onTapItem={handleTapItem}
                onOpenEditor={handleOpenEditor}
                mobileFoldersOpen={mobilePane === 'folders'}
                onToggleMobileFolders={() => {
                    if (mobilePane === 'folders') closeMobilePane()
                    else setMobilePane('folders')
                }}
                mobileRemoteOpen={mobileRemoteOpen}
                onToggleMobileRemote={() => setMobileRemoteOpen(prev => !prev)}
                mobileMoreTriggerRef={mobileMoreTriggerRef}
                onViewModeChange={rt.setViewMode}
                onSearchChange={rt.setSearchQuery}
                onPageChange={rt.setPage}
                onSelectedIdsChange={rt.setSelectedIds}
                onNewItem={() => void handleNewItem()}
                onMoveItems={ids => setMoveItemIds(ids)}
                onDuplicateItems={ids => void rt.duplicateItems(ids)}
                onTrashItems={ids => void rt.trashItems(ids)}
                onImportJsonFile={file => {
                    void file.text()
                        .then(text => rt.importItemsFromJsonText(text))
                        .catch(err => {
                            const { guidance } = getSafeErrorGuidance(err, { operation: 'library.import-json', category: 'local_io' })
                            toast({
                                title: '파일을 읽지 못했어요',
                                description: guidance.cause,
                                variant: 'destructive',
                            })
                        })
                }}
                onExportJson={ids => rt.exportItemsToJson(ids)}
            />

            <PageSide blockId="lib-edit" elementRef={sideRef}>
                <ZoneHead
                    title={kind === 'preset' ? '프리셋 편집' : '캐릭터 편집'}
                    zoneId="lib-edit"
                    slot="edit"
                    actions={
                        <button
                            type="button"
                            className="nb-act nb-lib-mobile-only text-xs"
                            aria-label="편집 닫기"
                            onClick={closeMobilePane}
                        >
                            <X className="h-4 w-4" aria-hidden="true" />
                            <span>닫기</span>
                        </button>
                    }
                />
                {kind === 'preset' && rt.activePreset && (
                    <div className="nb-lib-identity-anchor" data-testid="lib-identity-anchor">
                        <b className="truncate">{displayItemName(rt.activePreset.name)}</b>
                        <span className="truncate">
                            {rt.activePreset.folder} · 쓰는 곳 {activePresetUsedIn.scenes.length + activePresetUsedIn.characters.length}
                        </span>
                    </div>
                )}
                {kind === 'character' && rt.activeCharacter && (
                    <div className="nb-lib-identity-anchor" data-testid="lib-identity-anchor">
                        <b className="truncate">{displayItemName(rt.activeCharacter.name)}</b>
                        <span className="truncate">
                            {rt.activeCharacter.folder} · 씬 {activeCharUsedIn.scenes.length}
                            {rt.activeCharacter.precise && rt.activeCharacter.refImages.filter(r => r.enabled !== false).length > 0
                                ? ` · Ref ${rt.activeCharacter.refImages.filter(r => r.enabled !== false).length}`
                                : ''}
                        </span>
                    </div>
                )}
                {kind === 'preset' ? (
                    <PresetEditorPanel
                        state={rt.state}
                        preset={rt.activePreset}
                        folderNames={rt.folderNames}
                        usedIn={activePresetUsedIn}
                        activeStep={presetStep}
                        onStepChange={setPresetStep}
                        nameInputRef={nameInputRef}
                        promptTextareaRef={promptTextareaRef}
                        onPatchPreset={rt.patchPreset}
                        onDuplicate={id => void rt.duplicateItems([id])}
                        onDelete={id => void rt.trashItems([id])}
                        onOpenScene={handleOpenScene}
                        onOpenCharacter={handleOpenCharacter}
                    />
                ) : (
                    <CharacterEditorPanel
                        state={rt.state}
                        character={rt.activeCharacter}
                        presets={rt.presets}
                        folderNames={rt.folderNames}
                        usedIn={activeCharUsedIn}
                        usedInPreset={rt.usedInPresetCounts}
                        activeStep={charStep}
                        onStepChange={setCharStep}
                        nameInputRef={nameInputRef}
                        primaryPromptRef={promptTextareaRef}
                        testCost={activeCharTestCost}
                        testLive={rt.testLive}
                        testImages={rt.testImages}
                        testThumbMap={rt.testThumbMap}
                        onPatchCharacter={rt.patchCharacter}
                        onSetFlowSlot={rt.setCharFlowSlot}
                        onMoveFlowItem={rt.moveCharFlowItem}
                        onDropFlowItem={rt.dropCharFlowItem}
                        onToggleFlowBreak={rt.toggleCharFlowBreak}
                        onLinkPreset={rt.linkCharPreset}
                        onUnlinkPreset={rt.unlinkCharPreset}
                        onForkPreset={rt.forkCharPreset}
                        onOverwritePreset={rt.overwriteCharPreset}
                        onUnpackPreset={rt.unpackCharPreset}
                        onAttachRefFiles={(charId, files) => void rt.attachCharacterRefFiles(charId, files)}
                        onUpdateRefItem={rt.updateCharacterRefItem}
                        onRemoveRefItem={rt.removeCharacterRefItem}
                        onRunTestGenerate={char => void rt.requestCharacterTestGenerate(char)}
                        onToggleCover={rt.toggleCharacterCoverFromTest}
                        onDuplicate={id => void rt.duplicateItems([id])}
                        onDelete={id => void rt.trashItems([id])}
                        onOpenScene={handleOpenScene}
                    />
                )}
            </PageSide>

            {/* Folder Modals */}
            <EditModal
                open={newFolderOpen}
                title={kind === 'preset' ? '새 프리셋 폴더' : '새 캐릭터 폴더'}
                openerActionId="lib.newFolder"
                fields={[
                    {
                        key: 'name',
                        label: '폴더 이름 (하위 폴더는 `/`로 구분)',
                        value: rt.activeFolder !== 'ALL' && rt.activeFolder !== '미분류' ? `${rt.activeFolder}/` : '',
                        placeholder: kind === 'preset' ? '예: 그림체 또는 그림체/수채화' : '예: 주연 또는 판타지/주연',
                    },
                ]}
                onSave={values => {
                    const name = values.name?.trim() ?? ''
                    if (!name) return false
                    void rt.createFolder(name)
                    return true
                }}
                onClose={() => setNewFolderOpen(false)}
            />

            <EditModal
                open={renameFolderTarget !== null}
                title="폴더 이름 변경"
                openerActionId="lib.renameFolder"
                fields={[
                    {
                        key: 'name',
                        label: '새 폴더 이름',
                        value: renameFolderTarget ?? '',
                        placeholder: '새 폴더 이름을 적어 주세요',
                    },
                ]}
                onSave={values => {
                    const next = values.name?.trim() ?? ''
                    if (!next || !renameFolderTarget) return false
                    void rt.renameFolder(renameFolderTarget, next)
                    return true
                }}
                onClose={() => setRenameFolderTarget(null)}
            />

            <WorkbenchConfirmDialog
                open={deleteFolderTarget !== null}
                title={`'${deleteFolderTarget ?? ''}' 폴더를 삭제할까요?`}
                note="폴더 안의 항목은 지워지지 않고 '미분류' 폴더로 옮겨져요. 디스크 폴더는 비어 있을 때만 삭제해요."
                confirmLabel="폴더 삭제"
                onConfirm={() => {
                    if (deleteFolderTarget) void rt.deleteFolder(deleteFolderTarget)
                    setDeleteFolderTarget(null)
                }}
                onClose={() => setDeleteFolderTarget(null)}
            />

            <EditModal
                open={moveItemIds !== null && moveItemIds.length > 0}
                title={`${moveItemIds?.length ?? 0}개 항목 폴더 옮기기`}
                openerActionId="lib.moveFolder"
                fields={[
                    {
                        key: 'folder',
                        label: `옮길 폴더 이름 (기존: ${rt.folderNames.join(', ')})`,
                        value: rt.activeFolder !== 'ALL' ? rt.activeFolder : (rt.folderNames[0] ?? '미분류'),
                        placeholder: '폴더 이름을 적으면 없는 폴더도 함께 만들어요',
                    },
                ]}
                onSave={values => {
                    const folder = values.folder?.trim() ?? ''
                    if (!folder || !moveItemIds) return false
                    void rt.moveItemsToFolder(moveItemIds, folder)
                    return true
                }}
                onClose={() => setMoveItemIds(null)}
            />

            {rt.pendingConsent && (
                <AnlasConsentDialog
                    open
                    title={rt.pendingConsent.title}
                    description={rt.pendingConsent.description}
                    totalAnlas={rt.pendingConsent.totalAnlas}
                    lines={rt.pendingConsent.lines}
                    confirmLabel={rt.pendingConsent.confirmLabel}
                    onConfirm={() => void rt.confirmPendingConsent()}
                    onCancel={rt.cancelPendingConsent}
                />
            )}

            <MobileFloatingRemote
                variant="sheet"
                open={mobileRemoteOpen}
                onOpenChange={setMobileRemoteOpen}
                triggerRef={mobileMoreTriggerRef}
                title={remoteTitle}
                blocks={remoteBlocks}
                actions={remoteActions}
                testId={`mobile-remote-${kind}`}
            />
        </PageFrame>
    )
}

export function PresetsPage() {
    return <LibraryWorkbenchPage kind="preset" />
}

export function CharactersPage() {
    return <LibraryWorkbenchPage kind="character" />
}

export default LibraryWorkbenchPage
