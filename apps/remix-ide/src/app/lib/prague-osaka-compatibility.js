/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const CAPABILITY_STATUS = Object.freeze({
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  UNKNOWN: 'unknown',
  UNSUPPORTED: 'unsupported',
  CHECKING: 'checking'
})

const API_CAPABILITY_DEFINITIONS = Object.freeze({
  nodeInfo: Object.freeze({
    id: 'nodeInfo',
    label: 'Node information',
    endpoint: 'wallet/getnodeinfo'
  }),
  chainParameters: Object.freeze({
    id: 'chainParameters',
    label: 'Chain parameters',
    endpoint: 'wallet/getchainparameters'
  }),
  bandwidthPrices: Object.freeze({
    id: 'bandwidthPrices',
    label: 'Bandwidth prices',
    endpoint: 'wallet/getbandwidthprices'
  }),
  energyPrices: Object.freeze({
    id: 'energyPrices',
    label: 'Energy prices',
    endpoint: 'wallet/getenergyprices'
  }),
  estimateEnergy: Object.freeze({
    id: 'estimateEnergy',
    label: 'Contract Energy estimation',
    endpoint: 'transactionBuilder.estimateEnergy'
  })
})

const TRON_DEPLOYMENT_RULES = Object.freeze({
  contractNameMaxBytes: 32,
  forbiddenHashFields: Object.freeze(['code_hash', 'trx_hash'])
})

const FEATURE_DEFINITIONS = Object.freeze({
  clz: Object.freeze({
    id: 'clz',
    label: 'CLZ opcode',
    upgrade: 'osaka',
    blocking: true
  }),
  p256: Object.freeze({
    id: 'p256',
    label: 'P-256 precompile (0x100)',
    upgrade: 'osaka',
    blocking: true
  }),
  history: Object.freeze({
    id: 'history',
    label: 'Prague history contract',
    upgrade: 'prague',
    blocking: true
  }),
  modexp: Object.freeze({
    id: 'modexp',
    label: 'MODEXP precompile (0x05)',
    upgrade: 'osaka',
    blocking: false
  })
})

const HISTORY_CONTRACT = BigInt('0x0000F90827F1C53a10cb7A02335B175320002935')
const P256_PRECOMPILE = BigInt('0x100')
const MODEXP_PRECOMPILE = BigInt('0x05')

function capability (key, status, value, reason) {
  return { key, status, value: value === undefined ? null : value, reason: reason || null }
}

function apiCapability (key, status, value, reason, source = 'node') {
  return { ...capability(key, status, value, reason), source }
}

function safeNodeText (value) {
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  return text ? text.slice(0, 160) : null
}

function safeCapabilityReason (value) {
  if (value === undefined || value === null) return null
  return String(value)
    .replace(/https?:\/\/[^\s)]+/gi, '[redacted endpoint]')
    .trim()
    .slice(0, 240) || null
}

function safeNodeNumber (value) {
  if (value === undefined || value === null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function normalizeNodeInfo (nodeInfo) {
  const info = nodeInfo && typeof nodeInfo === 'object' ? nodeInfo : {}
  const config = info.configNodeInfo && typeof info.configNodeInfo === 'object' ? info.configNodeInfo : {}
  const machine = info.machineInfo && typeof info.machineInfo === 'object' ? info.machineInfo : {}
  return {
    // Diagnostics normalize an already-normalized snapshot a second time.
    // Preserve its allowlisted scalar fields without copying the raw RPC data.
    codeVersion: safeNodeText(config.codeVersion ?? info.codeVersion),
    p2pVersion: safeNodeText(config.p2pVersion ?? info.p2pVersion),
    javaVersion: safeNodeText(machine.javaVersion ?? info.javaVersion),
    block: safeNodeText(info.block),
    solidityBlock: safeNodeText(info.solidityBlock),
    beginSyncNum: safeNodeNumber(info.beginSyncNum),
    currentConnectCount: safeNodeNumber(info.currentConnectCount),
    activeConnectCount: safeNodeNumber(info.activeConnectCount),
    passiveConnectCount: safeNodeNumber(info.passiveConnectCount)
  }
}

function normalizeApiValue (id, value) {
  if (value === undefined || value === null) return null
  if (id === 'chainParameters') {
    const count = safeNodeNumber(value && value.count)
    return count === null ? null : { count: Math.max(0, Math.min(10000, Math.floor(count))) }
  }
  if (id === 'bandwidthPrices' || id === 'energyPrices') {
    const present = Boolean(value && value.present)
    const activation = safeNodeNumber(value && value.activation)
    const unitSun = safeNodeNumber(value && value.unitSun)
    return {
      present,
      ...(activation !== null ? { activation: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(activation))) } : {}),
      ...(unitSun !== null ? { unitSun: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(unitSun))) } : {})
    }
  }
  if (id === 'estimateEnergy') return { source: safeNodeText(value && value.source) }
  return null
}

