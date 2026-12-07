import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler } from './helpers'
import { createHash } from 'node:crypto'
import fixtures from './fixtures/qa278-oz.json'
function base58 (address: string) {
  if (address.startsWith('T')) return address
  const bytes = Buffer.from('41' + address.replace(/^0x/, ''), 'hex'); const checksum = createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest().subarray(0, 4)
  let n = BigInt('0x' + Buffer.concat([bytes, checksum]).toString('hex')); let result = ''; const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  while (n) { result = alphabet[Number(n % 58n)] + result; n /= 58n }; return result
}
for (const version of ['4.9.6', '5.0.2']) {
  test(`QA278 actual official OZ ${version} upgrades a new owned VM proxy and retains state @gate`, async ({ page }, info) => {
    test.setTimeout(180000)
    const sources = fixtures[version].sources
    await page.route('https://raw.githubusercontent.com/OpenZeppelin/**', route => {
      const body = sources[route.request().url()]
      return route.fulfill({ status: body ? 200 : 404, contentType: 'text/plain', body: body || 'Unexpected upstream import' })
    })
    await page.route(/https:\/\/unpkg.com\/@openzeppelin\/contracts(?:@[^/]+)?\//, route => {
      const suffix = route.request().url().replace(/^https:\/\/unpkg.com\/@openzeppelin\/contracts(?:@[^/]+)?\//, '')
      const body = sources[`https://raw.githubusercontent.com/OpenZeppelin/openzeppelin-contracts/v${version}/contracts/${suffix}`]
      return route.fulfill({ status: body ? 200 : 404, contentType: 'text/plain', body: body || 'Unexpected OZ import' })
    })
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    const base = `https://raw.githubusercontent.com/OpenZeppelin/openzeppelin-contracts-upgradeable/v${version}/contracts/`
    const source = `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nimport "${base}proxy/utils/UUPSUpgradeable.sol";\nimport "${base}access/OwnableUpgradeable.sol";\ncontract OwnedBoxV1 is UUPSUpgradeable, OwnableUpgradeable {\nuint256 public value; constructor() { _disableInitializers(); }\nfunction initialize(uint256 n) public initializer { __Ownable_init(${version.startsWith('5') ? 'msg.sender' : ''}); __UUPSUpgradeable_init(); value=n; }\nfunction version() public pure virtual returns(uint256) { return 1; }\nfunction _authorizeUpgrade(address) internal override onlyOwner {}\n}\ncontract OwnedBoxV2 is OwnedBoxV1 { function version() public pure override returns(uint256) { return 2; } }`
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'OfficialOZ.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('[data-id="treeViewLitreeViewItemOfficialOZ.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('OwnedBoxV2', { timeout: 60000 })
    await ensureSidePanel(page, 'udapp', '#runTabView'); await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
    const account = await page.locator('#txorigin').inputValue()
    const select = page.locator('#runTabView select[class^="contractNames"]'); await select.selectOption('OwnedBoxV1')
    await page.locator('[data-id="uupsDeployProxyToggle"]').check()
    const deploy = page.locator('[data-id="uupsProxyDeploymentPanel"]'); await deploy.locator('input[data-id="uint256 n"]').fill('278')
    await deploy.getByRole('button', { name: 'Deploy with Proxy', exact: true }).click(); await page.locator('#modal-footer-ok').click()
    const instances = page.locator('.instance'); const original = instances.filter({ hasText: 'OwnedBoxV1 (ERC1967Proxy)' })
    await expect(original).toHaveCount(1, { timeout: 60000 }); const proxy = String(await original.getAttribute('id')).replace(/^instance/, '')
    const attempts = page.locator('[data-id="transactionAttemptGroup"]'); await expect(attempts).toHaveCount(2); await expect(attempts.nth(1)).toHaveAttribute('data-status', 'success')
    await original.locator('[data-id="universalDappUiTitleExpander"]').click()
    await original.locator('button[title="value - call"]', { hasText: /^value$/ }).click(); await expect(original).toContainText(/uint256:\s*278/)
    await original.locator('button[title="version - call"]', { hasText: /^version$/ }).click(); await expect(original).toContainText(/uint256:\s*1/)
    await select.selectOption('OwnedBoxV2'); await page.locator('[data-id="uupsUpgradeProxyToggle"]').check()
    const upgrade = page.locator('[data-id="uupsProxyUpgradePanel"]'); await upgrade.locator('[data-id="uupsProxyAddress"]').fill(proxy)
    await upgrade.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click(); await expect(page.locator('#modal-body-id')).toContainText(proxy.toLowerCase())
    // Cancellation is a true deployed-proxy control, not just a valid address.
    await page.locator('#modal-footer-cancel').click(); await expect(attempts).toHaveCount(2)
    await upgrade.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click(); await page.locator('#modal-footer-ok').click()
    const upgraded = instances.filter({ hasText: 'OwnedBoxV2 (Upgraded ERC1967Proxy)' }); await expect(upgraded).toHaveCount(1, { timeout: 60000 })
    await expect(upgraded).toHaveAttribute('id', new RegExp('^instance' + proxy + '$', 'i')); await expect(attempts).toHaveCount(4); await expect(attempts.nth(3)).toHaveAttribute('data-status', 'success')
    await upgraded.locator('[data-id="universalDappUiTitleExpander"]').click()
    await upgraded.locator('button[title="value - call"]', { hasText: /^value$/ }).click(); await expect(upgraded).toContainText(/uint256:\s*278/)
    await upgraded.locator('button[title="version - call"]', { hasText: /^version$/ }).click(); await expect(upgraded).toContainText(/uint256:\s*2/)
    await upgraded.locator('button[title="owner - call"]', { hasText: /^owner$/ }).click()
    // owner is returned in TRON base58 by the production decoder; assert the
    // selected account bytes independently rather than accepting any address.
    await expect(upgraded).toContainText(base58(account))
    await expect(page.locator('[data-id="terminalJournal"]')).toContainText(version.startsWith('5') ? '5.x upgradeToAndCall' : '4.x upgradeTo')
    await info.attach('official-oz-readback', { body: JSON.stringify({ version, account, proxy, state: await upgraded.innerText(), attempts: await attempts.evaluateAll(es => es.map(e => e.getAttribute('data-status'))), sources: Object.keys(sources), layer: 'actual VM / official pinned unmodified OZ code; HTTP fixture only imports; no wallet signatures' }), contentType: 'application/json' })
  })
}
