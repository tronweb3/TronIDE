'use strict'
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const Module = require('node:module')
const ts = require('typescript')

// Execute the real moved guard. Only the existing tests' capability, clock,
// toast and confirmation-loading boundaries are injected; no policy copied.
function deploymentCompatibilityFixture (bindings) {
  const file = path.resolve(__dirname, '../../src/app/udapp/deployment-compatibility.js')
  const normal = Module.createRequire(file)
  const output = { exports: {} }
  const read = name => {
    if (name === './protocol-analysis-confirmation.js') return { confirmIncompleteDeployment: async (...args) => (await bindings.loadProtocolConfirmation()).confirmIncompleteDeployment(...args) }
    if (name === '../ui/tooltip') return bindings.toaster
    if (name === '../lib/prague-osaka-compatibility') return { ...normal(name), evaluateDeploymentCompatibility: bindings.evaluateDeploymentCompatibility, formatDeploymentCompatibilityMessage: bindings.formatDeploymentCompatibilityMessage }
    if (name.endsWith('/i18n/runtime')) return { ...normal(name), uiMessage: bindings.uiMessage }
    return normal(name)
  }
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  vm.runInNewContext(source, { module: output, exports: output.exports, require: read, Date: bindings.Date || Date, console, Promise })
  return { validateDeploymentCompatibility: output.exports.validateDeploymentCompatibility }
}
module.exports = { deploymentCompatibilityFixture }
