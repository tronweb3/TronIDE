import fs from 'node:fs'
import path from 'node:path'
import { test, expect, Page, Locator } from '@playwright/test'
import JSZip from 'jszip'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'

const address = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const addressHex = '415cbdd86a2fa8dc4bddd8a8f69dba48572eec07fb'
const directory = 'abi-consumer-dapp'
const unsupportedMessage = 'The DApp generator does not support function-type ABI parameters. Use an interface without function parameters.'
const sdkRoot = path.resolve(path.dirname(require.resolve('tronweb')), '../..')
const sdkBytes = fs.readFileSync(path.join(sdkRoot, 'dist/TronWeb.js'), 'utf8')
const sdkVersion = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'package.json'), 'utf8')).version
const source = (unsupported: boolean) => `// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20 <0.9.0;
contract CallbackBox {
  function get() external pure returns (uint256) { return 73; }
  ${unsupported
    ? 'function invoke(function(uint256) external returns (uint256) callback, uint256 n) external returns (uint256) { return callback(n); }'
    : 'function invoke(uint256 n) external pure returns (uint256) { return n; }'}
}`

// This is the ABI of the legal Solidity boundary compiled in the default-ABI
// test below, not a malformed or accepting-any-method consumer fixture.
const unsupportedAbi = [
  { type: 'function', name: 'get', stateMutability: 'pure', inputs: [], outputs: [{ name: '', type: 'uint256' }] },
  {
    type: 'function',
    name: 'invoke',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'callback', type: 'function' }, { name: 'n', type: 'uint256' }],
    outputs: [{ name: '', type: 'uint256' }]
  }
]

test.setTimeout(150000)
test.use({ actionTimeout: 15000, serviceWorkers: 'block' })

