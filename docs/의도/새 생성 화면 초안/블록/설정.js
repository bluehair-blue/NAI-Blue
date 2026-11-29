// 설정 화면: 왼쪽 섹션 | 오른쪽 본문(양식). 섹션은 일반 · 화면 · NovelAI 계정 · 저장 위치 · 단축키이고, 값은 바꾸는 즉시 저장된다(db.settings).
// 테마와 프롬프트 글자 크기는 이 초안에도 바로 적용한다. 단축키 목록은 입력.js의 키맵(NB.keymap)에서 뽑으므로 화면의 키 안내와 어긋나지 않는다.
// 토큰 값은 받지 않는다(이름과 사용 여부만 저장). 실제 앱에서는 OS 보안 저장소에 둔다.
;(NB => {
    const { $, $$, esc, icon } = NB
    const F = NB.fields
    const PAGE = 'settings'
    const SECTIONS = [['general', '일반'], ['look', '화면'], ['account', 'NovelAI 계정'], ['paths', '저장 위치'], ['keys', '단축키']]
    const PAGE_NAMES = { images: '이미지', production: '생산', presets: '프리셋', characters: '캐릭터', tools: '스마트 툴', stylelab: '그림체 연구소', data: '데이터', settings: '설정', '*': '편집 시트' }
    const ON_OFF = [['off', '끄기'], ['on', '켜기']]
    const PATHS = [['output', '기본 출력'], ['scenes', '씬'], ['style', '그림체 연구소'], ['tools', '스마트 툴']]
    const seed = () => ({
        section: 'general', language: 'ko', streaming: true, delay: 0, theme: 'dark', promptSize: 16,
        tokens: [{ id: 'k-1', name: '기본 토큰', on: true, checked: true }],
        paths: { output: 'C:/Users/User/Pictures/nai-blue', scenes: 'C:/Users/User/Pictures/nai-blue-scenes', style: 'C:/Users/User/Pictures/nai-blue-style', tools: 'C:/Users/User/Pictures/nai-blue-tools' },
        sceneFolders: true, autosave: true, format: 'png', metadata: 'embed', shortcuts: true,
        guideLook: 'blur',
    })
    const db = () => NB.store.db.settings ??= seed()
    const state = { find: '' }
    const BOOLS = ['streaming', 'sceneFolders', 'autosave', 'shortcuts']
    const touch = (...more) => NB.store.touch('settings', ...more)
    const save = () => NB.store.changed('settings')
    /** Makes the look settings take effect on this page. */
    const apply = () => {
        const { theme, promptSize } = db()
        const light = theme === 'light' || (theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches)
        if (light) document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme
        document.documentElement.style.setProperty('--prompt-size', `${promptSize}px`)
        // 시험(도움말 바탕): 화면 틀.css의 규칙이 이 표시를 본다. 저장된 값이 없으면 뒤를 흐리는 쪽이다.
        document.body.dataset.guideSurface = db().guideLook ?? 'blur'
    }

    NB.blocks['set-menu'] = {
        mount(el) {
            NB.menuBlock(el, {
                name: 'set-menu', page: PAGE, title: '섹션', home: 'set-main', homeLabel: '본문으로', topics: ['settings'],
                rows: () => SECTIONS.map(([id, label]) => ({ id, label, meta: id === 'account' ? `토큰 ${db().tokens.length}` : '' })),
                current: () => db().section,
                choose: id => { db().section = id; state.find = ''; NB.store.changed('settings', 'legend') },
            })
            NB.digitFree.push('set-menu')
            // 저장된 화면 설정은 설정 화면을 열지 않아도 적용돼 있어야 한다.
            NB.store.watch(['page'], apply)
        },
    }

    NB.blocks['set-main'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-main', 'light')
            const form = NB.form(el, {
                read: key => key === 'guideLook' ? db().guideLook ?? 'blur' : key.startsWith('paths.') ? db().paths[key.slice(6)] : key.startsWith('token.') ? (db().tokens.find(token => token.id === key.slice(6))?.on ? 'on' : 'off') : BOOLS.includes(key) ? (db()[key] ? 'on' : 'off') : db()[key],
                write(key, value) {
                    if (key.startsWith('paths.')) db().paths[key.slice(6)] = value
                    else if (key.startsWith('token.')) { const token = db().tokens.find(entry => entry.id === key.slice(6)); if (token) token.on = value === 'on' }
                    else db()[key] = BOOLS.includes(key) ? value === 'on' : value
                    apply()
                    save()
                },
            })
            NB.zone({ name: 'set-main', get title() { return SECTIONS.find(([id]) => id === db().section)[1] }, letter: 'Z', page: PAGE, home: true, el: () => el, focus() { store.flush(); draw(); (form.fields()[0] ?? body).focus() }, rest() { body.focus() } })
            el.innerHTML = `<div class="pg-head"><div class="zone-head"><b data-title></b>${NB.zoneKey('set-main')}</div><span class="meta" data-meta></span><span class="right">${NB.openers(['set-menu', '섹션'])}</span></div><div class="pg-body" tabindex="-1"></div>`
            const body = $('.pg-body', el)
            const tab = (action, label, more = '', arg = '') => `<button type="button" tabindex="0" data-tab class="act ${more}" data-do="${action}" data-arg="${arg}">${label}</button>`
            const keyRows = () => {
                const needle = state.find.trim().toLowerCase()
                const order = Object.keys(PAGE_NAMES)
                const rows = NB.keymap().filter(row => !needle || `${row.title} ${row.label} ${row.keys.join(' ')}`.toLowerCase().includes(needle)).sort((a, b) => order.indexOf(a.page) - order.indexOf(b.page))
                let page, zone
                return rows.map(row => `${row.page !== page ? `<h3 class="keys-page">${PAGE_NAMES[page = row.page] ?? row.page}</h3>` : ''}${`${row.page}|${row.title}` !== zone ? `<h4 class="keys-zone">${esc((zone = `${row.page}|${row.title}`, row.title))}</h4>` : ''}
                    <div class="keys-row"><span>${esc(row.label)}</span><span>${NB.kbd(...row.keys)}</span></div>`).join('') || '<p class="none">찾는 단축키가 없어요</p>'
            }
            const BODIES = {
                general: () => `<div class="sect">${F.choice('language', '언어', [['ko', '한국어'], ['en', 'English'], ['ja', '日本語']])}</div>
                    <div class="sect"><h3>생성</h3>${F.choice('streaming', '만드는 중인 그림 미리 보기(Streaming)', ON_OFF)}${F.number('delay', '요청 사이 기본 대기', { min: 0, max: 5000, inc: 100, unit: 'ms' })}
                        <p class="note">대량 생산의 이미지 간 대기는 생산 화면의 실행 규칙에서 따로 정해요.</p></div>
                    <div class="sect"><h3>앱</h3><div class="f-row"><span class="set-version">NAI Blue 1.5.1</span>${tab('set-update', '업데이트 확인')}</div></div>`,
                look: () => `<div class="sect">${F.choice('theme', '테마', [['dark', '어둡게'], ['light', '밝게'], ['system', '시스템']])}${F.number('promptSize', '프롬프트 글자 크기', { min: 12, max: 24, inc: 1, unit: 'px' })}
                    <div class="field"><span>미리 보기</span><textarea rows="2" readonly tabindex="-1" spellcheck="false">masterpiece, very aesthetic, 1girl, silver hair, reading book</textarea></div></div>
                    <div class="sect"><h3>시험 중<span class="meta">AB 테스트</span></h3>${F.choice('guideLook', '물음표로 연 진행 순서 안내', [['edit', '밝은 면으로 덮기'], ['blur', '뒤 화면을 흐리고 밝은 면']])}
                        <p class="note">내용이 있는 블록에서 물음표나 F1로 안내를 열었을 때의 모습을 견주는 시험이에요. 비어 있어서 뜨는 안내는 어느 쪽이든 밝은 면이에요. 정해지면 이 칸은 없애요.</p></div>`,
                account: () => `<div class="sect"><h3>NovelAI API 토큰<span class="meta">${db().tokens.length}개</span></h3>
                        ${db().tokens.map(token => `<div class="set-token"><b>${esc(token.name)}</b><span class="note">${token.checked ? '확인됨' : '확인 필요'}</span>${F.choice(`token.${token.id}`, '', [['off', '쉬기'], ['on', '사용']])}${tab('set-token-check', '다시 확인', '', token.id)}${tab('set-token-drop', '삭제', 'danger', token.id)}</div>`).join('') || '<p class="none">저장된 토큰이 없어요</p>'}
                        <div class="acts">${tab('set-token-add', `${icon('plus')}토큰 추가`, 'strong')}<span class="note">토큰은 OS 보안 저장소에 두고 화면에 다시 보여 주지 않아요. 여러 개를 켜 두면 번갈아 써요.</span></div></div>`,
                paths: () => `<div class="sect"><h3>폴더</h3>${PATHS.map(([key, label]) => F.folder(`paths.${key}`, label)).join('')}${F.choice('sceneFolders', '씬마다 폴더 만들기', ON_OFF)}</div>
                    <div class="sect"><h3>파일</h3>${F.choice('autosave', '자동 저장', ON_OFF)}${F.choice('format', '이미지 형식', [['png', 'PNG'], ['webp', 'WebP']])}
                        ${F.choice('metadata', '생성 정보(메타데이터)', [['embed', '이미지에 포함'], ['sidecar', '사이드카 파일만'], ['clean-sidecar', '깨끗한 이미지 + 사이드카'], ['clean', '깨끗한 이미지만']])}</div>`,
                keys: () => `<div class="sect">${F.choice('shortcuts', '단축키 쓰기', ON_OFF)}
                        <label class="pg-find keys-find">${icon('search')}<input data-keys-find data-tab placeholder="이름이나 키로 찾기" spellcheck="false" aria-label="단축키 찾기"><kbd data-zone-only="set-main">/</kbd></label>
                        <p class="note">화면 아래의 키 안내와 같은 정의에서 뽑은 목록이에요. 키를 바꾸는 기능은 이 초안에 없어요.</p></div>
                    <div class="keys-list" data-keys></div>`,
            }
            let built = ''
            const draw = () => {
                if (store.session.page !== PAGE) return
                const section = db().section
                const signature = [section, db().tokens.map(token => token.id + token.checked).join()].join('|')
                $('[data-title]', el).textContent = SECTIONS.find(([id]) => id === section)[1]
                $('[data-meta]', el).textContent = '바꾸면 바로 저장돼요'
                if (signature !== built) {
                    const active = document.activeElement
                    const mark = body.contains(active) ? (active.dataset.f ? `[data-f="${active.dataset.f}"]` : active.dataset.do ? `[data-do="${active.dataset.do}"]` : '') : ''
                    built = signature
                    body.innerHTML = `<div class="set-form">${BODIES[section]()}</div>`
                    form.paint()
                    if (mark) ($(mark, body) ?? form.fields()[0] ?? body).focus()
                }
                const keys = $('[data-keys]', body)
                if (keys) keys.innerHTML = keyRows()
                form.paint()
            }
            el.addEventListener('input', event => { if (event.target.matches('[data-keys-find]')) { state.find = event.target.value; touch() } })
            NB.on('set-update', () => NB.toast('최신 버전이에요'))
            NB.on('set-token-add', () => NB.editWindow({ title: '토큰 추가', note: '이 초안은 토큰 값을 받지 않아요. 실제 앱에서는 여기에 토큰을 붙여 넣으면 보안 저장소에 저장돼요.', fields: [{ key: 'name', label: '이 토큰의 이름', value: `토큰 ${db().tokens.length + 1}` }], save: values => {
                if (!values.name.trim()) return false
                db().tokens.push({ id: NB.uid('k'), name: values.name.trim(), on: true, checked: true })
                save()
            } }))
            NB.on('set-token-check', id => { const token = db().tokens.find(entry => entry.id === id); if (token) { token.checked = true; save(); NB.toast(`${token.name} · 쓸 수 있는 토큰이에요`) } })
            NB.on('set-token-drop', id => { const token = db().tokens.find(entry => entry.id === id); if (token) NB.confirm(`${token.name}을(를) 삭제할까요?`, '보안 저장소에서도 지워져요.', '삭제', () => { db().tokens = db().tokens.filter(entry => entry !== token); save(); NB.go('set-main') }) })
            NB.formKeys('set-main', form, { back: 'set-menu', backLabel: '섹션으로' })
            NB.bind('set-main', [{ on: '/', when: () => db().section === 'keys', run: () => { if (document.activeElement?.matches('input')) return false; $('[data-keys-find]', body)?.focus() } }])
            store.watch(['settings', 'page'], draw)
        },
    }
})(window.NB)
