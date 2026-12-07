import { expect, Page } from '@playwright/test'
import { ensureFilePanel, useBuiltinCompiler } from '../helpers'

// Synthetic wallet and FullNode boundary only: no real signature, broadcast or
// remote node. The status gate lets public UI tests switch execution contexts
// after submission but before the product receives its mined receipt.
const NILE_GENESIS = '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc'
export const ACCOUNT = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
export const SUCCESS_TX = '1'.repeat(64)
const FAILED_TX = '2'.repeat(64)

export const MOCK_FULLNODE = `
(() => {
  const txIds = ['${SUCCESS_TX}', '${FAILED_TX}']
  const contractAddresses = ['41${'1'.repeat(40)}', '41${'2'.repeat(40)}']
  const state = {
    broadcasts: 0,
    signCalls: 0,
    holdSign: false,
    finishSign: null,
    released: Object.create(null),
    statusRpcCalls: Object.create(null),
    rpcPaths: [],
    release (txId, result) { this.released[txId] = result },
    statusCalls (txId) { return this.statusRpcCalls[txId] || 0 }
  }
  window.__fullNodeStatusFixture = state

  const fullNode = {
    host: 'https://nile.trongrid.io',
    headers: {},
    request: async (path, payload) => {
      state.rpcPaths.push(path)
      if (path === 'wallet/gettransactioninfobyid') {
        const txId = String((payload && (payload.value || payload.txID)) || '').replace(/^0x/, '')
        state.statusRpcCalls[txId] = (state.statusRpcCalls[txId] || 0) + 1
        const result = state.released[txId]
        if (!result) return {}
        const index = txIds.indexOf(txId)
        return {
          id: txId,
          blockNumber: 7000 + index,
          fee: 123,
          contract_address: contractAddresses[index],
          contractResult: [''],
          receipt: { result }
        }
      }
      if (path === 'wallet/getcontractinfo') return {}
      return {}
    }
  }

  const trx = new Proxy({
    getBlock: async () => ({ blockID: '${NILE_GENESIS}', block_header: { raw_data: {} } }),
    getCurrentBlock: async () => ({ blockID: '${NILE_GENESIS}', block_header: { raw_data: { number: 7000, timestamp: 1 } } }),
    getBalance: async () => 10_000_000,
    getAccount: async () => ({ balance: 10_000_000 }),
    getNodeInfo: async () => ({}),
    getTransaction: async (txId) => ({ txID: txId }),
    sign: async (transaction) => {
      state.signCalls++
      if (state.holdSign) await new Promise(resolve => { state.finishSign = resolve })
      return { ...transaction, signature: ['mock-signature'] }
    },
    sendRawTransaction: async (transaction) => {
      const index = state.broadcasts++
      return {
        result: true,
        transaction: {
          ...transaction,
          txID: txIds[index],
          contract_address: contractAddresses[index]
        }
      }
    },
    // TronWeb's helper is the product-facing FullNode status API. Delegate to
    // request() so the test can prove which RPC endpoint drove the DOM state.
    getUnconfirmedTransactionInfo: async (txId) =>
      fullNode.request('wallet/gettransactioninfobyid', { value: txId })
  }, { get (target, property) { return property in target ? target[property] : (async () => undefined) } })

  window.tronWeb = new Proxy({
    ready: true,
    defaultAddress: {
      base58: '${ACCOUNT}',
      hex: '410000000000000000000000000000000000000000'
    },
    fullNode,
    solidityNode: { host: fullNode.host },
    eventServer: { host: fullNode.host },
    setHeader: () => {},
    trx,
    transactionBuilder: new Proxy({
      createSmartContract: async () => ({ raw_data: {}, visible: true }),
      triggerSmartContract: async () => ({ result: { result: true }, transaction: { raw_data: {} } })
    }, { get (target, property) { return property in target ? target[property] : (async () => undefined) } }),
    address: {
      toHex: (address) => address,
      fromHex: (address) => address,
      fromPrivateKey: () => '${ACCOUNT}'
    },
    contract: () => ({ at: async () => ({}) }),
    isAddress: () => true
  }, { get (target, property) { return property in target ? target[property] : (() => undefined) } })
  trx.tronWeb = window.tronWeb
  window.tronLink = {
    ready: true,
    tronWeb: window.tronWeb,
    request: async () => [window.tronWeb.defaultAddress.base58],
    on: () => {},
    removeListener: () => {}
  }
})()
`

export async function compileStorageOnInjected (page: Page) {
  // Bind the injected provider before spending time in solc. This mirrors the
  // real flow (connect wallet, then compile/deploy) and prevents a background
  // VM refresh from winning the initial environment switch.
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  const environment = page.locator('#selectExEnvOptions')
  await environment.waitFor({ state: 'visible', timeout: 15_000 })
  if (await environment.inputValue() !== 'injected') await environment.selectOption('injected')
  await expect(environment).toHaveValue('injected')
  await expect.poll(() => page.locator('#txorigin option').count(), { timeout: 15_000 }).toBeGreaterThan(0)

  await ensureFilePanel(page)
  const storage = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await storage.isVisible().catch(() => false)) {
    await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  }
  await storage.click()

  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 60_000 })

  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await expect(environment).toHaveValue('injected')

  // Do not reinject provider identity after compilation.
}

