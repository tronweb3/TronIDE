import fs from 'node:fs'
import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, readSavedFile } from './helpers'
import { MOCK_FULLNODE, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'

async function prepare (page: Page) {
  const configure = () => {
    const w = window as any
    const s = w.__fullNodeStatusFixture
    s.ids = []
    s.delivered = []
    w.tronWeb.trx.sendRawTransaction = async (transaction) => {
      const id = String(++s.broadcasts).padStart(64, '0')
      s.ids.push(id)
      return { result: true, transaction: { ...transaction, txID: id, contract_address: '41' + s.broadcasts.toString(16).padStart(40, '0') } }
    }
    w.tronWeb.fullNode.request = async (path, payload) => {
      if (path !== 'wallet/gettransactioninfobyid') return {}
      const id = String(payload.value)
      s.statusRpcCalls[id] = (s.statusRpcCalls[id] || 0) + 1
      if (!s.released[id]) return {}
      s.delivered.push(id)
      const index = s.ids.indexOf(id) + 1
      return { id, blockNumber: 7000 + index, fee: 0, contract_address: '41' + index.toString(16).padStart(40, '0'), contractResult: [''], receipt: { result: 'SUCCESS' } }
    }
  }
  await page.addInitScript({ content: MOCK_FULLNODE + ';(' + configure.toString() + ')()' })
  await page.route('https://nile.trongrid.io/**', r => r.abort())
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await compileStorageOnInjected(page)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
  await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; s.release(s.ids[0], 'SUCCESS') })
  await expect(page.locator('.instance')).toHaveCount(1)
  const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  await card.locator('i[class*="arrow"]').first().click()
  await page.locator('button.savetransaction').click()
  await expect(page.locator('#modal-footer-ok')).toBeVisible()
  await page.locator('#modal-footer-ok').click()
  await expect(page.getByRole('textbox', { name: 'Code editor: contracts/scenario.json', exact: true })).toBeVisible()
  const artifact = await readSavedFile(page, 'contracts/scenario.json')
  expect(JSON.parse(artifact).transactions).toHaveLength(1)
  return artifact
}
test('@gate manual Recorder pending replay refuses a second write batch', async ({ page }, info) => {
  test.setTimeout(120000)
  const artifact = await prepare(page)
  fs.writeFileSync(info.outputPath('actual-scenario.json'), artifact)
  // Positive control: a single real producer → saved JSON → replay completes.
  await page.locator('button.runtransaction').click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(2)
  await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; s.release(s.ids[1], 'SUCCESS') })
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
  await expect(page.locator('.instance')).toHaveCount(2)
  // A new batch is allowed after completion. Hold its already-broadcast receipt.
  await page.locator('button.runtransaction').click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(3)
  const button = page.locator('button.runtransaction')
  const disabled = await button.isDisabled()
  if (!disabled) await button.click()
  await page.waitForTimeout(700)
  const observed = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { broadcasts: s.broadcasts, signCalls: s.signCalls, ids: s.ids, journal: document.querySelector('#journal')?.textContent, body: document.body.innerText } })
  fs.writeFileSync(info.outputPath('decision.json'), JSON.stringify({ disabled, ...observed }, null, 2))
  await page.screenshot({ path: info.outputPath('decision.png') })
  expect(observed.broadcasts, 'A second click while the first replay is pending must not sign/broadcast another batch').toBe(3)
  await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; s.release(s.ids[2], 'SUCCESS') })
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
  await expect(button).toBeEnabled()
  await button.click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(4)
  await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; s.release(s.ids[3], 'SUCCESS') })
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
  await expect(page.locator('.instance')).toHaveCount(4)
})

test('@gate TRONIDE-252 late completion after a context switch cannot end the new replay', async ({ page }, info) => {
  test.setTimeout(120000)
  await prepare(page)
  await page.evaluate(() => {
    const w = window as any
    w.__replaySignQueue = []
    w.tronWeb.trx.sign = async transaction => {
      w.__fullNodeStatusFixture.signCalls++
      await new Promise(resolve => w.__replaySignQueue.push(resolve))
      return { ...transaction, signature: ['synthetic-signature'] }
    }
  })
  const replay = page.locator('button.runtransaction')
  await replay.click()
  await expect.poll(() => page.evaluate(() => (window as any).__replaySignQueue.length)).toBe(1)
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(replay).toBeEnabled()
  await replay.click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="running"]')).toHaveCount(1)
  await page.evaluate(() => (window as any).__replaySignQueue[0]())
  await expect.poll(() => page.evaluate(() => (window as any).__replaySignQueue.length)).toBe(2)
  await page.evaluate(() => (window as any).__replaySignQueue[1]())
  // Both explicitly started transactions were already in flight. Context
  // changes cannot recall them; no third replay/retry may be submitted.
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(3)
  await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; s.release(s.ids[1], 'SUCCESS') })
  await expect.poll(() => page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return s.delivered.includes(s.ids[1]) })).toBe(true)
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(0)
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="running"]')).toHaveCount(1)
  await expect(page.locator('[data-id="recorderDeployFlowSummary"]')).toHaveText('')
  await expect(replay).toBeDisabled()
  await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; s.release(s.ids[2], 'SUCCESS') })
  await expect(page.locator('[data-id="recorderDeployFlowSummary"]')).toHaveText('Replay completed: 1/1 steps.')
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
  await expect(replay).toBeEnabled()
  fs.writeFileSync(info.outputPath('batch-isolation.json'), JSON.stringify(await page.evaluate(() => ({ broadcasts: (window as any).__fullNodeStatusFixture.broadcasts, signCalls: (window as any).__fullNodeStatusFixture.signCalls, summary: document.querySelector('[data-id="recorderDeployFlowSummary"]')?.textContent })), null, 2))
  await page.screenshot({ path: info.outputPath('batch-isolation.png') })
})

for (const oldFirst of [true, false]) test(`@gate QA252 Clear then replay isolates late receipt (${oldFirst ? 'old' : 'new'} first)`, async ({ page }) => {
  test.setTimeout(120000)
  await prepare(page)
  const replay = page.locator('button.runtransaction')
  await replay.click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(2)
  await expect(replay).toBeDisabled()
  await page.locator('[data-id="deployAndRunClearInstances"]').click()
  await expect(replay).toBeEnabled()
  await replay.click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(3)
  const release = async (index: number) => {
    await page.evaluate(index => { const s = (window as any).__fullNodeStatusFixture; s.release(s.ids[index], 'SUCCESS') }, index)
    await expect.poll(() => page.evaluate(index => { const s = (window as any).__fullNodeStatusFixture; return s.delivered.includes(s.ids[index]) }, index)).toBe(true)
  }
  if (oldFirst) {
    await release(1)
    await expect(replay).toBeDisabled()
    await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="running"]')).toHaveCount(1)
  }
  await release(2)
  await expect(page.locator('[data-id="recorderDeployFlowSummary"]')).toHaveText('Replay completed: 1/1 steps.')
  await expect(replay).toBeEnabled()
  if (!oldFirst) await release(1)
  await expect(page.locator('[data-id="recorderDeployFlowSummary"]')).toHaveText('Replay completed: 1/1 steps.')
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(3)
})