function normalizeApiCapability (id, state, fallback) {
  const definition = API_CAPABILITY_DEFINITIONS[id]
  if (!definition) return null
  if (state && typeof state === 'object' && typeof state.status === 'string') {
    return apiCapability(
      definition.endpoint,
      Object.values(CAPABILITY_STATUS).includes(state.status) ? state.status : CAPABILITY_STATUS.UNKNOWN,
      normalizeApiValue(id, state.value),
      safeCapabilityReason(state.reason),
      state.source || 'node'
    )
  }
  return apiCapability(definition.endpoint, fallback.status, normalizeApiValue(id, fallback.value), safeCapabilityReason(fallback.reason), fallback.source)
}

function createCheckingProtocolCapabilitySnapshot ({ provider, network, checkedAt, contextEpoch, endpoint, vmProfile } = {}) {
  return {
    provider: provider || null,
    network: network || null,
    checkedAt: checkedAt || null,
    contextEpoch: Number.isSafeInteger(contextEpoch) ? contextEpoch : null,
    endpoint: endpoint || null,
    vmProfile: vmProfile || null,
    node: normalizeNodeInfo(null),
    apis: Object.fromEntries(Object.entries(API_CAPABILITY_DEFINITIONS).map(([id, definition]) => [
      id,
      apiCapability(definition.endpoint, CAPABILITY_STATUS.CHECKING, null, null)
    ])),
    prague: capability('getAllowTvmPrague', CAPABILITY_STATUS.CHECKING),
    osaka: capability('getAllowTvmOsaka', CAPABILITY_STATUS.CHECKING)
  }
}

function createProtocolCapabilitySnapshot ({ provider, network, chainParameters, error, nodeInfo, nodeInfoError, apiCapabilities = {}, checkedAt, contextEpoch, endpoint, vmProfile } = {}) {
  const snapshot = createCheckingProtocolCapabilitySnapshot({ provider, network, checkedAt: checkedAt || Date.now(), contextEpoch, endpoint, vmProfile })
  if (provider === 'vm') {
    const reason = 'JavaScript VM does not advertise TRON chain upgrade parameters.'
    snapshot.apis = Object.fromEntries(Object.entries(API_CAPABILITY_DEFINITIONS).map(([id, definition]) => [
      id,
      apiCapability(definition.endpoint, CAPABILITY_STATUS.UNSUPPORTED, null, 'JavaScript VM does not expose node RPC capabilities.', 'vm')
    ]))
    snapshot.prague = capability('getAllowTvmPrague', CAPABILITY_STATUS.UNSUPPORTED, null, reason)
    snapshot.osaka = capability('getAllowTvmOsaka', CAPABILITY_STATUS.UNSUPPORTED, null, reason)
    return snapshot
  }

  snapshot.node = normalizeNodeInfo(nodeInfo)
  const nodeInfoFallback = nodeInfoError
    ? { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: nodeInfoError.message || 'Node information was not returned.' }
    : nodeInfo !== undefined
      ? { status: CAPABILITY_STATUS.ACTIVE, value: null, reason: null }
      : { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: 'Node information was not checked.' }

  if (chainParameters && !Array.isArray(chainParameters) && Array.isArray(chainParameters.chainParameter)) {
    chainParameters = chainParameters.chainParameter
  }
  if (error || !Array.isArray(chainParameters)) {
    const reason = error && error.message ? error.message : 'Chain parameters were not returned by the provider.'
    snapshot.prague = capability('getAllowTvmPrague', CAPABILITY_STATUS.UNKNOWN, null, reason)
    snapshot.osaka = capability('getAllowTvmOsaka', CAPABILITY_STATUS.UNKNOWN, null, reason)
    snapshot.apis = Object.fromEntries(Object.entries(API_CAPABILITY_DEFINITIONS).map(([id, definition]) => {
      if (id === 'nodeInfo') return [id, normalizeApiCapability(id, apiCapabilities[id], nodeInfoFallback)]
      if (apiCapabilities[id]) return [id, normalizeApiCapability(id, apiCapabilities[id], { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: 'The capability probe did not return a result.' })]
      if (id === 'chainParameters') return [id, apiCapability(definition.endpoint, CAPABILITY_STATUS.UNKNOWN, null, reason)]
      return [id, apiCapability(definition.endpoint, CAPABILITY_STATUS.UNKNOWN, null, 'The capability was not checked.')]
    }))
    return snapshot
  }

  const byKey = new Map()
  chainParameters.forEach((entry) => {
    if (entry && typeof entry.key === 'string') byKey.set(entry.key, entry)
  })
  const fromParameter = (key) => {
    if (!byKey.has(key)) return capability(key, CAPABILITY_STATUS.UNSUPPORTED, null, `${key} is not exposed by this node.`)
    const entry = byKey.get(key)
    const value = entry.value === undefined || entry.value === null ? 0 : Number(entry.value)
    if (!Number.isFinite(value)) return capability(key, CAPABILITY_STATUS.UNKNOWN, null, `${key} returned an invalid value.`)
    return capability(key, value === 1 ? CAPABILITY_STATUS.ACTIVE : CAPABILITY_STATUS.INACTIVE, value)
  }

  snapshot.prague = fromParameter('getAllowTvmPrague')
  snapshot.osaka = fromParameter('getAllowTvmOsaka')
  const chainParameterValue = { count: chainParameters.length }
  snapshot.apis = Object.fromEntries(Object.entries(API_CAPABILITY_DEFINITIONS).map(([id, definition]) => {
    if (id === 'nodeInfo') return [id, normalizeApiCapability(id, apiCapabilities[id], nodeInfoFallback)]
    if (id === 'chainParameters') return [id, normalizeApiCapability(id, apiCapabilities[id], { status: CAPABILITY_STATUS.ACTIVE, value: chainParameterValue, reason: null })]
    return [id, normalizeApiCapability(id, apiCapabilities[id], { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: 'The capability was not checked.' })]
  }))
  return snapshot
}

