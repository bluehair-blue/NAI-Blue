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
