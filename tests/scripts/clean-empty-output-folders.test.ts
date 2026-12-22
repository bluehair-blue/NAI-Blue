import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const run = (...args: string[]) => promisify(execFile)(process.execPath, ['scripts/clean-empty-output-folders.mjs', ...args])

describe('one-off cleanup of empty output folders', () => {
    let base = ''
    let root = ''
    beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), 'nai-blue-clean-'))
        root = join(base, 'NAI_Blue_Scene')
        for (const name of ['빈 폴더', '남길 폴더', '이미지 폴더', '숨김 파일', '빈 하위/안쪽']) await mkdir(join(root, name), { recursive: true })
        await writeFile(join(root, '루트 이미지.png'), 'x')
        await writeFile(join(root, '이미지 폴더', '1.png'), 'x')
        await writeFile(join(root, '숨김 파일', '.keep'), '')
        await mkdir(join(base, 'elsewhere'))
        await symlink(join(base, 'elsewhere'), join(root, '바로 가기'), 'junction')
    })
    afterEach(() => rm(base, { recursive: true, force: true }))

    it('only lists candidates by default', async () => {
        const before = (await readdir(root)).sort()
        const { stdout } = await run('--root', root)
        expect(stdout).toContain('비어 있는 폴더 2개')
        expect(stdout).toContain('아무것도 지우지 않았습니다')
        expect((await readdir(root)).sort()).toEqual(before)
        expect((await run('--root', root, '--apply', '--dry-run')).stdout).toContain('아무것도 지우지 않았습니다')
        expect((await readdir(root)).sort()).toEqual(before)
    })

    it('removes nothing but entirely empty folders', async () => {
        await run('--root', root, '--apply', '--keep', '남길 폴더')
        expect((await readdir(root)).sort()).toEqual(['남길 폴더', '루트 이미지.png', '바로 가기', '빈 하위', '숨김 파일', '이미지 폴더'].sort())
    })

    it('refuses a folder that is not a NAI Blue output root', async () => {
        await expect(run('--root', base, '--apply')).rejects.toMatchObject({ code: 1 })
        expect(await readdir(base)).toHaveLength(2)
    })
})
