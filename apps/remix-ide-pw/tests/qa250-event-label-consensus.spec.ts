import { test, expect } from '@playwright/test'
import { TronWeb } from 'tronweb'
import { deploy } from './fixtures/modular-r5-handoff'
const address = (suffix: string) => TronWeb.address.fromHex('41' + suffix.padStart(40, '0'))
for (const [locale, tuple, notice] of [
  ['en', false, 'parameter names are uncertain'],
  ['zh-CN', false, '参数名称不确定'],
  ['zh-TW', false, '參數名稱不確定'],
  ['en', true, 'parameter names are uncertain']
] as const) {
  test(`QA250 #249 ${locale} tuple=${tuple} actual router retains agreeing event labels and explains uncertainty @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const coin = tuple
      ? 'struct Item { uint id; address owner; } event Batch(Item[] entries,uint total); function emitT() external { Item[] memory a=new Item[](1); a[0]=Item(17,address(0x1111)); emit Batch(a,1); }'
      : 'event Transfer(address indexed from,address indexed to,uint value); function emitT() external { emit Transfer(address(0x1111),address(0x2222),17); }'
    const wrapped = tuple
      ? 'struct Item { uint key; address account; } event Batch(Item[] entries,uint total); function emitT() external { Item[] memory a=new Item[](1); a[0]=Item(29,address(0x3333)); emit Batch(a,2); }'
      : 'event Transfer(address indexed from,address indexed to,uint amount); function emitT() external { emit Transfer(address(0x3333),address(0x4444),29); }'
    const files = {
      'Coin.sol': 'pragma solidity ^0.8.0; contract Coin {' + coin + '}',
      'W.sol': 'pragma solidity ^0.8.0; contract W {' + wrapped + '}',
      'Router.sol': 'pragma solidity ^0.8.0; import "./Coin.sol"; import "./W.sol"; contract Router { Coin c=new Coin(); W w=new W(); event Transfer(address indexed from,address indexed to,uint value); function go() external { c.emitT(); w.emitT(); } function known() external { emit Transfer(address(0x5555),address(0x6666),43); } }'
    }
    await deploy(page, files, 'Router.sol', 'Router')
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const instance = page.locator('.instance').first(); await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'go', exact: true }).click()
    const debug = page.locator('[data-shared="txLoggerDebugButton"]'); await expect(debug).toHaveCount(2, { timeout: 20000 })
    await debug.last().locator('..').locator('..').locator('[class^="txLog"]').click()
    const table = page.locator('[data-id^="txLoggerTableLogs"]').first()
    const decoded = JSON.parse(await table.locator(':scope > pre').innerText())
    expect(decoded).toHaveLength(2)
    expect(decoded.map(x => Object.keys(x.args))).toEqual(tuple
      ? [['entries (tuple[])', 'total (uint256)'], ['entries (tuple[])', 'total (uint256)']]
      : [['from (address)', 'to (address)', '2 (uint256)'], ['from (address)', 'to (address)', '2 (uint256)']])
    expect(decoded.map(x => Object.values(x.args))).toEqual(tuple
      ? [[[['17', '0x' + '1111'.padStart(40, '0')]], '1'], [[['29', '0x' + '3333'.padStart(40, '0')]], '2']]
      : [[address('1111'), address('2222'), '17'], [address('3333'), address('4444'), '29']])
    await expect(table.locator('[data-id^="txLoggerEventNamesNotice"]')).toContainText(notice)
    if (locale === 'zh-TW') await expect(table.locator('[data-id^="txLoggerEventNamesNotice"]')).toContainText('相符的 ABI')
    await table.locator('details summary').click(); const raw = JSON.parse(await table.locator('details pre').innerText()); expect(raw).toHaveLength(2)
    expect(raw[0].address).not.toBe(raw[1].address)
    await instance.getByRole('button', { name: 'known', exact: true }).click(); await expect(debug).toHaveCount(3, { timeout: 20000 })
    await debug.last().locator('..').locator('..').locator('[class^="txLog"]').click()
    const knownTable = page.locator('[data-id^="txLoggerTableLogs"]').last()
    expect(JSON.parse(await knownTable.locator(':scope > pre').innerText())[0].args).toEqual({ 'from (address)': address('5555'), 'to (address)': address('6666'), 'value (uint256)': '43' })
    await expect(knownTable.locator('[data-id^="txLoggerEventNamesNotice"]')).toHaveCount(0)
    // The already-open uncertainty note follows a locale change; raw JSON does not.
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale === 'zh-TW' ? 'en' : 'zh-TW')
    await expect(table.locator('[data-id^="txLoggerEventNamesNotice"]')).toContainText(locale === 'zh-TW' ? 'parameter names are uncertain' : '參數名稱不確定')
    if (locale !== 'zh-TW') await expect(table.locator('[data-id^="txLoggerEventNamesNotice"]')).toContainText('相符的 ABI')
    expect(JSON.parse(await table.locator('details pre').innerText())).toEqual(raw)
    await info.attach('consensus-events', { body: JSON.stringify({ locale, tuple, decoded, raw }), contentType: 'application/json' })
  })
}
