#!/usr/bin/env node
/**
 * Generates deterministic shared binary golden fixtures in tests/fixtures/metadata-golden/
 * consumed by BOTH Rust (`cargo test`) and TypeScript (`vitest`) metadata parser parity suites.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'

const outDir = path.resolve('tests/fixtures/metadata-golden')
await mkdir(outDir, { recursive: true })

// --- CRC32 for PNG chunks ---
const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
}
function crc32(buf) {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.length, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

function textChunk(keyword, text) {
    return pngChunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'utf8')]))
}

function itxtChunk(keyword, text, compressed = false) {
    const payload = compressed ? zlib.deflateSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8')
    return pngChunk('iTXt', Buffer.concat([
        Buffer.from(keyword, 'latin1'),
        Buffer.from([0, compressed ? 1 : 0, 0, 0, 0]),
        payload,
    ]))
}

function ztxtChunk(keyword, text) {
    const compressed = zlib.deflateSync(Buffer.from(text, 'utf8'))
    return pngChunk('zTXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0, 0]), compressed]))
}

function makePng(width, height, colorType, rawPixels, extraChunks = []) {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(width, 0)
    ihdr.writeUInt32BE(height, 4)
    ihdr[8] = 8 // bit depth
    ihdr[9] = colorType // 2 = RGB, 6 = RGBA
    ihdr[10] = 0
    ihdr[11] = 0
    ihdr[12] = 0

    const bpp = colorType === 6 ? 4 : 3
    const stride = width * bpp
    const scanlines = Buffer.alloc(height * (stride + 1))
    for (let y = 0; y < height; y++) {
        scanlines[y * (stride + 1)] = 0 // filter none
        rawPixels.copy(scanlines, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
    }
    const idat = zlib.deflateSync(scanlines)
    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        ...extraChunks,
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ])
}

function solidPixels(width, height, bpp, fill) {
    const buf = Buffer.alloc(width * height * bpp)
    for (let i = 0; i < width * height; i++) {
        for (let c = 0; c < bpp; c++) buf[i * bpp + c] = fill[c]
    }
    return buf
}

function bytesToBits(buf) {
    const bits = []
    for (const byte of buf) {
        for (let b = 7; b >= 0; b--) bits.push((byte >> b) & 1)
    }
    return bits
}

function embedAlphaStealth(width, height, jsonStr, compressed = true) {
    const magic = Buffer.from(compressed ? 'stealth_pngcomp' : 'stealth_pnginfo', 'ascii')
    const data = compressed ? zlib.gzipSync(Buffer.from(jsonStr, 'utf8')) : Buffer.from(jsonStr, 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.length * 8, 0)
    const bits = bytesToBits(Buffer.concat([magic, lenBuf, data]))

    const rgba = solidPixels(width, height, 4, [96, 128, 220, 255])
    let bitIdx = 0
    for (let x = 0; x < width && bitIdx < bits.length; x++) {
        for (let y = 0; y < height && bitIdx < bits.length; y++) {
            const idx = (y * width + x) * 4 + 3
            rgba[idx] = 254 | bits[bitIdx++]
        }
    }
    return rgba
}

function embedRgbStealth(width, height, jsonStr, compressed = true) {
    const magic = Buffer.from(compressed ? 'stealth_rgbcomp' : 'stealth_rgbinfo', 'ascii')
    const data = compressed ? zlib.gzipSync(Buffer.from(jsonStr, 'utf8')) : Buffer.from(jsonStr, 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.length * 8, 0)
    const bits = bytesToBits(Buffer.concat([magic, lenBuf, data]))

    const rgb = solidPixels(width, height, 3, [96, 128, 220])
    let bitIdx = 0
    for (let x = 0; x < width && bitIdx < bits.length; x++) {
        for (let y = 0; y < height && bitIdx < bits.length; y++) {
            const base = (y * width + x) * 3
            for (let c = 0; c < 3 && bitIdx < bits.length; c++) {
                rgb[base + c] = (rgb[base + c] & 0xfe) | bits[bitIdx++]
            }
        }
    }
    return rgb
}

// Build minimal valid TIFF EXIF block (Little Endian) with Orientation + ImageDescription + UserComment
function makeExifTiff({ orientation = 1, imageDescription = null, userComment = null }) {
    const entries = []
    // IFD0 tags: 0x010e ImageDescription (ASCII), 0x0112 Orientation (SHORT), 0x8769 ExifIFD (LONG)
    const dataBlobs = []
    let nextDataOffset = 8 + 2 + (imageDescription ? 12 : 0) + 12 + (userComment ? 12 : 0) + 4

    const addAscii = (tag, str) => {
        const bytes = Buffer.concat([Buffer.from(str, 'utf8'), Buffer.from([0])])
        const entry = Buffer.alloc(12)
        entry.writeUInt16LE(tag, 0)
        entry.writeUInt16LE(2, 2) // ASCII
        entry.writeUInt32LE(bytes.length, 4)
        if (bytes.length <= 4) {
            bytes.copy(entry, 8)
        } else {
            entry.writeUInt32LE(nextDataOffset, 8)
            dataBlobs.push(bytes)
            nextDataOffset += bytes.length
        }
        entries.push(entry)
    }

    if (imageDescription) addAscii(0x010e, imageDescription)

    // Orientation (0x0112)
    const orientEntry = Buffer.alloc(12)
    orientEntry.writeUInt16LE(0x0112, 0)
    orientEntry.writeUInt16LE(3, 2) // SHORT
    orientEntry.writeUInt32LE(1, 4)
    orientEntry.writeUInt16LE(orientation, 8)
    entries.push(orientEntry)

    let exifSubIfd = Buffer.alloc(0)
    if (userComment) {
        const exifIfdEntry = Buffer.alloc(12)
        exifIfdEntry.writeUInt16LE(0x8769, 0)
        exifIfdEntry.writeUInt16LE(4, 2) // LONG
        exifIfdEntry.writeUInt32LE(1, 4)
        exifIfdEntry.writeUInt32LE(nextDataOffset, 8)
        entries.push(exifIfdEntry)

        const payload = Buffer.concat([Buffer.from('ASCII\0\0\0', 'ascii'), Buffer.from(userComment, 'utf8')])
        const subHeader = Buffer.alloc(2)
        subHeader.writeUInt16LE(1, 0)
        const ucEntry = Buffer.alloc(12)
        ucEntry.writeUInt16LE(0x9286, 0) // UserComment
        ucEntry.writeUInt16LE(7, 2) // UNDEFINED
        ucEntry.writeUInt32LE(payload.length, 4)
        const ucDataOffset = nextDataOffset + 2 + 12 + 4
        ucEntry.writeUInt32LE(ucDataOffset, 8)
        const subNext = Buffer.alloc(4)
        exifSubIfd = Buffer.concat([subHeader, ucEntry, subNext, payload])
    }

    const header = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00])
    const countBuf = Buffer.alloc(2)
    countBuf.writeUInt16LE(entries.length, 0)
    const nextIfd = Buffer.alloc(4)
    return Buffer.concat([header, countBuf, ...entries, nextIfd, ...dataBlobs, exifSubIfd])
}

function makeWebpWithExif(exifTiff) {
    // Minimal valid 2x2 lossless VP8L bitstream (constant color) inside VP8X + VP8L + EXIF RIFF container
    // Standard 1x1 transparent/opaque VP8L payload (14 bytes)
    const vp8lData = Buffer.from([
        0x2f, 0x00, 0x00, 0x00, 0x00, 0x88, 0x88, 0x08, 0x00, 0x00, 0x00, 0x00,
    ])
    const vp8xData = Buffer.alloc(10)
    vp8xData[0] = 0x08 // EXIF flag (bit 3)
    // width-1 = 0, height-1 = 0 (1x1)
    const makeChunk = (fourcc, payload) => {
        const hdr = Buffer.alloc(8)
        hdr.write(fourcc, 0, 4, 'ascii')
        hdr.writeUInt32LE(payload.length, 4)
        const pad = payload.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0)
        return Buffer.concat([hdr, payload, pad])
    }
    const body = Buffer.concat([
        Buffer.from('WEBP', 'ascii'),
        makeChunk('VP8X', vp8xData),
        makeChunk('VP8L', vp8lData),
        makeChunk('EXIF', exifTiff),
    ])
    const riff = Buffer.alloc(8)
    riff.write('RIFF', 0, 4, 'ascii')
    riff.writeUInt32LE(body.length, 4)
    return Buffer.concat([riff, body])
}

function makeJpegWithExif(exifTiff, comText = null) {
    // Minimal valid 1x1 baseline JPEG (from standard tiny JPEG), with APP1 EXIF + optional COM injected after SOI
    const tinyJpeg = Buffer.from(
        '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
        'base64',
    )
    const soi = tinyJpeg.subarray(0, 2)
    const rest = tinyJpeg.subarray(2)

    const app1Payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), exifTiff])
    const app1Hdr = Buffer.alloc(4)
    app1Hdr[0] = 0xff
    app1Hdr[1] = 0xe1
    app1Hdr.writeUInt16BE(app1Payload.length + 2, 2)

    const parts = [soi, app1Hdr, app1Payload]
    if (comText) {
        const comBytes = Buffer.from(comText, 'utf8')
        const comHdr = Buffer.alloc(4)
        comHdr[0] = 0xff
        comHdr[1] = 0xfe
        comHdr.writeUInt16BE(comBytes.length + 2, 2)
        parts.push(comHdr, comBytes)
    }
    parts.push(rest)
    return Buffer.concat(parts)
}

// --- Build all 12 golden fixtures ---
const manifest = []

// 1. NovelAI V5 tEXt full payload (with coords, i2i, vibe, transparent flag)
{
    const comment = {
        prompt: '1girl, solo, blue hair, cobalt studio lighting, masterpiece',
        uc: 'lowres, bad anatomy, bad hands',
        steps: 28,
        scale: 5.5,
        cfg_rescale: 0.25,
        seed: 42424242,
        sampler: 'k_euler_ancestral',
        noise_schedule: 'karras',
        width: 832,
        height: 1216,
        ucPreset: 0,
        qualityToggle: true,
        skip_cfg_above_sigma: 19,
        strength: 0.65,
        noise: 0.15,
        reference_strength_multiple: [0.6],
        reference_information_extracted_multiple: [1.0],
        v4_prompt: {
            use_coords: true,
            use_order: true,
            caption: {
                base_caption: '1girl, solo, blue hair, cobalt studio lighting, masterpiece',
                char_captions: [
                    { char_caption: 'girl, silver earrings, smiling', centers: [{ x: 0.3, y: 0.5 }] },
                ],
            },
        },
        v4_negative_prompt: {
            caption: {
                base_caption: 'lowres, bad anatomy, bad hands',
                char_captions: [
                    { char_caption: 'frown, closed eyes', centers: [{ x: 0.3, y: 0.5 }] },
                ],
            },
        },
    }
    const buf = makePng(8, 8, 2, solidPixels(8, 8, 3, [40, 80, 200]), [
        textChunk('Software', 'NovelAI'),
        textChunk('Source', 'NovelAI Diffusion V4.5 4BDE2A90'),
        textChunk('Comment', JSON.stringify(comment)),
    ])
    await writeFile(path.join(outDir, '01-novelai-text-v45.png'), buf)
    manifest.push({
        file: '01-novelai-text-v45.png',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 42424242,
            steps: 28,
            cfgScale: 5.5,
            sampler: 'k_euler_ancestral',
            scheduler: 'karras',
            width: 832,
            height: 1216,
            useCoords: true,
            characterCount: 1,
            strength: 0.65,
            noise: 0.15,
            hasVibeTransfer: true,
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 2. PNG iTXt (UTF-8)
{
    const comment = {
        prompt: '1girl, 나하린, school uniform, classroom',
        uc: 'lowres, blurry',
        steps: 23,
        scale: 5,
        seed: 1002003,
        sampler: 'k_euler',
        width: 832,
        height: 1216,
    }
    const buf = makePng(8, 8, 2, solidPixels(8, 8, 3, [60, 100, 180]), [
        itxtChunk('Source', 'NovelAI Diffusion V5 Curated'),
        itxtChunk('Comment', JSON.stringify(comment), false),
    ])
    await writeFile(path.join(outDir, '02-novelai-itxt.png'), buf)
    manifest.push({
        file: '02-novelai-itxt.png',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 1002003,
            steps: 23,
            width: 832,
            height: 1216,
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 3. PNG zTXt (zlib compressed)
{
    const comment = {
        prompt: '1girl, cyberpunk jacket, rain, neon lights',
        uc: 'bad anatomy, watermark',
        steps: 28,
        scale: 6,
        seed: 77788899,
        sampler: 'k_dpmpp_2s_ancestral',
        width: 1024,
        height: 1024,
    }
    const buf = makePng(8, 8, 2, solidPixels(8, 8, 3, [30, 50, 120]), [
        ztxtChunk('Source', 'NovelAI Diffusion V4.5 Full'),
        ztxtChunk('Comment', JSON.stringify(comment)),
    ])
    await writeFile(path.join(outDir, '03-novelai-ztxt.png'), buf)
    manifest.push({
        file: '03-novelai-ztxt.png',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 77788899,
            steps: 28,
            width: 1024,
            height: 1024,
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 4. Alpha LSB stealth (stealth_pngcomp, alpha strictly 254/255 -> hasRealAlpha MUST be false!)
{
    const comment = {
        prompt: '1girl, stealth alpha test, starlight sky',
        uc: 'lowres, worst quality',
        steps: 28,
        scale: 5,
        seed: 31415926,
        sampler: 'k_euler_ancestral',
        width: 832,
        height: 1216,
    }
    const stealthWrapper = JSON.stringify({
        Comment: JSON.stringify(comment),
        Source: 'NovelAI Diffusion V4.5 Curated',
        Software: 'NovelAI',
    })
    const rgba = embedAlphaStealth(64, 64, stealthWrapper, true)
    const buf = makePng(64, 64, 6, rgba, [])
    await writeFile(path.join(outDir, '04-stealth-alpha-comp.png'), buf)
    manifest.push({
        file: '04-stealth-alpha-comp.png',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 31415926,
            steps: 28,
            source: 'stealth_alpha',
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 5. RGB LSB stealth (stealth_rgbcomp, color_type=2)
{
    const comment = {
        prompt: '1boy, stealth rgb test, sunset rooftop',
        uc: 'bad hands, blurry',
        steps: 24,
        scale: 5.5,
        seed: 27182818,
        sampler: 'k_euler',
        width: 1216,
        height: 832,
    }
    const stealthWrapper = JSON.stringify({
        Comment: JSON.stringify(comment),
        Source: 'NovelAI Diffusion V5 Full',
        Software: 'NovelAI',
    })
    const rgb = embedRgbStealth(64, 64, stealthWrapper, true)
    const buf = makePng(64, 64, 2, rgb, [])
    await writeFile(path.join(outDir, '05-stealth-rgb-comp.png'), buf)
    manifest.push({
        file: '05-stealth-rgb-comp.png',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 27182818,
            steps: 24,
            source: 'stealth_rgb',
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 6. Genuine transparent PNG (alpha = 0 border + opaque center)
{
    const rgba = solidPixels(16, 16, 4, [80, 140, 255, 255])
    for (let x = 0; x < 16; x++) {
        rgba[x * 4 + 3] = 0 // top row fully transparent
    }
    const comment = {
        prompt: '1girl, chibi sticker, transparent background',
        uc: 'background',
        steps: 28,
        scale: 5,
        seed: 5550001,
        width: 832,
        height: 1216,
    }
    const buf = makePng(16, 16, 6, rgba, [
        textChunk('Source', 'NovelAI Diffusion V5 Full'),
        textChunk('Comment', JSON.stringify(comment)),
    ])
    await writeFile(path.join(outDir, '06-transparent-png.png'), buf)
    manifest.push({
        file: '06-transparent-png.png',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 5550001,
            hasRealAlpha: true,
            exifOrientation: 1,
        },
    })
}

// 7. NAIS3 (tEXt:nais3-params Base64 UTF-8 JSON + Comment)
{
    const nais3 = {
        version: 1,
        promptParts: {
            base: 'masterpiece, best quality',
            additional: '1girl, solo, silver hair',
            detail: 'soft lighting, bokeh',
            negative: 'lowres, bad hands',
        },
    }
    const comment = {
        prompt: 'masterpiece, best quality, 1girl, solo, silver hair, soft lighting, bokeh',
        uc: 'lowres, bad hands',
        steps: 28,
        scale: 5,
        seed: 9090909,
        width: 832,
        height: 1216,
    }
    const buf = makePng(8, 8, 2, solidPixels(8, 8, 3, [120, 120, 200]), [
        textChunk('nais3-params', Buffer.from(JSON.stringify(nais3), 'utf8').toString('base64')),
        textChunk('Source', 'NovelAI Diffusion V4.5 Full'),
        textChunk('Comment', JSON.stringify(comment)),
    ])
    await writeFile(path.join(outDir, '07-nais3-params.png'), buf)
    manifest.push({
        file: '07-nais3-params.png',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 9090909,
            promptPartsBase: 'masterpiece, best quality',
            promptPartsAdditional: '1girl, solo, silver hair',
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 8. NAIA 2.0 / ComfyUI (naia_generation_params + prompt graph)
{
    const naiaParams = {
        input: '1girl, idol stage, twintails, spotlight',
        negative_prompt: 'lowres, extra fingers',
        model: 'nai-diffusion-4-5-full',
        steps: 28,
        cfg_scale: 5.0,
        seed: 6543210,
        sampler: 'k_euler_ancestral',
        scheduler: 'native',
        width: 832,
        height: 1216,
    }
    const buf = makePng(8, 8, 2, solidPixels(8, 8, 3, [200, 100, 160]), [
        textChunk('Software', 'NAIA2 ComfyUI'),
        textChunk('naia_generation_params', JSON.stringify(naiaParams)),
    ])
    await writeFile(path.join(outDir, '08-naia-comfyui.png'), buf)
    manifest.push({
        file: '08-naia-comfyui.png',
        expected: {
            parsed: true,
            prompt: naiaParams.input,
            negativePrompt: naiaParams.negative_prompt,
            seed: 6543210,
            steps: 28,
            width: 832,
            height: 1216,
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 9. WebP with EXIF NovelAI metadata
{
    const comment = {
        prompt: '1girl, autumn park, maple leaves, warm light',
        uc: 'lowres, bad anatomy',
        steps: 28,
        scale: 5,
        seed: 88811122,
        sampler: 'k_euler_ancestral',
        width: 832,
        height: 1216,
    }
    const wrapper = JSON.stringify({
        Comment: JSON.stringify(comment),
        Source: 'NovelAI Diffusion V4.5 Full',
        Software: 'NovelAI',
    })
    const exif = makeExifTiff({ orientation: 1, userComment: wrapper })
    const webp = makeWebpWithExif(exif)
    await writeFile(path.join(outDir, '09-novelai-webp-exif.webp'), webp)
    manifest.push({
        file: '09-novelai-webp-exif.webp',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 88811122,
            steps: 28,
            width: 832,
            height: 1216,
            exifOrientation: 1,
        },
    })
}

// 10. JPEG with EXIF Orientation=6 + UserComment NovelAI JSON
{
    const comment = {
        prompt: '1girl, portrait photo, cafe window, coffee',
        uc: 'lowres, watermark',
        steps: 25,
        scale: 5.5,
        seed: 12345678,
        sampler: 'k_euler',
        width: 832,
        height: 1216,
    }
    const wrapper = JSON.stringify({
        Comment: JSON.stringify(comment),
        Source: 'NovelAI Diffusion V5 Curated',
        Software: 'NovelAI',
    })
    const exif = makeExifTiff({ orientation: 6, userComment: wrapper })
    const jpg = makeJpegWithExif(exif)
    await writeFile(path.join(outDir, '10-novelai-jpeg-exif.jpg'), jpg)
    manifest.push({
        file: '10-novelai-jpeg-exif.jpg',
        expected: {
            parsed: true,
            prompt: comment.prompt,
            negativePrompt: comment.uc,
            seed: 12345678,
            steps: 25,
            width: 832,
            height: 1216,
            exifOrientation: 6,
        },
    })
}

// 11. Non-NovelAI PNG (Clip Studio)
{
    const buf = makePng(8, 8, 2, solidPixels(8, 8, 3, [255, 255, 255]), [
        textChunk('Software', 'Celsys Studio Tool'),
    ])
    await writeFile(path.join(outDir, '11-non-novelai-clip.png'), buf)
    manifest.push({
        file: '11-non-novelai-clip.png',
        expected: {
            parsed: false,
            hasRealAlpha: false,
            exifOrientation: 1,
        },
    })
}

// 12. Corrupt truncated PNG
{
    const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
    await writeFile(path.join(outDir, '12-corrupt.png'), buf)
    manifest.push({
        file: '12-corrupt.png',
        expected: {
            parsed: false,
            corrupt: true,
        },
    })
}

await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
console.log(`Generated ${manifest.length} golden metadata fixtures in ${outDir}`)
