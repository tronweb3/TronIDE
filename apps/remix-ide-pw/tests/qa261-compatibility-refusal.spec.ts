import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa261-compatibility.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const source = 'pragma solidity >=0.8.0; contract QaP256Blocked { function verify(bytes32 h) external view returns(bool ok) { (ok,) = address(0x100).staticcall(abi.encodePacked(h)); } } contract QaPlainOk { uint public value = 261; }'
test('QA261 compatibility refusal sends nothing and allows the next deployment in the same AI task', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(120000)
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Qa261.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
  await expect.poll(() => readSavedFile(page, 'Qa261.sol')).toBe(source)
  await page.locator('[data-id="treeViewLitreeViewItemQa261.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('QaP256Blocked', { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-key')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await verifySyntheticToolCapabilities(page, gateway)
  let turn = 0; const results: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    for (const block of body.messages.at(-1)?.content || []) if (block.type === 'tool_result') results.push(JSON.parse(block.content).result)
    const contract = ['QaP256Blocked', 'QaPlainOk'][turn++]
    const content = contract ? [{ type: 'tool_use', id: 'deploy-' + contract, name: 'deploy_contract', input: { contract_name: contract, args: [] } }] : [{ type: 'text', text: 'QA261-DONE' }]
    return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: contract ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await page.locator('.textarea-wrapper textarea').fill('Deploy QaP256Blocked in JavaScript VM, then deploy QaPlainOk in the same task after a proven pre-sign refusal. Ask for each approval.')
  await page.locator('[data-id="aiSendButton"]').click()
  try {
    const blocked = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to DEPLOY QaP256Blocked' })
    await expect(blocked).toBeVisible({ timeout: 30000 }); await blocked.locator('.ant-btn-primary').click()
    await expect.poll(() => results.length).toBeGreaterThanOrEqual(1)
    expect(results[0].code).toBe('NOT_READY')
    expect(results[0].uncertainty).toBeFalsy()
    expect(results[0].summary).toMatch(/P-256.*OSAKA/)
    expect(results[0].summary).toMatch(/nothing was sent/i)
    await expect(page.locator('.instance')).toHaveCount(0)
    expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
    const ordinary = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to DEPLOY QaPlainOk' })
    await expect(ordinary).toBeVisible(); await ordinary.locator('.ant-btn-primary').click()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA261-DONE', { timeout: 30000 })
    expect(results).toHaveLength(2); expect(results[1].ok).toBe(true)
    await expect(page.locator('.instance')).toHaveCount(1)
    await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
    const value = page.locator('.instance').getByRole('button', { name: 'value', exact: true })
    await value.click(); await expect(page.locator('.instance')).toContainText('261')
    const records = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('localforage'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
      try { return await new Promise<any>((resolve, reject) => { const r = db.transaction('keyvaluepairs').objectStore('keyvaluepairs').get('tronide.ai.tasks'); r.onsuccess = () => resolve(r.result.tasks); r.onerror = () => reject(r.error) }) } finally { db.close() }
    })
    const task = records.find((r: any) => r.steps.some((s: any) => s.result?.code === 'NOT_READY'))
    expect(task.steps.filter((s: any) => s.toolName === 'deploy_contract')).toHaveLength(2)
    expect(task.steps.some((s: any) => s.status === 'uncertain')).toBe(false)
    await info.attach('same-task-state', { body: JSON.stringify(task), contentType: 'application/json' })
  } finally {
    await info.attach('actual-tool-results', { body: JSON.stringify({ results, instances: await page.locator('.instance').count() }), contentType: 'application/json' })
  }
})
