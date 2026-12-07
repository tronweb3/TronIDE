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

import { I18nElement, I18nText } from '../../../../i18n/react'
import React, { useState, useEffect } from 'react' // eslint-disable-line
import Tooltip from 'antd/lib/tooltip'
import './button-navigator.css'

export const ButtonNavigation = ({ stepOverBack, stepIntoBack, stepIntoForward, stepOverForward, jumpOut, jumpPreviousBreakpoint, jumpNextBreakpoint, jumpToException, revertedReason, stepState, jumpOutDisabled }) => {
  const [state, setState] = useState({
    intoBackDisabled: true,
    overBackDisabled: true,
    intoForwardDisabled: true,
    overForwardDisabled: true,
    jumpOutDisabled: true,
    jumpNextBreakpointDisabled: true,
    jumpPreviousBreakpointDisabled: true
  })

  useEffect(() => {
    stepChanged(stepState, jumpOutDisabled)
  }, [stepState, jumpOutDisabled])

  const reset = () => {
    setState(() => {
      return {
        intoBackDisabled: true,
        overBackDisabled: true,
        intoForwardDisabled: true,
        overForwardDisabled: true,
        jumpOutDisabled: true,
        jumpNextBreakpointDisabled: true,
        jumpPreviousBreakpointDisabled: true
      }
    })
  }

  const stepChanged = (stepState, jumpOutDisabled) => {
    if (stepState === 'invalid') {
      // TODO: probably not necessary, already implicit done in the next steps
      reset()
      return
    }

    setState(() => {
      return {
        intoBackDisabled: stepState === 'initial',
        overBackDisabled: stepState === 'initial',
        jumpPreviousBreakpointDisabled: stepState === 'initial',
        intoForwardDisabled: stepState === 'end',
        overForwardDisabled: stepState === 'end',
        jumpNextBreakpointDisabled: stepState === 'end',
        jumpOutDisabled: (jumpOutDisabled !== null) && (jumpOutDisabled !== undefined) ? jumpOutDisabled : true
      }
    })
  }

  return (
    <div className="buttons">
      <div className="stepButtons btn-group py-1">
        <I18nElement as={Tooltip} i18nAttrs={['title']} title='Step over back'>
          <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} id='overback' aria-label='Step over backward' title='Step over backward' className='btn btn-primary btn-sm navigator stepButton fas fa-reply' onClick={() => { stepOverBack && stepOverBack() }} disabled={state.overBackDisabled} ></I18nElement>
        </I18nElement>
        <I18nElement as={Tooltip} i18nAttrs={['title']} title='Step back'>
          <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} id='intoback' aria-label='Step backward' title='Step backward' data-id="buttonNavigatorIntoBack" className='btn btn-primary btn-sm navigator stepButton fas fa-level-up-alt' onClick={() => { stepIntoBack && stepIntoBack() }} disabled={state.intoBackDisabled}></I18nElement>
        </I18nElement>
        <I18nElement as={Tooltip} i18nAttrs={['title']} title='Step into'>
          <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} id='intoforward' aria-label='Step into' title='Step into' data-id="buttonNavigatorIntoForward" className='btn btn-primary btn-sm navigator stepButton fas fa-level-down-alt' onClick={() => { stepIntoForward && stepIntoForward() }} disabled={state.intoForwardDisabled}></I18nElement>
        </I18nElement>
        <I18nElement as={Tooltip} i18nAttrs={['title']} title='Step over forward'>
          <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} id='overforward' aria-label='Step over forward' title='Step over forward' className='btn btn-primary btn-sm navigator stepButton fas fa-share' onClick={() => { stepOverForward && stepOverForward() }} disabled={state.overForwardDisabled}></I18nElement>
        </I18nElement>
      </div>

      <div className="jumpButtons btn-group py-1">
        <I18nElement as={Tooltip} i18nAttrs={['title']} title='Jump to the previous breakpoint'>
          <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} aria-label='Jump to previous breakpoint' title='Jump to previous breakpoint' className='btn btn-primary btn-sm navigator jumpButton fas fa-step-backward' id='jumppreviousbreakpoint' data-id="buttonNavigatorJumpPreviousBreakpoint" onClick={() => { jumpPreviousBreakpoint && jumpPreviousBreakpoint() }} disabled={state.jumpPreviousBreakpointDisabled}></I18nElement>
        </I18nElement>
        <I18nElement as={Tooltip} i18nAttrs={['title']} title='Jump out'>
          <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} aria-label='Jump out' title='Jump out' className='btn btn-primary btn-sm navigator jumpButton fas fa-eject' id='jumpout' onClick={() => { jumpOut && jumpOut() }} disabled={state.jumpOutDisabled}></I18nElement>
        </I18nElement>
        <I18nElement as={Tooltip} i18nAttrs={['title']} title='Jump to the next breakpoint'>
          <I18nElement as={'button'} i18nAttrs={['aria-label', 'title']} aria-label='Jump to next breakpoint' title='Jump to next breakpoint' className='btn btn-primary btn-sm navigator jumpButton fas fa-step-forward' id='jumpnextbreakpoint' data-id="buttonNavigatorJumpNextBreakpoint" onClick={() => { jumpNextBreakpoint && jumpNextBreakpoint() }} disabled={state.jumpNextBreakpointDisabled}></I18nElement>
        </I18nElement>
      </div>
      <div id='reverted' style={{ display: revertedReason === '' ? 'none' : 'block' }}>
        <I18nElement as={'button'} i18nAttrs={['title', 'aria-label']} id='jumptoexception' title='Jump to exception' aria-label='Jump to exception' className='btn btn-danger btn-sm navigator button fas fa-exclamation-triangle' onClick={() => { jumpToException && jumpToException() }} disabled={state.jumpOutDisabled}>
        </I18nElement>
        <span><I18nText message={'State changes made during this call will be reverted.'} /></span>
        <span id='outofgas' style={{ display: revertedReason === 'outofgas' ? 'inline' : 'none' }}><I18nText message={'This call will run out of gas.'} /></span>
        <span id='parenthasthrown' style={{ display: revertedReason === 'parenthasthrown' ? 'inline' : 'none' }}><I18nText message={'The parent call will throw an exception'} /></span>
      </div>
    </div>
  )
}

export default ButtonNavigation
