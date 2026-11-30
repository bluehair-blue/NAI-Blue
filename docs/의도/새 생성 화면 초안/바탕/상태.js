// 화면 전체가 공유하는 단일 상태 저장소. 블록은 여기의 조회 함수와 액션만 호출하며 서로를 직접 참조하지 않는다.
// 실제 앱에서는 src/stores의 scene·preset·character·queue 스토어와 셀렉터로 대체한다.
// 개체: 글로벌 베이스(모든 씬 앞에 붙음), 프리셋(프롬프트 조각), 캐릭터, 씬(프리셋·캐릭터 연결 + 파라미터 값),
//       폴더(씬이 위치한 로컬 경로), 작업(씬 × 캐릭터 × 장수, 대기열의 한 항목), 지갑(Anlas·Opus 한도).
;(NB => {
    const { clone, uid, clamp } = NB
    const SAMPLERS = ['Euler Ancestral', 'Euler', 'DPM++ 2S Ancestral', 'DPM++ 2M SDE', 'DPM++ 2M', 'DPM++ SDE']
    // 공식 웹의 해상도 분류. 분류 이름과 방향 셋은 화면에서 확인했고, Normal 밖의 수치는 아직 화면에서 확인하지 않은 값이다.
    const SIZE_GROUPS = [
        { id: 'normal', name: 'Normal', sizes: ['832×1216 세로', '1216×832 가로', '1024×1024 정사각'] },
        { id: 'large', name: 'Large', sizes: ['1024×1536 세로', '1536×1024 가로', '1472×1472 정사각'] },
        { id: 'wallpaper', name: 'Wallpaper', sizes: ['1088×1920 세로', '1920×1088 가로'] },
        { id: 'small', name: 'Small', sizes: ['512×768 세로', '768×512 가로', '640×640 정사각'] },
    ]
    const SIZES = SIZE_GROUPS[0].sizes

    // ---- 모델 기능 표 ----------------------------------------------------------
    // 화면(어느 칸을 보일지), 조립(스냅샷에 넣을 설정), 비용(Opus 한도)이 이 표 하나를 읽는다.
    // 공식 웹(2026-11-30, V5 Curated와 V4.5 Full)에서 확인한 값: Sampler 목록, Mode, 품질 태그와 UC 프리셋의 선택지, Steps·Guidance 기본값,
    // 레퍼런스 종류, Transparent BG·Variety+·Noise Schedule·Opus 한도의 유무. 나머지 네 모델은 같은 세대의 값을 그대로 쓴 추정이고,
    // 품질 태그와 UC 프리셋이 실제로 붙이는 글은 더미다(적용 문서의 공식 웹 대조표).
    const NOISES = ['karras', 'exponential', 'polyexponential']
    const MODES = ['Anime', 'Furry']
    const QUALITY = [
        { id: 'standard', name: 'Standard', prompt: 'very aesthetic, masterpiece, no text' },
        { id: 'light', name: 'Light', prompt: 'very aesthetic, no text' },
        { id: 'none', name: '없음', prompt: '' },
    ]
    const UC_PRESETS = [
        { id: 'heavy', name: 'Heavy', uc: 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page' },
        { id: 'light', name: 'Light', uc: 'lowres, artistic error, scan artifacts, worst quality, bad quality, jpeg artifacts, multiple views, very displeasing, too many watermarks, negative space, blank page' },
        { id: 'furry', name: 'Furry Focus', uc: 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, multiple views, logo, too many watermarks, negative space, blank page, {worst quality}, distracting watermark' },
        { id: 'human', name: 'Human Focus', uc: 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy' },
        { id: 'none', name: '없음', uc: '' },
    ]
    const V5 = {
        steps: 23, guidance: 7, samplers: SAMPLERS, noises: [], modes: MODES, quality: QUALITY, ucPresets: UC_PRESETS,
        features: { mode: true, quality: true, transparent: true, ucPreset: true, variety: false, noise: false, precise: true, vibe: false, i2i: true, opus: true },
    }
    const V4 = {
        steps: 23, guidance: 5, samplers: SAMPLERS, noises: NOISES, modes: MODES, quality: QUALITY.filter(item => item.id !== 'light'), ucPresets: UC_PRESETS,
        features: { mode: true, quality: true, transparent: false, ucPreset: true, variety: true, noise: true, precise: true, vibe: true, i2i: true, opus: false },
    }
    NB.models = [
        { id: 'v5-curated', name: 'V5 Curated', tokens: 703, ...V5 },
        { id: 'v5-full', name: 'V5 Full', tokens: 1471, ...V5 },
        { id: 'v4.5-curated', name: 'V4.5 Curated', tokens: 512, ...V4 },
        { id: 'v4.5-full', name: 'V4.5 Full', tokens: 512, ...V4 },
        { id: 'v4-curated', name: 'V4 Curated', tokens: 512, ...V4 },
        { id: 'v4-full', name: 'V4 Full', tokens: 512, ...V4 },
    ]
    const DEFAULT_MODEL = 'v4.5-full'
    // 설정 칸 이름 → 그 칸을 쓰는 데 필요한 기능. 여기에 없는 칸은 모든 모델이 쓴다.
    const FEATURE_OF = {
        mode: 'mode', quality: 'quality', transparent: 'transparent', ucPreset: 'ucPreset', noise: 'noise', variety: 'variety',
        precise: 'precise', preciseStrength: 'precise', preciseImages: 'precise', vibe: 'vibe', vibeStrength: 'vibe', vibeImages: 'vibe', i2i: 'i2i', i2iStrength: 'i2i', i2iImages: 'i2i',
    }
    const model = id => NB.models.find(entry => entry.id === id)
    const supports = (feature, modelId) => Boolean(model(modelId)?.features[feature])
    const fieldSupported = (name, modelId) => !FEATURE_OF[name] || supports(FEATURE_OF[name], modelId)

    // 파트마다 "공통(모든 씬)"과 "이 씬만"을 오간다.
    const PARTS = {
        settings: ['model', 'mode', 'quality', 'transparent', 'ucPreset', 'steps', 'guidance', 'sampler', 'noise', 'variety', 'rescale'],
        refs: ['precise', 'preciseStrength', 'preciseImages', 'vibe', 'vibeStrength', 'vibeImages', 'i2i', 'i2iStrength', 'i2iImages'],
        size: ['size'],
    }
    const PART_NAMES = { settings: '세팅', refs: '레퍼런스', size: '해상도' }
    const REF_TYPES = ['precise', 'vibe', 'i2i']
    const params = (patch = {}) => ({
        model: DEFAULT_MODEL, mode: MODES[0], quality: 'none', transparent: false, ucPreset: 'none',
        steps: 23, guidance: 5, sampler: SAMPLERS[0], noise: NOISES[0], variety: false, rescale: 0,
        precise: false, preciseStrength: 0.6, preciseImages: [], vibe: false, vibeStrength: 0.6, vibeImages: [], i2i: false, i2iStrength: 0.7, i2iImages: [],
        size: SIZES[0], ...patch,
    })
    /** '832×1216 세로' or '1000×1400' → { width, height }. */
    const sizeOf = value => { const [width, height] = String(value).match(/\d+/g).map(Number); return { width, height } }
    // 조립 순서에서 씬이나 캐릭터 자기 프롬프트 한 칸을 가리키는 표지.
    const SELF = 'self'
    const CELL = /^[A-E][1-5]$/
    // 바뀌면 대기열의 예상 Anlas가 달라지는 칸(대기열 바가 queue 토픽으로 다시 그린다).
    const COST_FIELDS = ['steps', 'size', 'precise', 'vibe']

    // db는 영속 저장 데이터, session은 현재 실행 세션 동안만 유지되는 상태다.
    let db = null
    const session = {
        results: [], shot: 0,
        // items는 저장되는 작업 목록(db.jobs)과 같은 배열이다. job은 현재 생성 중인 요청, nextAt은 대기 중일 때 다음 생성 시각,
        // shots는 현재 세션에서 작업별로 생성한 결과, streak은 연속 오류 횟수, made는 이번 실행 시작 이후 생성한 총 장수,
        // stopping은 일시정지를 눌러 만들던 1장을 받는 중인지, recent는 이번 실행에서 만든 결과(최신이 앞)다.
        queue: { items: [], running: false, stopping: false, job: null, timer: 0, nextAt: 0, streak: 0, made: 0, averageMs: 0, shots: new Map(), recent: [] },
        // kind는 편집 자리에 뜬 것('scene' | 'character'), from은 연 곳('' | 'production'). 닫혀도 from은 남아 돌아갈 곳을 알린다.
        sheet: { open: false, view: 'editor', kind: 'scene', characterId: '', from: '' },
        // 기록 블록: 현재 씬의 생성 결과를 크게 본다. view는 'one'(한 장) | 'all'(전체), actual은 원본 크기(1:1) 여부.
        history: { open: false, view: 'one', actual: false },
        // 생산 팝업: view는 'plan'(고르기) | 'run'(진행 보기).
        production: { open: false, view: 'plan' },
        // 씬마다 아직 보지 않은 새 결과 수(그 씬의 기록을 열면 지운다).
        fresh: new Map(),
        undo: null,
        step: 'prompt', page: 'images',
    }

    // ---- 구독 알림: 변경된 토픽을 모아 마이크로태스크에서 한 번에 렌더링한다 ----
    // 토픽: data(저장 데이터), typing(텍스트 입력 중), folders(폴더 구조), select(현재 씬·폴더), view(보기 설정),
    //       queue(작업 목록과 실행 규칙), results(결과 목록), shot(현재 선택 결과), sheet, history(기록 블록), layout(리사이즈 크기),
    //       step, page, zone, wallet(Anlas·Opus), production(생산 팝업), fresh(새 결과 수).
    //       블록별 내부 커서용 토픽도 있다(tree, board, tray).
    const watchers = []
    let dirty = new Set()
    let scheduled = false
    const flush = () => {
        scheduled = false
        const now = dirty
        dirty = new Set()
        for (const watcher of watchers) if (watcher.topics.some(topic => now.has(topic))) watcher.run(now)
    }
    const touch = (...topics) => {
        topics.forEach(topic => dirty.add(topic))
        if (scheduled) return
        scheduled = true
        queueMicrotask(flush)
    }
    const watch = (topics, run) => watchers.push({ topics, run })
    let saveTimer = 0
    let typedSinceDraw = false
    const saveNow = () => {
        clearTimeout(saveTimer)
        saveTimer = 0
        NB.backend.save(db)
        if (typedSinceDraw) { typedSinceDraw = false; touch('data') }
    }
    const save = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 250) }
    /** A change to what the screen shows from `db`: written back shortly after, and the listed topics are redrawn. */
    // 기록에서 설정을 불러온 직후의 되돌리기(session.undo)는 이후 어떤 편집이라도 발생하면 해제한다(이후 수정분까지 덮어쓰지 않도록).
    const changed = (...topics) => { session.undo = null; save(); touch('data', ...topics) }
    /** Typing redraws only what follows the caret (`typing`); the heavier blocks catch up when the typing pauses. */
    const typed = () => { session.undo = null; save(); typedSinceDraw = true; touch('typing') }
    window.addEventListener('pagehide', () => { if (saveTimer) saveNow() })
    // 스토어는 UI 컴포넌트를 직접 참조하지 않는다. 알림 메시지는 콜백으로 전달하고 표시는 시작.js에서 연결한다.
    let notice = () => {}

    // ---- 읽기 ---------------------------------------------------------------
    const scene = () => db.scenes.find(entry => entry.id === db.sceneId) ?? db.scenes[0]
    const sceneOf = id => db.scenes.find(entry => entry.id === id)
    const characterOf = id => db.characters.find(entry => entry.id === id)
    const presetOf = id => db.presets.find(entry => entry.id === id)
    const partOf = name => Object.keys(PARTS).find(part => PARTS[part].includes(name)) ?? null
    const holder = (entry, name) => db.pins.includes(partOf(name)) ? db.shared : entry.own
    const modelOf = entry => model(holder(entry, 'model').model)
    const presetList = () => {
        const folders = [...new Set(db.presets.map(preset => preset.folder))]
        return [...db.presets].sort((a, b) => folders.indexOf(a.folder) - folders.indexOf(b.folder))
    }
    /** Linked presets of a scene or a character, in their assembly order. */
    const presetsOf = entry => (entry.flow ? entry.flow.filter(item => item.kind === 'preset').map(item => presetOf(item.presetId)) : entry.order.filter(key => key !== SELF).map(presetOf)).filter(Boolean)
    const charactersOf = entry => entry.characterIds.map(id => db.characters.find(character => character.id === id)).filter(Boolean)
    const join = pieces => pieces.map(piece => piece.trim().replace(/,\s*$/, '')).filter(Boolean).join(', ')

    // ---- 프롬프트 흐름(최종 프롬프트의 프리셋·태그·줄바꿈 순서) ----------------------
    // 씬과 캐릭터는 flow 배열({ kind: 'preset', presetId } | { kind: 'tag', text } | { kind: 'break' })을 가진다.
    // 최종 프롬프트에서 프리셋 칩·태그·줄바꿈을 자유롭게 옮기면 prompt 텍스트와 동기화된다.
    const ownerOf = (kind, id) => kind === 'scene' ? sceneOf(id) : characterOf(id)
    /** Splits a prompt string into comma-separated tag tokens and explicit line breaks ('\n'). */
    const parsePrompt = text => {
        const out = []
        const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
        lines.forEach((line, lineIndex) => {
            if (lineIndex > 0) out.push({ kind: 'break' })
            for (const raw of line.split(',')) {
                const value = raw.trim()
                if (value) out.push({ kind: 'tag', text: value })
            }
        })
        return out
    }
    /** Joins tag/break entries back into a prompt string with preserved line breaks. */
    const serializeOwn = entries => {
        const lines = [[]]
        for (const entry of entries) {
            if (entry.kind === 'break') lines.push([])
            else if (entry.kind === 'tag' && entry.text.trim()) lines.at(-1).push(entry.text.trim())
        }
        return lines.map(parts => parts.join(', ')).join('\n')
    }
    const syncOrderFromFlow = owner => {
        const presets = owner.flow.filter(item => item.kind === 'preset').map(item => item.presetId)
        const firstOwn = owner.flow.findIndex(item => item.kind === 'tag' || item.kind === 'break')
        const before = firstOwn < 0 ? presets.length : owner.flow.slice(0, firstOwn).filter(item => item.kind === 'preset').length
        owner.order = [...presets.slice(0, before), SELF, ...presets.slice(before)]
    }
    /** Updates owner.flow when the raw prompt textarea changes, keeping every chip (base/presets) in its relative slot. */
    const syncFlowFromPrompt = (owner, text) => {
        owner.prompt = text
        const oldFlow = owner.flow ?? []
        const isOwn = item => item.kind === 'tag' || item.kind === 'break'
        const oldOwnCount = oldFlow.filter(isOwn).length
        const chipSlots = []
        let seenOwn = 0
        for (const item of oldFlow) {
            if (!isOwn(item)) chipSlots.push({ item, before: seenOwn, atEnd: oldOwnCount > 0 && seenOwn === oldOwnCount })
            else seenOwn++
        }
        const newOwn = parsePrompt(text)
        const buckets = Array.from({ length: newOwn.length + 1 }, () => [])
        for (const slot of chipSlots) {
            const index = slot.atEnd ? newOwn.length : clamp(slot.before, 0, newOwn.length)
            buckets[index].push(slot.item)
        }
        const next = []
        for (let i = 0; i < newOwn.length; i++) next.push(...buckets[i], newOwn[i])
        next.push(...buckets[newOwn.length])
        owner.flow = next
        syncOrderFromFlow(owner)
    }
    const flowOf = (owner, channel = 'prompt') => channel === 'uc' ? owner.ucFlow : owner.flow
    const isOwnEntry = entry => entry.kind === 'tag' || entry.kind === 'break'
    const isVisibleEntry = (entry, channel = 'prompt') => {
        if (entry.kind === 'base') return Boolean(db.base.trim())
        if (entry.kind === 'globalUc') return Boolean(db.uc.trim())
        if (entry.kind === 'preset') {
            const preset = presetOf(entry.presetId)
            return Boolean(preset) && (channel !== 'uc' || Boolean(preset.uc.trim()))
        }
        return true
    }
    /** Keeps owner.ucFlow's preset chips aligned with presets linked in owner.flow that actually have non-empty UC. */
    const syncUcPresets = owner => {
        if (!owner || !Array.isArray(owner.ucFlow)) return
        const unpacked = new Set(owner.ucUnpacked ?? [])
        const wanted = owner.flow.filter(e => e.kind === 'preset' && !unpacked.has(e.presetId) && presetOf(e.presetId)?.uc.trim()).map(e => e.presetId)
        const wantedSet = new Set(wanted)
        owner.ucFlow = owner.ucFlow.filter(e => e.kind !== 'preset' || wantedSet.has(e.presetId))
        for (const presetId of wanted) {
            if (owner.ucFlow.some(e => e.kind === 'preset' && e.presetId === presetId)) continue
            const after = owner.ucFlow.findLastIndex(e => e.kind === 'preset' || e.kind === 'globalUc')
            owner.ucFlow.splice(after >= 0 ? after + 1 : 0, 0, { kind: 'preset', presetId })
        }
    }
    const syncAllUcFlows = () => {
        for (const owner of [...db.scenes, ...db.characters]) syncUcPresets(owner)
    }
    /** Assembles a flow array (`prompt` or `uc` channel) with optional prefix/suffix strings, keeping explicit line breaks intact. */
    const assembleFlow = (flow, channel = 'prompt', prefix = [], suffix = []) => {
        const lines = [[]]
        for (const piece of prefix) if (piece?.trim()) lines[0].push(piece.trim().replace(/,\s*$/, ''))
        for (const item of flow) {
            if (item.kind === 'break') lines.push([])
            else if (item.kind === 'tag' && item.text.trim()) lines.at(-1).push(item.text.trim().replace(/,\s*$/, ''))
            else if (item.kind === 'base' && db.base.trim()) lines.at(-1).push(db.base.trim().replace(/,\s*$/, ''))
            else if (item.kind === 'globalUc' && db.uc.trim()) lines.at(-1).push(db.uc.trim().replace(/,\s*$/, ''))
            else if (item.kind === 'preset') {
                const preset = presetOf(item.presetId)
                const text = channel === 'uc' ? preset?.uc : preset?.prompt
                if (text?.trim()) lines.at(-1).push(text.trim().replace(/,\s*$/, ''))
            }
        }
        for (const piece of suffix) if (piece?.trim()) lines.at(-1).push(piece.trim().replace(/,\s*$/, ''))
        return lines.map(parts => parts.filter(Boolean).join(', ')).join('\n')
    }
    /**
     * Gives a scene or a character its prompt flow (`flow`) and UC flow (`ucFlow`).
     * Scenes carry movable `{ kind: 'base' }` in `flow` and `{ kind: 'globalUc' }` in `ucFlow` unless unpacked for that scene.
     */
    const adopt = item => {
        const isScene = Boolean(item.own || Array.isArray(item.characterIds))
        if (Array.isArray(item.flow)) {
            item.flow = item.flow.filter(entry => entry && (entry.kind === 'break' || (entry.kind === 'base' && isScene) || (entry.kind === 'tag' && entry.text) || (entry.kind === 'preset' && presetOf(entry.presetId))))
            if (isScene && !item.baseUnpacked && !item.flow.some(entry => entry.kind === 'base')) item.flow.unshift({ kind: 'base' })
        } else {
            const order = (Array.isArray(item.order) ? item.order : [...(item.presetIds ?? []), SELF]).filter(key => key === SELF || presetOf(key))
            if (!order.includes(SELF)) order.push(SELF)
            item.flow = [
                ...(isScene && !item.baseUnpacked ? [{ kind: 'base' }] : []),
                ...order.flatMap(key => key === SELF ? parsePrompt(item.prompt) : [{ kind: 'preset', presetId: key }]),
            ]
        }
        item.uc ??= ''
        item.ucUnpacked ??= []
        if (Array.isArray(item.ucFlow)) {
            item.ucFlow = item.ucFlow.filter(entry => entry && (entry.kind === 'break' || (entry.kind === 'globalUc' && isScene) || (entry.kind === 'tag' && entry.text) || (entry.kind === 'preset' && presetOf(entry.presetId))))
            if (isScene && !item.globalUcUnpacked && !item.ucFlow.some(entry => entry.kind === 'globalUc')) item.ucFlow.unshift({ kind: 'globalUc' })
        } else {
            item.ucFlow = [
                ...(isScene && !item.globalUcUnpacked ? [{ kind: 'globalUc' }] : []),
                ...parsePrompt(item.uc),
            ]
        }
        syncUcPresets(item)
        delete item.presetIds
        syncOrderFromFlow(item)
        Object.defineProperty(item, 'presetIds', { get() { return this.flow.filter(entry => entry.kind === 'preset').map(entry => entry.presetId) }, configurable: true, enumerable: false })
        return item
    }
    /** Enriched visible flow items for rendering (`prompt` or `uc` channel). */
    const flowItems = (kind, id, channel = 'prompt') => {
        const owner = ownerOf(kind, id)
        if (!owner) return []
        const out = []
        const arr = flowOf(owner, channel)
        for (let i = 0; i < arr.length; i++) {
            const entry = arr[i]
            if (!isVisibleEntry(entry, channel)) continue
            if (entry.kind === 'base') out.push({ kind: 'base', flowIndex: i, text: db.base.trim() })
            else if (entry.kind === 'globalUc') out.push({ kind: 'globalUc', flowIndex: i, text: db.uc.trim() })
            else if (entry.kind === 'preset') {
                const preset = presetOf(entry.presetId)
                out.push({ kind: 'preset', flowIndex: i, presetId: preset.id, name: preset.name, folder: preset.folder, prompt: preset.prompt, uc: preset.uc })
            } else out.push({ ...entry, flowIndex: i })
        }
        return out
    }
    /** Groups visible flow into chip entries (`base`/`globalUc`/`preset`) and text slots between them for unified write mode.
     *  `openSlot` forces that slot index to render even when empty (e.g. pressing ↓ past the last chip to add a line). */
    const flowSlots = (kind, id, openSlot = -1, channel = 'prompt') => {
        const list = flowItems(kind, id, channel)
        const chips = []
        const slots = [[]]
        for (const entry of list) {
            if (!isOwnEntry(entry)) { chips.push(entry); slots.push([]) }
            else slots.at(-1).push(entry)
        }
        const blocks = []
        const hasAnyText = slots.some(run => run.length > 0)
        for (let s = 0; s < slots.length; s++) {
            const text = serializeOwn(slots[s])
            if (text || s === openSlot || (!hasAnyText && openSlot < 0 && s === slots.length - 1)) blocks.push({ kind: 'slot', slot: s, text })
            if (s < chips.length) blocks.push({ ...chips[s], slotIndex: s })
        }
        return blocks
    }
    /** Replaces the own tags/breaks in slot `slot` (between visible chip slot-1 and visible chip slot) with parsed `text`. */
    const setFlowSlot = (kind, id, slot, text, typing = false, channel = 'prompt') => {
        const owner = ownerOf(kind, id)
        if (!owner) return false
        const arr = flowOf(owner, channel)
        const chipPos = []
        for (let i = 0; i < arr.length; i++) if (!isOwnEntry(arr[i]) && isVisibleEntry(arr[i], channel)) chipPos.push(i)
        const s = clamp(slot, 0, chipPos.length)
        const start = s === 0 ? 0 : chipPos[s - 1] + 1
        const end = s < chipPos.length ? chipPos[s] : arr.length
        // 숨겨진 전역 칩(db.base/db.uc가 비었을 때)은 건드리지 않고 자기 태그·줄바꿈만 교체한다.
        const hiddenChips = arr.slice(start, end).filter(e => !isOwnEntry(e))
        arr.splice(start, end - start, ...hiddenChips, ...parsePrompt(text))
        owner[channel === 'uc' ? 'uc' : 'prompt'] = serializeOwn(arr.filter(isOwnEntry))
        if (channel === 'prompt') syncOrderFromFlow(owner)
        if (typing) typed(); else changed()
        return true
    }
    /** Rows of an assembly order for callers expecting the coarser preset/self list. */
    const orderRows = (kind, id) => {
        const owner = ownerOf(kind, id)
        if (!owner) return []
        return owner.order.map(key => {
            if (key === SELF) return { key, kind: 'self', presetId: null, name: kind === 'scene' ? '씬 프롬프트' : '캐릭터 프롬프트', folder: '', prompt: owner.prompt, uc: owner.uc ?? '' }
            const preset = presetOf(key)
            return preset ? { key, kind: 'preset', presetId: key, name: preset.name, folder: preset.folder, prompt: preset.prompt, uc: preset.uc } : null
        }).filter(Boolean)
    }
    const isLinked = (kind, id, presetId) => Boolean(ownerOf(kind, id)?.flow.some(entry => entry.kind === 'preset' && entry.presetId === presetId))
    /** Where a preset linked without a chosen slot goes: after the last linked preset or base chip, or at index 0. */
    const presetSlot = flow => { const last = flow.findLastIndex(entry => entry.kind === 'preset' || entry.kind === 'base'); return last >= 0 ? last + 1 : 0 }
    /** A character's own prompt and UC joined in its flow order. */
    const characterText = character => ({
        prompt: assembleFlow(character.flow, 'prompt'),
        uc: assembleFlow(character.ucFlow, 'uc'),
    })
    const positionOf = (sceneId, characterId) => sceneOf(sceneId)?.positions[characterId] ?? 'auto'
    /** What a picture remembers of a character: its joined prompt and UC and where it stands in the scene. */
    const characterSnapshot = (entry, character) => ({ id: character.id, name: character.name, ...characterText(character), position: entry.positions[character.id] ?? 'auto' })
    /**
     * One scene resolves to one fixed set of generation values: the scene's prompt flow (including movable base) → quality tags,
     * and the UC preset → the scene's UC flow (including movable global UC, preset UCs, and scene UC).
     */
    const resolve = entry => {
        const modelId = holder(entry, 'model').model
        const values = Object.fromEntries(Object.values(PARTS).flat().filter(name => fieldSupported(name, modelId)).map(name => [name, holder(entry, name)[name]]))
        const table = model(modelId)
        const quality = table.quality.find(item => item.id === values.quality)?.prompt ?? ''
        const ucPreset = table.ucPresets.find(item => item.id === values.ucPreset)?.uc ?? ''
        return {
            sceneId: entry.id,
            // 기록에서 편집기로 설정을 복원할 때 사용하는 원본 데이터(합치기 전 씬 프롬프트·UC와 흐름)
            scenePrompt: entry.prompt, sceneUc: entry.uc ?? '', presetIds: entry.presetIds, order: [...entry.order],
            flow: clone(entry.flow), ucFlow: clone(entry.ucFlow),
            baseUnpacked: Boolean(entry.baseUnpacked), globalUcUnpacked: Boolean(entry.globalUcUnpacked), ucUnpacked: [...(entry.ucUnpacked ?? [])],
            prompt: assembleFlow(entry.flow, 'prompt', [], [quality]),
            uc: assembleFlow(entry.ucFlow, 'uc', [ucPreset]),
            characters: charactersOf(entry).map(character => characterSnapshot(entry, character)),
            ...values,
        }
    }
    const read = name => {
        const [head, index, key] = name.split('.')
        if (head === 'char' && key === 'position') { const character = charactersOf(scene())[+index]; return character ? positionOf(scene().id, character.id) : 'auto' }
        if (head === 'char') return charactersOf(scene())[+index]?.[key] ?? ''
        if (name === 'base' || name === 'uc' || name === 'count' || name === 'seed') return db[name]
        if (name === 'scene') return scene().prompt
        return holder(scene(), name)[name]
    }
    const under = (folder, root) => folder === root || folder.startsWith(`${root}/`)
    /** Scenes of the chosen folder first, then those of its subfolders; `group` is the subfolder path shown as a heading. */
    const sceneList = () => {
        const own = db.scenes.filter(entry => entry.folder === db.folder)
        const below = db.scenes.filter(entry => entry.folder !== db.folder && under(entry.folder, db.folder))
            .sort((a, b) => a.folder.localeCompare(b.folder))
        return [...own, ...below].map(entry => ({ scene: entry, group: entry.folder === db.folder ? '' : entry.folder.slice(db.folder.length + 1) }))
    }
    const sceneResults = () => session.results.filter(item => item.state.sceneId === db.sceneId)
    /** What a result remembers of the scene it was made from: the scene's own prompt, its order, its characters and their places, its parameter values. */
    const sourceOf = state => ({
        prompt: state.scenePrompt, order: state.order, characterIds: state.characters.map(character => character.id),
        positions: Object.fromEntries(state.characters.map(character => [character.id, character.position])),
        values: Object.fromEntries(Object.values(PARTS).flat().filter(name => name in state).map(name => [name, state[name]])),
    })
    const sourceKey = state => JSON.stringify(sourceOf(state))
    /** The current scene's editor values as one comparable key; `matchesEditor(result, key)` tells whether loading that result would change nothing. */
    const editorKey = () => sourceKey(resolve(scene()))
    // 결과 스냅샷은 변하지 않으므로 비교 키를 캐시해 두고 렌더링마다 다시 직렬화하지 않는다.
    const matchesEditor = (result, key) => (result.sourceKey ??= sourceKey(result.state)) === key
    const resultsOf = id => session.results.filter(item => item.state.sceneId === id)

    // ---- 지갑과 비용 ------------------------------------------------------------
    /** Anlas one picture of this snapshot costs: free up to 1024×1024 and 28 steps, then by area and steps, plus Precise pictures and Vibe pictures over four. */
    const cost = snapshot => {
        const { width, height } = sizeOf(snapshot.size)
        const area = width * height
        const steps = Number(snapshot.steps) || 0
        const base = area <= 1048576 && steps <= 28 ? 0 : Math.max(1, Math.round(20 * (area / 1048576) * (steps / 28)))
        const precise = snapshot.precise ? (snapshot.preciseImages?.length ?? 0) * 5 : 0
        const vibe = snapshot.vibe ? Math.max(0, (snapshot.vibeImages?.length ?? 0) - 4) * 2 : 0
        return base + precise + vibe
    }
    const pay = (snapshot, price) => {
        const wallet = db.wallet
        wallet.anlas = Math.max(0, wallet.anlas - price)
        if (supports('opus', snapshot.model)) wallet.opus = Math.max(0, Math.round((wallet.opus - 0.2) * 10) / 10)
    }

    // ---- 폴더 트리 -----------------------------------------------------------
    // 실제 디스크를 탐색하지 않고, 씬이 속한 폴더·사용자가 추가한 폴더·그 상위 폴더만 트리로 구성한다.
    const folderPaths = () => [...new Set([...db.folders, ...db.scenes.map(entry => entry.folder)])]
    /**
     * Rows of the folder tree in display order. `root` is 'drive' (every row hangs from its drive) or
     * 'parent' (the top rows are the nearest parents of folders that hold scenes, which is what the app shows).
     * A parent with a single child and no scenes of its own is merged into that child's row (`names` has the chain).
     */
    const folderTree = (root = db.treeRoot) => {
        const registered = new Set(folderPaths())
        const top = { children: [] }
        const nodes = new Map()
        for (const path of [...registered].sort((a, b) => a.localeCompare(b))) {
            let parent = top
            path.split('/').forEach((name, index, parts) => {
                const here = parts.slice(0, index + 1).join('/')
                let node = nodes.get(here)
                if (!node) {
                    node = { path: here, names: [name], children: [], own: 0, total: 0, registered: registered.has(here), drive: index === 0 }
                    nodes.set(here, node)
                    parent.children.push(node)
                }
                parent = node
            })
        }
        for (const entry of db.scenes) nodes.get(entry.folder).own++
        const count = node => (node.total = node.own + node.children.reduce((sum, child) => sum + count(child), 0))
        top.children.forEach(count)
        const merge = (node, keep) => {
            while (!keep && node.children.length === 1 && !node.registered) {
                const child = node.children[0]
                Object.assign(node, { path: child.path, names: [...node.names, ...child.names], children: child.children, own: child.own, registered: child.registered })
            }
            node.children.forEach(child => merge(child, false))
            return node
        }
        let roots = top.children
        if (root === 'parent') {
            // 씬이 있는 폴더의 바로 상위 폴더를 루트 노드로 삼는다. 상위 폴더가 없는 드라이브 자체는 그대로 루트가 된다.
            const found = new Set()
            const find = (node, parent) => { if (node.registered) found.add(parent ?? node); else node.children.forEach(child => find(child, node)) }
            top.children.forEach(node => find(node, null))
            roots = [...found]
            roots.forEach(node => { node.hint = node.path.split('/').slice(0, -1).join('\\') })
        }
        return roots.map(node => merge(node, true))
    }
    /** Flat rows for drawing and for keyboard movement. With a query only matching folders and their ancestors stay, all open. */
    const folderRows = (query = '', all = false) => {
        const needle = query.trim().toLowerCase()
        const closed = new Set(db.collapsed)
        const rows = []
        const matches = node => node.names.some(name => name.toLowerCase().includes(needle))
        const keep = node => !needle || matches(node) || node.children.some(keep)
        const walk = (node, depth) => {
            if (!keep(node)) return
            const open = needle || all ? true : !closed.has(node.path)
            // branch: 현재 표시 가능한 하위 폴더가 있는지 여부(검색 중에는 일치하지 않는 하위 폴더가 제외됨)
            rows.push({ ...node, depth, open, branch: node.children.some(keep), hit: Boolean(needle) && matches(node) })
            if (open) node.children.forEach(child => walk(child, depth + 1))
        }
        folderTree().forEach(node => walk(node, 0))
        return rows
    }
    /**
     * Pictures in one folder: the scenes' results saved there and the other picture files (dummy `NAIS_000123.png`).
     * `sort` is 'new' or 'name'; `page` starts at 1 and `size` 0 means everything on one page.
     * Each item is { id, name, folder, at, sceneId, result, image }; `result` is null for a file that belongs to no scene.
     */
    const imageList = (path, { sort = 'new', page = 1, size = 0 } = {}) => {
        const made = session.results.filter(result => (result.state.folder ?? sceneOf(result.state.sceneId)?.folder) === path)
            .map(result => ({ id: result.id, name: `${result.label || '이미지'}_${result.seed}.png`, folder: path, at: result.at, sceneId: result.state.sceneId, result, get image() { return result.image } }))
        const items = [...made, ...NB.backend.files(path)]
        items.sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }) : (a, b) => b.at - a.at)
        return size ? NB.paginate(items, page, size) : { items, page: 1, pages: 1, total: items.length }
    }

    // ---- 액션: 선택 ---------------------------------------------------------
    const unlinkCharacter = id => {
        scene().characterIds = scene().characterIds.filter(entry => entry !== id)
        const character = db.characters.find(entry => entry.id === id)
        // 프롬프트 없이 생성만 된 빈 캐릭터는 라이브러리에서도 제거한다.
        if (character && !character.prompt.trim() && !db.scenes.some(entry => entry.characterIds.includes(id))) {
            db.characters = db.characters.filter(entry => entry.id !== id)
            session.queue.items = db.jobs = db.jobs.filter(item => item.characterId !== id)
            touch('queue')
        }
    }
    /** Characters left without a prompt are dropped whenever the scene is left, queued or closed. */
    const pruneCharacters = () => {
        const empty = charactersOf(scene()).filter(character => !character.prompt.trim())
        if (!empty.length) return
        empty.forEach(character => unlinkCharacter(character.id))
        changed()
    }
    const openFolder = path => {
        // 고른 폴더의 조상은 펼쳐 둔다.
        db.collapsed = db.collapsed.filter(item => !under(path, item) || item === path)
    }
    const seen = id => { if (session.fresh.delete(id)) touch('fresh') }
    // 프리셋 화면의 '쓰는 곳'에는 캐릭터도 섞여 있어, 씬이 아닌 id는 고르지 않는다.
    const selectScene = id => {
        if (id === db.sceneId || !sceneOf(id)) return
        pruneCharacters()
        session.undo = null
        db.sceneId = id
        if (!under(scene().folder, db.folder)) { db.folder = scene().folder; openFolder(db.folder) }
        session.shot = 0
        if (session.history.open) seen(id)
        save()
        touch('select', 'shot')
    }
    const selectFolder = path => {
        pruneCharacters()
        db.folder = path
        openFolder(path)
        const first = sceneList()[0]
        if (first && !under(scene().folder, path)) { db.sceneId = first.scene.id; session.shot = 0; session.undo = null }
        save()
        touch('select', 'shot')
    }
    const toggleFolder = (path, open) => {
        const closed = db.collapsed.includes(path)
        if (open === !closed) return
        db.collapsed = closed ? db.collapsed.filter(item => item !== path) : [...db.collapsed, path]
        save()
        touch('view')
    }
    const addFolder = raw => {
        const path = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '')
        if (!/^[A-Za-z]:(\/|$)/.test(path)) return null
        const clean = path[0].toUpperCase() + path.slice(1)
        if (!db.folders.includes(clean)) { db.folders.push(clean); touch('folders') }
        selectFolder(clean)
        return clean
    }
    const COLS = [2, 4, 8]
    const setView = view => { db.view = view; save(); touch('view') }
    const setCols = cols => { const next = COLS.includes(Number(cols)) ? Number(cols) : 4; if (db.cols === next) return; db.cols = next; save(); touch('view') }
    const setTreeRoot = root => { db.treeRoot = root; save(); touch('view') }
    const setPage = key => { closeHistory(); session.page = key; touch('page') }
    /** A size the user dragged (`tree`, `sheet`, `board`, in px); null puts the default back. */
    const setLayout = (name, value) => {
        if (value === null) delete db.layout[name]; else db.layout[name] = Math.round(value)
        save()
        touch('layout')
    }
    const setStep = step => {
        if (session.step === step) return
        if (session.step === 'chars') pruneCharacters()
        session.step = step
        touch('step')
    }
    /** Opens the sheet on the current scene. `from` ('' | 'production') is kept while the sheet stays open unless given again. */
    const openSheet = (view, from) => {
        const sheet = session.sheet
        if (!sheet.open || from !== undefined) sheet.from = from ?? ''
        Object.assign(sheet, { open: true, kind: 'scene' })
        if (view) sheet.view = view
        touch('sheet')
    }
    const editScene = (id, from = '') => { selectScene(id); openSheet('editor', from) }
    /** Opens the editing place on a character instead of the scene. False when there is no such character. */
    const editCharacter = (id, from = '') => {
        if (!characterOf(id)) return false
        Object.assign(session.sheet, { open: true, kind: 'character', characterId: id, from })
        touch('sheet')
        return true
    }
    /** Closes the sheet and returns where it was opened from, which stays in `session.sheet.from` so focus can go back there. */
    const closeSheet = () => {
        if (!session.sheet.open) return ''
        pruneCharacters()
        session.sheet.open = false
        touch('sheet')
        return session.sheet.from
    }
    const showResult = index => {
        session.shot = clamp(index, 0, Math.max(0, sceneResults().length - 1))
        touch('shot')
    }
    const openHistory = () => { session.history.open = true; seen(db.sceneId); touch('history') }
    function closeHistory() {
        if (!session.history.open) return
        Object.assign(session.history, { open: false, actual: false })
        touch('history')
    }
    const setHistory = patch => { Object.assign(session.history, patch); touch('history') }
    const openProduction = () => { session.production.open = true; touch('production') }
    const closeProduction = () => { session.production.open = false; touch('production') }
    const setProductionView = view => { session.production.view = view; touch('production') }
    const freshOf = sceneId => session.fresh.get(sceneId) ?? 0

    // ---- 액션: 편집 ---------------------------------------------------------
    const write = (name, value) => {
        const [head, index, key] = name.split('.')
        if (name === 'model') { setModel(value); return }
        if (head === 'char' && key === 'position') { const character = charactersOf(scene())[+index]; if (character) setPosition(scene().id, character.id, value); return }
        if (head === 'char') { const character = charactersOf(scene())[+index]; if (character) { if (key === 'prompt') syncFlowFromPrompt(character, value); else character[key] = value } }
        else if (name === 'base' || name === 'uc' || name === 'count' || name === 'seed') db[name] = value
        else if (name === 'scene') syncFlowFromPrompt(scene(), value)
        else holder(scene(), name)[name] = value
        if (COST_FIELDS.includes(name)) changed('queue'); else if (typeof value === 'string') typed(); else changed()
    }
    /** Switches the current scene's model and puts that model's default Steps and Guidance in; a sampler or noise it lacks falls back to its first. */
    function setModel(id) {
        const table = model(id)
        if (!table) return false
        const values = holder(scene(), 'model')
        Object.assign(values, { model: id, steps: table.steps, guidance: table.guidance })
        if (!table.samplers.includes(values.sampler)) values.sampler = table.samplers[0]
        if (table.noises.length && !table.noises.includes(values.noise)) values.noise = table.noises[0]
        changed('queue')
        return true
    }
    /** Writes a custom resolution on the current scene, rounded to multiples of 64. Returns the written value. */
    const setSize = (width, height) => {
        const side = value => clamp(Math.round((Number(value) || 0) / 64) * 64, 64, 2048)
        const value = `${side(width)}×${side(height)}`
        holder(scene(), 'size').size = value
        changed('queue')
        return value
    }
    /** Where a character stands in a scene: 'auto' or a cell of the 5×5 grid ('A1' … 'E5', column then row). */
    function setPosition(sceneId, characterId, cell) {
        const entry = sceneOf(sceneId)
        if (!entry || (cell !== 'auto' && !CELL.test(cell))) return false
        if (cell === 'auto') delete entry.positions[characterId]; else entry.positions[characterId] = cell
        changed()
        return true
    }
    /** Adds a picture ({ name, src }: a thumbnail data URL) to a reference type of the current scene and turns that type on. */
    const addRefImage = (type, image) => {
        const field = `${type}Images`
        const values = holder(scene(), field)
        const added = { id: uid('ref'), name: image.name, src: image.src }
        values[field] = [...values[field], added]
        values[type] = true
        changed('queue')
        return added
    }
    const removeRefImage = (type, imageId) => {
        const field = `${type}Images`
        const values = holder(scene(), field)
        values[field] = values[field].filter(image => image.id !== imageId)
        changed('queue')
    }
    /** Links a preset into the flow right after visible index `after` (or at the default preset slot). Returns its new visible index, or -1. */
    const linkPreset = (kind, id, presetId, after) => {
        const owner = ownerOf(kind, id)
        if (!owner || !presetOf(presetId) || isLinked(kind, id, presetId)) return -1
        const vis = flowItems(kind, id, 'prompt')
        const at = after === undefined ? presetSlot(owner.flow)
            : after < 0 ? 0
            : after >= vis.length ? owner.flow.length
            : vis[after].flowIndex + 1
        owner.flow.splice(clamp(at, 0, owner.flow.length), 0, { kind: 'preset', presetId })
        owner.ucUnpacked = (owner.ucUnpacked ?? []).filter(pid => pid !== presetId)
        syncUcPresets(owner)
        syncOrderFromFlow(owner)
        changed()
        return flowItems(kind, id, 'prompt').findIndex(e => e.kind === 'preset' && e.presetId === presetId)
    }
    const unlinkPreset = (kind, id, presetId) => {
        const owner = ownerOf(kind, id)
        if (presetId === SELF || !isLinked(kind, id, presetId)) return false
        owner.flow = owner.flow.filter(entry => !(entry.kind === 'preset' && entry.presetId === presetId))
        owner.ucUnpacked = (owner.ucUnpacked ?? []).filter(pid => pid !== presetId)
        syncUcPresets(owner)
        syncOrderFromFlow(owner)
        changed()
        return true
    }
    /** Moves a visible flow item (`base`, `globalUc`, `preset`, `tag`, or `break`) from `from` to `to` on `channel` ('prompt' | 'uc'). */
    const moveFlow = (kind, id, from, to, channel = 'prompt') => {
        const owner = ownerOf(kind, id)
        if (!owner) return -1
        const vis = flowItems(kind, id, channel)
        if (from < 0 || from >= vis.length) return -1
        const dest = clamp(to, 0, vis.length - 1)
        if (dest === from) return from
        const arr = flowOf(owner, channel)
        const rawFrom = vis[from].flowIndex
        const rawDest = vis[dest].flowIndex
        const [moved] = arr.splice(rawFrom, 1)
        arr.splice(rawDest, 0, moved)
        owner[channel === 'uc' ? 'uc' : 'prompt'] = serializeOwn(arr.filter(isOwnEntry))
        if (channel === 'prompt') syncOrderFromFlow(owner)
        changed('select')
        return dest
    }
    /** Inserts a line break after visible index `at`, or removes it if `at` is already a line break. Returns the resulting visible cursor index. */
    const toggleBreak = (kind, id, at, channel = 'prompt') => {
        const owner = ownerOf(kind, id)
        if (!owner) return -1
        const vis = flowItems(kind, id, channel)
        const arr = flowOf(owner, channel)
        if (vis[at]?.kind === 'break') {
            arr.splice(vis[at].flowIndex, 1)
            owner[channel === 'uc' ? 'uc' : 'prompt'] = serializeOwn(arr.filter(isOwnEntry))
            changed('select')
            return Math.min(at, Math.max(0, vis.length - 2))
        }
        const rawPos = at >= 0 && at < vis.length ? vis[at].flowIndex + 1 : arr.length
        arr.splice(clamp(rawPos, 0, arr.length), 0, { kind: 'break' })
        owner[channel === 'uc' ? 'uc' : 'prompt'] = serializeOwn(arr.filter(isOwnEntry))
        changed('select')
        return clamp(at + 1, 0, flowItems(kind, id, channel).length - 1)
    }
    /** Removes a preset or line-break item at visible `index` from `channel` ('prompt' unlinks preset; 'uc' removes it from UC only). */
    const dropFlow = (kind, id, index, channel = 'prompt') => {
        const owner = ownerOf(kind, id)
        const item = flowItems(kind, id, channel)[index]
        if (!owner || !item) return false
        if (item.kind === 'preset') {
            if (channel === 'uc') {
                owner.ucFlow = owner.ucFlow.filter(e => !(e.kind === 'preset' && e.presetId === item.presetId))
                owner.ucUnpacked = [...new Set([...(owner.ucUnpacked ?? []), item.presetId])]
                changed('select')
                return true
            }
            return unlinkPreset(kind, id, item.presetId)
        }
        if (item.kind === 'break') { toggleBreak(kind, id, index, channel); return true }
        return false
    }
    /** Saves edited preset content as a brand-new preset and swaps the owner's link to it in place (original preset untouched). */
    const forkPreset = (kind, id, oldPresetId, { folder, name, prompt, uc }) => {
        const owner = ownerOf(kind, id)
        const cleanName = String(name ?? '').trim()
        if (!owner || !cleanName) return null
        const created = { id: uid('p'), folder: String(folder ?? '').trim() || NO_FOLDER, name: cleanName, prompt: String(prompt ?? ''), uc: String(uc ?? '') }
        db.presets.push(created)
        const at = owner.flow.findIndex(entry => entry.kind === 'preset' && entry.presetId === oldPresetId)
        if (at >= 0) owner.flow[at] = { kind: 'preset', presetId: created.id }
        else owner.flow.splice(presetSlot(owner.flow), 0, { kind: 'preset', presetId: created.id })
        const ucAt = owner.ucFlow.findIndex(entry => entry.kind === 'preset' && entry.presetId === oldPresetId)
        if (ucAt >= 0) {
            if (created.uc.trim()) owner.ucFlow[ucAt] = { kind: 'preset', presetId: created.id }
            else owner.ucFlow.splice(ucAt, 1)
        }
        syncUcPresets(owner)
        syncOrderFromFlow(owner)
        changed('select')
        return created
    }
    /** Expands a preset's (optionally edited) tags into `channel` at the same spot. On 'uc', leaves the positive prompt link intact. */
    const unpackPreset = (kind, id, presetId, customText, channel = 'prompt') => {
        const owner = ownerOf(kind, id)
        const preset = presetOf(presetId)
        if (!owner || !preset) return false
        const arr = flowOf(owner, channel)
        const at = arr.findIndex(entry => entry.kind === 'preset' && entry.presetId === presetId)
        if (at < 0) return false
        const pieces = parsePrompt(customText ?? (channel === 'uc' ? preset.uc : preset.prompt))
        arr.splice(at, 1, ...pieces)
        owner[channel === 'uc' ? 'uc' : 'prompt'] = serializeOwn(arr.filter(isOwnEntry))
        if (channel === 'uc') {
            owner.ucUnpacked = [...new Set([...(owner.ucUnpacked ?? []), presetId])]
        } else {
            syncUcPresets(owner)
            syncOrderFromFlow(owner)
        }
        changed('select')
        return true
    }
    /** Expands `base` (prompt) or `globalUc` (uc) directly into this scene's flow so only this scene diverges from the global value. */
    const unpackGlobal = (kind, id, channel, customText) => {
        const owner = ownerOf(kind, id)
        if (!owner) return false
        const targetKind = channel === 'uc' ? 'globalUc' : 'base'
        const arr = flowOf(owner, channel)
        const at = arr.findIndex(entry => entry.kind === targetKind)
        if (at < 0) return false
        const fallback = channel === 'uc' ? db.uc : db.base
        arr.splice(at, 1, ...parsePrompt(customText ?? fallback))
        if (channel === 'uc') { owner.globalUcUnpacked = true; owner.uc = serializeOwn(arr.filter(isOwnEntry)) }
        else { owner.baseUnpacked = true; owner.prompt = serializeOwn(arr.filter(isOwnEntry)); syncOrderFromFlow(owner) }
        changed('select')
        return true
    }
    /** Expands the scene's active model UC preset (Heavy/Light/etc.) into scene UC tags and sets ucPreset to 'none'. */
    const unpackUcPreset = (id, customText) => {
        const entry = sceneOf(id)
        if (!entry) return false
        const table = modelOf(entry)
        const presetId = holder(entry, 'ucPreset').ucPreset
        const found = table?.ucPresets.find(item => item.id === presetId)
        const text = customText ?? found?.uc ?? ''
        if (!text.trim()) return false
        holder(entry, 'ucPreset').ucPreset = 'none'
        entry.ucFlow.splice(0, 0, ...parsePrompt(text))
        entry.uc = serializeOwn(entry.ucFlow.filter(isOwnEntry))
        changed('select', 'queue')
        return true
    }
    /** Moves a row in the legacy coarse order (kept for API compatibility). */
    const moveOrder = (kind, id, index, direction) => moveFlow(kind, id, index, index + direction)
    /** The board's toggle on the current scene. A newly linked preset goes after the last linked preset. */
    const toggleLink = (kind, id) => {
        const entry = scene()
        if (kind === 'character') {
            entry.characterIds = entry.characterIds.includes(id) ? entry.characterIds.filter(item => item !== id) : [...entry.characterIds, id]
            changed()
            return
        }
        if (!unlinkPreset('scene', entry.id, id)) linkPreset('scene', entry.id, id)
    }
    const togglePart = part => {
        const entry = scene()
        if (db.pins.includes(part)) {
            // 공통 설정 값을 이 씬의 개별 값으로 복사한 뒤 공통 묶음에서 분리한다.
            for (const name of PARTS[part]) entry.own[name] = db.shared[name]
            db.pins = db.pins.filter(item => item !== part)
        } else {
            for (const name of PARTS[part]) db.shared[name] = entry.own[name]
            db.pins.push(part)
        }
        changed('queue')
        notice(`${PART_NAMES[part]} · ${db.pins.includes(part) ? '공통(모든 씬)' : '이 씬만'}`)
    }
    const setPart = (part, shared) => { if (db.pins.includes(part) !== shared) togglePart(part) }
    /**
     * Loads a result back into the editor: the scene's prompt, its order, its characters and their places, its parameter values.
     * The seed is not loaded (it is a production setting, not the scene's). Presets and characters that no longer exist cannot be linked again,
     * and settings the result's model did not have keep their current values.
     * Returns false when nothing would change. It can be taken back with `undoRestore` until anything else is changed.
     */
    const restoreResult = result => {
        const entry = db.scenes.find(candidate => candidate.id === result?.state.sceneId)
        if (!entry) return false
        if (matchesEditor(result, sourceKey(resolve(entry)))) { notice('현재 편집 중인 값과 같은 기록이에요'); return false }
        const source = sourceOf(result.state)
        const before = { sceneId: entry.id, prompt: entry.prompt, uc: entry.uc ?? '', order: [...entry.order], flow: clone(entry.flow), ucFlow: clone(entry.ucFlow), baseUnpacked: Boolean(entry.baseUnpacked), globalUcUnpacked: Boolean(entry.globalUcUnpacked), ucUnpacked: [...(entry.ucUnpacked ?? [])], characterIds: entry.characterIds, positions: clone(entry.positions), own: clone(entry.own), shared: clone(db.shared) }
        entry.prompt = source.prompt
        entry.uc = result.state.sceneUc ?? ''
        entry.baseUnpacked = Boolean(result.state.baseUnpacked)
        entry.globalUcUnpacked = Boolean(result.state.globalUcUnpacked)
        entry.ucUnpacked = [...(result.state.ucUnpacked ?? [])]
        entry.flow = Array.isArray(result.state.flow)
            ? clone(result.state.flow).filter(item => item.kind !== 'preset' || presetOf(item.presetId))
            : [...(entry.baseUnpacked ? [] : [{ kind: 'base' }]), ...source.order.filter(key => key === SELF || presetOf(key)).flatMap(key => key === SELF ? parsePrompt(source.prompt) : [{ kind: 'preset', presetId: key }])]
        if (!entry.baseUnpacked && !entry.flow.some(item => item.kind === 'base')) entry.flow.unshift({ kind: 'base' })
        entry.ucFlow = Array.isArray(result.state.ucFlow)
            ? clone(result.state.ucFlow).filter(item => item.kind !== 'preset' || presetOf(item.presetId))
            : [...(entry.globalUcUnpacked ? [] : [{ kind: 'globalUc' }]), ...parsePrompt(entry.uc)]
        syncUcPresets(entry)
        syncOrderFromFlow(entry)
        entry.characterIds = source.characterIds.filter(id => characterOf(id))
        entry.positions = Object.fromEntries(Object.entries(source.positions).filter(([id, cell]) => characterOf(id) && cell !== 'auto'))
        // 공통으로 묶인 파트는 공통 값에 반영된다(해당 필드를 직접 수정한 것과 동일).
        for (const [name, value] of Object.entries(source.values)) holder(entry, name)[name] = value
        changed('select', 'queue')
        session.undo = before
        return true
    }
    const useSeed = seed => { db.seed = String(seed); changed() }
    const undoRestore = () => {
        const before = session.undo
        const entry = before && db.scenes.find(candidate => candidate.id === before.sceneId)
        session.undo = null
        if (!entry) return false
        Object.assign(entry, { prompt: before.prompt, uc: before.uc, order: before.order, flow: before.flow, ucFlow: before.ucFlow, baseUnpacked: before.baseUnpacked, globalUcUnpacked: before.globalUcUnpacked, ucUnpacked: before.ucUnpacked, characterIds: before.characterIds, positions: before.positions, own: before.own })
        db.shared = before.shared
        changed('select', 'queue')
        return true
    }
    const addCharacter = prompt => {
        const character = adopt({ id: uid('c'), folder: NO_FOLDER, name: `캐릭터 ${db.characters.length + 1}`, prompt, uc: '', order: [SELF] })
        db.characters.push(character)
        scene().characterIds.push(character.id)
        changed()
        return character
    }
    const removeCharacter = id => { unlinkCharacter(id); changed() }
    const newScene = () => {
        const entry = adopt({ id: uid('scene'), folder: db.folder, name: `씬 ${db.scenes.length + 1}`, prompt: '', order: [SELF], characterIds: [], positions: {}, own: clone(scene().own) })
        db.scenes.push(entry)
        if (!db.folders.includes(db.folder)) db.folders.push(db.folder)
        changed('folders')
        selectScene(entry.id)
        return entry
    }
    const namePreset = (preset, text) => {
        const slash = text.indexOf('/')
        const name = (slash >= 0 ? text.slice(slash + 1) : text).trim()
        if (!name) return false
        preset.folder = slash > 0 ? text.slice(0, slash).trim() : preset.folder || '미분류'
        preset.name = name
        return true
    }
    /** Renames a scene, or rewrites a preset or character; `values` is { name, prompt, uc }. False means the name was not usable. */
    const updateItem = (kind, id, values) => {
        const item = { preset: db.presets, scene: db.scenes, character: db.characters }[kind].find(entry => entry.id === id)
        const name = values.name.trim()
        if (!item || !name) return false
        if (kind === 'preset') { if (!namePreset(item, name)) return false } else item.name = name
        if (kind !== 'scene') { item.prompt = values.prompt; item.uc = values.uc }
        changed('select')
        return true
    }
    /** Turns the scene prompt into a preset linked in its place, and empties the prompt so the text is not joined twice. */
    const presetFromScene = name => {
        const entry = scene()
        const preset = { id: uid('p'), folder: db.presets.at(-1)?.folder ?? '미분류', name: '', prompt: entry.prompt.trim(), uc: '' }
        if (!preset.prompt || !namePreset(preset, name.trim())) return null
        db.presets.push(preset)
        const firstOwn = entry.flow.findIndex(isOwnEntry)
        entry.flow = entry.flow.filter(item => !isOwnEntry(item))
        entry.flow.splice(firstOwn < 0 ? entry.flow.length : Math.min(firstOwn, entry.flow.length), 0, { kind: 'preset', presetId: preset.id })
        entry.prompt = ''
        syncUcPresets(entry)
        syncOrderFromFlow(entry)
        changed('select')
        return preset
    }

    // ---- 액션: 자료(프리셋·캐릭터) 관리 화면과 휴지통 ---------------------------
    // 프리셋과 캐릭터는 같은 모양(id, folder, name, prompt, uc)이라 한 벌의 액션을 함께 쓴다. 지운 항목은 휴지통(db.trash)으로 옮긴다.
    const LIB = {
        preset: { list: 'presets', word: '프리셋', prefix: 'p' },
        character: { list: 'characters', word: '캐릭터', prefix: 'c' },
    }
    const NO_FOLDER = '미분류'
    const libItems = kind => db[LIB[kind].list]
    const libItem = (kind, id) => libItems(kind).find(entry => entry.id === id)
    /** Folder names in the order they were first used; folders made empty on purpose are kept too. */
    const libFolders = kind => [...new Set([...libItems(kind).map(entry => entry.folder || NO_FOLDER), ...db.libFolders[kind]])]
    /** Where a preset is used: { scenes, characters }. A character is used only by scenes. */
    const usedIn = (kind, id) => kind === 'preset'
        ? { scenes: db.scenes.filter(entry => entry.presetIds.includes(id)), characters: db.characters.filter(entry => entry.presetIds.includes(id)) }
        : { scenes: db.scenes.filter(entry => entry.characterIds.includes(id)), characters: [] }
    /** The scenes, then the characters, that use a preset or a character. */
    const usedBy = (kind, id) => { const used = usedIn(kind, id); return [...used.scenes, ...used.characters] }
    // 되살릴 때 같은 자리에 넣으려고 지우기 전의 연결과 흐름 위치를 적어 둔다.
    const linksOf = (kind, id) => kind === 'preset'
        ? [...db.scenes.map(entry => ['scene', entry]), ...db.characters.map(entry => ['character', entry])]
            .filter(([, owner]) => owner.presetIds.includes(id))
            .map(([type, owner]) => ({ kind: type, id: owner.id, at: owner.flow.findIndex(item => item.kind === 'preset' && item.presetId === id) }))
        : db.scenes.filter(entry => entry.characterIds.includes(id)).map(entry => ({ kind: 'scene', id: entry.id, at: entry.characterIds.indexOf(id) }))
    const addItem = (kind, folder, values = {}) => {
        const item = { id: uid(LIB[kind].prefix), folder: folder || NO_FOLDER, name: `새 ${LIB[kind].word} ${libItems(kind).length + 1}`, prompt: '', uc: '', ...values }
        libItems(kind).push(kind === 'character' ? adopt(item) : item)
        changed()
        return item
    }
    const copyItems = (kind, ids) => {
        const copies = ids.map(id => libItem(kind, id)).filter(Boolean).map(item => ({ ...clone(item), id: uid(LIB[kind].prefix), name: `${item.name} 복사` }))
        if (kind === 'character') copies.forEach(adopt)
        libItems(kind).push(...copies)
        if (copies.length) changed()
        return copies
    }
    /** `typing` true is a keystroke in a text box: saved at once, but the heavy blocks wait for the typing to pause. */
    const patchItem = (kind, id, patch, typing = false) => {
        const item = libItem(kind, id)
        if (!item) return
        if (kind === 'character' && 'prompt' in patch) {
            const { prompt, ...rest } = patch
            Object.assign(item, rest)
            syncFlowFromPrompt(item, prompt)
        } else Object.assign(item, patch)
        if (kind === 'preset' && 'uc' in patch) syncAllUcFlows()
        if (typing) typed(); else changed('queue')
    }
    const moveItems = (kind, ids, folder) => {
        const name = folder.trim() || NO_FOLDER
        for (const id of ids) { const item = libItem(kind, id); if (item) item.folder = name }
        changed()
        return name
    }
    const addLibFolder = (kind, name) => {
        const text = name.trim()
        if (!text || libFolders(kind).includes(text)) return null
        db.libFolders[kind].push(text)
        changed()
        return text
    }
    const renameLibFolder = (kind, from, to) => {
        const text = to.trim()
        if (!text || text === from || libFolders(kind).includes(text)) return false
        for (const item of libItems(kind)) if ((item.folder || NO_FOLDER) === from) item.folder = text
        db.libFolders[kind] = db.libFolders[kind].map(entry => entry === from ? text : entry)
        changed()
        return true
    }
    /** Moves presets or characters to the trash. Their links to scenes and characters are remembered so that restoring puts them back in place. */
    const removeItems = (kind, ids) => {
        const { list } = LIB[kind]
        const gone = db[list].filter(entry => ids.includes(entry.id))
        if (!gone.length) return []
        // 지우는 캐릭터로 만들던 작업은 대기열의 제거 경로로 빼서(만드는 중인 1장은 받아 남긴다) 되살릴 때 함께 돌려놓는다.
        const jobs = kind === 'character' ? dropJobs(db.jobs.filter(job => ids.includes(job.characterId)).map(job => job.id)) : []
        const entries = gone.map(item => {
            const links = linksOf(kind, item.id)
            return { id: uid('t'), kind, name: item.name, where: item.folder || NO_FOLDER, at: Date.now(), item, links, sceneIds: links.filter(link => link.kind === 'scene').map(link => link.id),
                jobs: jobs.filter(job => job.characterId === item.id) }
        })
        db[list] = db[list].filter(entry => !ids.includes(entry.id))
        if (kind === 'preset') for (const owner of [...db.scenes, ...db.characters]) {
            owner.flow = owner.flow.filter(item => !(item.kind === 'preset' && ids.includes(item.presetId)))
            syncUcPresets(owner)
            syncOrderFromFlow(owner)
        }
        else for (const entry of db.scenes) entry.characterIds = entry.characterIds.filter(id => !ids.includes(id))
        db.trash.unshift(...entries)
        changed('select', 'queue', 'trash')
        return entries
    }
    /** Puts trash entries back where they were. Entries of things the draft does not keep (pictures, scenes, folders) are only taken off the list. */
    const restoreTrash = ids => {
        const back = db.trash.filter(entry => ids.includes(entry.id))
        for (const entry of back) {
            if (!LIB[entry.kind]) continue
            const { list } = LIB[entry.kind]
            const item = entry.kind === 'character' ? adopt(entry.item) : entry.item
            if (!db[list].some(other => other.id === item.id)) db[list].push(item)
            // 이전 판의 휴지통 항목에는 씬 목록(sceneIds)만 있어, 그때처럼 프리셋은 마지막 프리셋 뒤에, 캐릭터는 끝에 다시 잇는다.
            const links = entry.links ?? entry.sceneIds.map(id => ({ kind: 'scene', id, at: null }))
            for (const link of links) {
                const owner = ownerOf(link.kind, link.id)
                if (!owner) continue
                if (entry.kind === 'preset') {
                    if (isLinked(link.kind, link.id, item.id)) continue
                    const at = clamp(link.at ?? presetSlot(owner.flow), 0, owner.flow.length)
                    owner.flow.splice(at, 0, { kind: 'preset', presetId: item.id })
                    syncUcPresets(owner)
                    syncOrderFromFlow(owner)
                } else if (!owner.characterIds.includes(item.id)) {
                    owner.characterIds.splice(Math.min(link.at ?? owner.characterIds.length, owner.characterIds.length), 0, item.id)
                }
            }
            if (entry.jobs?.length) restoreJobs(entry.jobs.filter(job => sceneOf(job.sceneId)))
        }
        db.trash = db.trash.filter(entry => !ids.includes(entry.id))
        changed('select', 'trash')
        return back.length
    }
    /** Swaps in a whole saved database (restoring a backup). The pending save is dropped so that it cannot write the old data back. */
    const replaceAll = data => { clearTimeout(saveTimer); saveTimer = 0; db = data; NB.backend.save(data) }
    /** Deletes trash entries for good; with no `ids`, all of them. */
    const purgeTrash = ids => { db.trash = ids ? db.trash.filter(entry => !ids.includes(entry.id)) : []; changed('trash') }

    // ---- 액션: 대기열 -------------------------------------------------------
    // 작업 1건은 "씬 1개(및 교체 적용할 캐릭터 1명) × 장수"이며, 같은 씬·캐릭터 조합의 작업은 중복 생성하지 않는다.
    // 파라미터는 대기열 추가 시점이 아니라 실제 생성 시점에 읽으므로, 실행 중 씬을 수정하면 남은 이미지부터 수정본이 반영된다.
    // 작업 목록은 영속 저장되며(db.jobs), 완료된 작업도 비우기 전까지 유지되어 진행 현황과 오류 여부를 확인할 수 있다.
    const queue = session.queue
    const COUNT_MAX = 9999
    const seedOf = () => { const text = String(db.seed).trim(); return text === '' || !Number.isFinite(Number(text)) ? null : Math.max(0, Math.floor(Number(text))) }
    /** `characterId` null is the scene as it is linked; an id swaps that character in for the scene's own. */
    const jobOf = (sceneId, characterId = null) => queue.items.find(item => item.sceneId === sceneId && item.characterId === characterId)
    const jobName = job => `${sceneOf(job.sceneId)?.name ?? '삭제된 씬'}${job.characterId ? ` × ${characterOf(job.characterId)?.name ?? '삭제된 캐릭터'}` : ''}`
    /** Where a job's pictures go: its own folder or the scene's, plus the sub-folder rule of the run. */
    const jobFolder = job => {
        const base = job.folder ?? sceneOf(job.sceneId)?.folder ?? ''
        const sub = db.run.sub === 'scene' ? sceneOf(job.sceneId)?.name : db.run.sub === 'character' ? characterOf(job.characterId)?.name : ''
        return sub ? `${base}/${sub}` : base
    }
    /** The values a job generates with right now; null when its scene or character is gone. */
    const jobSnapshot = job => {
        const entry = sceneOf(job.sceneId)
        const character = job.characterId ? characterOf(job.characterId) : null
        if (!entry || (job.characterId && !character)) return null
        const snapshot = resolve(entry)
        if (character) {
            snapshot.characters = [characterSnapshot(entry, character)]
            // 캐릭터별 레퍼런스가 켜져 있으면 씬의 레퍼런스 설정 대신 캐릭터 설정을 적용한다.
            if (character.precise && fieldSupported('precise', snapshot.model)) Object.assign(snapshot, { precise: true, preciseStrength: character.preciseStrength ?? 0.6, preciseImages: character.refImages ?? [] })
        }
        if (job.extra.trim()) snapshot.prompt = join([snapshot.prompt, job.extra])
        return Object.assign(snapshot, { jobId: job.id, folder: jobFolder(job) })
    }
    /** Anlas one picture of a scene (as linked, or with a character swapped in) costs right now. */
    const pairCost = (sceneId, characterId = null) => {
        const snapshot = jobSnapshot({ id: '', sceneId, characterId, extra: '', folder: null })
        return snapshot ? cost(snapshot) : 0
    }
    const shotsOf = jobId => queue.shots.get(jobId) ?? []
    const waiting = () => queue.items.filter(item => item.state === 'wait' || item.state === 'run')
    const unfinished = () => queue.items.filter(item => item.state !== 'done')
    const queuedItem = id => queue.items.find(item => item.sceneId === id && item.state !== 'done')
    const queueOrders = id => unfinished().flatMap((item, index) => item.sceneId === id ? [index + 1] : [])
    const delayAverage = () => db.run.delay === 'fixed' ? db.run.fixed * 1000 : db.run.delay === 'random' ? (db.run.min + db.run.max) * 500 : 0
    /**
     * Counts over the whole queue. `leftMs` guesses the time the waiting pictures still take, pauses between them included;
     * `cost` is the Anlas those pictures are expected to take; `scenes` and `characters` count the scenes and swapped-in characters of unfinished jobs.
     */
    const queueStats = () => {
        const stats = { jobs: queue.items.length, finished: 0, errors: 0, total: 0, done: 0, left: 0, cost: 0, scenes: 0, characters: 0 }
        const scenes = new Set()
        const characters = new Set()
        for (const item of queue.items) {
            stats.total += item.count
            stats.done += Math.min(item.done, item.count)
            if (item.state !== 'done') { scenes.add(item.sceneId); if (item.characterId) characters.add(item.characterId) }
            if (item.state === 'done') stats.finished++
            else if (item.state === 'error') stats.errors++
            else {
                const left = Math.max(0, item.count - item.done)
                const snapshot = left && jobSnapshot(item)
                stats.left += left
                if (snapshot) stats.cost += left * cost(snapshot)
            }
        }
        Object.assign(stats, { scenes: scenes.size, characters: characters.size })
        stats.leftMs = stats.left * ((queue.averageMs || NB.backend.typicalMs) + delayAverage())
        return stats
    }
    const queueTotal = () => queueStats().total
    const queueDone = () => queueStats().done

    /** Puts the waiting jobs in the order of the run (by character or by scene). Finished, running and failed ones keep their place. */
    const arrange = () => {
        const rows = db.scenes.map(entry => entry.id)
        const columns = [null, ...db.characters.map(entry => entry.id)]
        const rank = item => { const row = rows.indexOf(item.sceneId), column = columns.indexOf(item.characterId); return db.run.order === 'scene' ? [row, column] : [column, row] }
        const sorted = queue.items.filter(item => item.state === 'wait').map(item => ({ item, rank: rank(item) }))
            .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]).map(entry => entry.item)
        let next = 0
        queue.items.forEach((item, index) => { if (item.state === 'wait') queue.items[index] = sorted[next++] })
    }
    const setItems = list => { queue.items = db.jobs = list }
    /** A queue change: written back and redrawn, without the heavy `data` redraw. */
    const saved = (...topics) => { save(); touch('queue', ...topics) }
    // 실행 중인 작업은 다음 이미지를 고를 때 완료로 전환된다(nextJob). 그 외 작업은 목표 장수나 완료 수가 바뀔 때 여기서 상태를 맞춘다.
    const settle = job => {
        // 제외 표시를 해제해 완료 수가 목표 장수를 넘으면, 생성된 이미지를 유지하기 위해 목표 장수도 함께 늘린다.
        if (job.done > job.count) job.count = job.done
        if (job.state === 'run') return
        if (job.done >= job.count) Object.assign(job, { state: 'done', error: '', tries: 0 })
        else if (job.state === 'done') job.state = 'wait'
    }
    const clearWait = () => { clearTimeout(queue.timer); Object.assign(queue, { timer: 0, nextAt: 0 }) }
    // 이미지 간 대기 타이머만 남은 상태에서 대기 작업이 모두 제거되면 즉시 실행을 종료한다. 만드는 중인 1장이 있으면 그 장을 받은 뒤 끝난다.
    const endIfIdle = () => { if (queue.running && !queue.job && !nextJob()) { clearWait(); finish() } }
    /** Sets how many pictures a scene (as linked, or with a character swapped in) should end up with. Returns the job, or null when it cannot be queued. */
    const setJob = (sceneId, characterId, count) => {
        let job = jobOf(sceneId, characterId)
        if (!job) {
            const entry = sceneOf(sceneId)
            if (characterId && !characterOf(characterId)) return null
            if (!entry || !resolve(entry).prompt) { notice('프롬프트가 비어 있어요'); return null }
            // done은 채택된 유효 장수(제외 표시하면 감소), made는 지금까지 생성한 총 장수(시드 증가용)다.
            job = { id: uid('q'), sceneId, characterId, count: 0, done: 0, made: 0, state: 'wait', folder: null, extra: '', error: '', tries: 0 }
            queue.items.push(job)
        }
        // 이미 완료된 장수와 현재 생성 중인 장수 아래로는 목표 장수를 줄일 수 없다.
        job.count = clamp(Math.round(count) || 1, Math.max(1, job.done + (job.state === 'run' ? 1 : 0)), COUNT_MAX)
        if (job.state === 'error') Object.assign(job, { state: 'wait', error: '', tries: 0 })
        settle(job)
        arrange()
        saved()
        return job
    }
    /** Takes jobs out of the queue (their pictures stay; a picture being made is still received). Returns them so the caller can offer to put them back. */
    const dropJobs = ids => {
        const dropped = queue.items.filter(item => ids.includes(item.id))
        if (!dropped.length) return []
        setItems(queue.items.filter(item => !dropped.includes(item)))
        saved()
        endIfIdle()
        return dropped
    }
    const restoreJobs = jobs => {
        for (const job of jobs) {
            if (jobOf(job.sceneId, job.characterId)) continue
            const back = { ...job, state: job.state === 'run' ? 'wait' : job.state }
            settle(back)
            queue.items.push(back)
        }
        arrange()
        saved()
    }
    /** Failed jobs go back to waiting. Returns how many did. */
    const retryJobs = ids => {
        const failed = queue.items.filter(item => item.state === 'error' && (!ids || ids.includes(item.id)))
        for (const job of failed) Object.assign(job, { state: 'wait', error: '', tries: 0 })
        if (failed.length) { arrange(); saved() }
        return failed.length
    }
    const clearDone = () => {
        const done = queue.items.filter(item => item.state === 'done')
        if (done.length) { setItems(queue.items.filter(item => item.state !== 'done')); saved() }
        return done
    }
    /** A picture marked unusable no longer counts, so its job asks for one more. */
    const markShot = (result, bad) => {
        if (!result || Boolean(result.bad) === bad) return
        result.bad = bad
        const job = queue.items.find(item => item.id === result.jobId)
        if (job) { job.done = Math.max(0, job.done + (bad ? -1 : 1)); settle(job); arrange() }
        saved('results')
        endIfIdle()
    }
    /** Run settings: `order` ('character' | 'scene'), `delay` ('none' | 'fixed' | 'random') with `fixed`, `min`, `max` in seconds,
     *  `retry` (tries again per job), `streak` (failures in a row that pause the run), `sub` (sub-folder: 'none' | 'character' | 'scene'). */
    const setRun = (name, value) => {
        const run = db.run
        const seconds = () => clamp(Math.round(Number(value) * 10) / 10 || 0, 0, 600)
        if (name === 'fixed') run.fixed = seconds()
        else if (name === 'min') { run.min = seconds(); run.max = Math.max(run.max, run.min) }
        else if (name === 'max') { run.max = seconds(); run.min = Math.min(run.min, run.max) }
        else if (name === 'retry') run.retry = clamp(Math.round(Number(value)) || 0, 0, 9)
        else if (name === 'streak') run.streak = clamp(Math.round(Number(value)) || 1, 1, 99)
        else if (name === 'order') run.order = value === 'scene' ? 'scene' : 'character'
        else run[name] = value
        if (name === 'order') arrange()
        saved()
    }

    /** Queues a scene (as linked, or with a character swapped in) unless it already waits; a failed job is retried, a finished one asks for `count` more. */
    const addPair = (sceneId, characterId) => {
        if (sceneId === db.sceneId && characterId === null) pruneCharacters()
        const job = jobOf(sceneId, characterId)
        if (job?.state === 'error') { retryJobs([job.id]); return true }
        if (job && job.state !== 'done') return true
        // 이미 완료된 조합을 다시 넣으면 설정된 장수만큼 추가로 생성한다.
        return Boolean(setJob(sceneId, characterId, (job?.done ?? 0) + (Math.round(Number(db.count)) || 1)))
    }
    const addQueue = id => addPair(id, null)
    /** Takes jobs off the queue: removed when nothing was made yet, otherwise cut down to what is already made. A picture being made is still received. */
    const lowerJobs = jobs => {
        for (const job of jobs) if (job.done) Object.assign(job, { count: job.done, state: 'done', error: '', tries: 0 })
        setItems(queue.items.filter(item => item.done || !jobs.includes(item)))
        saved()
        endIfIdle()
    }
    // 생산 팝업의 칩: 끝난 작업은 다시 넣을 수 있는 빈 자리로 본다(갤러리의 toggleQueue와 같은 뜻).
    const pending = job => Boolean(job) && job.state !== 'done'
    const toggleQueue = id => {
        const job = jobOf(id)
        if (!pending(job)) return addQueue(id)
        lowerJobs([job])
        return false
    }
    const unqueue = ids => lowerJobs(ids.map(id => jobOf(id)).filter(pending))
    /** 'all' when every given scene has an unfinished job with this character (null is the scene as linked), 'some' when only some do, '' when none. */
    const pairState = (sceneIds, characterId) => {
        const held = sceneIds.filter(id => pending(jobOf(id, characterId))).length
        return !held ? '' : held === sceneIds.length ? 'all' : 'some'
    }
    /** Takes every pair out when all are in, otherwise fills the missing ones with the default count. Returns the new state. */
    const togglePairs = (sceneIds, characterId) => {
        if (pairState(sceneIds, characterId) === 'all') lowerJobs(sceneIds.map(id => jobOf(id, characterId)))
        else for (const id of sceneIds) addPair(id, characterId)
        return pairState(sceneIds, characterId)
    }
    const folderCharacters = folder => db.characters.filter(entry => (entry.folder || NO_FOLDER) === folder)
    /** The same three states over every character of a character folder. */
    const folderPairState = (sceneIds, folder) => {
        const states = new Set(folderCharacters(folder).map(character => pairState(sceneIds, character.id)))
        return states.size === 1 ? [...states][0] : states.size ? 'some' : ''
    }
    const toggleFolderPairs = (sceneIds, folder) => {
        const characters = folderCharacters(folder)
        if (folderPairState(sceneIds, folder) === 'all') lowerJobs(characters.flatMap(character => sceneIds.map(id => jobOf(id, character.id))))
        else for (const character of characters) for (const id of sceneIds) addPair(id, character.id)
        return folderPairState(sceneIds, folder)
    }
    /** Writes `count`, `extra` or `folder` on the existing jobs of these scenes with one character (null is the scene as linked). Returns how many jobs. */
    const setPairs = (sceneIds, characterId, patch) => {
        const jobs = sceneIds.map(id => jobOf(id, characterId)).filter(Boolean)
        const { count, ...rest } = patch
        for (const job of jobs) { if (count !== undefined) setJob(job.sceneId, job.characterId, count); Object.assign(job, rest) }
        saved()
        return jobs.length
    }

    const nextJob = () => {
        for (const item of queue.items) if (item.state === 'run' && item.done >= item.count) item.state = 'done'
        return queue.items.find(item => item.state === 'run') ?? queue.items.find(item => item.state === 'wait')
    }
    const finish = () => {
        const errors = queueStats().errors
        Object.assign(queue, { running: false, stopping: false, job: null, nextAt: 0 })
        saved()
        notice(`생산 완료 · ${queue.made}장${errors ? ` · 오류 ${errors}건` : ''}`)
    }
    /** Ends a run that is paused: what was running goes back to waiting. */
    const endStop = (why = '일시정지했어요 · 남은 작업은 대기열에 유지돼요') => {
        clearWait()
        Object.assign(queue, { running: false, stopping: false, job: null })
        // 생성 중이던 작업은 대기 상태로 되돌린다. 그사이 제외 해제로 목표 장수가 채워졌으면 완료로 처리한다.
        for (const item of queue.items) { item.tries = 0; if (item.state === 'run') { item.state = 'wait'; settle(item) } }
        arrange()
        saved()
        notice(why)
    }
    /** After a picture or a failure: stop when a pause was asked for, otherwise wait and go on. */
    const proceed = () => { if (queue.stopping && nextJob()) endStop(); else pause() }
    const fail = (item, message) => {
        queue.streak++
        item.tries++
        if (item.tries > db.run.retry) Object.assign(item, { state: 'error', error: message, tries: 0 })
        saved()
        if (queue.streak >= db.run.streak) endStop(`오류가 ${queue.streak}회 연속 발생해 일시정지했어요`); else proceed()
    }
    // 이미지 간 대기 시간(실행 규칙의 delay)을 적용한다. 대기 중에는 nextAt에 다음 생성 시각을 기록한다.
    function pause() {
        if (!nextJob()) { finish(); return }
        const run = db.run
        const ms = run.delay === 'fixed' ? run.fixed * 1000 : run.delay === 'random' ? (run.min + Math.random() * (run.max - run.min)) * 1000 : 0
        queue.nextAt = ms ? Date.now() + ms : 0
        queue.timer = setTimeout(runQueue, ms)
        touch('queue')
    }
    function runQueue() {
        const item = nextJob()
        if (!item) { finish(); return }
        Object.assign(queue, { running: true, timer: 0, nextAt: 0 })
        item.state = 'run'
        touch('queue')
        const snapshot = jobSnapshot(item)
        if (!snapshot) { fail(item, '씬 또는 캐릭터를 찾을 수 없어요'); return }
        const price = cost(snapshot)
        // 잔액 부족은 다시 해 봐도 같으므로 재시도 없이 그 작업을 오류로 두고 바로 멈춘다.
        if (price > db.wallet.anlas) { Object.assign(item, { state: 'error', error: 'Anlas가 부족해요', tries: 0 }); endStop('Anlas가 부족해 일시정지했어요'); return }
        // 만드는 사이에 작업이나 캐릭터가 지워져도 결과에는 시작할 때의 이름을 남긴다.
        const label = jobName(item)
        const began = Date.now()
        // Seed가 비어 있으면 무작위, 지정돼 있으면 생성할 때마다 1씩 증가한다(제외 후 재생성해도 새 시드가 되도록 총 생성 수 기준).
        const seed = seedOf()
        queue.job = NB.backend.generate(snapshot, seed === null ? null : seed + item.made)
        // 일시정지하거나 작업을 대기열에서 빼도 만들던 1장은 받아서 남긴다(요청을 취소하지 않는다).
        queue.job.done.then(result => {
            queue.job = null
            const took = Date.now() - began
            queue.averageMs = queue.averageMs ? queue.averageMs * 0.8 + took * 0.2 : took
            Object.assign(result, { label, jobId: item.id, cost: price })
            session.results.unshift(result)
            queue.shots.set(item.id, [...shotsOf(item.id), result])
            queue.recent.unshift(result)
            pay(snapshot, price)
            if (!(session.history.open && item.sceneId === db.sceneId)) session.fresh.set(item.sceneId, freshOf(item.sceneId) + 1)
            item.done++
            item.made++
            // 생성 도중 제외 표시가 해제돼 목표 장수에 이미 도달했더라도, 새로 생성된 이미지는 완료 수에 포함한다.
            if (item.done > item.count) item.count = item.done
            item.tries = 0
            queue.streak = 0
            queue.made++
            if (item.done >= item.count) item.state = 'done'
            if (item.sceneId === db.sceneId) session.shot = 0
            saved('results', 'shot', 'wallet', 'fresh')
            proceed()
        }, error => { queue.job = null; fail(item, error.message) })
    }
    /** Starts a run from nothing: counters reset, and the production popup shows the progress. */
    const begin = () => {
        Object.assign(queue, { streak: 0, made: 0, stopping: false, recent: [] })
        session.production.view = 'run'
        touch('production')
        runQueue()
    }
    /** Takes back a pause that is still waiting for its picture. */
    const resume = () => { queue.stopping = false; saved(); notice('멈추지 않고 이어서 만들어요') }
    /** Starts or resumes the queue. On the images screen an empty queue takes the scene being edited first. */
    const startQueue = () => {
        if (queue.running) { if (queue.stopping) resume(); return }
        if (!nextJob() && !(session.page === 'images' && addQueue(db.sceneId) && nextJob())) { notice('실행할 작업이 없어요'); return }
        begin()
    }
    /** "Make this scene now": queues it unless it is already waiting, then starts the queue. */
    const produceScene = id => {
        if (!addQueue(id)) return
        if (!queue.running) begin(); else if (queue.stopping) resume()
    }
    /**
     * Pauses the run. A picture being made is received and saved first (`queue.stopping` is true meanwhile); everything not made yet stays queued.
     * False when nothing runs or a pause is already waiting, so a start/pause toggle resumes on the second press.
     */
    function stopQueue() {
        if (!queue.running || queue.stopping) return false
        if (!queue.job) { endStop(); return true }
        queue.stopping = true
        saved()
        notice('이 장까지 받고 멈출게요')
        return true
    }
    /** The pictures made in this run, newest first. */
    const recentShots = (count = 8) => queue.recent.slice(0, count)

    /** Fills what an older save or the example data lacks, so every scene and character has the fields the screen reads. */
    const normalize = data => {
        data.layout ??= {}
        if (!COLS.includes(data.cols)) data.cols = 4
        // 대량 생산 영속 데이터: 실행 규칙과 작업 목록. 실행 중이던 작업은 재시작 시 대기 상태로 복원된다.
        delete data.plan
        data.run ??= { order: 'character', delay: 'none', fixed: 3, min: 2, max: 8, retry: 1, streak: 3, sub: 'none' }
        if (data.run.order !== 'scene') data.run.order = 'character'
        data.jobs ??= []
        data.wallet ??= { anlas: 10000, opus: 100 }
        // 자료 화면: 일부러 만든 빈 폴더, 휴지통. 캐릭터에는 폴더가 없던 저장본을 위해 기본 폴더를 채운다.
        data.libFolders ??= { preset: [], character: [] }
        data.trash ??= NB.seedTrash?.() ?? []
        data.shared = params(data.shared)
        for (const entry of data.scenes) { entry.own = params(entry.own); entry.positions ??= {}; adopt(entry) }
        for (const character of data.characters) { character.folder ??= NO_FOLDER; adopt(character) }
        for (const job of data.jobs) { job.made ??= job.done; job.tries = 0; if (job.state === 'run') { job.state = 'wait'; settle(job) } }
        return data
    }

    NB.store = {
        SAMPLERS, SIZES, SIZE_GROUPS, NOISES, MODES, QUALITY, UC_PRESETS, MODELS: NB.models, SELF, REF_TYPES,
        LISTS: { samplers: SAMPLERS, sizes: SIZES, models: NB.models.map(entry => entry.id), modes: MODES, noises: NOISES, quality: QUALITY.map(entry => entry.id), ucPresets: UC_PRESETS.map(entry => entry.id) },
        PARTS, PART_NAMES, params, sizeOf,
        get db() { return db },
        session, watch, touch, flush, saved, changed, typed,
        /** Shows a message the way the screen has chosen (a toast). */
        say: message => notice(message),
        /** The screen decides how a message from the store is shown. */
        set onNotice(run) { notice = run },
        /** Loads what was saved, or the example data on a first run, then the results that already exist for those scenes. */
        async load() {
            // presetOf가 정리 중에 db를 읽으므로 먼저 넣고 채운다.
            db = (await NB.backend.load()) ?? NB.seed()
            normalize(db)
            session.queue.items = db.jobs
            session.results = await NB.backend.results(db.scenes.map(entry => ({ snapshot: resolve(entry), label: entry.name })))
        },
        model, modelOf, supports, fieldSupported, cost, pairCost,
        scene, sceneOf, characterOf, presetOf, partOf, holder, presetList, presetsOf, charactersOf, resolve, read, under,
        orderRows, flowItems, flowSlots, isLinked, characterText, positionOf,
        sceneList, sceneResults, resultsOf, editorKey, matchesEditor, waiting, queuedItem, queueOrders, queueTotal, queueDone,
        folderPaths, folderTree, folderRows, imageList,
        selectScene, selectFolder, toggleFolder, addFolder, setView, setCols, setTreeRoot, setPage, setLayout, setStep, openSheet, closeSheet, editScene, editCharacter,
        showResult, openHistory, closeHistory, setHistory, restoreResult, undoRestore, useSeed,
        openProduction, closeProduction, setProductionView, freshOf, recentShots,
        write, setModel, setSize, setPosition, addRefImage, removeRefImage, linkPreset, unlinkPreset, moveOrder, moveFlow, toggleBreak, dropFlow, setFlowSlot, forkPreset, unpackPreset, unpackGlobal, unpackUcPreset,
        toggleLink, togglePart, setPart, addCharacter, removeCharacter, pruneCharacters, newScene, updateItem, presetFromScene,
        addQueue, toggleQueue, unqueue, startQueue, produceScene, stopQueue,
        pairState, togglePairs, folderPairState, toggleFolderPairs, setPairs,
        jobOf, jobName, jobFolder, jobSnapshot, shotsOf, unfinished, queueStats,
        setJob, dropJobs, restoreJobs, retryJobs, clearDone, markShot, setRun,
        NO_FOLDER, libItems, libItem, libFolders, usedBy, usedIn, addItem, copyItems, patchItem, moveItems, addLibFolder, renameLibFolder, removeItems, restoreTrash, purgeTrash, replaceAll,
    }
})(window.NB)
