import { test, expect, Page, Locator, TestInfo } from '@playwright/test'
import { gotoHome, ensureSidePanel } from './helpers'

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract CaughtChild {
    uint256 public childValue = 7;
    function touch(bool shouldRevert) external {
        childValue = 99;
        if (shouldRevert) revert("caught child");
    }
}
contract CaughtOuter {
    uint256 public outerValue = 5;
    CaughtChild public child;
    constructor() { child = new CaughtChild(); }
    function run(bool shouldRevert) external {
        outerValue = 11;
        try child.touch(shouldRevert) {} catch {}
        outerValue = 22;
    }
    function readChild() external view returns(uint256) { return child.childValue(); }
}
`

test.setTimeout(120000)
test.use({ actionTimeout: 15000, serviceWorkers: 'block' })

async function readNumber (instance: Locator, name: string, value: number) {
  const button = instance.getByRole('button', { name, exact: true })
  await button.click()
  const result = button.locator('xpath=ancestor::div[div[@data-contract-call-result]][1]/div[@data-contract-call-result]')
  await expect(result).toContainText(new RegExp('uint256:\\s*' + value + '\\b'))
  return result.innerText()
}

async function publicSeek (page: Page, target: number) {
  const slider = page.locator('#slider')
  await slider.press('Home')
  for (let n = 0; n < 15 && Number(await slider.inputValue()) < target; n++) await slider.press('PageUp')
  const max = Number(await slider.getAttribute('max'))
  for (let n = 0; n < max && Number(await slider.inputValue()) > target; n++) await slider.press('ArrowLeft')
  await expect(slider).toHaveValue(String(target))
}

async function sample (page: Page, label: string) {
  // Fixed production decoder settle, not a poll until an expected value wins.
  await page.waitForTimeout(850)
  const detail = await page.locator('[data-id="stepdetail"]').textContent() || ''
  const result = {
    label,
    index: Number(await page.locator('#slider').inputValue()),
    instruction: await page.locator('#asmitems > div[style*="background-color"]').innerText(),
    address: detail.match(/loaded address:\s*(0x[0-9a-f]+)/i)?.[1]?.toLowerCase(),
    detail,
    state: await page.locator('[data-id="soliditystate"]').innerText()
  }
  await page.waitForTimeout(250)
  return { ...result, settledAgain: await page.locator('[data-id="soliditystate"]').innerText() }
}

async function prepare (page: Page, origin: string, shouldRevert: boolean) {
  await page.context().route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'))
  await gotoHome(page)
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill('caught-revert-history')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue('caught-revert-history')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Caught.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
  await page.locator('[data-id="treeViewLitreeViewItemCaught.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  const selector = page.locator('#versionSelector')
  await expect(selector).toBeEnabled({ timeout: 30000 })
  if (await selector.inputValue() !== 'builtin') await selector.selectOption('builtin')
  const compile = page.locator('[data-id="compilerContainerCompileBtn"]')
  await expect(compile.locator('[aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 45000 })
  await expect(compile).toBeEnabled({ timeout: 45000 })
  await compile.click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('CaughtOuter', { timeout: 60000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('CaughtOuter')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  const instance = page.locator('.instance').filter({ hasText: 'CaughtOuter at' }).first()
  await expect(instance).toBeVisible({ timeout: 45000 })
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  const before = { outer: await readNumber(instance, 'outerValue', 5), child: await readNumber(instance, 'readChild', 7) }
  await instance.locator('input[title="bool shouldRevert"]').fill(String(shouldRevert))
  await instance.getByRole('button', { name: 'run', exact: true }).click()
  const attempt = page.locator('[data-id="transactionAttemptGroup"]').filter({ hasText: 'CaughtOuter.run' }).last()
  await expect(attempt).toHaveAttribute('data-status', 'success', { timeout: 30000 })
  const hash = (await attempt.innerText()).match(/0x[0-9a-f]{64}/i)?.[0]
  expect(hash).toBeTruthy()
  const after = { outer: await readNumber(instance, 'outerValue', 22), child: await readNumber(instance, 'readChild', shouldRevert ? 7 : 99) }
  // Attempt summaries and detailed receipt rows are siblings. Bind Debug by
  // the actual run hash so a later getter can never silently become the target.
  await page.locator('[data-id="txLoggerDebugButton' + hash + '"]').click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 60000 })
  await page.getByText('Solidity State', { exact: true }).click()
  return { hash, before, after }
}

async function checkHistory (page: Page, info: TestInfo, shouldRevert: boolean, observed: any) {
  // These bounded milestones were independently measured through the public
  // trace for this exact source and bundled Solidity0.8.20 VM. They are not
  // fabricated trace input. Check trace length, opcode and frame at every
  // target: a compiler/VM instruction-layout change fails preparation rather
  // than silently comparing the wrong historical moment.
  const milestones = [
    { label: 'outer-before-child-CALL', index: 209, instruction: '0319 CALL', value: 11 },
    { label: 'outer-after-child-return', index: shouldRevert ? 426 : 340, instruction: '0320 SWAP3', value: 11 },
    { label: 'final', index: shouldRevert ? 445 : 361, instruction: '0105 STOP', value: 22 },
    { label: 'reverse-outer-before-child-CALL', index: 209, instruction: '0319 CALL', value: 11 }
  ]
  const slider = page.locator('#slider')
  await slider.press('Home')
  expect(Number(await slider.getAttribute('max')) + 1, 'fixture trace layout before state assertions').toBe(shouldRevert ? 446 : 362)
  const entry = await sample(page, 'entry')
  observed.samples.push(entry)
  expect(entry.address).toMatch(/^0x[0-9a-f]{40}$/)
  for (const milestone of milestones) {
    await publicSeek(page, milestone.index)
    const actual = await sample(page, milestone.label)
    observed.samples.push(actual)
    expect(actual.instruction, 'exact public instruction for the intended milestone').toBe(milestone.instruction)
    expect(actual.address, 'the child return resolves to the original outer frame').toBe(entry.address)
    expect.soft(actual.state).toMatch(new RegExp('outerValue:\\s*' + milestone.value + '\\b'))
    expect.soft(actual.settledAgain).toMatch(new RegExp('outerValue:\\s*' + milestone.value + '\\b'))
    await page.screenshot({ path: info.outputPath(milestone.label + '.png') })
  }
}

for (const shouldRevert of [false, true]) {
  test('DBG-N01: public historical outer state survives ' + (shouldRevert ? 'a caught child revert' : 'a successful child call'), { tag: '@gate' }, async ({ page, baseURL }, info) => {
    const observed: any = { shouldRevert, errors: [], samples: [] }
    page.on('pageerror', error => observed.errors.push(String(error)))
    try {
      observed.execution = await prepare(page, new URL(baseURL!).origin, shouldRevert)
      await checkHistory(page, info, shouldRevert, observed)
    } finally {
      await info.attach('public-history-consumer', { body: JSON.stringify(observed, null, 2), contentType: 'application/json' })
    }
  })
}
