/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { ethers } from 'ethers'
import { deploy } from './fixtures/modular-r5-handoff'

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
contract Receipt306 {
  uint256 public stored;
  function flag(uint256 f) external returns (bool) { stored=f; require(f!=1,"qa306 denied"); return f!=0; }
  function pay(uint256 k) external returns (uint256) { stored=k; require(k!=1,"qa306 denied"); return k+100; }
  function note(uint256 s) external returns (string memory) { stored=s; require(s!=1,"qa306 denied"); return "ok"; }
}`
const methods = [
  { name: 'flag', arg: 'f', type: 'bool', value: true },
  { name: 'pay', arg: 'k', type: 'uint256', value: 102 },
  { name: 'note', arg: 's', type: 'string', value: 'ok' }
]
const coder = ethers.utils.defaultAbiCoder
const revertBytes = '0x08c379a0' + coder.encode(['string'], ['qa306 denied']).slice(2)

for (const [locale, rawLabel, decodedLabel] of [['en', 'output', 'decoded output'], ['zh-CN', '输出', '解码后的输出']]) {
  test(`QA306: terminal distinguishes actual VM reverts from normal returns (${locale})`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120_000)
    await deploy(page, { 'Receipt306.sol': source }, 'Receipt306.sol', 'Receipt306')
    if (locale !== 'en') await page.locator('#headerInterfaceLanguage').selectOption(locale)
    const instance = page.locator('.instance').first()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    const receipts = []
    for (const method of methods) {
      // The successful write stores 2; the subsequent revert must roll back to 2.
      for (const n of [2, 1]) {
        const entries = page.locator('#journal span[id^="tx0x"]').filter({ hasText: `Receipt306.${method.name}(uint256)` })
        const before = await entries.count()
        await instance.locator(`input[title="uint256 ${method.arg}"]`).fill(String(n))
        await instance.getByRole('button', { name: method.name, exact: true }).click()
        await expect(entries).toHaveCount(before + 1)
        const entry = entries.last()
        await entry.locator(':scope > div').first().click()
        const table = entry.locator('table')
        await expect(table).toBeVisible()
        const status = await table.locator('td[data-id^="txLoggerTableStatus"]').innerText()
        expect(status).toMatch(n === 1 ? /false.*execution failed/i : /true.*execution succeeded/i)
        const input = JSON.parse(await table.locator('td[data-id^="txLoggerTableDecodedInput"]').innerText())
        expect(String(input['uint256 ' + method.arg])).toBe(String(n))
        const row = (label: string) => table.locator('tr').filter({ has: page.getByRole('cell', { name: label, exact: true }) })
        const raw = (await row(rawLabel).locator('td').nth(1).innerText()).trim()
        const decoded = (await row(decodedLabel).locator('td[data-id^="txLoggerTableDecodedOutput"]').innerText()).trim()
        expect(raw).toBe(n === 1 ? revertBytes : coder.encode([method.type], [method.value]))
        receipts.push({ method: method.name, n, status, raw, decoded })
        if (n === 1) expect.soft(decoded, method.name + ' revert has no return value').toBe('-')
        else expect(JSON.parse(decoded)).toEqual({ 0: `${method.type}: ${method.value}` })
      }
    }
    await instance.getByRole('button', { name: 'stored', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 2')
    await info.attach('vm-receipts', { body: JSON.stringify({ locale, receipts, stored: 2 }, null, 2), contentType: 'application/json' })
  })
}
