// 통합 프롬프트 편집기(NB.promptFlow): 씬 편집(블록/편집.js)과 캐릭터 편집(블록/자료.js)의 1단계가 함께 쓴다.
// 하나의 상자 안에서 `글쓰기`(프리셋 칩 + 자유 텍스트)와 `순서`(프리셋 · 콤마 태그 · 줄바꿈 칩 재배치) 두 모드를 Alt+O 또는 스위치로 오간다.
// 프리셋 칩을 누르면(또는 순서 모드에서 F2) 화면 이동 없이 제자리 편집 카드가 열려 `새 프리셋으로 저장(자동 교체)` · `원본 덮어쓰기` · `이 씬/캐릭터에 풀기` 중 고를 수 있다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const isIn = (el, name) => Boolean(el?.closest?.(`[data-flow-root="${name}"]`))

    NB.promptFlow = ({ name, kind, id, zone, label, placeholder, savePresetAction = '' }) => {
        const store = NB.store
        const ownerId = () => typeof id === 'function' ? id() : id
        const hasBase = kind === 'scene'
        const ownerWord = kind === 'scene' ? '이 씬' : '이 캐릭터'
        const titleText = label ?? (kind === 'scene' ? '프롬프트' : '캐릭터 프롬프트')
        const hintText = placeholder ?? (kind === 'scene'
            ? '이 씬의 프롬프트를 적어요 (Shift+Enter로 줄바꿈 · / 또는 버튼으로 프리셋 연결)'
            : '외모와 의상처럼 이 캐릭터를 늘 따라다니는 프롬프트 (Shift+Enter로 줄바꿈)')
        const state = { mode: 'write', cursor: 0, owner: '', sig: '' }
        const items = () => store.flowItems(kind, ownerId())
        const rootOf = scope => $(`[data-flow-root="${name}"]`, scope ?? document)
        const boxOf = scope => $(`[data-flow="${name}"]`, scope ?? document)
        const act = (verb, arg = '') => `data-do="${name}:${verb}" data-arg="${arg}"`

        const settle = () => {
            const list = items()
            if (state.owner !== ownerId()) { state.owner = ownerId(); state.cursor = 0; state.sig = '' }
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
        const fitSeg = field => {
            if (!field || field.tagName !== 'TEXTAREA') return
            field.style.height = 'auto'
            field.style.height = `${Math.max(40, field.scrollHeight)}px`
        }

        const focusMain = (scope, slot) => {
            const box = boxOf(scope)
            if (!box) return
            if (state.mode === 'order') { box.focus({ preventScroll: true }); expand(box); return }
            const target = (slot !== undefined ? $(`textarea[data-slot="${slot}"]`, box) : null) ?? $('textarea[data-flow-seg]', box)
            if (target) { target.focus({ preventScroll: true }); expand(box) }
        }

        const baseChip = () => hasBase && store.db.base.trim()
            ? `<button type="button" tabindex="-1" class="fp-chip fp-base" ${act('base')} data-keep-focus title="클릭해 글로벌 베이스 수정"><em>베이스</em><span>${esc(store.db.base.trim())}</span></button>`
            : ''
        const qualityChip = () => {
            if (!hasBase) return ''
            const entry = store.sceneOf(ownerId())
            const table = entry && store.modelOf(entry)
            const qualityId = entry ? store.holder(entry, 'quality').quality : 'none'
            const quality = table?.quality.find(q => q.id === qualityId)
            return quality?.prompt
                ? `<span class="fp-chip fp-base fp-locked" title="품질 태그 프리셋"><em>${esc(quality.name)}</em><span>${esc(quality.prompt)}</span></span>`
                : ''
        }

        // ---- 글쓰기 모드: 베이스 · 클릭 가능한 프리셋 칩 · 슬롯별 자유 텍스트 입력 칸 ----
        const writeHtml = () => {
            const blocks = store.flowSlots(kind, ownerId())
            const parts = []
            const base = baseChip()
            if (base) parts.push(`<div class="fp-row-chips">${base}</div>`)
            let segCount = 0
            const textSlots = blocks.filter(b => b.kind === 'slot').length
            let presetBuf = []
            const flushPresets = () => {
                if (!presetBuf.length) return
                parts.push(`<div class="fp-row-chips">${presetBuf.join('')}</div>`)
                presetBuf = []
            }
            for (const block of blocks) {
                if (block.kind === 'preset') {
                    presetBuf.push(`<span class="fp-chip fp-preset fp-w-preset" data-preset-id="${block.presetId}">
                        <button type="button" tabindex="-1" class="fp-preset-main" ${act('edit-preset', block.presetId)} data-keep-focus title="${esc(`${block.folder}/${block.name} · 클릭해 프리셋 수정/따로 저장\n${block.prompt}`)}">
                            <b class="fp-name">${esc(block.name)}</b><small>${esc(cut(block.prompt, 52))}</small><span class="fp-edit-ic">${icon('pencil', '프리셋 편집')}</span>
                        </button>
                        <button type="button" tabindex="-1" class="fp-x" ${act('unlink', block.presetId)} data-keep-focus title="프리셋 연결 끊기">${icon('close', '연결 끊기')}</button></span>`)
                } else {
                    flushPresets()
                    const primary = segCount === 0 ? 'data-primary' : ''
                    const multi = textSlots > 1 ? 'data-multi' : ''
                    parts.push(`<textarea class="fp-seg" data-flow-seg="${name}" data-slot="${block.slot}" data-assist data-tabstop data-tab ${primary} ${multi} rows="2" placeholder="${esc(hintText)}" spellcheck="false">${esc(block.text)}</textarea>`)
                    segCount++
                }
            }
            flushPresets()
            const qual = qualityChip()
            if (qual) parts.push(`<div class="fp-row-chips">${qual}</div>`)
            return parts.join('')
        }

        // ---- 순서 모드: 프리셋 · 콤마 태그 · 줄바꿈 칩을 드래그/키보드로 재배치 ----
        const chipHtml = (item, index) => {
            const cur = index === state.cursor ? 'data-current' : ''
            if (item.kind === 'preset') {
                return `<span class="fp-chip fp-preset" draggable="true" data-idx="${index}" data-preset-id="${item.presetId}" ${cur} ${act('pick', index)} title="${esc(`${item.folder}/${item.name} · 드래그/Shift+←→ 이동 · F2 또는 연필로 편집\n${item.prompt}`)}">
                    <b class="fp-name">${esc(item.name)}</b><small>${esc(cut(item.prompt, 44))}</small>
                    <button type="button" tabindex="-1" class="fp-x fp-ed" ${act('edit-preset', item.presetId)} data-keep-focus title="프리셋 편집 · F2">${icon('pencil', '프리셋 편집')}</button>
                    <button type="button" tabindex="-1" class="fp-x" ${act('drop', index)} data-keep-focus title="프리셋 연결 끊기">${icon('close', '연결 끊기')}</button></span>`
            }
            if (item.kind === 'break') {
                return `<span class="fp-chip fp-br" draggable="true" data-idx="${index}" ${cur} ${act('pick', index)} title="줄바꿈 · Delete로 지우기">↵<button type="button" tabindex="-1" class="fp-x" ${act('drop', index)} data-keep-focus title="줄바꿈 지우기">${icon('close', '줄바꿈 지우기')}</button></span><span class="fp-newline" aria-hidden="true"></span>`
            }
            return `<span class="fp-chip fp-tag" draggable="true" data-idx="${index}" ${cur} ${act('pick', index)} title="드래그 또는 Shift+← →로 이동 · F2로 글쓰기">${esc(item.text)}</span>`
        }
        const orderHtml = () => {
            const list = settle()
            const parts = []
            const base = baseChip()
            if (base) parts.push(base)
            for (let index = 0; index < list.length; index++) parts.push(chipHtml(list[index], index))
            const qual = qualityChip()
            if (qual) parts.push(qual)
            return parts.length ? parts.join('') : '<span class="none">비어 있음 · 글쓰기 모드에서 입력하거나 / 키로 프리셋을 연결해요</span>'
        }

        const headActsHtml = () => state.mode === 'order'
            ? `<button type="button" tabindex="-1" class="act" ${act('break')} data-keep-focus>↵ 줄바꿈<kbd data-flow-key="${name}">Shift+Enter</kbd></button>
               <button type="button" tabindex="-1" class="act dashed" ${act('find')} data-keep-focus>${icon('plus')}프리셋 연결<kbd data-flow-key="${name}">/</kbd></button>`
            : `${savePresetAction ? `<button type="button" tabindex="-1" class="act" data-do="${savePresetAction}" data-keep-focus>프리셋으로 저장<kbd>Ctrl+S</kbd></button>` : ''}
               <button type="button" tabindex="-1" class="act dashed" ${act('find')} data-keep-focus>${icon('plus')}프리셋 연결</button>`

        const modeSwitchHtml = () => `<div class="switch fp-mode" role="group" aria-label="프롬프트 모드">
            <button type="button" tabindex="-1" ${act('mode', 'write')} data-keep-focus ${state.mode === 'write' ? 'data-current' : ''} aria-pressed="${state.mode === 'write'}">글쓰기</button>
            <button type="button" tabindex="-1" ${act('mode', 'order')} data-keep-focus ${state.mode === 'order' ? 'data-current' : ''} aria-pressed="${state.mode === 'order'}">순서</button>
            ${icon('swap')}<kbd>Alt+O</kbd></div>`

        const structureSig = () => {
            const blocks = store.flowSlots(kind, ownerId())
            const entry = hasBase ? store.sceneOf(ownerId()) : null
            const quality = entry ? store.holder(entry, 'quality').quality : ''
            return [ownerId(), state.mode, hasBase ? store.db.base : '', quality,
                blocks.map(b => b.kind === 'preset' ? `p:${b.presetId}:${b.name}:${b.prompt}` : `s:${b.slot}`).join('|')].join('::')
        }

        const redraw = (focus = true, slot) => {
            state.sig = ''
            paint()
            if (focus) focusMain(undefined, slot)
        }
        const setMode = mode => {
            const next = mode ?? (state.mode === 'write' ? 'order' : 'write')
            if (state.mode === next) return
            state.mode = next
            state.sig = ''
            paint()
            store.touch('legend')
            focusMain()
        }

        // ---- 프리셋 제자리 편집 카드 (방법 A): 새 프리셋 저장(자동 교체) / 원본 덮어쓰기 / 이 씬에 풀기 ----
        const openPresetCard = (presetId, anchor) => {
            const preset = store.presetOf(presetId)
            if (!preset) return
            const { scenes, characters } = store.usedIn('preset', preset.id)
            const usageParts = [scenes.length ? `씬 ${scenes.length}` : '', characters.length ? `캐릭터 ${characters.length}` : ''].filter(Boolean)
            const usageText = usageParts.length ? `${usageParts.join(' · ')}에서 사용 중` : '연결된 곳 없음'
            const defaultFork = `${preset.folder}/${preset.name} 사본`
            const cardHtml = `<div class="pe-card float-card" role="dialog" aria-label="프리셋 편집 · ${esc(preset.name)}">
                <div class="pe-head">
                    <div class="pe-title"><b>${esc(preset.name)}</b><span class="pe-folder">${esc(preset.folder)}</span><em class="pe-usage">${esc(usageText)}</em></div>
                    <button type="button" class="icon-btn" data-pe-close aria-label="닫기">${icon('close', '닫기')}</button>
                </div>
                <div class="field"><span>프롬프트</span><textarea data-pe="prompt" rows="3" spellcheck="false">${esc(preset.prompt)}</textarea></div>
                <div class="field"><span>UC</span><textarea data-pe="uc" rows="2" placeholder="없음" spellcheck="false">${esc(preset.uc)}</textarea></div>
                <div class="pe-fork" hidden>
                    <div class="field"><span>새 프리셋 폴더/이름</span><input data-pe="forkName" value="${esc(defaultFork)}" spellcheck="false" placeholder="예: 그림체/부드러운 셀화"></div>
                    <div class="pe-fork-acts">
                        <button type="button" class="act pe-primary" data-pe-action="fork-confirm">저장 후 교체<kbd>Enter</kbd></button>
                        <button type="button" class="act" data-pe-action="fork-cancel">취소</button>
                    </div>
                </div>
                <div class="pe-acts">
                    <button type="button" class="act pe-primary" data-pe-action="fork">새 프리셋으로 저장</button>
                    <button type="button" class="act" data-pe-action="overwrite">원본 덮어쓰기</button>
                    <button type="button" class="act" data-pe-action="unpack">${ownerWord}에 풀기</button>
                </div>
            </div>`

            let card, promptEl, ucEl, forkWrap, forkInput, actsBar
            const showFork = show => {
                forkWrap.hidden = !show
                actsBar.hidden = show
                if (show) {
                    forkInput.focus()
                    const slash = forkInput.value.lastIndexOf('/')
                    forkInput.setSelectionRange(slash >= 0 ? slash + 1 : 0, forkInput.value.length)
                } else promptEl.focus()
            }
            const commitFork = () => {
                const raw = forkInput.value.trim()
                const slash = raw.lastIndexOf('/')
                const folder = slash >= 0 ? raw.slice(0, slash).trim() : preset.folder
                const newName = (slash >= 0 ? raw.slice(slash + 1) : raw).trim()
                if (!newName) { NB.toast('새 프리셋 이름을 적어 주세요'); forkInput.focus(); return }
                const created = store.forkPreset(kind, ownerId(), preset.id, { folder, name: newName, prompt: promptEl.value, uc: ucEl.value })
                if (!created) return
                NB.closeOverlay()
                NB.toast(`새 프리셋 저장 · ${created.folder}/${created.name} (${ownerWord} 연결 교체됨)`)
                redraw(true)
            }
            const commitOverwrite = () => {
                store.patchItem('preset', preset.id, { prompt: promptEl.value, uc: ucEl.value })
                NB.closeOverlay()
                NB.toast(`프리셋 수정 완료 · ${preset.name} (${usageText})`)
                redraw(true)
            }
            const commitUnpack = () => {
                store.unpackPreset(kind, ownerId(), preset.id, promptEl.value)
                NB.closeOverlay()
                NB.toast(`${preset.name} 내용을 ${ownerWord} 프롬프트로 풀어 넣었어요 · 원본 프리셋은 그대로예요`)
                redraw(true)
            }

            const overlay = NB.openOverlay(cardHtml, event => {
                if (event.key === 'Escape' && !forkWrap.hidden) { event.preventDefault(); showFork(false); return true }
                if (event.key === 'Enter' && document.activeElement === forkInput) { event.preventDefault(); commitFork(); return true }
                return false
            }, () => { focusMain() }, 'overlay clear')

            card = $('.pe-card', overlay)
            promptEl = $('[data-pe="prompt"]', card)
            ucEl = $('[data-pe="uc"]', card)
            forkWrap = $('.pe-fork', card)
            forkInput = $('[data-pe="forkName"]', card)
            actsBar = $('.pe-acts', card)

            card.addEventListener('click', event => {
                if (event.target.closest('[data-pe-close]')) { NB.closeOverlay(); return }
                const btn = event.target.closest('[data-pe-action]')
                if (!btn) return
                const action = btn.dataset.peAction
                if (action === 'fork') showFork(true)
                else if (action === 'fork-cancel') showFork(false)
                else if (action === 'fork-confirm') commitFork()
                else if (action === 'overwrite') commitOverwrite()
                else if (action === 'unpack') commitUnpack()
            })

            const rect = (anchor instanceof Element ? anchor : boxOf() ?? document.body).getBoundingClientRect()
            const w = card.offsetWidth, h = card.offsetHeight
            const left = NB.clamp(rect.left, 12, window.innerWidth - w - 12)
            const below = rect.bottom + 6
            const top = below + h <= window.innerHeight - 12 ? below : Math.max(12, rect.top - h - 6)
            Object.assign(card.style, { left: `${left}px`, top: `${top}px` })
            promptEl.focus()
            promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length)
        }

        // ---- 순서 모드 조작 ----
        const pick = index => { const list = items(); if (!list.length) return; state.cursor = NB.clamp(index, 0, list.length - 1); redraw(true) }
        const move = direction => {
            const list = items()
            if (state.cursor < 0 || !list.length) return
            const to = store.moveFlow(kind, ownerId(), state.cursor, state.cursor + direction)
            if (to >= 0) state.cursor = to
            redraw(true)
        }
        const dropAt = index => {
            const list = items()
            const item = list[index]
            if (!item) return
            if (item.kind === 'tag') { store.say('태그는 글쓰기 모드(Alt+O)에서 수정하거나 지워 주세요'); return }
            store.dropFlow(kind, ownerId(), index)
            state.cursor = NB.clamp(index, 0, Math.max(0, items().length - 1))
            redraw(true)
        }
        const unlinkById = presetId => {
            store.unlinkPreset(kind, ownerId(), presetId)
            redraw(true)
        }
        const addBreak = () => {
            const at = state.cursor >= 0 ? state.cursor : items().length - 1
            const next = store.toggleBreak(kind, ownerId(), at)
            if (next >= 0) state.cursor = next
            redraw(true)
        }
        const editBase = () => NB.editWindow({
            title: '글로벌 베이스', note: '모든 씬의 맨 앞에 붙어요',
            fields: [{ key: 'base', label: '글로벌 베이스', value: store.db.base, rows: 3 }],
            save: values => { store.write('base', values.base) },
        })
        const editCurrent = () => {
            const item = items()[state.cursor]
            if (!item) return editBase()
            if (item.kind === 'preset') {
                const chip = $(`[data-idx="${state.cursor}"]`, boxOf())
                openPresetCard(item.presetId, chip)
            } else if (item.kind === 'tag') setMode('write')
        }
        const findPreset = anchor => {
            const free = store.presetList().filter(preset => !store.isLinked(kind, ownerId(), preset.id))
            if (!free.length) { store.say('연결할 프리셋이 더 없어요'); return }
            NB.menu(free.map(preset => ({ label: `${preset.folder}/${preset.name}`, hint: cut(preset.prompt, 28), id: preset.id })), anchor ?? boxOf() ?? document.body, {
                search: true, placeholder: '연결할 프리셋 찾기', empty: '맞는 프리셋이 없어요',
                onClose: () => focusMain(),
                onPick: picked => {
                    const after = state.mode === 'order' && state.cursor >= 0 ? state.cursor : undefined
                    const at = store.linkPreset(kind, ownerId(), picked.id, after)
                    if (at >= 0) state.cursor = at
                    redraw(true)
                },
            })
        }

        const stepVertical = direction => {
            const box = boxOf()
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

        // ---- 위임 이벤트(입력 · 포커스 확장 · 드래그 앤 드롭 · 더블클릭) ----
        let dragFrom = -1
        const wireBox = box => {
            if (!box || box.dataset.wired) return
            box.dataset.wired = '1'
            const clearMarks = () => {
                for (const chip of $$('[data-drop], [data-dragging]', box)) { chip.removeAttribute('data-drop'); chip.removeAttribute('data-dragging') }
            }
            box.addEventListener('focusin', () => expand(box))
            box.addEventListener('input', event => {
                const seg = event.target.closest?.('[data-flow-seg]')
                if (!seg) return
                fitSeg(seg)
                store.setFlowSlot(kind, ownerId(), +seg.dataset.slot, seg.value, true)
                expand(box)
            })
            box.addEventListener('click', event => {
                if (state.mode !== 'write') return
                if (event.target === box || event.target.classList.contains('fp-row-chips')) {
                    const last = $$('textarea[data-flow-seg]', box).at(-1)
                    if (last) last.focus()
                }
            })
            box.addEventListener('dblclick', event => {
                if (state.mode !== 'order') return
                const chip = event.target.closest?.('[data-idx]')
                if (!chip) return
                const item = items()[+chip.dataset.idx]
                if (item?.kind === 'preset') openPresetCard(item.presetId, chip)
                else if (item?.kind === 'tag') setMode('write')
            })
            box.addEventListener('dragstart', event => {
                if (state.mode !== 'order') return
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
                    if (to >= 0) { state.cursor = to; redraw(true) }
                    return
                }
                const target = +chip.dataset.idx
                if (target === from) return
                const r = chip.getBoundingClientRect()
                const after = event.clientX >= r.left + r.width / 2
                let to = after ? target + 1 : target
                if (from < to) to -= 1
                const landed = store.moveFlow(kind, ownerId(), from, to)
                if (landed >= 0) { state.cursor = landed; redraw(true) }
            })
            box.addEventListener('dragend', () => { dragFrom = -1; clearMarks() })
        }

        NB.on(`${name}:mode`, mode => setMode(mode))
        NB.on(`${name}:pick`, index => { pick(+index); focusMain() })
        NB.on(`${name}:drop`, index => dropAt(+index))
        NB.on(`${name}:unlink`, presetId => unlinkById(presetId))
        NB.on(`${name}:edit-preset`, (presetId, button) => openPresetCard(presetId, button))
        NB.on(`${name}:find`, (arg, el) => findPreset(el))
        NB.on(`${name}:break`, () => addBreak())
        NB.on(`${name}:base`, () => editBase())

        const inRoot = () => isIn(document.activeElement, name)
        const inOrder = () => state.mode === 'order' && document.activeElement?.dataset?.flow === name
        NB.bind(zone, [
            { on: 'Alt+O', caps: ['Alt+O'], label: '글쓰기·순서 전환', when: () => Boolean(rootOf()?.offsetParent !== null), run: () => setMode() },
            { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →', 'Shift+← →'], label: '이동', when: inOrder, run: (event, key) => pick(state.cursor + (key === 'ArrowRight' ? 1 : -1)) },
            { on: ['ArrowUp', 'ArrowDown'], when: inOrder, run: (event, key) => stepVertical(key === 'ArrowDown' ? 1 : -1) },
            { on: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'], when: inOrder, run: (event, key) => move(key.endsWith('Right') || key.endsWith('Down') ? 1 : -1) },
            { on: 'Shift+Enter', caps: ['Shift+Enter'], label: '줄바꿈', when: inOrder, run: addBreak },
            { on: ['Delete', 'Backspace'], caps: ['Delete'], label: '끊기', when: inOrder, run: () => dropAt(state.cursor) },
            { on: '/', label: '프리셋', when: inOrder, run: () => findPreset() },
            { on: 'F2', label: '고치기', when: inOrder, run: editCurrent },
        ])

        const html = () => `<div class="fp-field field" data-flow-root="${name}">
            <div class="fp-head">
                <div class="fp-head-left"><span>${esc(titleText)}</span>${modeSwitchHtml()}</div>
                <span class="fp-acts" data-fp-acts>${headActsHtml()}</span>
            </div>
            <div class="fp-box" data-flow="${name}" data-mode="${state.mode}" ${state.mode === 'order' ? 'data-tabstop data-tab tabindex="0" role="listbox"' : ''} aria-label="${esc(titleText)}"></div>
        </div>`

        function paint(root) {
            const holder = rootOf(root)
            const box = boxOf(root)
            if (!holder || !box) return
            if (!box.dataset.wired) state.sig = ''
            wireBox(box)
            // 글쓰기 모드에서 텍스트 칸에 포커스가 있고 구조(대상·모드·베이스·품질·프리셋·슬롯)가 같으면 DOM을 덮어쓰지 않아 커서와 IME 조합을 지킨다.
            const sig = structureSig()
            const activeSeg = state.mode === 'write' && box.contains(document.activeElement) && document.activeElement.matches('[data-flow-seg]') ? document.activeElement : null
            if (activeSeg && sig === state.sig) {
                fitSeg(activeSeg)
                expand(box)
                return
            }
            const modeSwitch = $('.fp-mode', holder)
            if (modeSwitch) modeSwitch.outerHTML = modeSwitchHtml()
            const acts = $('[data-fp-acts]', holder)
            if (acts) acts.innerHTML = headActsHtml()
            box.dataset.mode = state.mode
            if (state.mode === 'order') {
                box.setAttribute('data-tabstop', '')
                box.setAttribute('data-tab', '')
                box.tabIndex = 0
                box.setAttribute('role', 'listbox')
                box.innerHTML = orderHtml()
            } else {
                box.removeAttribute('data-tabstop')
                box.removeAttribute('data-tab')
                box.removeAttribute('tabindex')
                box.removeAttribute('role')
                box.innerHTML = writeHtml()
                for (const seg of $$('textarea[data-flow-seg]', box)) fitSeg(seg)
            }
            state.sig = sig
            if (box.contains(document.activeElement)) expand(box)
        }

        return {
            html, paint, setMode, openPresetCard,
            focus: scope => focusMain(scope),
            get mode() { return state.mode },
            get cursor() { return state.cursor },
            inRoot,
        }
    }

    const touchLegend = event => { if (event.target.closest?.('[data-flow-root]')) NB.store.touch('legend') }
    document.addEventListener('focusin', touchLegend)
    document.addEventListener('focusout', touchLegend)
})(window.NB ??= {})
