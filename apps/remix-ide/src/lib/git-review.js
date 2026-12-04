'use strict'

// Match directory segments at any depth (compiler output lives in contracts/artifacts).
function isGeneratedGitPath (filepath) {
  return /(?:^|\/)(?:\.deps|artifacts|cache|build|dist|node_modules)\//.test(String(filepath || '').replace(/\\/g, '/'))
}

module.exports = { isGeneratedGitPath }
