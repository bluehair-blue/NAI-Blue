/**
 * Runtime startup adapter wiring IndexedDB + Tauri disk port into the ADR-021
 * 1.5.1 → Workbench migration engine.
 *
 * Dependencies: application/workbench/migrate-legacy-to-workbench.ts,
 * lib/indexed-db.ts, services/workbench/tauri-workbench-disk.ts.
 * Interacts with: src/main.tsx (`runStartupMigrations`), backup restore flow.
 */

import {
    planLegacyToWorkbenchMigration,
    runLegacyToWorkbenchMigration,
    type WorkbenchMigrationPlanSummary,
    type WorkbenchMigrationResult,
} from '@/application/workbench/migrate-legacy-to-workbench'
import type { WorkbenchPersistencePort } from '@/application/workbench/workbench-repository'
import {
    FOLDER_MIGRATION_MAP_STORE_KEY,
    getIndexedDBItemStrict,
    PROMPT_PRESETS_STORE_KEY,
    removeIndexedDBItemStrict,
    setIndexedDBItemStrict,
    WORKBENCH_MIGRATION_JOURNAL_STORE_KEY,
    WORKBENCH_MIGRATION_SNAPSHOT_STORE_KEY,
    WORKBENCH_SCENES_STORE_KEY,
    WORKBENCH_STATE_STORE_KEY,
    writeIndexedDBTransaction,
} from '@/lib/indexed-db'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'
import {
    createTauriWorkbenchDiskPort,
    type TauriWorkbenchDiskOptions,
} from '@/services/workbench/tauri-workbench-disk'

const indexedDbWorkbenchPersistence: WorkbenchPersistencePort = {
    getItem: getIndexedDBItemStrict,
    setItem: setIndexedDBItemStrict,
    removeItem: removeIndexedDBItemStrict,
    commitTransaction: writeIndexedDBTransaction,
}

async function readSettingsOutputPathOptions(): Promise<TauriWorkbenchDiskOptions> {
    try {
        const raw = await getIndexedDBItemStrict('nai-blue-settings')
        if (!raw) return {}
        const parsed = JSON.parse(raw) as { state?: { sceneSavePath?: string; useAbsoluteScenePath?: boolean; savePath?: string; useAbsolutePath?: boolean } }
        const state = parsed?.state
        if (!state) return {}
        const customOutputPath = state.sceneSavePath?.trim() || state.savePath?.trim()
        const useAbsoluteOutputPath = state.sceneSavePath?.trim()
            ? Boolean(state.useAbsoluteScenePath)
            : Boolean(state.useAbsolutePath)
        return { customOutputPath, useAbsoluteOutputPath }
    } catch {
        return {}
    }
}

export async function previewWorkbenchMigrationStartup(): Promise<WorkbenchMigrationPlanSummary> {
    const diskOptions = await readSettingsOutputPathOptions()
    return planLegacyToWorkbenchMigration({
        storage: indexedDbWorkbenchPersistence,
        disk: createTauriWorkbenchDiskPort(diskOptions),
    })
}

export async function runWorkbenchMigrationStartup(): Promise<WorkbenchMigrationResult> {
    const diskOptions = await readSettingsOutputPathOptions()
    return runLegacyToWorkbenchMigration({
        storage: indexedDbWorkbenchPersistence,
        disk: createTauriWorkbenchDiskPort(diskOptions),
    })
}

/**
 * Resets all workbench keys & migration markers after restoring a legacy 1.5.1 backup so
 * the next startup cleanly re-migrates the restored dataset (ADR-021 #9).
 */
export async function resetWorkbenchMigrationForLegacyBackupRestore(): Promise<void> {
    await writeIndexedDBTransaction([
        { key: WORKBENCH_MIGRATION_JOURNAL_STORE_KEY, value: null },
        { key: WORKBENCH_MIGRATION_SNAPSHOT_STORE_KEY, value: null },
        { key: FOLDER_MIGRATION_MAP_STORE_KEY, value: null },
        { key: WORKBENCH_STATE_STORE_KEY, value: null },
        { key: WORKBENCH_SCENES_STORE_KEY, value: null },
        { key: PROMPT_PRESETS_STORE_KEY, value: null },
    ])
    useWorkbenchDataStore.getState().resetInMemory()
}
