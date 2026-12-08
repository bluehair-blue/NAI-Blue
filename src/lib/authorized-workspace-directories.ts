/**
 * Boot-time restoration of image-index access to saved absolute workspace directories.
 *
 * Kept separate from `image-index-startup.ts` because the settings store calls it during
 * folder-authority initialization, and that startup module itself reads the settings store.
 */

import { resolveGenerationFolderV2, type GenerationFolderDocument } from '@/domain/generation-folders'
import { restoreImageIndexAuthorizedRoots } from '@/platform/native-file-system'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'

export interface AuthorizedWorkspaceSettings {
    readonly savePath: string
    readonly useAbsolutePath: boolean
    readonly sceneSavePath?: string
    readonly useAbsoluteScenePath?: boolean
    readonly libraryPath?: string
    readonly useAbsoluteLibraryPath?: boolean
}

const ABSOLUTE_PATH_PATTERN = /^[A-Za-z]:[\\/]|^\\\\|^\//

/** Absolute directories the workspace reads images from; relative ones live under Pictures and need no grant. */
export function collectAuthorizedWorkspaceDirectories(
    folderDoc: GenerationFolderDocument | null,
    settings: AuthorizedWorkspaceSettings,
): string[] {
    const directories = new Map<string, string>()
    const add = (raw: string | null | undefined): void => {
        const path = raw?.trim() ?? ''
        if (!ABSOLUTE_PATH_PATTERN.test(path)) return
        const key = path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        if (!directories.has(key)) directories.set(key, path)
    }

    if (folderDoc !== null) {
        const defaults = { directory: settings.savePath, useAbsolutePath: settings.useAbsolutePath }
        for (const folder of folderDoc.folders) {
            add(resolveGenerationFolderV2(folderDoc, folder.id, defaults)?.directory)
        }
    }
    if (settings.useAbsolutePath) add(settings.savePath)
    if (settings.useAbsoluteScenePath) add(settings.sceneSavePath)
    if (settings.useAbsoluteLibraryPath) add(settings.libraryPath)
    return [...directories.values()]
}

/**
 * The Rust index starts each run with only Pictures and AppData authorized, so a custom
 * output directory cannot be scanned or modified until it is registered again.
 * Failures are reported and swallowed: startup must not depend on this.
 */
export async function restoreAuthorizedWorkspaceDirectories(
    folderDoc: GenerationFolderDocument | null,
    settings: AuthorizedWorkspaceSettings,
    restoreRoots: (paths: readonly string[]) => Promise<string[]> = restoreImageIndexAuthorizedRoots,
): Promise<string[]> {
    try {
        const paths = collectAuthorizedWorkspaceDirectories(folderDoc, settings)
        if (paths.length === 0) return []
        return await restoreRoots(paths)
    } catch (error) {
        try {
            reportDiagnostic(error, {
                operation: 'image-index.startup',
                stage: 'restore-authorized-roots',
                category: 'local_io',
                severity: 'warning',
                recoverable: true,
            })
        } catch {
            // The diagnostic store may not be ready this early in startup.
        }
        return []
    }
}
