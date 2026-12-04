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

import { I18nElement } from '../../../i18n/react'
import React, { useEffect, useState } from 'react' //eslint-disable-line
import { diagnosticPosition, diagnosticEditorColumn } from './diagnostic-position'
import './renderer.css'
interface RendererProps {
  message: any;
  opt?: any,
  plugin: any,
  editor: any,
  config: any,
  fileManager: any
}

export const Renderer = ({ message, opt = {}, editor, config, fileManager, plugin }: RendererProps) => {
  const [messageText, setMessageText] = useState(null)
  const [editorOptions, setEditorOptions] = useState({
    useSpan: false,
    type: '',
    errFile: '',
    errLine: -1,
    errCol: -1
  })
  const [classList] = useState(opt.type === 'error' ? 'alert alert-danger' : 'alert alert-warning')
  const [close, setClose] = useState(false)

  useEffect(() => {
    if (!message) return
    let text

    if (typeof message === 'string') {
      text = message
    } else if (message.innerText) {
      text = message.innerText
    }

    // ^ e.g:
    // browser/gm.sol: Warning: Source file does not specify required compiler version! Consider adding "pragma solidity ^0.6.12
    // https://github.com/OpenZeppelin/openzeppelin-contracts/blob/release-v3.2.0/contracts/introspection/IERC1820Registry.sol:3:1: ParserError: Source file requires different compiler version (current compiler is 0.7.4+commit.3f05b770.Emscripten.clang) - note that nightly builds are considered to be strictly less than the released version
    let positionDetails = diagnosticPosition(text)
    const options = opt

    if (!positionDetails.errFile || (opt.errorType && opt.errorType === positionDetails.errFile)) {
      // Updated error reported includes '-->' before file details
      const errorDetails = text.split('-->')
      // errorDetails[1] will have file details
      if (errorDetails.length > 1) positionDetails = diagnosticPosition(errorDetails[1])
    }
    options.errLine = positionDetails.errLine
    options.errCol = positionDetails.errCol
    options.errFile = positionDetails.errFile.trim()

    if (!opt.noAnnotations && opt.errFile) {
      addAnnotation(opt.errFile, {
        row: opt.errLine,
        column: Math.max(-1, diagnosticEditorColumn(editor.get?.(opt.errFile), opt.errLine, opt.errCol) - 1),
        text: text,
        type: opt.type
      })
    }

    setMessageText(text)
    setEditorOptions(options)
    setClose(false)
  }, [message])

  const addAnnotation = (file, error) => {
    if (file === config.get('currentFile')) {
      plugin.call('editor', 'addAnnotation', error, file)
    }
  }

  const handleErrorClick = (opt) => {
    if (opt.click) {
      opt.click(message)
    } else if (opt.errFile !== undefined && opt.errLine !== undefined && opt.errCol !== undefined) {
      _errorClick(opt.errFile, opt.errLine, opt.errCol)
    }
  }

  const handleClose = () => {
    setClose(true)
  }

  const handleExplain = (e) => {
    // Don't trigger the row's error-jump click handler.
    e.stopPropagation()
    if (!plugin) return
    plugin.call('aiPanel', 'explainError', {
      message: messageText,
      file: editorOptions.errFile,
      line: editorOptions.errLine >= 0 ? editorOptions.errLine + 1 : undefined
    }).catch((err) => {
      // AI panel may not be activated yet; surface, never hang.
      console.error('aiPanel.explainError failed:', err)
    })
  }

  const _errorClick = (errFile, errLine, errCol) => {
    const jump = () => editor.gotoLine(errLine, diagnosticEditorColumn(editor.get?.(errFile), errLine, errCol))
    if (errFile !== config.get('currentFile')) {
      // TODO: refactor with this._components.contextView.jumpTo
      const provider = fileManager.fileProviderOf(errFile)
      if (provider) {
        // Only jump to a file that actually exists — an unresolved import (e.g.
        // a removed @openzeppelin/…/Counters.sol) has no local file, so opening
        // it throws. RETURN the open() promise so its rejection is caught here
        // instead of surfacing as an uncaught runtime error (dev-overlay crash).
        provider.exists(errFile).then((exist) => {
          if (!exist) return
          return Promise.resolve(fileManager.open(errFile)).then(jump)
        }).catch(error => {
          if (error) return console.log(error)
        })
      }
    } else {
      jump()
    }
  }

  const sourceAction = <button type="button" className="diagnostic-source-action" data-id="rendererSource" onClick={event => {
    event.stopPropagation()
    handleErrorClick(editorOptions)
  }}>{messageText}</button>

  return (
    <>
      {
        messageText && !close && (
          <div className={`sol ${editorOptions.type} ${classList}`} data-id={editorOptions.errFile} onClick={() => handleErrorClick(editorOptions)}>
            { editorOptions.useSpan ? <span>{sourceAction}</span> : <pre>{sourceAction}</pre> }
            <I18nElement as={'button'} type="button" i18nAttrs={['title', 'aria-label']} className="ai-explain" data-id="rendererExplain" title="Explain this error with AI" aria-label="Explain this error with AI" onClick={handleExplain}>
              <i className="fas fa-magic" aria-hidden="true"></i>
            </I18nElement>
            <div className="close" data-id="renderer" onClick={handleClose}>
              <i className="fas fa-times"></i>
            </div>
          </div>)
      }
    </>
  )
}
