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

import { I18nText, I18nElement } from '../../../i18n/react'
import React, { useRef, useState, useEffect, useLayoutEffect, useId } from 'react' // eslint-disable-line
import { ModalDialogProps } from './types' // eslint-disable-line

import './remix-ui-modal-dialog.css'

const { lastOpeningKeyTime } = require('./modal-keyboard')

// A dialog opened by an Enter/Space press must not be settled by the next or
// a held press of it (the keyboard counterpart of the legacy pointer handoff).
const KEY_HANDOFF_MS = 500
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

export const ModalDialog = (props: ModalDialogProps) => {
  const generatedId = useId()
  const modalId = props.id || `modalDialog${String(generatedId).replace(/[^A-Za-z0-9_-]/g, '')}`
  const [toggleBtn, setToggleBtn] = useState(true)
  const modal = useRef(null)
  // A held key, or the next press of the Enter/Space that opened this dialog,
  // belongs to that gesture and must not settle a dialog nobody has seen yet.
  const keyHandoffUntil = useRef(0)
  const suppressedSpace = useRef(false)
  useLayoutEffect(() => {
    if (props.hide) return
    const keyGestureAt = lastOpeningKeyTime(document)
    keyHandoffUntil.current = Date.now() - keyGestureAt < KEY_HANDOFF_MS ? Date.now() + KEY_HANDOFF_MS : 0
  }, [props.hide, props.okFn])
  // Typing, another key or the pointer shows the dialog is being used.
  const endKeyHandoff = event => {
    if (event.type !== 'keydown' || ![13, 32, 16, 17, 18, 91, 93].includes(event.keyCode)) keyHandoffUntil.current = 0
  }

  const runActionAndHide = (action?: (...args: any[]) => any, confirming = false) => {
    if (confirming && props.beforeConfirm && !props.beforeConfirm()) return
    let result
    try {
      if (action) result = action()
    } catch (error) {
      // A modal action must not leave the dialog stuck open. Keep the failure
      // observable while still running the common hide/cleanup path.
      console.error('[ModalDialog] action failed', error)
    } finally {
      props.handleHide()
    }
    if (result && typeof result.catch === 'function') {
      result.catch(error => console.error('[ModalDialog] async action failed', error))
    }
  }

  useEffect(() => {
    if (props.hide || !modal.current) return
    setToggleBtn(true)
    const node = modal.current as HTMLElement
    const previousFocus = document.activeElement as HTMLElement
    const focusable = () => Array.from(node.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    )).filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')
    const preferred = node.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled])') || node.querySelector<HTMLElement>('.modal-ok') || focusable()[0] || node
    preferred.focus()
    // Trap Tab locally so portalled pickers and nested dialogs can still focus.
    const cycleFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const items = focusable()
      const index = items.indexOf(document.activeElement as HTMLElement)
      if (!items.length || (event.shiftKey ? index <= 0 : index === items.length - 1)) {
        event.preventDefault()
        ;((event.shiftKey ? items[items.length - 1] : items[0]) || node).focus()
      }
    }
    node.addEventListener('keydown', cycleFocus)
    return () => {
      node.removeEventListener('keydown', cycleFocus)
      // Do not steal focus from a caller that moved on while the dialog was
      // closing. This is especially important for queued dialogs: an async
      // action can finish just as the next command focuses another control.
      // Restore the opener only when focus is still inside the closing dialog
      // (or has fallen back to the document body).
      const activeElement = document.activeElement as HTMLElement
      const focusStillInDialog = !activeElement || activeElement === document.body || node.contains(activeElement)
      if (focusStillInDialog && previousFocus?.isConnected && !node.contains(previousFocus)) previousFocus.focus()
    }
  }, [props.hide])

  const modalKeyEvent = (event) => {
    const { keyCode } = event
    endKeyHandoff(event)
    // Only keys that would act on the dialog are held back: an action button's
    // native activation, or an Enter the dialog itself would submit.
    if ((keyCode === 13 || keyCode === 32) && (event.repeat || Date.now() < keyHandoffUntil.current)) {
      const action = !!event.target.closest('.modal-ok, .modal-cancel, .modal-close')
      if (keyCode === 32 ? action : (action || require('./modal-keyboard').shouldSubmitOnEnter(event))) {
        event.preventDefault()
        event.stopPropagation()
        if (keyCode === 32) suppressedSpace.current = true
        return
      }
    }
    if (keyCode === 27) { // Esc
      runActionAndHide(props.cancelFn)
    } else if (keyCode === 13) { // Enter
      if (!require('./modal-keyboard').shouldSubmitOnEnter(event)) return
      if (toggleBtn ? !props.okLabel : !props.cancelLabel) return
      event.preventDefault()
      runActionAndHide(toggleBtn ? props.okFn : props.cancelFn, toggleBtn)
    } else if (keyCode === 37 || keyCode === 39) {
      if (event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false])')) return
      const button = (modal.current as HTMLElement).querySelector<HTMLElement>(keyCode === 37 ? '.modal-ok' : '.modal-cancel')
      if (button) {
        event.preventDefault()
        button.focus()
      }
    }
  }

  return (
    <div
      data-id={`${modalId}ModalDialogContainer-react`}
      data-backdrop="static"
      data-keyboard="false"
      className='modal'
      style={{ display: props.hide ? 'none' : 'block' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${modalId}ModalDialogModalTitle-react`}
    >
      <div className="modal-dialog" role="document">
        <div
          ref={modal}
          tabIndex={-1}
          className={'modal-content remixModalContent ' + (props.modalClass ? props.modalClass : '')}
          onKeyDown={modalKeyEvent}
          onInput={endKeyHandoff}
          onPointerDown={endKeyHandoff}
          onKeyUp={event => {
            // A button activates on Space keyup; drop the keyup of a suppressed keydown.
            if (event.keyCode !== 32 || !suppressedSpace.current) return
            suppressedSpace.current = false
            event.preventDefault()
            event.stopPropagation()
          }}
          onFocus={event => {
            // Only the actions (or a form control that submits) choose what
            // Enter does. Clicking the title or body text keeps the choice.
            if (event.target.closest('.modal-cancel')) setToggleBtn(false)
            else if (event.target.closest('.modal-ok') || event.target.closest(EDITABLE)) setToggleBtn(true)
          }}
        >
          <div className="modal-header">
            <h6 id={`${modalId}ModalDialogModalTitle-react`} className="modal-title" data-id={`${modalId}ModalDialogModalTitle-react`}>
              {props.title && (typeof props.title === 'string' ? <I18nText message={props.title} /> : props.title)}
            </h6>
            {!props.showCancelIcon &&
            <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} type="button" className="modal-close" aria-label="Close dialog" title="Close" onClick={() => runActionAndHide(props.cancelFn)}>
              <i className="fas fa-times" aria-hidden="true"></i>
            </I18nElement>
            }
          </div>
          <div className="modal-body text-break remixModalBody" data-id={`${modalId}ModalDialogModalBody-react`}>
            { props.children || props.message }
          </div>
          <div className="modal-footer" data-id={`${modalId}ModalDialogModalFooter-react`}>
            {/* todo add autofocus ^^ */}
            { props.okLabel &&
              <button
                type="button"
                data-id={`${modalId}-modal-footer-ok-react`}
                className={'modal-ok btn btn-sm ' + (toggleBtn ? 'btn-dark' : 'btn-light')}
                onClick={() => {
                  runActionAndHide(props.okFn, true)
                }}
              >
                <I18nText message={props.okLabel} />
              </button>
            }
            { props.cancelLabel &&
              <button
                type="button"
                data-id={`${modalId}-modal-footer-cancel-react`}
                className={'modal-cancel btn btn-sm ' + (toggleBtn ? 'btn-light' : 'btn-dark')}
                data-dismiss="modal"
                onClick={() => {
                  runActionAndHide(props.cancelFn)
                }}
              >
                <I18nText message={props.cancelLabel} />
              </button>
            }
          </div>
        </div>
      </div>
    </div>
  )
}

export default ModalDialog