async function setup (page: Page, origin: string, unsupported: boolean) {
  // Isolate unrelated external traffic. Select the bundled compiler exactly
  // once; this regression does not claim to test the default CDN load race.
  await page.context().route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'))
  await gotoHome(page)
  // The existing-workspace Home branch exposes this real text action. The
  // separate landingCreateWorkspaceButton belongs to the no-workspace branch.
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill('dapp-abi-compatibility')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue('dapp-abi-compatibility')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'CallbackBox.sol', mimeType: 'text/plain', buffer: Buffer.from(source(unsupported)) })
  const uploadConfirm = page.locator('#modal-footer-ok')
  if (await uploadConfirm.isVisible().catch(() => false)) await uploadConfirm.click()
  await page.locator('[data-id="treeViewLitreeViewItemCallbackBox.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  const selector = page.locator('#versionSelector')
  await expect(selector).toBeEnabled({ timeout: 30000 })
  if (await selector.inputValue() !== 'builtin') await selector.selectOption('builtin')
  const compile = page.locator('[data-id="compilerContainerCompileBtn"]')
  await expect(compile.locator('[aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 45000 })
  await expect(compile).toBeEnabled({ timeout: 45000 })
  await compile.click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('CallbackBox', { timeout: 60000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill(address)
  await card.locator('[data-id="dappContractName"]').fill('CallbackBox')
  await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappDirectory"]').fill(directory)
  await expect(card.locator('[data-id="dappAbi"]')).toHaveValue('')
  return card
}

async function expectRejectedWithoutFiles (page: Page, card: Locator) {
  let confirmations = 0
  page.on('dialog', async dialog => {
    confirmations++
    await dialog.dismiss()
  })
  await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText(unsupportedMessage)
  await expect(card.locator('[data-id="dappDownload"]')).toBeDisabled()
  await expect(card.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
  expect(confirmations, 'unsupported ABI must fail before confirmation or file writes').toBe(0)
  const exists = await page.evaluate(dir => {
    const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    return (window as any).remixFileSystem.existsSync(`.workspaces/${workspace}/${dir}`)
  }, directory)
  expect(exists, 'no unusable generated project should be persisted').toBe(false)
}

test('DApp default compiled ABI exports a getter usable by the real installed SDK', { tag: '@gate' }, async ({ page, browser, baseURL }, info) => {
  const origin = new URL(baseURL!).origin
  const card = await setup(page, origin, false)
  page.on('dialog', dialog => dialog.accept())
  await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  await expect(card.locator('[data-id="dappAbi"]')).toHaveValue('')
  const pending = page.waitForEvent('download')
  await card.locator('[data-id="dappDownload"]').click()
  const download = await pending
  await download.saveAs(info.outputPath('actual-dapp.zip'))
  const zip = await JSZip.loadAsync(fs.readFileSync(info.outputPath('actual-dapp.zip')))
  const files: Record<string, string> = {}
  for (const [name, item] of Object.entries(zip.files)) if (!item.dir) files[name] = await item.async('string')
  expect(JSON.parse(files['dapp-manifest.json']).contract.abi.map((item: any) => item.name).sort()).toEqual(['get', 'invoke'])

  const context = await browser.newContext({ serviceWorkers: 'block' })
  const rpc: any[] = []
  const blocked: string[] = []
  const errors: string[] = []
  try {
    const consumer = await context.newPage()
    consumer.on('pageerror', error => errors.push(String(error)))
    const prefix = '/__qa_dapp_abi_consumer__/'
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin && url.pathname.startsWith(prefix)) {
        const name = url.pathname.slice(prefix.length) || 'index.html'
        const content = files[name]
        return route.fulfill({
          status: content === undefined ? 404 : 200,
          contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html',
          body: content ?? 'missing'
        })
      }
      if (url.host === 'nile.trongrid.io' && url.pathname === '/wallet/triggerconstantcontract') {
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, tron-pro-api-key' }
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
        rpc.push(route.request().postDataJSON())
        return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify({ result: { result: true }, constant_result: ['49'.padStart(64, '0')], energy_used: 0 }) })
      }
      blocked.push(url.href)
      return route.abort('blockedbyclient')
    })
    // Unchanged downloaded bytes and real SDK ABI construction/decoding. Only
    // the account and read RPC are synthetic; signing/broadcast are prohibited.
    await context.addInitScript({
      content: sdkBytes + `\n;(() => {
      const SDK = window.TronWeb.TronWeb || window.TronWeb.default || window.TronWeb;
      window.tronWeb = new SDK({ fullHost: 'https://nile.trongrid.io' });
      window.tronWeb.setAddress(${JSON.stringify(address)});
      window.tronWeb.trx.sign = async () => { throw new Error('QA forbids signing'); };
      window.tronWeb.trx.sendRawTransaction = async () => { throw new Error('QA forbids broadcasting'); };
      window.tronLink = { request: async () => ({ code: 200 }) };
    })();`
    })
    await consumer.goto(origin + prefix, { waitUntil: 'domcontentloaded' })
    await expect(consumer.locator('#contract')).toContainText('CallbackBox')
    await expect(consumer.locator('#contract')).toContainText(address)
    const getter = consumer.locator('.function-card[data-signature="get()"]')
    await expect(getter.locator('button')).toBeEnabled()
    await getter.locator('button').click()
    await expect(getter.locator('pre')).toHaveText('"73"')
    expect(rpc).toEqual([{ contract_address: addressHex, owner_address: addressHex, function_selector: 'get()', parameter: '', call_value: 0 }])
    expect(blocked).toEqual([])
    expect(errors).toEqual([])
    await info.attach('real-sdk-consumer', { contentType: 'application/json', body: JSON.stringify({ sdkVersion, rpc, result: await getter.locator('pre').innerText() }, null, 2) })
  } finally {
    await context.close()
  }
})

test('DApp rejects unsupported function parameters in the default compiled ABI before creating files', { tag: '@gate' }, async ({ page, baseURL }) => {
  const card = await setup(page, new URL(baseURL!).origin, true)
  await expectRejectedWithoutFiles(page, card)
  await expect(card.locator('[data-id="dappAbi"]')).toHaveValue('')
})

test('DApp rejects an unsupported explicit ABI instead of falling back to a supported compiled ABI', { tag: '@gate' }, async ({ page, baseURL }) => {
  const card = await setup(page, new URL(baseURL!).origin, false)
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify(unsupportedAbi))
  await expectRejectedWithoutFiles(page, card)
})
