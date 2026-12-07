/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const names = new Set(['home', 'settings', 'filePanel', 'solidity', 'udapp', 'solidityStaticAnalysis', 'solidityUnitTesting', 'debugger', 'pluginManager', 'manager', 'git', 'gitPanel', 'contractVerification', 'solidityUml', 'globalSearch', 'remixd', 'slither', 'restorebackupzip'])
module.exports = { isBuiltinPanel: name => names.has(name) }
