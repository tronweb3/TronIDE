/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { uiMessage } from '../../../../../libs/remix-ui/i18n/runtime.js'
import { joinUiMessages } from '../../../../../libs/remix-ui/i18n/messages.js'

const affordabilityMessage = (issue) => {
  if (issue.code === 'AFFORDABILITY_UNKNOWN') return uiMessage('Transaction affordability cannot be confirmed: the balance or full resource burn estimate is unavailable. Check the wallet balance and fee allowance before signing.')
  if (issue.code === 'INSUFFICIENT_TOTAL_BALANCE' && /^\d+$/.test(String(issue.balanceSun)) && /^\d+$/.test(String(issue.requiredSun))) {
    return uiMessage(issue.partialEstimate
      ? 'The sender balance ({balance} SUN) is lower than the transaction value plus known minimum resource burn ({required} SUN). The full transaction cost is still unknown.'
      : 'The sender balance ({balance} SUN) is lower than the transaction value plus estimated total burn ({required} SUN).',
    { balance: issue.balanceSun, required: issue.requiredSun })
  }
  return issue.message
}

// Display-only descriptors; API summaries remain English and serializable.
export function formatAIPreflightMessage (report = {}) {
  const env = report.environment || {}
  const network = env.network || {}
  const estimate = report.resourceEstimate || {}
  const issues = Array.isArray(report.issues) ? report.issues : []
  let feeLimit = uiMessage('unavailable')
  if (report.feeLimitSun != null) {
    const sun = String(report.feeLimitSun)
    try {
      const raw = BigInt(sun)
      const whole = raw / BigInt(1000000)
      const fraction = (raw % BigInt(1000000)).toString().padStart(6, '0').replace(/0+$/, '')
      feeLimit = uiMessage('{value0} SUN ({value1}{value2} TRX maximum)', { value0: sun, value1: whole.toString(), value2: fraction ? '.' + fraction : '' })
    } catch (e) {
      feeLimit = uiMessage('{value0} SUN', { value0: sun })
    }
  }
  const lines = [
    uiMessage('Environment: {value0} ({value1})', { value0: network.name || uiMessage('Unknown'), value1: env.provider || uiMessage('unknown') }),
    uiMessage('From: {value0}', { value0: report.from || uiMessage('(unavailable)') }),
    uiMessage('Value: {value0} SUN', { value0: report.valueSun || '0' }),
    uiMessage('Balance: {value0}', { value0: report.balanceTrx != null ? uiMessage('{value0} TRX', { value0: report.balanceTrx }) : uiMessage('unavailable') }),
    uiMessage('Fee limit: {value0}', { value0: feeLimit }),
    uiMessage('Energy estimate: {value0}', { value0: estimate.status === 'available' ? estimate.energyRequired : uiMessage('unavailable') })
  ]
  if (report.target?.sourceFile) lines.push(joinUiMessages([uiMessage('Source file'), ': ', report.target.sourceFile], ''))
  if (estimate.estimatedEnergyCostSun != null) {
    lines.push(uiMessage('Estimated energy cost: {value0} SUN at {value1} SUN/energy', { value0: estimate.estimatedEnergyCostSun, value1: estimate.energyPriceSun || uiMessage('unknown') }))
    if (estimate.estimatedTotalCostSun == null) lines.push(uiMessage('Only energy cost is estimated. Bandwidth is not included; total transaction cost is unknown.'))
  }
  if (estimate.estimatedBandwidthCostSun != null) {
    lines.push(uiMessage('Estimated bandwidth cost: {value0} SUN at {value1} SUN/byte', { value0: estimate.estimatedBandwidthCostSun, value1: estimate.bandwidthPriceSun || uiMessage('unknown') }))
  }
  if (estimate.estimatedTotalCostSun != null) lines.push(uiMessage('Estimated total burn cost: {value0} SUN (resource-covered portions excluded)', { value0: estimate.estimatedTotalCostSun }))
  if (estimate.energyAvailable != null || estimate.bandwidthAvailable != null) {
    lines.push(uiMessage('Account resources at estimate: energy available {value0}, bandwidth available {value1}', { value0: estimate.energyAvailable ?? uiMessage('unknown'), value1: estimate.bandwidthAvailable ?? uiMessage('unknown') }))
  }
  if (estimate.expiresAt != null) lines.push(uiMessage('Estimate validity: until {value0}', { value0: new Date(estimate.expiresAt).toISOString() }))
  if (issues.length) lines.push(uiMessage('Issues: {value0}', { value0: joinUiMessages(issues.map(affordabilityMessage), '; ') }))
  return joinUiMessages(lines, '\n')
}
