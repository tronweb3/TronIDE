/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import { utils, wordlists } from 'ethers'
import { DEFAULT_SCHEMA, loadAll, Type } from 'js-yaml'
import { prepareShellContent } from './credential-shell.js'
import { knownAssetTicker, publicConfigFields, publicIniFields } from './credential-config.js'
import { hasFormatCredential, helmHelperBodies, inventoryReferenceView } from './credential-formats.js'
import { hasURLCredential } from './credential-url.js'
import { boundParameterReferences, hasBindingEffects, MAX_BINDING_SOURCE_CHARS } from './credential-bound-parameters.js'

// This is a conservative source-export check, not a proof that arbitrary code
// contains no secrets. Inspect literal values, never identifier substrings:
// process.env references, seed arithmetic and ABI names are ordinary code.
const normalizedName = name => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[- ]/g, '_')
const nonPasswordCredential = /(?:^|_)(?:private_?key|api_?key|secret_?key|access_?token)(?:_|$)|^(?:secret|mnemonic|seed_?phrase|passphrase|authorization)$/i
const credentialName = name => {
  const normalized = normalizedName(name)
  // Environment/instance suffixes still name passwords. Metadata suffixes
  // describe a field, file, or constraint rather than its credential value.
  const password = /(?:^|_)password(?:_|$)|_pass$|^pgpassword$/i.test(normalized) && !/_(?:file|path|field|label|hint|placeholder|pattern|policy|regex|type|stdin|url|uri|ref|reference|algorithm|expiry_days|(?:min_|max_)?length)$/i.test(normalized)
  return password || nonPasswordCredential.test(normalized)
}
const PUBLIC_DEVELOPMENT_KEY = /^0{63}[01]$/
// TRONIDE-302: further names whose head noun holds a secret value: *_SECRET,
// *_TOKEN, passwd/pwd, AWS keys, signing/encryption/master/auth/deployer keys,
// kubeconfig client-key-data, pk/privkey and Docker "auth". They are checked
// for literal values only; identifier/member assignments keep their previous
// (non-review) treatment, so token-heavy DApp code is not newly reviewed.
const CREDENTIAL_QUALIFIER = /^(?:prod|production|stage|staging|stg|dev|develop|development|test|testing|qa|uat|local|sandbox|demo|preview|primary|secondary|replica|master|slave|main|backup|admin|root|user|ro|rw|readonly|old|new|previous|\d+)$/
const headWords = name => {
  const words = normalizedName(name).toLowerCase().split('_').filter(Boolean)
  while (words.length > 1 && CREDENTIAL_QUALIFIER.test(words.at(-1))) words.pop()
  return words
}
const additionalCredentialName = name => {
  const words = headWords(name); const last = words.at(-1) || ''; const owner = words.at(-2) || ''
  if (last === 'secret') return !/^(?:existing|use|has|is|show|hide|create|external|sealed|k8s|kube|kubernetes|docker|vault)$/.test(owner)
  if (last === 'token') return !/^(?:page|next|continuation|sync|cancel|cancellation|csrf|xsrf)$/.test(owner)
  if (/^(?:passwd|pwd|privkey)$/.test(last)) return true
  if (last === 'key' && /^(?:signing|encryption|master|auth|deployer|priv)$/.test(owner)) return true
  if (/^(?:secret_access_key|access_key_id|client_key_data)$/.test(words.slice(-3).join('_'))) return true
  return words.length === 1 && /^(?:pk|auth)$/.test(last)
}
const literalCredentialName = name => credentialName(name) || additionalCredentialName(name)
// Provider token formats are secrets whatever they are named. Repeated-character
// placeholders (ghp_xxxx...) and AWS documentation keys (...EXAMPLE) are not.
const KNOWN_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,}|glpat-[A-Za-z0-9_-]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|[sr]k_live_[A-Za-z0-9]{24,}|AKIA[0-9A-Z]{16}|npm_[A-Za-z0-9]{36,})\b/g
const knownTokenLiteral = text => {
  for (const match of text.matchAll(KNOWN_TOKEN)) {
    const body = match[0].replace(/^(?:gh[pousr]_|github_pat_|glpat-|xox[abposr]-|[sr]k_live_|AKIA|npm_)/, '')
    if (match[0].startsWith('xoxb-') && body === 'your-bot-token') continue
    const awsDocumentationKey = match[0].startsWith('AKIA') && body === 'IOSFODNN7EXAMPLE'
    if (!/^(.)\1+$/.test(body) && !awsDocumentationKey) return true
  }
  return false
}
// npm/yarn registry credentials: //registry/:_authToken=..., _auth=..., _password=...
const npmRegistryCredential = text => {
  for (const match of text.matchAll(/(?:^|\n)[ \t]*(?:[^\s=#;]*:)?(_authToken|_auth|_password)[ \t]*=[ \t]*([^\r\n]*)/g)) {
    const value = match[2].replace(/^(["'])(.*)\1\s*$/, '$2').trimEnd()
    if (value && sensitiveValue(value, match[1])) return true
  }
  return false
}
const serviceTokenOwner = /^(?:admin|vault|bearer|oauth|jwt|webhook|client|service|secret|private|master|root|internal|prod|production|staging|live|stripe|discord|firebase|aws|gcp|azure|docker|k8s|kube|registry|pypi|nuget|maven|ci|cd|runner|pat|personal)$/
const tokenUiConcept = /\btokens?\b|\b(?:select|choose|enter|add|search|import|custom|available|unavailable|none|address|symbol|name|balance|amount|contract|wallet|asset|coin|network|list|fee|price|pair|market|unsupported|invalid|not\s+found|loading|placeholder|lexer|text|label|message|copy|paste|confirm|approve|send|receive|swap|stake|borrow|supply|repay|withdraw|claim|deposit|transfer|bridge|hide|show|manage|popular|verified|unverified|default|native|wrapped|unknown)\b/i
const tokenUiAcronym = /^(?:TRC10|TRC20|ERC20|ERC721|ERC1155|BEP20|TRX|USDT|USDC|USDD|TUSD|USDJ|BTC|ETH|BNB|SOL|NFT|ID|URL|URI|API|USD|DEX|LP|UI|OK|FAQ|APY|APR|TVL|VIP|DAO|KYC|RPC|SDK)$/
const publicTokenProse = value => {
  if (!value || value.length > 240 || /[\r\n]/.test(value)) return false
  if (/[:：]\s*\S|[=_@#$%^&*\\[\]|<>~`]|\p{L}\d|\d\p{L}|\d{4}/u.test(value)) return false
  if (MNEMONIC_SHAPE.test(value) || /\b(?:secret|password|passwd|passphrase|mnemonic|seed|private\s+key|credential|bearer|apikey)\b/i.test(value)) return false
  if (/私[钥鑰]|密[码碼钥鑰]|助[记記][词詞]|口令/.test(value)) return false
  const plain = value.replace(/\{\{?[ \t]*[A-Za-z_][\w.]*[ \t]*\}?\}/g, ' ')
  if (/[{}]/.test(plain)) return false
  const hasCjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(plain)
  if (!hasCjk && !/\s/.test(plain)) return false
  const latinWords = plain.match(/[A-Za-z0-9'.-]+/g) || []
  for (const rawWord of latinWords) {
    const word = rawWord.replace(/^[.'-]+|[.'-]+$/g, '')
    if (!word) continue
    if (tokenUiAcronym.test(word) || /^\d{1,3}$/.test(word)) continue
    if (/^[A-Za-z][a-z]{0,20}(?:'[a-z]{1,3})?(?:-[a-z]{1,12})?$/.test(word)) continue
    return false
  }
  if (hasCjk) return plain.length <= 80 && (latinWords.length === 0 || /代币|代幣|通证|通證|合约|合約|地址|余额|餘額|数量|數量|名称|名稱|符号|符號|选择|選擇|添加|搜索|自定义|自定義|其他|未知/.test(plain) || tokenUiConcept.test(plain))
  return tokenUiConcept.test(plain)
}
// Values that a TRONIDE-302 name may hold without holding a secret: token
// contract addresses/symbols/ids, a pk column, a non-Docker auth flag, the
// working directory in PWD, key-file paths and AWS documentation examples.
const additionalPublicValue = (name, raw) => {
  const value = raw.trimStart().trimEnd(); const words = headWords(name); const last = words.at(-1) || ''
  if (/^(?:true|false|yes|no|on|off|null|none|~)$/i.test(value)) return true
  // UI labels name the field: "Token", "Client secret", "Webhook secret".
  if (value.toLowerCase() === words.join(' ')) return true
  if (/EXAMPLE(?:KEY)?$/.test(value) && /^(?:secret_access_key|access_key_id)$/.test(words.slice(-3).join('_'))) return true
  // Contract addresses, symbols, numeric ids, tokenizer markers ([PAD]), jq
  // path selectors and natural-language UI copy.
  if (last === 'token' && !/^(?:github|gitlab|npm|api|auth|access|refresh|session|bot|slack|telegram|deploy)$/.test(words.at(-2))) {
    return /^T[1-9A-HJ-NP-Za-km-z]{33}$|^(?:0x|41)[0-9a-fA-F]{40}$|^\d{1,10}$|^\[[A-Z_]{2,16}\]$/.test(value) ||
      /^\.(?:\[\d+\]|[a-z_]\w*)(?:\[\d+\]|\.[a-z_]\w*)*,?$/i.test(value) ||
      (!serviceTokenOwner.test(words.at(-2) || '') && (
        (/^[A-Z0-9]+$/.test(value) && (knownAssetTicker(value) || /^(?:EOF|IDENTIFIER|TOKEN|UNKNOWN|OTHER|NATIVE|NONE|NULL|TEST|NOICON)$/.test(value))) ||
        publicTokenProse(value)
      ))
  }
  // A primary-key column (pk: id, pk: user_id), row number, UUID or ObjectId is not a key.
  if (words.length === 1 && last === 'pk') return /^[a-z_][a-z0-9_]*$|^\d+$/.test(value) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^[0-9a-f]{24}$/i.test(value)
  if (words.length === 1 && last === 'auth') {
    if (!/^[A-Za-z0-9+/]{8,}={0,2}$/.test(value)) return true
    // The password bytes in Docker's base64(user:password) need not form a
    // single word. In particular, encoders often retain a final line break.
    try { return !/^[^:\s]+:[\s\S]+$/.test(atob(value)) } catch (_) { return true }
  }
  const path = /^(?:\/|~\/|\.\.?\/|[A-Za-z]:\\)/.test(value)
  if (words.length === 1 && last === 'pwd') return path
  return path && (last === 'key' || last === 'data')
}
// "password" is the head noun, optionally followed by deployment/instance/owner
// qualifiers: DB_PASSWORD, REDIS_PASSWORD_PRIMARY, DB_PASSWORD_PROD, DB_PASSWORD_1.
const primaryPasswordName = name => /(?:^|_)password(?:_(?:prod|production|stage|staging|stg|dev|develop|development|test|testing|qa|uat|local|sandbox|demo|preview|primary|secondary|replica|master|slave|main|backup|admin|root|user|ro|rw|readonly|old|new|previous|\d+))*$|_pass$|^pgpassword$/i.test(normalizedName(name))
// Any other word after "password" may describe the password rather than hold
// it (PASSWORD_RESET_TIMEOUT, existingSecretPasswordKey, password_hash_algorithm)
// or still hold it (DB_PASSWORD_B64, DB_PASSWORD_CI). Fail closed: such a name
// gives up only a value whose type matches what its last word describes.
const compoundPasswordCredential = name => /(?:^|_)password(?:_|$)/i.test(normalizedName(name)) && (nonPasswordCredential.test(normalizedName(name)) || additionalCredentialName(name))
const secondaryPasswordName = name => !!name && /(?:^|_)password_/i.test(normalizedName(name)) && !primaryPasswordName(name) && !nonPasswordCredential.test(normalizedName(name)) && !additionalCredentialName(name)
const NUMERIC_PASSWORD_METADATA = /^(?:timeout|ttl|history|days|age|length|len|min|max|count|attempts|retries|expiry|expires|validity|rounds|cost|iterations|size|version|lifetime|interval|duration|seconds|minutes|hours|limit|threshold)$/
const NAMED_PASSWORD_METADATA = /^(?:key|keys|name|algorithm|algo|encoder|hasher|hashers|strength|auth|authentication|mode|type|scheme|format|provider|source|attribute|attr|policy|env|var|variable|validator|validators|backend|method|template|field)$/
const passwordMetadataValue = (name, raw) => {
  const value = raw.trimStart().trimEnd()
  const last = normalizedName(name).toLowerCase().split('_').filter(Boolean).at(-1) || ''
  if (/^(?:true|false|yes|no|on|off)$/i.test(value)) return /^(?:required|enabled|disabled|authentication|auth|files)$/.test(last)
  if (/^(?:\{\s*\}|\[\s*\])$/.test(value)) return last === 'files'
  // Paths need an endpoint owner; action constants must name their own action.
  if (last === 'endpoint' && /^\/[a-z0-9._~/-]+$/i.test(value)) return true
  if (/^(?:success|failure|request)$/.test(last) && /^[A-Z_]+$/.test(name) && /^[a-z][\w.-]*\/[A-Z_]+$/.test(value) && value.endsWith('/' + name)) return true
  if (/^-?\d+(?:\.\d+)?[a-z]{0,2}$/i.test(value)) return NUMERIC_PASSWORD_METADATA.test(last)
  if (/^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$|^[a-z]+(?:[A-Z][a-z0-9]*)+$|^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value)) return NAMED_PASSWORD_METADATA.test(last)
  return false
}
const publicDevelopmentKey = (config, name, value) => config && /^privateKey$/i.test(name) && /^0{63}1$/.test(value)
const decodeLiteral = value => value.replace(/\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\(["'`\\])/gi, (_, unicode, hex, quote) => quote || String.fromCharCode(parseInt(unicode || hex, 16)))
// Ace 0.8 installs a legacy regex-based String.trim in production. Its trailing
// whitespace search is quadratic on long interior runs; native edge methods
// preserve modern trim semantics without depending on editor load order.
const placeholderValue = value => /^(?:YOUR[ _-][A-Z0-9_ -]+|replace[ _-]with[ _-](?:your[ _-])?(?:(?:api[ _-])?key|token|secret|password)|你的\s*(?:API\s*Key|密钥|私钥)|x{8,}|x{8}(?:-x{4}){3}-x{12}|<[^>]+>|\$\{[^}]+\}|Bearer\s*|\.{3}|…)$/i.test(value.trimStart().trimEnd())
const publicLabel = value => /^(?:please\s+)?(?:(?:enter|confirm|repeat|new|old|show|hide|current|your|reset|change|forgot|invalid|wrong|incorrect)(?:\s+your)?\s+)?(?:password|passphrase|secret|private\s*key|api\s*key|access\s*token|(?:recovery|mnemonic)\s*phrase|contraseña)(?:\s*\((?:12|15|18|21|24)\s+words\))?[:：?]?$|^(?:请输入|請輸入|新|确认|確認|重置|修改|忘记|忘記)?(?:密码|密碼|口令|密钥|密鑰|私钥|私鑰|助记词|助記詞|API\s*密钥|API\s*密鑰)[:：]?$/i.test(value.trimStart().trimEnd())
const publicCredentialHash = (name, value) => /hash$/i.test(name) && /^0x[a-f0-9]{64}$/i.test(value)
// Only boolean values of an explicit flag are metadata. The same name with
// a password literal must still be protected, including env name/value entries.
const publicPasswordFlag = (name, value) => /(?:^|_)(?:allow_empty(?:_root)?|random_root|require|enable|disable|ask(?:_vault|_become)?)_(?:password|pass)$|^(?:first|second|third|final|last|exit)_pass$/i.test(normalizedName(name)) && !nonPasswordCredential.test(normalizedName(name)) && /^(?:true|false|yes|no|on|off|0|1)$/i.test(value)
const chinesePasswordLabel = /^(?:旧|舊|显示|顯示|隐藏|隱藏|忘记|忘記)(?:密码|密碼)[?？:：]?$/
const passwordLabelId = (name, value) => /^password_label_id$/i.test(normalizedName(name)) && /^(?:[A-Z][A-Z0-9_]*\.)+(?:NEW|OLD|CURRENT|SHOW|HIDE|CONFIRM|RESET|CHANGE|FORGOT)_PASSWORD$/.test(value)
const publicPasswordLabel = (name, value) => passwordLabelId(name, value) || (/^(?:new|old|current|confirm|repeat|show|hide|reset|change|forgot|invalid|wrong|incorrect|enter)_(?:your_)?password$/i.test(normalizedName(name.slice(name.lastIndexOf('.') + 1))) && (publicLabel(value) || chinesePasswordLabel.test(value)))
const publicPasswordMessage = (name, value) => /^password_(?:too_short|too_long|mismatch|required)$/i.test(normalizedName(name.slice(name.lastIndexOf('.') + 1))) &&
  (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value) || (/\bpassword\b/i.test(value) && /\s/.test(value)))
const publicPasswordRoute = (name, value) => /^(?:change|reset|forgot)_password$/i.test(normalizedName(name)) && (/^\/(?::?[a-z0-9._~-]+|\{[a-z0-9_]+\})(?:\/(?::?[a-z0-9._~-]+|\{[a-z0-9_]+\}))*\/?$/i.test(value) || (/^[A-Z_]+$/.test(name) && /^[a-z0-9._~-]+(?:\/[a-z0-9._~-]+)+$/i.test(value) && value.endsWith('/' + name)))
const sensitiveValue = (value, name = '', publicData = false) => !/^\s*$|\$\{[^}]+\}/.test(value) && !placeholderValue(value) && !publicPasswordFlag(name, value) && !(publicData && (publicPasswordLabel(name, value) || publicPasswordMessage(name, value))) &&
  !(secondaryPasswordName(name) && passwordMetadataValue(name, value)) && !(!credentialName(name) && additionalCredentialName(name) && additionalPublicValue(name, value))
// Twelve words plus zero to four triples: avoid trimming/scanning/splitting twice.
const MNEMONIC_SHAPE = /^(?:[a-z]+\s+){11}(?:(?:[a-z]+\s+){3}){0,4}[a-z]+$/i

// A type annotation is part of the assignment head, not a new owner named
// "string". Keep every internal group non-capturing for the literal scanners.
const ASSIGNMENT_OPERATOR = '(?:(?::[ \\t]*[a-z_$][\\w$]*(?:[ \\t]*(?:\\[\\]|\\|[ \\t]*[a-z_$][\\w$]*))*[ \\t]*)?=(?!=)|:)'
const ASSIGNMENT_NAME = "(?:[\"'\\x60]([^\"'\\x60\\r\\n]{1,80})[\"'\\x60]|\\b([a-z_$][\\w$-]{0,79}))(?:\\s*\\])?"

// Helm evaluates actions before YAML is parsed. Accept only actions whose value
// is a lookup; formatters and reference defaults cannot supply a literal.
const helmPath = /^(?:\$?\.[a-z_]\w*|\$[a-z_]\w*)(?:\.[a-z_]\w*)*$/i
const manifestReference = value => {
  if (typeof value !== 'string') return false
  if (/^\$\([a-z_]\w*\)$/i.test(value)) return true
  if (!value.startsWith('{{') || !value.endsWith('}}')) return false
  const body = value.slice(value.startsWith('{{-') ? 3 : 2, value.endsWith('-}}') ? -3 : -2).trimStart().trimEnd()
  if (/[{}\r\n]/.test(body)) return false
  const required = /^required[ \t]+"([^"\\\r\n]*)"[ \t]+/.exec(body)
  if (required && !required[1].includes(' ')) return false
  const [source, ...filters] = (required ? body.slice(required[0].length) : body).split('|').map(word => word.trimStart().trimEnd())
  const include = /^include[ \t]+"[a-z_][\w.-]*"[ \t]+(\S+)$/i.exec(source)
  const tpl = /^tpl[ \t]+(\S+)[ \t]+\.$/.exec(source)
  if (include && !required) {
    if (!['.', '$'].includes(include[1]) && !helmPath.test(include[1])) return false
  } else if (!helmPath.test((!required && tpl?.[1]) || source)) return false
  return filters.every(filter => {
    const fallback = /^default[ \t]+(\S+)$/.exec(filter)
    return fallback ? helmPath.test(fallback[1]) : /^(?:quote|squote|b64enc|trim|toString)$/.test(filter)
  })
}

// A reference can point to a literal in the same file. Record simple variable
// bindings and static named template bodies; only consult them for a reference
// that a credential env entry actually uses.
const helmActionBody = action => action.slice(2, -2).replace(/^-|-$/g, '').trimStart().trimEnd().replace(/\\"/g, '"')
const unknownHelmBinding = Symbol('uncertain Helm binding')
const helmLiteralBindings = content => {
  const bindings = new Map()
  if (!/\$\w+[ \t]*(?::=|=)|\bdefine[ \t]+"/.test(content)) return bindings
  const record = (key, value) => {
    if (!bindings.has(key)) bindings.set(key, new Set())
    bindings.get(key).add(value)
  }
  const scopes = []
  let variables = new Map()
  const leaveScope = () => {
    const scope = scopes.pop()
    if (!scope) return
    if (scope.outer) variables = scope.outer
    else for (const [key, previous] of scope.prior) variables.set(key, previous)
  }
  let definition = null
  for (const action of content.matchAll(/(?:(?:\bvalue|"value"|'value'):[ \t]*["']?)?(\{\{[^{}\r\n]*\}\})/g)) {
    const body = helmActionBody(action[1])
    if (definition && body === 'end') {
      const text = content.slice(definition.start, action.index).trimStart().trimEnd()
      if (text && !text.includes('{{')) record('include ' + definition.name, text)
    }
    const define = /^(?:define|block)[ \t]+"([\w.-]+)"(?:[ \t]|$)/.exec(body)
    definition = define ? { name: define[1], start: action.index + action[0].length } : null
    if (body === 'end' || /^else\b/.test(body)) leaveScope()
    if (define || /^(?:if|else|range|with)\b/.test(body)) {
      // Named templates do not inherit caller variables. Other control blocks
      // restore shadowed declarations at the end of their lexical scope.
      scopes.push({ prior: new Map(), outer: define ? variables : null })
      if (define) variables = new Map()
      continue
    }
    const binding = /^(\$[a-z_]\w*)[ \t]*(:=|=)[ \t]*(.+)$/i.exec(body)
    if (binding) {
      const [, key, operator, rhs] = binding
      const prior = scopes.at(-1)?.prior
      if (prior && !prior.has(key)) prior.set(key, variables.get(key))
      // Only a value or an explicit default contributes literal data. A quoted
      // required message and a named helper's quoted identifier are public.
      const match = /^(?:(?:[^"'|`]+\|[ \t]*)?default[ \t]+)?("(?:\\.|[^"\\])*"|`[^`]*`)(?=$|[ \t|])/.exec(rhs)
      let literal = manifestReference('{{' + rhs + '}}') ? null : unknownHelmBinding
      if (variables.has(rhs)) literal = variables.get(rhs)
      if (match) {
        try { literal = match[1][0] === '`' ? match[1].slice(1, -1) : JSON.parse(match[1]) } catch (_) { literal = match[1] }
      }
      variables.set(key, literal)
      // A conditional reassignment can also affect the outer value after end.
      if (operator === '=' && prior && !scopes.at(-1).outer) prior.set(key, unknownHelmBinding)
      continue
    }
    if (!body.includes('$') || !manifestReference('{{' + body + '}}')) continue
    const literals = []
    for (const token of body.matchAll(/"[^"]*"|\$[a-z_]\w*(?:\.\w+)*/gi)) {
      if (token[0].startsWith('$')) {
        const value = variables.get(token[0])
        if (value) literals.push(value)
      }
    }
    const inValueField = action[0].length !== action[1].length
    for (const value of literals.length ? literals : [null]) record(inValueField ? 'value ' + body : body, value)
  }
  return bindings
}

// The inner quotes belong to Go templates. Preserve recognized actions as
// strings for the YAML reader, including a host:port in a neighboring entry.
// Keep the entire value, so a composite under a password name stays sensitive.
const quoteHelmField = line => {
  const field = /^([ \t]*(?:-[ \t]+)?(?:value|name|"value"|'value'|"name"|'name'):[ \t]+)(.+)$/.exec(line)
  if (!field || !field[2].includes('{{')) return line
  let scalar = field[2].trimEnd()
  const close = scalar.lastIndexOf('}}') + 2
  const comment = /[ \t]#/.exec(scalar.slice(close))
  if (comment) scalar = scalar.slice(0, close + comment.index).trimEnd()
  const wrap = scalar[0]
  if (wrap === '"' || wrap === "'") {
    if (!scalar.endsWith(wrap)) return line
    scalar = scalar.slice(1, -1)
  }
  // An unquoted action is parsed by js-yaml as a mapping. Keep even an
  // unrecognized action verbatim so its actual owner still scans its contents.
  const bareAction = wrap === '{' && /^\{\{[^{}\r\n]*\}\}$/.test(scalar)
  if (!bareAction && !manifestReference(scalar)) {
    const parts = scalar.split(':')
    if (parts.length !== 2 || !manifestReference(parts[0]) || (!/^\d+$/.test(parts[1]) && !manifestReference(parts[1]))) return line
  }
  return field[1] + JSON.stringify(scalar)
}

const templateIf = /^[ \t]*\{\{-?[ \t]*if[ \t]+[^{}\r\n]+?-?\}\}[ \t]*$/
const templateElse = /^[ \t]*\{\{-?[ \t]*else[ \t]*-?\}\}[ \t]*$/
const templateEnd = /^[ \t]*\{\{-?[ \t]*end[ \t]*-?\}\}[ \t]*$/
const substantive = line => line.trimStart() && !/^[ \t]*#/.test(line)
const envBranchField = (lines, fieldIndent) => {
  const first = lines.find(substantive)
  if (!first || /^[ \t]*/.exec(first)[0].length !== fieldIndent) return null
  try {
    const documents = loadAll(lines.join('\n'))
    const field = documents[0]
    if (documents.length !== 1 || !field || Object.keys(field).length !== 1) return null
    if (Object.hasOwn(field, 'value')) return field.value != null && typeof field.value !== 'object' ? field : null
    const source = field.valueFrom
    if (source && Object.keys(source).length === 1 &&
        ['secretKeyRef', 'configMapKeyRef', 'fieldRef', 'resourceFieldRef'].some(key => source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]))) return field
  } catch (_) { /* An incomplete or tagged field needs review. */ }
  return null
}

// A shared name can own both arms of an if/else only when each arm consists
// of one complete value or reference at the name's mapping indentation.
const ownedConditionalEntries = (parts, directives, index, name) => {
  if (!templateIf.test(directives[index]) || !templateElse.test(directives[index + 1]) || !templateEnd.test(directives[index + 2])) return null
  const start = parts[index].findLast(substantive) || ''
  const owner = /^([ \t]*-[ \t]+)(?:name|"name"|'name'):[ \t]+/.exec(start)
  if (!owner) return null
  const fields = [envBranchField(parts[index + 1], owner[1].length), envBranchField(parts[index + 2], owner[1].length)]
  if (!fields.every(Boolean)) return null
  // A later field at the same indent could replace the apparent value.
  // Accept only a new item or an actual end of the env section.
  for (let end = index + 3; end < parts.length; end++) {
    const after = parts[end].find(substantive)
    if (after) {
      const next = /^([ \t]*)-[ \t]+/.exec(after)
      if (!next || next[1].length !== /^[ \t]*/.exec(start)[0].length) return null
      break
    }
    if (end < directives.length && !templateEnd.test(directives[end])) return null
  }
  return fields.map(field => ({ name, ...field }))
}

// Template boundaries may change which entry owns a value. Parse each side
// separately, while preserving expressions inside YAML scalar content verbatim.
const envTemplateSections = (lines, directives) => {
  const sections = [[]]
  let blockIndent = -1; let quote = ''
  for (let line of lines) {
    const indent = /^[ \t]*/.exec(line)[0].length
    if (!line.trimStart() || /^[ \t]*#/.test(line) || (blockIndent >= 0 && indent > blockIndent)) { sections.at(-1).push(line); continue }
    blockIndent = -1
    if (!quote && /^[ \t]*\{\{[^\r\n]*\}\}[ \t]*$/.test(line)) {
      if (directives) { directives.push(line); sections.push([]) } else sections.at(-1).push(line)
      continue
    }
    if (!quote && !directives) line = quoteHelmField(line)
    const quoted = !!quote
    for (let at = 0; at < line.length; at++) {
      const char = line[at]
      if (quote) {
        if (quote === '"' && char === '\\') at++
        else if (char === quote) { if (quote === "'" && line[at + 1] === "'") at++; else quote = '' }
      } else if (char === '#' && (at === 0 || /\s/.test(line[at - 1]))) break
      else if ((char === '"' || char === "'") && (at === 0 || /[\s:[{,]/.test(line[at - 1]))) quote = char
    }
    if (!quoted && /(?:^|:|-[ \t]+)[ \t]*(?:[!&][^\s]+[ \t]+)*[|>][1-9+-]*[ \t]*(?:#.*)?$/.test(line)) blockIndent = indent + (/^[ \t]*-[ \t]+[^:]+:/.test(line) ? 2 : 0)
    sections.at(-1).push(line)
  }
  return sections
}

// Kubernetes env entries pair a name and value in the same mapping. Parse
// configuration data only; never pair adjacent entries or inspect prose that
// merely contains YAML. Reuse the ordinary scalar policy after normalization.
const environmentAssignments = (content, path) => {
  const helpers = typeof content === 'string' && /\.(?:gotmpl|tpl)$/i.test(path) && content.includes('define')
  if (!/\.(?:ya?ml(?:\.gotmpl)?|tpl|json)$/i.test(path) || typeof content !== 'string' || (!helpers && !/env|Environment|\\u/.test(content))) return { text: '', review: false }
  let pending; let review = false
  const templateLines = /\.(?:ya?ml(?:\.gotmpl)?|tpl)$/i.test(path) && /^[ \t]*(?:-[ \t]+)?(?:value|name|"value"|'value'|"name"|'name'):[ \t]*['"]?\{\{/m.test(content)
    ? envTemplateSections(content.split(/\r?\n/))[0]
    : null
  try { pending = loadAll(templateLines ? templateLines.join('\n') : content) } catch (_) {
    // A template/tag/duplicate elsewhere must not disable env ownership. Parse
    // disjoint env sections independently, with the same strict YAML parser.
    // Failed sections remain reviewable; never join name/value across entries.
    pending = []
    const lines = templateLines || content.split(/\r?\n/)
    let blockIndent = -1; let quote = ''; let quoteIndent = -1; let quotedEnv = false
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]; const indent = /^[ \t]*/.exec(line)[0].length
      if (!line.trimStart() || /^[ \t]*#/.test(line)) continue
      if (blockIndent >= 0 && indent > blockIndent) continue
      blockIndent = -1
      const quoted = !!quote
      // Multiline quoted scalars and block text are prose, not env mappings.
      for (let at = 0; at < line.length; at++) {
        const char = line[at]
        if (quote) {
          if (quote === '"' && char === '\\') at++
          else if (char === quote) { if (quote === "'" && line[at + 1] === "'") at++; else quote = '' }
        } else if (char === '#' && (at === 0 || /\s/.test(line[at - 1]))) break
        else if ((char === '"' || char === "'") && (at === 0 || /[\s:[{,]/.test(line[at - 1]))) quote = char
      }
      if (!quoted && quote) quoteIndent = indent
      if (quoted) {
        if (indent <= quoteIndent && /^\s*env\s*:\s*$/.test(line)) quotedEnv = true
        else if (quotedEnv) {
          const owner = /^\s*-\s*name:\s*["']?([a-z_][\w-]*)/i.exec(line)
          if (owner && literalCredentialName(owner[1])) review = true
          if (line.trimStart() && !/^\s*#/.test(line)) quotedEnv = false
        }
        continue
      }
      if (/(?:^|:|-[ \t]+)[ \t]*(?:[!&][^\s]+[ \t]+)*[|>][1-9+-]*[ \t]*(?:#.*)?$/.test(line)) { blockIndent = indent + (/^[ \t]*-[ \t]+[^:]+:/.test(line) ? 2 : 0); continue }
      const field = /^[ \t]*(?:-[ \t]+)?(?:env|"env"|'env')[ \t]*:[ \t]*(.*)$/.exec(line)
      // A complete flow collection can occur under another key on this line.
      // Parsing its container preserves ownership without matching text in strings.
      if (!field && /(?:\benv|"env"|'env')[ \t]*:/.test(line)) {
        try { pending.push(...loadAll(line.trimStart())) } catch (_) { review = true }
      }
      if (!field) continue
      const owner = indent + (/^[ \t]*-/.test(line) ? 2 : 0)
      let end = index + 1
      while (end < lines.length && (!lines[end].trimStart() || /^[ \t]*#/.test(lines[end]) || /^[ \t]*/.exec(lines[end])[0].length > owner || (/^[ \t]*/.exec(lines[end])[0].length === owner && /^[ \t]*(?:- |\{\{)/.test(lines[end])))) end++
      const directives = []
      const sections = envTemplateSections(lines.slice(index + 1, end), directives)
      const lastContentSection = sections.findLastIndex(part => part.some(line => line.trimStart() && !/^[ \t]*#/.test(line)))
      for (const [partIndex, part] of sections.entries()) {
        const section = 'env: ' + field[1] + '\n' + part.map(value => value.slice(Math.min(owner, /^[ \t]*/.exec(value)[0].length))).join('\n')
        try {
          const parsed = loadAll(section)
          // A name separated from its value/valueFrom by a template remains
          // ambiguous unless both independent arms prove their field ownership.
          if (partIndex < lastContentSection) {
            for (const node of parsed) {
              const entry = Array.isArray(node?.env) ? node.env.at(-1) : null
              if (!entry || typeof entry.name !== 'string' || !literalCredentialName(entry.name) || entry.value != null || Object.hasOwn(entry, 'valueFrom')) continue
              const branches = ownedConditionalEntries(sections, directives, partIndex, entry.name)
              if (branches) pending.push({ env: branches })
              else review = true
            }
          }
          pending.push(...parsed)
        } catch (_) {
          // Decode scalar names even when a different field broke YAML parsing.
          // Unknown names cannot prove that the failed section is public.
          for (const entry of section.matchAll(/\bname["']?[ \t]*:[ \t]*([^\r\n]*)/gi)) {
            try {
              const name = loadAll(entry[1])[0]
              if (typeof name !== 'string' || credentialName(name)) { review = true; break }
            } catch (_) { review = true; break }
          }
        }
      }
      index = end - 1; quote = ''
    }
    // An intrinsic on a sibling (e.g. Image: !Sub) must not make the
    // Environment list invisible. Preserve tag identity: quoted "!GetAtt …"
    // is plain data, not an intrinsic. No CloudFormation tag is executed.
    if (/\bEnvironment["']?[ \t]*:/.test(content)) {
      try { pending.push(...loadAll(content, { schema: cloudEnvironmentSchema })) } catch (_) {}
    }
  }
  if (helpers) {
    for (const body of helmHelperBodies(content)) {
      if (!/^[ \t]*-[ \t]+/m.test(body)) continue
      const lines = envTemplateSections(body.split(/\r?\n/))[0]
      try {
        for (const list of loadAll(lines.join('\n'))) if (Array.isArray(list)) pending.push({ env: list })
      } catch (_) {
        // An interrupted/ambiguous list with an explicit credential name must
        // not silently bypass review. Never join fields across control arms.
        for (const line of lines) {
          const name = /^[ \t]*(?:-[ \t]+)?["']?name["']?[ \t]*:[ \t]*["']?([\w.-]+)/.exec(line)
          if (name && literalCredentialName(name[1])) { review = true; break }
        }
      }
    }
  }
  const seen = new WeakSet(); const environments = new WeakSet(); const assignments = []
  let bindings
  const appliedBindings = new Map()
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    for (const list of [node.env, node.environment, node.Environment]) {
      if (!Array.isArray(list) || environments.has(list)) continue
      environments.add(list)
      for (const item of list) {
        let entry = item
        if (item && list === node.Environment) {
          const name = cloudEnvironmentName(item.Name)
          const value = cloudEnvironmentLookup(item.Value) ? null : cloudStaticSub(item.Value)
          if (name && typeof name === 'object' && value != null) review = true
          entry = { name, value }
        }
        if (!entry || typeof entry.name !== 'string' || !literalCredentialName(entry.name) || !Object.hasOwn(entry, 'value') || entry.value == null) continue
        // A Kubernetes env value is scalar. A mapping produced by an unresolved
        // template (or invalid data) has unknown contents and needs review.
        if (typeof entry.value === 'object') {
          const subLiterals = list === node.Environment ? cloudSubLiterals(entry.value) : []
          for (const literal of subLiterals) assignments.push(JSON.stringify(entry.name) + ': ' + JSON.stringify(literal))
          review = true
        } else if (!manifestReference(entry.value)) assignments.push(JSON.stringify(entry.name) + ': ' + JSON.stringify(entry.value))
        else if (entry.value.startsWith('{{') && (entry.value.includes('$') || entry.value.includes('include'))) {
          bindings ??= helmLiteralBindings(content)
          if (!bindings.size) continue
          const body = helmActionBody(entry.value)
          const include = /^include[ \t]+"([\w.-]+)"/.exec(body)
          // Prefer occurrences directly inside YAML value fields over uses in
          // unrelated helper output, including another scope's same-name local.
          const usage = bindings.has('value ' + body) ? 'value ' + body : body
          const keys = include ? [usage, 'include ' + include[1]] : [usage]
          if (!appliedBindings.has(entry.name)) appliedBindings.set(entry.name, new Set())
          const applied = appliedBindings.get(entry.name)
          for (const key of keys) {
            if (applied.has(key) || !bindings.has(key)) continue
            applied.add(key)
            const candidates = bindings.get(key)
            // YAML decoding can erase which identical action this entry used.
            // Conflicting scoped values require review, including public ones.
            if (candidates.has(unknownHelmBinding) || (candidates.has(null) && candidates.size > 1)) review = true
            else for (const literal of candidates) if (literal) assignments.push(JSON.stringify(entry.name) + ': ' + JSON.stringify(literal))
          }
        }
      }
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') pending.push(value)
  }
  return { text: assignments.join('\n'), review }
}

const continuationAfter = (text, start) => {
  let index = start
  while (index < text.length) {
    while (index < text.length && /\s/.test(text[index])) index++
    if (text.startsWith('//', index)) {
      const end = text.indexOf('\n', index + 2)
      index = end < 0 ? text.length : end + 1
    } else if (text.startsWith('/*', index)) {
      const end = text.indexOf('*/', index + 2)
      if (end < 0) return null
      index = end + 2
    } else break
  }
  const continuation = /^(?:\|\||\?\?|\?\.|\.(?!\.)|or\b)/.exec(text.slice(index))
  return continuation ? index + continuation[0].length : null
}

// Resolve each quote delimiter in one backward pass. A regexp that retries an
// unterminated escaped literal at every quote rescans the same suffix O(n²).
// Preserve that scanner's line/escape semantics, including starting at an
// escaped quote, without treating malformed prose as a reason to skip its tail.
const quoteEndLookup = text => {
  const byQuote = new Map()
  return start => {
    const quote = text[start]
    let ends = byQuote.get(quote)
    if (!ends) {
      ends = new Int32Array(text.length + 2)
      ends[text.length] = ends[text.length + 1] = -1
      for (let index = text.length - 1; index >= 0; index--) {
        const char = text[index]
        if (char === '\r' || char === '\n') ends[index] = -1
        else if (char === '\\') ends[index] = /[\r\n]/.test(text[index + 1] || '') ? -1 : ends[index + 2]
        else ends[index] = char === quote ? index : ends[index + 1]
      }
      byQuote.set(quote, ends)
    }
    return ends[start + 1]
  }
}

// Containers can hold source examples as well as env data. Recognize syntax,
// not particular helper names; a bare token such as password=secret remains
// ambiguous data. The conventional same-name parameter reference is narrower
// than exempting every identifier (which would expose identifier-shaped keys).
const scanText = content => String(content == null ? '' : content).replace(/\\(["'`])/g, '$1')
const stripComment = value => value.replace(/[ \t][#;].*$/, '').trimStart().trimEnd()
const isSourcePath = path => /\.(?:[cm]?[jt]sx?|py|sol|go|kts?|java|[ch](?:pp)?|cs|rs|rb|swift|vue|svelte)$/i.test(path)
const dataPath = path => /(?:^|\/)\.env(?:\.|$)|\.(?:ini|cfg|conf|sh|bash|zsh|properties|toml|ya?ml(?:\.gotmpl)?)$|(?:^|\/)(?:GNUmakefile|Makefile)(?:\.|$)/i.test(path) || (!isSourcePath(path) && /\.env(?:\.|$)/i.test(path))
const documentationPath = path => /\.(?:md|mdx|txt|rst|adoc|asciidoc)$/i.test(path)
// Only actual indented code blocks receive source-expression handling. A
// dedented prose assignment must keep the documentation/data policy.
const indentedCodeLines = (text, path) => {
  const lines = new Set()
  const markdown = /\.mdx?$/i.test(path)
  const rst = /\.rst$/i.test(path)
  if (!markdown && !rst) return lines
  let offset = 0; let blank = true; let active = false; let literalIndent = null
  for (const line of text.split('\n')) {
    const whitespace = /^[ \t]*/.exec(line)[0]
    const indent = whitespace.replace(/\t/g, '    ').length
    const empty = !line.trimStart().trimEnd()
    if (!empty) {
      if (markdown) {
        active = indent >= 4 && (active || blank)
        if (active) lines.add(offset)
      } else if (literalIndent !== null) {
        if (indent > literalIndent) lines.add(offset)
        else literalIndent = null
      }
      if (rst && /::$/.test(line.trimEnd())) literalIndent = indent
    }
    blank = empty
    offset += line.length + 1
  }
  return lines
}
// Parse independent indented code regions without concatenating scopes
// across prose. Returned offsets always refer to the original payload.
const boundReferencesIn = (payload, path) => {
  if (dataPath(path) || payload.length > MAX_BINDING_SOURCE_CHARS) return new Set()
  const references = boundParameterReferences(payload)
  const lines = indentedCodeLines(payload, path)
  let offset = 0; let start = null; let end = 0
  const finish = () => {
    if (start !== null) {
      for (const position of boundParameterReferences(payload.slice(start, end))) references.add(start + position)
    }
    start = null
  }
  for (const line of payload.split('\n')) {
    if (lines.has(offset)) { if (start === null) start = offset; end = offset + line.length } else if (line.trimStart().trimEnd()) finish()
    offset += line.length + 1
  }
  finish()
  return references
}
// No island may whitelist a binding if another island/prose invokes it.
// Parse disjoint source spans, never concatenate them into a manufactured scope.
const fileHasBindingEffects = (text, path, embedded) => {
  if (/\b[a-z_$][\w$]*[ \t]*`(?!`)/i.test(text)) return true
  if (isSourcePath(path) && hasBindingEffects(text)) return true
  if (embedded.some(region => hasBindingEffects(region.payload || ''))) return true
  const plain = withoutEmbeddedRegions(text, embedded)
  const code = indentedCodeLines(plain, path); const rest = []; const blocks = []
  let offset = 0; let block = []
  for (const line of plain.split('\n')) {
    if (code.has(offset)) { block.push(line); rest.push('') } else {
      if (block.length && line.trimStart().trimEnd()) { blocks.push(block.join('\n')); block = [] }
      rest.push(line)
    }
    offset += line.length + 1
  }
  if (block.length) blocks.push(block.join('\n'))
  return blocks.some(hasBindingEffects) || hasBindingEffects(rest.join('\n'))
}
const delimitedExpression = value => {
  if (!/^[([{]/.test(value) || !/^[\w$\s.,:()[\]{}]+;?$/.test(value)) return false
  const stack = []
  const expression = value.replace(/;$/, '')
  for (let index = 0; index < expression.length; index++) {
    const char = expression[index]
    if ('([{'.includes(char)) stack.push(char)
    else if (')]}'.includes(char)) {
      if (stack.pop() !== ({ ')': '(', ']': '[', '}': '{' })[char] || (!stack.length && index !== expression.length - 1)) return false
    }
  }
  return stack.length === 0
}
// Each balanced object opener is classified once, even for nested objects.
// A quote/operator/mismatched bracket prevents the simple public-data exemption.
const publicObjects = text => {
  const stack = []; const starts = new Map(); const endQuote = quoteEndLookup(text)
  let invalid = 0; let quoted = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if ('"\'`'.includes(char)) {
      const end = endQuote(index)
      if (end < 0) invalid++
      else { quoted++; index = end }
    } else if ('([{'.includes(char)) stack.push({ char, index, invalid, quoted })
    else if (')]}'.includes(char)) {
      const open = stack.pop()
      if (!open || open.char !== ({ ')': '(', ']': '[', '}': '{' })[char]) invalid++
      else if (open.char === '{' && invalid === open.invalid) starts.set(open.index, { end: index, quoted: quoted !== open.quoted })
    } else if (!/[\w$\s.,:]/.test(char)) invalid++
  }
  return starts
}
// Only a completed top-level statement may end one credential expression.
// Quoted/nested semicolons stay part of it; retain each delimiter so bare
// identifiers keep their existing explicit-review classification.
const sourceStatements = value => {
  const pieces = []; const stack = []; const endQuote = quoteEndLookup(value)
  let start = 0
  for (let index = 0; index < value.length; index++) {
    const char = value[index]
    if ('"\'`'.includes(char)) {
      const end = endQuote(index)
      if (end < 0) return [{ value, start: 0 }]
      index = end
    } else if ('([{'.includes(char)) stack.push(char)
    else if (')]}'.includes(char)) {
      if (stack.pop() !== ({ ')': '(', ']': '[', '}': '{' })[char]) return [{ value, start: 0 }]
    } else if (char === ';' && !stack.length) {
      pieces.push({ value: value.slice(start, index + 1), start }); start = index + 1
    }
  }
  if (start < value.length) pieces.push({ value: value.slice(start), start })
  return pieces.length ? pieces : [{ value, start: 0 }]
}
const commandAssignments = function * (text) {
  const endQuote = quoteEndLookup(text); const stack = []; let boundary = true; let qualified = false
  for (let at = 0; at < text.length;) {
    const char = text[at]
    if ('"\'`'.includes(char)) { const end = endQuote(at); at = end < 0 ? at + 1 : end + 1; boundary = false; continue }
    if ('([{'.includes(char)) stack.push(char)
    else if (')]}'.includes(char)) stack.pop()
    if (!stack.length && (char === ';' || char === '\n' || text.startsWith('&&', at) || text.startsWith('||', at))) { boundary = true; qualified = char !== '\n'; at += char === '&' || char === '|' ? 2 : 1; continue }
    if (!stack.length && boundary && /[a-z_]/i.test(char)) {
      const prefix = /^env[ \t]+/.exec(text.slice(at))
      if (prefix) { qualified = true; at += prefix[0].length; continue }
      const head = /^(?:export[ \t]+)?([a-z_][\w]*)[ \t]*=(?!=)[ \t]*/i.exec(text.slice(at))
      if (head) {
        const start = at + head[0].length
        const tail = /^(?:[^\s;|&"'`]|\\.)*/.exec(text.slice(start))[0]
        if (qualified && credentialName(head[1]) && tail && !/[`$#()[\]{}]/.test(tail)) yield { name: head[1], value: tail }
        // Prefix env assignments may be followed by another assignment/command.
        at = start + tail.length; boundary = true; if (at === start) at++; continue
      }
    }
    if (!/\s/.test(char)) boundary = false
    at++
  }
}
const firstSourceStatement = value => sourceStatements(value)[0].value.trimStart().trimEnd()

const sourceExpression = (name, value, object = false) => {
  value = firstSourceStatement(value)
  if (/=>[ \t]*["']|lambda[ \t]*:[ \t]*["']/.test(value)) return false
  return value === '_' + name ||
    /^(?:None|True|False|null|undefined|true|false);?$/.test(value) ||
    (/^(?:[+-]?(?:0x[\da-f]+|0b[01]+|0o[0-7]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d[\d_]*)?n?));?$/i.test(value) && value.replace(/^[+-]?0[xbo]/i, '').replace(/^[+-]?0x/i.test(value) ? /[^\da-f]/gi : /\D/g, '').length <= 6) ||
    /^[a-z_$][\w$]*(?:(?:\?\.|\.)[a-z_$][\w$]*|(?:\?\.)?\[[^\r\n[\]]+\])+;?$/i.test(value) ||
    /^(?:[!~+-][ \t]*|not[ \t]+)[a-z_$][\w$]*;?$/i.test(value) ||
    (object && /^\(*[ \t\r\n]*\{/.test(value)) || delimitedExpression(value) ||
    /^(?:typeof|delete|yield|new)[ \t]+|^lambda[ \t]*:|^(?:\([^)]*\)|[a-z_$][\w$]*)[ \t]*=>/i.test(value) ||
    /^(?:\([a-z_$][\w$ \t*]*\)[a-z_$][\w$]*\(.*\)|\*[a-z_$][\w$]*|<[a-z_$][\w$]*>[a-z_$][\w$]*|[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)*!);?$/i.test(value) ||
    /^(?:f|rf|fr)(["'])[^{}]*\{[^{}]+\}.*\1;?$/i.test(value) ||
    /^[a-z_$][\w$]*(?:[+*^&|/%-][a-z_$][\w$]*)+;$/i.test(value) ||
    /^[a-z_$][\w$]*;$/i.test(value) ||
    (/^(?:(?:await|new)[ \t]+)?[a-z_$][\w$]*(?:(?:\?\.|\.)[a-z_$][\w$]*)*[ \t]*\(/i.test(value) && /\)(?:\.[a-z_$][\w$]*)*;?$/i.test(value)) ||
    /[ \t](?:[+*/%^&|?:-]|&&|\|\||\?\?|={2,3}|!={1,2}|[<>]=?|[<>]{2,3}|\*\*|or|and|is|in|if|else)[ \t]/.test(value)
}

// Template/triple-quoted payloads are inspected without treating the whole
// wrapper as either public code or private data.
// Walk delimiters without evaluating code or recursively scanning substrings.
// Ordinary quoted delimiters outside a container must not open a fake block.
function * embeddedRegions (text, literalEnd, includeIncomplete = false) {
  for (let index = 0; index < text.length;) {
    const quote = text[index]
    if (quote === '\\') { index += 2; continue }
    if (quote !== '"' && quote !== "'" && quote !== '`') { index++; continue }
    const delimiter = quote !== '`' && text.startsWith(quote.repeat(3), index) ? quote.repeat(3) : quote
    if (delimiter.length === 1 && quote !== '`') {
      const end = literalEnd(index)
      index = end < 0 ? index + 1 : end + 1
      continue
    }
    let end = index + delimiter.length
    while ((end = text.indexOf(delimiter, end)) >= 0) {
      let slashes = 0
      for (let before = end - 1; before >= 0 && text[before] === '\\'; before--) slashes++
      if (slashes % 2 === 0) break
      end += delimiter.length
    }
    if (end < 0) {
      if (includeIncomplete) { yield { incomplete: true }; return }
      index += delimiter.length; continue
    }
    yield { start: index, end: end + delimiter.length, payload: text.slice(index + delimiter.length, end), interpolated: quote !== '`' && /(?:^|[^\w])(?:f|rf|fr)$/i.test(text.slice(Math.max(0, index - 3), index)) }
    index = end + delimiter.length
  }
}

const withoutEmbeddedRegions = (text, regions) => {
  const parts = []; let last = 0
  for (const region of regions) { parts.push(text.slice(last, region.start), '\n'); last = region.end }
  return parts.join('') + text.slice(last)
}

const hasEmbeddedEnvironment = (regions, dataFile) => {
  for (const { payload, interpolated } of regions) {
    // The outer backtick can hide an inline fallback from the whole-file
    // quote walker. Check each disjoint payload before exempting expressions;
    // a public call followed by ||/??/or 'literal' is still a credential.
    const payloadLiteralEnd = quoteEndLookup(payload)
    if (hasCredentialFallback(payload, false, payloadLiteralEnd) || hasCredentialFallback(payload, true, payloadLiteralEnd)) return true
    let objects
    for (const match of payload.matchAll(/(?:^|\n)[ \t]*(?:export[ \t]+)?([a-z_][\w]*)[ \t]*=(?!=)[ \t]*([^\r\n]*)/gi)) {
      if (!credentialName(match[1])) continue
      let value = stripComment(match[2])
      const quoted = /^(["'])(.*)\1$/.exec(value)
      if (quoted) value = decodeLiteral(quoted[2])
      else if (/^["'`$#;]/.test(value)) continue
      else if (!dataFile && !/^export[ \t]/i.test(match[0].trimStart()) && sourceExpression(match[1], value, /^\(*[ \t\r\n]*\{/.test(value) && (objects ||= publicObjects(payload)).has(match.index + match[0].indexOf('{')))) continue
      if (interpolated && /\{[^{}]*\}/.test(value)) continue
      if (!publicCredentialHash(match[1], value) && sensitiveValue(value, match[1])) return true
    }
  }
  return false
}

const hasCredentialFallback = (text, skipComments, literalEnd, sourceMarketDefaults = false) => {
  const heads = ASSIGNMENT_NAME + '[^\\S\\r\\n]*' + ASSIGNMENT_OPERATOR
  const fallback = "(?:\\|\\||\\?\\?|\\bor\\b)[ \\t\\r\\n]*([\"'\\x60])"
  const quoted = "([\"'\\x60])"
  // No universal language lexer can classify every Markdown glob, URL, regex
  // and comment. The raw pass NEVER hides text behind slash-like syntax; the
  // trivia-aware pass additionally preserves owners across genuine comments.
  // A positive result from either is retained, including literals in comments.
  const comments = skipComments ? '|\\/\\*|\\/\\/' : ''
  const tokens = new RegExp(heads + '|' + fallback + '|' + quoted + comments + '|[;,{}()[\\]\\r\\n]', 'gi')
  let fallbackOwner = ''
  let depth = 0
  let ownerDepth = 0
  let assignmentEnd = 0
  const owners = []
  const credentialOffsets = []
  if (skipComments) {
    for (const head of text.matchAll(new RegExp(heads, 'gi'))) {
      if (credentialName(decodeLiteral(head[1] || head[2]))) credentialOffsets.push(head.index)
    }
  }
  // CR and LF are both line endings. Do not copy/trim the entire prefix for
  // unrelated incomplete quotes; that made CR-only documents quadratic.
  const lineBoundary = /[\r\n]/g
  let credentialIndex = 0
  let blockClose = -1
  let lineClose = -1
  let token
  while ((token = tokens.exec(text))) {
    if (skipComments && (token[0] === '/*' || token[0] === '//')) {
      // A glob/regex may look like one huge block comment. Even genuine
      // comments are not a privacy exemption: inspect any credential owner
      // inside them, retaining line-comment trivia between its key and value.
      const block = token[0] === '/*'
      if (block && blockClose < token.index) {
        blockClose = text.indexOf('*/', token.index + 2)
        if (blockClose < 0) blockClose = text.length
      }
      if (!block && lineClose < token.index) {
        lineClose = text.indexOf('\n', token.index + 2)
        if (lineClose < 0) lineClose = text.length
      }
      const close = block ? blockClose : lineClose
      const end = Math.min(text.length, close + (block ? 2 : 0))
      while (credentialIndex < credentialOffsets.length && credentialOffsets[credentialIndex] < token.index) credentialIndex++
      if (credentialOffsets[credentialIndex] < end) continue
      tokens.lastIndex = end
      if (!text.slice(assignmentEnd, token.index).trimStart().trimEnd()) assignmentEnd = end
      continue
    }
    if (token[1] || token[2]) {
      fallbackOwner = decodeLiteral(token[1] || token[2])
      ownerDepth = depth
      assignmentEnd = token.index + token[0].length
    } else if (token[3] || token[4]) {
      const start = tokens.lastIndex - 1
      const end = literalEnd(start)
      if (end >= 0) {
        tokens.lastIndex = end + 1
        const value = decodeLiteral(text.slice(start + 1, end))
        // UI fallbacks also occur in commented-out rendering code. The dash
        // belongs to a display field, never to a service-token owner.
        if (sourceMarketDefaults && /^-{1,2}$/.test(value) && /^(?:(?:loan|reward|collateral|borrow|supply)_?)?token$/i.test(fallbackOwner)) continue
        if (token[3] && literalCredentialName(fallbackOwner) && !publicCredentialHash(fallbackOwner, value) && sensitiveValue(value, fallbackOwner)) return true
      } else {
        // An incomplete edit is not permission to disclose a credential. Do
        // not apply a single-line rule to valid multiline code containers.
        const ownsCredential = literalCredentialName(fallbackOwner)
        const direct = ownsCredential && token[4] && !text.slice(assignmentEnd, start).trimStart().trimEnd()
        const quote = text[start]
        if (ownsCredential && (token[3] || direct) && quote !== '`' && !text.startsWith(quote.repeat(3), start)) {
          lineBoundary.lastIndex = start + 1
          const endLine = lineBoundary.exec(text)?.index ?? -1
          const value = decodeLiteral(text.slice(start + 1, endLine < 0 ? text.length : endLine).trimEnd())
          if (!/^\$[({]/.test(value) && !/\s/.test(value) && (token[3] || !publicLabel(value)) && !publicCredentialHash(fallbackOwner, value) && sensitiveValue(value, fallbackOwner)) return true
        }
        if (token[3]) tokens.lastIndex = token.index + 1
      }
    } else {
      const symbol = token[0]
      if ('({['.includes(symbol)) {
        owners.push({ fallbackOwner, ownerDepth, assignmentEnd })
        depth++
      } else if (')}]'.includes(symbol)) {
        depth = Math.max(0, depth - 1)
        const owner = owners.pop()
        fallbackOwner = owner?.fallbackOwner || ''
        ownerDepth = owner?.ownerDepth || 0
        assignmentEnd = owner?.assignmentEnd || 0
      } else if (symbol === ';' || (symbol === ',' && depth <= ownerDepth)) fallbackOwner = ''
      else if (fallbackOwner && /^[\r\n]$/.test(symbol) && depth <= ownerDepth) {
        if (!text.slice(assignmentEnd, token.index).trimStart().trimEnd()) assignmentEnd = Math.max(assignmentEnd, token.index + 1)
        else {
          const continuation = continuationAfter(text, token.index + 1)
          if (continuation !== null) assignmentEnd = continuation
          else fallbackOwner = ''
        }
      }
    }
  }
  return false
}

// Check bounded English BIP-39 candidates, not arbitrary twelve-word prose.
// Walk text fragments without executing/parsing the surrounding source. This
// also covers Markdown headings, Vue templates and exported string literals.
let recoveryWords, recoveryReference
const hasRecoveryPhrase = text => {
  if (!recoveryWords) {
    const dictionary = []
    for (let index = 0; index < 2048; index++) dictionary.push(wordlists.en.getWord(index))
    recoveryWords = new Set(dictionary)
    recoveryReference = new RegExp('\\b' + dictionary.join('\\s+') + '\\b', 'gi')
  }
  // Only the complete ordered public dictionary is a reference. Keep a
  // separator where it stood; other credential checks still see the original.
  text = text.replace(recoveryReference, '.')
  const words = []
  // One bounded window, local to this scan. Repeating an unchanged window
  // cannot change any suffix checksum; new words must still be checked.
  let checked
  let end = 0
  const tokens = /[a-z]+/gi
  let match
  while ((match = tokens.exec(text))) {
    // Keep common list/array/table layouts, but never discard prose words,
    // bare numbers or sentence punctuation to fabricate a recovery phrase.
    if (!/^[\s,，"'“”‘’[\]()|]*(?:(?:\s|[|(])\d+[ \t]*[.)|][\s,，"'“”‘’[\]()|]*)?$/.test(text.slice(end, match.index))) words.length = 0
    end = match.index + match[0].length
    const word = match[0].toLowerCase()
    if (!recoveryWords.has(word)) { words.length = 0; continue }
    words.push(word)
    if (words.length > 24) words.shift()
    const candidate = words.join(' ')
    if (candidate === checked) continue
    checked = candidate
    for (let size = 12; size <= words.length; size += 3) {
      // Ganache's published deterministic twelve-word fixture is public; a
      // longer valid phrase containing it is not granted the same exception.
      const phrase = words.slice(-size).join(' ')
      if (phrase !== 'myth like bonus scare over problem client lizard pioneer submit female collect' && utils.isValidMnemonic(phrase)) return true
    }
  }
  return false
}

// Tokenize disjoint base64url/dot runs once. A regex starting at every '-eyJ'
// prefix can rescan a megabyte suffix quadratically when no dots follow.
const hasJwtToken = text => {
  for (const token of text.matchAll(/[\w.-]+/g)) {
    if (!token[0].includes('eyJ')) continue
    const parts = token[0].split('.')
    for (let index = 0; index + 2 < parts.length; index++) {
      if (parts[index + 1].startsWith('eyJ') && parts[index + 1].length > 3 && parts[index + 2] && /(?:^|-)eyJ[\w-]+$/.test(parts[index])) return true
    }
  }
  return false
}

// Count nested assignment heads for every parenthesized span in one pass.
// An inner parameter/type/property head cannot discard the outer credential
// owner. Quoted parentheses do not change nesting, and a following statement
// cannot be mistaken for a default inside an already-closed expression.
const parenthesisAssignments = (text, heads) => {
  const counts = new Map(); const stack = []; const literalEnd = quoteEndLookup(text)
  let cursor = 0; let assignments = 0
  for (let index = 0; index < text.length; index++) {
    while (cursor < heads.length && heads[cursor].index <= index) {
      if (heads[cursor++][0].trimEnd().endsWith('=')) assignments++
    }
    const char = text[index]
    if ('"\'`'.includes(char)) {
      const end = literalEnd(index)
      if (end >= 0) {
        while (cursor < heads.length && heads[cursor].index <= end) cursor++
        index = end
        continue
      }
    }
    if (char === '(') stack.push({ index, assignments })
    else if (char === ')') {
      const open = stack.pop()
      if (open) counts.set(open.index, assignments - open.assignments)
    }
  }
  for (const open of stack) counts.set(open.index, assignments - open.assignments)
  return counts
}

// Positions from the YAML parser let us hide only a complete reference at a
// password key. The original text is still scanned for independent key/URL
// evidence, and is the only representation ever returned to the caller.
// CloudFormation also uses local tags on unrelated siblings, e.g. !Sub and
// !Join. No constructor evaluates these tags. Only an exact !Ref scalar can
// establish a password reference below.
const passwordReferenceSchema = DEFAULT_SCHEMA.extend(['scalar', 'sequence', 'mapping'].map(kind => new Type('!', { kind, multi: true })))
const cloudRef = Symbol('CloudFormation intrinsic')
const cloudEnvironmentSchema = DEFAULT_SCHEMA.extend(['scalar', 'sequence', 'mapping'].map(kind =>
  new Type('!', { kind, multi: true, construct: (data, tag) => ({ [cloudRef]: tag, data }) })))
const secureParameterLocator = /^\{\{resolve:ssm-secure:[a-zA-Z0-9_./-]+(?::\d+)?\}\}$/
// A scalar Sub without substitutions evaluates to its input. Leave composed
// values and substitution maps opaque so they retain the normal review path.
function cloudStaticSub (value) {
  if (!value || typeof value !== 'object') return value
  if (value[cloudRef] !== '!Sub' && !(Object.hasOwn(value, 'Fn::Sub') && Object.keys(value).length === 1)) return value
  const data = value[cloudRef] === '!Sub' ? value.data : value['Fn::Sub']
  return typeof data === 'string' && !data.includes('${') ? data : value
}
function cloudEnvironmentName (value) {
  if (value?.[cloudRef] === '!Ref') return value.data
  if (value && typeof value === 'object' && Object.hasOwn(value, 'Ref') && Object.keys(value).length === 1 && typeof value.Ref === 'string') return value.Ref
  return cloudStaticSub(value)
}
// Extract concrete literal tails or substitution-map scalars embedded inside a
// CloudFormation !Sub / Fn::Sub so they are excluded from exports, not only reviewed.
function cloudSubLiterals (value) {
  if (!value || typeof value !== 'object') return []
  if (value[cloudRef] !== '!Sub' && !(Object.hasOwn(value, 'Fn::Sub') && Object.keys(value).length === 1)) return []
  const data = value[cloudRef] === '!Sub' ? value.data : value['Fn::Sub']
  const out = []
  if (typeof data === 'string') {
    const substituted = data.replace(/\$\{[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9.]*)?\}/g, 'placeholder')
    if (cloudSecretLocator.test(substituted) || secureParameterLocator.test(substituted)) return out
    const literal = data.replace(/\$\{[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9.]*)?\}/g, '').trimStart().trimEnd()
    if (literal && !/^[-_:/.,]+$/.test(literal)) out.push(literal)
  } else if (Array.isArray(data) && data.length === 2 && data[1] && typeof data[1] === 'object' && !Array.isArray(data[1])) {
    for (const raw of Object.values(data[1])) {
      if (cloudEnvironmentLookup(raw)) continue
      const resolved = cloudStaticSub(raw)
      if (typeof resolved === 'string') out.push(resolved)
    }
  }
  return out
}
const cloudEnvironmentLookup = value => {
  if (typeof value === 'string') return secureParameterLocator.test(value) || cloudSecretLocator.test(value)
  if (!value || typeof value !== 'object') return false
  const tag = value[cloudRef]
  // Accept a single intrinsic, not an object with a concrete sibling.
  const keys = tag ? null : Object.keys(value)
  const key = tag || (keys.length === 1 && keys[0])
  if (!key) return false
  const data = tag ? value.data : value[key]
  if (key === '!Sub' || key === 'Fn::Sub') return typeof data === 'string' && /^\$\{[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9.]*)?\}$/.test(data)
  if (key === '!Ref' || key === 'Ref') return typeof data === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(data)
  if (key === '!ImportValue' || key === 'Fn::ImportValue') return typeof data === 'string' && /^[A-Za-z0-9][\w.:/-]*$/.test(data)
  if (key === '!GetAtt' || key === 'Fn::GetAtt') {
    const parts = key === '!GetAtt' && typeof data === 'string' ? data.split('.') : data
    return Array.isArray(parts) && (key === '!GetAtt' ? parts.length >= 2 : parts.length === 2) &&
      typeof parts[0] === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(parts[0]) &&
      parts.slice(1).every(name => typeof name === 'string' && /^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*$/.test(name))
  }
  return false
}
const ansibleVariableFile = /(?:^|\/)(?:ansible|group_vars|host_vars|roles|playbooks?|inventor(?:y|ies))(?:[./]|$)/i
const onePasswordLocator = /^op:\/\/[\w.%-]+\/[\w.%-]+\/(?:[\w.%-]+\/)?[\w.%-]+$/
const cloudSecretLocator = /^\{\{resolve:secretsmanager:(?:arn:aws(?:-[a-z]+)*:secretsmanager:[a-z0-9-]+:\d{12}:secret:)?[\w./+=@-]+(?::SecretString(?::[\w./+=@-]*){0,3})?\}\}$/
const helmfileReference = value => {
  // vals can also carry actual login options in its query. A path, field
  // selector and optional version contain no credential; don't exempt an
  // arbitrary Vault URI with userinfo, a token or a secret_id argument.
  if (/^ref\+vault:\/\/[\w.-]+(?:\/[\w.-]+)+(?:\?version=\d+)?(?:#\/?[\w.-]+(?:\/[\w.-]+)*)?$/.test(value)) return true
  if (!value.startsWith('{{') || !value.endsWith('}}') || value.includes('$')) return false
  if (/^\{\{-?[ \t]*\.(?:Values|Environment\.Values|StateValues)\./.test(value)) return manifestReference(value)
  const [source, ...filters] = helmActionBody(value).split('|').map(part => part.trimStart().trimEnd())
  return /^(?:requiredEnv|env)[ \t]+(?:"[A-Za-z_]\w*"|\x60[A-Za-z_]\w*\x60)$/.test(source) &&
    filters.every(filter => /^(?:quote|squote|b64enc|trim|toString)$/.test(filter))
}
const publicSecretSelector = ref => ref && typeof ref.name === 'string' && /^[a-z0-9][a-z0-9.-]*$/.test(ref.name) &&
  typeof ref.key === 'string' && /^[\w.-]+$/.test(ref.key) && Object.keys(ref).every(key => key === 'name' || key === 'key' || (key === 'optional' && typeof ref.optional === 'boolean'))
const selectorConfigView = content => {
  // The outer document may be a Helm template. A self-contained valueFrom /
  // secretKeyRef pair can still be checked without removing template lines.
  // Rename only the validated key so every character of its value is scanned.
  return content.replace(/^([ \t]*)(valueFrom:[ \t]*(?:#[^\r\n]*)?\r?\n)([ \t]+)secretKeyRef(:[ \t]*(\{[^\r\n]*))/gm, (line, indent, owner, fieldIndent, field, raw) => {
    if (fieldIndent.length <= indent.length || raw.length > 2048) return line
    try {
      if (publicSecretSelector(loadAll(raw)[0])) return indent + owner + fieldIndent + 'referenceSelector' + field
    } catch (_) {}
    return line
  })
}
const passwordConfigView = (content, path) => {
  if (typeof content === 'string' && /(?:\.ini|(?:^|\/)hosts)$/i.test(path)) return inventoryReferenceView(content)
  if (typeof content === 'string' && /\.ya?ml\.gotmpl$/i.test(path) && (content.includes('{{') || content.includes('ref+vault://'))) {
    const lines = content.split('\n')
    let nextIndent = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]; const indent = line.search(/\S/)
      if (indent < 0 || line[indent] === '#') continue
      // A whole Helmfile lookup is public. A continuation, computed
      // helper, variable binding, default literal or concatenation is not.
      const field = nextIndent <= indent && /^((?:-[ \t]+)?)(["']?)([\w.-]+)\2([ \t]*:[ \t]*)(["']?)(\{\{[^{}\r\n]*\}\}|ref\+vault:\/\/[^\s"'{}]+)\5(?:[ \t]+#[^\r\n]*)?$/.exec(line.slice(indent).trimEnd())
      if (field && (literalCredentialName(field[3]) || literalCredentialName(field[3].slice(field[3].lastIndexOf('.') + 1))) && helmfileReference(field[6])) {
        const start = indent + field[1].length + field[2].length
        lines[i] = line.slice(0, start) + 'publicHelmLookup' + line.slice(start + field[3].length)
      }
      nextIndent = indent
    }
    content = lines.join('\n')
  }
  content = publicConfigFields(content, path, passwordReferenceSchema, literalCredentialName, value => onePasswordLocator.test(value) || cloudSecretLocator.test(value))
  if (typeof content !== 'string' || !/\.ya?ml$/i.test(path)) return content
  if (content.includes('secretKeyRef')) content = selectorConfigView(content)
  const secureEnvironment = content.includes('{{resolve:ssm-secure:') && /\bEnvironment["']?[ \t]*:/.test(content)
  if (!secureEnvironment && (!/password/i.test(content) || !/\{\{|op:\/\/|!Ref|\bnull\b|~/i.test(content))) return content
  const ansible = ansibleVariableFile.test(path) || /^[ \t]*(?:-[ \t]+)?(?:hosts|ansible\.builtin\.\w+)\s*:/m.test(content)
  const stack = []
  const replacements = []
  let previousKeyEnd = -1; let previousKey = ''
  try {
    loadAll(content, {
      schema: passwordReferenceSchema,
      listener (event, state) {
        if (event === 'open') {
          // A YAML mapping supplies a colon between its key and value nodes.
          const owned = previousKeyEnd >= 0 && /^[ \t]*:[ \t]*$/.test(content.slice(previousKeyEnd, state.position)) && previousKey
          stack.push({ start: state.position, owned })
          previousKeyEnd = -1
          return
        }
        const { start, owned } = stack.pop()
        previousKey = state.kind === 'scalar' && typeof state.result === 'string' && state.result.length <= 100 ? state.result : ''
        previousKeyEnd = primaryPasswordName(previousKey) || (secureEnvironment && previousKey === 'Value') ? state.position : -1
        if (!owned || state.position - start > 2048) return
        const node = content.slice(start, state.position)
        const raw = node.trimStart().trimEnd()
        if (!raw || /[\r\n]/.test(raw)) return
        let reference = state.tag === 'tag:yaml.org,2002:null' && /^(?:null|~)$/i.test(raw)
        if (state.tag === '!Ref') reference = /^!Ref[ \t]+[A-Za-z][A-Za-z0-9]*$/.test(raw)
        // Keep aliases, block scalars, explicitly typed strings and template
        // expressions with filters, defaults or appended text under review.
        const quoted = raw.length >= 2 && (raw[0] === '"' || raw[0] === "'") && raw.at(-1) === raw[0]
        const value = quoted ? raw.slice(1, -1) : raw
        // A parameter named '/db/password:2' is a versioned AWS locator,
        // not an embedded assignment of the number 2. Only a complete YAML
        // Value scalar may mask that syntax; neighboring fields still scan.
        if (owned === 'Value') reference = state.kind === 'scalar' && secureParameterLocator.test(value)
        else if (cloudSecretLocator.test(value) || onePasswordLocator.test(value)) reference = true
        if (ansible && owned !== 'Value') {
          const lookup = /^\{\{[ \t]*([A-Za-z_]\w*)(?:\.[A-Za-z_]\w*)*[ \t]*\}\}$/.exec(value)
          if (lookup && !/^(?:[Tt]rue|[Ff]alse|[Nn]one)$/.test(lookup[1])) reference = true
        }
        if (reference) {
          const from = start + node.length - node.trimStart().length
          replacements.push({ start: from, end: from + raw.length })
        }
      }
    })
  } catch (_) { return content }
  if (!replacements.length) return content
  const chunks = []
  let offset = 0
  for (const range of replacements) {
    chunks.push(content.slice(offset, range.start), '""')
    offset = range.end
  }
  return chunks.join('') + content.slice(offset)
}

// Review ambiguity in data/examples, not ordinary source references. Template
// payloads inside source files still need the same explicit per-file consent.
export const hasAmbiguousCredentialExpression = (content, { sourcePath: path = '' } = {}) => {
  const environment = environmentAssignments(content, path)
  if (environment.review || (environment.text && hasAmbiguousCredentialExpression(environment.text, { sourcePath: '.env' }))) return true
  if (hasURLCredential(typeof content === 'string' ? decodeLiteral(content) : content, credentialName, placeholderValue)) return true
  content = publicIniFields(content, path, literalCredentialName)
  const shell = prepareShellContent(passwordConfigView(content, path), path, literalCredentialName, sensitiveValue)
  if (shell.review) return true
  const text = scanText(shell.text)
  const embedded = [...embeddedRegions(text, quoteEndLookup(text), true)]
  if (embedded.some(region => region.incomplete)) return true
  // One value span only: overlapping greedy spans around whitespace make
  // complete long strings backtrack quadratically before the closing quote.
  for (const match of text.matchAll(new RegExp(ASSIGNMENT_NAME + '\\s*' + ASSIGNMENT_OPERATOR + '[ \\t]*["\']([^"\'\\r\\n]*)$', 'gim'))) {
    if (credentialName(decodeLiteral(match[1] || match[2])) && /[ \t]/.test(match[3])) return true
  }
  const regions = isSourcePath(path) && !dataPath(path) ? embedded : [{ payload: withoutEmbeddedRegions(text, embedded) }, ...embedded]
  const members = new RegExp(ASSIGNMENT_NAME + '\\s*' + ASSIGNMENT_OPERATOR + String.raw`[ \t]*([a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+|[!~+-][ \t]*[a-z_$][\w$]*|[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)*!|[a-z_$][\w$]*(?=;))(?=[ \t]*(?:[#;}\],\r\n'"\x60]|$))`, 'gi')
  const values = new RegExp(ASSIGNMENT_NAME + '\\s*' + ASSIGNMENT_OPERATOR.replace('(?!=)', '(?![=>])') + '[ \\t]*', 'gi')
  let unsafeBindings
  for (const { payload } of regions) {
    for (const { name, value } of commandAssignments(payload)) {
      if (!publicCredentialHash(name, value) && sensitiveValue(value, name) && !sourceExpression(name, value)) return true
    }
    let boundReferences
    for (const match of payload.matchAll(members)) {
      const name = decodeLiteral(match[1] || match[2])
      if (match[3] === '_' + name || /^(?:None|True|False|null|undefined|true|false)$/.test(match[3])) continue
      if (credentialName(name) && !/^(?:process\.env|import\.meta\.env)\./.test(match[3])) {
        const position = match.index + match[0].lastIndexOf(match[3])
        if (/^[a-z_$][\w$]*$/i.test(match[3]) && (unsafeBindings ??= fileHasBindingEffects(text, path, embedded))) return true
        if (/^[a-z_$][\w$]*$/i.test(match[3]) && (boundReferences ||= boundReferencesIn(payload, path)).has(position)) continue
        return true
      }
    }
    // Partition at every assignment head, including non-credential heads.
    // Consuming a whole line would miss a later password assignment; repeatedly
    // scanning its entire suffix would make many heads quadratic.
    let objects
    // A safe first expression must not hide later opaque credential data.
    // This is only the tail of an actual credential assignment, not a generic
    // comment/regex splitter across every line in a document.
    for (const line of payload.matchAll(/(?:^|\n)[ \t]*(?:export[ \t]+)?([a-z_][\w]*)[ \t]*=(?!=)[ \t]*([^\r\n]*)/gi)) {
      if (!credentialName(line[1])) continue
      for (const part of sourceStatements(line[2]).slice(1)) {
        const next = /^[ \t]*(?:export[ \t]+)?([a-z_][\w]*)[ \t]*=(?!=)[ \t]*([\s\S]*)$/i.exec(part.value)
        if (!next || !credentialName(next[1])) continue
        const value = stripComment(next[2]).replace(/;$/, '').trimStart().trimEnd()
        const literal = /^(["'])(.*)\1$/.exec(value)
        if (!sensitiveValue(literal ? decodeLiteral(literal[2]) : value) || publicCredentialHash(next[1], value) || (literal && publicLabel(decodeLiteral(literal[2])))) continue
        if (!sourceExpression(next[1], stripComment(next[2]))) return true
      }
    }
    const heads = [...payload.matchAll(values)].filter(match => (match[1] || match[2]) !== 'lambda')
    const nestedAssignments = parenthesisAssignments(payload, heads)
    for (let index = 0; index < heads.length; index++) {
      const match = heads[index]
      if (!credentialName(decodeLiteral(match[1] || match[2]))) continue
      const raw = payload.slice(match.index + match[0].length, heads[index + 1]?.index ?? payload.length)
      const segment = raw.trimStart()
      const start = match.index + match[0].length + raw.length - segment.length
      if (segment.startsWith('(') && nestedAssignments.get(start) > 0) return true
      const object = /^\(*[ \t\r\n]*\{/.exec(segment)
      // A valid Kubernetes SecretKeySelector contains reference metadata,
      // not the secret itself. Literal/arbitrary secretKeyRef values retain
      // the normal checks; source-language objects do not get this exception.
      if (object && /\.(?:ya?ml|json)$/i.test(path) && decodeLiteral(match[1] || match[2]) === 'secretKeyRef') {
        const end = (objects ||= publicObjects(payload)).get(start)?.end
        if (end !== undefined) {
          try {
            const ref = loadAll(payload.slice(start, end + 1))[0]
            if (publicSecretSelector(ref)) continue
          } catch (_) {}
        }
      }
      if (object && (objects ||= publicObjects(payload)).get(start + object[0].lastIndexOf('{'))?.quoted) return true
      const value = stripComment(segment.split(/[\n;]/, 1)[0])
      const number = /^[+-]?(?:0x[\da-f]+|0b[01]+|0o[0-7]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d[\d_]*)?n?)(?=$|[\s;,\]}'"`])/i.exec(value)
      // Length never establishes that a credential-shaped numeric value is
      // public. Longer/harder matches may still be blocked by the literal scan.
      if (number && !publicPasswordFlag(decodeLiteral(match[1] || match[2]), number[0]) && !(secondaryPasswordName(decodeLiteral(match[1] || match[2])) && passwordMetadataValue(decodeLiteral(match[1] || match[2]), number[0])) && !/^(?:0|-1|0x0)$/i.test(number[0])) return true
      if (/^(?:(?:new|typeof|delete|yield|not)\s+[a-z_$][\w$]*|\*\s*[a-z_$][\w$]*)[ \t]*(?=$|[;}'"`])/i.test(value)) return true
      if (/\bif\b/.test(value) !== /\belse\b/.test(value)) return true
      const fn = /=>|\blambda\s*:/.exec(value)
      if (fn) {
        const body = value.slice(fn.index + fn[0].length).trimStart().trimEnd()
        if (!body || /["'`{\[]/.test(body) || /\(\s*$/.test(body)) return true
      }
    }
  }
  return false
}

export const hasCredentialLiteral = (content, { includeBareHex = true, sourcePath = '' } = {}) => {
  const environment = environmentAssignments(content, sourcePath)
  if (environment.text && hasCredentialLiteral(environment.text, { sourcePath: '.env', includeBareHex: false })) return true
  // Only the actual TronBox configuration entry point gets the public scalar
  // used by our development template. DApp credentials do not get this exception.
  const tronboxConfig = /(?:^|\/)tronbox-config\.js$/i.test(sourcePath)
  // Path classification is scan-wide, not work to repeat for every assignment.
  const dataFile = dataPath(sourcePath)
  const credentialData = dataFile || (!isSourcePath(sourcePath) && /(?:^|[/.])env(?:\.|$)/i.test(sourcePath))
  const documentation = documentationPath(sourcePath)
  // Generated preview HTML embeds JSON-escaped application text. Inspect that
  // representation too, without evaluating any code or expanding recursively.
  const raw = scanText(content)
  if (hasRecoveryPhrase(raw)) return true
  if (/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\bsk-[a-z0-9_-]{16,}/i.test(raw)) return true
  content = publicIniFields(content, sourcePath, literalCredentialName)
  if (hasFormatCredential(content, sourcePath, literalCredentialName, sensitiveValue)) return true
  if (knownTokenLiteral(raw) || npmRegistryCredential(raw)) return true
  // Base64url JWT segments are also legal member identifiers; recognize the
  // token before any source-expression exemption, in code and data alike.
  if (hasJwtToken(raw)) return true
  for (const match of raw.matchAll(/\bBearer\s+([a-z0-9._~+/-]{12,})/gi)) {
    // In block YAML the next line can be the OpenAPI field name, not an
    // authorization value. Keep checking its value and every other match.
    if (/\.ya?ml$/i.test(sourcePath) && match[1] === 'bearerFormat' && /\n/.test(match[0]) &&
        /^[ \t]*scheme:[ \t]*$/i.test(raw.slice(raw.lastIndexOf('\n', match.index - 1) + 1, match.index)) &&
        /^:[ \t]*JWT[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/i.test(raw.slice(match.index + match[0].length))) continue
    if (!placeholderValue(match[1])) return true
  }
  // Whole-reference masking is never allowed to erase raw secret evidence.
  const text = scanText(prepareShellContent(passwordConfigView(content, sourcePath), sourcePath, literalCredentialName, sensitiveValue).text)
  if (!includeBareHex && !/[=:(]/.test(text)) return false
  let match
  const assignments = new RegExp('(?=(?:^|[^\\w$])' + ASSIGNMENT_NAME + '\\s*(' + ASSIGNMENT_OPERATOR + ")\\s*([\"'\\x60])((?:\\\\[^\\r\\n]|(?!\\4)[^\\\\\\r\\n])*)\\4)", 'gi')
  for (const match of text.matchAll(assignments)) {
    const name = decodeLiteral(match[1] || match[2])
    const value = decodeLiteral(match[5])
    // A small set of recognizable UI labels is public prose. Actual setter
    // arguments remain credential sinks, including setPassword('Password').
    const localizationLabel = !credentialData && !compoundPasswordCredential(name) && (publicLabel(value) || publicPasswordLabel(name, value) || publicPasswordRoute(name, value) || publicPasswordMessage(name, value))
    const schemaType = match[3] === ':' && /^(?:boolean|string|number)$/.test(value) && /^wrapPrivateKey$/i.test(name)
    const developmentKey = publicDevelopmentKey(tronboxConfig, name, value)
    if (!developmentKey && !localizationLabel && !schemaType && !publicCredentialHash(name, value) && (literalCredentialName(name) || (/^seed$/i.test(name) && MNEMONIC_SHAPE.test(value.trimStart().trimEnd()))) && sensitiveValue(value, name)) return true
  }
  // In source languages an unquoted 0x value is otherwise classified as an
  // expression. Credential context must still reject a full private-key value;
  // unrelated bytes32/role/transaction constants remain ordinary source.
  const numericAssignments = new RegExp(ASSIGNMENT_NAME + '\\s*' + ASSIGNMENT_OPERATOR + '\\s*[\"\'\\x60]?((?:0x)?[a-f0-9]{64})(?![\\w])', 'gi')
  while ((match = numericAssignments.exec(text))) {
    const field = decodeLiteral(match[1] || match[2])
    if (literalCredentialName(field) && !publicCredentialHash(field, match[3]) && !publicDevelopmentKey(tronboxConfig, field, match[3]) && sensitiveValue(match[3], field)) return true
  }
  if (dataFile) {
    for (const entry of text.matchAll(/(?:^|\n)[ \t]*(?:-[ \t]+)?(?:export[ \t]+)?(?:(["'])([a-z_][\w.-]*)\1|([a-z_][\w.-]*))[ \t]*(?:[:?+!]?=(?!=)|:)[ \t]*([^\r\n]*)/gi)) {
      const name = entry[2] || entry[3]
      const raw = entry[4].trimStart().trimEnd()
      const quoted = /^(["'])(.*)\1(?:\s*[#;].*)?$/.exec(raw)
      if (!quoted && /^"\$[({]/.test(raw)) continue
      const value = quoted ? decodeLiteral(quoted[2]) : stripComment(raw)
      // Property-file namespaces identify a field, not a source member value.
      const field = name.slice(name.lastIndexOf('.') + 1)
      if (literalCredentialName(field) && (quoted || !/^[`$#;]/.test(value)) && !publicCredentialHash(field, value) && sensitiveValue(value, field)) return true
    }
  }
  const literalEnd = quoteEndLookup(text)
  const regions = [...embeddedRegions(text, literalEnd)]
  // Plain documentation is data, while its disjoint code containers use the
  // expression policy below. Do not grant prose the numeric code exemption.
  const plain = documentation ? withoutEmbeddedRegions(text, regions) : text
  const codeLines = indentedCodeLines(plain, sourcePath)
  let plainObjects
  // Shell/env assignments may be unquoted. Do not consume the next line of
  // an empty value or classify recognizable source expressions as literals.
  for (const match of plain.matchAll(/(?:^|\n)[ \t]*(?:export[ \t]+)?([a-z_][\w]*)[ \t]*=(?!=)[ \t]*([^\r\n]*)/gi)) {
    // Whitespace starts a data-file comment; punctuation inside a value is retained.
    const value = stripComment(match[2])
    // Unquoted assignment syntax is a literal in env/shell, not in a source
    // language. Source literals are handled above and fallbacks below. Never
    // maintain an allowlist of particular hash/env/password function names.
    const explicitExport = /^[ \t]*export[ \t]/.test(match[0].trimStart())
    // Data files permit bare strings regardless of field casing, punctuation
    // or identifier-like shape. Do not apply source-language identifier rules
    // to them. In documentation, a standalone token is likewise ambiguous
    // credential data; clear expressions (calls, spaced operators, members)
    // remain source examples. Source files keep their existing literal checks.
    const object = /^\(*[ \t\r\n]*\{/.test(value) && (plainObjects ||= publicObjects(plain)).has(match.index + match[0].indexOf('{'))
    const indentedExpression = codeLines.has(match.index + (match[0].startsWith('\n') ? 1 : 0)) && sourceExpression(match[1], value, object)
    const documentToken = !indentedExpression && !/^[\"'`$#;]/.test(value) && !(!/^[!~+-]/.test(value) && /\s|[()[\]{}]/.test(value) && sourceExpression(match[1], value, object)) && !/^[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+$/i.test(value)
    const legacyEnvironment = !sourcePath && /^[A-Z][A-Z0-9_]*$/.test(match[1]) && /^[a-z0-9_./~:@%-]+$/i.test(value) && !/^[a-z_$][\w$]*(?:\.[\w$]+)*$/i.test(value)
    const unquotedLiteral = (explicitExport || dataFile) ? !/^["'`$#;]/.test(value) : (documentation && documentToken) || legacyEnvironment
    const localizationLabel = !credentialData && !explicitExport && !compoundPasswordCredential(match[1]) && publicLabel(value)
    if (literalCredentialName(match[1]) && unquotedLiteral && !localizationLabel && !publicCredentialHash(match[1], value) && sensitiveValue(value, match[1])) return true
  }
  // A credential fallback is still a literal, even when the primary value is
  // read from the environment. Equality checks are not assignments.
  // Consume assignment heads and complete fallback literals in one pass.
  // Never rescan the suffix from each identifier, or mistake punctuation
  // inside a quoted credential for the next assignment/statement boundary.
  if (hasEmbeddedEnvironment(regions, credentialData)) return true
  const sourceMarketDefaults = /\.(?:[cm]?[jt]sx?|vue)$/i.test(sourcePath) && !/(?:^|[/.])(?:auth|credentials?|secrets?|sessions?)(?:[/.]|$)/i.test(sourcePath)
  if (hasCredentialFallback(text, false, literalEnd, sourceMarketDefaults) || hasCredentialFallback(text, true, literalEnd, sourceMarketDefaults)) return true
  const envDefaults = new RegExp(ASSIGNMENT_NAME + '\\s*' + ASSIGNMENT_OPERATOR + "\\s*os\\.(?:getenv|environ\\.get)\\s*\\(\\s*([\"'])((?:\\\\.|(?!\\3)[^\\\\\\r\\n])*)\\3\\s*,\\s*([\"'])((?:\\\\.|(?!\\5)[^\\\\\\r\\n])*)\\5", 'gi')
  while ((match = envDefaults.exec(text))) {
    const name = decodeLiteral(match[1] || match[2]); const value = decodeLiteral(match[6])
    if (literalCredentialName(name) && !publicCredentialHash(name, value) && sensitiveValue(value, name)) return true
  }
  const setters = /\bset(?:ApiKey|PrivateKey|SecretKey|Mnemonic|Password|AccessToken)\s*\(\s*(["'`])((?:\\[^\r\n]|(?!\1)[^\\\r\n])*)\1/gi
  while ((match = setters.exec(text))) if (sensitiveValue(decodeLiteral(match[2]))) return true
  if (includeBareHex) {
    // Unprefixed 32-byte literals are a common TRON private-key representation.
    // 0x-prefixed values without credential context can be legitimate bytes32
    // constants. Structured metadata has hashes, so callers disable this
    // ambiguous check there and retain their independent credential-key guard.
    for (const match of raw.matchAll(/(?:^|[^a-z0-9])([a-f0-9]{64})(?=$|[^a-z0-9])/gi)) {
      if (!PUBLIC_DEVELOPMENT_KEY.test(match[1])) return true
    }
  }
  return false
}
