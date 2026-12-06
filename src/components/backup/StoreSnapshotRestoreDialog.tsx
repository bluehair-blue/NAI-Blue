import { useEffect, useMemo, useState } from 'react'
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
    dryRunStoreSnapshot,
    formatStoreSnapshotTimestamp,
    listStoreSnapshots,
    restoreStoreSnapshot,
    type StoreSnapshotGroup,
} from '@/lib/store-snapshots'
import { executeGuardedRestore } from '@/services/backup/backup-restore-coordinator'
import { getSafeErrorGuidance } from '@/services/diagnostics/error-registry'

interface StoreSnapshotRestoreDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
}

interface PendingStoreRestore {
    storeKey: StoreSnapshotGroup['storeKey']
    relPath: string
    description: string
}

export function StoreSnapshotRestoreDialog({ open, onOpenChange }: StoreSnapshotRestoreDialogProps) {
    const { t } = useTranslation()
    const [groups, setGroups] = useState<StoreSnapshotGroup[]>([])
    const [selectedStoreKey, setSelectedStoreKey] = useState('')
    const [selectedRelPath, setSelectedRelPath] = useState('')
    const [loading, setLoading] = useState(false)
    const [restoring, setRestoring] = useState(false)
    const [pendingRestore, setPendingRestore] = useState<PendingStoreRestore | null>(null)

    const selectedGroup = useMemo(
        () => groups.find((group) => group.storeKey === selectedStoreKey),
        [groups, selectedStoreKey],
    )

    const reload = async () => {
        setLoading(true)
        try {
            const nextGroups = await listStoreSnapshots()
            setGroups(nextGroups)
            const nextGroup = nextGroups.find((group) => group.storeKey === selectedStoreKey) ?? nextGroups[0]
            setSelectedStoreKey(nextGroup?.storeKey ?? '')
            setSelectedRelPath(nextGroup?.entries[0]?.relPath ?? '')
        } catch (error) {
            console.error('[StoreSnapshot] Failed to list store snapshots:', error)
            const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.list-store-snapshots', category: 'persistence' })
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

    const handleStoreChange = (storeKey: string) => {
        const group = groups.find((item) => item.storeKey === storeKey)
        setSelectedStoreKey(storeKey)
        setSelectedRelPath(group?.entries[0]?.relPath ?? '')
    }

    const restartAfterRestore = async () => {
        try {
            if (runtimeCapabilities.nativePluginRuntime.supported) {
                await relaunchApplication()
                return
            }
        } catch (error) {
            console.error('[StoreSnapshot] Relaunch failed:', error)
        }
        window.location.reload()
    }

    // Keep the dry-run and destructive confirmation inside the React tree so
    // desktop and Android share the same accessible restore gate.
    const handleRestore = async () => {
        if (!selectedGroup || !selectedRelPath) return

        const entry = selectedGroup.entries.find((item) => item.relPath === selectedRelPath)
        const label = entry ? formatStoreSnapshotTimestamp(entry.timestamp) : selectedRelPath
        setRestoring(true)
        try {
            const dryRun = await dryRunStoreSnapshot(selectedGroup.storeKey, selectedRelPath)
            if (!dryRun.canRestore) {
                throw new Error(dryRun.errors.map(issue => `${issue.code}: ${issue.message}`).join('\n'))
            }
            setPendingRestore({
                storeKey: selectedGroup.storeKey,
                relPath: selectedRelPath,
                description: [
                    t('settingsPage.backup.confirmRestoreDesc'),
                    '',
                    selectedGroup.storeKey,
                    label,
                    `Dry run: ${dryRun.restoreKeys.length} store(s) ready`,
                    dryRun.credentialReentryRequired
                        ? t('settingsPage.backup.credentialReentryRequired')
                        : '',
                    t('settingsPage.backup.restoreWarning'),
                ].filter(Boolean).join('\n'),
            })
        } catch (error) {
            console.error('[StoreSnapshot] Store snapshot restore failed:', error)
            const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.restore-store-snapshot', category: 'persistence' })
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
                const result = await restoreStoreSnapshot(pendingRestore.storeKey, pendingRestore.relPath)
                if (result.failed.length > 0) {
                    return { restored: result.success, failed: result.failed }
                }
                return { restored: result.success, failed: [] }
            }, { scope: 'single-store', storeKey: pendingRestore.storeKey })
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
            // Keep the dialog locked until restart so hydrated pre-restore
            // state cannot write over the verified snapshot.
            await restartAfterRestore()
        } catch (error) {
            console.error('[StoreSnapshot] Store snapshot restore failed:', error)
            const { guidance } = getSafeErrorGuidance(error, { operation: 'backup.restore-store-snapshot', category: 'persistence' })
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
                    <DialogTitle>{t('settingsPage.backup.restoreStoreSnapshots')}</DialogTitle>
                    <DialogDescription>
                        {t('settingsPage.backup.restoreStoreSnapshotsDesc')}
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>
                            {loading
                                ? t('settingsPage.backup.loadingSnapshots')
                                : t('settingsPage.backup.storeSnapshotCount', { count: groups.length })}
                        </span>
                        <Button variant="ghost" size="sm" onClick={reload} disabled={loading || restoring}>
                            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                            {t('common.change', 'Refresh')}
                        </Button>
                    </div>

                    {groups.length > 0 && selectedGroup ? (
                        <div className="space-y-3">
                            <div className="space-y-1">
                                <p className="text-xs font-medium text-muted-foreground">
                                    {t('settingsPage.backup.storeSnapshotSelectStore')}
                                </p>
                                <Select value={selectedStoreKey} onValueChange={handleStoreChange} disabled={restoring}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {groups.map((group) => (
                                            <SelectItem key={group.storeKey} value={group.storeKey}>
                                                {group.storeKey.replace(/^nai-blue-/, '')}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>

                            <div className="space-y-1">
                                <p className="text-xs font-medium text-muted-foreground">
                                    {t('settingsPage.backup.storeSnapshotSelectSnapshot')}
                                </p>
                                <Select value={selectedRelPath} onValueChange={setSelectedRelPath} disabled={restoring}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {selectedGroup.entries.map((entry) => (
                                            <SelectItem key={entry.relPath} value={entry.relPath}>
                                                {formatStoreSnapshotTimestamp(entry.timestamp)}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                    ) : (
                        <div className="rounded-lg border border-border/50 bg-muted/20 p-4 text-sm text-muted-foreground">
                            {t('settingsPage.backup.storeSnapshotEmpty')}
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
                        <Button onClick={handleRestore} disabled={!selectedGroup || !selectedRelPath || restoring}>
                            {restoring ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <RotateCcw className="h-4 w-4" />
                            )}
                            {t('settingsPage.backup.storeSnapshotRestore')}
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
