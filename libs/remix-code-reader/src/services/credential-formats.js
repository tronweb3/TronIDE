/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

import { loadAll } from 'js-yaml'
import { publicMetadata } from './credential-config.js'
import { hasGoCredentialDSN } from './credential-go.js'

// Look only at data positions consumed by the respective file format. These
// checks never execute a command, load XML entities, or evaluate a template.
const envLookup = /^\$\{(?:env\.)?[A-Za-z_][\w.]*\}$/
const iniLookup = /^["']?\{\{\s*[a-z_]\w*(?:\.\w+)*\s*\}\}["']?$/i
const inventoryAssignment = /(?:^|[ \t])([a-z_]\w*)=("[^"\r\n]*"|'[^'\r\n]*'|[^ \t\r\n#;]+)/gim
export function inventoryReferenceView (content) {
  return content.replace(inventoryAssignment, (field, key, value) => (
    /^ansible_(?:.*_)?(?:pass|password)$/i.test(key) && iniLookup.test(value) ? field.slice(0, -value.length) + '""' : field
  ))
}

// Match each delimiter once. Do not put whitespace expressions on both sides
// of a wildcard: missing delimiters on ordinary padded editor lines must not
// lead to repeated searches over the same characters.
function * helmActions (content) {
  for (const m of content.matchAll(/\{\{([^{}]*)\}\}/g)) {
    yield { start: m.index, end: m.index + m[0].length, body: m[1].replace(/^-|-$/g, '').trimStart().trimEnd() }
  }
}

// Named helpers may return a YAML sequence directly (without an "env:" key).
// Only hand their own output to the sequence reader: never pair entries across
// helper definitions or confuse source before/after a definition with output.
export function * helmHelperBodies (content) {
  let start = 0; let depth = 0
  for (const action of helmActions(content)) {
    if (/^define\s+"/.test(action.body)) { start = action.end; depth = 1 } else if (depth) {
      if (/^(?:if|with|range|block)\b/.test(action.body)) depth++
      else if (action.body === 'end' && --depth === 0) yield content.slice(start, action.start)
    }
  }
  if (depth) yield content.slice(start)
}

export function hasFormatCredential (content, path, credentialName, sensitiveValue) {
  if (typeof content !== 'string') return false
  const owned = (name, value) => {
    if (!credentialName(name) || !value || envLookup.test(value)) return false
    const fallback = /^\$\{[\w.-]+:([^{}]+)\}$/.exec(value)
    return sensitiveValue(fallback ? fallback[1] : value, name)
  }
  if (/\.php$/i.test(path)) {
    const sample = /(?:^|\/)wp-config-sample\.php$/i.test(path)
    const endArgument = /\s*\)/y
    const constants = /\b(?:define|env)\s*\(\s*(["'])([\w.-]+)\1\s*,\s*(["'])((?:\\[^\r\n]|(?!\3)[^\\\r\n])*)\3/g
    const array = /(["'])([\w.-]+)\1\s*=>\s*(["'])((?:\\[^\r\n]|(?!\3)[^\\\r\n])*)\3/g
    const variables = /\$([a-z_]\w*)\s*=(?!=)\s*(["'])((?:\\[^\r\n]|(?!\2)[^\\\r\n])*)\2/gi
    for (const pattern of [constants, array]) {
      for (const m of content.matchAll(pattern)) {
        // WordPress's distributed sample declares these keys with a public
        // sentinel. The same literal in a live config is not a safe example.
        if (sample && pattern === constants && m[0].startsWith('define')) {
          const defaultValue = m[2] === 'DB_PASSWORD' ? 'password_here'
            : /^(?:(?:SECURE_)?AUTH|LOGGED_IN|NONCE)_(?:KEY|SALT)$/.test(m[2]) ? 'put your unique phrase here' : null
          endArgument.lastIndex = m.index + m[0].length
          if (m[4] === defaultValue && endArgument.test(content)) continue
        }
        if (owned(m[2], m[4])) return true
      }
    }
    for (const m of content.matchAll(variables)) if (owned(m[1], m[3])) return true
  } else if (/\.xml$/i.test(path)) {
    for (const m of content.matchAll(/<([\w.-]+)\s*>([^<>]*)<\/\1\s*>/g)) {
      const value = m[2].trimStart().trimEnd()
      // A conventional login label names the field. The same "Password"
      // bytes in a Maven <db.password> property are still a real value.
      if (/^(?:login|labels?|ui|i18n)\.password$/i.test(m[1]) && /^Password$/i.test(value)) continue
      if (owned(m[1], value) || (m[1].includes('.') && owned(m[1].split('.').at(-1), value))) return true
    }
    for (const m of content.matchAll(/<(?:[\w.-]+:)?property\b((?:[^<>"']|"[^"]*"|'[^']*')*)\/?>/gi)) {
      const attrs = Object.fromEntries([...m[1].matchAll(/(?:^|\s)(name|value)\s*=\s*(["'])(.*?)\2/g)].map(a => [a[1], a[3]]))
      if (attrs.name && owned(attrs.name, attrs.value)) return true
    }
  } else if (/\.tf$/i.test(path)) {
    // HCL braces in comments and quoted descriptions do not terminate a block.
    let depth = 0; let owner = ''; let head = false
    for (const m of content.matchAll(/"(?:\\.|[^"\\])*"|#[^\r\n]*|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[{}=]|[\w.-]+/g)) {
      const token = m[0]
      if (/^(?:#|\/)/.test(token)) continue
      if (token === '{') { depth++; continue }
      if (token === '}') { if (--depth <= 0) { depth = 0; owner = '' } head = false; continue }
      if (depth === 0) {
        if (head && token.startsWith('"')) owner = token.slice(1, -1)
        else owner = ''
        head = token === 'variable'
      } else if (depth === 1 && owner) {
        if (head === '=' && token.startsWith('"') && owned(owner, token.slice(1, -1))) return true
        head = token === 'default' || (head === true && token === '=' && '=')
      }
    }
  } else if (/(?:^|\/)(?:kubeconfig|\.kube\/config)(?:\.ya?ml)?$/i.test(path) || (/\.ya?ml$/i.test(path) && /^kind:[ \t]*Config[ \t]*$/m.test(content))) {
    try {
      for (const doc of loadAll(content)) {
        for (const entry of Array.isArray(doc?.users) ? doc.users : []) {
          const token = entry?.user?.token
          if (typeof token === 'string' && !envLookup.test(token) && sensitiveValue(token)) return true
        }
      }
    } catch (_) { /* The ordinary rules also inspect individual fields. */ }
  } else if (/\.json$/i.test(path) && /"(?:values|key)"\s*:/.test(content)) {
    try {
      const doc = JSON.parse(content)
      const rows = Array.isArray(doc?.values) ? doc.values : (doc?.type === 'secret' ? [doc] : [])
      for (const v of rows) {
        if (typeof v?.key === 'string' && typeof v.value === 'string' && !/^\{\{[\w.-]+\}\}$/.test(v.value) && owned(v.key, v.value)) return true
      }
    } catch (_) { /* The ordinary content policy still checks the input. */ }
  } else if (/\.(?:service|socket|timer|mount|conf)$/i.test(path)) {
    for (const line of content.matchAll(/^[ \t]*Environment[ \t]*=[ \t]*(.*)$/gm)) {
      for (const word of line[1].matchAll(/(?:^|[ \t])(?:"([^"]*)"|'([^']*)'|([^\s]+))/g)) {
        const pair = /^([a-z_]\w*)=(.+)$/i.exec(word[1] || word[2] || word[3] || '')
        if (pair && credentialName(pair[1]) && sensitiveValue(pair[2], pair[1])) return true
      }
    }
  } else if (/(?:\.ini|(?:^|\/)hosts)$/i.test(path)) {
    for (const m of content.matchAll(inventoryAssignment)) {
      if (/^ansible_(?:.*_)?(?:pass|password)$/i.test(m[1]) && !iniLookup.test(m[2]) && owned(m[1], m[2].replace(/^(["'])(.*)\1$/, '$2'))) return true
    }
  } else if (/\.(?:ps1|psm1)$/i.test(path)) {
    const assignmentEnd = /[ \t]*(?=[#;}\r\n]|$)/y
    for (const m of content.matchAll(/\$([a-z_]\w*)[ \t]*=(?!=)[ \t]*(["'])((?:(?!\2)[^\r\n])*)\2/gi)) {
      assignmentEnd.lastIndex = m.index + m[0].length
      if (assignmentEnd.test(content)) {
        if (m[2] === '"' && /^\$(?:env:[a-z_]\w*|\{env:[a-z_]\w*\})$/i.test(m[3])) continue
        if (/^api_?key_?header$/i.test(m[1]) && publicMetadata('header', m[3])) continue
        if (/^password_?prompt$/i.test(m[1]) && /^(?:please )?(?:enter|type|provide|confirm) (?:the |your )?(?:database |wallet |account )?password[:.!?]?$/i.test(m[3])) continue
      }
      if (owned(m[1], m[3])) return true
    }
    for (const m of content.matchAll(/\bConvertTo-SecureString\b([^\r\n;|]*)/gi)) {
      if (!/(?:^|\s)-AsPlainText\b/i.test(m[1])) continue
      const value = /(?:^|\s)(?:-String\s+)?(["'])((?:(?!\1).)+)\1/i.exec(m[1])
      if (value && !(value[1] === '"' && /^\$env:[a-z_]\w*$/i.test(value[2])) && owned('password', value[2])) return true
    }
  } else if (/\.go$/i.test(path)) {
    if (hasGoCredentialDSN(content, value => owned('password', value))) return true
  } else if (/\.(?:tpl|gotmpl)$/i.test(path) && content.includes('define')) {
    const scopes = []
    let previousEnd = 0; let afterDefinition = false
    for (const { body: action, start, end } of helmActions(content)) {
      // Plain body text (including text between control actions) is directly
      // rendered, unlike a .Values expression or a quoted "required" message.
      const plain = content.slice(previousEnd, start).trimStart().trimEnd()
      // A helper named secretKey can return the *name* of a Secret data
      // entry. A complete key-shaped body is not the password helper itself.
      const keyName = afterDefinition && action === 'end' && scopes.at(-1) === 'secretKey' &&
        /^(?:[a-z][a-z0-9]*[-_.])+(?:password|passwd|token|username|private-key|api-key)$/.test(plain)
      if (!keyName && scopes.at(-1) && owned(scopes.at(-1), plain)) return true
      previousEnd = end
      const definition = /^(?:define|block)\s+"([\w.-]+)"/.exec(action)
      afterDefinition = !!definition
      if (definition) scopes.push(definition[1].split('.').at(-1))
      else if (/^(?:if|with|range)\b/.test(action)) scopes.push(scopes.at(-1))
      else if (action === 'end') scopes.pop()
      else if (scopes.at(-1)) {
        const constant = /^(?:"([^"\\]*)"|\x60([^\x60]*)\x60)(?=\s*\||$)/.exec(action)
        if (constant && owned(scopes.at(-1), constant[1] ?? constant[2])) return true
        const fallback = /(?:^|\|)\s*default\s+"([^"\\]+)"/.exec(action)
        if (fallback && owned(scopes.at(-1), fallback[1])) return true
      }
    }
  } else if (/\.properties$/i.test(path)) {
    for (const m of content.matchAll(/^[ \t]*([\w.-]+)[ \t]*[=:][ \t]*\$\{[\w.-]+:([^\r\n]*)/gm)) {
      const fallback = m[2].trimEnd()
      // Match the complete fallback, including the outer closing brace.
      if (/^(?:-?|\$\{[\w.-]+\}|#\{null\})\}$/.test(fallback)) continue
      const literal = /^([^}]+)\}/.exec(fallback)
      if (literal && owned(m[1].split('.').at(-1), literal[1])) return true
    }
  }
  return /(?:^|\n)[ \t]*(?:\/\/|#|\/\*|\*)[^\r\n]{0,100}\b(?:private|deployer)[ _-]+key\b[^\r\n]{0,48}\b0x[a-f\d]{64}\b/i.test(content)
}
