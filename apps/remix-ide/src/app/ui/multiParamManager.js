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

'use strict'

const { html: yo, i18nText, bindAttribute } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../../../libs/remix-ui/i18n')
var css = require('../../universal-dapp-styles')
var copyToClipboard = require('./copy-to-clipboard')
var modalDialogCustom = require('./modal-dialog-custom')
var remixLib = require('@remix-project/remix-lib')
var txFormat = remixLib.execution.txFormat
var txIntegerUtils = remixLib.execution.txIntegerUtils

const { integerArgumentError } = require('./abi-integer-validation')
let parameterErrorId = 0

class MultiParamManager {
  /**
    *
    * @param {bool} lookupOnly
    * @param {Object} funABI
    * @param {Function} clickMultiCallBack
    * @param {string} inputs
    * @param {string} title
    * @param {string} evmBC
    *
    */
  constructor (lookupOnly, funABI, clickCallBack, inputs, title, evmBC, isDeploy) {
    this.lookupOnly = lookupOnly
    this.funABI = { ...funABI, inputs: funABI.inputs || [] }
    this.clickCallBack = clickCallBack
    this.inputs = inputs
    this.title = title
    this.evmBC = evmBC
    this.basicInputField = null
    this.multiFields = null
    this.isDeploy = isDeploy
  }

  switchMethodViewOn () {
    this.clearParameterError()
    if (!this.validateSingleInputUnsafeIntegers()) return
    try { this.makeMultiVal() } catch (_) {
      return this.showParameterError(this.basicInputField, 'Check argument syntax.')
    }
    this.contractActionsContainerSingle.style.display = 'none'
    this.contractActionsContainerMulti.style.display = 'flex'
    const focusTarget = this.multiFields.querySelector('input') || this.contractActionsContainerMulti.querySelector('[data-id="collapseMethodParameters"]')
    focusTarget.focus()
  }

  switchMethodViewOff () {
    this.contractActionsContainerSingle.style.display = 'flex'
    this.contractActionsContainerMulti.style.display = 'none'
    this.basicInputField.value = this.getMultiValsString()
    this.expandButton.focus()
  }

  getValue (item, index) {
    var valStr = item.value.join('')
    return valStr
  }

  getMultiValsString () {
    const values = [...this.multiFields.querySelectorAll('input')].map(input => input.value)
    if (values.every(value => value === '')) return ''
    return values.map(value => {
      const normalized = txFormat.normalizeJsonLikeParamLiterals(value)
      try {
        JSON.parse(normalized)
        return normalized
      } catch (_) {
        // Expanded text fields also accept unquoted strings. Escape their
        // contents without trimming whitespace or changing embedded numbers.
        return JSON.stringify(value)
      }
    }).join(',')
  }

  emptyInputs () {
    var valArray = this.multiFields.querySelectorAll('input')
    for (var k = 0; k < valArray.length; k++) {
      valArray[k].value = ''
    }
    this.basicInputField.value = ''
  }

  makeMultiVal () {
    const values = txFormat.parseFunctionParams(this.basicInputField.value)
    if (values.length > (this.funABI.inputs || []).length) throw new Error('Too many arguments.')
    // Parse completely before touching either view. Empty and missing fields
    // must overwrite previous values just as false and zero do.
    this.multiFields.querySelectorAll('input').forEach((input, index) => {
      input.value = index < values.length ? JSON.stringify(values[index]) : ''
    })
  }

  showUnsafeIntegerAlert (findings) {
    const items = findings.map((finding) => {
      const label = finding.name || i18nText('Argument {index}', { index: finding.index + 1 })
      return yo`<li>${label}: <code>${finding.value}</code></li>`
    })
    const firstFinding = findings[0]
    const firstLabel = firstFinding.name || uiMessage('Argument {index}', { index: firstFinding.index + 1 })
    const resolution = uiMessage('Keep the value by enclosing it in double quotes, for example "9007199254740993".')
    const message = uiMessage(txIntegerUtils.formatSafeIntegerRangeError('{field}', '{resolution}'), {
      field: findings.length === 1 ? firstLabel : uiMessage('Multiple inputs'), resolution
    })

    modalDialogCustom.alert(uiMessage('Unsafe integer input'), yo`
      <div>
        <div>${i18nText(message)}</div>
        <ul class="mt-2 mb-0">
          ${items}
        </ul>
      </div>
    `)
  }

  validateSingleInputUnsafeIntegers () {
    if (!this.basicInputField?.value) return true
    const findings = txFormat.findUnsafeIntegerLiteralParams(this.basicInputField.value, this.funABI.inputs || [])
    if (!findings.length) return true

    this.showUnsafeIntegerAlert(findings)
    return false
  }

