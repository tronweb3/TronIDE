/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const reader = 'qa251CompilerReader'
async function installCompilerReader (page: Page, origin: string) {
  const endpoint = 'https://localhost:39117/qa251-compiler-reader'
  const html = `<button id="read" disabled>Read compiler result</button><pre id="result" data-state="idle"></pre><script>
    const origin=${JSON.stringify(origin)};let id=251000;let pending=0;
    addEventListener('message',event=>{if(event.source!==parent||event.origin!==origin)return;const m=event.data;if(!m)return;
      if(m.key==='handshake'&&['request','call'].includes(m.action)){parent.postMessage({action:'response',name:m.name,key:m.key,id:m.id,payload:[]},origin);document.getElementById('read').disabled=false;return;}
      if(m.action==='response'&&m.key==='getCompilationResult'&&m.id===pending){const p=document.getElementById('result');p.textContent=JSON.stringify(m.error?{error:m.error}:m.payload);p.dataset.state=m.error?'failed':'complete';}
    });
    document.getElementById('read').onclick=()=>{pending=++id;const p=document.getElementById('result');p.dataset.state='pending';p.textContent='';parent.postMessage({action:'request',name:'solidity',key:'getCompilationResult',id:pending,payload:[]},origin);};
  </script>`
  await page.route(endpoint, route => route.fulfill({ status: 200, contentType: 'text/html', body: html }))
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentPluginSearchButton"]')
  await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').click()
  await page.locator('[data-id="localPluginName"]').fill(reader); await page.locator('[data-id="localPluginUrl"]').fill(endpoint); await page.locator('#modal-footer-ok').click()
  await expect(page.frameLocator('#plugin-' + reader).locator('#read')).toBeEnabled()
}
async function compilerSnapshot (page: Page) {
  await ensureSidePanel(page, reader, '#plugin-' + reader)
  const frame = page.frameLocator('#plugin-' + reader)
  await frame.locator('#read').click()
  await expect.poll(async () => {
    const permission = page.locator('[data-id="permissionHandlerMessage"]')
    if (await permission.isVisible()) { await expect(permission).toContainText(/solidity|getCompilationResult|compilation/i); await page.locator('#modal-footer-ok').click() }
    return frame.locator('#result').getAttribute('data-state')
  }, { timeout: 15000 }).toBe('complete')
  const value = JSON.parse((await frame.locator('#result').textContent())!)
  expect(value?.data?.contracts).toBeTruthy()
  return value.data.contracts
}

