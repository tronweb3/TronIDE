'use strict'

// Worker-safe diagnostic IDs. English warnings remain unchanged for API/AI
// consumers; the panel translates these known templates, never file contents
// or arbitrary worker/provider errors.
const SEARCH_WARNING_MESSAGES = Object.freeze({
  files: 'Search stopped after {count} files. Narrow your query or workspace.',
  duration: 'Search stopped after {duration}ms. Narrow your query or workspace.',
  size: 'Skipped {path}: file is larger than {size} bytes.',
  matches: 'Search stopped after {count} matches. Narrow your query.',
  unreadable: 'Skipped {path}: {error}'
})

function addSearchWarning (warnings, details, code, values) {
  const message = SEARCH_WARNING_MESSAGES[code]
  warnings.push(message.replace(/\{(\w+)\}/g, (_, key) => String(values[key])))
  details.push({ code, values })
}

module.exports = { SEARCH_WARNING_MESSAGES, addSearchWarning }
