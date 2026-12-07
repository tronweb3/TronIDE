import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources } from './helpers'

const language = '[data-id="headerInterfaceLanguage"]'
const status = '#tronide-workspace-storage-status'
const statusMessage = '[data-id="workspaceStorageStatusMessage"]'

async function open (page: Page) {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
}

async function provider (page: Page, name: string) {
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-item-option').filter({ hasText: new RegExp('^' + name + '$') }).click()
  await expect(page.locator('[data-id="aiModelVendorSelect"]')).toContainText(name)
}

test('I18N-F01: key placeholders switch without remounting or changing the synthetic credential', { tag: '@gate' }, async ({ page }) => {
  await open(page)
  const key = page.locator('[data-id="aiApiKeyInput"]')
  await key.fill('locale-test-credential-not-a-secret')
  await key.evaluate(el => { (window as any).__localeKeyElement = el })
  for (const [locale, placeholder] of [['zh-CN', '在此粘贴 API 密钥'], ['zh-TW', '在此粘貼 API 密鑰'], ['en', 'Paste your API Key here']]) {
    await page.locator(language).selectOption(locale)
    await expect(key).toHaveAttribute('placeholder', placeholder)
    await expect(key).toHaveValue('locale-test-credential-not-a-secret')
    await expect(key).toHaveAttribute('type', 'password')
    expect(await key.evaluate(el => el === (window as any).__localeKeyElement)).toBe(true)
  }
  await page.locator('.eye').first().click()
  await expect(key).toHaveAttribute('type', 'text')
  // selectOption dispatches change without moving focus. Move to the language
  // control as a real user would so this also exercises the existing blur mask.
  await page.locator(language).focus()
  await page.locator(language).selectOption('zh-CN')
  await expect(key).toHaveAttribute('type', 'password')
  await expect(key).toHaveValue('locale-test-credential-not-a-secret')
})

test('I18N-F02: relay placeholders interpolate provider names and keep endpoint bytes unchanged', { tag: '@gate' }, async ({ page }) => {
  await open(page)
  const url = page.locator('[data-id="aiBaseUrlInput"]')
  const endpoint = 'https://gateway.example/Settings/v1?mode=Home'
  for (const vendor of ['Bank of AI', 'Anthropic', 'OpenAI-compatible']) {
    if (vendor !== 'Bank of AI') await provider(page, vendor)
    await url.fill(endpoint)
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      await page.locator(language).selectOption(locale)
      const placeholders: Record<string, string> = vendor === 'OpenAI-compatible'
        ? { 'zh-CN': '网关基础 URL，包含所需的路径前缀', 'zh-TW': '閘道基礎 URL，包含所需的路徑前綴', en: 'Gateway base URL, including its required path prefix' }
        : { 'zh-CN': `网关/中转基础 URL；留空时使用 ${vendor} 官方端点`, 'zh-TW': `閘道/中繼基礎 URL；留空時使用 ${vendor} 官方端點`, en: `Gateway/relay base URL — empty uses the official ${vendor} endpoint` }
      await expect(url).toHaveAttribute('placeholder', placeholders[locale])
      await expect(url).toHaveValue(endpoint)
      const vendorLabel = vendor === 'OpenAI-compatible' && locale !== 'en'
        ? (locale === 'zh-CN' ? '兼容 OpenAI' : '相容 OpenAI')
        : vendor
      await expect(page.locator('[data-id="aiModelVendorSelect"]')).toContainText(vendorLabel)
      expect(await url.getAttribute('i18nvalues')).toBeNull()
    }
  }
})

