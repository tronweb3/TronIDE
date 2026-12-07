/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const {
  UUPS_PROXY_ABI,
  UUPS_PROXY_BYTECODE_V4,
  UUPS_PROXY_BYTECODE_V5,
  UUPS_PROXY_DEPLOYED_BYTECODE_V4,
  UUPS_PROXY_DEPLOYED_BYTECODE_V5
} = require('./uups-proxy-constants')

const { usesModernProxy } = require('./uups-proxy-core')

function createProxyContract (implementationContract, txHelper) {
  const modern = usesModernProxy(implementationContract.abi)
  const bytecode = modern ? UUPS_PROXY_BYTECODE_V5 : UUPS_PROXY_BYTECODE_V4
  const deployedBytecode = modern ? UUPS_PROXY_DEPLOYED_BYTECODE_V5 : UUPS_PROXY_DEPLOYED_BYTECODE_V4
  const object = {
    abi: UUPS_PROXY_ABI,
    evm: {
      bytecode: { object: bytecode, linkReferences: {} },
      deployedBytecode: { object: deployedBytecode }
    }
  }

  return {
    name: 'ERC1967Proxy',
    contract: implementationContract.contract,
    compiler: implementationContract.compiler,
    abi: UUPS_PROXY_ABI,
    bytecodeObject: bytecode,
    bytecodeLinkReferences: {},
    object,
    deployedBytecode: object.evm.deployedBytecode,
    getConstructorInterface: () => txHelper.getConstructorInterface(UUPS_PROXY_ABI),
    getConstructorInputs: () => txHelper.inputParametersDeclarationToString(UUPS_PROXY_ABI[0].inputs),
    isOverSizeLimit: () => deployedBytecode.length / 2 > 24576,
    proxyVersion: modern ? '5.x' : '4.x'
  }
}

module.exports = { createProxyContract }
