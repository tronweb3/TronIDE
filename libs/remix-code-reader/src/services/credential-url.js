/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
// URL credentials are file-level review candidates. Never fetch URLs. Lexical
// parsing also covers connection strings and hosts/ports awaiting interpolation.
const decode = value => { try { return decodeURIComponent(value) } catch (_) { return value } }
// Template slots: shell/Actions/Make/Windows variables, Handlebars/Postman
// {{name}}, format strings ({}, {0}, {name}, %s, %v) and route parameters.
const reference = value => /^(?:\$[a-z_]\w*|\$\{[a-z_][\w.]*\}|\$\{\{[ \t]*[a-z_][\w.]*[ \t]*\}\}|\$\([a-z_]\w*\)|\{\{[ \t]*[a-z_][\w.-]*[ \t]*\}\}|\{(?:[a-z_][\w.]*|\d*)\}|%[a-z_]\w*%|%[sdv]|:[a-z_]\w*)$/i.test(value)
// A path segment is weaker evidence than a named parameter: a provider slot
// holds a key only when it looks like one (token characters, some entropy).
// PROJECT_ID, your-api-key, demo and {}/%v/os.environ[...] templates do not.
const keyShaped = value => {
  // Surrounding prose (or encoded punctuation) must not erase a key token.
  // Check entropy on that token alone, not on unrelated text after it.
  const token = /^[a-z0-9_-]{8,}/i.exec(value)?.[0]
  return !!token && (/\d/.test(token) || (/[a-z]/.test(token) && /[A-Z]/.test(token)))
}
// Sentence punctuation and an unbalanced closing bracket after a URL belong
// to the prose around it, not to the last value: "(see https://h/?t=$T)."
const closers = { ')': '(', ']': '[', '}': '{', '）': '（', '】': '【', '」': '「', '』': '『' }
const brackets = new Set([...Object.keys(closers), ...Object.values(closers)])
// Count once, then decrement while trimming: a run of 128 KiB of ')' stays linear.
const trimTrailing = (value, underscore = false) => {
  let end = value.length; let counts = null
  while (end > 0) {
    const last = value[end - 1]
    if (/[.,;:!?*~。，、；：！？…]/.test(last) || (underscore && last === '_')) { end--; continue }
    const open = closers[last]
    if (!open) break
    if (!counts) {
      counts = {}
      for (let at = 0; at < end; at++) if (brackets.has(value[at])) counts[value[at]] = (counts[value[at]] || 0) + 1
    }
    if ((counts[last] || 0) <= (counts[open] || 0)) break
    counts[last]--; end--
  }
  return value.slice(0, end)
}
// Lexical URL boundaries, not URL validation. Keep balanced IPv6/template/path
// brackets, but stop before a Markdown label/target boundary or the next URL.
// Discover every URL start before consuming its span. The next candidate caps
// this one's scan, so nested URLs cannot be swallowed or cause quadratic work.
function * urlStarts (text) {
  const separators = /:\/\/|\/\//g
  let previous; let match
  while ((match = separators.exec(text))) {
    let start = match.index
    if (match[0][0] === ':') {
      while (start > 0 && /[a-z0-9+.-]/i.test(text[start - 1])) start--
    } else {
      // Emphasis is a wrapper only at a lexical boundary, not in assets_//x.
      let boundary = start
      while (boundary > 0 && /[*_~]/.test(text[boundary - 1])) boundary--
      if (boundary > 0 && !/[\s"'`=([{,;:!?<>]/.test(text[boundary - 1])) continue
    }
    const current = { start, authority: separators.lastIndex, scheme: match[0][0] === ':' ? text.slice(start, match.index) : '' }
    if (previous) yield { ...previous, limit: start, continuation: text.slice(start, current.authority) }
    previous = current
  }
  if (previous) yield { ...previous, limit: text.length }
}
const urlEnd = (text, start, limit, wrapped) => {
  const depths = { '(': 0, '[': 0, '{': 0 }
  let end = start
  for (; end < limit && !/[\s"'`<>]/.test(text[end]); end++) {
    const char = text[end]; const open = closers[char]
    if (Object.hasOwn(depths, char)) depths[char]++
    else if (Object.hasOwn(depths, open)) {
      if (wrapped && char === ')' && !depths[open]) break
      if (!depths[open] && char === ']' && text[end + 1] === '(') break
      if (depths[open]) depths[open]--
    }
  }
  return end
}
// Only protocols with a known username field get the username-only exemption.
// A new/unknown protocol can use lone userinfo as a token (e.g. NATS), so it
// requires file review instead of silently inheriting database semantics.
const usernameScheme = /^[0-9+.-]*(?:(?:git|svn)\+ssh|ssh|sftp|ftps?|git|amqps?|(?:postgres(?:ql)?|mysql|mariadb|mongodb)(?:\+[a-z0-9_-]+)?)$/i
const emptyPasswordScheme = /^[0-9+.-]*(?:rediss?|valkeys?|nats|tls)(?:[+-][a-z0-9_-]+)?$/i
export function hasURLCredential (text, credentialName, placeholder) {
  if (typeof text !== 'string') return false
  // Keep spaces inside known template tokens inside the URL token. Decode them
  // only when inspecting a value, not before locating URL component boundaries.
  text = text.replace(/&(?:amp|#0*38|#x0*26);/gi, '&').replace(/\\\//g, '/').replace(/\$?\{\{[^{}\r\n]*\}\}/g, value => value.replace(/[ \t]/g, '%20'))
  const literal = value => !!value && !reference(value) && !placeholder(value)
  const parametersContainCredential = query => {
    for (const [name, parameter] of new URLSearchParams(query)) {
      if ((credentialName(name) || /^(?:token|client_secret|auth_token|api_token|pwd)$/i.test(name)) && literal(parameter)) return true
      // A bare "key" is also an ordinary lookup/sort parameter (?key=value, ?key=1).
      if (/^key$/i.test(name) && literal(parameter) && keyShaped(parameter)) return true
    }
    return false
  }
  let enclosingQuery = false
  for (const { start, authority: authorityStart, scheme, limit, continuation = '' } of urlStarts(text)) {
    // This is source discovery, not URL validation: diff signs, list numbers
    // and punctuation adjacent to a URL must not discard its credentials.
    const end = urlEnd(text, authorityStart, limit, text[start - 1] === '(')
    // A nested URL is still a nonempty value of an outer ?token= parameter.
    // Retain its actual scheme marker, not a fabricated credential token, so
    // ordinary ?next= and weak ?key= values retain their existing policy.
    const rest = trimTrailing(text.slice(authorityStart, end) + (end === limit && !/[;,)]/.test(text[end - 1] || '') ? continuation : ''), text[start - 1] === '_')
    // An unencoded URL nested as a query/fragment value ends at the next '&';
    // later parameters still belong to the enclosing URL (?r=https://a/&key=).
    const nested = enclosingQuery && /[=?,|]/.test(text[start - 1] || '')
    if (nested && rest.includes('&') && parametersContainCredential(rest.slice(rest.indexOf('&') + 1))) return true
    enclosingQuery = end === limit && (nested || /[?#]/.test(text.slice(authorityStart, end)))
    const authority = rest.split(/[/?#]/, 1)[0]
    const at = authority.lastIndexOf('@')
    if (at >= 0) {
      const userinfo = authority.slice(0, at)
      const colon = userinfo.indexOf(':')
      const usernameProtocol = usernameScheme.test(scheme) || (colon >= 0 && emptyPasswordScheme.test(scheme))
      if (!(usernameProtocol && (colon < 0 || colon === userinfo.length - 1)) && literal(decode(colon < 0 || colon === userinfo.length - 1 ? userinfo.replace(/:$/, '') : userinfo.slice(colon + 1)))) return true
    }
    const hash = rest.indexOf('#')
    const beforeHash = hash < 0 ? rest : rest.slice(0, hash)
    const query = beforeHash.indexOf('?')
    if (query >= 0 && parametersContainCredential(beforeHash.slice(query + 1))) return true
    if (hash >= 0) {
      const fragment = rest.slice(hash + 1)
      // OAuth fragments may be query strings or hash-router callback queries.
      if (parametersContainCredential(fragment)) return true
      if (fragment.includes('?') && parametersContainCredential(fragment.slice(fragment.indexOf('?') + 1))) return true
    }
    const host = authority.slice(at + 1).split(':', 1)[0].toLowerCase().replace(/\.$/, '')
    const path = beforeHash.slice(authority.length, query < 0 ? undefined : query)
    const segments = path.split('/').map(decode)
    for (const segment of segments) {
      const semicolon = segment.indexOf(';')
      if (semicolon >= 0 && parametersContainCredential(segment.slice(semicolon + 1).replace(/;/g, '&'))) return true
    }
    // Only documented credential slots on exact provider domains. Ordinary
    // /v2, /v3 and token routes on unrelated hosts are public paths, not keys.
    let key = ''
    if (/(?:^|\.)infura\.io$/.test(host)) {
      if (segments[1] === 'v3') key = segments[2]
      else if (segments[1] === 'ws' && segments[2] === 'v3') key = segments[3]
    } else if (/(?:^|\.)alchemy(?:api)?\.(?:com|io)$/.test(host)) {
      if (/^v[23]$/.test(segments[1])) key = segments[2]
      else if (segments[1] === 'nft' && /^v[23]$/.test(segments[2])) key = segments[3]
    } else if (/\.quiknode\.pro$/.test(host)) key = segments[1]
    else if (host === 'api.telegram.org' && /^bot[^:]+:/.test(segments[1] || '')) key = segments[1].slice(segments[1].indexOf(':') + 1)
    else if (/^hooks\.slack(?:-gov)?\.com$/.test(host) && segments[1] === 'services' && segments[2] && segments[3]) key = segments[4]
    if (literal(key) && keyShaped(key)) return true
  }
  return false
}
