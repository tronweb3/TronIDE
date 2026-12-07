/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'
import fs from 'node:fs'
import JSZip from 'jszip'

const label = "Display $$ $& $' $`"
const cases = [
  ['NormalControl', 'read'],
  ['Wallet$$', 'read'],
  ['Control', 'read$$'],
  [label, 'read']
]

for (const [contractName, name] of cases) {
  test(`EX-04: DApp ${contractName}/${name} retains literal metadata in exported preview`, async ({ page, browser }, info) => {
    await gotoHome(page)
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await expandRunModule(page, 'dappWorkbenchCard')
    const card = page.locator('[data-id="dappWorkbenchCard"]')
    await card.locator('[data-id="dappAddress"]').fill('TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')
    await card.locator('[data-id="dappNetwork"]').selectOption('nile')
    await card.locator('[data-id="dappContractName"]').fill(contractName)
    const abi = [{ type: 'function', name, stateMutability: 'view', inputs: [{ name: label, type: 'uint256' }], outputs: [{ name: '', type: 'uint256' }] }]
    await card.locator('[data-id="dappAbi"]').fill(JSON.stringify(abi))
    page.on('dialog', dialog => dialog.accept())
    await card.locator('[data-id="dappGenerate"]').click()
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
    await card.locator('[data-id="dappInspect"]').click()
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files, 1 ABI functions.')

    const popup = page.waitForEvent('popup')
    await card.locator('[data-id="dappOpenPreview"]').click()
    const preview = await popup
    const liveFrame = preview.frameLocator('iframe[title="TronIDE preview boundary"]').frameLocator('iframe[title="TronIDE isolated DApp preview"]')
    await expect(liveFrame.locator('#contract')).toHaveText(`${contractName} · TJRabPrwbZy45sbavfcjinPJC18kjpRTv8`)
    await expect(liveFrame.locator('.signature')).toHaveText(`${name}(uint256)`)
    await expect(liveFrame.locator('.action')).toBeDisabled()
    await preview.close()

    const pending = page.waitForEvent('download')
    await card.locator('[data-id="dappDownload"]').click()
    const download = await pending
    const bytes = fs.readFileSync((await download.path())!)
    fs.writeFileSync(info.outputPath('generated-dapp.zip'), bytes)
    const zip = await JSZip.loadAsync(bytes)
    const previewPath = Object.keys(zip.files).find(file => file.endsWith('preview.html'))!
    const prefix = previewPath.slice(0, -'preview.html'.length)
    const manifest = JSON.parse(await zip.file(prefix + 'dapp-manifest.json')!.async('string'))
    expect(manifest.contract.name).toBe(contractName)
    expect(manifest.contract.abi).toEqual(abi)

    // Serve the delivered ZIP document unchanged in a new context. This tests
    // the actual HTML/srcdoc consumer, not only the generator's own validator.
    const context = await browser.newContext()
    try {
      const consumer = await context.newPage()
      const errors: string[] = []
      consumer.on('pageerror', error => errors.push(String(error)))
      await consumer.route('http://127.0.0.1:19292/preview.html', async route => route.fulfill({
        status: 200, contentType: 'text/html', body: await zip.file(previewPath)!.async('string')
      }))
      await consumer.goto('http://127.0.0.1:19292/preview.html')
      const frame = consumer.frameLocator('iframe[title="TronIDE isolated DApp preview"]')
      await expect(frame.locator('#contract')).toHaveText(`${contractName} · TJRabPrwbZy45sbavfcjinPJC18kjpRTv8`)
      await expect(frame.locator('.signature')).toHaveText(`${name}(uint256)`)
      await expect(frame.locator('.inputs label')).toContainText(label)
      await expect(frame.locator('.action')).toBeDisabled()
      await expect(frame.locator('#connect')).toBeDisabled()
      expect(await frame.locator('body').evaluate(() => window.origin)).toBe('null')
      expect(errors).toEqual([])
      await consumer.screenshot({ path: info.outputPath('exported-preview.png') })
    } finally {
      await context.close()
    }
  })
}
