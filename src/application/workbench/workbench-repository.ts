/**
 * Application ports for workbench persistence and real-disk directory operations (ADR-021).
 *
 * Dependencies: domain/* only (clean hexagonal boundary).
 * Interacts with: application/workbench/workbench-commands.ts,
 * application/workbench/migrate-legacy-to-workbench.ts, services/workbench/tauri-workbench-disk.ts.
 * Why: keeps application use cases and migration logic 100% testable without Tauri/React/Zustand.
 */

export interface WorkbenchStorageRoots {
    readonly outputRoot: string
    readonly presetsRoot: string
    readonly charactersRoot: string
    readonly isMobile: boolean
    readonly isQaBuild: boolean
}

export interface WorkbenchDiskPort {
    getStorageRoots(): Promise<WorkbenchStorageRoots>
    exists(path: string): Promise<boolean>
    mkdir(path: string): Promise<void>
    renameDir(fromPath: string, toPath: string): Promise<void>
    isEmptyDir(path: string): Promise<boolean>
    removeEmptyDir(path: string): Promise<void>
    authorizeDirectory(path: string): Promise<void>
    /** Re-grants scope for an existing directory without creating it; false when it is missing or unreachable. */
    restoreDirectoryAccess?(path: string): Promise<boolean>
    writeBinaryFile?(path: string, bytes: Uint8Array): Promise<void>
}

export interface WorkbenchKeyValueEntry {
    readonly key: string
    readonly value: string | null
}

export interface WorkbenchPersistencePort {
    getItem(key: string): Promise<string | null>
    setItem(key: string, value: string): Promise<void>
    removeItem(key: string): Promise<void>
    commitTransaction(entries: readonly WorkbenchKeyValueEntry[]): Promise<void>
}
