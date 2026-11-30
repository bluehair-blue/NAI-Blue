// 이미지 우클릭 메뉴의 항목 정의 하나: 갤러리의 이미지 보기(블록/갤러리.js)와 기록(블록/기록.js)이 같은 메뉴를 연다. NB.menu(부품.js)와 저장소에 의존한다.
// 대상은 생성 결과(session.results의 한 장)나 store.imageList의 한 줄이다. 설정을 모르는 그림(씬 밖 파일)에서는 설정이 필요한 항목이 흐려진다.
;(NB => {
    const store = () => NB.store
    const resultOf = entry => entry?.state ? entry : entry?.result ?? null
    const nameOf = entry => entry?.name ?? `${entry?.label || '이미지'}_${entry?.seed}.png`
    const folderOf = entry => { const result = resultOf(entry); return entry?.folder ?? result?.state.folder ?? store().sceneOf(result?.state.sceneId)?.folder ?? '' }
    const sceneName = result => store().sceneOf(result.state.sceneId)?.name ?? result.label ?? '이미지'
    // 다른 화면으로 건너갈 때는 내비의 화면 전환과 같은 순서를 밟는다(시트를 닫고, 화면을 바꾸고, 그 화면의 기본 블록으로).
    const goPage = page => { const s = store(); s.closeSheet(); s.setPage(page); s.flush(); NB.goHome() }
    // 설정 불러오기의 되돌리기. 기록 블록도 같은 함수를 써서, 이후 편집이 생기면 어느 쪽에서 불러왔든 토스트의 되돌리기를 닫는다.
    const undoLoad = NB.undoLoad = () => { if (store().undoRestore()) NB.toast('불러오기 전 상태로 되돌렸어요') }

    /** Loads a result's settings into the editor of its scene and goes there; the toast offers to take it back. */
    const editWith = result => {
        const s = store()
        s.selectScene(result.state.sceneId)
        if (s.restoreResult(result)) NB.toast('기록의 설정을 편집기에 불러왔어요', undoLoad)
        s.flush()
        NB.go('editor')
    }
    /** A new scene in the folder being shown, filled from the result the way "이 설정으로 편집" fills the editor. */
    const saveScene = result => {
        const s = store()
        const name = `${sceneName(result)} 사본`
        const entry = s.newScene()
        s.restoreResult({ id: result.id, seed: result.seed, state: { ...result.state, sceneId: entry.id } })
        s.updateItem('scene', entry.id, { name })
        s.flush()
        NB.go('editor')
        NB.toast(`씬으로 저장했어요 · ${name}`)
    }
    const savePreset = result => {
        const item = store().addItem('preset', '', { name: `${sceneName(result)} 프롬프트`, prompt: result.state.scenePrompt ?? result.state.prompt, uc: '' })
        NB.toast(`프리셋으로 저장했어요 · ${item.folder}/${item.name}`)
    }
    const saveCharacter = result => {
        const [first] = result.state.characters
        const item = store().addItem('character', '', { name: `${first.name || '캐릭터'} 사본`, prompt: first.prompt, uc: first.uc ?? '' })
        NB.toast(`캐릭터로 저장했어요 · ${item.name}`)
    }
    const info = entry => {
        const result = resultOf(entry)
        if (!result) { NB.toast(`${nameOf(entry)} · 읽을 생성 정보가 없어요`); return }
        const made = result.state
        NB.toast(`${String(made.size).split(' ')[0]} · Steps ${made.steps} · ${made.sampler} · seed ${result.seed}`)
    }

    // needs: 'result'는 생성 설정이 있어야, 'character'는 캐릭터 프롬프트까지 있어야 쓸 수 있다.
    const ITEMS = [
        { label: '스마트 툴로 보내기', run: entry => { goPage('tools'); NB.toast(`스마트 툴로 왔어요 · 최근 생성 이미지에서 ${nameOf(entry)}를 열어요`) } },
        '-',
        { label: '씬으로 저장', needs: 'result', run: entry => saveScene(resultOf(entry)) },
        { label: '프리셋으로 저장', needs: 'result', run: entry => savePreset(resultOf(entry)) },
        { label: '캐릭터로 저장', needs: 'character', run: entry => saveCharacter(resultOf(entry)) },
        '-',
        { label: '이 설정으로 편집', needs: 'result', run: entry => editWith(resultOf(entry)) },
        { label: '이 시드 적용', needs: 'result', run: entry => { const { seed } = resultOf(entry); store().useSeed(seed); NB.toast(`시드 ${seed} 적용 · 비우면 다시 무작위`) } },
        '-',
        { label: '이름 변경', run: entry => NB.toast(`초안에서는 파일 이름을 바꾸지 않아요 · ${nameOf(entry)}`) },
        { label: '이동', run: () => NB.toast('초안에서는 파일을 옮기지 않아요 · 실제 앱은 폴더를 고르는 창을 열어요') },
        { label: '폴더 열기', run: entry => NB.toast(`탐색기에서 ${folderOf(entry).replaceAll('/', '\\')}를 열어요 (초안은 열지 않아요)`) },
        { label: '이미지 정보', run: info },
        '-',
        { label: '휴지통', run: () => NB.toast('초안에서는 파일을 지우지 않아요 · 실제 앱은 휴지통으로 보내요') },
    ]
    const usable = (item, entry) => {
        const result = resultOf(entry)
        return item.needs === 'character' ? Boolean(result?.state.characters?.length) : item.needs === 'result' ? Boolean(result) : true
    }

    /**
     * Opens the image menu for `entry` (a result, or an item of store.imageList) at the pointer ({ x, y }) or under an element.
     * The menu is modal: ↑ ↓ Enter Esc and clicks go to it. `onClose` runs however it closes.
     */
    NB.imageMenu = (entry, at, { onClose, byMenuKey = false } = {}) => {
        // 메뉴 키·Shift+F10으로 열 때만: 그 키는 뒤이어 contextmenu 이벤트를 보내는데, 그것이 방금 연 메뉴의 바탕에 떨어지면 메뉴가 닫힌다.
        // 메뉴가 열려 있는 동안 한 번만 삼킨다(키를 오래 눌러 뗄 때 오는 이벤트까지).
        const swallow = event => { event.preventDefault(); event.stopImmediatePropagation() }
        const release = () => window.removeEventListener('contextmenu', swallow, true)
        if (byMenuKey) window.addEventListener('contextmenu', swallow, { capture: true, once: true })
        return NB.menu(ITEMS.map(item => item === '-' ? item : { ...item, disabled: !usable(item, entry) }),
            at, { onPick: item => item.run(entry), onClose: () => { release(); onClose?.() } })
    }
    /** The keys that open it, for the blocks' bindings: the menu key, Shift+F10, and M (the one the legend shows). */
    NB.imageMenuKeys = ['M', 'Shift+F10', 'ContextMenu']
})(window.NB ??= {})
