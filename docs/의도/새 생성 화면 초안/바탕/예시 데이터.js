// 초기 실행 시 사용하는 예시 데이터. 폴더 경로는 이 PC의 폴더 이름을 예시로 사용했다(실제 디스크를 읽지 않는 정적 문자열).
// 실제 앱에서는 영속 스토어에서 불러온 데이터로 대체하며, 예시를 교체해도 화면 코드는 변경할 필요가 없다.
;(NB => {
    const ASSETS = 'E:/AI_Project_Library/assets'
    const BOOTH = 'E:/AI_Project_Library/projects/chatbots/PRODUCE_PRISM_PRIORITY/output'
    NB.seed = () => {
        const { params, SIZES } = NB.store
        const scene = (id, folder, name, prompt, presetIds, characterIds, own = {}) => ({ id, folder, name, prompt, presetIds, characterIds, own: params(own) })
        return {
            base: 'masterpiece, very aesthetic, absurdres',
            uc: 'lowres, bad anatomy, bad hands, text, watermark, jpeg artifacts',
            shared: params(), pins: ['settings', 'refs'], count: 1, seed: '',
            sceneId: 'scene-1', folder: `${ASSETS}/nais-output`, view: 'grid', treeRoot: 'drive', collapsed: ['D:'], folders: [],
            presets: [
                { id: 'p-water', folder: '그림체', name: '수채화', prompt: 'watercolor, soft edges, paper texture, pastel colors', uc: '' },
                { id: 'p-cel', folder: '그림체', name: '셀화', prompt: 'anime coloring, cel shading, clean lineart', uc: '3d, realistic' },
                { id: 'p-oil', folder: '그림체', name: '유화', prompt: 'oil painting, thick brush strokes, dramatic lighting', uc: '' },
                { id: 'p-upper', folder: '구도', name: '상반신', prompt: 'upper body, looking at viewer', uc: '' },
                { id: 'p-full', folder: '구도', name: '전신', prompt: 'full body, dynamic angle', uc: 'cropped' },
            ],
            characters: [
                { id: 'c-silver', name: '은발 소녀', prompt: 'girl, silver hair, long hair, blue eyes, white dress', uc: 'hat' },
                { id: 'c-black', name: '단발 소녀', prompt: 'girl, black hair, short hair, red scarf, school uniform', uc: 'long hair' },
                { id: 'c-blonde', name: '트윈테일', prompt: 'girl, blonde hair, twin tails, green eyes, apron', uc: '' },
                { id: 'c-knight', name: '백발 검사', prompt: 'boy, white hair, armor, holding sword, scar on face', uc: 'helmet' },
            ],
            scenes: [
                scene('scene-1', `${ASSETS}/nais-output`, '창가 독서', 'sitting by window, reading book, morning light', ['p-water', 'p-upper'], ['c-silver']),
                scene('scene-2', `${ASSETS}/nais-output`, '카페', 'cafe interior, table, cake, warm lighting, smile', ['p-cel', 'p-upper'], ['c-black', 'c-blonde'], { size: SIZES[1] }),
                scene('scene-3', `${ASSETS}/nais-output`, '옥상', 'school rooftop, wind, cloudy sky', ['p-cel', 'p-full'], ['c-black']),
                scene('scene-4', `${ASSETS}/nais-scenes`, '전장', 'battlefield, dust, dynamic pose', ['p-oil', 'p-full'], ['c-knight'], { size: SIZES[1] }),
                scene('scene-5', `${ASSETS}/nais-scenes`, '결투', 'duel, crossed swords, sparks, night', ['p-cel', 'p-full'], ['c-knight', 'c-black'], { size: SIZES[1] }),
                scene('scene-6', `${ASSETS}/backgrounds`, '절벽 등대', 'no humans, lighthouse on cliff, sunset, calm sea', ['p-water'], [], { size: SIZES[2] }),
                scene('scene-7', `${ASSETS}/backgrounds`, '비 오는 골목', 'no humans, narrow alley, rain, neon signs, reflections, night', ['p-oil'], []),
                scene('scene-8', `${BOOTH}/photobooth-ensemble-2026-10-20`, '네 컷 단체', 'photo booth, peace sign, close together, smile', ['p-cel', 'p-upper'], ['c-silver', 'c-black', 'c-blonde']),
                scene('scene-9', `${BOOTH}/photobooth-ensemble-2026-10-20`, '네 컷 장난', 'photo booth, funny face, leaning in', ['p-cel', 'p-upper'], ['c-black', 'c-blonde']),
                scene('scene-10', `${BOOTH}/photobooth-all-characters-2026-10-18`, '네 컷 독사진', 'photo booth, looking at viewer, wink', ['p-cel', 'p-upper'], ['c-silver']),
                scene('scene-11', 'C:/Users/User/Downloads/이미지', '바다 배경', 'no humans, beach, summer sky, waves', ['p-water'], [], { size: SIZES[1] }),
                scene('scene-12', 'C:/Users/User/OneDrive/图片', '참고 구도', 'from above, sitting on floor, looking up', ['p-upper'], ['c-blonde']),
                scene('scene-13', 'D:/Save/User', '썸네일', 'portrait, simple background, smile', ['p-cel', 'p-upper'], ['c-knight'], { size: SIZES[2] }),
            ],
        }
    }
})(window.NB)
