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

import { I18nText, useLocale } from '../../../i18n/react'
import { uiMessage, isUiMessage, t } from '../../../i18n'
import React, { useEffect, useRef, useState } from 'react' // eslint-disable-line
import { ModalDialog } from '@remix-ui/modal-dialog' // eslint-disable-line

import './toaster.css'

/* eslint-disable-next-line */
export interface ToasterProps {
  message: string | JSX.Element | ReturnType<typeof uiMessage>
  timeOut?: number
  onClose?: () => void
}

export const Toaster = (props: ToasterProps) => {
  useLocale()
  const autoHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const finishHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const messageGeneration = useRef(0)
  const [state, setState] = useState({
    message: '' as ToasterProps['message'],
    hide: true,
    hiding: false,
    timeOutId: null,
    timeOut: props.timeOut || 7000,
    showModal: false
  })

  const clearAutoHideTimer = () => {
    if (autoHideTimer.current) clearTimeout(autoHideTimer.current)
    autoHideTimer.current = null
  }

  const clearFinishHideTimer = () => {
    if (finishHideTimer.current) clearTimeout(finishHideTimer.current)
    finishHideTimer.current = null
  }

  const closeTheToaster = () => {
    clearAutoHideTimer()
    clearFinishHideTimer()
    setState(prevState => {
      return { ...prevState, message: '', hide: true, hiding: false, timeOutId: null, showModal: false }
    })
    props.onClose?.()
  }

  useEffect(() => {
    clearAutoHideTimer()
    clearFinishHideTimer()
    const generation = ++messageGeneration.current
    if (!props.message) {
      setState(prevState => {
        return { ...prevState, message: '', hide: true, hiding: false, timeOutId: null, showModal: false }
      })
      return
    }

    const timeOutId = setTimeout(() => {
      if (generation !== messageGeneration.current) return
      autoHideTimer.current = null
      setState(prevState => {
        return { ...prevState, hiding: true }
      })
    }, props.timeOut || 7000)
    autoHideTimer.current = timeOutId

    setState(prevState => {
      return { ...prevState, hide: false, hiding: false, timeOutId, message: props.message }
    })

    return () => {
      clearAutoHideTimer()
      clearFinishHideTimer()
    }
  }, [props.message, props.timeOut])

  useEffect(() => {
    clearFinishHideTimer()
    if (!state.hiding) return
    const generation = messageGeneration.current
    finishHideTimer.current = setTimeout(() => {
      if (generation !== messageGeneration.current) return
      finishHideTimer.current = null
      closeTheToaster()
    }, 1800)
    return clearFinishHideTimer
  }, [state.hiding])

  useEffect(() => () => {
    clearAutoHideTimer()
    clearFinishHideTimer()
  }, [])

  const showFullMessage = () => {
    setState(prevState => {
      return { ...prevState, showModal: true }
    })
  }

  const hideFullMessage = () => { //eslint-disable-line
    setState(prevState => {
      return { ...prevState, showModal: false }
    })
  }

  const handleMouseEnter = () => {
    clearAutoHideTimer()
    setState(prevState => {
      return { ...prevState, timeOutId: null }
    })
  }

  const handleMouseLeave = () => {
    if (!autoHideTimer.current) {
      const generation = messageGeneration.current
      const timeOutId = setTimeout(() => {
        if (generation !== messageGeneration.current) return
        autoHideTimer.current = null
        setState(prevState => {
          return { ...prevState, hiding: true }
        })
      }, props.timeOut || 7000)
      autoHideTimer.current = timeOutId

      setState(prevState => {
        return { ...prevState, timeOutId }
      })
    }
  }

  // Retain descriptors until render. A locale change updates the existing
  // notice, but never restarts its expiry or translates opaque upstream text.
  const fullMessage = isUiMessage(props.message) ? t(props.message) : props.message
  const message = isUiMessage(state.message) ? t(state.message) : state.message
  const shortMessage = typeof message === 'string' && message.length > 201 ? message.substring(0, 200) + '...' : message

  return (
    <>
      <ModalDialog
        message={fullMessage}
        cancelLabel='Close'
        cancelFn={() => {}}
        hide={!state.showModal}
        handleHide={hideFullMessage}
      />
      { !state.hide &&
        <div data-shared="tooltipPopup" role="status" aria-live="polite" aria-atomic="true" className={`remixui_tooltip alert alert-info p-2 ${state.hiding ? 'remixui_animateTop' : 'remixui_animateBottom'}`} onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave}>
          <span className="px-2">
            { shortMessage }
            { (typeof fullMessage === 'string' && fullMessage.length > 201) && <button className="btn btn-secondary btn-sm mx-3" style={{ whiteSpace: 'nowrap' }} onClick={showFullMessage}><I18nText message={'Show full message'} /></button> }
          </span>
          <span style={{ alignSelf: 'baseline' }}>
            <button type="button" data-id="tooltipCloseButton" aria-label={t('Close')} className="fas fa-times btn-info mx-1 p-0" onClick={closeTheToaster}></button>
          </span>
        </div>
      }
    </>
  )
}

export default Toaster
