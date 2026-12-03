import fs from 'node:fs'
import { test, expect, Page } from '@playwright/test'
import { ethers } from 'ethers'
import { dismissWelcomeModal, useBuiltinCompiler, openAIAdvancedSettings } from './helpers'
import { ACCOUNT, MOCK_FULLNODE, SUCCESS_TX } from './fixtures/qa100-pending-wallet'

// Public UI reaches the real product runner. Only the wallet/node boundary is
// synthetic; no paid calls, real signatures, or broadcasts are permitted.
test.setTimeout(180_000)

const SOURCE = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\nabstract contract UUPSUpgradeable { function upgradeTo(address) external {} }\ncontract UpgradeTarget is UUPSUpgradeable {}'
const PROXY = 'TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD'

async function boot (page: Page, mode: string, action = 'upgrade') {
  const configure = ({ mode, modern }) => {
    const w = window as any
    const state = w.__fullNodeStatusFixture
    state.constantCalls = []
    state.upgradeCalls = []
    state.mode = mode
    // The target verifier uses the same FullNode JSON-RPC boundary. Keep
    // a deployed non-self implementation in the fixture and mutate it only
    // after a successful upgrade receipt, never at signing/submission.
    state.proxyImplementation = 'ab'.repeat(20)
    const request = w.tronWeb.fullNode.request.bind(w.tronWeb.fullNode)
    w.tronWeb.fullNode.request = async (path, body, verb) => {
      if (path !== 'jsonrpc') return request(path, body, verb)
      state.rpcPaths.push(path + ':' + body.method)
      if (body.method === 'eth_getCode') return { jsonrpc: '2.0', id: body.id, result: '0x6000' }
      if (body.method === 'eth_getStorageAt' && body.params[1] === '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc') return { jsonrpc: '2.0', id: body.id, result: '0x' + '0'.repeat(24) + state.proxyImplementation }
      throw new Error('Unexpected proxy read RPC')
    }
    w.tronWeb.transactionBuilder.triggerSmartContract = async (address, selector, options) => {
      if (options?._isConstant) {
        state.constantCalls.push({ address, selector, options })
        if (selector !== 'UPGRADE_INTERFACE_VERSION()') throw new Error('Unexpected synthetic constant selector: ' + selector)
        if (state.mode === 'nile-revert') throw new Error('Send transaction failed: REVERT opcode executed')
        if (state.mode === '429' || state.mode === '503') {
          const status = Number(state.mode)
          throw Object.assign(new Error('Request failed with status code ' + status), { response: { status }, status })
        }
        return { result: { result: true }, constant_result: [state.mode === 'modern' ? modern : ''] }
      }
      state.upgradeCalls.push({ address, selector, options })
      if (!['upgradeTo(address)', 'upgradeToAndCall(address,bytes)'].includes(selector)) throw new Error('Unexpected synthetic write selector: ' + selector)
      return { result: { result: true }, transaction: { raw_data: {}, visible: true } }
    }
  }
  await page.addInitScript({ content: MOCK_FULLNODE + ';(' + configure.toString() + ')(' + JSON.stringify({ mode, modern: ethers.utils.defaultAbiCoder.encode(['string'], ['5.0.0']).slice(2) }) + ')' })
  // Any accidentally unmocked public node traffic is blocked; no real wallet.
  await page.route('https://nile.trongrid.io/**', r => r.abort())
  const source = mode === 'library' ? SOURCE.replace('contract UpgradeTarget is UUPSUpgradeable {}', 'library RequiredLib { function initial() external pure returns(uint) { return 7; } } contract UpgradeTarget is UUPSUpgradeable { uint public value; constructor() { value=RequiredLib.initial(); } function initialize() external {} }') : SOURCE
  const code = action === 'deploy' ? source.replace('contract UpgradeTarget is UUPSUpgradeable {}', 'contract UpgradeTarget is UUPSUpgradeable { function initialize() external {} }') : source
  await page.goto('/#code=' + encodeURIComponent(Buffer.from(code).toString('base64')) + '&' + action + 'Proxy=true', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('UpgradeTarget', { timeout: 60000 })
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('UpgradeTarget')
  await expect(page.locator(`[data-id="${action === 'deploy' ? 'uupsDeployProxyToggle' : 'uupsUpgradeProxyToggle'}"]`)).toBeChecked()
  if (action === 'upgrade') await page.locator('[data-id="uupsProxyAddress"]').fill(PROXY)
}

for (const action of ['deploy', 'upgrade']) {
  for (const outcome of ['refused', 'reverted', 'unknown']) {
    test(`QA214 ${action} proxy ${outcome} exposes only a safe second-step retry`, { tag: '@gate' }, async ({ page }, info) => {
      await boot(page, 'modern', action)
      await page.evaluate(({ outcome }) => {
        const w = window as any
        const s = w.__fullNodeStatusFixture
        s.creations = []
        w.tronWeb.transactionBuilder.createSmartContract = async options => { s.creations.push(options); return { raw_data: {}, visible: true } }
        w.tronWeb.trx.sign = async tx => {
          s.signCalls++
          if (outcome === 'refused' && s.signCalls === 2) throw Object.assign(new Error('User rejected the request.'), { code: 'USER_REJECTED' })
          return { ...tx, txID: String(s.signCalls).repeat(64), signature: ['synthetic'] }
        }
        w.tronWeb.trx.sendRawTransaction = async transaction => {
          s.broadcasts++
          if (outcome === 'unknown' && s.broadcasts === 2) throw new Error('Network Error')
          return { result: true, transaction }
        }
        w.tronWeb.trx.getUnconfirmedTransactionInfo = async id => {
          // Receipt resolvers may query the same hash with a 0x prefix.
          // Reading implementation tx1 must never mutate the proxy slot.
          s.receiptQueries ||= []; s.receiptQueries.push(id)
          id = String(id).replace(/^0x/i, '')
          s.statusRpcCalls[id] = (s.statusRpcCalls[id] || 0) + 1
          const result = outcome === 'reverted' && id[0] === '2' ? 'REVERT' : 'SUCCESS'
          if (id[0] !== '1' && result === 'SUCCESS') s.proxyImplementation = '1'.repeat(40)
          return { id, blockNumber: 7001, contract_address: '41' + id[0].repeat(40), contractResult: [''], receipt: { result } }
        }
      }, { outcome })
      await page.getByRole('button', { name: action === 'deploy' ? 'Deploy with Proxy' : 'Upgrade Proxy', exact: true }).click()
      await page.getByRole('button', { name: 'Proceed', exact: true }).click()
      const groups = page.locator('[data-id="transactionAttemptGroup"]')
      await expect(groups).toHaveCount(2)
      await expect(groups.first()).toHaveAttribute('data-status', 'success')
      await expect(groups.nth(1)).toHaveAttribute('data-status', outcome === 'unknown' ? 'unknown' : 'error')
      const retry = groups.nth(1).locator('[data-id="transactionAttemptRetry"]')
      if (outcome === 'unknown') {
        await expect(retry).toHaveCount(0)
        expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(2)
      } else {
        await expect(retry).toBeVisible()
        await retry.click()
        await expect(groups).toHaveCount(3)
        await expect(groups.nth(2)).toHaveAttribute('data-status', 'success')
        await expect(groups.nth(2)).toContainText('Retry of Attempt 2')
      }
      const evidence = await page.evaluate(() => {
        const s = (window as any).__fullNodeStatusFixture
        return { signs: s.signCalls, sends: s.broadcasts, creations: s.creations, upgrades: s.upgradeCalls, history: JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]') }
      })
      expect(evidence.signs).toBe(outcome === 'unknown' ? 2 : 3)
      if (action === 'deploy') {
        expect(evidence.creations).toHaveLength(outcome === 'unknown' ? 2 : 3)
        if (outcome !== 'unknown') expect(evidence.creations[2].bytecode).toBe(evidence.creations[1].bytecode)
      } else {
        expect(evidence.creations).toHaveLength(1)
        expect(evidence.upgrades).toHaveLength(outcome === 'unknown' ? 1 : 2)
        if (outcome !== 'unknown') expect(evidence.upgrades[1]).toEqual(evidence.upgrades[0])
      }
      await info.attach('second-step-identity-and-transactions', { body: JSON.stringify(evidence), contentType: 'application/json' })
    })
  }
}

for (const mode of ['modern', 'legacy', 'nile-revert', '429', '503']) {
  test('@gate proxy version probe ' + mode + ' preserves the upgrade decision boundary', async ({ page }, info) => {
    await boot(page, mode)
    await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
    await page.getByRole('button', { name: 'Proceed', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
    await page.evaluate(id => (window as any).__fullNodeStatusFixture.release(id, 'SUCCESS'), SUCCESS_TX)
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.constantCalls.length)).toBe(1)
    // Observe a terminal decision: an upgrade request, or a user-visible refusal.
    await page.waitForFunction(() => (window as any).__fullNodeStatusFixture.upgradeCalls.length > 0 || document.body.innerText.includes('Proxy upgrade not sent'))
    const observed = await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      return { mode: s.mode, constantCalls: s.constantCalls, upgradeCalls: s.upgradeCalls, broadcasts: s.broadcasts, signCalls: s.signCalls, journal: document.querySelector('#journal')?.textContent, modal: document.querySelector('[data-id="modalDialogContainer"]')?.textContent }
    })
    fs.writeFileSync(info.outputPath('decision.json'), JSON.stringify(observed, null, 2))
    await page.screenshot({ path: info.outputPath('decision.png') })
    expect(observed.constantCalls).toHaveLength(1)
    if (mode === '429' || mode === '503') {
      expect(observed.upgradeCalls, 'Transport failures must not authorize a guessed legacy write').toHaveLength(0)
      expect(observed.broadcasts).toBe(1)
    } else {
      expect(observed.upgradeCalls).toHaveLength(1)
      expect(observed.upgradeCalls[0].selector).toBe(mode === 'modern' ? 'upgradeToAndCall(address,bytes)' : 'upgradeTo(address)')
    }
  })
}

