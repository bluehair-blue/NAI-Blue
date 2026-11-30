// 초기 실행 시 사용하는 예시 데이터. 폴더 경로는 이 PC의 폴더 이름을 예시로 사용했다(실제 디스크를 읽지 않는 정적 문자열).
// 실제 앱에서는 영속 스토어에서 불러온 데이터로 대체하며, 예시를 교체해도 화면 코드는 변경할 필요가 없다.
;(NB => {
    const ASSETS = 'E:/AI_Project_Library/assets'
    const BOOTH = 'E:/AI_Project_Library/projects/chatbots/PRODUCE_PRISM_PRIORITY/output'
    // 흉내 어댑터가 폴더의 그림 파일을 지어낼 때 장수를 정해 둔 폴더(페이지 넘김을 보려고 한 폴더는 300장을 넘긴다).
    NB.seedFiles = { [`${ASSETS}/nais-output`]: 336 }
    NB.seed = () => {
        const { params, SIZES, SELF } = NB.store
        const scene = (id, folder, name, prompt, presetIds, characterIds, own = {}, positions = {}) => ({ id, folder, name, prompt, order: [...presetIds, SELF], characterIds, positions, own: params(own) })
        const character = (id, folder, name, prompt, uc = '', order = [SELF], cover = false) =>
            ({ id, folder, name, prompt, uc, order, cover: cover ? NB.backend.picture(prompt) : '' })
        return {
            base: 'masterpiece, very aesthetic, absurdres',
            uc: 'lowres, bad anatomy, bad hands, text, watermark, jpeg artifacts',
            shared: params(), pins: ['settings', 'refs'], count: 1, seed: '',
            sceneId: 'scene-1', folder: `${ASSETS}/nais-output`, view: 'grid', treeRoot: 'drive', collapsed: ['D:'], folders: [],
            wallet: { anlas: 10000, opus: 100 },
            presets: [
                { id: 'p-water', folder: '그림체', name: '수채화', prompt: 'watercolor, soft edges, paper texture, pastel colors', uc: '' },
                { id: 'p-cel', folder: '그림체', name: '셀화', prompt: 'anime coloring, cel shading, clean lineart', uc: '3d, realistic' },
                { id: 'p-oil', folder: '그림체', name: '유화', prompt: 'oil painting, thick brush strokes, dramatic lighting', uc: '' },
                { id: 'p-upper', folder: '구도', name: '상반신', prompt: 'upper body, looking at viewer', uc: '' },
                { id: 'p-full', folder: '구도', name: '전신', prompt: 'full body, dynamic angle', uc: 'cropped' },
                { id: 'p-uniform', folder: '의상', name: '교복', prompt: 'school uniform, pleated skirt, loafers', uc: '' },
                { id: 'p-maid', folder: '의상', name: '메이드복', prompt: 'maid, maid headdress, frilled apron', uc: 'armor' },
            ],
            characters: [
                character('c-silver', '주인공', '은발 소녀', 'girl, silver hair, long hair, blue eyes, white dress', 'hat', [SELF], true),
                character('c-black', '주인공', '단발 소녀', 'girl, black hair, short hair, red scarf', 'long hair', ['p-uniform', SELF], true),
                character('c-blonde', '주인공', '트윈테일', 'girl, blonde hair, twin tails, green eyes', '', [SELF, 'p-maid'], true),
                character('c-knight', '주인공', '백발 검사', 'boy, white hair, armor, holding sword, scar on face', 'helmet', [SELF], true),
                character('c-red', '주인공', '붉은 기사', 'girl, red hair, ponytail, red armor, cape', 'helmet'),
                character('c-pink', '주인공', '분홍 머리', 'girl, pink hair, bob cut, hair ribbon, cardigan', '', [SELF], true),
                character('c-glasses', '조연', '안경 반장', 'girl, brown hair, braid, glasses, school uniform', ''),
                character('c-twin-a', '조연', '쌍둥이 언니', 'girl, light blue hair, side ponytail, hair ornament', ''),
                character('c-twin-b', '조연', '쌍둥이 동생', 'girl, light blue hair, side ponytail, star hair ornament', ''),
                character('c-teacher', '조연', '선생님', 'woman, long black hair, suit, holding book', 'child'),
                character('c-chef', '조연', '카페 주인', 'man, beard, apron, rolled up sleeves', ''),
                character('c-fox', '조연', '여우 소녀', 'girl, fox ears, fox tail, orange hair, kimono', '', [SELF], true),
                character('c-wizard', '조연', '견습 마법사', 'girl, witch hat, purple hair, holding staff, robe', ''),
                character('c-rival', '조연', '라이벌', 'boy, black hair, sharp eyes, school uniform, crossed arms', ''),
                character('c-idol', '조연', '아이돌', 'girl, aqua hair, twintails, idol clothes, microphone', ''),
                character('c-guard', '배경 인물', '경비병', 'man, helmet, spear, chainmail', ''),
                character('c-merchant', '배경 인물', '상인', 'old man, turban, merchant, coins', ''),
                character('c-kid', '배경 인물', '꼬마', 'child, short hair, t-shirt, shorts, smile', ''),
                character('c-cat', '배경 인물', '고양이', 'no humans, cat, black cat, sitting', 'human'),
                character('c-crowd', '배경 인물', '군중', 'crowd, people, background characters, blurry', ''),
            ],
            scenes: [
                scene('scene-1', `${ASSETS}/nais-output`, '창가 독서', 'sitting by window, reading book, morning light', ['p-water', 'p-upper'], ['c-silver']),
                scene('scene-2', `${ASSETS}/nais-output`, '카페', 'cafe interior, table, cake, warm lighting, smile', ['p-cel', 'p-upper'], ['c-black', 'c-blonde'], { size: SIZES[1] }, { 'c-black': 'B3', 'c-blonde': 'D3' }),
                scene('scene-3', `${ASSETS}/nais-output`, '옥상', 'school rooftop, wind, cloudy sky', ['p-cel', 'p-full'], ['c-black']),
                scene('scene-4', `${ASSETS}/nais-scenes`, '전장', 'battlefield, dust, dynamic pose', ['p-oil', 'p-full'], ['c-knight'], { size: SIZES[1] }),
                scene('scene-5', `${ASSETS}/nais-scenes`, '결투', 'duel, crossed swords, sparks, night', ['p-cel', 'p-full'], ['c-knight', 'c-black'], { size: SIZES[1] }, { 'c-knight': 'B3', 'c-black': 'D3' }),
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
