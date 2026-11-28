// 키와 누르기를 한 곳에서 받는다. 블록은 "어느 블록에서, 어떤 키가, 무엇을 하는지"를 표로 등록할 뿐이다.
// 맨 아래 안내 줄은 같은 표에서 나오므로 안내와 실제 동작이 어긋나지 않는다.
// 포인터도 같은 길로 다닌다: 누른 블록이 지금 블록이 되고, 키 배지와 안내 줄의 항목은 누르면 그 키와 같은 일을 한다.
// 앱에서는 shortcut 저장소와 useShortcuts 훅이 이 자리를 맡는다.
;(NB => {
    const { $, $$ } = NB
    const zones = []        // 키보드로 들어갈 수 있는 블록: { name, title, letter, page, el(), focus(), rest(), leave() }
    const bindings = []     // { zones, on, run, caps, label, when }
    const actions = {}      // data-do="이름" 을 누르면(data-dbl은 두 번 누르면) 도는 함수
    let current = ''

    /** `page` is the screen the block lives on (default 'images'; '*' is every screen that has blocks, which is what the edit sheet uses).
     *  `el()` is the element whose focus means "the user is in this block"; `focus()` moves there (opening what it must).
     *  `rest()` is a plain focus with no side effect: used when a click lands on an empty spot of the block, and, for the
     *  one zone marked `home`, when focus has fallen out of every block.
     *  `leave()` is for a block that opens over something: going to it again while already in it closes it (return false when there is nothing to close). */
    NB.zone = def => zones.push(def)
    const onPage = zone => zone.page === '*' ? NB.blockPages.includes(NB.store.session.page) : (zone.page ?? 'images') === NB.store.session.page
    const homeZone = () => zones.find(zone => zone.home && onPage(zone))
    /** Screens that have blocks. The others are empty in this draft. */
    NB.blockPages = ['images', 'production']
    // 블록이 다른 블록 안에 있으면(조합은 시트 안) 가장 안쪽 블록이 이긴다.
    NB.zoneOf = el => {
        const inside = zones.filter(zone => zone.el()?.contains(el))
        return inside.find(zone => inside.every(other => other.el().contains(zone.el())))?.name ?? ''
    }
    NB.currentZone = () => current
    /** The key badge shown in a block's corner. Lit when the user is in that block; clicking it goes there
     *  (`press` false leaves the clicking to the button the badge sits in). */
    NB.zoneKey = (name, press = true) => {
        const zone = zones.find(entry => entry.name === name)
        return zone ? `<kbd class="zone-key" data-zone-key="${name}" ${press ? `data-do="go" data-arg="${name}"` : ''} ${name === current ? 'data-current' : ''}>Alt+${zone.letter}</kbd>` : ''
    }
    /** `again` is true when the user asked for it (the block's key, or a click on something that goes there): only then
     *  does asking for the block one is already in close it. Code that just needs to be in a block never closes it. */
    NB.go = (name, again = false) => {
        const zone = zones.find(entry => entry.name === name)
        if (!zone || !onPage(zone)) return false
        // 연 것을 다시 누르면 닫힌다: 이미 그 블록에 있는데 또 가라고 하면, 그 블록이 무언가를 덮고 떠 있는 것일 때 닫는다.
        if (again && name === current && zone.leave && zone.leave() !== false) return true
        // 블록이 "지금 블록" 표시가 붙어야 화면에 나오는 창 크기가 있다(겹쳐 뜨는 폴더 트리). 보이지 않는 것은 포커스를 받지 못한다.
        document.body.dataset.zone = name
        zone.focus()
        syncZone()
        return true
    }
    /** Goes to the block that is the keyboard's resting place on this screen. False when the screen has none. */
    NB.goHome = () => { const zone = homeZone(); return zone ? NB.go(zone.name) : false }
    /**
     * `on` is a key name such as 'Enter', 'Ctrl+A', 'Alt+ArrowUp', 'Shift+Tab', 'Space', 'V', or a RegExp over that name.
     * `run(event, key)` may return false to say "not mine", which lets the next binding or the browser have the key.
     * A binding with `label` shows in the legend of its zone, drawn with `caps` (default: its `on` names).
     */
    NB.bind = (zone, list) => list.forEach(item => bindings.push({ ...item, zones: [].concat(zone), on: [].concat(item.on) }))
    /** `run(arg, element, event)` runs when an element with `data-do="name"` is clicked, or one with `data-dbl="name"` is double-clicked
     *  (the second click then runs the `data-dbl` action instead of `data-do`). */
    NB.on = (name, run) => { actions[name] = run }

    const keyName = event => {
        const code = event.code || ''
        const key = /^Key[A-Z]$/.test(code) ? code.slice(3)
            : /^Digit\d$/.test(code) ? code.slice(5)
            : code === 'Period' || event.key === '.' ? '.'
            : code === 'Slash' ? '/'
            : event.key === ' ' ? 'Space'
            : event.key
        return `${event.ctrlKey || event.metaKey ? 'Ctrl+' : ''}${event.altKey ? 'Alt+' : ''}${event.shiftKey ? 'Shift+' : ''}${key}`
    }
    NB.keyName = keyName
    const matching = (zone, key) => bindings.filter(binding =>
        binding.zones.includes(zone) && (!binding.when || binding.when()) && binding.on.some(pattern => typeof pattern === 'string' ? pattern === key : pattern.test(key)))

    // ---- 지금 블록과 안내 줄 -------------------------------------------------
    // 키 하나로 되는 항목은 눌러도 된다. 방향키처럼 여러 키가 한 항목인 것은 어느 쪽인지 알 수 없어 글자로만 둔다.
    const pressable = binding => binding.on.length === 1 && typeof binding.on[0] === 'string'
    const renderLegend = () => {
        const zone = zones.find(entry => entry.name === current)
        const rows = bindings.filter(binding => binding.label && binding.zones.includes(current) && (!binding.when || binding.when()))
        for (const el of $$('[data-legend]')) {
            el.innerHTML = `<b>${zone?.title ?? ''}</b>` + rows.map(binding => {
                // 이름이 먼저, 키가 뒤다: 화면의 다른 키 표시(버튼 안, 블록 제목 옆)와 같은 순서.
                const text = `${binding.label}${NB.kbd(...(binding.caps ?? binding.on))}`
                return pressable(binding) ? `<button type="button" tabindex="-1" data-do="legend" data-arg="${bindings.indexOf(binding)}">${text}</button>` : `<span>${text}</span>`
            }).join('')
        }
    }
    // 포커스가 지금 화면의 어느 블록에 있는가('' = 어디에도 없다).
    const here = () => {
        const zone = zones.find(entry => entry.name === NB.zoneOf(document.activeElement))
        return zone && onPage(zone) ? zone.name : ''
    }
    function syncZone() {
        const name = here()
        document.body.dataset.zone = name
        if (name === current) return
        current = name
        for (const el of $$('[data-zone-key]')) el.toggleAttribute('data-current', el.dataset.zoneKey === name)
        NB.store.touch('zone')
    }
    const rest = name => {
        const zone = zones.find(entry => entry.name === name)
        ;(zone?.rest ?? zone?.focus)?.()
        syncZone()
    }

    NB.startInput = () => {
        NB.on('go', name => NB.go(name, true))
        NB.on('legend', index => { const binding = bindings[+index]; binding?.run({ shiftKey: false, preventDefault() {} }, binding.on[0]) })
        NB.on('toast-undo', NB.undoToast)
        // 블록마다 구석에 적힌 Alt+글자로 어디서든 그 블록에 간다. 같은 글자를 화면마다 다른 블록이 쓴다(Alt+A는 이미지의 폴더, 생산의 재료).
        NB.bind('*', [...new Set(zones.map(zone => zone.letter))].map(letter => ({ on: `Alt+${letter}`, run: () => {
            const zone = zones.find(entry => entry.letter === letter && onPage(entry))
            return zone ? NB.go(zone.name, true) : false
        } })))
        NB.bind('*', [{ on: 'Ctrl+Z', when: () => Boolean(NB.toast.undo), run: NB.undoToast }])
        // 블록 안의 사정으로 보일 키가 달라지면(when) 그 블록이 `legend`를 알린다.
        NB.store.watch(['zone', 'sheet', 'history', 'page', 'legend'], renderLegend)

        document.addEventListener('keydown', event => {
            if (NB.overlayOpen()) return
            if (event.isComposing || event.keyCode === 229) return
            // 포커스가 블록 밖에 있으면 기본 블록에 조용히 돌려놓고 키를 받는다. 시트를 닫는 등의 부수 동작은 하지 않는다.
            if (!here() && homeZone()) rest(homeZone().name)
            const key = keyName(event)
            for (const binding of [...matching(current || 'page', key), ...matching('*', key)]) {
                if (binding.run(event, key) === false) continue
                event.preventDefault()
                // 이 키로 창이 떴으면 같은 키로 닫을 수 있게 그 키를 창에 알려 둔다.
                if (NB.overlayOpen()) NB.overlayOpener(key)
                return
            }
        })
        document.addEventListener('focusin', () => { if (!NB.overlayOpen()) syncZone() })

        // ---- 포인터 -----------------------------------------------------------
        document.addEventListener('mousedown', event => {
            if (NB.overlayOpen() || event.button !== 0) return
            const target = event.target
            // 키가 든 버튼과 경계선은 눌러도 포커스가 쓰던 칸에 남아 키보드 조작이 이어진다.
            if (target.closest('[data-keep-focus], [data-split]')) { event.preventDefault(); return }
            if (target.closest('input, textarea, [data-select]')) return
            const zone = NB.zoneOf(target)
            // 블록 밖(내비, 안내 줄)이나 지금 블록의 빈 곳을 눌러도 포커스는 있던 자리에 남는다.
            if (!zone || (zone === current && !target.closest('button, [tabindex]'))) event.preventDefault()
        })
        // 누르기는 브라우저의 click 대신 mousedown과 mouseup이 같은 것(같은 동작, 같은 인자)을 가리키는지로 안다.
        // 다른 블록에 있다가 누르면 mousedown에서 지금 블록이 바뀌며 화면이 다시 그려지고, 그러면 요소가 바뀌어 click이 오지 않는다.
        // 두 번 누르기도 같은 까닭으로 dblclick 대신 누른 횟수(event.detail)로 안다. 두 번째 누르기는 포인터 아래에 지금 무엇이 있든
        // 처음 누른 것에 한다(첫 누르기로 줄이 밀리거나 다른 블록이 그 자리를 덮어도 엉뚱한 것이 눌리지 않게).
        const pressOf = target => {
            // 줄 안의 버튼을 누른 것은 그 버튼의 일이다. 줄의 두 번 누르기로 치지 않는다.
            const el = target.closest?.('[data-do], [data-dbl]')
            return el ? { el, name: el.dataset.do, twice: el.dataset.dbl, arg: el.dataset.arg } : null
        }
        const fire = (press, event) => { if (press?.name) actions[press.name]?.(press.arg, press.el, event) }
        let armed = false   // 이 화면에서 시작한 누르기인가(겹쳐 뜨는 창을 닫은 누르기나 창 밖에서 누른 채 들어온 것은 아니다)
        let down = null
        let first = null
        document.addEventListener('mousedown', event => {
            armed = event.button === 0 && !NB.overlayOpen()
            down = armed ? pressOf(event.target) : null
        }, true)
        document.addEventListener('mouseup', event => {
            if (event.button !== 0) return
            const began = armed
            const from = down
            armed = false
            down = null
            if (!began || NB.overlayOpen()) return
            const zone = NB.zoneOf(event.target)
            const up = pressOf(event.target)
            const pressed = from && up && from.name === up.name && from.twice === up.twice && from.arg === up.arg ? up : null
            if (event.detail === 2 && first) actions[first.twice]?.(first.arg, first.el, event)
            else fire(pressed, event)
            first = pressed?.twice && event.detail === 1 ? pressed : null
            // 다른 블록의 빈 곳을 눌러 포커스가 어느 블록에도 없게 됐으면, 누른 블록에 넣는다.
            if (zone && !NB.overlayOpen() && !NB.zoneOf(document.activeElement)) rest(zone)
        })
        // 키보드로 버튼을 누른 것(Enter, Space)은 포인터가 없으므로 click으로 받는다.
        document.addEventListener('click', event => { if (event.detail === 0 && !NB.overlayOpen()) fire(pressOf(event.target), event) })
        // 썸네일을 누른 채 조금 움직여도 이미지 끌기가 시작되지 않게 한다(시작되면 mouseup이 오지 않아 누르기가 빠진다).
        document.addEventListener('dragstart', event => { if (event.target.tagName === 'IMG') event.preventDefault() })
        // 가로로 밀리는 한 줄(data-wheel-x)은 세로 휠로도 민다.
        document.addEventListener('wheel', event => {
            const row = event.target.closest('[data-wheel-x]')
            if (!row || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || row.scrollWidth <= row.clientWidth) return
            row.scrollLeft += event.deltaY
            event.preventDefault()
        }, { passive: false })

        // 안내 줄의 높이만큼 편집 시트의 아래를 비워, 줄이 접혀 두 줄이 되어도 시트가 안내를 가리지 않게 한다.
        const legend = $('[data-legend]')
        if (legend) new ResizeObserver(() => document.documentElement.style.setProperty('--legend', `${legend.offsetHeight}px`)).observe(legend)
        syncZone()
        renderLegend()
    }
})(window.NB)
