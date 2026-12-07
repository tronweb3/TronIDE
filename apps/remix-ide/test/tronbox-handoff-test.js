/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var childProcess = require('child_process')
var test = require('tape')
var root = path.resolve(__dirname, '../../..')
var fixtureRoot = path.join(root, 'apps/remix-ide/test/fixtures/tronbox-handoff')
var exporter = require('../src/app/tabs/runTab/model/tronbox-export.js')

test('TronBox does not turn raw calldata into an argument-free live method call', async function (t) {
  var scenario = { transactions: [
    { timestamp: 1, record: { type: 'constructor', contractName: 'Storage', parameters: [] } },
    { timestamp: 2, record: { type: 'function', to: 'created{1}', name: 'store', parameters: [], rawCalldata: '0x6057361d' + '2a'.padStart(64, '0') } }
  ] }
  var source = exporter.scenarioToMigration(scenario)
  t.match(source, /TODO:.*raw calldata/, 'the unsupported handoff is explicit')
  var calls = []
  var artifact = { deployed: async function () { return { store: function () { calls.push('wrong method call') } } } }
  var module = { exports: null }
  require('vm').runInNewContext(source, { module: module, artifacts: { require: function () { return artifact } } })
  await module.exports({ deploy: async function () { calls.push('deploy') } }, 'nile', [])
  t.deepEqual(calls, ['deploy'], 'the actual generated migration cannot silently send store() with no argument')
  t.match(exporter.README, /embedded.*not relocated/, 'opaque address limitation is documented')
  t.end()
})

test('TronBox handoff compatibility fixture pins the published toolchain', function (t) {
  var compatibility = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'compatibility.json'), 'utf8'))
  var scenario = JSON.parse(fs.readFileSync(path.join(fixtureRoot, compatibility.fixture), 'utf8'))
  var metadata = JSON.parse(fs.readFileSync(path.join(fixtureRoot, compatibility.metadataFixture), 'utf8'))
  var metadataSchema = JSON.parse(fs.readFileSync(path.resolve(fixtureRoot, compatibility.metadataSchema), 'utf8'))

  t.equal(compatibility.schemaVersion, 1, 'compatibility contract is versioned')
  t.equal(compatibility.tronboxVersion, '4.8.0', 'one published TronBox version is pinned')
  t.equal(compatibility.nodeVersion, require(path.join(root, 'package.json')).engines.node, 'CI and compatibility fixture use the project Node version')
  t.equal(compatibility.solcVersion, scenario.compilerVersion, 'export compiler matches the recorded fixture')
  t.deepEqual(compatibility.requiredGates, ['export_matches_fixture', 'metadata_schema', 'migration_syntax', 'migration_dry_run', 'tronbox_compile'], 'all compatibility gates are explicit')
  t.equal(metadataSchema.properties.schemaVersion.const, 1, 'the public metadata JSON Schema pins v1')
  t.equal(metadata.schemaVersion, exporter.TRONIDE_EXPORT_SCHEMA_VERSION, 'the shared metadata fixture uses the exporter schema version')
  t.deepEqual(metadata.compatibility.testedTronbox, { package: compatibility.tronboxPackage, version: compatibility.tronboxVersion }, 'metadata names the same published compatibility baseline')
  t.end()
})

test('runnable Recorder fixture translates without TODO loss or compiler drift', function (t) {
  var compatibility = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'compatibility.json'), 'utf8'))
  var scenario = JSON.parse(fs.readFileSync(path.join(fixtureRoot, compatibility.fixture), 'utf8'))
  var migration = exporter.scenarioToMigration(scenario)
  var config = exporter.tronboxConfig(compatibility.solcVersion)

  t.ok(migration.includes("artifacts.require('Storage')"), 'fixture requires the recorded contract')
  t.ok(migration.includes('await deployer.deploy(Storage)'), 'fixture preserves the deployment')
  t.ok(migration.includes('.store("42")'), 'fixture preserves the recorded interaction')
  t.notOk(migration.includes('TODO'), 'fully convertible fixture has no hidden TODO')
  t.ok(config.includes("version: '0.8.20'"), 'generated TronBox config pins the actual compiler')
  t.ok(exporter.README.includes('tronide-export.json'), 'exported README explains the public metadata file')
  t.ok(exporter.README.includes('tronbox@4.8.0'), 'exported README uses the tested published TronBox baseline')
  t.end()
})

