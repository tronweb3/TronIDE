/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { deploy, zipExport } from './fixtures/modular-r5-handoff'
import fs from 'node:fs'
import vm from 'node:vm'
import { spawnSync } from 'node:child_process'

test('EX-01: legal Solidity names survive Recorder ZIP and real TronBox compilation', async ({ page }, info) => {
  test.skip(!process.env.TRONBOX_BIN, 'Set TRONBOX_BIN for the real exported-project compiler boundary; no migrations are broadcast')
  test.setTimeout(120_000)
  const exporterRequests: Array<{ url: string, outcome: string }> = []
  const downloads: string[] = []
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await page.route(/\/tronbox-export[^/?]*\.js(?:\?|$)/, async route => {
    const outcome = exporterRequests.length === 0 ? 'synthetic first-load failure' : 'real retry'
    exporterRequests.push({ url: route.request().url(), outcome })
    fs.writeFileSync(info.outputPath('lazy-export-requests.json'), JSON.stringify(exporterRequests, null, 2))
    if (exporterRequests.length === 1) await route.abort('failed')
    else await route.continue()
  })
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n' + [
    'contract await { uint public value; function class(uint n) external { value = n; } }',
    'contract artifact_await {}',
    'contract artifact_await_ {}',
    'contract class { uint public value; function await(uint n) external { value = n; } }',
    'contract NormalControl { uint public value; function store(uint n) external { value = n; } }'
  ].join('\n')
  await deploy(page, { 'Names.sol': source }, 'Names.sol', 'await')
  const names = ['await', 'artifact_await', 'artifact_await_', 'class', 'NormalControl']
  for (let index = 0; index < names.length; index++) {
    const name = names[index]
    if (index) {
      await page.locator('#runTabView select[class^="contractNames"]').selectOption(name)
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(page.locator('.instance')).toHaveCount(index + 1)
    }
    const method = { await: 'class', class: 'await', NormalControl: 'store' }[name]
    if (method) {
      const instance = page.locator('.instance').last()
      await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
      await instance.locator('input[title="uint256 n"]').fill(String(index + 7))
      await instance.getByRole('button', { name: method, exact: true }).click()
      await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
      await instance.getByRole('button', { name: 'value', exact: true }).click()
      await expect(instance.locator('[data-contract-call-result="read"]')).toContainText(String(index + 7))
    }
  }
  // The ordinary compile/deploy/read/write workflow must not download the
  // optional exporter. Fail only its first real user-triggered chunk request.
  expect(exporterRequests, 'TronBox exporter stays out of the cold-start path').toEqual([])
  const recorder = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  await recorder.locator('i[class*="arrow"]').first().click()
  await page.locator('[data-id="recorderExportTronbox"]').click()
  const errorDialog = page.locator('[data-id="modalDialogContainer"]')
  await expect(errorDialog).toContainText('Export to TronBox failed:')
  await expect(errorDialog).toContainText(/Loading chunk .* failed/)
  expect(exporterRequests).toHaveLength(1)
  expect(downloads).toEqual([])
  await errorDialog.screenshot({ path: info.outputPath('first-export-chunk-failed.png') })
  const firstFailure = await errorDialog.innerText()
  await errorDialog.locator('#modal-footer-ok').click()
  // Retrying uses the same public action and consumes the actual downloaded
  // project below; the synthetic failure must not poison module loading.
  const zip = await zipExport(page, info)
  expect(exporterRequests).toHaveLength(2)
  expect(downloads).toEqual(['tronbox-project.zip'])
  fs.writeFileSync(info.outputPath('lazy-export-evidence.json'), JSON.stringify({ coldStartRequests: 0, firstFailure, exporterRequests, downloads }, null, 2))
  const compilation = spawnSync(process.env.TRONBOX_BIN!, ['compile', '--all'], {
    cwd: info.outputPath('consumer'), encoding: 'utf8', timeout: 60_000
  })
  fs.writeFileSync(info.outputPath('tronbox-compile.log'), (compilation.stdout || '') + (compilation.stderr || ''))
  expect(compilation.error).toBeUndefined()
  expect(compilation.status).toBe(0)
  for (const name of names) {
    const artifact = JSON.parse(fs.readFileSync(info.outputPath('consumer', 'build', 'contracts', name + '.json'), 'utf8'))
    expect(artifact.contractName).toBe(name)
    expect(artifact.bytecode.length).toBeGreaterThan(2)
    expect(artifact.source).toBe(source)
  }
  const migration = await zip.file('migrations/2_deploy_contracts.js')!.async('string')
  const operations: unknown[] = []
  const sandbox = { module: { exports: {} as any }, artifacts: { require: (name: string) => ({
    name, deployed: async () => ({
      class: async (value: string) => operations.push([name, 'class', value]),
      await: async (value: string) => operations.push([name, 'await', value]),
      store: async (value: string) => operations.push([name, 'store', value])
    })
  }) } }
  vm.runInNewContext("'use strict';\n" + migration, sandbox, { timeout: 1000 })
  await sandbox.module.exports({ deploy: async (artifact: any) => operations.push(['deploy', artifact.name]) })
  expect(operations).toEqual([
    ['deploy', 'await'], ['await', 'class', '7'],
    ['deploy', 'artifact_await'], ['deploy', 'artifact_await_'],
    ['deploy', 'class'], ['class', 'await', '10'],
    ['deploy', 'NormalControl'], ['NormalControl', 'store', '11']
  ])
})
