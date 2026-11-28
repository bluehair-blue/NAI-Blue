// 화면이 읽고 고치는 상태 한 곳. 블록은 여기의 읽기 함수와 동작만 부르고, 서로를 직접 부르지 않는다.
// 앱에서는 scene·preset·character·queue 저장소(src/stores)와 그 셀렉터가 이 자리를 맡는다.
// 개체: 글로벌 베이스(모든 씬 앞에 붙는다), 프리셋(프롬프트 조각), 캐릭터, 씬(프리셋·캐릭터 연결 + 파라미터 값), 폴더(씬이 놓인 로컬 경로).
;(NB => {
    const { clone, uid, clamp } = NB
    const SAMPLERS = ['Euler Ancestral', 'Euler', 'DPM++ 2S Ancestral', 'DPM++ 2M', 'DPM++ 2M SDE', 'DPM++ SDE']
    const SIZES = ['832×1216 세로', '1216×832 가로', '1024×1024 정사각']
    // 파트마다 "공통(모든 씬)"과 "이 씬만"을 오간다.
    const PARTS = {
        settings: ['steps', 'guidance', 'sampler', 'rescale'],
        refs: ['precise', 'preciseStrength', 'vibe', 'vibeStrength', 'i2i', 'i2iStrength'],
        size: ['size'],
    }
    const PART_NAMES = { settings: '세팅', refs: '레퍼런스', size: '해상도' }
    const params = (patch = {}) => ({
        steps: 28, guidance: 5, sampler: SAMPLERS[0], rescale: 0,
        precise: false, preciseStrength: 0.6, vibe: false, vibeStrength: 0.6, i2i: false, i2iStrength: 0.7,
        size: SIZES[0], ...patch,
    })

    // db는 저장되는 것, session은 이번 실행 동안만 있는 것이다.
    let db = null
    const session = {
        results: [], shot: 0,
        queue: { items: [], running: false, job: null },
        sheet: { open: false, view: 'editor' },
        // 기록 블록: 지금 씬의 결과를 크게 본다. view는 'one'(한 장) | 'all'(전부), actual은 원본 크기로 보는 중인가.
        history: { open: false, view: 'one', actual: false },
        undo: null,
        step: 'prompt', page: 'images',
    }

    // ---- 알림: 바뀐 주제를 모아 두었다가 한 번에 그린다 ---------------------
    // 주제: data(저장되는 내용), typing(글자를 치는 중), folders(폴더 구조), select(지금 씬·폴더), view(보기 설정),
    //       queue, results(결과 목록), shot(보고 있는 결과), sheet, history(기록 블록), layout(끌어 바꾼 크기), step, page, zone.
    //       블록이 자기 커서용으로 쓰는 주제도 있다(tree, board, tray).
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
    // 기록에서 값을 실은 것의 되돌리기(session.undo)는 그 뒤에 무엇이든 바꾸면 사라진다: 되돌리면서 그 뒤의 고침까지 덮어쓰지 않게.
    const changed = (...topics) => { session.undo = null; save(); touch('data', ...topics) }
    /** Typing redraws only what follows the caret (`typing`); the heavier blocks catch up when the typing pauses. */
    const typed = () => { session.undo = null; save(); typedSinceDraw = true; touch('typing') }
    window.addEventListener('pagehide', () => { if (saveTimer) saveNow() })
    // 상태는 화면 부품을 모른다. 사용자에게 알릴 말은 여기로 내보내고, 띄우는 것은 화면 쪽이 정한다(시작.js).
    let notice = () => {}

    // ---- 읽기 ---------------------------------------------------------------
    const scene = () => db.scenes.find(entry => entry.id === db.sceneId) ?? db.scenes[0]
    const partOf = name => Object.keys(PARTS).find(part => PARTS[part].includes(name)) ?? null
    const holder = (entry, name) => db.pins.includes(partOf(name)) ? db.shared : entry.own
    const presetList = () => {
        const folders = [...new Set(db.presets.map(preset => preset.folder))]
        return [...db.presets].sort((a, b) => folders.indexOf(a.folder) - folders.indexOf(b.folder))
    }
    const presetsOf = entry => entry.presetIds.map(id => db.presets.find(preset => preset.id === id)).filter(Boolean)
    const charactersOf = entry => entry.characterIds.map(id => db.characters.find(character => character.id === id)).filter(Boolean)
    const join = pieces => pieces.map(piece => piece.trim().replace(/,\s*$/, '')).filter(Boolean).join(', ')
    /** One scene resolves to one fixed set of generation values; prompts are joined base → presets → scene. */
    const resolve = entry => {
        const linked = presetsOf(entry)
        const values = Object.fromEntries(Object.values(PARTS).flat().map(name => [name, holder(entry, name)[name]]))
        return {
            sceneId: entry.id,
            // 기록에서 편집 칸으로 되싣는 데 쓰는 것: 합치기 전의 씬 프롬프트와 이은 프리셋.
            scenePrompt: entry.prompt, presetIds: [...entry.presetIds],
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
    const under = (folder, root) => folder === root || folder.startsWith(`${root}/`)
    /** Scenes of the chosen folder first, then those of its subfolders; `group` is the subfolder path shown as a heading. */
    const sceneList = () => {
        const own = db.scenes.filter(entry => entry.folder === db.folder)
        const below = db.scenes.filter(entry => entry.folder !== db.folder && under(entry.folder, db.folder))
            .sort((a, b) => a.folder.localeCompare(b.folder))
        return [...own, ...below].map(entry => ({ scene: entry, group: entry.folder === db.folder ? '' : entry.folder.slice(db.folder.length + 1) }))
    }
    const sceneResults = () => session.results.filter(item => item.state.sceneId === db.sceneId)
    /** What a result remembers of the scene it was made from: the scene's own prompt, its links and its parameter values. */
    const sourceOf = state => ({
        prompt: state.scenePrompt, presetIds: state.presetIds, characterIds: state.characters.map(character => character.id),
        values: Object.fromEntries(Object.values(PARTS).flat().map(name => [name, state[name]])),
    })
    const sourceKey = state => JSON.stringify(sourceOf(state))
    /** The current scene's editor values as one comparable key; `matchesEditor(result, key)` tells whether loading that result would change nothing. */
    const editorKey = () => sourceKey(resolve(scene()))
    // 결과가 기억하는 값은 바뀌지 않으므로 그 열쇠는 한 번만 만든다(기록이 많을 때 그릴 때마다 다시 만들지 않게).
    const matchesEditor = (result, key) => (result.sourceKey ??= sourceKey(result.state)) === key
    const resultsOf = id => session.results.filter(item => item.state.sceneId === id)
    const waiting = () => session.queue.items.filter(item => item.state !== 'done')
    const queuedItem = id => waiting().find(item => item.sceneId === id)
    const queueOrders = id => session.queue.items.flatMap((item, index) => item.sceneId === id && item.state !== 'done' ? [index + 1] : [])
    const queueTotal = () => session.queue.items.reduce((sum, item) => sum + item.count, 0)
    const queueDone = () => session.queue.items.reduce((sum, item) => sum + item.done, 0)

    // ---- 폴더 트리 -----------------------------------------------------------
    // 디스크를 읽지 않는다. 씬이 놓인 폴더와 사용자가 추가한 폴더, 그 조상만 줄이 된다.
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
            // 씬이 있는 폴더를 만나면 그 바로 위 폴더가 맨 위 줄이 된다. 위 폴더가 없는 것(드라이브 자체)은 그 자신이 된다.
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
            // branch: 지금 보이는 자식이 있는가(찾는 중에는 맞지 않는 자식이 빠진다).
            rows.push({ ...node, depth, open, branch: node.children.some(keep), hit: Boolean(needle) && matches(node) })
            if (open) node.children.forEach(child => walk(child, depth + 1))
        }
        folderTree().forEach(node => walk(node, 0))
        return rows
    }

    // ---- 동작: 고르기 -------------------------------------------------------
    const unlinkCharacter = id => {
        scene().characterIds = scene().characterIds.filter(entry => entry !== id)
        const character = db.characters.find(entry => entry.id === id)
        // 내용 없이 만들어지기만 한 캐릭터는 라이브러리에도 남기지 않는다.
        if (character && !character.prompt.trim() && !db.scenes.some(entry => entry.characterIds.includes(id))) db.characters = db.characters.filter(entry => entry.id !== id)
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
    const selectScene = id => {
        if (id === db.sceneId) return
        pruneCharacters()
        session.undo = null
        db.sceneId = id
        if (!under(scene().folder, db.folder)) { db.folder = scene().folder; openFolder(db.folder) }
        session.shot = 0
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
    const setView = view => { db.view = view; save(); touch('view') }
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
    const openSheet = view => { session.sheet.open = true; if (view) session.sheet.view = view; touch('sheet') }
    const closeSheet = () => {
        if (!session.sheet.open) return
        pruneCharacters()
        session.sheet.open = false
        touch('sheet')
    }
    const showResult = index => {
        session.shot = clamp(index, 0, Math.max(0, sceneResults().length - 1))
        touch('shot')
    }
    const openHistory = () => { session.history.open = true; touch('history') }
    function closeHistory() {
        if (!session.history.open) return
        Object.assign(session.history, { open: false, actual: false })
        touch('history')
    }
    const setHistory = patch => { Object.assign(session.history, patch); touch('history') }

    // ---- 동작: 고치기 -------------------------------------------------------
    const write = (name, value) => {
        const [head, index, key] = name.split('.')
        if (head === 'char') { const character = charactersOf(scene())[+index]; if (character) character[key] = value }
        else if (name === 'base' || name === 'uc' || name === 'count' || name === 'seed') db[name] = value
        else if (name === 'scene') scene().prompt = value
        else holder(scene(), name)[name] = value
        if (typeof value === 'string') typed(); else changed()
    }
    const toggleLink = (kind, id) => {
        const entry = scene()
        const key = kind === 'preset' ? 'presetIds' : 'characterIds'
        entry[key] = entry[key].includes(id) ? entry[key].filter(item => item !== id) : [...entry[key], id]
        changed()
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
        changed()
        notice(`${PART_NAMES[part]} · ${db.pins.includes(part) ? '공통(모든 씬)' : '이 씬만'}`)
    }
    const setPart = (part, shared) => { if (db.pins.includes(part) !== shared) togglePart(part) }
    /**
     * Loads a result back into the editor: the scene's prompt, its links and its parameter values. The seed is not loaded
     * (it is a production setting, not the scene's). Presets and characters that no longer exist cannot be linked again.
     * Returns false when nothing would change. It can be taken back with `undoRestore` until anything else is changed.
     */
    const restoreResult = result => {
        const entry = db.scenes.find(candidate => candidate.id === result?.state.sceneId)
        if (!entry) return false
        if (matchesEditor(result, sourceKey(resolve(entry)))) { notice('지금 편집 값과 같은 기록이에요'); return false }
        const source = sourceOf(result.state)
        const before = { sceneId: entry.id, prompt: entry.prompt, presetIds: entry.presetIds, characterIds: entry.characterIds, own: clone(entry.own), shared: clone(db.shared) }
        entry.prompt = source.prompt
        entry.presetIds = source.presetIds.filter(id => db.presets.some(preset => preset.id === id))
        entry.characterIds = source.characterIds.filter(id => db.characters.some(character => character.id === id))
        // 공통으로 둔 파트의 값은 공통 값에 실린다(그 칸에 직접 적는 것과 같다).
        for (const [name, value] of Object.entries(source.values)) holder(entry, name)[name] = value
        changed('select')
        session.undo = before
        return true
    }
    const useSeed = seed => { db.seed = String(seed); changed() }
    const undoRestore = () => {
        const before = session.undo
        const entry = before && db.scenes.find(candidate => candidate.id === before.sceneId)
        session.undo = null
        if (!entry) return false
        Object.assign(entry, { prompt: before.prompt, presetIds: before.presetIds, characterIds: before.characterIds, own: before.own })
        db.shared = before.shared
        changed('select')
        return true
    }
    const addCharacter = prompt => {
        const character = { id: uid('c'), name: `캐릭터 ${db.characters.length + 1}`, prompt, uc: '' }
        db.characters.push(character)
        scene().characterIds.push(character.id)
        changed()
        return character
    }
    const removeCharacter = id => { unlinkCharacter(id); changed() }
    const newScene = () => {
        const entry = { id: uid('scene'), folder: db.folder, name: `씬 ${db.scenes.length + 1}`, prompt: '', presetIds: [], characterIds: [], own: clone(scene().own) }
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
    /** Turns the scene prompt into a preset linked to this scene, and empties the prompt so the text is not joined twice. */
    const presetFromScene = name => {
        const entry = scene()
        const preset = { id: uid('p'), folder: db.presets.at(-1)?.folder ?? '미분류', name: '', prompt: entry.prompt.trim(), uc: '' }
        if (!preset.prompt || !namePreset(preset, name.trim())) return null
        db.presets.push(preset)
        entry.presetIds.push(preset.id)
        entry.prompt = ''
        changed('select')
        return preset
    }

    // ---- 동작: 대기열 -------------------------------------------------------
    const seedOf = () => { const text = String(db.seed).trim(); return text === '' || !Number.isFinite(Number(text)) ? null : Math.max(0, Math.floor(Number(text))) }
    /** Values, count and seed are fixed at the moment a scene is queued, so the same scene can be queued again after an edit. */
    const addQueue = id => {
        if (id === db.sceneId) pruneCharacters()
        const entry = db.scenes.find(candidate => candidate.id === id)
        const snapshot = entry && resolve(entry)
        if (!snapshot?.prompt) { notice('프롬프트가 비어 있어요'); return false }
        session.queue.items.push({ id: uid('q'), sceneId: id, name: entry.name, snapshot, seed: seedOf(), count: clamp(Math.round(Number(db.count)) || 1, 1, 50), done: 0, state: 'wait' })
        touch('queue')
        return true
    }
    const toggleQueue = id => {
        const item = session.queue.items.findLast(entry => entry.sceneId === id && entry.state === 'wait')
        if (!item) return addQueue(id)
        session.queue.items.splice(session.queue.items.indexOf(item), 1)
        touch('queue')
        return false
    }
    /** Removes every waiting entry of the given scenes (running and finished ones stay). */
    const unqueue = ids => {
        session.queue.items = session.queue.items.filter(item => item.state !== 'wait' || !ids.includes(item.sceneId))
        touch('queue')
    }
    const runQueue = () => {
        const queue = session.queue
        const item = queue.items.find(entry => entry.state !== 'done')
        if (!item) {
            const made = queueDone()
            Object.assign(queue, { items: [], running: false, job: null })
            touch('queue')
            notice(`생산 끝 · ${made}장`)
            return
        }
        item.state = 'run'
        queue.running = true
        touch('queue')
        const job = queue.job = NB.backend.generate(item.snapshot, item.seed === null ? null : item.seed + item.done)
        job.done.then(result => {
            // 멈춘 뒤에 늦게 도착한 결과는 버린다.
            if (queue.job !== job) return
            result.label = item.name
            session.results.unshift(result)
            item.done++
            if (item.done >= item.count) item.state = 'done'
            if (item.sceneId === db.sceneId) session.shot = 0
            touch('results', 'shot')
            runQueue()
        }, () => { /* 멈춤으로 취소된 생성은 결과를 남기지 않는다 */ })
    }
    const startQueue = () => {
        if (!waiting().length && !addQueue(db.sceneId)) return
        if (!session.queue.running) runQueue()
    }
    /** "Make this scene now": queues it unless the very same values are already waiting or running, then starts the queue. */
    const produceScene = id => {
        const entry = db.scenes.find(candidate => candidate.id === id)
        const last = session.queue.items.findLast(item => item.sceneId === id && item.state !== 'done')
        const same = last && entry && JSON.stringify(last.snapshot) === JSON.stringify(resolve(entry))
        if (!same && !addQueue(id)) return
        if (!session.queue.running) runQueue()
    }
    const stopQueue = () => {
        const queue = session.queue
        if (!queue.running) return false
        queue.job?.cancel()
        Object.assign(queue, { running: false, job: null, items: waiting().map(item => ({ ...item, state: 'wait' })) })
        touch('queue')
        notice('멈췄어요 · 남은 것은 대기열에 있어요')
        return true
    }
    /** Swaps two neighbours; entries that already ran or are running keep their place. Returns the new index. */
    const moveQueue = (index, direction) => {
        const items = session.queue.items
        const item = items[index]
        const other = items[index + direction]
        if (!item || !other || item.state !== 'wait' || other.state !== 'wait') return index
        items[index] = other
        items[index + direction] = item
        touch('queue')
        return index + direction
    }
    const countQueue = (index, direction) => {
        const item = session.queue.items[index]
        if (!item || item.state === 'done') return
        item.count = clamp(item.count + direction, item.done + 1, 50)
        touch('queue')
    }
    const removeQueue = index => {
        const items = session.queue.items
        if (!items[index]) return
        if (items[index].state === 'run') { notice('지금 만드는 중이에요'); return }
        items.splice(index, 1)
        touch('queue')
    }

    NB.store = {
        SAMPLERS, SIZES, LISTS: { samplers: SAMPLERS, sizes: SIZES }, PARTS, PART_NAMES, params,
        get db() { return db },
        session, watch, touch, flush,
        /** The screen decides how a message from the store is shown. */
        set onNotice(run) { notice = run },
        /** Loads what was saved, or the example data on a first run, then the results that already exist for those scenes. */
        async load() {
            db = (await NB.backend.load()) ?? NB.seed()
            db.layout ??= {}
            session.results = await NB.backend.results(db.scenes.map(entry => ({ snapshot: resolve(entry), label: entry.name })))
        },
        scene, partOf, holder, presetList, presetsOf, charactersOf, resolve, read, under,
        sceneList, sceneResults, resultsOf, editorKey, matchesEditor, waiting, queuedItem, queueOrders, queueTotal, queueDone,
        folderPaths, folderTree, folderRows,
        selectScene, selectFolder, toggleFolder, addFolder, setView, setTreeRoot, setPage, setLayout, setStep, openSheet, closeSheet,
        showResult, openHistory, closeHistory, setHistory, restoreResult, undoRestore, useSeed,
        write, toggleLink, togglePart, setPart, addCharacter, removeCharacter, pruneCharacters, newScene, updateItem, presetFromScene,
        addQueue, toggleQueue, unqueue, startQueue, produceScene, stopQueue, moveQueue, countQueue, removeQueue,
    }
})(window.NB)