// Diagnostic export is read-only and only used on demand. Keep its serializer
// off the cold-start path without deferring the synchronous deployment guard.
function createProtocolCapabilityDiagnostics (input) {
  return import(/* webpackChunkName: "protocol-diagnostics" */ './protocol-diagnostics.js').then(({ default: serialize }) => serialize(input, API_CAPABILITY_DEFINITIONS, CAPABILITY_STATUS, TRON_DEPLOYMENT_RULES, createCheckingProtocolCapabilitySnapshot, normalizeNodeInfo, normalizeApiCapability, safeNodeText, safeCapabilityReason))
}

function extractBytecodeObject (bytecode) {
  if (typeof bytecode === 'string') return bytecode
  if (bytecode && typeof bytecode.object === 'string') return bytecode.object
  return ''
}

function normalizeHexBytecode (bytecode) {
  let value = extractBytecodeObject(bytecode).trim().replace(/^0x/i, '')
  // Solidity uses a fixed-width 40-character placeholder until a library is
  // linked. Replacing only the canonical modern form preserves byte offsets
  // without treating arbitrary malformed input as executable bytecode.
  value = value.replace(/__\$[0-9a-fA-F]{34}\$__/g, '0'.repeat(40))
  if (value.length % 2 !== 0 || (value && !/^[0-9a-fA-F]+$/.test(value))) {
    return { valid: false, bytes: [], reason: 'Bytecode is not complete hexadecimal data.' }
  }
  const bytes = []
  for (let index = 0; index < value.length; index += 2) bytes.push(parseInt(value.slice(index, index + 2), 16))
  return { valid: true, bytes, reason: null }
}

function stripSolidityMetadata (bytes) {
  if (bytes.length < 4) return { bytes, stripped: false }
  const metadataLength = (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1]
  const metadataStart = bytes.length - metadataLength - 2
  const firstMetadataByte = bytes[metadataStart]
  const hasCborMapPrefix = firstMetadataByte >= 0xa0 && firstMetadataByte <= 0xbf
  const hasInvalidDelimiter = metadataStart > 0 && bytes[metadataStart - 1] === 0xfe
  if (metadataLength <= 0 || metadataStart <= 0 || !hasCborMapPrefix || !hasInvalidDelimiter) {
    return { bytes, stripped: false }
  }
  return { bytes: bytes.slice(0, metadataStart), stripped: true }
}

function parseInstructions (bytes) {
  const instructions = []
  for (let pc = 0; pc < bytes.length;) {
    const opcode = bytes[pc]
    const pushLength = opcode >= 0x60 && opcode <= 0x7f ? opcode - 0x5f : 0
    const pushData = bytes.slice(pc + 1, Math.min(bytes.length, pc + 1 + pushLength))
    instructions.push({ pc, opcode, pushData })
    pc += 1 + pushLength
  }
  return instructions
}

function constantFromBytes (bytes) {
  if (bytes.some(byte => byte == null)) return null
  let result = BigInt(0)
  bytes.forEach((byte) => { result = (result << BigInt(8)) + BigInt(byte) })
  return result
}

function popValues (stack, count) {
  for (let index = 0; index < count; index++) stack.pop()
}

