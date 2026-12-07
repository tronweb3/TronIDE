'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')
const fs = require('node:fs')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const { TronWeb, utils: tronUtils } = require('tronweb')
const filename = path.resolve(__dirname, '../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js')
const loaded = new Module(filename, module)
loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename)
const { buildDappProject, normalizeAddress, validateDappProject } = loaded.exports
const account = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
const entry = (name, inputs) => ({ type: 'function', name, stateMutability: 'pure', inputs, outputs: [{ type: 'uint256' }] })

test('project inspection rejects replaced or unsandboxed preview documents', () => {
  const project = buildDappProject({ address: account, network: 'nile', abi: [entry('read', [])] })
  assert.equal(validateDappProject(project.files).ok, true)
  for (const html of ['<h1>Imported, untrusted document</h1>', '<h1>Handwritten</h1><!--' + project.files['preview.html'] + '-->', '<!--' + project.files['preview.html'], project.files['preview.html'].replace('sandbox="allow-scripts"', 'sandbox="allow-scripts allow-same-origin"'), '<textarea>' + project.files['preview.html'] + '</textarea>', '<template>' + project.files['preview.html'] + '</template>', '<script>document.body.textContent = "Handwritten"</script>' + project.files['preview.html']]) {
    const validation = validateDappProject({ ...project.files, 'preview.html': html })
    assert.equal(validation.ok, false)
    assert.ok(validation.errors.some(error => /preview/.test(error)))
  }
})

test('generated previews preserve dollar replacement tokens as literal metadata', () => {
  const label = "Display $$ $& $' $`"
  for (const [contractName, name] of [['NormalControl', 'read'], ['Wallet$$', 'read'], ['Control', 'read$$'], [label, 'read']]) {
    const project = buildDappProject({ address: account, network: 'nile', contractName, abi: [entry(name, [{ name: label, type: 'uint256' }])] })
    assert.equal(validateDappProject(project.files).ok, true)
    const sourceLiteral = project.files['preview.html'].match(/\.srcdoc=("[\s\S]*")<\/script>/)[1]
    const dom = new JSDOM(JSON.parse(sourceLiteral), { runScripts: 'dangerously' })
    try {
      assert.equal(dom.window.document.getElementById('contract').textContent, contractName + ' · ' + account)
      assert.equal(dom.window.document.querySelector('.signature').textContent, name + '(uint256)')
      assert.ok(dom.window.document.querySelector('.inputs label').textContent.includes(label))
    } finally { dom.window.close() }
  }
  assert.throws(() => buildDappProject({ address: account, network: 'nile', abi: [entry('read$&', [])] }), /Solidity identifier/)
})

