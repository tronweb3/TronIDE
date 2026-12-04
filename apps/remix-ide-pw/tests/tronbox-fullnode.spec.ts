import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, expandRunModule } from './helpers'

// Browser-level read-only regression for the D10 diagnostics card. The fixture
// is an in-page provider, so no wallet approval, chain write, or remote node is
// contacted while the real RunTab/lazy UI path is exercised.
const FULLNODE_FIXTURE = `
(() => {
  const fullNode = {
    host: 'https://fullnode-fixture.invalid',
    headers: {},
    request: async (path) => {
      if (path === 'wallet/getnodeinfo') return { configNodeInfo: { codeVersion: 'FixtureNode-4.8.2', p2pVersion: 'fixture-p2p' }, machineInfo: { javaVersion: '17.0.19' }, block: '7000' }
      if (path === 'wallet/getchainparameters') return [{ key: 'getAllowTvmPrague', value: 1 }, { key: 'getEnergyFee', value: 100 }]
      return {}
    }
  }
  const trx = new Proxy({
    getNodeInfo: async () => fullNode.request('wallet/getnodeinfo'),
    getChainParameters: async () => fullNode.request('wallet/getchainparameters')
  }, { get (target, property) { return property in target ? target[property] : (async () => undefined) } })
  const tronWeb = new Proxy({
    ready: true,
    defaultAddress: { base58: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', hex: '410000000000000000000000000000000000000000' },
    fullNode,
    solidityNode: fullNode,
    eventServer: fullNode,
    trx,
    setHeader: () => {},
    address: { toHex: (value) => value, fromHex: (value) => value },
    isAddress: () => true
  }, { get (target, property) { return property in target ? target[property] : (() => undefined) } })
  window.tronWeb = tronWeb
  window.tronLink = { ready: true, tronWeb, request: async () => [tronWeb.defaultAddress.base58], on: () => {}, removeListener: () => {} }
})()
`

test('D10: read-only FullNode diagnostics render bounded identity and health', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(FULLNODE_FIXTURE)
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await page.locator('#selectExEnvOptions').selectOption('injected')

  const card = page.locator('[data-id="tronBoxFullNodeIntegrationCard"]')
  await expect(card).toBeVisible()
  await expandRunModule(page, 'tronBoxFullNodeIntegrationCard')
  await expect(card.locator('[data-id="tronBoxConnectionHelp"]')).toContainText('Local compile, test and deploy through a helper are not available here.')
  await expect(card.locator('[data-id="fullNodeWizardRefresh"]')).toBeEnabled()
  await card.locator('[data-id="fullNodeWizardRefresh"]').click()
  await expect(card.locator('[data-id="fullNodeWizardStatus"]')).toHaveAttribute('data-status', 'ready')
  await expect(card.locator('[data-id="fullNodeWizardEndpoint"]')).toContainText('https://fullnode-fixture.invalid')
  await expect(card.locator('[data-id="fullNodeWizardIdentity"]')).toContainText('node FixtureNode-4.8.2')
  await expect(card.locator('[data-id="fullNodeWizardIdentity"]')).toContainText('Java 17.0.19')
  await expect(card.locator('[data-id="fullNodeWizardHealth"]')).toContainText('2 chain parameter(s)')
  await expect(card.locator('[data-id="fullNodeWizardMessage"]')).toContainText('completed')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await expect(card.locator('[data-id="fullNodeWizardRefresh"]')).toBeDisabled()
  await expect(card.locator('[data-id="fullNodeWizardMessage"]')).toContainText('Injected TronWeb')
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(card.locator('[data-id="fullNodeWizardRefresh"]')).toBeEnabled()
})
