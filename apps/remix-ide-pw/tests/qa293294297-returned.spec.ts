import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, blockCompilerSources, readSavedFile } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'

const marker = 'QaLiteral2026'
const workspace = 'qa-returned-regressions'
const commands = ['run --rm', '-f prod.yml exec', '--file prod.yml exec', '--file=prod.yml exec', '--verbose exec', '--project-name qa exec', 'run --rm -p 8080:80', '-f prod.yml run --rm']
const literals = Object.fromEntries(commands.map((command, i) => [`literal-${i}.sh`, `docker-compose ${command} db mysql -u root -p${marker}`]))
const references = Object.fromEntries(commands.map((command, i) => [`reference-${i}.sh`, `docker-compose ${command} db mysql -u root -p"$MYSQL_ROOT_PASSWORD"`]))
const publicMetadata = {
  'docker-compose.yml': 'services:\n  db:\n    environment:\n      MYSQL_ROOT_PASSWORD_FILE: /run/secrets/mysql-root\n      POSTGRES_PASSWORD_FILE: /run/secrets/postgres\n      MYSQL_ALLOW_EMPTY_PASSWORD: "yes"',
  'labels.json': JSON.stringify({ forgot_password: 'Forgot your password?', passwordField: 'Account password input' }),
  'config.js': 'const passwordField = "password-input"; const PASSWORD_MIN_LENGTH = 8;',
  'login.sh': 'aws ecr get-login-password | docker login --username AWS --password-stdin registry.example.com',
  'podman.sh': 'aws ecr get-login-password | podman login --username AWS --password-stdin registry.example.com',
  'reference.yml': 'DB_PASSWORD: ${DB_PASSWORD}\nPOSTGRES_PASSWORD: $POSTGRES_PASSWORD'
}
const passwords = { 'database.yml': `MYSQL_ROOT_PASSWORD: ${marker}`, 'database.json': JSON.stringify({ dbPassword: marker }) }

async function setup (page: Page, files: Record<string, string>) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(({ workspace, files }) => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/' + workspace
    if (fs.existsSync(root)) throw new Error('Refuse to overwrite an existing workspace')
    fs.mkdirSync(root)
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(root + '/' + name, content, 'utf8')
  }, { workspace, files })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible({ timeout: 30000 })
  await page.locator('#workspacesSelect').selectOption(workspace)
  await expect(page.locator('#workspacesSelect')).toHaveValue(workspace)
}

const toolResults = (requests: any[]) => requests.flatMap(r => (r.messages || []).filter((m: any) => m.role === 'tool').map((m: any) => {
  const data = JSON.parse(m.content)
  return data?.boundary?.type === 'tronide_untrusted_tool_output' ? data.result : data
}))

