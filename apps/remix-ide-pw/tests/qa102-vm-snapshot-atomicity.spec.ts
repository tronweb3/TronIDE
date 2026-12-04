import { test, expect, Page, Locator } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'
import { expandRunModule } from './helpers'
import fs from 'node:fs/promises'
const { keccak, bufferToHex } = require('ethereumjs-util')
const states = new Map<string, any>()
test.afterEach(async ({ page }, info) => {
  const state = states.get(info.testId)
  if (state) {
    state.finalUrl = page.url()
    state.errors = state.errors || []
    state.visible = await page.locator('body').innerText().catch(() => 'page unavailable')
    await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(state, null, 2))
    await page.screenshot({ path: info.outputPath('final.png'), fullPage: true }).catch(() => {})
    states.delete(info.testId)
  }
})
async function write (page: Page, instance: Locator, value: number) {
  const attempts = page.locator('[data-id="transactionAttemptGroup"]')
  const before = await attempts.count()
  await instance.locator('input[title="uint256 v"]').fill(String(value))
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(attempts).toHaveCount(before + 1)
  await expect(attempts.last()).toHaveAttribute('data-status', 'success')
}
async function attach (page: Page, address: string) {
  await page.locator('input.ataddressinput').fill(address)
  await page.locator('#runAndDeployAtAdressButton').click()
  const instance = page.locator('.instance').first()
  await expect(instance).toBeVisible()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  return instance
}
async function read (instance: Locator, value: number) {
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText(`uint256: ${value}`)
}
test('Rejected portable snapshot import preserves live VM state and the next write', { tag: '@gate' }, async ({ page }, info) => {
  const repeat = 1
  const state: any = { case: 'snapshot-import-atomicity', repeat, phase: 'setup', errors: [] }
  states.set(info.testId, state)
  page.on('pageerror', error => state.errors.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && new URL(request.url()).origin !== 'https://test.tronide.allsandlab.com') return route.abort()
    return route.continue()
  })
  await deploy(page)
  let instance = page.locator('.instance').first()
  const address = (await instance.getAttribute('id'))!.replace(/^instance/, '')
  state.address = address
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await write(page, instance, 42)
  await read(instance, 42)
  await expandRunModule(page, 'vmSnapshotsCard')
  const label = `p1-import-atomicity-${repeat}`
  await page.locator('[data-id="vmSnapshotLabel"]').fill(label)
  await page.locator('[data-id="vmSnapshotCreate"]').click()
  const row = page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: label })
  await expect(row).toHaveCount(1)
  const pending = page.waitForEvent('download')
  await row.locator('[data-id="vmSnapshotDownload"]').click()
  const downloaded = await pending
  const bytes = await fs.readFile((await downloaded.path())!)
  const manifest = JSON.parse(bytes.toString())
  await fs.writeFile(info.outputPath('actual-produced-snapshot.json'), bytes)
  state.originalState = { value: 42, root: manifest.stateRoot, accountCount: manifest.accounts.length }
  await write(page, instance, 99)
  await read(instance, 99)
  page.once('dialog', dialog => dialog.accept())
  await row.locator('[data-id="vmSnapshotRestore"]').click()
  await expect(page.locator('.instance')).toHaveCount(0)
  instance = await attach(page, address)
  // A first write, not a preceding read, proves the restored VM runner is usable.
  await write(page, instance, 43)
  await read(instance, 43)
  state.normalRestoreControl = 'PASS: saved42 -> changed99 -> restore -> firstwrite43 -> read43'
  await write(page, instance, 99)
  await read(instance, 99)
  const malformed = JSON.parse(JSON.stringify(manifest))
  malformed.id += '-oversized-slot'
  malformed.label = 'invalid 33-byte storage value'
  malformed.stateRoot = '0x' + 'ab'.repeat(32)
  const account = malformed.accounts.find((account: any) => account.address.toLowerCase() === address.toLowerCase())
  expect(account).toBeTruthy()
  expect(account.storage.length).toBeGreaterThan(0)
  account.storage[0].value = '0x' + '11'.repeat(33)
  const { contentHash, ...payload } = malformed
  malformed.contentHash = bufferToHex(keccak(Buffer.from(JSON.stringify(payload))))
  await fs.writeFile(info.outputPath('invalid-portable-snapshot.json'), JSON.stringify(malformed, null, 2))
  state.phase = 'business-boundary: actual public import of checksum-correct invalid storage'
  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-id="vmSnapshotImport"]').setInputFiles({ name: 'invalid-slot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(malformed)) })
  const failure = page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /VM snapshot import failed/ }).last()
  await expect(failure).toBeVisible({ timeout: 10000 })
  state.importError = await failure.innerText()
  // A fresh instance has no cached read result: the consumer must read the live VM.
  await page.locator('[data-id="deployAndRunClearInstances"]').click()
  await expect(page.locator('.instance')).toHaveCount(0)
  instance = await attach(page, address)
  await expect(instance.locator('[data-contract-call-result="read"]')).not.toContainText('uint256:')
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect.poll(async () => {
    const result = await instance.locator('[data-contract-call-result="read"]').innerText().catch(() => '')
    state.afterRejectedImport = result
    return result
  }, { timeout: 3000 }).toContain('uint256: 99')
  await write(page, instance, 100)
  await read(instance, 100)
  state.nextWriteControl = 'PASS: rejected import -> read99 -> write100 -> read100'
  state.phase = 'verified-preserved'
})
