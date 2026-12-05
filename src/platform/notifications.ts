/**
 * Platform-safe best-effort system notification helper (Phase 8 completion alerts).
 *
 * Dependencies: none (uses standard Web Notification API when permitted; never throws).
 */

export async function sendSystemNotification(title: string, body: string): Promise<boolean> {
    try {
        if (typeof window === 'undefined' || typeof Notification === 'undefined') return false
        if (Notification.permission === 'granted') {
            new Notification(title, { body })
            return true
        }
        if (Notification.permission === 'default') {
            const perm = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission)
            if (perm === 'granted') {
                new Notification(title, { body })
                return true
            }
        }
    } catch {
        // Notification API may be blocked in embedded WebViews or headless tests.
    }
    return false
}
