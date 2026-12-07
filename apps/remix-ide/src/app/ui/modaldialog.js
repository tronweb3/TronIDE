/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { shouldSubmitOnEnter, lastOpeningKeyTime } = require('../../../../../libs/remix-ui/modal-dialog/src/lib/modal-keyboard')
var css = require('./styles/modaldialog-styles')

const modalQueue = []
let activeRequest = null
let pointerHandoffUntil = 0

module.exports = (title, content, ok, cancel, focusSelector, opts) => {
  const request = createRequest(title, content, ok, cancel, focusSelector, opts || {})
  modalQueue.push(request)
  drainQueue()
  return request.controller
}

// Keyboard counterpart of the pointer handoff below: a dialog opened by an
// Enter/Space press must not be settled by the next or a held press of it.
const KEY_HANDOFF_MS = 500
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

function createRequest (title, content, ok, cancel, focusSelector, opts) {
  let agreed = true
  let previousFocus = null
  let pointerBlockedUntil = 0
  let keyHandoffUntil = 0
  let suppressedSpace = false
  const container = html(opts)
  const closeDiv = container.querySelector('#modal-close')
  if (opts.hideClose) closeDiv.style.display = 'none'

  const okDiv = container.querySelector('#modal-footer-ok')
  okDiv.replaceChildren(i18nText((ok && ok.label !== undefined) ? ok.label : 'OK'))
  okDiv.style.display = okDiv.textContent ? 'inline-block' : 'none'

  const cancelDiv = container.querySelector('#modal-footer-cancel')
  cancelDiv.replaceChildren(i18nText((cancel && cancel.label !== undefined) ? cancel.label : 'Cancel'))
  cancelDiv.style.display = cancelDiv.textContent ? 'inline-block' : 'none'

  const modal = container.querySelector('#modal-body-id')
  const modalTitle = container.querySelector('#modal-title-h6')

  if (title) modalTitle.appendChild(i18nText(title))

  if (content) modal.appendChild(content)

  let request

  function actionAvailable (button) {
    return !button.hidden && !button.disabled && button.style.display !== 'none'
  }

  function setFocusOn () {
    (agreed ? okDiv : cancelDiv).classList.replace('btn-light', 'btn-dark')
    ;(agreed ? cancelDiv : okDiv).classList.replace('btn-dark', 'btn-light')
  }

  function ignoreHandoffClick (event) {
    if (event && event.type === 'click' && event.detail > 0 && Date.now() < pointerBlockedUntil) {
      event.preventDefault()
      event.stopPropagation()
      return true
    }
    return false
  }

  function okListener (event) {
    if (request.state !== 'active') return
    if (ignoreHandoffClick(event)) return
    if (ok && ok.keepOpen && ok.fn) return ok.fn()
    settle(ok && ok.fn, event)
  }

  function cancelListener (event) {
    if (ignoreHandoffClick(event)) return
    settle(cancel && cancel.fn, event)
  }

  // A held key, or the next press of the Enter/Space that opened this dialog,
  // belongs to that gesture. Only keys that would act on the dialog are held
  // back: an action button's native activation, or an Enter it would submit.
  function keyboardHandoff (e) {
    if (!e.repeat && Date.now() >= keyHandoffUntil) return false
    const action = !!e.target.closest?.('#modal-footer-ok, #modal-footer-cancel, #modal-close')
    return e.keyCode === 32 ? action : e.keyCode === 13 && (action || shouldSubmitOnEnter(e))
  }

  // Typing, another key or the pointer shows the dialog is being used.
  function endKeyHandoff (e) {
    if (e.type !== 'keydown' || ![13, 32, 16, 17, 18, 91, 93].includes(e.keyCode)) keyHandoffUntil = 0
  }

  function modalKeyEvent (e) {
    endKeyHandoff(e)
    if (keyboardHandoff(e)) {
      e.preventDefault()
      e.stopPropagation()
      if (e.keyCode === 32) suppressedSpace = true
      return
    }
    if (e.key === 'Tab') {
      const items = focusableItems()
      const index = items.indexOf(document.activeElement)
      e.preventDefault()
      e.stopPropagation()
      const next = index < 0 ? (e.shiftKey ? items.length - 1 : 0) : (index + (e.shiftKey ? -1 : 1) + items.length) % items.length
      ;(items[next] || container).focus()
    } else if (e.keyCode === 27) { // Esc
      e.preventDefault()
      e.stopPropagation()
      cancelListener()
    } else if (e.keyCode === 13) { // Enter
      const selected = agreed ? okDiv : cancelDiv
      if (!shouldSubmitOnEnter(e) || !actionAvailable(selected)) return
      e.preventDefault()
      if (agreed) okListener()
      else cancelListener()
    } else if ((e.keyCode === 37 || e.keyCode === 39) && !e.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) {
      // Editable controls retain their own cursor keys.
      const button = e.keyCode === 37 ? okDiv : cancelDiv
      if (actionAvailable(button)) {
        e.preventDefault()
        button.focus()
      }
    }
  }

  // A button activates on Space keyup; drop the keyup of a suppressed keydown.
  function modalKeyUp (e) {
    if (e.keyCode !== 32 || !suppressedSpace) return
    suppressedSpace = false
    e.preventDefault()
    e.stopPropagation()
  }

  function hide () {
    // Confirmations may opt into cancellation on programmatic close. Generic
    // keepOpen forms also hide after success, so never cancel those implicitly.
    settle(opts.cancelOnHide && cancel && cancel.fn)
  }

  function focusableItems () {
    return Array.from(container.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter(node => !node.hidden && !node.disabled && node.getAttribute('aria-disabled') !== 'true' && node.getClientRects().length && window.getComputedStyle(node).visibility !== 'hidden')
  }

  function focusInitial () {
    const items = focusableItems()
    const preferred = focusSelector && container.querySelector(focusSelector)
    const target = items.includes(preferred) ? preferred : (items[0] || container)
    target.focus()
    if (preferred === target && typeof target.setSelectionRange === 'function') {
      target.setSelectionRange(0, target.value.length)
    }
  }

  function keepFocusInDialog (event) {
    if (request.state !== 'active') return
    if (!container.contains(event.target)) return focusInitial()
    // Only the actions (or a form control that submits) choose what Enter
    // does. Clicking the title or body text keeps the visible choice.
    if (cancelDiv.contains(event.target)) agreed = false
    else if (okDiv.contains(event.target) || event.target.closest?.(EDITABLE)) agreed = true
    else return
    setFocusOn()
  }

  function removeEventListener () {
    okDiv.removeEventListener('click', okListener)
    cancelDiv.removeEventListener('click', cancelListener)
    closeDiv.removeEventListener('click', cancelListener)
    container.removeEventListener('keydown', modalKeyEvent)
    container.removeEventListener('keyup', modalKeyUp)
    container.removeEventListener('input', endKeyHandoff)
    container.removeEventListener('pointerdown', endKeyHandoff)
    document.removeEventListener('focusin', keepFocusInDialog, true)
    container.removeEventListener('click', modalClickListener)
  }

  function modalClickListener (e) {
    if (e.target === container) cancelListener(e)
  }

  function activate (returnFocus) {
    previousFocus = returnFocus || document.activeElement
    pointerBlockedUntil = pointerHandoffUntil
    const keyGestureAt = lastOpeningKeyTime(document)
    keyHandoffUntil = Date.now() - keyGestureAt < KEY_HANDOFF_MS ? Date.now() + KEY_HANDOFF_MS : 0
    document.querySelector('body').appendChild(container)
    okDiv.hidden = content && content.modalOkHidden
    setFocusOn()
    okDiv.addEventListener('click', okListener)
    cancelDiv.addEventListener('click', cancelListener)
    closeDiv.addEventListener('click', cancelListener)
    container.addEventListener('keydown', modalKeyEvent)
    container.addEventListener('keyup', modalKeyUp)
    container.addEventListener('input', endKeyHandoff)
    container.addEventListener('pointerdown', endKeyHandoff)
    document.addEventListener('focusin', keepFocusInDialog, true)
    container.addEventListener('click', modalClickListener)
    container.style.display = 'block'
    focusInitial()
  }

  function settle (callback, event) {
    if (request.state === 'queued') {
      removeQueuedRequest(request)
      request.state = 'settled'
      if (callback) callback()
      return
    }
    if (request.state !== 'active') return
    request.state = 'settling'
    // A pointer click can synchronously open the next confirmation. Do not
    // let the second click of that gesture settle the new request as well.
    if (event && event.type === 'click' && event.detail > 0) pointerHandoffUntil = Date.now() + 500
    removeEventListener()
    try {
      if (callback) callback()
    } finally {
      container.style.display = 'none'
      if (container.parentElement) container.parentElement.removeChild(container)
      request.state = 'settled'
      if (activeRequest === request) activeRequest = null
      drainQueue(previousFocus)
      if (!activeRequest && previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') previousFocus.focus()
    }
  }

  request = {
    activate,
    container,
    state: 'queued'
  }
  request.controller = { container, okListener, cancelListener, hide }
  return request
}

function removeQueuedRequest (request) {
  const index = modalQueue.indexOf(request)
  if (index !== -1) modalQueue.splice(index, 1)
}

function drainQueue (returnFocus) {
  if (activeRequest) return
  while (modalQueue.length) {
    const request = modalQueue.shift()
    if (request.state !== 'queued') continue
    activeRequest = request
    request.state = 'active'
    request.activate(returnFocus)
    return
  }
}

function html (opts) {
  return yo`
  <div id="modal-dialog" data-id="modalDialogContainer" data-backdrop="static" data-keyboard="false" class="modal" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="modal-title-h6">
    <div id="modal-background" class="modal-dialog" role="document">
      <div class="modal-content ${css.modalContent} ${opts.class}">
        <div class="modal-header">
          <h6 id="modal-title-h6" class="modal-title" data-id="modalDialogModalTitle"></h6>
          <span class="modal-close">
            <i id="modal-close" data-i18n-title="Close" title="Close" class="fas fa-times" aria-hidden="true"></i>
          </span>
        </div>
        <div id="modal-body-id" class="modal-body ${css.modalBody}" data-id="modalDialogModalBody"></div>
        <div class="modal-footer" data-id="modalDialogModalFooter" autofocus>
          <button type="button" id="modal-footer-ok" class="${css.modalFooterOk} modal-ok btn btn-sm btn-light" tabindex='0'></button>
          <button type="button" id="modal-footer-cancel" class="${css.modalFooterCancel} modal-cancel btn btn-sm btn-light" tabindex='0' data-dismiss="modal"></button>
        </div>
      </div>
    </div>
  </div>`
}
