// 화면 전체가 공유하는 단일 상태 저장소. 블록은 여기의 조회 함수와 액션만 호출하며 서로를 직접 참조하지 않는다.
// 실제 앱에서는 src/stores의 scene·preset·character·queue 스토어와 셀렉터로 대체한다.
// 개체: 글로벌 베이스(모든 씬 앞에 붙음), 프리셋(프롬프트 조각), 캐릭터, 씬(프리셋·캐릭터 연결 + 파라미터 값),
//       폴더(씬이 위치한 로컬 경로), 작업(씬 × 캐릭터 × 장수, 대기열의 한 항목).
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

    // db는 영속 저장 데이터, session은 현재 실행 세션 동안만 유지되는 상태다.
    let db = null
    const session = {
        results: [], shot: 0,
        // items는 저장되는 작업 목록(db.jobs)과 같은 배열이다. job은 현재 생성 중인 요청, nextAt은 대기 중일 때 다음 생성 시각,
        // shots는 현재 세션에서 작업별로 생성한 결과, streak은 연속 오류 횟수, made는 이번 실행 시작 이후 생성한 총 장수다.
        queue: { items: [], running: false, job: null, timer: 0, nextAt: 0, streak: 0, made: 0, averageMs: 0, shots: new Map() },
        sheet: { open: false, view: 'editor' },
        // 기록 블록: 현재 씬의 생성 결과를 크게 본다. view는 'one'(한 장) | 'all'(전체), actual은 원본 크기(1:1) 여부.
        history: { open: false, view: 'one', actual: false },
        undo: null,
        step: 'prompt', page: 'images',
    }

    // ---- 구독 알림: 변경된 토픽을 모아 마이크로태스크에서 한 번에 렌더링한다 ----
    // 토픽: data(저장 데이터), typing(텍스트 입력 중), folders(폴더 구조), select(현재 씬·폴더), view(보기 설정),
    //       queue(작업 목록과 실행 규칙), results(결과 목록), shot(현재 선택 결과), sheet, history(기록 블록), layout(리사이즈 크기),
    //       step, page, zone, factory(생산 화면의 커서·선택 셀·보기). 블록별 내부 커서용 토픽도 있다(tree, board, tray, mats).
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
            // 기록에서 편집기로 설정을 복원할 때 사용하는 원본 데이터(합치기 전 씬 프롬프트와 연결된 프리셋 ID)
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
    // 결과 스냅샷은 변하지 않으므로 비교 키를 캐시해 두고 렌더링마다 다시 직렬화하지 않는다.
    const matchesEditor = (result, key) => (result.sourceKey ??= sourceKey(result.state)) === key
    const resultsOf = id => session.results.filter(item => item.state.sceneId === id)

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

    // ---- 액션: 선택 ---------------------------------------------------------
    const unlinkCharacter = id => {
        scene().characterIds = scene().characterIds.filter(entry => entry !== id)
        const character = db.characters.find(entry => entry.id === id)
        // 프롬프트 없이 생성만 된 빈 캐릭터는 라이브러리에서도 제거한다.
        if (character && !character.prompt.trim() && !db.scenes.some(entry => entry.characterIds.includes(id))) {
            db.characters = db.characters.filter(entry => entry.id !== id)
            // 생산 화면의 재료로 선택돼 있었다면 해당 열과 관련 작업도 함께 제거한다.
            db.plan.characterIds = db.plan.characterIds.filter(entry => entry !== id)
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

    // ---- 액션: 편집 ---------------------------------------------------------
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
            // 공통 설정 값을 이 씬의 개별 값으로 복사한 뒤 공통 묶음에서 분리한다.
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
        if (matchesEditor(result, sourceKey(resolve(entry)))) { notice('현재 편집 중인 값과 같은 기록이에요'); return false }
        const source = sourceOf(result.state)
        const before = { sceneId: entry.id, prompt: entry.prompt, presetIds: entry.presetIds, characterIds: entry.characterIds, own: clone(entry.own), shared: clone(db.shared) }
        entry.prompt = source.prompt
        entry.presetIds = source.presetIds.filter(id => db.presets.some(preset => preset.id === id))
        entry.characterIds = source.characterIds.filter(id => db.characters.some(character => character.id === id))
        // 공통으로 묶인 파트는 공통 값에 반영된다(해당 필드를 직접 수정한 것과 동일).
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

    // ---- 액션: 자료(프리셋·캐릭터) 관리 화면과 휴지통 ---------------------------
    // 프리셋과 캐릭터는 같은 모양(id, folder, name, prompt, uc)이라 한 벌의 액션을 함께 쓴다. 지운 항목은 휴지통(db.trash)으로 옮긴다.
    const LIB = {
        preset: { list: 'presets', link: 'presetIds', word: '프리셋', prefix: 'p' },
        character: { list: 'characters', link: 'characterIds', word: '캐릭터', prefix: 'c' },
    }
    const NO_FOLDER = '미분류'
    const libItems = kind => db[LIB[kind].list]
    const libItem = (kind, id) => libItems(kind).find(entry => entry.id === id)
    /** Folder names in the order they were first used; folders made empty on purpose are kept too. */
    const libFolders = kind => [...new Set([...libItems(kind).map(entry => entry.folder || NO_FOLDER), ...db.libFolders[kind]])]
    const usedBy = (kind, id) => db.scenes.filter(entry => entry[LIB[kind].link].includes(id))
    const addItem = (kind, folder, values = {}) => {
        const item = { id: uid(LIB[kind].prefix), folder: folder || NO_FOLDER, name: `새 ${LIB[kind].word} ${libItems(kind).length + 1}`, prompt: '', uc: '', ...values }
        libItems(kind).push(item)
        changed()
        return item
    }
    const copyItems = (kind, ids) => {
        const copies = ids.map(id => libItem(kind, id)).filter(Boolean).map(item => ({ ...clone(item), id: uid(LIB[kind].prefix), name: `${item.name} 복사` }))
        libItems(kind).push(...copies)
        if (copies.length) changed()
        return copies
    }
    /** `typing` true is a keystroke in a text box: saved at once, but the heavy blocks wait for the typing to pause. */
    const patchItem = (kind, id, patch, typing = false) => {
        const item = libItem(kind, id)
        if (!item) return
        Object.assign(item, patch)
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
    /** Moves presets or characters to the trash. Their links to scenes are remembered so that restoring puts them back. */
    const removeItems = (kind, ids) => {
        const { list, link } = LIB[kind]
        const gone = db[list].filter(entry => ids.includes(entry.id))
        if (!gone.length) return []
        // 지우는 캐릭터로 만들던 작업은 대기열의 제거 경로로 빼서(만드는 중이면 멈추고 다음 작업으로 넘어간다) 되살릴 때 함께 돌려놓는다.
        const planned = kind === 'character' ? db.plan.characterIds.filter(id => ids.includes(id)) : []
        const jobs = kind === 'character' ? dropJobs(db.jobs.filter(job => ids.includes(job.characterId)).map(job => job.id)) : []
        const entries = gone.map(item => ({ id: uid('t'), kind, name: item.name, where: item.folder || NO_FOLDER, at: Date.now(), item, sceneIds: usedBy(kind, item.id).map(entry => entry.id),
            planned: planned.includes(item.id), jobs: jobs.filter(job => job.characterId === item.id) }))
        db[list] = db[list].filter(entry => !ids.includes(entry.id))
        for (const entry of db.scenes) entry[link] = entry[link].filter(id => !ids.includes(id))
        if (kind === 'character') db.plan.characterIds = db.plan.characterIds.filter(id => !ids.includes(id))
        db.trash.unshift(...entries)
        changed('select', 'queue', 'trash')
        return entries
    }
    /** Puts trash entries back where they were. Entries of things the draft does not keep (pictures, scenes, folders) are only taken off the list. */
    const restoreTrash = ids => {
        const back = db.trash.filter(entry => ids.includes(entry.id))
        for (const entry of back) {
            if (!LIB[entry.kind]) continue
            const { list, link } = LIB[entry.kind]
            if (!db[list].some(item => item.id === entry.item.id)) db[list].push(entry.item)
            for (const scene of db.scenes) if (entry.sceneIds.includes(scene.id) && !scene[link].includes(entry.item.id)) scene[link].push(entry.item.id)
            if (entry.planned && !db.plan.characterIds.includes(entry.item.id)) db.plan.characterIds.push(entry.item.id)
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
    const sceneOf = id => db.scenes.find(entry => entry.id === id)
    const characterOf = id => db.characters.find(entry => entry.id === id)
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
            snapshot.characters = [clone(character)]
            // 캐릭터별 레퍼런스가 켜져 있으면 씬의 레퍼런스 설정 대신 캐릭터 설정을 적용한다.
            if (character.precise) Object.assign(snapshot, { precise: true, preciseStrength: character.preciseStrength ?? 0.6 })
        }
        if (job.extra.trim()) snapshot.prompt = join([snapshot.prompt, job.extra])
        return Object.assign(snapshot, { jobId: job.id, folder: jobFolder(job) })
    }
    const shotsOf = jobId => queue.shots.get(jobId) ?? []
    const waiting = () => queue.items.filter(item => item.state === 'wait' || item.state === 'run')
    const unfinished = () => queue.items.filter(item => item.state !== 'done')
    const queuedItem = id => queue.items.find(item => item.sceneId === id && item.state !== 'done')
    const queueOrders = id => unfinished().flatMap((item, index) => item.sceneId === id ? [index + 1] : [])
    const delayAverage = () => db.run.delay === 'fixed' ? db.run.fixed * 1000 : db.run.delay === 'random' ? (db.run.min + db.run.max) * 500 : 0
    /** Counts over the whole queue. `leftMs` guesses the time the waiting pictures still take, pauses between them included. */
    const queueStats = () => {
        const stats = { jobs: queue.items.length, finished: 0, errors: 0, total: 0, done: 0, left: 0 }
        for (const item of queue.items) {
            stats.total += item.count
            stats.done += Math.min(item.done, item.count)
            if (item.state === 'done') stats.finished++
            else if (item.state === 'error') stats.errors++
            else stats.left += Math.max(0, item.count - item.done)
        }
        stats.leftMs = stats.left * ((queue.averageMs || NB.backend.typicalMs) + delayAverage())
        return stats
    }
    const queueTotal = () => queueStats().total
    const queueDone = () => queueStats().done

    // 표의 행과 열: 재료에서 선택한 항목 + 선택 해제했더라도 작업이 남아 있는 항목.
    const planRows = () => {
        const chosen = db.plan.sceneIds.map(sceneOf).filter(Boolean)
        return [...chosen, ...db.scenes.filter(entry => !chosen.includes(entry) && queue.items.some(item => item.sceneId === entry.id))]
    }
    /** The first column (null) is "the scene as it is linked". */
    const planColumns = () => {
        const chosen = db.plan.characterIds.map(characterOf).filter(Boolean)
        return [null, ...chosen, ...db.characters.filter(entry => !chosen.includes(entry) && queue.items.some(item => item.characterId === entry.id))]
    }
    /** Puts the waiting jobs in the order of the run (by character or by scene). Finished, running and failed ones keep their place. */
    const arrange = () => {
        if (db.run.order === 'manual') return
        const rows = planRows().map(entry => entry.id)
        const columns = planColumns().map(entry => entry?.id ?? null)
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
    // 이미지 간 대기 타이머만 남은 상태에서 대기 작업이 모두 제거되면 즉시 실행을 종료한다.
    const endIfIdle = () => { if (queue.running && !queue.job && !nextJob()) { halt(); finish() } }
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
    // 현재 생성 중인 요청과 다음 이미지 대기 타이머를 취소한다. 늦게 도착하는 응답은 runQueue에서 무시한다.
    const halt = () => {
        clearTimeout(queue.timer)
        const job = queue.job
        Object.assign(queue, { timer: 0, nextAt: 0, job: null })
        job?.cancel()
    }
    /** Takes jobs out of the queue (their pictures stay). Returns them so the caller can offer to put them back. */
    const dropJobs = ids => {
        const dropped = queue.items.filter(item => ids.includes(item.id))
        if (!dropped.length) return []
        const live = queue.running && dropped.some(item => item.state === 'run')
        if (live) halt()
        setItems(queue.items.filter(item => !dropped.includes(item)))
        saved()
        if (live) runQueue(); else endIfIdle()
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
    /** Writes `folder` (null is the scene's folder) or `extra` (text added to this job's prompt only) on the given jobs. */
    const patchJobs = (ids, patch) => {
        for (const job of queue.items) if (ids.includes(job.id)) Object.assign(job, patch)
        saved()
    }
    const clearDone = () => {
        const done = queue.items.filter(item => item.state === 'done')
        if (done.length) { setItems(queue.items.filter(item => item.state !== 'done')); saved() }
        return done
    }
    /** Moves a waiting job past its nearest waiting neighbour; from then on the order is the user's own. */
    const moveJob = (id, direction) => {
        const items = queue.items
        const from = items.findIndex(item => item.id === id)
        if (from < 0 || items[from].state !== 'wait') return false
        let to = from + direction
        while (items[to] && items[to].state !== 'wait') to += direction
        if (!items[to]) return false
        ;[items[from], items[to]] = [items[to], items[from]]
        db.run.order = 'manual'
        saved()
        return true
    }
    const countJob = (id, direction) => {
        const job = queue.items.find(item => item.id === id)
        if (job) setJob(job.sceneId, job.characterId, job.count + direction)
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
    /** Run settings: `order` ('character' | 'scene' | 'manual'), `delay` ('none' | 'fixed' | 'random') with `fixed`, `min`, `max` in seconds,
     *  `retry` (tries again per job), `streak` (failures in a row that pause the run), `sub` (sub-folder: 'none' | 'character' | 'scene'). */
    const setRun = (name, value) => {
        const run = db.run
        const seconds = () => clamp(Math.round(Number(value) * 10) / 10 || 0, 0, 600)
        if (name === 'fixed') run.fixed = seconds()
        else if (name === 'min') { run.min = seconds(); run.max = Math.max(run.max, run.min) }
        else if (name === 'max') { run.max = seconds(); run.min = Math.min(run.min, run.max) }
        else if (name === 'retry') run.retry = clamp(Math.round(Number(value)) || 0, 0, 9)
        else if (name === 'streak') run.streak = clamp(Math.round(Number(value)) || 1, 1, 99)
        else run[name] = value
        if (name === 'order') arrange()
        saved()
    }
    /** A character's own reference, used whenever a job swaps that character in: `precise` on or off, `preciseStrength`. */
    const setCharacterRef = (id, name, value) => {
        const character = characterOf(id)
        if (!character) return
        character[name] = name === 'precise' ? Boolean(value) : clamp(Math.round(Number(value) * 100) / 100 || 0, 0, 1)
        saved()
    }
    /**
     * Picks a character or a scene as material for the table, or takes it back. Picking fills its row or column with jobs
     * (every chosen scene × every chosen character; scenes alone go in as they are linked). Taking it back removes the jobs that have not started.
     */
    const togglePlan = (kind, id) => {
        const key = kind === 'scene' ? 'sceneIds' : 'characterIds'
        const mine = item => (kind === 'scene' ? item.sceneId : item.characterId) === id
        if (db.plan[key].includes(id)) {
            db.plan[key] = db.plan[key].filter(entry => entry !== id)
            setItems(queue.items.filter(item => !(mine(item) && item.state === 'wait' && !item.done)))
        } else {
            db.plan[key].push(id)
            const pairs = kind === 'scene'
                ? (db.plan.characterIds.length ? db.plan.characterIds : [null]).map(characterId => [id, characterId])
                : db.plan.sceneIds.map(sceneId => [sceneId, id])
            for (const [sceneId, characterId] of pairs) if (!jobOf(sceneId, characterId)) setJob(sceneId, characterId, db.count)
        }
        arrange()
        saved()
        endIfIdle()
    }

    const addQueue = id => {
        if (id === db.sceneId) pruneCharacters()
        const job = jobOf(id)
        if (job?.state === 'error') { retryJobs([job.id]); return true }
        if (job && job.state !== 'done') return true
        // 이미 완료된 씬을 다시 대기열에 추가하면 설정된 장수만큼 추가로 생성한다.
        return Boolean(setJob(id, null, (job?.done ?? 0) + (Math.round(Number(db.count)) || 1)))
    }
    /** Takes jobs off the queue: removed when nothing was made yet, otherwise cut down to what is already made. */
    const lowerJobs = jobs => {
        // 한 번만 중단하고 대상 작업을 모두 제외한 뒤 한 번에 재개한다(개별 처리 시 제외 대상 다음 작업이 잠깐 시작되는 것을 방지).
        const live = queue.running && jobs.some(job => job.state === 'run')
        if (live) halt()
        for (const job of jobs) if (job.done) Object.assign(job, { count: job.done, state: 'done', error: '', tries: 0 })
        setItems(queue.items.filter(item => item.done || !jobs.includes(item)))
        saved()
        if (live) runQueue(); else endIfIdle()
    }
    const toggleQueue = id => {
        const job = jobOf(id)
        if (!job || job.state === 'done') return addQueue(id)
        lowerJobs([job])
        return false
    }
    const unqueue = ids => lowerJobs(ids.map(id => jobOf(id)).filter(job => job && job.state !== 'done'))

    const nextJob = () => {
        for (const item of queue.items) if (item.state === 'run' && item.done >= item.count) item.state = 'done'
        return queue.items.find(item => item.state === 'run') ?? queue.items.find(item => item.state === 'wait')
    }
    const finish = () => {
        const errors = queueStats().errors
        Object.assign(queue, { running: false, job: null, nextAt: 0 })
        saved()
        notice(`생산 완료 · ${queue.made}장${errors ? ` · 오류 ${errors}건` : ''}`)
    }
    const fail = (item, message) => {
        queue.streak++
        item.tries++
        if (item.tries > db.run.retry) Object.assign(item, { state: 'error', error: message, tries: 0 })
        saved()
        if (queue.streak >= db.run.streak) stopQueue(`오류가 ${queue.streak}회 연속 발생해 일시정지했어요`); else pause()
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
        const began = Date.now()
        // Seed가 비어 있으면 무작위, 지정돼 있으면 생성할 때마다 1씩 증가한다(제외 후 재생성해도 새 시드가 되도록 총 생성 수 기준).
        const seed = seedOf()
        const job = queue.job = NB.backend.generate(snapshot, seed === null ? null : seed + item.made)
        job.done.then(result => {
            // 일시정지 후 늦게 도착한 응답은 버린다.
            if (queue.job !== job) return
            queue.job = null
            const took = Date.now() - began
            queue.averageMs = queue.averageMs ? queue.averageMs * 0.8 + took * 0.2 : took
            Object.assign(result, { label: jobName(item), jobId: item.id })
            session.results.unshift(result)
            queue.shots.set(item.id, [...shotsOf(item.id), result])
            item.done++
            item.made++
            // 생성 도중 제외 표시가 해제돼 목표 장수에 이미 도달했더라도, 새로 생성된 이미지는 완료 수에 포함한다.
            if (item.done > item.count) item.count = item.done
            item.tries = 0
            queue.streak = 0
            queue.made++
            if (item.done >= item.count) item.state = 'done'
            if (item.sceneId === db.sceneId) session.shot = 0
            saved('results', 'shot')
            pause()
        }, error => { if (queue.job === job) { queue.job = null; fail(item, error.message) } })
    }
    /** Starts or resumes the queue. On the images screen an empty queue takes the scene being edited first. */
    const startQueue = () => {
        if (queue.running) return
        if (!nextJob() && !(session.page === 'images' && addQueue(db.sceneId) && nextJob())) { notice('실행할 작업이 없어요'); return }
        Object.assign(queue, { streak: 0, made: 0 })
        runQueue()
    }
    /** "Make this scene now": queues it unless it is already waiting, then starts the queue. */
    const produceScene = id => {
        if (!addQueue(id)) return
        if (!queue.running) { Object.assign(queue, { streak: 0, made: 0 }); runQueue() }
    }
    /** Pauses the run: the picture being made is dropped and everything not made yet stays queued. */
    function stopQueue(why = '일시정지했어요 · 남은 작업은 대기열에 유지돼요') {
        if (!queue.running) return false
        halt()
        queue.running = false
        // 생성 중이던 작업은 대기 상태로 되돌린다. 그사이 제외 해제로 목표 장수가 채워졌으면 완료로 처리한다.
        for (const item of queue.items) { item.tries = 0; if (item.state === 'run') { item.state = 'wait'; settle(item) } }
        arrange()
        saved()
        notice(why)
        return true
    }

    NB.store = {
        SAMPLERS, SIZES, LISTS: { samplers: SAMPLERS, sizes: SIZES }, PARTS, PART_NAMES, params,
        get db() { return db },
        session, watch, touch, flush, saved, changed, typed,
        /** Shows a message the way the screen has chosen (a toast). */
        say: message => notice(message),
        /** The screen decides how a message from the store is shown. */
        set onNotice(run) { notice = run },
        /** Loads what was saved, or the example data on a first run, then the results that already exist for those scenes. */
        async load() {
            db = (await NB.backend.load()) ?? NB.seed()
            db.layout ??= {}
            // 생산 화면 영속 데이터: 선택한 재료, 실행 규칙, 작업 목록. 실행 중이던 작업은 재시작 시 대기 상태로 복원된다.
            db.plan ??= { sceneIds: [], characterIds: [] }
            db.run ??= { order: 'character', delay: 'none', fixed: 3, min: 2, max: 8, retry: 1, streak: 3, sub: 'none' }
            db.jobs ??= []
            // 자료 화면: 일부러 만든 빈 폴더, 휴지통. 캐릭터에는 폴더가 없던 저장본을 위해 기본 폴더를 채운다.
            db.libFolders ??= { preset: [], character: [] }
            db.trash ??= NB.seedTrash?.() ?? []
            for (const character of db.characters) character.folder ??= NO_FOLDER
            for (const job of db.jobs) { job.made ??= job.done; job.tries = 0; if (job.state === 'run') { job.state = 'wait'; settle(job) } }
            session.queue.items = db.jobs
            session.results = await NB.backend.results(db.scenes.map(entry => ({ snapshot: resolve(entry), label: entry.name })))
        },
        scene, partOf, holder, presetList, presetsOf, charactersOf, resolve, read, under,
        sceneList, sceneResults, resultsOf, editorKey, matchesEditor, waiting, queuedItem, queueOrders, queueTotal, queueDone,
        folderPaths, folderTree, folderRows,
        selectScene, selectFolder, toggleFolder, addFolder, setView, setTreeRoot, setPage, setLayout, setStep, openSheet, closeSheet,
        showResult, openHistory, closeHistory, setHistory, restoreResult, undoRestore, useSeed,
        write, toggleLink, togglePart, setPart, addCharacter, removeCharacter, pruneCharacters, newScene, updateItem, presetFromScene,
        addQueue, toggleQueue, unqueue, startQueue, produceScene, stopQueue,
        jobOf, jobName, jobFolder, jobSnapshot, shotsOf, unfinished, queueStats, planRows, planColumns,
        setJob, dropJobs, restoreJobs, retryJobs, patchJobs, clearDone, moveJob, countJob, markShot, setRun, setCharacterRef, togglePlan,
        NO_FOLDER, libItems, libItem, libFolders, usedBy, addItem, copyItems, patchItem, moveItems, addLibFolder, renameLibFolder, removeItems, restoreTrash, purgeTrash, replaceAll,
    }
})(window.NB)
