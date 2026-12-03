import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile, setEditorText, saveCurrentFile } from './helpers'
import { createHash } from 'node:crypto'
import { configureConsentAI } from './fixtures/qa197220-consent'
const code = (n: number) => `pragma solidity ^0.8.0; library QaLibOne { function a() public pure returns(uint) { return ${n}; } } contract PlainLib { uint public v; uint public paid; constructor() payable { v=QaLibOne.a(); paid=msg.value; } }`
async function compile (page: Page) {
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('PlainLib', { timeout: 45000 })
}
async function readLast (page: Page) {
  const instance = page.locator('.instance').last(); await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.getByRole('button', { name: 'v', exact: true }).click()
  const result = instance.locator('div[class*="contractActionsContainer"]').filter({ has: page.getByRole('button', { name: 'v', exact: true }) }).locator('[data-contract-call-result="read"]')
  await expect(result).toContainText('uint256:')
  return result.textContent()
}
test.use({ video: 'off' })
async function setup (page: Page) {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureSidePanel(page, 'settings', '[data-id="settingsTabGenerateContractMetadata"]')
  if (!await page.locator('[data-id="settingsTabGenerateContractMetadata"]').isChecked()) await page.locator('[data-id="settingsTabGenerateContractMetadataLabel"]').click()
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'PlainLib.sol', mimeType: 'text/plain', buffer: Buffer.from(code(11)) })
  await page.locator('[data-id="treeViewLitreeViewItemPlainLib.sol"]').click(); await compile(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions'); await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('QaLibOne')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await expect(page.locator('.instance')).toHaveCount(1)
  const libraryAddress = (await page.locator('.instance').getAttribute('id'))!.replace(/^instance/, ''); expect(libraryAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
  await ensureFilePanel(page); await page.locator('[data-id="treeViewLitreeViewItemPlainLib.sol"]').click(); await setEditorText(page, code(22)); await saveCurrentFile(page, 'PlainLib.sol', 'return 22;'); await compile(page)
  await expect.poll(() => readSavedFile(page, 'artifacts/PlainLib.json')).toContain('bytecode')
  const metadata = JSON.parse(await readSavedFile(page, 'artifacts/PlainLib.json'))
  metadata.deploy['JavaScript VM (Tron):-'] = { autoDeployLib: false, linkReferences: { 'PlainLib.sol': { QaLibOne: libraryAddress } } }
  await ensureFilePanel(page)
  const artifact = page.locator('[data-id="treeViewLitreeViewItemartifacts/PlainLib.json"]')
  if (!await artifact.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemartifacts"]').click()
  await artifact.click(); await setEditorText(page, JSON.stringify(metadata, null, 2)); await saveCurrentFile(page, 'artifacts/PlainLib.json', '"autoDeployLib": false')
  const saved = await readSavedFile(page, 'artifacts/PlainLib.json')
  await page.locator('[data-id="treeViewLitreeViewItemPlainLib.sol"]').click(); await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('PlainLib')
  const hashes = () => page.locator('[data-id="terminalJournal"] span[id^="tx0x"]').count()
  return { metadata, libraryAddress, saved, hashes }
}
async function saveMetadata (page: Page, metadata: any) {
  await ensureFilePanel(page)
  const artifact = page.locator('[data-id="treeViewLitreeViewItemartifacts/PlainLib.json"]')
  if (!await artifact.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemartifacts"]').click()
  await artifact.click(); const text = JSON.stringify(metadata, null, 2)
  await setEditorText(page, text); await saveCurrentFile(page, 'artifacts/PlainLib.json', text)
  await page.locator('[data-id="treeViewLitreeViewItemPlainLib.sol"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  return text
}
const deployTool = { name: 'deploy_contract', input: { contract_name: 'PlainLib', source_file: 'PlainLib.sol', args: [], value: '0' } }
const approval = (page: Page) => page.locator('.ant-modal-confirm:visible').filter({ hasText: 'DEPLOY PlainLib' })
const results = (requests: any[]) => requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content)))
async function send (page: Page) {
  await page.locator('.textarea-wrapper textarea').fill('Run the synthetic QA steps and report completion.')
  await page.locator('[data-id="aiSendButton"]').click()
}
async function approve (page: Page) {
  await expect(approval(page)).toBeVisible(); await approval(page).locator('.ant-btn-primary').click()
}
for (const format of ['0x', '41', 'base58']) {
  test(format === '0x' ? 'QA275 actual Chat uses configured old library without replacement transaction and preserves explicit zero value @gate' : `QA250257 ${format} explicit library preserves manual and AI reuse, bytecode and zero payment @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const { libraryAddress, metadata, hashes } = await setup(page)
    let saved = await readSavedFile(page, 'artifacts/PlainLib.json')
    if (format !== '0x') {
      const hex = '41' + libraryAddress.slice(2)
      let address = hex
      if (format === 'base58') {
      // Independent Base58Check fixture, not the production address utility.
        const payload = Buffer.from(hex, 'hex')
        const checksum = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4)
        let n = BigInt('0x' + Buffer.concat([payload, checksum]).toString('hex')); address = ''
        const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
        while (n) { address = alphabet[Number(n % 58n)] + address; n /= 58n }
      }
      metadata.deploy['JavaScript VM (Tron):-'].linkReferences['PlainLib.sol'].QaLibOne = address
      saved = await saveMetadata(page, metadata)
    }
    const beforeManual = await hashes(); await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect(page.locator('.instance')).toHaveCount(2)
    const manualDelta = await hashes() - beforeManual; const manualValue = await readLast(page)
    expect(manualDelta).toBe(1); expect(manualValue).toMatch(/uint256:\s*11(?:\s|$)/)
    // A payable constructor makes loss of the explicit AI zero observable even
    // when a stale manual panel value would otherwise silently succeed.
    await page.locator('#value').fill('7')
    const beforeAI = await hashes()
    const requests = await configureConsentAI(page, [deployTool], true, true)
    await approve(page); await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    await ensureSidePanel(page, 'udapp', '#runTabView'); await expect(page.locator('.instance')).toHaveCount(3)
    const delta = await hashes() - beforeAI; const aiValue = await readLast(page)
    const instance = page.locator('.instance').last(); await instance.getByRole('button', { name: 'paid', exact: true }).click()
    await expect(instance.locator('div[class*="contractActionsContainer"]').filter({ has: page.getByRole('button', { name: 'paid', exact: true }) }).locator('[data-contract-call-result="read"]')).toContainText(/uint256:\s*0(?:\s|$)/)
    await info.attach('address-fee-value-oracle', { body: JSON.stringify({ libraryAddress, manualValue, aiValue, delta, results: results(requests) }), contentType: 'application/json' })
    expect(delta).toBe(1); expect(aiValue).toMatch(/uint256:\s*11(?:\s|$)/)
    expect(await readSavedFile(page, 'artifacts/PlainLib.json')).toBe(saved)
  })
}
for (const mode of ['default', 'true']) {
  test(`QA275 AI ${mode} library mode still deploys the current library and main @gate`, async ({ page }) => {
    test.setTimeout(120000)
    const { metadata, hashes } = await setup(page)
    if (mode === 'default') delete metadata.deploy['JavaScript VM (Tron):-']
    else metadata.deploy['JavaScript VM (Tron):-'] = { autoDeployLib: true }
    const saved = await saveMetadata(page, metadata); const before = await hashes()
    await configureConsentAI(page, [deployTool], true, true); await approve(page)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    await ensureSidePanel(page, 'udapp', '#runTabView'); await expect(page.locator('.instance')).toHaveCount(2)
    expect(await hashes() - before).toBe(2); expect(await readLast(page)).toMatch(/uint256:\s*22(?:\s|$)/)
    expect(await readSavedFile(page, 'artifacts/PlainLib.json')).toBe(saved)
  })
}
for (const change of ['address', 'mode']) {
  test(`QA275 changing library ${change} while the actual approval is open sends nothing @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const { metadata, hashes } = await setup(page); const before = await hashes()
    const requests = await configureConsentAI(page, [deployTool], true, true)
    await expect(approval(page)).toBeVisible()
    if (change === 'address') metadata.deploy['JavaScript VM (Tron):-'].linkReferences['PlainLib.sol'].QaLibOne = '0x' + 'ab'.repeat(20)
    else metadata.deploy['JavaScript VM (Tron):-'] = { autoDeployLib: true }
    // Deterministic external-file-change fault injection into this fresh,
    // synthetic workspace only; no direct AI/plugin/deployment calls.
    const changed = JSON.stringify(metadata, null, 2)
    await page.evaluate(text => {
      const ws = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
      ;(window as any).remixFileSystem.writeFileSync(`.workspaces/${ws}/artifacts/PlainLib.json`, text, 'utf8')
    }, changed)
    expect(await readSavedFile(page, 'artifacts/PlainLib.json')).toBe(changed)
    await approve(page); await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    const failure = results(requests).find(r => r.code === 'NOT_READY')
    await info.attach('changed-library-policy', { body: JSON.stringify(results(requests)), contentType: 'application/json' })
    expect(failure).toBeTruthy(); expect(failure.uncertainty).toBeFalsy()
    expect(await hashes()).toBe(before); await expect(page.locator('.instance')).toHaveCount(1)
  })
}
test('QA275 invalid explicit address refuses without uncertainty and a fresh same-task approval can recover @gate', async ({ page }, info) => {
  test.setTimeout(120000)
  const { metadata, libraryAddress, hashes } = await setup(page)
  metadata.deploy['JavaScript VM (Tron):-'].linkReferences['PlainLib.sol'].QaLibOne = '<address>'
  await saveMetadata(page, metadata); const before = await hashes()
  const requests = await configureConsentAI(page, [deployTool, deployTool], true, true, false)
  let release: () => void; const waitForEdit = new Promise<void>(resolve => { release = resolve }); let held = false
  await page.route('https://qa-consent.invalid/v1/**', async route => {
    const body = route.request().postDataJSON()
    if (!held && body?.messages?.some((m: any) => m.role === 'tool')) { held = true; await waitForEdit }
    await route.fallback()
  })
  try {
    await send(page); await approve(page)
    await expect.poll(() => held).toBe(true)
    expect(await hashes()).toBe(before); await expect(page.locator('.instance')).toHaveCount(1)
    metadata.deploy['JavaScript VM (Tron):-'].linkReferences['PlainLib.sol'].QaLibOne = libraryAddress
    const saved = await saveMetadata(page, metadata); release!()
    await expect(approval(page)).toBeVisible()
    const failure = results(requests).find(r => r.code === 'NOT_READY')
    expect(failure).toBeTruthy(); expect(failure.uncertainty).toBeFalsy(); expect(await hashes()).toBe(before)
    await approve(page); await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    await ensureSidePanel(page, 'udapp', '#runTabView'); await expect(page.locator('.instance')).toHaveCount(2)
    expect(await hashes() - before).toBe(1); expect(await readLast(page)).toMatch(/uint256:\s*11(?:\s|$)/)
    expect(await readSavedFile(page, 'artifacts/PlainLib.json')).toBe(saved)
    await info.attach('same-task-refusal-and-recovery', { body: JSON.stringify(results(requests)), contentType: 'application/json' })
  } finally { release!() }
})
