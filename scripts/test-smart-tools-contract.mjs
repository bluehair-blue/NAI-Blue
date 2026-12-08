import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import test from 'node:test'
import { createServer } from 'vite'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const smartToolsPath = '/src/services/smart-tools.ts'

function crc32(bytes) {
    let crc = 0xffffffff
    for (let i = 0; i < bytes.length; i += 1) {
        crc ^= bytes[i]
        for (let b = 0; b < 8; b += 1) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
        }
    }
    return (crc ^ 0xffffffff) >>> 0
}

function makePngChunk(type, data) {
    const typeBytes = Buffer.from(type, 'ascii')
    const dataBuf = Buffer.from(data)
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(dataBuf.length, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, dataBuf])), 0)
    return Buffer.concat([lenBuf, typeBytes, dataBuf, crcBuf])
}

function makeMinimalPngWithTextChunk(secretPrompt) {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    // 1x1 RGB IHDR
    const ihdr = makePngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]))
    const text = makePngChunk('tEXt', Buffer.from(`Comment\0${secretPrompt}`, 'utf8'))
    const idat = makePngChunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]))
    const iend = makePngChunk('IEND', Buffer.alloc(0))
    return Buffer.concat([sig, ihdr, text, idat, iend])
}

function installBrowserRuntimeMocks() {
    const fetchedUrls = []

    globalThis.fetch = async (url) => {
        const urlText = String(url)
        fetchedUrls.push(urlText)

        const bodyBytes = urlText.includes('corrupt')
            ? Buffer.from('not-a-valid-image-at-all')
            : makeMinimalPngWithTextChunk('{"prompt":"SECRET_PROMPT_LEAK","seed":987654}')

        return {
            ok: true,
            status: 200,
            statusText: 'OK',
            blob: async () => new Blob([bodyBytes], { type: 'image/png' }),
            json: async () => ({ url: urlText }),
            text: async () => urlText,
        }
    }

    globalThis.FileReader = class TestFileReader {
        result = null
        onloadend = null
        onerror = null

        readAsDataURL(blob) {
            blob.arrayBuffer()
                .then((buffer) => {
                    const mime = blob.type || 'application/octet-stream'
                    this.result = `data:${mime};base64,${Buffer.from(buffer).toString('base64')}`
                    this.onloadend?.()
                })
                .catch((error) => {
                    this.onerror?.(error)
                })
        }
    }

    globalThis.Image = class TestImage {
        width = 832
        height = 1216
        onload = null
        onerror = null

        set src(value) {
            if (value) queueMicrotask(() => this.onload?.())
        }
    }

    return { fetchedUrls }
}

function smartToolsContractPlugin() {
    return {
        name: 'smart-tools-contract-test',
        enforce: 'pre',
        resolveId(id) {
            const normalizedId = id.replace(/\\/g, '/')
            if (id === '@gradio/client') {
                return '\0smart-tools-test-gradio-client'
            }
            if (
                id === '@/services/novelai-api' ||
                normalizedId.endsWith('/src/services/novelai-api') ||
                normalizedId.endsWith('/src/services/novelai-api.ts')
            ) {
                return '\0smart-tools-test-novelai-api'
            }
            return null
        },
        load(id) {
            if (id === '\0smart-tools-test-gradio-client') {
                return `
                    export const Client = {
                        connect: async (space) => ({
                            predict: async (endpoint, payload) => {
                                const contract = globalThis.__smartToolsContract
                                if (!contract?.predict) {
                                    throw new Error('Missing smart tools contract mock')
                                }
                                contract.calls.push({ space, endpoint, payload })
                                return await contract.predict(space, endpoint, payload)
                            },
                        }),
                    }
                `
            }
            if (id === '\0smart-tools-test-novelai-api') {
                return `
                    export async function augmentImage(...args) {
                        const contract = globalThis.__smartToolsContract
                        if (!contract?.augmentImage) {
                            throw new Error('Unexpected augmentImage call')
                        }
                        contract.naiCalls.push({ kind: 'augment', args })
                        return await contract.augmentImage(...args)
                    }
                    export async function upscaleImage() {
                        throw new Error('NovelAI upscaleImage is outside this contract test')
                    }
                    export async function generateImage() {
                        throw new Error('NovelAI generateImage is outside this contract test')
                    }
                `
            }
            return null
        },
    }
}

async function loadSmartTools() {
    const server = await createServer({
        root: repoRoot,
        configFile: false,
        logLevel: 'silent',
        plugins: [smartToolsContractPlugin()],
        resolve: {
            alias: {
                '@': path.resolve(repoRoot, 'src'),
            },
        },
        server: {
            middlewareMode: true,
            watch: null,
        },
        ssr: {
            noExternal: ['@gradio/client'],
        },
    })

    try {
        const module = await server.ssrLoadModule(smartToolsPath)
        return { server, smartTools: module.smartTools }
    } catch (error) {
        await server.close()
        throw error
    }
}

async function withSmartTools(mocks, run) {
    const runtime = installBrowserRuntimeMocks()
    const calls = []
    const naiCalls = []
    globalThis.__smartToolsContract = { calls, naiCalls, ...mocks }

    const { server, smartTools } = await loadSmartTools()
    try {
        await run({ smartTools, calls, naiCalls, runtime })
    } finally {
        await server.close()
        delete globalThis.__smartToolsContract
    }
}

