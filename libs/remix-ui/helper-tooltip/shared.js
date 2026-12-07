/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const csjs = require('csjs-inject')

const css = csjs`
  .host { display: inline-flex; vertical-align: middle; margin-left: 4px; font-weight: normal; text-transform: none; letter-spacing: normal; }
  .trigger {
    display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
    width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%;
    background: transparent; color: var(--text, var(--ai-title, #212529)); font-size: 14px; line-height: 1; cursor: help;
  }
  .trigger:focus-visible { outline: 2px solid var(--primary, #c8302d); outline-offset: 1px; }
  .bubble {
    position: fixed; inset: auto; margin: 0; z-index: 11000;
    width: 300px; max-width: calc(100vw - 16px); max-height: min(280px, calc(100vh - 16px));
    box-sizing: border-box; overflow: auto; padding: 10px 12px;
    border: 1px solid var(--secondary, #6c757d); border-radius: 4px;
    background: var(--body-bg, var(--ai-top-bg, #fff)); color: var(--text, var(--ai-title, #212529));
    box-shadow: 0 4px 12px rgba(0,0,0,.2); font-size: 12px; font-weight: normal;
    line-height: 1.6; white-space: normal; overflow-wrap: anywhere; text-align: left;
    text-transform: none; letter-spacing: normal;
  }
  .bubble[hidden] { display: none !important; }
`

let active = null

function position (root) {
  const trigger = root.querySelector('button')
  const tip = root.querySelector('[role="tooltip"]')
  const win = root.ownerDocument.defaultView
  const rect = trigger.getBoundingClientRect()
  const box = tip.getBoundingClientRect()
  const left = Math.max(8, Math.min(rect.left, win.innerWidth - box.width - 8))
  const top = rect.bottom + box.height <= win.innerHeight - 8 ? rect.bottom : Math.max(8, rect.top - box.height)
  tip.style.left = `${left}px`
  tip.style.top = `${top}px`
}

function anchorVisible (trigger) {
  const doc = trigger.ownerDocument
  const win = doc.defaultView
  const rect = trigger.getBoundingClientRect()
  if (rect.bottom <= 0 || rect.top >= win.innerHeight || rect.right <= 0 || rect.left >= win.innerWidth) return false
  // Hit testing also detects clipping by nested scroll panels and sticky
  // headers. DOM-only test environments may not implement elementFromPoint.
  if (!doc.elementFromPoint) return true
  const x = Math.max(0, Math.min((rect.left + rect.right) / 2, win.innerWidth - 1))
  const y = Math.max(0, Math.min((rect.top + rect.bottom) / 2, win.innerHeight - 1))
  return trigger.contains(doc.elementFromPoint(x, y))
}

function closeHelp (root) {
  if (!root) return
  const tip = root.querySelector('[role="tooltip"]')
  const trigger = root.querySelector('button')
  root.dataset.pinned = 'false'
  if (tip) {
    // Manual popovers use the top layer, avoiding clipping by scroll panels.
    // Fixed positioning remains the fallback for older browsers / DOM tests.
    try { if (tip.hidePopover) tip.hidePopover() } catch (_) {}
    tip.hidden = true
  }
  if (trigger) trigger.setAttribute('aria-expanded', 'false')
  if (active?.root === root) {
    active.cleanup()
    active = null
  }
}

function showHelp (root) {
  const tip = root.querySelector('[role="tooltip"]')
  const trigger = root.querySelector('button')
  if (active && (active.root !== root || active.tip !== tip)) closeHelp(active.root)
  tip.hidden = false
  trigger.setAttribute('aria-expanded', 'true')
  try { if (tip.showPopover) tip.showPopover() } catch (_) {}
  position(root)
  if (active) return
  const doc = root.ownerDocument
  const win = doc.defaultView
  const dismiss = () => closeHelp(root)
  const outside = event => { if (!root.contains(event.target)) dismiss() }
  const scroll = event => {
    if (tip.contains(event.target)) return
    // Focus/hover can scroll a panel immediately after opening its help.
    // Keep a visible anchor attached instead of closing on that queued event.
    if (anchorVisible(trigger)) position(root)
    else dismiss()
  }
  const escape = event => {
    if (event.key === 'Escape') { dismiss(); event.preventDefault(); event.stopPropagation() }
  }
  const observer = new win.MutationObserver(() => {
    if (!root.isConnected || !tip.isConnected || tip.hidden || root.querySelector('[role="tooltip"]') !== tip) dismiss()
    else position(root)
  })
  observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] })
  doc.addEventListener('pointerdown', outside, true)
  doc.addEventListener('keydown', escape, true)
  doc.addEventListener('scroll', scroll, true)
  win.addEventListener('resize', dismiss)
  active = {
    root,
    tip,
    cleanup: () => {
      observer.disconnect()
      doc.removeEventListener('pointerdown', outside, true)
      doc.removeEventListener('keydown', escape, true)
      doc.removeEventListener('scroll', scroll, true)
      win.removeEventListener('resize', dismiss)
    }
  }
}

// Resolve live nodes from each event: yo.update can retain DOM nodes while
// replacing handlers, and React can update translated text without remounting.
const events = {
  enter: event => showHelp(event.currentTarget),
  leave: event => {
    const root = event.currentTarget
    if (root.dataset.pinned !== 'true' && !root.contains(root.ownerDocument.activeElement)) closeHelp(root)
  },
  focus: event => showHelp(event.currentTarget.parentElement),
  blur: event => {
    const root = event.currentTarget.parentElement
    if (!root.contains(event.relatedTarget)) closeHelp(root)
  },
  click: event => {
    event.preventDefault()
    event.stopPropagation()
    const root = event.currentTarget.parentElement
    if (root.dataset.pinned === 'true') closeHelp(root)
    else { showHelp(root); root.dataset.pinned = 'true' }
  }
}

module.exports = { css, events, closeHelp }
