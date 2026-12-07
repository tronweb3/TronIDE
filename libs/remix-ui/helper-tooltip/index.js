/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const { html: yo, i18nText } = require('../i18n/dom')
const { css, events } = require('./shared')
let nextId = 0

function helpTooltip (message, { label = 'More information', values = {}, dataId } = {}) {
  const id = `tronide-help-${++nextId}`
  const root = yo`<span class=${css.host} data-help-tooltip data-pinned="false">
    <button type="button" class=${css.trigger} data-id=${dataId} data-i18n-aria-label=${label} aria-label=${label} aria-describedby=${id} aria-expanded="false"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.5" /><path d="M8 7v5M8 4v1" stroke-width="1.5" /></svg></button>
    <span id=${id} class=${css.bubble} role="tooltip" popover="manual" hidden>${i18nText(message, values)}</span>
  </span>`
  root.onmouseenter = events.enter
  root.onmouseleave = events.leave
  const button = root.querySelector('button')
  button.onfocus = events.focus
  button.onblur = events.blur
  button.onclick = events.click
  return root
}

module.exports = { helpTooltip }
