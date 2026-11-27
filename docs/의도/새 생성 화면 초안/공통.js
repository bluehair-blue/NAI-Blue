// 세 초안이 함께 쓰는 조작 엔진이다. 생성은 흉내만 낸다(실제 NovelAI 호출 없음).
(() => {
    const SAMPLERS = ['Euler Ancestral', 'Euler', 'DPM++ 2S Ancestral', 'DPM++ 2M', 'DPM++ 2M SDE', 'DPM++ SDE']
    const SIZES = ['832×1216 세로', '1216×832 가로', '1024×1024 정사각']
    const LISTS = { samplers: SAMPLERS, sizes: SIZES }
    const blank = () => ({
        prompt: '', steps: 28, guidance: 5, sampler: SAMPLERS[0], rescale: 0, uc: '', characters: [],
        precise: false, preciseStrength: 0.6, vibe: false, vibeStrength: 0.6, i2i: false, i2iStrength: 0.7,
        size: SIZES[0], seed: '',
    })
    const sample = (seed, patch) => ({ id: `sample-${seed}`, seed, state: { ...blank(), seed: String(seed), ...patch } })
    const SAMPLES = [
        sample(418203377, {
            prompt: '1girl, silver hair, long hair, blue eyes, white dress, sitting by window, morning light, reading book, soft shadows, very aesthetic, masterpiece',
            uc: 'lowres, bad anatomy, bad hands, text, watermark, jpeg artifacts', steps: 28, guidance: 5.5,
        }),
        sample(90817245, {
            prompt: '2girls, cafe interior, warm lighting, table, cake, smile, looking at another, depth of field',
            uc: 'lowres, blurry, extra fingers, signature', size: SIZES[1], guidance: 6, rescale: 0.2,
            characters: [
                { prompt: 'girl, black hair, short hair, red scarf, school uniform', uc: 'long hair' },
                { prompt: 'girl, blonde hair, twin tails, green eyes, apron', uc: 'hat' },
            ],
        }),
        sample(733001954, {
            prompt: 'no humans, lighthouse on cliff, sunset, watercolor, wide shot, seagulls, calm sea',
            uc: 'lowres, text, frame, border', size: SIZES[2], sampler: SAMPLERS[3], steps: 23, vibe: true, vibeStrength: 0.45,
        }),
    ]

    const BODIES = {
        prompt: `
            <textarea data-field="prompt" rows="4" placeholder="베이스 프롬프트" spellcheck="false"></textarea>
            <div class="settings">
                <div class="field"><span>Steps</span><input data-field="steps" data-num data-min="1" data-max="50" data-inc="1" inputmode="decimal"></div>
                <div class="field"><span>Guidance</span><input data-field="guidance" data-num data-min="0" data-max="10" data-inc="0.1" inputmode="decimal"></div>
                <div class="field"><span>Sampler</span><button type="button" data-field="sampler" data-cycle="samplers"></button></div>
                <div class="field"><span>Rescale</span><input data-field="rescale" data-num data-min="0" data-max="1" data-inc="0.02" inputmode="decimal"></div>
            </div>`,
        uc: '<textarea data-field="uc" rows="3" placeholder="UC" spellcheck="false"></textarea>',
        chars: '<div class="chars" data-characters="CHARS"></div>',
        charuc: '<div class="chars" data-characters="uc"></div>',
        refs: ['precise:Precise Reference', 'vibe:Vibe', 'i2i:i2i'].map(entry => {
            const [key, name] = entry.split(':')
            return `<div class="ref"><button type="button" data-field="${key}" data-toggle>${name}</button>
                <div class="field"><span>강도</span><input data-field="${key}Strength" data-num data-min="0" data-max="1" data-inc="0.05" inputmode="decimal"></div></div>`
        }).join(''),
        go: `
            <div class="settings">
                <div class="field"><span>해상도</span><button type="button" data-field="size" data-cycle="sizes"></button></div>
                <div class="field"><span>Seed</span><input data-field="seed" placeholder="무작위" inputmode="numeric" spellcheck="false"></div>
            </div>
            <button type="button" class="primary" data-generate>생성 <kbd>Enter</kbd></button>`,
    }
    const KEYS = [['Enter', '다음'], ['Tab', '세팅'], ['Alt+숫자', '단계 이동'], ['Ctrl+Enter', '생성'], ['Ctrl+O', '불러오기'], ['PgUp PgDn', '결과']]

    let state = blank()
    let mode = 'pair'
    let results = []
    let current = -1
    let busy = false
    let hooks = {}

    const $ = (selector, root = document) => root.querySelector(selector)
    const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
    const clone = value => JSON.parse(JSON.stringify(value))
    const decimals = el => (el.dataset.inc.split('.')[1] ?? '').length
    const cut = (text, length = 56) => {
        const flat = text.trim().replace(/\s+/g, ' ')
        return flat.length > length ? `${flat.slice(0, length)}…` : flat
    }

    // ---- 값 읽고 쓰기 -------------------------------------------------------
    const read = name => {
        const [head, index, key] = name.split('.')
        return head === 'char' ? state.characters[+index]?.[key] ?? '' : state[name]
    }
    const write = (name, value) => {
        const [head, index, key] = name.split('.')
        if (head !== 'char') { state[name] = value; return }
        if (!state.characters[+index]) return
        state.characters[+index][key] = value
    }
    const grow = el => {
        if (el.tagName !== 'TEXTAREA') return
        el.style.height = 'auto'
        el.style.height = `${el.scrollHeight + 2}px`
    }
    const paint = el => {
        const value = read(el.dataset.field)
        if (el.hasAttribute('data-toggle')) el.setAttribute('aria-pressed', String(Boolean(value)))
        else if (el.hasAttribute('data-cycle')) el.textContent = value
        else if (el.hasAttribute('data-num')) el.value = Number(value).toFixed(decimals(el))
        else { el.value = value; grow(el) }
    }

    // ---- 캐릭터 줄 ----------------------------------------------------------
    const labelRow = row => {
        const index = +row.dataset.index
        $('.char-no', row).textContent = index + 1
        const prompt = $('textarea[data-part="prompt"]', row)
        const uc = $('textarea[data-part="uc"]', row)
        if (prompt) { prompt.dataset.field = `char.${index}.prompt`; prompt.placeholder = `캐릭터 ${index + 1}` }
        if (uc) { uc.dataset.field = `char.${index}.uc`; uc.placeholder = `캐릭터 ${index + 1} UC` }
        row.classList.toggle('ghost', index >= state.characters.length)
    }
    const charRow = (index, parts) => {
        const row = document.createElement('div')
        row.className = 'char'
        row.dataset.index = index
        row.innerHTML = '<span class="char-no"></span>' + parts.map(part =>
            `<textarea data-field data-part="${part}" rows="1" spellcheck="false"></textarea>`).join('')
        labelRow(row)
        $$('textarea', row).forEach(paint)
        return row
    }
    const buildCharacters = () => {
        for (const box of $$('[data-characters]')) {
            box.replaceChildren()
            const kind = box.dataset.characters
            if (kind === 'uc') {
                state.characters.forEach((_, index) => box.append(charRow(index, ['uc'])))
                if (!state.characters.length) box.innerHTML = '<p class="none">캐릭터 없음</p>'
                continue
            }
            const parts = kind === 'pair' ? ['prompt', 'uc'] : ['prompt']
            for (let index = 0; index <= state.characters.length; index++) box.append(charRow(index, parts))
        }
        $$('[data-characters] textarea').forEach(grow)
    }
    const pruneCharacters = () => {
        const kept = state.characters.filter(character => character.prompt.trim())
        if (kept.length === state.characters.length) return
        state.characters = kept
        buildCharacters()
    }

    // ---- 단계 ---------------------------------------------------------------
    const steps = () => $$('[data-step]')
    const stepOf = el => el.closest('[data-step]')
    const currentStep = () => $('[data-step][data-current]')
    const stepFields = step => $$('[data-field], [data-generate]', step).filter(el => !el.closest('.ghost [data-part="uc"]') && el.offsetParent !== null)
    const setStep = step => {
        const previous = currentStep()
        if (!step || previous === step) return
        if (previous?.dataset.step === 'chars') pruneCharacters()
        steps().forEach(el => el.toggleAttribute('data-current', el === step))
        $$('[data-go]').forEach(el => el.toggleAttribute('data-current', el.dataset.go === step.dataset.step))
        document.body.dataset.stepCurrent = step.dataset.step
        if (step.dataset.step === 'charuc') buildCharacters()
        $$('textarea', step).forEach(grow)
        hooks.onStep?.(step.dataset.step)
        refresh()
    }
    const focusField = el => {
        setStep(stepOf(el))
        el.focus()
        if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !el.hasAttribute('data-num'))) el.setSelectionRange(el.value.length, el.value.length)
        else if (el.tagName === 'INPUT') el.select()
        el.scrollIntoView({ block: 'nearest' })
    }
    const enterStep = (step, edge = 'first') => {
        setStep(step)
        const fields = stepFields(step)
        if (!fields.length) return false
        focusField(edge === 'first' ? fields[0] : fields[fields.length - 1])
        return true
    }
    const moveStep = (from, direction, edge = 'first') => {
        const all = steps()
        for (let index = all.indexOf(from) + direction; index >= 0 && index < all.length; index += direction) {
            if (all[index].dataset.step === 'charuc' && !state.characters.length) continue
            if (enterStep(all[index], edge)) return true
        }
        return false
    }
    const forward = from => { if (!moveStep(from, 1)) generate() }

    // ---- 요약 ---------------------------------------------------------------
    const summaries = () => {
        const refs = [['precise', 'Precise'], ['vibe', 'Vibe'], ['i2i', 'i2i']]
            .filter(([key]) => state[key]).map(([key, name]) => `${name} ${Number(state[`${key}Strength`]).toFixed(2)}`)
        const withUc = state.characters.filter(character => character.uc.trim()).length
        return {
            prompt: cut(state.prompt),
            settings: `${state.steps} · ${Number(state.guidance).toFixed(1)} · ${state.sampler} · ${Number(state.rescale).toFixed(2)}`,
            uc: cut(state.uc),
            chars: state.characters.length ? `${state.characters.length}명 · ${cut(state.characters[0].prompt, 30)}` : '',
            charuc: withUc ? `${withUc}명` : '',
            refs: refs.join(' · '),
            go: `${state.size.split(' ')[0]} · ${state.seed.trim() || '무작위'}`,
        }
    }
    const refresh = () => {
        const text = summaries()
        for (const el of $$('[data-summary]')) {
            el.textContent = text[el.dataset.summary] || '—'
            el.toggleAttribute('data-empty', !text[el.dataset.summary])
        }
        for (const el of $$('[data-step], [data-go]')) {
            const key = el.dataset.step ?? el.dataset.go
            el.toggleAttribute('data-filled', key !== 'go' && Boolean(text[key]))
        }
    }
    const syncAll = () => {
        buildCharacters()
        $$('[data-field]').filter(el => el.dataset.field && !el.dataset.part).forEach(paint)
        refresh()
    }

    // ---- 결과 ---------------------------------------------------------------
    const hash = text => [...text].reduce((value, char) => (Math.imul(value, 31) + char.charCodeAt(0)) | 0, 7)
    const random = seed => () => {
        seed = (seed + 0x6D2B79F5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const fakeImage = (seed, snapshot) => {
        const [width, height] = snapshot.size.match(/\d+/g).map(Number)
        const next = random(seed ^ hash(snapshot.prompt))
        const hue = Math.round(190 + next() * 150)
        const blobs = Array.from({ length: 7 }, () =>
            `<circle cx="${Math.round(next() * width)}" cy="${Math.round(next() * height)}" r="${Math.round(120 + next() * 320)}" fill="hsl(${Math.round(hue + next() * 70 - 35)} ${Math.round(35 + next() * 35)}% ${Math.round(28 + next() * 40)}%)" opacity="${(0.35 + next() * 0.4).toFixed(2)}"/>`).join('')
        const figures = Math.max(1, snapshot.characters.length || (/no humans/.test(snapshot.prompt) ? 0 : 1))
        const people = /no humans/.test(snapshot.prompt) ? '' : Array.from({ length: figures }, (_, index) => {
            const x = Math.round(width * (index + 1) / (figures + 1))
            return `<g fill="hsl(${hue + 150 + index * 40} 30% 82%)" opacity=".82"><circle cx="${x}" cy="${Math.round(height * 0.38)}" r="${Math.round(width * 0.09)}"/><path d="M${x - width * 0.16} ${height} Q${x} ${height * 0.42} ${x + width * 0.16} ${height}Z"/></g>`
        }).join('')
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${hue} 32% 16%)"/>${blobs}${people}<text x="24" y="${height - 28}" font-family="monospace" font-size="30" fill="#fff" opacity=".6">seed ${seed}</text></svg>`
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
    }
    const imageOf = item => item.img ?? (item.img = fakeImage(item.seed, item.state))
    const metaOf = item => `seed ${item.seed} · ${item.state.size.split(' ')[0]} · ${item.state.steps} · ${Number(item.state.guidance).toFixed(1)} · ${item.state.sampler}`
    const renderResults = () => {
        const item = results[current]
        for (const box of $$('[data-result]')) {
            box.toggleAttribute('data-empty', !item)
            box.innerHTML = item
                ? `<img src="${imageOf(item)}" alt=""><p class="meta">${metaOf(item)}</p>`
                : '<p class="none">아직 결과가 없어요</p>'
        }
        for (const box of $$('[data-history]')) {
            box.innerHTML = results.map((entry, index) =>
                `<button type="button" tabindex="-1" data-pick="${index}" ${index === current ? 'data-current' : ''}><img src="${imageOf(entry)}" alt=""></button>`).join('')
            $('[data-current]', box)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        for (const box of $$('[data-rounds]')) {
            box.innerHTML = results.map((entry, index) =>
                `<button type="button" tabindex="-1" class="round" data-pick="${index}" ${index === current ? 'data-current' : ''}>
                    <img src="${imageOf(entry)}" alt=""><span class="round-no">${results.length - index}</span>
                    <span class="round-text">${cut(entry.state.prompt, 70) || '—'}</span><span class="meta">${metaOf(entry)}</span></button>`).join('')
        }
        hooks.onResult?.(item)
    }
    const showResult = index => {
        if (!results.length) return
        current = Math.max(0, Math.min(results.length - 1, index))
        renderResults()
    }
    const toast = message => {
        const el = $('#toast') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'toast' }))
        el.textContent = message
        el.dataset.show = ''
        clearTimeout(toast.timer)
        toast.timer = setTimeout(() => delete el.dataset.show, 1800)
    }
    const generate = () => {
        if (busy) return
        if (!state.prompt.trim()) { toast('프롬프트가 비어 있어요'); focusField($('[data-field="prompt"]')); return }
        if (currentStep()?.dataset.step === 'chars') pruneCharacters()
        busy = true
        document.body.dataset.busy = ''
        const seed = Number(state.seed.trim()) || Math.floor(Math.random() * 4294967295)
        const snapshot = clone(state)
        setTimeout(() => {
            results.unshift({ id: `run-${Date.now()}`, seed, state: snapshot })
            busy = false
            delete document.body.dataset.busy
            showResult(0)
        }, 1800)
    }
    const load = item => {
        state = clone(item.state)
        state.seed = String(item.seed)
        if (!results.includes(item)) results.unshift(item)
        current = results.indexOf(item)
        syncAll()
        renderResults()
        enterStep(steps()[0])
        toast('불러왔어요. 고쳐서 Ctrl+Enter')
    }

    // ---- 불러오기 고르개 ----------------------------------------------------
    let picker = null
    const closePicker = () => {
        if (!picker) return
        picker.el.remove()
        picker.back?.focus()
        picker = null
    }
    const openPicker = () => {
        if (picker) return
        const items = [...results, ...SAMPLES.filter(entry => !results.includes(entry))]
        const el = document.createElement('div')
        el.className = 'picker'
        el.tabIndex = 0
        el.innerHTML = `<div class="picker-panel"><p class="picker-title">불러오기 <kbd>← → ↑ ↓</kbd> <kbd>Enter</kbd> <kbd>Esc</kbd></p><div class="picker-grid">${
            items.map((item, index) => `<button type="button" tabindex="-1" data-index="${index}"><img src="${imageOf(item)}" alt=""><span>${cut(item.state.prompt, 46)}</span></button>`).join('')
        }</div></div>`
        picker = { el, items, index: Math.max(0, current), back: document.activeElement }
        const mark = () => $$('[data-index]', el).forEach((button, index) => {
            button.toggleAttribute('data-current', index === picker.index)
            if (index === picker.index) button.scrollIntoView({ block: 'nearest' })
        })
        el.addEventListener('keydown', event => {
            event.stopPropagation()
            const columns = Math.max(1, Math.floor($('.picker-grid', el).clientWidth / 176))
            const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key]
            if (step) picker.index = Math.max(0, Math.min(items.length - 1, picker.index + step))
            else if (event.key === 'Enter') { const item = items[picker.index]; closePicker(); load(item); event.preventDefault(); return }
            else if (event.key === 'Escape') { closePicker(); return }
            event.preventDefault()
            mark()
        })
        el.addEventListener('click', event => {
            const button = event.target.closest('[data-index]')
            if (button) { const item = items[+button.dataset.index]; closePicker(); load(item) } else if (event.target === el) closePicker()
        })
        document.body.append(el)
        mark()
        el.focus()
    }

    // ---- 키 -----------------------------------------------------------------
    const adjust = (el, direction, big) => {
        if (el.hasAttribute('data-num')) {
            const step = Number(el.dataset.inc) * (big ? 5 : 1)
            const value = Math.max(Number(el.dataset.min), Math.min(Number(el.dataset.max), (Number(el.value) || 0) + direction * step))
            write(el.dataset.field, Number(value.toFixed(decimals(el))))
        } else {
            const list = LISTS[el.dataset.cycle]
            write(el.dataset.field, list[(list.indexOf(read(el.dataset.field)) - direction + list.length) % list.length])
        }
        paint(el)
        if (el.tagName === 'INPUT') el.select()
        refresh()
    }
    const onEnter = el => {
        const step = stepOf(el)
        if (el.hasAttribute('data-generate')) return generate()
        const part = el.dataset.part
        if (!part) return forward(step)
        const row = el.closest('.char')
        const index = +row.dataset.index
        const box = row.parentElement
        if (part === 'prompt' && !el.value.trim()) return forward(step)
        if (part === 'prompt' && box.dataset.characters === 'pair') return focusField($('[data-part="uc"]', row))
        const nextRow = box.children[index + 1]
        if (nextRow) return focusField($('textarea', nextRow))
        return forward(step)
    }
    const onBackspaceInEmptyCharacter = el => {
        const row = el.closest('.char')
        const index = +row.dataset.index
        const box = row.parentElement
        if (index < state.characters.length) { state.characters.splice(index, 1); buildCharacters() } else if (index === 0) return
        const target = $(`[data-characters="${box.dataset.characters}"]`).children[Math.max(0, index - 1)]
        const fields = $$('textarea', target).filter(field => !field.closest('.ghost') || field.dataset.part === 'prompt')
        focusField(fields[fields.length - 1])
        refresh()
    }
    document.addEventListener('keydown', event => {
        if (picker) return
        if (event.isComposing || event.keyCode === 229) return
        const el = document.activeElement
        const field = el?.matches?.('[data-field], [data-generate]') ? el : null
        const control = event.ctrlKey || event.metaKey
        if (control && event.key.toLowerCase() === 'o') { event.preventDefault(); openPicker(); return }
        if (event.key === 'Enter' && control) { event.preventDefault(); generate(); return }
        if (event.key === 'PageUp' || event.key === 'PageDown') { event.preventDefault(); showResult(current + (event.key === 'PageDown' ? 1 : -1)); return }
        if (event.altKey && /^[1-9]$/.test(event.key)) {
            event.preventDefault()
            const step = steps()[+event.key - 1]
            if (step && !enterStep(step)) setStep(step)
            return
        }
        if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            moveStep(currentStep() ?? steps()[0], event.key === 'ArrowDown' ? 1 : -1)
            return
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
            event.preventDefault()
            if (field) onEnter(field); else enterStep(currentStep() ?? steps()[0])
            return
        }
        if (!field) return
        if (event.key === 'Tab') {
            const fields = stepFields(stepOf(field))
            const edge = event.shiftKey ? fields[0] : fields[fields.length - 1]
            if (field === edge && moveStep(stepOf(field), event.shiftKey ? -1 : 1, event.shiftKey ? 'last' : 'first')) event.preventDefault()
            return
        }
        if (field.matches('[data-num], [data-cycle]') && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            adjust(field, event.key === 'ArrowUp' ? 1 : -1, event.shiftKey)
            return
        }
        if (field.matches('[data-cycle]') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault()
            adjust(field, event.key === 'ArrowLeft' ? 1 : -1, false)
            return
        }
        if (event.key === 'Backspace' && field.dataset.part === 'prompt' && field.value === '') {
            event.preventDefault()
            onBackspaceInEmptyCharacter(field)
        }
    })
    document.addEventListener('input', event => {
        const el = event.target
        if (!el.matches?.('[data-field]')) return
        if (el.dataset.part) {
            const row = el.closest('.char')
            const index = +row.dataset.index
            if (index === state.characters.length && el.dataset.part === 'prompt' && el.value.trim()) {
                state.characters.push({ prompt: el.value, uc: '' })
                row.classList.remove('ghost')
                const parts = row.parentElement.dataset.characters === 'pair' ? ['prompt', 'uc'] : ['prompt']
                row.parentElement.append(charRow(index + 1, parts))
            } else write(el.dataset.field, el.value)
        } else if (el.hasAttribute('data-num')) {
            const value = Number(el.value)
            if (el.value.trim() !== '' && Number.isFinite(value)) write(el.dataset.field, value)
        } else write(el.dataset.field, el.value)
        grow(el)
        refresh()
    })
    document.addEventListener('focusout', event => {
        const el = event.target
        if (!el.matches?.('[data-num]')) return
        write(el.dataset.field, Math.max(Number(el.dataset.min), Math.min(Number(el.dataset.max), Number(read(el.dataset.field)) || 0)))
        paint(el)
        refresh()
    })
    document.addEventListener('focusin', event => {
        if (event.target.matches?.('[data-field], [data-generate]')) setStep(stepOf(event.target))
    })
    document.addEventListener('click', event => {
        const target = event.target.closest('[data-toggle], [data-cycle], [data-go], [data-generate], [data-pick]')
        if (!target) return
        if (target.hasAttribute('data-toggle')) { write(target.dataset.field, !read(target.dataset.field)); paint(target); refresh() }
        else if (target.hasAttribute('data-cycle')) adjust(target, -1, false)
        else if (target.dataset.go) { const step = $(`[data-step="${target.dataset.go}"]`); if (!enterStep(step)) setStep(step) }
        else if (target.hasAttribute('data-generate')) generate()
        else showResult(+target.dataset.pick)
    })
    document.addEventListener('paste', event => {
        const file = [...(event.clipboardData?.files ?? [])].find(entry => entry.type.startsWith('image/'))
        if (!file) return
        event.preventDefault()
        // 초안이라 붙여넣은 이미지의 메타데이터는 읽지 않고 예시 값으로 채운다.
        load({ ...clone(SAMPLES[0]), id: `paste-${Date.now()}`, img: URL.createObjectURL(file) })
    })

    window.NaiDraft = {
        init(options = {}) {
            mode = options.mode ?? 'pair'
            hooks = options
            for (const step of steps()) {
                const body = $('[data-body]', step)
                if (body) body.innerHTML = BODIES[step.dataset.step].replace('CHARS', mode === 'pair' ? 'pair' : 'prompt')
            }
            for (const el of $$('[data-keys]')) el.innerHTML = KEYS.map(([key, label]) => `<span><kbd>${key}</kbd>${label}</span>`).join('')
            syncAll()
            renderResults()
            enterStep(steps()[0])
        },
    }
})()