test('Kaloscope style analysis strips PNG metadata chunks before upload and fails closed on invalid images', async () => {
    await withSmartTools(
        {
            predict: async (space, endpoint, payload) => {
                assert.equal(space, 'DraconicDragon/Kaloscope-artist-style-classifier')
                assert.equal(endpoint, '/predict')
                assert.deepEqual(Object.keys(payload).sort(), ['image', 'model_selection', 'threshold', 'top_k'])
                assert.ok(payload.image instanceof Blob)
                assert.equal(payload.model_selection, 'Kaloscope v2.0 ONNX')
                assert.equal(payload.top_k, 5)
                assert.equal(payload.threshold, 0)

                const uploadedBytes = Buffer.from(await payload.image.arrayBuffer())
                assert.equal(uploadedBytes.includes(Buffer.from('tEXt')), false)
                assert.equal(uploadedBytes.includes(Buffer.from('SECRET_PROMPT_LEAK')), false)
                assert.equal(uploadedBytes.includes(Buffer.from('IHDR')), true)
                assert.equal(uploadedBytes.includes(Buffer.from('IEND')), true)
                return { data: ['artist one, artist two'] }
            },
        },
        async ({ smartTools, calls }) => {
            const tags = await smartTools.analyzeStyle('test://input-style.png', undefined, 1)

            assert.equal(calls.length, 1)
            assert.deepEqual(tags, [
                { label: 'artist:artist one', score: null },
                { label: 'artist:artist two', score: null },
            ])

            // Fail-closed: corrupt / unparseable bytes MUST throw and NEVER upload raw bytes to Kaloscope.
            await assert.rejects(
                smartTools.analyzeStyle('test://corrupt-image.bin', undefined, 1),
                /Kaloscope API 연결 실패/,
            )
            assert.equal(calls.length, 1)
        },
    )
})

test('NovelAI bg-removal returns all 3 labeled outputs (Blend, Masked, Generated) with zero Hugging Face calls', async () => {
    await withSmartTools(
        {
            predict: async () => {
                throw new Error('Hugging Face must NEVER be called for bg-removal')
            },
            augmentImage: async (_token, _img, width, height, reqType) => {
                assert.equal(reqType, 'bg-removal')
                assert.equal(width, 832)
                assert.equal(height, 1216)
                return {
                    success: true,
                    imageData: Buffer.from('masked').toString('base64'),
                    images: [
                        { name: 'image_0.png', base64: Buffer.from('masked').toString('base64') },
                        { name: 'image_1.png', base64: Buffer.from('generated').toString('base64') },
                        { name: 'image_2.png', base64: Buffer.from('blend').toString('base64') },
                    ],
                }
            },
        },
        async ({ smartTools, calls, naiCalls }) => {
            assert.equal('removeBackground' in smartTools, false)
            const outputs = await smartTools.removeBackgroundViaNovelAi(
                `data:image/png;base64,${Buffer.from('src').toString('base64')}`,
                'test-token',
                {
                    activeCredentialsAreOpus: true,
                    costConsent: {
                        schemaVersion: 1,
                        unit: 'anlas',
                        estimatorVersion: 'nai-blue-anlas-v3',
                        pricingBasis: 'all-active-opus',
                        estimatedAnlas: 65,
                        maxAnlas: 65,
                        estimatedAt: '2026-12-05T15:00:00.000Z',
                        approvedAt: '2026-12-05T15:00:00.000Z',
                    },
                },
            )
            assert.equal(calls.length, 0)
            assert.equal(naiCalls.length, 1)
            assert.deepEqual(outputs.map(o => o.label), ['Blend', 'Masked', 'Generated'])
            assert.ok(outputs.every(o => o.dataUrl.startsWith('data:image/png;base64,')))
        },
    )
})

test('NovelAI bg-removal preserves all returned images even when provider returns fewer than 3 entries', async () => {
    await withSmartTools(
        {
            augmentImage: async () => ({
                success: true,
                imageData: Buffer.from('only-one').toString('base64'),
                images: [
                    { name: 'image_0.png', base64: Buffer.from('only-one').toString('base64') },
                    { name: 'image_1.png', base64: Buffer.from('second').toString('base64') },
                ],
            }),
        },
        async ({ smartTools }) => {
            const outputs = await smartTools.removeBackgroundViaNovelAi(
                `data:image/png;base64,${Buffer.from('src').toString('base64')}`,
                'test-token',
                {
                    activeCredentialsAreOpus: true,
                    costConsent: {
                        schemaVersion: 1,
                        unit: 'anlas',
                        estimatorVersion: 'nai-blue-anlas-v3',
                        pricingBasis: 'all-active-opus',
                        estimatedAnlas: 65,
                        maxAnlas: 65,
                        estimatedAt: '2026-12-05T15:00:00.000Z',
                        approvedAt: '2026-12-05T15:00:00.000Z',
                    },
                },
            )
            assert.equal(outputs.length, 2)
            assert.deepEqual(outputs.map(o => o.label), ['결과 1', '결과 2'])
        },
    )
})
