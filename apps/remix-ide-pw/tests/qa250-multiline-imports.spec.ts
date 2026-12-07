import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, ensureSidePanel, useBuiltinCompiler, getEditorText } from './helpers'

for (const variant of ['raw', 'gist']) {
  test(`QA250 #75 ${variant} multiline relative imports compile without npm fallback`, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    const root = variant === 'raw' ? 'https://raw.githubusercontent.com/qa250/repo/main/src/' : 'https://gist.githubusercontent.com/qa250/id/raw/rev/'
    const main = variant === 'raw' ? root + 'Main.sol' : 'https://gist.github.com/qa250/id/raw/rev/Main.sol'
    const source = variant === 'raw'
      ? 'pragma solidity ^0.8.0; import {\n DepC\n} from "./DepC.sol"; contract QA75Main is DepC {}'
      : 'pragma solidity ^0.8.0; import /* comment */ {\r\n DepC as Alias\r\n} from \'./DepC.sol\'; contract QA75Main is Alias {}'
    const requests: string[] = []
    const npm: string[] = []
    await page.route(root + '**', route => {
      const url = route.request().url(); requests.push(url)
      return route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        contentType: 'text/plain',
        body: url === root + 'DepC.sol'
          ? 'pragma solidity ^0.8.0; contract DepC { function value() external pure returns(uint) {return 75;} }'
          : source
      })
    })
    await page.route('https://unpkg.com/**', route => { npm.push(route.request().url()); return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'No npm fallback is permitted in this fixture' }) })
    try {
      await page.goto('/#version=builtin&url=' + encodeURIComponent(main), { waitUntil: 'domcontentloaded' })
      await dismissWelcomeModal(page)
      await expect.poll(() => getEditorText(page)).toContain('contract QA75Main')
      await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
      await page.locator('[data-id=compilerContainerCompileBtn]').click()
      await expect.poll(() => requests).toContain(root + 'DepC.sol')
      await expect(page.locator('[data-id=compiledContracts]')).toContainText('QA75Main', { timeout: 45000 })
      expect(npm).toEqual([])
      expect(await getEditorText(page)).toContain(root + 'DepC.sol')
    } finally {
      await info.attach('import-requests', { body: JSON.stringify({ variant, main, expectedChild: root + 'DepC.sol', requests, npm }), contentType: 'application/json' })
    }
  })
}
