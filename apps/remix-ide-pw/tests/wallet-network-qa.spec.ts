import { test, expect, Page } from '@playwright/test'
import { utils as tronUtils, Trx } from 'tronweb'
import { gotoHome, ensureSidePanel, createFile, setEditorText, useBuiltinCompiler } from './helpers'

const ACCOUNT = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
const NILE = '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc'
const SHASTA = '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e'
async function injected (page: Page) {
  await page.addInitScript(({ account, genesis }) => {
    const w = window as any
    const state = w.__walletQa = { genesis, balance: 100000000, signCalls: 0, broadcasts: 0, energy: 100, error: false }
    const trx = new Proxy({
      getBlock: async () => ({ blockID: state.genesis, block_header: { raw_data: {} } }),
      getCurrentBlock: async () => ({ blockID: state.genesis, block_header: { raw_data: { number: 1, timestamp: 1 } } }),
      getBalance: async () => state.balance,
      getAccount: async () => ({ address: account, balance: state.balance, owner_permission: { threshold: 2 }, active_permission: [{ id: 2 }, { id: 3 }] }),
      getAccountResources: async () => {
        if (state.error) throw new Error('offline')
        return { EnergyLimit: state.energy, EnergyUsed: 10, freeNetLimit: 600, freeNetUsed: 100, NetLimit: 200 }
      },
      sign: async () => { state.signCalls++; throw new Error('Confirmation declined by user.') },
      sendRawTransaction: async () => { state.broadcasts++; throw new Error('Must not broadcast') },
      getNodeInfo: async () => ({})
    }, { get: (target, prop) => prop in target ? target[prop] : async () => undefined })
    w.tronWeb = new Proxy({
      ready: true, defaultAddress: { base58: account, hex: '410000000000000000000000000000000000000000' },
      fullNode: { host: 'https://nile.trongrid.io' }, solidityNode: { host: 'https://nile.trongrid.io' }, eventServer: { host: 'https://nile.trongrid.io' },
      setHeader: () => {}, trx,
      transactionBuilder: new Proxy({}, { get: () => async () => ({ result: true, raw_data: {} }) }),
      address: { toHex: (a: string) => a, fromHex: (a: string) => a }, isAddress: () => true,
      contract: () => ({ at: async () => ({}) })
    }, { get: (target, prop) => prop in target ? target[prop] : () => undefined })
    w.tronLink = { ready: true, tronWeb: w.tronWeb, request: async () => [account], on: () => {}, removeListener: () => {} }
  }, { account: ACCOUNT, genesis: NILE })
  await gotoHome(page)
}
async function runPanel (page: Page) {
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect(page.locator('#txorigin option').first()).toBeAttached()
}
async function compile (page: Page) {
  await createFile(page, 'WalletQa.sol')
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract WalletQa { function value() external pure returns(uint) {return 1;} }')
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('WalletQa', { timeout: 30000 })
  await runPanel(page)
}

test('wallet QA: advanced settings are keyboard accessible and fee guidance is precise', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  await runPanel(page)
  await expect(page.locator('#gasLimitHint')).toHaveText('Energy fee cap: 400 TRX; bandwidth is extra.')
  await page.locator('#gasLimit').fill('1000001')
  await expect(page.locator('#gasLimitHint')).toHaveText('Energy fee cap: 1.000001 TRX; bandwidth is extra.')
  await page.locator('#unit').focus()
  await page.keyboard.press('Tab')
  const advanced = page.getByRole('button', { name: 'Advanced settings' })
  await expect(advanced).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(advanced).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('#tokenId')).toBeVisible()
  await page.keyboard.press('Space')
  await expect(page.locator('#tokenId')).toBeHidden()
})

