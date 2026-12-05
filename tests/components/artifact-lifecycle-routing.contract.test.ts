import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFile(resolve(process.cwd(), path), 'utf8')

describe('Artifact lifecycle routing', () => {
    it('uses a typed transient store instead of the legacy window event', async () => {
        const publishers = await Promise.all([
            'src/services/generation/generation-runtime-store.ts',
            'src/presentation/scene/zustand-scene-result-presentation.ts',
            'src/presentation/queue/zustand-style-lab-queue-presentation.ts',
            'src/presentation/queue/zustand-main-queue-presentation.ts',
            'src/services/smart-tools-runtime.ts',
        ].map(source))
        const mainQueue = await source('src/services/queue/main-queue-executor.ts')

        for (const contents of [...publishers, mainQueue]) {
            expect(contents).not.toContain('newImageGenerated')
        }
        expect(publishers.every(contents => contents.includes('publishGeneratedArtifact'))).toBe(true)
        expect(mainQueue).toContain('presentation.publishArtifact')
        expect(mainQueue).not.toContain('publishGeneratedArtifact')
    })
})
