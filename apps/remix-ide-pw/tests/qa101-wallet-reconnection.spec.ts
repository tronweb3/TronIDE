import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel } from './helpers'
import { ACCOUNT, MOCK_FULLNODE } from './fixtures/qa100-pending-wallet'

async function installRecoverableWallet (page: Page, live: boolean) {
  await blockCompilerSources(page)
  await page.addInitScript(MOCK_FULLNODE)
  await page.addInitScript((initiallyLive) => {
    const state = { live: initiallyLive, calls: 0, successes: 0, firstCallAt: 0 }
    ;(window as any).__recoverWallet = state
    const configure = () => {
      if (!(window as any).tronLink) { setTimeout(configure, 0); return }
      ;(window as any).tronLink.request = async ({ method }) => {
        if (method === 'tron_disconnect') return { code: 200 }
        state.calls++
        state.firstCallAt ||= Date.now()
        if (!state.live) return new Promise(() => {})
        state.successes++
        ;(window as any).tronLink.ready = true
        return [(window as any).tronWeb.defaultAddress.base58]
      }
    }
    configure()
  }, live)
  await gotoHome(page)
}

async function reconnectThroughSelector (page: Page) {
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('JavaScript VM (Tron)')
  const before = await page.evaluate(() => (window as any).__recoverWallet.successes)
  // Make the existing provider perform a fresh permission request rather than
  // taking the adapter's already-authorized cached-account shortcut.
  await page.evaluate(() => {
    ;(window as any).__recoverWallet.live = true
    ;(window as any).tronLink.ready = false
  })
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
  await expect.poll(() => page.evaluate(() => (window as any).__recoverWallet.successes)).toBeGreaterThan(before)
  await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText(/nile/i)
}

test('@gate successful selector reconnection updates a previously timed-out wallet header', async ({ page }) => {
  await installRecoverableWallet(page, false)
  const header = page.locator('[data-id="headerWalletConnect"]')
  await expect.poll(() => page.evaluate(() => (window as any).__recoverWallet.calls)).toBeGreaterThan(0)
  // Cross the real 8s bridge deadline. Cached address and HTTP node success
  // alone must not revive the wallet before it actually answers.
  await page.waitForTimeout(await page.evaluate(() => Math.max(0, (window as any).__recoverWallet.firstCallAt + 9000 - Date.now())))
  await expect(header).toHaveText('Connect Wallet', { timeout: 20000 })
  await page.waitForTimeout(3500)
  await expect(header).toHaveText('Connect Wallet')
  expect(await page.evaluate(() => sessionStorage.getItem('tronide.wallet.manuallyDisconnected'))).toBeNull()

  await reconnectThroughSelector(page)
  await expect(header).toContainText('T9yD14…HxuWwb · Nile')
  await expect(page.locator('[data-id="landingWalletStatus"]')).toHaveText('Wallet: TronLink connected')
})

test('@gate a late connection notification does not override explicit header disconnect', async ({ page }) => {
  await installRecoverableWallet(page, true)
  const header = page.locator('[data-id="headerWalletConnect"]')
  await expect(header).toContainText('T9yD14…HxuWwb · Nile')
  await header.click()
  await page.locator('[data-id="headerWalletDisconnect"]').click()
  await expect(header).toHaveAccessibleName('Connect Wallet')
  expect(await page.evaluate(() => sessionStorage.getItem('tronide.wallet.manuallyDisconnected'))).toBe('1')

  // The execution context deliberately blocks selector reconnection after a
  // manual disconnect. Exercise a late success notification at the header's
  // event boundary instead; the real producer is covered in the first test.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('tronideInjectedWalletConnected', {
    detail: { provider: (window as any).tronLink, account: (window as any).tronWeb.defaultAddress.base58 }
  })))
  await page.waitForTimeout(3500)
  await expect(header).toHaveAccessibleName('Connect Wallet')
  expect(await page.evaluate(() => sessionStorage.getItem('tronide.wallet.manuallyDisconnected'))).toBe('1')
  await header.click()
  await expect(header).toContainText('T9yD14…HxuWwb · Nile')
  expect(await page.evaluate(() => sessionStorage.getItem('tronide.wallet.manuallyDisconnected'))).toBeNull()
})
