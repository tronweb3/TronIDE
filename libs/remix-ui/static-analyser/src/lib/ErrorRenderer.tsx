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

import { I18nText } from '../../../i18n/react'
import React from 'react' //eslint-disable-line

interface ErrorRendererProps {
  message: any;
  opt: any,
  warningErrors: any
  editor: any
}

const ErrorRenderer = ({ message, opt, editor }: ErrorRendererProps) => {
  const getPositionDetails = (msg: any) => {
    const result = { } as Record<string, number | string>

    // To handle some compiler warning without location like SPDX license warning etc
    if (!msg.includes(':')) return { errLine: -1, errCol: -1, errFile: msg }

    // extract line / column
    let position = msg.match(/^(.*?):([0-9]*?):([0-9]*?)?/)
    result.errLine = position ? parseInt(position[2]) - 1 : -1
    result.errCol = position ? parseInt(position[3]) : -1

    // extract file
    position = msg.match(/^(https:.*?|http:.*?|.*?):/)
    result.errFile = position ? position[1] : ''
    return result
  }

  const handlePointToErrorOnClick = (location, fileName) => {
    editor.call('editor', 'discardHighlight')
    editor.call('editor', 'highlight', location, fileName)
  }

  if (!message) return
  let position = getPositionDetails(message)
  if (!position.errFile || (opt.errorType && opt.errorType === position.errFile)) {
    // Updated error reported includes '-->' before file details
    const errorDetails = message.split('-->')
    // errorDetails[1] will have file details
    if (errorDetails.length > 1) position = getPositionDetails(errorDetails[1])
  }
  opt.errLine = position.errLine
  opt.errCol = position.errCol
  opt.errFile = position.errFile.trim()
  const classList = opt.type === 'error' ? 'alert alert-danger' : 'alert alert-warning'
  return (
    <div>
      <div className={`sol ${opt.type} ${classList}`}>
        <div className="close" data-id="renderer">
          <i className="fas fa-times"></i>
        </div>
        <span className='d-flex flex-column' onClick={() => handlePointToErrorOnClick(opt.location, opt.fileName)}>
          <span className='h6 font-weight-bold'>{opt.name}</span>
          { opt.item.warning }
          {opt.item.more
            ? <span><a href={opt.item.more} target='_blank' rel='noopener noreferrer' onClick={event => event.stopPropagation()}><I18nText message={'more'} /></a></span>
            : <span> </span>
          }
          <button
            type="button"
            className="btn btn-link text-left p-0 align-self-start"
            title={`Position in ${opt.errFile}`}
            disabled={!opt.location?.start || !opt.location?.end}
            onClick={event => {
              event.stopPropagation()
              handlePointToErrorOnClick(opt.location, opt.fileName)
            }}
          ><I18nText message={'Pos:'} /> {opt.locationString}</button>
        </span>
      </div>
    </div>
  )
}

export default ErrorRenderer
