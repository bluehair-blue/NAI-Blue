import { describe, expect, it } from 'vitest'
import { isGenerationFolderDocument, type GenerationFolderDocument } from '@/domain/generation-folders'
import { getNaiModelCapabilityEntry } from '@/domain/generation/model-capability-table'
import { resolveKeymap } from '@/domain/shortcuts/conflicts'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { classifyThrownDispatchError } from '@/services/production/production-scheduler'
import { QueueExecutionError } from '@/services/queue/durable-queue-coordinator'

describe('Wave 1 QA regression guards', () => {
    it('does not trap E_ANLAS_CONSENT_INVALID as a 0->0 production consent-mismatch loop', () => {
        expect(classifyThrownDispatchError('Anlas cost consent is invalid')).toBe('fatal')
        expect(
            classifyThrownDispatchError('실제 잡 예상 비용(5 Anlas)이 승인된 금액(0 Anlas)을 넘어 생성을 중단했어요.'),
        ).toBe('consent-mismatch')
        expect(classifyThrownDispatchError('승인된 Anlas 한도가 예상 비용보다 작아 생성을 시작할 수 없어요.')).toBe('consent-mismatch')
    })

    it('disables Precise Reference on V5 Full Medium while keeping V5 Full, V5 Curated, and V4.5 Full enabled', () => {
        const v5Medium = getNaiModelCapabilityEntry('nai-diffusion-5-full-medium')
        expect(v5Medium?.capabilities.preciseReference).toBe(false)
        expect(v5Medium?.capabilities.preciseReferenceRules).toBeNull()

        const v5Full = getNaiModelCapabilityEntry('nai-diffusion-5-full')
        expect(v5Full?.capabilities.preciseReference).toBe(true)
        expect(v5Full?.capabilities.preciseReferenceRules).not.toBeNull()

        const v5Curated = getNaiModelCapabilityEntry('nai-diffusion-5-curated')
        expect(v5Curated?.capabilities.preciseReference).toBe(true)

        const v45Full = getNaiModelCapabilityEntry('nai-diffusion-4-5-full')
        expect(v45Full?.capabilities.preciseReference).toBe(true)
    })

    it('preserves HTTP 400 status on QueueExecutionError so diagnostics classifies NOVELAI_INVALID_REQUEST instead of UNKNOWN_FAILURE', () => {
        const err = new QueueExecutionError('fatal', 'Provider HTTP 400 is not automatically retryable', {
            httpStatus: 400,
            correlationId: 'corr-wave1-400',
        })
        const event = reportDiagnostic(err, {
            operation: 'queue.execute.scene',
            stage: 'executor',
        })
        expect(event.category).toBe('invalid_request')
        expect(event.code).toBe('NOVELAI_INVALID_REQUEST')
        expect(event.httpStatus).toBe(400)
        expect(event.correlationId).toBe('corr-wave1-400')
    })

    it('allows two absolute external root folders sharing the same leaf segment while rejecting duplicate paths', () => {
        const baseDoc: GenerationFolderDocument = {
            schemaVersion: 2,
            workspaceId: 'default',
            revision: 2,
            folders: [
                {
                    id: 'generation-folder-default',
                    displayName: '기본 출력',
                    pathSegment: 'Outputs',
                    parentId: null,
                    rootDirectory: 'D:/ArtA/Outputs',
                    useAbsolutePath: true,
                    commonPrompt: '',
                    autoUpload: false,
                    r2ProfilePolicy: { mode: 'inherit' },
                    r2BucketPolicy: { mode: 'inherit' },
                    r2PrefixPolicy: { mode: 'inherit' },
                },
                {
                    id: 'folder-ext-2',
                    displayName: 'Outputs',
                    pathSegment: 'Outputs',
                    parentId: null,
                    rootDirectory: 'E:/ArtB/Outputs',
                    useAbsolutePath: true,
                    commonPrompt: '',
                    autoUpload: false,
                    r2ProfilePolicy: { mode: 'inherit' },
                    r2BucketPolicy: { mode: 'inherit' },
                    r2PrefixPolicy: { mode: 'inherit' },
                },
            ],
        }
        expect(isGenerationFolderDocument(baseDoc)).toBe(true)

        const duplicatePathDoc: GenerationFolderDocument = {
            ...baseDoc,
            folders: [
                baseDoc.folders[0],
                { ...baseDoc.folders[1], rootDirectory: 'd:/arta/outputs/' },
            ],
        }
        expect(isGenerationFolderDocument(duplicatePathDoc)).toBe(false)
    })

    it('separates folder-add and new-item default shortcuts so Alt+N is never duplicated on screen', () => {
        const resolved = resolveKeymap({})
        expect(resolved.bindings['folders.add']).toBe('Alt+Shift+N')
        expect(resolved.bindings['gallery.newScene']).toBe('Alt+N')
        expect(resolved.bindings['lib.newFolder']).toBe('Alt+Shift+N')
        expect(resolved.bindings['lib.newItem']).toBe('Alt+N')
    })
})