test('generated ABI decodes indexed events and custom errors like the original compiler ABI', () => {
  // The pinned dev dependency is available before CI downloads browser assets.
  const compiler = require('solc')
  const output = JSON.parse(compiler.compile(JSON.stringify({ language: 'Solidity', sources: { 'Abi.sol': { content: 'pragma solidity ^0.8.0; contract Abi { event Mark(uint indexed key,uint value); error Denied(uint code); function get() external pure returns(uint){return 7;} }' } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } })))
  const abi = output.contracts['Abi.sol'].Abi.abi
  const { Interface } = require('ethers').utils
  const original = new Interface(abi)
  const project = buildDappProject({ address: account, network: 'nile', abi })
  const delivered = JSON.parse(project.files['dapp-manifest.json']).contract.abi
  const consumer = new Interface(delivered)
  const log = original.encodeEventLog(original.getEvent('Mark'), [12, 34])
  assert.deepEqual(consumer.decodeEventLog('Mark', log.data, log.topics).map(String), ['12', '34'])
  assert.equal(consumer.parseError(original.encodeErrorResult('Denied', [9])).args[0].toString(), '9')
  assert.equal(project.functions.length, 1)
})
async function fixture (abi) {
  const project = buildDappProject({ address: account, network: 'nile', abi })
  const dom = new JSDOM(project.files['index.html'], { runScripts: 'outside-only', url: 'https://qa.invalid/' })
  const tw = new TronWeb({ fullHost: 'https://nile.trongrid.io' })
  tw.setAddress(account)
  for (const provider of [tw.fullNode, tw.solidityNode, tw.eventServer]) provider.request = async () => { throw new Error('Network disabled') }
  tw.trx.sign = tw.trx.sendRawTransaction = async () => { throw new Error('Wallet disabled') }
  const calls = []
  tw.transactionBuilder.triggerSmartContract = async (_address, selector, options) => {
    calls.push({ selector, parameter: options.rawParameter.replace(/^0x/, '') })
    return { constant_result: ['0'.repeat(64)] }
  }
  dom.window.tronWeb = tw
  dom.window.eval(project.files['app.js'])
  return { dom, calls, project, invoke: async (index, values) => {
    const card = dom.window.document.querySelectorAll('.function-card')[index]
    card.querySelectorAll('input').forEach((input, i) => { input.value = values[i] })
    await card.querySelector('button').onclick()
    return card.querySelector('pre').textContent
  } }
}
test('DApp accepts explicit booleans and rejects typos instead of sending false', async () => {
  const f = await fixture([entry('flag', [{ name: 'enabled', type: 'bool' }])])
  try {
    await f.invoke(0, ['true ']); assert.equal(f.calls[0].parameter, '0'.repeat(63) + '1')
    await f.invoke(0, ['false']); assert.equal(f.calls[1].parameter, '0'.repeat(64))
    assert.match(await f.invoke(0, ['tru']), /Use true or false/)
    assert.match(await f.invoke(0, ['']), /Use true or false/)
    assert.equal(f.calls.length, 2, 'invalid values never reach the transport')
  } finally { f.dom.window.close() }
})
test('DApp parses tuples and nested arrays without rounding large integers', async () => {
  const pair = { name: 'pair', type: 'tuple', components: [{ name: 'a', type: 'uint256' }, { name: 'b', type: 'bool' }] }
  const f = await fixture([entry('pair', [pair]), entry('pairs', [{ ...pair, type: 'tuple[]' }])])
  try {
    assert.doesNotMatch(await f.invoke(0, ['["9007199254740993",true]']), /Error:/)
    assert.ok(f.calls[0].parameter.startsWith(BigInt('9007199254740993').toString(16).padStart(64, '0')))
    assert.doesNotMatch(await f.invoke(1, ['[["9007199254740993",false],[2,true]]']), /Error:/)
    assert.match(await f.invoke(0, ['[9007199254740993,true]']), /quoted decimal strings/)
    assert.match(await f.invoke(0, ['[1,"tru"]']), /Use true or false/)
    assert.match(await f.invoke(0, ['[1]']), /Expected a tuple/)
    assert.equal(f.calls.length, 2)
  } finally { f.dom.window.close() }
})
test('DApp calls the selected overload, including different tuple components', async () => {
  const tuple = type => ({ name: 'value', type: 'tuple', components: [{ name: 'value', type }] })
  const f = await fixture([entry('pick', [{ type: 'uint256' }]), entry('pick', [{ type: 'address' }]), entry('select', [tuple('bool')]), entry('select', [tuple('uint256')])])
  try {
    assert.doesNotMatch(await f.invoke(0, ['7']), /Error:/)
    assert.doesNotMatch(await f.invoke(1, [account]), /Error:/)
    assert.doesNotMatch(await f.invoke(2, ['[true]']), /Error:/)
    assert.doesNotMatch(await f.invoke(3, ['[7]']), /Error:/)
    assert.deepEqual(f.calls.map(call => call.selector), ['pick(uint256)', 'pick(address)', 'select((bool))', 'select((uint256))'])
    assert.equal(new Set([...f.dom.window.document.querySelectorAll('pre')].map(node => node.id)).size, 4)
  } finally { f.dom.window.close() }
})
test('DApp address normalization is checksum-aware and idempotent', () => {
  const hex = TronWeb.address.toHex(account)
  for (const input of [account, hex, '0x' + hex, '0X' + hex, ' ' + hex + ' ']) {
    const normalized = normalizeAddress(input)
    assert.ok(TronWeb.isAddress(normalized))
    assert.equal(normalizeAddress(normalized), normalized)
    assert.equal(buildDappProject({ address: normalized, network: 'nile', abi: [entry('get', [])] }).manifest.contract.address, normalized)
  }
  for (const input of [account.slice(0, -1) + 'c', '0x' + hex.slice(2), hex + '0', account + 'garbage', {}, null]) assert.equal(normalizeAddress(input), null)
})