function applyUnknownOperation (stack, pops, pushes) {
  popValues(stack, pops)
  for (let index = 0; index < pushes; index++) stack.push(null)
}

function stackEffect (opcode) {
  if (opcode >= 0x01 && opcode <= 0x07) return [2, 1]
  if (opcode === 0x08 || opcode === 0x09) return [3, 1]
  if (opcode === 0x0a || opcode === 0x0b) return [2, 1]
  if (opcode >= 0x10 && opcode <= 0x14) return [2, 1]
  if (opcode === 0x15) return [1, 1]
  if (opcode >= 0x16 && opcode <= 0x1d) return [opcode === 0x19 ? 1 : 2, 1]
  if (opcode === 0x1e) return [1, 1]
  if (opcode === 0x20) return [2, 1]
  if ([0x30, 0x32, 0x33, 0x34, 0x36, 0x38, 0x3a, 0x3d, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x4a, 0x58, 0x59, 0x5a].includes(opcode)) return [0, 1]
  if ([0x31, 0x35, 0x3b, 0x3f, 0x40, 0x49, 0x51, 0x54, 0x5c].includes(opcode)) return [1, 1]
  if ([0x37, 0x39, 0x3e, 0x5e].includes(opcode)) return [3, 0]
  if (opcode === 0x3c) return [4, 0]
  if (opcode === 0x50) return [1, 0]
  if ([0x52, 0x53, 0x55, 0x5d].includes(opcode)) return [2, 0]
  if (opcode >= 0xa0 && opcode <= 0xa4) return [2 + opcode - 0xa0, 0]
  if (opcode === 0xf0) return [3, 1]
  if (opcode === 0xf5) return [4, 1]
  return null
}

function callFeatureForTarget (target) {
  if (target === P256_PRECOMPILE) return FEATURE_DEFINITIONS.p256
  if (target === HISTORY_CONTRACT) return FEATURE_DEFINITIONS.history
  if (target === MODEXP_PRECOMPILE) return FEATURE_DEFINITIONS.modexp
  return null
}

function maskedAddressCandidates (instructions) {
  const candidates = []
  for (let index = 0; index + 2 < instructions.length; index++) {
    const targetPush = instructions[index]
    const maskPush = instructions[index + 1]
    const andInstruction = instructions[index + 2]
    if (targetPush.opcode < 0x60 || targetPush.opcode > 0x7f) continue
    if (maskPush.opcode !== 0x73 || maskPush.pushData.some((byte) => byte !== 0xff) || andInstruction.opcode !== 0x16) continue
    const target = constantFromBytes(targetPush.pushData)
    if (callFeatureForTarget(target)) candidates.push({ target, sourcePc: targetPush.pc })
  }
  return candidates
}

function reserveAnalysisWork (budget, bytes) {
  const cost = Math.ceil(bytes / 32)
  if (cost > budget.remaining) {
    budget.remaining = 0
    budget.limited = true
    return false
  }
  budget.remaining -= cost
  return true
}

