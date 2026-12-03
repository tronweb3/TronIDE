/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import fs from 'node:fs'
import { test, expect, Page, Locator } from '@playwright/test'
import { ethers } from 'ethers'
import { deploy } from './fixtures/modular-r5-handoff'

async function copyOutput (page: Page, target: string) {
  const row = page.locator('#journal span[id^="tx0x"]').filter({ hasText: target }).last()
  await expect(row).toBeVisible()
  await row.locator(':scope > div').first().click()
  const table = row.locator('table')
  await expect(table).toBeVisible()
  const rawCell = table.locator('tr').filter({
    has: page.locator('td').filter({ hasText: /^\s*output\s*$/ })
  }).locator('td').nth(1)
  const copy = async (cell: Locator) => {
    await cell.getByRole('button', { name: 'Copy value', exact: true }).click()
    return page.evaluate(() => navigator.clipboard.readText())
  }
  const raw = await copy(rawCell)
  await expect(rawCell).toContainText(raw)
  const decoded = await copy(table.locator('[data-id^="txLoggerTableDecodedOutput"]'))
  return { raw, decoded, visible: await rawCell.innerText() }
}

test('EX-07: a real VM scalar return copies directly into an independent ABI consumer', { tag: '@gate' }, async ({ page, context }, info) => {
  test.setTimeout(120_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await deploy(page)
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.locator('input[title="uint256 v"]').fill('42')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 42')
  const output = await copyOutput(page, 'R5.value()')
  expect(output.raw).toBe(ethers.utils.defaultAbiCoder.encode(['uint256'], [42]))
  expect(ethers.utils.defaultAbiCoder.decode(['uint256'], output.raw)[0].toString()).toBe('42')
  expect(JSON.parse(output.decoded)).toEqual({ 0: 'uint256: 42' })
  fs.writeFileSync(info.outputPath('clipboard-consumer.json'), JSON.stringify(output, null, 2))
})

test('EX-07: nested extreme returns and empty return data remain exact through the real clipboard', { tag: '@gate' }, async ({ page, context }, info) => {
  test.setTimeout(120_000)
  const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
contract ReturnEdges {
  struct Part { int256 negative; bytes payload; }
  function edgeValues() external pure returns (Part memory part, uint256[] memory limits, string memory note, bytes memory empty, address zero, bool ok) {
    limits = new uint256[](3);
    limits[0] = 0;
    limits[1] = 9007199254740993;
    limits[2] = type(uint256).max;
    return (Part(type(int256).min, hex"0001ff"), limits, unicode"完整🚀", hex"", address(0), false);
  }
  function noReturn() external pure {}
}`
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await deploy(page, { 'ReturnEdges.sol': source }, 'ReturnEdges.sol', 'ReturnEdges')
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.getByRole('button', { name: 'edgeValues', exact: true }).click()
  const result = instance.locator('[data-contract-call-result="read"]').filter({ hasText: 'tuple' })
  const minInt = (-(1n << 255n)).toString()
  const maxUint = ((1n << 256n) - 1n).toString()
  for (const value of [minInt, maxUint, '9007199254740993', '0x0001ff', '完整🚀']) {
    await expect(result).toContainText(value)
  }
  const output = await copyOutput(page, 'ReturnEdges.edgeValues()')
  const iface = new ethers.utils.Interface([
    'function edgeValues() pure returns (tuple(int256 negative, bytes payload) part, uint256[] limits, string note, bytes empty, address zero, bool ok)',
    'function noReturn() pure'
  ])
  const decoded = iface.decodeFunctionResult('edgeValues', output.raw)
  expect(decoded.part.negative.toString()).toBe(minInt)
  expect(decoded.part.payload).toBe('0x0001ff')
  expect(decoded.limits.map((value: any) => value.toString())).toEqual(['0', '9007199254740993', maxUint])
  expect(decoded.note).toBe('完整🚀')
  expect(decoded.empty).toBe('0x')
  expect(decoded.zero).toBe(ethers.constants.AddressZero)
  expect(decoded.ok).toBe(false)
  for (const value of [minInt, maxUint, '9007199254740993', '0x0001ff', '完整🚀']) expect(output.decoded).toContain(value)
  expect(JSON.parse(output.decoded)).toBeTruthy()
  await instance.getByRole('button', { name: 'noReturn', exact: true }).click()
  const empty = await copyOutput(page, 'ReturnEdges.noReturn()')
  expect(empty.raw).toBe('0x')
  expect(iface.decodeFunctionResult('noReturn', empty.raw)).toEqual([])
  fs.writeFileSync(info.outputPath('clipboard-consumer.json'), JSON.stringify({ output, empty }, null, 2))
})
