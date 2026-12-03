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

import React from 'react'
import { formatAIModelName } from '../../../services/aiModelCatalog.js'

const LoadingDialogueItemRender = ({ gptv }) => {
  return (
    <div className="other-dialogue-item loading-dialogue-item">
      <div
        className={'avatar flex-center'}
      >
        <img src="assets/img/aiAssistant.png" alt="" aria-hidden="true"/>
      </div>
      <div className="dialogue-wrapper">
        {formatAIModelName(gptv) ? <span>{formatAIModelName(gptv)}</span> : null}
        <div className="dialogue">
          <div className="loader-wrapper">
            <span className="loader"></span>
          </div>
        </div>
      </div>
    </div>
  )
}

export default React.memo(LoadingDialogueItemRender)
