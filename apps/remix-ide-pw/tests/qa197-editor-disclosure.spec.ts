import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, blockCompilerSources, useBuiltinCompiler } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'

const disclosures = (requests: any[]) => requests.filter(body => !body.messages?.some((message: any) => /isolated capability check/.test(String(message.content))))
const marker = 'QaEditorPrivateLiteral2026'
const publicSource = 'pragma solidity ^0.8.20;\ncontract Public {\n  // add a public value\n}\n'
const privateSource = 'pragma solidity ^0.8.20;\ncontract Private {\n string constant API_KEY="' + marker + '";\n' + '// ordinary padding\n'.repeat(300) + ' // add a public value\n}\n'
async function setup (page: Page, content: string, compile = false) {
  if (compile) await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  else await blockCompilerSources(page)
  await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(content => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/qa-editor-disclosure'
    if (fs.existsSync(root)) throw Error('Do not overwrite an existing workspace')
    fs.mkdirSync(root); fs.writeFileSync(root + '/Source.sol', content, 'utf8')
  }, content)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption('qa-editor-disclosure')
  await page.locator('[data-id="treeViewLitreeViewItemSource.sol"]').click()
  await expect(page.locator('#input')).toBeVisible()
  if (compile) { await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page) }
  return configureConsentAI(page, [], false, true, false)
}
for (const entry of ['aiInlineRequest', 'aiExplainContract', 'startAutocomplete']) {
  test(`QA197 editor ${entry} refuses private full-file bytes outside the completion window @gate`, async ({ page }, info) => {
    const requests = await setup(page, privateSource)
    await page.evaluate(entry => {
      const editor = (document.getElementById('input') as any).editor
      editor.gotoLine(editor.session.getLength() - 2, 24)
      editor.focus(); editor.execCommand(entry)
    }, entry)
    await expect(page.locator('body')).toContainText('Credential and wallet files are not sent to AI')
    expect(disclosures(requests)).toHaveLength(0)
    await expect(page.locator('.ant-modal-confirm:visible')).toHaveCount(0)
    await info.attach('provider-boundary', { body: JSON.stringify({ entry, requests: disclosures(requests).length, privateMarkerSent: JSON.stringify(requests).includes(marker) }), contentType: 'application/json' })
  })
}
for (const entry of ['aiInlineRequest', 'aiExplainContract', 'startAutocomplete']) {
  test(`QA197 editor ${entry} preserves public-source requests @gate`, async ({ page }) => {
    const requests = await setup(page, publicSource)
    await page.evaluate(entry => {
      const editor = (document.getElementById('input') as any).editor
      editor.gotoLine(3, 24)
      editor.focus(); editor.execCommand(entry)
    }, entry)
    await expect.poll(() => JSON.stringify(disclosures(requests))).toContain('contract Public')
    if (entry === 'aiInlineRequest') await expect.poll(() => page.evaluate(() => (document.getElementById('input') as any).editor.session.getValue())).toContain('QA-RETURNED-DONE')
    else if (entry === 'startAutocomplete') await expect(page.locator('.ace_autocomplete:visible')).toContainText('QA-RETURNED-DONE')
    else await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  })
}
for (const privateFile of [false, true]) {
  test(`QA197 compiler Explain uses consumed source evidence private=${privateFile} @gate`, async ({ page }) => {
    const content = (privateFile ? privateSource : publicSource) + '\ncontract Broken { function broken( }'
    const requests = await setup(page, content, true)
    await ensureSidePanel(page, 'solidity', '#versionSelector')
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    const explain = page.locator('[data-id="rendererExplain"]').first()
    await expect(explain).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('body')).toContainText('ParserError')
    await explain.click()
    if (privateFile) {
      await expect(page.locator('body')).toContainText('Credential and wallet files are not sent to AI')
      expect(disclosures(requests)).toHaveLength(0)
    } else {
      await expect.poll(() => JSON.stringify(disclosures(requests))).toContain('ParserError')
    }
  })
}
