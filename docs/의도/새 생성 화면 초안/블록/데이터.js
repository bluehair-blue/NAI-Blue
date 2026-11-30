// 데이터 화면: 왼쪽 항목 | 가운데 본문 | 오른쪽 상세. 지금 앱에서 다섯 곳에 흩어진 데이터 일을 한 화면에 모았다.
// 항목은 서로 독립된 일이다: 이미지 정보 읽기 · 휴지통 · R2 업로드 · 백업·복원 · 기기 연결 · AI 접속 · 진단 기록. 왼쪽에서 일을 고르고 가운데에서 그 일의 순서를 따른다.
// 휴지통은 상태.js의 db.trash를 쓰고(프리셋·캐릭터를 지우면 여기로 온다), 나머지 설정은 db.data에 둔다. 외부 서비스(R2, 기기, 에이전트)는 모두 흉내다.
// 비밀 값(R2 키)은 이번 세션의 메모리에만 두고 저장하지 않는다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const F = NB.fields
    const PAGE = 'data'
    const DAY = 86400000
    const KEEP_DAYS = 30
    const ITEMS = [['info', '이미지 정보 읽기', '이미지'], ['trash', '휴지통', '이미지'], ['r2', 'R2 업로드', '이미지'], ['backup', '백업 · 복원', '보관'], ['sync', '기기 연결', '연결'], ['agents', 'AI 접속', '연결'], ['logs', '진단 기록', '점검']]
    const KIND_NAMES = { image: '이미지', scene: '씬', folder: '폴더', preset: '프리셋', character: '캐릭터' }
    const TRASH_FILTERS = ['all', 'image', 'scene', 'folder', 'preset', 'character']
    /** The draft has no deleted pictures or scenes of its own, so the trash starts with a few examples. */
    NB.seedTrash = () => [['image', '창가 독서 #2.png', 'nais-output', 2], ['scene', '옥상 (예전)', 'nais-output', 9], ['folder', 'backgrounds-old', 'assets', 18], ['image', '카페 #7.png', 'nais-output', 27]]
        .map(([kind, name, where, days], index) => ({ id: `t-seed-${index}`, kind, name, where, at: Date.now() - days * DAY, sceneIds: [] }))
    const seed = () => ({
        item: 'trash',
        r2: { folder: '', account: '', bucket: '', prefix: 'nai-blue/', keySaved: false, checked: false, conflict: 'skip', publish: 'private', base: '', scope: 'changed' },
        snapshots: [{ id: 's-1', at: Date.now() - DAY, size: 184 }],
        agents: [{ id: 'a-1', name: 'Pi 메인', on: true, last: '어제 22:14' }, { id: 'a-2', name: 'Codex', on: false, last: '3일 전' }],
        policy: { edit: 'ask', generate: 'ask' },
        pending: [{ id: 'w-1', agent: 'Pi 메인', what: '씬 "네 컷 단체" 12장 생성' }],
        logs: [{ id: 'l-1', at: '오늘 14:02', title: '생성 실패 · 429', cause: '짧은 시간에 요청이 몰렸어요.', advice: '생산 팝업의 이미지 간 대기를 랜덤 2~8초로 두고 다시 시작해요.', steps: ['요청 전송', '429 응답', '재시도 1회', '작업을 오류로 남김'] },
            { id: 'l-2', at: '오늘 11:40', title: 'R2 업로드 완료 · 36개', cause: '문제 없음', advice: '할 일이 없어요.', steps: ['변경된 파일 36개 확인', '업로드', '공개 링크 생성'] },
            { id: 'l-3', at: '어제 23:15', title: '백업 스냅샷 생성', cause: '문제 없음', advice: '할 일이 없어요.', steps: ['스토어 6개 읽기', '스냅샷 저장'] }],
    })
    const db = () => NB.store.db.data ??= seed()
    // info는 읽어 온 이미지 정보, picks는 목록별 커서, secret은 저장하지 않는 R2 키, sync는 기기 연결 진행 상태, upload는 업로드 흉내의 진행률.
    const state = { info: [], picks: { info: NB.picker(), trash: NB.picker(), agents: NB.picker(), logs: NB.picker() }, trashFilter: 'all', secret: { access: '', secret: '' }, sync: { stage: 'idle', code: '', typed: '' }, upload: null }
    const touch = (...more) => NB.store.touch('datahub', ...more)
    const save = (...more) => NB.store.changed('datahub', ...more)
    const left = entry => Math.max(0, KEEP_DAYS - Math.floor((Date.now() - entry.at) / DAY))
    const trashRows = () => NB.store.db.trash.filter(entry => state.trashFilter === 'all' || entry.kind === state.trashFilter)
    const size = value => { const bytes = JSON.stringify(value ?? null).length; return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB` }
    const copy = (text, message) => { navigator.clipboard?.writeText(text).catch(() => {}); NB.toast(message) }
    const r2Ready = () => { const r2 = db().r2; return [Boolean(r2.folder), Boolean(r2.account && r2.bucket), r2.keySaved, r2.checked] }

    NB.blocks['data-menu'] = {
        mount(el) {
            NB.menuBlock(el, {
                name: 'data-menu', page: PAGE, title: '항목', home: 'data-main', homeLabel: '본문으로', topics: ['datahub', 'trash', 'data'],
                rows: () => ITEMS.map(([id, label, group]) => ({ id, label, group, meta: id === 'trash' ? NB.store.db.trash.length || '' : id === 'agents' ? db().agents.length || '' : id === 'r2' ? (r2Ready().every(Boolean) ? '연결됨' : '') : '' })),
                current: () => db().item,
                choose: id => { db().item = id; save('legend') },
            })
            NB.digitFree.push('data-menu', 'data-main')
        },
    }

    NB.blocks['data-main'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-main')
            const form = NB.form(el, {
                read: key => key.startsWith('secret.') ? state.secret[key.slice(7)] : key.startsWith('policy.') ? db().policy[key.slice(7)] : key === 'sync.typed' ? state.sync.typed : db().r2[key.slice(3)],
                write(key, value) {
                    if (key.startsWith('secret.')) { state.secret[key.slice(7)] = value; return }
                    if (key === 'sync.typed') { state.sync.typed = value; return }
                    if (key.startsWith('policy.')) db().policy[key.slice(7)] = value
                    else { db().r2[key.slice(3)] = value; if (['r2.account', 'r2.bucket'].includes(key)) db().r2.checked = false }
                    save()
                },
            })
            NB.zone({ name: 'data-main', get title() { return ITEMS.find(([id]) => id === db().item)[1] }, letter: 'G', page: PAGE, home: true, el: () => el, focus() { store.flush(); body.focus(); touch() } })
            el.innerHTML = `<div class="pg-head"><div class="zone-head"><b data-title></b>${NB.zoneKey('data-main')}</div><span class="meta" data-meta></span><span class="right" data-right></span></div><div class="pg-body" tabindex="-1" data-tab></div>`
            const body = $('.pg-body', el)
            const typing = () => document.activeElement?.matches('input, textarea')
            const button = (action, label, key = '', more = '') => `<button type="button" tabindex="-1" class="act ${more}" data-do="${action}" data-keep-focus>${label}${key ? `<kbd data-zone-only="data-main">${key}</kbd>` : ''}</button>`
            const tab = (action, label, more = '', arg = '') => `<button type="button" tabindex="0" data-tab class="act ${more}" data-do="${action}" data-arg="${arg}">${label}</button>`
            const step = (number, title, html, done) => `<div class="sect ${number === '' ? '' : 'numbered'}"><h3>${number === '' ? '' : `<i>${number}</i>`}${title}${done === undefined ? '' : `<span class="meta">${done ? '준비됨' : '필요'}</span>`}</h3>${html}</div>`
            const rows = (name, list, draw) => { const pick = state.picks[name]; pick.fit(list.map(entry => entry.id)); return `<div class="items">${list.map(entry => `<div class="item data-item" data-do="data-pick" data-arg="${name}:${entry.id}" ${entry.id === pick.cursor ? 'data-current' : ''} ${pick.picked.has(entry.id) ? 'data-on' : ''}>${draw(entry, pick)}</div>`).join('')}</div>` }
            const check = (entry, pick, name) => `<i class="check" data-do="data-check" data-arg="${name}:${entry.id}">${pick.picked.has(entry.id) ? icon('check') : ''}</i>`
            const VIEWS = {
                info: {
                    meta: () => state.info.length ? `${state.info.length}장 · 메타데이터 ${state.info.filter(entry => entry.meta).length}` : '',
                    right: () => button('data-info-open', `${icon('open')}이미지 고르기`, 'Ctrl+O') + button('data-info-recent', '최근 생성 이미지 읽기', 'Enter') + (state.info.length ? button('data-info-export', '결과 내보내기', 'Ctrl+E') : ''),
                    body: () => state.info.length ? rows('info', state.info, entry => `<i></i><b>${esc(entry.name)}</b><small>${entry.meta ? esc(cut(entry.meta.prompt, 110)) : '메타데이터 없음'}</small><span class="meta">${entry.meta ? `seed ${entry.meta.seed}` : '—'}</span>`)
                        : NB.guide('이미지에 든 생성 정보 읽기', [
                            ['이미지 고르기', `<em>이미지 고르기</em>${NB.kbd('Ctrl+O')}로 PNG · WebP · JPEG를 고르거나, ${NB.kbd('Enter')}로 최근 생성 이미지를 한꺼번에 읽어요. 한 번에 500장까지 읽어요.`],
                            ['정보 보기', `목록에서 ${NB.kbd('↑', '↓')}로 고르면 오른쪽 <em>상세</em>에 프롬프트 · UC · 해상도 · 샘플러 · 스텝 · 시드가 보여요.`],
                            ['내보내기', `<em>결과 내보내기</em>${NB.kbd('Ctrl+E')}로 읽은 정보를 파일 하나로 저장해요.`]]),
                },
                trash: {
                    meta: () => `${trashRows().length}개 · 지운 지 ${KEEP_DAYS}일이 지나면 자동으로 삭제돼요`,
                    right: () => `<span class="switch">${TRASH_FILTERS.map(key => `<button type="button" tabindex="-1" data-do="data-trash-filter" data-arg="${key}" data-keep-focus ${key === state.trashFilter ? 'data-current' : ''}>${key === 'all' ? '전체' : KIND_NAMES[key]}</button>`).join('')}${icon('swap')}<kbd data-zone-only="data-main">F</kbd></span>${button('data-trash-empty', '비우기', '', 'danger')}`,
                    body: () => trashRows().length ? rows('trash', trashRows(), (entry, pick) => `${check(entry, pick, 'trash')}<b>${esc(entry.name)}</b><small>${KIND_NAMES[entry.kind]} · ${esc(entry.where)}</small><span class="meta">${left(entry)}일 남음</span>`)
                        : `<p class="none data-none">${NB.store.db.trash.length ? '이 종류로 지운 것이 없어요' : '휴지통이 비어 있어요. 프리셋이나 캐릭터를 지우면 여기에 모이고 30일 동안 되살릴 수 있어요.'}</p>`,
                },
                r2: {
                    meta: () => `필수 준비 ${r2Ready().filter(Boolean).length}/4`,
                    right: () => '',
                    body() {
                        const [folder, account, key, checked] = r2Ready()
                        const upload = state.upload
                        return `<div class="data-form">
                            ${step(1, '업로드할 폴더', F.folder('r2.folder', '폴더'), folder)}
                            ${step(2, 'Cloudflare 계정과 버킷', `<div class="pair">${F.text('r2.account', 'Account ID')}${F.text('r2.bucket', '버킷')}</div>${F.text('r2.prefix', '올릴 위치(프리픽스)', { placeholder: '예: nai-blue/' })}`, account)}
                            ${step(3, 'R2 API 키', `<div class="pair">${F.text('secret.access', 'Access Key')}${F.text('secret.secret', 'Secret', { secret: true })}</div><div class="acts">${tab('data-r2-key', db().r2.keySaved ? '키 다시 저장' : '키 저장')}<span class="note">키는 OS 보안 저장소에 두고 화면에 다시 보여 주지 않아요(초안은 저장하지 않아요).</span></div>`, key)}
                            ${step(4, '연결 확인', `<div class="acts">${tab('data-r2-check', '연결과 업로드 권한 확인')}<span class="note">${checked ? '확인됨 · 테스트 파일을 올렸다 지웠어요' : '버킷에 테스트 파일을 올렸다 지워서 확인해요.'}</span></div>`, checked)}
                            ${step(5, '같은 이름 파일과 공개 링크', `${F.choice('r2.conflict', '같은 이름이 있으면', [['stop', '중단'], ['skip', '같으면 건너뛰기'], ['both', '둘 다 보관'], ['replace', '교체']])}${F.choice('r2.publish', '공개 링크', [['private', '비공개'], ['r2dev', 'r2.dev'], ['domain', '내 도메인']])}${F.text('r2.base', '공개 기본 주소', { placeholder: 'https://img.example.com' })}`)}
                            ${step(6, '업로드', `${F.choice('r2.scope', '범위', [['changed', '새 파일과 변경된 파일만'], ['all', '폴더 전체 확인 후 업로드']])}
                                <div class="acts"><button type="button" tabindex="0" data-tab class="primary" data-do="data-r2-upload">${upload && upload.done < upload.total ? '멈춤' : '업로드 시작'}</button><span class="note">${upload ? `${upload.done}/${upload.total}개 올림${upload.done >= upload.total ? ' · 끝났어요' : ''}` : r2Ready().every(Boolean) ? '준비가 끝났어요.' : '위의 준비 네 가지를 먼저 마쳐요.'}</span></div>`)}
                        </div>`
                    },
                },
                backup: {
                    meta: () => '',
                    right: () => button('data-backup-save', `${icon('save')}백업 내보내기`, 'Ctrl+E', 'strong') + button('data-backup-load', `${icon('open')}백업 복원`, 'Ctrl+O'),
                    body: () => `<div class="data-form">
                        ${step('', '백업', `<p class="note">씬 · 프리셋 · 캐릭터 · 대기열 · 설정을 파일 하나로 내보내요. 복원하면 지금 데이터가 그 파일로 바뀌고 앱이 다시 열려요. 토큰은 백업에 들어가지 않아요.</p>`)}
                        ${step('', '자동 복구 스냅샷', `<div class="acts">${tab('data-snap-make', '스냅샷 만들기')}<span class="note">문제가 생겼을 때 되돌아갈 지점이에요. Pictures\\NAI_Blue_Backup에 쌓여요.</span></div>
                            ${db().snapshots.map(entry => `<div class="pick-row as-row"><b>${new Date(entry.at).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</b><small>${entry.size} KB</small>${tab('data-snap-load', '이 시점으로 복원', '', entry.id)}</div>`).join('')}`)}
                        ${step('', '데이터 크기', `<dl class="kv">${[['씬', store.db.scenes], ['프리셋', store.db.presets], ['캐릭터', store.db.characters], ['대기열', store.db.jobs], ['그림체 연구소', store.db.lab], ['휴지통', store.db.trash]].map(([name, value]) => `<dt>${name}</dt><dd>${size(value)}</dd>`).join('')}<dt>합계</dt><dd>${size(store.db)}</dd></dl>`)}
                    </div>`,
                },
                sync: {
                    meta: () => ({ idle: '연결 안 됨', code: '연결 코드 대기 중', linked: '연결됨' })[state.sync.stage],
                    right: () => '',
                    body() {
                        const sync = state.sync
                        return `<div class="data-form"><p class="note">같은 Wi-Fi의 데스크톱과 Android를 이어 프리셋과 생성 세팅만 맞춰요. 토큰 · 이미지 · 폴더 경로는 보내지 않아요.</p>
                            ${step(1, '연결 코드 만들기', `<div class="acts">${tab('data-sync-code', sync.stage === 'code' ? '코드 다시 만들기' : '연결 코드 만들기')}${sync.stage === 'code' ? `<span class="sync-code" data-select>${sync.code}</span><span class="note">2분 동안 쓸 수 있어요. Android에서 QR을 찍거나 이 코드를 붙여 넣어요.</span>` : ''}</div>`, sync.stage !== 'idle')}
                            ${step(2, '확인 코드 맞추기', `${F.text('sync.typed', 'Android에 뜬 확인 코드 6자리', { placeholder: '숫자 6자리' })}<div class="acts">${tab('data-sync-link', '연결')}</div>`, sync.stage === 'linked')}
                            ${step(3, '동기화', `<div class="acts">${tab('data-sync-now', '지금 동기화', 'strong')}${tab('data-sync-end', '연결 종료')}<span class="note">${sync.stage === 'linked' ? '프리셋의 바뀐 내용을 양쪽에 맞춰요.' : '연결된 뒤에 쓸 수 있어요.'}</span></div>`)}
                        </div>`
                    },
                },
                agents: {
                    meta: () => `접속 ${db().agents.length}개${db().pending.length ? ` · 승인 대기 ${db().pending.length}` : ''}`,
                    right: () => button('data-agent-add', `${icon('plus')}접속 등록`, 'Alt+N'),
                    body: () => `${db().pending.length ? `<div class="sect data-pending"><h3>승인 대기</h3>${db().pending.map(entry => `<div class="pick-row as-row"><b>${esc(entry.agent)}</b><small>${esc(entry.what)}</small>${tab('data-allow', '승인', 'strong', entry.id)}${tab('data-deny', '거절', '', entry.id)}</div>`).join('')}</div>` : ''}
                        ${db().agents.length ? rows('agents', db().agents, entry => `<i></i><b>${esc(entry.name)}</b><small>${entry.on ? '요청 받는 중' : '수신 중지됨'}</small><span class="meta">마지막 요청 ${esc(entry.last)}</span>`) : '<p class="none data-none">등록된 AI 접속이 없어요. 접속을 등록하면 에이전트가 MCP로 씬을 고치고 생성을 요청할 수 있어요.</p>'}
                        <div class="sect edit-strip"><h3>요청을 받았을 때</h3><div class="pair">${F.choice('policy.edit', '씬 · 프리셋 편집', [['ask', '매번 묻기'], ['always', '항상 승인']])}${F.choice('policy.generate', '이미지 생성', [['ask', '매번 묻기'], ['always', '항상 승인']])}</div></div>`,
                },
                logs: {
                    meta: () => `최근 ${db().logs.length}건 · 민감한 값은 지우고 남겨요`,
                    right: () => button('data-log-copy', '요약 복사', 'Ctrl+C') + button('data-log-export', 'JSON 내보내기', 'Ctrl+E'),
                    body: () => rows('logs', db().logs, entry => `<i></i><b>${esc(entry.title)}</b><small>${esc(entry.cause)}</small><span class="meta">${esc(entry.at)}</span>`),
                },
            }
            const draw = () => {
                if (store.session.page !== PAGE) return
                const view = VIEWS[db().item]
                // 값을 적는 양식이 주인 항목은 설정 화면처럼 밝은 바탕을 쓴다.
                el.classList.toggle('light', ['r2', 'backup', 'sync'].includes(db().item))
                // 목록이 비어 있어도 커서를 목록 안으로 맞춘다(걸러 보기로 가려진 항목이 상세나 키의 대상이 되지 않게).
                if (list()) state.picks[list()].fit(ids(list()))
                $('[data-title]', el).textContent = ITEMS.find(([id]) => id === db().item)[1]
                $('[data-meta]', el).textContent = view.meta()
                $('[data-right]', el).innerHTML = NB.openers(['data-menu', '항목'], ['data-detail', '상세']) + view.right()
                if (!(typing() && body.contains(document.activeElement)) || body.dataset.item !== db().item) {
                    // 다시 그리면 안의 칸이 새로 만들어지므로, 포커스가 있던 칸이나 버튼을 기억했다가 같은 것으로 돌려놓는다.
                    const active = document.activeElement
                    const mark = !body.contains(active) || active === body ? '' : active.dataset.f ? `[data-f="${active.dataset.f}"]` : `[data-tab][data-do="${active.dataset.do}"]${active.dataset.arg ? `[data-arg="${active.dataset.arg}"]` : ''}`
                    const moved = body.dataset.item !== db().item
                    body.dataset.item = db().item
                    body.innerHTML = view.body()
                    form.paint()
                    if (mark) ($(mark, body) ?? body).focus()
                    if (moved) body.scrollTop = 0
                }
                form.paint()
                // 공개 기본 주소 칸은 '내 도메인'일 때만 보인다. 다른 칸에 적는 중에도 바뀌도록 다시 그리지 않고 가리기만 한다.
                const base = $('[data-f="r2.base"]', body)
                if (base) base.closest('.field').hidden = db().r2.publish !== 'domain'
                $('.item[data-current]', body)?.scrollIntoView({ block: 'nearest' })
            }
            const list = () => ['info', 'trash', 'agents', 'logs'].includes(db().item) ? db().item : ''
            const ids = name => ({ info: state.info, trash: trashRows(), agents: db().agents, logs: db().logs })[name].map(entry => entry.id)
            const viewIs = (...keys) => () => keys.includes(db().item)
            // ---- 이미지 정보 ----
            const readResults = () => {
                state.info = store.session.results.slice(0, 500).map(result => ({ id: result.id, name: `${result.label || '이미지'} · seed ${result.seed}.png`, image: result.image, meta: { prompt: result.state.prompt, uc: result.state.uc, size: String(result.state.size).split(' ')[0], sampler: result.state.sampler, steps: result.state.steps, seed: result.seed, characters: result.state.characters.length } }))
                NB.toast(state.info.length ? `이미지 ${state.info.length}장의 정보를 읽었어요` : '읽을 생성 이미지가 아직 없어요')
                touch()
            }
            NB.on('data-info-recent', readResults)
            NB.on('data-info-open', async () => {
                const picture = await NB.backend.pickImage()
                if (!picture) return
                state.info.unshift({ id: NB.uid('info'), name: picture.name, image: await NB.backend.thumb(picture.src, 480), meta: null })
                state.picks.info.cursor = state.info[0].id
                NB.toast('이 초안은 파일의 메타데이터를 읽지 못해요 · 실제 앱에서는 프롬프트와 세팅이 보여요')
                touch()
            })
            NB.on('data-info-export', () => { if (!state.info.length) return; NB.backend.saveText('이미지 정보.json', JSON.stringify(state.info.map(({ name, meta }) => ({ name, ...meta })), null, 2)); NB.toast('읽은 정보를 파일로 내보냈어요') })
            // ---- 휴지통 ----
            const restore = () => { const count = store.restoreTrash(state.picks.trash.ids()); state.picks.trash.picked.clear(); if (count) NB.toast(`${count}개를 원래 자리로 되살렸어요`) }
            const purge = () => {
                const targets = state.picks.trash.ids()
                if (targets.length) NB.confirm(`${targets.length}개를 영구 삭제할까요?`, '영구 삭제한 것은 되살릴 수 없어요.', '영구 삭제', () => { store.purgeTrash(targets); state.picks.trash.picked.clear(); NB.go('data-main') })
            }
            NB.on('data-trash-filter', key => { state.trashFilter = key; touch() })
            NB.on('data-trash-empty', () => { if (store.db.trash.length) NB.confirm('휴지통을 비울까요?', `${store.db.trash.length}개가 모두 영구 삭제되고 되살릴 수 없어요.`, '비우기', () => { store.purgeTrash(); NB.go('data-main') }); else NB.toast('휴지통이 이미 비어 있어요') })
            NB.on('data-restore', restore)
            NB.on('data-purge', purge)
            // ---- R2 ----
            NB.on('data-r2-key', () => { if (!state.secret.access || !state.secret.secret) { NB.toast('Access Key와 Secret을 모두 적어 주세요'); return } state.secret = { access: '', secret: '' }; db().r2.keySaved = true; save(); NB.toast('키를 보안 저장소에 저장했어요(초안은 저장하지 않고 버려요)') })
            NB.on('data-r2-check', () => { const [folder, account, key] = r2Ready(); if (!folder || !account || !key) { NB.toast('1~3번 준비를 먼저 마쳐 주세요'); return } db().r2.checked = true; save(); NB.toast('연결과 업로드 권한을 확인했어요') })
            NB.on('data-r2-upload', () => {
                if (state.upload && state.upload.done < state.upload.total) { clearInterval(state.upload.timer); state.upload = null; return touch() }
                if (!r2Ready().every(Boolean)) { NB.toast('준비 네 가지를 먼저 마쳐 주세요'); return }
                const upload = state.upload = { done: 0, total: db().r2.scope === 'all' ? 48 : 12, timer: setInterval(() => { upload.done++; if (upload.done >= upload.total) clearInterval(upload.timer); touch() }, 250) }
                touch()
            })
            // ---- 백업 ----
            NB.on('data-backup-save', () => { NB.backend.saveText(`NAI Blue 백업 ${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(store.db, null, 2)); NB.toast('백업 파일을 내보냈어요') })
            NB.on('data-backup-load', async () => {
                const text = await NB.backend.pickText('.json')
                if (text === null) return
                let data = null
                try { data = JSON.parse(text) } catch { /* 아래에서 안내 */ }
                if (!data || !Array.isArray(data.scenes) || !Array.isArray(data.presets)) { NB.toast('NAI Blue 백업 파일이 아니에요'); return }
                NB.confirm('이 백업으로 복원할까요?', '지금 데이터가 백업의 내용으로 바뀌고 화면이 다시 열려요.', '복원', () => { store.replaceAll(data); location.reload() })
            })
            NB.on('data-snap-make', () => { db().snapshots.unshift({ id: NB.uid('s'), at: Date.now(), size: Math.round(JSON.stringify(store.db).length / 1024) }); db().snapshots.splice(5); save(); NB.toast('스냅샷을 만들었어요') })
            NB.on('data-snap-load', () => NB.toast('이 초안은 스냅샷의 내용을 따로 두지 않아요 · 실제 앱에서는 그 시점으로 돌아가요'))
            // ---- 기기 연결 ----
            NB.on('data-sync-code', () => { Object.assign(state.sync, { stage: 'code', code: String(Math.floor(100000 + Math.random() * 900000)) }); touch() })
            NB.on('data-sync-link', () => { if (state.sync.stage === 'idle') { NB.toast('연결 코드를 먼저 만들어 주세요'); return } if (!/^\d{6}$/.test(state.sync.typed.trim())) { NB.toast('확인 코드는 숫자 6자리예요'); return } Object.assign(state.sync, { stage: 'linked', typed: '' }); body.dataset.item = ''; touch(); NB.toast('기기를 연결했어요') })
            NB.on('data-sync-now', () => NB.toast(state.sync.stage === 'linked' ? `프리셋 ${store.db.presets.length}개를 맞췄어요` : '기기를 먼저 연결해 주세요'))
            NB.on('data-sync-end', () => { if (state.sync.stage === 'idle') return; Object.assign(state.sync, { stage: 'idle', code: '', typed: '' }); body.dataset.item = ''; touch(); NB.toast('연결을 끝냈어요') })
            // ---- AI 접속 ----
            const agent = () => db().agents.find(entry => entry.id === state.picks.agents.cursor)
            NB.on('data-agent-add', () => NB.editWindow({ title: 'AI 접속 등록', note: '등록하면 접속 정보가 만들어져요. 에이전트의 MCP 설정에 붙여 넣어요.', fields: [{ key: 'name', label: '접속 이름', value: '' }], save: values => {
                const name = values.name.trim()
                if (!name) return false
                db().agents.push({ id: NB.uid('a'), name, on: true, last: '아직 없음' })
                state.picks.agents.cursor = db().agents.at(-1).id
                save()
            } }))
            const toggleAgent = () => { const entry = agent(); if (!entry) return; entry.on = !entry.on; save(); NB.toast(`${entry.name} · ${entry.on ? '요청을 다시 받아요' : '요청 수신을 멈췄어요'}`) }
            NB.on('data-agent-toggle', toggleAgent)
            NB.on('data-agent-copy', () => { const entry = agent(); if (entry) copy(`{ "name": "${entry.name}", "command": "node scripts/run-agent-mcp-stdio.mjs" }`, '접속 정보를 복사했어요') })
            NB.on('data-agent-key', () => { const entry = agent(); if (entry) NB.toast(`${entry.name}의 키를 새로 만들었어요 · 에이전트 쪽 설정도 바꿔야 해요`) })
            NB.on('data-agent-drop', () => { const entry = agent(); if (entry) NB.confirm(`${entry.name}의 권한을 폐기할까요?`, '이 접속으로는 더 이상 요청할 수 없어요.', '폐기', () => { db().agents = db().agents.filter(item => item !== entry); save(); NB.go('data-main') }) })
            const settle = (id, allowed) => { const entry = db().pending.find(item => item.id === id); if (!entry) return; db().pending = db().pending.filter(item => item !== entry); save(); NB.toast(`${entry.agent}의 요청을 ${allowed ? '승인' : '거절'}했어요`) }
            NB.on('data-allow', id => settle(id, true))
            NB.on('data-deny', id => settle(id, false))
            // ---- 진단 기록 ----
            const log = () => db().logs.find(entry => entry.id === state.picks.logs.cursor)
            NB.on('data-log-copy', () => { const entry = log(); if (entry) copy(`${entry.at} ${entry.title}\n원인: ${entry.cause}\n권장: ${entry.advice}`, '요약을 복사했어요') })
            NB.on('data-log-export', () => { NB.backend.saveText('진단 기록.json', JSON.stringify(db().logs, null, 2)); NB.toast('진단 기록을 내보냈어요') })

            NB.on('data-pick', arg => { const [name, id] = arg.split(/:(.*)/s); state.picks[name].cursor = id; touch() })
            NB.on('data-check', arg => { const [name, id] = arg.split(/:(.*)/s); state.picks[name].cursor = id; state.picks[name].toggle(id); touch() })
            NB.bind('data-main', [
                { on: ['Tab', 'Shift+Tab'], caps: ['Tab', 'Shift+Tab'], label: '다음·이전 칸', when: () => form.fields().length > 1, run: (event, key) => { const fields = form.fields(); fields[(fields.indexOf(document.activeElement) + (key === 'Tab' ? 1 : -1) + fields.length) % fields.length]?.focus() } },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '이동', when: () => Boolean(list()), run: (event, key) => { if (typing() || document.activeElement?.matches('[data-choice]')) return false; state.picks[list()].move(ids(list()), key === 'ArrowDown' ? 1 : -1); touch() } },
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '선택', when: () => Boolean(document.activeElement?.matches('[data-choice]')), run: (event, key) => form.turn(document.activeElement, key === 'ArrowRight' ? 1 : -1) },
                { on: ['Enter', 'Space'], run: () => { const group = document.activeElement?.matches('[data-choice]') ? document.activeElement : null; if (!group) return false; form.turn(group, 1) } },
                { on: 'Enter', caps: ['Enter'], label: '상세로', when: viewIs('trash', 'agents', 'logs'), run: () => { if (document.activeElement !== body) return false; NB.go('data-detail') } },
                { on: 'Enter', when: viewIs('info'), run: () => { if (document.activeElement !== body) return false; if (state.info.length) NB.go('data-detail'); else readResults() } },
                { on: 'Enter', run: () => { if (!typing()) return false; const fields = form.fields(); fields[(fields.indexOf(document.activeElement) + 1) % fields.length]?.focus() } },
                { on: 'Space', label: '여러 개 고르기', when: viewIs('trash'), run: () => { if (document.activeElement !== body) return false; state.picks.trash.toggle(); touch() } },
                { on: 'Ctrl+A', when: viewIs('trash'), run: () => { if (typing()) return false; state.picks.trash.all(ids('trash')); touch() } },
                { on: 'R', label: '되살리기', when: viewIs('trash'), run: () => { if (typing()) return false; restore() } },
                { on: 'Shift+Delete', label: '영구 삭제', when: viewIs('trash'), run: purge },
                { on: 'F', when: viewIs('trash'), run: () => { if (typing()) return false; state.trashFilter = TRASH_FILTERS[(TRASH_FILTERS.indexOf(state.trashFilter) + 1) % TRASH_FILTERS.length]; touch() } },
                { on: 'Delete', label: '목록에서 빼기', when: viewIs('info'), run: () => { if (typing()) return false; state.info = state.info.filter(entry => entry.id !== state.picks.info.cursor); touch() } },
                { on: 'Alt+N', when: viewIs('agents'), run: () => { $('[data-do="data-agent-add"]', el)?.click() } },
                { on: 'Space', label: '수신 중지·재개', when: viewIs('agents'), run: () => { if (document.activeElement !== body) return false; toggleAgent() } },
                { on: 'Ctrl+C', when: viewIs('logs'), run: () => { if (typing() || String(getSelection())) return false; $('[data-do="data-log-copy"]', el)?.click() } },
                { on: 'Escape', caps: ['Esc'], label: '항목으로', run: () => { if (document.activeElement !== body) { body.focus(); return } NB.go('data-menu') } },
            ])
            // 열기·내보내기는 제목 줄의 버튼과 같은 일을 하며, 항목 목록이나 상세에 있을 때도 동작한다.
            NB.bind(['data-main', 'data-menu', 'data-detail'], [
                { on: 'Ctrl+O', when: viewIs('info', 'backup'), run: () => { $(`[data-do="${db().item === 'info' ? 'data-info-open' : 'data-backup-load'}"]`, el)?.click() } },
                { on: 'Ctrl+E', when: viewIs('info', 'backup', 'logs'), run: () => { $(`[data-do="${({ info: 'data-info-export', backup: 'data-backup-save', logs: 'data-log-export' })[db().item]}"]`, el)?.click() } },
            ])
            // 글 칸에 적는 동안에는 본문을 다시 그리지 않으므로, 칸을 벗어날 때 한 번 그려 준비 상태 표시를 맞춘다.
            el.addEventListener('focusout', event => { if (event.target.matches('input, textarea')) queueMicrotask(touch) })
            store.watch(['datahub', 'trash', 'data', 'results', 'zone', 'page'], draw)
        },
    }

    NB.blocks['data-detail'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-side')
            el.tabIndex = -1
            const fields = () => $$('[data-tab]', el).filter(field => field.offsetParent !== null)
            NB.zone({ name: 'data-detail', title: '상세', letter: 'S', page: PAGE, el: () => el, focus() { store.flush(); (fields()[0] ?? el).focus() }, leave: NB.floating(el, 'data-main') })
            const tab = (action, label, more = '') => `<button type="button" tabindex="0" data-tab class="act ${more}" data-do="${action}">${label}</button>`
            const kv = pairs => `<dl class="kv">${pairs.filter(([, value]) => value !== undefined && value !== '').map(([name, value]) => `<dt>${name}</dt><dd data-select>${esc(value)}</dd>`).join('')}</dl>`
            const none = text => `<p class="side-none">${text}</p>`
            const DETAILS = {
                info() {
                    const entry = state.info.find(item => item.id === state.picks.info.cursor)
                    if (!entry) return none('이미지를 읽으면<br>여기에 생성 정보가 보여요')
                    return `<div class="side-name"><b>${esc(entry.name)}</b><small>이미지</small></div><div class="data-shot"><img src="${entry.image}" alt=""></div>
                        ${entry.meta ? kv([['프롬프트', entry.meta.prompt], ['UC', entry.meta.uc], ['해상도', entry.meta.size], ['샘플러', entry.meta.sampler], ['스텝', entry.meta.steps], ['시드', entry.meta.seed], ['캐릭터 수', entry.meta.characters]]) : '<p class="note">이 이미지에는 읽을 수 있는 생성 정보가 없어요.</p>'}`
                },
                trash() {
                    const entry = trashRows().find(item => item.id === state.picks.trash.cursor)
                    if (!entry) return none('휴지통에서 고르면<br>여기에 자세히 보여요')
                    const picked = state.picks.trash.picked.size
                    return `<div class="side-name"><b>${esc(entry.name)}</b><small>${KIND_NAMES[entry.kind]}</small></div>
                        ${kv([['원래 자리', entry.where], ['지운 날', new Date(entry.at).toLocaleDateString('ko-KR')], ['남은 기간', `${left(entry)}일`], ['프롬프트', entry.item?.prompt], ['UC', entry.item?.uc], ['쓰던 씬', entry.sceneIds?.length ? `${entry.sceneIds.length}개 · 되살리면 다시 연결돼요` : '']])}
                        <div class="side-foot"><div class="acts">${tab('data-restore', `${picked > 1 ? `고른 ${picked}개 ` : ''}되살리기<kbd data-zone-only="data-main">R</kbd>`, 'strong')}${tab('data-purge', '영구 삭제<kbd data-zone-only="data-main">Shift+Delete</kbd>', 'danger')}</div></div>`
                },
                r2: () => `<div class="sect"><h3>준비 상태</h3>${kv(['업로드할 폴더', '계정과 버킷', 'API 키', '연결 확인'].map((name, index) => [name, r2Ready()[index] ? '준비됨' : '필요']))}</div>
                    <p class="note">폴더의 이미지를 Cloudflare R2 버킷에 올려 링크로 쓰는 일이에요. 처음 한 번 1~4번을 마치면, 그 뒤에는 6번의 업로드만 누르면 돼요.</p>`,
                backup: () => `<p class="note">백업 파일에는 이 PC의 폴더 경로가 들어가요. 다른 사람에게 줄 때는 확인해요.</p>`,
                sync: () => `<div class="sect"><h3>연결 상태</h3>${kv([['상태', ({ idle: '연결 안 됨', code: '코드 대기 중', linked: '연결됨' })[state.sync.stage]], ['오가는 것', '프리셋, 생성 세팅'], ['보내지 않는 것', '토큰, 이미지, 폴더 경로']])}</div>`,
                agents() {
                    const entry = db().agents.find(item => item.id === state.picks.agents.cursor)
                    if (!entry) return none('접속을 고르면<br>여기에서 관리해요')
                    return `<div class="side-name"><b>${esc(entry.name)}</b><small>AI 접속</small></div>${kv([['상태', entry.on ? '요청 받는 중' : '수신 중지됨'], ['마지막 요청', entry.last]])}
                        <div class="acts">${tab('data-agent-toggle', entry.on ? '수신 중지' : '수신 재개')}${tab('data-agent-copy', '접속 정보 복사')}${tab('data-agent-key', '키 교체')}${tab('data-agent-drop', '권한 폐기', 'danger')}</div>`
                },
                logs() {
                    const entry = db().logs.find(item => item.id === state.picks.logs.cursor)
                    if (!entry) return none('기록을 고르면<br>여기에 자세히 보여요')
                    return `<div class="side-name"><b>${esc(entry.title)}</b><small>${esc(entry.at)}</small></div>${kv([['원인', entry.cause], ['권장 행동', entry.advice]])}
                        <div class="sect"><h3>지나온 순서</h3><ol class="data-steps">${entry.steps.map(text => `<li>${esc(text)}</li>`).join('')}</ol></div><div class="acts">${tab('data-log-copy', '요약 복사')}</div>`
                },
            }
            const draw = () => {
                if (store.session.page !== PAGE) return
                const held = el.contains(document.activeElement) ? document.activeElement.dataset.do : ''
                el.innerHTML = `<div class="zone-head"><b>상세</b>${NB.zoneKey('data-detail')}${NB.floatClose('data-main')}</div>${DETAILS[db().item]()}`
                if (held) ($(`[data-do="${held}"]`, el) ?? fields()[0] ?? el).focus()
            }
            NB.bind('data-detail', [
                { on: ['Tab', 'Shift+Tab'], caps: ['Tab', 'Shift+Tab'], label: '다음·이전 버튼', run: (event, key) => { const list = fields(); list[(list.indexOf(document.activeElement) + (key === 'Tab' ? 1 : -1) + list.length) % list.length]?.focus() } },
                { on: 'Escape', caps: ['Esc'], label: '본문으로', run: () => { NB.go('data-main') } },
            ])
            store.watch(['datahub', 'trash', 'data', 'page'], draw)
        },
    }
})(window.NB)