// Follow jump edges with abstract stack constants. Solidity's ABI helpers
// carry both the call address and their return PC across JUMP/JUMPDEST; clearing
// the stack at either instruction loses optimized precompile calls. Merge only
// equal-height states with the same return destinations, and forget differing
// data constants rather than guessing that an arbitrary literal is a target.
function constantCallTargets (instructions, bytes, creation, budget) {
  // No calls, protocol opcodes or code-publishing sinks: recursion cannot
  // hide a dependency. Charge the linear scan, not every recursive stack.
  if (!instructions.some(i => [0x1e, 0xf0, 0xf5, 0xf1, 0xf2, 0xf4, 0xfa].includes(i.opcode)) && !(creation && instructions.some(i => i.opcode === 0xf3))) {
    return { calls: new Map(), regions: [], reachable: new Set(instructions.map(i => i.pc)), limited: !reserveAnalysisWork(budget, instructions.length * 32) }
  }
  const byPc = new Map(instructions.map((instruction, index) => [instruction.pc, index]))
  const destinations = new Set(instructions.filter(i => i.opcode === 0x5b).map(i => BigInt(i.pc)))
  const states = new Map()
  const work = []
  const calls = new Map()
  const word = (1n << 256n) - 1n
  const regions = new Map()
  const reachable = new Set()
  let unknownCode = false
  let unknownJump = false
  function enqueue (index, stack, memory) {
    if (index == null || index >= instructions.length || stack.length > 1024) return
    // A loop can change a copied byte on every visit, defeating state merging.
    // Bound retained patch identities as well as the number of instructions.
    if (!reserveAnalysisWork(budget, memory.reduce((size, entry) => size + (entry.patchKey?.length || 0), 0))) return
    const context = stack.map((v, i) => v && destinations.has(v.constant) ? i + ':' + v.constant : '').filter(Boolean).join(',')
    // An intact copy and an overwritten copy are different execution paths.
    // Joining them before CREATE would hide the intact path's dependency.
    const copies = memory.filter(entry => entry.code != null).map(entry => [entry.offset, entry.size, entry.code, entry.patchKey || ''].join(':')).join(',')
    const key = index + '/' + stack.length + '/' + context + '/' + copies
    const previous = states.get(key)
    let merged = stack
    if (previous) {
      merged = stack.map((value, i) => value && previous.stack[i] && value.constant === previous.stack[i].constant ? previous.stack[i] : null)
      memory = previous.memory.filter(entry => memory.some(other => entry.offset === other.offset && entry.size === other.size && entry.value === other.value && entry.code === other.code && entry.patchKey === other.patchKey))
      if (merged.every((value, i) => value === previous.stack[i]) && memory.length === previous.memory.length) return
    }
    states.set(key, { stack: merged, memory })
    work.push({ index, stack: merged, memory })
  }
  enqueue(0, [], [])
  // Breadth first prevents one recursive branch from starving its siblings.
  // Charge stack traversal too: a bounded instruction count alone still lets
  // deep states monopolize the main thread. Retain the existing work budget.
  let cursor = 0
  while (cursor < work.length && budget.remaining > 0) {
    const { index, stack: input, memory: inputMemory } = work[cursor++]
    work[cursor - 1] = null
    if (!reserveAnalysisWork(budget, Math.max(32, input.length * 2))) break
    const stack = [...input]
    let memory = inputMemory
    // Arbitrary memory writes invalidate provenance. Exact scalar stores can
    // patch copied code (Solidity immutable slots and library self-addresses).
    // Keep unknown bytes unknown, never reuse the original PUSH placeholder.
    const invalidate = (offset, size) => {
      if (size === 0n) return
      memory = offset == null || size == null ? [] : memory.filter(entry => entry.offset + entry.size <= offset || offset + size <= entry.offset)
    }
    const executable = (offset, size, kind) => {
      if (offset == null || size == null || size <= 0n) return
      const entry = memory.find(entry => entry.code != null && offset >= entry.offset && offset + size <= entry.offset + entry.size)
      if (!entry) return
      const start = entry.code + offset - entry.offset
      if (size < BigInt(bytes.length) && start + size <= BigInt(bytes.length)) {
        const key = kind + ':' + start + ':' + size + ':' + entry.code + ':' + (entry.patchKey || '')
        if (regions.has(key)) return
        if (!reserveAnalysisWork(budget, Number(size))) return
        const code = bytes.slice(Number(start), Number(start + size))
        for (const [position, value] of Object.entries(entry.patches || {})) {
          const relative = BigInt(position) + entry.offset - offset
          if (relative >= 0n && relative < size) code[Number(relative)] = value
        }
        // Unknown operands are safe to disassemble, unknown instruction bytes
        // are not. No allocation is based on a guest memory address or extent.
        for (let pc = 0; pc < code.length;) {
          const opcode = code[pc]
          if (opcode == null) { unknownCode = true; return }
          pc += opcode >= 0x60 && opcode <= 0x7f ? opcode - 0x5f + 1 : 1
        }
        regions.set(key, { offset: Number(start), size: Number(size), kind, bytes: code })
      }
    }
    const { opcode, pushData, pc } = instructions[index]
    reachable.add(pc)
    const pop = () => stack.pop() || null
    const constant = depth => stack[stack.length - depth]?.constant
    const push = value => stack.push(value == null ? null : { constant: value & word, sourcePc: pc })
    if (opcode >= 0x60 && opcode <= 0x7f) push(constantFromBytes(pushData))
    else if (opcode === 0x5f) push(0n)
    else if (opcode === 0x58) push(BigInt(pc))
    else if (opcode >= 0x80 && opcode <= 0x8f) stack.push(stack[stack.length - (opcode - 0x7f)] || null)
    else if (opcode >= 0x90 && opcode <= 0x9f) {
      const other = stack.length - 1 - (opcode - 0x8f)
      if (other < 0) continue
      ;[stack[stack.length - 1], stack[other]] = [stack[other], stack[stack.length - 1]]
    } else if (opcode === 0x56 || opcode === 0x57) {
      const target = pop()
      const condition = opcode === 0x57 ? pop() : null
      if (!target && (opcode === 0x56 || !condition || condition.constant !== 0n)) unknownJump = true
      if (target && (opcode === 0x56 || !condition || condition.constant !== 0n) && destinations.has(target.constant)) enqueue(byPc.get(Number(target.constant)), stack, memory)
      if (opcode === 0x56 || (condition && condition.constant !== 0n)) continue
    } else if (opcode === 0x51) {
      const offset = pop()?.constant
      const entry = memory.find(entry => entry.offset === offset && entry.size === 32n && entry.value != null)
      push(entry ? entry.value : null)
    } else if (opcode === 0x52 || opcode === 0x53) {
      const offset = pop()?.constant; const value = pop()?.constant
      const size = opcode === 0x52 ? 32n : 1n
      memory = offset == null ? [] : memory.flatMap(entry => {
        if (entry.offset + entry.size <= offset || offset + size <= entry.offset) return [entry]
        if (entry.code == null) return []
        const patches = { ...entry.patches }
        const first = offset > entry.offset ? offset : entry.offset
        const last = offset + size < entry.offset + entry.size ? offset + size : entry.offset + entry.size
        for (let position = first; position < last; position++) {
          patches[Number(position - entry.offset)] = value == null ? null : Number((value >> ((offset + size - 1n - position) * 8n)) & 255n)
        }
        return [{ ...entry, patches, patchKey: JSON.stringify(patches) }]
      })
      if (offset != null && value != null) memory = [...memory, { offset, size, value }]
    } else if (opcode === 0x39) {
      const offset = pop()?.constant; const code = pop()?.constant; const size = pop()?.constant
      invalidate(offset, size)
      if (offset != null && code != null && size > 0n && code + size <= BigInt(bytes.length)) memory = [...memory, { offset, size, code }]
    } else if (opcode === 0xf0 || opcode === 0xf5) {
      executable(constant(2), constant(3), 'creation')
      applyUnknownOperation(stack, opcode === 0xf0 ? 3 : 4, 1)
    } else if (opcode === 0xf3) {
      // RETURN publishes executable code only in an init program. Returning a
      // bytes/string value from a runtime function must not scan it as code.
      if (creation) executable(constant(1), constant(2), 'runtime')
      continue
    } else if ([0x00, 0xfd, 0xfe, 0xff].includes(opcode)) continue
    else if ([0xf1, 0xf2, 0xf4, 0xfa].includes(opcode)) {
      const target = stack[stack.length - 2]
      if (target && callFeatureForTarget(target.constant)) calls.set(pc, target)
      const count = opcode === 0xf1 || opcode === 0xf2 ? 7 : 6
      invalidate(constant(count - 1), constant(count))
      applyUnknownOperation(stack, count, 1)
    } else if ([0x01, 0x02, 0x03, 0x10, 0x11, 0x14, 0x16, 0x17, 0x18, 0x1b, 0x1c].includes(opcode)) {
      const a = pop(); const b = pop()
      if (!a || !b) push(null)
      else {
        const x = a.constant; const y = b.constant
        const value = opcode === 0x01 ? x + y : opcode === 0x02 ? x * y : opcode === 0x03 ? x - y
          : opcode === 0x10 ? (x < y ? 1n : 0n) : opcode === 0x11 ? (x > y ? 1n : 0n) : opcode === 0x14 ? (x === y ? 1n : 0n)
            : opcode === 0x16 ? x & y : opcode === 0x17 ? x | y : opcode === 0x18 ? x ^ y
              : x >= 256n ? 0n : opcode === 0x1b ? y << x : y >> x
        push(value)
      }
    } else if (opcode === 0x15 || opcode === 0x19) {
      const value = pop()
      push(value ? (opcode === 0x15 ? (value.constant === 0n ? 1n : 0n) : ~value.constant) : null)
    } else if (opcode !== 0x5b) {
      if ([0x37, 0x3e, 0x5e].includes(opcode)) invalidate(constant(1), constant(3))
      if (opcode === 0x3c) invalidate(constant(2), constant(4))
      const effect = stackEffect(opcode)
      if (effect) applyUnknownOperation(stack, effect[0], effect[1])
      else { stack.length = 0; memory = [] }
    }
    enqueue(index + 1, stack, memory)
  }
  return { calls, regions: [...regions.values()], reachable, limited: cursor < work.length || budget.limited, unknownCode, unknownJump }
}