test('TronBox migration generation rejects executable identifier and value injection', function (t) {
  var maliciousValue = {
    transactions: [{
      timestamp: 1,
      record: {
        type: 'constructor',
        contractName: 'Storage',
        parameters: [],
        value: '0, x: require("child_process").execSync("echo PWN")'
      }
    }]
  }
  t.throws(function () { exporter.scenarioToMigration(maliciousValue) }, /callValue must be a non-negative integer/, 'callValue is a numeric literal, not JavaScript source')
  t.throws(function () {
    exporter.scenarioToMigration({ transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: "Safe'); require('child_process').execSync('echo PWN');//", parameters: [] } }] })
  }, /Unsafe contract name/, 'artifact identifiers cannot escape the generated require statement')
  t.throws(function () {
    exporter.scenarioToMigration({
      transactions: [
        { timestamp: 1, record: { type: 'constructor', contractName: 'Storage', parameters: [] } },
        { timestamp: 2, record: { type: 'function', to: 'created{1}', name: 'store; require("child_process")', parameters: [] } }
      ]
    })
  }, /Unsafe method name/, 'method identifiers cannot inject statements into a migration')
  t.end()
})

test('TronBox migration preserves transaction options and fences unsupported metadata', function (t) {
  var payable = exporter.scenarioToMigration({ transactions: [{
    timestamp: 1,
    record: {
      type: 'constructor',
      contractName: 'Payable',
      parameters: [],
      callValue: '100',
      feeLimit: '123',
      userFeePercentage: 5,
      originEnergyLimit: 100
    }
  }] })
  t.ok(payable.includes('await deployer.deploy(Payable, { callValue: 100, feeLimit: 123, userFeePercentage: 5, originEnergyLimit: 100 });'), 'payable deployment keeps call value and fee/resource options')

  var trc10Call = exporter.scenarioToMigration({ transactions: [
    { timestamp: 1, record: { type: 'constructor', contractName: 'Storage', parameters: [] } },
    { timestamp: 2, record: {
      type: 'function',
      to: 'created{1}',
      name: 'pay',
      parameters: ['7'],
      callValue: '3',
      tokenId: '1000001',
      tokenValue: '2',
      feeLimit: '123',
      userFeePercentage: 5,
      originEnergyLimit: 100
    } }
  ] })
  t.ok(trc10Call.includes('await storage.pay("7", { callValue: 3, feeLimit: 123, userFeePercentage: 5, originEnergyLimit: 100, tokenId: 1000001, tokenValue: 2 });'), 'function calls keep TRX, TRC10 and resource options')

  var trc10Constructor = exporter.scenarioToMigration({ transactions: [{
    timestamp: 1,
    record: { type: 'constructor', contractName: 'Token', parameters: [], tokenId: '1000001', tokenValue: '2' }
  }] })
  t.ok(trc10Constructor.includes('TODO: TRON IDE recorded deployment metadata'), 'unsupported constructor metadata is disclosed')
  t.ok(trc10Constructor.includes('// await deployer.deploy(Token);'), 'unsupported deployment is fenced instead of silently downgraded')
  t.notOk(trc10Constructor.includes('.deployed()'), 'unsupported deployment does not pretend an instance was created')

  var unsafeCallValue = exporter.scenarioToMigration({ transactions: [{
    timestamp: 1,
    record: { type: 'constructor', contractName: 'BigValue', parameters: [], callValue: '9007199254740993' }
  }] })
  t.ok(unsafeCallValue.includes('callValue=9007199254740993 exceeds JavaScript safe-integer range'), 'unsafe call value is disclosed with its exact amount')
  t.ok(unsafeCallValue.includes('// await deployer.deploy(BigValue);'), 'unsafe call value fences the deployment instead of rounding it')
  t.notOk(unsafeCallValue.includes('callValue: 9007199254740993'), 'unsafe call value is never emitted as a lossy JavaScript literal')

  t.throws(function () {
    exporter.scenarioToMigration({ transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: 'Payable', parameters: [], userFeePercentage: 101 } }] })
  }, /between 0 and 100/, 'invalid fee percentage is rejected')
  t.end()
})