test('I18N-F03: real save failure and retry stay truthful while status copy changes language', { tag: '@gate' }, async ({ page }) => {
  await open(page)
  await page.locator(language).selectOption('zh-CN')
  // Hold the real AsyncMirror backend acknowledgement, not the UI status. The
  // public controller, failed-write barrier, retry path and IndexedDB remain real.
  await page.evaluate(async () => {
    const w = window as any
    await w.tronideWorkspaceStorage.whenIdle()
    const disk = w.remixFileSystem.getRootFS()._async
    const original = disk.writeFile
    const pending: any[][] = []
    disk.writeFile = (...args: any[]) => pending.push(args)
    w.__localeDisk = { disk, original, pending }
    w.remixFileSystem.writeFileSync('/.workspaces/default_workspace/locale-save.txt', 'Saved locally. Settings 中文', 'utf8')
  })
  await expect(page.locator(status)).toHaveAttribute('data-state', 'saving')
  await expect(page.locator(statusMessage)).toHaveText('正在保存到本地…')
  await page.locator(language).selectOption('zh-TW')
  await expect(page.locator(statusMessage)).toHaveText('正在儲存至本機…')
  await page.evaluate(() => {
    const args = (window as any).__localeDisk.pending.shift()
    args[args.length - 1](new Error('synthetic locale persistence failure'))
  })
  await expect(page.locator(statusMessage)).toHaveText('本機儲存失敗。為保護您的檔案，已暫停編輯。')
  await expect(page.locator('[data-id="workspaceStorageStatusRetry"]')).toHaveText('重試本機儲存')
  await page.locator(language).selectOption('zh-CN')
  await expect(page.locator(status)).toHaveAttribute('data-state', 'failed')
  await expect(page.locator(statusMessage)).toHaveText('本地保存失败。为保护您的文件，已暂停编辑。')
  expect(await page.evaluate(() => {
    try { (window as any).tronideWorkspaceStorage.assertWritable(); return false } catch (e) { return true }
  })).toBe(true)
  await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
  await expect(page.locator(status)).toHaveAttribute('data-state', 'saving')
  await expect(page.locator(statusMessage)).toHaveText('正在保存到本地…')
  await page.evaluate(async () => {
    const w = window as any
    const { disk, original, pending } = w.__localeDisk
    disk.writeFile = original
    for (const args of pending.splice(0)) original.apply(disk, args)
    await w.tronideWorkspaceStorage.whenIdle()
  })
  await expect(page.locator(statusMessage)).toHaveText('已保存到本地。')
  await page.locator(language).selectOption('zh-TW')
  await expect(page.locator(statusMessage)).toHaveText('已儲存至本機。')
  await expect(page.locator(status)).toBeHidden({ timeout: 4_000 })
  await page.locator(language).selectOption('en')
  await expect(page.locator(status)).toBeHidden()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
  expect(await page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/locale-save.txt', 'utf8')))).toBe('Saved locally. Settings 中文')
})

test('I18N-F04: a legacy-storage warning also switches without changing the fallback mode', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }))
  await open(page)
  for (const [locale, message] of [['zh-CN', '原有文件未被更改'], ['zh-TW', '原有檔案未被變更'], ['en', 'existing files were left unchanged']]) {
    await page.locator(language).selectOption(locale)
    await expect(page.locator(statusMessage)).toContainText(message)
    await expect(page.locator(status)).toHaveAttribute('data-state', 'warning')
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('legacy-localstorage')
  }
})

