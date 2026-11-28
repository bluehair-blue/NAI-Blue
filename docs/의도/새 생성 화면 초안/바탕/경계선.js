// 블록 사이의 경계선(data-split="이름")을 끌어 크기를 바꾼다: 폴더 트리의 폭, 편집 시트의 폭, 조합 블록의 높이.
// 끈 값은 --이름-set 변수로 body에 붙고, 실제 크기는 배치.css가 그 값을 창에 맞는 범위로 잘라 쓴다. 두 번 누르면 기본값으로 돌아간다.
// 앱에서는 레이아웃 저장소가 값을 맡는다. 경계선을 빼려면 HTML의 data-split 자리를 지우면 된다.
;(NB => {
    // of: 크기를 재는 블록, from: 그 블록의 어느 모서리에서 포인터까지가 크기인가
    const SPLITS = {
        tree: { of: '[data-block="folders"]', from: 'left' },
        sheet: { of: '[data-block="sheet"]', from: 'right' },
        board: { of: '[data-block="board"]', from: 'top' },
    }
    const variable = name => `--${name}-set`

    NB.startSplits = () => {
        const store = NB.store
        const style = document.body.style
        const apply = () => {
            for (const name of Object.keys(SPLITS)) {
                const value = store.db.layout[name]
                if (value) style.setProperty(variable(name), `${value}px`); else style.removeProperty(variable(name))
            }
        }
        for (const el of NB.$$('[data-split]')) {
            const name = el.dataset.split
            const spec = SPLITS[name]
            const block = spec && NB.$(spec.of)
            if (!block) continue
            el.addEventListener('pointerdown', event => {
                if (event.button !== 0 || !event.isPrimary || 'dragging' in el.dataset) return
                // 누른 것만으로는 포커스도 글자 선택도 움직이지 않는다.
                event.preventDefault()
                el.setPointerCapture(event.pointerId)
                el.dataset.dragging = ''
                let moved = false
                const move = pointer => {
                    const box = block.getBoundingClientRect()
                    const size = spec.from === 'left' ? pointer.clientX - box.left : spec.from === 'right' ? box.right - pointer.clientX : pointer.clientY - box.top
                    style.setProperty(variable(name), `${Math.max(0, Math.round(size))}px`)
                    moved = true
                }
                const end = pointer => {
                    el.removeEventListener('pointermove', move)
                    el.removeEventListener('pointerup', end)
                    el.removeEventListener('pointercancel', end)
                    delete el.dataset.dragging
                    // 창에 맞게 잘린 뒤의 실제 크기를 남긴다(범위를 넘겨 끈 값이 남지 않게).
                    // 끌기가 취소됐거나 그사이 블록이 닫혀 크기를 잴 수 없으면 끌기 전 값으로 돌린다.
                    const size = spec.from === 'top' ? block.offsetHeight : block.offsetWidth
                    if (moved && size > 0 && pointer.type === 'pointerup') store.setLayout(name, size); else apply()
                }
                el.addEventListener('pointermove', move)
                el.addEventListener('pointerup', end)
                el.addEventListener('pointercancel', end)
            })
            el.addEventListener('dblclick', () => store.setLayout(name, null))
        }
        store.watch(['layout'], apply)
    }
})(window.NB)