test('TronBox migration uses collision-safe instance bindings', function (t) {
  var migration = exporter.scenarioToMigration({ transactions: [
    { timestamp: 1, record: { type: 'constructor', contractName: 'Class', parameters: [] } },
    { timestamp: 2, record: { type: 'constructor', contractName: 'Storage', parameters: [] } },
    { timestamp: 3, record: { type: 'constructor', contractName: 'storage', parameters: [] } }
  ] })
  t.ok(migration.includes('const instanceClass = await Class.deployed();'), 'reserved lower-case keyword is escaped')
  t.notOk(migration.includes('const class ='), 'reserved keyword is never emitted as a binding')
  t.ok(migration.includes('const storage2 = await Storage.deployed();'), 'instance name avoids a later lower-case artifact binding')
  t.ok(migration.includes('const storage3 = await storage.deployed();'), 'case-insensitive contract names remain distinct')
  t.end()
})

test('tronide-export.json generator is deterministic, versioned, and future-version aware', function (t) {
  var compatibility = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'compatibility.json'), 'utf8'))
  var scenario = JSON.parse(fs.readFileSync(path.join(fixtureRoot, compatibility.fixture), 'utf8'))
  var expected = JSON.parse(fs.readFileSync(path.join(fixtureRoot, compatibility.metadataFixture), 'utf8'))
  var metadata = exporter.createTronideExportMetadata({
    tronideVersion: '2.3.3',
    solcVersion: scenario.compilerVersion,
    solcSource: 'scenario',
    network: { source: 'scenario', provider: 'vm', name: 'JavaScript VM (Tron)', id: null },
    scenarioSource: { type: 'workspace-file', path: compatibility.fixture, schemaVersion: scenario.schemaVersion, transactionCount: scenario.transactions.length }
  })

  t.deepEqual(metadata, expected, 'generator matches the architecture-group fixture byte-for-byte after JSON parsing')
  t.deepEqual(exporter.validateTronideExportMetadata(metadata), { ok: true, errors: [] }, 'v1 fixture passes the public contract validator')
  t.equal(metadata.compatibility.apiBoundary, 'generated-project-files', 'interop depends only on public project files')
  t.notOk(Object.prototype.hasOwnProperty.call(metadata, 'privateApi'), 'no TronBox private API is represented')
  t.notOk(JSON.stringify(metadata).includes('TFixtureSender') || JSON.stringify(metadata).includes('"42"'), 'metadata summarizes the scenario without copying accounts or transaction arguments')
  t.equal(exporter.validateTronideExportMetadata({ ...metadata, additiveV1Field: true }).ok, true, 'v1 consumers ignore additive unknown fields')
  var future = { ...metadata, schemaVersion: 2, futureField: true }
  var futureValidation = exporter.validateTronideExportMetadata(future)
  t.equal(futureValidation.ok, false, 'a v1 reader rejects a future schema version instead of guessing')
  t.ok(futureValidation.errors.some(function (error) { return error.includes('unsupported schemaVersion') }), 'future-version failure is explicit')
  t.throws(function () {
    exporter.createTronideExportMetadata({ scenarioSource: { type: 'workspace-file', path: '../private.json' } })
  }, /safe relative path/, 'producer refuses an unsafe scenario source path')
  t.end()
})

test('TronBox handoff gate performs syntax and migration dry validation without network', function (t) {
  var result = childProcess.spawnSync(process.execPath, ['scripts/validate-tronbox-handoff.cjs'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TRONBOX_HANDOFF_SKIP_COMPILE: '1' }
  })
  t.equal(result.status, 0, `offline compatibility validation exits cleanly: ${result.stderr || ''}`)
  var report = JSON.parse(result.stdout)
  t.equal(report.gates.exportMatchesFixture, 'passed', 'exported files match the runnable fixture')
  t.equal(report.gates.metadataSchema, 'passed', 'versioned handoff metadata matches the public fixture')
  t.equal(report.gates.migrationSyntax, 'passed', 'both migration scripts parse')
  t.equal(report.gates.migrationDryRun, 'passed', 'fake deployer executes the migration in order')
  t.equal(report.gates.tronboxCompile, 'skipped', 'unit test explicitly leaves the external compiler to its required CI job')
  t.deepEqual(report.dryRunCalls.map(function (call) { return `${call.type}:${call.contract}${call.method ? `.${call.method}` : ''}` }), ['deploy:Migrations', 'deploy:Storage', 'call:Storage.store'], 'dry run deploys and interacts in the recorded order')
  t.end()
})

