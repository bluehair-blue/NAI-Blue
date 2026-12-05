import { useEffect, useMemo, useRef, useState } from 'react'
import '@/styles/library-workbench.css'
import { AnlasConsentDialog } from '@/components/images/AnlasConsentDialog'
import { useFocusZone } from '@/components/workbench/PageFrame'
import {
    CharacterEditorPanel,
    type CharacterEditStep,
} from '@/components/library-workbench/CharacterEditorPanel'
import { useLibraryWorkbenchRuntime } from '@/hooks/useLibraryWorkbenchRuntime'

export interface EmbeddedCharacterSheetHostProps {
    readonly characterId: string
    readonly renameSignal?: number
    readonly onOpenScene: (sceneId: string) => void
    readonly onCloseSheet: () => void
}

/**
 * Host wrapper mounted inside `ImagesPage`'s `EditSheet` when `sheetKind === 'character'`.
 * Owns the `editor` focus zone (while `BoardBlock` & `EditorBlock` are unmounted) so
 * `CharacterEditorPanel` stays reusable across `/characters` and `/` without duplicate zones
 * or shortcut collisions (Decision 18).
 */
export function EmbeddedCharacterSheetHost({
    characterId,
    renameSignal = 0,
    onOpenScene,
    onCloseSheet,
}: EmbeddedCharacterSheetHostProps) {
    const rt = useLibraryWorkbenchRuntime('character', characterId)
    const hostRef = useRef<HTMLDivElement | null>(null)
    const nameInputRef = useRef<HTMLInputElement | null>(null)
    const primaryPromptRef = useRef<HTMLTextAreaElement | null>(null)
    const [step, setStep] = useState<CharacterEditStep>(1)

    useEffect(() => {
        setStep(1)
    }, [characterId])

    // When EditSheet header pencil icon is clicked, switch to Step 1 and focus/select name input.
    useEffect(() => {
        if (renameSignal <= 0) return
        setStep(1)
        requestAnimationFrame(() => {
            nameInputRef.current?.focus()
            nameInputRef.current?.select()
        })
    }, [renameSignal])

    useFocusZone({
        id: 'editor',
        title: '캐릭터 편집',
        slot: 'edit',
        page: 'images',
        ref: hostRef,
        onFocus: () => {
            if (primaryPromptRef.current) primaryPromptRef.current.focus()
            else hostRef.current?.focus()
        },
        onLeave: () => {
            onCloseSheet()
            return true
        },
        canLeave: () => true,
    })

    const { getUsedIn, estimateTestCostFor } = rt
    const character = useMemo(
        () => rt.characters.find(c => c.id === characterId) ?? null,
        [rt.characters, characterId],
    )
    const usedIn = useMemo(
        () => (character ? getUsedIn('character', character.id) : { scenes: [], characters: [] }),
        [getUsedIn, character],
    )
    const testCost = useMemo(
        () => (character ? estimateTestCostFor(character) : null),
        [estimateTestCostFor, character],
    )

    return (
        <div ref={hostRef} tabIndex={-1} className="flex-1 min-h-0 overflow-y-auto nb-scroll-hint">
            <CharacterEditorPanel
                state={rt.state}
                character={character}
                presets={rt.presets}
                folderNames={rt.folderNames}
                usedIn={usedIn}
                usedInPreset={rt.usedInPresetCounts}
                activeStep={step}
                onStepChange={setStep}
                embedded
                nameInputRef={nameInputRef}
                primaryPromptRef={primaryPromptRef}
                testCost={testCost}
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
                onOpenScene={onOpenScene}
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
