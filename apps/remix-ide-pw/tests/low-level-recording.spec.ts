import fs from 'node:fs'
import { test, expect, Page } from '@playwright/test'
import { ethers } from 'ethers'
import { gotoHome, ensureSidePanel, readSavedFile } from './helpers'

const source=`// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
contract RawExplore {
 uint public value;
 function set(uint v) external { value=v; }
 fallback() external payable { value=msg.data.length; }
}
contract NoFallback {
 uint public value;
 function set(uint v) external { value=v; }
}
`
async function setup(page:Page) {
 await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r=>r.abort())
 await gotoHome(page)
 await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({name:'RawExplore.sol',mimeType:'text/plain',buffer:Buffer.from(source)})
 await page.locator('[data-id="treeViewLitreeViewItemRawExplore.sol"]').click()
 await ensureSidePanel(page,'solidity','[data-id="compilerContainerCompileBtn"]')
 const version=page.locator('#versionSelector'); await expect(version).toBeEnabled(); await version.selectOption('builtin')
 const compile=page.locator('[data-id="compilerContainerCompileBtn"]'); await expect(compile).toBeEnabled({timeout:120000}); await compile.click()
 await expect(page.locator('[data-id="compiledContracts"]')).toContainText('RawExplore',{timeout:40000})
 await ensureSidePanel(page,'udapp','#runTabView'); await page.locator('#selectExEnvOptions').selectOption('vm-tron')
}
async function deploy(page:Page,name:string) {
 await page.locator('#runTabView select[class^="contractNames"]').selectOption({label:name+' - RawExplore.sol'})
 await page.getByRole('button',{name:'Deploy',exact:true}).click()
 const instance=page.locator('.instance').filter({has:page.locator('[data-id="universalDappUiTitleExpander"]')}).last()
 await expect(instance).toContainText(name,{timeout:20000}); await instance.locator('[data-id="universalDappUiTitleExpander"]').click(); return instance
}
async function save(page:Page) {
 const rec=page.locator('div[class*="cardContainer"]').filter({hasText:'Transactions recorded'})
 if(!await page.locator('button.savetransaction').isVisible()) await rec.locator('i[class*="arrow"]').first().click()
 await page.locator('button.savetransaction').click(); await page.locator('#modal-footer-ok').click()
 await expect(page.locator('remix-tab[id$="scenario.json"]')).toBeVisible(); return JSON.parse(await readSavedFile(page,'scenario.json'))
}
test.setTimeout(180000)
for(let run=1;run<=1;run++) {
 test('EX-08/EX-09 @gate raw calldata actual producer and replay '+run,async({page},info)=>{
  const before=(await (await page.request.get('/ver.txt')).text()).trim(); const errors:string[]=[]; page.on('pageerror',e=>errors.push(e.message))
  await setup(page); const instance=await deploy(page,'RawExplore')
  await instance.getByRole('button',{name:'value',exact:true}).click(); await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 0')
  const encoded=new ethers.utils.Interface(['function set(uint256 v)']).encodeFunctionData('set',[42])
  await instance.locator('#deployAndRunLLTxCalldata').fill(encoded); await instance.locator('#deployAndRunLLTxSendTransaction').click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
  const staleAfterLowLevel=await instance.locator('[data-contract-call-result="read"]').innerText()
  await instance.getByRole('button',{name:'value',exact:true}).click(); await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 42')
  const scenario=await save(page)
  expect(scenario.transactions[1].record.rawCalldata).toBe(encoded)
  await page.locator('[data-id="deployAndRunClearInstances"]').click(); await expect(page.locator('.instance')).toHaveCount(0)
  await page.locator('button.runtransaction').click()
  const steps=page.locator('[data-id="recorderDeployFlowStep"]'); await expect(steps).toHaveCount(2)
  await expect(steps.nth(0)).toHaveAttribute('data-status','success',{timeout:20000})
  await expect.poll(()=>steps.nth(1).getAttribute('data-status')).toMatch(/success|failed/)
  const replaySteps=await steps.evaluateAll(es=>es.map(e=>({status:e.getAttribute('data-status'),text:e.textContent})))
  const alertDialog=page.locator('[data-id="modalDialogContainer"]')
  const alert=await alertDialog.isVisible() ? await alertDialog.innerText() : null
  if(await page.locator('#modal-footer-ok').isVisible()) await page.locator('#modal-footer-ok').click()
  const replayInstance=page.locator('.instance').first(); await replayInstance.locator('[data-id="universalDappUiTitleExpander"]').click(); await replayInstance.getByRole('button',{name:'value',exact:true}).click()
  await expect(replayInstance.locator('[data-contract-call-result="read"]')).toContainText('uint256:')
  const replayRead=await replayInstance.locator('[data-contract-call-result="read"]').innerText()
  const after=(await (await page.request.get('/ver.txt')).text()).trim(); expect(after).toBe(before)
  fs.writeFileSync(info.outputPath('evidence.json'),JSON.stringify({before,after,encoded,staleAfterLowLevel,scenario,replaySteps,alert,replayRead,errors,layer:'Deployed UI + native VM + real saved scenario + actual replay, no transaction mock'},null,2))
  await page.screenshot({path:info.outputPath('raw-replayed.png')})
  expect.soft(staleAfterLowLevel,'low-level write invalidates read result').toContain('outdated')
  expect.soft(replaySteps[1].status,'real saved raw-call replay').toBe('success')
  expect.soft(replayRead).toContain('uint256: 42')
 })
 test('EX-10/EX-11 @gate low level without fallback and zero-equivalent value '+run,async({page},info)=>{
  const before=(await (await page.request.get('/ver.txt')).text()).trim(); await setup(page); let instance=await deploy(page,'NoFallback')
  const encoded=new ethers.utils.Interface(['function set(uint256 v)']).encodeFunctionData('set',[42])
  await instance.locator('#deployAndRunLLTxCalldata').fill(encoded); await instance.locator('#deployAndRunLLTxSendTransaction').click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
  const noFallbackError=await instance.locator('#deployAndRunLLTxError').innerText()
  await instance.getByRole('button',{name:'value',exact:true}).click(); await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256:')
  const noFallbackRead=await instance.locator('[data-contract-call-result="read"]').innerText()
  await instance.locator('#deployAndRunLLTxCalldata').fill('0xdeadbeef')
  await instance.locator('#deployAndRunLLTxSendTransaction').click()
  await expect(instance.locator('#deployAndRunLLTxError')).toContainText("'Fallback' function is not defined")
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
  instance=await deploy(page,'RawExplore')
  await page.locator('#value').fill('0.0'); await page.locator('#unit').selectOption('trx')
  await instance.locator('#deployAndRunLLTxCalldata').fill(encoded); await instance.locator('#deployAndRunLLTxSendTransaction').click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('4')
  const decimalZeroError=await instance.locator('#deployAndRunLLTxError').innerText()
  await page.locator('#value').fill('0'); await instance.locator('#deployAndRunLLTxSendTransaction').click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('5')
  await instance.getByRole('button',{name:'value',exact:true}).click(); await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 42')
  const after=(await (await page.request.get('/ver.txt')).text()).trim(); expect(after).toBe(before)
  fs.writeFileSync(info.outputPath('evidence.json'),JSON.stringify({before,after,encoded,noFallbackError,noFallbackRead,decimalZeroError,integerZeroRead:await instance.locator('[data-contract-call-result="read"]').innerText()},null,2)); await page.screenshot({path:info.outputPath('lowlevel.png')})
  expect.soft(noFallbackError).toBe(''); expect.soft(noFallbackRead).toContain('uint256: 42'); expect.soft(decimalZeroError).toBe('')
 })
}

