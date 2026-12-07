import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile, openAISettings } from './helpers'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'
import { publicExpressionFiles, privateFallbackFiles, privateUnquotedFiles } from './fixtures/qa197220-boundaries'
const { tronboxConfig } = require('../../remix-ide/src/app/tabs/runTab/model/tronbox-export')
const files = {
  'tronbox-config.js': tronboxConfig('0.8.6'),
  'Seed.sol': 'contract Seed { uint256 seed = 1; }',
  'config.js': 'const apiKey = import.meta.env.VITE_API_KEY;',
  'remappings.txt': 'qa-seed-lib/=lib/qa-seed-lib/'
}
const phrase = 'synthetic-qa220-recovery-phrase'

async function setup (page: Page, name: string, input: Record<string, string> = files) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(name)
  await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(name)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries(input).map(([name, content]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })))
  for (const [path, content] of Object.entries(input)) await expect.poll(() => readSavedFile(page, path)).toBe(content)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
}
async function home (page: Page) {
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}
async function downloadJson (page: Page, action: () => Promise<unknown>) {
  const downloaded = page.waitForEvent('download', { timeout: 15_000 })
  await action()
  return JSON.parse(await readFile((await (await downloaded).path())!, 'utf8'))
}
async function exportNotice (page: Page, heading: string) {
  const toast = page.locator('[data-shared="tooltipPopup"]').filter({ hasText: heading }).first()
  await expect(toast).toBeVisible()
  await toast.hover()
  const expand = toast.getByRole('button', { name: 'Show full message' })
  // Reactive localized messages already render the full DOM content. Plain
  // string toasts retain their expanded dialog; assert the same content in both.
  if (await expand.count()) {
    await expand.click()
    const notice = page.getByRole('dialog')
    return { notice, close: () => notice.getByRole('button', { name: 'OK', exact: true }).click() }
  }
  return { notice: toast, close: () => toast.locator('[data-id="tooltipCloseButton"]').click() }
}
async function encrypted (page: Page) {
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  const card = page.locator('[data-id="encryptedSyncCard"]')
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase)
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  const savedStatus = await card.locator('[data-id="encryptedSyncStatus"]').innerText()
  const entries = await downloadJson(page, () => card.locator('[data-id="encryptedSyncDownload"]').click())
  return { card, savedStatus, payload: await decryptSyncPayload(entries[0].envelope, { passphrase: phrase }) }
}

