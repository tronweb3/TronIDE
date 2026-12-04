import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'

test('Deploy remains the primary flow and module toggles have distinct names', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const deploy = page.locator('[data-id="contractDropdownContainer"]')
  expect(await deploy.evaluate(el => Boolean(el.compareDocumentPosition(document.querySelector('[data-id="dappWorkbenchCard"]')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
  const toggles = page.locator('#runTabView button[data-id$="CardToggle"]')
  expect(await toggles.count()).toBeGreaterThanOrEqual(8)
  const names: string[] = []
  for (let i = 0; i < await toggles.count(); i++) {
    const toggle = toggles.nth(i)
    const name = await toggle.getAttribute('aria-labelledby')
    expect(name).toBeTruthy()
    const label = await toggle.evaluate(el => (el.getAttribute('aria-labelledby') || '').split(' ').map(id => document.getElementById(id)?.textContent).join(' '))
    expect(label.replace('Expand or collapse', '').trim().length).toBeGreaterThan(0)
    names.push(label)
  }
  expect(new Set(names).size).toBe(names.length)
})

test('DApp uses a later deployment only by explicit action and rejects another workspace or VM', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  const address = page.locator('[data-id="dappAddress"]')
  const name = page.locator('[data-id="dappContractName"]')
  await address.fill('keep-my-edits')
  await page.evaluate(workspace => {
    (window as any).__tronideLastDeployment = { workspace, networkId: 'nile', contractAddress: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', contractName: 'LaterDeployment' }
    window.dispatchEvent(new CustomEvent('tronideDeploymentCompleted', { detail: (window as any).__tronideLastDeployment }))
  }, workspace)
  await expect(address).toHaveValue('keep-my-edits')
  await page.locator('[data-id="dappUseLatestDeployment"]').click()
  await expect(address).toHaveValue('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await expect(name).toHaveValue('LaterDeployment')
  await expect(page.locator('[data-id="dappNetwork"]')).toHaveValue('nile')
  for (const invalid of [{ workspace: 'other', networkId: 'nile' }, { workspace, networkId: 'vm' }]) {
    await page.evaluate(invalid => { Object.assign((window as any).__tronideLastDeployment, invalid, { contractName: 'Wrong' }) }, invalid)
    await page.locator('[data-id="dappUseLatestDeployment"]').click()
    await expect(name).toHaveValue('LaterDeployment')
    await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Deploy a contract in this workspace')
  }
})

test('Verification history labels workspace origin and retains legacy entries in all-workspace view', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
  await page.evaluate(workspace => localStorage.setItem('tronide.contractVerification.tasks.v1', JSON.stringify([
    { workspace, contractName: 'CurrentFixture', status: 'verified', network: 'nile', updatedAt: 1 },
    { workspace: 'another-workspace', contractName: 'OtherFixture', status: 'failed', network: 'nile', updatedAt: 2 },
    { contractName: 'LegacyFixture', status: 'unknown', network: 'nile', updatedAt: 3 }
  ])), workspace)
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
  await page.locator('#icon-panel div[plugin="contractVerification"]').click()
  const history = page.locator('[data-id="contractVerificationTaskHistory"]')
  await expect(history).toContainText('Unknown workspace')
  await expect(history).toContainText('another-workspace')
  await history.getByRole('checkbox', { name: 'Current workspace only' }).check()
  await expect(history).toContainText('CurrentFixture')
  await expect(history).not.toContainText('OtherFixture')
  await expect(history).not.toContainText('LegacyFixture')
  await history.getByRole('checkbox').uncheck()
  await expect(history).toContainText('LegacyFixture')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.contractVerification.tasks.v1')!).length)).toBe(3)
})

test('Search excludes generated artifacts by default but keeps its existing editable filter', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await expect(page.locator('[data-id="globalSearchExclude"]')).toHaveValue('.*/**/*, **/artifacts/**, **/node_modules/**, lib/**, **/build/**')
  await page.locator('[data-id="globalSearchExclude"]').fill('.*/**/*')
  await expect(page.locator('[data-id="globalSearchExclude"]')).toHaveValue('.*/**/*')
})

test('New AI chat hides earlier messages without deleting history or sending it in the next request', { tag: '@gate' }, async ({ page }) => {
  const requests: any[] = []
  await page.route('https://api.bankofai.io/v1/messages', route => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify({ id: 'qa-clarity', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: requests.length === 1 ? 'EARLIER-ANSWER-FIXTURE' : 'CURRENT-ANSWER-FIXTURE' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } }) })
  })
  await gotoHome(page)
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-credential')
  const input = page.locator('.textarea-wrapper textarea')
  const chat = page.locator('.chat-content-wrapper')
  await input.fill('EARLIER-PROMPT-FIXTURE')
  await input.press('Enter')
  await expect(chat).toContainText('EARLIER-ANSWER-FIXTURE')
  await page.getByRole('button', { name: 'Chat history actions' }).click()
  await page.locator('[data-id="aiNewChat"]').click()
  await expect(chat).not.toContainText('EARLIER-ANSWER-FIXTURE')
  const toggle = page.locator('[data-id="aiToggleEarlierConversations"]')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(chat).toContainText('EARLIER-ANSWER-FIXTURE')
  await toggle.click()
  await input.fill('CURRENT-PROMPT-FIXTURE')
  await input.press('Enter')
  await expect(chat).toContainText('CURRENT-ANSWER-FIXTURE')
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[1].messages)).not.toContain('EARLIER-PROMPT-FIXTURE')
  await toggle.click()
  await expect(chat).toContainText('EARLIER-ANSWER-FIXTURE')
  await expect(chat).toContainText('CURRENT-ANSWER-FIXTURE')
})
