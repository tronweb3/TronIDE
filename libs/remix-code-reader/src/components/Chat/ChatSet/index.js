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

import { I18nText, I18nElement, useLocale } from '../../../../../remix-ui/i18n/react'
import { HelpTooltip } from '../../../../../remix-ui/helper-tooltip/react'
import { t, uiMessage } from '../../../../../remix-ui/i18n/runtime'
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import './index.css'
import IconComponent from '../../common/IconComponent'
import Input from 'antd/lib/input'
import Select from 'antd/lib/select'
import Checkbox from 'antd/lib/checkbox'
import UsageAnalyticsSettings from './UsageAnalyticsSettings'
import { aiModelVendor, CUSTOM_MODEL_OPTION, isValidAIModelId } from '../../../services/aiModelCatalog.js'
import { capabilityContext, capabilityStatus, detectAIModelCapabilities } from '../../../services/aiModelCapabilities.js'
import { fetchBankOfAIModels, fetchAIProviderModels, modelDiscoveryContext, modelDiscoveryEndpoint, modelListGroups, modelDiscoveryDisplayMessage, MODEL_DISCOVERY_MESSAGES } from '../../../services/aiModelDiscovery.js'
import { OPENAI_COMPATIBLE_VENDORS, WORKSPACE_ACTION_VENDORS as WORKSPACE_ACTION_VENDOR_LIST } from '../../../services/aiToolProtocolAdapters'
import { advanceLocalAIWizard, createLocalAIWizardState, localAIWizardDisplayMessage, localAIErrorDisplayMessage } from '../../../services/ai-local-provider.js'
import { AI_ENDPOINT_TYPE, BANK_OF_AI_ACCOUNT_URL, BANK_OF_AI_VENDOR, DEFAULT_AI_ENDPOINT_TYPE, DEFAULT_AI_MODEL, DEFAULT_AI_VENDOR, LOCAL_AI_VENDOR, bankOfAIModelFallbacks, isBankModelLoadContextCurrent, isLocalAIProvider, isOfficialBankOfAIBaseUrl, isSafeAIBaseUrl, isAIModelMetadataBaseUrl, hasAIProviderKeyMismatch, providerApiKeyBinding, providerEndpointOrigin, resolveProviderApiKey } from '../../../services/aiProviderConfig'
import { AI_ROUTE_MODE, AI_ROUTE_SCOPE, DEFAULT_AI_SESSION_TOKEN_BUDGET, normalizeAIBudgetSettings } from '../../../services/ai-model-routing.js'

const contextOptionsData = [
  {
    value: 'none',
    title: 'None',
    description: 'Uses no context'
  },
  {
    value: 'currentFile',
    title: 'Current file',
    description: 'Uses the current file in the editor as context'
  }
  // {
  //   value: 'allOpenedFiles',
  //   title: 'All opened files',
  //   description: 'Uses all files opened in the editor as context'
  // },
  // {
  //   value: 'workspace',
  //   title: 'Workspace',
  //   description: 'Uses the current workspace as context'
  // }
]

export { aiModelName } from '../../../services/aiModelCatalog.js'

const WORKSPACE_ACTION_VENDORS = new Set(WORKSPACE_ACTION_VENDOR_LIST)
// The streaming Workspace Actions adapter currently targets the OpenAI delta
// protocol. Anthropic/Gemini/Bank-of-AI Anthropic endpoints remain on the
// proven non-streaming loop instead of showing a misleading enabled toggle.
// Bank of AI can expose either Anthropic or OpenAI-compatible endpoints. The
// latter supports the same bounded streaming adapter as the other OpenAI
// vendors; only its Anthropic endpoint remains on the proven non-streaming
// Workspace Actions loop.
const STREAMING_WORKSPACE_ACTION_VENDORS = new Set(OPENAI_COMPATIBLE_VENDORS)

export const apikeyRe = /^[a-zA-Z0-9-_]{35,164}$/

// Optional per-vendor request URL ("请求地址") for AI gateways/relays. Unlike
// the key (memory-only by policy), the URL is plain config and safe to persist,
// so the user doesn't retype it every reload — the key is still required again.
const BASE_URL_STORE_PREFIX = 'tronide.ai.baseUrl.'
const loadBaseUrl = (vendor) => {
  try { return window.localStorage.getItem(BASE_URL_STORE_PREFIX + vendor) || '' } catch (e) { return '' }
}
const saveBaseUrl = (vendor, url) => {
  try {
    if (url) window.localStorage.setItem(BASE_URL_STORE_PREFIX + vendor, url)
    else window.localStorage.removeItem(BASE_URL_STORE_PREFIX + vendor)
  } catch (e) { /* storage unavailable — the URL just won't persist */ }
}
// https only, except plain-http loopback for local relays (one-api/ollama etc.).
// This is a SECURITY gate, not just a hint: onBaseUrlChange, the vendor switch
// and the mount effect all refuse to persist or use a URL this rejects, so the
// memory-only apiKey + prompt can never leave over cleartext http to a
// non-loopback relay. Allowed: https (any host), or http on
// localhost / 127.0.0.1. Ollama is always loopback-only.
export const baseUrlLooksValid = (u, vendor) => {
  const raw = String(u || '').trim()
  return !!raw && isSafeAIBaseUrl(raw, vendor)
}

const contextOptions = () => contextOptionsData.map((o) => ({
  value: o.value,
  title: t(o.title),
  label: (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ fontWeight: 600 }}>{t(o.title)}</div>
      <div style={{ fontSize: 12, color: '#888' }}>{t(o.description)}</div>
    </div>
  )
}))

