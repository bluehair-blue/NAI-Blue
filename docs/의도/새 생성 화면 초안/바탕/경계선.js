// 블록 사이 경계선(data-split="이름")을 드래그해 폴더 트리 폭, 편집 시트 폭, 조합 블록 높이를 조절한다.
// 드래그 값은 --이름-set CSS 변수로 body에 적용되며, 배치.css가 뷰포트 허용 범위 내로 제한한다. 더블클릭하면 기본값으로 초기화된다.
// 실제 앱에서는 레이아웃 스토어가 값을 관리한다. 리사이즈 기능을 빼려면 HTML의 data-split 요소를 제거한다.
;(NB => {
    // of: 크기를 측정할 블록 셀렉터, from: 블록의 어느 변을 기준으로 포인터까지의 거리를 계산할지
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
                // 경계선 클릭만으로 포커스가 이동하거나 텍스트가 선택되지 않도록 방지한다.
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
                    // CSS clamp 등으로 제한된 실제 렌더링 크기를 저장해 허용 범위를 초과한 값이 남지 않게 한다.
                    // 드래그가 취소됐거나 블록이 닫혀 크기를 측정할 수 없으면 이전 값으로 복원한다.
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
