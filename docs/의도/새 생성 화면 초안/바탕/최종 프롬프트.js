// 최종 프롬프트 흐름 보드(NB.promptFlow): 씬 편집(블록/편집.js)과 캐릭터 편집(블록/자료.js)의 1단계가 함께 쓴다.
// 조립 순서 목록을 대신해 최종 프롬프트 안에서 프리셋 칩 · 쉼표 구분 태그 · 줄바꿈(↵)을 드래그 앤 드롭 또는 키보드로 직접 옮긴다.
// 태그 순서나 줄바꿈을 바꾸면 위쪽 프롬프트 입력 칸에도 즉시 동기화된다(상태.js의 flowItems · moveFlow · toggleBreak · dropFlow).
// 포커스를 받으면 창 틀을 침범하지 않는 범위에서 세로 높이를 최대로 펼쳐 긴 프롬프트도 한눈에 볼 수 있게 한다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const isIn = (el, name) => Boolean(el?.closest?.(`[data-flow="${name}"]`))

    NB.promptFlow = ({ name, kind, id, zone, onFocusPrompt }) => {
        const store = NB.store
        const ownerId = () => typeof id === 'function' ? id() : id
        const hasBase = kind === 'scene'
        const state = { cursor: 0, owner: '' }
        const items = () => store.flowItems(kind, ownerId())
        const spot = root => $(`[data-flow="${name}"]`, root ?? document)
        const focusBoard = () => spot()?.focus({ preventScroll: true })
        const act = (verb, arg = '') => `data-do="${name}:${verb}" data-arg="${arg}"`

        const settle = () => {
            const list = items()
            if (state.owner !== ownerId()) { state.owner = ownerId(); state.cursor = 0 }
            state.cursor = list.length ? NB.clamp(state.cursor, 0, list.length - 1) : -1
            return list
        }

        /** Measures remaining vertical room inside the app window so focus expansion never clips outside the viewport. */
        const expand = box => {
            if (!box) return
            const rect = box.getBoundingClientRect()
            const foot = box.closest('[data-block="editor"], .pg-side')?.querySelector('.side-foot')
            const footH = foot ? foot.getBoundingClientRect().height + 16 : 20
            const room = Math.max(220, Math.floor(window.innerHeight - rect.top - footH - 20))
            box.style.setProperty('--final-max', `${room}px`)
        }

        const chipHtml = (item, index) => {
            const cur = index === state.cursor ? 'data-current' : ''
            if (item.kind === 'preset') {
                return `<span class="fp-chip fp-preset" draggable="true" data-idx="${index}" ${cur} ${act('pick', index)} title="${esc(`${item.folder}/${item.name} · ${item.prompt}`)}">
                    <b class="fp-name">${esc(item.name)}</b><small>${esc(cut(item.prompt, 46))}</small>
                    <button type="button" tabindex="-1" class="fp-x" ${act('drop', index)} data-keep-focus title="프리셋 연결 끊기">${icon('close', '연결 끊기')}</button></span>`
            }
            if (item.kind === 'break') {
                return `<span class="fp-chip fp-br" draggable="true" data-idx="${index}" ${cur} ${act('pick', index)} title="줄바꿈 · Delete로 지우기">↵<button type="button" tabindex="-1" class="fp-x" ${act('drop', index)} data-keep-focus title="줄바꿈 지우기">${icon('close', '줄바꿈 지우기')}</button></span><span class="fp-newline" aria-hidden="true"></span>`
            }
            return `<span class="fp-chip fp-tag" draggable="true" data-idx="${index}" ${cur} ${act('pick', index)} title="드래그 또는 Shift+← →로 이동">${esc(item.text)}</span>`
        }

        const innerHtml = () => {
            const list = settle()
            const parts = []
            if (hasBase && store.db.base.trim()) {
                parts.push(`<span class="fp-chip fp-base" ${act('base')} title="클릭해 글로벌 베이스 수정"><em>베이스</em>${esc(store.db.base.trim())}</span>`)
            }
            for (let index = 0; index < list.length; index++) parts.push(chipHtml(list[index], index))
            if (hasBase) {
                const entry = store.sceneOf(ownerId())
                const table = entry && store.modelOf(entry)
                const qualityId = entry ? store.holder(entry, 'quality').quality : 'none'
                const quality = table?.quality.find(q => q.id === qualityId)
                if (quality?.prompt) parts.push(`<span class="fp-chip fp-base" title="품질 태그 프리셋"><em>${esc(quality.name)}</em>${esc(quality.prompt)}</span>`)
            }
            return parts.length ? parts.join('') : '<span class="none">비어 있음 · 위 프롬프트를 적거나 / 키로 프리셋을 연결해요</span>'
        }

        const redraw = () => { paint(); focusBoard() }
        const pick = index => { const list = items(); if (!list.length) return; state.cursor = NB.clamp(index, 0, list.length - 1); redraw() }
        const move = direction => {
            const list = items()
            if (state.cursor < 0 || !list.length) return
            const to = store.moveFlow(kind, ownerId(), state.cursor, state.cursor + direction)
            if (to >= 0) state.cursor = to
            redraw()
        }
        const dropAt = index => {
            const list = items()
            const item = list[index]
            if (!item) return
            if (item.kind === 'tag') { store.say('태그는 위 프롬프트 칸에서 지워 주세요'); return }
            store.dropFlow(kind, ownerId(), index)
            state.cursor = NB.clamp(index, 0, Math.max(0, items().length - 1))
            redraw()
        }
        const addBreak = () => {
            const at = state.cursor >= 0 ? state.cursor : items().length - 1
            const next = store.toggleBreak(kind, ownerId(), at)
            if (next >= 0) state.cursor = next
            redraw()
        }
        const editBase = () => NB.editWindow({
            title: '글로벌 베이스', note: '모든 씬의 맨 앞에 붙어요',
            fields: [{ key: 'base', label: '글로벌 베이스', value: store.db.base, rows: 3 }],
            save: values => { store.write('base', values.base) },
        })
        const editCurrent = () => {
            const item = items()[state.cursor]
            if (!item) return editBase()
            if (item.kind === 'preset') NB.editItem('preset', store.presetOf(item.presetId))
            else if (item.kind === 'tag') onFocusPrompt?.()
        }
        const findPreset = anchor => {
            const free = store.presetList().filter(preset => !store.isLinked(kind, ownerId(), preset.id))
            if (!free.length) { store.say('연결할 프리셋이 더 없어요'); return }
            NB.menu(free.map(preset => ({ label: `${preset.folder}/${preset.name}`, hint: cut(preset.prompt, 28), id: preset.id })), anchor ?? spot() ?? document.body, {
                search: true, placeholder: '연결할 프리셋 찾기', empty: '맞는 프리셋이 없어요',
                onClose: focusBoard,
                onPick: picked => {
                    const after = state.cursor >= 0 ? state.cursor : undefined
                    const at = store.linkPreset(kind, ownerId(), picked.id, after)
                    if (at >= 0) state.cursor = at
                    redraw()
                },
            })
        }

        // 세로 방향키(↑ ↓)는 줄바꿈된 인접 줄의 가장 가까운 칩으로 이동한다.
        const stepVertical = direction => {
            const box = spot()
            const chips = box ? $$('[data-idx]', box) : []
            const now = chips.find(el => +el.dataset.idx === state.cursor)
            if (!now) return pick(direction > 0 ? 0 : items().length - 1)
            const rect = now.getBoundingClientRect()
            const candidates = chips.map(el => ({ idx: +el.dataset.idx, r: el.getBoundingClientRect() }))
                .filter(c => direction > 0 ? c.r.top >= rect.bottom - 2 : c.r.bottom <= rect.top + 2)
            if (!candidates.length) return pick(state.cursor + direction)
            const edge = direction > 0 ? Math.min(...candidates.map(c => c.r.top)) : Math.max(...candidates.map(c => c.r.top))
            const best = candidates.filter(c => Math.abs(c.r.top - edge) < 8)
                .sort((a, b) => Math.abs((a.r.left + a.r.right) / 2 - (rect.left + rect.right) / 2) - Math.abs((b.r.left + b.r.right) / 2 - (rect.left + rect.right) / 2))[0]
            if (best) pick(best.idx)
        }

        // 드래그 앤 드롭 위임: DOM이 다시 그려져도 루트 박스 하나에 붙여 둔 리스너가 유지된다.
        let dragFrom = -1
        const wireDrag = box => {
            if (!box || box.dataset.wired) return
            box.dataset.wired = '1'
            const clearMarks = () => {
                for (const chip of $$('[data-drop], [data-dragging]', box)) { chip.removeAttribute('data-drop'); chip.removeAttribute('data-dragging') }
            }
            box.addEventListener('focusin', () => expand(box))
            box.addEventListener('dragstart', event => {
                const chip = event.target.closest?.('[data-idx]')
                if (!chip) return
                dragFrom = +chip.dataset.idx
                state.cursor = dragFrom
                chip.setAttribute('data-dragging', '')
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', String(dragFrom))
            })
            box.addEventListener('dragover', event => {
                if (dragFrom < 0) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                const chip = event.target.closest?.('[data-idx]')
                for (const el of $$('[data-drop]', box)) el.removeAttribute('data-drop')
                if (!chip || +chip.dataset.idx === dragFrom) return
                const r = chip.getBoundingClientRect()
                chip.dataset.drop = event.clientX < r.left + r.width / 2 ? 'before' : 'after'
            })
            box.addEventListener('dragleave', event => {
                if (!box.contains(event.relatedTarget)) for (const el of $$('[data-drop]', box)) el.removeAttribute('data-drop')
            })
            box.addEventListener('drop', event => {
                if (dragFrom < 0) return
                event.preventDefault()
                const chip = event.target.closest?.('[data-idx]')
                const from = dragFrom
                dragFrom = -1
                clearMarks()
                if (!chip) {
                    const last = items().length - 1
                    const to = store.moveFlow(kind, ownerId(), from, last)
                    if (to >= 0) { state.cursor = to; redraw() }
                    return
                }
                const target = +chip.dataset.idx
                if (target === from) return
                const r = chip.getBoundingClientRect()
                const after = event.clientX >= r.left + r.width / 2
                let to = after ? target + 1 : target
                if (from < to) to -= 1
                const landed = store.moveFlow(kind, ownerId(), from, to)
                if (landed >= 0) { state.cursor = landed; redraw() }
            })
            box.addEventListener('dragend', () => { dragFrom = -1; clearMarks() })
        }

        NB.on(`${name}:pick`, index => { pick(+index); focusBoard() })
        NB.on(`${name}:drop`, index => dropAt(+index))
        NB.on(`${name}:find`, (arg, el) => findPreset(el))
        NB.on(`${name}:break`, () => addBreak())
        NB.on(`${name}:base`, () => editBase())

        const inFlow = () => isIn(document.activeElement, name)
        NB.bind(zone, [
            { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →', 'Shift+← →'], label: '이동', when: inFlow, run: (event, key) => pick(state.cursor + (key === 'ArrowRight' ? 1 : -1)) },
            { on: ['ArrowUp', 'ArrowDown'], when: inFlow, run: (event, key) => stepVertical(key === 'ArrowDown' ? 1 : -1) },
            { on: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'], when: inFlow, run: (event, key) => move(key.endsWith('Right') || key.endsWith('Down') ? 1 : -1) },
            { on: 'Shift+Enter', caps: ['Shift+Enter'], label: '줄바꿈', when: inFlow, run: addBreak },
            { on: ['Delete', 'Backspace'], caps: ['Delete'], label: '끊기', when: inFlow, run: () => dropAt(state.cursor) },
            { on: '/', label: '프리셋', when: inFlow, run: () => findPreset() },
            { on: 'F2', label: '고치기', when: inFlow, run: editCurrent },
        ])

        const html = () => `<div class="fp-field field">
            <div class="fp-head"><span>최종 프롬프트</span>
                <span class="fp-acts">
                    <button type="button" tabindex="-1" class="act" ${act('break')} data-keep-focus>↵ 줄바꿈<kbd data-flow-key="${name}">Shift+Enter</kbd></button>
                    <button type="button" tabindex="-1" class="act dashed" ${act('find')} data-keep-focus>${icon('plus')}프리셋 연결<kbd data-flow-key="${name}">/</kbd></button>
                </span></div>
            <div class="final fp-board" data-flow="${name}" data-tabstop tabindex="0" role="listbox" aria-label="최종 프롬프트">${innerHtml()}</div>
        </div>`

        function paint(root) {
            const box = spot(root)
            if (!box) return
            wireDrag(box)
            box.innerHTML = innerHtml()
            if (document.activeElement === box) expand(box)
        }
        return {
            html, paint,
            focus: root => spot(root)?.focus({ preventScroll: true }),
            get cursor() { return state.cursor },
        }
    }

    const touchLegend = event => { if (event.target.closest?.('[data-flow]')) NB.store.touch('legend') }
    document.addEventListener('focusin', touchLegend)
    document.addEventListener('focusout', touchLegend)
})(window.NB ??= {})