function scanBytecodeRegion (bytecode, scope, budget, nested = false, copiedBytes = null) {
  const normalized = copiedBytes ? { valid: true, bytes: copiedBytes } : normalizeHexBytecode(bytecode)
  if (!normalized.valid) {
    return { scope, valid: false, byteLength: 0, strippedMetadata: false, matches: [], reason: normalized.reason }
  }
  const metadata = stripSolidityMetadata(normalized.bytes)
  let instructions = parseInstructions(metadata.bytes)
  // Compiler source maps have one (possibly compressed/empty) entry per
  // executable instruction. Constructor/runtime tails contain child code,
  // strings and CBOR which must not be disassembled as parent instructions.
  const sourceMap = bytecode && typeof bytecode === 'object' ? bytecode.sourceMap : null
  if (typeof sourceMap === 'string' && sourceMap.length) {
    const count = sourceMap.split(';').length
    if (count <= instructions.length) instructions = instructions.slice(0, count)
  }
  const propagated = constantCallTargets(instructions, normalized.bytes, scope === 'creation', budget)
  const addressCandidates = maskedAddressCandidates(instructions)
  const matches = []
  const stack = []

  instructions.forEach((instruction) => {
    // Only prune a legacy root after complete analysis of every taken jump. In
    // particular CODESIZE is not known: constructor arguments may be appended.
    // Otherwise retain the conservative root scan, not a false all-clear.
    if ((nested || (scope === 'creation' && !sourceMap && !propagated.unknownJump && !propagated.limited)) && !propagated.reachable.has(instruction.pc)) return
    const { opcode, pushData, pc } = instruction
    if (opcode === 0x1e) matches.push({ feature: 'clz', upgrade: 'osaka', scope, pc, opcode: 'CLZ' })

    if (opcode >= 0x60 && opcode <= 0x7f) {
      stack.push({ constant: constantFromBytes(pushData), sourcePc: pc })
      return
    }
    if (opcode === 0x5f) {
      stack.push({ constant: BigInt(0), sourcePc: pc })
      return
    }
    if (opcode >= 0x80 && opcode <= 0x8f) {
      const depth = opcode - 0x7f
      stack.push(stack.length >= depth ? stack[stack.length - depth] : null)
      return
    }
    if (opcode >= 0x90 && opcode <= 0x9f) {
      const depth = opcode - 0x8f
      const top = stack.length - 1
      const other = stack.length - 1 - depth
      if (other < 0) {
        stack.length = 0
      } else {
        const value = stack[top]
        stack[top] = stack[other]
        stack[other] = value
      }
      return
    }

    if ([0xf1, 0xf2, 0xf4, 0xfa].includes(opcode)) {
      let targetValue = propagated.calls.get(pc) || (!nested && stack.length >= 2 && stack[stack.length - 2])
      let target = targetValue && targetValue.constant
      let feature = target !== null && target !== undefined ? callFeatureForTarget(target) : null
      if (!feature && !nested) {
        // Solidity lowers typed address constants to PUSHn <address>, PUSH20
        // <mask>, AND, then may jump through ABI-encoding helpers before the
        // actual CALL. Those internal jumps prevent a safe single-pass stack
        // simulation, so associate only the nearest strongly typed address
        // literal in a tight window. Numeric constants such as 256 are not
        // candidates and therefore cannot masquerade as the P-256 address.
        const candidate = addressCandidates
          .filter((item) => item.sourcePc < pc && pc - item.sourcePc <= 256)
          .sort((left, right) => right.sourcePc - left.sourcePc)[0]
        if (candidate) {
          targetValue = { constant: candidate.target, sourcePc: candidate.sourcePc }
          target = candidate.target
          feature = callFeatureForTarget(target)
        }
      }
      if (feature) {
        matches.push({
          feature: feature.id,
          upgrade: feature.upgrade,
          scope,
          pc,
          opcode: { 0xf1: 'CALL', 0xf2: 'CALLCODE', 0xf4: 'DELEGATECALL', 0xfa: 'STATICCALL' }[opcode],
          target: '0x' + target.toString(16),
          targetSourcePc: targetValue.sourcePc
        })
      }
      applyUnknownOperation(stack, opcode === 0xf1 || opcode === 0xf2 ? 7 : 6, 1)
      return
    }

    if ([0x00, 0x56, 0x57, 0x5b, 0xf3, 0xfd, 0xfe, 0xff].includes(opcode)) {
      stack.length = 0
      return
    }

    const effect = stackEffect(opcode)
    if (effect) applyUnknownOperation(stack, effect[0], effect[1])
    else stack.length = 0
    if (stack.length > 1024) stack.splice(0, stack.length - 1024)
  })

  return {
    scope,
    valid: true,
    byteLength: normalized.bytes.length,
    strippedMetadata: metadata.stripped,
    matches,
    regions: propagated.regions,
    workLimitReached: Boolean(propagated.limited),
    reason: propagated.limited ? 'Call-target analysis reached its bounded work limit; dynamic targets remain unverified.'
      : propagated.unknownCode ? 'Unknown opcode bytes remain unverified.'
        : propagated.unknownJump ? 'Unresolved jumps remain unverified.' : null
  }
}

