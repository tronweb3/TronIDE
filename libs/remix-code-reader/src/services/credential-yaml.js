/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { loadAll } from 'js-yaml'

const azureCollections = {
  pipeline: { stages: 'stage', jobs: 'job', steps: 'step' },
  stage: { jobs: 'job' },
  job: { steps: 'step' },
  step: {}
}
// js-yaml's listener records the exact source range of each parsed scalar.
// Match positions by walking known schema fields, never by searching for the
// scalar text: the same string can also appear in a non-executing sibling.
export function yamlDocuments (text, schema, trackShared = false) {
  const roots = []; const stack = []; const shared = []
  try {
    loadAll(text, undefined, {
      schema,
      listener: (event, state) => {
        if (event === 'open') {
          const node = { start: state.position, children: [] }
          if (stack.length) stack.at(-1).children.push(node)
          else roots.push(node)
          stack.push(node)
        } else {
          const node = stack.pop()
          node.end = Math.min(text.length, state.position)
          node.kind = state.kind
          if (state.kind === 'scalar') node.value = state.result
          if (trackShared && state.tag === 'tag:yaml.org,2002:merge') node.mergeKey = true
          if (trackShared && state.kind === 'mapping' && node.children.some(child => child.mergeKey)) node.resolved = state.result
          if (state.anchor) {
            // Only callers that retain shared source verbatim may opt in.
            if (!trackShared) throw new Error('shared YAML value')
            shared.push(node)
          } else if (trackShared && state.kind === null && /^\s*\*/.test(text.slice(node.start, node.end))) {
            node.alias = true
            if (typeof state.result === 'string') node.value = state.result
            else if (state.result && typeof state.result === 'object') {
              node.kind = Array.isArray(state.result) ? 'sequence' : 'mapping'
              node.resolved = state.result
            }
          }
        }
      }
    })
  } catch (_) { return [] }
  // An anchor on a container also shares its nested commands with aliases.
  // Mark each source node once; never expand an aliased mapping/sequence.
  while (shared.length) {
    const node = shared.pop()
    if (node.shared) continue
    node.shared = true
    for (const child of node.children) shared.push(child)
  }
  return roots.map(root => root.children.length === 1 && root.children[0].kind === root.kind && root.children[0].start === root.start ? root.children[0] : root)
}
export function fields (mapping) {
  const values = []
  if (mapping?.kind === 'mapping') {
    for (let i = 0; i + 1 < mapping.children.length; i += 2) {
      const [key, value] = [mapping.children[i], mapping.children[i + 1]]
      if (typeof key.value === 'string') values.push([key.value, value])
    }
  }
  return values
}
export function items (sequence) { return sequence?.kind === 'sequence' ? sequence.children : [] }