test('QA251 #65 actual AI deploy keeps qualified same-name libraries context-local and compilation immutable @gate', async ({ page, baseURL }, info) => {
  test.setTimeout(120000)
  const sources = {
    'Left.sol': 'pragma solidity ^0.8.0; library Shared { function one() public pure returns(uint) { return 1; } }',
    'Right.sol': 'pragma solidity ^0.8.0; library Shared { function one() public pure returns(uint) { return 2; } }',
    'Main.sol': 'pragma solidity ^0.8.0; import {Shared as Left} from "./Left.sol"; import {Shared as Right} from "./Right.sol"; contract Main { uint public value; constructor() { value=Left.one()+Right.one(); } }'
  }
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries(sources).map(([name, source]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(source) })))
  for (const [name, source] of Object.entries(sources)) await expect.poll(() => readSavedFile(page, name)).toBe(source)
  await page.locator('[data-id="treeViewLitreeViewItemMain.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  for (const flag of ['autoCompile', 'optimize']) if (await page.locator('#' + flag).isChecked()) await page.locator(`label[for="${flag}"]`).click()
  await page.locator('[data-id="compilerContainerCompileBtn"]').click(); await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Main', { timeout: 45000 })
  await installCompilerReader(page, new URL(baseURL!).origin)
  const before = await compilerSnapshot(page)
  for (const name of Object.keys(sources)) expect(Object.keys(before).filter(file => file === name || file.endsWith('/' + name))).toHaveLength(1)
  const mainFile = Object.keys(before).find(file => before[file].Main)!
  expect(Object.keys(before[mainFile].Main.evm.bytecode.linkReferences)).toHaveLength(2)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
  const gateway = 'https://qa251-libraries.invalid'; const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway); await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-key')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check(); await page.locator('[data-id="aiStreamingToggle"]').uncheck(); await verifySyntheticToolCapabilities(page, gateway)
  let turn = 0; const results: any[] = []; const observations: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    for (const block of body.messages.at(-1)?.content || []) if (block.type === 'tool_result') results.push(JSON.parse(block.content).result)
    const deploy = turn++ % 2 === 0
    return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content: deploy ? [{ type: 'tool_use', id: 'deploy-' + turn, name: 'deploy_contract', input: { contract_name: 'Main', args: [] } }] : [{ type: 'text', text: 'QA251-DEPLOY-DONE-' + turn }], stop_reason: deploy ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  // Pause the real, cold library-operation download AFTER aiDeploy captures
  // its request context. Changing VM through its public selector must refuse
  // this old request before even the first library transaction is submitted.
  let chunkHeld = false; let releaseChunk = () => {}
  const chunkBarrier = new Promise<void>(resolve => { releaseChunk = resolve })
  const chunk = /\/library-deployment-operation\.[a-f0-9]+\.js(?:\?|$)/
  await page.route(chunk, async route => { chunkHeld = true; await chunkBarrier; await route.continue() })
  try {
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
    const initialInstances = await page.locator('.instance').count()
    const initialTransactions = await page.locator('[data-shared="txLoggerDebugButton"]').count()
    await page.locator('.textarea-wrapper textarea').fill('Deploy Main in this JavaScript VM after explicit approval.')
    await page.locator('[data-id="aiSendButton"]').click()
    const firstApproval = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to DEPLOY Main' })
    await expect(firstApproval).toBeVisible(); await firstApproval.locator('.ant-btn-primary').click()
    await expect.poll(() => chunkHeld).toBe(true)
    await page.locator('#selectExEnvOptions').selectOption('vm-tron-node')
    await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
    releaseChunk()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA251-DEPLOY-DONE-2')
    expect(results).toHaveLength(1); expect(results[0].ok).toBe(false)
    await expect(page.locator('.instance')).toHaveCount(initialInstances)
    await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(initialTransactions)
    expect(await compilerSnapshot(page)).toEqual(before)
    observations.push({ mode: 'fast-to-node-during-ai-library-load', transactionDelta: 0, compilerUnchanged: true })
    await page.unroute(chunk)
    for (const [index, mode] of ['vm-tron', 'vm-tron-node', 'vm-tron'].entries()) {
      await ensureSidePanel(page, 'udapp', '#selectExEnvOptions'); await page.locator('#selectExEnvOptions').selectOption(mode)
      await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
      await page.getByRole('button', { name: 'Chat history actions' }).click()
      await page.getByRole('menuitem', { name: 'New chat', exact: true }).click()
      const instances = await page.locator('.instance').count(); const transactions = await page.locator('[data-shared="txLoggerDebugButton"]').count()
      await page.locator('.textarea-wrapper textarea').fill('Deploy Main in the current JavaScript VM. Ask for explicit deployment approval.')
      await page.locator('[data-id="aiSendButton"]').click()
      const approval = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to DEPLOY Main' })
      await expect(approval).toBeVisible(); await approval.locator('.ant-btn-primary').click()
      const disclosure = page.locator('[data-id="automaticLibraryDeploymentConfirmation"]')
      await expect(disclosure).toHaveAttribute('data-library-count', '2'); await expect(disclosure).toContainText('3 transactions in total.')
      await expect(disclosure).toContainText('Left.sol:Shared'); await expect(disclosure).toContainText('Right.sol:Shared')
      await page.getByRole('button', { name: 'Deploy libraries and contract', exact: true }).click()
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA251-DEPLOY-DONE-' + ((index + 2) * 2))
      expect(results).toHaveLength(index + 2); expect(results[index + 1].ok).toBe(true)
      await expect(page.locator('.instance')).toHaveCount(instances + 1); await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(transactions + 3)
      const instance = page.locator('.instance').last(); await instance.locator('[data-id="universalDappUiTitleExpander"]').click(); await instance.getByRole('button', { name: 'value', exact: true }).click()
      await expect(instance.locator('[data-contract-call-result="read"]')).toContainText(/uint256:\s*3(?:\s|$)/)
      const after = await compilerSnapshot(page); expect(after).toEqual(before)
      observations.push({ mode, transactionDelta: 3, value: 3, compilerUnchanged: true })
    }
  } finally {
    releaseChunk()
    await info.attach('ai-library-environment-observations', { body: JSON.stringify({ observations, results, coldChunkHeld: chunkHeld }), contentType: 'application/json' })
  }
})
