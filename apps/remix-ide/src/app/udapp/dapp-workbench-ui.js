/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'
require('./dapp-workbench-locales')
const { FILE_REVIEW_WARNING } = require('../../../../../libs/remix-code-reader/src/services/fileReviewCopy.js')

const JSZip = require('jszip')
const { uiMessage, t } = require('../../../../../libs/remix-ui/i18n/runtime')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { helpTooltip } = require('../../../../../libs/remix-ui/helper-tooltip')
const { joinUiMessages, uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { openDappPreviewWindow } = require('./dapp-preview-window')

function renderDappWorkbench () {
  const latestDeployment = () => {
    const latest = typeof window !== 'undefined' ? window.__tronideLastDeployment : null
    return latest && latest.workspace === this._activeWorkspaceName?.() &&
      ['mainnet', 'nile', 'shasta'].includes(latest.networkId) ? latest : null
  }
  const deployment = latestDeployment()
  const addressInput = yo`<input class="form-control form-control-sm" data-id="dappAddress" id="dappAddress" data-i18n-placeholder="T… contract address" placeholder="T… contract address" data-i18n-aria-label="DApp contract address" aria-label="DApp contract address" value="${deployment?.contractAddress || ''}">`
  const contractInput = yo`<input class="form-control form-control-sm" data-id="dappContractName" id="dappContractName" data-i18n-placeholder="Compiled contract name" placeholder="Compiled contract name" data-i18n-aria-label="DApp contract name" aria-label="DApp contract name" value="${deployment?.contractName || ''}">`
  const networkSelect = yo`<select class="form-control form-control-sm" data-id="dappNetwork" id="dappNetwork" data-i18n-aria-label="DApp network" aria-label="DApp network"><option value="mainnet">TRON Mainnet</option><option value="nile">TRON Nile</option><option value="shasta">TRON Shasta</option></select>`
  const dirInput = yo`<input class="form-control form-control-sm" data-id="dappDirectory" id="dappDirectory" value="tronide-dapp" data-i18n-aria-label="DApp project directory" aria-label="DApp project directory">`
  const abiInput = yo`<textarea class="form-control form-control-sm" data-id="dappAbi" id="dappAbi" rows="3" data-i18n-placeholder="Optional JSON ABI when the contract is not compiled in this workspace" placeholder="Optional JSON ABI when the contract is not compiled in this workspace" data-i18n-aria-label="Optional contract ABI" aria-label="Optional contract ABI"></textarea>`
  if (deployment?.networkId && ['mainnet', 'nile', 'shasta'].includes(deployment.networkId)) networkSelect.value = deployment.networkId
  const status = yo`<div class="small text-muted mt-2" data-id="dappWorkbenchStatus">${i18nText('Enter a deployed address and compiled contract name, then preview the ABI-driven page.')}</div>`
  const filesList = yo`<ul class="small mb-0 pl-3" data-id="dappProjectFiles"></ul>`
  const functionList = yo`<div class="small text-muted mt-1" data-id="dappFunctionList"></div>`
  let workspaceRevision = 0
  const contextKey = () => JSON.stringify([workspaceRevision, this._activeWorkspaceName?.(), dirInput.value, addressInput.value, contractInput.value, networkSelect.value, abiInput.value])
  let checkedContext
  const validationErrors = (errors = []) => joinUiMessages(errors.map(error => {
    const missing = /^Missing (dapp-manifest\.json|index\.html|app\.js|styles\.css|preview\.html|README\.md)\.$/.exec(error)
    const credential = /^(dapp-manifest\.json|index\.html|app\.js|styles\.css|preview\.html|README\.md) appears to contain a credential or secret-shaped value\.$/.exec(error)
    if (credential) return uiMessage('{path} appears to contain a credential or secret-shaped value.', { path: credential[1] })
    const ambiguous = /^(dapp-manifest\.json|index\.html|app\.js|styles\.css|preview\.html|README\.md) contains an unprefixed 32-byte value\. Check that it is not a private key before sharing\.$/.exec(error)
    if (ambiguous) return uiMessage('{path} contains an unprefixed 32-byte value. Check that it is not a private key before sharing.', { path: ambiguous[1] })
    const review = /^(dapp-manifest\.json|index\.html|app\.js|styles\.css|preview\.html|README\.md): /.exec(error)
    if (review && error.slice(review[0].length) === FILE_REVIEW_WARNING) return joinUiMessages([uiMessage('File: {path}', { path: review[1] }), uiMessage(FILE_REVIEW_WARNING)], ' — ')
    return missing ? uiMessage('Missing project file: {path}.', { path: missing[1] }) : uiMessage(error)
  }))
  const assertChecked = () => {
    if (checkedContext !== contextKey()) throw uiError('Generate the DApp again, or check the saved project before previewing or downloading.')
  }
  const assertCurrent = (key) => {
    if (key !== contextKey()) throw uiError('DApp settings changed. Check the current project and try again.')
  }
  const clearProject = () => { filesList.replaceChildren(); functionList.replaceChildren() }
  for (const input of [dirInput, addressInput, contractInput, networkSelect, abiInput]) {
    input.addEventListener('input', () => {
      clearProject()
      setStatus('Settings changed. Check the current project before opening the preview.')
    })
  }

  const setStatus = (message, kind = '') => {
    status.replaceChildren(i18nText(message))
    status.className = 'small mt-2 ' + (kind === 'error' ? 'text-danger' : kind === 'ok' ? 'text-success' : 'text-muted')
    updateActions()
  }
  const updateActions = () => { previewButton.disabled = downloadButton.disabled = checkedContext !== contextKey() }
  const renderProject = (project) => {
    filesList.innerHTML = ''
    Object.keys(project.files || {}).forEach((path) => filesList.appendChild(yo`<li>${path}</li>`))
    const read = (project.functions || []).filter((item) => item.readOnly).length
    const write = (project.functions || []).length - read
    functionList.replaceChildren(i18nText('{count} ABI functions · {read} read · {write} write (wallet + exact network required)', { count: project.functions?.length || 0, read, write }))
    setStatus(uiMessage('Preview ready for {name} on {network}. Generated files are local only.', { name: project.manifest.contract.name, network: project.manifest.contract.network }), 'ok')
  }
  const parseAbi = () => {
    const raw = String(abiInput.value || '').trim()
    if (!raw) return undefined
    try { return JSON.parse(raw) } catch (error) { throw new Error('Optional ABI is not valid JSON.') }
  }
  const generate = async () => {
    const key = contextKey()
    try {
      const result = await this.aiBuildDappProject({
        address: addressInput.value,
        network: networkSelect.value,
        contractName: contractInput.value,
        abi: parseAbi(),
        txHash: latestDeployment()?.contractAddress === addressInput.value && latestDeployment()?.networkId === networkSelect.value ? latestDeployment().transactionHash : undefined
      })
      assertCurrent(key)
      const dir = this._dappProjectDirectory(dirInput.value)
      // Capture the files that the preview was based on before opening the
      // confirmation modal. A user edit (or a file-manager event) while the
      // modal is open must not be silently overwritten by generation.
      const expected = await this._captureDappProjectWriteBaseline(dir, result.project.files)
      assertCurrent(key)
      const confirmText = t('Generate {count} DApp files under {dir}/? Existing generated files with the same names will be replaced. No wallet keys or API credentials are written.', { count: Object.keys(result.project.files).length, dir })
      if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(confirmText)) return setStatus('Generation cancelled; no files were changed.')
      assertCurrent(key)
      await this._writeDappProjectFiles(dir, result.project.files, { expected })
      assertCurrent(key)
      checkedContext = key
      renderProject(result.project)
      try { await this.fileManager.open(dir + '/index.html') } catch (error) {}
      assertCurrent(key)
      setStatus(uiMessage('Generated {count} files under {dir}/. Open preview.html for the isolated UI-only preview.', { count: Object.keys(result.project.files).length, dir }), 'ok')
    } catch (error) { if (key === contextKey()) setStatus(error.message || String(error), 'error') }
  }
  const inspect = async () => {
    const key = contextKey()
    clearProject()
    checkedContext = undefined
    try {
      const result = await this.aiInspectDappProject({ dir: dirInput.value })
      assertCurrent(key)
      const summary = result.summary || {}
      if (!result.ok && summary.fileCount === 0 && !result.validation?.warnings?.length) {
        return setStatus('Generate a DApp project first, or choose an existing project directory.')
      }
      const message = uiMessage(result.ok ? 'Project files checked: {files} files, {functions} ABI functions. On-chain contract not checked.' : 'Invalid DApp project: {files} files, {functions} ABI functions. {errors}', { files: summary.fileCount || 0, functions: summary.functionCount || 0, errors: validationErrors(result.validation?.errors) })
      setStatus(result.validation?.warnings?.length ? joinUiMessages([message, validationErrors(result.validation.warnings)]) : message, result.ok ? 'ok' : 'error')
      if (result.ok && result.validation?.manifest) {
        addressInput.value = result.validation.manifest.contract.address || addressInput.value
        contractInput.value = result.validation.manifest.contract.name || contractInput.value
        networkSelect.value = result.validation.manifest.contract.network || networkSelect.value
        abiInput.value = JSON.stringify(result.validation.manifest.contract.abi || [])
      }
      if (result.ok) { checkedContext = contextKey(); updateActions() }
    } catch (error) { if (key === contextKey()) setStatus(uiErrorMessage(error), 'error') }
  }
  const readProject = async () => {
    assertChecked()
    const key = contextKey()
    const result = await this.aiExportDappProject({ dir: dirInput.value })
    assertCurrent(key)
    if (!result.ok) throw uiError('DApp project is invalid. {errors}', { errors: validationErrors(result.validation?.errors) })
    return result
  }
  const download = async () => {
    const key = contextKey()
    try {
      const result = await readProject()
      const zip = new JSZip()
      Object.entries(result.files).forEach(([path, content]) => zip.file(path, content))
      const blob = await zip.generateAsync({ type: 'blob' })
      assertCurrent(key)
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = (String(result.manifest?.contract?.name || 'tronide-dapp').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 48) || 'tronide-dapp') + '.zip'
      document.body.appendChild(link); link.click(); link.remove()
      window.setTimeout(() => window.URL.revokeObjectURL(url), 0)
      setStatus('DApp project ZIP downloaded. Review it before serving or deploying.', 'ok')
    } catch (error) { if (key === contextKey()) setStatus(uiErrorMessage(error), 'error') }
  }
  const openPreview = async () => {
    const key = contextKey()
    try {
      assertChecked()
      setStatus('Preparing isolated preview…')
      const result = await openDappPreviewWindow(window, readProject)
      assertCurrent(key)
      if (!result.opened) return setStatus('The browser blocked the preview popup; allow popups for this site and try again.', 'error')
      setStatus('Isolated preview opened in a new tab. Contract calls and wallet connection are disabled.', 'ok')
    } catch (error) { if (key === contextKey()) setStatus(uiErrorMessage(error), 'error') }
  }
  const useDeploymentButton = yo`<button class="btn btn-sm btn-link px-0" type="button" data-id="dappUseLatestDeployment">${i18nText('Use latest deployment')}</button>`
  useDeploymentButton.onclick = () => {
    const latest = latestDeployment()
    if (!latest) return setStatus('Deploy a contract in this workspace on Mainnet, Nile or Shasta first.')
    addressInput.value = latest.contractAddress
    contractInput.value = latest.contractName
    networkSelect.value = latest.networkId
    abiInput.value = ''
    clearProject()
    setStatus('Latest deployment selected. Check the details, then generate your DApp.')
  }
  const generateButton = yo`<button class="btn btn-sm btn-primary mr-1" type="button" data-id="dappGenerate">${i18nText('Preview / Generate')}</button>`
  const inspectButton = yo`<button class="btn btn-sm btn-secondary mr-1" type="button" data-id="dappInspect">${i18nText('Check project')}</button>`
  const previewButton = yo`<button class="btn btn-sm btn-secondary mr-1" type="button" data-id="dappOpenPreview" disabled>${i18nText('Open isolated preview')}</button>`
  const downloadButton = yo`<button class="btn btn-sm btn-secondary" type="button" data-id="dappDownload" disabled>${i18nText('Download ZIP')}</button>`
  generateButton.onclick = generate
  inspectButton.onclick = inspect
  previewButton.onclick = openPreview
  downloadButton.onclick = download
  const versionLabel = yo`<span class="small text-muted">v2.4.0</span>`
  const content = yo`
    <div>
      <div class="small text-muted mt-1">${i18nText('Preview is UI-only. Run locally to connect TronLink.')}</div>
      <div class="small text-muted mt-1" data-id="dappWorkspaceScope">${i18nText('Files are generated in the current workspace.')}${helpTooltip('Inputs are kept when switching workspaces. Files are generated in the current workspace.', { dataId: 'dappWorkspaceHelp' })}</div>
      ${useDeploymentButton}
      <div class="form-row mt-2"><div class="col-md-6 mb-1"><label class="small mb-0" for="dappAddress">${i18nText('Contract address')}</label>${addressInput}</div><div class="col-md-6 mb-1"><label class="small mb-0" for="dappContractName">${i18nText('Contract name')}</label>${contractInput}</div></div>
      <div class="form-row"><div class="col-auto mb-1"><label class="small mb-0" for="dappNetwork">${i18nText('Network')}</label>${networkSelect}</div><div class="col mb-1"><label class="small mb-0" for="dappDirectory">${i18nText('Project directory')}</label>${dirInput}</div></div>
      <label class="small mb-0 mt-1" for="dappAbi">${i18nText('Contract ABI (optional)')}</label>${abiInput}
      <div class="mt-2">${generateButton}${inspectButton}${previewButton}${downloadButton}</div>
      ${status}${functionList}<ul class="small mb-0 pl-3 mt-1" data-id="dappProjectFiles"><li class="text-muted">${i18nText('Generated files will be listed here.')}</li></ul>
    </div>`
  const card = this._createCollapsibleModule({ id: 'dappWorkbenchCard', title: 'TRON DApp Workbench', actions: [versionLabel, helpTooltip('Generate a local ABI-driven DApp. The isolated preview shows the UI only; open the project locally to connect TronLink and interact.', { dataId: 'dappPreviewHelp' })], content })
  card.querySelector('[data-id="dappProjectFiles"]').replaceWith(filesList)
  card.resetProject = () => {
    workspaceRevision++
    checkedContext = undefined
    clearProject()
    setStatus('Workspace changed. Check the current project.')
  }
  return card
}

module.exports = { renderDappWorkbench }
