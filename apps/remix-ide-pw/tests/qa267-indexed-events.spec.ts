import { test, expect } from '@playwright/test'
import { TronWeb } from 'tronweb'
import { deploy } from './fixtures/modular-r5-handoff'

const files = {
  'Coin.sol': 'pragma solidity ^0.8.0; contract Coin { event Transfer(address indexed from,address indexed to,uint value); function emitT() external { emit Transfer(address(0x1111),address(0x2222),17); } }',
  'Nft.sol': 'pragma solidity ^0.8.0; contract Nft { event Transfer(address indexed from,address indexed to,uint indexed tokenId); function emitT() external { emit Transfer(address(0x3333),address(0x4444),29); } }',
  'A.sol': 'pragma solidity ^0.8.0; contract Twin { event Moved(address indexed who,uint amount); function emitM() external { emit Moved(address(0x5555),43); } }',
  'B.sol': 'pragma solidity ^0.8.0; contract Twin { event Moved(address who,uint indexed amount); function emitM() external { emit Moved(address(0x6666),71); } }',
  'Entry.sol': 'pragma solidity ^0.8.0; import "./Coin.sol"; import "./Nft.sol"; import {Twin as A} from "./A.sol"; import {Twin as B} from "./B.sol";'
}
const address = (suffix: string) => TronWeb.address.fromHex('41' + suffix.padStart(40, '0'))
for (const [file, contract, method, event, expected] of [
  ['Coin.sol', 'Coin', 'emitT', 'Transfer', { 'from (address)': address('1111'), 'to (address)': address('2222'), 'value (uint256)': '17' }],
  ['Nft.sol', 'Nft', 'emitT', 'Transfer', { 'from (address)': address('3333'), 'to (address)': address('4444'), 'tokenId (uint256)': '29' }],
  ['A.sol', 'Twin', 'emitM', 'Moved', { 'who (address)': address('5555'), 'amount (uint256)': '43' }],
  ['B.sol', 'Twin', 'emitM', 'Moved', { 'who (address)': address('6666'), 'amount (uint256)': '71' }]
] as const) {
  test(`QA267 actual ${file} emitter keeps indexed layout and terminal Debug @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))
    await deploy(page, files, 'Entry.sol', contract + ' - ' + file)
    const instance = page.locator('.instance').first()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: method, exact: true }).click()
    const debug = page.locator('[data-shared="txLoggerDebugButton"]')
    await expect(debug).toHaveCount(2, { timeout: 20000 })
    const row = debug.last().locator('..').locator('..')
    await expect(row).toContainText(contract + '.' + method + '()')
    await row.locator('[class^="txLog"]').click()
    const table = page.locator('[data-id^="txLoggerTableLogs"]')
    await expect(table).toHaveCount(1)
    const decoded = JSON.parse(await table.locator(':scope > pre').innerText())
    await table.locator('details summary').click()
    const raw = JSON.parse(await table.locator('details pre').innerText())
    await info.attach('decoded-and-raw', { body: JSON.stringify({ file, decoded, raw, pageErrors }, null, 2), contentType: 'application/json' })
    expect(raw).toHaveLength(1); expect(decoded).toHaveLength(1)
    expect(decoded[0].event).toBe(event); expect(decoded[0].args).toEqual(expected)
    expect(pageErrors.filter(message => /BUFFER_OVERRUN|out-of-bounds/.test(message))).toEqual([])
    await debug.last().click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 45000 })
  })
}
for (const [file, value, who] of [['A.sol', '43', '5555'], ['B.sol', '71', '6666']] as const) {
  test(`QA267 actual ${file} constructor event uses the new receipt address @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const constructors = {
      'A.sol': 'pragma solidity ^0.8.0; contract Twin { event Moved(address indexed who,uint amount); constructor() { emit Moved(address(0x5555),43); } }',
      'B.sol': 'pragma solidity ^0.8.0; contract Twin { event Moved(address who,uint indexed amount); constructor() { emit Moved(address(0x6666),71); } }',
      'Entry.sol': 'pragma solidity ^0.8.0; import {Twin as A} from "./A.sol"; import {Twin as B} from "./B.sol";'
    }
    await deploy(page, constructors, 'Entry.sol', 'Twin - ' + file)
    const debug = page.locator('[data-shared="txLoggerDebugButton"]')
    await expect(debug).toHaveCount(1)
    await debug.locator('..').locator('..').locator('[class^="txLog"]').click()
    const table = page.locator('[data-id^="txLoggerTableLogs"]')
    const decoded = JSON.parse(await table.locator(':scope > pre').innerText())
    await table.locator('details summary').click()
    const raw = JSON.parse(await table.locator('details pre').innerText())
    expect(decoded).toHaveLength(1); expect(raw).toHaveLength(1)
    expect(decoded[0].event).toBe('Moved')
    expect(decoded[0].args).toEqual({ 'who (address)': address(who), 'amount (uint256)': value })
    await info.attach('actual-constructor-log', { body: JSON.stringify({ file, decoded, raw }), contentType: 'application/json' })
    await debug.click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 45000 })
  })
}
test('QA267 actual malformed VM event retains raw receipt, later event and transaction Debug @gate', async ({ page }, info) => {
  test.setTimeout(120000)
  const malformed = {
    'Raw.sol': 'pragma solidity ^0.8.0; contract Raw { event Broken(uint value); event Marker(uint value); function emitRaw() external { assembly { log1(0,0,0x40da3f2d5301169b31ca23883be60a9863cdb8c98f31ce167652d1558a62f66a) } emit Marker(17); } }'
  }
  await deploy(page, malformed, 'Raw.sol', 'Raw - Raw.sol')
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.getByRole('button', { name: 'emitRaw', exact: true }).click()
  const debug = page.locator('[data-shared="txLoggerDebugButton"]')
  await expect(debug).toHaveCount(2, { timeout: 20000 })
  await debug.last().locator('..').locator('..').locator('[class^="txLog"]').click()
  const table = page.locator('[data-id^="txLoggerTableLogs"]')
  const decoded = JSON.parse(await table.locator(':scope > pre').innerText())
  await table.locator('details summary').click()
  const raw = JSON.parse(await table.locator('details pre').innerText())
  await info.attach('actual-malformed-receipt', { body: JSON.stringify({ decoded, raw }), contentType: 'application/json' })
  expect(raw).toHaveLength(2); expect(decoded).toHaveLength(2)
  expect(decoded[0].event).toBeUndefined(); expect(decoded[0].data).toBe('0x')
  expect(decoded[0].topics).toEqual(raw[0].topics)
  expect(decoded[1].event).toBe('Marker'); expect(decoded[1].args).toEqual({ 'value (uint256)': '17' })
  await debug.last().click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 45000 })
})

