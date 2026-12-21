/**
 * Tauri real-disk adapter implementing WorkbenchDiskPort (ADR-021 #2, #3, #8).
 *
 * Dependencies: @tauri-apps/api/core, @tauri-apps/plugin-fs, platform/{runtime,qa-runtime,storage}.ts.
 * Interacts with: lib/workbench-migration-startup.ts, application/workbench/workbench-commands.ts.
 * Why: isolates filesystem & directory-authorization IPC behind WorkbenchDiskPort so
 * migration and commands run cleanly in both Tauri desktop/Android and Vitest in-memory tests.
 */

import { invoke } from '@tauri-apps/api/core'
import {
    exists as fsExists,
    mkdir as fsMkdir,
    readDir as fsReadDir,
    remove as fsRemove,
    rename as fsRename,
    writeFile as fsWriteFile,
} from '@tauri-apps/plugin-fs'
import type { WorkbenchDiskPort, WorkbenchStorageRoots } from '@/application/workbench/workbench-repository'
import { isPathUnder, joinDiskPath, normalizeDiskPath } from '@/domain/workbench/folder-tree'
import { IS_QA_BUILD } from '@/platform/qa-runtime'
import { isMobileRuntime, runtimeCapabilities } from '@/platform/runtime'
import { getMediaStorageRoot } from '@/platform/storage'

export interface TauriWorkbenchDiskOptions {
    /** Optional user-configured scene/output save path from settings-store. */
    readonly customOutputPath?: string
    readonly useAbsoluteOutputPath?: boolean
}

export function createTauriWorkbenchDiskPort(
    options: TauriWorkbenchDiskOptions = {},
): WorkbenchDiskPort {
    const hasNativeFs = (): boolean => runtimeCapabilities.nativePluginRuntime.supported

    const resolveMediaRoot = async (): Promise<string> => (
        hasNativeFs()
            ? normalizeDiskPath(await getMediaStorageRoot())
            : (IS_QA_BUILD ? 'QA_APPDATA' : 'LOCAL_PICTURES')
    )

    // Defense-in-depth fail-closed QA confinement: QA builds may NEVER mutate or authorize paths outside QA AppData.
    const assertQaConfinement = async (targetPath: string, operation: string): Promise<void> => {
        if (!IS_QA_BUILD) return
        const qaRoot = await resolveMediaRoot()
        if (!isPathUnder(targetPath, qaRoot)) {
            throw new Error(`QA 격리 모드에서는 QA 앱 데이터 폴더(${qaRoot}) 아래만 등록·수정할 수 있어요 (${operation}: ${targetPath})`)
        }
    }

    return {
        async getStorageRoots(): Promise<WorkbenchStorageRoots> {
            const mediaRoot = await resolveMediaRoot()

            const defaultOutput = joinDiskPath(mediaRoot, 'NAI_Blue_Output')
            // QA builds MUST stay strictly inside QA AppData even when migrating copied 1.5.1 settings.
            const outputRoot = !IS_QA_BUILD && !isMobileRuntime && options.useAbsoluteOutputPath && options.customOutputPath?.trim()
                ? normalizeDiskPath(options.customOutputPath)
                : !IS_QA_BUILD && options.customOutputPath?.trim() && !options.useAbsoluteOutputPath
                    ? joinDiskPath(mediaRoot, options.customOutputPath)
                    : defaultOutput

            const libraryRoot = joinDiskPath(mediaRoot, 'NAI_Blue_Library')
            return {
                outputRoot,
                presetsRoot: joinDiskPath(libraryRoot, 'Presets'),
                charactersRoot: joinDiskPath(libraryRoot, 'Characters'),
                isMobile: isMobileRuntime,
                isQaBuild: IS_QA_BUILD,
            }
        },

        async exists(path: string): Promise<boolean> {
            if (!hasNativeFs()) return false
            try {
                return await fsExists(path)
            } catch {
                return false
            }
        },

        async mkdir(path: string): Promise<void> {
            await assertQaConfinement(path, 'mkdir')
            if (!hasNativeFs()) return
            await fsMkdir(path, { recursive: true })
        },

        async renameDir(fromPath: string, toPath: string): Promise<void> {
            await assertQaConfinement(fromPath, 'renameDir(from)')
            await assertQaConfinement(toPath, 'renameDir(to)')
            if (!hasNativeFs()) return
            await fsRename(fromPath, toPath)
        },

        async isEmptyDir(path: string): Promise<boolean> {
            if (!hasNativeFs()) return true
            try {
                const entries = await fsReadDir(path)
                return entries.length === 0
            } catch {
                return false
            }
        },

        async removeEmptyDir(path: string): Promise<void> {
            await assertQaConfinement(path, 'removeEmptyDir')
            if (!hasNativeFs()) return
            if (!(await this.isEmptyDir(path))) return
            await fsRemove(path, { recursive: false })
        },

        async authorizeDirectory(path: string): Promise<void> {
            await assertQaConfinement(path, 'authorizeDirectory')
            if (!hasNativeFs() || isMobileRuntime) return
            await invoke('authorize_native_directory', { path })
        },

        async restoreDirectoryAccess(path: string): Promise<boolean> {
            await assertQaConfinement(path, 'restoreDirectoryAccess')
            if (!hasNativeFs() || isMobileRuntime) return true
            const restored = await invoke<string[]>('restore_image_index_authorized_roots', { paths: [path] })
            return restored.length > 0
        },

        async writeBinaryFile(path: string, bytes: Uint8Array): Promise<void> {
            await assertQaConfinement(path, 'writeBinaryFile')
            if (!hasNativeFs()) {
                throw new Error('네이티브 파일 시스템을 사용할 수 없어 디스크에 저장하지 못했어요.')
            }
            await fsWriteFile(path, bytes)
        },
    }
}
