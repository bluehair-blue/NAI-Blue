import { runtimeCapabilities } from './capabilities'

export const QA_APP_IDENTIFIER = 'blue.bluehair.naiblue.qa'

/**
 * Compile-time QA build flag baked in only by `npm run build:qa` (`tauri.qa.conf.json`).
 * Keeps QA storage, backups, agent imports, tagger port, and updater checks completely
 * isolated from the installed production NAI Blue runtime.
 */
export const IS_QA_BUILD = import.meta.env?.VITE_NAI_BLUE_QA === '1'

/**
 * Verifies at native startup that the frontend bundle's QA flag agrees with the
 * Tauri runtime identifier so a mismatched dist/binary pair fails closed before
 * touching storage or backups.
 */
export async function assertQaRuntimeMatchesNative(): Promise<void> {
    if (!runtimeCapabilities.nativePluginRuntime.supported) return
    const { getIdentifier } = await import('@tauri-apps/api/app')
    const nativeIsQa = (await getIdentifier()) === QA_APP_IDENTIFIER
    if (nativeIsQa !== IS_QA_BUILD) {
        throw new Error(
            `NAI Blue runtime mismatch: native identifier QA=${String(nativeIsQa)} does not match frontend QA=${String(IS_QA_BUILD)}. Rebuild with matching config.`,
        )
    }
}
