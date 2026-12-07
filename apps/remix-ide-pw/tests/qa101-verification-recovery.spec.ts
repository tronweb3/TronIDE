import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, ensureSidePanel, useBuiltinCompiler } from './helpers'

test('@gate verification can retry after its code chunk fails to load', async ({ page }, info) => {
  test.setTimeout(120000)
  const chunkRequests: string[] = []
  let nodeRequests = 0
  await page.route(/tron-contract-verifier[^/]*\.js(?:\?|$)/, async route => {
    chunkRequests.push(route.request().url())
    if (chunkRequests.length === 1) return route.abort('failed')
    return route.continue()
  })
  // The RPC is synthetic: this test covers the real shipped lazy loader and
  // public retry entry, not availability of a particular deployed contract.
  await page.route('https://nile.trongrid.io/jsonrpc', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
    nodeRequests++
    const request = route.request().postDataJSON()
    return route.fulfill({ json: { jsonrpc: '2.0', id: request.id, result: '0x' }, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ state: 'attached' })
  const source = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await source.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await source.click()
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 60000 })
  if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
  }
  await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
  await page.locator('[data-id="contractVerificationNetworkSelect"]').selectOption('nile')
  await page.locator('[data-id="contractVerificationAddressInput"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  const check = page.locator('[data-id="contractVerificationCheckStatus"]')
  const status = page.locator('[data-id="contractVerificationStatusResult"]')
  await check.click()
  await expect(status).toHaveAttribute('data-status', 'error')
  const firstError = await status.innerText()
  expect(firstError).toContain('Verification tools could not load. Try again.')
  expect(chunkRequests).toHaveLength(1)
  expect(nodeRequests).toBe(0)
  await check.click()
  await expect(status).not.toHaveAttribute('data-status', 'loading')
  await info.attach('retry-boundary', { body: JSON.stringify({ firstError, retryStatus: await status.innerText(), chunkRequests, nodeRequests }), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath('retry-result.png') })
  expect(chunkRequests).toHaveLength(2)
  expect(nodeRequests).toBe(1)
  await expect(status).toContainText('No contract runtime bytecode was found')
})
