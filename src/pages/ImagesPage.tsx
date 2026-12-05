import { useCallback, useEffect, useState } from 'react'
import '@/styles/images-workbench.css'
import { SplitHandle } from '@/components/workbench/SplitHandle'
import { EditModal } from '@/components/workbench/WorkbenchModals'
import { useWorkbenchAction } from '@/components/workbench/PageFrame'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { useWorkbenchImagesRuntime } from '@/hooks/useWorkbenchImagesRuntime'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { BoardBlock } from '@/components/images/BoardBlock'
import { EditorBlock } from '@/components/images/EditorBlock'
import { EditSheet } from '@/components/images/EditSheet'
import { FoldersBlock } from '@/components/images/FoldersBlock'
import { GalleryBlock } from '@/components/images/GalleryBlock'
import { HistoryBlock } from '@/components/images/HistoryBlock'

export function ImagesPage() {
    const rt = useWorkbenchImagesRuntime()
    const [renameSceneId, setRenameSceneId] = useState<string | null>(null)
    const [savePresetOpen, setSavePresetOpen] = useState(false)

    // Keep shortcut legend synchronized with open sheets/overlays.
    useEffect(() => {
        workbenchFocusRegistry.notify()
    }, [rt.sheetOpen, rt.historyOpen, rt.boardOpen])

    // Global Ctrl+Enter on Images Screen triggers single-scene generation.
    useWorkbenchAction({
        actionId: 'global.generate',
        blockId: '*',
        page: 'images',
        when: () => Boolean(rt.activeSceneRecord) && !rt.pendingConsent,
        run: () => {
            void rt.requestGenerate()
            return true
        },
    })

    const handleCloseSheet = useCallback(() => {
        rt.setBoardOpen(false)
        rt.closeSheet()
        workbenchFocusRegistry.goToZone('gallery', false)
    }, [rt])

    const handleCloseHistory = useCallback(() => {
        rt.closeHistory()
        workbenchFocusRegistry.goToZone(rt.sheetOpen ? 'editor' : 'gallery', false)
    }, [rt])

    const handleToggleHistory = useCallback(() => {
        if (rt.historyOpen) {
            handleCloseHistory()
        } else {
            rt.openHistory()
            requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
        }
    }, [rt, handleCloseHistory])

    const handleOpenHistoryForScene = useCallback((sceneId: string) => {
        rt.selectScene(sceneId, false)
        rt.openHistory()
        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
    }, [rt])

    const renameTargetName = renameSceneId
        ? (rt.galleryScenes.find(s => s.id === renameSceneId)?.name ?? rt.activeSceneMeta?.name ?? '')
        : ''

    return (
        <div className="nb-images-grid">
            <FoldersBlock
                rows={rt.folderRows}
                activeFolderPath={rt.activeFolderPath}
                rootMode={rt.rootMode}
                searchQuery={rt.folderSearch}
                onSearchChange={rt.setFolderSearch}
                onRootModeChange={rt.setRootMode}
                onSelectFolder={(row, moveFocus) => {
                    rt.selectFolder(row)
                    if (moveFocus) workbenchFocusRegistry.goToZone('gallery', false)
                }}
                onToggleCollapsed={rt.toggleFolderCollapsed}
                onAddFolder={() => void rt.addFolderViaPicker()}
            />

            <SplitHandle
                axis="vertical"
                edge="left"
                targetSelector='[data-block="folders"]'
                cssVar="--tree-set"
                onCommit={size => rt.setSplitSize('treeWidth', size)}
                ariaLabel="폴더 패널 너비 조절"
            />

            <GalleryBlock
                folderName={rt.activeFolderName}
                folderBreadcrumb={rt.activeFolderBreadcrumb}
                scenes={rt.galleryScenes}
                activeSceneId={rt.activeSceneId}
                viewMode={rt.state.view}
                galleryMode={rt.state.galleryMode}
                galleryCols={rt.state.galleryCols}
                sheetOpen={rt.sheetOpen}
                onViewModeChange={rt.setGalleryView}
                onGalleryModeChange={rt.setGalleryMode}
                onGalleryColsChange={rt.setGalleryCols}
                onSelectScene={(sceneId, shouldOpen) => {
                    rt.selectScene(sceneId, shouldOpen)
                    if (shouldOpen) {
                        requestAnimationFrame(() => workbenchFocusRegistry.goToZone('editor', false))
                    }
                }}
                onOpenHistory={handleOpenHistoryForScene}
                onNewScene={rt.createNewScene}
                onRenameScene={sceneId => setRenameSceneId(sceneId)}
                onStepFolder={rt.stepFolder}
                onCloseSheet={handleCloseSheet}
            />

            <HistoryBlock
                open={rt.historyOpen}
                sceneName={rt.activeSceneMeta?.name ?? '씬'}
                shots={rt.historyShotViews}
                activeShotId={rt.activeHistoryShotId}
                onSelectShot={rt.setActiveHistoryShotId}
                onLoadSettings={shotId => void rt.loadHistorySettingsToEditor(shotId)}
                onApplySeed={rt.applyHistorySeed}
                onSendToReference={(shotId, kind) => void rt.attachRefFromHistory(kind, shotId)}
                onStepScene={rt.stepHistoryScene}
                onClose={handleCloseHistory}
            />

            <EditSheet
                open={rt.sheetOpen}
                kind={rt.sheetKind}
                boardOpen={rt.boardOpen}
                historyOpen={rt.historyOpen}
                title={rt.activeSceneMeta?.name ?? '씬 편집'}
                recentThumbs={rt.recentSheetThumbs}
                activeHistoryImageId={rt.activeHistoryShotId}
                totalShotCount={rt.historyShotViews.length}
                onWidthCommit={size => rt.setSplitSize('sheetWidth', size)}
                onRename={() => {
                    if (rt.activeSceneId) setRenameSceneId(rt.activeSceneId)
                }}
                onSelectThumb={(imageId) => {
                    rt.setActiveHistoryShotId(imageId)
                    rt.openHistory()
                    requestAnimationFrame(() => workbenchFocusRegistry.goToZone('history', false))
                }}
                onDoubleClickThumb={imageId => void rt.loadHistorySettingsToEditor(imageId)}
                onToggleHistory={handleToggleHistory}
                onClose={handleCloseSheet}
            >
                {rt.activeSceneRecord && (
                    <>
                        <BoardBlock
                            open={rt.boardOpen}
                            activeSceneId={rt.activeSceneId}
                            activeSceneRecord={rt.activeSceneRecord}
                            presets={rt.presets}
                            scenes={rt.boardScenes}
                            characters={rt.characters}
                            onOpenChange={rt.setBoardOpen}
                            onSelectScene={sceneId => rt.selectScene(sceneId, false)}
                            onTogglePresetLink={rt.togglePresetLink}
                            onToggleCharacterLink={rt.toggleSceneCharacter}
                            onJumpToEditor={() => workbenchFocusRegistry.goToZone('editor', false)}
                        />

                        <EditorBlock
                            state={rt.state}
                            scene={rt.activeSceneRecord}
                            presets={rt.presets}
                            characters={rt.characters}
                            recentHistoryThumbs={rt.recentSheetThumbs}
                            cost={rt.activeCost}
                            opusUsagePercent={rt.opusUsagePercent}
                            livePreview={rt.activeLivePreview}
                            isGenerating={rt.isActiveSceneGenerating}
                            activeStep={rt.activeStep}
                            onStepChange={rt.setActiveStep}
                            usedInPreset={rt.usedInPreset}
                            primaryPromptRef={rt.primaryPromptRef}
                            onCompositionChange={rt.onCompositionChange}
                            onCloseSheet={handleCloseSheet}
                            onTogglePinPart={rt.togglePinPart}
                            onPatchSettings={rt.patchSettings}
                            onPatchSize={rt.patchSize}
                            onPatchRefs={rt.patchRefs}
                            onSetCount={rt.setCount}
                            onSetSeed={rt.setSeed}
                            onSetFlowSlot={rt.setFlowSlot}
                            onMoveFlowItem={rt.moveFlowItem}
                            onDropFlowItem={rt.dropFlowItem}
                            onToggleFlowBreak={rt.toggleFlowBreak}
                            onLinkPreset={rt.linkPreset}
                            onUnlinkPreset={rt.unlinkPreset}
                            onForkPreset={rt.forkPreset}
                            onOverwritePreset={rt.overwritePreset}
                            onUnpackPreset={rt.unpackPreset}
                            onSaveGlobal={rt.saveGlobal}
                            onUnpackGlobal={rt.unpackGlobal}
                            onUnpackUcPreset={rt.unpackUcPreset}
                            onOpenSavePresetModal={() => setSavePresetOpen(true)}
                            onUpdateCharacterPromptUc={rt.updateCharacterPromptUc}
                            onCreateInlineCharacter={rt.createInlineCharacter}
                            onRemoveSceneCharacter={rt.toggleSceneCharacter}
                            onSetCharacterPosition={rt.setCharacterPosition}
                            encodingRefIds={rt.encodingRefIds}
                            onAttachRefFiles={(kind, files) => void rt.attachRefFiles(kind, files)}
                            onAttachRefFromHistory={(kind, imageId) => void rt.attachRefFromHistory(kind, imageId)}
                            onUpdateRefItem={rt.updateRefItem}
                            onRemoveRefItem={rt.removeRefItem}
                            onEncodeVibeRef={itemId => void rt.encodeVibeRef(itemId)}
                            onGenerate={() => void rt.requestGenerate()}
                        />
                    </>
                )}
            </EditSheet>

            <EditModal
                open={renameSceneId !== null}
                title="씬 이름 변경"
                fields={[
                    {
                        key: 'name',
                        label: '새 씬 이름',
                        value: renameTargetName,
                        placeholder: '씬 이름을 적어 주세요',
                    },
                ]}
                onSave={(values) => {
                    const next = values.name?.trim() ?? ''
                    if (!next || !renameSceneId) return false
                    rt.renameScene(renameSceneId, next)
                    return true
                }}
                onClose={() => setRenameSceneId(null)}
            />

            <EditModal
                open={savePresetOpen}
                title="현재 씬을 프리셋으로 저장"
                openerActionId="editor.savePreset"
                fields={[
                    {
                        key: 'folder',
                        label: '프리셋 폴더',
                        value: '그림체',
                        placeholder: '예: 그림체, 구도, 조명',
                    },
                    {
                        key: 'name',
                        label: '프리셋 이름',
                        value: rt.activeSceneMeta?.name ?? '새 프리셋',
                        placeholder: '프리셋 이름을 적어 주세요',
                    },
                ]}
                onSave={(values) => {
                    const name = values.name?.trim() ?? ''
                    if (!name) return false
                    rt.saveSceneAsPreset(values.folder ?? '', name)
                    return true
                }}
                onClose={() => setSavePresetOpen(false)}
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
        </div>
    )
}

export default ImagesPage