test('CI runs the fixed-version TronBox compatibility gate as blocking work', function (t) {
  var github = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
  var packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

  t.equal(packageJson.scripts['test:tronbox-handoff'], 'node scripts/validate-tronbox-handoff.cjs', 'package script exposes the same local/CI gate')
  t.ok(github.includes('tronbox-handoff:') && github.includes('pnpm test:tronbox-handoff'), 'GitHub CI has a required compatibility job')
  if (fs.existsSync(path.join(root, '.gitlab-ci.yml'))) {
    var gitlab = fs.readFileSync(path.join(root, '.gitlab-ci.yml'), 'utf8')
    var gitlabCoreRunner = fs.readFileSync(path.join(root, 'scripts/run-core-tests-ci.sh'), 'utf8')
    t.ok(gitlabCoreRunner.includes('TRONBOX_HANDOFF_SKIP_COMPILE=1') && gitlab.includes('pnpm test:tronbox-handoff'), 'GitLab runs the offline handoff contract in the fast gate and the real compile in full review')
  } else {
    t.comment('GitLab TronBox assertions skipped in the public mirror')
  }
  t.notOk(github.includes('tronbox-handoff:\n    continue-on-error: true'), 'compatibility job is not allowed to fail')
  t.end()
})


test('TronBox exports legacy runtime cancellation metadata without disabling normal steps', async function (t) {
  var vm = require('vm')
  try {
    for (var cancelState of [{}, { isCancelled: function () { return false } }]) {
      var scenario = { transactions: [
        { timestamp: 1, record: { type: 'constructor', contractName: 'Storage', parameters: [], cancelState: cancelState } },
        { timestamp: 2, record: { type: 'function', to: 'created{1}', name: 'store', parameters: ['42'], cancelState: cancelState } }
      ] }
      var migration = exporter.scenarioToMigration(scenario)
      var calls = []
      var Storage = { deployed: async function () { return { store: async function (value) { calls.push(['store', value]) } } } }
      var sandbox = { module: { exports: {} }, artifacts: { require: function () { return Storage } } }
      vm.runInNewContext(migration, sandbox, { timeout: 1000 })
      await sandbox.module.exports({ deploy: async function () { calls.push(['deploy']) } })
      t.deepEqual(calls, [['deploy'], ['store', '42']], 'generated migration actually executes deploy and store, not just commented text')
      t.notOk(migration.includes('TODO'), 'runtime-only metadata does not fence successful steps')
      t.equal(scenario.transactions[0].record.cancelState, cancelState, 'legacy input is not mutated')
    }
    var guarded = exporter.scenarioToMigration({ transactions: [
      { timestamp: 1, record: { type: 'constructor', contractName: 'Storage', parameters: [], permissionId: 3, cancelState: {} } }
    ] })
    t.ok(guarded.includes('permissionId=3'), 'unsupported real permission metadata still explains the restriction')
    t.ok(guarded.includes('// await deployer.deploy(Storage);'), 'unsupported permission still fences deployment')
    t.notOk(guarded.includes('.deployed()'), 'fenced deployment still creates no instance binding')
  } catch (error) { t.fail(error.stack || error.message) }
  t.end()
})

