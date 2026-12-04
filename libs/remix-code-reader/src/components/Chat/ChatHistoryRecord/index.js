/*
 * Copyright 2022 [TronIDE]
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

import { I18nText, I18nElement } from '../../../../../remix-ui/i18n/react'
import { t } from '../../../../../remix-ui/i18n'
import { aiResponseNoticeMessage } from '../../../services/aiResponseNotices'
import { aiResponseErrorMessage } from '../../../services/aiResponseErrors'
import React, { Component } from 'react'
import './index.css'
// import { injectIntl } from "react-intl";
import IconComponent from '../../common/IconComponent'
import dayjs from 'dayjs'
// import { tv } from "@/utils/i18n";
// import localforage from 'localforage';
import Dropdown from 'antd/lib/dropdown'
import Menu from 'antd/lib/menu'

// Export the same outcome information users can see beside a response. A
// partial/stopped answer must not look complete after it leaves the IDE.
// Only owned status/error fields are translated; prompt and model text keep
// their original bytes, including whitespace and code blocks.
export const formatChatHistory = (chatList = []) => chatList.map(item => {
  if (!item) return ''
  if (item.newSession) return '------------------------New Chat------------------------\n\n'
  if (item.reminder) {
    const missingKey = 'Open TRON IDE AI Assistant settings and add an API key (not required for local Ollama).'
    return `${item.reminder === missingKey ? t(missingKey) : item.reminder}\n\n\n`
  }
  if (!item.type) return ''
  const text = typeof item.text === 'string' ? item.text : ''
  if (item.type !== '1') return `Me: \n${text}\n\n\n`
  const ownedError = item.error === '1' && aiResponseErrorMessage(item.errorMessageId)
  const notices = [
    item.toolOutcomeNotice,
    aiResponseNoticeMessage(item.responseNoticeId),
    aiResponseNoticeMessage(item.taskNoticeId)
  ].filter(message => typeof message === 'string' && message).map(message => t(message))
  const content = [ownedError ? t(ownedError) : text, ...notices].filter(value => value !== '').join('\n')
  return `${item.gptv || ''}: \n${content}\n\n\n`
}).join('')

class ChatHistoryRecord extends Component {
  constructor (props) {
    super(props)
    this.triggerRef = React.createRef()

    this.state = {
      isOpen: false
    }
  }

  componentDidMount () {

  }

  downChatHistoryRecord = async () => {
    const content = formatChatHistory(this.props.chatList)

    const blob = new Blob([content])
    let evt = document.createEvent('HTMLEvents')
    evt.initEvent('click', true, true)
    const aLink = document.createElement('a')
    aLink.download = `TRONIDEAI_Assistant_History_${dayjs().format('YYYYMMDD')}.txt`
    const objectUrl = URL.createObjectURL(blob)
    aLink.href = objectUrl
    aLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
    // Keep the URL alive through the click dispatch, then release the Blob
    // backing store so repeated exports do not leak memory.
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0)
    gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'download_records' })
  }

  renderMenu = () => (
    <Menu className="chat-history-menu-wrapper"
      data-testid='dropdown-menu'
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          this.setState({ isOpen: false }, () => window.requestAnimationFrame(() => this.triggerRef.current?.focus()))
        }
      }}
      onClick={({ key }) => {
        this.setState({ isOpen: false })
        if (key === 'new' && !this.props.busy) this.props.onNewChat?.()
        if (key === 'down') this.downChatHistoryRecord()
        if (key === 'clear' && !this.props.busy) this.props.clearHistoryRecord()
      }}
      items={[{
        key: 'new',
        disabled: this.props.busy,
        label: <span data-id='aiNewChat'><I18nText message={'New chat'} /></span>
      }, {
        key: 'down',
        label: <I18nText message={'Download chat history'} />
      }, {
        key: 'clear',
        disabled: this.props.busy,
        label: <I18nText message={'Delete chat history'} />
      }]} />
  )

  handleOpenChange = (open) => {
    this.setState({
      isOpen: open
    })
  }

  render () {
    let { isOpen } = this.state
    return (
      <div className="d-flex align-items-center chat-history-record-wrapper">
        <Dropdown dropdownRender={this.renderMenu} trigger={['hover', 'click']} open={isOpen} onOpenChange={this.handleOpenChange}>
          <I18nElement as={'button'} ref={this.triggerRef} i18nAttrs={['aria-label']} type="button" aria-label="Chat history actions" aria-haspopup="menu" aria-expanded={isOpen} data-testid='chat-history-oper-trigger' className="camera-icon"
            onKeyDown={event => {
              if (event.key === 'Escape' && this.state.isOpen) {
                event.preventDefault()
                event.stopPropagation()
                this.setState({ isOpen: false })
              }
            }}>
            <IconComponent className={`tron-icon tron-icon-camera ${isOpen && 'camera-icon-active'}`} icon='#icon-icon-more4' />
          </I18nElement>
        </Dropdown>
      </div>
    )
  }
}

export default ChatHistoryRecord
