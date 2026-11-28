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
        step: 'prompt', page: 'images',
    }

    // ---- 알림: 바뀐 주제를 모아 두었다가 한 번에 그린다 ---------------------
    // 주제: data(저장되는 내용), select(지금 씬·폴더), view(보기 설정), queue, results, sheet, step, page, zone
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
    const saveNow = () => { clearTimeout(saveTimer); saveTimer = 0; NB.backend.save(db) }
    /** Every change to `db` goes through here: it is written back shortly after and the listed topics are redrawn. */
    const changed = (...topics) => {
        if (!saveTimer) saveTimer = setTimeout(saveNow, 250)
        touch('data', ...topics)
    }
    window.addEventListener('pagehide', () => { if (saveTimer) saveNow() })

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
            const found = []
            const find = node => { if (node.children.some(child => child.registered)) found.push(node); else node.children.forEach(find) }
            top.children.forEach(find)
            // 조상이 없는 등록 폴더(드라이브 바로 아래 등)는 그 자신이 맨 위 줄이 된다.
            roots = found.length ? found : top.children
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
            rows.push({ ...node, depth, open, hit: Boolean(needle) && matches(node) })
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
        db.sceneId = id
        if (!under(scene().folder, db.folder)) { db.folder = scene().folder; openFolder(db.folder) }
        session.shot = 0
        changed('select', 'results')
    }
    const selectFolder = path => {
        pruneCharacters()
        db.folder = path
        openFolder(path)
        const first = sceneList()[0]
        if (first && !under(scene().folder, path)) { db.sceneId = first.scene.id; session.shot = 0 }
        changed('select', 'results')
    }
    const toggleFolder = (path, open) => {
        const closed = db.collapsed.includes(path)
        if (open === !closed) return
        db.collapsed = closed ? db.collapsed.filter(item => item !== path) : [...db.collapsed, path]
        changed('view')
    }
    const addFolder = raw => {
        const path = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '')
        if (!/^[A-Za-z]:(\/|$)/.test(path)) return null
        const clean = path[0].toUpperCase() + path.slice(1)
        if (!db.folders.includes(clean)) db.folders.push(clean)
        selectFolder(clean)
        return clean
    }
    const setView = view => { db.view = view; changed('view') }
    const setTreeRoot = root => { db.treeRoot = root; changed('view') }
    const setPage = key => { session.page = key; touch('page') }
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
        touch('results')
    }

    // ---- 동작: 고치기 -------------------------------------------------------
    const write = (name, value) => {
        const [head, index, key] = name.split('.')
        if (head === 'char') { const character = charactersOf(scene())[+index]; if (character) character[key] = value }
        else if (name === 'base' || name === 'uc' || name === 'count' || name === 'seed') db[name] = value
        else if (name === 'scene') scene().prompt = value
        else holder(scene(), name)[name] = value
        changed()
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
        NB.toast(`${PART_NAMES[part]} · ${db.pins.includes(part) ? '공통(모든 씬)' : '이 씬만'}`)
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
        selectScene(entry.id)
        return entry
    }
    const addPreset = preset => { db.presets.push(preset); changed() }

    // ---- 동작: 대기열 -------------------------------------------------------
    /** Values are fixed at the moment a scene is queued, so the same scene can be queued again after an edit. */
    const addQueue = id => {
        if (id === db.sceneId) pruneCharacters()
        const entry = db.scenes.find(candidate => candidate.id === id)
        const snapshot = entry && resolve(entry)
        if (!snapshot?.prompt) { NB.toast('프롬프트가 비어 있어요'); return false }
        session.queue.items.push({ id: uid('q'), sceneId: id, name: entry.name, snapshot, count: db.count, done: 0, state: 'wait' })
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
    const runQueue = () => {
        const queue = session.queue
        const item = queue.items.find(entry => entry.state !== 'done')
        if (!item) {
            const made = queueDone()
            Object.assign(queue, { items: [], running: false, job: null })
            touch('queue')
            NB.toast(`생산 끝 · ${made}장`)
            return
        }
        item.state = 'run'
        queue.running = true
        touch('queue')
        const typed = Number(String(db.seed).trim())
        queue.job = NB.backend.generate(item.snapshot, typed ? typed + item.done : null)
        queue.job.done.then(result => {
            result.label = item.name
            session.results.unshift(result)
            item.done++
            if (item.done >= item.count) item.state = 'done'
            if (item.sceneId === db.sceneId) session.shot = 0
            touch('results')
            runQueue()
        }, () => { /* 멈춤으로 취소된 생성은 결과를 남기지 않는다 */ })
    }
    const startQueue = () => {
        if (!waiting().length && !addQueue(db.sceneId)) return
        if (!session.queue.running) runQueue()
    }
    const stopQueue = () => {
        const queue = session.queue
        if (!queue.running) return false
        queue.job?.cancel()
        Object.assign(queue, { running: false, job: null, items: waiting().map(item => ({ ...item, state: 'wait' })) })
        touch('queue')
        NB.toast('멈췄어요 · 남은 것은 대기열에 있어요')
        return true
    }
    const editQueue = change => { change(session.queue.items); touch('queue') }

    NB.store = {
        SAMPLERS, SIZES, LISTS: { samplers: SAMPLERS, sizes: SIZES }, PARTS, PART_NAMES, params,
        get db() { return db },
        session, watch, touch, flush, changed,
        /** Loads what was saved, or the example data on a first run, and seeds one result per scene so the gallery is not empty. */
        load() {
            db = NB.backend.load() ?? NB.seed()
            session.results = db.scenes.map((entry, index) => NB.backend.sample(resolve(entry), 418203377 + index * 7919, entry.name))
        },
        scene, partOf, holder, presetList, presetsOf, charactersOf, resolve, read, under,
        sceneList, sceneResults, resultsOf, waiting, queuedItem, queueOrders, queueTotal, queueDone,
        folderPaths, folderTree, folderRows,
        selectScene, selectFolder, toggleFolder, addFolder, setView, setTreeRoot, setPage, setStep, openSheet, closeSheet, showResult,
        write, toggleLink, togglePart, addCharacter, removeCharacter, pruneCharacters, newScene, addPreset,
        addQueue, toggleQueue, startQueue, stopQueue, editQueue,
    }
})(window.NB)
