/**
 * Single source of truth for the directory and name request of a generated image (ADR-023).
 *
 * Dependencies: domain/image-output/output-naming.ts, domain/workbench/folder-tree.ts.
 * Interacts with: services/output/scene-output-store.ts (persistence), workbench, production and
 * agent Scene planners, and the Scene rename command.
 */

import { isPathUnder, joinDiskPath, normalizeDiskPath, sanitizeDiskFolderSegment } from '@/domain/workbench/folder-tree'
import {
    normalizeSceneOutputSettings,
    resolveOutputNameRequest,
    sequenceFileStem,
    SINGLE_IMAGE_SCENE_ID,
    type OutputNameRequest,
    type SceneFolderAssignment,
    type SceneOutputSettings,
} from './output-naming'

export type SceneOutputCollection = Readonly<Record<string, SceneOutputSettings>>

/** Folder name for a Scene that is free among its siblings; compares the way Windows does. */
export function allocateSceneFolderSegment(input: {
    readonly sceneName: string
    readonly occupiedSegments: readonly string[]
}): string {
    const occupied = new Set(input.occupiedSegments.map(segment => segment.toLowerCase()))
    const base = sanitizeDiskFolderSegment(input.sceneName).segment
    if (!occupied.has(base.toLowerCase())) return base
    for (let index = 1; ; index += 1) {
        const candidate = sanitizeDiskFolderSegment(`${base.slice(0, 88)}_${index}`).segment
        if (!occupied.has(candidate.toLowerCase())) return candidate
    }
}

/** First path component under `parentPath` for every registered folder below it; a Scene must not share those. */
export function childSegmentsUnder(parentPath: string, folderPaths: Iterable<string>): string[] {
    const parent = normalizeDiskPath(parentPath)
    const out: string[] = []
    for (const path of folderPaths) {
        const normalized = normalizeDiskPath(path)
        if (normalized.length <= parent.length || !isPathUnder(normalized, parent)) continue
        out.push(normalized.slice(parent.length + 1).split('/')[0])
    }
    return out
}

export interface SceneOutputTargetInput {
    readonly sceneOutputs: SceneOutputCollection | undefined
    readonly sceneId: string
    readonly sceneName: string
    readonly parentFolderId: string
    readonly parentDirectory: string
    /** Directories of every registered folder, so a Scene never moves into one of them. */
    readonly folderPaths: Iterable<string>
    /** Extra level inside the Scene folder (production character split). */
    readonly childSegment?: string | null
    /** The user chose this exact directory for the run; no Scene folder is added. */
    readonly exactDirectory?: boolean
    readonly at: Date
    readonly allowOverwrite: boolean
}

export interface SceneOutputTarget {
    readonly directory: string
    readonly parentDirectory: string
    /** Folders added below the parent, outermost first. */
    readonly segments: readonly string[]
    /** Null when the image is saved straight into the chosen folder. */
    readonly folder: SceneFolderAssignment | null
    readonly name: OutputNameRequest
    /** First candidate; the allocator adds a number when it is taken. */
    readonly fileStem: string
}

/** Keeps a remembered folder, or picks a free one when the Scene is new or moved to another parent. */
export function resolveSceneFolder(input: Pick<
    SceneOutputTargetInput,
    'sceneOutputs' | 'sceneId' | 'sceneName' | 'parentFolderId' | 'parentDirectory' | 'folderPaths'
>): SceneFolderAssignment {
    const remembered = input.sceneOutputs?.[input.sceneId]?.folder
    if (remembered !== undefined && remembered.parentFolderId === input.parentFolderId) return remembered
    const siblings = Object.entries(input.sceneOutputs ?? {}).flatMap(([sceneId, settings]) => (
        sceneId !== input.sceneId && settings.folder?.parentFolderId === input.parentFolderId
            ? [settings.folder.segment]
            : []
    ))
    return {
        segment: allocateSceneFolderSegment({
            sceneName: input.sceneName,
            occupiedSegments: [...siblings, ...childSegmentsUnder(input.parentDirectory, input.folderPaths)],
        }),
        parentFolderId: input.parentFolderId,
        sceneName: input.sceneName,
    }
}

export function resolveSceneOutputTarget(input: SceneOutputTargetInput): SceneOutputTarget {
    const single = input.sceneId === SINGLE_IMAGE_SCENE_ID
    const folder = single || input.exactDirectory === true ? null : resolveSceneFolder(input)
    const name = resolveOutputNameRequest({
        settings: normalizeSceneOutputSettings(input.sceneOutputs?.[input.sceneId]),
        at: input.at,
        allowOverwrite: input.allowOverwrite,
    })
    const segments = [folder?.segment, input.childSegment].filter((segment): segment is string => Boolean(segment))
    return {
        directory: segments.length === 0 ? input.parentDirectory : joinDiskPath(input.parentDirectory, ...segments),
        parentDirectory: input.parentDirectory,
        segments,
        folder,
        name,
        fileStem: name.kind === 'sequence' ? sequenceFileStem(name.rule, name.issued + 1) : name.stem,
    }
}
