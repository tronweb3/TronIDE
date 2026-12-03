'use strict'
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const copyToClipboard = require('../ui/copy-to-clipboard')
const { util } = require('@remix-project/remix-lib')
const labels = { created: 'Created', awaiting_signature: 'Awaiting signature', broadcast: 'Broadcast', pending: 'Pending', packed: 'Packed', solidified: 'Solidified', success: 'Success', failed: 'Failed', cancelled: 'Cancelled', unknown: 'Unknown', call: 'Read-only call' }

function renderHistoryStatusLookup (entry, onCheckStatus) {
  const hash = String(entry.hash || '').replace(/^0x/i, '').toLowerCase()
  if (entry.provider === 'vm' || !/^[a-f0-9]{64}$/.test(hash) || typeof onCheckStatus !== 'function' ||
    !['unknown', 'pending', 'broadcast', 'packed'].includes(entry.lifecycleStatus || entry.status)) return null
  const button = yo`<button type="button" class="btn btn-link btn-sm p-0 mr-2" data-id="transactionHistoryCheckStatus">${i18nText('Check status')}</button>`
  const status = yo`<div class="small text-muted" role="status" aria-live="polite" data-id="transactionHistoryLookupStatus"></div>`
  button.onclick = async () => {
    if (button.disabled) return
    button.disabled = true
    button.replaceChildren(i18nText('Checking...'))
    status.replaceChildren()
    try {
      const { historyStatusMessage } = await import(/* webpackChunkName: "transaction-attempt-status" */ './transaction-attempt-status.js')
      const result = await onCheckStatus()
      if (result?.code === 'STATE_CHANGED') {
        status.replaceChildren(i18nText('Select the original transaction network before checking its status.'))
      } else {
        if (String(result?.txHash || '').replace(/^0x/i, '').toLowerCase() !== hash) throw new Error('Mismatched transaction status response')
        status.replaceChildren(i18nText(historyStatusMessage(result.status)))
      }
    } catch (_) {
      status.replaceChildren(i18nText('Transaction status lookup failed. No transaction was sent.'))
    } finally {
      button.disabled = false
      button.replaceChildren(i18nText('Check status'))
    }
  }
  return yo`<div>${button}${status}</div>`
}

function renderHistoryRow (entry, context, onDebug, onCheckStatus) {
  const status = labels[entry.lifecycleStatus || entry.status] || 'Unknown'
  const date = Number.isFinite(entry.createdAt) ? new Date(entry.createdAt).toLocaleString() : ''
  const current = entry.provider === 'vm' && context.provider === 'vm' && entry.sessionId && entry.sessionId === context.sessionId && entry.workspace === context.workspace
  const hash = entry.hash || ''
  const contractAddress = entry.contractAddress && util.addressToBase58(entry.contractAddress)
  const network = { nile: 'Nile', shasta: 'Shasta', main: 'Mainnet', vm: 'JavaScript VM (Tron)' }[entry.networkId] || entry.networkName || entry.networkId
  return yo`<details class="border-top pt-1 mt-1" data-id="transactionHistoryRow" data-history-id="${entry.id}">
    <summary>
      <span class="font-weight-bold">${entry.contractName || entry.operation || i18nText('Transaction')}</span>
      <span class="small ml-2">${i18nText(status)}</span>
      <div class="small text-muted">${[entry.workspace, entry.functionName, date].filter(Boolean).join(' · ')}</div>
    </summary>
    <div class="small mt-1" style="overflow-wrap:anywhere">
      ${hash ? yo`<div>${hash}${copyToClipboard(() => hash, 'Copy transaction hash')}</div>` : null}
      <div class="text-muted">${[network, entry.workspace].filter(Boolean).join(' · ')}</div>
      ${entry.arguments != null ? yo`<div>${i18nText('Arguments')}: ${entry.arguments}${entry.argumentsTruncated ? '…' : ''}</div>` : null}
      ${entry.valueSun != null ? yo`<div>${i18nText('Value')}: ${entry.valueSun} SUN</div>` : null}
      ${entry.from ? yo`<div>${i18nText('from')}: ${util.addressToBase58(entry.from)}</div>` : null}
      ${entry.to ? yo`<div>${i18nText('to')}: ${util.addressToBase58(entry.to)}</div>` : null}
      ${contractAddress ? yo`<div data-id="transactionHistoryContractAddress">${i18nText('Contract address')}: ${contractAddress}${copyToClipboard(() => contractAddress, 'Copy contract address')}</div>` : null}
      ${entry.blockNumber != null ? yo`<div>${i18nText('Block')}: ${entry.blockNumber}</div>` : null}
      ${entry.resourceUsage?.energyUsageTotal != null ? yo`<div>${i18nText('Energy')}: ${entry.resourceUsage.energyUsageTotal}</div>` : null}
      ${entry.provider !== 'vm' ? yo`<div>${i18nText('Bandwidth')}: ${entry.resourceUsage?.netUsage ?? i18nText('Unknown')}</div>` : null}
      ${entry.eventLogCount ? yo`<div>${i18nText('Events')}: ${entry.eventLogCount}</div>` : null}
      ${entry.provider !== 'vm' || entry.actualFeeSun != null ? yo`<div>${i18nText('Transaction fee (SUN)')}: ${entry.actualFeeSun ?? i18nText('Unknown')}</div>` : null}
      ${['failed', 'cancelled'].includes(entry.status) && entry.error && !/^(FAILED|false)$/i.test(String(entry.error)) ? yo`<div class="${entry.status === 'cancelled' ? 'text-muted' : 'text-danger'}">${entry.error}</div>` : null}
      ${current && hash ? yo`<button type="button" class="btn btn-link btn-sm p-0" data-id="transactionHistoryDebug" onclick=${onDebug}>${i18nText('Debug')}</button>` : null}
      ${entry.provider === 'vm' && !current ? yo`<div class="text-muted">${i18nText('This trace belongs to another VM session or workspace.')}</div>` : null}
      ${renderHistoryStatusLookup(entry, onCheckStatus)}
      ${entry.explorerUrl ? yo`<a href="${entry.explorerUrl}" target="_blank" rel="noopener noreferrer">${i18nText('Open in TronScan')}</a>` : null}
    </div>
  </details>`
}
function filterHistoryEntries (entries, { workspace, query = '' } = {}) {
  const needle = String(query).trim().toLowerCase()
  return entries.filter(entry => {
    if (workspace !== undefined && entry.workspace !== workspace) return false
    if (!needle) return true
    const addresses = [entry.contractAddress, entry.from, entry.to].filter(Boolean)
    const text = [entry.contractName, entry.functionName, entry.operation, entry.hash, entry.workspace, ...addresses]
    for (const address of addresses) {
      try { text.push(util.addressToBase58(address)) } catch (_error) { /* Keep the original legacy value searchable. */ }
    }
    return text.some(value => value != null && String(value).toLowerCase().includes(needle))
  })
}
module.exports = { renderHistoryRow, filterHistoryEntries }