function walletFixture (url = 'https://qa.invalid/') {
  const project = buildDappProject({ address: account, network: 'nile', abi: [entry('read', []), { ...entry('write', []), stateMutability: 'nonpayable' }] })
  const dom = new JSDOM(project.files['index.html'], { runScripts: 'outside-only', url })
  const calls = []
  const contract = {
    'read()': () => ({ call: async () => { calls.push('read'); return 7 } }),
    'write()': () => ({ send: async () => { calls.push('write'); return 'mock-tx' } })
  }
  const wallet = { defaultAddress: { base58: account }, fullNode: { host: 'https://nile.trongrid.io' }, contract: async () => contract }
  dom.window.tronWeb = wallet
  dom.window.eval(project.files['app.js'])
  return { dom, wallet, contract, calls, buttons: [...dom.window.document.querySelectorAll('.action')] }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('generated DApp coalesces pending wallet connections and recovers after rejection', async () => {
  const f = walletFixture()
  try {
    let rejectConnection; let requests = 0
    f.dom.window.tronLink = { request: () => { requests++; return new Promise((resolve, reject) => { rejectConnection = reject }) } }
    const button = f.dom.window.document.getElementById('connect')
    const pending = button.onclick()
    assert.equal(button.disabled, true)
    assert.match(button.textContent, /Connecting/)
    await button.onclick()
    assert.equal(requests, 1)
    rejectConnection(new Error('Synthetic rejection')); await pending
    assert.equal(button.disabled, false)
    assert.match(f.dom.window.document.getElementById('status').textContent, /Synthetic rejection/)
  } finally { f.dom.window.close() }
})

test('generated connect handles legacy rejection, pending and locked states without claiming success', async () => {
  for (const [response, message] of [[{ code: 4001, message: 'User rejected the request' }, /rejected/i], [{ code: 4000 }, /pending/i], ['', /unlock|account/i], [{ code: 200 }, /account/i]]) {
    const f = walletFixture()
    try {
      f.wallet.defaultAddress.base58 = ''
      f.dom.window.tronLink = { request: async () => response }
      await f.dom.window.document.getElementById('connect').onclick()
      const status = f.dom.window.document.getElementById('status')
      assert.doesNotMatch(status.textContent, /^Connected:/)
      assert.match(status.textContent, message)
      assert.equal(f.buttons[1].disabled, true)
      assert.deepEqual(f.calls, [])
    } finally { f.dom.window.close() }
  }
  for (const modern of [false, true]) {
    const f = walletFixture()
    try {
      const requested = []
      if (modern) f.dom.window.tron = { tronWeb: f.wallet, request: async value => { requested.push(value.method); return [account] } }
      else f.dom.window.tronLink = { request: async value => { requested.push(value.method); return { code: 200 } } }
      await f.dom.window.document.getElementById('connect').onclick()
      assert.match(f.dom.window.document.getElementById('status').textContent, /^Connected:/)
      assert.deepEqual(requested, [modern ? 'eth_requestAccounts' : 'tron_requestAccounts'])
      assert.equal(f.buttons[1].disabled, false)
    } finally { f.dom.window.close() }
  }
})

test('DApp accepts Solidity dollar identifiers and invokes their full signatures', async () => {
  const f = await fixture([entry('$read', []), entry('read$Value', [])])
  try {
    assert.deepEqual(f.project.functions.map(fn => fn.signature), ['$read()', 'read$Value()'])
    assert.doesNotMatch(await f.invoke(0, []), /Error:/)
    assert.doesNotMatch(await f.invoke(1, []), /Error:/)
    assert.deepEqual(f.calls.map(call => call.selector), ['$read()', 'read$Value()'])
  } finally { f.dom.window.close() }
})

test('DApp ABI limit rejects incomplete generation and validates oversized saved projects', () => {
  const abi = Array.from({ length: 256 }, (_, index) => entry('read' + index, []))
  const project = buildDappProject({ address: account, network: 'nile', abi })
  assert.equal(project.manifest.contract.abi.length, 256)
  assert.equal(project.functions.at(-1).name, 'read255')
  abi.push(entry('read256', []))
  assert.throws(() => buildDappProject({ address: account, network: 'nile', abi }), /256-entry limit/)
  project.manifest.contract.abi = abi
  project.files['dapp-manifest.json'] = JSON.stringify(project.manifest)
  const validation = validateDappProject(project.files)
  assert.equal(validation.ok, false)
  assert.match(validation.errors.join(' '), /256-entry limit/)
  assert.deepEqual(validation.functions, [])
})

test('DApp display preserves nested ABI BigInts without rounding or flattening', async () => {
  const f = walletFixture()
  try {
    const abi = { outputs: [{ type: 'tuple', components: [{ type: 'uint256', name: 'amount' }, { type: 'string', name: 'memo' }, { type: 'uint256[]', name: 'series' }] }] }
    const amount = (2n ** 200n) + 1n
    const decoded = tronUtils.abi.decodeParamsV2ByABI(abi, tronUtils.abi.encodeParamsV2ByABI({ inputs: abi.outputs }, [[amount, 'memo,with,commas', [1n, 2n]]]))[0]
    f.contract['read()'] = () => ({ call: async () => decoded })
    await f.buttons[0].onclick()
    assert.deepEqual(JSON.parse(f.dom.window.document.querySelector('pre').textContent), [amount.toString(), 'memo,with,commas', ['1', '2']])
    f.contract['read()'] = () => ({ call: async () => 0n })
    await f.buttons[0].onclick()
    assert.equal(JSON.parse(f.dom.window.document.querySelector('pre').textContent), '0')
  } finally { f.dom.window.close() }
})

test('DApp rechecks write safety on click and after asynchronous contract preparation', async () => {
  for (const change of [
    f => { f.wallet.fullNode.host = 'https://api.shasta.trongrid.io' },
    f => { f.wallet.fullNode.host = 'https://unknown.invalid' },
    f => { f.wallet.fullNode.host = 'https://nile.trongrid.io.example.invalid' },
    f => { f.wallet.defaultAddress.base58 = '' },
    f => { f.dom.window.tronWeb = null }
  ]) {
    for (const duringPreparation of [false, true]) {
      const f = walletFixture()
      try {
        let finish
        if (duringPreparation) f.wallet.contract = () => new Promise(resolve => { finish = resolve })
        if (!duringPreparation) change(f)
        f.buttons[1].click()
        if (duringPreparation) { change(f); finish(f.contract) }
        await tick()
        assert.deepEqual(f.calls, [], 'unsafe writes never reach send')
        assert.match(f.dom.window.document.getElementById('result-write()').textContent, /Error:/)
        assert.equal(f.buttons[1].disabled, true)
      } finally { f.dom.window.close() }
    }
  }
})

test('DApp rejects account/provider changes and programmatic preview writes', async () => {
  for (const change of [
    f => { f.wallet.defaultAddress.base58 = 'different-account' },
    f => { f.dom.window.tronWeb = { ...f.wallet } }
  ]) {
    const f = walletFixture()
    try {
      let finish
      f.wallet.contract = () => new Promise(resolve => { finish = resolve })
      f.buttons[1].click(); change(f); finish(f.contract); await tick()
      assert.deepEqual(f.calls, [])
      assert.match(f.dom.window.document.getElementById('result-write()').textContent, /changed/)
    } finally { f.dom.window.close() }
  }
  const preview = walletFixture('https://qa.invalid/?preview=1')
  try {
    await preview.buttons[1].onclick()
    assert.deepEqual(preview.calls, [])
    assert.equal(preview.buttons[1].disabled, true)
  } finally { preview.dom.window.close() }
})

test('DApp read/write buttons recover after success or error and stay busy across refreshes', async () => {
  const f = walletFixture()
  try {
    for (const index of [0, 1]) {
      let finish
      f.wallet.contract = () => new Promise(resolve => { finish = resolve })
      f.buttons[index].click()
      assert.equal(f.buttons[index].disabled, true, 'disable before the first await')
      f.dom.window.tronideDapp.refreshNetwork()
      assert.equal(f.buttons[index].disabled, true)
      f.buttons[index].click()
      finish(f.contract); await tick()
      assert.equal(f.buttons[index].disabled, false)
      f.wallet.contract = async () => { throw new Error('offline') }
      f.buttons[index].click(); await tick()
      assert.equal(f.buttons[index].disabled, false, 'failure permits a retry')
      f.wallet.contract = async () => f.contract
      f.buttons[index].click(); await tick()
      assert.equal(f.buttons[index].disabled, false)
    }
    assert.deepEqual(f.calls, ['read', 'read', 'write', 'write'])
  } finally { f.dom.window.close() }
})

test('isolated preview disables both reads and writes and never suggests an unavailable wallet action', async () => {
  const f = walletFixture('https://qa.invalid/?preview=1')
  try {
    for (const button of f.buttons) {
      assert.equal(button.disabled, true)
      await button.onclick()
    }
    assert.deepEqual(f.calls, [])
    const status = f.dom.window.document.getElementById('status').textContent
    assert.match(status, /Preview only/)
    assert.match(status, /index.html/)
    assert.doesNotMatch(status, /Connect TronLink first/)
  } finally { f.dom.window.close() }
})

test('payable DApp values default to zero and convert decimal TRX to exact safe SUN', async () => {
  const abi = [{ ...entry('deposit', []), stateMutability: 'payable' }, { ...entry('legacy', []), stateMutability: undefined, payable: true }, { ...entry('write', []), stateMutability: 'nonpayable' }, entry('read', [])]
  const project = buildDappProject({ address: account, network: 'nile', abi })
  const dom = new JSDOM(project.files['index.html'], { runScripts: 'outside-only', url: 'https://qa.invalid/' })
  const sent = []
  const contract = Object.fromEntries(['deposit()', 'legacy()', 'write()'].map(signature => [signature, () => ({ send: async options => { sent.push({ signature, ...options }); return 'synthetic-tx' } })]))
  dom.window.tronWeb = { defaultAddress: { base58: account }, fullNode: { host: 'https://nile.trongrid.io' }, contract: async () => contract }
  dom.window.eval(project.files['app.js'])
  const cards = dom.window.document.querySelectorAll('.function-card')
  const input = cards[0].querySelector('[data-call-value]')
  try {
    assert.equal(input.value, '0')
    assert.equal(cards[1].querySelectorAll('[data-call-value]').length, 1, 'legacy payable ABI is supported')
    assert.equal(cards[2].querySelectorAll('input').length, 0, 'no new field on nonpayable methods')
    assert.equal(cards[3].querySelectorAll('input').length, 0, 'no new field on read methods')
    for (const [trx, sun] of [['0', 0], ['', 0], ['1.25', 1250000], ['0.000001', 1], ['9007199254.740991', Number.MAX_SAFE_INTEGER]]) {
      input.value = trx
      await cards[0].querySelector('button').onclick()
      assert.deepEqual(sent.at(-1), { signature: 'deposit()', feeLimit: 100000000, callValue: sun })
    }
    for (const value of ['-1', 'NaN', '1e3', '0.0000001', '9007199254.740992', '0x12']) {
      const count = sent.length
      input.value = value
      await cards[0].querySelector('button').onclick()
      assert.match(cards[0].querySelector('pre').textContent, /Error: Value \(TRX\)/)
      assert.equal(sent.length, count, 'invalid amounts never reach send')
      assert.equal(input.disabled, false)
    }
    await cards[2].querySelector('button').onclick()
    assert.deepEqual(sent.at(-1), { signature: 'write()', feeLimit: 100000000 }, 'nonpayable sends never receive callValue')
    let finish
    dom.window.tronWeb.contract = () => new Promise(resolve => { finish = resolve })
    input.value = '2'
    const pending = cards[0].querySelector('button').onclick()
    assert.equal(input.disabled, true, 'amount stays visible but cannot be edited while preparing the send')
    dom.window.tronWeb.fullNode.host = 'https://api.shasta.trongrid.io'
    finish(contract); await pending
    assert.equal(sent.at(-1).signature, 'write()', 'network changes block payable sends too')
  } finally { dom.window.close() }
})

test('DApp rejects invalid function names even beside valid functions', () => {
  const project = buildDappProject({ address: account, network: 'nile', abi: [entry('read', [])] })
  for (const name of ['qa"><img src=x onerror="document.body.dataset.qaInjected=1">', '', 'read()', ' read']) {
    const abi = [entry('read', []), entry(name, [])]
    assert.throws(() => buildDappProject({ address: account, network: 'nile', abi }), /Invalid ABI function name/)
    const files = { ...project.files, 'dapp-manifest.json': JSON.stringify({ ...project.manifest, contract: { ...project.manifest.contract, abi } }) }
    assert.equal(validateDappProject(files).ok, false)
  }
})

test('DApp rejects malformed imported ABI instead of generating broken or misclassified calls', () => {
  const fn = entry('read', [{ type: 'uint256', name: 'value' }])
  for (const abi of [[fn, fn], [fn, { ...fn, inputs: [{ type: 'uint', name: 'value' }] }],
    [{ ...fn, constant: 'false' }], [{ ...fn, stateMutability: 'View' }], [{ ...fn, payable: true }],
    [{ ...fn, inputs: {} }], ...['uint257', 'uint0', 'uint08', 'bytes33', 'bytes01', 'fixed08x01', 'address[0]', 'what'].map(type => [entry('read', [{ type }])])]) {
    assert.throws(() => buildDappProject({ address: account, network: 'nile', abi }), /ABI/)
  }
  for (const type of ['uint', 'uint8', 'int256', 'bytes32', 'address[2][]', 'trcToken']) {
    assert.equal(buildDappProject({ address: account, network: 'nile', abi: [entry('read', [{ type }])] }).functions.length, 1)
  }
})

test('DApp never writes a supported-entry-count ABI whose generated files cannot be exported', () => {
  const abi = Array.from({ length: 200 }, (_, i) => entry('operation' + i, Array.from({ length: 16 }, (_, j) => ({ type: 'uint256', name: 'arg' + j + 'x'.repeat(72) }))))
  assert.throws(() => buildDappProject({ address: account, network: 'nile', abi }), /size limit.*smaller ABI/)
})

test('DApp file validation never silently truncates the exported source', () => {
  const project = buildDappProject({ address: account, network: 'nile', abi: [entry('read', [])] })
  const files = { ...project.files, 'app.js': '// ' + 'x'.repeat(299997) }
  assert.equal(validateDappProject(files).ok, true, 'exact character limit is supported')
  files['app.js'] += '\nconst apiKey = "QA_SYNTHETIC_NOT_A_REAL_KEY";'
  const result = validateDappProject(files)
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /app.js.*300000/)
  assert.equal(result.files['app.js'], files['app.js'], 'validation preserves the original content')
})

