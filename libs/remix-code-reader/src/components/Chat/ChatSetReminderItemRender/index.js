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
import React, { Component } from 'react'
import './index.css'
// import { injectIntl } from "react-intl";
import IconComponent from '../../common/IconComponent'
// import { tu, tv } from "@/utils/i18n";

class ChatSetReminderItemRender extends Component {
  render () {
    const { reminder, toReAnswer } = this.props
    // This field can also contain provider errors. Translate only our exact
    // missing-key guidance, including older persisted system reminders.
    const ownedReminder = reminder === 'Open TRON IDE AI Assistant settings and add an API key (not required for local Ollama).'
    return (
      <div className="other-dialogue-item chat-set-reminder-item">
        <div className={'avatar flex-center'}>
          {/* <IconComponent className="tron-icon" icon="#icon-AI" /> */}
          <img src="assets/img/aiAssistant.png" alt="" aria-hidden="true"/>
        </div>
        <div className="dialogue-wrapper">
          <div className="dialogue">
            {/* <span className="finger" role="img" aria-label="Finger">👈</span> */}
            <span className="need-set-input-item">{ownedReminder ? <I18nText message={reminder} /> : reminder}</span>
            <span>{<I18nText message={'Then, you can'} />}</span>
            <button type="button" className="re-submit" onClick={toReAnswer}>{<I18nText message={'try again.'} />}</button>
          </div>
        </div>
      </div>
    )
  }
}

export default React.memo(ChatSetReminderItemRender)
