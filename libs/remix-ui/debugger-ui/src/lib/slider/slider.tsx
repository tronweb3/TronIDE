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

import React, { useState, useEffect } from 'react' // eslint-disable-line
import { I18nElement } from '../../../../i18n/react'

export const Slider = ({ jumpTo, sliderValue, traceLength }) => {
  const [state, setState] = useState({
    currentValue: 0
  })

  useEffect(() => {
    setValue(sliderValue)
  }, [sliderValue])

  const setValue = (value) => {
    if (value === state.currentValue) return
    setState(prevState => {
      return { ...prevState, currentValue: value }
    })
    jumpTo && jumpTo(value)
  }

  const handleChange = (e) => {
    const value = parseInt(e.target.value)

    setValue(value)
  }

  return (
    <div>
      <I18nElement as="input" i18nAttrs={['aria-label']} aria-label="Execution step" id='slider'
        data-id="slider"
        className='w-100 my-0'
        type='range'
        min={0}
        max={traceLength ? traceLength - 1 : 0}
        value={state.currentValue}
        aria-valuetext={`${state.currentValue + 1} / ${traceLength || 0}`}
        onChange={handleChange}
        disabled={traceLength ? traceLength === 0 : true}
      />
    </div>
  )
}

export default Slider
