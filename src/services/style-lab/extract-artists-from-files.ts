/**
 * Extracts artist tags from one or more PNG/WebP/JPEG files using Phase 4 metadata parser.
 * Reads ONLY positive prompt fields (never negative prompts) and isolates per-file errors.
 */

import { parseMetadataFromFile } from '@/lib/metadata-parser'
import { extractArtistTagsFromText } from '@/lib/style-lab'

export interface ExtractArtistsFromFilesResult {
    readonly extractedArtists: readonly string[]
    readonly processedFiles: number
    readonly failedFiles: number
}

export async function extractArtistsFromImageFiles(
    files: readonly File[],
): Promise<ExtractArtistsFromFilesResult> {
    const found = new Map<string, string>()
    let processedFiles = 0
    let failedFiles = 0

    for (const file of files) {
        try {
            const meta = await parseMetadataFromFile(file)
            if (!meta) continue
            processedFiles += 1

            const positiveChunks = [
                meta.v4_prompt?.caption?.base_caption,
                meta.prompt,
                meta.promptParts?.base,
                meta.promptParts?.additional,
                meta.promptParts?.detail,
            ].filter((chunk): chunk is string => typeof chunk === 'string' && chunk.trim().length > 0)

            if (positiveChunks.length === 0) continue
            const extracted = extractArtistTagsFromText(positiveChunks.join(', '))
            for (const item of extracted) {
                const name = item.tag.trim()
                if (!name) continue
                const key = name.toLowerCase()
                if (!found.has(key)) found.set(key, name)
            }
        } catch {
            failedFiles += 1
        }
    }

    return {
        extractedArtists: [...found.values()],
        processedFiles,
        failedFiles,
    }
}
