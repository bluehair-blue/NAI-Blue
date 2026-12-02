import { describe, expect, it } from 'vitest'
import { getRuntimeGateStatusPort } from '@/composition-root/workbench-backend-provider'

describe('getRuntimeGateStatusPort', () => {
    it('returns a referentially stable snapshot for useSyncExternalStore when gate state has not changed', () => {
        const port = getRuntimeGateStatusPort()
        const first = port.getSnapshot()
        const second = port.getSnapshot()

        expect(second).toBe(first)
        expect(first.activeRequest).toBeNull()
        expect(first.gateWaiterCount).toBe(0)
    })
})