const ChatSet = ({ gptvHandle, apiKeyHandle, contextHandle, collapseHandle, enableStreamingHandle, enableStreaming, getAiModelVendor, endpointTypeHandle, baseUrlHandle, enableWorkspaceActions, workspaceActionsHandle, enableLocalMetrics, localMetrics, localMetricsHandle, clearLocalMetricsHandle, panelVisible, modelCapabilitiesHandle, routeMode = AI_ROUTE_MODE.MANUAL, routeScope = AI_ROUTE_SCOPE.SELECTED_PROVIDER, route = null, routeModeHandle, routeScopeHandle, routeCandidates = [], routeCandidateAddHandle, routeCandidateRemoveHandle, clearRouteCandidatesHandle, budgetSettings = {}, usage = {}, budgetSettingsHandle, resetSessionBudgetHandle, reviewMode = {}, reviewModeHandle, reviewCopyHandle, reviewCopyInProgress = false }) => {
  // Ant Design option titles/labels are strings. Re-render them on language
  // changes while preserving the mounted input controls and configuration.
  useLocale()
  const [openEye, setOpenEye] = useState(false)
  const [context, setContext] = useState('none')
  const [modelVendor, setModelVendor] = useState(DEFAULT_AI_VENDOR)
  const [endpointType, setEndpointType] = useState(DEFAULT_AI_ENDPOINT_TYPE)
  const [modelVersion, setModelVersion] = useState(DEFAULT_AI_MODEL)
  const [customModelMode, setCustomModelMode] = useState(false)
  const [customModelId, setCustomModelId] = useState('')
  const customModelModeRef = useRef(false)
  const [capabilities, setCapabilities] = useState(null)
  const [capabilityProgress, setCapabilityProgress] = useState(null)
  const capabilityControllerRef = useRef(null)
  const advancedSettingsRef = useRef(null)
  const capabilityGenerationRef = useRef(0)
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(() => loadBaseUrl(DEFAULT_AI_VENDOR))
  const [urlTip, setUrlTip] = useState(false)
  const [bankModels, setBankModels] = useState(() => ({
    [AI_ENDPOINT_TYPE.ANTHROPIC]: bankOfAIModelFallbacks[AI_ENDPOINT_TYPE.ANTHROPIC],
    [AI_ENDPOINT_TYPE.OPENAI]: bankOfAIModelFallbacks[AI_ENDPOINT_TYPE.OPENAI]
  }))
  const [bankModelLoad, setBankModelLoad] = useState({ loading: false, error: '', loaded: false })
  const [providerModelList, setProviderModelList] = useState(null)
  const [providerModelLoad, setProviderModelLoad] = useState({ loading: false, error: null })
  const [localWizard, setLocalWizard] = useState(() => createLocalAIWizardState({ endpoint: loadBaseUrl(LOCAL_AI_VENDOR) || aiModelVendor[LOCAL_AI_VENDOR]?.defaultBaseUrl }))
  const providerModelLoadControllerRef = useRef(null)
  const providerModelLoadGenerationRef = useRef(0)
  const timerRef = useRef()
  const [keyTip, setKeyTip] = useState(false)
  const apiKeyInputRef = useRef(null)
  // Provider + endpoint-origin scoped keys live only for this mounted panel.
  // This lets a legacy custom-gateway key survive a compatible provider switch
  // without ever writing credentials to storage or forwarding it cross-origin.
  const apiKeysRef = useRef({})
  const modelVendorRef = useRef(DEFAULT_AI_VENDOR)
  const endpointTypeRef = useRef(DEFAULT_AI_ENDPOINT_TYPE)
  const modelVersionRef = useRef(DEFAULT_AI_MODEL)
  const apiKeyRef = useRef('')
  // The text field may temporarily contain an invalid URL while it is being
  // edited. This ref mirrors the last validated URL actually passed to Chat,
  // so key bindings follow the real request destination rather than raw text.
  const activeBaseUrlRef = useRef(baseUrl.trim() && baseUrlLooksValid(baseUrl.trim(), modelVendor) ? baseUrl.trim() : '')
  const bankModelLoadControllerRef = useRef(null)
  const bankModelLoadGenerationRef = useRef(0)
  const mountedRef = useRef(true)
  const apiKeyInputNameRef = useRef(`tronide-ai-api-key-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const apiKeyEditingRef = useRef(false)
  // live mirror of the workspace-actions toggle. OpenAI-compatible vendors
  // use the bounded streaming tool loop; other vendors stay non-streaming.
  const [waOn, setWaOn] = useState(!!enableWorkspaceActions)
  const [metricsOn, setMetricsOn] = useState(enableLocalMetrics !== false)
  const [budget, setBudget] = useState(() => normalizeAIBudgetSettings(budgetSettings))
  // auto-re-mask backstop for the revealed API key
  const revealTimerRef = useRef(null)
  useEffect(() => () => { if (revealTimerRef.current) clearTimeout(revealTimerRef.current) }, [])
  useEffect(() => setMetricsOn(enableLocalMetrics !== false), [enableLocalMetrics])
  useEffect(() => setBudget(normalizeAIBudgetSettings(budgetSettings)), [budgetSettings])

  const endpointOriginFor = (vendor = modelVendorRef.current, requestUrl = activeBaseUrlRef.current) =>
    providerEndpointOrigin({ vendor, baseUrl: requestUrl })

  const bindingFor = (vendor = modelVendorRef.current, requestUrl = activeBaseUrlRef.current) =>
    providerApiKeyBinding({ vendor, endpointOrigin: endpointOriginFor(vendor, requestUrl) })

  const rememberApiKey = (vendor, requestUrl, value) => {
    const binding = bindingFor(vendor, requestUrl)
    const key = String(value || '').trim()
    if (!binding) return
    if (key) apiKeysRef.current[binding] = key
    else delete apiKeysRef.current[binding]
  }

  const invalidateCapabilities = () => {
    capabilityGenerationRef.current += 1
    capabilityControllerRef.current?.abort()
    capabilityControllerRef.current = null
    if (mountedRef.current) {
      setCapabilities(null)
      setCapabilityProgress(null)
      modelCapabilitiesHandle?.(null)
    }
  }

  const cancelBankModelLoad = (resetState = true) => {
    bankModelLoadGenerationRef.current += 1
    if (bankModelLoadControllerRef.current) bankModelLoadControllerRef.current.abort()
    bankModelLoadControllerRef.current = null
    if (resetState && mountedRef.current) setBankModelLoad({ loading: false, error: '', loaded: false })
  }

  const cancelProviderModelLoad = (clearList = false) => {
    providerModelLoadGenerationRef.current += 1
    providerModelLoadControllerRef.current?.abort()
    providerModelLoadControllerRef.current = null
    if (mountedRef.current) {
      setProviderModelLoad({ loading: false, error: null })
      if (clearList) setProviderModelList(null)
    }
  }

  useEffect(() => () => {
    mountedRef.current = false
    clearRouteCandidatesHandle?.()
    invalidateCapabilities()
    cancelProviderModelLoad()
    bankModelLoadGenerationRef.current += 1
    if (bankModelLoadControllerRef.current) bankModelLoadControllerRef.current.abort()
    bankModelLoadControllerRef.current = null
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- Unmount only: helpers read refs and skip state/prop callbacks once mountedRef is false.

  const clearApiKey = () => {
    invalidateCapabilities()
    cancelProviderModelLoad(true)
    cancelBankModelLoad()
    // Assign the DOM property too: browsers can restore a password value after
    // React has rendered an empty controlled input without updating React state.
    const input = apiKeyInputRef.current && apiKeyInputRef.current.input
    if (input) input.value = ''
    setApiKey('')
    apiKeyRef.current = ''
    const binding = bindingFor()
    if (binding) delete apiKeysRef.current[binding]
    // Clearing a browser-restored or replaced value must also clear the
    // advisory format hint. An empty field means no key has been entered,
    // never an invalid key.
    setKeyTip(false)
    apiKeyHandle && apiKeyHandle('')
  }

  // A freshly mounted settings panel has no trustworthy provider+origin
  // provenance for a key retained by a parent component or browser restore.
  // Fail closed before paint instead of adopting it as a Bank credential. A
  // normal accordion collapse does not destroy this panel, so an active
  // in-memory session is unaffected; a true remount intentionally clears it.
  useLayoutEffect(() => {
    apiKeyEditingRef.current = false
    clearRouteCandidatesHandle?.()
    clearApiKey()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- Fail closed on mount only; rerenders must not clear a deliberately entered key.
  modelVendorRef.current = modelVendor
  endpointTypeRef.current = endpointType
  modelVersionRef.current = modelVersion
  useEffect(() => {
    // Some browsers/password managers restore the field seconds after load.
    // Keep removing native restoration until the user intentionally focuses
    // the field; a real pasted/typed key is then left alone.
    const clearRestoredKey = () => {
      const input = apiKeyInputRef.current && apiKeyInputRef.current.input
      if (!apiKeyEditingRef.current && input?.value) clearApiKey()
    }
    const interval = window.setInterval(clearRestoredKey, 250)
    return () => window.clearInterval(interval)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- Install once; the restore guard reads current credentials and edit state through refs.
  useEffect(() => {
    const clearBeforeRestore = () => {
      apiKeyEditingRef.current = false
      apiKeysRef.current = {}
      clearRouteCandidatesHandle?.()
      clearApiKey()
    }
    const clearAfterRestore = () => {
      if (!apiKeyEditingRef.current) clearBeforeRestore()
    }
    const clearWhenVisible = () => {
      if (document.visibilityState === 'visible' && !apiKeyEditingRef.current) clearBeforeRestore()
    }
    window.addEventListener('pagehide', clearBeforeRestore)
    window.addEventListener('beforeunload', clearBeforeRestore)
    window.addEventListener('pageshow', clearAfterRestore)
    document.addEventListener('visibilitychange', clearWhenVisible)
    return () => {
      window.removeEventListener('pagehide', clearBeforeRestore)
      window.removeEventListener('beforeunload', clearBeforeRestore)
      window.removeEventListener('pageshow', clearAfterRestore)
      document.removeEventListener('visibilitychange', clearWhenVisible)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- Install once; page lifecycle handlers clear the current ref-backed credentials.

  // Hiding the whole AI panel keeps this React tree mounted for fast reopen.
  // Explicitly clear both copies of the key when that happens; collapsing only
  // the settings accordion must keep it for the active chat session.
  useEffect(() => {
    if (panelVisible !== false) return
    apiKeyEditingRef.current = false
    setOpenEye(false)
    setKeyTip(false)
    apiKeysRef.current = {}
    clearRouteCandidatesHandle?.()
    clearApiKey()
  }, [panelVisible]) // eslint-disable-line react-hooks/exhaustive-deps -- Clear only when panel visibility changes, not on every settings rerender.

  // Push the persisted request URL for the initial vendor up on mount, so a
  // saved gateway is used even if the user never touches the field again.
  // Gate on baseUrlLooksValid: a plain-http non-loopback URL persisted by an
  // older build must not be used — fall back to the official endpoint.
  useEffect(() => {
    const saved = loadBaseUrl(DEFAULT_AI_VENDOR).trim()
    if (saved && baseUrlLooksValid(saved, modelVendor)) baseUrlHandle && baseUrlHandle(saved)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- Restore the validated initial vendor URL once, not after user edits.

  const onOpenAPIkeyChange = (e) => {
    invalidateCapabilities()
    cancelProviderModelLoad(true)
    const raw = e.target.value
    // Keys are pasted, and paste artifacts (a trailing linebreak / surrounding
    // spaces from the provider console or a password manager) are invisible in
    // a password field. The format hint below tests the TRIMMED value, so the
    // stored key must be trimmed too — otherwise a key can look accepted here
    // while the request goes out with the whitespace and 401s at the vendor.
    const v = raw.trim()
    cancelBankModelLoad()
    rememberApiKey(modelVendor, activeBaseUrlRef.current, v)
    apiKeyRef.current = v
    apiKeyHandle && apiKeyHandle(v)
    setApiKey(raw)
    // Advisory only — never blocks; requests use the key either way. An empty
    // field is "no key yet", not a format error.
    setKeyTip(!!v && !(apikeyRe?.test(v)))
    if (v) {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
      }
      timerRef.current = window.setTimeout(() => {
        gtag('event', 'set_key', { event_category: 'ai_user_action', event_label: 'set_key' })
      }, 800)
    }
  }

  const onSelectChange = (e, { cancelModelLoad = true } = {}) => {
    invalidateCapabilities()
    if (cancelModelLoad) {
      cancelBankModelLoad()
      cancelProviderModelLoad()
    }
    gptvHandle && gptvHandle(isValidAIModelId(e) ? e : '')
    modelVersionRef.current = e
    setModelVersion(e)
    if (isLocalAIProvider(modelVendorRef.current)) setLocalWizard(current => advanceLocalAIWizard(current, { selectedModel: e }))
    gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'select_model' })
  }

  const onSelectVendorChange = (e) => {
    cancelProviderModelLoad(true)
    customModelModeRef.current = e === 'OpenAI-compatible'
    setCustomModelMode(customModelModeRef.current)
    setCustomModelId(customModelModeRef.current ? aiModelVendor[e].defaultValue : '')
    cancelBankModelLoad()
    const previousVendor = modelVendorRef.current
    const previousUrl = activeBaseUrlRef.current
    const previousOrigin = endpointOriginFor(previousVendor, previousUrl)
    const previousKey = String(apiKeyRef.current || '').trim()
    rememberApiKey(previousVendor, previousUrl, previousKey)

    // Each vendor keeps its own saved request URL — load the new vendor's one.
    const savedNextUrl = loadBaseUrl(e)
    // A legacy Anthropic key is commonly paired with a custom relay. Carry
    // that URL across the Anthropic -> Bank of AI migration. The resolver
    // below copies the key only when this keeps the exact same non-Bank origin.
    const nextUrl = !savedNextUrl.trim() && e === LOCAL_AI_VENDOR
      ? aiModelVendor[e]?.defaultBaseUrl || 'http://127.0.0.1:11434/v1'
      : !savedNextUrl.trim() && e === BANK_OF_AI_VENDOR && previousVendor === 'Anthropic' && previousUrl && baseUrlLooksValid(previousUrl, e)
        ? previousUrl
        : savedNextUrl
    const nextTrimmed = nextUrl.trim()
    const nextInvalid = !!nextTrimmed && !baseUrlLooksValid(nextTrimmed, e)
    const nextActiveUrl = nextInvalid ? '' : nextTrimmed
    const nextOrigin = endpointOriginFor(e, nextActiveUrl)
    const nextKey = resolveProviderApiKey({
      currentVendor: previousVendor,
      nextVendor: e,
      currentKey: previousKey,
      currentEndpointOrigin: previousOrigin,
      nextEndpointOrigin: nextOrigin,
      rememberedKeys: apiKeysRef.current
    })
    rememberApiKey(e, nextActiveUrl, nextKey)

    setModelVendor(e)
    modelVendorRef.current = e
    activeBaseUrlRef.current = nextActiveUrl
    onSelectChange(aiModelVendor[e]?.defaultValue || aiModelVendor[e]?.models[0]?.value, { cancelModelLoad: false })
    getAiModelVendor && getAiModelVendor(e)
    apiKeyHandle && apiKeyHandle(nextKey)
    apiKeyRef.current = nextKey
    setKeyTip(!!nextKey && !apikeyRe.test(nextKey))
    setApiKey(nextKey)
    apiKeyEditingRef.current = Boolean(nextKey)
    if (e === BANK_OF_AI_VENDOR) {
      endpointTypeRef.current = DEFAULT_AI_ENDPOINT_TYPE
      setEndpointType(DEFAULT_AI_ENDPOINT_TYPE)
      endpointTypeHandle && endpointTypeHandle(DEFAULT_AI_ENDPOINT_TYPE)
      if (enableStreaming && DEFAULT_AI_ENDPOINT_TYPE === AI_ENDPOINT_TYPE.ANTHROPIC) enableStreamingHandle && enableStreamingHandle(false)
    }
    setBaseUrl(nextUrl)
    setUrlTip(nextInvalid)
    if (e === LOCAL_AI_VENDOR) setLocalWizard(current => advanceLocalAIWizard(current, { endpoint: nextActiveUrl || nextUrl, status: 'idle', error: nextInvalid ? 'Use a loopback Ollama endpoint.' : null, errorDisplay: nextInvalid ? uiMessage('Use a loopback Ollama endpoint.') : null, selectedModel: aiModelVendor[e]?.defaultValue || aiModelVendor[e]?.models?.[0]?.value }))
    // Only push a validated (or empty) URL up; a stale plain-http non-loopback
    // relay is shown + hinted but not used — fall back to the official endpoint.
    baseUrlHandle && baseUrlHandle(nextInvalid ? '' : nextTrimmed)
    if (!nextInvalid && nextTrimmed && nextTrimmed !== savedNextUrl.trim()) saveBaseUrl(e, nextTrimmed)
    if (!WORKSPACE_ACTION_VENDORS.has(e)) {
      setWaOn(false)
      workspaceActionsHandle && workspaceActionsHandle(false)
    }
    gtag('event', 'ai_vendor', { event_category: 'ai_user_action', event_label: `select_vendor_${e}` })
  }

  const onEndpointTypeChange = (nextType) => {
    cancelProviderModelLoad(true)
    customModelModeRef.current = false
    setCustomModelMode(false)
    setCustomModelId('')
    cancelBankModelLoad()
    endpointTypeRef.current = nextType
    setEndpointType(nextType)
    endpointTypeHandle && endpointTypeHandle(nextType)
    if (nextType === AI_ENDPOINT_TYPE.ANTHROPIC && enableStreaming) enableStreamingHandle && enableStreamingHandle(false)
    const nextModel = bankModels[nextType]?.[0]?.value || bankOfAIModelFallbacks[nextType][0].value
    onSelectChange(nextModel, { cancelModelLoad: false })
  }

  const loadBankModels = async () => {
    const requestUrl = activeBaseUrlRef.current
    const endpointOrigin = endpointOriginFor(BANK_OF_AI_VENDOR, requestUrl)
    const keyBinding = providerApiKeyBinding({ vendor: BANK_OF_AI_VENDOR, endpointOrigin })
    const requestKey = String(apiKeyRef.current || '').trim()
    if (modelVendorRef.current !== BANK_OF_AI_VENDOR || !isOfficialBankOfAIBaseUrl(requestUrl) || !keyBinding || apiKeysRef.current[keyBinding] !== requestKey) {
      setBankModelLoad({ loading: false, error: { message: 'Use a Bank of AI key entered for the official endpoint to load live models.' }, loaded: false })
      return
    }

    cancelBankModelLoad(false)
    const generation = bankModelLoadGenerationRef.current
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    bankModelLoadControllerRef.current = controller
    const requestEndpointType = endpointTypeRef.current
    const requestModel = modelVersionRef.current
    const requestContext = {
      generation,
      vendor: BANK_OF_AI_VENDOR,
      endpointType: requestEndpointType,
      endpointOrigin,
      model: requestModel,
      keyBinding
    }
    const requestIsCurrent = () => isBankModelLoadContextCurrent(requestContext, {
      mounted: mountedRef.current,
      generation: bankModelLoadGenerationRef.current,
      vendor: modelVendorRef.current,
      endpointType: endpointTypeRef.current,
      endpointOrigin: endpointOriginFor(BANK_OF_AI_VENDOR, activeBaseUrlRef.current),
      model: modelVersionRef.current,
      keyBinding: apiKeyRef.current === requestKey && apiKeysRef.current[keyBinding] === requestKey ? keyBinding : ''
    })

    setBankModelLoad(current => ({ ...current, loading: true, error: '' }))
    try {
      const models = await fetchBankOfAIModels({ apiKey: requestKey, endpointType: requestEndpointType, baseUrl: requestUrl, signal: controller?.signal })
      if (!requestIsCurrent()) return
      bankModelLoadControllerRef.current = null
      setBankModels((current) => ({ ...current, [requestEndpointType]: models }))
      if (!customModelModeRef.current && !models.some((model) => model.value === requestModel)) onSelectChange(models[0].value, { cancelModelLoad: false })
      setBankModelLoad({ loading: false, error: '', loaded: true })
    } catch (error) {
      if (!requestIsCurrent() || error?.name === 'AbortError') return
      bankModelLoadControllerRef.current = null
      setBankModelLoad(current => ({ ...current, loading: false, error: error?.displayMessage || { message: 'Unable to load Bank of AI models. Check your connection and try again.' } }))
    }
  }

  const onBaseUrlChange = (e) => {
    invalidateCapabilities()
    cancelProviderModelLoad(true)
    const raw = e.target.value
    const v = raw.trim()
    cancelBankModelLoad()
    setBaseUrl(raw)
    // Advisory hint on a non-empty value that doesn't validate (wording below).
    const invalid = !!v && !baseUrlLooksValid(v, modelVendor)
    setUrlTip(invalid)
    if (isLocalAIProvider(modelVendorRef.current)) setLocalWizard(current => advanceLocalAIWizard(current, { endpoint: v, status: 'idle', error: invalid ? 'Use a loopback Ollama endpoint.' : null, errorDisplay: invalid ? uiMessage('Use a loopback Ollama endpoint.') : null }))
    // Security gate (not advisory): only persist/use an empty value (→ official
    // endpoint) or an https / loopback-http URL. A plain-http non-loopback relay
    // is refused so the memory-only apiKey + prompt never go out over cleartext
    // http; the previously saved/used gateway stays in effect until replaced.
    if (invalid) return

    const previousUrl = activeBaseUrlRef.current
    const previousOrigin = endpointOriginFor(modelVendorRef.current, previousUrl)
    const currentKey = String(apiKeyRef.current || '').trim()
    rememberApiKey(modelVendorRef.current, previousUrl, currentKey)
    activeBaseUrlRef.current = v
    const nextOrigin = endpointOriginFor(modelVendorRef.current, v)
    if (nextOrigin !== previousOrigin) {
      const nextBinding = providerApiKeyBinding({ vendor: modelVendorRef.current, endpointOrigin: nextOrigin })
      // A URL edit chooses a destination, but it does not authorize forwarding
      // the credential entered for the previous origin. Recall only a key that
      // was explicitly entered for this exact provider + origin; otherwise
      // clear the field and require re-entry. This also prevents character-by-
      // character URL edits from leaving copied keys on intermediate origins.
      const nextKey = String((nextBinding ? apiKeysRef.current[nextBinding] : '') || '').trim()
      apiKeyRef.current = nextKey
      setApiKey(nextKey)
      apiKeyHandle && apiKeyHandle(nextKey)
      setKeyTip(!!nextKey && !apikeyRe.test(nextKey))
      apiKeyEditingRef.current = Boolean(nextKey)
    }
    saveBaseUrl(modelVendor, v)
    baseUrlHandle && baseUrlHandle(v)
  }

  const onContextChange = (e) => {
    setContext(e)
    contextHandle && contextHandle(e)
  }

  const onCollapseHandle = () => {
    collapseHandle && collapseHandle()
    gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'collapse_ai_config' })
  }

  const onChangeGPTCheckbox = (e) => {
    enableStreamingHandle && enableStreamingHandle(e.target.checked)
  }

  const onModelChoiceChange = (value) => {
    const custom = value === CUSTOM_MODEL_OPTION
    customModelModeRef.current = custom
    setCustomModelMode(custom)
    onSelectChange(custom ? customModelId.trim() : value)
  }

  const currentModelConfig = { aiModelVendor: modelVendor, endpointType, model: modelVersion, baseUrl: activeBaseUrlRef.current }
  const providerListEndpoint = !urlTip ? modelDiscoveryEndpoint(currentModelConfig) : null
  const providerListContext = modelDiscoveryContext(currentModelConfig)
  const liveProviderList = providerModelList?.context === providerListContext ? providerModelList : null
  const providerModelGroups = modelListGroups(aiModelVendor[modelVendor]?.models, liveProviderList?.models, customModelMode ? '' : modelVersion)
  const canRefreshModels = Boolean(providerListEndpoint && (isLocalAIProvider(modelVendorRef.current) || (apiKeyRef.current && apiKeysRef.current[bindingFor()] === apiKeyRef.current)))
  const refreshProviderModels = async () => {
    if (!canRefreshModels || providerModelLoadControllerRef.current) return
    cancelProviderModelLoad()
    const generation = providerModelLoadGenerationRef.current
    const controller = new AbortController()
    providerModelLoadControllerRef.current = controller
    const snapshot = { ...currentModelConfig, apiKey: apiKeyRef.current }
    const requestIsCurrent = () => mountedRef.current && !controller.signal.aborted && generation === providerModelLoadGenerationRef.current &&
      snapshot.apiKey === apiKeyRef.current && (apiKeysRef.current[bindingFor()] || '') === snapshot.apiKey &&
      modelDiscoveryContext(snapshot) === modelDiscoveryContext({ aiModelVendor: modelVendorRef.current, endpointType: endpointTypeRef.current, baseUrl: activeBaseUrlRef.current })
    setProviderModelLoad({ loading: true, error: null })
    if (isLocalAIProvider(modelVendorRef.current)) setLocalWizard(current => advanceLocalAIWizard(current, { status: 'checking', error: null }))
    try {
      const list = await fetchAIProviderModels(snapshot, { signal: controller.signal })
      if (!requestIsCurrent()) return
      setProviderModelList({ ...list, context: modelDiscoveryContext(snapshot) })
      if (isLocalAIProvider(modelVendorRef.current)) setLocalWizard(current => advanceLocalAIWizard(current, { status: 'models', models: list.models, selectedModel: modelVersionRef.current, error: null }))
      // Metadata refresh never changes modelVersion or marks any capability
      // as verified. The user explicitly selects a model and checks it later.
    } catch (error) {
      if (requestIsCurrent() && error?.name !== 'AbortError') {
        setProviderModelLoad({ loading: false, error: error?.displayMessage || { message: MODEL_DISCOVERY_MESSAGES.connection } })
        if (isLocalAIProvider(modelVendorRef.current)) setLocalWizard(current => advanceLocalAIWizard(current, { status: 'error', error: error?.message || 'Could not reach the local Ollama endpoint.', errorDisplay: error ? modelDiscoveryDisplayMessage(error) || localAIErrorDisplayMessage(error) : uiMessage('Could not reach the local Ollama endpoint.') }))
      }
    } finally {
      if (requestIsCurrent()) {
        providerModelLoadControllerRef.current = null
        setProviderModelLoad(current => ({ ...current, loading: false }))
      }
    }
  }
  const modelIdValid = isValidAIModelId(modelVersion)
  const canCheckCapabilities = modelIdValid && Boolean(capabilityContext(currentModelConfig)) && !urlTip && (isLocalAIProvider(modelVendor) || Boolean(apiKeyRef.current)) &&
    (apiKeysRef.current[bindingFor()] || '') === apiKeyRef.current && (modelVendor !== 'OpenAI-compatible' || Boolean(baseUrl.trim()))
  const checkCapabilities = async () => {
    if (!canCheckCapabilities || capabilityControllerRef.current) return
    invalidateCapabilities()
    const controller = new AbortController()
    capabilityControllerRef.current = controller
    const generation = capabilityGenerationRef.current
    const snapshot = { ...currentModelConfig, apiKey: apiKeyRef.current }
    const stillCurrent = () => mountedRef.current && !controller.signal.aborted && generation === capabilityGenerationRef.current &&
      snapshot.apiKey === apiKeyRef.current && capabilityContext(snapshot) === capabilityContext({
      aiModelVendor: modelVendorRef.current, endpointType: endpointTypeRef.current, model: modelVersionRef.current, baseUrl: activeBaseUrlRef.current
    })
    setCapabilityProgress({})
    try {
      const report = await detectAIModelCapabilities(snapshot, {
        signal: controller.signal,
        onProgress: ({ feature, ...result }) => {
          if (stillCurrent()) setCapabilityProgress(current => ({ ...current, [feature]: result }))
        }
      })
      if (!stillCurrent()) return
      setCapabilities(report)
      modelCapabilitiesHandle?.(report)
      if (isLocalAIProvider(modelVendorRef.current)) setLocalWizard(current => advanceLocalAIWizard(current, { status: 'ready', selectedModel: modelVersionRef.current, capabilities: Object.fromEntries(Object.entries(report.results || {}).map(([feature, value]) => [feature, value.status])) }))
    } finally {
      if (stillCurrent()) {
        capabilityControllerRef.current = null
        setCapabilityProgress(null)
      }
    }
  }
  const capabilityLabels = { chat: 'Chat', streaming: 'Streaming', tools: 'Tool calling', completion: 'Code completion' }
  const capabilityStates = { untested: 'Not checked', checking: 'Checking…', supported: 'Verified', unsupported: 'Rejected by this endpoint', inconclusive: 'Inconclusive' }
  const capabilityReasons = {
    authorization: 'Check API key access.',
    rate_limit: 'Rate limited; try later.',
    unavailable: 'Model or service unavailable.',
    connection: 'Connection failed.',
    timeout: 'Check timed out.',
    cancelled: 'Check cancelled.',
    invalid_response: 'No complete valid response observed.',
    not_observed: 'A full tool round trip was not observed.',
    rejected: 'The endpoint explicitly rejected the required parameters.',
    request_failed: 'Request failed; capability is not determined.',
    configuration: 'Check model ID, API key and request URL.'
  }
  const workflowMetrics = localMetrics?.workflows || {}
  const decisionMetrics = localMetrics?.decisions || {}
  const toolMetrics = localMetrics?.tools || {}
  const toolDurationBuckets = toolMetrics.durationBuckets || {}
  const bankMetrics = localMetrics?.integrations?.bankofai || {}
  const toolsRejected = capabilityStatus(capabilities, currentModelConfig, 'tools') === 'unsupported'
  const streamingRejected = capabilityStatus(capabilities, currentModelConfig, 'streaming') === 'unsupported'
  const streamingWorkspaceActionsAvailable = STREAMING_WORKSPACE_ACTION_VENDORS.has(modelVendor) && !(modelVendor === BANK_OF_AI_VENDOR && endpointType === AI_ENDPOINT_TYPE.ANTHROPIC)

  const metadataUrlInvalid = !urlTip && !isAIModelMetadataBaseUrl(baseUrl)
  const metadataUrlHint = 'Model lists and capability checks require a base URL without user info, query parameters or a fragment.'
  const bankUsesOfficialEndpoint = modelVendor === BANK_OF_AI_VENDOR && !urlTip && !metadataUrlInvalid && isOfficialBankOfAIBaseUrl(activeBaseUrlRef.current)
  const bankOfficialKeyBinding = providerApiKeyBinding({
    vendor: BANK_OF_AI_VENDOR,
    endpointOrigin: endpointOriginFor(BANK_OF_AI_VENDOR, activeBaseUrlRef.current)
  })
  const providerKeyMismatch = hasAIProviderKeyMismatch({ vendor: modelVendor, baseUrl, apiKey })
  const bankHasBoundOfficialKey = bankUsesOfficialEndpoint && Boolean(apiKeyRef.current) && apiKeysRef.current[bankOfficialKeyBinding] === apiKeyRef.current
  const bankModelLoadHelp = bankModelLoad.loaded
    ? '{count} models loaded in memory.'
    : !bankUsesOfficialEndpoint
      ? 'Live model discovery is disabled for custom gateways; fallback models remain available.'
      : !bankHasBoundOfficialKey
        ? 'Enter a Bank of AI key for the official endpoint to load the live list.'
        : 'Uses a safe fallback until you load the live list.'

  return (
    <div className="chat-set-wrapper">
      <div className='chat-set-content'>
        <div className="ai-model-vendor-wrap">
          <div className="open-ai-title"><I18nText message={'Select an AI provider'} /></div>
          <I18nElement as={Select} i18nAttrs={['aria-label', 'placeholder']}
            value={modelVendor}
            data-id='aiModelVendorSelect'
            aria-label='AI provider'
            placeholder={'Select an AI provider'}
            suffixIcon={<IconComponent className="tron-icon" icon={'#icon-down-arrow'} />}
            onChange={onSelectVendorChange}
            options={Object.keys(aiModelVendor).map((item) => ({
              value: item, label: item === 'OpenAI-compatible' ? t('OpenAI-compatible') : item
            }))}
          ></I18nElement>
        </div>
        <div>
          <div className="open-ai-title">
            <span id="aiApiKeyLabel" className="keySelect-title"><I18nText message={isLocalAIProvider(modelVendor) ? 'API Key (optional for local Ollama)' : 'Enter your API Key'} /></span>
            {isLocalAIProvider(modelVendor)
              ? <span className="fz12"><I18nText message={'No API key is required for local Ollama.'} /></span>
              : aiModelVendor[modelVendor]?.findMyAPIKeyUrl
                ? <a className="fz12" href={aiModelVendor[modelVendor]?.findMyAPIKeyUrl} target="_blank" rel="noopener noreferrer">
                  {modelVendor === BANK_OF_AI_VENDOR ? <I18nText message={'Get a Bank of AI API Key'} /> : <I18nText message={'Where to find my API Key?'} />}
                </a>
                : <span className="fz12"><I18nText message={'Use the key documented by your gateway.'} /></span>}
          </div>
          <I18nElement as={Input} i18nAttrs={['placeholder']}
            id="aiApiKeyInput"
            aria-labelledby="aiApiKeyLabel"
            aria-describedby={providerKeyMismatch ? 'aiProviderKeyWarning' : undefined}
            ref={apiKeyInputRef}
            type={openEye ? 'text' : 'password'}
            value={apiKey}
            onFocus={() => {
              if (!apiKeyEditingRef.current) clearApiKey()
              apiKeyEditingRef.current = true
            }}
            onChange={onOpenAPIkeyChange}
            onBlur={() => setOpenEye(false)}
            placeholder={isLocalAIProvider(modelVendor) ? 'Optional local bearer token' : 'Paste your API Key here'}
            maxLength={200}
            name={apiKeyInputNameRef.current}
            autoComplete="new-password"
            spellCheck={false}
            data-id="aiApiKeyInput"
            data-lpignore="true"
            data-1p-ignore="true"
            data-form-type="other"
            // status={keyTip?'error':''}
            suffix={
              // preventDefault on mousedown keeps focus INSIDE the input while
              // toggling — otherwise the eye click itself blurs the field and
              // the blur-driven re-mask below can never see a later real blur.
              <button type="button" className="eye flex-center bg-transparent border-0 p-0 text-reset"
                aria-label={t(openEye ? 'Hide API key' : 'Show API key')}
                aria-pressed={openEye}
                onMouseDown={(e) => e.preventDefault()}
                onBlur={() => setOpenEye(false)}
                onClick={(e) => {
                  e.stopPropagation()
                  const next = !openEye
                  setOpenEye(next)
                  // Preserve the field's blur and timeout re-masking for keyboard users.
                  if (revealTimerRef.current) clearTimeout(revealTimerRef.current)
                  if (next) revealTimerRef.current = window.setTimeout(() => setOpenEye(false), 30000)
                }}>
                <IconComponent
                  className="tron-icon"
                  icon={openEye ? '#icon-password-see-copy' : '#icon-password-nosee-copy'}
                />
              </button>
            }
          />
          {
            keyTip && Boolean(apiKey.trim()) && !baseUrl.trim() ? <div className='key-tip' data-id='aiApiKeyHint'><I18nText message={'This doesn\'t look like a complete API key — re-copy it in full from the provider console (it will still be tried as entered)'} /></div> : null
          }
          {providerKeyMismatch ? <div id="aiProviderKeyWarning" role="alert" className="key-tip" data-id="aiProviderKeyWarning"><I18nText message={'This looks like an Anthropic API key, but the selected endpoint belongs to another provider. Select Anthropic or verify this endpoint’s key before sending.'} /></div> : null}
          <label id="aiBaseUrlLabel" htmlFor="aiBaseUrlInput" className="open-ai-title" style={{ marginTop: 8 }}><I18nText message={'Request URL'} /> {modelVendor === 'OpenAI-compatible' ? <I18nText message={'(required)'} /> : <I18nText message={'(optional)'} />}</label>
          <I18nElement as={Input} i18nAttrs={['placeholder']} i18nValues={{ provider: modelVendor }}
            id="aiBaseUrlInput"
            aria-labelledby="aiBaseUrlLabel"
            aria-invalid={urlTip || metadataUrlInvalid}
            aria-describedby={urlTip || metadataUrlInvalid ? 'aiBaseUrlHint' : undefined}
            type='text'
            value={baseUrl}
            onChange={onBaseUrlChange}
            placeholder={modelVendor === 'OpenAI-compatible' ? 'Gateway base URL, including its required path prefix' : 'Gateway/relay base URL — empty uses the official {provider} endpoint'}
            maxLength={300}
            autoComplete="off"
            spellCheck={false}
            data-id="aiBaseUrlInput"
          />
          {
            urlTip ? <div id='aiBaseUrlHint' className='key-tip' data-id='aiBaseUrlHint' role='status'><I18nText message={'Use an https:// URL (plain http only for localhost). Requests keep using the last valid endpoint until this URL is corrected.'} /></div> : null
          }
          {metadataUrlInvalid ? <div id='aiBaseUrlHint' className='key-tip' data-id='aiBaseUrlHint' role='status'><I18nText message={metadataUrlHint} /></div> : null}
          {modelVendor === BANK_OF_AI_VENDOR ? (
            <div data-id='bankOfAIProviderNotice' style={{ marginTop: 7, fontSize: 12, color: 'var(--ai-text)' }}><I18nText message={'Bank of AI is a multi-model gateway. Your prompt and selected context are processed by Bank of AI and its upstream model provider.'} />{' '}
              <a href={BANK_OF_AI_ACCOUNT_URL} target='_blank' rel='noopener noreferrer'><I18nText message={'Manage balance in Bank of AI'} /></a>.
            </div>
          ) : null}
          <div className='key-security-notice' data-id='aiKeySecurityNotice'><I18nText message={isLocalAIProvider(modelVendor) ? 'Local Ollama requests stay on the loopback endpoint; no cloud provider key is required. Tool and chain permissions still apply.' : '⚠ API key stays in memory only and clears on panel close or reload. Use a low-limit, non-production key; revoke it after using untrusted plugins.'} /></div>
        </div>
        <div className="gpt-model-wrap">
          {modelVendor === BANK_OF_AI_VENDOR ? (
            <div style={{ marginBottom: 8 }}>
              <div className='open-ai-title'><I18nText message={'Bank of AI API format'} /></div>
              <I18nElement as={Select} i18nAttrs={['aria-label']}
                value={endpointType}
                data-id='bankOfAIEndpointTypeSelect'
                aria-label='AI API format'
                onChange={onEndpointTypeChange}
                options={[
                  { value: AI_ENDPOINT_TYPE.ANTHROPIC, label: t('Anthropic-compatible (recommended)') },
                  { value: AI_ENDPOINT_TYPE.OPENAI, label: t('OpenAI-compatible') }
                ]}
              />
            </div>
          ) : null}
          <div className="open-ai-title"><I18nText message={'Select an AI model'} /></div>
          <I18nElement as={Select} i18nAttrs={['aria-label', 'placeholder']}
            value={customModelMode ? CUSTOM_MODEL_OPTION : modelVersion}
            data-id='aiModelSelect'
            aria-label='AI model'
            showSearch
            optionFilterProp='label'
            placeholder={'Select an AI model'}
            suffixIcon={<IconComponent className="tron-icon" icon={'#icon-down-arrow'} />}
            onChange={onModelChoiceChange}
            options={[
              ...(modelVendor === BANK_OF_AI_VENDOR
                ? bankModels[endpointType].map(model => ({ ...model, label: t('{model} · via Bank of AI', { model: model.displayName }) }))
                : liveProviderList
                  ? [
                    { label: t('Models from this endpoint'), options: providerModelGroups.live },
                    ...(providerModelGroups.presets.length ? [{ label: t('Presets and current selection (not in the latest list)'), options: providerModelGroups.presets }] : [])
                  ]
                  : providerModelGroups.presets),
              { value: CUSTOM_MODEL_OPTION, label: t('Custom Model ID…') }
            ]}
          />
          {isLocalAIProvider(modelVendor) ? <div className='ai-local-wizard-status' data-id='aiLocalWizardStatus' role='status' aria-live='polite'>
            <strong><I18nText message={'Local Ollama setup'} /></strong>{' · '}
            <I18nText message={localAIWizardDisplayMessage(localWizard)} />{' '}
            <span className='fz12'><I18nText message={'Destination: loopback only; a failed local check never falls back to a hosted provider.'} /></span>
          </div> : null}
          {customModelMode ? <div className='ai-custom-model'>
            <label htmlFor='aiCustomModelInput'><I18nText message={'Custom Model ID'} /></label>
            <I18nElement as={Input} i18nAttrs={['aria-label', 'placeholder']}
              id='aiCustomModelInput'
              aria-label='Custom Model ID'
              value={customModelId}
              onChange={event => { setCustomModelId(event.target.value); onSelectChange(event.target.value.trim()) }}
              placeholder='Exact model ID from your provider or gateway'
              maxLength={120}
              autoComplete='off'
              spellCheck={false}
              aria-invalid={!modelIdValid}
              aria-describedby={!modelIdValid ? 'aiModelIdHint' : undefined}
              data-id={modelVendor === 'OpenAI-compatible' ? 'aiCompatibleModelInput' : 'aiCustomModelInput'}
            />
          </div> : null}
          {!modelIdValid ? <p id='aiModelIdHint' role='status'><I18nText message={'Enter a valid Model ID (1–120 characters, no spaces or credentials).'} /></p> : null}
          {modelVendor === BANK_OF_AI_VENDOR ? (
            <div style={{ marginTop: 7, fontSize: 12 }}>
              <button type='button' className='btn btn-sm btn-outline-secondary bank-model-load-button' data-id='bankOfAILoadModels' disabled={bankModelLoad.loading || !bankHasBoundOfficialKey} onClick={loadBankModels}>
                {bankModelLoad.loading ? <I18nText message={'Loading models…'} /> : <I18nText message={'Load available models'} />}
              </button>
              {bankModelLoad.loading ? <button type='button' className='btn btn-sm btn-outline-secondary' data-id='bankOfAICancelModelLoad' onClick={() => {
                cancelBankModelLoad(false)
                setBankModelLoad(current => ({ ...current, loading: false, error: '' }))
              }}><I18nText message={'Cancel refresh'} /></button> : null}
              <span className='bank-model-load-help' data-id='bankOfAIModelLoadHelp' style={{ marginLeft: 8 }}><I18nText message={bankModelLoadHelp} values={{ count: bankModels[endpointType].length }} /></span>
              {bankModelLoad.error ? <div className='key-tip' data-id='bankOfAIModelLoadError'><I18nText message={bankModelLoad.error.message} values={bankModelLoad.error.values} /></div> : null}
            </div>
          ) : <section className='ai-provider-model-list' aria-label={t('Refresh model list')} data-id='aiProviderModelList'>
            <div className='ai-model-list-buttons'>
              <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiRefreshModels' disabled={!canRefreshModels || providerModelLoad.loading} onClick={refreshProviderModels}>
                <I18nText message={providerModelLoad.loading ? 'Loading models…' : 'Refresh model list'} />
              </button>
              <HelpTooltip dataId='aiModelListHelp' message='Refresh only fetches model metadata. It sends no chats or workspace content and does not verify model capabilities.' />
              {providerModelLoad.loading ? <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiCancelModelRefresh' onClick={() => cancelProviderModelLoad()}><I18nText message={'Cancel refresh'} /></button> : null}
            </div>
            {providerListEndpoint ? <p className='ai-model-list-endpoint' data-id='aiModelListEndpoint'>{providerListEndpoint.url}</p> : null}
            <p role='status' data-id='aiModelListStatus'>
              <I18nText message={metadataUrlInvalid ? metadataUrlHint : liveProviderList
                ? liveProviderList.truncated ? 'Loaded {count} models in memory; this list is partial.' : 'Loaded {count} models in memory for this endpoint.'
                : canRefreshModels ? 'Ready to refresh the model list.' : 'Presets remain available. Enter this endpoint’s API key to refresh its model list.'} values={{ count: liveProviderList?.models.length || 0 }} />
            </p>
            <p className='small'><I18nText message='Capabilities checked separately' /></p>
            {providerModelLoad.error ? <p role='alert' className='key-tip' data-id='aiModelListError'><I18nText message={providerModelLoad.error.message} values={providerModelLoad.error.values} /></p> : null}
          </section>}
          <section className='ai-review-mode-panel' data-id='aiReviewModePanel' aria-label={t('Review mode')} style={{ marginTop: 10, padding: 9, border: '1px solid rgba(127,127,127,0.25)', borderRadius: 4 }}>
            <h5><I18nText message={'Review mode'} /><HelpTooltip dataId='aiReviewModeHelp' message={reviewMode?.enabled === true ? 'Enabled: editor/file writes and chain writes are blocked. Reads, compilation and status checks remain available.' : 'Disabled: normal file permission prompts, AI approvals and network safeguards apply.'} /></h5>
            <Checkbox
              data-id='aiReviewModeToggle'
              checked={reviewMode?.enabled === true}
              onChange={(event) => reviewModeHandle && reviewModeHandle(event.target.checked)}
            ><I18nText message={'Read-only workspace'} /></Checkbox>
            <p role='status' data-id='aiReviewModeStatus' style={{ margin: '5px 0 0', fontSize: 12 }}>
              <I18nText message={reviewMode?.enabled === true
                ? 'Enabled: file and chain writes are blocked.'
                : 'Disabled: normal approvals apply.'} />
            </p>
            <p className='small' data-id='aiReviewModeSessionNotice'><I18nText message='Review mode applies to this workspace for this page session only. Reloading closes Review mode; enable it again before reviewing.' /></p>
            {reviewMode?.enabled === true && <><button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiReviewWorkspaceCopy' disabled={reviewCopyInProgress} onClick={() => reviewCopyHandle && reviewCopyHandle()}><I18nText message={reviewCopyInProgress ? 'Copying workspace…' : 'Create editable copy'} /></button><HelpTooltip message='Use a copied workspace when you need to experiment while preserving the review workspace.' /></>}
          </section>
          {
            WORKSPACE_ACTION_VENDORS.has(modelVendor) ? <p><Checkbox data-id="aiWorkspaceActionsToggle" disabled={toolsRejected && !waOn} onChange={(e) => { const enabled = e.target.checked; setWaOn(enabled); if (enabled && enableStreaming && !streamingWorkspaceActionsAvailable) enableStreamingHandle && enableStreamingHandle(false); workspaceActionsHandle && workspaceActionsHandle(enabled) }} checked={waOn}><I18nText message={'Allow workspace actions'} /> <span className="stream-toggle-note"><I18nText message={'— confirm before writes'} /></span></Checkbox></p> : <p data-id="aiWorkspaceActionsUnavailable"><I18nText message={'Workspace actions are unavailable for this provider.'} /></p>
          }
          {waOn && WORKSPACE_ACTION_VENDORS.has(modelVendor) && !reviewMode?.enabled && capabilityStatus(capabilities, currentModelConfig, 'tools') !== 'supported' && !toolsRejected ? <p role='status' data-id='aiWorkspaceCapabilityHint'>
            <I18nText message={'Read-only tools until the model capability check passes.'} />{' '}
            <button type='button' className='btn btn-sm btn-link p-0' onClick={() => {
              const details = advancedSettingsRef.current
              if (details) { details.open = true; details.querySelector('[data-id="aiCheckCapabilities"]')?.focus() }
            }}><I18nText message={'Review capability check'} /></button>
          </p> : null}
          {
            /* Keep the toggle honest: it is disabled only where the selected
               provider has no streaming tool protocol adapter. */
            <p><Checkbox data-id="aiStreamingToggle" disabled={(WORKSPACE_ACTION_VENDORS.has(modelVendor) && waOn && !streamingWorkspaceActionsAvailable) || (streamingRejected && !enableStreaming)} checked={!(WORKSPACE_ACTION_VENDORS.has(modelVendor) && waOn && !streamingWorkspaceActionsAvailable) && !!enableStreaming} aria-describedby={WORKSPACE_ACTION_VENDORS.has(modelVendor) && waOn && !streamingWorkspaceActionsAvailable ? 'aiStreamingUnavailableNote' : undefined} onChange={onChangeGPTCheckbox}><I18nText message={'Stream responses'} />{WORKSPACE_ACTION_VENDORS.has(modelVendor) && waOn && !streamingWorkspaceActionsAvailable ? <span id="aiStreamingUnavailableNote" className="stream-toggle-note"> <I18nText message={'— unavailable with workspace actions'} /></span> : null}</Checkbox></p>
          }
          {toolsRejected || streamingRejected ? <p role='status'><I18nText message={'A capability was rejected. Turn off that mode explicitly or choose another model; requests will not silently fall back to chat.'} /></p> : null}
          {/* <p>Please ensure this API Key has access to {modelVersion||'GPT-4'} Model.</p> */}
        </div>

        <div className="context-wrap" data-id="aiContextSelect">
          <div className="open-ai-title"><I18nText message={'Context'} /></div>
          <I18nElement as={Select} i18nAttrs={['aria-label', 'placeholder']}
            value={context}
            aria-label='AI context'
            optionLabelProp="title"
            placeholder={'Context'}
            suffixIcon={<IconComponent className="tron-icon" icon={'#icon-down-arrow'} />}
            onChange={onContextChange}
            options={contextOptions()}
          ></I18nElement>
        </div>

        <details ref={advancedSettingsRef} className='gpt-model-wrap' data-id='aiAdvancedSettings'>
          <summary className='open-ai-title'><I18nText message={'Advanced settings'} /></summary>
          <section className='ai-model-capabilities' aria-label={t('Model capability check')}>
            <h5><I18nText message={'Model capability check'} /><HelpTooltip dataId='aiCapabilityCheckHelp' message='Uses synthetic data only; never reads files or executes workspace tools. Results apply only to this session’s model, API format, URL and key, and are cleared when settings change. Success does not guarantee model quality.' /></h5>
            <p><I18nText message='Runs up to 5 short requests and may incur API charges.' /></p>
            <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiCheckCapabilities' disabled={!canCheckCapabilities || !!capabilityProgress} onClick={checkCapabilities}>
              <I18nText message={'Check capabilities'} />
            </button>
            {capabilityProgress ? <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiCancelCapabilityCheck' onClick={invalidateCapabilities}><I18nText message={'Cancel check'} /></button> : null}
            <ul aria-live='polite' data-id='aiCapabilityResults'>
              {Object.entries(capabilityLabels).map(([key, label]) => {
                const entry = capabilityProgress?.[key] || capabilities?.results?.[key]
                return <li key={key} data-id={`aiCapability-${key}`} data-status={entry?.status || 'untested'}>
                  <strong><I18nText message={label} />: </strong><I18nText message={capabilityStates[entry?.status] || capabilityStates.untested} />
                  {entry?.reason && capabilityReasons[entry.reason] ? <> — <I18nText message={capabilityReasons[entry.reason]} /></> : null}
                </li>
              })}
            </ul>
          </section>
          <section className='ai-route-panel' data-id='aiRoutePanel' aria-label={t('AI routing and budget')} style={{ marginTop: 10, padding: 9, border: '1px solid rgba(127,127,127,0.25)', borderRadius: 4 }}>
            <h5><I18nText message={'AI routing and budget'} /></h5>
            <div className='open-ai-title'><I18nText message={'Routing mode'} /></div>
            <Select
              value={routeMode}
              data-id='aiRouteModeSelect'
              aria-label={t('AI routing mode')}
              style={{ width: '100%' }}
              onChange={(value) => routeModeHandle && routeModeHandle(value)}
              options={[
                { value: AI_ROUTE_MODE.MANUAL, label: t('Manual — use the selected provider/model') },
                { value: AI_ROUTE_MODE.AUTO, label: t('Auto — choose from explicitly allowed candidates') }
              ]}
            />
            {routeMode === AI_ROUTE_MODE.AUTO ? <>
              <div className='open-ai-title' style={{ marginTop: 7 }}><I18nText message={'Auto route scope'} /></div>
              <Select
                value={routeScope}
                data-id='aiRouteScopeSelect'
                aria-label={t('AI auto route scope')}
                style={{ width: '100%' }}
                onChange={(value) => routeScopeHandle && routeScopeHandle(value)}
                options={[
                  { value: AI_ROUTE_SCOPE.SELECTED_PROVIDER, label: t('Selected provider only (recommended)') },
                  { value: AI_ROUTE_SCOPE.LOCAL_ONLY, label: t('Local loopback only') },
                  { value: AI_ROUTE_SCOPE.ANY_CONFIGURED, label: t('Any explicitly configured provider') }
                ]}
              />
              <p data-id='aiRouteCandidateHelp'><I18nText message={'Add the current provider, model, URL and key as an allowed candidate. Snapshots are session-only; re-add after changing settings. Closing the AI panel or reloading clears all candidates and keys.'} /></p>
              <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiRouteCandidateAdd' disabled={!canCheckCapabilities || !!capabilityProgress} onClick={routeCandidateAddHandle}>
                <I18nText message={'Add current configuration to Auto'} />
              </button>
              <ol data-id='aiRouteCandidates'>
                {routeCandidates.map((candidate) => <li key={candidate.id}>
                  <span>{candidate.vendor} / {candidate.model} · {candidate.endpointType} · {candidate.destination}</span>{' '}
                  <button type='button' className='btn btn-sm btn-link' data-id='aiRouteCandidateRemove' aria-label={t('Remove candidate')} onClick={() => routeCandidateRemoveHandle?.(candidate.id)}><I18nText message={'Remove'} /></button>
                </li>)}
              </ol>
              <p><I18nText message={'Verified capabilities take priority, then candidate order. The current configuration is also considered last. A failed request is never retried with another candidate.'} /></p>
            </> : null}
            <p role='status' data-id='aiRouteStatus' style={{ margin: '7px 0 0', fontSize: 12 }}>
              {route
                ? <><I18nText message={'Actual route'} />: {route.vendor} / {route.model} · {route.destination || <I18nText message={'destination unavailable'} />} · <I18nText message={route.selectionReason} />{route.dataScope ? <> · <I18nText message={'data scope'} />: <I18nText message={route.dataScope} /></> : null}</>
                : <I18nText message={'No request has been routed in this session. Auto routing never silently falls back to another provider.'} />}
            </p>
            <div className='open-ai-title' style={{ marginTop: 8 }}><I18nText message={'Session budget'} /><HelpTooltip dataId='aiCostHelp' message='Cost is shown only when the provider supplies compatible pricing. Missing usage or pricing is never converted into a made-up exact value.' /></div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
              <label style={{ fontSize: 12 }}><I18nText message={'Maximum tokens'} />
                <Input type='number' min={0} max={10000000} step={1000} data-id='aiTokenBudgetInput' aria-label={t('AI session token budget')} value={budget.maxTokens} onChange={(event) => {
                  const next = normalizeAIBudgetSettings({ ...budget, maxTokens: event.target.value })
                  setBudget(next); budgetSettingsHandle && budgetSettingsHandle(next)
                }} />
              </label>
              <label style={{ fontSize: 12 }}><I18nText message={'Maximum cost (USD, optional)'} />
                <Input type='number' min={0} max={100000} step={0.01} data-id='aiCostBudgetInput' aria-label={t('AI session cost budget in USD')} placeholder={t('No limit')} value={budget.maxCostUsd == null ? '' : budget.maxCostUsd} onChange={(event) => {
                  const next = normalizeAIBudgetSettings({ ...budget, maxCostUsd: event.target.value === '' ? null : event.target.value })
                  setBudget(next); budgetSettingsHandle && budgetSettingsHandle(next)
                }} />
              </label>
            </div>
            <p data-id='aiUsageSummary' style={{ margin: '7px 0 0', fontSize: 12 }}>
              <I18nText message={'This session'} />: {Number(usage?.totalTokens || 0).toLocaleString()} / {Number(budget.maxTokens ?? DEFAULT_AI_SESSION_TOKEN_BUDGET).toLocaleString()} <I18nText message={'reported tokens'} /> · {usage?.usageUnknownRequests || 0} <I18nText message={'request(s) without provider usage'} /> · {usage?.costUsd == null ? <I18nText message={'cost unknown'} /> : '$' + Number(usage.costUsd).toFixed(6)}
            </p>
            <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiSessionBudgetReset' onClick={() => resetSessionBudgetHandle && resetSessionBudgetHandle()}><I18nText message={'Reset session usage'} /></button>
          </section>
          <UsageAnalyticsSettings />
          <div className='ai-local-metrics-panel' data-id='aiLocalMetricsPanel' style={{ marginTop: 8, padding: 8, border: '1px solid rgba(127,127,127,0.25)', borderRadius: 4 }}>
            <p style={{ marginBottom: 4 }}>
              <Checkbox
                data-id='aiLocalMetricsToggle'
                checked={metricsOn}
                onChange={(event) => {
                  const enabled = event.target.checked
                  setMetricsOn(enabled)
                  localMetricsHandle && localMetricsHandle(enabled)
                }}
              ><I18nText message={'Keep local AI task stats'} /></Checkbox>
            </p>
            <p style={{ marginBottom: 6, fontSize: 12, opacity: 0.82 }}><I18nText message={'On-device counts only; never uploaded.'} /> <I18nText message={'Online usage sharing has its own switch above.'} /></p>
            <div data-id='aiLocalMetricsSummary' style={{ fontSize: 12 }}>
              {metricsOn
                ? <><I18nText message={'Tasks'} /> {workflowMetrics.started || 0} <I18nText message={'· completed'} /> {workflowMetrics.completed || 0} <I18nText message={'· failed'} /> {workflowMetrics.failed || 0}</>
                : <><I18nText message={'Off — no task stats are saved.'} /></>}
            </div>
            {metricsOn ? (
              <details data-id='aiLocalMetricsDetails' style={{ marginTop: 5, fontSize: 12 }}>
                <summary style={{ cursor: 'pointer' }}><I18nText message={'Details'} /></summary>
                <div><I18nText message={'Tool errors'} /> {toolMetrics.failed || 0} <I18nText message={'· approved'} /> {decisionMetrics.approved || 0} <I18nText message={'· rejected'} /> {decisionMetrics.rejected || 0} <I18nText message={'· stopped'} /> {decisionMetrics.aborted || 0}</div>
                <div><I18nText message={'Tool durations: <1s {under1s} · 1–5s {from1to5s} · 5–30s {from5to30s} · 30s+ {over30s}'} values={{ under1s: toolDurationBuckets.under1s || 0, from1to5s: toolDurationBuckets['1to5s'] || 0, from5to30s: toolDurationBuckets['5to30s'] || 0, over30s: toolDurationBuckets['30sPlus'] || 0 }} /></div>
                <div><I18nText message={'Error codes:'} /> {Object.entries(toolMetrics.errorCodes || {}).map(([code, count]) => `${code} ${count}`).join(' · ') || <I18nText message={'none'} />}</div>
                <div data-id='bankOfAILocalMetrics'><I18nText message={'Bank of AI requests'} /> {bankMetrics.requests || 0} <I18nText message={'· succeeded'} /> {bankMetrics.succeeded || 0} <I18nText message={'· failed'} /> {bankMetrics.failed || 0} <I18nText message={'· cancelled'} /> {bankMetrics.cancelled || 0} <I18nText message={'· tool calls'} /> {bankMetrics.toolCalls || 0}</div>
                <div><I18nText message={'No prompts, source code, addresses, transaction arguments, API keys or wallet data.'} /></div>
                <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiLocalMetricsClear' style={{ marginTop: 6 }} onClick={() => clearLocalMetricsHandle && clearLocalMetricsHandle()}><I18nText message={'Clear stats'} /></button>
              </details>
            ) : null}
          </div>
        </details>

        <div className="collapse-wrap">
          <button type="button" className="btn btn-sm p-0 border-0 text-reset" onClick={onCollapseHandle}><I18nText message={'Collapse'} /> <IconComponent className="tron-icon" icon={'#icon-down-arrow'} /></button>
        </div>
      </div>
    </div>
  )
}

export default ChatSet