for (const outcome of ['granted', 'denied', 'error']) {
  test(`I18N-F05: late ${outcome} storage protection preserves real failed-write recovery`, { tag: '@gate' }, async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as any
      Object.defineProperty(navigator.storage, 'persisted', {
        configurable: true,
        value: () => new Promise(resolve => { w.__resolvePersistenceCheck = resolve })
      })
      Object.defineProperty(navigator.storage, 'persist', {
        configurable: true,
        value: () => new Promise((resolve, reject) => {
          w.__completeProtection = (result: string) => result === 'error' ? reject(new Error('synthetic permission denial')) : resolve(result === 'granted')
        })
      })
    })
    await open(page)
    // Plugin icons appear before initial workspace seeding is complete.
    // Wait for populated workspace metadata and the lazy AI panel before
    // releasing the one-shot permission check, otherwise startup writes can
    // legitimately replace its invitation before the user clicks it.
    await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toContainText(/\d+ files · \d+ contracts/)
    await expect(page.locator('[data-id="aiApiKeyInput"]')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).tronideWorkspaceStorage.getStatus().state)).toBe('idle')
    await page.evaluate(async () => {
      const w = window as any
      await w.tronideWorkspaceStorage.whenIdle()
      w.__resolvePersistenceCheck(false)
    })
    await expect(page.locator('[data-id="workspaceStoragePersist"]')).toBeVisible()
    await page.locator('[data-id="workspaceStoragePersist"]').click()
    await page.locator(language).selectOption('zh-TW')
    await page.evaluate(async () => {
      const w = window as any
      await w.tronideWorkspaceStorage.whenIdle()
      const disk = w.remixFileSystem.getRootFS()._async
      const original = disk.writeFile
      const pending: any[][] = []
      disk.writeFile = (...args: any[]) => pending.push(args)
      w.__localeProtectionDisk = { disk, original }
      w.remixFileSystem.writeFileSync('/.workspaces/default_workspace/locale-protection.txt', 'recoverable locale test', 'utf8')
      const args = pending.shift()
      if (!args) throw new Error('The synthetic write did not reach the real durable controller')
      args[args.length - 1](new Error('synthetic persistence failure'))
    })
    await expect(page.locator(status)).toHaveAttribute('data-state', 'failed')
    await page.clock.install()
    await page.evaluate(result => (window as any).__completeProtection(result), outcome)
    await page.clock.fastForward(6_100)
    await expect(page.locator(status)).toBeVisible()
    await expect(page.locator(statusMessage)).toHaveText('本機儲存失敗。為保護您的檔案，已暫停編輯。')
    const retry = page.locator('[data-id="workspaceStorageStatusRetry"]')
    await expect(retry).toBeVisible()
    await expect(retry).toBeEnabled()
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.getStatus().state)).toBe('failed')

    await page.locator(language).selectOption('zh-CN')
    await expect(retry).toHaveText('重试本地保存')
    await page.evaluate(() => {
      const { disk, original } = (window as any).__localeProtectionDisk
      disk.writeFile = original
    })
    await retry.click()
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    expect(await page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/locale-protection.txt', 'utf8')))).toBe('recoverable locale test')
    await expect(page.locator(status)).toHaveAttribute('data-state', 'saved')
  })
}

test('I18N-F06: all discovery help and option labels switch while a single request retains its context', { tag: '@gate' }, async ({ page }) => {
  let requests = 0
  let release!: () => void
  let started!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const requested = new Promise<void>(resolve => { started = resolve })
  await page.route('https://api.bankofai.io/v1/models', async route => {
    requests++
    expect(route.request().headers().authorization).toBe('Bearer locale-test-credential-not-a-secret')
    started()
    await pending
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { id: 'opaque-model-a', name: 'Settings 中文', supported_endpoint_types: ['anthropic'] },
      { id: 'opaque-model-b', name: 'Second model', supported_endpoint_types: ['anthropic'] }
    ] }) })
  })
  await open(page)
  const help = page.locator('[data-id="bankOfAIModelLoadHelp"]')
  for (const [locale, expected] of [
    ['zh-CN', '请输入用于官方端点的 Bank of AI 密钥，以加载实时模型列表。'],
    ['zh-TW', '請輸入用於官方端點的 Bank of AI 密鑰，以載入即時模型清單。'],
    ['en', 'Enter a Bank of AI key for the official endpoint to load the live list.']
  ]) {
    await page.locator(language).selectOption(locale)
    await expect(help).toHaveText(expected)
  }
  const key = page.locator('[data-id="aiApiKeyInput"]')
  await key.fill('locale-test-credential-not-a-secret')
  const button = page.locator('[data-id="bankOfAILoadModels"]')
  await button.click()
  await requested
  for (const [locale, loading, fallback] of [
    ['zh-CN', '正在加载模型…', '加载实时列表前使用安全的备用模型。'],
    ['zh-TW', '正在載入模型…', '載入即時清單前使用安全的備用模型。'],
    ['en', 'Loading models…', 'Uses a safe fallback until you load the live list.']
  ]) {
    await page.locator(language).selectOption(locale)
    await expect(button).toHaveText(loading)
    await expect(button).toBeDisabled()
    await expect(help).toHaveText(fallback)
    await expect(key).toHaveValue('locale-test-credential-not-a-secret')
  }
  release()
  for (const [locale, expected, modelLabel, format, currentFile, contextDescription] of [
    ['zh-CN', '已加载 2 个模型到内存。', 'Settings 中文 · 通过 Bank of AI', '兼容 Anthropic（推荐）', '当前文件', '使用编辑器中的当前文件作为上下文'],
    ['zh-TW', '已載入 2 個模型至記憶體。', 'Settings 中文 · 透過 Bank of AI', '相容 Anthropic（建議）', '目前檔案', '使用編輯器中的目前檔案作為上下文'],
    ['en', '2 models loaded in memory.', 'Settings 中文 · via Bank of AI', 'Anthropic-compatible (recommended)', 'Current file', 'Uses the current file in the editor as context']
  ]) {
    await page.locator(language).selectOption(locale)
    await expect(help).toHaveText(expected)
    await expect(page.locator('[data-id="aiModelSelect"] .ant-select-selection-item')).toHaveText(modelLabel)
    await expect(page.locator('[data-id="bankOfAIEndpointTypeSelect"]')).toContainText(format)
    await page.locator('[data-id="aiContextSelect"] .ant-select').click()
    const option = page.locator('.ant-select-item-option').filter({ hasText: contextDescription })
    await expect(option).toContainText(currentFile)
    await option.click()
    await expect(page.locator('[data-id="aiContextSelect"] .ant-select-selection-item')).toHaveText(currentFile)
    await expect(key).toHaveValue('locale-test-credential-not-a-secret')
  }
  expect(requests).toBe(1)
  await page.locator('[data-id="aiBaseUrlInput"]').fill('https://gateway.example/v1')
  for (const [locale, expected] of [
    ['zh-CN', '自定义网关不支持实时模型发现；仍可使用备用模型。'],
    ['zh-TW', '自訂閘道不支援即時模型探索；仍可使用備用模型。'],
    ['en', 'Live model discovery is disabled for custom gateways; fallback models remain available.']
  ]) {
    await page.locator(language).selectOption(locale)
    await expect(help).toHaveText(expected)
    await expect(button).toBeDisabled()
  }
  expect(requests).toBe(1)
})

