import { expect, test } from '@playwright/test'
import { blockCompilerSources, ensureSidePanel, gotoHome, seedGithubBffSession } from './helpers'

test('QA100 legacy prompts expose translated input names and remain keyboard cancellable', { tag: '@gate' }, async ({ page }) => {
  // Includes session hydration/reload and both language entry paths.
  test.setTimeout(120_000)
  // Synthetic BFF identity only. This test never reads a real repository,
  // sends an AI request, or asks a real wallet to sign.
  await blockCompilerSources(page)
  await gotoHome(page)
  await seedGithubBffSession(page)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()

  for (const [language, name] of [['en', 'Import private GitHub file'], ['zh-CN', '导入私有 GitHub 文件']]) {
    await page.locator('#headerInterfaceLanguage').selectOption(language)
    await page.locator('[data-id="landingGithubTokenImport"]').click()
    const dialog = page.getByRole('dialog', { name })
    await expect(dialog.getByRole('textbox')).toHaveAccessibleName(name)
    await dialog.getByRole('textbox', { name, exact: true }).fill('https://github.com/fixture/qa/blob/main/note.txt')
    await dialog.getByRole('textbox').press('Escape')
    await expect(dialog).toHaveCount(0)
  }

  await page.locator('#headerInterfaceLanguage').selectOption('en')
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#remixRunSignMsg').click()
  const signDialog = page.getByRole('dialog', { name: 'Sign a message', exact: true })
  await expect(signDialog.getByRole('textbox')).toHaveAccessibleName('Sign a message')
  await signDialog.getByRole('textbox').fill('QA100 cancellation control — not signed')
  await signDialog.getByRole('textbox').press('Escape')
  await expect(signDialog).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Confirm message signature' })).toHaveCount(0)
})
