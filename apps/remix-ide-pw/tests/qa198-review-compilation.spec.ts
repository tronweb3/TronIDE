import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, toolResultSummary } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa198-readonly.invalid'
const source = 'pragma solidity ^0.8.0; import "@openzeppelin/contracts/utils/Context.sol"; contract Reviewed is Context {function sender() external view returns(address) {return _msgSender();}}'
const dependency = 'pragma solidity ^0.8.0; abstract contract Context {function _msgSender() internal view virtual returns(address) {return msg.sender;}}'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

async function review (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  await page.locator('[data-id="aiReviewModeToggle"]').check()
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText('Enabled:')
}

async function prepare (page: Page) {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Reviewed.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
  await page.locator('[data-id="treeViewLitreeViewItemReviewed.sol"]').click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
}

async function savedFiles (page: Page) {
  return page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const root = '/.workspaces/default_workspace'
    const result = {}
    const walk = path => {
      for (const name of fs.readdirSync(path)) {
        const file = path + '/' + name
        if (fs.statSync(file).isDirectory()) walk(file)
        else result[file] = String(fs.readFileSync(file, 'utf8'))
      }
    }
    walk(root)
    return result
  })
}

for (const entry of ['compiler', 'editor', 'verification', 'ai']) test(`QA198 Review cold npm import compiles without workspace writes: ${entry}`, { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  let fetches = 0
  await page.route('https://unpkg.com/@openzeppelin/**', route => {
    fetches++
    return route.fulfill({ headers: cors, contentType: 'text/plain', body: dependency })
  })
  await prepare(page)
  const results: string[] = []
  if (entry === 'ai') {
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-key')
    await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
    await page.locator('[data-id="aiStreamingToggle"]').uncheck()
    await verifySyntheticToolCapabilities(page, gateway)
    let turn = 0
    await page.route(gateway + '/**', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const body = route.request().postDataJSON()
      for (const message of body.messages || []) for (const block of Array.isArray(message.content) ? message.content : []) if (block.type === 'tool_result') results.push(toolResultSummary(block.content))
      const content = turn++ === 0 ? [{ type: 'tool_use', id: 'read-only-compile', name: 'compile_contract', input: { path: 'Reviewed.sol' } }] : [{ type: 'text', text: 'QA198-DONE' }]
      return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: turn === 1 ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
    })
  }
  await review(page)
  const before = await savedFiles(page)
  if (entry === 'verification') {
    if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
      await page.locator('#icon-panel div[plugin="pluginManager"]').click()
      await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    }
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationCompileCurrent"]')
    await page.locator('[data-id="contractVerificationCompileCurrent"]').click()
    // Review intentionally disables mutation controls; selected compiled
    // output, not an enabled picker, is the evidence for this read-only build.
    await expect(page.locator('[data-id="contractVerificationContractSelect"] option:checked')).toContainText('Reviewed', { timeout: 30000 })
  } else if (entry === 'ai') {
    await page.locator('.textarea-wrapper textarea').fill('Compile Reviewed.sol using compile_contract only. Do not modify files.')
    await page.locator('[data-id="aiSendButton"]').click()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA198-DONE', { timeout: 30000 })
    expect(results.join('\n')).toContain('Compilation SUCCEEDED')
  } else {
    await page.locator(`[data-id="${entry === 'editor' ? 'tabProxyCompileCurrent' : 'compilerContainerCompileBtn'}"]`).click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Reviewed', { timeout: 30000 })
  }
  expect(fetches).toBeGreaterThan(0)
  expect(await savedFiles(page)).toEqual(before)
})

test('QA198 Review editable copy preserves Unicode, spaces and punctuation paths', { tag: '@gate' }, async ({ page }) => {
  await prepare(page)
  const fixtures = { 'My Token.sol': 'pragma solidity ^0.8.0; contract Space {}', '合约.sol': 'pragma solidity ^0.8.0; contract Unicode {}', 'Token (1).sol': 'pragma solidity ^0.8.0; contract Brackets {}', 'lib/@openzeppelin/Local.sol': 'pragma solidity ^0.8.0; library Local {}', 'docs/README#qa.md': 'public QA documentation' }
  await page.evaluate(files => {
    const fs = (window as any).remixFileSystem
    const root = '/.workspaces/default_workspace'
    for (const [path, content] of Object.entries(files)) {
      const parts = path.split('/'); parts.pop(); let parent = root
      for (const part of parts) { parent += '/' + part; if (!fs.existsSync(parent)) fs.mkdirSync(parent) }
      fs.writeFileSync(root + '/' + path, content)
    }
  }, fixtures)
  await review(page)
  page.on('dialog', dialog => dialog.accept(dialog.type() === 'prompt' ? 'review' : undefined))
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click()
  const workspace = page.locator('[data-id="workspacesSelect"]')
  await expect(workspace).toHaveValue(/^review-copy-[a-f0-9]{32}$/)
  const name = await workspace.inputValue()
  const copied = await page.evaluate(({ files, name }) => Object.fromEntries(Object.keys(files).map(path => [path, String((window as any).remixFileSystem.readFileSync('/.workspaces/' + name + '/' + path, 'utf8'))])), { files: fixtures, name })
  expect(copied).toEqual(fixtures)
})

test('QA198 Review Save and reload succeeds without a current file or unsaved edits', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  await review(page)
  await page.locator('[data-id="headerWalletConnect"]').click()
  const reload = page.locator('[data-id="headerWalletReload"]')
  await expect(reload).toBeVisible()
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), reload.click()])
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeAttached()
})

for (const locale of ['zh-CN', 'zh-TW']) test(`QA198 dirty Review compile shows a nonempty localized reason: ${locale}`, { tag: '@gate' }, async ({ page }) => {
  await prepare(page)
  // Inject an isolated retained Review draft through Ace's actual change
  // event. This fault fixture tests the saved-byte check, not keyboard access.
  await review(page)
  await page.evaluate(() => {
    const editor = (document.getElementById('input') as any).editor
    editor.session.setValue(editor.getValue() + '\n// unsaved review draft')
  })
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
  await page.locator('[data-id="tabProxyCompileCurrent"]').click()
  const modal = page.locator('[data-id="modalDialogContainer"]')
  await expect(modal).toContainText(locale === 'zh-CN' ? '只读审查模式下无法保存文件' : '唯讀審查模式下無法儲存檔案')
  expect((await savedFiles(page))['/.workspaces/default_workspace/Reviewed.sol']).toBe(source)
})