  validateExpandedInputUnsafeIntegers () {
    if (!this.funABI.inputs || !this.multiFields) return true

    const findings = []
    const multiInputs = this.multiFields.querySelectorAll('input')
    for (let i = 0; i < multiInputs.length; i++) {
      const inputAbi = this.funABI.inputs[i]
      const rawValue = multiInputs[i].value
      if (!rawValue) continue

      const inputFindings = txFormat.findUnsafeIntegerLiteralParams(rawValue, [inputAbi])
      if (inputFindings.length > 0) {
        findings.push({
          ...inputFindings[0],
          index: i,
          name: inputAbi?.name || inputFindings[0].name
        })
      }
    }

    if (!findings.length) return true

    this.showUnsafeIntegerAlert(findings)
    return false
  }

  clearParameterError () {
    if (this.parameterError) this.parameterError.replaceChildren()
    for (const field of [this.basicInputField, ...this.multiFields.querySelectorAll('input')]) {
      field.classList.remove('is-invalid')
      field.removeAttribute('aria-invalid')
      field.removeAttribute('aria-describedby')
    }
  }

  showParameterError (field, message, type) {
    field.classList.add('is-invalid')
    field.setAttribute('aria-invalid', 'true')
    field.setAttribute('aria-describedby', this.parameterError.id)
    this.parameterError.replaceChildren(i18nText(message, { type }))
    field.focus()
    return false
  }

  validateIntegerArguments (expanded) {
    this.clearParameterError()
    const abi = this.funABI.inputs || []
    const raw = expanded ? this.getMultiValsString() : this.basicInputField.value
    // Raw encoded calldata remains supported by the downstream encoder.
    if (!abi.length || raw.startsWith('raw:0x')) return true
    let values
    try { values = txFormat.parseFunctionParams(raw) } catch (_) {
      return this.showParameterError(expanded ? this.multiFields.querySelector('input') : this.basicInputField, 'Check argument syntax.')
    }
    for (let i = 0; i < abi.length; i++) {
      const message = integerArgumentError(abi[i].type, values[i])
      if (message) return this.showParameterError(expanded ? this.multiFields.querySelectorAll('input')[i] : this.basicInputField, message, abi[i].type)
    }
    try { remixLib.execution.txHelper.normalizeBooleanArguments(abi, values) } catch (error) {
      return this.showParameterError(expanded ? this.multiFields.querySelector('input') : this.basicInputField, error.message)
    }
    return true
  }

  createMultiFields () {
    if (this.funABI.inputs) {
      return yo`<div>
        ${this.funABI.inputs.map((inp, index) => {
          const id = `method-parameter-${this.parameterId}-${index}`
          const describe = (input) => input.type.startsWith('tuple') && input.components
            ? `[${input.components.map(part => `${part.name || '_'}: ${describe(part)}`).join(', ')}]${input.type.slice(5)}`
            : input.type
          return yo`<div><div class="${css.multiArg}"><label for="${id}"> ${inp.name}: </label><input id="${id}" class="form-control" placeholder="${inp.type}" title="${inp.name}" data-id="multiParamManagerInput${inp.name}"></div>
            ${inp.type.startsWith('tuple') ? yo`<div class="small text-muted" data-id="tupleInputHint" style="overflow-wrap:anywhere">${i18nText('Fields in order: {fields}', { fields: describe(inp) })}</div>` : null}
          </div>`
        })}
      </div>`
    }
  }

