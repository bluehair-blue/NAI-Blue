/**
 * 1.5.1 이관이 남긴 빈 출력 폴더를 정리하는 일회성 스크립트.
 *
 *   node scripts/clean-empty-output-folders.mjs            지울 후보만 보여 준다(기본, --dry-run과 같다)
 *   node scripts/clean-empty-output-folders.mjs --apply    후보를 하나씩 다시 확인하며 지운다
 *   --root <폴더>   대상 상위 폴더. 기본은 사진 폴더 아래 NAI_Blue_Scene
 *   --keep <이름>   남길 하위 폴더. 여러 번 쓸 수 있다
 *
 * 비어 있지 않은 폴더는 지울 수 없는 방법(rmdir)만 쓰므로, 확인한 뒤 파일이 들어와도 그 파일은 안전하다.
 */
import { execFileSync } from 'node:child_process'
import { lstat, readdir, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, parse, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const EXPECTED_ROOT_NAMES = new Set(['NAI_Blue_Scene', 'NAI_Blue_Output'])

export function picturesFolder() {
    if (process.platform !== 'win32') return join(homedir(), 'Pictures')
    // Pictures can be redirected to another drive, so ask Windows instead of guessing from the profile path.
    return execFileSync('powershell', ['-NoProfile', '-Command',
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyPictures')"], { encoding: 'utf8' }).trim()
}

/** Direct children without a single entry, hidden files included. Links and junctions are never candidates. */
export async function findEmptyFolders(root, keep = []) {
    const kept = new Set(keep.map(name => name.toLowerCase()))
    const empty = []
    let folders = 0
    for (const entry of await readdir(root, { withFileTypes: true })) {
        const path = join(root, entry.name)
        if (!entry.isDirectory() || (await lstat(path)).isSymbolicLink()) continue
        folders += 1
        if (!kept.has(entry.name.toLowerCase()) && (await readdir(path)).length === 0) empty.push(path)
    }
    return { folders, empty }
}

export async function removeEmptyFolders(paths) {
    const removed = []
    const skipped = []
    for (const path of paths) {
        try {
            await rmdir(path)
            removed.push(path)
        } catch (error) {
            skipped.push({ path, reason: error.code ?? String(error) })
        }
    }
    return { removed, skipped }
}

async function main() {
    const { values } = parseArgs({ options: {
        root: { type: 'string' }, keep: { type: 'string', multiple: true, default: [] },
        apply: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false },
    } })
    const root = resolve(values.root ?? join(picturesFolder(), 'NAI_Blue_Scene'))
    if (root === parse(root).root || !EXPECTED_ROOT_NAMES.has(basename(root))) {
        throw new Error(`NAI Blue 출력 폴더(${[...EXPECTED_ROOT_NAMES].join(', ')})만 정리할 수 있습니다: ${root}`)
    }
    const { folders, empty } = await findEmptyFolders(root, values.keep)
    console.log(`대상: ${root}`)
    console.log(`하위 폴더 ${folders}개 가운데 비어 있는 폴더 ${empty.length}개`)
    for (const path of empty) console.log(`  ${basename(path)}`)
    if (!values.apply || values['dry-run']) {
        console.log(empty.length > 0 ? '\n아무것도 지우지 않았습니다. 지우려면 --apply를 붙여 다시 실행하세요.' : '\n지울 폴더가 없습니다.')
        return
    }
    const { removed, skipped } = await removeEmptyFolders(empty)
    console.log(`\n지운 폴더 ${removed.length}개, 건너뛴 폴더 ${skipped.length}개`)
    for (const { path, reason } of skipped) console.log(`  건너뜀: ${basename(path)} (${reason})`)
    if (skipped.length > 0) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main().catch(error => {
        console.error(error.message)
        process.exitCode = 1
    })
}
