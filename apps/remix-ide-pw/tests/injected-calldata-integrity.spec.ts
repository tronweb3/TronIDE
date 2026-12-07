import { test, expect } from '@playwright/test'
import { utils } from 'ethers'
import { gotoHome, createFile, setEditorText, blockCompilerSources, ensureSidePanel } from './helpers'
import { MOCK_FULLNODE } from './fixtures/qa100-pending-wallet'
import { CALLDATA_ACCOUNT, CALLDATA_CONTRACT, createCalldataFixture } from '../../../libs/remix-lib/test/fixtures/tron-calldata'

for (const receive of [false, true]) {
  test(`Injected low-level calldata remains intact (${receive ? 'receive and fallback' : 'fallback only'}) @gate`, async ({ page }, info) => {
    test.setTimeout(120_000)
    const fixture = createCalldataFixture()
    // The production UI uses the actual installed SDK, with only node and
    // wallet boundaries replaced. No key, real signature or network broadcast.
    await page.exposeFunction('__buildCalldata', args => fixture.tronWeb.transactionBuilder.triggerSmartContract(...args))
    await page.exposeFunction('__signCalldata', tx => fixture.tronWeb.trx.sign(tx))
    await page.exposeFunction('__submitCalldata', tx => fixture.tronWeb.trx.sendRawTransaction(tx))
    await page.exposeFunction('__calldataReceipt', id => fixture.tronWeb.trx.getUnconfirmedTransactionInfo(id))
    await page.addInitScript({ content: MOCK_FULLNODE + ';(' + function () {
      const w = window as any
      w.tronWeb.transactionBuilder.triggerSmartContract = (...args) => w.__buildCalldata(args)
      w.tronWeb.trx.sign = tx => w.__signCalldata(tx)
      w.tronWeb.trx.sendRawTransaction = tx => w.__submitCalldata(tx)
      w.tronWeb.trx.getUnconfirmedTransactionInfo = id => w.__calldataReceipt(id)
      w.tronWeb.trx.getContract = async () => ({ bytecode: '60006000' })
    }.toString() + ')()' })
    await blockCompilerSources(page)
    await page.route(/https:\/\/nile\.trongrid\.io\//, route => route.abort())
    const expectedVersion = process.env.TRONIDE_EXPECTED_VERSION
    if (expectedVersion) expect((await (await page.request.get('/ver.txt')).text()).trim()).toBe(expectedVersion)
    await gotoHome(page)
    await createFile(page, 'Calldata.abi')
    const method = { type: 'function', name: 'set', inputs: [{ name: 'x', type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' }
    const abi = [method, { type: 'fallback', stateMutability: 'payable' }, ...(receive ? [{ type: 'receive', stateMutability: 'payable' }] : [])]
    await setEditorText(page, JSON.stringify(abi))
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#selectExEnvOptions').selectOption('injected')
    await expect(page.locator('#txorigin')).toHaveValue(CALLDATA_ACCOUNT)
    await page.getByPlaceholder('Load contract from Address').fill(CALLDATA_CONTRACT)
    await page.getByRole('button', { name: 'At Address', exact: true }).click()
    await page.locator('#modal-footer-ok').click()
    const instance = page.locator('.instance')
    await expect(instance).toHaveCount(1)
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    const input = instance.locator('#deployAndRunLLTxCalldata')
    const typedData = new utils.Interface([method]).encodeFunctionData('set', [73])
    for (const data of [typedData, '0x11223344aabbccdd', '0xaabb', '']) {
      const previous = fixture.broadcasts.length
      await input.fill(data)
      await instance.locator('#deployAndRunLLTxSendTransaction').click()
      await expect.poll(() => fixture.broadcasts.length).toBe(previous + 1)
      await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
      const expected = data.replace(/^0x/, '')
      expect(fixture.requests[previous].data).toBe(expected)
      expect(fixture.signed[previous].raw_data.contract[0].parameter.value.data).toBe(expected)
      expect(fixture.broadcasts[previous].raw_data_hex).toBe(fixture.signed[previous].raw_data_hex)
    }
    if (expectedVersion) expect((await (await page.request.get('/ver.txt')).text()).trim()).toBe(expectedVersion)
    await info.attach('calldata-boundaries.json', { body: JSON.stringify({ expectedVersion, requests: fixture.requests, signed: fixture.signed, broadcasts: fixture.broadcasts }, null, 2), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath('calldata.png') })
  })
}
