import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = process.cwd()

function walkFiles(dir: string, extension: RegExp, results: string[] = []): string[] {
    if (!existsSync(dir)) return results
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            if (entry.name === 'target' || entry.name === 'node_modules' || entry.name === 'dist') continue
            walkFiles(fullPath, extension, results)
        } else if (extension.test(entry.name)) {
            results.push(fullPath)
        }
    }
    return results
}

function rel(filePath: string): string {
    return path.relative(repoRoot, filePath).replace(/\\/g, '/')
}

describe('NovelAI request gate and single-transport architecture contract', () => {
    it('routes every frontend NovelAI generation, augment, upscale, and vibe-encode URL only through transport.ts', () => {
        const srcFiles = walkFiles(path.join(repoRoot, 'src'), /\.(ts|tsx)$/)
        const directUrlViolations: string[] = []
        const endpointRefViolations: string[] = []
        const nativeCommandViolations: string[] = []

        const directUrlPattern = /https:\/\/image\.novelai\.net\/ai\/(?:generate-image(?:-stream)?|augment-image|upscale|encode-vibe)/
        const endpointRefPattern = /\bNAI_ENDPOINTS\.(?:generateImage|generateImageStream|augmentImage|upscale|encodeVibe)\b/
        const nativeCommandPattern = /['"]nai_generate_request['"]/

        for (const file of srcFiles) {
            const relative = rel(file)
            const content = readFileSync(file, 'utf8')
            if (relative !== 'src/services/nai/endpoints.ts' && directUrlPattern.test(content)) {
                directUrlViolations.push(relative)
            }
            if (
                relative !== 'src/services/nai/endpoints.ts'
                && relative !== 'src/services/nai/transport.ts'
                && endpointRefPattern.test(content)
            ) {
                endpointRefViolations.push(relative)
            }
            if (relative !== 'src/services/nai/transport.ts' && nativeCommandPattern.test(content)) {
                nativeCommandViolations.push(relative)
            }
        }

        expect(directUrlViolations).toEqual([])
        expect(endpointRefViolations).toEqual([])
        expect(nativeCommandViolations).toEqual([])
    })

    it('keeps Rust NovelAI generation endpoints solely inside nai_transport.rs with legacy bypass commands removed', () => {
        const rustFiles = walkFiles(path.join(repoRoot, 'src-tauri', 'src'), /\.rs$/)
        const urlViolations: string[] = []
        const deadCommandViolations: string[] = []

        for (const file of rustFiles) {
            const relative = rel(file)
            const content = readFileSync(file, 'utf8')
            if (relative !== 'src-tauri/src/nai_transport.rs' && content.includes('https://image.novelai.net/ai/')) {
                urlViolations.push(relative)
            }
            if (/\bfn\s+(?:augment_image|remove_background)\b/.test(content) || /\b(?:augment_image|remove_background)\s*,/.test(content)) {
                deadCommandViolations.push(relative)
            }
        }

        expect(urlViolations).toEqual([])
        expect(deadCommandViolations).toEqual([])
    })

    it('removes dead bypass modules and character-rotation runtime execution stores', () => {
        const removed = [
            'src/services/style-lab-generation.ts',
            'src/hooks/useSceneGeneration.ts',
            'src/components/runtime/LegacySceneRuntime.tsx',
            'src/stores/character-rotation-store.ts',
            'src/services/character-rotation/rotation-runtime-store.ts',
            'src/lib/character-rotation.ts',
            'src/lib/character-rotation-runtime.ts',
        ]
        for (const file of removed) {
            expect(existsSync(path.join(repoRoot, file)), `${file} should be removed`).toBe(false)
        }
    })
})
