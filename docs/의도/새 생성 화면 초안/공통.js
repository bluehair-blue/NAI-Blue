// 세 초안이 함께 쓰는 조작 엔진이다. 생성은 흉내만 낸다(실제 NovelAI 호출 없음).
(() => {
    const SAMPLERS = ['Euler Ancestral', 'Euler', 'DPM++ 2S Ancestral', 'DPM++ 2M', 'DPM++ 2M SDE', 'DPM++ SDE']
    const SIZES = ['832×1216 세로', '1216×832 가로', '1024×1024 정사각']
    const LISTS = { samplers: SAMPLERS, sizes: SIZES }
    // 고정하고 프리셋에 담기는 단위. Seed와 장수는 화면에만 속한다.
    const PARTS = {
        prompt: ['prompt'],
        settings: ['steps', 'guidance', 'sampler', 'rescale'],
        uc: ['uc'],
        chars: ['characters'],
        refs: ['precise', 'preciseStrength', 'vibe', 'vibeStrength', 'i2i', 'i2iStrength'],
        size: ['size'],
    }
    const PART_NAMES = { prompt: '프롬프트', settings: '세팅', uc: 'UC', chars: '캐릭터', refs: '레퍼런스', size: '해상도' }
    const ACCESS = { KeyS: 'steps', KeyG: 'guidance', KeyA: 'sampler', KeyR: 'rescale' }
    const STORE_KEY = 'nai-blue-draft-presets-v2'
    const blank = () => ({
        prompt: '', steps: 28, guidance: 5, sampler: SAMPLERS[0], rescale: 0, uc: '', characters: [],
        precise: false, preciseStrength: 0.6, vibe: false, vibeStrength: 0.6, i2i: false, i2iStrength: 0.7,
        size: SIZES[0], seed: '', count: 1,
    })
    const UC_BASE = 'lowres, bad anatomy, bad hands, text, watermark, jpeg artifacts'
    const seedPreset = (folder, name, patch) => ({ id: `${folder}/${name}`, folder, name, parts: pickParts({ ...blank(), uc: UC_BASE, ...patch }) })
    const DEFAULT_PRESETS = () => [
        seedPreset('인물', '창가의 소녀', { prompt: '1girl, silver hair, long hair, blue eyes, white dress, sitting by window, morning light, reading book, very aesthetic, masterpiece', guidance: 5.5 }),
        seedPreset('인물', '카페 두 사람', {
            prompt: '2girls, cafe interior, warm lighting, table, cake, smile, looking at another, depth of field', size: SIZES[1], guidance: 6, rescale: 0.2,
            characters: [{ prompt: 'girl, black hair, short hair, red scarf, school uniform', uc: 'long hair' }, { prompt: 'girl, blonde hair, twin tails, green eyes, apron', uc: 'hat' }],
        }),
        seedPreset('인물', '교복 소녀', { prompt: '1girl, solo, school rooftop, wind, cloudy sky, looking at viewer', characters: [{ prompt: 'girl, brown hair, ponytail, sailor uniform', uc: '' }] }),
        seedPreset('인물', '검사', { prompt: '1boy, solo, battlefield, dynamic pose, dust, dramatic lighting', characters: [{ prompt: 'boy, white hair, armor, holding sword, scar on face', uc: 'helmet' }] }),
        seedPreset('풍경', '절벽 등대', { prompt: 'no humans, lighthouse on cliff, sunset, wide shot, seagulls, calm sea', size: SIZES[2], sampler: SAMPLERS[3], steps: 23 }),
        seedPreset('풍경', '비 오는 골목', { prompt: 'no humans, narrow alley, rain, neon signs, puddles, reflections, night', size: SIZES[0], vibe: true, vibeStrength: 0.45 }),
        seedPreset('그림체', '수채화', { prompt: 'watercolor, soft edges, paper texture, pastel colors, very aesthetic', guidance: 4.5, rescale: 0.1 }),
    ]
    const sampleImage = (seed, preset) => ({ id: `sample-${seed}`, seed, state: { ...blank(), ...preset.parts, seed: String(seed) } })

    const BODIES = {
        prompt: `
            <textarea data-field="prompt" rows="4" placeholder="베이스 프롬프트" spellcheck="false"></textarea>
            <div class="settings">
                <div class="field"><span>Steps <kbd>Alt+S</kbd></span><input data-field="steps" data-num data-min="1" data-max="50" data-inc="1" inputmode="decimal"></div>
                <div class="field"><span>Guidance <kbd>Alt+G</kbd></span><input data-field="guidance" data-num data-min="0" data-max="10" data-inc="0.1" inputmode="decimal"></div>
                <div class="field"><span>Sampler <kbd>Alt+A</kbd></span><button type="button" data-field="sampler" data-cycle="samplers"></button></div>
                <div class="field"><span>Rescale <kbd>Alt+R</kbd></span><input data-field="rescale" data-num data-min="0" data-max="1" data-inc="0.02" inputmode="decimal"></div>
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
            <div class="settings go">
                <div class="field"><span>해상도</span><button type="button" data-field="size" data-cycle="sizes"></button></div>
                <div class="field"><span>장수</span><input data-field="count" data-num data-min="1" data-max="50" data-inc="1" inputmode="numeric"></div>
                <div class="field"><span>Seed</span><input data-field="seed" placeholder="무작위" inputmode="numeric" spellcheck="false"></div>
            </div>
            <button type="button" class="primary" data-generate>생산 <kbd>Enter</kbd></button>`,
    }
    const KEYS = [['Tab', '다음 칸'], ['Shift+Tab', '이전 칸'], ['Enter', '다음 단계'], ['Alt+숫자', '단계'], ['Alt+L', '고정'], ['Ctrl+S', '저장'], ['Ctrl+P', '프리셋'], ['Ctrl+O', '이미지'], ['Ctrl+Enter', '생산'], ['PgUp PgDn', '결과']]

    let state = blank()
    let mode = 'pair'
    let presets = []
    let presetId = null
    let results = []
    let current = -1
    let hooks = {}
    const pins = new Set()
    const queue = { jobs: [], done: 0, total: 0, running: false }
    let overlay = null

    const $ = (selector, root = document) => root.querySelector(selector)
    const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
    const clone = value => JSON.parse(JSON.stringify(value))
    const decimals = el => (el.dataset.inc.split('.')[1] ?? '').length
    const cut = (text, length = 56) => {
        const flat = text.trim().replace(/\s+/g, ' ')
        return flat.length > length ? `${flat.slice(0, length)}…` : flat
    }
    function pickParts(source) {
        return Object.fromEntries(Object.values(PARTS).flat().map(key => [key, clone(source[key])]))
    }
    const partOf = name => name?.startsWith('char.') ? 'chars' : Object.keys(PARTS).find(part => PARTS[part].includes(name)) ?? null
    const pinnedNames = () => Object.keys(PARTS).filter(part => pins.has(part)).map(part => PART_NAMES[part])
    /** Copies every part that is not pinned; pinned parts keep what is on screen. */
    const applyParts = (target, source) => {
        for (const [part, keys] of Object.entries(PARTS)) if (!pins.has(part)) for (const key of keys) target[key] = clone(source[key])
        return target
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
        if (el.tagName !== 'TEXTAREA' || el.offsetParent === null) return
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

    // ---- 요약, 고정, 프리셋 표시 --------------------------------------------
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
            go: `${state.size.split(' ')[0]} · ${state.count}장 · ${String(state.seed).trim() || '무작위'}`,
        }
    }
    const currentPreset = () => presets.find(preset => preset.id === presetId) ?? null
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
        for (const el of $$('[data-pin]')) {
            const on = pins.has(el.dataset.pin)
            el.toggleAttribute('data-on', on)
            el.textContent = on ? `${el.dataset.label ?? ''} 고정`.trim() : ''
        }
        for (const el of $$('[data-pins]')) {
            el.innerHTML = Object.keys(PARTS).map(part => `<span ${pins.has(part) ? 'data-on' : ''}>${PART_NAMES[part]}</span>`).join('')
        }
        for (const el of $$('[data-field]')) el.toggleAttribute('data-pinned', pins.has(partOf(el.dataset.field)))
        const preset = currentPreset()
        const dirty = Boolean(preset) && JSON.stringify(pickParts(state)) !== JSON.stringify(preset.parts)
        for (const el of $$('[data-preset]')) {
            el.textContent = preset ? `${preset.folder}/${preset.name}` : '새 프리셋'
            el.toggleAttribute('data-dirty', dirty || !preset)
        }
    }
    const syncAll = () => {
        buildCharacters()
        $$('[data-field]').filter(el => el.dataset.field && !el.dataset.part).forEach(paint)
        refresh()
    }
    const toast = message => {
        const el = $('#toast') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'toast' }))
        el.textContent = message
        el.dataset.show = ''
        clearTimeout(toast.timer)
        toast.timer = setTimeout(() => delete el.dataset.show, 2200)
    }
    const keptNote = () => pinnedNames().length ? ` · 고정 유지: ${pinnedNames().join(', ')}` : ''

    // ---- 결과와 생산 대기열 -------------------------------------------------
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
        const figures = Math.max(1, snapshot.characters.length)
        const people = /no humans/.test(snapshot.prompt) ? '' : Array.from({ length: figures }, (_, index) => {
            const x = Math.round(width * (index + 1) / (figures + 1))
            return `<g fill="hsl(${hue + 150 + index * 40} 30% 82%)" opacity=".82"><circle cx="${x}" cy="${Math.round(height * 0.38)}" r="${Math.round(width * 0.09)}"/><path d="M${x - width * 0.16} ${height} Q${x} ${height * 0.42} ${x + width * 0.16} ${height}Z"/></g>`
        }).join('')
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${hue} 32% 16%)"/>${blobs}${people}<text x="24" y="${height - 28}" font-family="monospace" font-size="30" fill="#fff" opacity=".6">seed ${seed}</text></svg>`
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
    }
    const imageOf = item => item.img ?? (item.img = fakeImage(item.seed, item.state))
    const metaOf = item => `${item.label ? `${item.label} · ` : ''}seed ${item.seed} · ${item.state.size.split(' ')[0]} · ${item.state.steps} · ${Number(item.state.guidance).toFixed(1)} · ${item.state.sampler}`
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
    const paintProgress = () => {
        const el = $('#progress') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'progress' }))
        el.innerHTML = queue.running ? `생산 ${queue.done}/${queue.total} <kbd>Esc</kbd> 멈춤` : ''
        el.toggleAttribute('data-show', queue.running)
    }
    const runQueue = () => {
        const job = queue.jobs.shift()
        if (!job) {
            const made = queue.done
            Object.assign(queue, { running: false, done: 0, total: 0 })
            delete document.body.dataset.busy
            paintProgress()
            if (made > 1) toast(`생산 끝 · ${made}장`)
            return
        }
        queue.running = true
        document.body.dataset.busy = String(queue.done)
        paintProgress()
        setTimeout(() => {
            if (!queue.running) return
            results.unshift({ id: `run-${Date.now()}-${queue.done}`, seed: job.seed, state: job.snapshot, label: job.label })
            queue.done++
            showResult(0)
            runQueue()
        }, queue.total > 3 ? 600 : 1500)
    }
    const enqueue = jobs => {
        queue.jobs.push(...jobs)
        queue.total += jobs.length
        if (!queue.running) runQueue(); else paintProgress()
    }
    const stopQueue = () => {
        if (!queue.running) return false
        const made = queue.done
        Object.assign(queue, { jobs: [], running: false, done: 0, total: 0 })
        delete document.body.dataset.busy
        paintProgress()
        toast(`멈췄어요 · ${made}장 만듦`)
        return true
    }
    const jobsFor = (snapshot, label) => {
        const typed = Number(String(state.seed).trim())
        return Array.from({ length: state.count }, (_, index) => ({
            snapshot: clone(snapshot), label,
            seed: typed ? typed + index : Math.floor(Math.random() * 4294967295),
        }))
    }
    const generate = () => {
        if (!state.prompt.trim()) { toast('프롬프트가 비어 있어요'); focusField($('[data-field="prompt"]')); return }
        if (currentStep()?.dataset.step === 'chars') pruneCharacters()
        enqueue(jobsFor(state))
    }
    /** Each chosen preset supplies its unpinned parts; pinned parts come from the screen. */
    const produce = chosen => {
        const jobs = chosen.flatMap(preset => jobsFor(applyParts(clone(state), preset.parts), preset.name))
        enqueue(jobs)
        toast(`${chosen.length}개 프리셋 × ${state.count}장 = ${jobs.length}장${keptNote()}`)
    }

    // ---- 프리셋 저장소 ------------------------------------------------------
    const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(presets)) } catch { /* 저장소를 못 쓰면 이번 실행 동안만 유지한다 */ } }
    const restore = () => {
        try { presets = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') ?? DEFAULT_PRESETS() } catch { presets = DEFAULT_PRESETS() }
    }
    const loadPreset = preset => {
        applyParts(state, preset.parts)
        presetId = preset.id
        syncAll()
        enterStep(steps()[0])
        toast(`불러옴 · ${preset.folder}/${preset.name}${keptNote()}`)
    }
    const savePreset = (folder, name) => {
        const id = `${folder}/${name}`
        const parts = pickParts(state)
        const existing = presets.find(preset => preset.id === id)
        if (existing) existing.parts = parts; else presets.push({ id, folder, name, parts })
        presetId = id
        persist()
        refresh()
        toast(`저장 · ${id}`)
    }
    const loadImage = item => {
        applyParts(state, item.state)
        state.seed = String(item.seed)
        presetId = null
        if (!results.includes(item)) results.unshift(item)
        current = results.indexOf(item)
        syncAll()
        renderResults()
        enterStep(steps()[0])
        toast(`이미지 설정을 불러왔어요${keptNote()}`)
    }

    // ---- 겹쳐 뜨는 창: 이미지 고르개, 프리셋 고르개, 이름 입력 ---------------
    const closeOverlay = () => {
        if (!overlay) return
        overlay.el.remove()
        const back = overlay.back
        overlay = null
        back?.focus()
    }
    const mountOverlay = (className, html) => {
        const el = document.createElement('div')
        el.className = `overlay ${className}`
        el.innerHTML = html
        el.addEventListener('mousedown', event => { if (event.target === el) closeOverlay() })
        overlay = { el, back: document.activeElement }
        document.body.append(el)
        return el
    }
    const openImagePicker = () => {
        const samples = presets.slice(0, 3).map((preset, index) => sampleImage([418203377, 90817245, 733001954][index], preset))
        const items = [...results, ...samples]
        const el = mountOverlay('picker', `<div class="panel" tabindex="0"><p class="panel-title">이미지 불러오기</p><div class="picker-grid">${
            items.map((item, index) => `<button type="button" tabindex="-1" data-index="${index}"><img src="${imageOf(item)}" alt=""><span>${cut(item.state.prompt, 46)}</span></button>`).join('')
        }</div><p class="panel-foot"><span><kbd>← → ↑ ↓</kbd>고르기</span><span><kbd>Enter</kbd>불러오기</span><span><kbd>Esc</kbd>닫기</span></p></div>`)
        let index = Math.max(0, current)
        const mark = () => $$('[data-index]', el).forEach((button, position) => {
            button.toggleAttribute('data-current', position === index)
            if (position === index) button.scrollIntoView({ block: 'nearest' })
        })
        const panel = $('.panel', el)
        panel.addEventListener('keydown', event => {
            event.stopPropagation()
            const columns = Math.max(1, Math.floor($('.picker-grid', el).clientWidth / 176))
            const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key]
            if (step) index = Math.max(0, Math.min(items.length - 1, index + step))
            else if (event.key === 'Enter') { closeOverlay(); loadImage(items[index]) }
            else if (event.key === 'Escape') closeOverlay()
            event.preventDefault()
            if (overlay) mark()
        })
        el.addEventListener('click', event => {
            const button = event.target.closest('[data-index]')
            if (button) { closeOverlay(); loadImage(items[+button.dataset.index]) }
        })
        mark()
        panel.focus()
    }
    const openPresetFinder = () => {
        const el = mountOverlay('finder', `<div class="panel">
            <input class="finder-search" placeholder="프리셋 찾기" spellcheck="false">
            <div class="finder-body"><div class="finder-folders"></div><div class="finder-list"></div></div>
            <p class="finder-note"></p>
            <p class="panel-foot"><span><kbd>↑ ↓</kbd>고르기</span><span><kbd>Tab</kbd>폴더</span><span><kbd>Enter</kbd>불러오기</span><span><kbd>Shift+↑↓</kbd>여러 개</span><span><kbd>Ctrl+A</kbd>전부</span><span><kbd>Ctrl+Enter</kbd>생산</span><span><kbd>Esc</kbd>닫기</span></p></div>`)
        const view = { query: '', folder: null, index: 0, marks: new Set() }
        const folders = () => [null, ...new Set(presets.map(preset => preset.folder))]
        const visible = () => presets.filter(preset => (!view.folder || preset.folder === view.folder)
            && preset.id.toLowerCase().includes(view.query.trim().toLowerCase()))
        const render = () => {
            const list = visible()
            view.index = Math.max(0, Math.min(list.length - 1, view.index))
            $('.finder-folders', el).innerHTML = folders().map(folder =>
                `<span ${folder === view.folder ? 'data-current' : ''}>${folder ?? '전체'}<i>${presets.filter(preset => !folder || preset.folder === folder).length}</i></span>`).join('')
            $('.finder-list', el).innerHTML = list.length ? list.map((preset, index) =>
                `<div class="finder-row" data-index="${index}" ${index === view.index ? 'data-current' : ''} ${view.marks.has(preset.id) ? 'data-marked' : ''}>
                    <b>${preset.folder}/${preset.name}</b><span>${cut(preset.parts.prompt, 60)}</span></div>`).join('') : '<p class="none">맞는 프리셋이 없어요</p>'
            $('[data-current]', $('.finder-list', el))?.scrollIntoView({ block: 'nearest' })
            const chosen = view.marks.size || (list.length ? 1 : 0)
            $('.finder-note', el).textContent = `고정: ${pinnedNames().join(', ') || '없음'} · 생산하면 ${chosen}개 × ${state.count}장 = ${chosen * state.count}장`
        }
        const input = $('.finder-search', el)
        input.addEventListener('input', () => { view.query = input.value; view.index = 0; render() })
        input.addEventListener('keydown', event => {
            event.stopPropagation()
            if (event.isComposing || event.keyCode === 229) return
            const list = visible()
            const control = event.ctrlKey || event.metaKey
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const preset = list[view.index]
                if (event.shiftKey && preset) view.marks.has(preset.id) ? view.marks.delete(preset.id) : view.marks.add(preset.id)
                view.index += event.key === 'ArrowDown' ? 1 : -1
            } else if (event.key === 'Tab') {
                event.preventDefault()
                const all = folders()
                view.folder = all[(all.indexOf(view.folder) + (event.shiftKey ? -1 : 1) + all.length) % all.length]
                view.index = 0
            } else if (control && event.code === 'KeyA') {
                event.preventDefault()
                const everyMarked = list.length > 0 && list.every(preset => view.marks.has(preset.id))
                for (const preset of list) everyMarked ? view.marks.delete(preset.id) : view.marks.add(preset.id)
            } else if (event.key === 'Enter') {
                event.preventDefault()
                if (!list.length) return
                const chosen = view.marks.size ? presets.filter(preset => view.marks.has(preset.id)) : [list[view.index]]
                closeOverlay()
                if (control) produce(chosen); else loadPreset(list[view.index])
                return
            } else if (event.key === 'Escape') { closeOverlay(); return } else return
            render()
        })
        el.addEventListener('click', event => {
            const row = event.target.closest('.finder-row')
            if (row) { const preset = visible()[+row.dataset.index]; closeOverlay(); loadPreset(preset) }
        })
        render()
        input.focus()
    }
    const openNameBar = () => {
        const preset = currentPreset()
        const el = mountOverlay('namebar', `<div class="panel"><input class="finder-search" placeholder="폴더/이름" spellcheck="false">
            <p class="panel-foot"><span><kbd>Enter</kbd>저장</span><span><kbd>Esc</kbd>취소</span></p></div>`)
        const input = $('input', el)
        input.value = `${preset?.folder ?? presets.at(-1)?.folder ?? '미분류'}/`
        input.addEventListener('keydown', event => {
            event.stopPropagation()
            if (event.isComposing || event.keyCode === 229) return
            if (event.key === 'Escape') { closeOverlay(); return }
            if (event.key !== 'Enter') return
            event.preventDefault()
            const text = input.value.trim()
            const slash = text.indexOf('/')
            const folder = slash > 0 ? text.slice(0, slash).trim() : '미분류'
            const name = (slash >= 0 ? text.slice(slash + 1) : text).trim()
            if (!name) return
            closeOverlay()
            savePreset(folder, name)
        })
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
    }

    // ---- 키 -----------------------------------------------------------------
    const adjust = (el, direction, big) => {
        if (el.hasAttribute('data-num')) {
            const step = Number(el.dataset.inc) * (big ? 5 : 1)
            const value = Math.max(Number(el.dataset.min), Math.min(Number(el.dataset.max), (Number(read(el.dataset.field)) || 0) + direction * step))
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
    const togglePin = field => {
        const part = partOf(field?.dataset.field)
        if (!part) { toast('이 칸은 고정 대상이 아니에요'); return }
        pins.has(part) ? pins.delete(part) : pins.add(part)
        refresh()
        toast(`${PART_NAMES[part]} ${pins.has(part) ? '고정' : '고정 해제'}`)
    }
    document.addEventListener('keydown', event => {
        if (overlay) return
        if (event.isComposing || event.keyCode === 229) return
        const el = document.activeElement
        const field = el?.matches?.('[data-field], [data-generate]') ? el : null
        const control = event.ctrlKey || event.metaKey
        if (control && event.code === 'KeyO') { event.preventDefault(); openImagePicker(); return }
        if (control && event.code === 'KeyP') { event.preventDefault(); openPresetFinder(); return }
        if (control && event.code === 'KeyS') {
            event.preventDefault()
            const preset = currentPreset()
            if (preset && !event.shiftKey) savePreset(preset.folder, preset.name); else openNameBar()
            return
        }
        if (event.key === 'Enter' && control) { event.preventDefault(); generate(); return }
        if (event.key === 'Escape' && stopQueue()) { event.preventDefault(); return }
        if (event.key === 'PageUp' || event.key === 'PageDown') { event.preventDefault(); showResult(current + (event.key === 'PageDown' ? 1 : -1)); return }
        if (event.altKey && /^Digit[1-9]$/.test(event.code)) {
            event.preventDefault()
            const step = steps()[+event.code.slice(5) - 1]
            if (step && !enterStep(step)) setStep(step)
            return
        }
        if (event.altKey && event.code === 'KeyL') { event.preventDefault(); togglePin(field); return }
        if (event.altKey && ACCESS[event.code]) { event.preventDefault(); focusField($(`[data-field="${ACCESS[event.code]}"]`)); return }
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
            if (field === edge) { event.preventDefault(); moveStep(stepOf(field), event.shiftKey ? -1 : 1, event.shiftKey ? 'last' : 'first') }
            return
        }
        const arrow = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key]
        if (arrow && field.matches('[data-num], [data-cycle]')) {
            event.preventDefault()
            adjust(field, arrow, event.shiftKey)
            return
        }
        if (arrow && field.matches('[data-toggle]') && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            const toggles = $$('[data-toggle]', stepOf(field))
            toggles[Math.max(0, Math.min(toggles.length - 1, toggles.indexOf(field) - arrow))].focus()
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
            let value = Number(el.value)
            if (el.value.trim() !== '' && Number.isFinite(value)) {
                // 65 → 0.65, 55 → 5.5: 범위를 넘는 정수는 소수로 읽어 누르는 횟수를 줄인다.
                if (!el.value.includes('.')) while (value > Number(el.dataset.max)) value /= 10
                write(el.dataset.field, value)
            }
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
        const el = event.target
        if (!el.matches?.('[data-field], [data-generate]')) return
        setStep(stepOf(el))
        if (el.matches('[data-num]')) el.select()
    })
    document.addEventListener('click', event => {
        if (overlay) return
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
        loadImage({ ...sampleImage(418203377, presets[0]), id: `paste-${Date.now()}`, img: URL.createObjectURL(file) })
    })

    window.NaiDraft = {
        init(options = {}) {
            mode = options.mode ?? 'pair'
            hooks = options
            restore()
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
