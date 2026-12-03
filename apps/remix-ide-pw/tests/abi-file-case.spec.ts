import { test, expect } from '@playwright/test'
import { gotoHome, createFile, setEditorText, blockCompilerSources, ensureSidePanel } from './helpers'
import { MOCK_FULLNODE, ACCOUNT } from './fixtures/qa100-pending-wallet'

test('ABI file case variants load the selected ABI without compilation', async ({ page }) => {
  test.setTimeout(180_000)
  await blockCompilerSources(page)
  // Only the node/wallet boundary is simulated; file selection, ABI parsing and
  // rendered contract instances use the normal product entry points.
  await page.addInitScript(MOCK_FULLNODE)
  await page.addInitScript(() => { (window as any).tronWeb.trx.getContract = async () => ({ bytecode: '60006000' }) })
  await gotoHome(page)
  for (const [index, suffix] of ['abi', 'ABI', 'AbI'].entries()) {
    const method = `readValue${index}`
    await createFile(page, `Probe.${suffix}`)
    await setEditorText(page, JSON.stringify([{ type: 'function', name: method, inputs: [], outputs: [{ type: 'uint256', name: '' }], stateMutability: 'view' }]))
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#selectExEnvOptions').selectOption('injected')
    await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
    await page.getByPlaceholder('Load contract from Address').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
    await page.getByRole('button', { name: 'At Address', exact: true }).click()
    await page.locator('#modal-footer-ok').click()
    await page.getByRole('button', { name: 'Expand <at address> contract instance', exact: true }).click()
    await expect(page.getByRole('button', { name: method, exact: true })).toBeVisible()
  }
  await createFile(page, 'not.xabi')
  await setEditorText(page, '[]')
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect(page.getByPlaceholder('Load contract from Address')).toBeHidden()
})
