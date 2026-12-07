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

import React from 'react' //eslint-disable-line

export const compilation = (analysisModule, dispatch, refreshCurrent = () => {}) => {
  if (analysisModule) {
    const onCompilationFinished = (file, source, languageVersion, data) => {
      // languageVersion is the real solc version now (was the literal
      // 'soljson') — a positive 'soljson' test would drop every compilation
      // and leave the analyzer reporting "no compilation" forever.
      if (!languageVersion || languageVersion.indexOf('vyper') === 0) return
      dispatch({ type: 'compilationFinished', payload: { file, source, languageVersion, data } })
      refreshCurrent()
    }
    analysisModule.on(
      'solidity',
      'compilationFinished',
      onCompilationFinished
    )
    analysisModule.on('solidity', 'compilationFailed', () => dispatch({ type: 'reset' }))
    return () => {
      analysisModule.off('solidity', 'compilationFinished')
      analysisModule.off('solidity', 'compilationFailed')
    }
  }
}
