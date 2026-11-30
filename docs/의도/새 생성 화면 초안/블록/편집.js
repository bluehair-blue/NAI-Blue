// 편집 블록: 공식 웹의 생성 패널 순서를 다섯 단계에 나눠 담는다. 1 프롬프트(모델·Mode·조립 순서·씬 프롬프트·품질 태그·Transparent BG) → 2 UC(UC 프리셋)
// → 3 캐릭터(위치 좌표) → 4 레퍼런스(Precise Reference · Vibe Transfer · Image2Image 이미지) → 5 생성(해상도·장수·Seed와 AI 설정).
// 한 번에 한 단계만 펼쳐지며 Enter로 다음 단계로 이동한다. 각 입력 필드는 data-field 이름으로 상태.js의 read·write와 바인딩된다.
// 모델에 없는 칸은 data-need(칸 이름)를 store.fieldSupported로 읽어 숨긴다. 모델마다의 분기는 이 한 곳과 모델 표(NB.models)에만 있다.
// `이 씬 생성` 버튼은 시트 바닥에 늘 붙어 있고 예상 Anlas(store.pairCost)를 보인다. 씬 프롬프트·글로벌 UC·캐릭터 칸에는 토큰 수와 태그 자동완성이 붙는다.
// 마우스: 숫자·순환 필드에 호버하면 증감/전환 버튼이 표시되며, 캐릭터 행에 호버하면 제외 버튼이 표시된다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const STEPS = [['prompt', '프롬프트'], ['uc', 'UC'], ['chars', '캐릭터'], ['refs', '레퍼런스'], ['go', '생성']]
    const REFS = [['precise', 'Precise Reference'], ['vibe', 'Vibe Transfer'], ['i2i', 'Image2Image']]
    const SIZE_ICONS = { 세로: 'portrait', 가로: 'landscape', 정사각: 'square' }
    const COLUMNS = 'ABCDE'
    const pin = part => `<div class="switch" data-pin="${part}"></div>`
    const need = name => `data-need="${name}"`
    // 키보드 방향키 증감에 대응하는 마우스 버튼 쌍. 순환 필드에서는 +1이 이전 항목(↑ 방향키와 동일).
    const nudge = (first, second, firstIcon, secondIcon) => `<span class="nudge">${[[first, firstIcon], [second, secondIcon]].map(([direction, glyph]) =>
        `<button type="button" tabindex="-1" data-do="field-nudge" data-arg="${direction}" data-keep-focus>${icon(glyph)}</button>`).join('')}</span>`
    const number = (label, name, min, max, inc, mode = 'decimal') =>
        `<div class="field" ${need(name)}><span>${label}</span><input data-field="${name}" data-num data-min="${min}" data-max="${max}" data-inc="${inc}" inputmode="${mode}">${nudge(-1, 1, 'minus', 'plus')}</div>`
    // 양 옆에 − · + 버튼을 둔 직관적인 수량 스테퍼(장수 등).
    const stepper = (label, name, min, max, inc, mode = 'numeric') =>
        `<div class="field stepper-field" ${need(name)}><span>${label}</span><div class="stepper"><button type="button" tabindex="-1" class="stepper-btn" data-do="field-nudge" data-arg="-1" data-keep-focus aria-label="${label} 줄이기">${icon('minus')}</button><input data-field="${name}" data-num data-min="${min}" data-max="${max}" data-inc="${inc}" inputmode="${mode}"><button type="button" tabindex="-1" class="stepper-btn" data-do="field-nudge" data-arg="1" data-keep-focus aria-label="${label} 늘리기">${icon('plus')}</button></div></div>`
    // data-menu가 붙은 순환 칸은 누르면(키보드는 Space) 목록이 열린다. 방향키는 어느 쪽이든 한 칸씩 넘긴다.
    const cycle = (label, name, menu = false) =>
        `<div class="field" ${need(name)}><span>${label}</span><button type="button" data-field="${name}" data-cycle="${name}" data-do="field-cycle" ${menu ? 'data-menu' : ''}></button>${nudge(1, -1, 'left', 'chevron')}</div>`
    const toggle = (label, name) => `<div class="field" ${need(name)}><span>${label}</span><button type="button" data-field="${name}" data-toggle data-switch data-do="field-toggle"></button></div>`
    const dim = (label, name) => `<div class="field"><span>${label}</span><input data-dim="${name}" data-tabstop inputmode="numeric" spellcheck="false">${nudge(-1, 1, 'minus', 'plus')}</div>`
    // 토큰 수 한 줄. 누르면(키보드는 그 칸에서 Alt+T) 토큰 분해 창이 열린다.
    const tokens = name => `<button type="button" tabindex="-1" class="tokens" data-tokens="${name}" data-do="tokens" data-arg="${name}" data-keep-focus></button>`

    NB.blocks.editor = {
        mount(el) {
            const store = NB.store
            const sheet = el.closest('[data-block="sheet"]') ?? el
            let lastField = null
            // 생산 팝업에서 연 캐릭터 편집이 시트에 떠 있는 동안, 그 안이나 팝업에서 누른 Alt+C·Alt+숫자는 씬 편집으로 바꾸지 않는다.
            const characterBusy = () => store.session.sheet.open && store.session.sheet.kind === 'character'
                && (sheet.contains(document.activeElement) || NB.currentZone() === 'production')
            const fromProduction = () => store.session.sheet.from === 'production' && store.session.production.open
            NB.zone({
                name: 'editor', title: '편집', letter: 'C', page: '*', el: () => sheet,
                focus() {
                    if (characterBusy()) return
                    store.openSheet('editor')
                    store.flush()
                    enterStep(currentStep())
                },
                // 시트의 빈 영역을 클릭하면 직전에 편집하던 필드로 복귀한다. 없거나 숨겨져 있으면 현재 단계의 첫 필드로 이동한다.
                rest() {
                    if (store.session.sheet.kind !== 'scene') return
                    if (lastField?.isConnected && lastField.offsetParent !== null) lastField.focus({ preventScroll: true }); else enterStep(currentStep())
                },
            })
            const flow = NB.promptFlow({
                name: 'scene-flow', kind: 'scene', channel: 'prompt', id: () => store.db.sceneId, zone: 'editor',
                label: '프롬프트', savePresetAction: 'preset-save',
            })
            const ucFlow = NB.promptFlow({
                name: 'scene-uc-flow', kind: 'scene', channel: 'uc', id: () => store.db.sceneId, zone: 'editor',
                label: 'UC',
            })
            const BODIES = {
                prompt: `
                    <div class="part-head"><span>모델</span>${pin('settings')}</div>
                    <div class="field-stack">
                        <div class="field-pair model-pair">${cycle('모델', 'model', true)}${cycle('Mode', 'mode')}</div>
                        ${cycle('품질 태그', 'quality')}
                        ${toggle('Transparent BG', 'transparent')}
                    </div>
                    <div class="assist part-break">${flow.html()}${tokens('scene')}</div>`,
                uc: `
                    <div class="assist">${ucFlow.html()}${tokens('uc')}</div>
                    <div class="part-head"><span>UC 프리셋</span>${pin('settings')}</div>
                    <div class="field-stack">${cycle('UC 프리셋', 'ucPreset')}</div>`,
                chars: '<div class="chars" data-characters></div>',
                // 단계 전체가 하나의 범위 설정 그룹이면 단계 이름을 반복하지 않고 "적용 범위"만 표기한다.
                refs: `<div class="part-head"><span>적용 범위</span>${pin('refs')}</div>` + REFS.map(([key, name]) =>
                    `<div class="ref" ${need(key)}><button type="button" data-field="${key}" data-toggle data-do="field-toggle">${name}</button>
                        <div class="field ref-images-field"><span>레퍼런스 이미지</span><div class="ref-shots" data-shots="${key}"></div></div>
                        <div class="ref-strength">${number('강도', `${key}Strength`, 0, 1, 0.05)}</div></div>`).join(''),
                // 해상도 · 장수 · AI 세팅 · 시드를 성격에 따라 분리하고 세로 흐름으로 배치해 한 번에 몰리는 정보량을 줄인다.
                go: `
                    <div class="part-head"><span>해상도</span>${pin('size')}</div>
                    <div class="field-stack">
                        ${cycle('비율 · 프리셋', 'size', true)}
                        <div class="field-pair dim-pair">${dim('가로', 'width')}${dim('세로', 'height')}</div>
                    </div>
                    <div class="part-head"><span>장수</span></div>
                    <div class="field-stack">
                        ${stepper('한 번에 생성할 장수', 'count', 1, 50, 1, 'numeric')}
                    </div>
                    <div class="part-head"><span>AI 세팅</span>${pin('settings')}</div>
                    <div class="field-stack">
                        <div class="field-pair">${number('Steps', 'steps', 1, 50, 1)}${number('Guidance', 'guidance', 0, 10, 0.1)}</div>
                        ${cycle('Sampler', 'sampler')}
                        ${cycle('Noise Schedule', 'noise')}
                        ${number('Rescale', 'rescale', 0, 1, 0.02)}
                        ${toggle('Variety+', 'variety')}
                    </div>
                    <div class="part-head"><span>시드</span></div>
                    <div class="field-stack">
                        <div class="field"><span>Seed</span><input data-field="seed" placeholder="무작위" inputmode="numeric" spellcheck="false"></div>
                    </div>`,
            }
            el.innerHTML = `<div class="zone-head"><b>편집</b>${NB.zoneKey('editor')}</div><div class="editor-grid">${STEPS.map(([key, title], index) =>
                `<section data-step="${key}"><button type="button" class="line" tabindex="-1" data-do="step" data-arg="${key}"><i>${index + 1}</i><b>${title}</b><span data-summary="${key}"></span></button><div data-body>${BODIES[key]}</div></section>`).join('')}</div>
                <div class="side-foot editor-foot"><div class="gen-row"><button type="button" tabindex="-1" class="primary" data-generate data-do="generate" data-keep-focus>생성<em data-cost></em><kbd>Ctrl+Enter</kbd></button><span class="gen-note" data-opus></span></div></div>`
            const box = $('[data-characters]', el)
            let charSignature = ''

            // ---- 칸 ---------------------------------------------------------
            const modelId = () => store.read('model')
            const table = () => store.model(modelId()) ?? NB.models[0]
            /** What a cycling field can be set to under the current model: [value, label, group?]. */
            const choices = name => ({
                model: NB.models.map(entry => [entry.id, entry.name]),
                mode: table().modes.map(mode => [mode, mode]),
                quality: table().quality.map(entry => [entry.id, entry.name]),
                ucPreset: table().ucPresets.map(entry => [entry.id, entry.name]),
                sampler: table().samplers.map(sampler => [sampler, sampler]),
                noise: table().noises.map(noise => [noise, noise]),
                size: store.SIZE_GROUPS.flatMap(group => group.sizes.map(size => [size, size, group.name])),
            })[name] ?? []
            const decimals = field => (field.dataset.inc.split('.')[1] ?? '').length
            const FOCUSABLE = '[data-field], [data-tabstop]'
            const focused = () => { const active = document.activeElement; return el.contains(active) && active.matches(FOCUSABLE) ? active : null }
            const grow = field => NB.fitText(field)
            /** '832×1216 세로' keeps its shape word; a typed size gets the shape of its sides. */
            const sizeLabel = value => {
                const { width, height } = store.sizeOf(value)
                const shape = String(value).split(' ')[1] ?? (width > height ? '가로' : width < height ? '세로' : '정사각')
                return `${icon(SIZE_ICONS[shape], shape)}${width}×${height}`
            }
            const paint = field => {
                const name = field.dataset.field
                const value = store.read(name)
                if (field.hasAttribute('data-toggle')) {
                    field.setAttribute('aria-pressed', String(Boolean(value)))
                    if (field.hasAttribute('data-switch')) field.textContent = value ? '켜짐' : '꺼짐'
                } else if (name === 'size') field.innerHTML = sizeLabel(value)
                else if (field.hasAttribute('data-cycle')) field.textContent = choices(name).find(([key]) => key === value)?.[1] ?? value
                else if (field.hasAttribute('data-num')) field.value = Number(value).toFixed(decimals(field))
                else { field.value = value; grow(field) }
            }
            const paintDims = () => {
                const size = store.sizeOf(store.read('size'))
                for (const input of $$('[data-dim]', el)) if (input !== document.activeElement) input.value = size[input.dataset.dim]
            }
            /** Brings a number field back inside its range and step. Typing may leave it outside until the field is left or its value is used. */
            const commit = field => {
                const value = NB.clamp(Number(store.read(field.dataset.field)) || 0, Number(field.dataset.min), Number(field.dataset.max))
                store.write(field.dataset.field, Number(value.toFixed(decimals(field))))
                paint(field)
            }
            /** A typed width or height becomes the scene's size (rounded to 64 by the store). */
            const commitDim = input => {
                const size = store.sizeOf(store.read('size'))
                const value = Number(input.value)
                if (input.value.trim() !== '' && Number.isFinite(value) && value !== size[input.dataset.dim]) {
                    const next = { ...size, [input.dataset.dim]: value }
                    store.setSize(next.width, next.height)
                }
                input.value = store.sizeOf(store.read('size'))[input.dataset.dim]
            }
            // 모델을 바꾸면 그 모델에 없는 품질 태그·UC 프리셋·Mode는 첫 값으로 돌린다(setModel은 Sampler·Noise만 고친다). 저장소로 옮길 것
            const fitModel = () => {
                for (const name of ['quality', 'ucPreset', 'mode']) {
                    const list = choices(name).map(([key]) => key)
                    if (list.length && !list.includes(store.read(name))) store.write(name, name === 'mode' ? list[0] : list.includes('none') ? 'none' : list[0])
                }
            }
            const setChoice = (field, value) => {
                const name = field.dataset.field
                store.write(name, value)
                if (name === 'model') fitModel()
                paint(field)
            }
            const adjust = (field, direction, big) => {
                if (field.hasAttribute('data-dim')) {
                    const size = store.sizeOf(store.read('size'))
                    const next = { ...size, [field.dataset.dim]: size[field.dataset.dim] + direction * (big ? 256 : 64) }
                    store.setSize(next.width, next.height)
                    field.value = store.sizeOf(store.read('size'))[field.dataset.dim]
                } else if (field.hasAttribute('data-num')) {
                    const step = Number(field.dataset.inc) * (big ? 5 : 1)
                    const value = NB.clamp((Number(store.read(field.dataset.field)) || 0) + direction * step, Number(field.dataset.min), Number(field.dataset.max))
                    store.write(field.dataset.field, Number(value.toFixed(decimals(field))))
                    paint(field)
                } else {
                    const list = choices(field.dataset.field).map(([key]) => key)
                    if (!list.length) return
                    const at = list.indexOf(store.read(field.dataset.field))
                    setChoice(field, list[((at < 0 ? 0 : at) - direction + list.length) % list.length])
                }
                if (field.tagName === 'INPUT' && field === document.activeElement) field.select()
            }
            /** The list of a cycling field (model, resolution) as a menu under it; the size menu ends with "typed size". */
            const openChoices = field => {
                const name = field.dataset.field
                const now = store.read(name)
                let group = null
                const items = []
                for (const [value, label, heading] of choices(name)) {
                    if (heading && heading !== group) { if (group !== null) items.push('-'); group = heading }
                    items.push({ label: `${value === now ? '✓ ' : ''}${label}`, hint: heading ?? '', value })
                }
                if (name === 'size') items.push('-', { label: '직접 입력', hint: '가로 · 세로 칸', typed: true })
                NB.menu(items, field, {
                    onPick: item => {
                        if (item.typed) { focusField($('[data-dim="width"]', el)); return }
                        setChoice(field, item.value)
                    },
                })
            }

            // ---- 입력 보조: 토큰 수와 태그 자동완성 ---------------------------
            /** Where a token count comes from: the parts that are joined into what is sent, each with its own title. */
            const tokenParts = name => {
                const entry = store.scene()
                if (name === 'scene') {
                    const quality = table().quality.find(item => item.id === store.read('quality'))
                    const hasBase = entry.flow.some(item => item.kind === 'base')
                    return [...hasBase ? [{ title: '글로벌 베이스', text: store.db.base }] : [],
                        ...store.orderRows('scene', entry.id).map(row => ({ title: row.kind === 'self' ? '씬 프롬프트' : `프리셋 ${row.name}`, text: row.prompt })),
                        ...quality?.prompt ? [{ title: `품질 태그 ${quality.name}`, text: quality.prompt }] : []]
                }
                if (name === 'uc') {
                    const preset = table().ucPresets.find(item => item.id === store.read('ucPreset'))
                    const hasGlobalUc = entry.ucFlow.some(item => item.kind === 'globalUc')
                    const presetUcs = store.flowItems('scene', entry.id, 'uc').filter(item => item.kind === 'preset' && item.uc.trim())
                        .map(item => ({ title: `프리셋 ${item.name}`, text: item.uc }))
                    return [...preset?.uc ? [{ title: `UC 프리셋 ${preset.name}`, text: preset.uc }] : [],
                        ...hasGlobalUc ? [{ title: '글로벌 UC', text: store.db.uc }] : [],
                        ...presetUcs,
                        ...entry.uc?.trim() ? [{ title: '이 씬 UC', text: entry.uc }] : []]
                }
                const character = store.charactersOf(entry)[+name.split('.')[1]]
                return character ? store.orderRows('character', character.id).map(row => ({ title: row.kind === 'self' ? '캐릭터 프롬프트' : `프리셋 ${row.name}`, text: row.prompt })) : []
            }
            const tokenCount = name => {
                const parts = tokenParts(name).map(part => ({ ...part, ...NB.tokenize(part.text, modelId()) }))
                return { parts, count: parts.reduce((sum, part) => sum + part.count, 0), limit: table().tokens }
            }
            const TOKEN_TITLES = { scene: '최종 프롬프트', uc: '최종 UC' }
            const paintTokens = () => {
                for (const line of $$('[data-tokens]', el)) {
                    if (line.offsetParent === null) continue
                    const { count, limit } = tokenCount(line.dataset.tokens)
                    const pct = Math.min(100, Math.round((count / Math.max(1, limit)) * 100))
                    line.toggleAttribute('data-over', count > limit)
                    line.toggleAttribute('data-warn', count > limit * 0.8 && count <= limit)
                    line.innerHTML = `<span class="tokens-num">토큰 <b>${NB.count(count)}</b> / ${NB.count(limit)}${count > limit ? ' · 넘쳤어요' : ''}</span><span class="tokens-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><kbd>Alt+T</kbd>`
                    line.title = `${TOKEN_TITLES[line.dataset.tokens] ?? '이 캐릭터의 프롬프트'} 기준 · 눌러서 토큰 분해 보기`
                }
            }
            const openTokens = name => {
                const { parts, count, limit } = tokenCount(name)
                const title = TOKEN_TITLES[name] ?? `${store.charactersOf(store.scene())[+name.split('.')[1]]?.name ?? '캐릭터'} 프롬프트`
                const overlay = NB.openOverlay(`<div class="panel token-panel"><p class="panel-title">토큰 분해 · ${esc(title)}</p>
                    <p class="panel-note">합계 <b ${count > limit ? 'data-over' : ''}>${NB.count(count)}</b> / ${NB.count(limit)} · 초안의 토큰 수는 쉼표와 공백으로 나눈 조각마다 네 글자에 1토큰으로 셈한 흉내예요</p>
                    ${parts.map(part => `<div class="token-part"><p><b>${esc(part.title)}</b><span>${part.count}</span></p><div class="token-pieces">${part.pieces.map(piece =>
                        `<span>${esc(piece.text)}<small>${piece.tokens}</small></span>`).join('') || '<span class="none">비어 있음</span>'}</div></div>`).join('')}
                    <p class="panel-foot"><span></span><button type="button" class="act" data-token-close>닫기<kbd>Esc</kbd></button></p></div>`)
                overlay.addEventListener('click', event => { if (event.target.closest('[data-token-close]')) NB.closeOverlay() })
                overlay.focus()
            }
            const tokenName = field => field?.dataset.field === 'scene' || field?.dataset.flowSeg === 'scene-flow' || field?.dataset.flow === 'scene-flow'
                ? 'scene'
                : field?.dataset.field === 'uc' || field?.dataset.flowSeg === 'scene-uc-flow' || field?.dataset.flow === 'scene-uc-flow' ? 'uc'
                : field?.dataset.part === 'prompt' ? field.dataset.field.replace(/\.prompt$/, '') : ''
            const assist = { ctx: null }
            const closeSuggest = () => { const ctx = assist.ctx; assist.ctx = null; ctx?.menu?.close() }
            /** The tag being typed: from after the last comma or line break up to the caret. */
            const wordAt = field => {
                if (field.selectionStart !== field.selectionEnd) return null
                const before = field.value.slice(0, field.selectionStart)
                const from = Math.max(before.lastIndexOf(','), before.lastIndexOf('\n')) + 1
                const word = before.slice(from)
                const start = from + word.length - word.trimStart().length
                return { start, end: field.selectionStart, query: word.trim() }
            }
            const insertTag = (ctx, tag) => {
                const { field, at } = ctx
                const head = `${field.value.slice(0, at.start)}${tag}, `
                field.value = head + field.value.slice(at.end).replace(/^[^,\n]*,?\s*/, '')
                field.setSelectionRange(head.length, head.length)
                field.dispatchEvent(new Event('input', { bubbles: true }))
            }
            // 태그 후보: 내장 목록이 바로 뜨고 Danbooru 후보가 그 아래에 뒤늦게 붙는다. 영문이 없는 말(한글 문장)에는 띄우지 않는다.
            const suggest = field => {
                const at = wordAt(field)
                if (!at || at.query.length < 2 || !/[a-z]/i.test(at.query)) { closeSuggest(); return }
                if (assist.ctx?.field === field && assist.ctx.at.query === at.query) { assist.ctx.at = at; return }
                const { local, remote } = NB.backend.suggest(at.query)
                const item = found => ({ label: found.tag, hint: `${found.source === 'danbooru' ? 'Danbooru · ' : ''}${NB.count(found.count)}`, tag: found.tag })
                const localItems = local.map(item)
                const show = list => {
                    if (!list.length) { closeSuggest(); return }
                    if (assist.ctx?.field === field && assist.ctx.menu) { assist.ctx.at = at; assist.ctx.menu.update(list); return }
                    closeSuggest()
                    const ctx = { field, at }
                    ctx.menu = NB.menu(list, field, { modal: false, onPick: picked => insertTag(ctx, picked.tag), onClose: () => { if (assist.ctx === ctx) assist.ctx = null } })
                    assist.ctx = ctx
                }
                show(localItems)
                // 늦게 온 후보는 그사이 더 적었거나(찾는 말이 바뀜) 창을 닫았으면 버린다.
                const asked = assist.ctx
                remote.then(found => {
                    if (!found.length || document.activeElement !== field || wordAt(field)?.query !== at.query || assist.ctx !== asked) return
                    show([...localItems, ...localItems.length ? ['-'] : [], ...found.map(item)])
                })
            }

            // ---- 캐릭터 위치: 5×5 격자 -----------------------------------------
            const cellName = (col, row) => `${COLUMNS[col]}${row + 1}`
            const openPosition = (index, anchor) => {
                const character = store.charactersOf(store.scene())[index]
                if (!character) return
                const sceneId = store.db.sceneId
                const now = store.positionOf(sceneId, character.id)
                const cursor = now === 'auto' ? { col: 2, row: 2 } : { col: COLUMNS.indexOf(now[0]), row: +now[1] - 1 }
                const overlay = NB.openOverlay(`<div class="pos-card float-card" role="dialog" aria-label="${esc(character.name)} 위치"><p class="pos-title"><b>${esc(character.name)}</b> 위치</p>
                    <button type="button" class="act pos-auto" data-pos="auto" ${now === 'auto' ? 'data-current' : ''}>자동<kbd>Delete</kbd></button>
                    <div class="pos-grid"><span></span>${[...COLUMNS].map(col => `<span>${col}</span>`).join('')}${[0, 1, 2, 3, 4].map(row => `<span>${row + 1}</span>${[0, 1, 2, 3, 4].map(col =>
                        `<button type="button" data-pos="${cellName(col, row)}" ${cellName(col, row) === now ? 'data-current' : ''}></button>`).join('')}`).join('')}</div>
                    <p class="pos-keys">방향키 · A~E 1~5 고르기 · Enter 정하기</p></div>`, event => {
                    const key = NB.keyName(event)
                    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key]
                    if (move) { cursor.col = NB.clamp(cursor.col + move[0], 0, 4); cursor.row = NB.clamp(cursor.row + move[1], 0, 4); mark() }
                    else if (key === 'Enter' || key === 'Space') choose(cellName(cursor.col, cursor.row))
                    else if (key === 'Delete' || key === 'Backspace') choose('auto')
                    else if (/^[A-E]$/.test(key)) { cursor.col = COLUMNS.indexOf(key); mark() }
                    else if (/^[1-5]$/.test(key)) { cursor.row = +key - 1; mark() }
                    else return
                    event.preventDefault()
                    return true
                }, null, 'overlay clear')
                const card = $('.pos-card', overlay)
                const mark = () => { for (const cell of $$('.pos-grid button', card)) cell.toggleAttribute('data-cursor', cell.dataset.pos === cellName(cursor.col, cursor.row)) }
                const choose = cell => { store.setPosition(sceneId, character.id, cell); NB.closeOverlay() }
                overlay.addEventListener('click', event => { const cell = event.target.closest('[data-pos]'); if (cell) choose(cell.dataset.pos) })
                // 붙은 버튼 아래에 두되 창 밖으로 나가면 위로 올린다.
                const rect = anchor.getBoundingClientRect()
                const top = rect.bottom + card.offsetHeight + 8 > innerHeight ? rect.top - card.offsetHeight - 4 : rect.bottom + 4
                Object.assign(card.style, { left: `${NB.clamp(rect.left, 8, innerWidth - card.offsetWidth - 8)}px`, top: `${Math.max(8, top)}px` })
                mark()
                overlay.focus()
            }

            // ---- 레퍼런스 이미지 ------------------------------------------------
            // 파일에서 고르거나, 이 씬이 만든 결과에서 고른다(초안의 더미 생성 결과를 그대로 레퍼런스로 쓸 수 있다).
            const addRef = (type, anchor) => {
                const fromFile = async () => {
                    const picked = await NB.backend.pickImage()
                    if (picked) store.addRefImage(type, { name: picked.name, src: await NB.backend.thumb(picked.src) })
                }
                const made = store.sceneResults().slice(0, 6)
                if (!made.length) { fromFile(); return }
                NB.menu([{ label: '파일에서 고르기…', file: true }, '-', ...made.map(result => ({ label: `${result.label || store.scene().name} 결과`, hint: `seed ${result.seed}`, result }))], anchor, {
                    onPick: async item => {
                        if (item.file) { fromFile(); return }
                        store.addRefImage(type, { name: `${item.result.label || '결과'}_${item.result.seed}.png`, src: await NB.backend.thumb(item.result.image) })
                    },
                })
            }
            const shotsSignature = {}
            const paintShots = () => {
                for (const holder of $$('[data-shots]', el)) {
                    const type = holder.dataset.shots
                    const images = store.read(`${type}Images`) ?? []
                    const signature = images.map(image => image.id).join()
                    if (shotsSignature[type] === signature) continue
                    shotsSignature[type] = signature
                    const had = holder.contains(document.activeElement)
                    holder.innerHTML = images.map(image => `<span class="ref-shot"><button type="button" tabindex="0" data-tabstop data-ref-shot="${type}:${image.id}" title="${esc(image.name)} · Delete로 빼기"><img src="${image.src}" alt="${esc(image.name)}"></button>
                        <button type="button" tabindex="-1" class="icon-btn" data-do="ref-drop" data-arg="${type}:${image.id}" data-keep-focus>${icon('close', '이 이미지 빼기')}</button></span>`).join('')
                        + `<button type="button" tabindex="0" data-tabstop class="act dashed ref-add" data-do="ref-add" data-arg="${type}">${icon('plus')}이미지</button>`
                    if (had) $('.ref-add', holder).focus()
                }
            }
            const dropRef = arg => {
                const [type, id] = arg.split(':')
                store.removeRefImage(type, id)
            }

            // ---- 캐릭터 행: 마지막 빈 행에 입력을 시작하면 새 캐릭터가 추가된다 ----
            const characterCount = () => store.charactersOf(store.scene()).length
            const signature = () => `${store.db.sceneId}:${store.scene().characterIds.join(',')}`
            const labelRow = row => {
                const index = +row.dataset.index
                const character = store.charactersOf(store.scene())[index]
                $('.char-name b', row).textContent = character?.name ?? '새 캐릭터'
                const where = character ? store.positionOf(store.db.sceneId, character.id) : 'auto'
                $('.char-pos b', row).textContent = where === 'auto' ? '자동' : where
                row.classList.toggle('ghost', index >= characterCount())
            }
            const charRow = index => {
                const row = document.createElement('div')
                row.className = 'char'
                row.dataset.index = index
                row.innerHTML = `<div class="char-head"><span class="char-name"><b></b></span>
                        <button type="button" tabindex="-1" class="char-pos" data-do="char-pos" data-keep-focus title="위치 고르기 · Alt+P">위치 <b></b><kbd>Alt+P</kbd></button>
                        <button type="button" tabindex="-1" class="icon-btn char-remove" data-do="char-remove" data-keep-focus>${icon('close', '이 씬에서 제외')}</button></div>
                    <div class="char-texts"><div class="char-text"><textarea data-field="char.${index}.prompt" data-part="prompt" data-assist rows="1" placeholder="캐릭터 프롬프트" spellcheck="false"></textarea>${tokens(`char.${index}`)}</div>
                    <div class="char-text"><textarea data-field="char.${index}.uc" data-part="uc" data-assist rows="1" placeholder="캐릭터 UC" spellcheck="false"></textarea></div></div>`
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
            const stepFields = step => $$(FOCUSABLE, step).filter(field => !field.closest('.ghost [data-part="uc"]') && field.offsetParent !== null)
            /** Shows a step at once (not on the next redraw), because its fields must be visible before they can take focus. */
            const showStep = step => { store.setStep(step.dataset.step); store.flush() }
            const focusField = field => {
                if (!field) return
                const step = stepOf(field)
                const switched = step && step.dataset.step !== store.session.step
                showStep(step)
                field.focus({ preventScroll: true })
                if (field.tagName === 'TEXTAREA' || (field.tagName === 'INPUT' && !field.hasAttribute('data-num'))) field.setSelectionRange(field.value.length, field.value.length)
                if (switched && step) step.scrollIntoView({ block: 'start' })
                ;(field.closest('.fp-field, .field') ?? field).scrollIntoView({ block: 'nearest' })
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
                if (field?.matches('[data-dim]')) commitDim(field)
                closeSuggest()
                store.produceScene(store.db.sceneId)
            }
            const forward = from => { if (!moveStep(from, 1)) generate() }

            // ---- 상시 표시 영역: 단계 요약, 최종 프롬프트, 생성 버튼 ---------------
            const nameOf = (name, value) => choices(name).find(([key]) => key === value)?.[1] ?? value
            const summaries = () => {
                const entry = store.scene()
                const refs = REFS.filter(([key]) => store.fieldSupported(key, modelId()) && store.read(key))
                    .map(([key, name]) => `${name.split(' ')[0]} ${(store.read(`${key}Images`) ?? []).length}장 · ${Number(store.read(`${key}Strength`)).toFixed(2)}`)
                const ucPreset = store.read('ucPreset')
                const { width, height } = store.sizeOf(store.read('size'))
                return {
                    prompt: `${table().name} · ${cut(entry.prompt) || '씬 프롬프트 없음'}`,
                    uc: [ucPreset !== 'none' && nameOf('ucPreset', ucPreset), cut(entry.uc) || cut(store.resolve(entry).uc)].filter(Boolean).join(' · '),
                    chars: store.charactersOf(entry).map(character => { const where = store.positionOf(entry.id, character.id); return where === 'auto' ? character.name : `${character.name} ${where}` }).join(', '),
                    refs: refs.join(' · '),
                    go: `${width}×${height} · ${store.db.count}장 · ${String(store.db.seed).trim() || '무작위'} · Steps ${store.read('steps')}`,
                }
            }
            const segment = (kind, title, text, name) => `<span class="seg ${kind}" title="${esc(title)}">${name ? `<b>${esc(name)}</b>` : ''}${esc(text.trim())}</span>`
            const joined = pieces => pieces.map(piece => piece.trim().replace(/,\s*$/, '')).filter(Boolean).join(', ')
            /** The final text as the store resolves it, drawn in pieces when the pieces add up to exactly that text (otherwise plainly). */
            const finalHtml = (text, parts) => {
                if (!text) return '<span class="none">비어 있음</span>'
                return joined(parts.map(part => part.text)) === text ? parts.filter(part => part.text.trim()).map(part => segment(part.kind, part.title, part.text, part.name)).join('') : esc(text)
            }
            const drawFinal = () => {
                flow.paint(el)
                ucFlow.paint(el)
            }
            const drawFoot = () => {
                if (!store.session.sheet.open) return
                $('[data-cost]', el).textContent = `${NB.count(store.pairCost(store.db.sceneId))} Anlas`
                $('[data-opus]', el).textContent = store.supports('opus', modelId()) ? `Opus 남은 한도 ${store.db.wallet.opus}%` : ''
            }
            const drawSummary = (typingOnly = false) => {
                const db = store.db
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
                drawFinal(typingOnly)
                paintTokens()
                drawFoot()
            }
            const draw = topics => {
                if (!store.session.sheet.open || store.session.sheet.kind !== 'scene') return
                const step = store.session.step
                for (const section of $$('[data-step]', el)) section.toggleAttribute('data-current', section.dataset.step === step)
                // 모델에 없는 칸은 숨긴다(스냅샷도 store.resolve가 같은 표로 거른다).
                for (const holder of $$('[data-need]', el)) holder.hidden = !store.fieldSupported(holder.dataset.need, modelId())
                if (signature() !== charSignature) buildCharacters()
                // 편집 중인 필드는 커서 튐을 막기 위해 덮어쓰지 않는다. 씬 자체가 바뀐 경우에만 새 씬 값으로 갱신한다.
                const whole = topics.has('select')
                const typingOnly = topics.has('typing') && topics.size === 1
                if (!typingOnly) {
                    for (const field of $$('[data-field]', el)) if (whole || field !== document.activeElement) paint(field)
                    for (const row of box.children) labelRow(row)
                    paintDims()
                    paintShots()
                }
                if (whole || topics.has('step') || topics.has('sheet')) $$('textarea', currentStep()).forEach(grow)
                drawSummary(typingOnly)
            }

            // ---- 칸에서의 키 -------------------------------------------------
            const onEnter = () => {
                const field = focused()
                if (!field) return enterStep(currentStep())
                const step = stepOf(field)
                if (field.matches('button[data-do]:not([data-field])')) { field.click(); return }
                if (field.matches('[data-dim]')) commitDim(field)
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
                if (field?.matches('[data-dim]') && /Up|Down/.test(key)) return adjust(field, direction, event.shiftKey)
                if (field?.matches('[data-toggle]:not([data-switch])') && !event.shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
                    const toggles = $$('[data-toggle]:not([data-switch])', stepOf(field)).filter(toggle => toggle.offsetParent !== null)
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
                const field = focused()
                const part = store.partOf(field?.dataset.field ?? (field?.matches('[data-dim]') ? 'size' : field?.dataset.refShot?.split(':')[0]))
                if (part) store.togglePart(part); else NB.toast('세팅, 레퍼런스, 해상도 항목에서 사용할 수 있어요')
            }
            const goStep = index => {
                const step = $$('[data-step]', el)[index]
                if (!step || characterBusy()) return
                store.openSheet('editor')
                store.flush()
                if (!enterStep(step)) showStep(step)
            }
            const rowIndex = field => field?.closest('.char') ? +field.closest('.char').dataset.index : -1

            el.addEventListener('input', event => {
                const field = event.target
                if (field.matches('[data-flow-seg]')) {
                    if (field.hasAttribute('data-assist') && !event.isComposing) suggest(field)
                    return
                }
                if (field.matches('[data-dim]')) return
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
                if (field.hasAttribute('data-assist') && !event.isComposing) suggest(field)
            })
            // 자동완성 창이 떠 있는 동안 ↑ ↓ Enter Esc는 창이 받는다(한글 조합 중인 키는 건드리지 않는다). 캐럿을 옮기는 키는 창을 닫는다.
            el.addEventListener('keydown', event => {
                const ctx = assist.ctx
                if (!ctx || event.target !== ctx.field || event.isComposing || event.keyCode === 229) return
                // Ctrl+Enter(생성)·Alt+숫자 같은 조합 키는 창을 닫고 편집의 키로 넘긴다.
                if (event.ctrlKey || event.metaKey || event.altKey) { closeSuggest(); return }
                if (ctx.menu.key(event)) { event.stopPropagation(); return }
                if (/^(ArrowLeft|ArrowRight|Home|End|Tab)$/.test(event.key)) closeSuggest()
            })
            el.addEventListener('focusout', event => {
                const field = event.target
                if (field === assist.ctx?.field) closeSuggest()
                if (field.matches('[data-num]')) commit(field)
                if (field.matches('[data-dim]')) commitDim(field)
            })
            el.addEventListener('focusin', event => {
                const field = event.target
                if (!field.matches(FOCUSABLE)) return
                lastField = field
                const step = stepOf(field)
                if (step) store.setStep(step.dataset.step)
                if (field.matches('[data-num], [data-dim]')) field.select()
                // 안내 줄의 Alt+T·Alt+P는 그 키가 통하는 칸에 있을 때만 보인다.
                store.touch('legend')
            })

            NB.on('step', key => { if (!enterStep(stepEl(key))) showStep(stepEl(key)) })
            NB.on('pin', arg => { const [part, side] = arg.split(':'); store.setPart(part, side === 'shared') })
            NB.on('field-nudge', (direction, button, event) => {
                // 증감 버튼을 클릭한 필드에 포커스를 주어 바로 방향키로 이어서 조절할 수 있게 한다.
                const field = $('[data-field], [data-dim]', button.closest('.field'))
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
            NB.on('char-pos', (arg, button) => openPosition(+button.closest('.char').dataset.index, button))
            NB.on('tokens', name => openTokens(name))
            NB.on('ref-add', (type, button) => addRef(type, button))
            NB.on('ref-drop', dropRef)
            NB.on('preset-save', savePreset)
            NB.on('generate', generate)
            NB.on('field-toggle', (arg, field) => { store.write(field.dataset.field, !store.read(field.dataset.field)); paint(field) })
            NB.on('field-cycle', (arg, field) => { if (field.hasAttribute('data-menu')) openChoices(field); else adjust(field, -1, false) })
            const inChar = () => rowIndex(focused()) >= 0 && rowIndex(focused()) < characterCount()
            NB.bind('editor', [
                { on: 'Tab', caps: ['Tab', 'Shift+Tab'], label: '다음·이전 칸', run: () => onTab(false) },
                { on: 'Shift+Tab', run: () => onTab(true) },
                { on: 'Enter', label: '다음 단계', run: onEnter },
                // 순서 보드에 있는 동안은 순서 이동 키가 안내 줄에 더해지므로, 한 줄을 넘지 않게 이 항목만 안내에서 뺀다(키는 그대로 통한다).
                { on: /^Alt\+[1-9]$/, caps: ['Alt+숫자'], label: '단계 바로 이동', when: () => !document.activeElement?.closest('[data-flow][data-mode="order"]'), run: (event, key) => goStep(+key.slice(-1) - 1) },
                { on: /^Alt\+[1-9]$/, run: (event, key) => goStep(+key.slice(-1) - 1) },
                { on: ['Alt+ArrowDown', 'Alt+ArrowUp'], run: (event, key) => { if (!moveStep(currentStep(), key.endsWith('Down') ? 1 : -1) && key.endsWith('Up')) NB.go('board') } },
                { on: /^(Shift\+)?Arrow(Up|Down|Left|Right)$/, run: onArrow },
                { on: 'Backspace', run: onBackspace },
                { on: 'Space', run: () => { const field = focused(); if (!field?.matches('[data-menu]')) return false; openChoices(field) } },
                { on: 'Delete', run: () => { const shot = focused()?.dataset.refShot; if (!shot) return false; const holder = focused().closest('[data-shots]'); dropRef(shot); store.flush(); $('.ref-add', holder)?.focus() } },
                { on: 'Alt+T', label: '토큰 분해', when: () => Boolean(tokenName(focused())), run: () => { const name = tokenName(focused()); if (name) openTokens(name) } },
                { on: 'Alt+P', label: '위치', when: inChar, run: () => { if (!inChar()) return; const row = focused().closest('.char'); openPosition(+row.dataset.index, $('.char-pos', row)) } },
                { on: 'Ctrl+Enter', run: generate },
                { on: 'Ctrl+S', run: savePreset },
                { on: 'Alt+L', run: togglePin },
                { on: 'Escape', caps: ['Esc'], label: '닫기', when: () => !fromProduction(), run: () => NB.closeSheet() },
                { on: 'Escape', caps: ['Esc'], label: '생산으로 돌아가기', when: fromProduction, run: () => NB.closeSheet() },
            ])
            // 조합에 있을 때도 단계 번호로 바로 내려간다.
            NB.bind('board', [{ on: /^Alt\+[1-9]$/, run: (event, key) => goStep(+key.slice(-1) - 1) }])
            store.watch(['data', 'typing', 'select', 'step', 'sheet'], draw)
            store.watch(['queue', 'wallet'], drawFoot)
        },
    }
})(window.NB)