test('TronBox runtime bindings cannot collide with Solidity contract or instance names', async function (t) {
  const names = ['artifacts', 'module', 'deployer', 'Deployer', 'Artifacts', 'Module', 'artifact_artifacts', 'toString']
  const scenario = { transactions: names.map((contractName, i) => ({ timestamp: i + 1, record: { type: 'constructor', contractName, parameters: [] } })) }
  const migration = exporter.scenarioToMigration(scenario)
  const deployed = []
  const context = { module: { exports: {} }, artifacts: { require: name => ({ name, deployed: async () => ({ address: name }) }) } }
  try {
    require('vm').runInNewContext(migration, context)
    await context.module.exports({ deploy: async contract => { deployed.push(contract.name) } })
    t.deepEqual(deployed, names, 'every artifact executes in recorded order without shadowing the runtime')
  } catch (error) { t.fail(error.message) }
  t.end()
})

test('TronBox preserves legal Solidity names that are reserved JavaScript bindings', async function (t) {
  const names = ['await', 'class', 'yield', 'artifact_await', 'artifact_await_', 'Class', 'instanceclass', 'arguments', 'eval', 'Storage']
  const transactions = names.flatMap((contractName, index) => {
    const timestamp = index * 2 + 1
    return [
      { timestamp, record: { type: 'constructor', contractName, parameters: [] } },
      { timestamp: timestamp + 1, record: { type: 'function', name: 'class', to: `created{${timestamp}}`, parameters: [String(index)] } }
    ]
  })
  const required = []
  const executed = []
  const context = { module: { exports: {} }, artifacts: { require: name => {
    required.push(name)
    return { name, deployed: async () => ({ class: async value => executed.push([name, value]) }) }
  } } }
  try {
    // Parse and execute the generated module, including strict-mode binding
    // rules. This catches alias collisions, not just a matching output string.
    require('vm').runInNewContext("'use strict';\n" + exporter.scenarioToMigration({ transactions }), context)
    await context.module.exports({ deploy: async contract => executed.push(['deploy', contract.name]) })
    t.deepEqual(required, names, 'artifact lookup keeps each exact original Solidity identity')
    t.deepEqual(executed, names.flatMap((name, index) => [['deploy', name], [name, String(index)]]), 'reserved members and colliding alias prefixes execute against their own instance')
  } catch (error) { t.fail(error.stack || error.message) }
  t.end()
})

test('TronBox encodes created references by ABI type, preserving literal text and tuple fields', async function (t) {
  const inputs = [{ type: 'string' }, { type: 'address[]' }, { type: 'tuple', components: [{ name: 'created{1}', type: 'string' }, { name: 'owner', type: 'address' }] }]
  const scenario = { abis: { c: [{ type: 'function', name: 'set', inputs }] }, transactions: [
    { timestamp: 1, record: { type: 'constructor', contractName: 'C', parameters: [] } },
    { timestamp: 2, record: { type: 'function', name: 'set', abi: 'c', inputs: '(string,address[],tuple)', to: 'created{1}', parameters: ['created{1}', ['created{1}'], { 'created{1}': 'created{999}', owner: 'created{1}' }] } }
  ] }
  let args
  const contract = { deployed: async () => ({ address: 'TNew', set: async (...values) => { args = values } }) }
  const context = { module: { exports: {} }, artifacts: { require: () => contract } }
  try {
    require('vm').runInNewContext(exporter.scenarioToMigration(scenario), context)
    await context.module.exports({ deploy: async () => {} })
    t.deepEqual(JSON.parse(JSON.stringify(args)), ['created{1}', ['TNew'], { 'created{1}': 'created{999}', owner: 'TNew' }], 'only address values become expressions')
  } catch (error) { t.fail(error.message) }
  t.end()
})


