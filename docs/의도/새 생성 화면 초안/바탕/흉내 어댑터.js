// 외부 백엔드 연동(불러오기·저장, 기존 결과 조회, 이미지 생성, 폴더 선택, 폴더의 그림 파일, 태그 자동완성, 토큰 수)을 흉내 내는 어댑터. 실제 앱 연결 시 교체한다.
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
    /** A result is the snapshot it was made from plus its seed and the time it was made; the picture is drawn only when something shows it. */
    const sample = (snapshot, seed, label = '', at = Date.now()) => ({ id: NB.uid('run'), seed, at, state: snapshot, label, get image() { return (this.cached ??= fakeImage(seed, snapshot)) } })

    // ---- 폴더의 그림 파일 흉내: 씬에 속하지 않은 파일(NAIS_000123.png)을 폴더마다 수십 장 지어낸다 ----
    // 같은 경로는 늘 같은 파일 목록이 되도록 경로의 해시로 장수·번호·시각을 정한다. 장수를 정해 둔 폴더는 예시 데이터(NB.seedFiles)가 알린다.
    const fileLists = new Map()
    const files = path => {
        if (fileLists.has(path)) return fileLists.get(path)
        const next = random(hash(path))
        const count = NB.seedFiles[path] ?? 20 + Math.floor(next() * 60)
        const first = 100 + Math.floor(next() * 4000)
        const newest = Date.now() - Math.floor(next() * 3) * 86400000
        const list = Array.from({ length: count }, (_, index) => {
            const name = `NAIS_${String(first + index).padStart(6, '0')}.png`
            let cached = null
            return { id: `file-${hash(path + name) >>> 0}`, name, folder: path, at: newest - (count - index) * 37 * 60000, sceneId: null, result: null,
                get image() { return (cached ??= fakeImage(hash(name), { size: '832×1216', prompt: path + name, characters: [0] })) } }
        })
        fileLists.set(path, list)
        return list
    }

    // ---- 입력 보조 흉내: 토큰 수와 태그 자동완성 ----
    // [태그, 게시물 수]. 내장 목록은 바로 찾고, Danbooru 후보는 늦게 붙는다는 것만 보이면 되는 더미다.
    const LOCAL_TAGS = [
        ['1girl', 6200000], ['1boy', 1900000], ['2girls', 900000], ['solo', 5400000], ['long hair', 4100000], ['short hair', 2300000], ['twintails', 680000], ['ponytail', 790000],
        ['silver hair', 310000], ['black hair', 1500000], ['blonde hair', 1300000], ['white hair', 720000], ['blue eyes', 1700000], ['red eyes', 1100000], ['green eyes', 560000],
        ['smile', 3300000], ['open mouth', 2400000], ['blush', 2900000], ['looking at viewer', 3700000], ['closed eyes', 690000], ['wink', 120000],
        ['school uniform', 760000], ['serafuku', 300000], ['white dress', 260000], ['apron', 230000], ['armor', 280000], ['maid', 210000], ['hat', 1100000], ['scarf', 260000],
        ['upper body', 1000000], ['full body', 760000], ['cowboy shot', 640000], ['portrait', 230000], ['from above', 190000], ['from below', 170000], ['dynamic angle', 40000],
        ['sitting', 1100000], ['standing', 1000000], ['holding sword', 150000], ['reading', 60000], ['peace sign', 160000], ['leaning forward', 140000],
        ['outdoors', 1300000], ['indoors', 760000], ['window', 350000], ['cafe', 30000], ['rooftop', 40000], ['beach', 200000], ['night', 450000], ['rain', 120000], ['sunset', 110000],
        ['cloudy sky', 180000], ['morning', 30000], ['no humans', 360000], ['simple background', 1800000], ['white background', 1500000],
        ['masterpiece', 0], ['very aesthetic', 0], ['absurdres', 1400000], ['watercolor (medium)', 40000], ['cel shading', 20000], ['oil painting (medium)', 15000],
    ]
    const REMOTE_TAGS = [
        ['long hair between eyes', 210000], ['hair between eyes', 1400000], ['hair ornament', 1200000], ['hair ribbon', 560000], ['hairclip', 390000], ['hair flower', 300000],
        ['school bag', 60000], ['school desk', 40000], ['smile (expression)', 12000], ['smiling at viewer', 8000], ['sitting on floor', 70000], ['sitting on chair', 90000],
        ['window shade', 9000], ['window frame', 4000], ['night sky', 210000], ['rain drop', 6000], ['blue sky', 700000], ['cafe interior', 3000], ['beach umbrella', 20000],
        ['armored dress', 30000], ['armor removed', 2000], ['twin drills', 50000], ['twintails ribbon', 1000], ['looking back', 450000], ['looking up', 160000], ['looking away', 380000],
    ]
    const candidate = (source, [tag, count]) => ({ tag, count, source })
    const findTags = (list, needle) => list.filter(([tag]) => tag.includes(needle)).sort((a, b) => Number(!a[0].startsWith(needle)) - Number(!b[0].startsWith(needle)) || b[1] - a[1])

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
        async results(scenes) { return scenes.map((entry, index) => sample(entry.snapshot, 418203377 + index * 7919, entry.label, Date.now() - (index + 1) * 3600000)) },
        /** The picture files of a folder that belong to no scene: { id, name, folder, at, sceneId: null, result: null, image }. The app reads the disk here (asynchronously). */
        files,
        /**
         * Tag candidates for what is being typed: `local` from the built-in list at once, `remote` (Danbooru in the app) a little later.
         * Each candidate is { tag, count (posts), source: 'local' | 'danbooru' }.
         */
        suggest(word) {
            const needle = String(word).trim().toLowerCase().replaceAll('_', ' ')
            if (!needle) return { local: [], remote: Promise.resolve([]) }
            const local = findTags(LOCAL_TAGS, needle).slice(0, 8).map(entry => candidate('local', entry))
            const taken = new Set(local.map(entry => entry.tag))
            const remote = new Promise(resolve => setTimeout(() => {
                const found = findTags(REMOTE_TAGS, needle).filter(([tag]) => !taken.has(tag))
                // 목록에 없는 말에도 늦게 붙는 후보가 보이도록 그 말로 지은 태그를 채운다.
                const made = [`${needle} (cosplay)`, `${needle} focus`, `holding ${needle}`].filter(tag => !taken.has(tag)).map(tag => [tag, 1000 + (Math.abs(hash(tag)) % 90000)])
                resolve([...found, ...made].slice(0, 5).map(entry => candidate('danbooru', entry)))
            }, 400))
            return { local, remote }
        },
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

    /**
     * Counts the tokens of a prompt against the model's limit: { count, limit, pieces: [{ text, tokens }] }.
     * Not a real tokenizer: pieces are split at commas and spaces and weigh one token per four letters, which is enough to place the display.
     */
    NB.tokenize = (text, modelId) => {
        const pieces = String(text).split(/[,\s]+/).filter(Boolean).map(piece => ({ text: piece, tokens: Math.max(1, Math.ceil(piece.length / 4)) }))
        return { count: pieces.reduce((sum, piece) => sum + piece.tokens, 0), limit: NB.store.model(modelId).tokens, pieces }
    }
})(window.NB)
