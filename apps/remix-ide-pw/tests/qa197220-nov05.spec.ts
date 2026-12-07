import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, blockCompilerSources, useBuiltinCompiler, readSavedFile, expandRunModule, openAISettings } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

async function setup (page: Page, files: Record<string, string>, compiler = false) {
  if (compiler) await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  else await blockCompilerSources(page)
  await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(files => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/qa-nov05'
    if (fs.existsSync(root)) throw Error('Do not overwrite existing workspace')
    fs.mkdirSync(root)
    for (const [name, content] of Object.entries(files)) {
      let dir = root
      for (const part of name.split('/').slice(0, -1)) { dir += '/' + part; if (!fs.existsSync(dir)) fs.mkdirSync(dir) }
      fs.writeFileSync(root + '/' + name, content, 'utf8')
    }
  }, files)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' }); await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption('qa-nov05')
  if (compiler) {
    await page.locator('[data-id="treeViewLitreeViewItemPublic.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  }
}
const results = (requests: any[]) => requests.flatMap(r => (r.messages || []).filter((m: any) => m.role === 'tool').map((m: any) => { try { const data = JSON.parse(m.content); return data?.boundary?.type === 'tronide_untrusted_tool_output' ? data.result : data } catch { return { summary: m.content } } }))
const approval = (page: Page) => page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]') })
for (const kind of ['relative', 'nested', 'package']) {
  test(`QA197 Nov05 actual run_tests missing ${kind} import returns useful diagnostics @gate`, async ({ page }, info) => {
    await page.route('https://unpkg.com/**', route => route.fulfill({ status: 404, body: 'SYNTHETIC_MISSING_PACKAGE_RESPONSE', headers: { 'access-control-allow-origin': '*' } }))
    const imported = kind === 'package' ? '@qa-missing/pkg/Nope.sol' : kind === 'nested' ? './Dep.sol' : './Nope.sol'
    const files: Record<string, string> = { 'Public.sol': 'pragma solidity ^0.8.0; contract Public {}', 'pub2/Imp_test.sol': `pragma solidity ^0.8.0; import "${imported}"; contract ImpTest {}` }
    if (kind === 'nested') files['pub2/Dep.sol'] = 'pragma solidity ^0.8.0; import "./Nope.sol"; library Dep {}'
    await setup(page, files, true)
    const requests = await configureConsentAI(page, [{ name: 'run_tests', input: { path: 'pub2/Imp_test.sol' } }], false)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(results(requests).some(r => /Unable to import source.*Nope.sol/.test(r.summary))).toBe(true)
    expect(JSON.stringify(requests)).not.toContain('AI diagnostics could not be verified'); expect(JSON.stringify(requests)).not.toContain('SYNTHETIC_MISSING_PACKAGE_RESPONSE')
    for (const [name, content] of Object.entries(files)) expect(await readSavedFile(page, name)).toBe(content)
    await info.attach('actual-runner-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}
for (const kind of ['missing', 'import-tab', 'other-tab']) {
  test(`QA197 Nov05 compiler Explain remains usable after ${kind} @gate`, async ({ page }) => {
    await page.route('https://unpkg.com/**', route => route.fulfill({ status: 404, body: 'not found', headers: { 'access-control-allow-origin': '*' } }))
    const files = { 'Public.sol': `pragma solidity ^0.8.0; import "./${kind === 'missing' ? 'Nope' : 'Bad'}.sol"; contract Public {}`, 'Bad.sol': 'pragma solidity ^0.8.0; contract Broken { function broken( }', 'Other.sol': 'pragma solidity ^0.8.0; contract Other {}' }
    await setup(page, files, true)
    const requests = await configureConsentAI(page, [], false, true, false)
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="rendererExplain"]').first()).toBeVisible({ timeout: 30_000 })
    if (kind !== 'missing') {
      await ensureFilePanel(page); await page.locator(`[data-id="treeViewLitreeViewItem${kind === 'import-tab' ? 'Bad' : 'Other'}.sol"]`).click()
      await ensureSidePanel(page, 'solidity', '#versionSelector')
    }
    await page.locator('[data-id="rendererExplain"]').first().click()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(JSON.stringify(requests)).toMatch(kind === 'missing' ? /Unable to import source.*Nope.sol/ : /ParserError/)
    expect(JSON.stringify(requests)).not.toContain('AI diagnostics could not be verified')
  })
}
const marker = 'QaUrlLiteral2026'
const urlFile = "module.exports={networks:{nile:{privateKey:process.env.PRIVATE_KEY,fullHost:'https://nile.trongrid.io?apikey=" + marker + "'}}}"
for (const decision of ['approve', 'reject', 'changed']) {
  test(`QA197 Nov05 URL credential named-file consent ${decision} @gate`, async ({ page }) => {
    await setup(page, { 'tronbox-config.js': urlFile })
    const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: 'tronbox-config.js' } }], false)
    const modal = approval(page); await expect(modal).toContainText('tronbox-config.js')
    expect(JSON.stringify(requests)).not.toContain(marker)
    if (decision === 'changed') await page.evaluate(() => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa-nov05/tronbox-config.js', 'const changed=1;', 'utf8'))
    await modal.getByRole('button', { name: decision === 'reject' ? 'Reject' : 'Send this file', exact: true }).click()
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    if (decision === 'approve') { expect(JSON.stringify(requests)).toContain(marker); expect(results(requests).some(r => r.ok === true && r.summary.includes(marker))).toBe(true) } else expect(JSON.stringify(requests)).not.toContain(marker)
  })
}
const publicFiles = { 'Public.sol': 'pragma solidity ^0.8.0; contract Public {}', 'ref.sh': 'API_KEY=$API_KEY node app.js\nmysql --password="$DB_PASSWORD" -e x\nPASSWORD="$1"', 'compose.yml': 'PASSWORD: "$PASSWORD"', 'config.toml': 'password = "$DB_PASSWORD"' }
// eslint-disable-next-line no-template-curly-in-string -- Literal shell interpolation is the regression input.
const reviewFiles = { 'tronbox-config.js': urlFile, 'option.sh': 'tool --api-key=QaOptionLiteral2026 run\nmysql --password="${DB_PASSWORD}QaSuffix2026"', 'console.md': '```console\nNODE_ENV=production API_KEY=QaFenceLiteral2026 node app.js\n```', 'nested.sh': 'export PASSWORD=$(curl -u user:QaNestedCredential2026 https://example.invalid)' }
const privateFiles = { 'pem.sh': "export PRIVATE_KEY=$(cat <<'EOF'\n-----BEGIN PRIVATE KEY-----\nUUFTWU5USEVUSUNPTkxZ\n-----END PRIVATE KEY-----\nEOF\n)", '.env': 'API_KEY="$(op read op://vault/api)"' }
async function download (page: Page, action: () => Promise<unknown>) { const event = page.waitForEvent('download'); await action(); return JSON.parse(await readFile((await (await event).path())!, 'utf8')) }
for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA220 Nov05 ${kind} preserves refs, names review files and excludes raw secrets @gate`, async ({ page }) => {
    await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
    let files, notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const card = page.locator('[data-id="encryptedSyncCard"]'); const phrase = 'synthetic Nov05 backup phrase'
      await card.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase); await card.locator('[data-id="encryptedSyncUnlock"]').click()
      await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled(); await card.locator('[data-id="encryptedSyncQueue"]').click()
      await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
      const queue = await download(page, () => card.locator('[data-id="encryptedSyncDownload"]').click()); files = (await decryptSyncPayload(queue[0].envelope, { passphrase: phrase })).files; notice = card.locator('[data-id="encryptedSyncOmissions"]')
    } else {
      await page.locator('.homeIcon[role="button"]').click(); const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const bundle = await download(page, async () => { await page.locator(kind === 'portable' ? '[data-id="landingWorkspaceBundleExport"]' : '[data-id="landingProjectBundleExport"]').click(); if (kind === 'project') await page.locator('#modal-footer-ok').click() })
      files = kind === 'portable' ? bundle.files : bundle.source.files; notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    expect(files).toEqual({ ...publicFiles, ...reviewFiles })
    for (const path of Object.keys(reviewFiles)) await expect(notice).toContainText(path)
    for (const path of Object.keys(privateFiles)) await expect(notice).toContainText(path)
    for (const [path, content] of Object.entries({ ...publicFiles, ...reviewFiles, ...privateFiles })) expect(await readSavedFile(page, path)).toBe(content)
  })
}
test('QA220 Nov05 editable copy uses the same byte-preserving credential policy @gate', async ({ page }) => {
  await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
  await openAISettings(page); await page.locator('[data-id="aiReviewModeToggle"]').check()
  const confirmations: string[] = []; page.on('dialog', d => { if (d.type() === 'prompt') return d.accept('Nov05'); confirmations.push(d.message()); return d.accept() })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click(); await expect(page.locator('#workspacesSelect')).toHaveValue(/^Nov05-copy-/)
  for (const [path, content] of Object.entries({ ...publicFiles, ...reviewFiles })) expect(await readSavedFile(page, path)).toBe(content)
  for (const path of Object.keys(privateFiles)) expect(await readSavedFile(page, path)).toBe('')
  expect(confirmations).toHaveLength(1); for (const path of [...Object.keys(reviewFiles), ...Object.keys(privateFiles)]) expect(confirmations[0]).toContain(path)
})

test('QA220 Nov05 DApp inspection shares URL/option/reference/raw-secret decisions @gate', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'); await card.locator('[data-id="dappContractName"]').fill('Public'); await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', d => d.accept()); await card.locator('[data-id="dappGenerate"]').click(); await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  for (const [kind, example] of [
    ['reference', 'execSync(\'mysql --password="$DB_PASSWORD" -e x\');'],
    ['literal', "execSync('tool --api-key=QaOptionLiteral2026 run');"],
    ['url', 'const endpoint="https://node.example?token=QaUrlLiteral2026";'],
    ['raw-secret', 'execSync(' + JSON.stringify(privateFiles['pem.sh']) + ');']
  ]) {
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), original + '\n' + example)
    await card.locator('[data-id="dappInspect"]').click()
    const status = card.locator('[data-id="dappWorkbenchStatus"]')
    if (kind === 'raw-secret') await expect(status).toContainText('Invalid DApp project')
    else {
      await expect(status).toContainText('Project files checked: 6 files')
      if (kind === 'reference') await expect(status).not.toContainText('Ambiguous credential-like expression')
      else await expect(status).toContainText('Ambiguous credential-like expression: review this file before sharing.')
    }
  }
})
for (const kind of ['assignments', 'islands']) {
  test(`QA220 Nov05 production export ${kind} preserves bytes within the original scan budget @gate`, async ({ page }, info) => {
    const island = '```js\n@invalid\npassword=token;\n' + 'abc.'.repeat(14000) + 'tail\n```\n'
    const payload = island.repeat(Math.floor(240000 / island.length)).padEnd(240000, ' ')
    // Keep each file within the existing 400000-character export limit while
    // exercising the reported 480KB aggregate scan and every complete island.
    const files = kind === 'assignments' ? { 'large.md': 'A=1,'.repeat(97500) } : { 'large-a.md': payload, 'large-b.md': payload }
    await setup(page, files)
    await page.locator('.homeIcon[role="button"]').click(); const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const start = performance.now()
    const bundle = await download(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
    const elapsed = performance.now() - start
    expect(bundle.files).toEqual(files); expect(elapsed).toBeLessThan(3000)
    await info.attach('production-export-budget', { body: JSON.stringify({ kind, bytes: Object.values(files).reduce((sum, value) => sum + value.length, 0), elapsedMs: elapsed, budgetMs: 3000 }), contentType: 'application/json' })
  })
}
