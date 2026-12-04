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

import { I18nText } from '../../../../../remix-ui/i18n/react'
import React from 'react'
import classNames from 'classnames'
import CodeHighlight from '../../common/CodeHighlight'
import { formatAIModelName } from '../../../services/aiModelCatalog.js'
import { aiResponseNoticeMessage } from '../../../services/aiResponseNotices'
import { aiResponseErrorMessage } from '../../../services/aiResponseErrors'

const OtherDialogueItemRender = ({
  text,
  gptv,
  error,
  errorMessageId,
  responseNoticeId,
  taskNoticeId,
  toolOutcomeNotice,
  chatKey,
  toReAnswer,
  isLastChat,
  loadingCompleted
}) => {
  const itemClass = classNames('other-dialogue-item', {
    'error-item': error === '1'
  })
  const ownedErrorMessage = error === '1' ? aiResponseErrorMessage(errorMessageId) : undefined
  const notice = aiResponseNoticeMessage(responseNoticeId)
  const taskNotice = aiResponseNoticeMessage(taskNoticeId)
  return (
    <div className={itemClass} key={chatKey}>
      <div
        className={'avatar flex-center'}
      >
        <img src="assets/img/aiAssistant.png" alt="" aria-hidden="true"/>
      </div>
      <div className="dialogue-wrapper">
        {formatAIModelName(gptv) ? <span>{formatAIModelName(gptv)}</span> : null}
        <div className="dialogue">
          {ownedErrorMessage
            ? <I18nText message={ownedErrorMessage} />
            : <CodeHighlight isLastChat={isLastChat} text={text} index={chatKey} loadingCompleted={loadingCompleted} />}
          {toolOutcomeNotice && <div className='ai-response-notice' role='status' data-id='aiWriteOutcome'><I18nText message={toolOutcomeNotice} /></div>}
          {notice && <div className="ai-response-notice" role="status"><I18nText message={notice} /></div>}
          {taskNotice && <div className="ai-response-notice" role="status" data-id="aiTaskOutcome"><I18nText message={taskNotice} /></div>}
          {error === '1' && isLastChat && (
            <span className="re-answer-wrapper"><I18nText message={'Then, you can'} /><button type="button" onClick={toReAnswer} className="re-answer"><I18nText message={'try again.'} /></button>
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

export default React.memo(OtherDialogueItemRender)