test('EX-08 @gate fallback data, empty calldata and ordinary arguments survive a saved recording', async ({ page }, info) => {
  await setup(page)
  const instance = await deploy(page, 'RawExplore')
  await instance.locator('input[title="uint256 v"]').fill('5')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
  for (const [index, calldata] of ['', '0xcafe'].entries()) {
    await instance.locator('#deployAndRunLLTxCalldata').fill(calldata)
    await instance.locator('#deployAndRunLLTxSendTransaction').click()
    await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText(String(index + 3))
  }
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 2')
  const scenario = await save(page)
  expect(scenario.transactions[1].record.rawCalldata).toBeUndefined()
  expect(scenario.transactions[1].record.parameters.map(String)).toEqual(['5'])
  expect(scenario.transactions.slice(2).map((tx: any) => tx.record.rawCalldata)).toEqual(['0x', '0xcafe'])
  await page.locator('[data-id="deployAndRunClearInstances"]').click()
  await expect(page.locator('.instance')).toHaveCount(0)
  await page.locator('button.runtransaction').click()
  const steps = page.locator('[data-id="recorderDeployFlowStep"]')
  await expect(steps).toHaveCount(4)
  await expect.poll(() => steps.evaluateAll(elements => elements.map(element => element.getAttribute('data-status')))).toEqual(['success', 'success', 'success', 'success'])
  const replay = page.locator('.instance').first()
  await replay.locator('[data-id="universalDappUiTitleExpander"]').click()
  await replay.getByRole('button', { name: 'value', exact: true }).click()
  await expect(replay.locator('[data-contract-call-result="read"]')).toContainText('uint256: 2')
  fs.writeFileSync(info.outputPath('fallback-scenario.json'), JSON.stringify(scenario, null, 2))
})
