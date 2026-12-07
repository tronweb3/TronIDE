/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { parse } from 'acorn'
import { parse as parseAssetModule, parseExpression } from '@babel/parser'
import { npmDependencyFields } from './credential-package.js'
import { yamlDocuments, fields } from './credential-yaml.js'

const environmentMapping = /(?:^|\/)config\/custom-environment-variables\.json$/i
const localePath = /(?:^|\/)(?:(?:locales?|i18n|translations?)\/|labels\.json$)/i
const keyMetadata = /(?:^|_)(?:private_key|api_key|secret_key|access_token)_(file|path|header|env|lifetime|url|required|format|algorithm)$/i
const fieldName = name => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/-/g, '_')
const schemaTypes = new Set(['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'])
const iniReference = /^(["']?)(?:%\([a-z_]\w*\)s|\{\{[ \t]*[a-z_]\w*(?:\.[a-z_]\w*)*[ \t]*\}\}|ENV:[a-z_]\w*|env\([a-z_]\w*\)|changeme|\*{3,})\1(?:[ \t]+[;#][^\r\n]*)?$/i

const privateAssetContext = /(?:^|[/._-])(?:api|auths?|authentication|authorization|bearer|credentials?|env|environment|headers?|keystore|kubeconfig|login|oauth2?|passwords?|secrets?|sessions?|users?)(?:$|[/._-])/i
// Owners that make every nested value private (authentication: sites: token:).
// Generic words (env, headers, users, sessions, api) only own their own fields.
const credentialAncestor = /(?:^|[/._-])(?:auths?|authentication|authorization|bearer|credentials?|keystore|kubeconfig|login|oauth2?|passwords?|secrets?)(?:$|[/._-])/i
const translatedToken = value => typeof value === 'string' && /^(?:代币|代幣|其他)$/.test(value)
const privateOwnerName = name => typeof name === 'string' && privateAssetContext.test(fieldName(name))
// A public protocol symbol has the same meaning in a call argument, a local
// variable or a JSX asset component. Only mark the parsed field name. Values
// and sibling expressions still pass through all raw credential checks.
const marketField = /^(?:loan|reward|collateral|native|underlying|borrow|supply|selected|base|quote|from|to|stake|lp|pool|pair)_token$|selected_token$/i
const knownWalletBrand = /^(?:TokenPocket|Binance|OKX|TronLink|MetaMask|TrustWallet|Coinbase|ImToken|Bitget|Ledger|Trezor|WalletConnect)$/
const knownTokenTickers = new Set([
  // TRON / JustLend / SunSwap / major crypto and fiat asset symbols.
  'trx', 'usdt', 'usdc', 'usdd', 'usddold', 'tusd', 'usdj', 'usd', 'jst', 'sun', 'sunold',
  'btt', 'bttold', 'win', 'nft', 'apenft', 'ht', 'htx', 'snt', 'wbtt', 'eth',
  'btc', 'bnb', 'sol', 'matic', 'pol', 'avax', 'arb', 'op', 'ton', 'doge',
  'shib', 'xrp', 'ada', 'dot', 'ltc', 'bch', 'etc', 'xlm', 'eos', 'xmr', 'zec',
  'dash', 'busd', 'dai', 'fdusd', 'usde', 'usd1', 'pyusd', 'frax', 'lusd',
  'crvusd', 'gho', 'usdce', 'btcb', 'okb', 'gt', 'kcs', 'cro', 'leo', 'mx',
  'link', 'uni', 'aave', 'mkr', 'comp', 'snx', 'crv', 'ldo', 'rpl', 'bal',
  'sushi', 'cake', 'gmx', 'pendle', 'ena', 'eigen', 'ethfi', 'sui', 'apt',
  'near', 'atom', 'fil', 'icp', 'hbar', 'vet', 'algo', 'xtz', 'klay', 'kaia',
  'sei', 'inj', 'tia', 'strk', 'zk', 'mnt', 'ftm', 'celo', 'one', 'kava',
  'osmo', 'rune', 'stx', 'kas', 'render', 'rndr', 'fet', 'tao', 'wld', 'pyth',
  'jup', 'wif', 'bonk', 'pepe', 'floki', 'blur', 'ens', 'grt', 'imx', 'sand',
  'mana', 'axs', 'gala', 'ape', 'chz', 'qnt', 'egld', 'flow', 'mina', 'cfx',
  'ckb', 'iotx', 'zil', 'qtum', 'neo', 'ont', 'iost', 'waves', 'ksm', 'glmr',
  'astr', 'rose', 'celr', 'ankr', 'bat', 'zrx', '1inch', 'dydx', 'woo', 'mask',
  'ssv', 'ach', 'jasmy', 'ondo', 'manta', 'alt', 'dym', 'pixel', 'portal',
  'aevo', 'saga', 'omni', 'rez', 'not', 'zro', 'lista', 'blast', 'dogs',
  'hmstr', 'cati', 'neiro', 'move', 'pengu', 'bera', 'kaito',
  'eur', 'cny', 'rmb', 'hkd', 'jpy', 'krw', 'gbp', 'chf', 'cad', 'aud', 'sgd',
  'twd', 'inr', 'brl', 'try', 'vnd', 'thb', 'idr', 'myr', 'php', 'rub', 'uah',
  'pln', 'mxn', 'aed', 'sar'
])
const tickerCase = /^(?:1inch|1INCH|[a-z][a-z0-9]*|[A-Z][A-Z0-9]*|(?:[a-z]{1,4}|Test)[A-Z][A-Z0-9]{1,7})$/
const knownTokenPrefixes = ['wst', 'st', 'cb', 'ez', 'frx', 'test', 'w', 's', 'j', 'c', 'a', 'r', 'p', 'm', 'v', 'x', 't']
export const knownAssetTicker = value => {
  if (/^(?:TRC|ERC|BEP)(?:10|20|721|1155)$/.test(value)) return true
  if (/^t[A-Z]{3,5}B$/.test(value) || /^T(?:Native|Loan|Collateral|Token|TOKEN|Market)$/.test(value)) return true
  if (!tickerCase.test(value)) return false
  const lower = value.toLowerCase()
  if (knownTokenTickers.has(lower)) return true
  return knownTokenPrefixes.some(prefix => lower.startsWith(prefix) && knownTokenTickers.has(lower.slice(prefix.length)))
}
const knownPairQualifier = /^(?:OLD|NEW|TOKEN|UNKNOWN|MAIN|TEST|TRC10|TRC20|ERC20|BEP20|PERP|SPOT|SWAP|LP|POOL)$/i
const publicTokenDisplay = /^(?:unknown|other|native|rewards?|default|none|all|any|anything|empty|loading|pending|noicon|old|new|main|mainnet|testnet|nile|shasta|test|not available|n\/a|na|tbd|auto|custom|primary|secondary|imtoken|imtoken wallet|order-token|identifier|eof|number|bool|boolean|string|hexstring|unicodestring|select(?: a)? token|choose(?: a)? token)$/i
// Recognize explicit public asset symbols, display labels and addresses without
// shape-based guessing or using the containing directory as evidence.
const publicTokenValue = (raw, name = '') => {
  if (typeof raw !== 'string') return false
  const value = raw.trimStart().trimEnd()
  if (!value || value.length > 64) return false
  // A value restating its own field or naming a market role (loanToken:
  // 'loan', collateralToken: 'collateral', token: 'token').
  if (fieldName(String(name)).toLowerCase().split(/[_.]+/).includes(value.toLowerCase()) || marketField.test(value.replace(/_?token$/i, '') + '_token')) return true
  if (translatedToken(value) || knownWalletBrand.test(value) || publicTokenDisplay.test(value)) return true
  // Addresses, short selectors and placeholders (0xloan), never a 64-hex key.
  if (/^(?:-{1,2}|undefined|\d{1,10}(?:\.\d{1,18})?|T[1-9A-HJ-NP-Za-km-z]{33}|41[0-9a-fA-F]{40}|0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{0,8}|[a-z]{1,24}))$/.test(value)) return true
  if (value.length > 24 || !/^[A-Za-z0-9]+(?:[_\-/][A-Za-z0-9]+)*$/.test(value)) return false
  const sep = /[_/-]/.exec(value)?.[0]
  if (sep) {
    const parts = value.split(sep)
    return parts.length >= 2 && parts.length <= 3 &&
      parts.every(part => !/[_/-]/.test(part) && (knownAssetTicker(part) || knownPairQualifier.test(part))) &&
      parts.some(knownAssetTicker)
  }
  return knownAssetTicker(value)
}
// The asset token fields: token itself and market roles (loanToken,
// NATIVE_TOKEN). Service tokens (GITHUB_TOKEN, adminToken) are credentials.
const assetTokenField = (name, exact) => (exact ? name === 'token' : fieldName(name).toLowerCase() === 'token') || marketField.test(fieldName(name))
function sourceAssetValue (key, value) {
  if (typeof key !== 'string' || typeof value !== 'string') return false
  return assetTokenField(key) && publicTokenValue(value, key)
}

function privateSourceName (node, allowApi = false) {
  if (!node) return false
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression' || node.type === 'TSQualifiedName' || node.type === 'JSXMemberExpression') {
    return privateSourceName(node.object || node.left, allowApi) || privateSourceName(node.property || node.right, allowApi)
  }
  const name = node.name || node.value
  // User/transaction UI can own market data, and so can a page header
  // (WalletHeader, <header>). Credentials, authentication and HTTP headers
  // owners remain private even inside a market or a display component.
  if (typeof name !== 'string') return false
  return fieldName(name).split(/[/._-]/).some(word =>
    !(allowApi && /^api$/i.test(word)) &&
    !/^(?:users?|sessions?|header)$/i.test(word) &&
    privateAssetContext.test(word)
  )
}
function privateSourceType (node) {
  while (node) {
    if (privateSourceName(node.typeName)) return true
    node = node.typeAnnotation || node.elementType || node.typeParameters?.params?.[0]
  }
  return false
}