test('DApp inspection rejects generated executable or preview bindings that disagree with metadata', () => {
  const project = buildDappProject({ address: account, network: 'nile', abi: [entry('read', [])] })
  for (const patch of [{ address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8' }, { network: 'mainnet' }, { abi: [entry('other', [])] }]) {
    const manifest = { ...project.manifest, contract: { ...project.manifest.contract, ...patch } }
    const result = validateDappProject({ ...project.files, 'dapp-manifest.json': JSON.stringify(manifest) })
    assert.equal(result.ok, false)
    assert.ok(result.errors.some(message => message.startsWith('app.js settings do not match')))
    assert.ok(result.errors.some(message => message.startsWith('preview.html settings do not match')))
  }
  const renamedMetadata = { ...project.manifest, generatedAt: '2026-10-12T00:00:00Z' }
  assert.equal(validateDappProject({ ...project.files, 'dapp-manifest.json': JSON.stringify(renamedMetadata) }).ok, true)
  assert.equal(validateDappProject(project.files).ok, true)
})

test('DApp allows bytes32 constants but still blocks secret assignments', () => {
  const project = buildDappProject({ address: account, network: 'nile', abi: [entry('read', [])] })
  const validate = content => validateDappProject({ ...project.files, 'app.js': content })
  assert.equal(validate('const ZERO_BYTES32 = "0x' + '0'.repeat(64) + '";').ok, true)
  assert.equal(validate('const privateKey = "0x' + '0'.repeat(64) + '";').ok, false)
  assert.equal(validate('const value = "0x' + 'a'.repeat(64) + '";').ok, true)
})

test('DApp follows legacy wallet changes without trusting message payload addresses', () => {
  const f = walletFixture()
  const notify = action => f.dom.window.dispatchEvent(new f.dom.window.MessageEvent('message', { data: { message: { action, data: { address: account, node: { fullNode: 'https://nile.trongrid.io' } } } } }))
  try {
    f.wallet.fullNode.host = 'https://api.shasta.trongrid.io'
    notify('setNode'); assert.equal(f.buttons[1].disabled, true)
    f.wallet.fullNode.host = 'https://nile.trongrid.io'
    notify('setNode'); assert.equal(f.buttons[1].disabled, false)
    f.wallet.defaultAddress.base58 = ''
    notify('setAccount'); assert.equal(f.buttons[1].disabled, true)
    f.wallet.defaultAddress.base58 = account
    notify('connectWeb'); assert.equal(f.buttons[1].disabled, false)
    f.dom.window.tronWeb = null
    notify('disconnectWeb'); assert.equal(f.buttons[1].disabled, true)
  } finally { f.dom.window.close() }
})

test('DApp follows modern provider chain and account changes', () => {
  const project = buildDappProject({ address: account, network: 'nile', abi: [{ ...entry('write', []), stateMutability: 'nonpayable' }] })
  const dom = new JSDOM(project.files['index.html'], { runScripts: 'outside-only', url: 'https://qa.invalid/' })
  const handlers = {}
  const wallet = { defaultAddress: { base58: account }, fullNode: { host: 'https://nile.trongrid.io' } }
  dom.window.tron = { tronWeb: wallet, on: (event, callback) => { handlers[event] = callback } }
  try {
    dom.window.eval(project.files['app.js'])
    const button = dom.window.document.querySelector('.action')
    assert.equal(button.disabled, false)
    wallet.fullNode.host = 'https://api.shasta.trongrid.io'
    handlers.chainChanged(); assert.equal(button.disabled, true)
    wallet.fullNode.host = 'https://nile.trongrid.io'
    handlers.chainChanged(); assert.equal(button.disabled, false)
    wallet.defaultAddress.base58 = ''
    handlers.accountsChanged(); assert.equal(button.disabled, true)
  } finally { dom.window.close() }
})

test('DApp inline preview cannot interpret ABI parameter text as a script terminator', () => {
  const marker = '</script><img src=x onerror="document.body.dataset.qaInjected=1">'
  const project = buildDappProject({ address: account, network: 'nile', contractName: marker, abi: [entry('read', [{ type: 'string', name: marker }])] })
  assert.equal(project.files['app.js'].includes('</script>'), false)
  assert.equal((project.files['preview.html'].match(/<\/script>/g) || []).length, 1)
  const dom = new JSDOM(project.files['index.html'], { runScripts: 'outside-only', url: 'https://qa.invalid/' })
  try {
    dom.window.eval(project.files['app.js'])
    assert.equal(dom.window.document.querySelector('.function-card input').dataset.name, marker)
    assert.equal(dom.window.document.querySelectorAll('img').length, 0)
  } finally { dom.window.close() }
})

test('DApp rejects unsupported ABI boundaries without silently changing signatures', () => {
  const make = abi => buildDappProject({ address: account, network: 'nile', abi })
  const args = count => Array.from({ length: count }, (_, i) => ({ name: 'p' + i, type: 'uint8' }))
  const supported = make([entry('many', args(64))])
  assert.equal(JSON.parse(supported.files['dapp-manifest.json']).contract.abi[0].inputs.length, 64)
  assert.throws(() => make([entry('many', args(65))]), /64-parameter limit/)
  assert.throws(() => make([{ ...entry('many', []), outputs: args(65) }]), /64-parameter limit/)
  assert.throws(() => make([entry('nested', [{ type: 'tuple', components: args(65) }])]), /64-parameter limit/)
  let tuple = { type: 'uint256' }
  for (let i = 0; i < 6; i++) tuple = { type: 'tuple', components: [tuple] }
  assert.ok(make([entry('depth', [tuple])]))
  tuple = { type: 'tuple', components: [tuple] }
  assert.throws(() => make([entry('depth', [tuple])]), /6-level limit/)
  assert.throws(() => make([entry('invalid', [null])]), /Invalid ABI parameter/)
})


test('DApp drops stale reads across account and network changes, including a switch back', async () => {
  const f = walletFixture()
  try {
    let finish
    f.contract['read()'] = () => ({ call: () => new Promise(resolve => { finish = resolve }) })
    const pending = f.buttons[0].onclick(); await tick()
    assert.match(f.buttons[0].textContent, /Reading/)
    assert.match(f.dom.window.document.querySelector('pre').textContent, /Reading/)
    f.wallet.fullNode.host = 'https://api.trongrid.io'
    f.dom.window.tronideDapp.refreshNetwork()
    assert.equal(f.buttons[0].disabled, true)
    f.wallet.fullNode.host = 'https://nile.trongrid.io'
    f.wallet.defaultAddress.base58 = 'other-account'
    f.dom.window.tronideDapp.refreshNetwork()
    f.contract['read()'] = () => ({ call: async () => 9 })
    await f.buttons[0].onclick()
    finish(7); await pending
    assert.equal(f.dom.window.document.querySelector('pre').textContent, '9')
  } finally { f.dom.window.close() }
})
test('DApp requires connected, verified context for reads and shows a receipt link without claiming confirmation', async () => {
  const f = walletFixture()
  try {
    f.wallet.defaultAddress.base58 = ''; f.dom.window.tronideDapp.refreshNetwork()
    assert.equal(f.buttons[0].disabled, true)
    await f.buttons[0].onclick(); assert.deepEqual(f.calls, [])
    f.wallet.defaultAddress.base58 = account; f.dom.window.tronideDapp.refreshNetwork()
    f.contract['write()'] = () => ({ send: async () => 'a'.repeat(64) })
    await f.buttons[1].onclick()
    const result = f.dom.window.document.getElementById('result-write()')
    assert.match(result.textContent, /submitted on TRON Nile/)
    assert.equal(result.querySelector('a').href, 'https://nile.tronscan.org/#/transaction/' + 'a'.repeat(64))
    assert.match(f.dom.window.document.querySelector('.fee-limit').textContent, /100 TRX/)
  } finally { f.dom.window.close() }
})
test('DApp filters larger ABIs and gives named tuple examples without extra forms', () => {
  const abi = Array.from({ length: 8 }, (_, i) => entry('read' + i, [{ name: 'config', type: 'tuple', components: [{ name: 'amount', type: 'uint256' }, { name: 'enabled', type: 'bool' }] }]))
  const project = buildDappProject({ address: account, network: 'nile', abi })
  const dom = new JSDOM(project.files['index.html'], { runScripts: 'outside-only', url: 'https://qa.invalid/' })
  try {
    dom.window.eval(project.files['app.js'])
    const filter = dom.window.document.getElementById('function-filter')
    assert.equal(filter.hidden, false)
    filter.value = 'read7'; filter.oninput()
    assert.equal(dom.window.document.querySelectorAll('.function-card:not([hidden])').length, 1)
    assert.match(dom.window.document.querySelector('.input-hint').textContent, /amount, enabled/)
    filter.value = 'missing'; filter.oninput()
    assert.equal(dom.window.document.getElementById('function-empty').hidden, false)
  } finally { dom.window.close() }
})

test('DApp retains a pending wallet write across context changes without allowing a duplicate', async () => {
  const f = walletFixture()
  try {
    let finish
    let sends = 0
    f.contract['write()'] = () => ({ send: () => { sends++; return new Promise(resolve => { finish = resolve }) } })
    const pending = f.buttons[1].onclick()
    await tick()
    assert.equal(f.buttons[1].disabled, true)
    f.wallet.defaultAddress.base58 = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
    f.dom.window.tronideDapp.refreshNetwork()
    assert.equal(f.buttons[1].disabled, true)
    await f.buttons[1].onclick()
    assert.equal(sends, 1)
    finish('ab'.repeat(32))
    await pending
    const result = f.dom.window.document.querySelector('[id="result-write()"]')
    assert.match(result.textContent, /Transaction submitted on TRON Nile/)
    assert.equal(result.querySelector('a').href, 'https://nile.tronscan.org/#/transaction/' + 'ab'.repeat(32))
    assert.equal(f.buttons[1].disabled, false)
  } finally { f.dom.window.close() }
})


test('DApp array examples have the required dimensions or fall back to a bounded format hint', async () => {
  const f = await fixture([entry('small', [{ type: 'uint256[2][2]' }]), entry('large', [{ type: 'uint256[9][2]' }])])
  try {
    const cards = f.dom.window.document.querySelectorAll('.function-card')
    const example = cards[0].querySelector('.input-hint code').textContent
    assert.deepEqual(JSON.parse(example), [['0', '0'], ['0', '0']])
    assert.doesNotMatch(await f.invoke(0, [example]), /Error:/)
    assert.equal(f.calls.length, 1, 'the displayed example encodes with the real TronWeb ABI consumer')
    assert.equal(cards[1].querySelector('.input-hint code'), null)
    assert.match(cards[1].querySelector('.input-hint').textContent, /matching the ABI structure/)
  } finally { f.dom.window.close() }
})
