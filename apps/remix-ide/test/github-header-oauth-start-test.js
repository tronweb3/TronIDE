'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { compileFunction } = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/app/ui/landing-page/landing-page.js'), 'utf8')
const ast = ts.createSourceFile('landing-page.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
let connectMethod
let runHomeAction
let sharedStart
function visit (node) {
  if (ts.isClassDeclaration(node) && node.name?.text === 'LandingPage') {
    connectMethod = node.members.find(member => member.name?.getText(ast) === 'connectGithub')
  }
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'runHomeAction') runHomeAction = node.initializer
  if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && node.left.name.text === '_connectGithubOAuth' && ts.isArrowFunction(node.right)) sharedStart = node.right
  ts.forEachChild(node, visit)
}
visit(ast)
assert.ok(connectMethod && runHomeAction && sharedStart, 'Exercise the shipped Home method and shared gate, not a copied bridge')

async function fixture (action) {
  const { HomeActionGate } = await import('../src/app/ui/landing-page/home-action-gate.js')
  const warnings = []
  const notices = []
  const home = { _homeActionGate: new HomeActionGate({ cooldownMs: 0 }) }
  home.connectGithub = compileFunction(connectMethod.body.getText(ast).slice(1, -1), []).bind(home)
  const run = compileFunction(`return (${runHomeAction.getText(ast)})`, ['console', 'tooltip', 'homeActionErrorMessage']).call(home, { warn: (...args) => warnings.push(args) }, message => notices.push(require('../../../libs/remix-ui/i18n/messages').englishMessage(message)), require('../src/lib/home-notification').homeActionErrorMessage)
  home._connectGithubOAuth = compileFunction(`return (${sharedStart.getText(ast)})`, ['runHomeAction', 'connectGithubOAuth']).call(home, run, action)
  return { home, warnings, notices }
}

function deferred () {
  const controls = {}
  const promise = new Promise((resolve, reject) => { controls.resolve = resolve; controls.reject = reject })
  return { promise, ...controls }
}

test('header OAuth start acknowledges immediately while the actual shared flow is pending', async () => {
  const result = deferred()
  let calls = 0
  const { home } = await fixture(() => { calls++; return result.promise })
  try {
    const acknowledgement = home.connectGithub()
    assert.equal(calls, 1, 'the popup action starts synchronously, preserving the user gesture')
    assert.deepEqual(acknowledgement, { started: true }, 'acknowledgement is not a connection-success result or a pending OAuth promise')
    assert.equal(home._homeActionGate.actions.get('github-oauth-connect').pending, true)
    result.resolve('eventual connection')
    assert.equal(await home._homeActionGate.actions.get('github-oauth-connect').promise, 'eventual connection')
  } finally { result.resolve(); home._homeActionGate.clear() }
})

test('repeated header starts retain in-flight gate deduplication and allow later reconnect', async () => {
  const result = deferred()
  let calls = 0
  const { home } = await fixture(() => { calls++; return result.promise })
  try {
    const first = home.connectGithub()
    const duplicate = home.connectGithub()
    assert.equal(calls, 1, 'two start commands must not open two account choosers')
    assert.deepEqual(first, { started: true })
    assert.deepEqual(duplicate, { started: true })
    result.resolve('connected')
    await home._homeActionGate.actions.get('github-oauth-connect').promise
    assert.deepEqual(home.connectGithub(), { started: true })
    assert.equal(calls, 2, 'a settled flow can start a deliberate reconnect')
  } finally { result.resolve(); home._homeActionGate.clear() }
})

test('a missing Home flow remains an immediate not-ready error, not a start acknowledgement', async () => {
  const { home } = await fixture(() => Promise.resolve())
  home._connectGithubOAuth = null
  assert.throws(() => home.connectGithub(), /Home is still loading\. Try again\./)
  assert.equal(home._homeActionGate.actions.size, 0)
})

test('a late flow rejection stays owned by the existing Home error handler after start acknowledgement', async () => {
  const result = deferred()
  const failure = new Error('synthetic flow failure')
  const { home, warnings, notices } = await fixture(() => result.promise)
  try {
    const acknowledgement = home.connectGithub()
    // Observe the actual shared wrapper: it owns late failures independently
    // of the caller ack. Public tests assert the specific OAuth cancel UI.
    const ownedFlow = home._connectGithubOAuth()
    result.reject(failure)
    await ownedFlow
    assert.deepEqual(acknowledgement, { started: true })
    assert.ok(warnings.some(args => args[1] === failure), 'the existing catch still receives the real error')
    assert.ok(notices.includes('synthetic flow failure'), 'an unhandled late Home failure also gives the user feedback')
    assert.equal(home._homeActionGate.actions.get('github-oauth-connect').pending, false)
  } finally { result.resolve(); home._homeActionGate.clear() }
})
