import { test, expect } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'
import { dismissWelcomeModal } from './helpers'
import fs from 'node:fs'

for (const [file, event, value] of [['A.sol', 'Alpha', 17], ['B.sol', 'Beta', 29]] as const) {
  test(`QA232 II-4 @gate: terminal decodes ${event} from same-named ${file}:Twin`, async ({ page }, info) => {
    test.setTimeout(120000)
    const files = {
      'A.sol': 'pragma solidity ^0.8.0; contract Twin { event Alpha(uint value); function emitAlpha() external { emit Alpha(17); } }',
      'B.sol': 'pragma solidity ^0.8.0; contract Twin { event Beta(uint value); function emitBeta() external { emit Beta(29); } }',
      'Entry.sol': 'pragma solidity ^0.8.0; import {Twin as A} from "./A.sol"; import {Twin as B} from "./B.sol";'
    }
    // Uses public uploads, actual builtin compiler and JavaScript VM. No
    // fabricated receipt or decoder result is installed in the browser.
    await deploy(page, files, 'Entry.sol', 'Twin - ' + file)
    await dismissWelcomeModal(page)
    const instance = page.locator('.instance').first()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'emit' + event, exact: true }).click()
    const debug = page.locator('[data-shared="txLoggerDebugButton"]')
    await expect(debug).toHaveCount(2, { timeout: 30000 })
    const row = debug.last().locator('..').locator('..')
    await expect(row).toContainText('Twin.emit' + event + '()')
    // Open the transaction's public receipt details, not the debugger.
    await row.locator('[class^="txLog"]').click()
    const table = page.locator('[data-id^="txLoggerTableLogs"]')
    await expect(table).toHaveCount(1)
    const decoded = JSON.parse(await table.locator(':scope > pre').innerText())
    await table.locator('details summary').click()
    const raw = JSON.parse(await table.locator('details pre').innerText())
    fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ file, event, value, decoded, raw }, null, 2))
    await page.screenshot({ path: info.outputPath('decoded-event.png') })
    expect(raw).toHaveLength(1)
    expect(decoded).toHaveLength(1)
    expect(decoded[0].event).toBe(event)
    expect(decoded[0].args['value (uint256)']).toBe(String(value))
    expect(decoded[0].from).toBeTruthy()
  })
}