  render () {
    const parameterId = ++parameterErrorId
    this.parameterId = parameterId
    var title
    if (this.title) {
      title = this.title
    } else if (this.funABI.name) {
      title = this.funABI.name
    } else {
      title = this.funABI.type === 'receive' ? '(receive)' : '(fallback)'
    }

    this.basicInputField = yo`<input class="form-control" data-id="multiParamManagerBasicInputField"></input>`
    this.basicInputField.setAttribute('placeholder', this.inputs)
    this.basicInputField.setAttribute('title', this.inputs)
    this.basicInputField.setAttribute('data-id', this.inputs)

    var onClick = () => {
      this.onInputChanged?.()
      if (!this.validateSingleInputUnsafeIntegers() || !this.validateIntegerArguments(false)) return
      this.clickCallBack(this.funABI.inputs, this.basicInputField.value)
    }
    const width = this.isDeploy ? '' : 'w-50'
    const funcButton = yo`<button onclick=${() => onClick()} class="${css.instanceButton} ${width} btn btn-sm" data-id="multiParamManagerFuncButton">${this.isDeploy ? i18nText(title) : title}</button>`
    this.expandButton = yo`<button type="button" class="${css.methCaret} ${css.parameterToggle}" onclick=${() => this.switchMethodViewOn()} data-id="expandMethodParameters" aria-expanded="false" aria-controls=${`method-parameters-${parameterId}`} data-i18n-aria-label="Expand parameters" aria-label="Expand parameters" title=${title}><i class="fas fa-angle-down" aria-hidden="true"></i></button>`
    if (this.isDeploy) bindAttribute(this.expandButton, 'title', title)
    this.contractActionsContainerSingle = yo`
    <div class="${css.contractActionsContainerSingle} pt-2">
      ${funcButton}
      ${this.basicInputField}
      ${this.expandButton}
    </div>`

    this.multiFields = this.createMultiFields()

    var multiOnClick = () => {
      this.onInputChanged?.()
      if (!this.validateExpandedInputUnsafeIntegers() || !this.validateIntegerArguments(true)) return
      var valsString = this.getMultiValsString()
      if (valsString) {
        this.clickCallBack(this.funABI.inputs, valsString)
      } else {
        this.clickCallBack(this.funABI.inputs, '')
      }
    }

    var expandedButton = yo`<button onclick=${() => { multiOnClick() }} class="${css.instanceButton}" data-id="multiParamManagerExpandedButton"></button>`

    this.contractActionsContainerMulti = yo`<div id=${`method-parameters-${parameterId}`} class="${css.contractActionsContainerMulti}" >
      <div class="${css.contractActionsContainerMultiInner} text-dark" >
        <button type="button" onclick=${() => { this.switchMethodViewOff() }} class="${css.multiHeader} ${css.parameterToggle}" data-id="collapseMethodParameters" aria-expanded="true" aria-controls=${`method-parameters-${parameterId}`} data-i18n-aria-label="Collapse parameters" aria-label="Collapse parameters">
          <span class="${css.multiTitle} run-instance-multi-title">${this.isDeploy ? i18nText(title) : title}</span>
          <i class='fas fa-angle-up ${css.methCaret}' aria-hidden="true"></i>
        </button>
        ${this.multiFields}
        <div class="${css.group} ${css.multiArg}" >
          ${copyToClipboard(
            () => {
              var multiString = this.getMultiValsString()
              // Quote bare integer/hex literals (incl. those inside [...] arrays,
              // which getMultiValsString leaves unquoted) so big ints keep full
              // precision through JSON.parse instead of being silently rounded.
              var normalizedMultiString = txFormat.normalizeJsonLikeParamLiterals ? txFormat.normalizeJsonLikeParamLiterals(multiString) : multiString
              var multiJSON = JSON.parse('[' + normalizedMultiString + ']')
              var encodeObj
              if (this.evmBC) {
                encodeObj = txFormat.encodeData(this.funABI, multiJSON, this.evmBC)
              } else {
                encodeObj = txFormat.encodeData(this.funABI, multiJSON)
              }
              if (encodeObj.error) {
                throw new Error(encodeObj.error)
              } else {
                return encodeObj.data
              }
            }, 'Encode values of input fields & copy to clipboard', 'fa-clipboard')}
            ${expandedButton}
        </div>
      </div>
    </div>`

    this.parameterError = yo`<div id=${`abi-parameter-error-${parameterId}`} data-id="abiParameterError" class="text-danger mt-1" style="overflow-wrap:anywhere" role="alert"></div>`
    this.basicInputField.addEventListener('input', () => { this.clearParameterError(); this.onInputChanged?.() })
    this.multiFields.addEventListener('input', () => { this.clearParameterError(); this.onInputChanged?.() })
    var contractProperty = yo`
      <div class="${css.contractProperty}">
        ${this.contractActionsContainerSingle} ${this.contractActionsContainerMulti}
        ${this.parameterError}
      </div>
    `
    const payable = this.funABI.stateMutability === 'payable' || this.funABI.payable
    const action = this.lookupOnly ? 'call' : payable ? 'transact (payable)' : 'transact (not payable)'
    const message = this.lookupOnly ? '{name} - call' : payable ? '{name} - transact (payable)' : '{name} - transact (not payable)'
    const buttonClass = this.lookupOnly ? 'btn-info' : payable ? 'btn-danger' : 'btn-warning'
    for (const button of [funcButton, expandedButton]) {
      bindAttribute(button, 'title', uiMessage(message, { name: this.isDeploy ? uiMessage(title) : title }))
      button.classList.add(buttonClass)
      button.setAttribute('data-id', title + ' - ' + action)
    }
    expandedButton.replaceChildren(i18nText(this.lookupOnly ? 'call' : 'transact'))

    if (this.funABI.inputs && this.funABI.inputs.length > 0) {
      contractProperty.classList.add(css.hasArgs)
    } else if (this.funABI.type === 'fallback' || this.funABI.type === 'receive') {
      contractProperty.classList.add(css.hasArgs)
      this.basicInputField.setAttribute('title', `'(${this.funABI.type}')`) // probably should pass name instead
      this.expandButton.style.visibility = 'hidden'
      this.basicInputField.setAttribute('data-id', `'(${this.funABI.type}')`)
    } else {
      this.expandButton.style.visibility = 'hidden'
      this.basicInputField.style.visibility = 'hidden'
    }

    return contractProperty
  }
}

module.exports = MultiParamManager
