import { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter, Navigate, Outlet, Routes, Route } from 'react-router'
import { Toaster } from '@/components/ui/toaster'
import { DiagnosticsSurface } from '@/components/diagnostics/DiagnosticsSurface'
import { ApiTokenDialog } from '@/components/credentials/ApiTokenDialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { RuntimeProviders } from '@/components/runtime/RuntimeProviders'
import { WorkbenchBackendProvider } from '@/composition-root/workbench-backend-provider'
import { useTrashStore } from '@/stores/trash-store'
import { pruneExpiredTrashItems } from '@/services/trash/asset-trash-service'

const AppShell = lazy(() => import('@/components/shell/AppShell').then(module => ({ default: module.AppShell })))
const ImagesPage = lazy(() => import('@/pages/ImagesPage').then(module => ({ default: module.ImagesPage })))
const PresetsPage = lazy(() => import('@/pages/LibraryWorkbenchPage').then(module => ({ default: module.PresetsPage })))
const CharactersPage = lazy(() => import('@/pages/LibraryWorkbenchPage').then(module => ({ default: module.CharactersPage })))
const Settings = lazy(() => import('@/pages/Settings'))
const ToolsMode = lazy(() => import('@/pages/ToolsMode'))
const StyleLab = lazy(() => import('@/pages/StyleLab'))
const DataHub = lazy(() => import('@/pages/DataHub'))

function RouteLoadingFallback() {
    return (
        <div className="flex h-full min-h-[320px] items-center justify-center" role="status" aria-label="Loading">
            <div className="h-6 w-6 rounded-full border-2 border-muted-foreground/30 border-t-foreground animate-spin" />
        </div>
    )
}

/**
 * Depends on the persisted trash journal and runs beside the app router so
 * expiration is enforced at startup, not only when a user visits /trash.
 * Re-running after hydration or a new deletion is harmless and removes only
 * entries whose 30-day deadline has actually elapsed.
 */
function TrashRetentionSweep() {
    const items = useTrashStore(state => state.items)
    const removeMany = useTrashStore(state => state.removeMany)

    useEffect(() => {
        let disposed = false
        void pruneExpiredTrashItems(items).then(expiredIds => {
            if (!disposed && expiredIds.length > 0) removeMany(expiredIds)
        })
        return () => { disposed = true }
    }, [items, removeMany])

    return null
}

function AppContent() {
    return (
        <Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
                <Route element={<Shell />}>
                    <Route path="/" element={<ImagesPage />} />
                    <Route path="/presets" element={<PresetsPage />} />
                    <Route path="/characters" element={<CharactersPage />} />
                    <Route path="/tools" element={<ToolsMode />} />
                    <Route path="/style-lab" element={<StyleLab />} />
                    <Route path="/r2" element={<Navigate to="/data?section=r2" replace />} />
                    <Route path="/trash" element={<Navigate to="/data?section=trash" replace />} />
                    <Route path="/data" element={<DataHub />} />
                    <Route path="/web" element={<Navigate to="/" replace />} />
                    <Route path="/library" element={<Navigate to="/" replace />} />
                    <Route path="/settings" element={<Settings />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
            </Routes>
        </Suspense>
    )
}

function Shell() {
    return (
        <AppShell>
            <Outlet />
        </AppShell>
    )
}

function App() {
    return (
        <TooltipProvider delayDuration={300}>
            <BrowserRouter>
                <WorkbenchBackendProvider>
                    <RuntimeProviders>
                        <TrashRetentionSweep />
                        <AppContent />
                        <ApiTokenDialog />
                        <Toaster />
                        <DiagnosticsSurface />
                    </RuntimeProviders>
                </WorkbenchBackendProvider>
            </BrowserRouter>
        </TooltipProvider>
    )
}

export default App
