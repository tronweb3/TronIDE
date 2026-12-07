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
import React from 'react' // eslint-disable-line

import './modal-dialog-custom.css'

/* eslint-disable-next-line */
export interface ModalDialogCustomProps {}

export const ModalDialogCustom = (props: ModalDialogCustomProps) => {
  return (
    <div>
      <h1><I18nText message={'Welcome to modal-dialog-custom!'} /></h1>
    </div>
  )
}

export default ModalDialogCustom
