// 초안들이 함께 쓰는 조작 엔진이다. 생성은 흉내만 낸다(실제 NovelAI 호출 없음).
// 개체: 글로벌 베이스(모든 씬 앞에 붙는다), 프리셋(프롬프트 조각), 캐릭터, 씬(프리셋·캐릭터 연결 + 파라미터 값).
(() => {
    const SAMPLERS = ['Euler Ancestral', 'Euler', 'DPM++ 2S Ancestral', 'DPM++ 2M', 'DPM++ 2M SDE', 'DPM++ SDE']
    const SIZES = ['832×1216 세로', '1216×832 가로', '1024×1024 정사각']
    const LISTS = { samplers: SAMPLERS, sizes: SIZES }
    // 파트마다 "공통(모든 씬)"과 "이 씬만"을 오간다.
    const PARTS = {
        settings: ['steps', 'guidance', 'sampler', 'rescale'],
        refs: ['precise', 'preciseStrength', 'vibe', 'vibeStrength', 'i2i', 'i2iStrength'],
        size: ['size'],
    }
    const PART_NAMES = { settings: '세팅', refs: '레퍼런스', size: '해상도' }
    const STORE_KEY = 'nai-blue-draft-scenes-v4'
    // 글자 없이도 뜻이 통하는 것만 아이콘으로 둔다. 앱의 고유 낱말(씬, 프리셋, 대기열)은 글자로 남긴다.
    const ICONS = {
        grid: '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/>',
        list: '<path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.6 4h.4M2.6 8h.4M2.6 12h.4"/>',
        folder: '<path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
        gear: '<circle cx="8" cy="8" r="4.2"/><circle cx="8" cy="8" r="1.5"/><path stroke-width="2.2" stroke-linecap="butt" d="M8 1.6v2.2M8 12.2v2.2M1.6 8h2.2M12.2 8h2.2M3.47 3.47l1.56 1.56M10.97 10.97l1.56 1.56M12.53 3.47l-1.56 1.56M5.03 10.97l-1.56 1.56"/>',
        play: '<path fill="currentColor" stroke="none" d="M4.5 2.8v10.4L13 8z"/>',
        stop: '<rect fill="currentColor" stroke="none" x="3.5" y="3.5" width="9" height="9" rx="1.2"/>',
        noimage: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="5.6" cy="6.5" r="1"/><path d="M2.5 11.5l3.2-3 2.3 2 2.2-2.3 3.3 3.3"/>',
        portrait: '<rect x="4.5" y="2" width="7" height="12" rx="1"/>',
        landscape: '<rect x="2" y="4.5" width="12" height="7" rx="1"/>',
        square: '<rect x="3" y="3" width="10" height="10" rx="1"/>',
        plus: '<path d="M8 3v10M3 8h10"/>',
        swap: '<path d="M3 5.5h10l-2.5-2.5M13 10.5H3l2.5 2.5"/>',
    }
    /** `label` makes the icon speak for itself to screen readers and on hover; without it the icon is decoration. */
    const icon = (name, label) => `<svg class="icon" viewBox="0 0 16 16" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${label ? `<title>${label}</title>` : ''}${ICONS[name]}</svg>`
    const SIZE_ICONS = { 세로: 'portrait', 가로: 'landscape', 정사각: 'square' }
    const sizeLabel = value => {
        const [dims, shape] = String(value).split(' ')
        return `${SIZE_ICONS[shape] ? icon(SIZE_ICONS[shape], shape) : ''}${dims}`
    }
    const params = (patch = {}) => ({
        steps: 28, guidance: 5, sampler: SAMPLERS[0], rescale: 0,
        precise: false, preciseStrength: 0.6, vibe: false, vibeStrength: 0.6, i2i: false, i2iStrength: 0.7,
        size: SIZES[0], ...patch,
    })
    const DEFAULT = () => ({
        base: 'masterpiece, very aesthetic, absurdres',
        uc: 'lowres, bad anatomy, bad hands, text, watermark, jpeg artifacts',
        shared: params(), pins: ['settings', 'refs'], count: 1, seed: '', sceneId: 'scene-1', folder: '인물',
        presets: [
            { id: 'p-water', folder: '그림체', name: '수채화', prompt: 'watercolor, soft edges, paper texture, pastel colors', uc: '' },
            { id: 'p-cel', folder: '그림체', name: '셀화', prompt: 'anime coloring, cel shading, clean lineart', uc: '3d, realistic' },
            { id: 'p-oil', folder: '그림체', name: '유화', prompt: 'oil painting, thick brush strokes, dramatic lighting', uc: '' },
            { id: 'p-upper', folder: '구도', name: '상반신', prompt: 'upper body, looking at viewer', uc: '' },
            { id: 'p-full', folder: '구도', name: '전신', prompt: 'full body, dynamic angle', uc: 'cropped' },
        ],
        characters: [
            { id: 'c-silver', name: '은발 소녀', prompt: 'girl, silver hair, long hair, blue eyes, white dress', uc: 'hat' },
            { id: 'c-black', name: '단발 소녀', prompt: 'girl, black hair, short hair, red scarf, school uniform', uc: 'long hair' },
            { id: 'c-blonde', name: '트윈테일', prompt: 'girl, blonde hair, twin tails, green eyes, apron', uc: '' },
            { id: 'c-knight', name: '백발 검사', prompt: 'boy, white hair, armor, holding sword, scar on face', uc: 'helmet' },
        ],
        scenes: [
            { id: 'scene-1', folder: '인물', name: '창가 독서', prompt: 'sitting by window, reading book, morning light', presetIds: ['p-water', 'p-upper'], characterIds: ['c-silver'], own: params() },
            { id: 'scene-2', folder: '인물', name: '카페', prompt: 'cafe interior, table, cake, warm lighting, smile', presetIds: ['p-cel', 'p-upper'], characterIds: ['c-black', 'c-blonde'], own: params({ size: SIZES[1] }) },
            { id: 'scene-3', folder: '인물', name: '옥상', prompt: 'school rooftop, wind, cloudy sky', presetIds: ['p-cel', 'p-full'], characterIds: ['c-black'], own: params() },
            { id: 'scene-4', folder: '액션', name: '전장', prompt: 'battlefield, dust, dynamic pose', presetIds: ['p-oil', 'p-full'], characterIds: ['c-knight'], own: params({ size: SIZES[1] }) },
            { id: 'scene-5', folder: '액션', name: '결투', prompt: 'duel, crossed swords, sparks, night', presetIds: ['p-cel', 'p-full'], characterIds: ['c-knight', 'c-black'], own: params({ size: SIZES[1] }) },
            { id: 'scene-6', folder: '풍경', name: '절벽 등대', prompt: 'no humans, lighthouse on cliff, sunset, calm sea', presetIds: ['p-water'], characterIds: [], own: params({ size: SIZES[2] }) },
            { id: 'scene-7', folder: '풍경', name: '비 오는 골목', prompt: 'no humans, narrow alley, rain, neon signs, reflections, night', presetIds: ['p-oil'], characterIds: [], own: params() },
        ],
    })

    // 블록마다 구석에 적는 키. 어디서든 누르면 그 블록으로 간다. 숫자는 단계(Alt+숫자)가 쓰므로 왼손 아랫줄의 나란한 네 글자를 쓴다.
    const ZONES = [['gallery', '갤러리', 'Z'], ['board', '조합', 'X'], ['editor', '편집', 'C'], ['tray', '대기열', 'V']]
    const zoneKey = name => `<kbd class="zone-key" data-zone-key="${name}">Alt+${ZONES.find(([key]) => key === name)[2]}</kbd>`
    const settingsRow = `
        <div class="settings">
            <div class="field"><span>Steps</span><input data-field="steps" data-num data-min="1" data-max="50" data-inc="1" inputmode="decimal"></div>
            <div class="field"><span>Guidance</span><input data-field="guidance" data-num data-min="0" data-max="10" data-inc="0.1" inputmode="decimal"></div>
            <div class="field"><span>Sampler</span><button type="button" data-field="sampler" data-cycle="samplers"></button></div>
            <div class="field"><span>Rescale</span><input data-field="rescale" data-num data-min="0" data-max="1" data-inc="0.02" inputmode="decimal"></div>
        </div>`
    const BODIES = {
        prompt: `
            <div class="field"><span>글로벌 베이스 <em class="scope">모든 씬</em></span><textarea data-field="base" rows="2" spellcheck="false"></textarea></div>
            <div class="field"><span>프리셋 <em class="scope">이 씬에 연결</em></span><div class="linked" data-linked="presets"></div></div>
            <div class="field"><span>씬 프롬프트<button type="button" tabindex="-1" class="act" data-act="save-preset">프리셋으로 저장<kbd>Ctrl+S</kbd></button></span><textarea data-field="scene" data-primary rows="3" placeholder="이 씬에만 붙는 프롬프트" spellcheck="false"></textarea></div>
            <div class="part-head"><span>세팅</span><button type="button" tabindex="-1" class="pin" data-pin="settings"></button></div>
            ${settingsRow}
            <div class="field"><span>최종 프롬프트</span><p class="final" data-final="prompt"></p></div>`,
        uc: `
            <div class="field"><span>글로벌 UC <em class="scope">모든 씬</em></span><textarea data-field="uc" data-primary rows="3" spellcheck="false"></textarea></div>
            <div class="field"><span>최종 UC</span><p class="final" data-final="uc"></p></div>`,
        chars: '<div class="chars" data-characters="CHARS"></div>',
        charuc: '<div class="chars" data-characters="uc"></div>',
        refs: '<div class="part-head"><span>레퍼런스</span><button type="button" tabindex="-1" class="pin" data-pin="refs"></button></div>' + ['precise:Precise Reference', 'vibe:Vibe', 'i2i:i2i'].map(entry => {
            const [key, name] = entry.split(':')
            return `<div class="ref"><button type="button" data-field="${key}" data-toggle>${name}</button>
                <div class="field"><span>강도</span><input data-field="${key}Strength" data-num data-min="0" data-max="1" data-inc="0.05" inputmode="decimal"></div></div>`
        }).join(''),
        go: `
            <div class="part-head"><span>해상도</span><button type="button" tabindex="-1" class="pin" data-pin="size"></button></div>
            <div class="settings go">
                <div class="field"><span>해상도</span><button type="button" data-field="size" data-cycle="sizes"></button></div>
                <div class="field"><span>장수</span><input data-field="count" data-num data-min="1" data-max="50" data-inc="1" inputmode="numeric"></div>
                <div class="field"><span>Seed</span><input data-field="seed" placeholder="무작위" inputmode="numeric" spellcheck="false"></div>
            </div>
            <button type="button" class="primary" data-generate>이 씬 생산 <kbd>Enter</kbd></button>`,
    }
    // 안내 줄에는 지금 블록에서만 쓰는 키를 적는다. 화면의 제자리에 붙은 키(V, Ctrl+Enter, Alt+N, PgUp·PgDn 등)는 여기서 뺀다.
    const KEYS = {
        gallery: [[['← → ↑ ↓'], '고르기'], [['Enter'], '열기'], [['Space'], '대기열에 올리기·내리기'], [['Shift+방향키'], '이어서 올리기'], [['Ctrl+A'], '폴더 전부'], [['F2'], '이름']],
        board: [[['1', 'a', 'A'], '배지 글자로 고르기·잇기'], [['Tab', 'Shift+Tab'], '다음·이전 열'], [['Space'], '씬을 대기열에 올리기'], [['Enter'], '편집으로'], [['F2'], '고치기'], [['Esc'], '닫기']],
        editor: [[['Tab', 'Shift+Tab'], '다음·이전 칸'], [['Enter'], '다음 단계'], [['Alt+숫자'], '단계로 바로'], [['Esc'], '닫기']],
        tray: [[['← →'], '항목'], [['↑ ↓'], '장수'], [['Shift+← →'], '순서'], [['Delete'], '빼기'], [['Esc'], '나가기']],
    }

    let db = DEFAULT()
    let mode = 'pair'
    let results = []
    let sceneShot = 0
    let hooks = {}
    const board = { col: 1, index: [0, 0, 0] }
    const queue = { items: [], running: false, cursor: 0, timer: 0 }
    const PAGES = [['images', '이미지'], ['presets', '프리셋'], ['characters', '캐릭터'], ['tools', '스마트 툴'], ['stylelab', '그림체 연구소'], ['data', '데이터'], ['settings', '설정', 'gear']]
    let page = 'images'
    let overlay = null

    const $ = (selector, root = document) => root.querySelector(selector)
    const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
    const clone = value => JSON.parse(JSON.stringify(value))
    const esc = text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
    const decimals = el => (el.dataset.inc.split('.')[1] ?? '').length
    const cut = (text, length = 56) => {
        const flat = text.trim().replace(/\s+/g, ' ')
        return flat.length > length ? `${flat.slice(0, length)}…` : flat
    }
    const uid = prefix => `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
    const partOf = name => Object.keys(PARTS).find(part => PARTS[part].includes(name)) ?? null
    const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(db)) } catch { /* 저장소를 못 쓰면 이번 실행 동안만 유지한다 */ } }
    const restore = () => { try { db = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') ?? DEFAULT() } catch { db = DEFAULT() } }

    // ---- 개체 읽기 ----------------------------------------------------------
    const scene = () => db.scenes.find(entry => entry.id === db.sceneId) ?? db.scenes[0]
    const presetList = () => {
        const folders = [...new Set(db.presets.map(preset => preset.folder))]
        return [...db.presets].sort((a, b) => folders.indexOf(a.folder) - folders.indexOf(b.folder))
    }
    const presetsOf = entry => entry.presetIds.map(id => db.presets.find(preset => preset.id === id)).filter(Boolean)
    const charactersOf = entry => entry.characterIds.map(id => db.characters.find(character => character.id === id)).filter(Boolean)
    const holder = (entry, name) => db.pins.includes(partOf(name)) ? db.shared : entry.own
    const join = pieces => pieces.map(piece => piece.trim().replace(/,\s*$/, '')).filter(Boolean).join(', ')
    /** One scene resolves to one fixed set of generation values; prompts are joined base → presets → scene. */
    const resolve = entry => {
        const linked = presetsOf(entry)
        const values = Object.fromEntries(Object.values(PARTS).flat().map(name => [name, holder(entry, name)[name]]))
        return {
            sceneId: entry.id,
            prompt: join([db.base, ...linked.map(preset => preset.prompt), entry.prompt]),
            uc: join([db.uc, ...linked.map(preset => preset.uc)]),
            characters: clone(charactersOf(entry)),
            ...values,
        }
    }
    const read = name => {
        const [head, index, key] = name.split('.')
        if (head === 'char') return charactersOf(scene())[+index]?.[key] ?? ''
        if (name === 'base' || name === 'uc' || name === 'count' || name === 'seed') return db[name]
        if (name === 'scene') return scene().prompt
        return holder(scene(), name)[name]
    }
    const write = (name, value) => {
        const [head, index, key] = name.split('.')
        if (head === 'char') { const character = charactersOf(scene())[+index]; if (character) character[key] = value }
        else if (name === 'base' || name === 'uc' || name === 'count' || name === 'seed') db[name] = value
        else if (name === 'scene') scene().prompt = value
        else holder(scene(), name)[name] = value
        persist()
    }
    const grow = el => {
        if (el.tagName !== 'TEXTAREA' || el.offsetParent === null) return
        el.style.height = 'auto'
        el.style.height = `${el.scrollHeight + 2}px`
    }
    const paint = el => {
        const value = read(el.dataset.field)
        if (el.hasAttribute('data-toggle')) el.setAttribute('aria-pressed', String(Boolean(value)))
        else if (el.dataset.cycle === 'sizes') el.innerHTML = sizeLabel(value)
        else if (el.hasAttribute('data-cycle')) el.textContent = value
        else if (el.hasAttribute('data-num')) el.value = Number(value).toFixed(decimals(el))
        else { el.value = value; grow(el) }
    }

    // ---- 캐릭터 줄 ----------------------------------------------------------
    const characterCount = () => charactersOf(scene()).length
    const labelRow = row => {
        const index = +row.dataset.index
        const character = charactersOf(scene())[index]
        $('.char-no', row).textContent = character?.name ?? '새 캐릭터'
        const prompt = $('textarea[data-part="prompt"]', row)
        const uc = $('textarea[data-part="uc"]', row)
        if (prompt) { prompt.dataset.field = `char.${index}.prompt`; prompt.placeholder = '캐릭터 프롬프트' }
        if (uc) { uc.dataset.field = `char.${index}.uc`; uc.placeholder = '캐릭터 UC' }
        row.classList.toggle('ghost', index >= characterCount())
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
                for (let index = 0; index < characterCount(); index++) box.append(charRow(index, ['uc']))
                if (!characterCount()) box.innerHTML = '<p class="none">캐릭터 없음</p>'
                continue
            }
            const parts = kind === 'pair' ? ['prompt', 'uc'] : ['prompt']
            for (let index = 0; index <= characterCount(); index++) box.append(charRow(index, parts))
        }
        $$('[data-characters] textarea').forEach(grow)
    }
    const unlinkCharacter = id => {
        scene().characterIds = scene().characterIds.filter(entry => entry !== id)
        const character = db.characters.find(entry => entry.id === id)
        // 내용 없이 만들어지기만 한 캐릭터는 라이브러리에도 남기지 않는다.
        if (character && !character.prompt.trim() && !db.scenes.some(entry => entry.characterIds.includes(id))) db.characters = db.characters.filter(entry => entry.id !== id)
    }
    const pruneCharacters = () => {
        const empty = charactersOf(scene()).filter(character => !character.prompt.trim())
        if (!empty.length) return
        empty.forEach(character => unlinkCharacter(character.id))
        buildCharacters()
        renderBoard()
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
        focusField(edge === 'first' ? fields.find(field => field.hasAttribute('data-primary')) ?? fields[0] : fields[fields.length - 1])
        return true
    }
    const moveStep = (from, direction, edge = 'first') => {
        const all = steps()
        for (let index = all.indexOf(from) + direction; index >= 0 && index < all.length; index += direction) {
            if (all[index].dataset.step === 'charuc' && !characterCount()) continue
            if (enterStep(all[index], edge)) return true
        }
        return false
    }
    const forward = from => { if (!moveStep(from, 1)) generate() }

    // ---- 늘 보이는 표시: 요약, 최종 프롬프트, 씬 줄 --------------------------
    const summaries = () => {
        const entry = scene()
        const value = name => holder(entry, name)[name]
        const refs = [['precise', 'Precise'], ['vibe', 'Vibe'], ['i2i', 'i2i']]
            .filter(([key]) => value(key)).map(([key, name]) => `${name} ${Number(value(`${key}Strength`)).toFixed(2)}`)
        const characters = charactersOf(entry)
        const names = presetsOf(entry).map(preset => preset.name)
        return {
            prompt: cut([...names.map(name => `[${name}]`), entry.prompt].join(' ')),
            settings: `${value('steps')} · ${Number(value('guidance')).toFixed(1)} · ${value('sampler')} · ${Number(value('rescale')).toFixed(2)}`,
            uc: cut(db.uc),
            chars: characters.map(character => character.name).join(', '),
            charuc: characters.filter(character => character.uc.trim()).length ? `${characters.filter(character => character.uc.trim()).length}명` : '',
            refs: refs.join(' · '),
            go: `${String(value('size')).split(' ')[0]} · ${db.count}장 · ${String(db.seed).trim() || '무작위'}`,
        }
    }
    const refresh = () => {
        const entry = scene()
        const linked = presetsOf(entry)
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
            const on = db.pins.includes(el.dataset.pin)
            el.innerHTML = `<i ${on ? 'data-current' : ''}>공통</i><i ${on ? '' : 'data-current'}>이 씬만</i>${icon('swap')}<kbd>Alt+L</kbd>`
        }
        for (const el of $$('[data-linked="presets"]')) {
            el.innerHTML = linked.length ? linked.map(preset => `<span>${esc(preset.folder)}/${esc(preset.name)}</span>`).join('') : '<span class="none">연결한 프리셋 없음</span>'
        }
        for (const el of $$('[data-final="prompt"]')) {
            el.innerHTML = [
                db.base.trim() && `<span class="seg base" title="글로벌 베이스">${esc(db.base.trim())}</span>`,
                ...linked.filter(preset => preset.prompt.trim()).map(preset => `<span class="seg preset" title="프리셋 ${esc(preset.name)}"><b>${esc(preset.name)}</b>${esc(preset.prompt.trim())}</span>`),
                entry.prompt.trim() && `<span class="seg scene" title="씬 프롬프트">${esc(entry.prompt.trim())}</span>`,
            ].filter(Boolean).join('') || '<span class="none">비어 있음</span>'
        }
        for (const el of $$('[data-final="uc"]')) {
            el.innerHTML = [
                db.uc.trim() && `<span class="seg base" title="글로벌 UC">${esc(db.uc.trim())}</span>`,
                ...linked.filter(preset => preset.uc.trim()).map(preset => `<span class="seg preset" title="프리셋 ${esc(preset.name)}"><b>${esc(preset.name)}</b>${esc(preset.uc.trim())}</span>`),
            ].filter(Boolean).join('') || '<span class="none">비어 있음</span>'
        }
        for (const el of $$('[data-scene-name]')) el.textContent = entry.name
        for (const el of $$('[data-scene-tabs]')) {
            el.innerHTML = db.scenes.map((item, index) =>
                `<button type="button" tabindex="-1" data-scene="${item.id}" ${item.id === entry.id ? 'data-current' : ''} ${queuedItem(item.id) ? 'data-marked' : ''}><i>${index + 1}</i>${esc(item.name)}</button>`).join('')
            $('[data-current]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        for (const el of $$('[data-links]')) {
            el.innerHTML = `${zoneKey('board')}<span class="links-label">프리셋</span>${linked.map(preset => `<span class="chip">${esc(preset.name)}</span>`).join('') || '<span class="none">없음</span>'}
                <span class="links-label">캐릭터</span>${charactersOf(entry).map(character => `<span class="chip">${esc(character.name)}</span>`).join('') || '<span class="none">없음</span>'}`
        }
    }
    const syncAll = () => {
        buildCharacters()
        $$('[data-field]').filter(el => el.dataset.field && !el.dataset.part).forEach(paint)
        refresh()
        renderQueue()
    }
    const zoneOf = el => el === trayEl() ? 'tray' : boardEl()?.contains(el) ? 'board' : popupEl()?.contains(el) ? 'editor' : 'gallery'
    /** One legend for the whole window: it follows the focused block, and the block's corner badge lights up. */
    const renderKeys = () => {
        const name = zoneOf(document.activeElement)
        const keys = name === 'gallery' && popupOpen() ? [...KEYS.gallery, [['Esc'], '시트 닫기']] : KEYS[name]
        const state = `${name}${keys.length}`
        if (renderKeys.state === state) return
        renderKeys.state = state
        document.body.dataset.zone = name
        const title = ZONES.find(([key]) => key === name)[1]
        for (const el of $$('[data-keys]')) {
            el.innerHTML = `<b>${title}</b>` + keys.map(([keys, label]) => `<span>${keys.map(key => `<kbd>${key}</kbd>`).join('')}${label}</span>`).join('')
        }
    }
    const toast = message => {
        const el = $('#toast') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'toast' }))
        el.textContent = message
        el.dataset.show = ''
        clearTimeout(toast.timer)
        toast.timer = setTimeout(() => delete el.dataset.show, 2200)
    }
    const selectScene = id => {
        if (currentStep()?.dataset.step === 'chars') pruneCharacters()
        db.sceneId = id
        db.folder = scene().folder
        board.index[1] = Math.max(0, folderScenes().findIndex(entry => entry.id === id))
        sceneShot = 0
        persist()
        syncAll()
        renderResults()
        renderGallery()
    }

    // ---- 연결 보드 ----------------------------------------------------------
    const boardEl = () => $('[data-board]')
    const folderScenes = () => db.scenes.filter(entry => entry.folder === db.folder)
    const boardLists = () => [presetList(), folderScenes(), db.characters]
    const boardFocused = () => boardEl()?.contains(document.activeElement) ?? false
    const drawLines = () => {
        const el = boardEl()
        const svg = el && $('.board-lines', el)
        if (!svg || el.offsetParent === null) return
        const frame = el.getBoundingClientRect()
        svg.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`)
        const point = (item, side) => {
            const rect = item.getBoundingClientRect()
            return [side === 'left' ? rect.left - frame.left : rect.right - frame.left, rect.top - frame.top + rect.height / 2]
        }
        const item = (kind, id) => $(`.board-item[data-kind="${kind}"][data-id="${id}"]`, el)
        const curve = (from, to, on) => {
            const bend = (to[0] - from[0]) / 2
            return `<path ${on ? 'data-on' : ''} d="M${from[0]} ${from[1]} C${from[0] + bend} ${from[1]} ${to[0] - bend} ${to[1]} ${to[0]} ${to[1]}"/>`
        }
        const paths = []
        for (const entry of folderScenes()) {
            const node = item('scene', entry.id)
            if (!node) continue
            const on = entry.id === db.sceneId
            for (const id of entry.presetIds) { const other = item('preset', id); if (other) paths.push([on, curve(point(other, 'right'), point(node, 'left'), on)]) }
            for (const id of entry.characterIds) { const other = item('character', id); if (other) paths.push([on, curve(point(node, 'right'), point(other, 'left'), on)]) }
        }
        // 지금 씬의 선을 맨 위에 그린다.
        svg.innerHTML = paths.sort((a, b) => a[0] - b[0]).map(pair => pair[1]).join('')
    }
    function renderBoard() {
        const el = boardEl()
        if (!el) return
        const [presets, scenes, characters] = boardLists()
        const entry = scene()
        board.index = board.index.map((value, col) => Math.max(0, Math.min(boardLists()[col].length - 1, value)))
        const focused = boardFocused()
        const cursor = (col, index) => focused && board.col === col && board.index[col] === index ? 'data-cursor' : ''
        let folder = null
        const presetRows = presets.map((preset, index) => {
            const head = preset.folder !== folder ? `<p class="board-folder">${esc(folder = preset.folder)}</p>` : ''
            return `${head}<div class="board-item" data-kind="preset" data-id="${preset.id}" data-index="${index}" ${entry.presetIds.includes(preset.id) ? 'data-linked' : ''} ${cursor(0, index)}><kbd>${index < 26 ? String.fromCharCode(97 + index) : ''}</kbd><b>${esc(preset.name)}</b><span>${esc(cut(preset.prompt, 34))}</span></div>`
        }).join('')
        const sceneRows = scenes.map((item, index) =>
            `<div class="board-item" data-kind="scene" data-id="${item.id}" data-index="${index}" ${item.id === entry.id ? 'data-current' : ''} ${queuedItem(item.id) ? 'data-marked' : ''} ${cursor(1, index)}><kbd>${index < 9 ? index + 1 : ''}</kbd><b>${esc(item.name)}</b><span>${esc(cut(item.prompt, 30))}</span></div>`).join('')
        const characterRows = characters.map((character, index) =>
            `<div class="board-item" data-kind="character" data-id="${character.id}" data-index="${index}" ${entry.characterIds.includes(character.id) ? 'data-linked' : ''} ${cursor(2, index)}><kbd>${index < 26 ? String.fromCharCode(65 + index) : ''}</kbd><b>${esc(character.name)}</b><span>${esc(cut(character.prompt, 34))}</span></div>`).join('')
        const scroll = $$('.board-col', el).map(col => col.scrollTop)
        el.innerHTML = `
            <div class="zone-head">${zoneKey('board')}<b>조합</b></div>
            <div class="board-cols">
                <div class="board-col"><h3>프리셋</h3>${presetRows}</div>
                <div class="board-col"><h3>씬 <em>${waiting().length ? `대기열 ${waiting().length}` : ''}</em></h3>${sceneRows}</div>
                <div class="board-col"><h3>캐릭터</h3>${characterRows}</div>
            </div>
            <svg class="board-lines" preserveAspectRatio="none"></svg>`
        $$('.board-col', el).forEach((col, index) => { col.scrollTop = scroll[index] ?? 0 })
        $('[data-cursor]', el)?.scrollIntoView({ block: 'nearest' })
        drawLines()
    }
    const toggleLink = (kind, id) => {
        const entry = scene()
        const key = kind === 'preset' ? 'presetIds' : 'characterIds'
        entry[key] = entry[key].includes(id) ? entry[key].filter(item => item !== id) : [...entry[key], id]
        persist()
        syncAll()
    }
    const focusBoard = () => {
        popupEl()?.setAttribute('data-view', 'board')
        board.col = 1
        board.index[1] = Math.max(0, folderScenes().findIndex(entry => entry.id === db.sceneId))
        boardEl().focus()
        renderBoard()
    }
    const leaveBoard = () => {
        popupEl()?.setAttribute('data-view', 'editor')
        enterStep(currentStep() ?? steps()[0])
        renderBoard()
    }
    const boardKey = event => {
        const lists = boardLists()
        const list = lists[board.col]
        const item = list[board.index[board.col]]
        const control = event.ctrlKey || event.metaKey
        // 시트 안은 위에서 아래로 한 줄기다: 조합에서 내려가면 편집이다.
        if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { if (event.key === 'ArrowDown') leaveBoard(); return true }
        if (event.key === 'Tab') {
            const col = board.col + (event.shiftKey ? -1 : 1)
            if (col > 2) { leaveBoard(); return true }
            board.col = Math.max(0, col)
            renderBoard()
            return true
        }
        // 배지 글자를 치면 바로 잇는다: 숫자는 씬, 소문자는 프리셋, 대문자는 캐릭터.
        if (!control && !event.altKey && /^Digit[1-9]$/.test(event.code)) {
            const target = lists[1][+event.code.slice(5) - 1]
            if (target) { board.col = 1; selectScene(target.id) }
            return true
        }
        if (!control && !event.altKey && /^Key[A-Z]$/.test(event.code)) {
            const col = event.shiftKey ? 2 : 0
            const target = lists[col][event.code.charCodeAt(3) - 65]
            if (target) { board.col = col; board.index[col] = lists[col].indexOf(target); toggleLink(col === 0 ? 'preset' : 'character', target.id) }
            return true
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') board.col = Math.max(0, Math.min(2, board.col + (event.key === 'ArrowRight' ? 1 : -1)))
        else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            board.index[board.col] = Math.max(0, Math.min(list.length - 1, board.index[board.col] + (event.key === 'ArrowDown' ? 1 : -1)))
            if (board.col === 1) { selectScene(list[board.index[1]].id); return true }
        } else if (event.key === ' ' && item) {
            if (board.col === 1) { toggleQueue(item.id); return true }
            else { toggleLink(board.col === 0 ? 'preset' : 'character', item.id); return true }
        } else if (event.key === 'Enter' && control) {
            startQueue()
            return true
        } else if (event.key === 'Enter') {
            leaveBoard()
            return true
        } else if (event.key === 'F2' && item) { openItemEditor(['preset', 'scene', 'character'][board.col], item); return true }
        else if (event.key === 'Escape') { closePopup(); return true }
        else return false
        renderBoard()
        return true
    }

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
        const figures = snapshot.characters.length
        const people = Array.from({ length: figures }, (_, index) => {
            const x = Math.round(width * (index + 1) / (figures + 1))
            return `<g fill="hsl(${hue + 150 + index * 40} 30% 82%)" opacity=".82"><circle cx="${x}" cy="${Math.round(height * 0.38)}" r="${Math.round(width * 0.09)}"/><path d="M${x - width * 0.16} ${height} Q${x} ${height * 0.42} ${x + width * 0.16} ${height}Z"/></g>`
        }).join('')
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${hue} 32% 16%)"/>${blobs}${people}<text x="24" y="${height - 28}" font-family="monospace" font-size="30" fill="#fff" opacity=".6">seed ${seed}</text></svg>`
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
    }
    const imageOf = item => item.img ?? (item.img = fakeImage(item.seed, item.state))
    const metaOf = item => `${item.label ? `${item.label} · ` : ''}seed ${item.seed} · ${item.state.size.split(' ')[0]} · ${item.state.steps} · ${Number(item.state.guidance).toFixed(1)} · ${item.state.sampler}`
    const sceneResults = () => results.filter(item => item.state.sceneId === db.sceneId)
    const renderResults = () => {
        const list = sceneResults()
        sceneShot = Math.max(0, Math.min(list.length - 1, sceneShot))
        const item = list[sceneShot]
        for (const box of $$('[data-result]')) {
            box.toggleAttribute('data-empty', !item)
            box.innerHTML = item
                ? `<img src="${imageOf(item)}" alt=""><p class="meta">${esc(metaOf(item))}</p>`
                : '<p class="none">아직 결과가 없어요</p>'
        }
        for (const box of $$('[data-history]')) {
            box.innerHTML = list.map((entry, index) =>
                `<button type="button" tabindex="-1" data-pick="${index}" ${index === sceneShot ? 'data-current' : ''}><img src="${imageOf(entry)}" alt=""></button>`).join('') + (list.length > 1 ? '<kbd>PgUp</kbd><kbd>PgDn</kbd>' : '')
            $('[data-current]', box)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        hooks.onResult?.(item)
    }
    const showResult = index => {
        sceneShot = index
        renderResults()
    }
    // ---- 대기열: 씬을 차례로 올리고 차례로 생산한다 --------------------------
    const trayEl = () => $('[data-tray]')
    const waiting = () => queue.items.filter(item => item.state !== 'done')
    const queuedItem = id => waiting().find(item => item.sceneId === id)
    const queueTotal = () => queue.items.reduce((sum, item) => sum + item.count, 0)
    const queueDone = () => queue.items.reduce((sum, item) => sum + item.done, 0)
    function renderQueue() {
        const list = queue.items
        const left = queueTotal() - queueDone()
        for (const el of $$('[data-queue-status]')) {
            // 아이콘만 두면 지금 상태로 읽히므로 키 표시와 한 버튼으로 묶어 누르는 것임을 보인다.
            const act = (glyph, label, key) => `<button type="button" tabindex="-1" class="q-act" data-queue-go>${icon(glyph, label)}<kbd>${key}</kbd></button>`
            el.innerHTML = queue.running ? `<b>생산 ${queueDone()}/${queueTotal()}</b>${act('stop', '멈춤', 'Ctrl+.')}`
                : list.length ? `<b>대기열 ${waiting().length}씬 · ${left}장</b>${act('play', '시작', 'Ctrl+Enter')}`
                : '대기열 비어 있음'
            el.toggleAttribute('data-on', list.length > 0)
        }
        const tray = trayEl()
        if (tray) {
            const focused = document.activeElement === tray
            queue.cursor = Math.max(0, Math.min(list.length - 1, queue.cursor))
            tray.toggleAttribute('data-open', list.length > 0)
            tray.innerHTML = !list.length ? '' : `<span class="tray-label">${zoneKey('tray')}대기열</span><div class="tray-items">${list.map((item, index) => {
                return `<div class="tray-item" data-state="${item.state}" data-tray-index="${index}" ${focused && index === queue.cursor ? 'data-cursor' : ''}><i>${index + 1}</i><b>${esc(item.name)}</b><span>${item.state === 'wait' && !item.done ? `×${item.count}` : `${item.done}/${item.count}`}</span></div>`
            }).join('<span class="tray-arrow">→</span>')}</div><span class="tray-total">${queueDone()}/${queueTotal()}장</span>`
            $('[data-cursor]', tray)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        renderGallery()
        renderBoard()
    }
    const queueOrders = id => queue.items.flatMap((item, index) => item.sceneId === id && item.state !== 'done' ? [index + 1] : [])
    /** Values are fixed at the moment a scene is queued, so the same scene can be queued again after an edit. */
    const addQueue = id => {
        const entry = db.scenes.find(candidate => candidate.id === id)
        const snapshot = entry && resolve(entry)
        if (!snapshot?.prompt) { toast('프롬프트가 비어 있어요'); return false }
        queue.items.push({ id: uid('q'), sceneId: id, name: entry.name, snapshot, count: db.count, done: 0, state: 'wait' })
        renderQueue()
        return true
    }
    const toggleQueue = id => {
        const item = queue.items.findLast(entry => entry.sceneId === id && entry.state === 'wait')
        if (!item) return addQueue(id)
        queue.items.splice(queue.items.indexOf(item), 1)
        renderQueue()
        return false
    }
    const runQueue = () => {
        const item = queue.items.find(entry => entry.state !== 'done')
        if (!item) {
            const made = queueDone()
            const inTray = document.activeElement === trayEl()
            Object.assign(queue, { items: [], running: false, cursor: 0 })
            renderQueue()
            if (inTray) galleryEl()?.focus()
            toast(`생산 끝 · ${made}장`)
            return
        }
        item.state = 'run'
        queue.running = true
        renderQueue()
        queue.timer = setTimeout(() => {
            const typed = Number(String(db.seed).trim())
            results.unshift({ id: uid('run'), seed: typed ? typed + item.done : Math.floor(Math.random() * 4294967295), state: item.snapshot, label: item.name })
            item.done++
            if (item.done >= item.count) item.state = 'done'
            if (item.sceneId === db.sceneId) showResult(0)
            runQueue()
        }, 900)
    }
    const startQueue = () => {
        if (!waiting().length && !addQueue(db.sceneId)) return
        if (!queue.running) runQueue()
    }
    const stopQueue = () => {
        if (!queue.running) return false
        clearTimeout(queue.timer)
        queue.running = false
        queue.items = waiting().map(item => ({ ...item, state: 'wait' }))
        renderQueue()
        toast('멈췄어요 · 남은 것은 대기열에 있어요')
        return true
    }
    const generate = () => {
        if (currentStep()?.dataset.step === 'chars') pruneCharacters()
        if (!addQueue(db.sceneId)) return
        if (!queue.running) runQueue()
    }
    const trayKey = event => {
        const list = queue.items
        const item = list[queue.cursor]
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
        if (step && event.shiftKey) {
            const other = list[queue.cursor + step]
            if (item && other && item.state === 'wait' && other.state === 'wait') { list[queue.cursor] = other; list[queue.cursor + step] = item; queue.cursor += step }
        } else if (step) queue.cursor += step
        else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && item && item.state !== 'done') item.count = Math.max(item.done + 1, Math.min(50, item.count + (event.key === 'ArrowUp' ? 1 : -1)))
        else if ((event.key === 'Delete' || event.key === 'Backspace') && item) { if (item.state === 'run') toast('지금 만드는 중이에요'); else list.splice(queue.cursor, 1) }
        else if (event.key === 'Enter') startQueue()
        else if (event.key === 'Escape') { galleryEl().focus(); return true }
        else return false
        renderQueue()
        if (!queue.items.length) galleryEl().focus()
        return true
    }

    // ---- 위쪽 내비: 다른 기능으로 가기 ---------------------------------------
    const pageEl = () => $('[data-page]')
    const renderNav = () => {
        document.body.dataset.page = page
        for (const el of $$('[data-nav]')) {
            el.innerHTML = PAGES.map(([key, label, glyph], index) =>
                `<button type="button" tabindex="-1" data-page-go="${key}" ${key === page ? 'data-current' : ''} ${glyph ? 'class="nav-util"' : ''}>${glyph ? icon(glyph, label) : label}<kbd>Ctrl+${index + 1}</kbd></button>`).join('')
            $('[data-current]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        for (const el of $$('[data-page-title]')) el.textContent = PAGES.find(([key]) => key === page)[1]
    }
    const setPage = key => {
        if (popupOpen()) closePopup()
        page = key
        renderNav()
        ;(page === 'images' ? galleryEl() : pageEl())?.focus()
    }
    // ---- 겹쳐 뜨는 창 -------------------------------------------------------
    const closeOverlay = () => {
        if (!overlay) return
        overlay.el.remove()
        const back = overlay.back
        overlay = null
        back?.focus()
        renderBoard()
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
    /** Name plus, for presets and characters, the prompt and UC pieces. Enter moves down and saves on the last field. */
    function openItemEditor(kind, item, onSave) {
        const title = { preset: '프리셋', scene: '씬', character: '캐릭터' }[kind]
        const el = mountOverlay('editor', `<div class="panel"><p class="panel-title">${title}</p>
            <div class="field"><span>${kind === 'preset' ? '폴더/이름' : '이름'}</span><input class="finder-search" data-edit="name" spellcheck="false"></div>
            ${kind === 'scene' ? '' : `<div class="field"><span>프롬프트</span><textarea data-edit="prompt" rows="2" spellcheck="false"></textarea></div>
            <div class="field"><span>UC</span><textarea data-edit="uc" rows="2" spellcheck="false"></textarea></div>`}
            <p class="panel-foot"><span><kbd>Enter</kbd>다음 칸 · 마지막에서 저장</span><span><kbd>Ctrl+Enter</kbd>저장</span><span><kbd>Esc</kbd>취소</span></p></div>`)
        const fields = $$('[data-edit]', el)
        const values = { name: kind === 'preset' ? `${item.folder}/${item.name}` : item.name, prompt: item.prompt ?? '', uc: item.uc ?? '' }
        fields.forEach(field => { field.value = values[field.dataset.edit] })
        const save = () => {
            const name = fields[0].value.trim()
            if (!name || (kind === 'preset' && !name.includes('/') && !item.folder)) return
            if (kind === 'preset') {
                const slash = name.indexOf('/')
                item.folder = slash > 0 ? name.slice(0, slash).trim() : item.folder || '미분류'
                item.name = (slash >= 0 ? name.slice(slash + 1) : name).trim() || item.name
            } else item.name = name
            for (const field of fields.slice(1)) item[field.dataset.edit] = field.value
            onSave?.(item)
            persist()
            closeOverlay()
            syncAll()
        }
        el.addEventListener('keydown', event => {
            event.stopPropagation()
            if (event.isComposing || event.keyCode === 229) return
            if (event.key === 'Escape') { closeOverlay(); return }
            if (event.key !== 'Enter' || event.shiftKey) return
            event.preventDefault()
            const index = fields.indexOf(document.activeElement)
            if (event.ctrlKey || event.metaKey || index === fields.length - 1) save(); else fields[index + 1].focus()
        })
        fields[0].focus()
        fields[0].setSelectionRange(fields[0].value.length, fields[0].value.length)
    }
    const savePromptAsPreset = () => {
        const text = scene().prompt.trim()
        if (!text) { toast('씬 프롬프트 칸이 비어 있어요'); return }
        const preset = { id: uid('p'), folder: db.presets.at(-1)?.folder ?? '미분류', name: '', prompt: text, uc: '' }
        openItemEditor('preset', preset, saved => {
            db.presets.push(saved)
            scene().presetIds.push(saved.id)
            // 같은 글이 두 번 붙지 않게 씬 프롬프트는 비운다.
            scene().prompt = ''
            toast(`프리셋 저장 · ${saved.folder}/${saved.name} · 이 씬에 연결`)
        })
    }
    const newScene = () => {
        const entry = { id: uid('scene'), folder: db.folder, name: `씬 ${db.scenes.length + 1}`, prompt: '', presetIds: [], characterIds: [], own: clone(scene().own) }
        db.scenes.push(entry)
        selectScene(entry.id)
        openPopup()
        toast(`새 씬 · ${entry.name} · F2로 이름 바꾸기`)
    }

    // ---- 첫 화면: 폴더별 이미지 관리, 편집은 팝업 --------------------------
    const galleryEl = () => $('[data-gallery]')
    const popupEl = () => $('[data-popup]')
    const popupOpen = () => popupEl()?.hasAttribute('data-open') ?? false
    const folders = () => [...new Set(db.scenes.map(entry => entry.folder))]
    const MAX_LISTED = 2
    /** At most two names, then "..." so a row never grows with the number of links. The full list stays in the title. */
    const shortList = names => names.length ? `${names.slice(0, MAX_LISTED).join(', ')}${names.length > MAX_LISTED ? ' ...' : ''}` : '—'
    const paramText = entry => {
        const value = name => holder(entry, name)[name]
        return `${value('steps')} · ${Number(value('guidance')).toFixed(1)} · ${esc(value('sampler'))} · ${Number(value('rescale')).toFixed(2)} · ${String(value('size')).split(' ')[0]}`
    }
    const setView = view => {
        db.view = view
        persist()
        renderGallery()
    }
    function renderGallery() {
        for (const el of $$('[data-folders]')) {
            el.innerHTML = '<span class="folders-keys"><kbd>PgUp</kbd><kbd>PgDn</kbd></span>' + folders().map(folder =>
                `<button type="button" tabindex="-1" data-folder="${esc(folder)}" ${folder === db.folder ? 'data-current' : ''}>${icon('folder')}<span>${esc(folder)}</span><i>${db.scenes.filter(entry => entry.folder === folder).length}</i></button>`).join('')
        }
        const view = db.view ?? 'grid'
        const list = folderScenes()
        for (const el of $$('[data-gallery-head]')) {
            el.innerHTML = `${zoneKey('gallery')}<b>${esc(db.folder)}</b><span class="meta">${list.length}개</span>
                <button type="button" tabindex="-1" class="head-new" data-new-scene>${icon('plus')}새 씬<kbd>Alt+N</kbd></button>
                <div class="view-toggle"><button type="button" tabindex="-1" data-view-go="grid" ${view === 'grid' ? 'data-current' : ''} aria-pressed="${view === 'grid'}">${icon('grid', '그리드')}</button><button type="button" tabindex="-1" data-view-go="list" ${view === 'list' ? 'data-current' : ''} aria-pressed="${view === 'list'}">${icon('list', '리스트')}</button>${icon('swap')}<kbd>V</kbd></div>`
        }
        const el = galleryEl()
        if (!el) return
        el.dataset.view = view
        const rows = list.map((entry, index) => {
            const shots = results.filter(item => item.state.sceneId === entry.id)
            const queued = queuedItem(entry.id)
            const presets = presetsOf(entry).map(preset => preset.name)
            const characters = charactersOf(entry).map(character => character.name)
            const attrs = `data-card="${entry.id}" data-index="${index}" ${entry.id === db.sceneId ? 'data-current' : ''} ${queued ? `data-queued="${queued.state}"` : ''}`
            const shot = shots.length ? `<img src="${imageOf(shots[0])}" alt="">` : icon('noimage', '이미지 없음')
            if (view === 'list') {
                return `<div class="card row" ${attrs}>
                    <div class="card-shot">${shot}</div>
                    <div class="row-name"><b>${esc(entry.name)}</b><span>${esc(cut(entry.prompt, 80)) || '—'}</span></div>
                    <div class="row-cell" title="${esc(presets.join(', '))}">${esc(shortList(presets))}</div>
                    <div class="row-cell" title="${esc(characters.join(', '))}">${esc(shortList(characters))}</div>
                    <div class="row-params" title="Steps · Guidance · Sampler · Rescale · 해상도">${paramText(entry)}</div>
                    <div class="row-count">${queued ? `<em class="q-order">${queueOrders(entry.id).join('·')}</em>` : `${shots.length}장`}</div></div>`
            }
            const chips = [
                ...presets.map(name => `<span class="chip">${esc(name)}</span>`),
                ...characters.map(name => `<span class="chip who">${esc(name)}</span>`),
            ].join('')
            return `<div class="card" ${attrs}>
                <div class="card-shot">${queued ? `<em class="q-badge">${queueOrders(entry.id).join('·')}</em>` : ''}${shot}${shots.length > 1 ? `<i>${shots.length}</i>` : ''}</div>
                <b>${esc(entry.name)}</b><p class="card-chips">${chips || '<span class="none">조합 없음</span>'}</p></div>`
        }).join('')
        const head = view === 'list' ? '<div class="row list-head"><span></span><span>씬</span><span>프리셋</span><span>캐릭터</span><span>파라미터</span><span></span></div>' : ''
        el.innerHTML = head + rows
        $('[data-current]', el)?.scrollIntoView({ block: 'nearest' })
    }
    const openPopup = () => {
        const el = popupEl()
        if (!el) return
        el.setAttribute('data-open', '')
        el.setAttribute('data-view', 'editor')
        renderBoard()
        renderResults()
        $$('textarea', el).forEach(grow)
        enterStep(currentStep() ?? steps()[0])
        hooks.onOpen?.()
    }
    const closePopup = () => {
        if (currentStep()?.dataset.step === 'chars') pruneCharacters()
        popupEl()?.removeAttribute('data-open')
        renderGallery()
        galleryEl()?.focus()
        renderKeys()
    }
    const goZone = name => {
        if (name === 'tray') {
            if (queue.items.length) { trayEl().focus(); renderQueue() } else toast('대기열이 비어 있어요 · Space로 올리기')
            return
        }
        if (name === 'gallery') {
            // 시트가 창을 다 덮는 좁은 창에서는 갤러리가 보이지 않으므로 시트를 닫고 간다.
            if (popupOpen() && popupEl().offsetWidth >= innerWidth) { closePopup(); return }
            if (currentStep()?.dataset.step === 'chars') pruneCharacters()
            galleryEl().focus()
            return
        }
        if (!popupOpen()) openPopup()
        if (name === 'board') focusBoard(); else leaveBoard()
    }
    const galleryKey = event => {
        const list = folderScenes()
        const cards = $$('[data-card]', galleryEl())
        const index = Math.max(0, list.findIndex(entry => entry.id === db.sceneId))
        const columns = Math.max(1, cards.filter(card => card.offsetTop === cards[0].offsetTop).length)
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key]
        const control = event.ctrlKey || event.metaKey
        if (step && !control) {
            const next = list[Math.max(0, Math.min(list.length - 1, index + step))]
            if (event.shiftKey && next && next.id !== db.sceneId) {
                // 파일 고르듯 Shift로 훑으면 지나간 씬이 차례로 올라간다.
                if (!queuedItem(db.sceneId)) addQueue(db.sceneId)
                selectScene(next.id)
                if (!queuedItem(next.id)) addQueue(next.id)
            } else if (next) selectScene(next.id)
        } else if (control && event.code === 'KeyA') {
            const missing = list.filter(entry => !queuedItem(entry.id))
            if (missing.length) missing.forEach(entry => addQueue(entry.id))
            else queue.items = queue.items.filter(item => item.state !== 'wait' || !list.some(entry => entry.id === item.sceneId))
            renderQueue()
        } else if (event.key === 'Enter' && control) startQueue()
        else if (event.key === 'Enter') openPopup()
        else if (event.key === ' ') {
            toggleQueue(db.sceneId)
        }
        else if (event.key === 'PageDown' || event.key === 'PageUp') {
            const all = folders()
            const target = all[(all.indexOf(db.folder) + (event.key === 'PageDown' ? 1 : -1) + all.length) % all.length]
            const first = db.scenes.find(entry => entry.folder === target)
            if (first) selectScene(first.id)
        } else if (event.key === 'F2') openItemEditor('scene', scene())
        else if (event.code === 'KeyV' && !control && !event.altKey) setView((db.view ?? 'grid') === 'grid' ? 'list' : 'grid')
        else return false
        return true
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
        if (el.dataset.field === 'base') return focusField($('[data-field="scene"]', step))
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
        const kind = row.parentElement.dataset.characters
        const character = charactersOf(scene())[index]
        if (character) { unlinkCharacter(character.id); persist(); buildCharacters(); renderBoard() } else if (index === 0) return
        const target = $(`[data-characters="${kind}"]`).children[Math.max(0, index - 1)]
        const fields = $$('textarea', target).filter(field => !field.closest('.ghost') || field.dataset.part === 'prompt')
        focusField(fields[fields.length - 1])
        refresh()
    }
    const togglePin = field => {
        const part = partOf(field?.dataset.field)
        if (!part) { toast('세팅, 레퍼런스, 해상도 칸에서 누르세요'); return }
        togglePart(part)
    }
    const togglePart = part => {
        const entry = scene()
        if (db.pins.includes(part)) {
            // 공통 값을 이 씬의 값으로 내려받고 갈라진다.
            for (const name of PARTS[part]) entry.own[name] = db.shared[name]
            db.pins = db.pins.filter(item => item !== part)
        } else {
            for (const name of PARTS[part]) db.shared[name] = entry.own[name]
            db.pins.push(part)
        }
        persist()
        syncAll()
        toast(`${PART_NAMES[part]} · ${db.pins.includes(part) ? '공통(모든 씬)' : '이 씬만'}`)
    }
    document.addEventListener('keydown', event => {
        if (overlay) return
        if (event.isComposing || event.keyCode === 229) return
        const el = document.activeElement
        const field = el?.matches?.('[data-field], [data-generate]') ? el : null
        const control = event.ctrlKey || event.metaKey
        if (control && /^Digit[1-7]$/.test(event.code)) { event.preventDefault(); setPage(PAGES[+event.code.slice(5) - 1][0]); return }
        if (control && (event.code === 'Period' || event.key === '.')) { event.preventDefault(); if (!stopQueue()) toast('도는 대기열이 없어요'); return }
        const zone = event.altKey && !control && page === 'images' && ZONES.find(entry => `Key${entry[2]}` === event.code)
        if (zone) { event.preventDefault(); goZone(zone[0]); return }
        const plain = !control && !event.altKey && !event.shiftKey
        if (popupEl() && !popupOpen() && ![galleryEl(), trayEl(), pageEl()].includes(document.activeElement)) (page === 'images' ? galleryEl() : pageEl())?.focus()
        if ([galleryEl(), pageEl()].includes(document.activeElement) && plain && /^Digit[1-7]$/.test(event.code)) { event.preventDefault(); setPage(PAGES[+event.code.slice(5) - 1][0]); return }
        if (document.activeElement === pageEl()) return
        if (document.activeElement === trayEl()) { if (trayKey(event)) event.preventDefault(); return }
        if (document.activeElement === galleryEl()) {
            if (event.altKey && event.code === 'KeyN') { event.preventDefault(); newScene(); return }
            if (event.key === 'Escape' && popupOpen()) { event.preventDefault(); closePopup(); return }
            if (galleryKey(event)) event.preventDefault()
            return
        }
        if (event.altKey && event.code === 'KeyN') { event.preventDefault(); newScene(); return }
        if (control && event.code === 'KeyS') { event.preventDefault(); savePromptAsPreset(); return }
        if (event.altKey && /^Digit[1-9]$/.test(event.code)) {
            event.preventDefault()
            const step = steps()[+event.code.slice(5) - 1]
            if (!step) return
            popupEl()?.setAttribute('data-view', 'editor')
            if (!enterStep(step)) setStep(step)
            return
        }
        if (boardFocused()) {
            if (boardKey(event)) event.preventDefault()
            if (event.key !== 'PageUp' && event.key !== 'PageDown') return
        }
        if (event.key === 'Enter' && control) { event.preventDefault(); generate(); return }
        if (event.key === 'Escape' && popupOpen()) { event.preventDefault(); closePopup(); return }
        if (event.key === 'PageUp' || event.key === 'PageDown') { event.preventDefault(); showResult(sceneShot + (event.key === 'PageDown' ? 1 : -1)); return }
        if (event.altKey && event.code === 'KeyL') { event.preventDefault(); togglePin(field); return }
        if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            if (!moveStep(currentStep() ?? steps()[0], event.key === 'ArrowDown' ? 1 : -1) && event.key === 'ArrowUp') focusBoard()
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
            if (field === edge) { event.preventDefault(); if (!moveStep(stepOf(field), event.shiftKey ? -1 : 1, event.shiftKey ? 'last' : 'first') && event.shiftKey) focusBoard() }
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
            if (index === characterCount() && el.dataset.part === 'prompt' && el.value.trim()) {
                const character = { id: uid('c'), name: `캐릭터 ${db.characters.length + 1}`, prompt: el.value, uc: '' }
                db.characters.push(character)
                scene().characterIds.push(character.id)
                persist()
                labelRow(row)
                const parts = row.parentElement.dataset.characters === 'pair' ? ['prompt', 'uc'] : ['prompt']
                row.parentElement.append(charRow(index + 1, parts))
                renderBoard()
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
        if (el === boardEl()) { requestAnimationFrame(renderBoard); return }
        if (el === trayEl()) { requestAnimationFrame(renderQueue); return }
        if (!el.matches?.('[data-num]')) return
        write(el.dataset.field, Math.max(Number(el.dataset.min), Math.min(Number(el.dataset.max), Number(read(el.dataset.field)) || 0)))
        paint(el)
        refresh()
    })
    document.addEventListener('focusin', event => {
        const el = event.target
        if (!overlay) renderKeys()
        if (!el.matches?.('[data-field], [data-generate]')) return
        setStep(stepOf(el))
        if (el.matches('[data-num]')) el.select()
    })
    document.addEventListener('click', event => {
        if (overlay) return
        const zone = event.target.closest('[data-zone-key]')
        if (zone) { goZone(zone.dataset.zoneKey); return }
        if (event.target.closest('[data-new-scene]')) { newScene(); return }
        const pin = event.target.closest('[data-pin]')
        if (pin) { togglePart(pin.dataset.pin); return }
        const act = event.target.closest('[data-act]')
        if (act) { savePromptAsPreset(); return }
        if (event.target.closest('[data-linked]')) { goZone('board'); return }
        const viewGo = event.target.closest('[data-view-go]')
        if (viewGo) { setView(viewGo.dataset.viewGo); galleryEl().focus(); return }
        const go = event.target.closest('[data-page-go]')
        if (go) { setPage(go.dataset.pageGo); return }
        if (event.target.closest('[data-queue-go]')) { if (!stopQueue()) startQueue(); return }
        const trayItem = event.target.closest('[data-tray-index]')
        if (trayItem) { queue.cursor = +trayItem.dataset.trayIndex; trayEl().focus(); renderQueue(); return }
        const card = event.target.closest('[data-card]')
        if (card) { selectScene(card.dataset.card); openPopup(); return }
        const folder = event.target.closest('[data-folder]')
        if (folder) { const first = db.scenes.find(entry => entry.folder === folder.dataset.folder); if (first) selectScene(first.id); galleryEl().focus(); return }
        if (event.target === popupEl()) { closePopup(); return }
        if (event.target.closest('[data-links]')) { focusBoard(); return }
        const tab = event.target.closest('[data-scene]')
        if (tab) { selectScene(tab.dataset.scene); return }
        const item = event.target.closest('.board-item')
        if (item) {
            board.col = ['preset', 'scene', 'character'].indexOf(item.dataset.kind)
            board.index[board.col] = +item.dataset.index
            boardEl().focus()
            if (item.dataset.kind === 'scene') selectScene(item.dataset.id); else toggleLink(item.dataset.kind, item.dataset.id)
            return
        }
        const target = event.target.closest('[data-toggle], [data-cycle], [data-go], [data-generate], [data-pick]')
        if (!target) return
        if (target.hasAttribute('data-toggle')) { write(target.dataset.field, !read(target.dataset.field)); paint(target); refresh() }
        else if (target.hasAttribute('data-cycle')) adjust(target, -1, false)
        else if (target.dataset.go) { const step = $(`[data-step="${target.dataset.go}"]`); if (!enterStep(step)) setStep(step) }
        else if (target.hasAttribute('data-generate')) generate()
        else showResult(+target.dataset.pick)
    })
    // 키가 든 버튼을 포인터로 눌러도 포커스가 갤러리나 편집 칸에 남아 키보드 조작이 이어진다.
    document.addEventListener('mousedown', event => { if (event.target.closest('[data-queue-go], [data-pin], [data-act]')) event.preventDefault() })
    window.addEventListener('resize', drawLines)
    document.addEventListener('scroll', event => { if (event.target.classList?.contains('board-col')) drawLines() }, true)

    window.NaiDraft = {
        init(options = {}) {
            mode = options.mode ?? 'pair'
            hooks = options
            restore()
            for (const step of steps()) {
                const body = $('[data-body]', step)
                if (body) body.innerHTML = BODIES[step.dataset.step].replace('CHARS', mode === 'pair' ? 'pair' : 'prompt')
            }
            $('.editor')?.insertAdjacentHTML('afterbegin', `<div class="zone-head">${zoneKey('editor')}<b>편집</b></div>`)
            // 안내 줄의 높이만큼 편집 시트의 아래를 비워, 줄이 접혀 두 줄이 되어도 시트가 안내를 가리지 않게 한다.
            const keysEl = $('[data-keys]')
            if (keysEl) new ResizeObserver(() => document.documentElement.style.setProperty('--keys', `${keysEl.offsetHeight}px`)).observe(keysEl)
            const el = boardEl()
            if (el) { el.tabIndex = 0; el.classList.add('board'); new ResizeObserver(drawLines).observe(el) }
            results = db.scenes.map((entry, index) => ({ id: uid('seed'), seed: 418203377 + index * 7919, state: resolve(entry), label: entry.name }))
            syncAll()
            renderResults()
            if (!popupEl()) { enterStep(steps()[0]); return }
            setStep(steps()[0])
            renderNav()
            if (trayEl()) trayEl().tabIndex = -1
            if (pageEl()) pageEl().tabIndex = -1
            galleryEl().tabIndex = 0
            galleryEl().focus()
            renderKeys()
        },
    }
})()