const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\nabstract contract UUPSUpgradeable { function upgradeTo(address) external {} }\ncontract ReviewProxy is UUPSUpgradeable { uint public value; function initialize(uint v) external {value=v;} }'

async function review (page: Page, enabled: boolean) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  await openAIAdvancedSettings(page)
  const toggle = page.locator('[data-id="aiReviewModeToggle"]')
  if (enabled) await toggle.check()
  else {
    // Leaving Review acknowledges an asynchronous checked save. Observe its
    // completed public state instead of setChecked's immediate DOM check.
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
  }
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText(enabled ? 'Enabled:' : 'Disabled:')
  await header.click()
}

for (const run of [1]) {
  test('@gate review refusal releases proxy busy state before retry ' + run, async ({ page }, info) => {
    await page.goto('/#code=' + encodeURIComponent(Buffer.from(source).toString('base64')) + '&deployProxy=true', { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('ReviewProxy', { timeout: 60000 })
    await page.locator('#icon-panel div[plugin="udapp"]').click()
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('ReviewProxy')
    await expect(page.locator('[data-id="uupsDeployProxyToggle"]')).toBeChecked()
    await page.locator('[data-id="uupsProxyDeploymentPanel"] input[data-id="uint256 v"]').fill('42')
    await review(page, true)
    await page.getByRole('button', { name: 'Deploy with Proxy', exact: true }).click()
    await page.getByRole('button', { name: 'Proceed', exact: true }).click()
    const modal = page.locator('[data-id="modalDialogContainer"]')
    await expect(modal).toContainText('Review mode')
    const refused = await modal.innerText()
    await expect(page.locator('.instance')).toHaveCount(0)
    await page.locator('#modal-footer-ok').click()
    await review(page, false)
    await page.getByRole('button', { name: 'Deploy with Proxy', exact: true }).click()
    await expect(modal).toBeVisible()
    const second = await modal.innerText()
    fs.writeFileSync(info.outputPath('review-retry.json'), JSON.stringify({ refused, second, instances: await page.locator('.instance').count(), journal: await page.locator('#journal').innerText() }, null, 2))
    await page.screenshot({ path: info.outputPath('review-retry.png') })
    expect(second).not.toContain('already in progress')
    await expect(page.getByRole('button', { name: 'Proceed', exact: true })).toBeVisible()
    // Retrying explicitly completes both VM transactions; leaving Review mode alone did not send them.
    await page.getByRole('button', { name: 'Proceed', exact: true }).click()
    await expect(page.locator('.instance')).toHaveCount(2, { timeout: 30000 })
  })
}

test('@gate legacy VM proxy remains upgradeable after a missing version selector', async ({ page }) => {
  const legacy = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
abstract contract UUPSUpgradeable {
  function upgradeTo(address next) external {
    assembly { sstore(0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc, next) }
  }
}
contract LegacyBox is UUPSUpgradeable {
  uint public value;
  bool private initialized;
  function initialize(uint n) external { require(!initialized); initialized = true; value = n; }
  function version() external pure returns(uint) { return 1; }
}`
  await page.goto('/#code=' + encodeURIComponent(Buffer.from(legacy).toString('base64')) + '&deployProxy=true', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  const compile = async () => {
    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await useBuiltinCompiler(page)
    const button = page.locator('[data-id="compilerContainerCompileBtn"]')
    await button.click()
    await expect(button.locator('i.remixui_icon')).toHaveAttribute('title', 'compiling...')
    await expect(button.locator('i.remixui_icon')).not.toHaveAttribute('title', 'compiling...', { timeout: 60000 })
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('LegacyBox')
    await page.locator('#icon-panel div[plugin="udapp"]').click()
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('LegacyBox')
  }
  await compile()
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('[data-id="uupsProxyDeploymentPanel"] input[data-id="uint256 n"]').fill('42')
  await page.getByRole('button', { name: 'Deploy with Proxy', exact: true }).click()
  await page.getByRole('button', { name: 'Proceed', exact: true }).click()
  const proxy = page.locator('.instance').filter({ hasText: 'LegacyBox (ERC1967Proxy)' })
  await expect(proxy).toBeVisible({ timeout: 30000 })
  const address = String(await proxy.getAttribute('id')).replace(/^instance/, '')
  await proxy.locator('[data-id="universalDappUiTitleExpander"]').click()
  await proxy.getByRole('button', { name: 'value', exact: true }).click()
  await expect(proxy.locator('[data-contract-call-result="read"]').filter({ hasText: 'uint256: 42' })).toHaveCount(1)
  await page.locator('#input').evaluate((el: any, value) => el.editor.session.setValue(value), legacy.replace('return 1;', 'return 2;'))
  await compile()
  await page.locator('[data-id="uupsUpgradeProxyToggle"]').check()
  await page.locator('[data-id="uupsProxyAddress"]').fill(address)
  await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(2)
  await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
  await page.getByRole('button', { name: 'Proceed', exact: true }).click()
  const upgraded = page.locator('.instance').filter({ hasText: 'LegacyBox (Upgraded ERC1967Proxy)' })
  await expect(upgraded).toBeVisible({ timeout: 30000 })
  expect(String(await upgraded.getAttribute('id')).replace(/^instance/, '')).toBe(address)
  await upgraded.locator('[data-id="universalDappUiTitleExpander"]').click()
  await upgraded.getByRole('button', { name: 'version', exact: true }).click()
  await expect(upgraded.locator('[data-contract-call-result="read"]').filter({ hasText: 'uint256: 2' })).toHaveCount(1)
  await upgraded.getByRole('button', { name: 'value', exact: true }).click()
  await expect(upgraded.locator('[data-contract-call-result="read"]').filter({ hasText: 'uint256: 42' })).toHaveCount(1)
})

test('QA214 refusing a linked library releases both proxy flow locks', { tag: '@gate' }, async ({ page }, info) => {
  await boot(page, 'library', 'deploy')
  await page.evaluate(() => {
    const w = window as any
    w.tronWeb.trx.sign = async () => {
      w.__fullNodeStatusFixture.signCalls++
      throw Object.assign(new Error('User rejected the request.'), { code: 'USER_REJECTED' })
    }
  })
  await page.getByRole('button', { name: 'Deploy with Proxy', exact: true }).click()
  await page.getByRole('button', { name: 'Proceed', exact: true }).click()
  const disclosure = page.locator('[data-id="automaticLibraryDeploymentConfirmation"]')
  await expect(disclosure).toHaveAttribute('data-library-count', '1'); await expect(disclosure).toContainText('2 transactions in total.'); await expect(disclosure).toContainText('RequiredLib')
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(0)
  await page.getByRole('button', { name: 'Deploy libraries and contract', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(1)
  await expect(page.locator('#journal')).toContainText('Nothing was broadcast')
  const modal = page.locator('[data-id="modalDialogContainer"]')
  if (await modal.isVisible()) await page.locator('#modal-footer-ok').click()
  for (const action of ['deploy', 'upgrade']) {
    if (action === 'upgrade') {
      await page.locator('[data-id="uupsUpgradeProxyToggle"]').check()
      await page.locator('[data-id="uupsProxyAddress"]').fill(PROXY)
    }
    await page.getByRole('button', { name: action === 'deploy' ? 'Deploy with Proxy' : 'Upgrade Proxy', exact: true }).click()
    await expect(modal).not.toContainText('already in progress')
    await expect(page.getByRole('button', { name: 'Proceed', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  }
  const evidence = await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, broadcasts: (window as any).__fullNodeStatusFixture.broadcasts, journal: document.querySelector('#journal')?.textContent }))
  expect(evidence).toMatchObject({ signs: 1, broadcasts: 0 })
  await info.attach('library-refusal-and-recovered-dialogs', { body: JSON.stringify(evidence), contentType: 'application/json' })
})

test('QA278 injected target RPC failure refuses before any wallet request and a later review recovers @gate', async ({ page }) => {
  await boot(page, 'modern')
  await page.evaluate(() => {
    const w = window as any; const original = w.tronWeb.fullNode.request.bind(w.tronWeb.fullNode)
    w.__qa278RestoreRpc = () => { w.tronWeb.fullNode.request = original }
    w.tronWeb.fullNode.request = (path, ...args) => {
      if (path === 'jsonrpc') throw new Error('SYNTHETIC_PRIVATE_PROVIDER_DETAIL')
      return original(path, ...args)
    }
  })
  await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
  await expect(page.locator('#modal-body-id')).toHaveText('Unable to verify the proxy contract; check the provider connection and try again. No transaction was sent.')
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0)
  await expect(page.locator('.instance')).toHaveCount(0)
  expect(await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))).toEqual({ signs: 0, sends: 0 })
  await page.locator('#modal-footer-ok').click()
  await page.evaluate(() => (window as any).__qa278RestoreRpc())
  await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(0)
})

for (const phase of ['before-upgrade', 'after-receipt']) {
  test(`QA278 injected ${phase} target failure preserves transaction evidence without phantom upgrade @gate`, async ({ page }, info) => {
    await boot(page, 'modern')
    await page.evaluate(phase => {
      const w = window as any; const s = w.__fullNodeStatusFixture; s.creations = []; s.targetRefused = false
      const original = w.tronWeb.fullNode.request.bind(w.tronWeb.fullNode)
      w.tronWeb.fullNode.request = (path, body, verb) => {
        if (path === 'jsonrpc' && s.targetRefused) { s.targetRefused = false; throw new Error('SYNTHETIC_POST_DEPLOY_READ_FAILURE') }
        return original(path, body, verb)
      }
      w.tronWeb.transactionBuilder.createSmartContract = async options => { s.creations.push(options); return { raw_data: {}, visible: true } }
      w.tronWeb.trx.sign = async tx => { s.signCalls++; return { ...tx, txID: String(s.signCalls).repeat(64), signature: ['synthetic'] } }
      w.tronWeb.trx.sendRawTransaction = async transaction => { s.broadcasts++; return { result: true, transaction } }
      w.tronWeb.trx.getUnconfirmedTransactionInfo = async id => {
        // Receipt resolvers may query the same hash with a 0x prefix.
        // Reading implementation tx1 must never mutate the proxy slot.
        s.receiptQueries ||= []; s.receiptQueries.push(id)
        id = String(id).replace(/^0x/i, '')
        if (id[0] === '1' && phase === 'before-upgrade' && !s.targetFaultArmed) { s.targetFaultArmed = true; s.targetRefused = true }
        if (id[0] === '2' && phase === 'before-upgrade') s.proxyImplementation = '1'.repeat(40)
        return { id, blockNumber: 7001, contract_address: '41' + id[0].repeat(40), contractResult: [''], receipt: { result: 'SUCCESS' } }
      }
    }, phase)
    await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
    await page.getByRole('button', { name: 'Proceed', exact: true }).click()
    const groups = page.locator('[data-id="transactionAttemptGroup"]')
    await expect(groups).toHaveCount(2)
    await expect(groups.first()).toHaveAttribute('data-status', 'success')
    if (phase === 'before-upgrade') {
      await expect(groups.nth(1)).toHaveAttribute('data-status', 'error')
      await expect(page.locator('#modal-body-id')).toContainText('The implementation may already be deployed. No upgrade transaction was sent.')
      await expect(groups.nth(1)).toContainText('Unable to verify the proxy contract')
      expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(1)
      await page.locator('#modal-footer-ok').click()
      await groups.nth(1).locator('[data-id="transactionAttemptRetry"]').click()
      await expect(groups).toHaveCount(3)
      await expect(groups.nth(2)).toHaveAttribute('data-status', 'success')
      await expect(page.locator('.instance').filter({ hasText: 'Upgraded ERC1967Proxy' })).toHaveCount(1)
    } else {
      await expect(groups.nth(1)).toHaveAttribute('data-status', 'success')
      await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('Proxy upgrade verification incomplete')
      await expect(page.locator('#modal-body-id')).toContainText('The upgrade transaction completed, but the proxy implementation could not be verified.')
      await expect(page.locator('.instance')).toHaveCount(1)
      await expect(page.locator('.instance').filter({ hasText: 'Upgraded ERC1967Proxy' })).toHaveCount(0)
      await expect(groups.nth(1).locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
    }
    const result = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { signs: s.signCalls, sends: s.broadcasts, creations: s.creations.length, upgrades: s.upgradeCalls.length } })
    expect(result).toEqual({ signs: 2, sends: 2, creations: 1, upgrades: 1 })
    await info.attach('target-failure-phase-evidence', { body: JSON.stringify({ phase, ...result }), contentType: 'application/json' })
  })
}
