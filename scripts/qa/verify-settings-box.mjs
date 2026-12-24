#!/usr/bin/env node
/**
 * Drives the settings box of the scene editor with real keys in Chromium: enter with Alt+M, reach every
 * control with the arrows, apply with Enter and Space, and come back with Escape. Uses the mock backend.
 * Pass --url to reuse a running dev server; otherwise one is started and stopped here.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const urlFlag = process.argv.indexOf('--url')
const server = urlFlag < 0 ? await createServer({ root, server: { port: 0, host: '127.0.0.1', strictPort: false } }) : null
await server?.listen()
const base = server ? server.resolvedUrls.local[0] : process.argv[urlFlag + 1]
const browser = await chromium.launch()

const readBox = page => page.evaluate(() => {
    const box = document.querySelector('[data-settings-box]')
    const stops = [...(box?.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled])') ?? [])]
        .filter(element => element.getClientRects().length > 0)
    const active = document.activeElement
    return {
        mode: box?.dataset.settingsBox,
        index: stops.indexOf(active),
        count: stops.length,
        label: active.getAttribute('aria-label') ?? active.innerText,
        values: stops.map(stop => stop.getAttribute('aria-checked') ?? stop.getAttribute('aria-pressed')
            ?? (stop.type === 'checkbox' ? stop.checked : stop.value || stop.innerText)).join('|'),
    }
})

async function moveTo(page, label) {
    await page.keyboard.press('Home')
    for (let press = 0; press < 60; press += 1) {
        const box = await readBox(page)
        if (box.label === label) return
        await page.keyboard.press('ArrowRight')
    }
    assert.fail(`방향키로 '${label}'에 닿지 못함`)
}

async function verify(width, height) {
    const page = await (await browser.newContext({ viewport: { width, height } })).newPage()
    page.setDefaultTimeout(10_000)
    const press = key => page.keyboard.press(key)
    const dock = page.locator('.nb-dock[data-open="true"]')
    const radio = (group, index) => page.locator(`[aria-label="${group}"] [role=radio]`).nth(index)
    await page.goto(new URL('/?backend=mock', base).href)
    // SSOT-3: every launch opens the Launch Center Wiki in the center stage first; switch to '씬' to open a Scene card.
    await page.locator('[data-block="wiki"]').waitFor()
    await page.locator('[data-block="wiki"] [aria-label="가운데 보기"] [role="radio"]').filter({ hasText: '씬' }).click()
    await page.locator('.nb-scene-card').first().click({ position: { x: 60, y: 70 } })
    const prompt = page.locator('.nb-dock textarea[data-flow-seg]').first()

    for (const step of [1, 2, 4, 5]) {
        await press(`Alt+Digit${step}`)
        await page.locator(`[data-step-body="${step}"] [data-settings-box]`).waitFor()
        await press('Alt+KeyM')
        await page.locator('[data-settings-box="move"]').waitFor()
        const start = await readBox(page)
        assert.equal(start.index, 0, `${step}단계: 첫 컨트롤에서 시작`)
        const reached = new Set([0])
        for (let count = 0; count < start.count; count += 1) {
            await press('ArrowRight')
            const { index } = await readBox(page)
            assert.ok(index >= 0, `${step}단계: 포커스가 상자 안에 머묾`)
            reached.add(index)
        }
        assert.equal(reached.size, start.count, `${step}단계: → 로 모든 컨트롤에 닿음`)
        await press('ArrowUp')
        await press('ArrowDown')
        const end = await readBox(page)
        assert.equal(end.values, start.values, `${step}단계: 이동만으로 값이 바뀌지 않음`)
        assert.equal(end.mode, 'move')
        await press('Escape')
        assert.equal((await readBox(page)).mode, 'off')
        assert.ok(await dock.isVisible(), 'Esc가 도크를 닫지 않음')
    }

    await press('Alt+Digit1')
    await prompt.click()
    await press('Alt+KeyM')
    await moveTo(page, 'Furry')
    await press('Enter')
    assert.equal(await radio('프롬프트 Mode', 1).getAttribute('aria-checked'), 'true', 'Enter로 적용')
    await moveTo(page, 'Anime')
    await press('Space')
    assert.equal(await radio('프롬프트 Mode', 0).getAttribute('aria-checked'), 'true', 'Space로 적용')

    await moveTo(page, '이미지 모델')
    const model = page.locator('[data-testid="editor-model-select"]')
    const before = await model.innerText()
    await press('Enter')
    await page.locator('[role=option][data-highlighted]').waitFor()
    await press('ArrowDown')
    // Radix moves its highlight a tick after the key.
    await page.locator('[role=option][data-highlighted][data-state="unchecked"]').waitFor()
    await press('Enter')
    await page.getByRole('listbox').waitFor({ state: 'detached' })
    await model.filter({ hasNotText: before }).waitFor().catch(() => assert.fail('목록에서 고른 모델이 적용되지 않음'))
    assert.equal((await readBox(page)).label, '이미지 모델', '고른 뒤 같은 자리')

    await press('Escape')
    assert.ok(await prompt.evaluate(element => element === document.activeElement), 'Esc로 쓰던 자리에 복귀')

    if (width > 900) {
        await page.locator('.nb-editor-block').evaluate(element => element.focus())
        await press('Escape')
        assert.ok(await dock.isVisible(), '편집 영역에서 Esc를 눌러도 도크가 남음')
        assert.ok(await page.evaluate(() => Boolean(document.activeElement.closest('.nb-dock'))), 'Esc가 포커스를 도크 밖으로 옮기지 않음')
    }
    await page.context().close()
}

let failed = false
await Promise.all([[1600, 1000], [1366, 768], [1024, 768], [390, 844]].map(async ([width, height]) => {
    try {
        await verify(width, height)
        console.log(`통과 ${width}x${height}`)
    } catch (error) {
        failed = true
        console.error(`실패 ${width}x${height}: ${error.message}`)
    }
}))
await browser.close()
await server?.close()
process.exitCode = failed ? 1 : 0
