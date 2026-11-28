// 외부 백엔드 연동(불러오기·저장, 기존 결과 조회, 이미지 생성, 폴더 선택)을 흉내 내는 어댑터. 실제 앱 연결 시 교체한다.
// 저장은 localStorage로, 생성은 0.9초 뒤 더미 SVG를 반환하는 방식으로 대체하며 NovelAI API를 호출하지 않는다.
// 실제 구현은 비동기(Tauri 호출, 파일 I/O, 네트워크)이므로 load·results·pickFolder는 Promise를 반환한다.
;(NB => {
    const STORE_KEY = 'nai-blue-draft-v5'
    const hash = text => [...text].reduce((value, char) => (Math.imul(value, 31) + char.charCodeAt(0)) | 0, 7)
    const random = seed => () => {
        seed = (seed + 0x6D2B79F5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const fakeImage = (seed, snapshot) => {
        const [width, height] = snapshot.size.match(/\d+/g).map(Number)
        const next = random(seed ^ hash(snapshot.prompt))
        const hue = Math.round(190 + next() * 150)
        const blobs = Array.from({ length: 7 }, () =>
            `<circle cx="${Math.round(next() * width)}" cy="${Math.round(next() * height)}" r="${Math.round(120 + next() * 320)}" fill="hsl(${Math.round(hue + next() * 70 - 35)} ${Math.round(35 + next() * 35)}% ${Math.round(28 + next() * 40)}%)" opacity="${(0.35 + next() * 0.4).toFixed(2)}"/>`).join('')
        const figures = snapshot.characters.length
        const people = Array.from({ length: figures }, (_, index) => {
            const x = Math.round(width * (index + 1) / (figures + 1))
            return `<g fill="hsl(${hue + 150 + index * 40} 30% 82%)" opacity=".82"><circle cx="${x}" cy="${Math.round(height * 0.38)}" r="${Math.round(width * 0.09)}"/><path d="M${x - width * 0.16} ${height} Q${x} ${height * 0.42} ${x + width * 0.16} ${height}Z"/></g>`
        }).join('')
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${hue} 32% 16%)"/>${blobs}${people}<text x="24" y="${height - 28}" font-family="monospace" font-size="30" fill="#fff" opacity=".6">seed ${seed}</text></svg>`
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
    }
    /** A result is the snapshot it was made from plus its seed; the picture is drawn only when something shows it. */
    const sample = (snapshot, seed, label = '') => ({ id: NB.uid('run'), seed, state: snapshot, label, get image() { return (this.cached ??= fakeImage(seed, snapshot)) } })

    // ---- 스마트 툴 흉내: 실제 도구 대신 캔버스로 색·흐림·모자이크만 입혀 결과가 달라 보이게 한다 ----
    const FILTERS = {
        i2i: 'hue-rotate(80deg) saturate(1.3)', inpaint: 'hue-rotate(140deg) saturate(1.4)', upscale: 'none', enhance: 'contrast(1.15) saturate(1.2)',
        lineart: 'grayscale(1) contrast(2.4) brightness(1.4)', sketch: 'grayscale(1) contrast(1.3) blur(0.6px)', colorize: 'saturate(2) hue-rotate(20deg)',
        emotion: 'hue-rotate(-25deg)', declutter: 'blur(1.2px)', background: 'none', mosaic: 'none',
    }
    const SCALE = { upscale: 2, enhance: 1.5 }
    const STYLE_TAGS = [['artist:sample_painter', 0.82], ['watercolor (medium)', 0.71], ['soft shading', 0.64], ['pastel colors', 0.58], ['thin lineart', 0.44]]
    const loadImage = src => new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('이미지를 읽지 못했어요')); image.src = src })
    /** Draws `image` changed by tool `id`; a `mask` canvas limits brush tools to the painted part. */
    const retouch = async (id, picture, options) => {
        const source = await loadImage(picture.src)
        const scale = Math.min(SCALE[id] ?? 1, 2048 / Math.max(source.naturalWidth, source.naturalHeight)) || 1
        const width = Math.max(1, Math.round(source.naturalWidth * scale))
        const height = Math.max(1, Math.round(source.naturalHeight * scale))
        const sheet = () => Object.assign(document.createElement('canvas'), { width, height })
        const canvas = sheet()
        const ctx = canvas.getContext('2d')
        if (id === 'mosaic' || id === 'inpaint') {
            ctx.drawImage(source, 0, 0, width, height)
            const layer = sheet()
            const paint = layer.getContext('2d')
            if (id === 'mosaic') {
                const cell = Math.max(4, Number(options.pixel) || 16)
                const small = Object.assign(document.createElement('canvas'), { width: Math.ceil(width / cell), height: Math.ceil(height / cell) })
                small.getContext('2d').drawImage(source, 0, 0, small.width, small.height)
                paint.imageSmoothingEnabled = false
                paint.drawImage(small, 0, 0, width, height)
            } else {
                paint.filter = FILTERS.inpaint
                paint.drawImage(source, 0, 0, width, height)
            }
            // 칠한 자리(마스크)만 남긴다. 칠하지 않았으면 가운데 3분의 1에 적용한다.
            paint.globalCompositeOperation = 'destination-in'
            paint.filter = 'none'
            if (options.mask) paint.drawImage(options.mask, 0, 0, width, height); else paint.fillRect(width / 3, height / 3, width / 3, height / 3)
            ctx.drawImage(layer, 0, 0)
        } else {
            ctx.filter = FILTERS[id] ?? 'none'
            ctx.drawImage(source, 0, 0, width, height)
            if (id === 'background') {
                // 가장자리를 투명하게 빼서 배경이 떨어진 것처럼 보이게 한다.
                const fade = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * 0.25, width / 2, height / 2, Math.max(width, height) * 0.62)
                fade.addColorStop(0, '#000')
                fade.addColorStop(1, 'transparent')
                ctx.globalCompositeOperation = 'destination-in'
                ctx.filter = 'none'
                ctx.fillStyle = fade
                ctx.fillRect(0, 0, width, height)
            }
        }
        return { src: canvas.toDataURL(id === 'background' ? 'image/png' : 'image/jpeg', 0.9), width, height }
    }

    const FAILURES = ['429 · 요청이 너무 많아요', '500 · 서버 오류가 발생했어요', '네트워크 연결이 끊겼어요']
    NB.backend = {
        // 이미지 1장 생성 시간(ms)과 실패 확률. typicalMs는 남은 시간의 초기 추정치에 쓰이며 콘솔에서 바꿔 테스트할 수 있다.
        typicalMs: 900,
        failRate: 0.03,
        async load() { try { return JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') } catch { return null } },
        save(db) { try { localStorage.setItem(STORE_KEY, JSON.stringify(db)) } catch { /* localStorage를 쓸 수 없으면 현재 세션에서만 유지 */ } },
        /** Results that already exist for the given scenes. The draft invents one per scene so the gallery is not empty. */
        async results(scenes) { return scenes.map((entry, index) => sample(entry.snapshot, 418203377 + index * 7919, entry.label)) },
        /** Asks for a folder; resolves with its path, or null when cancelled. The app opens the system folder dialog here. */
        pickFolder(start, title = '폴더 추가') {
            return new Promise(resolve => NB.editWindow({
                title,
                note: '실제 앱에서는 시스템 폴더 선택 창이 열려요. 이 초안에서는 경로를 직접 입력해 주세요.',
                fields: [{ key: 'path', label: '경로', value: `${start.replaceAll('/', '\\')}\\` }],
                save: values => resolve(values.path),
                cancel: () => resolve(null),
            }))
        },
        /** A stand-in picture for things that are not scenes (a character's test shot, a style sample): the same text and seed give the same picture. */
        picture(prompt, seed = hash(prompt), figures = 1) {
            return fakeImage(seed, { size: '832×1216', prompt, characters: Array.from({ length: figures }) })
        },
        /** Asks for one picture file; resolves with { name, src, width, height }, or null when cancelled. The app opens the system file dialog here. */
        pickImage() {
            return new Promise(resolve => {
                const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/png,image/jpeg,image/webp' })
                input.addEventListener('cancel', () => resolve(null))
                input.addEventListener('change', () => NB.backend.readImage(input.files[0]).then(resolve))
                input.click()
            })
        },
        /** Reads a dropped or chosen picture file. */
        readImage(file) {
            return new Promise(resolve => {
                if (!file || !/^image\//.test(file.type)) { resolve(null); return }
                const reader = new FileReader()
                reader.onload = async () => {
                    try { const image = await loadImage(reader.result); resolve({ name: file.name, src: reader.result, width: image.naturalWidth, height: image.naturalHeight }) } catch { resolve(null) }
                }
                reader.onerror = () => resolve(null)
                reader.readAsDataURL(file)
            })
        },
        /** A small copy of a picture for lists and saved data (the app keeps 128px thumbnails of reference pictures). */
        async thumb(src, size = 160) {
            const image = await loadImage(src)
            const scale = Math.min(1, size / Math.max(image.naturalWidth, image.naturalHeight))
            const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(image.naturalWidth * scale)), height: Math.max(1, Math.round(image.naturalHeight * scale)) })
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
            return canvas.toDataURL('image/jpeg', 0.85)
        },
        /** Asks for a text file (a backup, an export); resolves with its text, or null when cancelled. */
        pickText(accept = '.json,.txt') {
            return new Promise(resolve => {
                const input = Object.assign(document.createElement('input'), { type: 'file', accept })
                input.addEventListener('cancel', () => resolve(null))
                input.addEventListener('change', () => input.files[0] ? input.files[0].text().then(resolve, () => resolve(null)) : resolve(null))
                input.click()
            })
        },
        /** Hands a text file to the user. The app opens the save dialog here; the draft downloads it. */
        saveText(name, text) {
            const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name })
            link.click()
            setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        },
        /** Runs a smart tool on a picture. `done` resolves with { src, width, height } or, for the style analysis, { tags }; `cancel` rejects it. */
        tool(id, picture, options = {}) {
            let timer = 0
            let reject = null
            const done = new Promise((resolve, fail) => {
                reject = fail
                timer = setTimeout(() => {
                    if (id === 'style') resolve({ tags: STYLE_TAGS })
                    else retouch(id, picture, options).then(resolve, fail)
                }, this.typicalMs)
            })
            return { done, cancel() { clearTimeout(timer); reject(new Error('cancelled')) } }
        },
        /** `seed` null means random. `done` resolves with a result, or rejects with an Error whose message is shown on the job; `cancel` rejects it so a stopped job leaves nothing behind. */
        generate(snapshot, seed) {
            let timer = 0
            let reject = null
            const done = new Promise((resolve, fail) => {
                reject = fail
                timer = setTimeout(() => {
                    if (Math.random() < this.failRate) fail(new Error(FAILURES[Math.floor(Math.random() * FAILURES.length)]))
                    else resolve(sample(snapshot, seed ?? Math.floor(Math.random() * 4294967295)))
                }, this.typicalMs)
            })
            return { done, cancel() { clearTimeout(timer); reject(new Error('cancelled')) } }
        },
    }
})(window.NB)
