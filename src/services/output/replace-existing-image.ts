/**
 * Makes room for an image the user chose to overwrite (ADR-023).
 *
 * Dependencies: output platform adapter, image index.
 * Interacts with: services/queue/scene-queue-executor.ts, right before the output transaction.
 * Why: the index keeps the first seed and hash it saw for a path, so writing over the file would leave the
 * new picture described by the old one. Trashing the old entry frees the path and keeps it restorable.
 */

import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { withDuplicateSuffix } from './filename-policy'
import type { OutputWriterDestination } from './output-writer'
import { childOutputRef, parentOutputRef, type OutputFileRef } from './platform-adapter'
import { createRuntimeOutputPlatformAdapter } from './tauri-output-adapter'

/** Returns an undo for a failed save, or null when nothing occupied the name. */
export async function retireReplacedImage(
    destination: OutputWriterDestination,
    folder: { readonly id: string; /** Levels between the registered folder and the image. */ readonly depth: number },
): Promise<(() => Promise<void>) | null> {
    const platform = createRuntimeOutputPlatformAdapter()
    const directory = await platform.resolveDirectory(destination)
    const fileName = destination.fileName
    if (!fileName) return null
    const existing = childOutputRef(directory, fileName)
    if (!await platform.exists(existing)) return null

    let registered: OutputFileRef = directory
    for (let level = 0; level < folder.depth; level += 1) registered = parentOutputRef(registered) ?? registered
    const index = getRuntimeImageIndex()
    const imageId = await index.findImageIdByPath(existing.displayPath)
        // A file placed there outside the app has no entry yet.
        ?? await index.scanFolder(folder.id, registered.displayPath, [directory.displayPath])
            .then(() => index.findImageIdByPath(existing.displayPath))
            .catch(() => null)
    if (imageId !== null) {
        const trashed = await index.trashFiles([imageId])
        if (trashed.status === 'committed') {
            return async () => { await index.restoreTrashedFiles([imageId]) }
        }
    }

    for (let number = 1; number < 10_000; number += 1) {
        const aside = childOutputRef(directory, withDuplicateSuffix(fileName, number))
        if (await platform.exists(aside)) continue
        await platform.rename(existing, aside)
        return () => platform.rename(aside, existing)
    }
    throw new Error(`Unable to move the existing image aside: ${fileName}`)
}
