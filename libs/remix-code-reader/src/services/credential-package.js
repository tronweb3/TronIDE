/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { fields } from './credential-yaml.js'

const dependencySection = /^(?:dependencies|devDependencies|optionalDependencies|peerDependencies)$/
const packageName = value => value.length <= 214 && /^(?:@[a-z\d][a-z\d._-]*\/)?[a-z\d][a-z\d._-]*$/.test(value)
const comparator = /^(?:[~^=]|[<>]=?)?v?(?:\d+|[x*])(?:\.(?:\d+|[x*])){0,2}(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i
function versionRange (value) {
  return !!value && value.length <= 256 && value.split(/\s*\|\|\s*/).every(group => {
    const words = group.trim().split(/\s+/)
    if (words.length === 3 && words[1] === '-') return comparator.test(words[0]) && comparator.test(words[2])
    return words.every(word => comparator.test(word))
  })
}
function namedSpec (value, tags = false) {
  const split = value.indexOf('@', 1)
  return split === -1 ? packageName(value) : packageName(value.slice(0, split)) &&
    (versionRange(value.slice(split + 1)) || (tags && /^(?:latest|next|beta|alpha|canary)$/.test(value.slice(split + 1))))
}
function packageRef (value, override = false) {
  if (typeof value !== 'string' || !value || value.length > 512) return false
  if (value.startsWith('npm:')) return namedSpec(value.slice(4), true)
  if (value.startsWith('workspace:')) {
    const local = value.slice(10)
    return !local || local === '^' || local === '~' || versionRange(local) || (local.includes('@') && namedSpec(local)) ||
      /^(?:\.{1,2}\/)+(?:@?[a-z\d._-]+\/)*[a-z\d][a-z\d._-]*$/.test(local)
  }
  return (override && value[0] === '$' && packageName(value.slice(1))) || versionRange(value)
}

// Record only parsed dependency fields in actual npm schema locations. A
// config.dependencies lookalike, a sibling script, and every registry URL are
// still passed to the normal credential policy. No package data is evaluated.
export function npmDependencyFields (root, path, credentialName) {
  const allowed = new Set()
  const manifest = /(?:^|\/)package\.json$/i.test(path)
  if (!manifest && !/(?:^|\/)package-lock\.json$/i.test(path)) return allowed
  const versions = map => {
    for (const [name, node] of fields(map)) if (packageName(name) && credentialName(name) && packageRef(node.value)) allowed.add(node)
  }
  const sections = pkg => {
    for (const [name, value] of fields(pkg)) if (dependencySection.test(name)) versions(value)
  }
  if (manifest) {
    sections(root)
    const overrides = fields(root).find(([name]) => name === 'overrides')?.[1]
    // A nested override object may itself be named after a credential-like
    // package. Accept its owner only when all entries are package overrides.
    const stack = [[overrides, false]]
    while (stack.length) {
      const [node, visited] = stack.pop()
      if (node?.kind !== 'mapping') continue
      const entries = fields(node)
      if (!visited) {
        stack.push([node, true])
        for (const [key, child] of entries) {
          if (key !== '.' && !namedSpec(key)) continue
          if (packageRef(child.value, true)) allowed.add(child)
          else if (child.kind === 'mapping') stack.push([child, false])
        }
      } else if (entries.length && entries.every(([, child]) => allowed.has(child))) allowed.add(node)
    }
  } else {
    for (const [section, map] of fields(root)) {
      if (section === 'packages') { // npm v2/v3: a map of installation locations
        for (const [location, pkg] of fields(map)) {
          if (location && (location.length > 1024 || !location.split('/').every(segment => /^@?[\w-][\w.-]*$/.test(segment)))) continue
          sections(pkg)
          if (location && credentialName(location) && fields(pkg).some(([key, value]) => key === 'version' && packageRef(value.value))) allowed.add(pkg)
        }
      } else if (section === 'dependencies') { // npm v1/v2: a nested dependency tree
        const stack = [map]
        while (stack.length) {
          for (const [name, pkg] of fields(stack.pop())) {
            if (!packageName(name)) continue
            const meta = fields(pkg)
            const version = meta.find(([key]) => key === 'version')?.[1].value
            if (typeof version !== 'string') continue
            if (credentialName(name) && packageRef(version)) allowed.add(pkg)
            for (const [key, value] of meta) {
              if (key === 'requires') versions(value)
              else if (key === 'dependencies') stack.push(value)
            }
          }
        }
      }
    }
  }
  return allowed
}
