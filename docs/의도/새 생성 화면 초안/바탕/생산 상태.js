// 생산 화면 전용 UI 상태: 작업 표의 커서·선택 셀, 보기 모드(표·이미지·목록), 필터. 작업 데이터와 실행은 상태.js가 담당한다.
// 생산 화면 블록(재료, 작업, 설정, 진행)과 결과 창은 서로를 직접 호출하지 않고 여기의 선택 상태를 공유한다(변경 시 `factory` 토픽 알림).
// 실제 앱에서는 생산 화면 UI 스토어로 대체하며, 생산 화면을 제외할 때 함께 제거한다.
;(NB => {
    const store = NB.store
    const { clamp } = NB
    // 표 뷰: row·column이 커서(-1은 헤더 셀: 행 헤더는 행 전체, 열 헤더는 열 전체, 코너는 표 전체), anchor는 범위 선택 시작점.
    // 목록 뷰: at이 커서, from이 범위 선택 시작 행. want는 설정 블록 진입 시 우선 포커스할 필드 이름.
    const state = store.session.factory = { view: 'table', filter: 'all', row: 0, column: 0, anchor: null, at: 0, from: null, want: '' }
    const FILTERS = {
        all: () => true,
        left: job => job.state === 'wait' || job.state === 'run',
        error: job => job.state === 'error',
        done: job => job.state === 'done',
    }
    const isList = () => state.view === 'list'
    const listJobs = () => store.session.queue.items.filter(FILTERS[state.filter])
    const span = (a, b, size) => a < 0 || b < 0 ? [0, size - 1] : [Math.min(a, b), Math.max(a, b)]
    const cell = (entry, character) => ({ sceneId: entry.id, characterId: character?.id ?? null, job: store.jobOf(entry.id, character?.id ?? null) })
    // 행·열·목록이 줄어들어도 커서가 범위를 벗어나지 않도록 보정한다.
    const fit = () => {
        // 표가 비어 있는 동안에도 커서는 첫 셀 위치(0, 0)를 유지해 행이 생겼을 때 헤더가 아니라 첫 셀에 놓이게 한다.
        const rows = Math.max(0, store.planRows().length - 1)
        const columns = store.planColumns().length - 1
        const lines = Math.max(0, listJobs().length - 1)
        state.row = clamp(state.row, -1, rows)
        state.column = clamp(state.column, -1, columns)
        state.at = clamp(state.at, 0, lines)
        // 범위 선택 시작점(anchor/from)도 함께 범위에 맞게 보정한다.
        if (state.anchor) Object.assign(state.anchor, { row: clamp(state.anchor.row, -1, rows), column: clamp(state.anchor.column, -1, columns) })
        if (state.from !== null) state.from = clamp(state.from, 0, lines)
    }
    /** The picked cells as { sceneId, characterId, job }. In the table an empty cell has no job; in the list every row is a job. */
    const picked = () => {
        fit()
        if (isList()) {
            const jobs = listJobs()
            if (!jobs.length) return []
            const [first, last] = span(state.from ?? state.at, state.at, jobs.length)
            return jobs.slice(first, last + 1).map(job => ({ sceneId: job.sceneId, characterId: job.characterId, job }))
        }
        const rows = store.planRows()
        const columns = store.planColumns()
        if (!rows.length) return []
        const anchor = state.anchor ?? state
        const [top, bottom] = span(anchor.row, state.row, rows.length)
        const [left, right] = span(anchor.column, state.column, columns.length)
        const cells = []
        for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) cells.push(cell(rows[row], columns[column]))
        return cells
    }
    const pickedJobs = () => picked().map(entry => entry.job).filter(Boolean)
    /** The scene under the cursor, whatever is picked around it (null on a column head or an empty list). */
    const cursorScene = () => {
        fit()
        if (isList()) return listJobs()[state.at]?.sceneId ?? null
        return store.planRows()[state.row]?.id ?? null
    }
    // 표 커서가 이동하면 현재 선택된 씬도 동기화해, 편집 시트를 열어 둔 경우 해당 씬이 바로 표시되게 한다.
    const moved = () => {
        const sceneId = cursorScene()
        if (sceneId) store.selectScene(sceneId)
        store.touch('factory')
    }
    /** Moves the cursor; `extend` keeps the starting cell so a range is picked. */
    const move = (rows, columns, extend = false) => {
        fit()
        if (isList()) {
            state.from = extend ? state.from ?? state.at : null
            state.at = clamp(state.at + rows, 0, Math.max(0, listJobs().length - 1))
        } else {
            state.anchor = extend ? state.anchor ?? { row: state.row, column: state.column } : null
            state.row += rows
            state.column += columns
            fit()
        }
        moved()
    }
    /** Puts the cursor on a table cell by ids; '' for either is the head of that row or column. */
    const pick = (sceneId, characterId, extend = false) => {
        fit()
        const row = sceneId === '' ? -1 : store.planRows().findIndex(entry => entry.id === sceneId)
        const column = characterId === '' ? -1 : store.planColumns().findIndex(entry => (entry?.id ?? null) === characterId)
        // 표에 없는 항목이면 헤더 셀(전체 선택)로 오인되지 않도록 무시한다.
        if ((sceneId !== '' && row < 0) || (characterId !== '' && column < 0)) return
        state.anchor = extend ? state.anchor ?? { row: state.row, column: state.column } : null
        Object.assign(state, { row, column })
        moved()
    }
    const pickJob = (id, extend = false) => {
        const index = listJobs().findIndex(job => job.id === id)
        if (index < 0) return
        fit()
        state.from = extend ? state.from ?? state.at : null
        state.at = index
        moved()
    }
    const pickAll = () => {
        if (isList()) Object.assign(state, { from: 0, at: Math.max(0, listJobs().length - 1) })
        else Object.assign(state, { anchor: null, row: -1, column: -1 })
        store.touch('factory')
    }
    /** Puts the cursor on a job in whichever view is showing (the filter is dropped when it hides the job). */
    const focusJob = id => {
        const job = store.session.queue.items.find(item => item.id === id)
        if (!job) return
        if (isList()) {
            if (!listJobs().includes(job)) state.filter = 'all'
            Object.assign(state, { from: null, at: listJobs().indexOf(job) })
        } else {
            const row = store.planRows().findIndex(entry => entry.id === job.sceneId)
            const column = store.planColumns().findIndex(entry => (entry?.id ?? null) === job.characterId)
            // 표에 표시되지 않는 작업(씬이나 캐릭터가 삭제된 경우)은 헤더 셀로 점프하지 않고 그대로 둔다.
            if (row >= 0 && column >= 0) Object.assign(state, { anchor: null, row, column })
        }
        moved()
    }
    const setView = view => {
        if (view === state.view) return
        const job = pickedJobs()[0]
        state.view = view
        Object.assign(state, { anchor: null, from: null })
        if (job) focusJob(job.id); else store.touch('factory')
    }
    /** A filter is a way of reading the list, so choosing one shows the list. */
    const setFilter = filter => {
        Object.assign(state, { filter, view: 'list', at: 0, from: null, anchor: null })
        moved()
    }
    /**
     * Types a count into the picked cells. Cells that already hold a job get the count; empty ones are left alone,
     * unless nothing picked holds a job, in which case the empty cells are filled.
     */
    const fill = count => {
        const cells = picked()
        const held = cells.filter(entry => entry.job)
        for (const entry of held.length ? held : cells) store.setJob(entry.sceneId, entry.characterId, count)
        store.touch('factory')
        return (held.length ? held : cells).length
    }
    /** Space: fills the empty cells among the picked ones with the default count; when none is empty, takes the jobs out and returns them. */
    const toggle = () => {
        const cells = picked()
        const empty = cells.filter(entry => !entry.job)
        if (!empty.length) return drop()
        for (const entry of empty) store.setJob(entry.sceneId, entry.characterId, store.db.count)
        store.touch('factory')
        return []
    }
    const drop = () => {
        const dropped = store.dropJobs(pickedJobs().map(job => job.id))
        store.touch('factory')
        return dropped
    }
    const retry = () => store.retryJobs(pickedJobs().map(job => job.id))
    /** Every picture made in this run, in queue order, as { job, result }: what the result window walks through. */
    const shots = () => store.session.queue.items.flatMap(job => store.shotsOf(job.id).map(result => ({ job, result })))

    store.factory = {
        state, FILTERS: Object.keys(FILTERS), listJobs, picked, pickedJobs, cursorScene,
        move, pick, pickJob, pickAll, focusJob, setView, setFilter, fill, toggle, drop, retry, shots,
        /** Asks the settings block to start on a named field the next time it is entered. */
        want(field) { state.want = field },
    }
})(window.NB)
