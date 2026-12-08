import {
    exists,
    mkdir,
    readFile,
    readDir,
    readTextFile,
    rename,
    writeFile,
    writeTextFile,
    type BaseDirectory,
} from '@tauri-apps/plugin-fs'
import { invoke } from '@tauri-apps/api/core'
import { isDesktopRuntime } from './runtime'

export interface NativePathOptions {
    baseDir?: BaseDirectory
}

export interface NativeDirectoryCreateOptions extends NativePathOptions {
    recursive?: boolean
}

const nativeDirectoryAuthorizations = new Map<string, Promise<void>>()

/** Migrates an existing absolute directory into Tauri's persisted filesystem scopes. */
export async function authorizeNativeDirectory(path: string): Promise<void> {
    const normalizedPath = path.trim()
    const activeAuthorization = nativeDirectoryAuthorizations.get(normalizedPath)
    if (activeAuthorization) return activeAuthorization

    const authorization = invoke<void>('authorize_native_directory', { path: normalizedPath })
        .catch((error: unknown) => {
            nativeDirectoryAuthorizations.delete(normalizedPath)
            throw error
        })
    nativeDirectoryAuthorizations.set(normalizedPath, authorization)
    return authorization
}

/**
 * Re-registers saved absolute directories with the image index after a restart.
 * Unlike `authorizeNativeDirectory` this never creates a directory and skips
 * paths that no longer exist; the result lists the directories that were restored.
 */
export async function restoreImageIndexAuthorizedRoots(paths: readonly string[]): Promise<string[]> {
    const uniquePaths = [...new Set(paths.map(path => path.trim()).filter(path => path.length > 0))]
    if (uniquePaths.length === 0 || !isDesktopRuntime) return []
    return invoke<string[]>('restore_image_index_authorized_roots', { paths: uniquePaths })
}

/** Directory facts consumed by Presentation scanners without exposing Tauri types. */
export interface NativeDirectoryEntry {
    name: string
    isDirectory: boolean
    isFile: boolean
    isSymlink: boolean
}

/**
 * Reads UTF-8 text through Tauri's filesystem plugin. Import and backup flows
 * depend on this seam so Presentation receives content without owning native I/O.
 */
export async function readNativeTextFile(path: string): Promise<string> {
    return readTextFile(path)
}

/**
 * Writes UTF-8 text through Tauri's filesystem plugin. Export flows provide the
 * selected path and content, while this adapter contains the native dependency.
 */
export async function writeNativeTextFile(path: string, content: string): Promise<void> {
    return writeTextFile(path, content)
}

/**
 * Writes binary output through Tauri's filesystem plugin. Image tools and scene
 * export produce bytes in Presentation, while this adapter owns native storage.
 */
export async function writeNativeBinaryFile(
    path: string,
    content: Uint8Array,
    options?: NativePathOptions,
): Promise<void> {
    return writeFile(path, content, options)
}

/**
 * Reads binary content through Tauri's filesystem plugin. Image metadata,
 * clipboard, and export flows consume the bytes without importing native I/O.
 */
export async function readNativeBinaryFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
    return readFile(path)
}

/**
 * Checks a native path with an optional scoped base directory. Library and
 * output flows use this before writes while Tauri path semantics stay isolated.
 */
export async function nativePathExists(path: string, options?: NativePathOptions): Promise<boolean> {
    return exists(path, options)
}

/**
 * Creates a native directory with optional scope and recursive behavior. Media
 * flows retain their existing path policy while this adapter owns Tauri mkdir.
 */
export async function createNativeDirectory(
    path: string,
    options?: NativeDirectoryCreateOptions,
): Promise<void> {
    return mkdir(path, options)
}

/**
 * Lists a native directory within an optional base-directory scope. History
 * and scene discovery consume structural entries while Tauri remains isolated.
 */
export async function readNativeDirectory(
    path: string,
    options?: NativePathOptions,
): Promise<NativeDirectoryEntry[]> {
    return readDir(path, options)
}

/**
 * Renames or moves an absolute native path. Scene folder migration decides the
 * source and destination, while this adapter owns the filesystem operation.
 */
export async function renameNativePath(oldPath: string, newPath: string): Promise<void> {
    return rename(oldPath, newPath)
}

/** Atomically publishes one already-written sibling without replacing an external file. */
export async function commitNativeSiblingIfAbsent(
    temporaryPath: string,
    finalPath: string,
): Promise<'committed' | 'destination-exists'> {
    return invoke<'committed' | 'destination-exists'>('commit_native_sibling_if_absent', {
        temporaryPath,
        finalPath,
    })
}