// Explore only slices proven to reach CREATE/CREATE2 or an init RETURN. A
// shared work budget and strictly smaller, deduplicated slices bound nesting
// without recursive JS calls. Match PCs remain relative to the root artifact.
function scanBytecode (bytecode, scope = 'creation') {
  const budget = { remaining: 50000 }
  const root = scanBytecodeRegion(bytecode, scope, budget)
  const { regions = [], ...result } = root
  const pending = regions.map(region => ({ ...region }))
  const seen = new Set()
  while (pending.length && budget.remaining > 0) {
    const region = pending.pop()
    const key = region.kind + ':' + region.offset + ':' + region.size + ':' + JSON.stringify(region.bytes)
    if (seen.has(key)) continue
    seen.add(key)
    const scan = scanBytecodeRegion(null, region.kind, budget, true, region.bytes)
    result.matches.push(...scan.matches.map(match => ({ ...match, scope, pc: match.pc + region.offset, ...(match.targetSourcePc != null ? { targetSourcePc: match.targetSourcePc + region.offset } : {}) })))
    if (scan.reason) result.reason = scan.reason
    if (scan.workLimitReached) result.workLimitReached = true
    for (const child of scan.regions || []) pending.push({ ...child, offset: child.offset + region.offset })
  }
  if (pending.length) {
    result.workLimitReached = true
    result.reason = 'Call-target analysis reached its bounded work limit; dynamic targets remain unverified.'
  }
  return result
}

