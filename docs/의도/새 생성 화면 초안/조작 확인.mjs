// 초안을 화면 없는 브라우저로 열어 동작을 차례로 실행하고, 조건이 맞는지와 콘솔 오류가 없는지를 낸다.
// 초안은 테스트 코드가 없는 시제품이라, 고친 뒤 키보드·마우스 조작이 끝까지 되는지 이 스크립트로 확인한다.
// Playwright는 ADE의 것을 빌려 쓴다(화면 캡처 스킬과 같은 방식). 실패한 동작이나 오류가 있으면 종료 코드 1.
//
// 사용: node "조작 확인.mjs" [--file <html>] [--viewport 1440x1000] --step "<동작>" --step "<동작>" ...
//   click:<선택자>        누른다(Playwright 선택자. 여러 개면 첫 요소)
//   rclick:<선택자>       오른쪽 버튼으로 누른다
//   hover:<선택자>        올려 둔다
//   press:<키>            키를 누른다. Enter, Escape, Alt+v, Control+Enter, Shift+ArrowDown
//   type:<글>             지금 포커스에 글을 친다
//   wait:<ms>             기다린다
//   expect:<식>           페이지에서 계산한 값이 참이어야 한다(NB, document를 쓸 수 있다)
//   eval:<식>             페이지에서 계산한 값을 찍는다
//   shot:<파일>           화면을 저장한다
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const PLAYWRIGHT = 'E:/AI_Project_Library/projects/CodexNext/ADE/node_modules/playwright/index.mjs'
const args = process.argv.slice(2)
const options = { file: path.join(import.meta.dirname, '옆 시트 초안.html'), viewport: '1440x1000', steps: [] }
for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]]
    if (flag === '--step') options.steps.push(value)
    else if (flag === '--file' || flag === '--viewport') options[flag.slice(2)] = value
    else { console.error(`모르는 인자: ${flag}`); process.exit(1) }
}

const { chromium } = await import(pathToFileURL(PLAYWRIGHT).href)
const [width, height] = options.viewport.split('x').map(Number)
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width, height } })
const errors = []
page.on('pageerror', error => errors.push(`페이지 오류: ${error.message}`))
page.on('console', message => { if (message.type() === 'error') errors.push(`콘솔 오류: ${message.text()}`) })

let failed = 0
try {
    await page.goto(pathToFileURL(path.resolve(options.file)).href)
    await page.waitForTimeout(400)
    for (const [index, step] of options.steps.entries()) {
        const cut = step.indexOf(':')
        const [name, value] = cut < 0 ? [step, ''] : [step.slice(0, cut), step.slice(cut + 1)]
        let note = ''
        try {
            if (name === 'click') await page.locator(value).first().click({ timeout: 3000 })
            else if (name === 'rclick') await page.locator(value).first().click({ button: 'right', timeout: 3000 })
            else if (name === 'hover') await page.locator(value).first().hover({ timeout: 3000 })
            else if (name === 'press') await page.keyboard.press(value)
            else if (name === 'type') await page.keyboard.type(value)
            else if (name === 'wait') await page.waitForTimeout(Number(value))
            else if (name === 'shot') await page.screenshot({ path: value })
            else if (name === 'eval') note = ` → ${JSON.stringify(await page.evaluate(value))}`
            else if (name === 'expect') { const result = await page.evaluate(value); if (!result) throw new Error(`거짓(${JSON.stringify(result)})`) }
            else throw new Error('모르는 동작')
            if (name !== 'wait' && name !== 'eval' && name !== 'expect' && name !== 'shot') await page.waitForTimeout(120)
            console.log(`${String(index + 1).padStart(2)} 통과  ${step}${note}`)
        } catch (error) {
            failed += 1
            console.log(`${String(index + 1).padStart(2)} 실패  ${step}  — ${String(error.message).split('\n')[0]}`)
        }
    }
} finally {
    await browser.close()
}
for (const error of errors) console.log(error)
console.log(`동작 ${options.steps.length}개 가운데 실패 ${failed}개 · 콘솔과 페이지 오류 ${errors.length}개`)
process.exit(failed || errors.length ? 1 : 0)