test('QA220: generated TronBox config and seed identifiers survive portable, project and encrypted exports', async ({ page }) => {
  test.setTimeout(90_000)
  await setup(page, 'qa220-config'); await home(page)
  const portable = await downloadJson(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(portable.files).toEqual(files)
  const project = await downloadJson(page, async () => {
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await expect(page.locator('[data-id="landingProjectBundleExportOptions"]')).toBeVisible()
    await page.locator('#modal-footer-ok').click()
  })
  expect(project.source.files).toEqual(files)
  expect(project.manifest.remappings).toContain('qa-seed-lib/=lib/qa-seed-lib/')
  const { payload } = await encrypted(page)
  expect(payload.files).toEqual(files)
  for (const [path, content] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(content)
})

test('QA220: detected credentials are visibly excluded while ordinary sources remain intact', async ({ page }, info) => {
  await setup(page, 'qa220-exclusions', { ...files, 'settings.js': `const config = { "privateKey": "${'ab'.repeat(32)}" };` })
  const { card, payload, savedStatus } = await encrypted(page)
  expect(payload.files).toEqual(files)
  expect(savedStatus).toContain('Excluded 1 item(s)')
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('settings.js')
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('credential-shaped content')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('疑似凭据内容')
  expect(await readSavedFile(page, 'settings.js')).toContain('ab'.repeat(32))
  await card.screenshot({ path: info.outputPath('credential-omission.png') })
})

test('QA220: DApp check accepts bytes32, warns about ambiguous values and rejects credential headers with recovery', async ({ page }) => {
  test.setTimeout(90_000)
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('Counter')
  await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', dialog => dialog.accept())
  await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  // Synthetic edits in this isolated workspace. The actual Check project
  // consumer reads the saved production project, not a private React instance.
  const inspect = async (extra: string) => {
    await page.evaluate(content => {
      (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8')
    }, original + '\n' + extra)
    await card.locator('[data-id="dappInspect"]').click()
  }
  await inspect(`const ROLE = '0x${'ab'.repeat(32)}';`)
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files')
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).not.toContainText('Check that it is not a private key')
  await inspect(`const PRIVATE_KEY = 0x${'ab'.repeat(32)};`)
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Invalid DApp project')
  await inspect(`const value = '${'ab'.repeat(32)}';`)
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Check that it is not a private key')
  await inspect('const headers = { \'TRON-PRO-API-KEY\': \'synthetic-api-key\' };')
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Invalid DApp project')
  await expect(card.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
  for (const [, content] of Object.entries(privateFallbackFiles).filter(([path]) => /(?:regex|comment|chain)-fallback/.test(path))) {
    await inspect(content)
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Invalid DApp project')
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText(/credential|secret/i)
  }
  await inspect(publicExpressionFiles['expressions.js'] + '\n' + publicExpressionFiles['client.ts'])
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files')
  await inspect('const apiKey = options.apiKey;')
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files')
  await expect(card.locator('[data-id="dappOpenPreview"]')).toBeEnabled()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).not.toContainText('Check that it is not a private key')
})

test('QA220: Review creates an editable copy of ordinary configuration without changing the original', async ({ page }) => {
  test.setTimeout(90_000)
  const copyFiles = { ...files, ...publicExpressionFiles }
  await setup(page, 'qa220-review', copyFiles)
  await openAISettings(page)
  await page.locator('[data-id="aiReviewModeToggle"]').check()
  await expect(page.locator('[data-id="aiReviewWorkspaceCopy"]')).toBeVisible()
  page.on('dialog', dialog => dialog.type() === 'prompt' ? dialog.accept('qa220') : dialog.accept())
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(/^qa220-copy-/)
  for (const [path, content] of Object.entries(copyFiles)) expect(await readSavedFile(page, path)).toBe(content)
  await page.reload()
  await expect.poll(() => readSavedFile(page, 'tronbox-config.js')).toBe(files['tronbox-config.js'])
  // Reload restores the selected File Explorer before its tree finishes mounting.
  // Clicking the already-selected icon in that gap would collapse the side panel.
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('select[data-id="workspacesSelect"]').selectOption('qa220-review')
  for (const [path, content] of Object.entries(copyFiles)) expect(await readSavedFile(page, path)).toBe(content)
})

test('QA220 returned: prefixed and shell credentials stay out of all source exports and generated artifacts', async ({ page }, info) => {
  test.setTimeout(120000)
  const marker = 'ab'.repeat(32)
  // eslint-disable-next-line no-template-curly-in-string -- Preserve synthetic template source rather than evaluating it.
  const safe = { ...files, 'Vault.sol': 'password = _password;', 'config.py': 'password = os.environ["PASSWORD"]', 'template.sh': 'export PRIVATE_KEY_NILE=\nNEXT=value', 'prompts.json': '{"password":"Enter password","passphrase":"Enter passphrase","secret":"密钥"}', 'headers.js': "const headers = { Authorization: `Bearer ${token}`, other: 'Bearer ' + token };", 'labels.json': '{"password":"Password","mnemonic":"Recovery phrase"}', 'README.md': 'Bearer YOUR_ACCESS_TOKEN\nTransaction: ' + marker }
  const privateFiles = Object.fromEntries(['OWNER_PRIVATE_KEY', 'deployerPrivateKey', 'TRONGRID_API_KEY', 'TRON_PRO_API_KEY', 'ETHERSCAN_API_KEY'].map((key, i) => ['sensitive-' + i + '.js', `const ${key} = "0x${marker}";`]))
  Object.assign(safe, publicExpressionFiles)
  Object.assign(privateFiles, privateFallbackFiles, privateUnquotedFiles)
  privateFiles['fallback.js'] = `({privateKey: process.env.KEY\n  || '0x${marker}'})`
  privateFiles['settings.md'] = 'apiKey: process.env.KEY\n ?? \'synthetic-real-looking-key-123456\''
  privateFiles['mnemonic.txt'] = 'abandon '.repeat(11) + 'about'
  privateFiles['deploy.sh'] = `export PRIVATE_KEY=0x${marker}\nexport MNEMONIC=alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu`
  privateFiles['numeric.py'] = `PRIVATE_KEY = 0x${marker}`
  privateFiles['embedded.js'] = `const script = \`PRIVATE_KEY=0x${marker}\`;`
  privateFiles['nested.js'] = `const privateKey = pick({ a: process.env.A }, process.env.B) || '0x${marker}';`
  privateFiles['comments.js'] = 'const apiKey = process.env.KEY /* comma, colon: */ ?? \'synthetic-real-looking-key-123456\';'
  const publicPrompts = { password: 'Enter your password', mnemonic: 'Recovery phrase (12 words)' }
  Object.assign(safe, {
    'expressions.md': 'secret = keccak256(abi.encodePacked(v, salt));',
    'prompts.txt': Object.entries(publicPrompts).map(([key, label]) => `const ${key} = ${JSON.stringify(label)}`).join('\n'),
    'labels-latest.json': '{"apiKey":"API 密钥","privateKey":"Private key"}',
    'no-semicolon.js': 'const password = process.env.PASSWORD\nthrow new Error(msg || "Password is required")'
  })
  await setup(page, 'qa220-returned', safe)
  // Upload itself excludes credential literals. Seed clearly synthetic saved
  // files directly so this test reaches the distinct export/backup consumers.
  await page.evaluate(input => {
    for (const [path, value] of Object.entries(input)) (window as any).remixFileSystem.writeFileSync('/.workspaces/qa220-returned/' + path, value, 'utf8')
  }, privateFiles)
  for (const [path, value] of Object.entries(privateFiles)) expect(await readSavedFile(page, path)).toBe(value)
  await page.evaluate(marker => {
    const fs = (window as any).remixFileSystem
    fs.mkdirSync('/.workspaces/qa220-returned/build')
    fs.writeFileSync('/.workspaces/qa220-returned/build/config.json', JSON.stringify({ OWNER_PRIVATE_KEY: '0x' + marker }))
    fs.writeFileSync('/.workspaces/qa220-returned/build/Token.json', JSON.stringify({ bytecode: marker, abi: [] }))
  }, marker)
  await home(page)
  const portable = await downloadJson(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(portable.files).toEqual(safe)
  const portableFeedback = await exportNotice(page, 'Workspace backup downloaded:')
  const portableNotice = portableFeedback.notice
  await expect(portableNotice).toContainText('sensitive-0.js:')
  await expect(portableNotice).toContainText('credential-shaped content')
  await expect(portableNotice).toContainText('README.md:')
  await expect(portableNotice).toContainText('Included files to review')
  await expect(portableNotice).toContainText('check that it is not a private key')
  await expect(portableNotice).not.toContainText(marker)
  await page.screenshot({ path: info.outputPath('portable-export-notes.png') })
  await portableFeedback.close()
  const project = await downloadJson(page, async () => { await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click() })
  expect(project.source.files).toEqual(safe)
  expect(project.artifacts['build/config.json']).toBeUndefined()
  expect(project.artifacts['build/Token.json']).toBeTruthy()
  const projectFeedback = await exportNotice(page, 'Project hand-off downloaded')
  const projectNotice = projectFeedback.notice
  await expect(projectNotice).toContainText('build/config.json:')
  await expect(projectNotice).toContainText('credential-shaped content')
  await expect(projectNotice).toContainText('README.md:')
  await expect(projectNotice).not.toContainText(marker)
  await page.screenshot({ path: info.outputPath('project-export-notes.png') })
  await projectFeedback.close()
  const notifications = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]'))
  for (const title of ['Workspace hand-off exported', 'Project hand-off exported']) {
    const notification = notifications.find(item => item.title === title)
    expect(notification.message).toContain('sensitive-0.js:')
    expect(notification.message).toContain('README.md:')
    expect(notification.message).not.toContain(marker)
  }
  const { payload, card } = await encrypted(page)
  expect(payload.files).toEqual(safe)
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('Included files to review: README.md')
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('check that it is not a private key')
  for (const [path, value] of Object.entries(privateFiles)) expect(await readSavedFile(page, path)).toBe(value)
  await info.attach('downloaded-project', { body: JSON.stringify(project), contentType: 'application/json' })
})

test('QA250 mnemonic fragments stay out of exports while ordinary wallet prose survives', async ({ page }) => {
  // Public BIP-39 test vector only; never an actual wallet or signing fixture.
  const vector = 'abandon '.repeat(11) + 'about'
  const safe = { 'wallet.md': 'This wallet guide explains how users can safely connect their browser extension', 'notes.txt': 'abandon '.repeat(12), 'WalletGuide.vue': '<p>Use your browser extension to connect.</p>' }
  const privateFiles = { 'notes.md': '# Backup\n' + vector + '\nKeep offline.', 'Wallet.vue': '<template><p>' + vector + '</p></template>', 'wallet.js': 'export default "' + vector + '";' }
  await setup(page, 'qa250-fragments', { ...safe, ...privateFiles }); await home(page)
  const portable = await downloadJson(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(portable.files).toEqual(safe)
  const project = await downloadJson(page, async () => {
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await expect(page.locator('[data-id="landingProjectBundleExportOptions"]')).toBeVisible()
    await page.locator('#modal-footer-ok').click()
  })
  expect(project.source.files).toEqual(safe)
  for (const [path, content] of Object.entries(privateFiles)) expect(await readSavedFile(page, path)).toBe(content)
})