function scanCompilationArtifacts ({ creationBytecode, runtimeBytecode } = {}) {
  const scans = [
    scanBytecode(creationBytecode, 'creation'),
    scanBytecode(runtimeBytecode, 'runtime')
  ]
  const dependencyMap = new Map()
  scans.forEach((scan) => {
    scan.matches.forEach((match) => {
      const definition = FEATURE_DEFINITIONS[match.feature]
      if (!dependencyMap.has(match.feature)) {
        dependencyMap.set(match.feature, { ...definition, scopes: [], matches: [] })
      }
      const dependency = dependencyMap.get(match.feature)
      if (!dependency.scopes.includes(match.scope)) dependency.scopes.push(match.scope)
      dependency.matches.push(match)
    })
  })
  return {
    scans,
    workLimitReached: scans.some(scan => scan.workLimitReached),
    dependencies: Object.keys(FEATURE_DEFINITIONS).filter((id) => dependencyMap.has(id)).map((id) => dependencyMap.get(id)),
    limitations: ['Dynamic call targets are not detected.', 'Embedded code requires a proven in-bounds copy. Scalar patches are applied; unknown opcodes and operands remain unverified.']
  }
}

function evaluateDeploymentCompatibility (scan, snapshot) {
  const dependencies = scan && Array.isArray(scan.dependencies) ? scan.dependencies : []
  const blockers = []
  const warnings = []
  dependencies.forEach((dependency) => {
    const capabilityState = snapshot && snapshot[dependency.upgrade]
    const status = capabilityState ? capabilityState.status : CAPABILITY_STATUS.UNKNOWN
    if (status === CAPABILITY_STATUS.ACTIVE) return
    const item = {
      feature: dependency.id,
      label: dependency.label,
      upgrade: dependency.upgrade,
      status,
      message: `${dependency.label} requires ${dependency.upgrade.toUpperCase()}, but the current environment reports ${status}.`
    }
    if (dependency.blocking) blockers.push(item)
    else warnings.push(item)
  })
  const allActive = ['prague', 'osaka'].every(upgrade => snapshot?.[upgrade]?.status === CAPABILITY_STATUS.ACTIVE)
  const requiresConfirmation = Boolean(scan?.workLimitReached && !allActive && !blockers.length)
  if (scan?.workLimitReached) {
    warnings.push({
      feature: 'analysis-limit',
      status: CAPABILITY_STATUS.UNKNOWN,
      message: 'Compatibility analysis reached its work limit; some dependencies may not have been detected.'
    })
  }
  return { compatible: blockers.length === 0 && !requiresConfirmation, requiresConfirmation, blockers, warnings }
}

function formatDeploymentCompatibilityMessage (evaluation) {
  if (!evaluation || !evaluation.blockers || !evaluation.blockers.length) return ''
  return 'Deployment blocked: ' + evaluation.blockers.map((blocker) => blocker.message).join(' ')
}

module.exports = {
  API_CAPABILITY_DEFINITIONS,
  CAPABILITY_STATUS,
  FEATURE_DEFINITIONS,
  TRON_DEPLOYMENT_RULES,
  createCheckingProtocolCapabilitySnapshot,
  createProtocolCapabilityDiagnostics,
  createProtocolCapabilitySnapshot,
  evaluateDeploymentCompatibility,
  extractBytecodeObject,
  formatDeploymentCompatibilityMessage,
  normalizeNodeInfo,
  scanBytecode,
  scanCompilationArtifacts
}
