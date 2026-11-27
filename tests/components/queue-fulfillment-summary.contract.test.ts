import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

describe('Queue fulfillment summary contract', () => {

    it('keeps a failed destructive confirmation open for a retry', async () => {
        const source = await readFile(resolve(process.cwd(), 'src/components/ui/confirm-dialog.tsx'), 'utf8')
        const handler = source.slice(source.indexOf('const handleConfirm'), source.indexOf('return ('))

        expect(handler).toContain('await onConfirm()')
        expect(handler).toContain('onOpenChange(false)')
        expect(handler).toContain('catch')
        expect(handler.indexOf('onOpenChange(false)')).toBeLessThan(handler.indexOf('catch'))
        expect(handler.slice(handler.indexOf('catch'))).not.toContain('onOpenChange(false)')
    })
})