for (const [ticket, sensitive, publicFiles] of [['293', literals, references], ['294', passwords, publicMetadata]] as const) {
  test(`QA${ticket} returned: export retains public files and reports every credential file`, async ({ page }, info) => {
    await setup(page, { ...sensitive, ...publicFiles })
    await page.locator('.homeIcon[role="button"]').click()
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const download = page.waitForEvent('download')
    await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
    const bundle = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
    expect(bundle.files).toEqual(ticket === '293' ? { ...sensitive, ...publicFiles } : publicFiles)
    const notice = page.locator('[data-shared="tooltipPopup"]').last()
    for (const path of Object.keys(sensitive)) await expect(notice).toContainText(path)
    for (const path of Object.keys(publicFiles)) await expect(notice).not.toContainText(path)
    await expect(notice).not.toContainText(marker)
    for (const [path, content] of Object.entries({ ...sensitive, ...publicFiles })) expect(await readSavedFile(page, path)).toBe(content)
    await info.attach('export', { body: JSON.stringify(bundle), contentType: 'application/json' })
  })
  test(`QA${ticket} returned: AI credential values cannot leave without approval`, async ({ page }, info) => {
    await setup(page, sensitive)
    const paths = Object.keys(sensitive)
    const requests = await configureConsentAI(page, paths.map(path => ({ name: 'read_file', input: { path } })), false)
    if (ticket === '293') {
      for (const path of paths) {
        const modal = page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]') }).filter({ hasText: 'File: ' + path })
        await expect(modal).toBeVisible()
        expect(JSON.stringify(requests)).not.toContain(marker)
        await modal.getByRole('button', { name: 'Reject', exact: true }).click()
        await expect(modal).toHaveCount(0)
      }
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(JSON.stringify(requests)).not.toContain(marker)
    const results = toolResults(requests)
    expect(results.length).toBeGreaterThanOrEqual(paths.length)
    expect(results.every(r => r.ok === false)).toBe(true)
    await expect(page.locator('[data-id="ai-tool-approval-body"]')).toHaveCount(0)
    await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
  test(`QA${ticket} returned: AI public references and metadata remain directly readable`, async ({ page }, info) => {
    await setup(page, publicFiles)
    const requests = await configureConsentAI(page, Object.keys(publicFiles).map(path => ({ name: 'read_file', input: { path } })), false)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    await expect(page.locator('[data-id="ai-tool-approval-body"]')).toHaveCount(0)
    const results = toolResults(requests).filter(r => r.ok).map(r => JSON.parse(r.summary))
    for (const [path, content] of Object.entries(publicFiles)) expect(results).toContainEqual({ path, content })
    await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}

async function cancelWithArrow (page: Page) {
  const dialog = page.locator('[role="dialog"]:visible')
  await expect(dialog.locator('.modal-ok')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(dialog.locator('.modal-cancel')).toHaveClass(/btn-dark/)
  await expect(dialog.locator('.modal-cancel')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
}

test('QA297: right arrow then Enter cancels workspace deletion; reopening resets input confirmation', async ({ page }) => {
  await setup(page, { 'keep.txt': 'keep this workspace' })
  await page.locator('[data-id="workspaceDelete"]').click()
  await cancelWithArrow(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(workspace)
  expect(await readSavedFile(page, 'keep.txt')).toBe('keep this workspace')
  await page.locator('[data-id="workspaceDelete"]').click()
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Escape')
  await page.locator('[data-id="workspaceCreate"]').click()
  const input = page.locator('#workspaceCreateName')
  await expect(input).toBeFocused()
  await expect(page.locator('[role="dialog"]:visible .modal-ok')).toHaveClass(/btn-dark/)
  const template = page.locator('#wsTemplateSelect')
  await template.focus(); await template.press('ArrowRight'); await expect(template).toBeFocused()
  await input.fill('qa297-created'); await template.selectOption('empty')
  await input.press('Home'); await input.press('ArrowRight')
  expect(await input.evaluate((e: HTMLInputElement) => e.selectionStart)).toBe(1)
  await input.press('Enter')
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa297-created')
  await page.locator('[data-id="workspaceRename"]').click()
  const rename = page.locator('#workspaceRenameName')
  await rename.fill('qa297-renamed'); await rename.press('ArrowLeft'); await rename.press('ArrowRight'); await rename.press('Enter')
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa297-renamed')
})

test('QA297: footer Tab focus and left arrow select the same action that Enter executes', async ({ page }) => {
  await setup(page, { 'keep.txt': 'disposable isolated workspace' })
  await page.locator('[data-id="workspaceDelete"]').click()
  const dialog = page.locator('[role="dialog"]:visible')
  await expect(dialog.locator('.modal-ok')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.locator('.modal-cancel')).toBeFocused()
  await expect(dialog.locator('.modal-cancel')).toHaveClass(/btn-dark/)
  await page.keyboard.press('ArrowLeft')
  await expect(dialog.locator('.modal-ok')).toBeFocused()
  await expect(dialog.locator('.modal-ok')).toHaveClass(/btn-dark/)
  await page.keyboard.press('Enter')
  await expect(page.locator('#workspacesSelect option[value="' + workspace + '"]')).toHaveCount(0)
})

for (const operation of ['delete', 'overwrite']) {
  test(`QA297: right arrow then Enter cancels file ${operation}`, async ({ page }) => {
    await setup(page, { 'keep.txt': 'original bytes' })
    if (operation === 'delete') {
      await page.locator('[data-id="treeViewLitreeViewItemkeep.txt"]').click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    } else await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'keep.txt', mimeType: 'text/plain', buffer: Buffer.from('replacement bytes') })
    await cancelWithArrow(page)
    expect(await readSavedFile(page, 'keep.txt')).toBe('original bytes')
  })
}
