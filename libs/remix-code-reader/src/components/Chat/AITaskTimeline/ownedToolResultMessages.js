/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

import { uiMessage } from '../../../../../remix-ui/i18n/runtime.js'
import { getAITaskNetworkIssue, isConcreteAITaskNetwork } from '../../../services/aiTaskEntries.js'

const MCP_SIZE_MESSAGES = Object.freeze({
  summary: 'MCP response exceeds the 256 KiB limit.',
  userAction: 'Narrow the query or ask the MCP server for fewer results, then try again.'
})

// Only this exact local diagnostic belongs to the UI. Provider/tool output is
// opaque even when it happens to match another dictionary key. The canonical
// result and persisted history stay in English; this is a display projection.
export const ownedToolResultMessages = (step) => {
  const result = step?.result
  if (['deploy_contract', 'write_contract', 'replay_recording'].includes(step?.toolName)) {
    const guard = result?.data?.taskNetworkGuard
    if (!guard || !isConcreteAITaskNetwork(guard.expected) || typeof guard.actual !== 'string' || typeof guard.stale !== 'boolean' || typeof guard.known !== 'boolean' || typeof guard.pending !== 'boolean' || result.ok !== false || result.code !== 'NOT_READY') return null
    const issue = getAITaskNetworkIssue(guard.expected, { network: { id: guard.actual, known: guard.known, stale: guard.stale }, providerTransition: { pending: guard.pending } })
    if (!issue || result.summary !== issue.summary || result.userAction !== issue.userAction) return null
    return {
      summary: uiMessage('This task requires {expected}, but the verified network is {actual}{stale}. Nothing was sent.', { expected: guard.expected, actual: guard.actual, stale: guard.stale ? uiMessage(' (stale)') : '' }),
      userAction: uiMessage('Switch to {network}, verify the environment, and run preflight again.', { network: guard.expected })
    }
  }
  if (!['inspect_mcp_connection', 'call_mcp_readonly'].includes(step?.toolName)) return null
  if (result?.ok !== false || result.code !== 'MCP_RESPONSE_TOO_LARGE' ||
    result.summary !== MCP_SIZE_MESSAGES.summary || result.userAction !== MCP_SIZE_MESSAGES.userAction) return null
  return MCP_SIZE_MESSAGES
}
