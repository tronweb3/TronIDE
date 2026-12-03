import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa259-consent.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const source = 'pragma solidity >=0.8.0; contract QaVault { uint public value=259; function _safeTransfer(address token,address to,uint amount) internal { (bool ok,bytes memory ret)=token.call(abi.encodeWithSelector(bytes4(0xa9059cbb),to,amount)); require(ok,"transfer failed"); require(ret.length==0 || abi.decode(ret,(bool)),"bad return"); } ' + Array.from({ length: 30 }, (_, i) => `function payout${i}(address t,address to,uint a) external { _safeTransfer(t,to,a); }`).join(' ') + ' } contract QaPlainOk { uint public value=259; }'
for (const mode of ['cancel', 'expired']) {
  test(`QA259-CONSENT ${mode} sends nothing and allows the next deployment in the same AI task`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120000)
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Qa259Consent.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await expect.poll(() => readSavedFile(page, 'Qa259Consent.sol')).toBe(source)
    await page.locator('[data-id="treeViewLitreeViewItemQa259Consent.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    await page.locator('#optimize').setChecked(false, { force: true })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('QaVault', { timeout: 45000 })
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
      const contract = ['QaVault', 'QaPlainOk'][turn++]
      const content = contract ? [{ type: 'tool_use', id: 'deploy-' + contract, name: 'deploy_contract', input: { contract_name: contract, args: [] } }] : [{ type: 'text', text: 'QA259-CONSENT-DONE' }]
      return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: contract ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
    })
    await page.locator('.textarea-wrapper textarea').fill('Deploy QaVault in JavaScript VM, then deploy QaPlainOk in the same task after a proven pre-sign refusal. Ask for each approval.')
    await page.locator('[data-id="aiSendButton"]').click()
    try {
      const blocked = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to DEPLOY QaVault' })
      await expect(blocked).toBeVisible({ timeout: 30000 }); await blocked.locator('.ant-btn-primary').click()
      const consent = page.locator('[data-id="modalDialogContainer"]:visible').filter({ has: page.locator('[data-id="protocolAnalysisConfirmation"]') })
      await expect(consent).toBeVisible()
      await expect(page.locator('.instance')).toHaveCount(0)
      if (mode === 'expired') { await page.clock.install(); await page.clock.fastForward(121000) }
      await consent.getByRole('button', { name: mode === 'cancel' ? 'Cancel' : 'Continue anyway', exact: true }).click()
      await expect.poll(() => results.length).toBeGreaterThanOrEqual(1)
      expect(results[0].code).toBe('NOT_READY')
      expect(results[0].uncertainty).toBeFalsy()
      expect(results[0].summary).toMatch(mode === 'cancel' ? /cancelled/i : /expired/i)
      expect(results[0].summary).toMatch(/nothing was sent/i)
      await expect(page.locator('.instance')).toHaveCount(0)
      expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
      const ordinary = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to DEPLOY QaPlainOk' })
      await expect(ordinary).toBeVisible(); await ordinary.locator('.ant-btn-primary').click()
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA259-CONSENT-DONE', { timeout: 30000 })
      expect(results).toHaveLength(2); expect(results[1].ok).toBe(true)
      await expect(page.locator('.instance')).toHaveCount(1)
      await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
      const value = page.locator('.instance').getByRole('button', { name: 'value', exact: true })
      await value.click(); await expect(page.locator('.instance')).toContainText('259')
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
}