test('wallet QA: VM V2 signing previews and results match and signing dialogs localize', { tag: '@gate' }, async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await gotoHome(page)
  await runPanel(page)
  const account = await page.locator('#txorigin').inputValue()
  const message = 'TronIDE QA 中文🙂 — no authorization'
  const hash = tronUtils.message.hashMessage(message)
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await page.locator('#remixRunSignMsg').click()
  await expect(page.locator('#modal-title-h6')).toHaveText('签署消息')
  await expect(page.locator('#modal-body-id')).toContainText('输入要签署的消息')
  await page.locator('#prompt_text').fill(message)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('#modal-title-h6')).toHaveText('确认消息签名')
  await expect(page.locator('#modal-body-id')).toContainText(hash)
  await expect(page.locator('#modal-footer-ok')).toHaveText('签名')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('#modal-title-h6')).toHaveText('消息已签名')
  await expect(page.locator('#remixRunSignMsgHash')).toHaveText(hash)
  const signature = await page.locator('#remixRunSignMsgSignature').innerText()
  const recovered = await Trx.verifyMessageV2(message, signature)
  expect(recovered).toBe(account.startsWith('T') ? account : tronUtils.address.fromHex(account.replace(/^0x/, '41')))
  await page.getByRole('button', { name: '复制签名结果（JSON）', exact: true }).click()
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
  expect(copied).toMatchObject({ message, hash, signature, algorithm: 'TRON signMessageV2' })
  await page.locator('#modal-footer-ok').click()
  await page.locator('#headerInterfaceLanguage').selectOption('zh-TW')
  await page.locator('#remixRunSignMsg').click()
  await expect(page.locator('#modal-title-h6')).toHaveText('簽署訊息')
  await page.locator('#prompt_text').fill(message)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('#modal-title-h6')).toHaveText('確認訊息簽名')
  await expect(page.locator('#modal-footer-ok')).toHaveText('簽名')
  await page.locator('#modal-footer-cancel').click()
})

test('wallet QA: resources, permissions, copy address and explorer follow the wallet network', { tag: '@gate' }, async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await injected(page)
  await runPanel(page)
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('[data-id="walletResources"]')).toHaveText('Available: 90 Energy · 700 Bandwidth')
  await page.locator('#accountSummary summary').click()
  await expect(page.locator('#accountSummary')).toContainText('Owner threshold: 2 · Active permissions: 2')
  await expect(page.locator('#txorigin option')).toContainText('100 trx')
  await page.locator('[data-id="headerWalletConnect"]').click()
  await page.locator('[data-id="headerWalletCopy"]').click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ACCOUNT)
  await expect(page.locator('[data-id="headerWalletExplorer"]')).toHaveAttribute('href', `https://nile.tronscan.org/#/address/${ACCOUNT}`)
  await page.evaluate((genesis) => {
    const w = window as any
    w.__walletQa.genesis = genesis; w.__walletQa.balance = 25000000; w.__walletQa.energy = 30
    w.tronWeb.fullNode.host = 'https://api.shasta.trongrid.io'
    window.postMessage({ message: { action: 'setNode', data: {} } }, '*')
  }, SHASTA)
  await expect(page.locator('[data-id="headerWalletExplorer"]')).toHaveAttribute('href', `https://shasta.tronscan.org/#/address/${ACCOUNT}`)
  await expect(page.locator('#txorigin option')).toContainText('25 trx')
  await expect(page.locator('[data-id="walletResources"]')).toHaveText('Available: 20 Energy · 700 Bandwidth')
  await page.evaluate(() => {
    const w = window as any
    w.__walletQa.genesis = 'custom'; w.__walletQa.error = true; w.tronWeb.fullNode.host = 'https://custom.test'
    window.postMessage({ message: { action: 'setNode', data: {} } }, '*')
  })
  await expect(page.locator('[data-id="headerWalletNetwork"]')).toHaveText('Custom node')
  await expect(page.locator('[data-id="headerWalletExplorer"]')).toHaveCount(0)
  await expect(page.locator('[data-id="walletResources"]')).toHaveText('Available: — Energy · — Bandwidth')
})

test('wallet QA: negative fee blocks wallet and explicit rejection never broadcasts', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120000)
  await injected(page)
  await compile(page)
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('TRON (nile)')
  await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
  await page.locator('#gasLimit').fill('-1')
  const deploy = page.locator('#runTabView').getByRole('button', { name: 'Deploy', exact: true }).first()
  await deploy.click()
  await expect(page.locator('#gasLimit')).toHaveValue('-1')
  await expect(page.locator('#gasLimitError')).toHaveText('Fee limit must be a non-negative integer.')
  expect(await page.evaluate(() => (window as any).__walletQa.signCalls)).toBe(0)
  await page.locator('#gasLimit').fill('400000000')
  await deploy.click()
  await expect.poll(() => page.evaluate(() => (window as any).__walletQa.signCalls)).toBe(1)
  expect(await page.evaluate(() => (window as any).__walletQa.broadcasts)).toBe(0)
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]').some((row: any) => row.status === 'cancelled'))).toBe(true)
  await expect(page.locator('#runTabView')).not.toContainText('properly unlocked')
})
