/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { normalizeTronResourceSnapshot } = require('./tron-resource-accounting')

function isEmptyNodeReply (reply) {
  return reply !== null && typeof reply === 'object' && !Array.isArray(reply) &&
    Object.prototype.toString.call(reply) === '[object Object]' && Object.keys(reply).length === 0
}

// FullNode protobuf JSON omits zero limits too. Infer those zeros only for
// this display, from a recognizable resource reply; missing/error replies and
// explicitly malformed fields remain unknown. Cost estimation stays strict.
function accountResourceSummary (resources) {
  // A successful protobuf {} reply omits every zero field. Null is reserved
  // by the caller for failed/unavailable requests and must remain unknown.
  if (isEmptyNodeReply(resources)) return { energy: '0', bandwidth: '0' }
  let reply = resources
  const keys = ['freeNetLimit', 'free_net_limit', 'FreeNetLimit', 'TotalNetLimit', 'TotalEnergyLimit']
  if (resources && keys.some(key => /^(0|[1-9]\d*)$/.test(String(resources[key])))) {
    reply = { ...resources }
    for (const aliases of [['energyLimit', 'energy_limit', 'EnergyLimit'], ['netLimit', 'net_limit', 'NetLimit'], ['freeNetLimit', 'free_net_limit', 'FreeNetLimit']]) {
      if (aliases.every(key => resources[key] === undefined)) reply[aliases[0]] = 0
    }
  }
  const snapshot = normalizeTronResourceSnapshot(reply)
  const remaining = (limit, used) => {
    if (limit === null) return null
    const value = BigInt(limit) - BigInt(used || '0')
    return value > 0n ? value : 0n
  }
  const energy = remaining(snapshot.energyLimit, snapshot.energyUsed)
  const freeNet = remaining(snapshot.freeNetLimit, snapshot.freeNetUsed)
  const net = remaining(snapshot.netLimit, snapshot.netUsed)
  return { energy: energy?.toString() ?? '—', bandwidth: freeNet !== null && net !== null ? String(freeNet + net) : '—' }
}

function accountPermissionSummary (account) {
  if (!account || !account.address) return null
  const owner = account.owner_permission
  const active = Array.isArray(account.active_permission) ? account.active_permission : []
  // An activated account without an explicit owner permission uses its own
  // single key. These are account rules, not evidence about which keys the
  // connected wallet holds or whether it can satisfy a permission.
  return { ownerThreshold: owner?.threshold ?? 1, activeCount: active.length }
}
module.exports = { accountResourceSummary, accountPermissionSummary, isEmptyNodeReply }
