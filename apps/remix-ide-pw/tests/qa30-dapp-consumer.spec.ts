import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import JSZip from 'jszip'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'

test('downloaded Dapp guards wallet context and exposes simple responsive function controls', async ({ page, browser }, info) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  await page.locator('[data-id="dappAddress"]').fill('TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')
  await page.locator('[data-id="dappNetwork"]').selectOption('nile')
  await page.locator('[data-id="dappContractName"]').fill('QA30Storage')
  const abi = [
    { type: 'function', name: 'get', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] },
    { type: 'function', name: 'set', stateMutability: 'nonpayable', inputs: [{ name: 'value', type: 'uint256' }], outputs: [] },
    { type: 'function', name: 'readTuple', stateMutability: 'view', inputs: [{ name: 'data', type: 'tuple', components: [{ name: 'note', type: 'string' }, { name: 'value', type: 'uint256' }] }], outputs: [] },
    ...Array.from({ length: 6 }, (_, i) => ({ type: 'function', name: 'extra' + i, stateMutability: 'view', inputs: [], outputs: [] }))
  ]
  await page.locator('[data-id="dappAbi"]').fill(JSON.stringify(abi))
  page.on('dialog', dialog => dialog.accept())
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const pending = page.waitForEvent('download')
  await page.locator('[data-id="dappDownload"]').click()
  const download = await pending
  await download.saveAs(info.outputPath('generated-dapp.zip'))
  const zip = await JSZip.loadAsync(fs.readFileSync((await download.path())!))
  const files: Record<string, string> = {}
  for (const name of Object.keys(zip.files)) if (!zip.files[name].dir) files[name] = await zip.files[name].async('string')
  const prefix = Object.keys(files).find(name => name.endsWith('index.html'))!.replace(/index\.html$/, '')
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  try {
    const consumer = await context.newPage()
    const errors = []
    consumer.on('pageerror', error => errors.push(String(error)))
    await consumer.route('http://127.0.0.1:19183/**', route => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html'
      return route.fulfill({ status: files[prefix + name] ? 200 : 404, contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html', body: files[prefix + name] || 'not found' })
    })
    await consumer.addInitScript(() => {
      const w = window as any
      w.__qaCalls = []
      w.__qaWallet = {
        defaultAddress: { base58: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8' },
        fullNode: { host: 'https://nile.trongrid.io' },
        contract: async () => new Proxy({}, { get: (_object, method) => method === 'then' ? undefined : (...args) => ({
          call: () => { w.__qaCalls.push({ method, args }); return w.__qaDeferred ? new Promise(resolve => { w.__qaResolve = resolve }) : Promise.resolve('42') },
          send: async options => { w.__qaCalls.push({ method, args, options }); return 'ab'.repeat(32) }
        }) })
      }
    })
    await consumer.goto('http://127.0.0.1:19183/index.html')
    const read = consumer.locator('button[data-write="false"]').first()
    const value = consumer.locator('[id="result-get()"]')
    await expect(read).toBeDisabled()
    await consumer.evaluate(() => { const w = window as any; w.tronWeb = w.__qaWallet; w.tronideDapp.refreshNetwork() })
    await expect(read).toBeEnabled()
    await read.click()
    await expect(value).toContainText('42')
    await consumer.evaluate(() => { const w = window as any; w.tronWeb.fullNode.host = 'https://api.trongrid.io'; w.tronideDapp.refreshNetwork() })
    await expect(value).toBeEmpty()
    await expect(read).toBeDisabled()
    expect(await consumer.evaluate(() => (window as any).__qaCalls.length)).toBe(1)
    await consumer.evaluate(() => { const w = window as any; w.tronWeb.fullNode.host = 'https://nile.trongrid.io'; w.__qaDeferred = true; w.tronideDapp.refreshNetwork() })
    await read.click()
    await expect(value).toHaveText('Reading…')
    await expect(read).toBeDisabled()
    await expect.poll(() => consumer.evaluate(() => typeof (window as any).__qaResolve)).toBe('function')
    await consumer.evaluate(() => {
      const w = window as any
      w.tronWeb.defaultAddress.base58 = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
      w.tronideDapp.refreshNetwork()
      w.__qaResolve('STALE_OLD_ACCOUNT_RESULT')
      w.__qaDeferred = false
    })
    await expect(read).toBeEnabled()
    await expect(value).not.toContainText('STALE_OLD_ACCOUNT_RESULT')
    await read.click()
    await expect(value).toHaveText(JSON.stringify('42'))
    const tuple = consumer.locator('.function-card').filter({ hasText: 'readTuple' })
    await expect(tuple).toContainText('note, value')
    await expect(tuple).toContainText('["text","0"]')
    const write = consumer.locator('.function-card').filter({ has: consumer.locator('button[data-write="true"]') })
    await expect(write).toContainText('100 TRX')
    await write.locator('input').fill('7')
    await write.locator('button').click()
    await expect(write).toContainText('Transaction submitted on TRON Nile')
    await expect(write.locator('a')).toHaveAttribute('href', 'https://nile.tronscan.org/#/transaction/' + 'ab'.repeat(32))
    expect(await consumer.evaluate(() => (window as any).__qaCalls.at(-1).options.feeLimit)).toBe(100000000)
    const filter = consumer.getByRole('searchbox')
    await filter.fill('readTuple')
    await expect(consumer.locator('.function-card:visible')).toHaveCount(1)
    await filter.fill('missingFunction')
    await expect(consumer.locator('#function-empty')).toBeVisible()
    await filter.fill('')
    expect(await consumer.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await consumer.locator('header').screenshot({ path: info.outputPath('mobile-dapp-header.png') })
    await write.screenshot({ path: info.outputPath('transaction-next-step.png') })
    await tuple.screenshot({ path: info.outputPath('tuple-input-guide.png') })
    await consumer.setViewportSize({ width: 1280, height: 800 })
    expect(await consumer.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280)
    expect(errors).toEqual([])
  } finally { await context.close() }
})