test('I18N-F07: existing HTTP, empty, malformed and network errors retranslate without another request', { tag: '@gate' }, async ({ page }) => {
  let mode: number | string = 401
  let requests = 0
  await page.route('https://api.bankofai.io/v1/models', async route => {
    requests++
    if (mode === 'network') return route.abort('failed')
    if (typeof mode === 'number') return route.fulfill({ status: mode, body: '' })
    return route.fulfill({ status: 200, contentType: 'application/json', body: mode === 'malformed' ? 'not-json' : '{"data":[]}' })
  })
  await open(page)
  const key = page.locator('[data-id="aiApiKeyInput"]')
  await key.fill('locale-test-credential-not-a-secret')
  for (const response of [401, 429, 500, 'empty', 'malformed', 'network']) {
    mode = response
    await page.locator('[data-id="bankOfAILoadModels"]').click()
    const error = page.locator('[data-id="bankOfAIModelLoadError"]')
    await expect(error).toBeVisible()
    const count = requests
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      const text: Record<string, string> = typeof response === 'number'
        ? { 'zh-CN': `无法加载 Bank of AI 模型（HTTP ${response}）。`, 'zh-TW': `無法載入 Bank of AI 模型（HTTP ${response}）。`, en: `Unable to load Bank of AI models (HTTP ${response}).` }
        : response === 'network'
          ? { 'zh-CN': '无法加载 Bank of AI 模型。请检查网络连接后重试。', 'zh-TW': '無法載入 Bank of AI 模型。請檢查網路連線後重試。', en: 'Unable to load Bank of AI models. Check your connection and try again.' }
          : { 'zh-CN': 'Bank of AI 未返回兼容 anthropic 的模型。', 'zh-TW': 'Bank of AI 未傳回相容 anthropic 的模型。', en: 'Bank of AI returned no anthropic-compatible models.' }
      await page.locator(language).selectOption(locale)
      await expect(error).toHaveText(text[locale])
      await expect(key).toHaveValue('locale-test-credential-not-a-secret')
      expect(requests).toBe(count)
    }
  }
  expect(requests).toBe(6)
})