// Vue template attributes (<TokenIcon token="usdt" />): one linear pass over
// actual HTML/Vue tags. Quoted attribute values cannot forge a new tag, and
// private elements (<auth-provider>) keep their attributes and children private.
function templateAssetFields (text) {
  if (!/token/i.test(text)) return text
  const parts = []
  let out = 0; let i = 0; let privateDepth = 0
  while (i < text.length) {
    const open = text.indexOf('<', i)
    if (open === -1) break
    if (text.startsWith('<!--', open)) {
      const endComment = text.indexOf('-->', open + 4)
      if (endComment === -1) break
      i = endComment + 3
      continue
    }
    const closing = text[open + 1] === '/'
    const head = /^<\/?([A-Za-z][\w.:-]{0,60})/.exec(text.slice(open, open + 64))
    if (!head) { i = open + 1; continue }
    const tag = head[1]
    const isPrivate = privateSourceName({ name: tag })
    let at = open + head[0].length
    let selfClosing = false
    while (at < text.length) {
      const ch = text[at]
      if (ch === '>') {
        selfClosing = text[at - 1] === '/'
        at++
        break
      }
      if (/\s/.test(ch)) {
        const attrStart = at
        while (at < text.length && /\s/.test(text[at])) at++
        const nameStart = at
        const binding = text.startsWith('v-bind:', at) ? 7 : text[at] === ':' ? 1 : 0
        at += binding
        const rawStart = at
        while (at < text.length && /[A-Za-z0-9_-]/.test(text[at]) && at - rawStart <= 41) at++
        const attrName = text.slice(rawStart, at)
        const nameEnd = at
        while (at < text.length && /\s/.test(text[at])) at++
        if (attrName && text[at] === '=') {
          at++
          while (at < text.length && /\s/.test(text[at])) at++
          const quote = text[at]
          if (quote === '"' || quote === "'") {
            const valStart = at + 1
            const valEnd = text.indexOf(quote, valStart)
            if (valEnd === -1) { at = text.length; break }
            const rawVal = text.slice(valStart, valEnd)
            let value = rawVal
            let validVal = rawVal.length <= 64 && !/[\r\n]/.test(rawVal)
            if (validVal && binding) {
              const inner = /^(["'])([^"'\\\r\n]{0,64})\1$/.exec(rawVal.trimStart().trimEnd())
              if (inner) value = inner[2]
              else validVal = false
            }
            if (!closing && !isPrivate && !privateDepth && validVal &&
                assetTokenField(attrName.replace(/-([a-z])/g, (_, c) => c.toUpperCase())) &&
                publicTokenValue(value, attrName)) {
              parts.push(text.slice(out, attrStart), text.slice(attrStart, nameStart), binding ? text.slice(nameStart, rawStart) : '', 'publicAssetField', text.slice(nameEnd, valEnd + 1))
              out = valEnd + 1
            }
            at = valEnd + 1
            continue
          }
        } else if (at > nameEnd) at--
        continue
      }
      at++
    }
    if (closing) {
      if (isPrivate && privateDepth > 0) privateDepth--
    } else if (isPrivate && !selfClosing) {
      privateDepth++
    }
    i = at
  }
  return out ? parts.join('') + text.slice(out) : text
}

function assetSourceFields (text, path) {
  // The path never decides: api/, Header, user/ or session directories hold
  // ordinary market code too. Owners and values are judged where they occur.
  if (text.length > 262144 || !/token/i.test(text)) return text
  if (/\.vue$/i.test(path)) {
    // One forward pass: a <script without ">" or an unclosed <script> ends
    // the scan instead of making every later tag rescan the rest of the file.
    let result = ''; let at = 0
    const open = /<script\b/gi; const close = /<\/script\s*>/gi
    for (let match; (match = open.exec(text));) {
      const tagEnd = text.indexOf('>', open.lastIndex) + 1
      close.lastIndex = tagEnd
      const end = tagEnd && close.exec(text)
      if (!end) return result + templateAssetFields(text.slice(at, match.index)) + text.slice(match.index)
      const tag = text.slice(match.index, tagEnd)
      result += templateAssetFields(text.slice(at, match.index)) + tag + assetSourceFields(text.slice(tagEnd, end.index), path + (/\blang\s*=\s*["']tsx?["']/i.test(tag) ? '.tsx' : '.jsx'))
      at = end.index; open.lastIndex = close.lastIndex
    }
    return result + templateAssetFields(text.slice(at))
  }
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return text
  const edits = new Map()
  const mark = (key, value) => {
    const name = key?.name ?? key?.value
    if (typeof name !== 'string') return
    if (value?.type === 'StringLiteral') {
      const isMarketConstant = /^[A-Z_]+_NAME_TOKEN$/.test(name) && value.value.endsWith('_' + name) && /^[A-Z_]+$/.test(value.value)
      if (isMarketConstant || sourceAssetValue(name, value.value)) edits.set(key.start, key.end)
    }
    // Test and address-formatting code constructs public hex addresses from a
    // repeated one- or two-digit hex string. Leave the expression visible.
    if (name === 'token' && value?.type === 'BinaryExpression' && value.operator === '+' && value.left.value === '0x') {
      const call = value.right
      if (call.type === 'CallExpression' && call.callee.property?.name === 'repeat' &&
          /^[a-f0-9]{1,2}$/i.test(call.callee.object?.value) && call.arguments.length === 1 &&
          ['NumericLiteral', 'Identifier'].includes(call.arguments[0].type)) edits.set(key.start, key.end)
    }
  }
  const options = { sourceType: 'unambiguous', attachComment: false, plugins: ['decorators-legacy'] }
  if (/\.[cm]?tsx?$/i.test(path)) options.plugins.push('typescript')
  if (!/\.[cm]?ts$/i.test(path)) options.plugins.push('jsx')
  try {
    let root
    if (/^\s*\{/.test(text)) {
      try { root = parseExpression(text.trimEnd().replace(/;$/, ''), options) } catch (_) { /* Parse the whole program below. */ }
    }
    const pending = [root || parseAssetModule(text, options).program]
    while (pending.length) {
      const n = pending.pop()
      const target = n.id || n.left || n.callee
      const owner = n.key || target || n.openingElement?.name
      if (privateSourceName(owner, n.type === 'CallExpression') || privateSourceType(n.typeAnnotation || target?.typeAnnotation)) continue
      // The colon between ternary arms is not an object-field assignment.
      if (n.type === 'ConditionalExpression' && n.consequent.type === 'StringLiteral' && n.alternate.type === 'StringLiteral') {
        const first = n.consequent.value; const second = n.alternate.value
        if (marketField.test(fieldName(first)) && marketField.test(fieldName(second))) mark(n.consequent, n.alternate)
        const namespace = /^([a-z_]+\.)[a-z_]+_token$/i.exec(first)
        if (namespace && second.startsWith(namespace[1]) && /^[a-z_]+\.[a-z_]+_token$/i.test(second)) edits.set(n.consequent.start, n.consequent.end)
      }
      if (n.type === 'CallExpression' && n.callee.object?.name === 'intl' && ['get', 'getHTML'].includes(n.callee.property?.name)) {
        const params = n.arguments[1]
        if (params?.type === 'ObjectExpression') {
          for (const prop of params.properties) {
            if (!prop.computed && (prop.key?.name ?? prop.key?.value) === 'token' && prop.value?.type === 'StringLiteral' &&
                /^[a-z]{1,24}$/i.test(prop.value.value)) edits.set(prop.key.start, prop.key.end)
          }
        }
      }
      if (n.type === 'ObjectProperty' && !n.computed) mark(n.key, n.value)
      if (n.type === 'VariableDeclarator') mark(n.id, n.init)
      if (n.type === 'AssignmentPattern' || (n.type === 'AssignmentExpression' && n.operator === '=')) {
        if (n.left.type === 'Identifier') mark(n.left, n.right)
        else if (n.left.type === 'MemberExpression' && (!n.left.computed || (n.left.property.name === 'token' && /^-{1,2}$/.test(n.right.value)))) mark(n.left.property, n.right)
      }
      // Any element's token attribute is judged by its value (TokenIcon,
      // TokenSelect, a custom selector), not by the component's name.
      if (n.type === 'JSXOpeningElement') {
        for (const attr of n.attributes) if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') mark(attr.name, attr.value)
      }
      for (const child of Object.values(n)) {
        if (Array.isArray(child)) {
          for (const item of child) if (item?.type) pending.push(item)
        } else if (child?.type) pending.push(child)
      }
    }
  } catch (_) { return text }
  let result = ''; let at = 0
  for (const [from, to] of [...edits].sort((a, b) => a[0] - b[0])) {
    result += text.slice(at, from) + 'publicAssetField'; at = to
  }
  return result + text.slice(at)
}

// Drone's plugin settings and environment accept the *complete* mapping
// { from_secret: name }. Mask the credential owner as well as the provider
// key; neither a plain string nor an unrelated settings object is a lookup.
function droneReferences (root, path) {
  const references = new Set()
  if (!/(?:^|\/)\.?drone(?:\.[\w-]+)?\.ya?ml$/i.test(path)) return references
  for (const [name, list] of fields(root)) {
    if (!['steps', 'services'].includes(name) || list.kind !== 'sequence') continue
    for (const step of list.children) {
      for (const [section, mapping] of fields(step)) {
        if (section !== 'settings' && section !== 'environment') continue
        for (const [, value] of fields(mapping)) {
          const entries = fields(value)
          if (entries.length !== 1 || entries[0][0] !== 'from_secret') continue
          const scalar = entries[0][1]
          if (typeof scalar.value === 'string' && /^[\w][\w.-]*$/.test(scalar.value)) {
            references.add(value); references.add(scalar)
          }
        }
      }
    }
  }
  return references
}

// These keys are resource or package names, not the secret value itself.
// Mask only the key with the corresponding owner and value shape, never a
// whole manifest: URLs, scripts and credential siblings still need scanning.
function publicServiceField (path, parent, name, value, manifestSecret) {
  if (typeof value !== 'string') return false
  if (name === 'id-token' && parent === 'permissions' && /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(path)) return /^(?:read|write|none)$/.test(value)
  if (name === 'imagePullSecret' && /\.ya?ml$/i.test(path)) {
    if (manifestSecret && (parent === 'data' || parent === 'stringData')) return false
    return value.length <= 253 && value.split('.').every(label => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label))
  }
  return /(?:^|\/)pnpm-lock\.yaml$/i.test(path) &&
    /^(?:dependencies|devDependencies|peerDependencies|optionalDependencies)$/.test(parent) &&
    /^(?:@[a-z\d._-]+\/)?[a-z\d][a-z\d._-]*$/.test(name) &&
    /^(?:\*|[~^=<>]{0,2}\d+(?:\.(?:\d+|[x*])){0,2}(?:[-+][\da-zA-Z.-]+)?)$/.test(value)
}

export function publicIniFields (content, path, credentialName) {
  if (typeof content !== 'string' || !/\.(?:ini|cfg|conf)$/i.test(path)) return content
  const lines = content.split('\n')
  // In INI a more deeply indented next line continues this value. Inspect the
  // next non-comment line so an otherwise public first line can't mask a literal.
  let nextIndent = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    const indent = line.search(/\S/)
    if (indent < 0 || line[indent] === ';' || line[indent] === '#') continue
    if (nextIndent <= indent) {
      const field = /^([\w.-]+)[ \t]*[=:]([^\r\n]*)/.exec(line.slice(indent))
      if (field && credentialName(field[1])) {
        const rawVal = field[2].trimStart().trimEnd()
        const suffix = metadataSuffix(fieldName(field[1].split('.').at(-1)))
        const unquoted = /^(["'])([^"'\\]*)\1(?:[ \t]+[;#][^\r\n]*)?$/.exec(rawVal)?.[2] ?? rawVal.replace(/[ \t]+[;#][^\r\n]*$/, '').trimEnd()
        if (iniReference.test(rawVal) || (suffix && publicMetadata(suffix, unquoted))) {
          lines[i] = line.slice(0, indent) + 'publicIniReference' + line.slice(indent + field[1].length)
        }
      }
    }
    nextIndent = indent
  }
  return lines.join('\n')
}

function metadataSuffix (name) {
  const suffix = keyMetadata.exec(name)?.[1].toLowerCase()
  // A key-delivery URL may itself contain the key. Only a token *endpoint*
  // has a public URL role, and even that still needs a verified path below.
  return suffix === 'url' && !/(?:^|_)access_token_url$/i.test(name) ? undefined : suffix
}

const fixedOAuthHosts = new Set([
  'login.microsoftonline.com', 'oauth2.googleapis.com', 'accounts.google.com',
  'github.com', 'api.github.com', 'gitlab.com', 'bitbucket.org',
  'discord.com', 'slack.com', 'appleid.apple.com', 'zoom.us',
  'id.atlassian.com', 'auth.atlassian.com', 'connect.stripe.com',
  'login.salesforce.com', 'oauth.reddit.com', 'www.linkedin.com',
  'graph.facebook.com', 'login.yahoo.com'
])
const multiTenantIdpSuffix = /\.(?:okta|oktapreview|okta-emea|auth0|onelogin|b2clogin|amazoncognito)\.com$/
const publicTenantSubdomain = /^(?:dev-\d{1,8}|(?:my-?)?(?:dev|staging|stage|prod|demo|test|qa|corp|company|org|app|acme|example|tenant|domain|pool)(?:-\d{1,4})?)$/
const auth0Region = /^(?:us|eu|au|jp|uk|ca)$/
const awsRegion = /^(?:us|eu|ap|sa|ca|me|af|il)-(?:north|south|east|west|central|northeast|northwest|southeast|southwest)-[1-4]$/
const publicOAuthServiceLabel = /^(?:api|app|auth|accounts?|connect|corp|company|mycompany|demo|dev|example|git|gitlab|gitea|iam|id|identity|idp|internal|keycloak|local|localhost|login|oauth2?|oidc|org|portal|prod|qa|sandbox|signin|sso|stage|staging|sts|test|uaa|www)$/
const publicRealmWord = /^(?:master|main|default|realm|myrealm|app|apps|web|api|auth|sso|idp|oidc|public|internal|external|corp|corporate|company|enterprise|org|demo|example|dev|development|stage|staging|prod|production|test|testing|qa|uat|sandbox|local|users?|customers?|partners?|staff|employees?|admin|portal|my|tron|tronide)$/
const publicKeycloakRealm = realm => {
  const parts = realm.split('-')
  return parts.length >= 1 && parts.length <= 2 && parts.every(part => publicRealmWord.test(part))
}
function publicOAuthHost (rawHost) {
  if (!rawHost || rawHost.length > 128 || /[A-Z]/.test(rawHost)) return false
  if (rawHost === 'localhost' || fixedOAuthHosts.has(rawHost)) return true
  const labels = rawHost.split('.')
  if (multiTenantIdpSuffix.test(rawHost)) {
    const provider = labels.at(-2)
    if (provider === 'auth0' && labels.length === 4) return publicTenantSubdomain.test(labels[0]) && auth0Region.test(labels[1])
    if (provider === 'amazoncognito' && labels.length === 5) return publicTenantSubdomain.test(labels[0]) && labels[1] === 'auth' && awsRegion.test(labels[2])
    return labels.length === 3 && publicTenantSubdomain.test(labels[0])
  }
  if (labels.length < 2 || labels.length > 4) return false
  const tld = labels.at(-1)
  if (!/^[a-z]{2,12}$/.test(tld)) return false
  if (!publicOAuthServiceLabel.test(labels[0])) return false
  return labels.slice(1, -1).every(label => publicOAuthServiceLabel.test(label))
}

export function publicMetadata (suffix, value) {
  if (suffix === 'required') return typeof value === 'boolean'
  if (suffix === 'lifetime') return Number.isSafeInteger(value) && value >= 0
  if (typeof value !== 'string') return false
  switch (suffix) {
    case 'path': case 'file': return /^(?:\.{1,2}\/|~\/|\/|[a-z]:[\\/])[\w./\\-]+$/i.test(value) ||
      /^(?:[\w.-]+[\\/])*(?:[\w.-]+\.(?:pem|key|jwk|der|jks|pfx|p12|keystore)|id_(?:rsa|ecdsa|ed25519))$/i.test(value)
    case 'env': return /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value)
    // UUIDs and many opaque API keys are also syntactically valid HTTP
    // field names. Accept recognizable authentication header names only.
    case 'header': return /^(?:authorization|proxy-authorization|(?:[a-z]+-)*(?:api-key|auth-token|access-token))$/i.test(value)
    case 'format': return /^(?:hex|pem|der|pkcs8|base64|jwk)$/i.test(value)
    case 'algorithm': return /^(?:HS|RS|ES|PS)(?:256|384|512)$|^(?:EdDSA|Ed25519|secp256k1|AES-(?:128|192|256)-GCM)$/i.test(value)
    case 'url':
      try {
        const url = new URL(value)
        // Match the original spelling, not URL.pathname after dot-segment or
        // percent normalization. Arbitrary host labels or path segments are not
        // public metadata.
        const hostStart = value.indexOf('://') + 3
        const pathStart = value.indexOf('/', hostStart)
        if (!url.hostname || pathStart <= hostStart ||
          !/^https?:\/\/[a-z\d.-]+(?::\d+)?\/[a-z\d_./-]+$/i.test(value) ||
          value.slice(pathStart) !== url.pathname) return false
        const rawHost = value.slice(hostStart, pathStart).replace(/:\d+$/, '')
        if (!publicOAuthHost(rawHost)) return false
        const path = url.pathname
        if (/^\/(?:(?:api\/)?oauth(?:2)?\/(?:(?:default\/)?v[12](?:\.0)?\/)?(?:access_)?token|connect\/token)$/i.test(path)) return true
        if (url.protocol !== 'https:') return false
        if (url.hostname === 'login.microsoftonline.com' && /^\/(?:common|organizations|consumers)\/oauth2\/v2\.0\/token$/.test(path)) return true
        if (url.hostname === 'oauth2.googleapis.com' && path === '/token') return true
        if (path === '/login/oauth/access_token') return true
        const realm = /^(?:\/(?:auth\/)?realms\/([a-z][a-z\d_-]{0,31}))?\/protocol\/openid-connect\/token$/.exec(path)
        return !!realm && (!realm[1] || publicKeycloakRealm(realm[1]))
      } catch (_) { return false }
    default: return false
  }
}

// A newline does not necessarily terminate a JS expression. Use Acorn's
// actual declarator boundaries for ASI; never evaluate the configuration.
function staticDeclarationEnds (text) {
  const ends = new Set()
  if (text.length > 65536) return ends
  try {
    const pending = [parse(text, { ecmaVersion: 2022, sourceType: 'module' })]
    while (pending.length) {
      const node = pending.pop()
      if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init?.type === 'Literal') ends.add(node.init.end)
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) {
          for (const item of child) if (item?.type) pending.push(item)
        } else if (child?.type) pending.push(child)
      }
    }
  } catch (_) { /* Incomplete source provides no extra evidence for ASI. */ }
  return ends
}

// Use only complete static assignments. A member expression or concatenated
// string is not the public scalar, and must keep its credential owner.
function flatMetadataFields (text, path) {
  const js = /\.[cm]?[jt]sx?$/i.test(path)
  const properties = /\.properties$/i.test(path)
  if (!js && !properties && !/\.toml$|(?:^|[/.])env(?:\.|$)/i.test(path)) return text
  if (!/(?:key|token)[-_]?(?:file|path|header|env|lifetime|url|required|format|algorithm)\b/i.test(text)) return text
  const assignments = js
    ? /(^[ \t]*(?:(?:export[ \t]+)?(?:const|let|var)[ \t]+)?|[{,;][ \t]*)(["']?)([a-z_$][\w$-]*)\2([ \t]*[:=][ \t]*)("[^"\\\r\n]*"|'[^'\\\r\n]*'|true|false|\d+)/gim
    : /^([ \t]*(?:export[ \t]+)?)(["']?)([\w.-]+)\2([ \t]*[=:][ \t]*)([^\r\n]*)/gm
  let declarationEnds
  const trivia = /(?:\s+|\/\/[^\r\n\u2028\u2029]*)*/y
  return text.replace(assignments, (all, prefix, quote, key, separator, raw, offset) => {
    const suffix = metadataSuffix(fieldName(key.split('.').at(-1)))
    if (!suffix) return all
    if (js) {
      trivia.lastIndex = offset + all.length
      trivia.test(text)
      // A line comment isn't the end of an expression; a concatenation may
      // follow on the next line. Check the actual next token, but preserve
      // the comment (and every adjacent field) in the scanner view.
      if (trivia.lastIndex < text.length && !',};'.includes(text[trivia.lastIndex])) {
        declarationEnds ??= staticDeclarationEnds(text)
        if (!declarationEnds.has(offset + all.length)) return all
      }
    }
    let value = raw.trimEnd()
    // Backslash-newline continues a Java properties value. Its first line
    // cannot establish that the complete value is public.
    if (value.endsWith('\\')) return all
    if (!js && !properties) {
      const comment = value.indexOf('#')
      if (comment > 0 && /[ \t]/.test(value[comment - 1])) value = value.slice(0, comment).trimEnd()
    }
    const literal = /^(["'])([^"'\\]*)\1$/.exec(value)
    if (literal) value = literal[2]
    else if (/^\d+$/.test(value)) value = Number(value)
    else if (/^(?:true|false)$/.test(value)) value = value === 'true'
    if (!publicMetadata(suffix, value)) return all
    return prefix + quote + 'publicConfigField' + offset + quote + separator + raw
  })
}

// Descriptions are prose annotations, not examples/defaults. They need not
// repeat the field name. Do not treat an opaque identifier as a sentence.
const schemaDescription = value => typeof value === 'string' && value.length <= 2048 &&
  /^[\p{L}][\p{L}\p{M}\d \t,'’().!?;、，。！？-]*$/u.test(value) &&
  !/(?:\p{L}\d|\d\p{L}|\d{5})/u.test(value) &&
  (/[ \t]\p{L}|\p{Script=Han}/u.test(value) || /^(?:password|passphrase|credential|secret|token|authentication|authorization)$/i.test(value))
const schemaPointer = value => typeof value === 'string' && /^#\/(?:components\/(?:schemas|securitySchemes)|definitions|\$defs)(?:\/[\w.-]+)+$/.test(value)
const examplePlaceholder = value => typeof value === 'string' && /^(?:\*{3,}|<password>|<api[_ -]?key>|redacted|example|(?:your|example)[_ -](?:password|api[_ -]?key))?$/i.test(value)
function publicSchema (node, scheme) {
  if (node.kind !== 'mapping') return false
  const pairs = fields(node)
  const get = key => pairs.find(([name]) => name === key)?.[1].value
  if (scheme) {
    if (get('type') === 'http' && /^bearer$/i.test(get('scheme'))) {
      return pairs.every(([k, v]) => ['type', 'scheme'].includes(k) ||
        (k === 'bearerFormat' && /^JWT$/i.test(v.value)) || (k === 'description' && schemaDescription(v.value)))
    }
    return get('type') === 'apiKey' && ['header', 'query', 'cookie'].includes(get('in')) &&
    typeof get('name') === 'string' && /^[\w.-]+$/.test(get('name')) &&
    pairs.every(([k, v]) => ['type', 'in', 'name'].includes(k) || (k === 'bearerFormat' && /^JWT$/i.test(v.value)) || (k === 'description' && schemaDescription(v.value)))
  }
  return (schemaTypes.has(get('type')) || schemaPointer(get('$ref'))) && pairs.every(([k, v]) =>
    (k === 'type' && schemaTypes.has(v.value)) || (k === '$ref' && schemaPointer(v.value)) ||
    (k === 'description' && schemaDescription(v.value)) || (k === 'example' && (examplePlaceholder(v.value) || (get('type') === 'string' && v.value === 'string'))) ||
    (k === 'format' && ['password', 'string', 'byte'].includes(v.value)) ||
    (['minLength', 'maxLength'].includes(k) && Number.isSafeInteger(v.value) && v.value >= 0) ||
    (['readOnly', 'writeOnly'].includes(k) && typeof v.value === 'boolean'))
}

const jinjaLookup = (raw, value) => {
  if (typeof value !== 'string' || ![value, '"' + value + '"', "'" + value + "'"].includes(raw)) return false
  const match = /^\{\{[ \t]*([A-Za-z_]\w*)(?:\.[A-Za-z_]\w*)*[ \t]*\}\}$/.exec(value)
  return !!(match && !/^(?:[Tt]rue|[Ff]alse|[Nn]one)$/.test(match[1]))
}

function reference (raw, value) {
  if (value === null && /^(?:null|~)$/i.test(raw)) return true
  if (/^!Ref[ \t]+[a-z][a-z0-9]*$/i.test(raw)) return true
  if (/^!Sub[ \t]+(["']?)\$\{[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9.]*)?\}\1$/.test(raw)) return true
  if (/^!(?:GetAtt|ImportValue)[ \t]+[A-Za-z][A-Za-z0-9.:/-]*$/.test(raw)) return true
  if (typeof value !== 'string' || ![value, '"' + value + '"', "'" + value + "'"].includes(raw)) return false
  return /^\*{4,}$/.test(value) ||
    /^\(\([a-z_][\w./-]*\)\)$/i.test(value) ||
    /^vault:[a-z][\w-]*(?:\/[\w.-]+)+#[\w.-]+$/i.test(value) ||
    /^@Microsoft\.KeyVault\(SecretUri=https:\/\/[a-z\d-]+\.vault\.azure\.net\/secrets\/[\w-]+(?:\/[a-f\d]+)?\/?\)$/i.test(value)
}

const localeMessageSuffix = /^(?:label|desc(?:ription)?|msg|message|tooltip|placeholder|tips?|hint|warn(?:ing)?|err(?:or)?|title|subtitle|help(?:er)?|notice|note|prompt|text|copy|info|guide|status|required|invalid|empty|optional|saved|copied|cleared|removed|missing|expired|caption|banner|alert|badge|btn|button|link|cta|action|footer|header|summary|details?|instructions?)$/i
const localeMessageField = /(?:^|_)(?:private_key|api_key|secret_key|access_token)_([a-z][a-z0-9_]*)$/i
const publicLocaleDomain = /^(?:trongrid\.io|tronscan\.org|tron\.network|github\.com|gitlab\.com|openai\.com|anthropic\.com|example\.(?:com|org|net|io))$/i
const publicLocaleBrand = /^(?:TronGrid|TronIDE|TronLink|TronScan|TronWeb|GitHub|GitLab|MetaMask|JustLend|OpenAI|JavaScript|TypeScript)$/
const publicLocaleAcronym = /^(?:API|JWT|URL|URI|HEX|KEY|ID|SDK|CLI|UI|OK|FAQ|ETH|BTC|TRX|USDT|USDC|JSON|YAML|SSL|TLS|SSH|HTTP|HTTPS|TRON|RPC|PIN|OTP|MFA)$/
const publicLocaleWords = new Set([
  'a', 'an', 'the', 'your', 'our', 'my', 'this', 'that', 'these', 'those', 'it', 'its',
  'for', 'to', 'at', 'in', 'on', 'of', 'with', 'without', 'from', 'by', 'into', 'as', 'or', 'and', 'if', 'when', 'before', 'after',
  'is', 'are', 'was', 'were', 'be', 'been', 'will', 'can', 'cannot', 'may', 'must', 'should', 'do', 'does', 'not', "don't", 'never', 'always', 'only', 'also',
  'please', 'keep', 'store', 'save', 'saved', 'back', 'up', 'backup', 'paste', 'enter', 'input', 'type', 'provide', 'set', 'add', 'apply', 'get', 'obtain', 'request', 'requests',
  'generate', 'create', 'copy', 'copied', 'clear', 'cleared', 'remove', 'removed', 'delete', 'update', 'reset', 'check', 'verify', 'test', 'testing', 'try', 'again', 'retry',
  'valid', 'invalid', 'required', 'optional', 'missing', 'expired', 'empty', 'blank', 'public', 'private', 'free', 'safe', 'safely', 'secure', 'securely', 'confidential',
  'place', 'location', 'anyone', 'else', 'others', 'someone', 'nobody', 'share', 'disclose', 'expose', 'leak', 'reveal', 'send', 'upload', 'commit', 'export',
  'key', 'keys', 'api', 'secret', 'access', 'token', 'tokens', 'password', 'passphrase', 'credential', 'credentials', 'endpoint', 'endpoints', 'header', 'account', 'wallet',
  'network', 'mainnet', 'testnet', 'nile', 'shasta', 'service', 'services', 'rate', 'limit', 'limits', 'higher', 'quota', 'settings', 'config', 'configuration',
  'environment', 'variable', 'local', 'locally', 'browser', 'session', 'memory', 'storage', 'file', 'files', 'here', 'below', 'above', 'click', 'visit', 'see', 'learn', 'more',
  'use', 'using', 'used', 'needed', 'sign', 'signing', 'warning', 'notice', 'hint', 'tip', 'error', 'failed', 'success', 'enabled', 'disabled', 'active', 'configured', 'unconfigured'
])
const localeConcept = /\b(?:private\s+key|api\s+key|secret\s+key|access\s+token)\b|私[钥鑰]|密[钥鑰]|API\s*[Kk]ey|令牌/iu
function publicLocaleProse (value) {
  if (value.length > 256 || !localeConcept.test(value)) return false
  // Never allow key: value / key=value, underscores, slashes, or digits mixed with letters.
  if (/[:：].+\S|[=_/@#$%^&*\\{}[\]|<>~]|\p{L}\d|\d\p{L}|\d{4}/u.test(value)) return false
  const hasCjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value)
  if (!hasCjk && !/[ \t]\p{L}/u.test(value)) return false
  for (const rawWord of value.match(/[A-Za-z][A-Za-z0-9'.-]*/g) || []) {
    const word = rawWord.replace(/^[.'-]+|[.'-]+$/g, '')
    if (!word) continue
    if (publicLocaleDomain.test(word) || publicLocaleBrand.test(word) || publicLocaleAcronym.test(word)) continue
    if (/^[A-Z]?[a-z']{1,20}$/.test(word) && publicLocaleWords.has(word.toLowerCase())) continue
    return false
  }
  return true
}
function publicLocaleValue (name, value) {
  if (typeof value !== 'string') return false
  if (/^password$/i.test(name)) return /^(?:Passwort|Mot de passe|パスワード|Wallet password|Password \(min \d{1,3} chars\))$/i.test(value)
  if (/^private_key$/i.test(name)) return /^Private key \(hex\)$/i.test(value)
  if (/^api_key$/i.test(name)) return value === 'xxxx-xxxx-xxxx'
  const match = localeMessageField.exec(name)
  if (!match || !match[1].split('_').some(part => localeMessageSuffix.test(part))) return false
  return publicLocaleProse(value.trimStart().trimEnd())
}

// Project *only* recognized Helm syntax into a same-length YAML parser
// copy. A separate check against the untouched original scalar must still
// prove every key we rename. We never render a chart or export this copy.
const helmLookup = /^\{\{-?[ \t]*(?:required[ \t]+"([^"\\{}\r\n]+)"[ \t]+)?\$?\.Values(?:\.[A-Za-z_]\w*)+(?:[ \t]*\|[ \t]*(?:b64enc|quote|squote|trim))*[ \t]*-?\}\}$/
function helmDataReference (value) {
  if (value.length > 2048) return false
  const match = helmLookup.exec(value)
  return !!match && (!match[1] || schemaDescription(match[1]) || /^(?:required|missing|…|\.{3})$/i.test(match[1]))
}
const namedHelper = /^(?:include|template)[ \t]+"[\w.-]+"[ \t]+[.$](?:[ \t]*\|[ \t]*(?:n?indent[ \t]+\d+|quote))?$/
const yamlHelper = /^toYaml[ \t]+(?:\.|\$?\.Values(?:\.[A-Za-z_]\w*)*)[ \t]*\|[ \t]*n?indent[ \t]+\d+$/
const chartControl = /^(?:(?:if|with)[ \t]+\$?\.Values(?:\.[A-Za-z_]\w*)+|end)$/
function chartYamlView (text) {
  return text.split('\n').map(line => {
    const trimmed = line.trim()
    return line.replace(/\{\{([^{}\r\n]*)\}\}/g, (field, body) => {
      const action = body.replace(/^-|-$/g, '').trim()
      const helper = namedHelper.test(action) || yamlHelper.test(action)
      if (trimmed === field && (helper || chartControl.test(action))) return ' '.repeat(field.length)
      if (helper || action === '.Release.Name' || helmDataReference(field)) return 'x'.repeat(field.length)
      return field
    })
  }).join('\n')
}

// Rename only the key in the internal scanner view. Values, comments and all
// neighboring fields remain visible to the ordinary credential checks.
export function publicConfigFields (text, path, schema, credentialName, providerReference) {
  if (typeof text !== 'string') return text
  if (!/\.(?:json|ya?ml)$/i.test(path)) return flatMetadataFields(assetSourceFields(text, path), path)
  if (!/(?:key|secret|token|password|passwd)/i.test(text)) return text
  const edits = []
  let roots = yamlDocuments(text, schema)
  let projected = false
  if (!roots.length && /\.ya?ml$/i.test(path) && text.includes('{{') && text.includes('Secret')) {
    const view = chartYamlView(text)
    if (view !== text) { roots = yamlDocuments(view, schema); projected = true }
  }
  for (const root of roots) {
    const top = fields(root)
    const external = top.some(([k, v]) => k === 'kind' && v.value === 'ExternalSecret')
    const manifestSecret = top.some(([k, v]) => k === 'kind' && v.value === 'Secret' && /^(["']?)Secret\1$/.test(text.slice(v.start, v.end).trimStart().trimEnd()))
    const secretData = manifestSecret && new Set(top.filter(([k]) => k === 'data' || k === 'stringData').map(([, v]) => v))
    const schemaFile = /(?:schema|openapi|swagger)[^/]*\.(?:json|ya?ml)$/i.test(path) || top.some(([k]) => ['$schema', 'openapi', 'swagger'].includes(k))
    const npmFields = npmDependencyFields(root, path, credentialName)
    const droneFields = droneReferences(root, path)
    // The path never makes a token value private (api/, cases_env/). Owners do:
    // a credential ancestor (authentication:, credentials:) for everything
    // below it, a generic one (user:, headers:, env:) for its own fields only.
    const pending = [[root, '', '', false]]
    while (pending.length) {
      const [node, parent, grandparent, privateOwner] = pending.pop()
      if (node.kind === 'sequence') {
        for (const item of node.children) pending.push([item, parent, grandparent, privateOwner])
      }
      if (node.kind !== 'mapping') continue
      for (let i = 0; i + 1 < node.children.length; i += 2) {
        const key = node.children[i]; const value = node.children[i + 1]
        if (typeof key.value !== 'string') continue
        const name = key.value; const normalized = fieldName(name)
        if (value.kind !== 'scalar') pending.push([value, name, parent, privateOwner === 'inherited' || credentialAncestor.test(fieldName(name)) ? 'inherited' : privateOwnerName(name) || !!(secretData && secretData.has(value))])
        if (!credentialName(name) && !localeMessageField.test(normalized)) continue
        const suffix = metadataSuffix(normalized)
        // Restrict raw token checks to a single scalar or Helm expression.
        const raw = value.end - value.start <= 2048 ? text.slice(value.start, value.end).trimStart().trimEnd() : ''
        const inSecretData = secretData && secretData.has(node)
        const expression = /^["']/.test(raw) && raw[0] === raw.at(-1) ? raw.slice(1, -1) : raw
        const helmReference = inSecretData && helmDataReference(expression)
        // Only an exact lookup in the ORIGINAL scalar under a static Secret
        // data field may use the projection. Other fields keep their owners.
        if ((projected || inSecretData) && !helmReference) continue
        const allowed = (suffix && publicMetadata(suffix, value.value)) ||
          (!privateOwner && assetTokenField(name, true) && publicTokenValue(value.value, name)) ||
          npmFields.has(value) || droneFields.has(value) ||
          publicServiceField(path, parent, name, value.value, manifestSecret) ||
          (environmentMapping.test(path) && typeof value.value === 'string' && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value.value)) ||
          (localePath.test(path) && publicLocaleValue(normalized, value.value)) ||
          (external && parent === 'data' && grandparent === 'spec' && name === 'secretKey' && /^[\w.-]+$/.test(value.value) && fields(node).some(([k, v]) => k === 'remoteRef' && v.kind === 'mapping')) ||
          (schemaFile && (parent === 'properties' || parent === 'securitySchemes' || parent === 'securityDefinitions' || node === root) &&
            publicSchema(value, parent === 'securitySchemes' || parent === 'securityDefinitions')) ||
          helmReference || reference(raw, value.value) ||
          (!/password/i.test(name) && (jinjaLookup(raw, value.value) || providerReference(typeof value.value === 'string' ? value.value : raw)))
        if (!allowed) continue
        const head = text.slice(key.start, key.end).trimEnd()
        const spelling = [JSON.stringify(name), "'" + name + "'", name].find(s => head.endsWith(s))
        if (spelling) edits.push([key.start + head.length - spelling.length, key.start + head.length])
      }
    }
  }
  if (!edits.length) return text
  let offset = 0; const parts = []
  for (const [from, to] of edits.sort((a, b) => a[0] - b[0])) {
    parts.push(text.slice(offset, from), '"publicConfigField' + from + '"')
    offset = to
  }
  return parts.join('') + text.slice(offset)
}
