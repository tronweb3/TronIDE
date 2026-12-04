// Deployed-product keyboard regression for UI-N01. No AI key, wallet, or
// external write is used. The real bundled compiler produces the diagnostic.
import { test, expect, Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { dismissWelcomeModal, ensureFilePanel, ensureSidePanel, getEditorText, useBuiltinCompiler } from './helpers'

const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Diagnostic { function f() public pure returns(uint) {\nmissing;\nreturn 1; } }'

async function cursor (page: Page) {
  return page.locator('#input').evaluate((el: any) => el.editor.getCursorPosition())
}

async function identity (page: Page) {
  return page.evaluate(async () => ({
    url: location.href,
    version: await fetch('/ver.txt', { cache: 'no-store' }).then(response => response.text()),
    scripts: Array.from(document.scripts).map(script => script.src).filter(Boolean)
  }))
}

for (const activation of ['Enter', 'Space']) {
  test(`UI-N01: compiler diagnostic navigation and Explain support ${activation}`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120_000)
    const errors: string[] = []
    let modelRequests = 0
    page.on('pageerror', error => errors.push(error.message))
    // Isolate the remote catalog only: same-origin solc and result rendering are real.
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route(/\/v1\/messages|\/chat\/completions/, route => { modelRequests++; return route.abort() })
    await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await expect(page.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
    const before = await identity(page)
    await ensureFilePanel(page)
    await page.locator('[data-id="workspaceCreate"]').click()
    await page.locator('#workspaceCreateName').fill('diagnostic-keyboard')
    await page.locator('#wsTemplateSelect').selectOption('empty')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue('diagnostic-keyboard')
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([{ name: 'Probe.sol', mimeType: 'text/plain', buffer: Buffer.from(source) }])
    await page.locator('[data-id="treeViewLitreeViewItemProbe.sol"]').click()
    await expect(page.getByRole('textbox', { name: 'Code editor: Probe.sol', exact: true })).toBeVisible()
    await ensureSidePanel(page, 'solidity', '#compileTabView')
    await useBuiltinCompiler(page)
    const compile = page.locator('[data-id="compilerContainerCompileBtn"]')
    await compile.click()
    const row = page.locator('[data-id="compiledErrors"] .sol').filter({ hasText: 'Undeclared identifier' })
    await expect(row).toHaveCount(1, { timeout: 30_000 })
    const sourceAction = row.locator('[data-id="rendererSource"]')
    const explain = row.getByRole('button', { name: 'Explain this error with AI', exact: true })
    await expect(sourceAction).toHaveAccessibleName(/Undeclared identifier/)
    await expect(sourceAction).toHaveAttribute('type', 'button')
    await expect(explain).toHaveAttribute('type', 'button')
    expect(await row.locator('button button, [role="button"] button').count()).toBe(0)

    // Existing pointer behavior remains a normal control, not an injected diagnostic.
    await sourceAction.click()
    expect(await cursor(page)).toEqual({ row: 3, column: 0 })
    // Reset only the cursor as test preparation; the boundary under test is
    // real Tab focus and native Enter/Space activation, not a private plugin call.
    await page.locator('#input').evaluate((el: any) => el.editor.gotoLine(1, 0))
    await compile.focus()
    const focusPath = []
    for (let index = 0; index < 12; index++) {
      await page.keyboard.press('Tab')
      const focused = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement
        return { tag: element.tagName, dataId: element.getAttribute('data-id') }
      })
      focusPath.push(focused)
      if (focused.dataId === 'rendererSource' || focused.tag === 'TEXTAREA') break
    }
    await expect(sourceAction).toBeFocused()
    await page.keyboard.press(activation === 'Space' ? ' ' : activation)
    expect(await cursor(page)).toEqual({ row: 3, column: 0 })
    expect(await getEditorText(page)).toBe(source)

    // The second action is a sibling native button, not a nested row-button.
    await sourceAction.focus()
    await page.keyboard.press('Tab')
    await expect(explain).toBeFocused()
    await page.keyboard.press(activation === 'Space' ? ' ' : activation)
    const notice = page.locator('[data-id="aiRequestNotice"]')
    await expect(notice).toContainText('add an API key', { timeout: 20_000 })
    const localizedExplain = row.locator('[data-id="rendererExplain"]')
    for (const [locale, label] of [['zh-CN', '使用 AI 解释此错误'], ['zh-TW', '使用 AI 解釋此錯誤'], ['en', 'Explain this error with AI']]) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await expect(localizedExplain).toHaveAccessibleName(label)
      expect(await getEditorText(page)).toBe(source)
    }
    expect(modelRequests).toBe(0)
    expect(errors).toEqual([])
    writeFileSync(info.outputPath('diagnostic-keyboard.json'), JSON.stringify({ activation, before, after: await identity(page), focusPath, sourcePreserved: true, modelRequests, errors, boundary: 'Public file upload -> actual builtin compile -> native keyboard navigation -> real missing-key AI guidance. No model response, wallet or GitHub mocked as successful.' }, null, 2))
    await page.screenshot({ path: info.outputPath('diagnostic-keyboard.png') })
  })
}
