/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const yo = require('yo-yo')
const { t, subscribe } = require('./runtime')
const references = new Set()
const watched = new WeakSet()
const textBindings = new WeakMap()
const attributeBindings = new WeakMap()
const attributes = ['title', 'placeholder', 'aria-label', 'alt', 'label', 'data-title']
const finalizer = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry(reference => references.delete(reference))
  : null
let watches = 0

// Legacy panels use independent yo-yo roots. Only explicitly authored UI text
// is bound; no observer scans/replaces editor content, logs, or contract data.
// Weak references let closed panels be collected, including detached dialogs.
function watch (node) {
  if (watched.has(node)) return
  watched.add(node)
  const reference = new WeakRef(node)
  references.add(reference)
  finalizer?.register(node, reference)
  // Also bound stale bookkeeping in hosts without finalization callbacks.
  if (++watches % 256 === 0) {
    for (const reference of references) if (!reference.deref()) references.delete(reference)
  }
}
function update (node) {
  const text = textBindings.get(node)
  if (text) {
    // A caller may repurpose a node outside yo.update. Do not overwrite it.
    if (text.last !== undefined && node.nodeValue !== text.last) textBindings.delete(node)
    else {
      const value = t(text.message, text.values)
      node.nodeValue = text.last = text.prefix + (value == null ? '' : String(value)) + text.suffix
    }
  }
  const bound = attributeBindings.get(node)
  if (bound) {
    for (const [name, message] of bound) {
      const marker = `data-i18n-${name}`
      if (message !== null) node.setAttribute(name, t(message))
      else if (node.hasAttribute(marker)) node.setAttribute(name, t(node.getAttribute(marker)))
    }
  }
}
subscribe(() => {
  for (const reference of references) {
    const node = reference.deref()
    if (node) update(node)
    else references.delete(reference)
  }
})
function i18nText (message, values = {}) {
  const node = document.createTextNode('')
  textBindings.set(node, { message, values, prefix: '', suffix: '' })
  watch(node)
  update(node)
  return node
}
function bindAttribute (node, name, message) {
  if (!attributes.includes(name)) return
  let bound = attributeBindings.get(node)
  if (!bound) { bound = new Map(); attributeBindings.set(node, bound) }
  bound.set(name, message)
  watch(node)
  update(node)
}
function localizeAttributes (root) {
  if (!root || !root.querySelectorAll) return root
  for (const name of attributes) {
    const marker = `data-i18n-${name}`
    const nodes = Array.from(root.querySelectorAll(`[${marker}]`))
    if (root.hasAttribute && root.hasAttribute(marker)) nodes.push(root)
    for (const node of nodes) {
      const message = node.getAttribute(marker)
      if (!message || message === 'null' || message === 'undefined') {
        node.removeAttribute(marker)
        attributeBindings.get(node)?.delete(name)
      } else bindAttribute(node, name, null)
    }
  }
  return root
}
// nanohtml can append adjacent whitespace or raw interpolations onto an
// existing text node. Preserve those literal affixes separately from the
// translation, instead of dropping them on a locale change or a morph.
function captureAffixes (node) {
  // nanohtml returns undefined for an empty template (for example a plugin
  // without a status badge). Match that contract instead of aborting startup.
  if (!node || !node.childNodes) return
  const text = textBindings.get(node)
  if (text && node.nodeValue !== text.last && text.last) {
    const offset = node.nodeValue.indexOf(text.last)
    if (offset !== -1) {
      text.prefix = node.nodeValue.slice(0, offset) + text.prefix
      text.suffix += node.nodeValue.slice(offset + text.last.length)
      text.last = node.nodeValue
    }
  }
  Array.from(node.childNodes).forEach(captureAffixes)
}
function html (...args) {
  const root = yo(...args)
  captureAffixes(root)
  return localizeAttributes(root)
}
Object.assign(html, yo)

// morphdom keeps old text nodes when updating a panel. Transfer the new
// template's message bindings onto that resulting tree, and remove bindings
// when a reused node now represents user data. Capture before morphdom moves
// children out of the new template. This also supports lists and conditional UI.
function capture (node) {
  return {
    type: node.nodeType,
    text: textBindings.get(node),
    attributes: attributeBindings.get(node) && new Map(attributeBindings.get(node)),
    children: Array.from(node.childNodes).map(capture)
  }
}
function adopt (node, template) {
  if (!node || node.nodeType !== template.type) return
  if (template.attributes) {
    attributeBindings.set(node, template.attributes)
    watch(node)
    update(node)
  } else attributeBindings.delete(node)
  if (template.text) {
    textBindings.set(node, { ...template.text, last: undefined })
    watch(node)
    update(node)
  } else textBindings.delete(node)
  Array.from(node.childNodes).forEach((child, index) => {
    if (template.children[index]) adopt(child, template.children[index])
  })
}
html.update = (from, to, options) => {
  const template = capture(to)
  const result = yo.update(from, to, options)
  adopt(result, template)
  return localizeAttributes(result)
}
module.exports = { html, i18nText, bindAttribute }
