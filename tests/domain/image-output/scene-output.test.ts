import { describe, expect, it } from 'vitest'
import {
    cleanExplicitFileName,
    DEFAULT_SCENE_OUTPUT_SETTINGS,
    describeOutputNaming,
    nextSequenceNumber,
    resolveOutputNameRequest,
    SINGLE_IMAGE_SCENE_ID,
    timestampFileStem,
    type SceneOutputSettings,
} from '@/domain/image-output/output-naming'
import { resolveSceneOutputTarget, type SceneOutputTargetInput } from '@/domain/image-output/scene-output-target'

const at = new Date(2026, 11, 22, 15, 4, 5)
const settings = (patch: Partial<SceneOutputSettings> = {}): SceneOutputSettings => ({ ...DEFAULT_SCENE_OUTPUT_SETTINGS, ...patch })
const target = (patch: Partial<SceneOutputTargetInput> = {}) => resolveSceneOutputTarget({
    sceneOutputs: {}, sceneId: 'scene-1', sceneName: '창가 오후 빛', parentFolderId: 'folder', parentDirectory: 'E:/out',
    folderPaths: ['E:/out'], at, allowOverwrite: true, ...patch,
})

describe('Scene and single-image destinations', () => {
    it('puts a Scene in its own folder and a single image straight into the chosen folder', () => {
        expect(target()).toMatchObject({ directory: 'E:/out/창가 오후 빛', segments: ['창가 오후 빛'], fileStem: '20261222_150405' })
        expect(target({ sceneId: SINGLE_IMAGE_SCENE_ID })).toMatchObject({ directory: 'E:/out', segments: [], folder: null })
    })

    it('keeps a remembered folder and separates Scenes Windows would treat as the same name', () => {
        const sceneOutputs = { other: settings({ folder: { segment: '창가 오후 빛', parentFolderId: 'folder', sceneName: '창가 오후 빛' } }) }
        const duplicate = target({ sceneOutputs })
        expect(duplicate.folder?.segment).toBe('창가 오후 빛_1')
        expect(target({ sceneOutputs: { 'scene-1': settings({ folder: duplicate.folder! }) }, sceneName: '다른 이름' }).folder)
            .toEqual(duplicate.folder)
        const upper = { other: settings({ folder: { segment: 'SCENE', parentFolderId: 'folder', sceneName: 'SCENE' } }) }
        expect(target({ sceneOutputs: upper, sceneName: 'scene' }).folder?.segment).toBe('scene_1')
        // A registered folder with that name belongs to the user, so the Scene steps aside.
        expect(target({ folderPaths: ['E:/out', 'E:/out/창가 오후 빛/하위'] }).folder?.segment).toBe('창가 오후 빛_1')
        expect(target({ sceneName: 'CON' }).folder?.segment).toBe('CON_folder')
        expect(target({ sceneName: '..' }).folder?.segment).toBe('untitled')
    })

    it('picks a new folder after the Scene moves to another parent', () => {
        const sceneOutputs = { 'scene-1': settings({ folder: { segment: '옛 폴더', parentFolderId: 'before', sceneName: '옛 폴더' } }) }
        expect(target({ sceneOutputs }).folder).toMatchObject({ segment: '창가 오후 빛', parentFolderId: 'folder' })
    })

    it('adds a character folder inside the Scene folder and respects an exact production folder', () => {
        expect(target({ childSegment: '소라' }).directory).toBe('E:/out/창가 오후 빛/소라')
        expect(target({ exactDirectory: true, parentDirectory: 'D:/pick' }).directory).toBe('D:/pick')
    })
})

describe('file naming', () => {
    it('prefers an explicit name, then the Scene rule, then the creation time', () => {
        const sequence = { mode: 'sequence' as const, prefix: '컷 ', digits: 2 }
        expect(resolveOutputNameRequest({ settings: settings({ fileName: ' 표지.png', naming: sequence }), at, allowOverwrite: true }))
            .toEqual({ kind: 'name', stem: '표지', replaceExisting: false })
        expect(target({ sceneOutputs: { 'scene-1': settings({ naming: sequence }) } }).fileStem).toBe('컷 01')
        expect(target().fileStem).toBe(timestampFileStem(at))
        expect(cleanExplicitFileName('a/b:c?. ')).toBe('a_b_c_')
        expect(cleanExplicitFileName(' ... ')).toBe('')
    })

    it('honors overwrite only for an explicit name in an interactive run', () => {
        const overwrite = settings({ fileName: '표지', conflict: 'overwrite' })
        expect(resolveOutputNameRequest({ settings: overwrite, at, allowOverwrite: true })).toMatchObject({ replaceExisting: true })
        expect(resolveOutputNameRequest({ settings: overwrite, at, allowOverwrite: false })).toMatchObject({ replaceExisting: false })
        expect(resolveOutputNameRequest({ settings: settings({ conflict: 'overwrite' }), at, allowOverwrite: true }))
            .toMatchObject({ replaceExisting: false })
    })

    it('continues above the highest number and never refills a gap', () => {
        const rule = { mode: 'sequence' as const, prefix: '', digits: 1 }
        expect(nextSequenceNumber(rule, [])).toBe(1)
        expect(nextSequenceNumber(rule, ['1.png', '2.png', '7.webp', '20261222_150405.png', '9.txt'])).toBe(8)
        // The newest image was deleted; its number was already issued.
        expect(nextSequenceNumber(rule, ['1.png'], 3)).toBe(4)
        expect(nextSequenceNumber({ ...rule, prefix: 'Cut ' }, ['cut 004.png', '9.png'])).toBe(5)
    })

    it('always tells the user what happens to an unnamed or taken file', () => {
        expect(describeOutputNaming(settings())).toBe('파일명 미지정 시 생성 시각으로 자동 저장됩니다.')
        expect(describeOutputNaming(settings({ naming: { mode: 'sequence', prefix: '컷', digits: 2 } }))).toContain('컷01, 컷02, 컷03')
        expect(describeOutputNaming(settings({ fileName: '표지' }))).toContain('표지_1')
        expect(describeOutputNaming(settings({ fileName: '표지', conflict: 'overwrite' }))).toContain('휴지통')
    })
})
