// 그림체 연구소 화면: 왼쪽 메뉴 | 가운데 본문 | 오른쪽 조합 상세. 작가 태그 조합을 만들고, 둘씩 겨뤄 취향을 가리고, 좋은 조합끼리 섞어 키운 뒤 프리셋으로 저장한다.
// 메뉴가 곧 작업 순서다: 1 작가 모으기 → 2 조합 만들기 → 3 견본 뽑기 → 4 겨루기 → 5 키우기 → 6 고르기, 그리고 통계 · 정리.
// 지금 앱의 탭 8개는 이 순서에 흡수했다(탐색 마켓·컬렉션 → 고르기, PNG 분석 → 작가 모으기의 '이미지에서 뽑기', 템플릿 → 조합 만들기의 규칙과 견본 프롬프트).
// 견본 그림은 흉내 어댑터의 picture()가 조합의 태그와 시드로 그린다. 데이터는 db.lab에 저장되고, 고른 조합은 상태.js의 addItem으로 프리셋이 된다.
;(NB => {
    const { $, $$, esc, icon } = NB
    const F = NB.fields
    const PAGE = 'stylelab'
    const STEPS = [['artists', '작가 모으기'], ['combos', '조합 만들기'], ['sample', '견본 뽑기'], ['duel', '겨루기'], ['evolve', '키우기'], ['pick', '고르기'], ['stats', '통계 · 정리']]
    const FILTERS = [['all', '전체'], ['favorite', '즐겨찾기'], ['fresh', '새 후보']]
    const NEED = 4          // 이만큼 겨뤄 보기 전에는 순위를 믿기 어렵다고 본다
    const round = value => Math.round(value * 100) / 100
    const seed = () => {
        const artists = 'abcdefghijkl'.split('').map(letter => `artist_${letter}`)
        const combos = [[0, 3, 10], [2, 3], [0, 1, 5], [6, 10], [1, 7], [4, 9], [8, 11, 2], [5, 6]].map((picks, index) => ({
            id: `lab-${index + 1}`, no: index + 1, tags: picks.map((at, order) => [artists[at], round(1.2 - order * 0.2)]), gen: 1, elo: 1500 + (4 - index) * 14, wins: Math.max(0, 5 - index), losses: Math.min(index, 4), ties: index % 2,
            favorite: index === 0, locked: false, note: index === 0 ? '선이 가늘고 색이 맑음' : '', seed: 9000 + index * 37, sampled: index < 6, fresh: false,
        }))
        return { step: 'duel', artists, combos, count: combos.length, comboId: 'lab-1', filter: 'all', votes: 12, generation: 1, log: [],
            rules: { count: 4, minArtists: 2, maxArtists: 3, minWeight: 0.8, maxWeight: 1.2 }, sample: { prompt: '{조합}, 1girl, upper body, looking at viewer, simple background', delay: 2 },
            evo: { parents: 4, children: 4, mutation: 20 }, clean: { battles: 4, elo: 1470 } }
    }
    const db = () => NB.store.db.lab ??= seed()
    const state = { help: false, duel: null, next: null, last: [], rounds: [], sampling: null, cursor: { artists: 0 } }
    const touch = (...more) => NB.store.touch('lab', ...more)
    const save = (...more) => NB.store.changed('lab', ...more)
    const combo = (id = db().comboId) => db().combos.find(entry => entry.id === id)
    const battles = entry => entry.wins + entry.losses + entry.ties
    const tagText = entry => entry.tags.map(([name, weight]) => weight === 1 ? `artist:${name}` : `${weight}::artist:${name}::`).join(', ')
    const short = entry => entry.tags.map(([name, weight]) => `${name}${weight === 1 ? '' : ` ${weight}`}`).join(' · ')
    // 견본 그림은 프롬프트와 시드가 같으면 같으므로 한 번 그린 것을 다시 쓴다.
    const images = new Map()
    const image = entry => {
        const prompt = db().sample.prompt.replace('{조합}', tagText(entry))
        const key = `${entry.seed}|${prompt}`
        if (!images.has(key)) images.set(key, NB.backend.picture(prompt, entry.seed))
        return images.get(key)
    }
    const ranked = () => [...db().combos].sort((a, b) => b.elo - a.elo)
    const listed = () => ranked().filter(entry => db().filter === 'all' || (db().filter === 'favorite' ? entry.favorite : entry.fresh))
    const unsampled = () => db().combos.filter(entry => !entry.sampled)
    /** The combinations the next generation is bred from: the best ranked ones that have been compared. */
    const parents = () => ranked().filter(entry => entry.sampled && battles(entry)).slice(0, Math.max(2, db().evo.parents))
    /** True while the how-to covers the step (asked for with F1, or shown because there is nothing to work on yet). */
    const guiding = () => state.help || (!db().combos.length && !['artists', 'combos'].includes(db().step))
    const pickRandom = list => list[Math.floor(Math.random() * list.length)]
    const between = (min, max) => min + Math.random() * (max - min)
    const add = (tags, more = {}) => {
        const lab = db()
        const entry = { id: NB.uid('lab'), no: ++lab.count, tags, gen: lab.generation, elo: 1500, wins: 0, losses: 0, ties: 0, favorite: false, locked: false, note: '', seed: Math.floor(Math.random() * 1e9), sampled: false, fresh: true, ...more }
        lab.combos.push(entry)
        return entry
    }
    /** Makes `rules.count` random combinations out of the artist list. */
    const makeRandom = () => {
        const { artists, rules } = db()
        if (artists.length < 2) { NB.toast('작가가 둘 이상 있어야 조합을 만들 수 있어요'); return }
        const low = NB.clamp(Math.min(rules.minArtists, rules.maxArtists), 1, artists.length)
        const high = NB.clamp(Math.max(rules.minArtists, rules.maxArtists), low, artists.length)
        for (let made = 0; made < rules.count; made++) {
            const pool = [...artists].sort(() => Math.random() - 0.5).slice(0, Math.round(between(low, high)))
            add(pool.map(name => [name, round(Math.round(between(rules.minWeight, rules.maxWeight) * 20) / 20)]))
        }
        db().comboId = db().combos.at(-1).id
        save()
        NB.toast(`조합 ${rules.count}개를 만들었어요 · 견본을 뽑아야 겨룰 수 있어요`)
    }
    /** Draws samples one at a time for the combinations that have none, resting `sample.delay` seconds between pictures. */
    const sampleAll = () => {
        if (state.sampling) { clearTimeout(state.sampling); state.sampling = null; touch(); NB.toast('견본 뽑기를 멈췄어요'); return }
        if (!unsampled().length) { NB.toast('견본이 없는 조합이 없어요'); return }
        const next = () => {
            const entry = unsampled()[0]
            if (!entry) { state.sampling = null; touch(); NB.toast('견본을 모두 뽑았어요 · 겨루기로 이어가요'); return }
            entry.sampled = true
            save()
            state.sampling = setTimeout(next, unsampled().length ? NB.backend.typicalMs + db().sample.delay * 300 : 0)
        }
        state.sampling = setTimeout(next, NB.backend.typicalMs)
        touch()
    }
    /** Two to compare: the least compared one against the nearest in rating. `skip` are ids to leave out, `last` is a pair not to show again. */
    const pickPair = (skip = [], last = []) => {
        const pool = db().combos.filter(entry => entry.sampled && !skip.includes(entry.id)).sort((a, b) => battles(a) - battles(b))
        for (const first of pool) {
            const second = pool.filter(entry => entry !== first && !(last.includes(first.id) && last.includes(entry.id))).sort((a, b) => Math.abs(a.elo - first.elo) - Math.abs(b.elo - first.elo))[0]
            if (second) return [first.id, second.id]
        }
        return pool.length >= 2 ? [pool[0].id, pool[1].id] : null
    }
    const usable = pair => pair?.every(id => combo(id)?.sampled) ? pair : null
    /** Moves on: the pair shown as "next" becomes the one being judged, and a new next pair is drawn from the others. */
    const nextDuel = () => {
        state.last = state.duel ?? []
        state.duel = usable(state.next) ?? pickPair([], state.last)
        state.next = null
    }
    const duel = () => { if (!usable(state.duel)) nextDuel(); return state.duel?.map(id => combo(id)) ?? null }
    /** The pair after this one, shown ahead of time. It shares nobody with the pair being judged, so there is none until four have samples. */
    const upcoming = () => {
        if (!state.duel) return null
        // 방금 지나간 판(건너뛴 판 포함)이 곧바로 다음 판으로 돌아오지 않게 한다.
        if (!usable(state.next) || state.next.some(id => state.duel.includes(id))) state.next = pickPair(state.duel, state.last)
        return state.next?.map(id => combo(id)) ?? null
    }
    /** `result` is 1 (left wins), 0 (right wins), 0.5 (about the same) or null (skip). */
    const vote = result => {
        const pair = duel()
        if (!pair) return
        const [left, right] = pair
        // 되돌릴 수 있게 이 판에서 바뀌는 것을 적어 둔다(건너뛴 판도 한 판이다). 창을 다시 열면 사라진다.
        const kept = entry => ({ elo: entry.elo, wins: entry.wins, losses: entry.losses, ties: entry.ties, fresh: entry.fresh })
        state.rounds.push({ pair: [left.id, right.id], result, before: [kept(left), kept(right)], comboId: db().comboId, last: state.last })
        if (state.rounds.length > 50) state.rounds.shift()
        if (result !== null) {
            const expected = 1 / (1 + 10 ** ((right.elo - left.elo) / 400))
            left.elo = Math.round(left.elo + 32 * (result - expected))
            right.elo = Math.round(right.elo + 32 * (expected - result))
            if (result === 0.5) { left.ties++; right.ties++ } else { (result ? left : right).wins++; (result ? right : left).losses++ }
            left.fresh = right.fresh = false
            db().votes++
            db().comboId = (result === 0 ? right : left).id
        }
        nextDuel()
        // 안내 줄의 되돌리기는 되돌릴 판이 있을 때만 보이므로 안내 줄도 다시 그린다.
        save('legend')
    }
    /** Takes back the last round, a skipped one too: both get their numbers back and the round is shown again, while the round it had moved on to waits as the next. */
    const unvote = () => {
        const round = state.rounds.pop()
        const pair = round?.pair.map(id => combo(id))
        if (!pair || pair.some(entry => !entry)) { state.rounds = []; return false }
        pair.forEach((entry, side) => Object.assign(entry, round.before[side]))
        if (round.result !== null) db().votes--
        db().comboId = round.comboId
        const shown = state.duel
        state.duel = round.pair
        state.last = round.last
        state.next = usable(shown) && !shown.some(id => round.pair.includes(id)) ? shown : null
        save('legend')
        return true
    }
    /** What the last round decided, for the line beside the undo button. */
    const lastRound = () => {
        const round = state.rounds.at(-1)
        if (!round) return ''
        if (round.result === null) return '방금 건너뜀'
        if (round.result === 0.5) return '방금 비슷함'
        return `방금 조합 ${combo(round.pair[round.result ? 0 : 1])?.no ?? ''} 승`
    }
    /** Breeds the top combinations: each child takes artists from two parents, then weights drift and an artist may be swapped. */
    const evolve = () => {
        const lab = db()
        const pool = parents()
        if (pool.length < 2) { NB.toast('겨뤄 본 조합이 둘 이상 있어야 키울 수 있어요'); return }
        lab.generation++
        const rate = lab.evo.mutation / 100
        for (let made = 0; made < lab.evo.children; made++) {
            const [first, second] = [...pool].sort(() => Math.random() - 0.5)
            const mixed = new Map([...first.tags.filter(() => Math.random() < 0.6), ...second.tags.filter(() => Math.random() < 0.6)])
            if (mixed.size < 2) for (const [name, weight] of [...first.tags, ...second.tags]) if (mixed.size < 2) mixed.set(name, weight)
            const tags = [...mixed].slice(0, 4).map(([name, weight]) => [Math.random() < rate ? pickRandom(lab.artists) ?? name : name, round(NB.clamp(weight + (Math.random() < rate ? between(-0.2, 0.2) : 0), 0.5, 1.5))])
            add([...new Map(tags)], { parents: [first.no, second.no] })
        }
        lab.log.unshift({ gen: lab.generation, parents: pool.map(entry => entry.no), children: lab.evo.children })
        save()
        NB.toast(`${lab.generation}세대 조합 ${lab.evo.children}개를 만들었어요 · 견본을 뽑고 다시 겨뤄요`)
    }
    const toPreset = () => {
        const entry = combo()
        if (!entry) { NB.toast('저장할 조합을 먼저 골라 주세요'); return }
        NB.store.addItem('preset', '그림체', { name: `조합 ${entry.no}`, prompt: tagText(entry) })
        NB.toast(`프리셋 '조합 ${entry.no}'로 저장했어요 · 프리셋 화면이나 조합에서 씬에 연결해요`)
    }
    const copyTags = () => { const entry = combo(); if (!entry) return; navigator.clipboard?.writeText(tagText(entry)).catch(() => {}); NB.toast('태그를 복사했어요') }
    const remove = ids => {
        const gone = db().combos.filter(entry => ids.includes(entry.id) && !entry.locked)
        if (!gone.length) { NB.toast('잠근 조합은 지워지지 않아요'); return }
        db().combos = db().combos.filter(entry => !gone.includes(entry))
        state.duel = state.next = null
        state.rounds = []
        save()
        // 되돌릴 때는 지운 것만 다시 넣는다(그사이 새로 만든 조합을 덮어쓰지 않게).
        NB.toast(`조합 ${gone.length}개를 지웠어요`, () => { for (const entry of gone) if (!combo(entry.id)) db().combos.push(entry); save() })
    }
    const flip = key => { const entry = combo(); if (!entry) return; entry[key] = !entry[key]; save() }
    const toggleHelp = () => { state.help = !state.help; touch('legend') }
    const setStep = key => { db().step = key; state.help = false; save('legend') }

    NB.blocks['lab-menu'] = {
        mount(el) {
            const counts = () => {
                const lab = db()
                return { artists: `${lab.artists.length}명`, combos: `${lab.combos.length}개`, sample: unsampled().length ? `${unsampled().length}개 남음` : '', duel: lab.votes ? `${lab.votes}판` : '', evolve: `${lab.generation}세대`, pick: lab.combos.some(entry => entry.favorite) ? `★ ${lab.combos.filter(entry => entry.favorite).length}` : '', stats: '' }
            }
            NB.menuBlock(el, {
                name: 'lab-menu', page: PAGE, title: '연구소', home: 'lab-main', homeLabel: '본문으로', topics: ['lab', 'data'],
                rows: () => STEPS.map(([id, label], index) => ({ id, label, meta: counts()[id], group: id === 'stats' ? '살펴보기' : '작업 순서', mark: id === 'stats' ? '<i></i>' : `<i>${index + 1}</i>` })),
                current: () => db().step,
                choose: setStep,
            })
        },
    }

    NB.blocks['lab-main'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-main')
            const form = NB.form(el, {
                read: key => { const [group, name] = key.split('.'); return db()[group][name] },
                write(key, value) { const [group, name] = key.split('.'); db()[group][name] = value; save() },
            })
            // 안내 줄의 블록 이름은 제목과 같게 지금 단계의 이름을 쓴다.
            NB.zone({ name: 'lab-main', get title() { return STEPS.find(([key]) => key === db().step)[1] }, letter: 'G', page: PAGE, home: true, el: () => el, focus() { store.flush(); body.focus(); touch() } })
            NB.digitFree.push('lab-main', 'lab-menu')
            const GUIDE = [
                ['작가 모으기', `<em>1 작가 모으기</em>에서 작가 태그를 붙여 넣거나 <em>이미지에서 뽑기</em>로 그림의 메타데이터에서 가져와요.`],
                ['조합 만들기', `<em>2 조합 만들기</em>에서 작가 수와 가중치 범위를 정하고 <em>랜덤으로 만들기</em>${NB.kbd('N')}를 눌러요.`],
                ['견본 뽑기', `<em>3 견본 뽑기</em>에서 견본 프롬프트를 정하고 ${NB.kbd('Enter')}로 조합마다 한 장씩 뽑아요. 견본은 Anlas가 들어요.`],
                ['겨루기', `<em>4 겨루기</em>에서 두 장을 보고 ${NB.kbd('←')} ${NB.kbd('→')}로 나은 쪽을 골라요. 비슷하면 ${NB.kbd('↑')}, 모르겠으면 ${NB.kbd('↓')}로 넘겨요. 고를수록 순위가 정해져요.`],
                ['키우기', `<em>5 키우기</em>에서 순위가 높은 조합끼리 섞어 다음 세대를 만들고, 다시 견본을 뽑아 겨뤄요.`],
                ['고르기', `<em>6 고르기</em>에서 순위대로 둘러보고 ${NB.kbd('Space')}로 즐겨찾기에 담아요. 마음에 드는 조합은 <em>프리셋으로 저장</em>${NB.kbd('Ctrl+S')}해 씬에 연결해요.`],
            ]
            el.innerHTML = `<div class="pg-head"><div class="zone-head"><b data-title></b>${NB.zoneKey('lab-main')}<span data-help></span></div><span class="meta" data-meta></span><span class="right" data-right></span></div><div class="pg-body" tabindex="-1" data-tab></div>`
            const body = $('.pg-body', el)
            const typing = () => document.activeElement?.matches('input, textarea')
            const item = (entry, rank) => `<div class="item lab-item" data-do="lab-pick" data-dbl="lab-detail" data-arg="${entry.id}" ${entry.id === db().comboId ? 'data-current' : ''}><i class="rank">${rank}</i><b>조합 ${entry.no}</b><small>${esc(short(entry))}</small>
                <span class="meta">${entry.favorite ? '★ ' : ''}${entry.locked ? '잠금 · ' : ''}${entry.sampled ? '' : '견본 없음 · '}${entry.fresh ? '새 후보' : `${entry.elo} · ${entry.wins}승 ${entry.losses}패`}</span></div>`
            const tile = entry => `<div class="tile" data-do="lab-pick" data-dbl="lab-detail" data-arg="${entry.id}" ${entry.id === db().comboId ? 'data-current' : ''}><div class="tile-shot">${entry.sampled ? `<img src="${image(entry)}" alt="">` : icon('noimage')}</div>
                <b>조합 ${entry.no}${entry.favorite ? ' ★' : ''}</b><small>${entry.fresh ? '새 후보' : `${entry.elo} · ${entry.wins}승 ${entry.losses}패`}</small></div>`
            const filterSwitch = () => `<span class="switch">${FILTERS.map(([key, text]) => `<button type="button" tabindex="-1" data-do="lab-filter" data-arg="${key}" data-keep-focus ${key === db().filter ? 'data-current' : ''}>${text}</button>`).join('')}${icon('swap')}<kbd data-zone-only="lab-main">F</kbd></span>`
            const button = (action, label, key, primary = false) => `<button type="button" tabindex="-1" class="${primary ? 'act strong' : 'act'}" data-do="${action}" data-keep-focus>${label}<kbd data-zone-only="lab-main">${key}</kbd></button>`
            // 단계마다: meta(제목 옆 요약), right(제목 줄의 버튼), body(본문). 본문의 값 칸(data-f)은 "묶음.이름"으로 db.lab과 이어진다.
            const VIEWS = {
                artists: {
                    meta: () => `${db().artists.length}명`,
                    right: () => button('lab-extract', '이미지에서 뽑기', 'Ctrl+O'),
                    body: () => `<div class="lab-add edit-strip"><input data-add data-tab placeholder="작가 태그를 적거나 붙여 넣기 (쉼표나 줄바꿈으로 여러 명)" spellcheck="false" aria-label="작가 추가"><span class="note">추가${NB.kbd('Enter')}</span></div>
                        <div class="items">${db().artists.map((name, index) => `<div class="item lab-item" data-do="lab-artist" data-arg="${index}" ${index === state.cursor.artists ? 'data-current' : ''}><i class="rank">${index + 1}</i><b>${esc(name)}</b><small></small><span class="meta">조합 ${db().combos.filter(entry => entry.tags.some(([tag]) => tag === name)).length}</span></div>`).join('') || '<p class="none lab-none">아직 작가가 없어요. 위 칸에 작가 태그를 적어 추가해요.</p>'}</div>`,
                },
                combos: {
                    meta: () => `${db().combos.length}개`,
                    right: () => button('lab-make', `랜덤으로 ${db().rules.count}개 만들기`, 'N', true),
                    body: () => `<div class="lab-form edit-strip">${F.number('rules.count', '한 번에 만들 수', { min: 1, max: 20, inc: 1, unit: '개' })}<span class="range">${F.number('rules.minArtists', '작가 수 최소', { min: 1, max: 6, inc: 1 })}${F.number('rules.maxArtists', '작가 수 최대', { min: 1, max: 6, inc: 1 })}</span>
                        <span class="range">${F.number('rules.minWeight', '가중치 최소', { min: 0.5, max: 1.5, inc: 0.05 })}${F.number('rules.maxWeight', '가중치 최대', { min: 0.5, max: 1.5, inc: 0.05 })}</span></div>
                        <div class="items">${ranked().map((entry, index) => item(entry, index + 1)).join('') || '<p class="none lab-none">아직 조합이 없어요. 랜덤으로 만들기를 눌러 시작해요.</p>'}</div>`,
                },
                sample: {
                    meta: () => state.sampling ? `뽑는 중 · ${unsampled().length}개 남음` : unsampled().length ? `견본 없는 조합 ${unsampled().length}개` : '모든 조합에 견본이 있어요',
                    right: () => button('lab-sample', state.sampling ? '멈춤' : `견본 ${unsampled().length}장 뽑기`, 'Enter', true),
                    body: () => `<div class="lab-form wide edit-strip">${F.area('sample.prompt', '견본 프롬프트<em class="scope">{조합} 자리에 작가 태그가 들어가요</em>', { rows: 2 })}${F.number('sample.delay', '견본 사이 쉬기', { min: 0, max: 30, inc: 1, unit: '초' })}</div>
                        <p class="note">모든 조합을 같은 프롬프트와 시드 규칙으로 한 장씩 뽑아 그림체만 비교해요. 견본 한 장마다 Anlas가 들어요(초안은 계산하지 않아요).</p>
                        <div class="tiles">${db().combos.map(tile).join('')}</div>`,
                },
                duel: {
                    meta: () => `${db().votes}판 · 더 겨뤄 봐야 할 조합 ${db().combos.filter(entry => entry.sampled && battles(entry) < NEED).length}개`,
                    // 키 한 번으로 판이 넘어가므로, 방금 무엇을 골랐는지와 되돌리는 버튼을 제목 줄에 늘 둔다(되돌릴 판이 없으면 흐리다).
                    right: () => `<span class="meta">${lastRound()}</span><button type="button" tabindex="-1" class="act" data-do="lab-unvote" data-keep-focus ${state.rounds.length ? '' : 'aria-disabled="true"'}>되돌리기<kbd data-zone-only="lab-main">Ctrl+Z</kbd></button>`,
                    body() {
                        const pair = duel()
                        if (!pair) return `<p class="none lab-none">견본이 있는 조합이 둘 이상이어야 겨룰 수 있어요. <em>2 조합 만들기</em>와 <em>3 견본 뽑기</em>를 먼저 해요.</p>`
                        const next = upcoming()
                        // 지금 판 → 버튼 → 다음 판. 다음 판은 남는 높이에만 흐리게 보이고 누를 수 없다(키와 버튼은 늘 지금 판의 것이다).
                        return `<div class="duel">${pair.map((entry, side) => `<figure data-do="lab-vote" data-arg="${side ? 0 : 1}"><div class="duel-cell"><img src="${image(entry)}" alt=""></div><figcaption><b>조합 ${entry.no}</b><span>${esc(short(entry))}</span></figcaption></figure>`).join('')}</div>
                            ${next ? `<div class="duel-next" data-after-votes><div class="duel-next-in"><p class="meta">다음 판</p><div class="duel">${next.map(entry => `<figure><div class="duel-cell"><img src="${image(entry)}" alt=""></div><figcaption><b>조합 ${entry.no}</b></figcaption></figure>`).join('')}</div></div></div>` : ''}
                            <div class="duel-votes">${[['1', '왼쪽이 낫다', '←', 'left'], ['0.5', '비슷함', '↑', 'tie'], ['skip', '건너뛰기', '↓', 'skip'], ['0', '오른쪽이 낫다', '→', 'right']].map(([value, label, key, area]) => `<button type="button" tabindex="-1" class="act" style="grid-area:${area}" data-do="lab-vote" data-arg="${value}" data-keep-focus>${label}<kbd data-zone-only="lab-main">${key}</kbd></button>`).join('')}</div>`
                    },
                },
                evolve: {
                    meta: () => `${db().generation}세대`,
                    right: () => button('lab-evolve', '다음 세대 키우기', 'Enter', true),
                    body: () => `<div class="lab-form edit-strip">${F.number('evo.parents', '부모 후보 수', { min: 2, max: 12, inc: 1, unit: '개' })}${F.number('evo.children', '만들 자식 수', { min: 1, max: 20, inc: 1, unit: '개' })}${F.number('evo.mutation', '변이율', { min: 0, max: 100, inc: 5, unit: '%' })}</div>
                        <p class="note">순위가 높은 조합 ${db().evo.parents}개를 부모로 삼아 둘씩 섞고, 변이율만큼 가중치를 흔들거나 작가를 바꿔 새 조합을 만들어요. 잠근 조합은 그대로 남아요.</p>
                        <div class="sect"><h3>부모가 될 조합</h3><div class="items">${parents().map((entry, index) => item(entry, index + 1)).join('') || '<p class="none lab-none">겨뤄 본 조합이 아직 없어요</p>'}</div></div>
                        <div class="sect"><h3>지난 세대</h3>${db().log.length ? `<dl class="kv">${db().log.map(entry => `<dt>${entry.gen}세대</dt><dd>부모 조합 ${entry.parents.join(' · ')} → 자식 ${entry.children}개</dd>`).join('')}</dl>` : '<p class="none">아직 키운 적이 없어요</p>'}</div>`,
                },
                pick: {
                    meta: () => `${listed().length}개`,
                    right: () => filterSwitch() + button('lab-preset', '프리셋으로 저장', 'Ctrl+S', true),
                    body: () => listed().length ? `<div class="tiles">${listed().map(tile).join('')}</div>` : '<p class="none lab-none">여기에 해당하는 조합이 없어요</p>',
                },
                stats: {
                    meta: () => '',
                    right: () => button('lab-clean', '정리 실행', 'Enter'),
                    body() {
                        const lab = db()
                        const best = ranked()[0]
                        const uses = lab.artists.map(name => [name, lab.combos.filter(entry => entry.tags.some(([tag]) => tag === name)).length]).sort((a, b) => b[1] - a[1]).slice(0, 5)
                        const gens = [...new Set(lab.combos.map(entry => entry.gen))].sort().map(gen => `${gen}세대 ${lab.combos.filter(entry => entry.gen === gen).length}`)
                        return `<div class="sect"><h3>지금까지</h3><dl class="kv"><dt>전체 조합</dt><dd>${lab.combos.length}개 (견본 있음 ${lab.combos.length - unsampled().length})</dd><dt>가장 높은 순위</dt><dd>${best ? `조합 ${best.no} · ${best.elo}` : '—'}</dd>
                            <dt>더 겨뤄 봐야 할 조합</dt><dd>${lab.combos.filter(entry => battles(entry) < NEED).length}개</dd><dt>세대</dt><dd>${gens.join(' · ') || '—'}</dd><dt>많이 쓰인 작가</dt><dd>${uses.map(([name, count]) => `${esc(name)} ${count}`).join(' · ') || '—'}</dd></dl></div>
                            <div class="sect"><h3>자동 정리</h3><p class="note">충분히 겨뤄 봤는데 순위가 낮은 조합을 지워요. 잠그거나 즐겨찾기에 담은 조합은 남겨요.</p>
                                <div class="lab-form edit-strip">${F.number('clean.battles', '겨룬 횟수가 이 이상', { min: 1, max: 30, inc: 1, unit: '판' })}${F.number('clean.elo', '순위 점수가 이 아래', { min: 1000, max: 2000, inc: 10 })}</div></div>`
                    },
                },
            }
            const draw = () => {
                if (store.session.page !== PAGE) return
                const lab = db()
                // 고른 조합은 지금 단계의 목록에 보이는 것이어야 한다(걸러 보기나 부모 수가 바뀌면 보이는 첫 조합으로 옮긴다).
                const seen = visible()
                if (!seen.some(entry => entry.id === lab.comboId)) lab.comboId = seen[0]?.id ?? (['pick', 'evolve'].includes(lab.step) ? '' : ranked()[0]?.id ?? '')
                const guide = guiding()
                // 볼 내용이 있는데 물음표로 연 안내는 본문 위에 겹치고, 조합이 없어 뜬 안내는 본문 자리에 둔다.
                const over = guide && state.help && (lab.combos.length > 0 || ['artists', 'combos'].includes(lab.step))
                const view = VIEWS[lab.step]
                $('[data-title]', el).textContent = STEPS.find(([key]) => key === lab.step)[1]
                $('[data-help]', el).innerHTML = NB.helpButton('lab-help', guide, 'lab-main')
                $('[data-meta]', el).textContent = view.meta()
                $('[data-right]', el).innerHTML = NB.openers(['lab-menu', '연구소'], ['lab-detail', '조합 상세']) + (guide ? '' : view.right())
                // 값 칸에 적는 중이면 본문을 다시 만들지 않는다(적던 칸과 커서가 사라지지 않게).
                if (!(typing() && body.contains(document.activeElement)) || body.dataset.step !== lab.step) {
                    if (body.dataset.step !== lab.step) queueMicrotask(() => { body.scrollTop = 0 })
                    body.dataset.step = lab.step
                    body.innerHTML = guide && !over ? NB.guide('그림체 찾는 순서', GUIDE, lab.combos.length ? '' : '아직 조합이 없어요. 조합이 생기면 이 안내는 닫히고 제목 옆 물음표로 다시 볼 수 있어요.') : view.body()
                }
                NB.guideOver(el, over ? NB.guide('그림체 찾는 순서', GUIDE) : '', body)
                form.paint()
                // 커서가 옮겨 간 줄이나 카드만 따라간다(값 칸의 선택 표시도 data-current라 구분한다).
                if (document.activeElement === body) $('.item[data-current], .tile[data-current]', body)?.scrollIntoView({ block: 'nearest' })
            }
            const columns = () => Math.max(1, getComputedStyle($('.tiles', body) ?? body).gridTemplateColumns.split(' ').length)
            /** The combinations the current step lists, in the order shown. */
            const visible = () => db().step === 'pick' ? listed() : db().step === 'evolve' ? parents() : db().step === 'sample' ? db().combos : ranked()
            const moveCombo = by => {
                const list = visible().map(entry => entry.id)
                db().comboId = list[NB.clamp(list.indexOf(db().comboId) + by, 0, list.length - 1)] ?? ''
                touch()
            }
            const addArtists = text => {
                const names = text.split(/[,\n]/).map(name => name.trim().replace(/^artist:/i, '')).filter(Boolean).filter(name => !db().artists.includes(name))
                if (!names.length) return
                db().artists.push(...new Set(names))
                save()
                NB.toast(`작가 ${names.length}명을 더했어요`)
            }
            const clean = () => {
                const { battles: least, elo } = db().clean
                remove(db().combos.filter(entry => battles(entry) >= least && entry.elo < elo && !entry.favorite).map(entry => entry.id))
            }
            const stepIs = (...keys) => () => !guiding() && keys.includes(db().step)
            // 값 칸에 적는 동안에는 본문을 다시 그리지 않으므로, 버튼이나 F1로 하는 일은 먼저 칸에서 나온 뒤에 한다(결과가 바로 보이게).
            const settled = run => (...args) => { if (typing() && body.contains(document.activeElement)) body.focus(); return run(...args) }
            NB.on('lab-help', settled(toggleHelp))
            NB.on('lab-pick', id => { db().comboId = id; touch() })
            NB.on('lab-detail', id => { db().comboId = id; touch(); NB.go('lab-detail') })
            NB.on('lab-artist', index => { state.cursor.artists = +index; touch() })
            NB.on('lab-filter', settled(key => { db().filter = key; save() }))
            NB.on('lab-make', settled(makeRandom))
            NB.on('lab-sample', settled(sampleAll))
            NB.on('lab-evolve', settled(evolve))
            NB.on('lab-clean', settled(clean))
            NB.on('lab-preset', settled(toPreset))
            NB.on('lab-vote', value => vote(value === 'skip' ? null : Number(value)))
            NB.on('lab-unvote', () => { if (!unvote()) NB.toast('되돌릴 판이 없어요') })
            NB.on('lab-extract', async () => {
                const picture = await NB.backend.pickImage()
                if (!picture) return
                addArtists(['image_artist_x', 'image_artist_y', pickRandom(db().artists) ?? 'image_artist_z'].join(','))
            })
            el.addEventListener('keydown', event => {
                if (!event.target.matches('[data-add]') || event.key !== 'Enter' || event.isComposing) return
                event.stopPropagation()
                event.preventDefault()
                addArtists(event.target.value)
                // 적던 칸이 있으면 본문을 다시 그리지 않으므로, 목록에 반영되도록 다시 그리게 한 뒤 칸으로 돌아온다.
                body.dataset.step = ''
                touch()
                store.flush()
                $('[data-add]', body)?.focus()
            })
            NB.bind('lab-main', [
                { on: ['Tab', 'Shift+Tab'], caps: ['Tab', 'Shift+Tab'], label: '목록 ↔ 값 칸', when: () => !state.help && form.fields().length > 1, run: (event, key) => {
                    const list = form.fields()
                    list[(list.indexOf(document.activeElement) + (key === 'Tab' ? 1 : -1) + list.length) % list.length]?.focus()
                } },
                // 숫자 칸의 ↑ ↓는 어느 단계에서나 값을 조절한다.
                { on: ['ArrowUp', 'ArrowDown'], run: (event, key) => { const field = document.activeElement?.matches('[data-num]') ? document.activeElement : null; if (!field) return false; form.nudge(field, key === 'ArrowUp' ? 1 : -1) } },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '이동', when: stepIs('artists', 'combos', 'evolve', 'sample', 'pick'), run: (event, key) => {
                    const by = key === 'ArrowDown' ? 1 : -1
                    if (typing()) return false
                    if (db().step === 'artists') { state.cursor.artists = NB.clamp(state.cursor.artists + by, 0, Math.max(0, db().artists.length - 1)); return touch() }
                    moveCombo(by * (['sample', 'pick'].includes(db().step) ? columns() : 1))
                } },
                { on: ['ArrowLeft', 'ArrowRight'], run: (event, key) => { if (typing() || state.help || !['sample', 'pick'].includes(db().step)) return false; moveCombo(key === 'ArrowRight' ? 1 : -1) } },
                // 안내 줄의 순서는 본문의 버튼 순서(왼쪽 · 비슷함 · 건너뛰기 · 오른쪽)와 같다.
                { on: 'ArrowLeft', caps: ['←'], label: '왼쪽이 낫다', when: stepIs('duel'), run: () => vote(1) },
                { on: 'ArrowUp', caps: ['↑'], label: '비슷함', when: stepIs('duel'), run: () => vote(0.5) },
                { on: 'ArrowDown', caps: ['↓'], label: '건너뛰기', when: stepIs('duel'), run: () => vote(null) },
                { on: 'ArrowRight', caps: ['→'], label: '오른쪽이 낫다', when: stepIs('duel'), run: () => vote(0) },
                // 되돌릴 판이 없으면 이 키를 잡지 않아, 알림의 되돌리기(공용 Ctrl+Z)가 받는다.
                { on: 'Ctrl+Z', label: '되돌리기', when: () => stepIs('duel')() && state.rounds.length > 0, run: () => { unvote() } },
                { on: 'N', label: '작가 추가', when: stepIs('artists'), run: () => { if (typing()) return false; $('[data-add]', body)?.focus() } },
                { on: 'Delete', label: '빼기', when: stepIs('artists'), run: () => {
                    if (typing()) return false
                    const at = state.cursor.artists
                    const [gone] = db().artists.splice(at, 1)
                    if (!gone) return
                    state.cursor.artists = NB.clamp(at, 0, Math.max(0, db().artists.length - 1))
                    save()
                    NB.toast(`${gone}을(를) 뺐어요`, () => { if (!db().artists.includes(gone)) { db().artists.splice(Math.min(at, db().artists.length), 0, gone); save() } })
                } },
                { on: 'Ctrl+O', when: stepIs('artists'), run: () => { $('[data-do="lab-extract"]', el)?.click() } },
                { on: 'N', when: stepIs('combos'), run: () => { if (typing()) return false; makeRandom() } },
                { on: 'Space', caps: ['Space'], label: '즐겨찾기', when: stepIs('combos', 'pick', 'sample'), run: () => { if (typing()) return false; flip('favorite') } },
                { on: 'L', label: '잠금', when: stepIs('combos', 'pick'), run: () => { if (typing()) return false; flip('locked') } },
                { on: 'Delete', label: '지우기', when: stepIs('combos', 'pick'), run: () => { if (typing()) return false; if (combo()) remove([combo().id]) } },
                { on: 'F', when: stepIs('pick'), run: () => { if (typing()) return false; db().filter = FILTERS[(FILTERS.findIndex(([key]) => key === db().filter) + 1) % FILTERS.length][0]; save() } },
                { on: 'Ctrl+S', when: stepIs('pick', 'combos', 'duel'), run: toPreset },
                { on: 'Ctrl+C', caps: ['Ctrl+C'], label: '태그 복사', when: stepIs('pick', 'combos'), run: () => { if (typing() || String(getSelection())) return false; copyTags() } },
                { on: 'Enter', caps: ['Enter'], label: '조합 상세로', when: stepIs('combos', 'pick'), run: () => { if (typing()) { body.focus(); return } NB.go('lab-detail') } },
                { on: 'Enter', when: stepIs('sample'), run: () => { if (typing()) { body.focus(); return } sampleAll() } },
                { on: 'Enter', when: stepIs('evolve'), run: () => { if (typing()) { body.focus(); return } evolve() } },
                { on: 'Enter', when: stepIs('stats'), run: () => { if (typing()) { body.focus(); return } clean() } },
                { on: 'F1', run: settled(toggleHelp) },
                { on: 'Escape', caps: ['Esc'], label: '메뉴로', run: () => { if (typing()) { body.focus(); return } if (state.help) return toggleHelp(); NB.go('lab-menu') } },
            ])
            store.watch(['lab', 'zone', 'page'], draw)
        },
    }

    NB.blocks['lab-detail'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-side')
            el.tabIndex = -1
            const form = NB.form(el, {
                read(key) { const entry = combo(); return !entry ? '' : key.startsWith('w.') ? entry.tags[+key.slice(2)]?.[1] ?? 1 : key === 'note' ? entry.note : entry[key] ? 'on' : 'off' },
                write(key, value) {
                    const entry = combo()
                    if (!entry) return
                    if (key.startsWith('w.')) entry.tags[+key.slice(2)][1] = value; else if (key === 'note') entry.note = value; else entry[key] = value === 'on'
                    save()
                },
            })
            NB.zone({ name: 'lab-detail', title: '조합 상세', letter: 'S', page: PAGE, el: () => el, focus() { store.flush(); draw(); (form.fields()[0] ?? el).focus() }, leave: NB.floating(el, 'lab-main') })
            let built = ''
            const draw = () => {
                if (store.session.page !== PAGE) return
                const entry = combo()
                const head = `<div class="zone-head"><b>조합 상세</b>${NB.zoneKey('lab-detail')}${NB.floatClose('lab-main')}</div>`
                if (!entry) { built = ''; el.innerHTML = `${head}<p class="side-none">조합을 고르면<br>여기에 자세히 보여요</p>`; return }
                const signature = [entry.id, entry.tags.map(([name]) => name).join(), entry.sampled, db().sample.prompt].join('|')
                if (signature !== built) {
                    const inside = el.contains(document.activeElement) && document.activeElement !== el
                    const held = document.activeElement?.dataset?.f
                    built = signature
                    el.innerHTML = `${head}<div class="side-name"><b>조합 ${entry.no}</b><small data-record></small></div>
                        ${entry.sampled ? `<div class="lab-shot"><img src="${image(entry)}" alt=""></div>` : '<p class="note">아직 견본이 없어요. 3 견본 뽑기에서 뽑으면 여기에 보여요.</p>'}
                        <div class="sect"><h3>작가와 가중치</h3>${entry.tags.map(([name], index) => F.number(`w.${index}`, esc(name), { min: 0.5, max: 1.5, inc: 0.05 })).join('')}</div>
                        <div class="sect">${F.area('note', '메모', { rows: 2, placeholder: '이 조합의 인상을 적어 둬요' })}<div class="pair">${F.choice('favorite', '즐겨찾기', [['off', '빼기'], ['on', '담기']])}${F.choice('locked', '잠금', [['off', '풀기'], ['on', '잠그기']])}</div></div>
                        <div class="side-foot"><div class="acts"><button type="button" tabindex="0" data-tab class="act strong" data-do="lab-preset">프리셋으로 저장<kbd>Ctrl+S</kbd></button><button type="button" tabindex="0" data-tab class="act" data-do="lab-copy">태그 복사</button><button type="button" tabindex="0" data-tab class="act danger" data-do="lab-drop">지우기</button></div></div>`
                    form.paint()
                    if (inside) ($(`[data-f="${held}"]`, el) ?? form.fields()[0] ?? el).focus()
                }
                $('[data-record]', el).textContent = `${entry.gen}세대 · ${entry.fresh ? '새 후보' : `${entry.elo} · ${entry.wins}승 ${entry.losses}패 ${entry.ties}무`}${entry.parents ? ` · 부모 ${entry.parents.join('·')}` : ''}`
                form.paint()
            }
            NB.on('lab-copy', copyTags)
            NB.on('lab-drop', () => { const entry = combo(); if (entry) { remove([entry.id]); NB.go('lab-main') } })
            NB.formKeys('lab-detail', form, { back: 'lab-main', backLabel: '본문으로' })
            NB.bind('lab-detail', [{ on: 'Ctrl+S', run: toPreset }])
            store.watch(['lab', 'page'], draw)
        },
    }
})(window.NB)
