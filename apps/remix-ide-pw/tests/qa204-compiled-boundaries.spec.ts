import { test, expect } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'

for (const n of [1, 2, 3, 4, 5]) test(`QA204 factory ${n} deploys without treating embedded child metadata as CLZ`, { tag: '@gate' }, async ({ page }) => {
  const source = `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract Child { uint public v = ${n}; } contract Factory {function make() external returns(address) {return address(new Child());}}`
  await deploy(page, { 'Factory.sol': source }, 'Factory.sol', 'Factory')
  await expect(page.locator('.instance')).toHaveCount(1)
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
})

test('QA204 a long string containing the CLZ byte is data, not an executable opcode', { tag: '@gate' }, async ({ page }) => {
  const text = 'QA MARKER ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 '.repeat(5) + '\\x1e END'
  await deploy(page, { 'Banner.sol': `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract Banner {function text() external pure returns(string memory) {return "${text}";}}` }, 'Banner.sol', 'Banner')
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.getByRole('button', { name: 'text', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('QA MARKER')
})
