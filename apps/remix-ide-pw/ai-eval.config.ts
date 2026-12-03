import { defineConfig, devices } from '@playwright/test'
import { readIdeConfig } from '../../scripts/ai-eval/lib.mjs'

// Playwright otherwise writes DOM/model text into error-context.md even when
// screenshot/video/trace are off. Verified against the pinned runner.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'

const { baseURL, port, reuseServer } = readIdeConfig()

export default defineConfig({
  testDir: './evals', fullyParallel: false, workers: 1, retries: 0,
  timeout: 480_000, reporter: 'list',
  // The bundled compiler is served over the network on staging. Wait for the
  // real loading indicator to clear rather than applying the 5s default.
  expect: { timeout: 30_000 },
  use: { ...devices['Desktop Chrome'], baseURL, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' },
  webServer: reuseServer ? undefined : {
    command: `pnpm nx serve remix-ide --configuration=development --host=127.0.0.1 --port=${port}`,
    url: baseURL, reuseExistingServer: false, timeout: 300_000, stdout: 'ignore', stderr: 'pipe'
  }
})
