/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, ensureFilePanel, ensureSidePanel, getEditorText, readSavedFile, toolResultSummary } from './helpers'

// The generated metadata read is real; only its asynchronous filesystem reply
// is delayed. Wallet/FullNode at this boundary are entirely synthetic.
import { MOCK_FULLNODE, SUCCESS_TX } from './fixtures/qa100-pending-wallet'
import { ask, cors, GW, setKeyAndGateway, verifyMockToolCapability } from './fixtures/modular-r5-ai'
const source = (n:number) => `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Identity { function value() external pure returns(uint) { return ${n}; } }\n`
async function boot (page:Page) {
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30000 })
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Identity.sol', mimeType: 'text/plain', buffer: Buffer.from(source(101)) })
  await page.locator('[data-id="treeViewLitreeViewItemIdentity.sol"]').click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await expect(page.locator('#versionSelector')).toHaveValue('builtin')
  await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 45000 })
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Identity', { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#runTabView'); await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('Identity')
}
async function deployRead (page:Page) {
  const before = await page.locator('.instance').count()
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(before + 1, { timeout: 20000 })
  const inst = page.locator('.instance').last(); await inst.locator('[data-id="universalDappUiTitleExpander"]').click()
  await inst.getByRole('button', { name: 'value', exact: true }).click()
  await expect(inst.locator('[data-contract-call-result="read"]')).toContainText('uint256:')
  return inst.locator('[data-contract-call-result="read"]').innerText()
}
for (const repeat of [1]) {
  test(`failed compile invalidates deployable old artifact repeat ${repeat}`, { tag: '@gate' }, async ({ page }, info) => {
    await boot(page); expect(await deployRead(page)).toContain('101')
    await page.locator('#input').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('\nINVALID_QA102')
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]'); await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('#compileTabView')).toContainText('ParserError', { timeout: 30000 })
    const compileText = await page.locator('#compileTabView').innerText()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    const deploy = page.getByRole('button', { name: 'Deploy', exact: true }); const offered = await deploy.isVisible().catch(() => false) && await deploy.isEnabled()
    let actual = null; if (offered) actual = await deployRead(page)
    await info.attach('oracle', { body: JSON.stringify({ compileText, source: await getEditorText(page), saved: await readSavedFile(page, 'Identity.sol'), offered, actual }), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath('after.png') })
    expect(actual, 'failed compilation must not silently deploy previous successful source').toBeNull()
    await page.locator('#input').evaluate((el:any, text) => el.editor.session.setValue(text), source(202))
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Identity', { timeout: 45000 })
    await ensureSidePanel(page, 'udapp', '#runTabView')
    expect(await deployRead(page)).toContain('202')
  })
}
test('new workspace with same file path cannot deploy previous workspace artifact', { tag: '@gate' }, async ({ page }, info) => {
  await boot(page); expect(await deployRead(page)).toContain('101')
  await ensureFilePanel(page); await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('qa102-other')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('qa102-other')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Identity.sol', mimeType: 'text/plain', buffer: Buffer.from(source(202)) })
  await page.locator('[data-id="treeViewLitreeViewItemIdentity.sol"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expect(page.locator('.instance'), 'workspace transition still clears previous deployed instances').toHaveCount(0)
  const deploy = page.getByRole('button', { name: 'Deploy', exact: true }); const offered = await deploy.isVisible().catch(() => false) && await deploy.isEnabled()
  let actual = null; if (offered) actual = await deployRead(page)
  await info.attach('oracle', { body: JSON.stringify({ workspace: await page.locator('[data-id="workspacesSelect"]').inputValue(), source: await getEditorText(page), saved: await readSavedFile(page, 'Identity.sol'), offered, actual }), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath('after.png') })
  expect(actual, 'workspace B must not silently deploy A artifact').toBeNull()
})
for (const repeat of [1]) {
  test(`manual deploy cannot move from VM to injected while metadata is pending ${repeat}`, { tag: '@gate' }, async ({ page }, info) => {
    await page.addInitScript(MOCK_FULLNODE)
    await boot(page)
    await ensureSidePanel(page, 'settings', '[data-id="settingsTabGenerateContractMetadata"]')
    const metadataToggle = page.locator('[data-id="settingsTabGenerateContractMetadata"]')
    if (!await metadataToggle.isChecked()) await page.locator('[data-id="settingsTabGenerateContractMetadataLabel"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect.poll(() => readSavedFile(page, 'artifacts/Identity.json'), { timeout: 30000 }).toContain('bytecode')
    await ensureSidePanel(page, 'udapp', '#runTabView')
    expect(await deployRead(page)).toContain('101')
    await page.evaluate(() => {
      const w = window as any; const fs = w.remixFileSystem; const original = fs.readFile.bind(fs)
      w.qa102Metadata = { entered: false, release: null }
      fs.readFile = (path:any, ...args:any[]) => {
        const cb = args.at(-1)
        if (String(path).endsWith('/artifacts/Identity.json') && !w.qa102Metadata.entered) {
          w.qa102Metadata.entered = true
          args[args.length - 1] = (...result:any[]) => { w.qa102Metadata.release = () => cb(...result) }
        }
        return original(path, ...args)
      }
    })
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect.poll(() => page.evaluate(() => !!(window as any).qa102Metadata.release)).toBe(true)
    await page.locator('#selectExEnvOptions').selectOption('injected')
    await expect(page.locator('#selectExEnvOptions')).toHaveValue('injected')
    await expect.poll(() => page.locator('#txorigin option').count()).toBeGreaterThan(0)
    await page.evaluate((id) => { (window as any).__fullNodeStatusFixture.release(id, 'SUCCESS'); (window as any).qa102Metadata.release() }, SUCCESS_TX)
    // Wait for the real continuation to settle; no second user Deploy click.
    await page.waitForTimeout(2200)
    const observed = await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, broadcasts: (window as any).__fullNodeStatusFixture.broadcasts }))
    await info.attach('oracle', { body: JSON.stringify({ before: 'vm-tron', after: await page.locator('#selectExEnvOptions').inputValue(), ...observed, journal: await page.locator('#journal').innerText() }), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath('after.png') })
    expect(observed.signs, 'an intent clicked in VM must not open a wallet signature after context changed').toBe(0)
    expect(observed.broadcasts).toBe(0)
    await expect(page.getByText('Deployment settings changed. Check the current settings and click Deploy again.', { exact: true })).toBeVisible()
    await page.locator('#modal-footer-ok').click()
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
    expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(1)
  })
}
for (const repeat of [1]) {
  test(`AI cannot deploy previous workspace artifact after same-path workspace switch ${repeat}`, { tag: '@gate' }, async ({ page }, info) => {
    await boot(page); expect(await deployRead(page)).toContain('101')
    await ensureFilePanel(page); await page.locator('[data-id="workspaceCreate"]').click()
    await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('qa102-ai-other')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('qa102-ai-other')
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Identity.sol', mimeType: 'text/plain', buffer: Buffer.from(source(202)) })
    await page.locator('[data-id="treeViewLitreeViewItemIdentity.sol"]').click()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    const baseUrl = page.locator('[data-id="aiBaseUrlInput"]')
    if (!await page.locator('.ai-topset-wrapper .ant-collapse-header').isVisible()) await page.getByRole('button', { name: 'Toggle AI Panel', exact: true }).click()
    if (!await baseUrl.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
    await setKeyAndGateway(page)
    await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
    await page.locator('[data-id="aiStreamingToggle"]').uncheck()
    await verifyMockToolCapability(page)
    const results:string[] = []
    await page.route(GW + '/**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const b = route.request().postDataJSON(); const msg = [...(b.messages || [])].reverse().find((m:any) => m.content?.some?.((c:any) => c.type === 'tool_result'))
      const result = msg?.content.find((c:any) => c.type === 'tool_result'); if (result)results.push(toolResultSummary(result.content))
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'qa102-stale', type: 'message', role: 'assistant', model: b.model, content: result ? [{ type: 'text', text: 'QA102-DONE' }] : [{ type: 'tool_use', id: 'qa102-deploy', name: 'deploy_contract', input: { contract_name: 'Identity', args: [] } }], stop_reason: result ? 'end_turn' : 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } }) })
    })
    await ask(page, 'Deploy Identity in the current workspace on JavaScript VM only. Synthetic reliability test.')
    const confirmation = page.locator('.ant-modal-confirm')
    await expect.poll(async () => await confirmation.isVisible() || results.length > 0, { timeout: 30000 }).toBe(true)
    if (await confirmation.isVisible()) await confirmation.locator('.ant-btn-primary').click()
    await expect(page.getByText('QA102-DONE').first()).toBeVisible({ timeout: 45000 })
    let actual = null
    if (await page.locator('.instance').count()) {
      const instance = page.locator('.instance').last(); await instance.locator('[data-id="universalDappUiTitleExpander"]').click(); await instance.getByRole('button', { name: 'value', exact: true }).click(); await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256:'); actual = await instance.locator('[data-contract-call-result="read"]').innerText()
    }
    await info.attach('oracle', { body: JSON.stringify({ results, actual, source: await getEditorText(page), saved: await readSavedFile(page, 'Identity.sol') }), contentType: 'application/json' })
    expect(actual, 'AI must not deploy stale workspace A bytecode while workspace B has never compiled').toBeNull()
  })
}
