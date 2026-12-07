import type {
    SceneEncodedVibeUpdateContext,
    SceneResultPresentationPort,
    SceneResultProjection,
} from '@/application/scene/scene-result-presentation-port'
import { toast } from '@/components/ui/use-toast'
import i18n from '@/i18n'
import { putVibeEncoding } from '@/services/workbench/reference-asset-store'
import { publishGeneratedArtifact } from '@/stores/artifact-lifecycle-store'
import { useAuthStore } from '@/stores/auth-store'
import { useCharacterStore } from '@/stores/character-store'
import { useGenerationStore } from '@/stores/generation-store'
import { getScenePresetPathSegments, useSceneStore } from '@/stores/scene-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

/**
 * Projects committed Scene output into the existing Zustand read models and
 * supplies legacy output defaults. Durable Queue snapshots override those
 * defaults before this adapter receives the committed result.
 */
export function createZustandSceneResultPresentation(): SceneResultPresentationPort {
    const presentation: SceneResultPresentationPort = {
        readOutputDefaults: presetId => {
            const generation = useGenerationStore.getState()
            const scene = useSceneStore.getState()
            const settings = useSettingsStore.getState()
            const preset = scene.presets.find(candidate => candidate.id === presetId)
            return {
                useAbsoluteScenePath: settings.useAbsoluteScenePath,
                metadataMode: settings.metadataMode,
                presetName: preset?.name ?? 'Default',
                presetPathSegments: getScenePresetPathSegments(scene.presets, presetId),
                fallbackPromptParts: {
                    base: generation.basePrompt,
                    additional: generation.additionalPrompt,
                    detail: generation.detailPrompt,
                    negative: generation.negativePrompt,
                    inpainting: generation.inpaintingPrompt,
                },
            }
        },
        commitResult: (result: SceneResultProjection) => {
            // The path remains an in-memory gallery projection. Scene persistence strips
            // images, while SceneDocument artifactRefs own the durable result relation.
            useSceneStore.getState().addImageToScene(
                result.presetId,
                result.sceneId,
                result.path,
                result.artifactId,
            )
            useGenerationStore.getState().addToHistory({
                id: result.historyId,
                url: result.path,
                thumbnail: result.thumbnail,
                prompt: result.prompt,
                seed: result.seed,
                timestamp: new Date(),
                sentPayloadSummary: result.sentPayloadSummary,
                ...(result.artifactId === undefined ? {} : { artifactId: result.artifactId }),
                ...(result.sourceJobId === undefined ? {} : { sourceJobId: result.sourceJobId }),
                ...(result.sourceSceneId === undefined ? {} : { sourceSceneId: result.sourceSceneId }),
            })
            publishGeneratedArtifact({
                path: result.path,
                ...(result.artifactId === undefined ? {} : { artifactId: result.artifactId }),
                ...(result.sourceJobId === undefined ? {} : { sourceJobId: result.sourceJobId }),
                ...(result.sourceSceneId === undefined ? {} : { sourceSceneId: result.sourceSceneId }),
            })
        },
        rollbackResult: result => {
            useSceneStore.setState(state => ({
                presets: state.presets.map(preset => preset.id === result.presetId
                    ? {
                        ...preset,
                        scenes: preset.scenes.map(scene => scene.id === result.sceneId
                            ? { ...scene, images: scene.images.filter(image => image.url !== result.path) }
                            : scene),
                    }
                    : preset),
            }))
            if (result.historyId !== null) {
                useGenerationStore.setState(state => ({
                    history: state.history.filter(item => item.id !== result.historyId),
                }))
            }
        },
        reportCapabilityFallback: (reason, alternative) => {
            const trimmedReason = reason?.trim() ?? ''
            const trimmedAlternative = alternative?.trim() ?? ''
            const description = trimmedReason && trimmedAlternative
                ? i18n.t(
                    'composition.outputCapabilityFallbackDescription',
                    '{{reason}}\nAlternative: {{alternative}}',
                    { reason: trimmedReason, alternative: trimmedAlternative },
                )
                : trimmedReason || trimmedAlternative || undefined
            toast({
                title: i18n.t(
                    'composition.outputCapabilityFallbackTitle',
                    'Output destination changed for this platform',
                ),
                description,
            })
        },
        updateEncodedVibes: (encodedVibes, context?: SceneEncodedVibeUpdateContext) => {
            const { vibeImages, updateVibeImage } = useCharacterStore.getState()
            let encodedIndex = 0
            for (let index = 0; index < vibeImages.length && encodedIndex < encodedVibes.length; index += 1) {
                if (!vibeImages[index].encodedVibe) {
                    updateVibeImage(vibeImages[index].id, { encodedVibe: encodedVibes[encodedIndex] })
                    encodedIndex += 1
                }
            }

            if (!context?.modelId || !context.vibeAssetIds?.length || encodedVibes.length === 0) return

            const assetIds = context.vibeAssetIds
            const writes: {
                readonly assetId: string
                readonly informationExtracted: number
                readonly encodingBase64: string
            }[] = []
            let nextEncoded = 0
            for (let index = 0; index < assetIds.length && nextEncoded < encodedVibes.length; index += 1) {
                if (context.preEncodedVibes?.[index]) continue
                const assetId = assetIds[index]
                const encodingBase64 = encodedVibes[nextEncoded]
                nextEncoded += 1
                if (!assetId || !encodingBase64) continue
                const ie = context.vibeInfo?.[index] ?? 0.7
                writes.push({
                    assetId,
                    informationExtracted: ie,
                    encodingBase64,
                })
            }
            if (writes.length === 0) return

            void (async () => {
                const keysByAssetId = new Map<string, Set<string>>()
                for (const entry of writes) {
                    try {
                        const key = await putVibeEncoding({
                            assetId: entry.assetId,
                            modelId: context.modelId,
                            informationExtracted: entry.informationExtracted,
                            encodingBase64: entry.encodingBase64,
                        })
                        let set = keysByAssetId.get(entry.assetId)
                        if (!set) {
                            set = new Set<string>()
                            keysByAssetId.set(entry.assetId, set)
                        }
                        set.add(key)
                    } catch (entryError) {
                        console.warn('[SceneGeneration] Failed to persist single Vibe encoding entry.', entryError)
                    }
                }
                if (keysByAssetId.size === 0) return

                const patchVibeList = <T extends { readonly assetId?: string; readonly encodedKeys?: readonly string[] }>(
                    items: readonly T[],
                ): T[] | null => {
                    let changed = false
                    const nextItems = items.map(item => {
                        const added = item.assetId ? keysByAssetId.get(item.assetId) : undefined
                        if (!added) return item
                        const existing = new Set(item.encodedKeys ?? [])
                        let itemChanged = false
                        for (const key of added) {
                            if (!existing.has(key)) {
                                existing.add(key)
                                itemChanged = true
                            }
                        }
                        if (!itemChanged) return item
                        changed = true
                        return { ...item, encodedKeys: [...existing] }
                    })
                    return changed ? nextItems : null
                }

                await useWorkbenchDataStore.getState().updateAtomic(cur => {
                    const nowIso = new Date().toISOString()
                    const nextSharedVibes = patchVibeList(cur.state.shared.refs.vibeImages)
                    let scenesChanged = false
                    const nextScenes: Record<string, (typeof cur.scenes)[string]> = { ...cur.scenes }
                    for (const [sid, sceneRec] of Object.entries(cur.scenes)) {
                        const patched = patchVibeList(sceneRec.own.refs.vibeImages)
                        if (!patched) continue
                        scenesChanged = true
                        nextScenes[sid] = {
                            ...sceneRec,
                            own: {
                                ...sceneRec.own,
                                refs: {
                                    ...sceneRec.own.refs,
                                    vibeImages: patched,
                                },
                            },
                            updatedAt: nowIso,
                        }
                    }
                    if (!nextSharedVibes && !scenesChanged) return null
                    return {
                        ...(nextSharedVibes
                            ? {
                                state: {
                                    ...cur.state,
                                    shared: {
                                        ...cur.state.shared,
                                        refs: {
                                            ...cur.state.shared.refs,
                                            vibeImages: nextSharedVibes,
                                        },
                                    },
                                    updatedAt: nowIso,
                                },
                            }
                            : {}),
                        ...(scenesChanged ? { scenes: nextScenes } : {}),
                    }
                })
            })().catch(error => {
                console.warn('[SceneGeneration] Failed to sync workbench Vibe encoding cache.', error)
            })
        },
        refreshAnlas: slot => {
            void useAuthStore.getState().refreshAnlas(slot)
        },
    }
    return Object.freeze(presentation)
}
