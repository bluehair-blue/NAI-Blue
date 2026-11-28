// 키와 누르기를 한 곳에서 받는다. 블록은 "어느 블록에서, 어떤 키가, 무엇을 하는지"를 표로 등록할 뿐이다.
// 맨 아래 안내 줄은 같은 표에서 나오므로 안내와 실제 동작이 어긋나지 않는다.
// 앱에서는 shortcut 저장소와 useShortcuts 훅이 이 자리를 맡는다.
;(NB => {
    const { $, $$ } = NB
    const zones = []        // 키보드로 들어갈 수 있는 블록: { name, title, letter, el(), focus() }
    const bindings = []     // { zones, on, run, caps, label, when }
    const actions = {}      // data-do="이름" 을 누르면 도는 함수
    let current = ''

    /** `el()` is the element whose focus means "the user is in this block"; `focus()` moves there (opening what it must).
     *  The one zone marked `home` also gives `rest()`: a plain focus with no side effect, used when focus has fallen out of every block. */
    NB.zone = def => zones.push(def)
    // 블록이 다른 블록 안에 있으면(조합은 시트 안) 가장 안쪽 블록이 이긴다.
    NB.zoneOf = el => {
        const inside = zones.filter(zone => zone.el()?.contains(el))
        return inside.find(zone => inside.every(other => other.el().contains(zone.el())))?.name ?? ''
    }
    NB.currentZone = () => current
    /** The key badge shown in a block's corner. Lit when the user is in that block; clicking it goes there. */
    NB.zoneKey = name => {
        const zone = zones.find(entry => entry.name === name)
        return zone ? `<kbd class="zone-key" data-zone-key="${name}" data-do="go" data-arg="${name}" ${name === current ? 'data-current' : ''}>Alt+${zone.letter}</kbd>` : ''
    }
    NB.go = name => {
        const zone = zones.find(entry => entry.name === name)
        if (!zone || NB.store.session.page !== 'images') return false
        // 블록이 "지금 블록" 표시가 붙어야 화면에 나오는 창 크기가 있다(겹쳐 뜨는 폴더 트리). 보이지 않는 것은 포커스를 받지 못한다.
        document.body.dataset.zone = name
        zone.focus()
        syncZone()
        return true
    }
    /**
     * `on` is a key name such as 'Enter', 'Ctrl+A', 'Alt+ArrowUp', 'Shift+Tab', 'Space', 'V', or a RegExp over that name.
     * `run(event, key)` may return false to say "not mine", which lets the next binding or the browser have the key.
     * A binding with `label` shows in the legend of its zone, drawn with `caps` (default: its `on` names).
     */
    NB.bind = (zone, list) => list.forEach(item => bindings.push({ ...item, zones: [].concat(zone), on: [].concat(item.on) }))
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
    const matching = (zone, key) => bindings.filter(binding =>
        binding.zones.includes(zone) && (!binding.when || binding.when()) && binding.on.some(pattern => typeof pattern === 'string' ? pattern === key : pattern.test(key)))

    // ---- 지금 블록과 안내 줄 -------------------------------------------------
    const renderLegend = () => {
        const zone = zones.find(entry => entry.name === current)
        const rows = bindings.filter(binding => binding.label && binding.zones.includes(current) && (!binding.when || binding.when()))
        for (const el of $$('[data-legend]')) {
            el.innerHTML = `<b>${zone?.title ?? ''}</b>` + rows.map(binding => `<span>${NB.kbd(...(binding.caps ?? binding.on))}${binding.label}</span>`).join('')
        }
    }
    function syncZone() {
        const name = NB.store.session.page === 'images' ? NB.zoneOf(document.activeElement) : ''
        document.body.dataset.zone = name
        if (name === current) return
        current = name
        for (const el of $$('[data-zone-key]')) el.toggleAttribute('data-current', el.dataset.zoneKey === name)
        NB.store.touch('zone')
    }

    NB.startInput = () => {
        NB.on('go', name => NB.go(name))
        // 블록마다 구석에 적힌 Alt+글자로 어디서든 그 블록에 간다.
        NB.bind('*', zones.map(zone => ({ on: `Alt+${zone.letter}`, run: () => NB.go(zone.name) })))
        NB.store.watch(['zone', 'sheet', 'page'], renderLegend)

        document.addEventListener('keydown', event => {
            if (NB.overlayOpen()) return
            if (event.isComposing || event.keyCode === 229) return
            // 포커스가 블록 밖(빈 곳을 누른 뒤 등)에 있으면 기본 블록에 조용히 돌려놓고 키를 받는다. 시트를 닫는 등의 부수 동작은 하지 않는다.
            if (NB.store.session.page === 'images' && !NB.zoneOf(document.activeElement)) { zones.find(zone => zone.home)?.rest(); syncZone() }
            const key = keyName(event)
            for (const binding of [...matching(current || 'page', key), ...matching('*', key)]) {
                if (binding.run(event, key) === false) continue
                event.preventDefault()
                return
            }
        })
        document.addEventListener('focusin', () => { if (!NB.overlayOpen()) syncZone() })
        document.addEventListener('click', event => {
            if (NB.overlayOpen()) return
            const el = event.target.closest('[data-do]')
            if (el) actions[el.dataset.do]?.(el.dataset.arg, el, event)
        })
        // 키가 든 버튼을 포인터로 눌러도 포커스가 갤러리나 편집 칸에 남아 키보드 조작이 이어진다.
        document.addEventListener('mousedown', event => { if (event.target.closest('[data-keep-focus]')) event.preventDefault() })
        // 안내 줄의 높이만큼 편집 시트의 아래를 비워, 줄이 접혀 두 줄이 되어도 시트가 안내를 가리지 않게 한다.
        const legend = $('[data-legend]')
        if (legend) new ResizeObserver(() => document.documentElement.style.setProperty('--legend', `${legend.offsetHeight}px`)).observe(legend)
        syncZone()
        renderLegend()
    }
})(window.NB)
