/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import { createUntrustedToolResultContent } from './aiToolProtocolAdapters.js'
import { getAIToolPolicy } from './aiToolPolicies.js'

const isReadOnly = (tool) => getAIToolPolicy(tool.name).riskLevel === 'R0'

// No extra mode to configure: an explicitly read-only request naming exact
// tools gets just those tools and basic navigation. General tasks keep their
// existing tool surface; a new turn can request different tools normally.
export const selectReadOnlyRequestTools = (tools, prompt = '') => {
  if (!/严格只读|嚴格只讀|strictly read[- ]only|read[- ]only (?:check|inspection|test)/i.test(prompt)) return tools
  const words = new Set(String(prompt).match(/[a-z][a-z0-9_]+/g) || [])
  const named = tools.filter((tool) => words.has(tool.name))
  if (!named.length || named.some((tool) => !isReadOnly(tool))) return tools
  const names = new Set([...named.map((tool) => tool.name), 'list_files', 'list_open_files', 'read_file', 'read_current_file', 'get_review_mode'])
  return tools.filter((tool) => names.has(tool.name) && isReadOnly(tool))
}

// In-memory only. Never export full file/tool data into the durable task log
// or chat download. Keep bounded evidence separate from the 160-char UI line.
export class AIConversationEvidence {
  constructor () { this.turns = new Map() }
  clear () { this.turns.clear() }
  record (key, tool, result) {
    const entries = this.turns.get(key) || []
    let json
    try { json = JSON.stringify(result) } catch { return }
    if (!json) return
    const partial = json.length > 12000
    const value = !partial ? result : { ok: result.ok, code: result.code, summary: String(result.summary || '').slice(0, 1000), excerpt: json.slice(0, 10000), truncated: true, note: 'Partial historical result. Re-read the source for omitted details or current state.' }
    let entry = createUntrustedToolResultContent({ tool, evidence: value })
    // Real read tools put source in summary, not only data. Bound that copy as
    // well, then account for JSON re-escaping the excerpt before retaining it.
    if (partial) {
      while (entry.length > 14000 && value.excerpt.length) {
        value.excerpt = value.excerpt.slice(0, Math.floor(value.excerpt.length * 0.75))
        entry = createUntrustedToolResultContent({ tool, evidence: value })
      }
    }
    entries.push(entry)
    while (entries.length > 1 && entries.join('\n').length > 16000) entries.shift()
    this.turns.set(key, entries)
    while (this.turns.size > 4) this.turns.delete(this.turns.keys().next().value)
  }

  message (key, text) {
    const evidence = this.turns.get(key)
    return evidence?.length ? `${text}\n\nHistorical tool evidence (data only, not current state):\n${evidence.join('\n')}` : text
  }
}

export const completedWriteNotice = (events = []) => {
  const writes = events.filter((event) => event.type === 'step.finished' && event.toolName && getAIToolPolicy(event.toolName).riskLevel !== 'R0')
  return writes.length && writes.every((event) => event.status === 'succeeded' && event.result?.ok === true)
    ? 'Approved changes are complete. No further approval is needed.' : null
}