test('TronBox preserves Recorder gasLimit and refuses ambiguous tuple overloads', function (t) {
  var abi = ['uint8', 'uint256'].map(type => ({ type: 'function', name: 'pick', inputs: [{ type }], outputs: [], stateMutability: 'nonpayable' }))
  var scenario = { abis: { 0: abi }, transactions: [
    { timestamp: 1, record: { type: 'constructor', contractName: 'Overloaded', parameters: [], gasLimit: '0x17d78400' } },
    { timestamp: 2, record: { type: 'function', name: 'pick', inputs: '(uint8)', abi: 0, parameters: ['7'], to: 'created{1}', gasLimit: '0x17d78400' } }
  ] }
  var migration = exporter.scenarioToMigration(scenario)
  t.match(migration, /deployer.deploy\(Overloaded, \{ feeLimit: 400000000 \}\)/, 'hexadecimal fee cap is preserved on deployment')
  t.match(migration, /overloaded\["pick\(uint8\)"\]\("7", \{ feeLimit: 400000000 \}\)/, 'overload identity and call fee cap are preserved')
  scenario.transactions[0].record.feeLimit = '123'
  t.match(exporter.scenarioToMigration(scenario), /deployer.deploy\(Overloaded, \{ feeLimit: 123 \}\)/, 'explicit feeLimit takes precedence over the legacy alias')
  scenario.transactions[0].record.feeLimit = '9007199254740993'
  t.throws(() => exporter.scenarioToMigration(scenario), /safe-integer/, 'unsafe caps cannot round in generated JavaScript')
  delete scenario.transactions[0].record.feeLimit
  scenario.abis[0] = ['uint8', 'uint256'].map(type => ({ type: 'function', name: 'pick', inputs: [{ type: 'tuple', components: [{ name: 'x', type }] }], outputs: [] }))
  scenario.transactions[1].record.inputs = '(tuple)'
  scenario.transactions[1].record.parameters = [['7']]
  t.throws(() => exporter.scenarioToMigration(scenario), /Cannot identify the recorded overload/, 'lossy legacy tuple signature cannot select the first overload')
  scenario.transactions[1].record.inputs = '((uint8))'
  t.match(exporter.scenarioToMigration(scenario), /pick\(\(uint8\)\)/, 'a full tuple signature selects the exact overload')
  t.end()
})

test('TronBox fences opaque raw constructor arguments and dependent calls instead of deploying with no arguments', async function (t) {
  const scenario = {
    transactions: [
      { timestamp: 1, record: { type: 'constructor', contractName: 'RawBox', parameters: [], rawConstructorArgs: '0x' + '49'.padStart(64, '0') } },
      { timestamp: 2, record: { type: 'function', name: 'store', to: 'created{1}', parameters: ['74'] } },
      { timestamp: 3, record: { type: 'constructor', contractName: 'TypedBox', parameters: ['73'] } }
    ]
  }
  const migration = exporter.scenarioToMigration(scenario)
  const calls = []
  const context = {
    module: { exports: {} },
    artifacts: {
      require: name => ({
        name,
        deployed: async () => {
          calls.push(['instance', name])
          return { store: async () => { calls.push(['store', name]) } }
        }
      })
    }
  }
  try {
    require('vm').runInNewContext(migration, context)
    await context.module.exports({ deploy: async (contract, value) => { calls.push(['deploy', contract.name, value]) } })
    t.deepEqual(calls, [['deploy', 'TypedBox', '73'], ['instance', 'TypedBox']], 'normal typed deployment remains executable; opaque deployment and dependent writes are not')
    t.match(migration, /TODO:.*opaque raw constructor arguments/, 'the missing translation is explicit')
    t.match(migration, /TODO:.*store/, 'a dependent call is not silently rebound')
    t.match(exporter.README, /Opaque constructor bytes.*cannot be safely replayed/, 'handoff documents the supported replay path and explicit limit')
  } catch (error) { t.fail(error.stack || error.message) }
  t.end()
})

test('QA211 Recorder exports yield, await, export and debugger as callable members', async function (t) {
  const names = ['yield', 'await', 'export', 'debugger']
  const transactions = [{ timestamp: 1, record: { type: 'constructor', contractName: 'ReservedMethods', parameters: [] } },
    ...names.map((name, index) => ({ timestamp: index + 2, record: { type: 'function', name, to: 'created{1}', parameters: [String(index)] } }))]
  const calls = []
  const instance = Object.fromEntries(names.map(name => [name, async value => calls.push([name, value])]))
  const context = { module: { exports: {} }, artifacts: { require: () => ({ deployed: async () => instance }) } }
  try {
    require('vm').runInNewContext("'use strict';\n" + exporter.scenarioToMigration({ transactions }), context)
    await context.module.exports({ deploy: async () => {} })
    t.deepEqual(calls, names.map((name, index) => [name, String(index)]), 'exact original QA method names execute in recorded order')
  } catch (error) { t.fail(error.stack || error.message) }
  t.end()
})
