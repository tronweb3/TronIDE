/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, blockCompilerSources } from './helpers'
import { MOCK_FULLNODE } from './fixtures/qa100-pending-wallet'
import fs from 'node:fs'
test('Injected Web3 receipt consumer preserves execution status and partial results @gate', async ({ page }, info) => {
  test.setTimeout(90000)
  await page.addInitScript({
    content: MOCK_FULLNODE + ';(' + function () {
      const w = window as any
      const original = w.tronWeb.fullNode.request
      w.__receiptQueries = []
      w.tronWeb.fullNode.request = async (path:string, payload:any) => {
        if (path === 'wallet/gettransactioninfobyid') {
          const hash = String(payload.value).replace(/^0x/, '')
          const outcomes:any = { 1: 'SUCCESS', 2: 'REVERT', 3: 'OUT_OF_ENERGY', 4: 'TOP_FAILED', 5: 'PARTIAL', 6: 'INVALID_CODE', 7: 'TOP_FAILED_NESTED' }
          const value = outcomes[hash[0]]
          w.__receiptQueries.push({ path, payload, value })
          return { id: hash, blockNumber: 7001, contractResult: [''], fee: 123, ...(value.startsWith('TOP_FAILED') ? { result: 'FAILED' } : {}), receipt: value === 'TOP_FAILED' || value === 'PARTIAL' ? {} : { result: value === 'TOP_FAILED_NESTED' ? 'DEFAULT' : value } }
        }
        return original(path, payload)
      }
    }.toString() + ')()'
  })
  await page.route('https://nile.trongrid.io/**', r => r.abort())
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('#txorigin')).toHaveValue('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  const observations = []
  for (const [char, outcome] of [['1', 'SUCCESS'], ['2', 'REVERT'], ['3', 'OUT_OF_ENERGY'], ['4', 'TOP_FAILED'], ['5', 'PARTIAL'], ['6', 'INVALID_CODE'], ['7', 'TOP_FAILED_NESTED']]) {
    const marker = `QA_RECEIPT_${outcome}_`
    const code = `web3.eth.getTransactionReceipt("0x${char.repeat(64)}",function(e,r){console.log("${marker}"+JSON.stringify({error:e?String(e):null,status:r?r.status:null}));})`
    const input = page.locator('#terminalCliInput')
    if (!await input.isVisible()) await page.locator('[data-id="terminalToggleIcon"]').click()
    await input.fill(code); await input.press('Enter')
    await expect(page.locator('#journal')).toContainText(marker + '{', { timeout: 20000 })
    const text = await page.locator('#journal').innerText()
    const line = text.split('\n').find(x => x.includes(marker + '{'))!
    observations.push({ outcome, line })
    expect.soft(line, `${outcome} must complete without a provider error`).toContain('"error":null')
    expect.soft(line, `${outcome} must not be reported as success unless SUCCESS`).toContain(`"status":${outcome === 'SUCCESS' ? 'true' : outcome === 'PARTIAL' ? 'null' : 'false'}`)
  }
  fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ observations, queries: await page.evaluate(() => (window as any).__receiptQueries), version: (await (await page.request.get('/ver.txt')).text()).trim() }, null, 2))
  await page.screenshot({ path: info.outputPath('terminal.png') })
})
