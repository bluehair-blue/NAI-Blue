import { useEffect, useState } from 'react'
import { relaunchApplication } from '@/lib/app-relaunch'
import { runtimeCapabilities } from '@/platform/capabilities'
import { AlertTriangle, Loader2, RefreshCw, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/use-toast'
import {
    dryRunFullAutoBackup,
    formatAutoBackupTimestamp,
    listFullAutoBackups,
    restoreFullAutoBackup,
    type FullAutoBackupEntry,
} from '@/lib/auto-backup'
import { executeGuardedRestore } from '@/services/backup/backup-restore-coordinator'
import { getSafeErrorGuidance } from '@/services/diagnostics/error-registry'

interface RestoreDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
}

interface PendingFullRestore {
    relPath: string
    description: string
}

export function RestoreDialog({ open, onOpenChange }: RestoreDialogProps) {
    const { t } = useTranslation()
    const [entries, setEntries] = useState<FullAutoBackupEntry[]>([])
    const [selectedRelPath, setSelectedRelPath] = useState('')
    const [loading, setLoading] = useState(false)
    const [restoring, setRestoring] = useState(false)
    const [pendingRestore, setPendingRestore] = useState<PendingFullRestore | null>(null)

    const reload = async () => {
        setLoading(true)
        try {
            const nextEntries = await listFullAutoBackups()
            setEntries(nextEntries)
            setSelectedRelPath((current) => current || nextEntries[0]?.relPath || '')
        } catch (error) {
            console.error('[AutoBackup] Failed to list disk snapshots:', error)
            const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.list-snapshots', category: 'persistence' })
            toast({
                title: t('settingsPage.backup.snapshotListFailed'),
                description: guidance.cause,
                variant: 'destructive',
            })
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        if (open) void reload()
    }, [open])

    const restartAfterRestore = async () => {
        try {
            if (runtimeCapabilities.nativePluginRuntime.supported) {
                await relaunchApplication()
                return
            }
        } catch (error) {
            console.error('[AutoBackup] Relaunch failed:', error)
        }
        window.location.reload()
    }

    // Dry-run first, then hand the immutable selection to an in-app dialog;
    // Android WebView does not reliably surface native JavaScript prompts.
    const handleRestore = async () => {
        if (!selectedRelPath) return
        const entry = entries.find((item) => item.relPath === selectedRelPath)
        const label = entry ? formatAutoBackupTimestamp(entry.timestamp) : selectedRelPath

        setRestoring(true)
        try {
            const dryRun = await dryRunFullAutoBackup(selectedRelPath)
            if (!dryRun.canRestore) {
                throw new Error(dryRun.errors.map(issue => `${issue.code}: ${issue.message}`).join('\n'))
            }
            setPendingRestore({
                relPath: selectedRelPath,
                description: [
                    t('settingsPage.backup.confirmRestoreDesc'),
                    '',
                    label,
                    `Dry run: ${dryRun.restoreKeys.length} store(s) ready, ${dryRun.ignoredKeys.length} ignored`,
                    ...dryRun.ignoredKeys.slice(0, 5).map(item => `- ${item.key} (${item.reason})`),
                    dryRun.ignoredKeys.length > 5 ? `- +${dryRun.ignoredKeys.length - 5} more` : '',
                    dryRun.credentialReentryRequired
                        ? t('settingsPage.backup.credentialReentryRequired')
                        : '',
                    t('settingsPage.backup.restoreWarning'),
                ].filter(Boolean).join('\n'),
            })
        } catch (error) {
            console.error('[AutoBackup] Disk snapshot restore failed:', error)
            const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.restore-snapshot', category: 'persistence' })
            toast({
                title: t('settingsPage.backup.importFailed'),
                description: guidance.cause,
                variant: 'destructive',
            })
        } finally {
            setRestoring(false)
        }
    }

    const applyPendingRestore = async () => {
        if (!pendingRestore) return
        setRestoring(true)
        try {
            const guarded = await executeGuardedRestore(async () => {
                const result = await restoreFullAutoBackup(pendingRestore.relPath)
                if (result.failed.length > 0) {
                    return { restored: result.success, failed: result.failed }
                }
                return { restored: result.success, failed: [] }
            }, { scope: 'full' })
            if (guarded.blockedReason) {
                toast({
                    title: t('settingsPage.backup.importFailed'),
                    description: guarded.blockedReason,
                    variant: 'destructive',
                })
                return
            }
            if (!guarded.result || (guarded.result.failed?.length ?? 0) > 0) {
                throw new Error(`Restore verification failed for: ${guarded.result?.failed?.join(', ') ?? 'unknown'}`)
            }
            toast({
                title: t('settingsPage.backup.imported'),
                description: t('settingsPage.backup.importedDesc', { success: guarded.result.restored?.length ?? 0 }),
                variant: 'success',
            })
            // Hydrated stores still contain the pre-restore state. Restart
            // before releasing this modal so no live writer can overwrite the
            // verified restore with stale in-memory data.
            await restartAfterRestore()
        } catch (error) {
            console.error('[AutoBackup] Disk snapshot restore failed:', error)
            const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.restore-snapshot', category: 'persistence' })
            toast({
                title: t('settingsPage.backup.importFailed'),
                description: guidance.cause,
                variant: 'destructive',
            })
        } finally {
            setRestoring(false)
        }
    }

    return (
        <>
        <Dialog open={open} onOpenChange={(nextOpen) => !restoring && onOpenChange(nextOpen)}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t('settingsPage.backup.restoreSnapshots')}</DialogTitle>
                    <DialogDescription>
                        {t('settingsPage.backup.restoreSnapshotsDesc')}
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>
                            {loading
                                ? t('settingsPage.backup.loadingSnapshots')
                                : t('settingsPage.backup.snapshotCount', { count: entries.length })}
                        </span>
                        <Button variant="ghost" size="sm" onClick={reload} disabled={loading || restoring}>
                            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                            {t('common.change', 'Refresh')}
                        </Button>
                    </div>

                    {entries.length > 0 ? (
                        <Select value={selectedRelPath} onValueChange={setSelectedRelPath} disabled={restoring}>
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {entries.map((entry) => (
                                    <SelectItem key={entry.relPath} value={entry.relPath}>
                                        {formatAutoBackupTimestamp(entry.timestamp)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    ) : (
                        <div className="rounded-lg border border-border/50 bg-muted/20 p-4 text-sm text-muted-foreground">
                            {t('settingsPage.backup.snapshotEmpty')}
                        </div>
                    )}

                    <div className="flex items-start gap-2 rounded-control border border-warning/30 bg-warning/5 p-3 text-xs leading-relaxed text-warning">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t('settingsPage.backup.restoreWarning')}</span>
                    </div>
                </div>

                <DialogFooter className="sm:justify-end">
                    <div className="flex gap-2">
                        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={restoring}>
                            {t('common.cancel', 'Close')}
                        </Button>
                        <Button onClick={handleRestore} disabled={!selectedRelPath || restoring || entries.length === 0}>
                            {restoring ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <RotateCcw className="h-4 w-4" />
                            )}
                            {t('settingsPage.backup.snapshotRestore')}
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
        <ConfirmDialog
            open={pendingRestore !== null}
            onOpenChange={(nextOpen) => {
                if (!nextOpen && !restoring) setPendingRestore(null)
            }}
            title={t('settingsPage.backup.confirmRestore')}
            description={pendingRestore?.description}
            confirmText={t('settingsPage.backup.confirmRestore')}
            cancelText={t('common.cancel')}
            variant="destructive"
            busy={restoring}
            onConfirm={applyPendingRestore}
        />
        </>
    )
}
