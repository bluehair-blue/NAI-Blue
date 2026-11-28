// 편집 블록: 이미지 생성 순서 그대로 1 프롬프트(+세팅) → 2 UC → 3 캐릭터 → 4 레퍼런스 → 5 생산.
// 한 번에 한 단계만 펼쳐지며 Enter로 다음 단계로 이동한다. 각 입력 필드는 data-field 이름으로 상태.js의 read·write와 바인딩된다.
// 마우스: 숫자·순환 필드에 호버하면 증감/전환 버튼이 표시되며, 캐릭터 행에 호버하면 제외 버튼이 표시된다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const STEPS = [['prompt', '프롬프트'], ['uc', 'UC'], ['chars', '캐릭터'], ['refs', '레퍼런스'], ['go', '생산']]
    const SIZE_ICONS = { 세로: 'portrait', 가로: 'landscape', 정사각: 'square' }
    const pin = part => `<div class="switch" data-pin="${part}"></div>`
    // 키보드 방향키 증감에 대응하는 마우스 버튼 쌍. 순환 필드에서는 +1이 이전 항목(↑ 방향키와 동일).
    const nudge = (first, second, firstIcon, secondIcon) => `<span class="nudge">${[[first, firstIcon], [second, secondIcon]].map(([direction, glyph]) =>
        `<button type="button" tabindex="-1" data-do="field-nudge" data-arg="${direction}" data-keep-focus>${icon(glyph)}</button>`).join('')}</span>`
    const number = (label, name, min, max, inc, mode = 'decimal') =>
        `<div class="field"><span>${label}</span><input data-field="${name}" data-num data-min="${min}" data-max="${max}" data-inc="${inc}" inputmode="${mode}">${nudge(-1, 1, 'minus', 'plus')}</div>`
    const cycle = (label, name, list) =>
        `<div class="field"><span>${label}</span><button type="button" data-field="${name}" data-cycle="${list}" data-do="field-cycle"></button>${nudge(1, -1, 'left', 'chevron')}</div>`
    const BODIES = {
        prompt: `
            <div class="field"><span>글로벌 베이스 <em class="scope">모든 씬</em></span><textarea data-field="base" rows="2" spellcheck="false"></textarea></div>
            <div class="field"><span>프리셋 <em class="scope">이 씬에 연결됨</em></span><div class="linked" data-linked data-do="go" data-arg="board"></div></div>
            <div class="field"><span>씬 프롬프트<button type="button" tabindex="-1" class="act" data-do="preset-save" data-keep-focus>프리셋으로 저장<kbd>Ctrl+S</kbd></button></span><textarea data-field="scene" data-primary rows="3" placeholder="이 씬에만 적용되는 프롬프트" spellcheck="false"></textarea></div>
            <div class="part-head"><span>세팅</span>${pin('settings')}</div>
            <div class="settings">
                ${number('Steps', 'steps', 1, 50, 1)}${number('Guidance', 'guidance', 0, 10, 0.1)}
                ${cycle('Sampler', 'sampler', 'samplers')}
                ${number('Rescale', 'rescale', 0, 1, 0.02)}
            </div>
            <div class="field"><span>최종 프롬프트</span><p class="final" data-final="prompt" data-select></p></div>`,
        uc: `
            <div class="field"><span>글로벌 UC <em class="scope">모든 씬</em></span><textarea data-field="uc" data-primary rows="3" spellcheck="false"></textarea></div>
            <div class="field"><span>최종 UC</span><p class="final" data-final="uc" data-select></p></div>`,
        chars: '<div class="chars" data-characters></div>',
        // 단계 전체가 하나의 범위 설정 그룹이면 단계 이름을 반복하지 않고 "적용 범위"만 표기한다.
        refs: `<div class="part-head"><span>적용 범위</span>${pin('refs')}</div>` + [['precise', 'Precise Reference'], ['vibe', 'Vibe'], ['i2i', 'i2i']].map(([key, name]) =>
            `<div class="ref"><button type="button" data-field="${key}" data-toggle data-do="field-toggle">${name}</button>${number('강도', `${key}Strength`, 0, 1, 0.05)}</div>`).join(''),
        go: `
            <div class="part-head"><span>해상도 적용 범위</span>${pin('size')}</div>
            <div class="settings go">
                ${cycle('해상도', 'size', 'sizes')}
                ${number('장수', 'count', 1, 50, 1, 'numeric')}
                <div class="field"><span>Seed</span><input data-field="seed" placeholder="무작위" inputmode="numeric" spellcheck="false"></div>
            </div>
            <button type="button" class="primary" data-generate data-do="generate">이 씬 생성 <kbd>Enter</kbd></button>`,
    }

    NB.blocks.editor = {
        mount(el) {
            const store = NB.store
            const sheet = el.closest('[data-block="sheet"]') ?? el
            let lastField = null
            NB.zone({
                name: 'editor', title: '편집', letter: 'C', page: '*', el: () => sheet,
                focus() {
                    store.openSheet('editor')
                    store.flush()
                    enterStep(currentStep())
                },
                // 시트의 빈 영역을 클릭하면 직전에 편집하던 필드로 복귀한다. 없거나 숨겨져 있으면 현재 단계의 첫 필드로 이동한다.
                rest() {
                    if (lastField?.isConnected && lastField.offsetParent !== null) lastField.focus({ preventScroll: true }); else enterStep(currentStep())
                },
            })
            el.innerHTML = `<div class="zone-head"><b>편집</b>${NB.zoneKey('editor')}</div><div class="editor-grid">${STEPS.map(([key, title], index) =>
                `<section data-step="${key}"><button type="button" class="line" tabindex="-1" data-do="step" data-arg="${key}"><i>${index + 1}</i><b>${title}</b><span data-summary="${key}"></span></button><div data-body>${BODIES[key]}</div></section>`).join('')}</div>`
            const box = $('[data-characters]', el)
            let charSignature = ''

            // ---- 칸 ---------------------------------------------------------
            const decimals = field => (field.dataset.inc.split('.')[1] ?? '').length
            const focused = () => { const active = document.activeElement; return el.contains(active) && active.matches('[data-field], [data-generate]') ? active : null }
            const grow = field => NB.fitText(field)
            const sizeLabel = value => {
                const [dims, shape] = String(value).split(' ')
                return `${SIZE_ICONS[shape] ? icon(SIZE_ICONS[shape], shape) : ''}${esc(dims)}`
            }
            const paint = field => {
                const value = store.read(field.dataset.field)
                if (field.hasAttribute('data-toggle')) field.setAttribute('aria-pressed', String(Boolean(value)))
                else if (field.dataset.cycle === 'sizes') field.innerHTML = sizeLabel(value)
                else if (field.hasAttribute('data-cycle')) field.textContent = value
                else if (field.hasAttribute('data-num')) field.value = Number(value).toFixed(decimals(field))
                else { field.value = value; grow(field) }
            }
            /** Brings a number field back inside its range and step. Typing may leave it outside until the field is left or its value is used. */
            const commit = field => {
                const value = NB.clamp(Number(store.read(field.dataset.field)) || 0, Number(field.dataset.min), Number(field.dataset.max))
                store.write(field.dataset.field, Number(value.toFixed(decimals(field))))
                paint(field)
            }
            const adjust = (field, direction, big) => {
                if (field.hasAttribute('data-num')) {
                    const step = Number(field.dataset.inc) * (big ? 5 : 1)
                    const value = NB.clamp((Number(store.read(field.dataset.field)) || 0) + direction * step, Number(field.dataset.min), Number(field.dataset.max))
                    store.write(field.dataset.field, Number(value.toFixed(decimals(field))))
                } else {
                    const list = store.LISTS[field.dataset.cycle]
                    store.write(field.dataset.field, list[(list.indexOf(store.read(field.dataset.field)) - direction + list.length) % list.length])
                }
                paint(field)
                if (field.tagName === 'INPUT' && field === document.activeElement) field.select()
            }

            // ---- 캐릭터 행: 마지막 빈 행에 입력을 시작하면 새 캐릭터가 추가된다 ----
            const characterCount = () => store.charactersOf(store.scene()).length
            const signature = () => `${store.db.sceneId}:${store.scene().characterIds.join(',')}`
            const labelRow = row => {
                const index = +row.dataset.index
                const character = store.charactersOf(store.scene())[index]
                $('.char-name b', row).textContent = character?.name ?? '새 캐릭터'
                row.classList.toggle('ghost', index >= characterCount())
            }
            const charRow = index => {
                const row = document.createElement('div')
                row.className = 'char'
                row.dataset.index = index
                row.innerHTML = `<span class="char-name"><b></b><button type="button" tabindex="-1" class="icon-btn char-remove" data-do="char-remove" data-keep-focus>${icon('close', '이 씬에서 제외')}</button></span>
                    <textarea data-field="char.${index}.prompt" data-part="prompt" rows="1" placeholder="캐릭터 프롬프트" spellcheck="false"></textarea>
                    <textarea data-field="char.${index}.uc" data-part="uc" rows="1" placeholder="캐릭터 UC" spellcheck="false"></textarea>`
                labelRow(row)
                $$('textarea', row).forEach(paint)
                return row
            }
            const buildCharacters = () => {
                box.replaceChildren()
                for (let index = 0; index <= characterCount(); index++) box.append(charRow(index))
                $$('textarea', box).forEach(grow)
                charSignature = signature()
            }

            // ---- 단계 -------------------------------------------------------
            const stepEl = key => $(`[data-step="${key}"]`, el)
            const currentStep = () => stepEl(store.session.step)
            const stepOf = field => field.closest('[data-step]')
            const stepFields = step => $$('[data-field], [data-generate]', step).filter(field => !field.closest('.ghost [data-part="uc"]') && field.offsetParent !== null)
            /** Shows a step at once (not on the next redraw), because its fields must be visible before they can take focus. */
            const showStep = step => { store.setStep(step.dataset.step); store.flush() }
            const focusField = field => {
                showStep(stepOf(field))
                field.focus()
                if (field.tagName === 'TEXTAREA' || (field.tagName === 'INPUT' && !field.hasAttribute('data-num'))) field.setSelectionRange(field.value.length, field.value.length)
                field.scrollIntoView({ block: 'nearest' })
            }
            const enterStep = (step, edge = 'first') => {
                showStep(step)
                const fields = stepFields(step)
                if (!fields.length) return false
                focusField(edge === 'first' ? fields.find(field => field.hasAttribute('data-primary')) ?? fields[0] : fields.at(-1))
                return true
            }
            const moveStep = (from, direction, edge = 'first') => {
                const all = $$('[data-step]', el)
                for (let index = all.indexOf(from) + direction; index >= 0 && index < all.length; index += direction) if (enterStep(all[index], edge)) return true
                return false
            }
            const generate = () => {
                // 입력 중인 숫자 필드(장수 등)를 허용 범위로 확정한 뒤 대기열에 추가한다.
                const field = focused()
                if (field?.matches('[data-num]')) commit(field)
                store.produceScene(store.db.sceneId)
            }
            const forward = from => { if (!moveStep(from, 1)) generate() }

            // ---- 상시 표시 영역: 단계 요약, 연결 프리셋, 최종 프롬프트 ---------
            const summaries = () => {
                const entry = store.scene()
                const value = name => store.holder(entry, name)[name]
                const refs = [['precise', 'Precise'], ['vibe', 'Vibe'], ['i2i', 'i2i']]
                    .filter(([key]) => value(key)).map(([key, name]) => `${name} ${Number(value(`${key}Strength`)).toFixed(2)}`)
                return {
                    prompt: cut([...store.presetsOf(entry).map(preset => `[${preset.name}]`), entry.prompt].join(' ')),
                    uc: cut(store.db.uc),
                    chars: store.charactersOf(entry).map(character => character.name).join(', '),
                    refs: refs.join(' · '),
                    go: `${String(value('size')).split(' ')[0]} · ${store.db.count}장 · ${String(store.db.seed).trim() || '무작위'}`,
                }
            }
            const segment = (kind, title, text, name) => `<span class="seg ${kind}" title="${esc(title)}">${name ? `<b>${esc(name)}</b>` : ''}${esc(text.trim())}</span>`
            const drawSummary = () => {
                const db = store.db
                const entry = store.scene()
                const linked = store.presetsOf(entry)
                const text = summaries()
                for (const span of $$('[data-summary]', el)) {
                    span.textContent = text[span.dataset.summary] || '—'
                    span.toggleAttribute('data-empty', !text[span.dataset.summary])
                }
                for (const button of $$('[data-pin]', el)) {
                    const on = db.pins.includes(button.dataset.pin)
                    const side = (shared, text) => `<button type="button" tabindex="-1" data-do="pin" data-arg="${button.dataset.pin}:${shared ? 'shared' : 'own'}" data-keep-focus ${on === shared ? 'data-current' : ''}>${text}</button>`
                    button.innerHTML = `${side(true, '공통')}${side(false, '이 씬만')}${icon('swap')}<kbd>Alt+L</kbd>`
                }
                $('[data-linked]', el).innerHTML = linked.length ? linked.map(preset => `<span class="chip">${esc(preset.folder)}/${esc(preset.name)}</span>`).join('') : '<span class="none">연결된 프리셋 없음</span>'
                $('[data-final="prompt"]', el).innerHTML = [
                    db.base.trim() && segment('base', '글로벌 베이스', db.base),
                    ...linked.filter(preset => preset.prompt.trim()).map(preset => segment('preset', `프리셋 ${preset.name}`, preset.prompt, preset.name)),
                    entry.prompt.trim() && segment('scene', '씬 프롬프트', entry.prompt),
                ].filter(Boolean).join('') || '<span class="none">비어 있음</span>'
                $('[data-final="uc"]', el).innerHTML = [
                    db.uc.trim() && segment('base', '글로벌 UC', db.uc),
                    ...linked.filter(preset => preset.uc.trim()).map(preset => segment('preset', `프리셋 ${preset.name}`, preset.uc, preset.name)),
                ].filter(Boolean).join('') || '<span class="none">비어 있음</span>'
            }
            const draw = topics => {
                if (!store.session.sheet.open) return
                const step = store.session.step
                for (const section of $$('[data-step]', el)) section.toggleAttribute('data-current', section.dataset.step === step)
                if (signature() !== charSignature) buildCharacters()
                // 편집 중인 필드는 커서 튐을 막기 위해 덮어쓰지 않는다. 씬 자체가 바뀐 경우에만 새 씬 값으로 갱신한다.
                const whole = topics.has('select')
                if (!topics.has('typing') || topics.size > 1) for (const field of $$('[data-field]', el)) if (whole || field !== document.activeElement) paint(field)
                if (whole || topics.has('step') || topics.has('sheet')) $$('textarea', currentStep()).forEach(grow)
                drawSummary()
            }

            // ---- 칸에서의 키 -------------------------------------------------
            const onEnter = () => {
                const field = focused()
                if (!field) return enterStep(currentStep())
                const step = stepOf(field)
                if (field.hasAttribute('data-generate')) return generate()
                if (field.dataset.field === 'base') return focusField($('[data-field="scene"]', step))
                const part = field.dataset.part
                if (!part) return forward(step)
                const row = field.closest('.char')
                // 빈 캐릭터 행에서 Enter를 누르면 캐릭터 입력을 마치고 다음 단계로 이동한다.
                if (part === 'prompt' && !field.value.trim()) return forward(step)
                if (part === 'prompt') return focusField($('[data-part="uc"]', row))
                const nextRow = row.nextElementSibling
                return nextRow ? focusField($('textarea', nextRow)) : forward(step)
            }
            const onTab = back => {
                const field = focused()
                if (!field) return enterStep(currentStep())
                const fields = stepFields(stepOf(field))
                if (field !== (back ? fields[0] : fields.at(-1))) return false
                // 첫 단계 첫 필드에서 Shift+Tab하면 위쪽 조합 블록으로 이동한다.
                if (!moveStep(stepOf(field), back ? -1 : 1, back ? 'last' : 'first') && back) NB.go('board')
            }
            const onArrow = (event, key) => {
                const field = focused()
                const direction = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[key.replace('Shift+', '')]
                if (field?.matches('[data-num], [data-cycle]')) return adjust(field, direction, event.shiftKey)
                if (field?.matches('[data-toggle]') && !event.shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
                    const toggles = $$('[data-toggle]', stepOf(field))
                    toggles[NB.clamp(toggles.indexOf(field) - direction, 0, toggles.length - 1)].focus()
                    return
                }
                return false
            }
            const onBackspace = () => {
                const field = focused()
                if (field?.dataset.part !== 'prompt' || field.value !== '') return false
                const index = +field.closest('.char').dataset.index
                const character = store.charactersOf(store.scene())[index]
                if (!character && index === 0) return
                if (character) { store.removeCharacter(character.id); buildCharacters() }
                const fields = $$('textarea', box.children[Math.max(0, index - 1)]).filter(other => !other.closest('.ghost') || other.dataset.part === 'prompt')
                focusField(fields.at(-1))
            }
            const savePreset = () => {
                if (!store.scene().prompt.trim()) { NB.toast('씬 프롬프트가 비어 있어요'); return }
                NB.editWindow({
                    title: '프리셋으로 저장',
                    fields: [{ key: 'name', label: '폴더/이름', value: `${store.db.presets.at(-1)?.folder ?? '미분류'}/` }],
                    save(values) {
                        const preset = store.presetFromScene(values.name)
                        if (!preset) return false
                        NB.toast(`프리셋 저장 완료 · ${preset.folder}/${preset.name} (이 씬에 연결됨)`)
                    },
                })
            }
            const togglePin = () => {
                const part = store.partOf(focused()?.dataset.field)
                if (part) store.togglePart(part); else NB.toast('세팅, 레퍼런스, 해상도 항목에서 사용할 수 있어요')
            }
            const goStep = index => {
                const step = $$('[data-step]', el)[index]
                if (!step) return
                store.openSheet('editor')
                store.flush()
                if (!enterStep(step)) showStep(step)
            }

            el.addEventListener('input', event => {
                const field = event.target
                if (!field.matches('[data-field]')) return
                const row = field.closest('.char')
                if (row && +row.dataset.index === characterCount()) {
                    if (field.dataset.part !== 'prompt' || !field.value.trim()) return
                    store.addCharacter(field.value)
                    // 편집 중인 행을 재생성하지 않고 이름만 갱신한 뒤 아래에 새 빈 행을 추가한다.
                    labelRow(row)
                    box.append(charRow(+row.dataset.index + 1))
                    charSignature = signature()
                } else if (field.hasAttribute('data-num')) {
                    let value = Number(field.value)
                    if (field.value.trim() === '' || !Number.isFinite(value)) return
                    // 65 → 0.65, 55 → 5.5: 소수 필드에서 최댓값을 넘는 정수는 소수로 자동 환산해 입력 횟수를 줄인다. 정수 필드(Steps, 장수)는 유지한다.
                    if (decimals(field) && !field.value.includes('.')) while (value > Number(field.dataset.max)) value /= 10
                    store.write(field.dataset.field, value)
                } else store.write(field.dataset.field, field.value)
                grow(field)
            })
            el.addEventListener('focusout', event => {
                const field = event.target
                if (field.matches('[data-num]')) commit(field)
            })
            el.addEventListener('focusin', event => {
                const field = event.target
                if (!field.matches('[data-field], [data-generate]')) return
                lastField = field
                store.setStep(stepOf(field).dataset.step)
                if (field.matches('[data-num]')) field.select()
            })

            NB.on('step', key => { if (!enterStep(stepEl(key))) showStep(stepEl(key)) })
            NB.on('pin', arg => { const [part, side] = arg.split(':'); store.setPart(part, side === 'shared') })
            NB.on('field-nudge', (direction, button, event) => {
                // 증감 버튼을 클릭한 필드에 포커스를 주어 바로 방향키로 이어서 조절할 수 있게 한다.
                const field = $('[data-field]', button.closest('.field'))
                if (field !== document.activeElement) field.focus({ preventScroll: true })
                adjust(field, +direction, event.shiftKey)
            })
            NB.on('char-remove', (arg, button) => {
                const character = store.charactersOf(store.scene())[+button.closest('.char').dataset.index]
                if (!character) return
                const inside = box.contains(document.activeElement)
                store.removeCharacter(character.id)
                // 목록 재렌더링으로 포커스 중이던 입력 필드가 사라지면 현재 단계의 첫 필드로 복귀한다.
                store.flush()
                if (inside && !focused()) enterStep(currentStep())
            })
            NB.on('preset-save', savePreset)
            NB.on('generate', generate)
            NB.on('field-toggle', (arg, field) => { store.write(field.dataset.field, !store.read(field.dataset.field)); paint(field) })
            NB.on('field-cycle', (arg, field) => adjust(field, -1, false))
            NB.bind('editor', [
                { on: 'Tab', caps: ['Tab', 'Shift+Tab'], label: '다음·이전 칸', run: () => onTab(false) },
                { on: 'Shift+Tab', run: () => onTab(true) },
                { on: 'Enter', label: '다음 단계', run: onEnter },
                { on: /^Alt\+[1-9]$/, caps: ['Alt+숫자'], label: '단계 바로 이동', run: (event, key) => goStep(+key.slice(-1) - 1) },
                { on: ['Alt+ArrowDown', 'Alt+ArrowUp'], run: (event, key) => { if (!moveStep(currentStep(), key.endsWith('Down') ? 1 : -1) && key.endsWith('Up')) NB.go('board') } },
                { on: /^(Shift\+)?Arrow(Up|Down|Left|Right)$/, run: onArrow },
                { on: 'Backspace', run: onBackspace },
                { on: 'Ctrl+Enter', run: generate },
                { on: 'Ctrl+S', run: savePreset },
                { on: 'Alt+L', run: togglePin },
                { on: 'Escape', caps: ['Esc'], label: '닫기', run: () => NB.closeSheet() },
            ])
            // 조합에 있을 때도 단계 번호로 바로 내려간다.
            NB.bind('board', [{ on: /^Alt\+[1-9]$/, run: (event, key) => goStep(+key.slice(-1) - 1) }])
            store.watch(['data', 'typing', 'select', 'step', 'sheet'], draw)
        },
    }
})(window.NB)
