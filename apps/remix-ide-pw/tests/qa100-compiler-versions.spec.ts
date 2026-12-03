/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, ensureSidePanel, readSavedFile } from './helpers'
// Remote cases are explicit offline consumers: only download transport is mocked.
// Supply an independently fetched official manifest and existing compiler cache;
// bytes must match its hash before the real browser worker is allowed to run.
const cacheDirectory = process.env.TRONIDE_SOLC_CACHE
const manifestPath = process.env.TRONIDE_SOLC_MANIFEST
const manifest = manifestPath ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null
const source = '// SPDX-License-Identifier: MIT\npragma solidity >=0.5.0 <0.9.0;\ncontract VersionStorage { uint public value; function set(uint v) external { value = v; } }'
function opcodes (hex: string) {
  const bytes = Buffer.from(hex, 'hex')
  const decoded = []
  for (let pc = 0; pc < bytes.length; pc++) {
    const opcode = bytes[pc]
    decoded.push({ pc, opcode })
    if (opcode >= 0x60 && opcode <= 0x7f) pc += opcode - 0x5f
  }
  return decoded
}

for (const version of ['0.5.16', '0.8.31', '0.8.20']) {
  test(`EX-06: real Tron ${version}${version === '0.8.20' ? ' bundled' : ''} compiler output deploys and executes in VM`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(150_000)
    const bundled = version === '0.8.20'
    test.skip(!bundled && (!cacheDirectory || !manifest), 'Remote compiler consumer requires explicit TRONIDE_SOLC_CACHE and TRONIDE_SOLC_MANIFEST')
    const build = bundled ? { path: 'builtin', version } : manifest.builds.find((entry: any) => entry.version === version)
    expect(build).toBeTruthy()
    let sha256: string | undefined
    let compilerRequests = 0
    if (manifest) {
      await page.route('**/list.json*', route => route.fulfill({
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(manifest)
      }))
    }
    if (!bundled) {
      const bytes = fs.readFileSync(path.join(cacheDirectory!, `soljson_v${version}.js`))
      sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
      expect('0x' + sha256).toBe(build.sha256)
      await page.route(`**/${build.path}`, route => {
        compilerRequests++
        return route.fulfill({
          contentType: 'application/javascript',
          headers: { 'access-control-allow-origin': '*' },
          body: bytes
        })
      })
    }
    await page.goto(`/#version=${encodeURIComponent(build.path)}&optimize=false&runs=200&evmVersion=tron`, { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Version.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('[data-id="treeViewLitreeViewItemVersion.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    // Explicitly select after the requested source is active; startup may first
    // reconcile the initial template's compiler before the uploaded file opens.
    await expect(page.locator('#versionSelector')).toBeEnabled({ timeout: 30_000 })
    await page.locator('#versionSelector').selectOption(build.path)
    await expect(page.locator('#versionSelector')).toHaveValue(build.path)
    if (!bundled) await expect.poll(() => compilerRequests, { timeout: 30_000 }).toBeGreaterThan(0)
    await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 45_000 })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('VersionStorage', { timeout: 45_000 })
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('VersionStorage')
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    const instance = page.locator('.instance').first()
    await expect(instance).toBeVisible({ timeout: 30_000 })
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'value', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 0')
    await instance.locator('input[title="uint256 v"]').fill('42')
    await instance.getByRole('button', { name: 'set', exact: true }).click()
    await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
    await instance.getByRole('button', { name: 'value', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 42')
    const recorder = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
    await recorder.locator('i[class*="arrow"]').first().click()
    await page.locator('button.savetransaction').click()
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('remix-tab[id$="scenario.json"]')).toBeVisible()
    const scenario = JSON.parse(await readSavedFile(page, 'scenario.json'))
    const creation = scenario.transactions[0].record
    expect(creation.compiler.version).toBe(version)
    // Limit the oracle to the executable constructor prefix, before its first
    // RETURN/INVALID. Metadata bytes or PUSH immediate data are not opcodes.
    const decoded = opcodes(creation.bytecode)
    const constructor = decoded.slice(0, decoded.findIndex(entry => entry.opcode === 0xf3) + 1)
    expect(constructor.some(entry => entry.opcode === 0x5f)).toBe(version !== '0.5.16')
    fs.writeFileSync(info.outputPath('recorded-scenario.json'), JSON.stringify(scenario, null, 2))
    fs.writeFileSync(info.outputPath('evidence.json'), JSON.stringify({
      sha: await (await page.request.get('/ver.txt')).text(),
      version,
      manifest: build,
      compilerSha256: sha256,
      compilerRequests,
      actualCompiler: creation.compiler,
      constructor,
      result: await instance.locator('[data-contract-call-result="read"]').innerText(),
      layer: bundled
        ? 'Real same-origin bundled compiler, UI and JS VM. No soljson download mock; not FullNode TVM proof.'
        : 'Real UI, official-manifest-identical cached compiler bytes, actual browser compiler and JS VM. Download transport mocked; not FullNode TVM proof.'
    }, null, 2))
    await page.screenshot({ path: info.outputPath('executed.png') })
  })
}
