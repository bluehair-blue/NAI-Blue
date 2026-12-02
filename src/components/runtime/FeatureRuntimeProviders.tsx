import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation } from 'react-router'

const R2FeatureRuntime = lazy(() => import('./R2FeatureRuntime'))

function isR2Route(pathname: string): boolean {
    return pathname === '/r2'
        || pathname.startsWith('/r2/')
        || /^\/guided-preview\/(?:guide|task|work)\/library\/r2(?:\/|$)/.test(pathname)
}

/**
 * Activates optional runtime chunks from router state.
 * The latch stays true for the App lifetime so navigation cannot unmount an
 * active R2 upload after its feature has first been requested.
 */
export function FeatureRuntimeProviders() {
    const { pathname } = useLocation()
    const r2Requested = isR2Route(pathname)
    const [r2Activated, setR2Activated] = useState(r2Requested)

    useEffect(() => {
        if (r2Requested) setR2Activated(true)
    }, [r2Requested])

    return (
        <>
            {r2Activated && (
                <Suspense fallback={null}>
                    <R2FeatureRuntime />
                </Suspense>
            )}
        </>
    )
}
