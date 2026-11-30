// 통합 프롬프트·UC 편집기(NB.promptFlow): 씬 편집(1 프롬프트 · 2 UC)과 캐릭터 편집(1 프롬프트 · 2 UC)이 함께 쓴다.
// 하나의 상자 안에서 `글쓰기`(글로벌 칩 · 프리셋 칩 · 슬롯별 자유 텍스트)와 `순서`(베이스/글로벌 UC · 프리셋 · 콤마 태그 · 줄바꿈 칩 재배치) 두 모드를 Alt+O로 오간다.
// 글쓰기 모드에서는 방향키로 텍스트 구간과 칩 사이를 끊김 없이 오가고, 칩에서 Enter(또는 클릭)로 제자리 편집 카드를 연다.
// 편집 카드 안에서도 방향키로 입력 칸 → 저장 옵션 → 다음 줄(없으면 줄 추가)까지 자연스럽게 이어진다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const isIn = (el, name) => Boolean(el?.closest?.(`[data-flow-root="${name}"]`))
    // 텍스트 한 줄이 실제로 줄바꿈(wrap)되었는지 판정하기 위한 가벼운 폭 측정기.
    let measureCtx = null
    const textWidth = (text, el) => {
        if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
        const st = getComputedStyle(el)
        measureCtx.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`
        return measureCtx.measureText(text).width
    }
    /** True when the textarea caret sits on the requested edge (`start` | `end` | `top` | `bottom`) with no selection. */
    const caretAtEdge = (ta, edge) => {
        if (!ta || ta.tagName !== 'TEXTAREA' || ta.selectionStart !== ta.selectionEnd) return false
        const pos = ta.selectionStart, val = ta.value
        if (edge === 'start') return pos === 0
        if (edge === 'end') return pos === val.length
        const st = getComputedStyle(ta)
        const innerW = Math.max(40, ta.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) - 4)
        if (edge === 'top') {
            if (pos === 0) return true
            const before = val.slice(0, pos)
            if (before.includes('\n')) return false
            return textWidth(before, ta) <= innerW
        }
        if (edge === 'bottom') {
            if (pos === val.length) return true
            const after = val.slice(pos)
            if (after.includes('\n')) return false
            const lastNl = val.lastIndexOf('\n')
            const lastLine = lastNl < 0 ? val : val.slice(lastNl + 1)
            return textWidth(lastLine, ta) <= innerW || textWidth(after, ta) <= innerW
        }
        return false
    }

    NB.promptFlow = ({ name, kind, channel = 'prompt', id, zone, label, placeholder, savePresetAction = '' }) => {
        const store = NB.store
        const isUc = channel === 'uc'
        const ownerId = () => typeof id === 'function' ? id() : id
        const isScene = kind === 'scene'
        const ownerWord = isScene ? '이 씬' : '이 캐릭터'
        const globalWord = isUc ? '글로벌 UC' : '글로벌 베이스'
        const globalChipLabel = isUc ? '글로벌 UC' : '베이스'
        const titleText = label ?? (isUc ? (isScene ? 'UC' : '캐릭터 UC') : (isScene ? '프롬프트' : '캐릭터 프롬프트'))
        const hintText = placeholder ?? (isUc
            ? (isScene ? '이 씬에서만 제외할 UC 태그를 적어요 (Shift+Enter로 줄바꿈 · 방향키로 칩 선택)' : '이 캐릭터에만 적용할 UC 태그를 적어요 (Shift+Enter로 줄바꿈)')
            : (isScene ? '이 씬의 프롬프트를 적어요 (Shift+Enter로 줄바꿈 · 방향키로 프리셋·베이스 선택)' : '외모와 의상처럼 이 캐릭터를 늘 따라다니는 프롬프트 (Shift+Enter로 줄바꿈)'))
        const state = { mode: 'write', cursor: 0, owner: '', sig: '', openSlot: -1 }
        const items = () => store.flowItems(kind, ownerId(), channel)
        const rootOf = scope => $(`[data-flow-root="${name}"]`, scope ?? document)
        const boxOf = scope => $(`[data-flow="${name}"]`, scope ?? document)
        const act = (verb, arg = '') => `data-do="${name}:${verb}" data-arg="${arg}"`

        const settle = () => {
            const list = items()
            if (state.owner !== ownerId()) { state.owner = ownerId(); state.cursor = 0; state.sig = ''; state.openSlot = -1 }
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

        const focusNode = (node, edge = 'end') => {
            if (!node) return false
            const box = boxOf()
            node.focus({ preventScroll: true })
            if (node.tagName === 'TEXTAREA') {
                const pos = edge === 'start' ? 0 : node.value.length
                node.setSelectionRange(pos, pos)
            }
            node.scrollIntoView({ block: 'nearest' })
            if (box) expand(box)
            return true
        }
        const focusMain = (scope, slot) => {
            const box = boxOf(scope)
            if (!box) return
            if (state.mode === 'order') { box.focus({ preventScroll: true }); expand(box); return }
            const target = (slot !== undefined ? $(`textarea[data-slot="${slot}"]`, box) : null) ?? $('textarea[data-flow-seg]', box)
            if (target) focusNode(target, 'end')
            else focusNode($('[data-fp-node]', box), 'start')
        }
        /** Opens an empty text slot at `slotIndex` (e.g. pressing ↓ past the last chip) and focuses it. */
        const openAndFocusSlot = slotIndex => {
            state.openSlot = slotIndex
            state.sig = ''
            paint()
            const target = $(`textarea[data-slot="${slotIndex}"]`, boxOf())
            return focusNode(target, 'start')
        }

        const activeUcPreset = () => {
            if (!isScene || !isUc) return null
            const entry = store.sceneOf(ownerId())
            const table = entry && store.modelOf(entry)
            const idNow = entry ? store.holder(entry, 'ucPreset').ucPreset : 'none'
            const found = table?.ucPresets.find(item => item.id === idNow)
            return found?.uc ? found : null
        }
        const ucPresetChip = () => {
            const preset = activeUcPreset()
            if (!preset) return ''
            return `<span class="fp-chip fp-base fp-w-preset"><button type="button" tabindex="-1" class="fp-preset-main fp-base-main" data-fp-node="uc-preset" ${act('edit-uc-preset')} data-keep-focus title="${esc(`UC 프리셋 · ${preset.name} · 클릭 또는 Enter로 내용 보기·이 씬 UC로 풀기\n${preset.uc}`)}">
                <em>UC 프리셋 · ${esc(preset.name)}</em><small>${esc(cut(preset.uc, 46))}</small><span class="fp-edit-ic">${icon('pencil', '보기 · 풀기')}</span></button></span>`
        }
        const qualityChip = () => {
            if (!isScene || isUc) return ''
            const entry = store.sceneOf(ownerId())
            const table = entry && store.modelOf(entry)
            const qualityId = entry ? store.holder(entry, 'quality').quality : 'none'
            const quality = table?.quality.find(q => q.id === qualityId)
            return quality?.prompt
                ? `<span class="fp-chip fp-base fp-locked" title="품질 태그 프리셋"><em>${esc(quality.name)}</em><span>${esc(quality.prompt)}</span></span>`
                : ''
        }

        // ---- 글쓰기 모드: UC 프리셋 · 이동/편집 가능한 베이스/글로벌 UC 칩 · 프리셋 칩 · 슬롯별 자유 텍스트 ----
        const writeHtml = () => {
            const blocks = store.flowSlots(kind, ownerId(), state.openSlot, channel)
            const parts = []
            const up = ucPresetChip()
            if (up) parts.push(`<div class="fp-row-chips">${up}</div>`)
            let segCount = 0
            const textSlots = blocks.filter(b => b.kind === 'slot').length
            let chipBuf = []
            const flushChips = () => {
                if (!chipBuf.length) return
                parts.push(`<div class="fp-row-chips">${chipBuf.join('')}</div>`)
                chipBuf = []
            }
            for (const block of blocks) {
                if (block.kind === 'base' || block.kind === 'globalUc') {
                    chipBuf.push(`<span class="fp-chip fp-base fp-w-preset" data-global-chip>
                        <button type="button" tabindex="-1" class="fp-preset-main fp-base-main" data-fp-node="global" data-after-slot="${block.slotIndex + 1}" ${act('edit-global')} data-keep-focus title="${esc(`${globalWord} · Enter 또는 클릭으로 편집·이 씬에 풀기 (순서 모드에서 위치 이동 가능)\n${block.text}`)}">
                            <em>${esc(globalChipLabel)}</em><small>${esc(cut(block.text, 56))}</small><span class="fp-edit-ic">${icon('pencil', `${globalWord} 편집`)}</span>
                        </button></span>`)
                } else if (block.kind === 'preset') {
                    const preview = isUc ? block.uc : block.prompt
                    chipBuf.push(`<span class="fp-chip fp-preset fp-w-preset" data-preset-id="${block.presetId}">
                        <button type="button" tabindex="-1" class="fp-preset-main" data-fp-node="preset" data-preset-id="${block.presetId}" data-after-slot="${block.slotIndex + 1}" ${act('edit-preset', block.presetId)} data-keep-focus title="${esc(`${block.folder}/${block.name} · Enter 또는 클릭으로 프리셋 편집\n${preview}`)}">
                            <b class="fp-name">${esc(block.name)}</b><small>${esc(cut(preview, 52))}</small><span class="fp-edit-ic">${icon('pencil', '프리셋 편집')}</span>
                        </button>
                        <button type="button" tabindex="-1" class="fp-x" ${act('unlink', block.presetId)} data-keep-focus title="${isUc ? '이 씬 UC에서 빼기' : '프리셋 연결 끊기'}">${icon('close', isUc ? 'UC에서 빼기' : '연결 끊기')}</button></span>`)
                } else {
                    flushChips()
                    const primary = segCount === 0 ? 'data-primary' : ''
                    const multi = textSlots > 1 ? 'data-multi' : ''
                    parts.push(`<textarea class="fp-seg" data-fp-node="seg" data-flow-seg="${name}" data-slot="${block.slot}" data-assist data-tabstop data-tab ${primary} ${multi} rows="2" placeholder="${esc(hintText)}" spellcheck="false">${esc(block.text)}</textarea>`)
                    segCount++
                }
            }
            flushChips()
            const qual = qualityChip()
            if (qual) parts.push(`<div class="fp-row-chips">${qual}</div>`)
            return parts.join('')
        }

        // ---- 순서 모드: 베이스/글로벌 UC · 프리셋 · 콤마 태그 · 줄바꿈을 모두 드래그/키보드로 재배치 ----
        const chipHtml = (item, index) => {
            const cur = index === state.cursor ? 'data-current' : ''
            if (item.kind === 'base' || item.kind === 'globalUc') {
                return `<span class="fp-chip fp-base fp-movable" draggable="true" data-idx="${index}" data-global-chip ${cur} ${act('pick', index)} title="${esc(`${globalWord} · 드래그/Shift+←→ 이동 · F2 또는 연필로 편집\n${item.text}`)}">
                    <em>${esc(globalChipLabel)}</em><small>${esc(cut(item.text, 44))}</small>
                    <button type="button" tabindex="-1" class="fp-x fp-ed" ${act('edit-global')} data-keep-focus title="${globalWord} 편집 · F2">${icon('pencil', `${globalWord} 편집`)}</button></span>`
            }
            if (item.kind === 'preset') {
                const preview = isUc ? item.uc : item.prompt
                return `<span class="fp-chip fp-preset" draggable="true" data-idx="${index}" data-preset-id="${item.presetId}" ${cur} ${act('pick', index)} title="${esc(`${item.folder}/${item.name} · 드래그/Shift+←→ 이동 · F2 또는 연필로 편집\n${preview}`)}">
                    <b class="fp-name">${esc(item.name)}</b><small>${esc(cut(preview, 44))}</small>
                    <button type="button" tabindex="-1" class="fp-x fp-ed" ${act('edit-preset', item.presetId)} data-keep-focus title="프리셋 편집 · F2">${icon('pencil', '프리셋 편집')}</button>
                    <button type="button" tabindex="-1" class="fp-x" ${act('drop', index)} data-keep-focus title="${isUc ? 'UC에서 빼기' : '프리셋 연결 끊기'}">${icon('close', isUc ? 'UC에서 빼기' : '연결 끊기')}</button></span>`
            }
            if (item.kind === 'break') {
                return `<span class="fp-chip fp-br" draggable="true" data-idx="${index}" ${cur} ${act('pick', index)} title="줄바꿈 · Delete로 지우기">↵<button type="button" tabindex="-1" class="fp-x" ${act('drop', index)} data-keep-focus title="줄바꿈 지우기">${icon('close', '줄바꿈 지우기')}</button></span><span class="fp-newline" aria-hidden="true"></span>`
            }
            return `<span class="fp-chip fp-tag" draggable="true" data-idx="${index}" ${cur} ${act('pick', index)} title="드래그 또는 Shift+← →로 이동 · F2로 글쓰기">${esc(item.text)}</span>`
        }
        const orderHtml = () => {
            const list = settle()
            const parts = []
            const up = ucPresetChip()
            if (up) parts.push(up)
            for (let index = 0; index < list.length; index++) parts.push(chipHtml(list[index], index))
            const qual = qualityChip()
            if (qual) parts.push(qual)
            return parts.length ? parts.join('') : '<span class="none">비어 있음 · 글쓰기 모드에서 입력하거나 / 키로 프리셋을 연결해요</span>'
        }

        const headActsHtml = () => state.mode === 'order'
            ? `<button type="button" tabindex="-1" class="act" ${act('break')} data-keep-focus>↵ 줄바꿈<kbd data-flow-key="${name}">Shift+Enter</kbd></button>
               ${isUc ? '' : `<button type="button" tabindex="-1" class="act dashed" ${act('find')} data-keep-focus>${icon('plus')}프리셋 연결<kbd data-flow-key="${name}">/</kbd></button>`}`
            : `${savePresetAction ? `<button type="button" tabindex="-1" class="act" data-do="${savePresetAction}" data-keep-focus>프리셋으로 저장<kbd>Ctrl+S</kbd></button>` : ''}
               ${isUc ? '' : `<button type="button" tabindex="-1" class="act dashed" ${act('find')} data-keep-focus>${icon('plus')}프리셋 연결</button>`}`

        const modeSwitchHtml = () => `<div class="switch fp-mode" role="group" aria-label="${esc(titleText)} 모드">
            <button type="button" tabindex="-1" ${act('mode', 'write')} data-keep-focus ${state.mode === 'write' ? 'data-current' : ''} aria-pressed="${state.mode === 'write'}">글쓰기</button>
            <button type="button" tabindex="-1" ${act('mode', 'order')} data-keep-focus ${state.mode === 'order' ? 'data-current' : ''} aria-pressed="${state.mode === 'order'}">순서</button>
            ${icon('swap')}<kbd>Alt+O</kbd></div>`

        const structureSig = () => {
            const blocks = store.flowSlots(kind, ownerId(), state.openSlot, channel)
            const entry = isScene ? store.sceneOf(ownerId()) : null
            const extra = !entry ? '' : isUc ? store.holder(entry, 'ucPreset').ucPreset : store.holder(entry, 'quality').quality
            return [ownerId(), channel, state.mode, extra,
                blocks.map(b => b.kind === 'preset' ? `p:${b.presetId}:${b.name}:${isUc ? b.uc : b.prompt}`
                    : b.kind === 'base' || b.kind === 'globalUc' ? `g:${b.kind}:${b.text}`
                    : `s:${b.slot}`).join('|')].join('::')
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
            state.openSlot = -1
            state.sig = ''
            paint()
            store.touch('legend')
            focusMain()
        }

        /** Moves focus to the adjacent node (`direction` -1 | 1) in write mode. Moving down past the last chip opens a new trailing text slot. */
        const stepWriteNode = (fromEl, direction, wantNextLine = false) => {
            const box = boxOf()
            if (!box) return false
            const nodes = $$('[data-fp-node]', box)
            const idx = nodes.indexOf(fromEl)
            if (idx < 0) return false
            if (direction > 0) {
                if (wantNextLine) {
                    const nextSeg = nodes.slice(idx + 1).find(n => n.dataset.fpNode === 'seg')
                    if (nextSeg) return focusNode(nextSeg, 'start')
                    const afterSlot = Number(fromEl.dataset.afterSlot)
                    if (Number.isFinite(afterSlot)) return openAndFocusSlot(afterSlot)
                    return false
                }
                const next = nodes[idx + 1]
                if (next) return focusNode(next, 'start')
                if (fromEl.dataset.fpNode === 'preset' || fromEl.dataset.fpNode === 'global') {
                    const afterSlot = Number(fromEl.dataset.afterSlot)
                    if (Number.isFinite(afterSlot)) return openAndFocusSlot(afterSlot)
                }
                return false
            }
            const prev = nodes[idx - 1]
            return prev ? focusNode(prev, 'end') : false
        }

        const positionCard = (card, anchor) => {
            const rect = (anchor instanceof Element ? anchor : boxOf() ?? document.body).getBoundingClientRect()
            const w = card.offsetWidth, h = card.offsetHeight
            const left = NB.clamp(rect.left, 12, window.innerWidth - w - 12)
            const below = rect.bottom + 6
            const top = below + h <= window.innerHeight - 12 ? below : Math.max(12, rect.top - h - 6)
            Object.assign(card.style, { left: `${left}px`, top: `${top}px` })
        }

        // ---- 글로벌 베이스 / 글로벌 UC 제자리 편집 카드: 모든 씬에 반영 · 이 씬에 풀기 ----
        const openGlobalCard = anchor => {
            const fieldKey = isUc ? 'uc' : 'base'
            const currentVal = store.read(fieldKey)
            const cardHtml = `<div class="pe-card float-card" role="dialog" aria-label="${esc(globalWord)} 편집">
                <div class="pe-head">
                    <div class="pe-title"><b>${esc(globalWord)}</b><em class="pe-usage">모든 씬 공통</em></div>
                    <button type="button" class="icon-btn" data-pe-close aria-label="닫기">${icon('close', '닫기')}</button>
                </div>
                <div class="field"><span>${esc(globalWord)}</span><textarea data-pe="global" rows="3" spellcheck="false">${esc(currentVal)}</textarea></div>
                <div class="pe-acts">
                    <button type="button" class="act pe-primary" data-pe-action="save-global">모든 씬에 반영</button>
                    <button type="button" class="act" data-pe-action="unpack-global">${ownerWord}에 풀기</button>
                </div>
            </div>`

            let card, ta, actsBar
            let customExit = null
            const saveGlobal = () => {
                store.write(fieldKey, ta.value)
                customExit = () => redraw(true)
                NB.closeOverlay()
                NB.toast(`${globalWord}를 수정했어요 (모든 씬에 반영)`)
            }
            const unpack = () => {
                store.unpackGlobal(kind, ownerId(), channel, ta.value)
                customExit = () => redraw(true)
                NB.closeOverlay()
                NB.toast(`${globalWord} 내용을 ${ownerWord}으로 풀어 넣었어요 · 다른 씬의 공통 값은 그대로예요`)
            }
            const exitWithArrow = direction => {
                const dirty = ta.value !== currentVal
                customExit = () => {
                    const box = boxOf()
                    if (state.mode !== 'write' || !box) { focusMain(); return }
                    const chipBtn = $('[data-fp-node="global"]', box)
                    if (!chipBtn || !stepWriteNode(chipBtn, direction, direction > 0)) focusNode(chipBtn ?? $('[data-fp-node]', box), 'start')
                }
                NB.closeOverlay()
                if (dirty) NB.toast(`${globalWord} 수정은 저장하지 않고 넘어갔어요`)
            }

            const overlay = NB.openOverlay(cardHtml, event => {
                const active = document.activeElement
                const key = event.key
                if (active === ta) {
                    if (key === 'ArrowDown' && caretAtEdge(ta, 'bottom')) { event.preventDefault(); $('button', actsBar)?.focus(); return true }
                    if (key === 'ArrowUp' && caretAtEdge(ta, 'top')) { event.preventDefault(); exitWithArrow(-1); return true }
                } else if (actsBar.contains(active)) {
                    const btns = $$('button', actsBar)
                    const idx = btns.indexOf(active)
                    if (key === 'ArrowRight' || key === 'ArrowLeft') { event.preventDefault(); btns[(idx + (key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length]?.focus(); return true }
                    if (key === 'ArrowUp') { event.preventDefault(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return true }
                    if (key === 'ArrowDown') { event.preventDefault(); exitWithArrow(1); return true }
                }
                return false
            }, () => {
                if (customExit) { const run = customExit; customExit = null; run(); return }
                const chipBtn = state.mode === 'write' ? $('[data-fp-node="global"]', boxOf()) : null
                if (chipBtn) focusNode(chipBtn); else focusMain()
            }, 'overlay clear')

            card = $('.pe-card', overlay)
            ta = $('[data-pe="global"]', card)
            actsBar = $('.pe-acts', card)
            card.addEventListener('click', event => {
                if (event.target.closest('[data-pe-close]')) { NB.closeOverlay(); return }
                const action = event.target.closest('[data-pe-action]')?.dataset.peAction
                if (action === 'save-global') saveGlobal()
                else if (action === 'unpack-global') unpack()
            })
            positionCard(card, anchor)
            ta.focus()
            ta.setSelectionRange(ta.value.length, ta.value.length)
        }

        // ---- 모델 내장 UC 프리셋(Heavy/Light 등) 확인 및 이 씬 UC로 풀기 카드 ----
        const openUcPresetCard = anchor => {
            const preset = activeUcPreset()
            if (!preset) return
            const cardHtml = `<div class="pe-card float-card" role="dialog" aria-label="UC 프리셋 · ${esc(preset.name)}">
                <div class="pe-head">
                    <div class="pe-title"><b>UC 프리셋 · ${esc(preset.name)}</b><em class="pe-usage">모델 내장</em></div>
                    <button type="button" class="icon-btn" data-pe-close aria-label="닫기">${icon('close', '닫기')}</button>
                </div>
                <div class="field"><span>포함된 제외 태그 (일부만 빼려면 아래 버튼으로 풀어 주세요)</span><textarea data-pe="ucp" rows="4" spellcheck="false">${esc(preset.uc)}</textarea></div>
                <div class="pe-acts">
                    <button type="button" class="act pe-primary" data-pe-action="unpack-ucp">이 씬 UC로 풀기</button>
                    <button type="button" class="act" data-pe-close>닫기</button>
                </div>
            </div>`

            let card, ta, actsBar
            let customExit = null
            const unpackUcp = () => {
                store.unpackUcPreset(ownerId(), ta.value)
                customExit = () => redraw(true)
                NB.closeOverlay()
                NB.toast(`UC 프리셋(${preset.name})을 이 씬 UC로 풀고 프리셋을 '없음'으로 바꿨어요`)
            }
            const exitDown = () => {
                customExit = () => {
                    const box = boxOf()
                    const chipBtn = $('[data-fp-node="uc-preset"]', box)
                    if (!chipBtn || !stepWriteNode(chipBtn, 1, false)) focusMain()
                }
                NB.closeOverlay()
            }

            const overlay = NB.openOverlay(cardHtml, event => {
                const active = document.activeElement
                const key = event.key
                if (active === ta && key === 'ArrowDown' && caretAtEdge(ta, 'bottom')) { event.preventDefault(); $('button', actsBar)?.focus(); return true }
                if (actsBar.contains(active)) {
                    const btns = $$('button', actsBar)
                    const idx = btns.indexOf(active)
                    if (key === 'ArrowRight' || key === 'ArrowLeft') { event.preventDefault(); btns[(idx + (key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length]?.focus(); return true }
                    if (key === 'ArrowUp') { event.preventDefault(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return true }
                    if (key === 'ArrowDown') { event.preventDefault(); exitDown(); return true }
                }
                return false
            }, () => {
                if (customExit) { const run = customExit; customExit = null; run(); return }
                const chipBtn = state.mode === 'write' ? $('[data-fp-node="uc-preset"]', boxOf()) : null
                if (chipBtn) focusNode(chipBtn); else focusMain()
            }, 'overlay clear')

            card = $('.pe-card', overlay)
            ta = $('[data-pe="ucp"]', card)
            actsBar = $('.pe-acts', card)
            card.addEventListener('click', event => {
                if (event.target.closest('[data-pe-close]')) { NB.closeOverlay(); return }
                if (event.target.closest('[data-pe-action="unpack-ucp"]')) unpackUcp()
            })
            positionCard(card, anchor)
            ta.focus()
            ta.setSelectionRange(ta.value.length, ta.value.length)
        }

        // ---- 프리셋 제자리 편집 카드 (방법 A): 방향키로 프롬프트 → UC → 저장 옵션 3개 → 다음 줄까지 통과 ----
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
                    <button type="button" class="act" data-pe-action="unpack">${ownerWord}${isUc ? ' UC' : ''}에 풀기</button>
                </div>
            </div>`

            let card, promptEl, ucEl, forkWrap, forkInput, actsBar
            let customExit = null
            const showFork = show => {
                forkWrap.hidden = !show
                actsBar.hidden = show
                if (show) {
                    forkInput.focus()
                    const slash = forkInput.value.lastIndexOf('/')
                    forkInput.setSelectionRange(slash >= 0 ? slash + 1 : 0, forkInput.value.length)
                } else (isUc ? ucEl : promptEl).focus()
            }
            const commitFork = () => {
                const raw = forkInput.value.trim()
                const slash = raw.lastIndexOf('/')
                const folder = slash >= 0 ? raw.slice(0, slash).trim() : preset.folder
                const newName = (slash >= 0 ? raw.slice(slash + 1) : raw).trim()
                if (!newName) { NB.toast('새 프리셋 이름을 적어 주세요'); forkInput.focus(); return }
                const created = store.forkPreset(kind, ownerId(), preset.id, { folder, name: newName, prompt: promptEl.value, uc: ucEl.value })
                if (!created) return
                customExit = () => redraw(true)
                NB.closeOverlay()
                NB.toast(`새 프리셋 저장 · ${created.folder}/${created.name} (${ownerWord} 연결 교체됨)`)
            }
            const commitOverwrite = () => {
                store.patchItem('preset', preset.id, { prompt: promptEl.value, uc: ucEl.value })
                customExit = () => redraw(true)
                NB.closeOverlay()
                NB.toast(`프리셋 수정 완료 · ${preset.name} (${usageText})`)
            }
            const commitUnpack = () => {
                store.unpackPreset(kind, ownerId(), preset.id, isUc ? ucEl.value : promptEl.value, channel)
                customExit = () => redraw(true)
                NB.closeOverlay()
                NB.toast(`${preset.name} ${isUc ? 'UC' : '내용'}를 ${ownerWord}으로 풀어 넣었어요 · 원본 프리셋은 그대로예요`)
            }
            const exitWithArrow = direction => {
                const dirty = promptEl.value !== preset.prompt || ucEl.value !== preset.uc
                customExit = () => {
                    const box = boxOf()
                    if (state.mode !== 'write' || !box) { focusMain(); return }
                    const chipBtn = $(`[data-fp-node="preset"][data-preset-id="${preset.id}"]`, box)
                    if (!chipBtn || !stepWriteNode(chipBtn, direction, direction > 0)) focusNode(chipBtn ?? $('[data-fp-node]', box), 'start')
                }
                NB.closeOverlay()
                if (dirty) NB.toast('프리셋 수정은 저장하지 않고 넘어갔어요')
            }

            const overlay = NB.openOverlay(cardHtml, event => {
                const active = document.activeElement
                const key = event.key
                if (key === 'Escape' && !forkWrap.hidden) { event.preventDefault(); showFork(false); return true }
                if (key === 'Enter' && active === forkInput) { event.preventDefault(); commitFork(); return true }

                if (active === promptEl) {
                    if (key === 'ArrowDown' && caretAtEdge(promptEl, 'bottom')) { event.preventDefault(); ucEl.focus(); ucEl.setSelectionRange(0, 0); return true }
                    if (key === 'ArrowUp' && caretAtEdge(promptEl, 'top')) { event.preventDefault(); exitWithArrow(-1); return true }
                } else if (active === ucEl) {
                    if (key === 'ArrowUp' && caretAtEdge(ucEl, 'top')) { event.preventDefault(); promptEl.focus(); promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length); return true }
                    if (key === 'ArrowDown' && caretAtEdge(ucEl, 'bottom')) {
                        event.preventDefault()
                        if (!forkWrap.hidden) forkInput.focus(); else $('button', actsBar)?.focus()
                        return true
                    }
                } else if (actsBar.contains(active)) {
                    const btns = $$('button', actsBar)
                    const idx = btns.indexOf(active)
                    if (key === 'ArrowRight' || key === 'ArrowLeft') { event.preventDefault(); btns[(idx + (key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length]?.focus(); return true }
                    if (key === 'ArrowUp') { event.preventDefault(); ucEl.focus(); ucEl.setSelectionRange(ucEl.value.length, ucEl.value.length); return true }
                    if (key === 'ArrowDown') { event.preventDefault(); exitWithArrow(1); return true }
                } else if (active === forkInput) {
                    if (key === 'ArrowUp') { event.preventDefault(); ucEl.focus(); ucEl.setSelectionRange(ucEl.value.length, ucEl.value.length); return true }
                    if (key === 'ArrowDown') { event.preventDefault(); $('[data-pe-action="fork-confirm"]', forkWrap)?.focus(); return true }
                } else if (forkWrap.contains(active)) {
                    const btns = $$('.pe-fork-acts button', forkWrap)
                    const idx = btns.indexOf(active)
                    if (idx >= 0 && (key === 'ArrowRight' || key === 'ArrowLeft')) { event.preventDefault(); btns[(idx + (key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length]?.focus(); return true }
                    if (key === 'ArrowUp') { event.preventDefault(); forkInput.focus(); return true }
                    if (key === 'ArrowDown') { event.preventDefault(); exitWithArrow(1); return true }
                }
                return false
            }, () => {
                if (customExit) { const run = customExit; customExit = null; run(); return }
                const chipBtn = state.mode === 'write' ? $(`[data-fp-node="preset"][data-preset-id="${preset.id}"]`, boxOf()) : null
                if (chipBtn) focusNode(chipBtn); else focusMain()
            }, 'overlay clear')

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

            positionCard(card, anchor)
            const startEl = isUc ? ucEl : promptEl
            startEl.focus()
            startEl.setSelectionRange(startEl.value.length, startEl.value.length)
        }

        // ---- 순서 모드 조작 ----
        const pick = index => { const list = items(); if (!list.length) return; state.cursor = NB.clamp(index, 0, list.length - 1); redraw(true) }
        const move = direction => {
            const list = items()
            if (state.cursor < 0 || !list.length) return
            const to = store.moveFlow(kind, ownerId(), state.cursor, state.cursor + direction, channel)
            if (to >= 0) state.cursor = to
            redraw(true)
        }
        const dropAt = index => {
            const list = items()
            const item = list[index]
            if (!item) return
            if (item.kind === 'base' || item.kind === 'globalUc') { store.say(`${globalWord}는 F2로 열어 '${ownerWord}에 풀기'를 써 주세요`); return }
            if (item.kind === 'tag') { store.say('태그는 글쓰기 모드(Alt+O)에서 수정하거나 지워 주세요'); return }
            store.dropFlow(kind, ownerId(), index, channel)
            state.cursor = NB.clamp(index, 0, Math.max(0, items().length - 1))
            redraw(true)
        }
        const unlinkById = presetId => {
            if (isUc) {
                const idx = items().findIndex(e => e.kind === 'preset' && e.presetId === presetId)
                if (idx >= 0) store.dropFlow(kind, ownerId(), idx, 'uc')
            } else store.unlinkPreset(kind, ownerId(), presetId)
            redraw(true)
        }
        const addBreak = () => {
            const at = state.cursor >= 0 ? state.cursor : items().length - 1
            const next = store.toggleBreak(kind, ownerId(), at, channel)
            if (next >= 0) state.cursor = next
            redraw(true)
        }
        const editCurrent = () => {
            const item = items()[state.cursor]
            const chip = $(`[data-idx="${state.cursor}"]`, boxOf())
            if (!item) return openGlobalCard(boxOf())
            if (item.kind === 'base' || item.kind === 'globalUc') openGlobalCard(chip)
            else if (item.kind === 'preset') openPresetCard(item.presetId, chip)
            else if (item.kind === 'tag') setMode('write')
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
                if (seg.value.trim() && state.openSlot === +seg.dataset.slot) state.openSlot = -1
                fitSeg(seg)
                store.setFlowSlot(kind, ownerId(), +seg.dataset.slot, seg.value, true, channel)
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
                if (item?.kind === 'base' || item?.kind === 'globalUc') openGlobalCard(chip)
                else if (item?.kind === 'preset') openPresetCard(item.presetId, chip)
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
                    const to = store.moveFlow(kind, ownerId(), from, last, channel)
                    if (to >= 0) { state.cursor = to; redraw(true) }
                    return
                }
                const target = +chip.dataset.idx
                if (target === from) return
                const r = chip.getBoundingClientRect()
                const after = event.clientX >= r.left + r.width / 2
                let to = after ? target + 1 : target
                if (from < to) to -= 1
                const landed = store.moveFlow(kind, ownerId(), from, to, channel)
                if (landed >= 0) { state.cursor = landed; redraw(true) }
            })
            box.addEventListener('dragend', () => { dragFrom = -1; clearMarks() })
        }

        NB.on(`${name}:mode`, mode => setMode(mode))
        NB.on(`${name}:pick`, index => { pick(+index); focusMain() })
        NB.on(`${name}:drop`, index => dropAt(+index))
        NB.on(`${name}:unlink`, presetId => unlinkById(presetId))
        NB.on(`${name}:edit-preset`, (presetId, button) => openPresetCard(presetId, button))
        NB.on(`${name}:edit-global`, (arg, button) => openGlobalCard(button))
        NB.on(`${name}:edit-uc-preset`, (arg, button) => openUcPresetCard(button))
        NB.on(`${name}:find`, (arg, el) => findPreset(el))
        NB.on(`${name}:break`, () => addBreak())

        const inRoot = () => isIn(document.activeElement, name)
        const inOrder = () => state.mode === 'order' && document.activeElement?.dataset?.flow === name
        const activeWriteNode = () => {
            if (state.mode !== 'write') return null
            const box = boxOf()
            const el = document.activeElement
            return box?.contains(el) && el?.dataset?.fpNode ? el : null
        }
        const onWriteChip = () => {
            const type = activeWriteNode()?.dataset.fpNode
            return type === 'preset' || type === 'global' || type === 'uc-preset'
        }
        const onWritePreset = () => activeWriteNode()?.dataset.fpNode === 'preset'

        // 글쓰기 모드의 방향키 경계 이동과 칩 조작(Enter로 제자리 편집 카드 열기, Delete로 연결 끊기).
        NB.bind(zone, [
            { on: 'Alt+O', caps: ['Alt+O'], label: '글쓰기·순서 전환', when: () => Boolean(rootOf()?.offsetParent !== null), run: () => setMode() },
            { on: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], when: () => Boolean(activeWriteNode()), run: (event, key) => {
                if (document.querySelector('.pop')) return false
                const node = activeWriteNode()
                const dir = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1
                if (node.dataset.fpNode !== 'seg') {
                    if (!stepWriteNode(node, dir, false)) return false
                    return
                }
                const edge = { ArrowLeft: 'start', ArrowRight: 'end', ArrowUp: 'top', ArrowDown: 'bottom' }[key]
                if (!caretAtEdge(node, edge)) return false
                if (!stepWriteNode(node, dir, false)) return false
            } },
            { on: ['Enter', 'Space'], caps: ['Enter'], label: '칩 편집', when: onWriteChip, run: () => {
                const node = activeWriteNode()
                if (!node) return false
                if (node.dataset.fpNode === 'preset') openPresetCard(node.dataset.presetId, node)
                else if (node.dataset.fpNode === 'global') openGlobalCard(node)
                else if (node.dataset.fpNode === 'uc-preset') openUcPresetCard(node)
            } },
            { on: ['Delete', 'Backspace'], caps: ['Delete'], label: isUc ? 'UC에서 빼기' : '연결 끊기', when: onWritePreset, run: () => {
                const node = activeWriteNode()
                if (!node) return false
                unlinkById(node.dataset.presetId)
            } },
            { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →', 'Shift+← →'], label: '이동', when: inOrder, run: (event, key) => pick(state.cursor + (key === 'ArrowRight' ? 1 : -1)) },
            { on: ['ArrowUp', 'ArrowDown'], when: inOrder, run: (event, key) => stepVertical(key === 'ArrowDown' ? 1 : -1) },
            { on: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'], when: inOrder, run: (event, key) => move(key.endsWith('Right') || key.endsWith('Down') ? 1 : -1) },
            { on: 'Shift+Enter', caps: ['Shift+Enter'], label: '줄바꿈', when: inOrder, run: addBreak },
            { on: ['Delete', 'Backspace'], caps: ['Delete'], label: '끊기', when: inOrder, run: () => dropAt(state.cursor) },
            ...(!isUc ? [{ on: '/', label: '프리셋', when: inOrder, run: () => findPreset() }] : []),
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
            // 글쓰기 모드에서 구조(대상·채널·모드·프리셋·칩·슬롯)가 같으면 기존 <textarea> DOM을 유지해 커서·IME·오버레이 복귀 포커스를 지킨다.
            const sig = structureSig()
            if (state.mode === 'write' && sig === state.sig) {
                const segs = $$('textarea[data-flow-seg]', box)
                const textBlocks = store.flowSlots(kind, ownerId(), state.openSlot, channel).filter(b => b.kind === 'slot')
                if (segs.length === textBlocks.length) {
                    segs.forEach((seg, i) => {
                        if (seg !== document.activeElement && seg.value !== textBlocks[i].text) seg.value = textBlocks[i].text
                        fitSeg(seg)
                    })
                    if (box.contains(document.activeElement)) expand(box)
                    return
                }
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
            html, paint, setMode, openPresetCard, openGlobalCard,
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