for (const scenario of ['forward', 'reverse', 'tuple-array', 'indexed-ambiguity'] as const) {
  test(`QA267 actual router ${scenario} preserves nested-emitter values and Debug @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const tuple = scenario === 'tuple-array'
    const ambiguous = scenario === 'indexed-ambiguity'
    const coin = tuple
      ? 'struct Inner { address owner; uint score; } struct Item { uint id; Inner child; } event Batch(Item[] entries,uint total); function emitT() external { Item[] memory a=new Item[](1); a[0]=Item(17,Inner(address(0x1111),29)); emit Batch(a,1); }'
      : `event Transfer(address indexed from,address ${ambiguous ? '' : 'indexed '}to,uint ${ambiguous ? 'indexed ' : ''}value); function emitT() external { emit Transfer(address(0x1111),address(0x2222),17); }`
    const wrapped = tuple
      ? 'struct Inner { address account; uint points; } struct Item { uint key; Inner nested; } event Batch(Item[] records,uint count); function emitT() external { Item[] memory a=new Item[](1); a[0]=Item(43,Inner(address(0x3333),71)); emit Batch(a,1); }'
      : 'event Transfer(address indexed src,address indexed dst,uint wad); function emitT() external { emit Transfer(address(0x3333),address(0x4444),29); }'
    const coinFile = scenario === 'reverse' ? 'Z_Coin.sol' : 'Coin.sol'
    const wrappedFile = scenario === 'reverse' ? 'A_W.sol' : 'W.sol'
    const imports = (scenario === 'reverse' ? [wrappedFile, coinFile] : [coinFile, wrappedFile]).map(file => `import "./${file}";`).join(' ')
    const nested = {
      [coinFile]: 'pragma solidity ^0.8.0; contract Coin {' + coin + '}',
      [wrappedFile]: 'pragma solidity ^0.8.0; contract W {' + wrapped + '}',
      'Router.sol': 'pragma solidity ^0.8.0; ' + imports + ' contract Router { Coin c=new Coin(); W w=new W(); function go() external { c.emitT(); w.emitT(); } }'
    }
    await deploy(page, nested, 'Router.sol', 'Router')
    const instance = page.locator('.instance').first()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'go', exact: true }).click()
    const debug = page.locator('[data-shared="txLoggerDebugButton"]')
    await expect(debug).toHaveCount(2, { timeout: 20000 })
    const row = debug.last().locator('..').locator('..')
    await expect(row).toContainText('Router.go()')
    await row.locator('[class^="txLog"]').click()
    const table = page.locator('[data-id^="txLoggerTableLogs"]')
    const decoded = JSON.parse(await table.locator(':scope > pre').innerText())
    await table.locator('details summary').click()
    const raw = JSON.parse(await table.locator('details pre').innerText())
    await info.attach('actual-router-receipt', { body: JSON.stringify({ scenario, decoded, raw, errors }), contentType: 'application/json' })
    expect(raw).toHaveLength(2); expect(decoded).toHaveLength(2)
    expect(raw[0].address).not.toBe(raw[1].address)
    if (ambiguous) {
      for (const [index, event] of decoded.entries()) {
        expect(event.event).toBeUndefined()
        expect(event.data).toBe(raw[index].data)
        expect(event.topics).toEqual(raw[index].topics)
      }
    } else {
      expect(decoded.map(event => event.event)).toEqual(tuple ? ['Batch', 'Batch'] : ['Transfer', 'Transfer'])
      // Unknown nested emitter identity cannot determine parameter labels.
      // Values alone missed QA84879: require neutral labels in both orders.
      expect(decoded.map(event => Object.keys(event.args))).toEqual(tuple
        ? [['0 (tuple[])', '1 (uint256)'], ['0 (tuple[])', '1 (uint256)']]
        : [['0 (address)', '1 (address)', '2 (uint256)'], ['0 (address)', '1 (address)', '2 (uint256)']])
      expect(decoded.map(event => Object.values(event.args))).toEqual(tuple
        ? [
          [[['17', ['0x' + '1111'.padStart(40, '0'), '29']]], '1'],
          [[['43', ['0x' + '3333'.padStart(40, '0'), '71']]], '1']
        ]
        : [[address('1111'), address('2222'), '17'], [address('3333'), address('4444'), '29']])
    }
    expect(errors.filter(message => /BUFFER_OVERRUN|out-of-bounds/.test(message))).toEqual([])
    await debug.last().click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 45000 })
  })
}
