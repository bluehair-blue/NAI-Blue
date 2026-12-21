import { runtimeCapabilities, type RuntimeCapabilities } from '@/platform/capabilities'

/** Rust emits this to the main window after an agent writes a `.ready.json` request into the inbox. */
export const AGENT_INBOX_READY_EVENT = 'agent:inbox-ready'

/**
 * Subscribes to native inbox wakeups. Resolves null when the runtime has no native inbox
 * or the listener could not attach, so the caller keeps its 1-second polling fallback.
 */
export async function subscribeNativeAgentInboxReady(
    onReady: () => void,
    capabilities: RuntimeCapabilities = runtimeCapabilities,
): Promise<(() => void) | null> {
    if (!capabilities.nativePluginRuntime.supported || capabilities.platform !== 'windows') return null
    try {
        const { listen } = await import('@tauri-apps/api/event')
        return await listen(AGENT_INBOX_READY_EVENT, () => { onReady() })
    } catch {
        return null
    }
}
