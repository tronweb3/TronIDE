import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'
import { createWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js'
import { createSyncEnvelope } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

const language = '[data-id="headerInterfaceLanguage"]'
const outboxKey = 'tronide.encrypted-sync.outbox.v1'
const keep = 'Keep exact pre-existing bytes 中文😀\n'
const phrase = 'synthetic recovery phrase for QA250'
const source = 'pragma solidity ^0.8.0; contract Restored250 { /* exact bytes */ }\n'
async function open (page: Page) {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Keep250.txt', mimeType: 'text/plain', buffer: Buffer.from(keep) })
  await expect.poll(() => readSavedFile(page, 'Keep250.txt')).toBe(keep)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
}
async function upload (page: Page, text: string) {
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-id="encryptedSyncRestore"]').click()
  await (await chooser).setFiles({ name: 'synthetic-backup.json', mimeType: 'application/json', buffer: Buffer.from(text) })
}
async function goodEnvelope () {
  return createSyncEnvelope(createWorkspaceBundle({ workspaceName: 'synthetic-250', files: { 'Restored250.sol': source } }), { passphrase: phrase })
}
async function restore (page: Page, envelope: object) {
  await upload(page, JSON.stringify([{ envelope }]))
  await page.locator('[data-id="encryptedRestorePassphrase"]').fill(phrase)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
  expect(await readSavedFile(page, 'Restored250.sol')).toBe('')
  await page.locator('#modal-footer-ok').click()
  await expect.poll(() => readSavedFile(page, 'Restored250.sol')).toBe(source)
  await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
  expect(await readSavedFile(page, 'Restored250.sol')).toBe(source)
  expect(await readSavedFile(page, 'Keep250.txt')).toBe(keep)
}
const invalidCopy = [
  ['en', 'No valid encrypted workspace backup was found.'],
  ['zh-CN', '未找到有效的加密工作区备份。'],
  ['zh-TW', '未找到有效的加密工作區備份。']
]
const malformedCopy = [
  ['en', 'Encrypted sync envelope is malformed.'],
  ['zh-CN', '备份格式不完整或已损坏，请重新选择备份文件。'],
  ['zh-TW', '備份格式不完整或已損壞，請重新選擇備份檔案。']
]
for (const [name, content] of [['empty', ''], ['non-JSON', 'not a JSON backup'], ['truncated', '[{"envelope":']]) {
  test(`QA250 encrypted malformed: ${name} file refuses without writes and a valid restore still succeeds`, { tag: '@gate' }, async ({ page }) => {
    await open(page)
    const before = await page.evaluate(key => localStorage.getItem(key), outboxKey)
    await upload(page, content)
    for (const [locale, copy] of invalidCopy) {
      await page.locator(language).selectOption(locale)
      await expect(page.locator('[data-id="encryptedSyncStatus"]')).toHaveText(copy)
    }
    await expect(page.locator('[data-id="encryptedRestorePassphrase"]')).toHaveCount(0)
    await expect(page.locator('[data-id="encryptedRestorePreview"]')).toHaveCount(0)
    expect(await readSavedFile(page, 'Restored250.sol')).toBe('')
    expect(await readSavedFile(page, 'Keep250.txt')).toBe(keep)
    expect(await page.evaluate(key => localStorage.getItem(key), outboxKey)).toBe(before)
    await restore(page, await goodEnvelope())
    expect(await readSavedFile(page, 'Keep250.txt')).toBe(keep)
    expect(await page.evaluate(key => localStorage.getItem(key), outboxKey)).toBe(before)
  })
}
for (const field of ['salt', 'iv', 'ciphertext']) {
  test(`QA250 encrypted malformed: ${field} encoding error localizes, clears the phrase, and permits a later valid restore`, { tag: '@gate' }, async ({ page }) => {
    const envelope = await goodEnvelope()
    await open(page)
    const before = await page.evaluate(key => localStorage.getItem(key), outboxKey)
    await upload(page, JSON.stringify([{ envelope: { ...envelope, [field]: '%%%' } }]))
    const input = page.locator('[data-id="encryptedRestorePassphrase"]')
    await input.fill(phrase); await page.locator('#modal-footer-ok').click()
    for (const [locale, copy] of malformedCopy) {
      await page.locator(language).selectOption(locale, { force: true })
      await expect(page.locator('[data-id="encryptedRestoreError"]')).toHaveText(copy)
    }
    await expect(input).toHaveValue('')
    await expect(page.locator('[data-id="encryptedRestorePreview"]')).toHaveCount(0)
    expect(await readSavedFile(page, 'Restored250.sol')).toBe('')
    expect(await readSavedFile(page, 'Keep250.txt')).toBe(keep)
    expect(await page.evaluate(key => localStorage.getItem(key), outboxKey)).toBe(before)
    await page.locator('#modal-footer-cancel').click()
    await restore(page, envelope)
    expect(await page.evaluate(key => localStorage.getItem(key), outboxKey)).toBe(before)
  })
}
for (const format of ['unpadded', 'whitespace']) {
  test(`QA250 encrypted malformed: legal legacy ${format} backup restores exact bytes`, { tag: '@gate' }, async ({ page }) => {
    const encrypted = await goodEnvelope()
    // Legacy backups may omit the detached digest; AES-GCM still authenticates.
    const { integrity: _integrity, ...envelope } = encrypted
    for (const field of ['salt', 'iv', 'ciphertext'] as const) envelope[field] = format === 'unpadded' ? envelope[field].replace(/=+$/, '') : ' \n' + envelope[field] + '\r\n'
    await open(page); await restore(page, envelope)
  })
}
