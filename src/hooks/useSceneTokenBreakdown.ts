import { useEffect, useRef, useState } from 'react'
import type { SceneTokenBreakdown } from '@/domain/tokenizer/types'
import { resolveEffectiveSceneParts } from '@/domain/workbench/prompt-flow'
import type {
    PromptPresetRecord,
    SceneWorkbenchRecord,
    WorkbenchCharacterRecord,
    WorkbenchStateDocument,
} from '@/domain/workbench/types'
import {
    computeSceneTokenBreakdownAsync,
    preloadTokenizerForModel,
} from '@/services/tokenizer/tokenizer-runtime'

const DEBOUNCE_MS = 120

/**
 * Computes real Qwen 3.5 / T5 token counts and per-part breakdown off the main
 * thread whenever the active scene's prompt, UC, settings, or characters change.
 */
export function useSceneTokenBreakdown(input: {
    readonly state: WorkbenchStateDocument
    readonly scene: SceneWorkbenchRecord | null
    readonly presets: readonly PromptPresetRecord[]
    readonly characters: readonly WorkbenchCharacterRecord[]
}): {
    readonly breakdown: SceneTokenBreakdown | null
    readonly loading: boolean
} {
    const { state, scene, presets, characters } = input
    const [breakdown, setBreakdown] = useState<SceneTokenBreakdown | null>(null)
    const [loading, setLoading] = useState(false)
    const seqRef = useRef(0)

    const modelId = scene
        ? resolveEffectiveSceneParts(state, scene).settings.model
        : state.shared.settings.model

    useEffect(() => {
        if (!scene) return
        void preloadTokenizerForModel(modelId)
    }, [scene, modelId])

    useEffect(() => {
        if (!scene) {
            setBreakdown(null)
            setLoading(false)
            return
        }

        const seq = ++seqRef.current
        setLoading(true)
        const timer = setTimeout(() => {
            void computeSceneTokenBreakdownAsync({
                state,
                scene,
                presets,
                characters,
            })
                .then((result) => {
                    if (seq !== seqRef.current) return
                    setBreakdown(result)
                    setLoading(false)
                })
                .catch(() => {
                    if (seq !== seqRef.current) return
                    setLoading(false)
                })
        }, DEBOUNCE_MS)

        return () => clearTimeout(timer)
    }, [state, scene, presets, characters])

    return { breakdown, loading }
}
