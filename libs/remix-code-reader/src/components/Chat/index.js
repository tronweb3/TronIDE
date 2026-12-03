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

import { I18nText, I18nElement } from '../../../../remix-ui/i18n/react'
import { t, uiMessage } from '../../../../remix-ui/i18n/runtime'
import { joinUiMessages, englishMessage } from '../../../../remix-ui/i18n/messages'
import { AIConversationEvidence, selectReadOnlyRequestTools, completedWriteNotice } from '../../services/aiConversationContext.js'
import React, { Component } from 'react'
import './index.css'
import IconComponent from '../common/IconComponent'
import Input from 'antd/lib/input'
import Collapse from 'antd/lib/collapse'
import Tooltip from 'antd/lib/tooltip'
import Modal from 'antd/lib/modal'
import ChatGreetItemRender from './ChatGreetItemRender'
import sha256 from 'crypto-js/sha256'
import Base64 from 'crypto-js/enc-base64'
import createChatStream from './useStream'
import { isPrivateAIFile, assertPublicAIFile, captureAIFileReview } from '../../services/aiFilePrivacy'
import { aiResponseNoticeMessage } from '../../services/aiResponseNotices'

import { complete, anthropicChatWithTools, geminiChatWithTools, openAICompatibleChatWithTools, openAICompatibleStreamingChatWithTools, AI_WORKSPACE_TOOLS, BUILTIN_SOLC_VERSION, TRON_SOLC_LIST_URL } from '../../services/toolsApi'
import { restoreStreamingReplyText } from '../../services/aiResponseValidation'
import { WORKSPACE_ACTION_VENDORS } from '../../services/aiToolProtocolAdapters'
import { modelRequestIssue } from '../../services/aiModelCapabilities.js'
import { AI_APPROVAL_MAX_REVIEW_CHARS, createAIApprovalEnvelope, verifyAIApprovalEnvelope } from '../../services/aiApprovalIntegrity'
import { AITaskRuntime, deriveAITaskStatusFromEvents, hasUnresolvedChainWrite } from '../../services/aiTaskRuntime'
import { getAIToolPolicy } from '../../services/aiToolPolicies'
import { AI_TASK_ERROR_CODE, AI_TASK_STATUS, AI_TOOL_ERROR_CODE, createAITask, createToolErrorResult, createToolSuccessResult, createUnavailableToolResult, resumeAITask, transitionTaskStatus } from '../../services/aiTaskProtocol'
import { canonicalizeAIToolExecutionResult } from '../../services/aiToolExecutionResult'
import { AITaskStore } from '../../services/aiTaskStorage'
import { createAITaskStepIdAllocator } from '../../services/aiTaskStepIdentity'
import { createAIUsageObserver } from '../../services/aiUsageAnalytics'
import { AI_ROUTE_MODE, AI_ROUTE_SCOPE, AISessionBudget, buildAIWorkspaceToolsNote, emptyAIUsageLedger, getAIWorkspaceToolsForConfig, modelCapabilityStatus, readAIBudgetSettings, recordAIUsage, resolveAIRequestConfig, createAIRouteCandidate, aiRouteCandidateId, aiRouteCandidateMetadata, writeAIBudgetSettings, DEFAULT_AI_SESSION_TOKEN_BUDGET } from '../../services/ai-model-routing'
import { emptyLocalAITaskMetrics, LocalAITaskMetrics, readLocalAITaskMetricsEnabled, writeLocalAITaskMetricsEnabled } from '../../services/aiTaskMetrics'
import { AI_ENDPOINT_TYPE, BANK_OF_AI_VENDOR, DEFAULT_AI_ENDPOINT_TYPE, DEFAULT_AI_MODEL, DEFAULT_AI_VENDOR, classifyBankOfAIErrorCode, isLocalAIProvider, isOfficialBankOfAIBaseUrl, sanitizeAIError } from '../../services/aiProviderConfig'
import { aiResponseErrorId } from '../../services/aiResponseErrors'
import { AITaskWriteLock } from '../../services/aiWriteLock'
import { createDappWriteScope } from '../../services/aiDappWriteCancellation'
import { createAITaskEntry, createAITaskEntrySnapshot, getAITaskEntryReadinessIssue, getNileEnvironmentReadinessIssue, getAITaskNetworkIssue, restoreAITaskEntry } from '../../services/aiTaskEntries'
import { createGoldenWorkflowResult, evaluateGoldenWorkflowRun, getGoldenWorkflowForEntry } from '../../services/aiGoldenWorkflows'
import { aiTaskDiagnosticFilename, createAITaskDiagnostic, serializeAITaskDiagnostic } from '../../services/aiTaskDiagnostics'
import ChatHistoryRecord from './ChatHistoryRecord'
import localforage from 'localforage'
import { cloneDeep } from 'lodash'
import CommonModal from '../common/Modal'
import Toast from '../common/Toast'
import ChatItemsList from './ChatItemsList'
import ChatSet from './ChatSet'
import AIDeploymentNextSteps from './AIDeploymentNextSteps'
import AITaskHistoryBoundary from './AITaskHistoryBoundary'
const { TextArea } = Input
const ONE_MEGA_BYTES = 1024 * 1024

class Chat extends Component {
  constructor (props) {
    super(props)
    const budgetSettings = readAIBudgetSettings()
    this._aiBudget = new AISessionBudget(budgetSettings)
    this._aiToolEvidence = new AIConversationEvidence()
    this.state = {
      modal: null,
      showToast: false,
      value: '',
      isActiveElement: false,
      showFailedAnswer: false,
      myIssueList: [], // 用户提出的问题
      chatList: [],
      chatHistoryLoading: true,
      chatHistoryLoadFailed: false,
      chatHistoryDeleting: false,
      loading: false,
      loadingCompleted: false, // 流式数据是否全部加载完成
      reminder: '',
      openRecommendPopup: true,
      openQuestionPopup: false,
      isShowDownArrow: false,
      currentScrollTop: 0,
      canScrollBottom: true,
      apiKey: '',
      baseUrl: '',
      gptv: DEFAULT_AI_MODEL,
      context: 'none',
      activeKey: ['1'],
      enableStreaming: true,
      enableWorkspaceActions: true,
      modelCapabilities: null,
      enableLocalMetrics: readLocalAITaskMetricsEnabled(),
      aiLocalMetrics: emptyLocalAITaskMetrics(),
      aiModelVendor: DEFAULT_AI_VENDOR,
      aiEndpointType: DEFAULT_AI_ENDPOINT_TYPE,
      aiTaskHistory: [],
      deploymentNextStep: null,
      aiRouteMode: AI_ROUTE_MODE.MANUAL,
      aiRouteScope: AI_ROUTE_SCOPE.SELECTED_PROVIDER,
      aiRoute: null,
      aiRouteCandidates: [],
      aiUsage: emptyAIUsageLedger(),
      aiBudgetSettings: budgetSettings,
      reviewMode: { enabled: false, scope: 'workspace', mode: 'review', writes: 'allowed' }
    }
    this.chatContentWrapperRef = null
    this.exampleWrapperRef = null
    this.textAreaRef = null
    // Settings can change while the current-file read is awaiting the plugin
    // bus. A monotonic revision lets the request fail closed instead of mixing
    // an old key with a new provider/endpoint.
    this._aiRequestConfigRevision = 0
    this._aiCompletionAborts = new Set()
  }

  async componentDidMount () {
    this._isMounted = true
    this._aiTaskStore = new AITaskStore({ driver: localforage })
    this._aiTaskMetrics = new LocalAITaskMetrics({ driver: localforage, enabled: this.state.enableLocalMetrics })
    this._agentWorkspaceSessionId = `agent-session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    this._agentWorkspaceStore = null
    this._agentWorkspaceReady = import(/* webpackChunkName: "agent-workspace" */ '../../services/agentWorkspaceStorage.js')
      .then(async ({ AgentWorkspaceStore }) => {
        if (!this._isMounted) return null
        const store = new AgentWorkspaceStore({
          driver: localforage.createInstance({ name: 'tronide-agent-workspace', storeName: 'entities' })
        })
        await store.initialize()
        await store.createSession({ sessionId: this._agentWorkspaceSessionId, channel: 'chat' })
        this._agentWorkspaceStore = store
        return store
      })
      .catch((e) => {
        console.debug('[ai] Agent Workspace session unavailable:', e)
        return null
      })
    try {
      const taskHistory = await this._aiTaskStore.initialize()
      if (this._isMounted) this.setState({ aiTaskHistory: taskHistory.tasks })
      const agentWorkspaceStore = await this._agentWorkspaceReady
      if (agentWorkspaceStore) {
        await agentWorkspaceStore.importLegacyTaskRecords(taskHistory.tasks, { sessionId: this._agentWorkspaceSessionId })
      }
    } catch (e) {
      console.debug('[ai] task history unavailable:', e)
    }
    try {
      const localMetrics = await this._aiTaskMetrics.initialize()
      if (this._isMounted) this.setState({ aiLocalMetrics: localMetrics })
    } catch (e) {
      console.debug('[ai] local metrics unavailable:', e)
    }
    this.getIsShowDownArrow()
    await this.loadChatHistory()
    // Programmatic prompt injection: other plugins (e.g. "Explain error",
    // "Explain contract") call aiPanel.explainError/explainContract/ask, which
    // emit 'injectPrompt' on the plugin's EventEmitter. We run that prompt
    // through the exact same getChatGPTAnswer path as a manually typed message,
    // so vendor/model/key selection and streaming are reused unchanged.
    const { plugin } = this.props
    if (typeof window !== 'undefined') {
      window.addEventListener('tronideReviewModeChanged', this._onReviewModeChanged)
      try {
        const reviewMode = await plugin?.call('fileManager', 'getReviewMode')
        if (this._isMounted && reviewMode) this.setState({ reviewMode: { ...reviewMode } })
      } catch (error) {
        // A panel can mount before FileManager is ready; the event above will
        // populate the state once the service is available.
      }
    }
    if (plugin?.events?.on) {
      this._onInjectPrompt = ({ prompt, source } = {}) => this.submitInjectedPrompt(prompt, source)
      plugin.events.on('injectPrompt', this._onInjectPrompt)
      this._onInjectTask = (payload = {}) => this.submitInjectedTask(payload)
      plugin.events.on('injectTask', this._onInjectTask)
    }
    // Deploy & Run publishes this after every successful contract creation,
    // whether the user clicked Deploy or the AI assistant used aiDeploy. Keep
    // the latest in-memory value as well so opening the AI panel after a manual
    // deployment still offers the same five explicit next steps.
    this._onDeploymentCompleted = (event = {}) => {
      const deployment = event && event.detail
      if (!deployment || !deployment.contractAddress || !this._isMounted) return
      this.setState({ deploymentNextStep: deployment, activeKey: [] })
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('tronideDeploymentCompleted', this._onDeploymentCompleted)
      this._onDeploymentContextCleared = () => {
        if (this._isMounted) this.setState({ deploymentNextStep: null })
      }
      window.addEventListener('tronideDeploymentContextCleared', this._onDeploymentContextCleared)
      if (window.__tronideLastDeployment?.contractAddress) {
        this._onDeploymentCompleted({ detail: window.__tronideLastDeployment })
      }
    }
    // Expose AI completion to other plugins (editor completer + inline-`//`)
    // WITHOUT ever handing out the key: the completion runs HERE, holding the
    // key in this component's state, and only the resulting text leaves. This
    // closes the key-exposure-over-plugin-RPC hole (any plugin could otherwise
    // read the raw key). `_hasAiKeyFn` lets callers show a "set a key" hint
    // without learning the key itself.
    if (plugin) {
      plugin._aiCompleteFn = async ({ prefix, suffix, maxTokens, source } = {}) => {
        const requestConfig = this._captureAiRequestConfig()
        let routedConfig
        try { routedConfig = this._resolveAiRoute(requestConfig, 'completion') } catch (_) { return Promise.resolve('') }
        if (modelRequestIssue(routedConfig, 'completion')) return Promise.resolve('')
        const controller = new AbortController()
        this._aiCompletionAborts.add(controller)
        const assertCurrent = () => {
          if (!this._isMounted || controller.signal.aborted || requestConfig.revision !== this._aiRequestConfigRevision) {
            const error = new Error('aborted')
            error.name = 'AbortError'
            throw error
          }
        }
        try {
          assertCurrent()
          const verifySource = await this._prepareAIEditorDisclosure(source)
          assertCurrent()
          const result = await complete({
            apiKey: routedConfig.apiKey,
            model: routedConfig.gptv,
            aiModelVendor: routedConfig.aiModelVendor,
            endpointType: routedConfig.aiEndpointType,
            baseUrl: routedConfig.baseUrl,
            prefix,
            suffix,
            maxTokens,
            signal: controller.signal,
            beforeProviderRequest: async () => {
              assertCurrent()
              await verifySource()
              await this._checkAIRequestBudget(maxTokens || 64)
              assertCurrent()
              await verifySource()
            },
            onProviderRequest: this._createProviderRequestObserver(routedConfig, 'completion')
          })
          // A late SDK result cannot revive a cancelled request, including
          // after the user switches away and back to the same configuration.
          assertCurrent()
          return result
        } catch (error) {
          // Typing failures must be observable, but stale/aborted requests
          // must not post notices into a newer model or workspace context.
          if (error?.name !== 'AbortError' && !controller.signal.aborted && this._isMounted && requestConfig.revision === this._aiRequestConfigRevision) {
            this.setState({ reminder: uiMessage('Code completion failed: {value0}', { value0: sanitizeAIError(error).message }) })
          }
          throw error
        } finally {
          this._aiCompletionAborts.delete(controller)
        }
      }
      plugin._hasAiKeyFn = () => {
        const config = this._captureAiRequestConfig()
        try {
          resolveAIRequestConfig(config, { mode: config.routeMode, scope: config.routeScope, candidates: config.routeCandidates, feature: 'completion' })
          return true
        } catch (_) { return false }
      }
      plugin._getAITaskReadinessFn = () => this.getAITaskReadiness()
      plugin._showAiSettingsFn = (message) => this.setState({
        activeKey: ['1'],
        ...(message ? { reminder: message } : {})
      })
    }

    // Esc stops an in-flight AI request ("stop thinking"). Only acts while the
    // AI is actually working, so it never steals Esc from modals/inputs at rest.
    // While a tool confirmation modal is up, Esc belongs to the MODAL (reject
    // that one write) — without the guard a single keypress both rejected the
    // write and killed the whole request.
    this._onEscStop = (e) => {
      if (e.key === 'Escape' && !this._toolConfirmOpen && (this.state.loading || this.state.loadingCompleted)) {
        this.stopAi()
      }
    }
    document.addEventListener('keydown', this._onEscStop)
  }

  componentWillUnmount () {
    this._isMounted = false
    this._aiRouteCandidates = []
    this._cancelAiCompletions()
    if (this._aiTaskStore) this._aiTaskStore.flush().catch(() => {})
    if (this._aiTaskMetrics) this._aiTaskMetrics.flush().catch(() => {})
    if (this._agentWorkspaceStore && this._agentWorkspaceSessionId) {
      this._agentWorkspaceStore.closeSession(this._agentWorkspaceSessionId).catch(() => {})
      this._agentWorkspaceStore.flush().catch(() => {})
    }
    // The in-memory key dies with this component's state — a setState here
    // only triggered React's no-op-update-on-unmounted warning.
    if (this._onEscStop) document.removeEventListener('keydown', this._onEscStop)
    if (typeof window !== 'undefined' && this._onDeploymentCompleted) {
      window.removeEventListener('tronideDeploymentCompleted', this._onDeploymentCompleted)
    }
    if (typeof window !== 'undefined' && this._onDeploymentContextCleared) {
      window.removeEventListener('tronideDeploymentContextCleared', this._onDeploymentContextCleared)
    }
    if (typeof window !== 'undefined' && this._onReviewModeChanged) {
      window.removeEventListener('tronideReviewModeChanged', this._onReviewModeChanged)
    }
    this._aiToolEvidence.clear()
    this.stopAi() // abort any in-flight request on teardown
    const { plugin } = this.props
    if (plugin?.events?.removeListener && this._onInjectPrompt) {
      plugin.events.removeListener('injectPrompt', this._onInjectPrompt)
    }
    if (plugin?.events?.removeListener && this._onInjectTask) {
      plugin.events.removeListener('injectTask', this._onInjectTask)
    }
    if (plugin) {
      plugin._aiCompleteFn = null
      plugin._hasAiKeyFn = null
      plugin._getAITaskReadinessFn = null
      plugin._showAiSettingsFn = null
    }
  }

  // Do not let a late initial read replace a conversation already sent by the
  // user. A failed read must also not turn an unknown history into an empty
  // history that the next successful write would silently overwrite.
  loadChatHistory = async () => {
    if (this._chatHistoryReadPending) return
    this._chatHistoryReadPending = true
    this.setState({ chatHistoryLoading: true, chatHistoryLoadFailed: false })
    let timer
    try {
      const stored = await Promise.race([
        localforage.getItem('chatList'),
        new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Chat history read timed out')), 15000) })
      ])
      if (stored != null && !Array.isArray(stored)) throw new Error('Invalid chat history')
      if (!this._isMounted) return
      const chatList = (stored || []).map(item => item?.type === '1' ? { ...item, text: restoreStreamingReplyText(item.text) } : item)
      this.setState(state => ({
        chatList,
        chatHistoryLoading: false,
        chatHistoryLoadFailed: false,
        reminder: /^(Loading chat history…|Chat history could not be loaded\.)/.test(state.reminder) ? '' : state.reminder
      }), () => this.setNewSession())
    } catch (_) {
      if (this._isMounted) this.setState({ chatHistoryLoading: false, chatHistoryLoadFailed: true })
    } finally {
      clearTimeout(timer)
      this._chatHistoryReadPending = false
    }
  }

  chatHistoryUnavailable = () => this.state.chatHistoryLoading || this.state.chatHistoryLoadFailed || this.state.chatHistoryDeleting || this._clearingChatHistory

  // Feed an externally-supplied prompt into the chat as if the user had typed
  // and submitted it. If a request is already in flight we ignore the new one
  // (matches onSubmit's guard) rather than corrupting the stream.
  submitInjectedPrompt = async (prompt, source) => {
    if (!prompt) return
    const { loading, loadingCompleted } = this.state
    if (loading || loadingCompleted) return
    if (this.state.activeKey?.length) this.collapseHandle()
    try {
      const verifySource = source ? await this._prepareAIEditorDisclosure(source) : null
      this.onSubmit(prompt, null, verifySource)
    } catch (error) {
      this.handleState('reminder', error?.message || 'Read current file error')
    }
  }

  getAITaskReadiness = () => {
    let config = this._captureAiRequestConfig()
    let hasRoute = true
    if (config.routeMode === AI_ROUTE_MODE.AUTO) {
      try {
        config = resolveAIRequestConfig(config, { mode: config.routeMode, scope: config.routeScope, candidates: config.routeCandidates, feature: 'tools' })
      } catch (_) { hasRoute = false }
    }
    return Object.freeze({
      hasKey: hasRoute && (!!config.apiKey || isLocalAIProvider(config.aiModelVendor)),
      routeUnavailable: !hasRoute,
      hasModel: !!String(config.gptv || '').trim(),
      aiModelVendor: config.aiModelVendor,
      workspaceActionsEnabled: config.enableWorkspaceActions === true,
      toolProtocolSupported: WORKSPACE_ACTION_VENDORS.includes(config.aiModelVendor),
      writeToolsAvailable: modelCapabilityStatus(config, 'tools') === 'supported',
      taskBusy: this.state.loading || this.state.loadingCompleted,
      historyLoading: this.state.chatHistoryLoading || this.state.chatHistoryDeleting,
      historyLoadFailed: this.state.chatHistoryLoadFailed
    })
  }

  // A task card supplies only a trusted registry id and a tightly bounded
  // context. Rebuild the prompt here rather than trusting a plugin-supplied
  // string, then enter the same onSubmit -> Task Runtime path as manual chat.
  submitInjectedTask = ({ entryId, source, context, runtimeContext } = {}) => {
    const { loading, loadingCompleted } = this.state
    if (loading || loadingCompleted) return { ok: false, code: 'TASK_BUSY' }
    let taskEntry
    try { taskEntry = createAITaskEntry({ entryId, source, context }) } catch (error) {
      this.setState({ reminder: error?.message || 'This AI task entry is unavailable.' })
      return { ok: false, code: 'INVALID_ENTRY' }
    }
    const issue = getAITaskEntryReadinessIssue(taskEntry, this.getAITaskReadiness(), runtimeContext)
    if (issue) {
      this.setState({ activeKey: ['1'], reminder: joinUiMessages([uiMessage(issue.summaryKey || issue.summary, issue.summaryValues || {}), uiMessage(issue.userAction)]) })
      return issue
    }
    if (this.state.activeKey?.length) this.collapseHandle()
    this.onSubmit(taskEntry.prompt, taskEntry)
    return { ok: true, code: 'OK', entryId: taskEntry.entryId }
  }

  componentDidUpdate (prevProps, prevState) {
    const { isExperience, exampleQuestionList } = this.props
    const { gptv } = this.state
    const { chatList, loading } = this.state
    if (isExperience !== prevProps.isExperience) {
      this.handleState('reminder', '')
    }
    if (
      exampleQuestionList !== prevProps.exampleQuestionList &&
      chatList.length
    ) {
      this.getIsShowDownArrow()
    }
    if (!prevState.chatList.length && chatList.length) {
      this.getIsShowDownArrow()
    }
    if (gptv !== prevState.gptv) {
      this.setNewSession()
    }
    if (chatList != prevState.chatList) {
      this.scrollToBottom()
    }
    if (this.props?.aiPanelvisible && this.props?.aiPanelvisible !== prevProps?.aiPanelvisible && !this.state.apiKey && this.state.activeKey.length === 0) {
      this.setState({ activeKey: ['1'] })
    }
  }

  // Reserve identities before a request can settle. Session separators and
  // errors share this allocator, so a model change cannot reuse a pending key.
  _nextChatKey = () => {
    this._chatKey = Math.max(this._chatKey || 0, this.state.chatList.reduce((max, item) => Math.max(max, Number(item?.chatKey) || 0), 0)) + 1
    return this._chatKey
  }

  onSubmit = (value, taskEntry = null, verifySource = null) => {
    const { isExperience } = this.props
    const { chatList, loading, myIssueList, loadingCompleted, apiKey } = this.state
    if (loading || typeof value !== 'string' || !value.trim() || loadingCompleted || this.chatHistoryUnavailable()) return
    this.textAreaRef.focus()
    let _chatList = [...chatList]
    let currentMyIssueInfo = {
      chatKey: this._nextChatKey(),
      type: '0',
      text: taskEntry?.goal || value
    }
    this.setState(
      {
        chatList: [..._chatList, currentMyIssueInfo],
        // ↑/↓ recall source — cap it so a long-lived session doesn't grow an
        // unbounded in-memory list (only the newest entries are recallable).
        myIssueList: [...myIssueList, currentMyIssueInfo].slice(-100),
        showFailedAnswer: false,
        canScrollBottom: true
      },
      () => {
        if (!isExperience) {
          this.getChatGPTAnswer(value, taskEntry, currentMyIssueInfo, verifySource)
        } else {
          this.getCacheAnswer(value)
        }
        // A sent question is now the newest history entry — reset the cursor so
        // the next Up recall starts from it.
        this._historyIdx = null
        this._historyDraft = ''
        this.setState({
          value: ''
        })
        setTimeout(() => {
          let offset = document.getElementById('chat-wrapper-id')?.offsetTop

          window.scrollTo({
            top: offset + 50,
            behavior: 'smooth'
          })
        }, 300)
      }
    )
  }

  getCacheAnswer = async (value) => {
    const { hotContract, isExperience } = this.props
    const { gptv } = this.state
    const { chatList } = this.state
    if (!hotContract) return
    let item = {}
    const _sha256 = sha256(hotContract + '_' + value)
    const _base64 = Base64.stringify(_sha256)
    this.handleState('loading', true)
    // let res = await ApiClientTools.getChat(encodeURIComponent(_base64));
    this.handleState('loading', false)
    if (res && res.message === 'SUCCESS') {
      item = {
        chatKey: this._nextChatKey(),
        type: '1',
        text: res.answer,
        gptv,
        isExperience
      }
    } else {
      let text = res?.message
      if (text === "Don't find recommend answer.") {
        text = 'No cached answer was found. Choose another contract, question, or language.'
      }
      item = {
        chatKey: this._nextChatKey(),
        type: '1',
        text: text || 'Your question was not received. Check it and try again.',
        gptv,
        error: '1',
        isExperience
      }
      this.setState({
        showFailedAnswer: true
      })
    }
    this.setState(
      {
        chatList: [...chatList, item]
      },
      () => {
        this.storageChatList(this.state.chatList)
      }
    )
  }

  scrollToBottom = () => {
    if (!this.state.canScrollBottom) return
    this.chatContentWrapperRef.scrollTop =
      this.chatContentWrapperRef.scrollHeight
  }

  handleScrollEvent = (e) => {
    const { scrollTop, clientHeight, scrollHeight } = e.target
    // Pinned to (near) the bottom → keep auto-scrolling on new content; the
    // user scrolling up detaches until they come back down. The old logic
    // compared against state fields that were never set (scrollTop) or only
    // set at exact-pixel bottom (currentScrollTop), so after one upward
    // scroll auto-follow could never reliably re-engage. 24px of tolerance
    // absorbs subpixel/rounding drift.
    const atBottom = scrollTop + clientHeight >= scrollHeight - 24
    if (atBottom !== this.state.canScrollBottom) {
      this.setState({ canScrollBottom: atBottom })
    }
  }

  setStreamData = (text, key, model, append = this.state.enableStreaming) => {
    this.setState(prev => {
      const list = [...prev.chatList]
      const index = list.findIndex(item => item && item.chatKey === key)
      if (index >= 0) list[index] = { ...list[index], text: append ? (list[index].text || '') + text : text }
      else list.push({ chatKey: key, type: '1', text, gptv: model, isExperience: this.props.isExperience })
      return { chatList: list }
    })
  }

  _setResponseNotice = (noticeId, key, field = 'responseNoticeId', model = this.state.gptv) => {
    if (!aiResponseNoticeMessage(noticeId)) return
    this.setState(prev => {
      const list = [...prev.chatList]
      const index = list.findIndex(item => item && item.chatKey === key)
      if (index >= 0) list[index] = { ...list[index], [field]: noticeId }
      else {
        const following = list.findIndex(item => item?.chatKey > key)
        list.splice(following < 0 ? list.length : following, 0, { chatKey: key, type: '1', text: '', [field]: noticeId, gptv: model, isExperience: this.props.isExperience })
      }
      return { chatList: list }
    }, () => this.storageChatList(this.state.chatList))
  }

  // Live progress for the workspace-actions tool loop (non-streaming): keep ONE
  // response bubble at `key` and REPLACE its text with the running transcript as
  // each tool step lands — so the user sees the AI working, not a bare spinner.
  // Functional setState + match-by-chatKey so rapid updates never duplicate the
  // bubble. `append` tacks text on instead of replacing (used for "Stopped").
  _setToolProgress = (text, key, append = false) => {
    this.setState((prev) => {
      const list = [...prev.chatList]
      const idx = list.findIndex((it) => it && it.chatKey === key)
      if (idx >= 0) {
        list[idx] = { ...list[idx], text: append ? ((list[idx].text || '') + text) : text }
      } else {
        list.push({ chatKey: key, type: '1', text, gptv: this.state.gptv, isExperience: this.props.isExperience })
      }
      return { chatList: list }
    })
  }

  handleOffline = (res) => {
    if (!res || res?.message === 'Connection error.') {
      const { isExperience } = this.props
      const { chatList, gptv } = this.state
      this.setState(
        {
          chatList: [
            ...chatList,
            {
              chatKey: this._nextChatKey(),
              type: '1',
              text: 'Request timed out. Check your network and try again.',
              gptv,
              error: '1',
              isExperience
            }
          ]
        })
      return true
    }
    return false
  }

  // Callers hand this a STRING (e.message — every SDK catch path), an Error,
  // or a vendor error object ({code,message,type}). Destructuring a string
  // yielded all-undefined and rendered NOTHING, so a failed request (bad key,
  // 4xx/5xx, rejected gateway) ended as pure silence after the spinner
  // stopped. Normalize the shape and always render something visible.
  handleErrorMessage = (error) => {
    if (!error) return
    const errorMessageId = aiResponseErrorId(error)
    if (typeof error === 'string') error = { message: error }
    else if (error instanceof Error) error = { message: error.message }
    const { chatList, gptv } = this.state
    const { isExperience } = this.props
    const { code, message, type } = error
    let text = code || type
    let mes
    if (text && message) {
      mes = (typeof text !== 'string' ? text
        : (text?.charAt(0)?.toUpperCase() +
      text?.slice(1)?.replace(/_/g, ' '))) +
      ' : ' + message
    } else {
      mes = message || text
    }
    if (!mes || typeof mes !== 'string') {
      mes = 'Request failed. Check your API key, request URL and network, then try again.'
    }
    this.setState(
      {
        chatList: [
          ...chatList,
          {
            chatKey: this._nextChatKey(),
            type: '1',
            text: mes,
            gptv,
            error: '1',
            ...(errorMessageId ? { errorMessageId } : {}),
            isExperience
          }
        ]
      },
      () => {
        this.storageChatList(this.state.chatList)
      }
    )
  }

  _cancelAiCompletions = () => {
    for (const controller of this._aiCompletionAborts) controller.abort()
    this._aiCompletionAborts.clear()
  }

  _onReviewModeChanged = (event = {}) => {
    const reviewMode = event?.detail || event
    if (!reviewMode || !this._isMounted) return
    // React batches state updates; duplicate native notifications must compare
    // with the last observed generation rather than an older rendered state.
    const previous = this._lastReviewMode || this.state.reviewMode || {}
    this._lastReviewMode = { ...reviewMode }
    if (previous.enabled !== reviewMode.enabled || previous.provider !== reviewMode.provider || previous.workspace !== reviewMode.workspace || previous.generation !== reviewMode.generation) {
      const transition = this._approvedWorkspaceTransition
      // A failed approved clone may return from its provisional workspace to
      // the original one exactly once. Correlate both native generations; a
      // manual switch, another task, or a third transition still cancels.
      const cloneRollback = transition?.clone && transition.consumed && !transition.rolledBack &&
        previous.workspace === transition.cloneWorkspace && previous.generation === transition.cloneGeneration &&
        reviewMode.workspace === transition.previous.workspace
      const expected = cloneRollback ? { ...transition.previous, workspace: transition.cloneWorkspace, generation: transition.cloneGeneration } : transition?.previous
      const owned = transition && (!transition.consumed || cloneRollback) &&
        transition.context === this._activeAiToolContext &&
        transition.context?.signal && !transition.context.signal.aborted &&
        transition.context.requestSignal && transition.context.requestSignal === this._aiAbort?.signal && !transition.context.requestSignal.aborted &&
        transition.previous?.provider === reviewMode.provider &&
        previous.workspace === expected.workspace && previous.generation === expected.generation &&
        Number.isSafeInteger(expected.generation) && reviewMode.generation === expected.generation + 1 &&
        (transition.clone
          ? reviewMode.workspaceMutationSource?.from === 'gitPanel' && reviewMode.workspaceMutationSource.cloneTransitionId === transition.transitionId &&
            transition.previous.enabled === false && reviewMode.enabled === false && reviewMode.provider === 'browser' && reviewMode.workspace !== expected.workspace
          : transition.transitionId
            ? reviewMode.reviewTransitionId === transition.transitionId && reviewMode.enabled === transition.enabled &&
            previous.enabled === transition.previous.enabled && reviewMode.workspace === transition.previous.workspace
            : reviewMode.workspaceMutationSource === 'aiPanel' && transition.previous.enabled === false && reviewMode.enabled === false &&
            reviewMode.provider === 'browser' && reviewMode.workspace === transition.workspace)
      if (owned) {
        if (cloneRollback) transition.rolledBack = true
        else if (transition.clone) {
          transition.cloneWorkspace = reviewMode.workspace
          transition.cloneGeneration = reviewMode.generation
        }
        transition.consumed = true
        // Completions still belong to the old editor. Only the explicitly
        // approved chat step may follow this one owned workspace transition.
        this._cancelAiCompletions()
      } else this._bumpAiRequestConfigRevision()
    }
    this.setState({ reviewMode: { ...reviewMode } })
  }

  _withApprovedWorkspaceTransition = async (workspace, change, { enabled, clone = false } = {}) => {
    const context = this._activeAiToolContext
    const previous = await this.props.plugin.call('fileManager', 'getReviewMode')
    if (context?.signal?.aborted) throw Object.assign(new Error('Workspace change was stopped before execution.'), { name: 'AbortError' })
    const transitionId = typeof enabled === 'boolean' || clone ? `transition-${this._workspaceTransitionSequence = (this._workspaceTransitionSequence || 0) + 1}` : null
    const transition = { workspace, previous, context, consumed: false, enabled, clone, transitionId }
    this._approvedWorkspaceTransition = transition
    try { return await change(transitionId) } finally {
      if (this._approvedWorkspaceTransition === transition) this._approvedWorkspaceTransition = null
    }
  }

  _bumpAiRequestConfigRevision = () => {
    this._aiRequestConfigRevision += 1
    this._cancelAiCompletions()
    // A setting change during an active request must not leave the old request
    // running against a configuration the user no longer selected.
    if (this._aiAbort && !this._aiAbort.signal?.aborted && (this.state.loading || this.state.loadingCompleted)) {
      this._aiAbort.abort()
    }
  }

  _captureAiRequestConfig = () => Object.freeze({
    revision: this._aiRequestConfigRevision,
    apiKey: String(this.state.apiKey || '').trim(),
    gptv: this.state.gptv,
    context: this.state.context,
    enableStreaming: this.state.enableStreaming,
    enableWorkspaceActions: this.state.enableWorkspaceActions,
    aiModelVendor: this.state.aiModelVendor,
    aiEndpointType: this.state.aiEndpointType,
    baseUrl: this.state.baseUrl,
    modelCapabilities: this.state.modelCapabilities,
    modelCapabilitiesContext: this.state.modelCapabilities?.context,
    routeCandidates: Object.freeze([...(this._aiRouteCandidates || [])]),
    routeMode: this.state.aiRouteMode,
    routeScope: this.state.aiRouteScope,
    budgetSettings: this.state.aiBudgetSettings
  })

  _resolveAiRoute = (config, feature = 'chat') => {
    const routed = resolveAIRequestConfig(config, {
      mode: config.routeMode,
      scope: config.routeScope,
      feature,
      candidates: config.routeCandidates || []
    })
    if (this._isMounted) this.setState({ aiRoute: routed.route })
    return routed
  }

  _checkAIRequestBudget = (estimatedTokens = 0) => {
    try {
      return this._aiBudget.check({ estimatedTokens })
    } catch (error) {
      error.displayMessage = error.message
      throw error
    }
  }

  _recordAIUsage = (event = {}, config = this._captureAiRequestConfig()) => {
    const snapshot = this._aiBudget.record({
      status: event.status,
      usage: event.usage,
      cost: event.cost,
      route: config.route || this.state.aiRoute
    })
    if (this._isMounted) this.setState({ aiUsage: snapshot })
    return snapshot
  }

  getChatGPTAnswer = async (value, taskEntry = null, submittedQuestion = null, verifySource = null) => {
    if (this.chatHistoryUnavailable()) return
    const { onSubmitQuestion, maxCodeLength, plugin } = this.props
    const requestConfig = this._captureAiRequestConfig()
    const { context } = requestConfig
    // No key → say so FIRST. The current-file read used to run before this
    // check, so with no key AND nothing open the user got "Read current file
    // error" instead of being told to set the key.
    if (requestConfig.routeMode !== AI_ROUTE_MODE.AUTO && !requestConfig.apiKey && !isLocalAIProvider(requestConfig.aiModelVendor)) {
      onSubmitQuestion && onSubmitQuestion()
      this.handleState('reminder', 'Open TRON IDE AI Assistant settings and add an API key (not required for local Ollama).')
      return
    }
    let routedConfig
    try {
      routedConfig = this._resolveAiRoute(requestConfig, requestConfig.enableWorkspaceActions ? 'tools' : (requestConfig.enableStreaming ? 'streaming' : 'chat'))
    } catch (error) {
      this.setState({ activeKey: ['1'] })
      this.handleState('reminder', error?.message || 'AI routing is unavailable; no request was sent.')
      return
    }
    const capabilityIssue = modelRequestIssue(routedConfig, routedConfig.enableWorkspaceActions ? 'workspace' : 'chat')
    if (capabilityIssue) {
      this.setState({ activeKey: ['1'] })
      this.handleState('reminder', capabilityIssue)
      return
    }
    let code = ''
    if (context === 'currentFile') {
      try {
        const currentFileName = plugin?.config?.get('currentFile')
        assertPublicAIFile(currentFileName)
        code = await plugin?.app?.fileManager?.readFile(currentFileName)
        if (assertPublicAIFile(currentFileName, code)) await this._reviewAIFile(currentFileName, code, { current: true })
      } catch (e) {
        this.handleState('reminder', e?.message || 'Read current file error')
        return
      }
    }

    // Do not send a key captured before the file read to a destination selected
    // while that read was pending. The settings handlers also abort active
    // network requests; this check covers the pre-request async gap.
    if (requestConfig.revision !== this._aiRequestConfigRevision) {
      this.handleState('reminder', 'AI settings changed. Submit the request again.')
      return
    }

    onSubmitQuestion && onSubmitQuestion()
    // this.handleState('reminder', "");
    if (code && code?.length > maxCodeLength) {
      this.handleState('reminder', 'The source is too long. Select fewer files or shorten the code.')
      return
    } else {
      await this.handleState('reminder', '')
    }
    let _userContent = code ? code + ' ' + value : value

    // Tool-capable vendors share one Task Runtime and policy gate. Unsupported
    // vendors remain explicit chat-only choices in Settings; they never enter
    // plain chat while pretending Workspace Actions were executed.
    if (WORKSPACE_ACTION_VENDORS.includes(routedConfig.aiModelVendor) && routedConfig.enableWorkspaceActions) {
      // Pass the captured request snapshot. The workspace loop resolves the
      // route once more only when this snapshot has not been routed yet; this
      // keeps task-entry and ordinary chat calls on the same canonical path.
      return this.runWorkspaceToolChat(_userContent, taskEntry, { ...routedConfig, verifySource }, submittedQuestion, value)
    }

    let _messages = this.getSessionMessages()
    _messages.push({
      role: 'user',
      content: _userContent
    })
    const responseKey = this._nextChatKey()
    const { fetchStreamData } = createChatStream({
      setLoading: (loading) => {
        this.handleState('loading', loading)
      },
      setLoadingCompleted: (loadingCompleted) => {
        this.setState({ loadingCompleted })
        this.storageChatList(this.state.chatList)
      },
      setError: this.handleErrorMessage,
      setStreamData: (text, modal) => {
        this.setStreamData(text, responseKey, modal, routedConfig.enableStreaming)
      },
      setResponseNotice: noticeId => this._setResponseNotice(noticeId, responseKey, 'responseNoticeId', routedConfig.gptv),
      handleOffline: this.handleOffline
    })
    this._aiAbort = new AbortController()
    return fetchStreamData({
      apiKey: routedConfig.apiKey,
      userContent: _userContent,
      model: routedConfig.gptv,
      stream: routedConfig.enableStreaming,
      messages: _messages,
      aiModelVendor: routedConfig.aiModelVendor,
      endpointType: routedConfig.aiEndpointType,
      baseUrl: routedConfig.baseUrl,
      beforeProviderRequest: async () => {
        if (verifySource) await verifySource()
        await this._checkAIRequestBudget(8192)
        if (verifySource) await verifySource()
      },
      onProviderRequest: this._createProviderRequestObserver(routedConfig, 'chat'),
      signal: this._aiAbort.signal
    })
  }

  // Abort the in-flight AI request (Esc / Stop). Never throws; the request's
  // own AbortError handling resets loading and records a separate stopped notice.
  stopAi = () => {
    this._fileReviewEpoch = (this._fileReviewEpoch || 0) + 1
    const activeTool = this._activeAiToolContext?.toolName
    const cancelMethod = activeTool === 'deploy_contract'
      ? 'aiDeploy'
      : activeTool === 'write_contract'
        ? 'aiCallMethod'
        : activeTool === 'replay_recording'
          ? 'aiRunScenario'
          : null
    // Abort the engine queue entry as well as the model request. The udapp
    // transaction path observes the released currentRequest through its
    // cancellation state and stops before signing/broadcasting.
    if (cancelMethod && this.props.plugin && typeof this.props.plugin.cancel === 'function') {
      try { Promise.resolve(this.props.plugin.cancel('udapp', cancelMethod)).catch(() => {}) } catch (e) {}
    }
    if (this._aiAbort && !this._aiAbort.signal.aborted) {
      try { this._aiAbort.abort() } catch (e) { /* already settled */ }
    }
  }

  // A composing IME (Chinese pinyin etc.) owns ArrowUp/Down (candidate
  // navigation) and Enter (candidate confirm) until composition ends; acting
  // on those keys hijacks the IME mid-word. keyCode 229 covers engines that
  // fire keydown without isComposing set on the event.
  _isImeComposing = (e) =>
    !!(e?.nativeEvent?.isComposing || e?.keyCode === 229 || e?.nativeEvent?.keyCode === 229)

  onTextAreaPressEnter = (e) => {
    if (this._isImeComposing(e)) return
    const { value } = this.state
    if (!e.shiftKey) {
      e.preventDefault()
      if (!value.trim()) return
      if (this.state.activeKey?.length) this.collapseHandle()
      this.onSubmit(value)
    }
    gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'ai_question' })
  }

  // The underlying DOM <textarea> (antd v5 keeps it under resizableTextArea).
  _textAreaEl = () => this.textAreaRef?.resizableTextArea?.textArea || null

  _applyHistoryValue = (text) => {
    this.setState({ value: (text || '').slice(0, this.props.codeLimit || 20000) }, () => {
      const el = this._textAreaEl()
      if (el) { const end = el.value.length; try { el.focus(); el.setSelectionRange(end, end) } catch (e) {} }
    })
  }

  // Up/Down recall previously-sent questions (shell-style). Up only fires when
  // the caret is at the very start (so multi-line editing still moves the caret
  // normally); Down steps back toward the newest, then restores the in-progress
  // draft. `this._historyIdx` counts back from the newest (0 = last sent);
  // null = editing a fresh draft.
  onTextAreaKeyDown = (e) => {
    if (this._isImeComposing(e)) return
    const history = (this.state.myIssueList || []).map((q) => q && q.text).filter((t) => typeof t === 'string')
    if (!history.length) return
    const el = e.target
    const navigating = this._historyIdx != null
    // Up recalls older entries. Enter history mode only from the very start of
    // the input (so multi-line editing still moves the caret); once navigating,
    // keep stepping regardless of caret position.
    if (e.key === 'ArrowUp' && (navigating || (el.selectionStart === 0 && el.selectionEnd === 0))) {
      e.preventDefault()
      if (this._historyIdx == null) { this._historyDraft = this.state.value || ''; this._historyIdx = 0 } else if (this._historyIdx < history.length - 1) { this._historyIdx += 1 }
      this._applyHistoryValue(history[history.length - 1 - this._historyIdx])
    } else if (e.key === 'ArrowDown' && navigating) {
      e.preventDefault()
      if (this._historyIdx > 0) { this._historyIdx -= 1; this._applyHistoryValue(history[history.length - 1 - this._historyIdx]) } else { this._historyIdx = null; this._applyHistoryValue(this._historyDraft || '') }
    }
  }

  toReAnswer = () => {
    const { isExperience } = this.props
    const { myIssueList } = this.state
    const value = myIssueList[myIssueList.length - 1]?.text
    this.setState({
      canScrollBottom: true
    })
    if (!isExperience) {
      this.getChatGPTAnswer(value)
    } else {
      this.getCacheAnswer(value)
    }
  }

  fillValue = (value) => {
    this.textAreaRef.focus()
    this.setState({
      value
    })
  }

  getIsShowDownArrow = () => {
    if (this.exampleWrapperRef) {
      const { isShowDownArrow } = this.state
      const { clientHeight } = this.exampleWrapperRef
      let isShow = clientHeight > 36
      if (isShowDownArrow != isShow) {
        this.setState({
          isShowDownArrow: isShow
        })
      }
    }
  }

  hideModal = () => {
    this.setState({
      modal: null
    })
  }

  handleClearChatListHistory = () => {
    // Do not erase records that an active request is still updating. Deleting
    // history must not cancel approved work or let a late reply recreate it.
    if (this.state.loading || this.state.loadingCompleted || this.chatHistoryUnavailable()) return
    this.setState({
      modal: (
        <CommonModal
          footer
          showCloseIcon={false}
          className="modal-dialog-new modal-dialog-contract-analysis-record-clear"
          onCancel={() => this.hideModal()}
          onOk={this.clearChatHistory}
          title={<I18nText message={'Delete chat history'} />}
        >
          <div className='history-record-clear-content'>
            <div className="history-record-clear-icon">
              <IconComponent className='tron-icon tron-font-size-60px' icon="#icon-warning" />
            </div>
            <div className="history-record-clear-desc"><I18nText message={'Confirm to delete all chat and AI task records? Make sure you have saved all necessary data.'} /></div>
          </div>
        </CommonModal>
      )
    })
  }

  clearChatHistory = async () => {
    if (this.state.loading || this.state.loadingCompleted || this.chatHistoryUnavailable()) return
    this._clearingChatHistory = true
    this.setState({ modal: null, chatHistoryDeleting: true })
    try {
      // Agent Workspace is the chat-only durable mirror. Await initialization
      // and both stores' queues so a pending migration/write cannot restore a
      // deleted task. Project files and local aggregate metrics are untouched.
      const agentWorkspaceStore = await this._agentWorkspaceReady
      if (!agentWorkspaceStore || !this._aiTaskStore) throw new Error('Task history store unavailable')
      await this._aiTaskStore.clear()
      await agentWorkspaceStore.clear()
      await agentWorkspaceStore.createSession({ sessionId: this._agentWorkspaceSessionId, channel: 'chat' })
      await localforage.setItem('chatList', [])
      this._pendingAiTask = null
      this._activeAiTask = null
      this._activeAgentRunId = null
      this._aiTaskEvents = []
      this._aiToolEvidence.clear()
      this._historyIdx = null
      this._historyDraft = ''
      if (this._isMounted) this.setState({ chatList: [], aiTaskHistory: [], myIssueList: [], chatSaveFailed: false, reminder: '' })
      gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'clear_records' })
    } catch (error) {
      console.debug('[ai] chat history clear failed:', error)
      if (this._isMounted) this.setState({ reminder: 'Chat history could not be fully deleted. Try again.' })
    } finally {
      this._clearingChatHistory = false
      if (this._isMounted) this.setState({ chatHistoryDeleting: false })
    }
  }

  storageChatList = async (chatList = []) => {
    if (this.chatHistoryUnavailable()) return
    const indexedDB = window.indexedDB ||
                      window.mozIndexedDB ||
                      window.webkitIndexedDB ||
                      window.msIndexedDB ||
                      window.shimIndexedDB

    if (!indexedDB) {
      const chartListStr = JSON.stringify(chatList)
      let size = new Blob([chartListStr])?.size
      if (size > 2 * ONE_MEGA_BYTES) {
        this.setState({
          showToast: true
        })
        setTimeout(() => {
          this.setState({
            showToast: false
          })
        }, 3000)
      }
      while (size > 2 * ONE_MEGA_BYTES) {
        chatList.shift()
        if (chatList?.[0]?.type === '1') {
          chatList.shift()
        }
        size = new Blob([JSON.stringify(chatList)])?.size
      }
    }
    try {
      await localforage.setItem('chatList', chatList)
      if (this._isMounted) this.setState({ chatSaveFailed: false })
    } catch (_) {
      // Keep the in-memory conversation downloadable. A successful model
      // response does not imply that browser history was saved successfully.
      if (this._isMounted) this.setState({ chatSaveFailed: true })
    }
  }

  promisedSetState = (newState) => new Promise(resolve => this.setState(newState, resolve))

  handleState = async (state, value) => {
    // await this.promisedSetState({ [state]: value });
    this.setState({ [state]: value })
    const { chatList, gptv } = this.state
    const _chatList = cloneDeep(chatList)
    const filterList = _chatList.filter(item => (!item[state]))
    if (value) {
      await this.promisedSetState({
        chatList: [...filterList, { gptv, [state]: value }]
      })
    } else {
      await this.promisedSetState({ chatList: [...filterList] })
    }
  }

  setNewSession = () => {
    this._pendingAiTask = null
    this._aiToolEvidence.clear()
    const usage = this._aiBudget.reset()
    const { intl } = this.props
    const { chatList } = this.state
    const _chatList = cloneDeep(chatList)
    if (_chatList.length > 0 && _chatList[_chatList.length - 1].newSession != 1) {
      _chatList.push({
        chatKey: this._nextChatKey(),
        type: '-1',
        text: 'New Chat',
        newSession: '1'
      })
      this.setState({
        chatList: _chatList,
        aiUsage: usage,
        aiRoute: null
      }, () => this.storageChatList(this.state.chatList))
    }
  }

  resetAISessionBudget = () => {
    const usage = this._aiBudget.reset()
    if (this._isMounted) this.setState({ aiUsage: usage, reminder: 'AI session usage and budget counters were reset.' })
  }

  getSessionMessages = () => {
    const { chatList } = this.state
    const _chatList = cloneDeep(chatList)
    let _messages = []
    for (let i = _chatList.length - 1; i >= 0; i--) {
      if (_chatList[i].type == -1) break
      if (_chatList[i].isExperience || _chatList[i].loading || _chatList[i].reminder) continue
      _messages.push({
        role: _chatList[i].type == 0 ? 'user' : 'assistant',
        content: this._aiToolEvidence.message(_chatList[i].chatKey, _chatList[i].text)
      })
    }
    _messages.reverse()
    return _messages.slice(0, _messages.length - 1)
  }

  gptvHandle = (e) => {
    this._bumpAiRequestConfigRevision()
    this.setState({
      gptv: e, modelCapabilities: null
    })
  }

  baseUrlHandle = (e) => {
    this._bumpAiRequestConfigRevision()
    this.setState({
      baseUrl: e, modelCapabilities: null
    })
  }

  modelCapabilitiesHandle = (report) => {
    this._bumpAiRequestConfigRevision()
    this.setState({ modelCapabilities: report })
  }

  workspaceActionsHandle = (checked) => {
    this._bumpAiRequestConfigRevision()
    this.setState({ enableWorkspaceActions: !!checked })
  }

  localMetricsHandle = (checked) => {
    const enabled = writeLocalAITaskMetricsEnabled(!!checked)
    this.setState({ enableLocalMetrics: enabled })
    if (this._aiTaskMetrics) {
      this._aiTaskMetrics.setEnabled(enabled)
        .then((snapshot) => { if (this._isMounted) this.setState({ aiLocalMetrics: snapshot }) })
        .catch((error) => console.debug('[ai] local metrics preference failed:', error))
    }
  }

  clearLocalMetricsHandle = () => {
    if (!this._aiTaskMetrics) return
    this._aiTaskMetrics.clear()
      .then((snapshot) => { if (this._isMounted) this.setState({ aiLocalMetrics: snapshot }) })
      .catch((error) => console.debug('[ai] local metrics clear failed:', error))
  }

  // Workspace-relative FILE path (create/read): must name a file — non-empty,
  // no absolute paths, no '.'/'..' escapes.
  _safeWorkspacePath = (p) => {
    const raw = String(p || '').trim()
    // BrowserFS permits a literal colon in a filename. Native paths must not
    // be rebound after FileManager strips one or more provider prefixes.
    const browserColon = this.state?.reviewMode?.provider === 'browser' && /^[a-z]:[^/\\]/i.test(raw) && !raw.includes('\\')
    if (!browserColon && /^\/*(?:(?:localhost|browser)\/*)*[a-z]:|^\/\/|\\/i.test(raw)) throw new Error('Use a workspace-relative path without drive letters or backslashes.')
    const path = String(p || '').trim().replace(/^\/+/, '')
    if (!path || path.length > 300) throw new Error('Invalid path')
    if (path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new Error('Path may not contain empty, "." or ".." segments')
    }
    return path
  }

  // Session undo stack for AI file writes (create/overwrite/edit/delete/rename).
  // Each entry records how to reverse one change; undo_last_change pops it. Kept
  // in-memory (dies with the panel), bounded so a long session can't grow it
  // unbounded.
  _pushUndo = (entry) => {
    if (!entry || !entry.workspace) return false
    if (!this._aiUndoStack) this._aiUndoStack = []
    this._aiUndoStack.push(entry)
    if (this._aiUndoStack.length > 50) this._aiUndoStack.shift()
    return true
  }

  // Current workspace name. Undo entries carry it because their paths are
  // workspace-RELATIVE: after a switch_workspace the same path addresses a
  // different project's files, so an unscoped undo would delete/recreate files
  // in the wrong workspace.
  _wsName = async () => {
    try { const c = await this.props.plugin.call('filePanel', 'getCurrentWorkspace'); return (c && c.name) || '' } catch (e) { return '' }
  }

  _taskWorkspaceNotice = (task, workspace) => task.workspace && task.workspace === workspace
    ? null
    : uiMessage('Switch back to workspace "{workspace}" to continue this task, or choose New chat to start here. No action was performed.', { workspace: task.workspace || '(unknown)' })

  // Bind a Git confirmation to the actual repository and branch that the user
  // reviewed. An unborn repository may not resolve currentBranch yet; its
  // empty branch identity is still valid as long as the workspace is stable.
  _gitConfirmationContext = async () => {
    let workspace = ''
    try { workspace = await this.props.plugin.call('dGitProvider', 'workspaceIdentity') } catch (e) { workspace = '' }
    if (!workspace) return null
    let branch = ''
    try {
      const current = await this.props.plugin.call('dGitProvider', 'currentbranch', {})
      branch = (current && current.name) || (typeof current === 'string' ? current : '')
    } catch (e) { branch = '' }
    let remotes = []
    try { remotes = await this.props.plugin.call('dGitProvider', 'listRemotes') || [] } catch (e) { remotes = [] }
    const remote = remotes.find((entry) => entry && entry.remote === 'origin') || remotes[0]
    return {
      workspace,
      branch,
      remote: remote && remote.remote && remote.url
        ? { name: remote.remote, url: String(remote.url) }
        : null
    }
  }

  _gitConfirmationScopeError = async (expected) => {
    const current = await this._gitConfirmationContext()
    if (!expected || !current) return 'Could not re-check the Git workspace after confirmation. Nothing was changed.'
    const expectedRemote = expected.remote || null
    const currentRemote = current.remote || null
    const sameRemote = expectedRemote === null && currentRemote === null
      ? true
      : expectedRemote !== null && currentRemote !== null && expectedRemote.name === currentRemote.name && expectedRemote.url === currentRemote.url
    if (expected.workspace !== current.workspace || expected.branch !== current.branch || !sameRemote) {
      return 'The Git workspace, branch, or remote changed while confirmation was open. Nothing was changed.'
    }
    return ''
  }

  _withGitConfirmationContext = (cmd, context) => ({
    ...cmd,
    expectedWorkspace: context.workspace,
    expectedBranch: context.branch
  })

  _withGitRemoteConfirmationContext = (cmd, context) => ({
    ...this._withGitConfirmationContext(cmd, context),
    expectedRemote: context.remote
  })

  _gitAuthor = () => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('tronide.git.author') || '{}')
      const name = typeof saved.name === 'string' ? saved.name.trim() : ''
      const email = typeof saved.email === 'string' ? saved.email.trim() : ''
      if (name && email && name.length <= 100 && email.length <= 200 &&
        !/[\r\n\0]/.test(name) && !/[\r\n\0]/.test(email) && /^[^\s@]+@[^\s@]+$/.test(email)) {
        return { name, email }
      }
    } catch (e) { /* use the connected GitHub identity below */ }
    try {
      const login = this.props.plugin.config && this.props.plugin.config.get && this.props.plugin.config.get('settings/github-user-name')
      if (login) return { name: String(login), email: `${login}@users.noreply.github.com` }
    } catch (e) { /* no configured identity */ }
    return null
  }

  _isGeneratedGitPath = (path) => require('../../../../../apps/remix-ide/src/lib/git-review').isGeneratedGitPath(path)

  // Capture the exact index/worktree status used to explain a pending commit.
  // A commit confirmation is not just approval of a message: it is approval of
  // this staged scope. Re-read the matrix after the modal closes and abort if
  // any staged or unstaged row changed while the user was deciding.
  _gitStagedSnapshot = async (plugin) => {
    await plugin.call('fileManager', 'saveCurrentFileChecked')
    const status = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' })
    const rows = (status || [])
      .filter((row) => row && row[0] && (row[1] !== row[2] || row[1] !== row[3] || row[2] !== row[3]))
      .map((row) => [row[0], row[1], row[2], row[3]])
      .sort((a, b) => a[0].localeCompare(b[0]))
    const staged = rows.filter((row) => row[3] !== row[1])
    return {
      paths: staged.map((row) => row[0]),
      fingerprint: JSON.stringify(rows)
    }
  }

  // A confirmation applies only to the workspace in which its preview and undo
  // snapshot were created. Re-check immediately before mutation: workspace
  // switches can happen while a modal is open (user action, restore, plugin
  // event), and relative paths must never drift into another project.
  _workspaceScopeError = async (expected) => {
    const current = await this._wsName()
    if (!current) return 'The current workspace could not be re-checked after confirmation — nothing was changed.'
    if (current !== expected) return `The workspace changed from "${expected}" to "${current}" while confirmation was open — nothing was changed.`
    return ''
  }

  _captureFileMutationContext = async (plugin, path = '/') => {
    try { return await plugin.call('fileManager', 'captureWorkspaceMutationContext', path) } catch (e) { return null }
  }

  _fileMutationScopeError = async (plugin, expected, path = '/') => {
    const current = await this._captureFileMutationContext(plugin, path)
    if (!expected || !current) return 'Could not re-check the workspace version after confirmation — nothing was changed.'
    if (expected.workspace !== current.workspace || expected.generation !== current.generation) {
      return 'The workspace or Git branch changed while confirmation was open — nothing was changed.'
    }
    return ''
  }

  _getAiWriteLock = () => {
    if (this._aiWriteLock) return this._aiWriteLock
    let storage = null
    try { storage = window.localStorage } catch (e) { storage = null }
    this._aiWriteLock = new AITaskWriteLock({ storage })
    this._aiWriteLock.recoverExpired()
    return this._aiWriteLock
  }

  _captureAiWriteContext = async (policy, input = {}) => {
    const workspace = await this._wsName()
    if (!workspace) return { ok: false, reason: 'The current workspace could not be identified; the side effect was blocked.' }
    let branch = null
    try {
      const current = await this.props.plugin.call('dGitProvider', 'currentbranch', {})
      branch = (current && current.name) || (typeof current === 'string' ? current : null)
    } catch (e) { branch = null }
    const context = { workspace, branch, provider: null, networkId: null, account: null }
    if (policy?.riskLevel === 'R3') {
      let environment
      try { environment = await this.props.plugin.call('udapp', 'aiGetEnvironment') } catch (e) { environment = null }
      if (!environment?.network?.known || environment.network.stale) {
        return { ok: false, reason: 'The exact chain environment is unknown or stale; the chain write was blocked.' }
      }
      if (environment.provider === 'injected' && environment.walletState !== 'connected') {
        return { ok: false, reason: `Injected wallet state is ${environment.walletState}; the chain write was blocked.` }
      }
      context.provider = environment.provider
      context.networkId = environment.network.id
      context.account = input.from ? String(input.from).trim() : (environment.selectedAccount || null)
      if (!context.account) return { ok: false, reason: 'No chain account is selected; the chain write was blocked.' }
    }
    return { ok: true, context }
  }

  // Decode a git blob (Uint8Array from readBlob) to text.
  _decodeBlob = (blob) => {
    if (blob == null) return ''
    try { return new TextDecoder('utf-8', { fatal: false }).decode(blob) } catch (e) { return String(blob) }
  }

  // A file is "binary" for diff purposes if it holds a NUL byte in its head.
  _looksBinary = (text) => typeof text === 'string' && text.slice(0, 8000).indexOf(String.fromCharCode(0)) !== -1

  // Self-contained line-level unified diff (LCS backtrace) — no jsdiff
  // dependency. Not Myers-optimal, but correct and plenty for the model to read
  // a change. Returns { text, added, removed }: `text` collapses unchanged runs
  // outside a `ctx`-line window and caps render at `maxLines`, while `added` /
  // `removed` are the TRUE change-line counts (computed before truncation, so
  // the count never undercounts a big diff). For a file too large to diff in
  // O(n*m), returns added/removed = null (the caller decides how to summarize).
  _unifiedDiff = (path, oldText, newText, ctx = 3, maxLines = 300) => {
    const a = oldText ? oldText.split('\n') : []
    const b = newText ? newText.split('\n') : []
    const n = a.length
    const m = b.length
    if (n === 0 && m === 0) return { text: '(no textual content)', added: 0, removed: 0 }
    // One-sided change (file created or emptied/deleted): render directly. The
    // LCS table is pointless here — and the n*m guard below passes at n*0=0
    // while the dp would still allocate n+1 rows (hundreds of MB for a huge
    // deleted file).
    if (n === 0 || m === 0) {
      const src = n === 0 ? b : a
      const sign = n === 0 ? '+' : '-'
      const lines = src.slice(0, maxLines).map((l) => sign + l)
      if (src.length > maxLines) lines.push(`  ⋯ (diff truncated at ${maxLines} lines)`)
      return { text: lines.join('\n') || '(no line changes)', added: n === 0 ? m : 0, removed: n === 0 ? 0 : n }
    }
    // n+m also bounds the dp: with a tiny-but-nonzero m the product stays under
    // the cap while the row COUNT (n+1 typed arrays + ops/keep) explodes.
    if (n * m > 4000000 || n + m > 100000) return { text: `(file too large to diff line-by-line: ${n} → ${m} lines)`, added: null, removed: null }
    // LCS length table, filled from the end so backtrace runs forward.
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
      }
    }
    const ops = [] // ['+'|'-'|' ', text]
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (a[i] === b[j]) { ops.push([' ', a[i]]); i++; j++ } else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['-', a[i]]); i++ } else { ops.push(['+', b[j]]); j++ }
    }
    while (i < n) ops.push(['-', a[i++]])
    while (j < m) ops.push(['+', b[j++]])
    // True change counts, taken from ALL ops before any render truncation.
    let added = 0
    let removed = 0
    for (const o of ops) { if (o[0] === '+') added++; else if (o[0] === '-') removed++ }
    // Keep only lines within `ctx` of a change; collapse the rest.
    const keep = ops.map((o) => o[0] !== ' ')
    for (let k = 0; k < ops.length; k++) {
      if (ops[k][0] !== ' ') { for (let d = -ctx; d <= ctx; d++) { if (k + d >= 0 && k + d < ops.length) keep[k + d] = true } }
    }
    const lines = []
    let skipped = 0
    let truncated = false
    for (let k = 0; k < ops.length; k++) {
      if (lines.length >= maxLines) { truncated = true; break }
      if (keep[k]) {
        if (skipped) { lines.push(`  ⋯ (${skipped} unchanged line${skipped > 1 ? 's' : ''})`); skipped = 0 }
        lines.push(ops[k][0] + (ops[k][0] === ' ' ? ' ' : '') + ops[k][1])
      } else { skipped++ }
    }
    if (skipped && !truncated) lines.push(`  ⋯ (${skipped} unchanged line${skipped > 1 ? 's' : ''})`)
    if (truncated) lines.push(`  ⋯ (diff truncated at ${maxLines} lines)`)
    return { text: lines.join('\n') || '(no line changes)', added, removed }
  }

  // Summarize an EVM structLogs trace for the model: gas, storage writes
  // (SSTORE slot=value from the op's stack) and reads (SLOAD), and — when the
  // run reverted — the decoded reason (require string / Panic code) read out of
  // the REVERT op's memory. Pure trace parsing, no ABI needed.
  _summarizeTrace = (steps, trace) => {
    if (!Array.isArray(steps) || !steps.length) return 'trace has no steps.'
    const top = (st) => (Array.isArray(st) && st.length ? st[st.length - 1] : undefined)
    const nth = (st, n) => (Array.isArray(st) && st.length > n ? st[st.length - 1 - n] : undefined)
    const hexTrim = (h) => { const s = String(h || '').replace(/^0x/, '').replace(/^0+/, ''); return '0x' + (s || '0') }
    const writes = []
    let sloads = 0
    let revertStep = null
    for (const s of steps) {
      if (!s || !s.op) continue
      if (s.op === 'SSTORE') { writes.push({ slot: hexTrim(top(s.stack)), value: hexTrim(nth(s.stack, 1)) }) } else if (s.op === 'SLOAD') { sloads++ } else if (s.op === 'REVERT' && !revertStep) { revertStep = s }
    }
    const reverted = !!revertStep || steps.some((s) => s && s.error) || (steps[steps.length - 1] && /REVERT|INVALID/.test(steps[steps.length - 1].op || ''))
    const gas = (trace && (trace.gas || trace.gasUsed)) || undefined
    const parts = [`${steps.length} trace step(s)${gas ? `, gas ${gas}` : ''}`]
    if (writes.length) {
      const shown = writes.slice(0, 6).map((w) => `${w.slot}=${w.value}`).join(', ')
      parts.push(`storage writes (${writes.length}): ${shown}${writes.length > 6 ? ', …' : ''}`)
    }
    if (sloads) parts.push(`storage reads: ${sloads}`)
    if (reverted) {
      const reason = this._decodeRevertFromTrace(revertStep)
      parts.push(`execution REVERTED${reason ? `: ${reason}` : ''}`)
    } else {
      const last = steps[steps.length - 1]
      parts.push(`completed (last op ${last && last.op ? last.op : 'n/a'})`)
    }
    return parts.join('; ') + '.'
  }

  // Read the revert data out of a REVERT step's memory (stack: [offset, len])
  // and decode Error(string) / Panic(uint256) — the ABI-independent cases.
  _decodeRevertFromTrace = (revertStep) => {
    try {
      if (!revertStep || !Array.isArray(revertStep.stack) || !revertStep.memory) return null
      const st = revertStep.stack
      const offset = parseInt(String(st[st.length - 1]).replace(/^0x/, ''), 16)
      const length = parseInt(String(st[st.length - 2]).replace(/^0x/, ''), 16)
      if (!Number.isFinite(offset) || !Number.isFinite(length) || length <= 0 || length > 4096) return null
      // memory is an array of 32-byte hex words (or one hex string); flatten.
      const memHex = (Array.isArray(revertStep.memory) ? revertStep.memory.join('') : String(revertStep.memory)).replace(/0x/g, '')
      const data = memHex.slice(offset * 2, (offset + length) * 2)
      if (data.length < 8) return null
      const selector = data.slice(0, 8)
      if (selector === '08c379a0') {
        // Error(string): [0x20 offset][len][utf8 bytes]
        const strLen = parseInt(data.slice(8 + 64, 8 + 128), 16)
        if (!Number.isFinite(strLen) || strLen <= 0 || strLen > 2048) return 'reverted (unreadable reason)'
        const strHex = data.slice(8 + 128, 8 + 128 + strLen * 2)
        let out = ''
        for (let i = 0; i < strHex.length; i += 2) out += String.fromCharCode(parseInt(strHex.slice(i, i + 2), 16))
        try { out = decodeURIComponent(escape(out)) } catch (e) { /* keep raw */ }
        return `reverted: ${out}`
      }
      if (selector === '4e487b71') {
        const code = parseInt(data.slice(8, 8 + 64), 16)
        return `Panic(0x${(code || 0).toString(16)})`
      }
      // an unknown 4-byte selector is a custom error we can't name without the ABI
      return `reverted with custom error (selector 0x${selector})`
    } catch (e) { return null }
  }

  // Walk the workspace and collect .sol file paths (capped, best-effort). Used
  // to turn a "file not found" compile into an actionable message that lists
  // the real contracts, so the model fixes the path without a list_files round.
  _collectSolFiles = async (plugin, dir = '/', out = [], depth = 0) => {
    if (out.length >= 60 || depth > 6) return out
    let entries = {}
    try { entries = await plugin.call('fileManager', 'readdir', dir) || {} } catch (e) { return out }
    for (const key of Object.keys(entries)) {
      if (out.length >= 60) break
      const isDir = entries[key] && entries[key].isDirectory
      if (isDir) {
        if (/(^|\/)(\.deps|\.git|node_modules)$/.test(key)) continue
        await this._collectSolFiles(plugin, key, out, depth + 1)
      } else if (/\.sol$/i.test(key)) {
        out.push(key)
      }
    }
    return out
  }

  // Workspace-relative DIRECTORY path (list): like above but the root IS valid —
  // '', '.', '/' and trailing slashes all mean the workspace root, which
  // fileManager.readdir addresses as '/'. Models routinely pass '.'; rejecting
  // it made "list the workspace" fail and look like an empty workspace.
  _safeWorkspaceDir = (p) => {
    const inputPath = String(p || '').trim()
    // BrowserFS permits a literal colon in a filename. Native paths must not
    // be rebound after FileManager strips one or more provider prefixes.
    const browserColon = this.state?.reviewMode?.provider === 'browser' && /^[a-z]:[^/\\]/i.test(inputPath) && !inputPath.includes('\\')
    if (!browserColon && /^\/*(?:(?:localhost|browser)\/*)*[a-z]:|^\/\/|\\/i.test(inputPath)) throw new Error('Use a workspace-relative path without drive letters or backslashes.')
    const raw = String(p || '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
    if (raw === '' || raw === '.') return '/'
    if (raw.length > 300) throw new Error('Invalid path')
    if (raw.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new Error('Path may not contain empty, "." or ".." segments')
    }
    return raw
  }

  // A "requires different compiler version" ParserError while the IDE is on the
  // bundled fallback (0.8.6) means the pragma-matching compiler couldn't be
  // downloaded — an ENVIRONMENT issue, not a code bug. Tell the model so it
  // stops rewriting the contract to chase a version it can't satisfy offline.
  _compilerEnvNote = (text) => {
    if (!/requires different compiler version/i.test(String(text || ''))) return ''
    // Only when the mismatch happened on the BUNDLED fallback compiler — the
    // version is matched from the shared constant, not hardcoded: the note was
    // dead code while it said 0.8.6 and the bundled binary was really 0.8.20.
    const builtinRe = new RegExp('current compiler is ' + BUILTIN_SOLC_VERSION.replace(/\./g, '\\.'), 'i')
    if (!builtinRe.test(String(text || ''))) return ''
    return '\n\nNOTE (environment, not a code error): the active compiler is the bundled fallback ' + BUILTIN_SOLC_VERSION + ', ' +
      'because the version this contract needs could not be downloaded (offline/blocked network — the same ' +
      'reason external @openzeppelin imports may fail here). The code is likely fine; it will compile once the ' +
      'required compiler version can be loaded (a networked environment, or manually picking a cached version ' +
      'in the Solidity Compiler dropdown). Do NOT keep rewriting the contract to work around this — tell the user ' +
      'it is an environment/network limitation.'
  }

  // Release versions from the Tron solc list (newest first), fetched once per
  // panel life. Returns null when the list is unreachable (offline) — callers
  // must treat that as "cannot validate", not "invalid".
  _knownSolcVersions = async () => {
    if (this._solcVersionsCache !== undefined) return this._solcVersionsCache
    try {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 8000)
      const res = await fetch(TRON_SOLC_LIST_URL, { signal: ctl.signal })
      clearTimeout(t)
      const data = await res.json()
      const versions = (data && Array.isArray(data.builds) ? data.builds : [])
        .map((b) => b && b.version)
        .filter((v) => typeof v === 'string')
      this._solcVersionsCache = versions.reverse() // list.json is oldest-first
    } catch (e) {
      this._solcVersionsCache = null
    }
    return this._solcVersionsCache
  }

  // Sleep that also returns early when the AI request is aborted, so a poll
  // loop reacts to Esc within a tick instead of after the full interval.
  _sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    if (signal) {
      const onAbort = () => { clearTimeout(t); try { signal.removeEventListener('abort', onAbort) } catch (e) {} resolve() }
      if (signal.aborted) { clearTimeout(t); resolve() } else signal.addEventListener('abort', onAbort)
    }
  })

  // Bring a plugin's side panel to the front so an AI action is VISIBLE to the
  // user (and, for the compiler, so the plugin is actually loaded before we
  // drive it): activate it if it isn't yet, then select its icon. Best-effort —
  // a reveal failure must never block the tool it accompanies.
  _revealPlugin = async (name, { strict = false } = {}) => {
    const { plugin } = this.props
    try {
      if (plugin.appManager && !(await plugin.appManager.isActive(name))) {
        await plugin.appManager.activatePlugin(name)
      }
      // A tool may activate its plugin, but must not hide its own running AI
      // panel in the one-panel compact layout (which clears credentials).
      if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1023px)').matches) return
      await plugin.call('menuicons', 'select', name)
    } catch (e) {
      if (strict) throw e
      console.debug('[ai] reveal plugin failed:', name, e)
    }
  }

  // Shared user-confirmation gate for any WRITE/mutating tool (create_file,
  // git commit/branch, deploy, state-changing calls). Returns true if the user
  // approved. `_toolConfirmOpen` masks the global Esc-abort while the modal is
  // up (see _onEscStop) so one Escape rejects the action without also killing
  // the whole request.
  // Fund-risk label for a deploy/write confirm modal. FAIL-SAFE: only the
  // in-browser VM is "no real funds"; injected prompts the wallet, and any
  // other/unknown environment (an external web3 node on a live network, or an
  // undetermined env when nothing is compiled) MUST warn about real funds — an
  // external node signs directly, so this modal is the only gate.
  _aiEnvLabel = (env) => {
    if (env === 'vm') return uiMessage('JavaScript VM (Tron) — local, no real funds.')
    if (env === 'injected') return uiMessage('Injected wallet — this will prompt your wallet to sign and may spend real funds.')
    return uiMessage('Live network — this broadcasts a real transaction and may spend real funds.')
  }

  _loadApprovalDialog = () => import(/* webpackChunkName: "ai-approval" */ './approval-dialog')

  _prepareAIEditorDisclosure = async (source) => (await import(/* webpackChunkName: "ai-file-review" */ '../../services/aiEditorDisclosure.js')).prepareAIEditorDisclosure(this, source)

  _captureAISourceDisclosure = async (path, requireTarget = false) => (await import(/* webpackChunkName: "ai-file-review" */ '../../services/aiSourceDisclosure.js')).captureAISourceDisclosure(this, path, requireTarget)

  _reviewAIFile = async (path, content, options) => {
    const binding = await captureAIFileReview(this, path)
    return (await import(/* webpackChunkName: "ai-file-review" */ '../../services/aiFileReview.js')).reviewAIFile(this, binding, content, options)
  }

  _confirmToolAction = async (options) => {
    const toolContext = this._activeAiToolContext
    const signal = toolContext?.signal
    if (signal?.aborted) return false
    const resumeExecutionTimer = toolContext?.pauseForApproval?.()
    let removeAbortListener = () => {}
    let dialog
    try {
      const cancelled = new Promise(resolve => {
        if (!signal) return
        const onAbort = () => resolve(null)
        signal.addEventListener('abort', onAbort, { once: true })
        removeAbortListener = () => signal.removeEventListener('abort', onAbort)
      })
      dialog = await Promise.race([this._loadApprovalDialog(), cancelled])
    } catch (error) {
      resumeExecutionTimer?.(false)
      throw error
    } finally { removeAbortListener() }
    if (!dialog || signal?.aborted) { resumeExecutionTimer?.(false); return false }
    this._toolConfirmOpen = true
    try { return await dialog.confirmAIAction.call(this, options, toolContext, resumeExecutionTimer) } catch (error) { this._toolConfirmOpen = false; resumeExecutionTimer?.(false); throw error }
  }

  _openApprovedFile = async (plugin, path, options) => {
    const chatInput = this._textAreaEl() || this.textAreaRef
    const trigger = this._aiApprovalFocus?.trigger
    const focusTarget = (trigger && trigger !== globalThis.document?.body && trigger.isConnected !== false && !trigger.disabled) ? trigger : chatInput
    try { await plugin.call('fileManager', 'open', path, { focus: false }) } catch (e) { if (options?.throwOnError) throw e /* opening is best-effort */ }
    // Opening the approved file calls Ace's editor.focus() synchronously, both
    // during the modal's exit animation (~40–250 ms) and after afterClose under
    // CPU throttling. Return focus immediately so Enter or follow-up typing
    // never writes into the opened file. Never steal focus from a newer dialog.
    const activeAfter = globalThis.document?.activeElement
    if (activeAfter && activeAfter !== focusTarget &&
      activeAfter.closest?.('.ace_editor, .ace_text-input') &&
      !activeAfter.closest?.('[role="dialog"], .ant-modal-wrap, #modal-dialog')) {
      focusTarget?.focus?.({ preventScroll: true })
      if (globalThis.document?.activeElement?.closest?.('.ace_editor, .ace_text-input')) {
        globalThis.document.activeElement.blur?.()
      }
    }
  }

  _confirmMainnetChainWrite = async (options) => {
    if (options.preflight?.environment?.network?.id !== 'main') return true
    const dialog = await this._loadApprovalDialog()
    return dialog.confirmMainnetChainWrite.call(this, options)
  }

  // Dependency loading has no side effect and precedes the Runtime/write lock.
  // Stop must cancel it promptly without turning an unstarted write uncertain.
  _prepareMcpTool = async (name, signal) => {
    if (!['list_mcp_connections', 'inspect_mcp_connection', 'call_mcp_readonly', 'add_mcp_connection', 'remove_mcp_connection'].includes(name) || this._mcpConnectionManager) return false
    const stopped = () => Object.assign(new Error('MCP loading was stopped.'), { name: 'AbortError' })
    if (signal?.aborted) throw stopped()
    let removeAbortListener = () => {}
    try {
      const cancelled = new Promise((resolve, reject) => {
        if (!signal) return
        const onAbort = () => reject(stopped())
        signal.addEventListener('abort', onAbort, { once: true })
        removeAbortListener = () => signal.removeEventListener('abort', onAbort)
      })
      const { MCPConnectionManager } = await Promise.race([import(/* webpackChunkName: "ai-mcp" */ '../../services/ai-mcp-connection-manager.js'), cancelled])
      if (signal?.aborted) throw stopped()
      this._mcpConnectionManager ||= new MCPConnectionManager()
      return true
    } finally { removeAbortListener() }
  }

  // Executes one AI-requested workspace tool. Reads are direct; every WRITE is
  // gated behind an explicit user confirmation that shows path + content, so
  // the model (or a prompt-injected instruction) can never touch the workspace
  // silently. Runs over the plugin bus — the key never leaves the panel.
  executeAiTool = async (name, input = {}, executionContext = {}) => {
    await this._prepareMcpTool(name, executionContext.signal)
    const previousContext = this._activeAiToolContext
    const policy = executionContext.policy || getAIToolPolicy(name)
    const taskId = executionContext.taskId || `standalone-${Date.now()}`
    const standalone = !executionContext.taskId
    let dappWriteScope
    this._activeAiToolContext = { ...executionContext, taskId, toolName: name, policy }
    this._toolApprovalRejected = false
    try {
      // Review mode is an independent safety boundary from per-tool approval.
      // Check it before acquiring a write lock or opening an approval modal so
      // an AI/plugin write cannot appear to be approved and then fail halfway.
      // The mode-toggle tool is the one deliberate escape hatch, because it
      // must be possible to leave Review mode through the assistant itself.
      if (policy.riskLevel !== 'R0' && name !== 'set_review_mode') {
        let reviewMode
        try { reviewMode = await this.props.plugin?.call('fileManager', 'getReviewMode') } catch (error) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Could not verify Review mode before a write; no side effect was attempted.', retryable: false, userAction: 'Check the file manager and retry after reading get_review_mode.' })
        }
        if (reviewMode?.enabled === true) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.REVIEW_MODE, summary: `Review mode is enabled; ${name} was blocked before approval or execution.`, retryable: false, userAction: 'Inspect the workspace in read-only mode, or explicitly disable Review mode before requesting a write.' })
        }
      }
      if (policy.riskLevel !== 'R0') {
        const captured = await this._captureAiWriteContext(policy, input)
        if (!captured.ok) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: captured.reason, retryable: false, userAction: 'Restore a stable workspace, branch, network, and account before approving the write again.' })
        }
        const acquired = this._getAiWriteLock().acquire({ taskId, stepId: executionContext.stepId, toolName: name, context: captured.context })
        if (!acquired.ok) {
          return createToolErrorResult({
            code: acquired.code === 'STATE_CHANGED' ? AI_TOOL_ERROR_CODE.STATE_CHANGED : AI_TOOL_ERROR_CODE.NOT_READY,
            summary: acquired.reason,
            retryable: false,
            userAction: acquired.code === 'LOCKED'
              ? 'Wait for the owning task to finish or for its displayed lease to expire; read-only tools remain available.'
              : 'Review the current context and start a new approval from the updated state.'
          })
        }
        this._activeAiToolContext = { ...this._activeAiToolContext, writeContext: captured.context }
        if (executionContext.taskId) this._recordAiTaskEvent({ type: 'task.write_lock_acquired', taskId, stepId: executionContext.stepId, toolName: name, status: AI_TASK_STATUS.RUNNING, riskLevel: policy.riskLevel, sideEffect: policy.sideEffect, at: Date.now() })
      }
      if (executionContext.signal?.aborted) {
        const aborted = new Error('Tool execution was stopped before the side effect started.')
        aborted.name = 'AbortError'
        throw aborted
      }
      if (name === 'generate_dapp_project') {
        dappWriteScope = createDappWriteScope(executionContext.signal)
        this._activeAiToolContext = { ...this._activeAiToolContext, dappCancellationId: dappWriteScope.id }
      }
      let raw
      try { raw = await this._executeAiTool(name, input) } catch (error) {
        if (!this._toolApprovalRejected) throw error
      }
      if (this._toolApprovalRejected) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.USER_REJECTED,
          summary: `User rejected ${name}; nothing else will be attempted automatically.`,
          retryable: false,
          userAction: 'Change the request or approve a new preview explicitly if you want to continue.'
        })
      }
      const result = canonicalizeAIToolExecutionResult(name, raw)
      // The first commit in an unborn repository materializes its default
      // branch, so git_commit can change the lock identity even though later
      // commits normally do not. Rebind after every successful commit; the
      // same CAS rule used by explicit branch/workspace tools remains safe.
      const contextChangingTools = new Set(['create_workspace', 'switch_workspace', 'git_commit', 'git_create_branch', 'git_checkout', 'git_pull', 'git_clone'])
      if (result.ok && policy.riskLevel !== 'R0' && contextChangingTools.has(name)) {
        const reboundContext = await this._captureAiWriteContext(policy, input)
        const rebound = reboundContext.ok
          ? this._getAiWriteLock().rebind({ taskId, stepId: executionContext.stepId, toolName: name, context: reboundContext.context })
          : { ok: false, reason: reboundContext.reason }
        if (!rebound.ok) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.STATE_CHANGED,
            summary: rebound.reason || 'The write lock could not follow the approved context change.',
            retryable: false,
            userAction: 'Inspect the active workspace and branch before starting another write.',
            uncertainty: 'The approved workspace or branch change may already have completed.'
          })
        }
      }
      return result
    } finally {
      dappWriteScope?.dispose()
      if (standalone && policy.riskLevel !== 'R0') this._getAiWriteLock().release(taskId)
      this._activeAiToolContext = previousContext
    }
  }

  _executeAiTool = async (name, input = {}) => {
    const { plugin } = this.props
    if (!plugin) throw new Error('IDE bridge unavailable')
    if (name === 'search_tron_docs') {
      const { searchTronDocs } = await import(/* webpackChunkName: "ai-tron-docs" */ '../../services/aiTronDocs')
      return searchTronDocs(input)
    }
    if (name === 'read_current_file') {
      // getCurrentFile throws when no file is selected (e.g. the Home tab).
      let cur = ''
      try { cur = await plugin.call('fileManager', 'getCurrentFile') } catch (e) { cur = '' }
      if (!cur) return 'No file is open in the editor right now.'
      assertPublicAIFile(cur)
      const content = String((await plugin.call('fileManager', 'readFile', cur)) ?? '')
      if (assertPublicAIFile(cur, content)) await this._reviewAIFile(cur, content, { current: true })
      const shown = content.slice(0, 20000)
      return createToolSuccessResult({
        summary: JSON.stringify({
          path: cur,
          content: shown,
          ...(shown.length < content.length ? {
            truncated: true,
            totalChars: content.length,
            totalLines: content.split('\n').length,
            // The last delivered line may be partial; repeat it when paging.
            nextRead: { tool: 'read_file', path: cur, offset: shown.split('\n').length, limit: 400 }
          } : {})
        })
      })
    }
    if (name === 'list_open_files') {
      let cur = ''
      try { cur = await plugin.call('fileManager', 'getCurrentFile') } catch (e) { cur = '' }
      let opened = {}
      try { opened = await plugin.call('fileManager', 'getOpenedFiles') || {} } catch (e) { opened = {} }
      const open = Object.keys(opened)
      if (!open.length && !cur) return 'No files are open in the editor.'
      const visible = open.length ? open : (cur ? [cur] : [])
      const onlySource = visible.length === 1 && /\.(?:sol|js|ts|tsx|jsx|vy)$/i.test(visible[0]) ? visible[0] : null
      return createToolSuccessResult({ summary: JSON.stringify({ active: cur || null, selected: cur || onlySource, open: visible }) })
    }
    if (name === 'list_workspaces') {
      let ws = []
      try { ws = await plugin.call('filePanel', 'getWorkspaces') || [] } catch (e) { ws = [] }
      const names = ws.map((w) => (w && (w.name || w)) || '').filter(Boolean)
      let current = ''
      try { const c = await plugin.call('filePanel', 'getCurrentWorkspace'); current = (c && c.name) || '' } catch (e) { current = '' }
      let templates = []
      try { templates = await plugin.call('filePanel', 'getWorkspaceTemplates') || [] } catch (e) { templates = [] }
      const wsLine = names.length ? names.map((n) => (n === current ? `${n} (current)` : n)).join(', ') : '(none)'
      const tLine = templates.length ? `\nTemplates for create_workspace: ${templates.map((t) => `${t.id} — ${t.name}`).join('; ')}` : ''
      return createToolSuccessResult({ summary: `Workspaces: ${wsLine}.${tLine}` })
    }
    if (name === 'create_workspace') {
      const wsName = String(input.name || '').trim()
      if (!wsName) return 'Provide a name for the new workspace.'
      await this._revealPlugin('filePanel')
      const template = input.template ? String(input.template).trim() : ''
      const seed = template || (input.empty !== true)
      // Creating a workspace writes files and switches to it — confirm.
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to create workspace "{value0}"', { value0: wsName }),
        body: uiMessage('{value0}\nCreating it switches you to it; your other workspaces are untouched.', { value0: template ? uiMessage('From template: {value0}', { value0: template }) : (input.empty === true ? uiMessage('Empty workspace (no files).') : uiMessage('Seeded with the default sample contracts.')) }),
        okText: uiMessage('Create workspace')
      })
      if (!ok) return 'User rejected the workspace creation — do not retry it.'
      try {
        await this._withApprovedWorkspaceTransition(wsName, () => plugin.call('filePanel', 'createWorkspace', wsName, seed))
        return `Created workspace "${wsName}"${template ? ` from template "${template}"` : ''} and switched to it.`
      } catch (e) { return 'Could not create the workspace: ' + ((e && e.message) || e) }
    }
    if (name === 'switch_workspace') {
      const wsName = String(input.name || '').trim()
      if (!wsName) return 'Provide the workspace name to switch to.'
      await this._revealPlugin('filePanel')
      let ws = []
      try { ws = await plugin.call('filePanel', 'getWorkspaces') || [] } catch (e) { ws = [] }
      const names = ws.map((w) => (w && (w.name || w)) || '')
      if (!names.includes(wsName)) return `No workspace named "${wsName}". Existing: ${JSON.stringify(names.filter(Boolean))}. To make a new one use create_workspace.`
      let current = ''
      try { const c = await plugin.call('filePanel', 'getCurrentWorkspace'); current = (c && c.name) || '' } catch (e) { current = '' }
      if (current === wsName) return `Already on workspace "${wsName}".`
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to switch to workspace "{value0}"', { value0: wsName }),
        body: uiMessage('Current workspace: {value0}\nTarget workspace: {value1}\nOpen files and all subsequent relative paths will resolve in the target workspace.', { value0: current || uiMessage('(unknown)'), value1: wsName }),
        okText: uiMessage('Switch workspace')
      })
      if (!ok) return 'User rejected the workspace switch — do not retry it.'
      try {
        // syncComponent=true drives the REAL component switch (the bare call is
        // just plugin bookkeeping — see the git-clone rollback path).
        await this._withApprovedWorkspaceTransition(wsName, () => plugin.call('filePanel', 'setWorkspace', wsName, true, true))
        return `Switched to workspace "${wsName}".`
      } catch (e) { return 'Could not switch workspace: ' + ((e && e.message) || e) }
    }
    if (name === 'list_files') {
      const dir = this._safeWorkspaceDir(input.path)
      const entries = await plugin.call('fileManager', 'readdir', dir) || {}
      // Keys are full workspace paths; flag directories with a trailing slash so
      // the model can see the structure and recurse. Empty dir => say so.
      const listed = Object.keys(entries).sort().map((k) => entries[k] && entries[k].isDirectory ? k + '/' : k)
      return createToolSuccessResult({ summary: listed.length ? JSON.stringify(listed) : '(empty directory)' })
    }
    if (name === 'read_file') {
      const p = this._safeWorkspacePath(input.path)
      assertPublicAIFile(p)
      let content
      try { content = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.INTERNAL_ERROR,
          summary: 'Could not read ' + p + ': ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Verify the workspace path and file availability before reading it again.'
        })
      }
      if (assertPublicAIFile(p, content)) await this._reviewAIFile(p, content)
      const CHAR_CAP = 20000
      // Keep the separators so search line numbers and edit_file snippets agree.
      const lines = content.split(/(\r\n|\r|\n)/)
      const total = (lines.length + 1) / 2
      const paged = input.offset !== undefined || input.limit !== undefined
      if (!paged) {
        // JSON keeps empty files and significant leading/trailing whitespace
        // intact through the non-empty, trimmed status-summary protocol.
        let summary = JSON.stringify({ path: p, content: content.slice(0, CHAR_CAP) })
        if (content.length > CHAR_CAP) summary += `\n\n[truncated at ${CHAR_CAP} chars — ${p} has ${total} lines; pass offset/limit for a line range]`
        return createToolSuccessResult({ summary })
      }
      const start = Math.max(1, parseInt(input.offset, 10) || 1)
      const count = Math.min(2000, Math.max(1, parseInt(input.limit, 10) || 400))
      if (start > total) return createToolSuccessResult({ summary: `[${p} has ${total} line(s); offset ${start} is past the end]` })
      const end = Math.min(total, start - 1 + count)
      let body = lines.slice((start - 1) * 2, end * 2 - 1).join('')
      let header = `[${p} lines ${start}-${end} of ${total}]`
      if (body.length > CHAR_CAP) {
        // The header must report the range actually DELIVERED, cut to the last
        // complete line — claiming the full requested range would make the
        // model skip the cut-off middle and reason about text it never saw.
        // Include a delimiter starting AT the cap; CRLF is one separator.
        const nl = body.slice(0, CHAR_CAP + 1).search(/(?:\r\n|\r|\n)[^\r\n]*$/)
        body = body.slice(0, nl < 0 ? CHAR_CAP : nl)
        const actualEnd = start - 1 + body.split(/\r\n|\r|\n/).length
        header = nl < 0
          ? `[${p} line ${start} of ${total} — single line exceeds ${CHAR_CAP} chars; truncated to ${CHAR_CAP}. Next line: offset ${start + 1}]`
          : `[${p} lines ${start}-${actualEnd} of ${total} — char-capped; continue with offset: ${actualEnd + 1}]`
      }
      return createToolSuccessResult({ summary: `${header}\n${JSON.stringify({ content: body })}` })
    }
    if (name === 'open_file') {
      const p = this._safeWorkspacePath(input.path)
      let exists
      try { exists = !!(await plugin.call('fileManager', 'exists', p)) } catch (e) { return `Could not inspect whether ${p} already exists — nothing was written.` }
      if (!exists) return `No such file to open: ${p}`
      await this._openApprovedFile(plugin, p, { throwOnError: true })
      return createToolSuccessResult({ summary: `Opened ${p} in the editor.` })
    }
    if (name === 'search_workspace') {
      const q = String((input && input.query) || '').trim()
      if (!q) return 'Provide a query to search for.'
      const cap = Math.max(1, Math.min(200, parseInt(input.max_results, 10) || 50))
      let res
      try {
        res = await plugin.call('filePanel', 'aiSearchWorkspace', {
          query: q,
          useRegex: !!input.is_regex,
          matchCase: !!input.match_case,
          matchWholeWord: !!input.whole_word,
          includePattern: input.include ? String(input.include) : undefined
        })
      } catch (e) {
        return 'Search failed: ' + ((e && e.message) || e)
      }
      if (res && res.error) return 'Search failed: ' + (res.error.message || res.error.type || 'unknown error')
      const all = ((res && res.results) || []).filter(result => !isPrivateAIFile(result.path, result.preview))
      if (!all.length) return createToolSuccessResult({ summary: `No matches for "${q}" (scanned ${(res && res.scannedFiles) || 0} files).` })
      const shown = all.slice(0, cap)
      await (await import(/* webpackChunkName: "ai-file-review" */ '../../services/aiFileReview.js')).reviewAISearchResults(this, shown)
      // Group as `path` then indented `line: preview` rows — compact and
      // unambiguous for the model to quote back as path:line.
      const lines = []
      let lastPath = null
      for (const r of shown) {
        if (r.path !== lastPath) { lines.push((lines.length ? '\n' : '') + r.path); lastPath = r.path }
        lines.push(`  ${r.line}: ${String(r.preview || '').trim()}`.slice(0, 400))
      }
      const notes = []
      if (all.length > shown.length) notes.push(`showing ${shown.length} of ${all.length} matches — narrow the query or raise max_results`)
      if (res.truncated) notes.push('search stopped early (engine limit)')
      for (const w of (res.warnings || []).slice(0, 3)) notes.push(String(w))
      const header = `${all.length} match(es) in ${res.fileMatches} file(s), scanned ${res.scannedFiles} files:`
      return createToolSuccessResult({ summary: (header + '\n' + lines.join('\n') + (notes.length ? '\n\n' + notes.map((n) => '⚠ ' + n).join('\n') : '')).slice(0, 20000) })
    }
    if (name === 'set_compiler_version') {
      const wanted = String((input && input.version) || '').trim()
      if (!wanted) return 'Provide a version, e.g. "0.8.24".'
      const num = (wanted.split('+')[0] || wanted).trim() // "0.8.24" from "0.8.24+commit…"
      if (!/^\d+\.\d+\.\d+$/.test(num)) {
        return `"${wanted}" is not a solc version — pass a full semver like "0.8.24".`
      }
      // Validate against the live Tron solc list when reachable: an unknown
      // version (a hallucinated "9.9.9") otherwise polls the full 130s only to
      // time out. Offline, validation is skipped — the download itself will
      // fail fast and the fallback path takes over.
      const known = await this._knownSolcVersions()
      if (known && known.length && !known.includes(num)) {
        return `Compiler ${num} does not exist in the Tron solc list. Newest available: ${known.slice(0, 6).join(', ')}.`
      }
      await this._revealPlugin('solidity')
      let already = ''
      try { already = await plugin.call('solidity', 'getCompilerVersion') } catch (e) { already = '' }
      if (already && already.indexOf(num) === 0) return `Compiler is already ${already}.`
      const approved = await this._confirmToolAction({
        title: uiMessage('Switch compiler to {version}?', { version: num }),
        body: uiMessage('Only the compiler version will change. Language, optimizer and runs settings will be preserved.'),
        okText: uiMessage('Confirm')
      })
      if (!approved) return 'User rejected the compiler change — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'Compiler change stopped before execution — no settings were changed.'
      // Ask the compiler UI to switch (it resolves "0.8.24" to the full build and
      // downloads it — large binaries can take a while on a slow link).
      try {
        await plugin.call('solidity', 'setCompilerConfig', { version: num })
      } catch (e) {
        return `Could not request compiler ${num}: ${(e && e.message) || e}`
      }
      // Poll until the loaded version matches (or abort/timeout). getCompilerVersion
      // reflects what has actually LOADED, so this confirms the switch took.
      const signal = this._aiAbort && this._aiAbort.signal
      const deadline = 130000
      const start = Date.now()
      for (;;) {
        if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
        let cur = ''
        try { cur = await plugin.call('solidity', 'getCompilerVersion') } catch (e) { cur = '' }
        if (cur && cur.indexOf(num) === 0) return `Compiler switched to ${cur}. Now compile the contract.`
        if (Date.now() - start > deadline) {
          return `Requested compiler ${num}, but it did not finish loading in time (large download on a slow/offline network). If it keeps failing, tell the user it is an environment/network limitation.`
        }
        await this._sleep(1500, signal)
      }
    }
    if (name === 'compile_contract') {
      let target = input.path ? this._safeWorkspacePath(input.path) : ''
      if (!target) {
        try { target = await plugin.call('fileManager', 'getCurrentFile') } catch (e) { target = '' }
      }
      if (!target) return 'No file to compile — open a .sol file or pass a path.'
      if (!/\.sol$/i.test(target)) return 'Only .sol files can be compiled: ' + target
      // Pre-check existence so a wrong path returns the actual contract list
      // instead of the compiler's opaque "Invalid input source specified" —
      // saves the model a list_files round-trip to find the real name.
      let targetExists = true
      try { targetExists = await plugin.call('fileManager', 'exists', target) } catch (e) { targetExists = true }
      if (!targetExists) {
        let sols = []
        try { sols = await this._collectSolFiles(plugin) } catch (e) { sols = [] }
        const list = sols.length ? ` Workspace .sol files: ${JSON.stringify(sols.slice(0, 40))}.` : ' No .sol files found in the workspace.'
        return `No file at "${target}" — check the path.${list}`
      }
      assertPublicAIFile(target)
      const disclosure = await this._captureAISourceDisclosure(target, true)
      let sourceContent
      try { sourceContent = String((await plugin.call('fileManager', 'readFile', target)) ?? '') } catch (_) { return 'Could not inspect source privacy. No diagnostic content was shared.' }
      assertPublicAIFile(target, sourceContent)
      // Switch the left panel to the Solidity Compiler so the user sees the run
      // and its result — and so the plugin is active before we call it.
      await this._revealPlugin('solidity')
      // Trigger the compiler and wait for ITS compilationFinished. The engine
      // replays the LAST remembered event synchronously when we start listening,
      // so gate on a flag set only after we kick off this compile — otherwise a
      // stale prior result would resolve us. off() is scoped to this (aiPanel)
      // listener, so it can't disturb the editor's own compilation consumers.
      const signal = this._aiAbort && this._aiAbort.signal
      const data = await new Promise((resolve) => {
        let settled = false
        let triggered = false
        const onAbort = () => finish({ __aborted: true })
        const finish = (val) => {
          if (settled) return
          settled = true
          try { plugin.off('solidity', 'compilationFinished') } catch (e) { /* best effort */ }
          try { plugin.off('solidity', 'compilationFailed') } catch (e) { /* best effort */ }
          if (signal) { try { signal.removeEventListener('abort', onAbort) } catch (e) {} }
          clearTimeout(timer)
          resolve(val)
        }
        // External imports (@openzeppelin from github) can make a compile take a
        // while; Esc must interrupt it right away, not wait out the timeout.
        const timer = setTimeout(() => finish(null), 60000)
        if (signal) {
          if (signal.aborted) return finish({ __aborted: true })
          signal.addEventListener('abort', onAbort)
        }
        // Success and failure come on DIFFERENT bus events (compile-tab only
        // re-emits compilationFinished on success), so listen for both — else a
        // failing compile (bad import, syntax error) would hang until the timeout.
        plugin.on('solidity', 'compilationFinished', (finishedTarget, source, languageVersion, result) => {
          if (!triggered || settled) return // ignore replayed/late compilations
          disclosure.capture(source?.sources)
          finish(result)
        })
        plugin.on('solidity', 'compilationFailed', (result, failedTarget, source) => {
          if (!triggered || settled) return
          disclosure.capture(source?.sources)
          finish(result || { error: { formattedMessage: 'Compilation failed.', severity: 'error' } })
        })
        triggered = true
        Promise.resolve(plugin.call('solidity', 'compile', target)).catch((e) => finish({ __callError: (e && e.message) || String(e) }))
      })
      // Esc while compiling: propagate as an abort so the whole tool loop stops.
      if (data && data.__aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
      if (!data) return `Compilation of ${target} did not finish in time (the compiler may still be downloading). Ask the user to try again shortly.`
      await disclosure.verify()
      if (data.__callError) return `Could not start compilation: ${data.__callError}`
      // A FATAL single error (import not found, compiler load failure) is emitted
      // as data.error (singular) BEFORE solc runs — the normal per-line problems
      // come back as data.errors (array). Handle both, or an unresolved import
      // like a removed @openzeppelin path would be misreported as success.
      if (data.error) {
        const msg = data.error.formattedMessage || data.error.message || String(data.error)
        return (`Compilation FAILED for ${target}: ${msg}` + this._compilerEnvNote(msg)).slice(0, 4200)
      }
      const all = Array.isArray(data.errors) ? data.errors : []
      const errs = all.filter((e) => e.severity === 'error')
      const warns = all.filter((e) => e.severity === 'warning')
      if (errs.length) {
        const body = errs.map((e) => e.formattedMessage || e.message).join('\n')
        return (`Compilation FAILED for ${target} — ${errs.length} error(s):\n` + body).slice(0, 4000) + this._compilerEnvNote(body)
      }
      const names = Object.entries(data.contracts || {}).flatMap(([file, contracts]) => Object.keys(contracts || {}).map(name => `${name} (${file})`))
      return createToolSuccessResult({
        summary: `Compilation SUCCEEDED for ${target}. Contracts: ${names.join(', ') || '(none)'}` +
        (warns.length ? ` — ${warns.length} warning(s): ${warns.map((w) => w.formattedMessage || w.message).join(' | ').slice(0, 1500)}` : '')
      })
    }
    if (name === 'create_file') {
      const p = this._safeWorkspacePath(input.path)
      const content = String(input.content ?? '')
      if (content.length > 200000) throw new Error('File content too large')
      const mutationContext = await this._captureFileMutationContext(plugin, p)
      if (!mutationContext) return 'Could not bind the current workspace version — nothing was written.'
      let exists
      try { exists = !!(await plugin.call('fileManager', 'exists', p)) } catch (e) { return `Could not inspect whether ${p} already exists — nothing was written.` }
      let prevContent = null
      if (exists) { try { prevContent = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { prevContent = null } }
      // If the current content can't be read, an undo entry would silently hold
      // '' and a later undo would "restore" an empty file while claiming
      // success — refuse the overwrite instead of making it unrecoverable.
      if (exists && prevContent === null) return `Could not read the current content of ${p} — not overwriting it, because the change could not be undone. Ask the user to check the file (or delete it manually) first.`
      const undoWorkspace = await this._wsName()
      if (!undoWorkspace) return 'Could not determine the current workspace — nothing was written, because the change could not be scoped for undo.'
      const reviewMessage = uiMessage('Complete proposed file (not truncated):\n\n{content}', { content })
      const reviewBody = englishMessage(reviewMessage)
      if (reviewBody.length > AI_APPROVAL_MAX_REVIEW_CHARS) return `The proposed file is too large to display safely for approval (${reviewBody.length} characters) — split it into smaller reviewed changes. Nothing was written.`
      const approvalFields = { operation: exists ? 'overwrite_file' : 'create_file', path: p, before: prevContent, after: content, reviewBody }
      const approval = createAIApprovalEnvelope(approvalFields)
      const ok = await this._confirmToolAction({
        title: uiMessage(exists ? 'Overwrite {path}?' : 'Create {path}?', { path: p }),
        body: reviewMessage,
        approvalDigest: approval.digest,
        okText: exists ? uiMessage('Overwrite') : uiMessage('Create'),
        cancelText: uiMessage('Reject'),
        width: 560
      })
      if (!ok) return 'User rejected the write — do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(undoWorkspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, p)
      if (mutationScopeError) return mutationScopeError
      let currentBefore = null
      if (exists) {
        let nowContent = null
        try { nowContent = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { nowContent = null }
        if (nowContent !== prevContent) return `${p} changed while the confirmation was open — nothing was written. Re-read the file and try again.`
        currentBefore = nowContent
      } else {
        let existsNow
        try { existsNow = !!(await plugin.call('fileManager', 'exists', p)) } catch (e) { return `Could not re-check ${p} after confirmation — nothing was written.` }
        if (existsNow) return `${p} appeared while the confirmation was open — nothing was written. Review that file before trying again.`
      }
      const currentApprovalFields = { ...approvalFields, before: currentBefore }
      if (!verifyAIApprovalEnvelope(approval, currentApprovalFields)) return `Approval integrity check failed for ${p} — the reviewed payload does not match the pending write. Nothing was written.`
      try { await plugin.call('fileManager', 'writeFile', p, content, mutationContext) } catch (e) { return 'Write failed: ' + ((e && e.message) || e) }
      // Open the new file in the editor so the user sees the content. Do NOT
      // switch the side panel to the File Explorer: in a fix loop (edit →
      // compile → edit) that fights the compiler-panel reveal and thrashes the
      // left panel; the editor tab already shows what changed.
      await this._openApprovedFile(plugin, p)
      this._pushUndo({ op: exists ? 'overwrote' : 'created', path: p, prevContent, newContent: content, workspace: undoWorkspace, mutationContext })
      return (exists ? 'Overwrote ' : 'Created ') + p
    }
    if (name === 'edit_file') {
      const p = this._safeWorkspacePath(input.path)
      assertPublicAIFile(p)
      const oldStr = String(input.old_string ?? '')
      const newStr = String(input.new_string ?? '')
      if (!oldStr) return 'Provide old_string — the exact existing text to replace. To make a new file use create_file.'
      const mutationContext = await this._captureFileMutationContext(plugin, p)
      if (!mutationContext) return `Could not bind the current workspace version — ${p} was not edited.`
      let exists
      try { exists = !!(await plugin.call('fileManager', 'exists', p)) } catch (e) { return `Could not inspect whether ${p} exists — nothing was edited.` }
      if (!exists) return `No such file: ${p}. To create a new file use create_file.`
      let content
      try { content = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { return 'Could not read ' + p + ': ' + ((e && e.message) || e) }
      if (assertPublicAIFile(p, content)) await this._reviewAIFile(p, content)
      // Exact-substring match. 0 or >1 (without replace_all) is a hard error the
      // model must fix — no confirm modal, since there is nothing to approve.
      const count = content.split(oldStr).length - 1
      // STRICT boolean: a schema-violating string like "false" is truthy and
      // would silently flip a single-match intent into replace-every-occurrence.
      const replaceAll = input.replace_all === true
      if (count === 0) return `old_string was not found in ${p}. Re-read the file with read_file and copy the exact current text (indentation and whitespace included), then try again.`
      if (count > 1 && !replaceAll) return `old_string appears ${count} times in ${p} — it must match exactly once. Add surrounding lines to make it unique, or pass replace_all: true (a boolean) to change every occurrence.`
      if (oldStr === newStr) return 'old_string and new_string are identical — nothing to change.'
      const newContent = content.split(oldStr).join(newStr)
      // Cap GROWTH, not absolute size: an existing >200k-char file (flattened
      // contracts routinely are) must stay editable — read_file paging exists
      // exactly so the model can fix big files in place.
      if (newContent.length > 200000 && newContent.length > content.length + 100000) return `The edit would grow the file too much (${content.length} → ${newContent.length} chars) — make a smaller change.`
      const undoWorkspace = await this._wsName()
      if (!undoWorkspace) return `Could not determine the current workspace — ${p} was not edited, because the change could not be scoped for undo.`
      const diff = this._unifiedDiff(p, content, newContent)
      // For a file too large to diff line-by-line, `diff.added` is null: show the
      // snippet being replaced (so the user isn't blind-approving an empty diff)
      // and report the occurrence count instead of a bogus (+0/-0).
      const tooLarge = diff.added === null
      // old_string/new_string are the exact patch payload. Show both in full,
      // even when the convenience unified diff is line-capped or the file is
      // too large for an O(n*m) diff. If the full patch cannot fit the bounded
      // approval surface, reject instead of applying an unseen tail.
      const fullPatch = uiMessage('Complete replacement patch (not truncated):\nOccurrences: {count}\nReplace all: {replaceAll}\n\n--- old_string (full) ---\n{oldStr}\n--- new_string (full) ---\n{newStr}', { count, replaceAll, oldStr, newStr })
      const reviewMessage = tooLarge
        ? uiMessage('{patch}\n\n({lines}-line file — too large for a line-by-line diff; the complete replacement payload is shown above.)', { patch: fullPatch, lines: content.split('\n').length })
        : uiMessage('Unified diff{hint}:\n{diff}\n\n{patch}', { hint: diff.text.includes('diff truncated') ? uiMessage(' (line preview may be shortened; complete replacement payload follows)') : '', diff: diff.text, patch: fullPatch })
      const body = englishMessage(reviewMessage)
      if (body.length > AI_APPROVAL_MAX_REVIEW_CHARS) return `The replacement patch is too large to display safely for approval (${body.length} characters) — split it into smaller exact edits. Nothing was written.`
      const approvalFields = { operation: 'edit_file', path: p, before: content, after: newContent, reviewBody: body }
      const approval = createAIApprovalEnvelope(approvalFields)
      const ok = await this._confirmToolAction({
        title: uiMessage('Edit {path}?', { path: p }),
        body: reviewMessage,
        approvalDigest: approval.digest,
        okText: uiMessage('Apply edit'),
        cancelText: uiMessage('Reject'),
        width: 620
      })
      if (!ok) return 'User rejected the edit — do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(undoWorkspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, p)
      if (mutationScopeError) return mutationScopeError
      // The file may have changed while the modal was open (the editor autosave
      // has a 5s debounce) — writing the pre-modal result would silently revert
      // the user's own keystrokes. Re-read and refuse on a mismatch.
      let nowContent = null
      try { nowContent = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { nowContent = null }
      if (nowContent !== content) return `${p} changed while the confirmation was open — nothing was written. Re-read the file and re-apply the edit against its current content.`
      if (!verifyAIApprovalEnvelope(approval, { ...approvalFields, before: nowContent })) return `Approval integrity check failed for ${p} — the reviewed patch does not match the pending write. Nothing was written.`
      try { await plugin.call('fileManager', 'writeFile', p, newContent, mutationContext) } catch (e) { return 'Edit failed: ' + ((e && e.message) || e) }
      this._pushUndo({ op: 'edited', path: p, prevContent: content, newContent, workspace: undoWorkspace, mutationContext })
      await this._openApprovedFile(plugin, p)
      return tooLarge
        ? `Edited ${p} (${count} occurrence(s) replaced; file too large to show a line diff).`
        : `Edited ${p} (+${diff.added}/-${diff.removed}).`
    }
    if (name === 'delete_file') {
      const p = this._safeWorkspacePath(input.path)
      const mutationContext = await this._captureFileMutationContext(plugin, p)
      if (!mutationContext) return `Could not bind the current workspace version — ${p} was not deleted.`
      let exists
      try { exists = !!(await plugin.call('fileManager', 'exists', p)) } catch (e) { return `Could not inspect whether ${p} exists — nothing was deleted.` }
      if (!exists) return `Nothing to delete — ${p} does not exist.`
      // The pre-delete read is what undo restores — if it fails, the delete
      // would be unrecoverable (undo would "restore" an empty file), so refuse.
      let prevContent = null; try { prevContent = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { prevContent = null }
      if (prevContent === null) return `Could not read ${p} before deleting it — not deleting, because undo could not restore the content. The user can delete it manually in the file explorer.`
      const undoWorkspace = await this._wsName()
      if (!undoWorkspace) return `Could not determine the current workspace — ${p} was not deleted, because the change could not be scoped for undo.`
      // Deleting is destructive — confirm.
      const ok = await this._confirmToolAction({
        title: uiMessage('Delete {path}?', { path: p }),
        body: uiMessage('This permanently removes the file from your workspace.'),
        okText: uiMessage('Delete')
      })
      if (!ok) return 'User rejected the delete — do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(undoWorkspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, p)
      if (mutationScopeError) return mutationScopeError
      try {
        // Refuse if the file changed while the modal was open — the user saw
        // (and undo would restore) the pre-modal content, not what's there now.
        let nowContent = null
        try { nowContent = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { nowContent = null }
        if (nowContent !== prevContent) return `${p} changed while the confirmation was open — not deleted. Re-check the file and try again.`
        await plugin.call('fileManager', 'remove', p, mutationContext)
        this._pushUndo({ op: 'deleted', path: p, prevContent, workspace: undoWorkspace, mutationContext })
        return `Deleted ${p}.`
      } catch (e) { return 'Delete failed: ' + ((e && e.message) || e) }
    }
    if (name === 'rename_file') {
      const from = this._safeWorkspacePath(input.from)
      const to = this._safeWorkspacePath(input.to)
      const mutationContext = await this._captureFileMutationContext(plugin, from)
      if (!mutationContext) return 'Could not bind the current workspace version — nothing was renamed.'
      let exists
      try { exists = !!(await plugin.call('fileManager', 'exists', from)) } catch (e) { return `Could not inspect whether ${from} exists — nothing was renamed.` }
      if (!exists) return `Nothing to rename — ${from} does not exist.`
      let toExists
      try { toExists = !!(await plugin.call('fileManager', 'exists', to)) } catch (e) { return `Could not inspect whether ${to} already exists — nothing was renamed.` }
      if (toExists) return `Cannot rename: ${to} already exists — pick a different name or delete it first.`
      const undoWorkspace = await this._wsName()
      if (!undoWorkspace) return 'Could not determine the current workspace — nothing was renamed, because the change could not be scoped for undo.'
      // Renaming/moving mutates the workspace — confirm.
      const ok = await this._confirmToolAction({
        title: uiMessage('Rename {from} to {to}?', { from, to }),
        body: uiMessage('This moves/renames the file in your workspace.'),
        okText: uiMessage('Rename')
      })
      if (!ok) return 'User rejected the rename — do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(undoWorkspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, from)
      if (mutationScopeError) return mutationScopeError
      try {
        const fromStillExists = !!(await plugin.call('fileManager', 'exists', from))
        const toNowExists = !!(await plugin.call('fileManager', 'exists', to))
        if (!fromStillExists || toNowExists) return 'The rename paths changed while the confirmation was open — nothing was renamed.'
        await plugin.call('fileManager', 'rename', from, to, mutationContext)
        this._pushUndo({ op: 'renamed', from, to, workspace: undoWorkspace, mutationContext })
        if (typeof this._openApprovedFile === 'function') await this._openApprovedFile(plugin, to)
        else { try { await plugin.call('fileManager', 'open', to, { focus: false }) } catch (e) { /* best-effort */ } }
        return `Renamed ${from} → ${to}.`
      } catch (e) { return 'Rename failed: ' + ((e && e.message) || e) }
    }
    if (name === 'undo_last_change') {
      const stack = this._aiUndoStack || []
      if (!stack.length) return 'Nothing to undo — no AI file change has been made this session.'
      const last = stack[stack.length - 1]
      // Entries are workspace-scoped: their paths are workspace-relative, so
      // after a switch the same path would hit the WRONG project's files.
      if (!last.workspace) return 'Cannot undo — the workspace for the last change was not recorded. Nothing was changed.'
      const ws = await this._wsName()
      if (!ws) return 'Cannot undo — the current workspace could not be determined. Nothing was changed.'
      if (last.workspace !== ws) {
        return `The last change was made in workspace "${last.workspace}" — this is "${ws}". switch_workspace back to "${last.workspace}" first, then undo.`
      }
      if (!last.mutationContext) return 'Cannot undo — the workspace version for the last change was not recorded. Nothing was changed.'
      const mutationPath = last.path || last.from || last.dir || '/'
      const initialMutationScopeError = await this._fileMutationScopeError(plugin, last.mutationContext, mutationPath)
      if (initialMutationScopeError) return 'Cannot undo — ' + initialMutationScopeError
      const readNow = async (pp) => { try { return String((await plugin.call('fileManager', 'readFile', pp)) ?? '') } catch (e) { return null } }
      // Tri-state by design: null means the provider/IPC check failed. Treating
      // that as "absent" can overwrite a recreated file (deleted undo) or pop a
      // still-valid undo entry (created undo), so every destructive branch must
      // fail closed unless existence is known.
      const existsNow = async (pp) => { try { return !!(await plugin.call('fileManager', 'exists', pp)) } catch (e) { return null } }
      // Guard: never clobber edits the user made AFTER the AI change.
      let desc = ''
      if (last.op === 'created') {
        // Already gone (the user deleted it): the entry is DEAD — pop it, or it
        // wedges the whole stack (remove() would throw here forever and the
        // entry would never leave the top).
        const createdExists = await existsNow(last.path)
        if (createdExists === null) return `Cannot undo — could not inspect whether ${last.path} still exists. Nothing was changed.`
        if (createdExists === false) {
          stack.pop()
          return `${last.path} was already deleted — nothing to undo. Cleared that entry; ${stack.length} older change(s) remain undoable.`
        }
        const cur = await readNow(last.path)
        if (cur === null) return `Cannot undo — the current content of ${last.path} could not be read. Nothing was deleted.`
        if (cur !== last.newContent) return `${last.path} changed since I created it — not undoing, to avoid losing those edits. Delete it manually if you still want to.`
        desc = uiMessage('delete {value0} (it was newly created)', { value0: last.path })
      } else if (last.op === 'overwrote' || last.op === 'edited') {
        const cur = await readNow(last.path)
        if (cur === null) return `Cannot undo — ${last.path} no longer exists.`
        if (cur !== last.newContent) return `${last.path} changed since my edit — not undoing, to avoid losing those changes (revert it manually or via git if needed).`
        if (typeof last.prevContent !== 'string') return `Cannot undo — the original content of ${last.path} is not available.`
        desc = uiMessage('restore the previous content of {value0}', { value0: last.path })
      } else if (last.op === 'deleted') {
        const deletedExists = await existsNow(last.path)
        if (deletedExists === null) return `Cannot undo — could not inspect whether ${last.path} was recreated. Nothing was written.`
        if (deletedExists === true) return `Cannot undo — a file already exists at ${last.path}.`
        if (typeof last.prevContent !== 'string') return `Cannot undo — the original content of ${last.path} is not available.`
        desc = uiMessage('recreate {value0}', { value0: last.path })
      } else if (last.op === 'renamed') {
        const renamedTargetExists = await existsNow(last.to)
        const renamedSourceExists = await existsNow(last.from)
        if (renamedTargetExists === null || renamedSourceExists === null) return 'Cannot undo — the rename paths could not be inspected. Nothing was changed.'
        if (renamedTargetExists === false) return `Cannot undo — ${last.to} no longer exists.`
        if (renamedSourceExists === true) return `Cannot undo — a file already exists at ${last.from}.`
        desc = uiMessage('rename {value0} back to {value1}', { value0: last.to, value1: last.from })
      } else if (last.op === 'exported') {
        const written = last.written || []
        const writtenContents = new Map((last.writtenContents || []).map((file) => [file.path, {
          exists: file.exists !== false,
          content: file.content
        }]))
        if (written.length !== writtenContents.size || written.some((path) => !writtenContents.has(path))) {
          return 'Cannot undo — the exact exported file contents were not recorded. Nothing was changed.'
        }
        for (const path of written) {
          const expected = writtenContents.get(path)
          const present = await existsNow(path)
          if (present === null) return `Cannot undo — could not inspect ${path}. Nothing was changed.`
          if (present !== expected.exists) return `Cannot undo — ${path} changed since the export. Nothing was changed, to avoid losing those edits.`
          if (!expected.exists) continue
          const content = await readNow(path)
          if (content === null) return `Cannot undo — could not read ${path}. Nothing was changed.`
          if (content !== expected.content) return `Cannot undo — ${path} changed since the export. Nothing was changed, to avoid losing those edits.`
        }
        const writtenPaths = new Set(written)
        for (const file of (last.prev || [])) {
          if (writtenPaths.has(file.path)) continue
          const present = await existsNow(file.path)
          if (present === null) return `Cannot undo — could not inspect ${file.path}. Nothing was changed.`
          if (present) return `Cannot undo — ${file.path} was recreated after the export. Nothing was changed, to avoid losing that file.`
        }
        desc = uiMessage('remove the {value0} unchanged exported file(s) under {value1}/ and restore the {value2} file(s) that were there before', { value0: (last.written || []).length, value1: last.dir, value2: (last.prev || []).length })
      } else {
        return 'Nothing to undo.'
      }
      const ok = await this._confirmToolAction({ title: uiMessage('AI wants to UNDO its last change'), body: uiMessage('This will {value0}.', { value0: desc }), okText: uiMessage('Undo') })
      if (!ok) return 'User rejected the undo — do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(ws)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, last.mutationContext, mutationPath)
      if (mutationScopeError) return 'Cannot undo — ' + mutationScopeError
      try {
        if (last.op === 'created') {
          // Re-validate after the modal — the file may have changed or vanished
          // while it was open.
          const createdExists = await existsNow(last.path)
          if (createdExists === null) return `Could not re-check whether ${last.path} exists after confirmation — not undoing. Nothing was deleted.`
          if (createdExists === false) { stack.pop(); return `${last.path} was already deleted — nothing left to undo.` }
          const cur = await readNow(last.path)
          if (cur === null) return `Could not re-read ${last.path} after confirmation — not undoing. Nothing was deleted.`
          if (cur !== last.newContent) return `${last.path} changed while the confirmation was open — not undoing.`
          await plugin.call('fileManager', 'remove', last.path, last.mutationContext)
        } else if (last.op === 'overwrote' || last.op === 'edited') {
          const cur = await readNow(last.path)
          if (cur !== last.newContent) return `${last.path} changed while the confirmation was open — not undoing.`
          await plugin.call('fileManager', 'writeFile', last.path, last.prevContent, last.mutationContext)
          if (typeof this._openApprovedFile === 'function') await this._openApprovedFile(plugin, last.path)
          else { try { await plugin.call('fileManager', 'open', last.path, { focus: false }) } catch (e) { /* best-effort */ } }
        } else if (last.op === 'deleted') {
          const deletedExists = await existsNow(last.path)
          if (deletedExists === null) return `Could not re-check whether ${last.path} was recreated after confirmation — not undoing. Nothing was written.`
          if (deletedExists === true) return `A file appeared at ${last.path} while the confirmation was open — not undoing.`
          await plugin.call('fileManager', 'writeFile', last.path, last.prevContent, last.mutationContext)
          if (typeof this._openApprovedFile === 'function') await this._openApprovedFile(plugin, last.path)
          else { try { await plugin.call('fileManager', 'open', last.path, { focus: false }) } catch (e) { /* best-effort */ } }
        } else if (last.op === 'renamed') {
          const renamedTargetExists = await existsNow(last.to)
          const renamedSourceExists = await existsNow(last.from)
          if (renamedTargetExists === null || renamedSourceExists === null) return 'Could not re-check the rename paths after confirmation — not undoing.'
          if (renamedTargetExists === false || renamedSourceExists === true) return 'The rename paths changed while the confirmation was open — not undoing.'
          await plugin.call('fileManager', 'rename', last.to, last.from, last.mutationContext)
        } else if (last.op === 'exported') {
          const written = last.written || []
          const writtenContents = new Map((last.writtenContents || []).map((file) => [file.path, {
            exists: file.exists !== false,
            content: file.content
          }]))
          if (written.length !== writtenContents.size || written.some((path) => !writtenContents.has(path))) {
            return 'The exact exported file contents are no longer available — not undoing.'
          }
          // Re-check the complete multi-file compare-and-swap immediately after
          // confirmation. If any generated file was edited, removed, or any
          // removed stale file was recreated, abort the ENTIRE undo before the
          // first mutation so a later user edit can never be lost.
          for (const path of written) {
            const expected = writtenContents.get(path)
            const present = await existsNow(path)
            if (present === null) return `Could not inspect ${path} after confirmation — not undoing the export. Nothing was changed.`
            if (present !== expected.exists) return `${path} changed while the confirmation was open — not undoing the export. Nothing was changed.`
            if (!expected.exists) continue
            const content = await readNow(path)
            if (content === null) return `Could not read ${path} after confirmation — not undoing the export. Nothing was changed.`
            if (content !== expected.content) return `${path} changed while the confirmation was open — not undoing the export. Nothing was changed.`
          }
          const writtenPaths = new Set(written)
          for (const file of (last.prev || [])) {
            if (writtenPaths.has(file.path)) continue
            const present = await existsNow(file.path)
            if (present === null) return `Could not inspect ${file.path} after confirmation — not undoing the export. Nothing was changed.`
            if (present) return `${file.path} was recreated while the confirmation was open — not undoing the export. Nothing was changed.`
          }
          const failed = []
          const skipped = []
          const previousPaths = new Set((last.prev || []).map((file) => file.path))
          for (const path of written) {
            if (previousPaths.has(path)) continue
            // Re-check directly before this specific mutation. Other removals
            // above awaited the provider, so a user may have edited this later
            // path after the batch-wide CAS completed.
            const expected = writtenContents.get(path)
            const present = await existsNow(path)
            if (present === null || present !== expected.exists) {
              skipped.push(path)
              continue
            }
            if (expected.exists) {
              const content = await readNow(path)
              if (content === null || content !== expected.content) {
                skipped.push(path)
                continue
              }
              try { if (await plugin.call('fileManager', 'remove', path, last.mutationContext) === false) failed.push(path) } catch (e) { failed.push(path) }
            }
          }
          for (const f of (last.prev || [])) {
            const expected = writtenContents.get(f.path) || { exists: false, content: null }
            const present = await existsNow(f.path)
            if (present === null || present !== expected.exists) {
              skipped.push(f.path)
              continue
            }
            if (expected.exists) {
              const content = await readNow(f.path)
              if (content === null || content !== expected.content) {
                skipped.push(f.path)
                continue
              }
            }
            try { if (await plugin.call('fileManager', 'writeFile', f.path, f.content, last.mutationContext) === false) failed.push(f.path) } catch (e) { failed.push(f.path) }
          }
          if (skipped.length || failed.length) {
            // Keep the original bytes for unresolved paths, but do not replay
            // mutations that already succeeded. The next attempt must still
            // pass the same workspace and per-file compare-and-swap checks.
            const remaining = new Set([...skipped, ...failed])
            last.written = written.filter(path => remaining.has(path))
            last.writtenContents = (last.writtenContents || []).filter(file => remaining.has(file.path))
            last.prev = (last.prev || []).filter(file => remaining.has(file.path))
            const parts = ['Undo completed only for files that were still safe to change.']
            if (skipped.length) parts.push(`Preserved ${skipped.length} file(s) whose state changed during undo: ${skipped.slice(0, 8).join(', ')}${skipped.length > 8 ? ', …' : ''}.`)
            if (failed.length) parts.push(`The provider could not remove/restore ${failed.length} file(s): ${failed.slice(0, 8).join(', ')}${failed.length > 8 ? ', …' : ''}.`)
            parts.push('Unresolved files remain recorded for another undo attempt; completed files will not be changed again.')
            return parts.join(' ')
          }
          stack.pop()
          return `Undone — ${englishMessage(desc)}.`
        }
        stack.pop()
        return `Undone — ${englishMessage(desc)}.`
      } catch (e) { return 'Undo failed: ' + ((e && e.message) || e) }
    }
    if (name === 'run_tests') {
      let path
      try { path = input.path ? this._safeWorkspacePath(input.path) : undefined } catch (e) { return 'Invalid test path: ' + ((e && e.message) || e) }
      const disclosure = await this._captureAISourceDisclosure(path || 'tests')
      // A known private root needs no runner preparation. This is only an early
      // refusal; actual consumed roots/imports are still verified after the run.
      if (path && /_test\.sol$/i.test(path)) {
        let sourceContent
        try {
          // Let the runner return its owned missing-path diagnostic. A failed
          // read of an existing file still cannot establish disclosure safety.
          if (await plugin.call('fileManager', 'exists', path)) sourceContent = String((await plugin.call('fileManager', 'readFile', path)) ?? '')
        } catch (_) { return 'Could not inspect source privacy. No diagnostic content was shared.' }
        if (sourceContent !== undefined) assertPublicAIFile(path, sourceContent)
      }
      await this._revealPlugin('solidityUnitTesting')
      let res
      try {
        res = await plugin.call('solidityUnitTesting', 'aiRunTests', { path })
      } catch (e) {
        return 'Could not run tests. No diagnostic content was shared.'
      }
      disclosure.capture((await import(/* webpackChunkName: "ai-file-review" */ '../../services/aiSourceEvidence.cjs')).getSourceEvidence(res))
      await disclosure.verify()
      if (!res || res.ok === undefined) return (res && res.message) || 'The test run produced no result.'
      // ok:false with a message is a real error (bad path, no test files);
      // ok:false WITHOUT a message means the run succeeded but some assertions
      // failed — fall through to print the pass/fail summary and the failures.
      if (res.ok === false && res.message) return res.message
      const parts = [`Ran ${res.files} test file(s): ${res.totalPassing} passing, ${res.totalFailing} failing.`]
      for (const f of (res.failures || []).slice(0, 40)) {
        parts.push(`- FAIL ${f.file}${f.test ? ' › ' + f.test : ''}: ${f.message}`)
      }
      for (const c of (res.compileErrors || []).slice(0, 20)) {
        parts.push(`- ERROR ${c.file}: ${c.message}`)
      }
      if (res.ok === true && !res.totalFailing && !(res.failures || []).length && !(res.compileErrors || []).length) return createToolSuccessResult({ summary: parts.join('\n') })
      return parts.join('\n')
    }
    if (name === 'run_static_analysis') {
      await this._revealPlugin('solidityStaticAnalysis')
      let res
      try {
        res = await plugin.call('solidityStaticAnalysis', 'analyze', { includeLibraries: !!input.include_libraries })
      } catch (e) {
        return 'Could not run static analysis: ' + ((e && e.message) || e)
      }
      if (!res || res.ok === false) return (res && res.message) || 'Static analysis produced no result — compile the contract first.'
      if (!res.findings.length) return `Static analysis found no issues${res.hiddenLibraryFindings ? ` (${res.hiddenLibraryFindings} library finding(s) hidden)` : ''}.`
      const lines = res.findings.slice(0, 60).map((f) => `- [${f.type}] ${f.file}${f.location ? ':' + f.location : ''} — ${f.warning}`)
      return createToolSuccessResult({ summary: `Static analysis: ${res.count} finding(s)${res.hiddenLibraryFindings ? ` (${res.hiddenLibraryFindings} library finding(s) hidden)` : ''}:\n` + lines.join('\n') })
    }
    if (name === 'git_status') {
      let status = []
      try {
        status = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' })
      } catch (e) {
        const message = String((e && e.message) || e || '')
        // A fresh browser workspace has no repository yet.  Git status is a
        // read-only inspection tool, so report an empty status instead of
        // turning the whole AI task into a failed tool call.  Preserve other
        // repository errors so corrupted state is never presented as clean.
        if (!/not a git repository|could not find (?:the )?head|could not find \.git/i.test(message)) {
          return `Could not read Git status: ${message || 'unknown error'}`
        }
      }
      let branch = ''
      try { branch = await plugin.call('dGitProvider', 'currentbranch', {}) } catch (e) { branch = '' }
      const branchName = (branch && branch.name) || (typeof branch === 'string' && branch) || ''
      if (!branchName) {
        // currentBranch is empty on a repo with no commits yet — fall back to
        // the branch list rather than reporting "(unknown)".
        try { const bs = await plugin.call('dGitProvider', 'branches', {}); if (bs && bs.length) branch = bs[0] } catch (e) { /* keep empty */ }
      }
      // isomorphic-git statusMatrix rows: [filepath, head, workdir, stage]
      const staged = []
      const unstaged = []
      const untracked = []
      for (const row of (status || [])) {
        const [fp, head, workdir, stage] = row
        if (head === 0 && workdir === 2 && stage === 0) { untracked.push(fp); continue }
        if (stage !== head) staged.push(fp)
        if (workdir !== stage) unstaged.push(fp)
      }
      const finalBranch = (branch && branch.name) || (typeof branch === 'string' && branch) || (status.length ? '(no commits yet)' : '(not initialized)')
      return createToolSuccessResult({ summary: JSON.stringify({ branch: finalBranch, staged, unstaged, untracked }) })
    }
    if (name === 'git_diff') {
      let status
      try { status = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' }) } catch (e) {
        // New browser workspaces intentionally have no repository. Do not
        // invent an empty diff or initialize Git as a side effect of a read.
        // A real repository/status failure must still fail visibly.
        try {
          if (!await plugin.call('fileManager', 'exists', '.git')) return createToolSuccessResult({ summary: 'Git is not initialized in this workspace. No Git diff is available; inspect the approved file changes directly.' })
        } catch (_) { /* Keep the original error when repository existence is unknown. */ }
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INTERNAL_ERROR, summary: 'Git status failed: ' + ((e && e.message) || e), retryable: true })
      }
      // statusMatrix row: [filepath, head, workdir, stage]
      const FILE = 0
      const HEAD = 1
      const WORK = 2
      let changed = (status || []).filter((r) => r[HEAD] !== r[WORK]).map((r) => r[FILE])
      if (input && input.path) {
        let only
        try {
          only = this._safeWorkspacePath(input.path)
          assertPublicAIFile(only)
        } catch (e) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: (e && e.message) || String(e), retryable: false })
        }
        changed = changed.filter((p) => p === only)
        if (!changed.length) return createToolSuccessResult({ summary: `No working-tree changes in ${only} (vs HEAD).` })
      }
      let omitted = changed.filter(path => isPrivateAIFile(path)).length
      changed = changed.filter(path => !isPrivateAIFile(path))
      if (!changed.length) return createToolSuccessResult({ summary: omitted ? 'Credential and wallet files were omitted from the diff. No source changes to show.' : 'Working tree clean — no changes vs HEAD.' })
      let headOid = null
      try { headOid = await plugin.call('dGitProvider', 'resolveref', { ref: 'HEAD' }) } catch (e) { headOid = null } // no commits yet → everything is new
      const MAXFILES = 10
      const shown = changed.slice(0, MAXFILES)
      const chunks = []
      const validations = []
      for (const fp of shown) {
        const row = status.find((r) => r[FILE] === fp)
        const inHead = row[HEAD] === 1
        const inWork = row[WORK] !== 0
        let headText = ''
        if (inHead && headOid) {
          try { const b = await plugin.call('dGitProvider', 'readblob', { oid: headOid, filepath: fp }); headText = this._decodeBlob(b && b.blob) } catch (e) { headText = '' }
        }
        let workText = ''
        if (inWork) {
          try { workText = String((await plugin.call('fileManager', 'readFile', fp)) ?? '') } catch (e) { workText = '' }
        }
        if (isPrivateAIFile(fp, headText) || isPrivateAIFile(fp, workText)) { omitted++; continue }
        if (assertPublicAIFile(fp, headText) || assertPublicAIFile(fp, workText)) validations.push(await this._reviewAIFile(fp, workText, { diff: true, headOid, headText, inHead, inWork }))
        const tag = !inHead ? ' (new file)' : !inWork ? ' (deleted)' : ''
        if (this._looksBinary(headText) || this._looksBinary(workText)) { chunks.push(`diff ${fp}${tag}\n(binary file — not shown)`); continue }
        chunks.push(`diff ${fp}${tag}\n` + this._unifiedDiff(fp, headText, workText).text)
      }
      for (const validate of validations) await validate()
      let out = chunks.join('\n\n')
      if (omitted) out += '\n\nCredential and wallet files were omitted from the diff.'
      if (changed.length > shown.length) {
        out += `\n\n⚠ showing ${shown.length} of ${changed.length} changed files; others: ${changed.slice(MAXFILES).join(', ')}`
      }
      return createToolSuccessResult({ summary: out.length > 20000 ? out.slice(0, 20000) + '\n\n[truncated at 20000 chars; request git_diff for an individual path to inspect remaining files]' : out })
    }
    if (name === 'git_log') {
      const limit = Math.min(Math.max(parseInt(input.limit, 10) || 10, 1), 50)
      let commits
      try { commits = await plugin.call('dGitProvider', 'log', { ref: 'HEAD' }) } catch (e) { return 'No git history yet (the repo may have no commits).' }
      const rows = (commits || []).slice(0, limit).map((c) => {
        const cm = c.commit || c
        const oid = (c.oid || '').slice(0, 8)
        const msg = String((cm.message || '')).split('\n')[0].slice(0, 100)
        const who = (cm.author && cm.author.name) || ''
        return `${oid} ${who ? who + ': ' : ''}${msg}`
      })
      return createToolSuccessResult({ summary: rows.length ? rows.join('\n') : 'No commits yet.' })
    }
    if (name === 'git_stage_all') {
      const approvedContext = await this._gitConfirmationContext()
      if (!approvedContext) return 'Could not identify the Git workspace. Staging cancelled.'
      try { await plugin.call('fileManager', 'saveCurrentFileChecked') } catch (e) { return 'Could not save the active editor before staging. Nothing was changed.' }
      const status = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' })
      const preConfirmScopeError = await this._gitConfirmationScopeError(approvedContext)
      if (preConfirmScopeError) return preConfirmScopeError
      const allUnstagedRows = (status || []).filter((row) => row[0] && row[2] !== row[3])
      const unstagedRows = allUnstagedRows.filter((row) => !this._isGeneratedGitPath(row[0]))
      const skippedGenerated = allUnstagedRows.length - unstagedRows.length
      const paths = unstagedRows.map((row) => row[0])
      if (!paths.length) {
        return skippedGenerated
          ? `Nothing to stage automatically; skipped ${skippedGenerated} generated/dependency file(s). Use git_stage with explicit paths if they belong in the repository.`
          : 'Nothing to stage.'
      }
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to stage source changes'),
        body: uiMessage('This will update the local Git index for {value0} source file(s):\n\n{value1}{value2}{value3}', { value0: paths.length, value1: paths.slice(0, 30).join('\n'), value2: paths.length > 30 ? uiMessage('\n… and {value0} more', { value0: paths.length - 30 }) : '', value3: skippedGenerated ? uiMessage('\n\nSkipped {value0} generated/dependency file(s).', { value0: skippedGenerated }) : '' }),
        okText: uiMessage('Stage source files')
      })
      if (!ok) return 'User rejected staging all changes — do not retry it.'
      await this._revealPlugin('gitPanel')

      // Confirmation can stay open while autosave, delete/restore, or a
      // workspace switch changes the matrix. Never execute add/rm decisions
      // derived from the pre-confirm snapshot, and never include a newly
      // appeared path that the user did not approve.
      const scopeError = await this._gitConfirmationScopeError(approvedContext)
      if (scopeError) return scopeError
      try { await plugin.call('fileManager', 'saveCurrentFileChecked') } catch (e) { return 'Could not save the active editor after confirmation. Staging cancelled.' }
      let liveStatus
      try { liveStatus = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' }) } catch (e) { return 'Could not refresh Git status after confirmation. Staging cancelled.' }
      const approvedPaths = new Set(paths)
      const liveRows = (liveStatus || []).filter((row) => approvedPaths.has(row[0]) && row[2] !== row[3])
      if (!liveRows.length) return 'Nothing left to stage after confirmation.'

      let staged = 0
      let removed = 0
      const failed = []
      for (const row of liveRows) {
        const [fp, , workdir, stage] = row
        try {
          if (workdir === 0 && stage !== 0) { await plugin.call('dGitProvider', 'rm', this._withGitConfirmationContext({ filepath: fp }, approvedContext)); removed++ } else { await plugin.call('dGitProvider', 'add', this._withGitConfirmationContext({ filepath: fp }, approvedContext)); staged++ }
        } catch (e) { failed.push(fp) }
      }
      const summary = `Staged ${staged} file(s)${removed ? `, removed ${removed}` : ''}${skippedGenerated ? `; skipped ${skippedGenerated} generated/dependency file(s)` : ''}${failed.length ? `; failed: ${failed.join(', ')}` : ''}.`
      return failed.length ? summary : createToolSuccessResult({ summary })
    }
    if (name === 'git_stage') {
      const paths = Array.isArray(input.paths) ? input.paths : (input.path ? [input.path] : [])
      if (!paths.length) return 'Provide the file path(s) to stage (paths: [...]).'
      let cleanPaths
      try { cleanPaths = paths.map((p) => this._safeWorkspacePath(p)) } catch (e) { return 'Invalid path in the stage list: ' + ((e && e.message) || e) }
      const approvedContext = await this._gitConfirmationContext()
      if (!approvedContext) return 'Could not identify the Git workspace. Staging cancelled.'
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to stage workspace files'),
        body: uiMessage('This will update the local Git index for:\n\n{value0}', { value0: cleanPaths.join('\n') }),
        okText: uiMessage('Stage files')
      })
      if (!ok) return 'User rejected staging files — do not retry it.'
      await this._revealPlugin('gitPanel')
      const scopeError = await this._gitConfirmationScopeError(approvedContext)
      if (scopeError) return scopeError
      try { await plugin.call('fileManager', 'saveCurrentFileChecked') } catch (e) { return 'Could not save the active editor after confirmation. Staging cancelled.' }
      // A file deleted from the workdir must be `rm`'d from the index, not
      // `add`ed (add throws on a missing file) — mirror git_stage_all's split.
      let status = []
      try { status = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' }) || [] } catch (e) { status = [] }
      const deleted = new Set((status).filter((r) => r[2] === 0 && r[3] !== 0).map((r) => r[0]))
      const staged = []
      const failed = []
      for (const fp of cleanPaths) {
        try {
          if (deleted.has(fp)) await plugin.call('dGitProvider', 'rm', this._withGitConfirmationContext({ filepath: fp }, approvedContext))
          else await plugin.call('dGitProvider', 'add', this._withGitConfirmationContext({ filepath: fp }, approvedContext))
          staged.push(fp)
        } catch (e) { failed.push(`${fp} (${(e && e.message) || e})`) }
      }
      if (!staged.length) return 'Could not stage: ' + failed.join('; ')
      const summary = `Staged ${staged.length} file(s): ${JSON.stringify(staged)}${failed.length ? `. Failed: ${failed.join('; ')}` : ''}.`
      return failed.length ? summary : createToolSuccessResult({ summary })
    }
    if (name === 'git_commit') {
      const message = String(input.message || '').trim()
      if (!message) return 'Provide a non-empty commit message.'
      const author = this._gitAuthor()
      if (!author) return 'Set a Git author name and email in the Git panel before committing.'
      await this._revealPlugin('gitPanel')
      const approvedContext = await this._gitConfirmationContext()
      if (!approvedContext) return 'Could not identify the Git workspace. Commit cancelled.'
      let stagedSnapshot
      try { stagedSnapshot = await this._gitStagedSnapshot(plugin) } catch (e) {
        return 'Could not read the staged Git changes before confirmation. Commit cancelled.'
      }
      if (!stagedSnapshot.paths.length) return 'Nothing is staged. Stage at least one change before committing.'
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to commit the staged changes'),
        body: uiMessage('Commit message:\n\n{value0}\n\nStaged files:\n{value1}{value2}', { value0: message, value1: stagedSnapshot.paths.slice(0, 30).join('\n'), value2: (stagedSnapshot.paths.length > 30 ? uiMessage('\n… and {value0} more', { value0: stagedSnapshot.paths.length - 30 }) : '') }),
        okText: uiMessage('Commit')
      })
      if (!ok) return 'User rejected the commit — do not retry it.'
      const scopeError = await this._gitConfirmationScopeError(approvedContext)
      if (scopeError) return scopeError
      let liveStagedSnapshot
      try { liveStagedSnapshot = await this._gitStagedSnapshot(plugin) } catch (e) {
        return 'Could not re-check the staged Git changes after confirmation. Commit cancelled.'
      }
      if (liveStagedSnapshot.fingerprint !== stagedSnapshot.fingerprint) {
        return 'The staged Git scope changed while confirmation was open. Commit cancelled; review the Git panel and confirm again.'
      }
      // isomorphic-git requires an author. Use the identity the user configured
      // in the Git panel (or their connected GitHub identity), never a product
      // placeholder that makes the resulting history misleading.
      // The provider owns the workspace/branch mutation lease and returns the
      // oid of the exact commit it created. Unscoped before/after log reads can
      // race a workspace switch and misreport another repository's HEAD.
      try {
        const oid = await plugin.call('dGitProvider', 'commit', this._withGitConfirmationContext({ message, author }, approvedContext))
        if (!oid) return 'Commit did not complete (Git returned no commit id). Try again or check the Git panel.'
        return `Committed (${String(oid).slice(0, 8)}): ${message}`
      } catch (e) {
        return 'Commit failed: ' + ((e && e.message) || e)
      }
    }
    if (name === 'git_create_branch') {
      const branch = String(input.name || '').trim()
      if (!branch || /[\s~^:?*[\\]/.test(branch)) return 'Provide a valid branch name (no spaces or ~^:?*[\\ characters).'
      await this._revealPlugin('gitPanel')
      const approvedContext = await this._gitConfirmationContext()
      if (!approvedContext) return 'Could not identify the Git workspace. Branch creation cancelled.'
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to create and switch to branch "{value0}"', { value0: branch }),
        body: uiMessage('Switching branches can change files in your working tree.'),
        okText: uiMessage('Create branch')
      })
      if (!ok) return 'User rejected the branch creation — do not retry it.'
      const scopeError = await this._gitConfirmationScopeError(approvedContext)
      if (scopeError) return scopeError
      try {
        // Creating and checking out the ref in one operation only moves HEAD;
        // a separate checkout can silently erase staged changes.
        await plugin.call('dGitProvider', 'branch', this._withGitConfirmationContext({ ref: branch, checkout: true }, approvedContext))
        return `Created and switched to branch "${branch}".`
      } catch (e) { return 'Branch creation failed: ' + ((e && e.message) || e) }
    }
    if (name === 'git_checkout') {
      const branch = String(input.branch || '').trim()
      if (!branch) return 'Provide the branch name to switch to.'
      await this._revealPlugin('gitPanel')
      const approvedContext = await this._gitConfirmationContext()
      if (!approvedContext) return 'Could not identify the Git workspace. Branch switch cancelled.'
      // Must already exist — creating a branch is git_create_branch's job.
      let branches = []
      try { branches = await plugin.call('dGitProvider', 'branches', {}) || [] } catch (e) { branches = [] }
      const names = branches.map((b) => (b && b.name) ? b.name : b)
      if (!names.includes(branch)) {
        return `No local branch "${branch}". Existing branches: ${JSON.stringify(names)}. To make a new branch use git_create_branch.`
      }
      const current = approvedContext.branch
      if (current === branch) return `Already on branch "${branch}".`
      // isomorphic-git 1.36 silently overwrites staged changes and unstaged
      // deletions. With no stash tool, never offer a continue-anyway path.
      let status
      try {
        await plugin.call('fileManager', 'saveCurrentFileChecked')
        status = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' })
      } catch (e) {
        return 'Could not verify that the working tree is clean. Branch switch cancelled; retry after refreshing Git.'
      }
      const dirty = (status || []).filter((row) => {
        const [, head, workdir, stage] = row
        return stage !== head || workdir !== stage
      })
      if (dirty.length) {
        return `Refusing to switch branches with ${dirty.length} uncommitted change(s). Commit or discard them first; staging alone does not protect them.`
      }
      const preConfirmScopeError = await this._gitConfirmationScopeError(approvedContext)
      if (preConfirmScopeError) return preConfirmScopeError
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to switch to branch "{value0}"', { value0: branch }),
        body: uiMessage('Checkout replaces the working-tree files with branch "{value0}".', { value0: branch }),
        okText: uiMessage('Switch branch')
      })
      if (!ok) return 'User rejected the branch switch — do not retry it.'
      const scopeError = await this._gitConfirmationScopeError(approvedContext)
      if (scopeError) return scopeError
      try {
        await plugin.call('dGitProvider', 'checkout', this._withGitConfirmationContext({ ref: branch }, approvedContext))
        return `Switched to branch "${branch}".`
      } catch (e) { return 'Branch switch failed: ' + ((e && e.message) || e) }
    }
    if (name === 'git_push') {
      await this._revealPlugin('gitPanel')
      const approvedContext = await this._gitConfirmationContext()
      if (!approvedContext) return 'Could not identify the Git workspace. Push cancelled.'
      let branch = String(input.branch || '').trim()
      if (!branch) branch = approvedContext.branch
      const force = input.force === true
      // A push is OUTWARD-FACING (publishes commits to the remote) — confirm.
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to PUSH {value0} to the remote', { value0: branch || uiMessage('the current branch') }),
        body: uiMessage('Publishes your local commits to the configured remote (origin).{value0}\n\nYou must have connected GitHub and added a remote first.', { value0: force ? uiMessage('\n\n⚠️ FORCE push — this can overwrite/erase remote history.') : '' }),
        okText: force ? uiMessage('Force push') : uiMessage('Push')
      })
      if (!ok) return 'User rejected the push — do not retry it.'
      const scopeError = await this._gitConfirmationScopeError(approvedContext)
      if (scopeError) return scopeError
      try {
        const res = await plugin.call('dGitProvider', 'pushRemote', this._withGitRemoteConfirmationContext({ branch: branch || undefined, force }, approvedContext))
        if (res && res.ok === false) return 'Push failed: ' + ((res.error && (res.error.message || res.error)) || 'rejected — a non-fast-forward push needs a git_pull first (or force).')
        return `Pushed ${branch || 'the current branch'} to the remote.`
      } catch (e) { return 'Push failed: ' + ((e && e.message) || e) + ' — connect GitHub and add a remote (origin) first.' }
    }
    if (name === 'git_pull') {
      const author = this._gitAuthor()
      if (!author) return 'Set a Git author name and email in the Git panel before pulling.'
      await this._revealPlugin('gitPanel')
      const approvedContext = await this._gitConfirmationContext()
      if (!approvedContext) return 'Could not identify the Git workspace. Pull cancelled.'
      let branch = String(input.branch || '').trim()
      if (!branch) branch = approvedContext.branch
      let status
      try {
        await plugin.call('fileManager', 'saveCurrentFileChecked')
        status = await plugin.call('dGitProvider', 'status', { ref: 'HEAD' })
      } catch (e) {
        return 'Could not verify that the working tree is clean. Pull cancelled; retry after refreshing Git.'
      }
      const dirty = (status || []).some((row) => {
        const [, head, workdir, stage] = row
        return stage !== head || workdir !== stage
      })
      if (dirty) return 'Refusing to pull with uncommitted changes. Commit or discard them first; staging alone does not protect them.'
      const preConfirmScopeError = await this._gitConfirmationScopeError(approvedContext)
      if (preConfirmScopeError) return preConfirmScopeError
      // A pull fetches + MERGES remote changes into the working tree (can
      // overwrite local files / create merge commits) — confirm.
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to PULL {value0} from the remote', { value0: branch || uiMessage('the current branch') }),
        body: uiMessage('Fetches and merges remote changes into your working tree. This can overwrite local files and create a merge commit.\n\nYou must have connected GitHub and added a remote first.'),
        okText: uiMessage('Pull')
      })
      if (!ok) return 'User rejected the pull — do not retry it.'
      const scopeError = await this._gitConfirmationScopeError(approvedContext)
      if (scopeError) return scopeError
      try {
        await plugin.call('dGitProvider', 'pullRemote', this._withGitRemoteConfirmationContext({ branch: branch || undefined, author }, approvedContext))
        return `Pulled ${branch || 'the current branch'} from the remote.`
      } catch (e) { return 'Pull failed: ' + ((e && e.message) || e) + ' — connect GitHub and add a remote (origin) first.' }
    }
    if (name === 'git_clone') {
      const url = String(input.url || '').trim()
      if (!url) return 'Provide the https repository URL to clone.'
      if (!/^https:\/\//i.test(url)) return 'Provide a full https:// repository URL (e.g. https://github.com/owner/repo.git).'
      await this._revealPlugin('gitPanel')
      // Clone creates a NEW workspace and switches to it (the current workspace
      // is untouched) — confirm, since it changes what the user is looking at.
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to clone a repository'),
        body: uiMessage('Clone {value0} into a new workspace and switch to it. Your current workspace stays intact.\n\nPrivate repositories need "Connect to GitHub" first.', { value0: url }),
        okText: uiMessage('Clone')
      })
      if (!ok) return 'User rejected the clone — do not retry it.'
      try {
        const res = await this._withApprovedWorkspaceTransition(null,
          transitionId => plugin.call('gitPanel', 'aiClone', { url, transitionId }), { clone: true })
        if (!res || res.ok === false) return 'Clone failed: ' + ((res && res.message) || 'unknown error')
        return `Cloned ${url} into workspace "${res.workspace}" and switched to it.`
      } catch (e) { return 'Clone failed: ' + ((e && e.message) || e) }
    }
    if (name === 'debug_transaction') {
      const tx = String(input.tx_hash || '').trim()
      if (!tx) return 'Provide a transaction hash to debug.'
      try {
        await this._revealPlugin('debugger', { strict: true })
        const trace = await plugin.call('debugger', 'getTrace', tx)
        if (!trace || (!Array.isArray(trace) && !Array.isArray(trace.structLogs))) {
          throw new Error('The provider returned no usable execution trace.')
        }
        await plugin.call('debugger', 'debug', tx)
        const steps = Array.isArray(trace) ? trace : trace.structLogs
        const summary = this._summarizeTrace(steps, trace)
        return createToolSuccessResult({ summary: `Opened the Debugger on ${tx.slice(0, 12)}…: ${summary} Step through it in the Debugger panel.` })
      } catch (error) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Could not open the debugger: ' + (error.message || String(error)),
          retryable: false,
          userAction: 'Check the reported loading or provider error, then explicitly retry Debug. No transaction was sent.'
        })
      }
    }
    if (name === 'list_accounts') {
      await this._revealPlugin('udapp')
      let res
      try { res = await plugin.call('udapp', 'aiListAccounts') } catch (e) { return 'Could not list accounts: ' + ((e && e.message) || e) }
      if (!res || res.ok === false) return (res && res.message) || 'No accounts available.'
      const env = res.environment === 'injected' ? 'Injected wallet' : (res.environment === 'vm' ? 'JavaScript VM (Tron)' : res.environment)
      const lines = res.accounts.map((a, i) => `${i}: ${a.address}${a.balanceTrx != null ? ` — ${a.balanceTrx} TRX` : ''}`)
      return createToolSuccessResult({ summary: `Accounts (env: ${env}):\n${lines.join('\n')}` })
    }
    if (name === 'get_balance') {
      const address = String(input.address || '').trim()
      if (!address) return 'Provide the address to check the balance of.'
      await this._revealPlugin('udapp')
      try {
        const res = await plugin.call('udapp', 'aiGetBalance', { address })
        if (!res || res.ok === false) return (res && res.message) || 'Could not read the balance.'
        return createToolSuccessResult({ summary: `${res.address}: ${res.balanceTrx} TRX` })
      } catch (e) { return 'Could not read the balance: ' + ((e && e.message) || e) }
    }
    if (name === 'get_environment') {
      await this._revealPlugin('udapp')
      try {
        const env = await plugin.call('udapp', 'aiGetEnvironment')
        if (!env || env.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NETWORK_UNAVAILABLE,
            summary: (env && env.message) || 'Could not read the execution environment.',
            retryable: false,
            userAction: 'Check Deploy & Run and run get_environment again.'
          })
        }
        const network = env.network || {}
        const walletState = env.provider === 'vm' && env.walletState === 'not_applicable'
          ? 'not checked — Deploy & Run is using the local VM; this does not mean TronLink is disconnected'
          : (env.walletState || 'unknown')
        const summary = [
          `Deploy & Run provider: ${env.provider || 'unknown'}`,
          `Network: ${network.name || 'Unknown'}${network.id ? ` (${network.id})` : ''}${network.known ? '' : ' — unverified/unknown'}${network.stale ? ' — stale' : ''}`,
          `Wallet: ${walletState}`,
          `Selected account: ${env.selectedAccount || '(none)'}`,
          `Available accounts: ${Array.isArray(env.accounts) ? env.accounts.length : 0}`,
          env.providerTransition?.pending ? `Environment switch still pending: selected ${env.providerTransition.selectedProvider || 'unknown'}, active ${env.providerTransition.activeProvider || env.provider || 'unknown'}` : null,
          env.endpoint ? `Endpoint: ${env.endpoint}` : null,
          env.error ? `Network error: ${env.error}` : null
        ].filter(Boolean).join('\n')
        const expectedNetwork = this._activeAiToolContext?.expectedNetwork
        const environmentData = {
          provider: env.provider || null,
          networkId: network.id || null,
          networkKnown: network.known === true,
          networkStale: network.stale === true,
          walletState: env.walletState || 'unknown',
          hasSelectedAccount: Boolean(env.selectedAccount),
          providerTransitionPending: env.providerTransition?.pending === true
        }
        if (expectedNetwork === 'nile') {
          const readinessIssue = getNileEnvironmentReadinessIssue(env)
          if (readinessIssue) {
            const code = readinessIssue.kind === 'wallet'
              ? AI_TOOL_ERROR_CODE.WALLET_LOCKED
              : (readinessIssue.kind === 'network' ? AI_TOOL_ERROR_CODE.NETWORK_UNAVAILABLE : AI_TOOL_ERROR_CODE.NOT_READY)
            return createToolErrorResult({
              code,
              summary,
              retryable: false,
              userAction: readinessIssue.userAction
            })
          }
        }
        return {
          ok: true,
          code: 'OK',
          summary,
          retryable: false,
          data: { environment: environmentData }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NETWORK_UNAVAILABLE,
          summary: 'Could not read the execution environment: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Check Deploy & Run and the wallet provider, then run get_environment again.'
        })
      }
    }
    if (name === 'get_protocol_capabilities') {
      await this._revealPlugin('udapp')
      try {
        const report = await plugin.call('udapp', 'aiGetProtocolCapabilities')
        if (!report || report.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NETWORK_UNAVAILABLE,
            summary: (report && report.message) || 'Could not read protocol and node capabilities.',
            retryable: true,
            userAction: 'Check Deploy & Run and retry the read-only capability check.'
          })
        }
        const environment = report.environment || {}
        const network = environment.network || {}
        const protocol = report.protocol || {}
        const node = report.node || {}
        const apiLines = Object.entries(report.apis || {}).map(([id, state]) => `${id}: ${state.status || 'unknown'}`).join(', ')
        const dependencyLines = (report.artifact?.dependencies || []).map((dependency) => `${dependency.id} (${dependency.upgrade})`).join(', ') || 'none detected'
        const executionPathLines = (report.protocol?.executionPaths || []).map((path) => `${path.id}: ${path.verification || 'unknown'}`).join(', ') || 'not checked'
        const conditionalLines = (report.conditional?.capabilities || []).map((capability) => `${capability.id}: ${capability.status || 'not-ready'}`).join(', ') || 'not checked'
        const summary = [
          `Provider: ${environment.provider || 'unknown'}`,
          `Network: ${network.name || 'Unknown'}${network.id ? ` (${network.id})` : ''}`,
          `Node: ${node.codeVersion || 'unavailable'}${node.javaVersion ? ` / Java ${node.javaVersion}` : ''}${node.block ? ` / block ${node.block}` : ''}`,
          `Protocol activation: Prague ${protocol.prague?.status || 'unknown'}, Osaka ${protocol.osaka?.status || 'unknown'}`,
          `APIs: ${apiLines || 'not checked'}`,
          `Node-sensitive execution paths: ${executionPathLines}`,
          `Compiled artifact dependencies: ${dependencyLines}`,
          `Conditional roadmap capabilities: ${conditionalLines}`
        ].join('\n')
        return {
          ok: true,
          code: 'OK',
          summary,
          retryable: false,
          data: {
            environment: {
              provider: environment.provider || null,
              networkId: network.id || null,
              networkName: network.name || null,
              endpoint: environment.endpoint || null
            },
            node,
            apis: report.apis || {},
            protocol,
            artifact: report.artifact || { dependencies: [], limitations: [] },
            conditional: report.conditional || null
          }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NETWORK_UNAVAILABLE,
          summary: 'Could not read protocol and node capabilities: ' + ((e && e.message) || e),
          retryable: true,
          userAction: 'Check Deploy & Run and retry the read-only capability check.'
        })
      }
    }
    if (name === 'list_experimental_capabilities') {
      await this._revealPlugin('udapp')
      try {
        const report = await plugin.call('udapp', 'aiGetConditionalCapabilities')
        if (!report || report.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: report?.message || 'Could not read the conditional TRON capability matrix.',
            retryable: false,
            userAction: 'Retry the read-only capability check after Deploy & Run is ready.'
          })
        }
        const capabilities = Array.isArray(report.capabilities) ? report.capabilities : []
        const lines = capabilities.map((capability) => {
          const missing = capability.missingPrerequisites?.length ? `; missing: ${capability.missingPrerequisites.join(', ')}` : ''
          const fallback = capability.fallback?.label ? `; fallback: ${capability.fallback.label}` : ''
          const decision = capability.decisionReason ? `; ${capability.decisionReason}` : ''
          return `${capability.id}: ${capability.status || 'not-ready'}${decision}${missing}${fallback}`
        }).join('\n')
        return {
          ok: true,
          code: 'OK',
          summary: `${report.summary?.message || 'Conditional roadmap capability matrix'}\n${lines || 'No conditional capabilities are registered.'}\nNo conditional feature is enabled by this diagnostic.`,
          retryable: false,
          data: { schemaVersion: report.schemaVersion, source: report.source, generatedAt: report.generatedAt, summary: report.summary, capabilities }
        }
      } catch (error) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Could not read the conditional TRON capability matrix.',
          retryable: false,
          userAction: 'Retry the read-only capability check after Deploy & Run is ready.'
        })
      }
    }
    if (name === 'preview_workspace_bundle' || name === 'import_workspace_bundle' || name === 'export_workspace_bundle') {
      if (name === 'export_workspace_bundle') {
        let bundle
        try { bundle = await plugin.call('fileManager', 'exportWorkspaceBundle') } catch (error) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Workspace export failed: ' + ((error && error.message) || error), retryable: false, userAction: 'Open a browser workspace and retry the read-only export.' })
        }
        if (!bundle?.manifest || !bundle?.files) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'The active workspace did not return a valid portable bundle.', retryable: false, userAction: 'Check the active workspace and retry.' })
        const safeName = String(bundle.manifest.workspaceName || 'workspace').replace(/[^a-z0-9._-]+/gi, '-').slice(0, 64) || 'workspace'
        try {
          const href = URL.createObjectURL(new Blob([JSON.stringify({ manifest: bundle.manifest, files: bundle.files }, null, 2)], { type: 'application/json;charset=utf-8' }))
          const link = document.createElement('a')
          link.href = href
          link.download = `tronide-workspace-${safeName}.json`
          link.style.display = 'none'
          document.body.appendChild(link)
          link.click()
          link.remove()
          setTimeout(() => URL.revokeObjectURL(href), 0)
        } catch (error) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'The bundle was prepared but the browser download could not start.', retryable: false, userAction: 'Use the browser download permission or export again.' })
        }
        const skipped = Array.isArray(bundle.warnings) ? bundle.warnings : []
        const warnings = Array.isArray(bundle.safetyWarnings) ? bundle.safetyWarnings : []
        return { ok: true, code: 'OK', summary: `Exported ${bundle.manifest.fileCount} text file(s) from workspace "${bundle.manifest.workspaceName}" as a versioned hand-off download. Known credential containers and detected credential literals were excluded; review the download before sharing.${skipped.length ? ` Excluded ${skipped.length} sensitive/generated/binary item(s).` : ''}${warnings.length ? ` Included ${warnings.length} file(s) with ambiguous values requiring review: ${warnings.slice(0, 32).map(item => item.path).join(', ')}.` : ''}`, retryable: false, data: { manifest: bundle.manifest, skipped: skipped.slice(0, 32), warnings: warnings.slice(0, 32) } }
      }
      let path
      try { path = this._safeWorkspacePath(input?.path) } catch (error) { return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'Invalid workspace bundle path: ' + ((error && error.message) || error), retryable: false, userAction: 'Pass a workspace-relative JSON file path.' }) }
      let raw
      try { raw = String((await plugin.call('fileManager', 'readFile', path)) ?? '') } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: `Could not read workspace bundle ${path}: ` + ((error && error.message) || error), retryable: false, userAction: 'Open or create a valid tronide-workspace-bundle JSON file, then retry.' })
      }
      if (raw.length > 16000000) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'The workspace bundle JSON exceeds the safe import size limit.', retryable: false, userAction: 'Export a smaller source-only bundle or remove generated files.' })
      let bundle
      try { bundle = JSON.parse(raw) } catch (error) { return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: `${path} is not valid JSON.`, retryable: false, userAction: 'Use export_workspace_bundle to create a versioned JSON hand-off.' }) }
      const options = { targetPrefix: input?.target_prefix, ...(name === 'import_workspace_bundle' ? { conflict: input?.conflict } : {}) }
      let preview
      try { preview = await plugin.call('fileManager', 'previewWorkspaceBundle', bundle, options) } catch (error) { return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Workspace bundle validation failed: ' + ((error && error.message) || error), retryable: false, userAction: 'Inspect the bundle format and retry the read-only preview.' }) }
      if (!preview?.ok) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: `Workspace bundle ${path} is not importable: ${(preview?.errors || []).join(' ')}`, retryable: false, userAction: 'Fix the manifest/content hash or export a fresh bundle.' })
      const previewLines = joinUiMessages((preview.files || []).slice(0, 120).map((item) => uiMessage('- {path} ({chars} chars, {action})', { path: item.targetPath, chars: item.chars, action: uiMessage(item.conflict ? 'conflict' : 'add') })), '\n')
      const previewSummary = uiMessage('Bundle from workspace "{workspace}": {files} file(s), {additions} addition(s), {replacements} replacement(s).{hint}', { workspace: preview.manifest?.workspaceName || uiMessage('unknown'), files: preview.summary?.fileCount || 0, additions: preview.summary?.additions || 0, replacements: preview.summary?.replacements || 0, hint: preview.files?.length > 120 ? uiMessage(' File list truncated.') : '' })
      if (name === 'preview_workspace_bundle') return { ok: true, code: 'OK', summary: englishMessage(previewSummary) + (englishMessage(previewLines) ? `\n${englishMessage(previewLines)}` : ''), retryable: false, data: { manifest: preview.manifest, summary: preview.summary, additions: preview.additions, replacements: preview.replacements, conflicts: preview.conflicts } }
      if (!['replace', 'skip'].includes(input?.conflict)) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'Import requires an explicit conflict policy: replace or skip.', retryable: false, userAction: 'Call import_workspace_bundle again with conflict set to replace or skip.' })
      const workspace = await this._wsName()
      if (!workspace) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'The current workspace could not be identified; no files were imported.', retryable: false, userAction: 'Open a browser workspace and retry.' })
      const mutationContext = await this._captureFileMutationContext(plugin, '/')
      if (!mutationContext) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Could not bind the current workspace version; no files were imported.', retryable: false, userAction: 'Restore a stable workspace and retry the preview/import.' })
      const previous = []
      const selectedTargets = new Set((preview.files || []).filter((item) => input.conflict === 'replace' || !item.conflict).map((item) => item.targetPath))
      for (const item of (preview.files || []).filter((candidate) => selectedTargets.has(candidate.targetPath) && candidate.conflict)) {
        try { previous.push({ path: item.targetPath, exists: true, content: String((await plugin.call('fileManager', 'readFile', item.targetPath)) ?? '') }) } catch (error) { return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: `Could not read ${item.targetPath} before import; no files were written.`, retryable: false, userAction: 'Re-run the preview after checking the conflicting file.' }) }
      }
      const approved = await this._confirmToolAction({
        title: uiMessage('AI wants to IMPORT a workspace bundle'),
        body: uiMessage('{value0}\nTarget folder: {value1}\nConflict policy: {value2}\n\n{value3}\n\nImport is text-only and does not execute scripts, install packages, import wallet/API credentials, or change chain state. Partial writes are rolled back when possible; undo_last_change can restore this import.', { value0: previewSummary, value1: input?.target_prefix || uiMessage('(workspace root)'), value2: uiMessage(input.conflict), value3: preview.files?.length ? previewLines : uiMessage('(no files)') }),
        okText: uiMessage('Import bundle')
      })
      if (!approved) return 'User rejected workspace bundle import — no files were written.'
      let currentRaw
      try { currentRaw = String((await plugin.call('fileManager', 'readFile', path)) ?? '') } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: `Could not re-read ${path} after confirmation; no files were imported.`, retryable: false, userAction: 'Run preview_workspace_bundle again against the current bundle file.' })
      }
      if (currentRaw !== raw) return `${path} changed while the confirmation was open — no files were imported. Re-run preview against the current bundle.`
      if (this._activeAiToolContext?.signal?.aborted) return 'Workspace bundle import stopped before execution — no files were written.'
      let imported
      try { imported = await plugin.call('fileManager', 'importWorkspaceBundle', bundle, { ...options, previewId: preview.previewId }) } catch (error) { return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Workspace bundle import failed: ' + ((error && error.message) || error), retryable: false, userAction: 'Inspect the workspace and import result before retrying.' }) }
      if (!imported?.ok) return createToolErrorResult({ code: imported?.code || AI_TOOL_ERROR_CODE.NOT_READY, summary: imported?.message || imported?.error || 'Workspace bundle import did not complete.', retryable: false, userAction: 'Run preview_workspace_bundle again; if a rollback error is reported, inspect those paths before retrying.' })
      const contentByTarget = new Map((preview.files || []).map((item) => [item.targetPath, bundle.files[item.sourcePath]]))
      const writtenContents = (imported.written || []).map((targetPath) => ({ path: targetPath, exists: true, content: contentByTarget.get(targetPath) }))
      this._pushUndo({ op: 'exported', dir: input?.target_prefix || '/', written: writtenContents.map((item) => item.path), writtenContents, prev: previous.filter((item) => writtenContents.some((written) => written.path === item.path)), workspace, mutationContext })
      return { ok: true, code: 'OK', summary: `${imported.message || `Imported ${imported.written?.length || 0} file(s).`} The bundle was validated before writing, no scripts or credentials were imported, and undo_last_change can restore replaced files.`, retryable: false, data: { manifest: preview.manifest, written: imported.written || [], skipped: imported.skipped || [], createdDirs: imported.createdDirs || [] } }
    }
    if (name === 'list_mcp_connections') {
      const connections = this._mcpConnectionManager.listConnections()
      const catalog = this._mcpConnectionManager.listServiceCatalog()
      const connectionLines = connections.length
        ? connections.map((connection) => `${connection.id}: ${connection.name} — ${connection.serviceId}, ${connection.url}, tools: ${connection.allowedTools.join(', ')}`).join('\n')
        : '(none registered)'
      const catalogLines = catalog.map((service) => `${service.id}: ${service.title} — read-only tools: ${service.allowedTools.join(', ')}`).join('\n')
      return {
        ok: true,
        code: 'OK',
        summary: `Registered MCP connections (credentials are never stored):\n${connectionLines}\n\nSupported TRON service catalog:\n${catalogLines}`,
        retryable: false,
        data: { connections, catalog }
      }
    }
    if (name === 'inspect_mcp_connection') {
      const id = String(input.id || '').trim()
      if (!id) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'Provide a registered MCP connection id.', retryable: false, userAction: 'Run list_mcp_connections first.' })
      try {
        const report = await this._mcpConnectionManager.inspectConnection(id, { probe: input.probe !== false, signal: this._activeAiToolContext?.signal })
        if (!report.ok && report.code === 'MCP_RESPONSE_TOO_LARGE') return { ok: false, code: 'MCP_RESPONSE_TOO_LARGE', summary: 'MCP response exceeds the 256 KiB limit.', retryable: false, userAction: 'Narrow the query or ask the MCP server for fewer results, then try again.' }
        if (!report.ok && report.code === 'MCP_NOT_FOUND') return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: report.summary, retryable: false, userAction: 'Run list_mcp_connections and use a registered id.' })
        const health = report.health || {}
        const safeTools = health.safeTools || []
        const blockedTools = health.blockedTools || []
        const summary = `${report.summary}\nConnection: ${report.connection?.name || id} (${report.connection?.serviceId || 'unknown'})\nEndpoint: ${report.connection?.url || 'unknown'}\nHealth: ${health.status || 'unknown'}${health.latencyMs != null ? `, ${health.latencyMs} ms` : ''}\nAllowed discovered tools: ${safeTools.length ? safeTools.join(', ') : 'none'}${blockedTools.length ? `\nBlocked remote tools: ${blockedTools.join(', ')}` : ''}\nCredentials: never returned or persisted.`
        return { ok: report.ok, code: report.code, summary, retryable: false, data: { connection: report.connection, service: report.service, health } }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'MCP inspection failed without exposing remote details.', retryable: false, userAction: 'Check the registered HTTPS/loopback endpoint and retry the bounded health check.' })
      }
    }
    if (name === 'call_mcp_readonly') {
      const id = String(input.id || '').trim()
      const toolName = String(input.tool || '').trim()
      if (!id || !toolName) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'Provide an MCP connection id and tool name.', retryable: false, userAction: 'Run list_mcp_connections and inspect_mcp_connection first.' })
      const connection = this._mcpConnectionManager.getConnection(id)
      if (!connection) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'The MCP connection is not registered.', retryable: false })
      let prepared
      try {
        prepared = this._mcpConnectionManager.prepareArguments(input.arguments || {})
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: error.message, retryable: false })
      }
      const approved = await this._confirmToolAction({
        title: uiMessage('Review MCP outbound arguments'),
        body: uiMessage('Endpoint: {endpoint}\nTool: {tool}\nSize: {bytes} bytes\n\nArguments:\n{arguments}\n\nOnly send public data. Review the entire preview: automatic checks cannot identify every secret or private source fragment.', { endpoint: connection.url, tool: toolName, bytes: prepared.bytes, arguments: prepared.preview }),
        okText: uiMessage('Send approved arguments')
      })
      if (!approved) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.USER_REJECTED, summary: 'MCP arguments were not sent.', retryable: false })
      if (this._activeAiToolContext?.signal?.aborted || this._mcpConnectionManager.getConnection(id) !== connection) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'MCP connection changed or the call was stopped. No arguments were sent.', retryable: false })
      try {
        const listed = await this._mcpConnectionManager.listTools(id, { signal: this._activeAiToolContext?.signal })
        if (!listed.ok && listed.code === 'MCP_RESPONSE_TOO_LARGE') return { ok: false, code: 'MCP_RESPONSE_TOO_LARGE', summary: 'MCP response exceeds the 256 KiB limit.', retryable: false, userAction: 'Narrow the query or ask the MCP server for fewer results, then try again.' }
        if (!listed.ok) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: listed.summary || 'MCP tools/list is not ready.', retryable: true, userAction: 'Inspect the MCP connection and retry after it is reachable.' })
        if (!(listed.tools || []).some((tool) => tool.name === toolName)) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: `MCP tool ${toolName} is not in the catalog-approved read-only tool list.`, retryable: false, userAction: 'Use a tool returned by tools/list.' })
        if (this._mcpConnectionManager.getConnection(id) !== connection) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'MCP connection changed. Approve the new endpoint before sending arguments.', retryable: false })
        const result = await this._mcpConnectionManager.callReadonlyTool(id, toolName, prepared.arguments, { signal: this._activeAiToolContext?.signal })
        if (!result.ok && result.code === 'MCP_RESPONSE_TOO_LARGE') return { ok: false, code: 'MCP_RESPONSE_TOO_LARGE', summary: 'MCP response exceeds the 256 KiB limit.', retryable: false, userAction: 'Narrow the query or ask the MCP server for fewer results, then try again.' }
        if (!result.ok && result.code === 'MCP_TOOL_ERROR') return { ok: false, code: result.code, summary: result.summary, retryable: false, data: { tool: toolName, result: result.result, dataSource: result.dataSource } }
        if (!result.ok) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: result.summary || 'MCP read-only call failed.', retryable: false, userAction: 'Inspect the MCP connection/session and retry only after the protocol is ready.' })
        return { ok: true, code: 'OK', summary: `MCP ${toolName} completed through the read-only protocol session.`, retryable: false, data: { tool: toolName, result: result.result, dataSource: result.dataSource } }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'MCP read-only call failed without exposing remote details.', retryable: false, userAction: 'Inspect the registered MCP connection and retry.' })
      }
    }
    if (name === 'add_mcp_connection') {
      const config = {
        id: input.id,
        name: input.name,
        serviceId: input.service_id,
        url: input.url,
        allowedTools: input.allowed_tools,
        enabled: true
      }
      let normalized
      try {
        const { sanitizeMCPConnectionConfig } = await import('../../services/ai-mcp-connection-manager.js')
        normalized = sanitizeMCPConnectionConfig(config)
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: error?.message || 'MCP connection configuration is invalid.', retryable: false, userAction: 'Use a supported service id and an HTTPS/loopback endpoint without credentials or query strings.' })
      }
      const approved = await this._confirmToolAction({
        title: uiMessage('AI wants to register MCP connection {value0}', { value0: normalized.id }),
        body: uiMessage('Service: {value0}\nName: {value1}\nEndpoint: {value2}\nAllowed read-only tools: {value3}\n\nOnly local metadata is saved. Credentials, authorization headers, private keys, wallet sessions, shell commands, file writes, and chain writes are not accepted by this connection manager.', { value0: normalized.serviceId, value1: normalized.name, value2: normalized.url, value3: normalized.allowedTools.join(', ') }),
        okText: uiMessage('Register connection')
      })
      if (!approved) return 'User rejected MCP connection registration — nothing was saved.'
      if (this._activeAiToolContext?.signal?.aborted) return 'MCP connection registration stopped before saving — nothing changed.'
      try {
        const saved = this._mcpConnectionManager.saveConnection(normalized)
        return { ok: true, code: 'OK', summary: `Registered ${saved.name} (${saved.serviceId}) at ${saved.url}. Credentials are not stored; run inspect_mcp_connection to perform a bounded health check.`, retryable: false, data: { connection: saved } }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'MCP connection was not saved: ' + (error?.message || error), retryable: false, userAction: 'Remove an unused connection or choose another id, then retry.' })
      }
    }
    if (name === 'remove_mcp_connection') {
      const id = String(input.id || '').trim()
      const existing = this._mcpConnectionManager.getConnection(id)
      if (!existing) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'The MCP connection is not registered.', retryable: false, userAction: 'Run list_mcp_connections and choose an existing id.' })
      const approved = await this._confirmToolAction({
        title: uiMessage('AI wants to remove MCP connection {value0}', { value0: id }),
        body: uiMessage('Removes only the local metadata for {value0} ({value1}). It does not revoke remote credentials or change the remote service.', { value0: existing.name, value1: existing.url }),
        okText: uiMessage('Remove connection')
      })
      if (!approved) return 'User rejected MCP connection removal — nothing changed.'
      if (this._activeAiToolContext?.signal?.aborted) return 'MCP connection removal stopped before saving — nothing changed.'
      const removed = this._mcpConnectionManager.removeConnection(id)
      return removed.removed
        ? { ok: true, code: 'OK', summary: `Removed local MCP connection ${id}.`, retryable: false, data: removed }
        : createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'The MCP connection was changed before removal.', retryable: false, userAction: 'Run list_mcp_connections again.' })
    }
    if (name === 'run_tronbox_task') {
      // Public builds deliberately deliver export and read-only diagnostics,
      // not a helper connection. Reject before any execution approval UI.
      return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'This public version supports TronBox export and read-only FullNode diagnostics. Local compile, test and deploy through a helper are not available here.', retryable: false, userAction: 'Download the TronBox project and run it in your own terminal.' })
    }
    if (name === 'diagnose_fullnode') {
      await this._revealPlugin('udapp')
      try {
        const result = await plugin.call('udapp', 'aiDiagnoseFullNode')
        if (!result || result.ok === false) {
          const code = result?.code === 'FULLNODE_TIMEOUT' ? AI_TOOL_ERROR_CODE.TIMEOUT : AI_TOOL_ERROR_CODE.NOT_READY
          return createToolErrorResult({ code, summary: result?.message || 'FullNode diagnostics are not ready.', retryable: true, userAction: 'Select an injected or configured FullNode and retry the read-only diagnostic.' })
        }
        return { ok: true, code: 'OK', summary: `FullNode diagnostic completed${result.endpoint ? ` for ${result.endpoint}` : ''}. Node identity and chain-parameter availability were read without changing network or wallet state.`, retryable: false, data: result }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'FullNode diagnostics failed without exposing provider details.', retryable: true, userAction: 'Check the active read-only node and retry.' })
      }
    }
    if (name === 'build_zk_teaching_package') {
      try {
        const { fetchGroth16TeachingPackage, GROTH16_TEACHING_BASE_PATH } = await import('../../services/zk-groth16-teaching-kit.js')
        const packageData = await fetchGroth16TeachingPackage()
        const textFiles = Object.fromEntries(Object.entries(packageData.files)
          .filter(([, content]) => typeof content === 'string')
          .map(([path, content]) => [path, content.slice(0, 20000)]))
        return {
          ok: true,
          code: 'OK',
          summary: `Downloaded and integrity-checked the fixed Groth16 teaching package ${packageData.manifest.version}. It includes a real valid proof, a tampered negative proof, and local TVM verification; no secret, wallet, verifier deployment, or chain request was used.`,
          retryable: false,
          data: { manifest: packageData.manifest, package: { basePath: GROTH16_TEACHING_BASE_PATH, loadedBytes: packageData.loadedBytes, fileCount: Object.keys(packageData.files).length }, textFiles }
        }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: error?.message || 'The local Groth16 teaching package could not be downloaded.', retryable: true, userAction: 'Retry after the static teaching assets are available; do not provide a secret.' })
      }
    }
    if (name === 'run_protocol_diff') {
      try {
        const { createProtocolLocalAdapter, getProtocolDiffFixture, runProtocolDiffFixture, runProtocolDiffSuite, PROTOCOL_DIFF_FIXTURES } = await import('../../services/tron-protocol-diff.js')
        const fixtureId = input.fixture_id ? String(input.fixture_id).trim() : ''
        if (fixtureId && !getProtocolDiffFixture(fixtureId)) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: `Unknown protocol diff fixture: ${fixtureId}.`, retryable: false, userAction: 'Use a fixture id returned by the protocol diff catalog.' })
        // This adapter computes the deterministic fixture inputs. It never
        // reads fixture.expected, which remains an independent test oracle.
        const localAdapter = createProtocolLocalAdapter()
        const result = fixtureId
          ? await runProtocolDiffFixture(fixtureId, { adapter: localAdapter, version: 'local-fixture-v1' })
          : await runProtocolDiffSuite({ adapter: localAdapter, version: 'local-fixture-v1' })
        const notVerified = result.status === 'not-verified' || result.results?.some((item) => item.status === 'local-only')
        return { ok: result.ok, code: notVerified ? 'NOT_VERIFIED' : 'OK', summary: fixtureId ? `${result.summary} This is a local fixture match; node/VM equivalence is not verified.` : `Protocol diff suite: ${result.counts.passed}/${result.counts.total} local fixture(s) matched. Node/VM equivalence is not verified without an identified java-tron adapter.`, retryable: false, data: { ...result, fixtureCatalog: PROTOCOL_DIFF_FIXTURES.map((fixture) => ({ id: fixture.id, area: fixture.area, description: fixture.description })) } }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Protocol diff fixtures could not be evaluated.', retryable: true, userAction: 'Retry the local fixture runner; connect an identified node separately for verification.' })
      }
    }
    if (name === 'get_review_mode') {
      try {
        const mode = await plugin.call('fileManager', 'getReviewMode')
        const review = mode || { enabled: false, scope: 'workspace', writes: 'allowed' }
        return { ok: true, code: 'OK', summary: `Review mode: ${review.enabled ? 'ENABLED — editor/file writes and chain writes are blocked' : 'disabled — writes use their normal permission and approval gates'}. Scope: ${review.scope || 'workspace'}.`, retryable: false, data: { reviewMode: review } }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Could not read Review mode state.', retryable: false, userAction: 'Check that the file manager is ready, then retry.' })
      }
    }
    if (name === 'set_review_mode') {
      const enabled = input.enabled === true
      const approved = await this._confirmToolAction({
        title: enabled ? uiMessage('AI wants to ENABLE Review mode') : uiMessage('AI wants to DISABLE Review mode'),
        body: enabled ? uiMessage('The active workspace becomes read-only: editor/file writes and chain writes are blocked until Review mode is disabled. Read-only inspection, compilation, and status queries remain available. This does not change wallet or network state.') : uiMessage('The active workspace will leave Review mode. Normal file permission prompts, AI approvals, and network safeguards will apply again; no write is performed by this setting change.'),
        okText: enabled ? uiMessage('Enable Review mode') : uiMessage('Disable Review mode')
      })
      if (!approved) return `User rejected ${enabled ? 'enabling' : 'disabling'} Review mode — the current setting is unchanged.`
      if (this._activeAiToolContext?.signal?.aborted) return 'Review mode change stopped before execution — the setting is unchanged.'
      try {
        const review = await this._withApprovedWorkspaceTransition(null,
          id => plugin.call('fileManager', 'setReviewMode', enabled, id), { enabled })
        return { ok: true, code: 'OK', summary: `Review mode ${review?.enabled ? 'enabled' : 'disabled'} for the active workspace.`, retryable: false, data: { reviewMode: review || null } }
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Review mode was not changed: ' + ((error && error.message) || error), retryable: false, userAction: 'Ensure the file manager is ready and retry the explicit setting change.' })
      }
    }
    if (name === 'list_vm_snapshots') {
      await this._revealPlugin('udapp')
      try {
        const result = await plugin.call('udapp', 'aiListVMSnapshots')
        if (!result || result.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'Could not list JavaScript VM snapshots.',
            retryable: false,
            userAction: 'Switch Deploy & Run to JavaScript VM, then list the snapshots again.'
          })
        }
        const snapshots = Array.isArray(result.snapshots) ? result.snapshots : []
        const lines = snapshots.map((snapshot) => {
          const execution = snapshot.execution || {}
          return `${snapshot.id}: ${snapshot.label || 'VM snapshot'}${execution.profile ? ` [${execution.profile}]` : ''}${snapshot.accountCount != null ? `, ${snapshot.accountCount} account(s)` : ''}${snapshot.source ? `, ${snapshot.source}` : ''}`
        })
        return {
          ok: true,
          code: 'OK',
          summary: lines.length ? `VM snapshots (${lines.length}):\n${lines.join('\n')}` : 'No JavaScript VM snapshots are saved.',
          retryable: false,
          data: { snapshots }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Could not list JavaScript VM snapshots: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Switch Deploy & Run to JavaScript VM, then retry.'
        })
      }
    }
    if (name === 'save_vm_snapshot') {
      await this._revealPlugin('udapp')
      const label = String(input.label || 'VM snapshot').trim().slice(0, 120) || 'VM snapshot'
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to save VM snapshot "{value0}"', { value0: label }),
        body: uiMessage('This saves the current JavaScript VM state (observed accounts, code, storage and reproduction context) locally. It never includes private keys and does not change chain state.'),
        okText: uiMessage('Save snapshot')
      })
      if (!ok) return 'User rejected the VM snapshot save — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'VM snapshot save stopped before execution — nothing was changed.'
      try {
        const result = await plugin.call('udapp', 'aiSaveVMSnapshot', { label })
        if (!result || result.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && (result.message || result.error)) || 'VM snapshot was not saved.',
            retryable: false,
            userAction: 'Switch Deploy & Run to JavaScript VM and ensure browser storage is available before retrying.'
          })
        }
        return {
          ok: true,
          code: 'OK',
          summary: `${result.message || 'VM snapshot saved.'} Snapshot id: ${result.snapshot?.id || 'unknown'}.`,
          retryable: false,
          data: { snapshot: result.snapshot || null, persisted: result.persisted === true }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'VM snapshot was not saved: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Switch Deploy & Run to JavaScript VM, then retry after reviewing the error.'
        })
      }
    }
    if (name === 'restore_vm_snapshot') {
      await this._revealPlugin('udapp')
      const id = input.id ? String(input.id).trim().slice(0, 160) : ''
      const target = id || uiMessage('the latest saved snapshot')
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to RESTORE {value0}', { value0: target }),
        body: uiMessage('This replaces the active JavaScript VM state with the selected snapshot and clears stale deployed-contract UI instances. It does not sign or broadcast a network transaction.'),
        okText: uiMessage('Restore snapshot')
      })
      if (!ok) return 'User rejected the VM snapshot restore — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'VM snapshot restore stopped before execution — the active VM was not changed.'
      try {
        const result = await plugin.call('udapp', 'aiRestoreVMSnapshot', id ? { id } : {})
        if (!result || result.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'VM snapshot was not restored.',
            retryable: false,
            userAction: 'List the available snapshots, confirm the VM fork/profile, then retry.'
          })
        }
        return {
          ok: true,
          code: 'OK',
          summary: `Restored VM snapshot ${result.id || target} (${result.mode || 'state'} mode). Deployed-instance UI state was cleared.`,
          retryable: false,
          data: { id: result.id || null, mode: result.mode || null, snapshot: result.snapshot || null }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'VM snapshot was not restored: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Confirm the snapshot belongs to the active VM fork/profile, then retry.'
        })
      }
    }
    if (name === 'export_vm_snapshot') {
      await this._revealPlugin('udapp')
      const id = input.id ? String(input.id).trim().slice(0, 160) : ''
      try {
        const result = await plugin.call('udapp', 'aiExportVMSnapshot', id ? { id } : {})
        if (!result || result.ok === false || !result.snapshot) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'No VM snapshot is available to export.',
            retryable: false,
            userAction: 'Save a JavaScript VM snapshot first, then export it.'
          })
        }
        const snapshot = result.snapshot
        const execution = snapshot.execution || {}
        const accountCount = Array.isArray(snapshot.accounts) ? snapshot.accounts.length : 0
        return {
          ok: true,
          code: 'OK',
          summary: `Exported VM snapshot ${snapshot.id || id || 'latest'} (${accountCount} account(s), ${execution.profile || 'unknown'} profile). The complete portable JSON is in data.snapshot; it contains no private keys.`,
          retryable: false,
          data: { snapshot }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'VM snapshot export failed: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'List the saved snapshots and retry the export.'
        })
      }
    }
    if (name === 'import_vm_snapshot') {
      await this._revealPlugin('udapp')
      if (!input.snapshot || typeof input.snapshot !== 'object' || Array.isArray(input.snapshot)) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.INVALID_INPUT,
          summary: 'Provide the complete VM snapshot JSON object to import.',
          retryable: false,
          userAction: 'Use export_vm_snapshot or provide a validated snapshot object.'
        })
      }
      const snapshot = input.snapshot
      const snapshotId = String(snapshot.id || 'unknown').slice(0, 160)
      const contentHash = String(snapshot.contentHash || 'not supplied').slice(0, 80)
      const accountCount = Array.isArray(snapshot.accounts) ? snapshot.accounts.length : 0
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to IMPORT VM snapshot {value0}', { value0: snapshotId }),
        body: uiMessage('This validates and restores the supplied portable snapshot ({value0} account(s), content hash {value1}). It replaces the active JavaScript VM state and clears stale deployed-contract UI instances; it never imports private keys or executes scripts.', { value0: accountCount, value1: contentHash }),
        okText: uiMessage('Import snapshot')
      })
      if (!ok) return 'User rejected the VM snapshot import — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'VM snapshot import stopped before execution — the active VM was not changed.'
      try {
        const result = await plugin.call('udapp', 'aiImportVMSnapshot', { snapshot })
        if (!result || result.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.INVALID_INPUT,
            summary: (result && result.message) || 'VM snapshot import was rejected.',
            retryable: false,
            userAction: 'Check the snapshot integrity, schema, and active VM fork/profile before retrying.'
          })
        }
        return {
          ok: true,
          code: 'OK',
          summary: `Imported VM snapshot ${result.id || snapshotId} (${result.mode || 'state'} mode). Deployed-instance UI state was cleared.`,
          retryable: false,
          data: { id: result.id || null, mode: result.mode || null, persisted: result.persisted === true, snapshot: result.snapshot || null }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.INVALID_INPUT,
          summary: 'VM snapshot import was rejected: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Check the snapshot integrity, schema, and active VM fork/profile before retrying.'
        })
      }
    }
    if (name === 'delete_vm_snapshot') {
      await this._revealPlugin('udapp')
      const id = String(input.id || '').trim().slice(0, 160)
      if (!id) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'Provide a snapshot id to delete.', retryable: false, userAction: 'Run list_vm_snapshots and pass one of its ids.' })
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to DELETE VM snapshot {value0}', { value0: id }),
        body: uiMessage('This removes the saved snapshot from the current session and local browser storage. It does not change the active VM state.'),
        okText: uiMessage('Delete snapshot')
      })
      if (!ok) return 'User rejected the VM snapshot deletion — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'VM snapshot deletion stopped before execution — nothing was changed.'
      try {
        const result = await plugin.call('udapp', 'aiDeleteVMSnapshot', { id })
        if (!result || result.ok !== true) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: `VM snapshot ${id} was not found or could not be deleted.`,
            retryable: false,
            userAction: 'List the saved snapshots and retry with an existing id.'
          })
        }
        return {
          ok: true,
          code: 'OK',
          summary: `Deleted VM snapshot ${id}. The active VM state was not changed.`,
          retryable: false,
          data: { id, memoryDeleted: result.memoryDeleted === true, localDeleted: result.localDeleted === true }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: `VM snapshot ${id} could not be deleted: ` + ((e && e.message) || e),
          retryable: false,
          userAction: 'List the saved snapshots and retry.'
        })
      }
    }
    if (name === 'list_transaction_history') {
      await this._revealPlugin('udapp')
      try {
        const result = await plugin.call('udapp', 'aiListTransactionHistory', {
          status: input.status,
          lifecycleStatus: input.lifecycle_status,
          networkId: input.network_id,
          limit: input.limit,
          allNetworks: input.all_networks === true
        })
        if (!result || result.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'Could not read local transaction history.',
            retryable: true,
            userAction: 'Check Deploy & Run and retry the history query.'
          })
        }
        const entries = Array.isArray(result.entries) ? result.entries : []
        const lines = entries.map((entry) => `${entry.hash || entry.attemptId || entry.id || '(unidentified attempt)'}: ${String(entry.lifecycleStatus || entry.status || 'unknown').toUpperCase()}${entry.networkId ? ` on ${entry.networkId}` : ''}${entry.blockNumber ? `, block ${entry.blockNumber}` : ''}${entry.actualFeeSun != null ? `, fee ${entry.actualFeeSun} SUN` : ''}${entry.eventCount ? `, events ${entry.eventCount}${entry.eventsTruncated ? ' (truncated)' : ''}` : ''}${entry.explorerUrl ? `, ${entry.explorerUrl}` : ''}`)
        return {
          ok: true,
          code: 'OK',
          summary: lines.length ? `Transaction history (${lines.length}):\n${lines.join('\n')}` : 'No matching local TRON transactions were recorded.',
          retryable: false,
          data: { context: result.context || null, scope: result.scope || null, entries }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Could not read local transaction history: ' + ((e && e.message) || e),
          retryable: true,
          userAction: 'Check Deploy & Run and retry the history query.'
        })
      }
    }
    if (name === 'clear_transaction_history') {
      await this._revealPlugin('udapp')
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to CLEAR local transaction history'),
        body: uiMessage('This deletes the browser-local transaction journal only. It does not affect any blockchain transaction, contract, wallet, or account.'),
        okText: uiMessage('Clear history')
      })
      if (!ok) return 'User rejected clearing transaction history — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'Clearing transaction history stopped before execution — nothing was changed.'
      try {
        const result = await plugin.call('udapp', 'aiClearTransactionHistory')
        if (!result || result.ok !== true) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'Transaction history was not cleared.',
            retryable: false,
            userAction: 'Check whether browser local storage is available, then retry.'
          })
        }
        return { ok: true, code: 'OK', summary: result.message || 'Transaction history cleared.', retryable: false, data: { cleared: true } }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Transaction history was not cleared: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Check browser local storage and retry.'
        })
      }
    }
    if (name === 'export_transaction_history') {
      await this._revealPlugin('udapp')
      try {
        const format = input.format === 'csv' ? 'csv' : 'json'
        const result = await plugin.call('udapp', 'aiExportTransactionHistory', {
          status: input.status,
          lifecycleStatus: input.lifecycle_status,
          networkId: input.network_id,
          limit: input.limit,
          allNetworks: input.all_networks === true,
          format
        })
        if (!result || result.ok !== true) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'Could not export local transaction history.',
            retryable: true,
            userAction: 'Check Deploy & Run and retry the history export.'
          })
        }
        return {
          ok: true,
          code: 'OK',
          summary: `Transaction history exported as ${format.toUpperCase()} (${String(result.content || '').length} characters).`,
          retryable: false,
          data: { format, content: result.content, context: result.context || null }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Could not export local transaction history: ' + ((e && e.message) || e),
          retryable: true,
          userAction: 'Check Deploy & Run and retry the history export.'
        })
      }
    }
    if (name === 'preflight_transaction') {
      await this._revealPlugin('udapp')
      try {
        const report = await plugin.call('udapp', 'aiPreflightTransaction', {
          operation: input.operation,
          contractName: input.contract_name,
          sourceFile: input.source_file,
          address: input.address,
          method: input.method,
          args: Array.isArray(input.args) ? input.args : [],
          abi: input.abi,
          from: input.from,
          value: input.value,
          tokenId: input.token_id,
          tokenValue: input.token_value,
          feeLimit: input.fee_limit
        })
        if (!report || report.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (report && report.message) || 'Transaction preflight failed.',
            retryable: false,
            userAction: 'Review the environment and transaction inputs before running preflight again.'
          })
        }
        const expectedNetwork = this._activeAiToolContext?.expectedNetwork
        const networkIssue = getAITaskNetworkIssue(expectedNetwork, report.environment)
        const networkId = report.environment?.network?.id || null
        const ready = report.ready && !networkIssue
        const summary = `Preflight ${ready ? 'READY' : 'BLOCKED'} (read-only; nothing was sent):\n${report.summary}`
        if (!ready) {
          const blockers = (report.issues || []).filter((issue) => issue.severity === 'blocker').map((issue) => issue.message).filter(Boolean)
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary,
            retryable: false,
            userAction: networkIssue?.userAction || blockers[0] || 'Fix the reported preflight blockers, then run preflight again.'
          })
        }
        return {
          ok: true,
          code: 'OK',
          summary,
          retryable: false,
          data: { preflight: { ready: true, networkId } }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Transaction preflight failed: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Review the environment and transaction inputs before running preflight again.'
        })
      }
    }
    if (name === 'get_transaction_status') {
      const txHash = String(input.tx_hash || '').trim()
      if (!txHash) return 'Provide the transaction hash to query.'
      await this._revealPlugin('udapp')
      try {
        const result = await plugin.call('udapp', 'aiGetTransactionStatus', { txHash })
        if (!result) return 'Could not resolve the transaction status.'
        const details = [
          `Transaction ${result.txHash}: ${String(result.status || 'unknown').toUpperCase()}`,
          result.blockNumber != null ? `Block: ${result.blockNumber}` : null,
          result.energyUsed != null ? `Energy used: ${result.energyUsed}` : null,
          result.feeSun != null ? `Fee: ${result.feeSun} SUN` : null,
          result.explorerUrl ? `TronScan: ${result.explorerUrl}` : null,
          result.error ? `Lookup error: ${result.error}` : null,
          result.userAction || null
        ].filter(Boolean)
        const summary = details.join('\n')
        if (result.code === AI_TOOL_ERROR_CODE.STATE_CHANGED || result.status === 'unknown') {
          const stateChanged = result.code === AI_TOOL_ERROR_CODE.STATE_CHANGED
          return createToolErrorResult({
            code: stateChanged ? AI_TOOL_ERROR_CODE.STATE_CHANGED : AI_TOOL_ERROR_CODE.TX_UNKNOWN,
            summary,
            retryable: false,
            userAction: result.userAction || (stateChanged
              ? 'Restore the original provider and network, then query the same transaction hash again.'
              : 'Verify the provider and network, then query the same transaction hash again without resubmitting.'),
            ...(!stateChanged ? { uncertainty: 'The transaction status could not be proven from the active network.' } : {})
          })
        }
        return createToolSuccessResult({ summary })
      } catch (e) { return 'Could not resolve the transaction status: ' + ((e && e.message) || e) }
    }
    if (name === 'list_deployable_contracts') {
      await this._revealPlugin('udapp')
      const res = await plugin.call('udapp', 'aiListContracts')
      if (!res || res.ok === false) return (res && res.message) || 'Nothing compiled yet — compile a contract first.'
      const env = res.environment === 'injected' ? 'Injected wallet' : (res.environment === 'vm' ? 'JavaScript VM (Tron)' : res.environment)
      return createToolSuccessResult({ summary: `Deployable contracts (env: ${env}): ${(res.contractLabels || res.contracts).join(', ') || '(none)'}` })
    }
    if (name === 'deploy_contract') {
      const contractName = String(input.contract_name || '').trim()
      if (!contractName) return 'Provide the contract name to deploy.'
      const args = Array.isArray(input.args) ? input.args : []
      const intent = { operation: 'deploy', contractName, sourceFile: input.source_file, args, from: input.from, value: input.value, tokenId: input.token_id, tokenValue: input.token_value }
      await this._revealPlugin('udapp')
      let preflight
      try {
        preflight = await plugin.call('udapp', 'aiPreflightTransaction', intent)
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Deployment preflight failed — nothing was sent: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Review the environment and constructor inputs, then run preflight again.'
        })
      }
      if (!preflight || !preflight.ready) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: `Deployment blocked by preflight — nothing was sent:\n${(preflight && preflight.summary) || 'The deployment context is not ready.'}`,
          retryable: false,
          userAction: 'Fix the reported preflight blockers, then run preflight again.'
        })
      }
      const networkIssue = getAITaskNetworkIssue(this._activeAiToolContext?.expectedNetwork, preflight.environment)
      if (networkIssue) return { ...createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, ...networkIssue, retryable: false }), ...(networkIssue.data ? { data: networkIssue.data } : {}) }
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to DEPLOY {value0}', { value0: contractName }),
        preflightReport: preflight,
        payment: input,
        body: uiMessage('Constructor args: {args}', { args: args.length ? JSON.stringify(args) : uiMessage('(none)') }),
        okText: uiMessage('Deploy')
      })
      if (!ok) return 'User rejected the deployment — do not retry it.'
      const mainnetOk = await this._confirmMainnetChainWrite({ preflight, action: uiMessage('deploy {value0}', { value0: contractName }) })
      if (!mainnetOk) return 'User rejected the final Mainnet deployment confirmation — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'Deployment stopped before broadcast — nothing was sent.'
      try {
        const res = await plugin.call('udapp', 'aiDeploy', { ...intent, approvalSnapshot: preflight.approvalSnapshot, approvalDeadline: Date.now() + 2 * 60 * 1000, taskId: this._activeAiToolContext?.taskId })
        if (res?.ok === false && res.code === 'USER_REJECTED' && res.phase === 'before_submission' && res.nothingSent === true) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.USER_REJECTED, summary: 'Transaction cancelled: declined in wallet. Nothing was broadcast.', retryable: false, userAction: 'Only retry with a new explicit approval.' })
        }
        if (res?.ok === false && res.code === 'NOT_READY' && res.phase === 'before_submission' && res.nothingSent === true) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: res.message, retryable: false, userAction: 'Run preflight again for the current context, then approve a fresh deployment.' })
        }
        if (!res || res.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.EXECUTION_REVERTED,
            summary: 'Deployment failed: ' + ((res && res.message) || 'unknown error'),
            retryable: false,
            userAction: 'Inspect the deployment receipt and inputs before creating a new approved deployment.'
          })
        }
        if (!res.address) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.TX_UNKNOWN,
            summary: `The ${contractName} deployment completed without a resolvable contract address.`,
            retryable: false,
            userAction: 'Inspect Deploy & Run and the wallet receipt before deciding whether to deploy again.',
            uncertainty: 'The runtime cannot prove the deployed address, so it will not offer address-bound next steps.'
          })
        }
        const network = preflight.environment?.network || {}
        const networkLabel = network.name || network.id || 'unknown network'
        const txHash = res.txHash || res.transactionHash || null
        return {
          ok: true,
          code: 'OK',
          summary: `Deployed ${contractName} at ${res.address}. Use read_contract/write_contract with this address to interact.`,
          retryable: false,
          data: {
            contractAddress: res.address,
            contractName,
            transactionHash: txHash,
            network: networkLabel,
            networkId: network.id || null
          },
          artifacts: [
            { type: 'contract', label: `${contractName} deployment`, ref: String(res.address) },
            ...(txHash ? [{ type: 'transaction', label: 'Deployment transaction', ref: String(txHash) }] : [])
          ]
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.TX_UNKNOWN,
          summary: 'Deployment status is unknown: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Check Deploy & Run and query the wallet or transaction state before deciding whether to deploy again.',
          uncertainty: 'The provider call failed after approval, so broadcast or deployment cannot be ruled out.'
        })
      }
    }
    if (name === 'read_contract') {
      const address = String(input.address || '').trim()
      const contractName = String(input.contract_name || '').trim()
      const method = String(input.method || '').trim()
      if (!address || !contractName || !method) return 'read_contract needs address, contract_name and method.'
      await this._revealPlugin('udapp')
      try {
        const res = await plugin.call('udapp', 'aiCallMethod', { address, contractName, method, args: Array.isArray(input.args) ? input.args : [], readOnly: true, abi: input.abi, from: input.from })
        if (!res || res.ok === false) return 'Read failed: ' + ((res && res.message) || 'unknown error')
        return createToolSuccessResult({ summary: `${contractName}.${method}() → ${typeof res.result === 'object' ? JSON.stringify(res.result) : String(res.result)}` })
      } catch (e) { return 'Read failed: ' + ((e && e.message) || e) }
    }
    if (name === 'write_contract') {
      const address = String(input.address || '').trim()
      const contractName = String(input.contract_name || '').trim()
      const method = String(input.method || '').trim()
      if (!address || !contractName || !method) return 'write_contract needs address, contract_name and method.'
      const args = Array.isArray(input.args) ? input.args : []
      await this._revealPlugin('udapp')
      // Bind the confirmation to a read-only preflight of the exact account,
      // network, ABI/value and resource estimate. A blocker never reaches the
      // wallet prompt or broadcast path.
      let preflight
      try {
        preflight = await plugin.call('udapp', 'aiPreflightTransaction', { operation: 'write', address, contractName, method, args, abi: input.abi, from: input.from, value: input.value, tokenId: input.token_id, tokenValue: input.token_value })
      } catch (e) { return 'Transaction preflight failed — nothing was sent: ' + ((e && e.message) || e) }
      if (!preflight || !preflight.ready) return `Transaction blocked by preflight — nothing was sent:\n${(preflight && preflight.summary) || 'The transaction context is not ready.'}`
      const networkIssue = getAITaskNetworkIssue(this._activeAiToolContext?.expectedNetwork, preflight.environment)
      if (networkIssue) return { ...createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, ...networkIssue, retryable: false }), ...(networkIssue.data ? { data: networkIssue.data } : {}) }
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to send {value0}.{value1}(…)', { value0: contractName, value1: method }),
        preflightReport: preflight,
        payment: input,
        body: uiMessage('Contract: {contract}\nArgs: {args}', { contract: address, args: args.length ? JSON.stringify(args) : uiMessage('(none)') }),
        okText: uiMessage('Send transaction')
      })
      if (!ok) return 'User rejected the transaction — do not retry it.'
      const mainnetOk = await this._confirmMainnetChainWrite({ preflight, action: uiMessage('send {value0}.{value1}(…)', { value0: contractName, value1: method }) })
      if (!mainnetOk) return 'User rejected the final Mainnet transaction confirmation — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'Transaction stopped before broadcast — nothing was sent.'
      try {
        const res = await plugin.call('udapp', 'aiCallMethod', { address, contractName, method, args, readOnly: false, value: input.value, tokenId: input.token_id, tokenValue: input.token_value, abi: input.abi, from: input.from, approvalSnapshot: preflight.approvalSnapshot, approvalDeadline: Date.now() + 2 * 60 * 1000, taskId: this._activeAiToolContext?.taskId })
        if (res?.ok === false && res.code === 'USER_REJECTED' && res.phase === 'before_submission' && res.nothingSent === true) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.USER_REJECTED, summary: 'Transaction cancelled: declined in wallet. Nothing was broadcast.', retryable: false, userAction: 'Only retry with a new explicit approval.' })
        }
        if (res?.ok === false && res.code === 'NOT_READY' && res.phase === 'before_submission' && res.nothingSent === true) {
          return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: res.message, retryable: false, userAction: 'Run preflight again for the current context, then approve a fresh transaction.' })
        }
        if (!res || res.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.EXECUTION_REVERTED,
            summary: 'Transaction failed: ' + ((res && res.message) || 'unknown error'),
            retryable: false,
            userAction: 'Inspect the receipt and contract state before preparing a new transaction.'
          })
        }
        return `Sent ${contractName}.${method}() — transaction ${res.txHash || 'mined'}.`
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.TX_UNKNOWN,
          summary: 'Transaction status is unknown: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Query the transaction or contract state before deciding whether to send another write.',
          uncertainty: 'The provider call failed after approval, so broadcast cannot be ruled out.'
        })
      }
    }
    if (name === 'check_verification') {
      const address = String(input.address || '').trim()
      const network = String(input.network || '').trim().toLowerCase()
      if (!address) return 'Provide the deployed contract address to check.'
      if (!['mainnet', 'nile', 'shasta'].includes(network)) return 'Provide the TRON network to check: mainnet, nile, or shasta.'
      try {
        const res = await plugin.call('contractVerification', 'aiCheckVerification', { address, network, contractName: input.contract_name, sourceFile: input.source_file })
        if (!res || res.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (res && res.message) || 'Could not check verification status.',
            retryable: false,
            userAction: 'Check the compiled contract selection, network, address and node availability before retrying.'
          })
        }
        if (!res.found) return `Not found: no runtime bytecode exists at ${address} on ${res.network}.`
        if (res.matchMode === 'embedded-metadata') return `Metadata differs at ${address} on ${res.network}, including embedded contract data. This is not proof of executable equality or full source verification.`
        if (res.matchMode === 'metadata-only') return `Executable code matches at ${address} on ${res.network}, but metadata differs. This is not a full source verification.`
        return res.verified
          ? `Verified locally: the compiled runtime for ${address} matches the ${res.network} FullNode (${res.matchMode || 'bytecode match'}).`
          : `Source mismatch: ${address} exists on ${res.network}, but the compiled runtime does not match the FullNode bytecode.`
      } catch (e) { return 'Could not check verification status: ' + ((e && e.message) || e) }
    }
    if (name === 'list_verification_history') {
      await this._revealPlugin('contractVerification')
      try {
        const result = await plugin.call('contractVerification', 'aiListVerificationHistory', {
          network: input.network,
          address: input.address,
          status: input.status,
          limit: input.limit
        })
        if (!result || result.ok === false) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'Could not read verification task history.',
            retryable: true,
            userAction: 'Open Contract Verification and retry the history query.'
          })
        }
        const entries = Array.isArray(result.entries) ? result.entries : []
        const lines = entries.map((entry) => `${entry.network || 'unknown'} ${entry.address || '(no address)'}: ${entry.status || 'unknown'}${entry.contractName ? ` (${entry.contractName})` : ''}${entry.sourceFingerprint ? `, source ${entry.sourceFingerprint}` : ''}`)
        return {
          ok: true,
          code: 'OK',
          summary: lines.length ? `Verification task history (${lines.length}):\n${lines.join('\n')}` : 'No local on-chain verification tasks are recorded.',
          retryable: false,
          data: { entries }
        }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Could not read verification task history: ' + ((e && e.message) || e),
          retryable: true,
          userAction: 'Open Contract Verification and retry the history query.'
        })
      }
    }
    if (name === 'clear_verification_history') {
      await this._revealPlugin('contractVerification')
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to CLEAR verification task history'),
        body: uiMessage('This removes only local on-chain verification metadata. It does not change the contract or source.'),
        okText: uiMessage('Clear history')
      })
      if (!ok) return 'User rejected clearing verification task history — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'Clearing verification task history stopped before execution — nothing was changed.'
      try {
        const result = await plugin.call('contractVerification', 'aiClearVerificationHistory')
        if (!result || result.ok !== true) {
          return createToolErrorResult({
            code: AI_TOOL_ERROR_CODE.NOT_READY,
            summary: (result && result.message) || 'Verification task history was not cleared.',
            retryable: false,
            userAction: 'Check browser local storage, then retry.'
          })
        }
        return { ok: true, code: 'OK', summary: result.message || 'Verification task history cleared.', retryable: false, data: { cleared: true } }
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'Verification task history was not cleared: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Check browser local storage and retry.'
        })
      }
    }
    if (name === 'prepare_verification') {
      const address = String(input.address || '').trim()
      const network = String(input.network || '').trim().toLowerCase()
      if (!address) return 'Provide the deployed contract address to prepare verification for.'
      if (!['mainnet', 'nile', 'shasta'].includes(network)) return 'Provide the TRON network to prepare verification for: mainnet, nile, or shasta.'
      // aiPrepareVerification reads the compiled source/settings before the
      // confirmation is shown. Bind that whole preview/write flow to one Git
      // workspace generation so metadata prepared from branch A cannot land in
      // branch B after a same-workspace checkout.
      const mutationContext = await this._captureFileMutationContext(plugin, '/')
      if (!mutationContext) return 'Could not bind the current workspace version — no verification metadata was written.'
      await this._revealPlugin('contractVerification')
      let res
      try { res = await plugin.call('contractVerification', 'aiPrepareVerification', { address, network, contractName: input.contract_name, sourceFile: input.source_file }) } catch (e) { return 'Could not prepare the verification metadata: ' + ((e && e.message) || e) }
      if (!res || res.ok === false) return (res && res.message) || 'Could not prepare the verification metadata.'
      // The metadata (including full standard-JSON source) is large, so save it to the
      // workspace rather than dumping it into the chat. This is still a FILE
      // WRITE: take the same pre-write snapshot, confirmation and undo path as
      // create_file/save_recording. Generated metadata must never be the one
      // silent-write exception in the assistant tool belt.
      const safeAddr = address.replace(/[^A-Za-z0-9]/g, '').slice(0, 64) || 'contract'
      const path = `.verification/${(res.contractName || 'contract').replace(/[^A-Za-z0-9_-]/g, '')}-${safeAddr}.json`
      const packageContent = String(res.package ?? '')
      if (!packageContent) return 'The verification metadata was empty — nothing was written.'
      const preConfirmMutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, path)
      if (preConfirmMutationScopeError) return preConfirmMutationScopeError
      let exists
      try { exists = !!(await plugin.call('fileManager', 'exists', path)) } catch (e) { return `Could not inspect ${path} before writing it — nothing was written.` }
      let prevContent = null
      if (exists) {
        try { prevContent = String((await plugin.call('fileManager', 'readFile', path)) ?? '') } catch (e) { return `Could not read the current content of ${path} — not overwriting it, because the change could not be undone.` }
      }
      const undoWorkspace = await this._wsName()
      if (!undoWorkspace) return `Could not determine the current workspace — ${path} was not written, because the change could not be scoped for undo.`
      const ok = await this._confirmToolAction({
        title: exists ? uiMessage('AI wants to OVERWRITE {value0}', { value0: path }) : uiMessage('AI wants to save verification metadata to {value0}', { value0: path }),
        body: uiMessage('Writes a local verification package for {value0} on {value1} (compiler {value2}) to {value3}. The package is compared with the selected FullNode and is not uploaded to an explorer.{value4}\n\nMetadata preview:\n{value5}', { value0: res.contractName, value1: res.network, value2: res.compilerVersion, value3: path, value4: (exists ? uiMessage('\n\n⚠️ The existing file content is replaced. undo_last_change can restore it.') : uiMessage('\n\nundo_last_change can remove it.')), value5: packageContent }),
        okText: exists ? uiMessage('Overwrite') : uiMessage('Save metadata')
      })
      if (!ok) return 'User rejected saving the verification metadata — nothing was written; do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(undoWorkspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, path)
      if (mutationScopeError) return mutationScopeError

      // The editor may autosave while the modal is open. Re-check the exact
      // pre-confirm state so approval for one version cannot overwrite a newer
      // user edit (or a file that appeared at the target path).
      if (exists) {
        let nowContent = null
        try { nowContent = String((await plugin.call('fileManager', 'readFile', path)) ?? '') } catch (e) { nowContent = null }
        if (nowContent !== prevContent) return `${path} changed while the confirmation was open — nothing was written. Generate the settings reference again after reviewing the current file.`
      } else {
        let existsNow
        try { existsNow = !!(await plugin.call('fileManager', 'exists', path)) } catch (e) { return `Could not re-check ${path} after confirmation — nothing was written.` }
        if (existsNow) return `${path} appeared while the confirmation was open — nothing was written. Review that file before trying again.`
      }
      try { await plugin.call('fileManager', 'writeFile', path, packageContent, mutationContext) } catch (e) { return 'Could not save the verification metadata: ' + ((e && e.message) || e) }
      this._pushUndo({ op: exists ? 'overwrote' : 'created', path, prevContent, newContent: packageContent, workspace: undoWorkspace, mutationContext })
      try { await plugin.call('fileManager', 'open', path, { focus: false }) } catch (e) { /* opening is best-effort */ }
      return createToolSuccessResult({ summary: `Verification package ready for ${res.contractName} on ${res.network} (compiler ${res.compilerVersion}). Saved to ${path}; undo_last_change can ${exists ? 'restore the previous content' : 'remove it'}. Open Contract Verification and run Verify locally to compare the runtime with the selected FullNode.` })
    }
    if (name === 'preview_dapp_project' || name === 'generate_dapp_project') {
      // Capture this operation before any await; a later task must not supply
      // its scope to an older producer that is still unwinding after Stop.
      const cancellationId = this._activeAiToolContext?.dappCancellationId
      const required = ['address', 'network', 'contract_name']
      const missing = required.filter((key) => !input || input[key] === undefined || input[key] === null || String(input[key]).trim() === '')
      if (missing.length) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'Missing required DApp input: ' + missing.join(', ') + '.', retryable: false })
      await this._revealPlugin('udapp')
      let built
      try {
        built = await plugin.call('udapp', 'aiBuildDappProject', {
          address: input.address,
          network: input.network,
          contractName: input.contract_name,
          abi: input.abi,
          txHash: input.tx_hash,
          source: 'tronide-deployment'
        })
      } catch (error) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.NOT_READY,
          summary: 'DApp project preview failed: ' + ((error && error.message) || error),
          retryable: false,
          userAction: 'Provide the exact deployed address, explicit network, contract name, and ABI or compile the contract first.'
        })
      }
      if (!built || built.ok === false || !built.project) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: String((built && (built.message || built.error)) || 'DApp project preview is unavailable.'), retryable: false })
      const project = built.project
      const manifest = project.manifest || {}
      const files = project.files || {}
      const functions = (project.functions || []).map((item) => item.name + (item.readOnly ? ' (read)' : ' (write)'))
      const summary = [
        'TRON DApp preview is ready (read-only; no workspace files changed).',
        'Contract: ' + (manifest.contract?.name || input.contract_name) + ' at ' + (manifest.contract?.address || input.address) + '.',
        'Bound network: ' + (manifest.contract?.network || input.network) + '. ' + (built.message || 'Writes require TronLink on the exact network.'),
        'Generated files: ' + Object.keys(files).map((path) => path + ' (' + String(files[path] || '').length + ' chars)').join(', ') + '.',
        'ABI surface: ' + (functions.length ? functions.join(', ') : 'no callable functions') + '.',
        'The generated preview.html is sandboxed and UI-only; use the DApp Workbench to open it or download the project.'
      ].join('\n')
      if (name === 'preview_dapp_project') {
        return { ok: true, code: 'OK', summary, retryable: false, data: { manifest: { schemaVersion: manifest.schemaVersion, contract: manifest.contract, deployment: manifest.deployment, preview: manifest.preview }, files: Object.keys(files), functions: project.functions || [], networkMatch: built.networkMatch } }
      }

      let dir
      try { dir = this._safeWorkspaceDir(input.dir || 'tronide-dapp') } catch (error) { return 'Invalid DApp target directory: ' + ((error && error.message) || error) }
      if (dir === '/') return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'The DApp target must be a directory below the workspace root.', retryable: false })
      const mutationContext = await this._captureFileMutationContext(plugin, '/')
      if (!mutationContext) return 'Could not bind the current workspace version — no DApp files were written.'
      const targetFiles = Object.entries(files).filter(([path, content]) => ['dapp-manifest.json', 'index.html', 'app.js', 'styles.css', 'preview.html', 'README.md'].includes(path) && typeof content === 'string')
      if (!targetFiles.length) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'The generated DApp project has no safe target files.', retryable: false })
      const previous = []
      for (const [relative] of targetFiles) {
        const path = dir + '/' + relative
        let exists
        try { exists = !!(await plugin.call('fileManager', 'exists', path)) } catch (error) { return 'Could not inspect ' + path + ' before writing — nothing was written.' }
        let content = null
        if (exists) {
          try { content = String((await plugin.call('fileManager', 'readFile', path)) ?? '') } catch (error) { return 'Could not read ' + path + ' before writing — it was not overwritten.' }
        }
        previous.push({ path, exists, content })
      }
      const workspace = await this._wsName()
      if (!workspace) return 'Could not determine the current workspace — no DApp files were written.'
      const scopeError = await this._fileMutationScopeError(plugin, mutationContext, dir)
      if (scopeError) return scopeError
      // Reuse the native DApp writer's preview-bound, per-file compare-and-set.
      // A Chat-side loop cannot own files edited during an earlier file's save.
      let writePreview
      try {
        writePreview = await plugin.call('udapp', 'aiWriteDappProject', { phase: 'prepare', dir, files: Object.fromEntries(targetFiles), cancellationId })
        if (!writePreview?.previewId) throw new Error('The DApp files could not be bound to the current workspace.')
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'Could not prepare a safe DApp write: ' + ((error && error.message) || error), retryable: false, userAction: 'Review the target directory and generate the project again. No files were written.' })
      }
      const existing = previous.filter((item) => item.exists).length
      const filePlan = joinUiMessages(targetFiles.map(([relative, content]) => uiMessage('- {path} ({chars} chars, {action})', { path: dir + '/' + relative, chars: content.length, action: uiMessage(previous.find((item) => item.path === dir + '/' + relative)?.exists ? 'replace' : 'create') })), '\n')
      const approved = await this._confirmToolAction({
        title: uiMessage('AI wants to generate a TRON DApp project'),
        body: joinUiMessages([
          uiMessage('Contract: {value0}\nAddress: {value1}\nNetwork: {value2}\nTarget: {value3}/\nFiles ({value4}; {value5} existing generated file(s) will be replaced):\n{value6}\n\nNo private keys, API credentials, or wallet sessions are written. undo_last_change can restore the previous generated files.', { value0: (manifest.contract?.name || input.contract_name), value1: (manifest.contract?.address || input.address), value2: (manifest.contract?.network || input.network), value3: dir, value4: targetFiles.length, value5: existing, value6: filePlan }),
          uiMessage('This preview expires after 2 minutes. If it expires, generate a new preview. No files are written on expiry.')
        ], '\n\n'),
        okText: existing ? uiMessage('Replace / generate') : uiMessage('Generate DApp')
      })
      if (!approved) return 'User rejected DApp generation — no files were written.'
      const workspaceScopeError = await this._workspaceScopeError(workspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, dir)
      if (mutationScopeError) return mutationScopeError
      for (const item of previous) {
        let nowExists
        try { nowExists = !!(await plugin.call('fileManager', 'exists', item.path)) } catch (error) { return 'Could not re-check ' + item.path + ' after confirmation — nothing was written.' }
        if (nowExists !== item.exists) return item.path + ' changed while the confirmation was open — nothing was written.'
        if (item.exists) {
          let nowContent
          try { nowContent = String((await plugin.call('fileManager', 'readFile', item.path)) ?? '') } catch (error) { return 'Could not re-check ' + item.path + ' after confirmation — nothing was written.' }
          if (nowContent !== item.content) return item.path + ' changed while the confirmation was open — nothing was written.'
        }
      }
      let imported
      try {
        imported = await plugin.call('udapp', 'aiWriteDappProject', { phase: 'apply', previewId: writePreview.previewId, cancellationId })
      } catch (error) {
        return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, summary: 'DApp generation could not complete: ' + ((error && error.message) || error), retryable: false, userAction: 'Review the target directory and generate a fresh preview before retrying.' })
      }
      if (!imported?.ok) {
        const details = { dir, workspace, affected: imported?.affected || [], rolledBack: imported?.rolledBack || [], remaining: imported?.remaining || [], rollbackErrors: imported?.rollbackErrors || [], error: imported?.error || null }
        return {
          ...createToolErrorResult({ code: details.rollbackErrors.length ? AI_TOOL_ERROR_CODE.STATE_CHANGED : AI_TOOL_ERROR_CODE.INTERNAL_ERROR, summary: 'DApp generation stopped. ' + (details.error ? details.error + '. ' : '') + (imported?.message || 'The write did not complete.') + (details.rollbackErrors.length ? ' Inspect: ' + details.rollbackErrors.join(', ') + '.' : ''), retryable: false, userAction: 'Review the affected target files and task details before generating a new preview.' }),
          data: details
        }
      }
      const after = targetFiles.map(([relative, content]) => ({ path: dir + '/' + relative, exists: true, content }))
      this._pushUndo({ op: 'exported', dir, written: after.map((item) => item.path), writtenContents: after, prev: previous.filter((item) => item.exists), workspace, mutationContext })
      if (typeof this._openApprovedFile === 'function') await this._openApprovedFile(plugin, dir + '/index.html')
      else { try { await plugin.call('fileManager', 'open', dir + '/index.html', { focus: false }) } catch (error) {} }
      return { ok: true, code: 'OK', summary: 'Generated ' + targetFiles.length + ' local DApp files under ' + dir + '/. The project is bound to ' + (manifest.contract?.network || input.network) + ' and includes a sandboxed UI-only preview. undo_last_change can restore replaced files.', retryable: false, data: { dir, files: after.map((item) => item.path), manifest: { schemaVersion: manifest.schemaVersion, contract: manifest.contract, deployment: manifest.deployment } } }
    }
    if (name === 'inspect_dapp_project' || name === 'export_dapp_project') {
      await this._revealPlugin('udapp')
      let result
      try { result = await plugin.call('udapp', 'aiExportDappProject', { dir: input && input.dir ? String(input.dir) : 'tronide-dapp' }) } catch (error) { return 'Could not inspect the DApp project: ' + ((error && error.message) || error) }
      const summary = result?.summary || {}
      const validation = result?.validation || {}
      const manifest = validation.manifest || result.manifest || {}
      const status = result?.ok ? 'VALID' : 'INVALID'
      const details = [
        'DApp project ' + status + ' (read-only; no wallet or workspace write).',
        'Directory: ' + (result?.dir || input?.dir || 'tronide-dapp') + '.',
        'Contract: ' + (summary.contract || manifest.contract?.name || 'unknown') + ' at ' + (summary.address || manifest.contract?.address || 'unknown') + '.',
        'Network: ' + (summary.network || manifest.contract?.network || 'unknown') + '; functions: ' + (summary.functionCount || 0) + ' (' + (summary.writeFunctionCount || 0) + ' write).',
        'Files: ' + (summary.fileCount || Object.keys(result?.files || {}).length || 0) + '.',
        (validation.errors || []).length ? 'Errors: ' + validation.errors.join(' ') : 'Errors: none.',
        (validation.warnings || []).length ? 'Warnings: ' + validation.warnings.join(' ') : 'Warnings: none.',
        name === 'export_dapp_project' && result?.ok ? 'Use the DApp Workbench Download ZIP button to export this validated project.' : ''
      ].filter(Boolean).join('\n')
      return { ok: true, code: 'OK', summary: details, retryable: false, data: { dir: result?.dir, manifest: { schemaVersion: manifest.schemaVersion, contract: manifest.contract, deployment: manifest.deployment }, files: Object.keys(result?.files || {}), validation: { errors: validation.errors || [], warnings: validation.warnings || [] } } }
    }
    if (name === 'edit_dapp_project') {
      let dir
      try { dir = this._safeWorkspaceDir(input && input.dir ? String(input.dir) : 'tronide-dapp') } catch (error) { return 'Invalid DApp directory: ' + ((error && error.message) || error) }
      const relative = String((input && input.path) || '').trim().replace(/^\/+/, '')
      if (!relative || relative.includes('/') || ['dapp-manifest.json', 'preview.html'].includes(relative) || !['index.html', 'app.js', 'styles.css', 'README.md'].includes(relative)) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'DApp edits are limited to index.html, app.js, styles.css, or README.md in the selected project.', retryable: false })
      await this._revealPlugin('udapp')
      let inspected
      try { inspected = await plugin.call('udapp', 'aiInspectDappProject', { dir }) } catch (error) { return 'Could not inspect the DApp project before editing: ' + ((error && error.message) || error) }
      if (!inspected?.validation?.manifest) return 'A valid dapp-manifest.json was not found in ' + dir + '/; inspect or generate the project first.'
      return canonicalizeAIToolExecutionResult('edit_file', await this._executeAiTool('edit_file', { path: dir + '/' + relative, old_string: input.old_string, new_string: input.new_string, replace_all: input.replace_all }))
    }
    if (name === 'inspect_tronbox_project') {
      let root
      try { root = this._safeWorkspaceDir(input && input.dir ? String(input.dir) : '/') } catch (e) { return 'Invalid TronBox project directory: ' + ((e && e.message) || e) }
      const disclosure = await this._captureAISourceDisclosure(root)
      const snapshots = Object.create(null)
      await this._revealPlugin('fileManager')
      const files = {}
      const skipped = []
      let totalChars = 0
      const maxFiles = 256
      const maxChars = 2 * 1024 * 1024
      const shouldSkip = (path) => /(^|\/)(?:\.git|node_modules|\.deps)(?:\/|$)|(?:^|\/)(?:\.env|.*\.pem|.*\.key|keystore)(?:$|\/)/i.test(path)
      const isRelevant = (path) => /(?:package\.json|tronbox-config\.js|(?:^|\/)contracts\/.*\.sol$|(?:^|\/)migrations\/.*\.(?:js|ts)$|(?:^|\/)(?:test|tests)\/.*\.(?:js|ts|sol)$|(?:^|\/)README(?:\.md)?$)/i.test(path)
      const collect = async (dir, depth = 0) => {
        if (Object.keys(files).length >= maxFiles || totalChars >= maxChars || depth > 6) return
        let entries
        try { entries = await plugin.call('fileManager', 'readdir', dir) || {} } catch (e) { skipped.push(`${dir}: could not list directory`); return }
        for (const path of Object.keys(entries).sort()) {
          if (Object.keys(files).length >= maxFiles || totalChars >= maxChars) break
          if (shouldSkip(path)) continue
          if (entries[path] && entries[path].isDirectory) {
            await collect(path, depth + 1)
            continue
          }
          if (!isRelevant(path)) continue
          let content
          try { content = String((await plugin.call('fileManager', 'readFile', path)) ?? '') } catch (e) { skipped.push(`${path}: could not read`); continue }
          if (totalChars + content.length > maxChars) { skipped.push(`${path}: size limit reached`); break }
          // Derived reports can expose strings too. Apply the same hard refusal
          // and exact-file consent as read_file before parsing configuration.
          assertPublicAIFile(path, content)
          snapshots[path] = { content }
          files[path] = content
          totalChars += content.length
        }
      }
      await collect(root)
      const { inspectTronBoxProject } = await import(/* webpackChunkName: "tronbox-inspector" */ '../../services/tronbox-project-inspector.js')
      disclosure.capture(snapshots)
      await disclosure.verify()
      const report = inspectTronBoxProject(files)
      if (skipped.length) report.warnings = [...(report.warnings || []), ...skipped.slice(0, 16)]
      const project = report.project || {}
      const summary = [
        `TronBox project inspection is read-only (${project.fileCount || 0} safe files parsed).`,
        `Config: ${project.configPath || 'missing'}; package: ${project.packagePath || 'missing'}.`,
        `Versions: TronBox ${project.tronboxVersion || 'unknown'}, solc ${project.solcVersion || 'unknown'}.`,
        `Structure: ${project.contractFiles?.length || 0} contract(s), ${project.migrationFiles?.length || 0} migration(s), ${project.testFiles?.length || 0} test(s).`,
        project.networks?.length ? `Networks detected: ${project.networks.join(', ')}.` : 'Networks detected: none.',
        project.warnings?.length ? `Warnings: ${project.warnings.join(' ')}` : 'Warnings: none.'
      ].join('\n')
      return { ok: true, code: 'OK', summary, retryable: false, data: { report } }
    }
    if (name === 'export_tronbox') {
      const mutationContext = await this._captureFileMutationContext(plugin, '/')
      if (!mutationContext) return 'Could not bind the current workspace version — nothing was exported.'
      await this._revealPlugin('udapp')
      // Writes (and on a re-export, replaces) workspace files — gated behind
      // the same explicit confirmation as every other AI write. It must never
      // be the silent exception a prompt-injected instruction could exploit.
      let outDir
      try { outDir = this._safeWorkspaceDir(input && input.dir ? String(input.dir) : 'tronbox-project') } catch (e) { return 'Invalid target directory.' }
      if (outDir === '/') return 'Pass a directory name (e.g. "tronbox-project") — the workspace root cannot be the export target.'
      let info = null
      try { info = await plugin.call('udapp', 'aiRecordingInfo') } catch (e) { info = null }
      let dirExists
      try { dirExists = !!(await plugin.call('fileManager', 'exists', outDir)) } catch (e) { return `Could not inspect whether ${outDir}/ already exists — nothing was exported.` }
      const snapshotDirectory = async () => {
        const files = []
        if (!dirExists) return files
        const collect = async (dir) => {
          const entries = await plugin.call('fileManager', 'readdir', dir) || {}
          for (const path of Object.keys(entries).sort()) {
            if (entries[path] && entries[path].isDirectory) await collect(path)
            else files.push({ path, content: String((await plugin.call('fileManager', 'readFile', path)) ?? '') })
          }
        }
        await collect(outDir)
        return files
      }
      let preExportFiles
      try { preExportFiles = await snapshotDirectory() } catch (e) { return `Could not read the current contents of ${outDir}/ before confirmation — nothing was exported.` }
      const preConfirmMutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, outDir)
      if (preConfirmMutationScopeError) return preConfirmMutationScopeError
      const undoWorkspace = await this._wsName()
      if (!undoWorkspace) return `Could not determine the current workspace — ${outDir}/ was not exported, because the change could not be scoped for undo.`
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to export a TronBox project to {value0}/', { value0: outDir }),
        body: uiMessage('Writes the recorded flow{value0} plus the workspace contracts as a runnable TronBox project under {value1}/.{value2}', { value0: info && info.txCount ? uiMessage(' ({value0} transaction(s))', { value0: info.txCount }) : '', value1: outDir, value2: (dirExists ? uiMessage('\n\n⚠️ {value0}/ already exists: its files are REPLACED and files left over from an older export are DELETED. undo_last_change can restore the previous state.', { value0: outDir }) : '') }),
        okText: dirExists ? uiMessage('Replace export') : uiMessage('Export')
      })
      if (!ok) return 'User rejected the export — do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(undoWorkspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, outDir)
      if (mutationScopeError) return mutationScopeError
      let dirExistsNow
      try { dirExistsNow = !!(await plugin.call('fileManager', 'exists', outDir)) } catch (e) { return `Could not re-check ${outDir}/ after confirmation — nothing was exported.` }
      if (dirExistsNow !== dirExists) return `${outDir}/ changed while the confirmation was open — nothing was exported. Review the directory and try again.`
      let res
      try {
        res = await plugin.call('udapp', 'aiExportTronbox', {
          dir: outDir,
          expectedState: { hadDir: dirExists, files: preExportFiles },
          expectedRecording: info && info.recordingSnapshot,
          mutationContext
        })
      } catch (e) { return 'Could not export the TronBox project: ' + ((e && e.message) || e) }
      if (!res) return 'Export failed.'
      // Even a PARTIAL export changed the workspace — record it for undo BEFORE
      // reporting, so a mid-write failure is still reversible.
      let exportUndoRecorded = false
      if ((res.ok || res.partial) && ((res.files && res.files.length) || (res.removedStale && res.removedStale.length))) {
        const touchedPaths = new Set([...(res.files || []), ...(res.removedStale || [])])
        const previous = (res.previous || []).filter((file) => touchedPaths.has(file.path))
        exportUndoRecorded = this._pushUndo({
          op: 'exported',
          dir: res.dir || outDir,
          written: res.files || [],
          writtenContents: res.writtenContents || [],
          prev: previous,
          workspace: undoWorkspace,
          mutationContext
        })
      }
      if (res.ok === false) {
        const recovery = exportUndoRecorded
          ? '\nundo_last_change can revert the files whose exact post-error state was captured.'
          : (res.stateUnknown ? '\nThe failed provider operation may have changed an unreadable path; inspect it manually before retrying.' : '')
        return ((res.message) || 'Export failed.') + recovery
      }
      // Open the migration so the user sees the generated deploy script.
      if (typeof this._openApprovedFile === 'function') await this._openApprovedFile(plugin, res.dir + '/migrations/2_deploy_contracts.js')
      else { try { await plugin.call('fileManager', 'open', res.dir + '/migrations/2_deploy_contracts.js', { focus: false }) } catch (e) { /* best-effort */ } }
      const lines = [
        `Exported a runnable TronBox project to ${res.dir}/ — ${res.files.length} files from ${res.txCount} recorded transaction(s) (${res.source}), solc pinned to ${res.solcVersion || 'unknown (set it in tronbox-config.js)'}.`,
        `Deploy script: ${res.dir}/migrations/2_deploy_contracts.js · config: ${res.dir}/tronbox-config.js · metadata: ${res.metadataPath || `${res.dir}/tronide-export.json`}`,
        `Metadata network: ${res.network?.name || res.network?.provider || 'unknown'} (${res.network?.source || 'unknown source'}) · scenario: ${res.scenarioSource?.type || 'unknown'}.`,
        `Run it with: cd ${res.dir} && tronbox migrate --network <shasta|nile|mainnet> (set the matching PRIVATE_KEY_* — see ${res.dir}/sample-env).`
      ]
      if (res.removedStale && res.removedStale.length) lines.push(`Removed ${res.removedStale.length} stale file(s) from the previous export: ${res.removedStale.slice(0, 6).join(', ')}${res.removedStale.length > 6 ? ', …' : ''}`)
      for (const n of (res.notes || [])) lines.push('⚠ ' + n)
      return lines.join('\n')
    }
    if (name === 'save_recording') {
      await this._revealPlugin('udapp')
      // Writes a workspace file — same confirmation gate + undo entry as every
      // other AI write (this used to run unconfirmed and could silently
      // overwrite a hand-tuned scenario.json with no way back).
      let p
      try { p = this._safeWorkspacePath(input && input.path ? String(input.path) : 'scenario.json') } catch (e) { return 'Invalid path: ' + ((e && e.message) || e) }
      if (!/\.json$/i.test(p)) p += '.json' // aiSaveScenario appends it too — resolve the REAL target for the confirm and undo entry
      const mutationContext = await this._captureFileMutationContext(plugin, p)
      if (!mutationContext) return `Could not bind the current workspace version — ${p} was not saved.`
      let info = null
      try { info = await plugin.call('udapp', 'aiRecordingInfo') } catch (e) { info = null }
      if (info && info.ok !== false && !info.txCount) return 'Nothing to save — deploy or call a contract first (that records it).'
      let exists
      try { exists = !!(await plugin.call('fileManager', 'exists', p)) } catch (e) { return `Could not inspect whether ${p} already exists — the recording was not saved.` }
      let prevContent = null
      if (exists) {
        try { prevContent = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { prevContent = null }
        if (prevContent === null) return `Could not read the current content of ${p} — not overwriting it, because the change could not be undone. Pass a different path.`
      }
      const undoWorkspace = await this._wsName()
      if (!undoWorkspace) return `Could not determine the current workspace — ${p} was not saved, because the change could not be scoped for undo.`
      const preConfirmMutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, p)
      if (preConfirmMutationScopeError) return preConfirmMutationScopeError
      const ok = await this._confirmToolAction({
        title: exists ? uiMessage('AI wants to OVERWRITE {value0} with the current recording', { value0: p }) : uiMessage('AI wants to save the recording to {value0}', { value0: p }),
        body: uiMessage('Writes the current recording ({value0}) as scenario JSON to {value1}.{value2}', { value0: info && info.txCount ? uiMessage('{value0} transaction(s)', { value0: info.txCount }) : uiMessage('the recorded transactions'), value1: p, value2: exists ? uiMessage('\n\n⚠️ The existing file content is replaced. undo_last_change can restore it.') : '' }),
        okText: exists ? uiMessage('Overwrite') : uiMessage('Save')
      })
      if (!ok) return 'User rejected the save — do not retry it.'
      const workspaceScopeError = await this._workspaceScopeError(undoWorkspace)
      if (workspaceScopeError) return workspaceScopeError
      const mutationScopeError = await this._fileMutationScopeError(plugin, mutationContext, p)
      if (mutationScopeError) return mutationScopeError
      if (exists) {
        let nowContent = null
        try { nowContent = String((await plugin.call('fileManager', 'readFile', p)) ?? '') } catch (e) { nowContent = null }
        if (nowContent !== prevContent) return `${p} changed while the confirmation was open — the recording was not saved.`
      } else {
        let existsNow
        try { existsNow = !!(await plugin.call('fileManager', 'exists', p)) } catch (e) { return `Could not re-check ${p} after confirmation — the recording was not saved.` }
        if (existsNow) return `${p} appeared while the confirmation was open — the recording was not saved.`
      }
      let res
      try {
        res = await plugin.call('udapp', 'aiSaveScenario', {
          path: p,
          expectedWorkspace: undoWorkspace,
          expectedState: { exists, content: exists ? prevContent : null },
          mutationContext
        })
      } catch (e) { return 'Could not save the recording: ' + ((e && e.message) || e) }
      if (!res) return 'Save failed.'
      if (res.ok === false) {
        // A provider may truncate/partially write and still reject. The recorder
        // returns the exact before/after states; translate that mutation into
        // the existing single-file undo operations instead of claiming a plain
        // failure while leaving a damaged scenario behind.
        let undoRecorded = false
        const previousState = res.previousState
        const currentState = res.currentState
        const validState = (state) => state && typeof state.exists === 'boolean' &&
          (!state.exists || typeof state.content === 'string')
        const previousMatchesConfirmation = validState(previousState) &&
          previousState.exists === exists &&
          (!exists || previousState.content === prevContent)
        const statesDiffer = validState(previousState) && validState(currentState) &&
          (previousState.exists !== currentState.exists ||
            (previousState.exists && previousState.content !== currentState.content))

        if (res.partial && res.path === p && res.workspace === undoWorkspace && previousMatchesConfirmation && statesDiffer) {
          if (!previousState.exists && currentState.exists) {
            undoRecorded = this._pushUndo({
              op: 'created',
              path: p,
              newContent: currentState.content,
              workspace: undoWorkspace,
              mutationContext
            })
          } else if (previousState.exists && !currentState.exists) {
            undoRecorded = this._pushUndo({
              op: 'deleted',
              path: p,
              prevContent: previousState.content,
              workspace: undoWorkspace,
              mutationContext
            })
          } else if (previousState.exists && currentState.exists) {
            undoRecorded = this._pushUndo({
              op: 'overwrote',
              path: p,
              prevContent: previousState.content,
              newContent: currentState.content,
              workspace: undoWorkspace,
              mutationContext
            })
          }
        }

        const recovery = undoRecorded
          ? '\nundo_last_change can restore the exact file state from before this failed save.'
          : ((res.stateUnknown || res.partial)
            ? '\nThe provider may have changed the file, but a safe undo state could not be established; inspect it manually before retrying.'
            : '')
        return (res.message || 'Save failed.') + recovery
      }
      if (res.path !== p || res.workspace !== undoWorkspace) {
        return `The recorder could not prove that ${p} was saved in the confirmed workspace "${undoWorkspace}", so no unsafe undo entry or file-open action was created. Inspect both workspaces manually before retrying.`
      }
      const newContent = typeof res.content === 'string' ? res.content : null
      if (newContent === null) return `Saved the recording to ${res.path}, but its exact written content was not returned, so no unsafe undo entry was created.`
      const undoRecorded = this._pushUndo({ op: exists ? 'overwrote' : 'created', path: res.path, prevContent, newContent, workspace: undoWorkspace, mutationContext })
      if (!undoRecorded) return `Saved the recording to ${res.path} in workspace "${undoWorkspace}", but no safe undo entry could be created.`
      const activeWorkspace = await this._wsName()
      if (activeWorkspace === undoWorkspace) {
        if (typeof this._openApprovedFile === 'function') await this._openApprovedFile(plugin, res.path)
        else { try { await plugin.call('fileManager', 'open', res.path, { focus: false }) } catch (e) { /* best-effort */ } }
      }
      const workspaceNote = activeWorkspace && activeWorkspace !== undoWorkspace
        ? ` The active workspace is now "${activeWorkspace}", so the saved file was not opened; switch back to "${undoWorkspace}" before undoing it.`
        : ''
      return `Saved the recording to ${res.path} (${res.txCount} transaction(s)) in workspace "${undoWorkspace}". Replay it with replay_recording, or export it with export_tronbox.${workspaceNote}`
    }
    if (name === 'replay_recording') {
      const path = input && input.path ? String(input.path) : 'scenario.json'
      await this._revealPlugin('udapp')
      // Peek env + tx count for the confirm. Replay RE-EXECUTES the recorded
      // transactions, so it is gated like a deploy (one approval for the batch).
      let environment
      try { environment = await plugin.call('udapp', 'aiGetEnvironment') } catch (e) { return 'Could not verify the replay environment — nothing was sent.' }
      if (!environment?.network?.known || environment.network.stale) return 'Replay blocked: the current network is unknown or stale. Wait for an exact network check before retrying.'
      if (environment.provider === 'injected' && environment.walletState !== 'connected') return `Replay blocked: injected wallet state is ${environment.walletState}.`
      const networkIssue = getAITaskNetworkIssue(this._activeAiToolContext?.expectedNetwork, environment)
      if (networkIssue) return { ...createToolErrorResult({ code: AI_TOOL_ERROR_CODE.NOT_READY, ...networkIssue, retryable: false }), ...(networkIssue.data ? { data: networkIssue.data } : {}) }
      let replayPath
      try { replayPath = this._safeWorkspacePath(path) } catch (e) { return 'Invalid scenario path: ' + ((e && e.message) || e) }
      let txCount = null
      let scenarioContent = null
      let replayMutationContext = null
      try {
        scenarioContent = String(await plugin.call('fileManager', 'readFile', replayPath))
        txCount = ((JSON.parse(scenarioContent) || {}).transactions || []).length
        // Bind the approved bytes to the active workspace/Git generation. The
        // Recorder receives this exact snapshot below; it must not re-read a
        // different file after the modal closes.
        replayMutationContext = await this._captureFileMutationContext(plugin, replayPath)
      } catch (e) {
        return `Could not read ${replayPath} as a scenario file — nothing was sent.`
      }
      if (!replayMutationContext) return `Could not bind ${replayPath} to the active workspace version — nothing was sent.`
      if (txCount === 0) return `${path} has no transactions to replay.`
      // The recorder model CLEARS the live journal when the batch ends — an
      // unsaved recording dies with the replay, so the user must be told at
      // approval time, not discover it at the next save/export.
      let live = null
      try { live = await plugin.call('udapp', 'aiRecordingInfo') } catch (e) { live = null }
      const liveNote = live && live.txCount ? uiMessage('\n\n⚠️ Finishing the replay CLEARS the live recording journal ({value0} step(s)). If it is not saved to a scenario file yet, reject this and save_recording first.', { value0: live.txCount }) : ''
      const ok = await this._confirmToolAction({
        title: uiMessage('AI wants to REPLAY {value0}', { value0: path }),
        body: uiMessage('Environment: {value0} ({value1})\nAccount: {value2}\nThis re-executes {value3} (deploys/calls) and rebuilds on-chain state.{value4}', { value0: environment.network.name, value1: this._aiEnvLabel(environment.provider), value2: environment.selectedAccount || uiMessage('(none)'), value3: txCount != null ? uiMessage('{value0} recorded transaction(s)', { value0: txCount }) : uiMessage('the recorded transactions'), value4: liveNote }),
        okText: uiMessage('Replay')
      })
      if (!ok) return 'User rejected the replay — do not retry it.'
      const replayPreflight = { environment, from: environment.selectedAccount, valueSun: uiMessage('(varies by scenario)'), feeLimitSun: uiMessage('(varies by scenario)') }
      const mainnetOk = await this._confirmMainnetChainWrite({ preflight: replayPreflight, action: uiMessage('replay {value0}', { value0: path }), batchCount: txCount })
      if (!mainnetOk) return 'User rejected the final Mainnet replay confirmation — do not retry it.'
      if (this._activeAiToolContext?.signal?.aborted) return 'Replay stopped before execution — nothing was sent.'
      const replayScopeError = await this._fileMutationScopeError(plugin, replayMutationContext, replayPath)
      if (replayScopeError) return replayScopeError
      let currentScenarioContent
      try { currentScenarioContent = String(await plugin.call('fileManager', 'readFile', replayPath)) } catch (e) { return `Could not re-check ${replayPath} after replay approval — nothing was sent.` }
      if (currentScenarioContent !== scenarioContent) return `${replayPath} changed after replay approval — nothing was sent. Review and approve the updated scenario again.`
      let currentEnvironment
      try { currentEnvironment = await plugin.call('udapp', 'aiGetEnvironment') } catch (e) { return 'Could not re-check the replay environment after confirmation — nothing was sent.' }
      const approvedEnvironmentKey = JSON.stringify([environment.provider, environment.network.id, environment.network.stale, environment.selectedAccount])
      const currentEnvironmentKey = JSON.stringify([currentEnvironment.provider, currentEnvironment.network?.id, currentEnvironment.network?.stale, currentEnvironment.selectedAccount])
      if (approvedEnvironmentKey !== currentEnvironmentKey) return 'The network or account changed after replay approval — nothing was sent. Review and approve the batch again.'
      if (this._activeAiToolContext?.signal?.aborted) return 'Replay stopped after the context check — nothing was sent.'
      let res
      try {
        res = await plugin.call('udapp', 'aiRunScenario', {
          path: replayPath,
          scenarioContent,
          expectedState: { content: scenarioContent },
          mutationContext: replayMutationContext
        })
      } catch (e) {
        return createToolErrorResult({
          code: AI_TOOL_ERROR_CODE.TX_UNKNOWN,
          summary: 'Replay status is unknown: ' + ((e && e.message) || e),
          retryable: false,
          userAction: 'Inspect every scenario transaction before deciding whether to replay again.',
          uncertainty: 'The replay provider failed after approval, so one or more transactions may have executed.'
        })
      }
      if (!res || res.ok === false || res.receiptPending === true) {
        const extra = (res && res.alerts && res.alerts.length) ? '\n' + res.alerts.slice(0, 5).map((a) => '⚠ ' + a).join('\n') : ''
        const transactions = Array.isArray(res?.transactions) ? res.transactions : []
        const evidence = transactions.length ? '\nReplay transaction evidence: ' + JSON.stringify(transactions) : ''
        const progress = Number.isInteger(res?.completed) && Number.isInteger(res?.total) ? `\nReplay progress: ${res.completed}/${res.total} step(s) completed.` : ''
        const unknown = !res || res.receiptPending === true
        return createToolErrorResult({
          code: unknown ? AI_TOOL_ERROR_CODE.TX_UNKNOWN : res.nothingSent === true ? AI_TOOL_ERROR_CODE.NOT_READY : AI_TOOL_ERROR_CODE.EXECUTION_REVERTED,
          summary: 'Replay failed: ' + ((res && res.message) || 'unknown error') + progress + evidence + extra,
          ...(unknown ? { uncertainty: 'At least one replay transaction may have executed without a confirmed receipt.' } : {}),
          retryable: false,
          userAction: 'Inspect the failed replay step and current chain state before preparing a new replay.'
        })
      }
      const lines = [`Replayed ${res.txCount} transaction(s) from ${path}.`]
      if (res.lastContract) lines.push(`Last deployed: ${res.lastContract}${res.lastAddress ? ' at ' + res.lastAddress : ''}.`)
      if (live && live.txCount) lines.push(`ℹ The live recording journal (${live.txCount} step(s)) was cleared by the replay; the scenario file itself is untouched.`)
      for (const a of (res.alerts || []).slice(0, 5)) lines.push('⚠ ' + a)
      return lines.join('\n')
    }
    throw new Error('Unknown tool: ' + name)
  }

  // Vendor-neutral workspace-actions path: a non-streaming tool loop (a tool
  // round-trip needs the complete message anyway). The whole exchange lands as
  // one assistant bubble, with tool activity as quoted status lines.
  runWorkspaceToolChat = async (userContent, taskEntry = null, requestConfig = this._captureAiRequestConfig(), submittedQuestion = null, originalQuestion = submittedQuestion?.text || userContent) => {
    if (!requestConfig.route) requestConfig = this._resolveAiRoute(requestConfig, 'tools')
    const configuredWorkspaceTools = getAIWorkspaceToolsForConfig(AI_WORKSPACE_TOOLS, requestConfig)
    const reviewModeActive = this.state.reviewMode?.enabled === true
    const reviewTools = reviewModeActive
      ? configuredWorkspaceTools.filter((tool) => tool?.name === 'set_review_mode' || getAIToolPolicy(tool?.name)?.riskLevel === 'R0')
      : configuredWorkspaceTools
    const workspaceTools = taskEntry || this._pendingAiTask
      ? reviewTools
      : selectReadOnlyRequestTools(reviewTools, userContent)
    const workspaceToolsNote = buildAIWorkspaceToolsNote(workspaceTools, { capabilityStatus: requestConfig.modelCapabilities?.results?.tools?.status || 'untested' }) +
      (reviewModeActive ? '\nReview mode is active: all editor/file/workspace/chain writes are blocked. Use read-only inspection, compilation, and status tools; leaving Review mode requires explicit set_review_mode approval.\n' : '')
    // A UNIQUE chatKey, not length+1: after the localStorage-fallback trim
    // (storageChatList shift()s old entries but survivors keep their keys)
    // length+1 can equal a surviving historical bubble's key — _setToolProgress
    // matches by chatKey and would overwrite that old bubble mid-history.
    const key = this._nextChatKey()
    this.handleState('loading', true)
    this.setState({ loadingCompleted: true })
    this._aiAbort = new AbortController()
    const requestSignal = this._aiAbort.signal
    const pendingTask = !taskEntry && this._pendingAiTask?.task && [AI_TASK_STATUS.PLANNED, AI_TASK_STATUS.RUNNING, AI_TASK_STATUS.WAITING_FOR_USER, AI_TASK_STATUS.FAILED, AI_TASK_STATUS.UNCERTAIN].includes(this._pendingAiTask.task.status)
      ? this._pendingAiTask
      : null
    const initialChainWriteUncertain = pendingTask?.chainWriteUncertain === true
    if (pendingTask) taskEntry = pendingTask.taskEntry
    else if (taskEntry) this._pendingAiTask = null
    // A resumed guided task keeps its original scope, but the user's latest
    // answer or restriction must reach the model too. Replaying only the entry
    // prompt silently discarded every follow-up while waiting for input.
    const modelUserContent = pendingTask && taskEntry
      ? `${taskEntry.prompt}\n\nLatest user message for this task:\n${userContent}`
      : userContent
    let taskId
    let agentRunId
    let workspace = null
    // Own this attempt's terminal steps independently of the bounded UI event
    // history. Trimming older events must not erase a failure or completed write.
    const attemptStepEvents = []
    try { workspace = (await this._wsName()) || null } catch (e) { workspace = null }
    const scopeNotice = pendingTask && this._taskWorkspaceNotice(pendingTask.task, workspace)
    if (scopeNotice) {
      // The scope guard rejected this send, not the pending task. Retain both
      // the task and the draft so switching back can genuinely resume it.
      this.setState((state) => {
        const isUnsent = (item) => submittedQuestion && item.chatKey === submittedQuestion.chatKey
        return {
          loading: false,
          loadingCompleted: false,
          reminder: scopeNotice,
          value: state.value || submittedQuestion?.text || userContent,
          chatList: state.chatList.filter((item) => !item.loading && !isUnsent(item)),
          myIssueList: state.myIssueList.filter((item) => !isUnsent(item))
        }
      })
      return
    }
    try {
      if (pendingTask) {
        taskId = pendingTask.task.taskId
        this._activeAiTask = resumeAITask(pendingTask.task)
      } else {
        taskId = `task-${Date.now()}-${key}`
        const taskSource = taskEntry ? `${taskEntry.source}:${taskEntry.entryId}` : 'chat'
        this._activeAiTask = createAITask({ taskId, goal: taskEntry?.goal || originalQuestion, source: taskSource, workspace, entry: taskEntry ? createAITaskEntrySnapshot(taskEntry) : null })
      }
      agentRunId = `run-${taskId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    } catch (error) {
      this.setState({ loading: false, loadingCompleted: false })
      this.handleErrorMessage(sanitizeAIError(error))
      return
    }
    this._activeAgentRunId = agentRunId
    if (this._agentWorkspaceStore && this._agentWorkspaceSessionId) {
      try {
        await this._agentWorkspaceStore.startRun({
          runId: agentRunId,
          taskId,
          sessionId: this._agentWorkspaceSessionId,
          attempt: pendingTask ? 2 : 1,
          modelSnapshot: {
            vendor: requestConfig.aiModelVendor,
            model: requestConfig.gptv,
            protocol: requestConfig.aiEndpointType
          },
          context: { workspace },
          now: Date.now()
        })
      } catch (error) {
        console.debug('[ai] Agent Workspace run unavailable:', error)
      }
    }
    if (pendingTask) {
      // The resume event is emitted after the durable run is created so it can
      // be attached to the new attempt rather than the closed browser session.
      this._recordAiTaskEvent({ type: 'task.resumed', task: this._activeAiTask, at: this._activeAiTask.updatedAt })
    } else {
      this._recordAiTaskEvent({ type: 'task.created', task: this._activeAiTask, at: this._activeAiTask.createdAt })
      this._activeAiTask = transitionTaskStatus(this._activeAiTask, AI_TASK_STATUS.RUNNING)
      this._recordAiTaskEvent({ type: 'task.started', task: this._activeAiTask, at: this._activeAiTask.updatedAt })
    }
    this._recordAiTaskEvent({
      type: 'model.route.selected',
      taskId,
      at: Date.now(),
      route: requestConfig.route,
      toolSurface: { exposed: workspaceTools.length, total: AI_WORKSPACE_TOOLS.length }
    })
    this._activeAiTaskUncertain = initialChainWriteUncertain
    const nextStepId = createAITaskStepIdAllocator(taskId, pendingTask, this._aiTaskEvents)
    const runtime = new AITaskRuntime({
      executeTool: async (name, input, executionContext) => {
        const notice = pendingTask && this._taskWorkspaceNotice(pendingTask.task, await this._wsName())
        if (notice) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.STATE_CHANGED, summary: englishMessage(notice), retryable: false })
        // Runtime owns a separate per-step timeout signal. Keep both that
        // cancellation boundary and the identity of this originating chat.
        return this.executeAiTool(name, input, { ...executionContext, requestSignal })
      },
      onEvent: (event) => {
        this._recordAiTaskEvent({ ...event, runId: agentRunId })
        if (event?.taskId === taskId && event.type === 'step.finished') attemptStepEvents.push(event)
      },
      initialChainWriteUncertain
    })
    const documentationResults = []
    let documentationNeedsReview = false
    let responseNoticeId
    try {
      const streamableToolVendor = ['Bank of AI', 'OpenAI', 'DeepSeek', 'Qwen', 'xAI', 'OpenAI-compatible', 'Ollama'].includes(requestConfig.aiModelVendor) && !(requestConfig.aiModelVendor === BANK_OF_AI_VENDOR && requestConfig.aiEndpointType === AI_ENDPOINT_TYPE.ANTHROPIC)
      const useStreamingToolLoop = requestConfig.enableStreaming === true && streamableToolVendor
      const toolChat = useStreamingToolLoop
        ? openAICompatibleStreamingChatWithTools
        : requestConfig.aiModelVendor === 'Anthropic' || (requestConfig.aiModelVendor === BANK_OF_AI_VENDOR && requestConfig.aiEndpointType === AI_ENDPOINT_TYPE.ANTHROPIC)
          ? anthropicChatWithTools
          : requestConfig.aiModelVendor === 'Google'
            ? geminiChatWithTools
            : openAICompatibleChatWithTools
      let finalText = await toolChat({
        apiKey: requestConfig.apiKey,
        baseUrl: requestConfig.baseUrl,
        model: requestConfig.gptv,
        aiModelVendor: requestConfig.aiModelVendor,
        endpointType: requestConfig.aiEndpointType,
        workspaceTools,
        workspaceToolsNote,
        beforeProviderRequest: async () => {
          const notice = pendingTask && this._taskWorkspaceNotice(pendingTask.task, await this._wsName())
          if (notice) throw new Error(englishMessage(notice))
          if (requestConfig.verifySource) await requestConfig.verifySource()
          await this._checkAIRequestBudget(8192)
          if (requestConfig.verifySource) await requestConfig.verifySource()
        },
        userContent: modelUserContent,
        // Prior conversation so multi-turn workflows keep context — e.g. a
        // deployed address from one message is available to interact with it
        // in the next. Without this the tool loop only saw the latest message.
        history: this.getSessionMessages(),
        executeTool: async (name, input) => {
          if (!workspaceTools.some((tool) => tool.name === name)) {
            return createUnavailableToolResult()
          }
          const controller = this._aiAbort
          const prepared = await this._prepareMcpTool(name, controller.signal)
          if (controller !== this._aiAbort || controller.signal.aborted || requestConfig.revision !== this._aiRequestConfigRevision) throw Object.assign(new Error('Tool preparation was stopped.'), { name: 'AbortError' })
          if (prepared && await this._wsName() !== workspace) return createToolErrorResult({ code: AI_TOOL_ERROR_CODE.STATE_CHANGED, summary: 'Workspace changed while preparing the tool; no action was performed.', retryable: false })
          this._recordBankOfAIToolCall(requestConfig)
          const run = await runtime.runStep({
            taskId,
            stepId: nextStepId(),
            toolName: name,
            input,
            policy: getAIToolPolicy(name),
            expectedNetwork: taskEntry?.expectedNetwork || null,
            signal: controller.signal
          })
          this._aiToolEvidence.record(key, name, run.result)
          if (name === 'search_tron_docs') documentationResults.push(run.result)
          if (name === 'deploy_contract' && run.result?.ok && run.result?.data?.contractAddress && this._isMounted) {
            const published = typeof window !== 'undefined' ? window.__tronideLastDeployment : null
            const samePublishedDeployment = published && run.result.data.transactionHash &&
              published.transactionHash === run.result.data.transactionHash
            const deployment = samePublishedDeployment
              ? { ...run.result.data, ...published }
              : run.result.data
            this.setState({ deploymentNextStep: deployment, activeKey: [] })
          }
          return run.result
        },
        // Live transcript into the same bubble as each step runs.
        onProgress: (partial) => this._setToolProgress(partial, key),
        onToolEvent: (event) => {
          if (!useStreamingToolLoop || !event?.name) return
          this._recordAiTaskEvent({ type: event.phase === 'started' ? 'tool.stream_started' : 'tool.stream_finished', taskId, toolName: event.name, at: Date.now() })
        },
        onResponseNotice: noticeId => { responseNoticeId = noticeId },
        onProviderRequest: this._createProviderRequestObserver(requestConfig, 'workspace'),
        signal: this._aiAbort.signal
      })
      if (documentationResults.length) {
        const { finalizeTronDocsAnswer } = await import(/* webpackChunkName: "ai-tron-docs" */ '../../services/aiTronDocs')
        const documentation = finalizeTronDocsAnswer(finalText, documentationResults, modelUserContent, {
          preserveWorkspaceOutcome: attemptStepEvents.some(event => event.toolName !== 'search_tron_docs')
        })
        finalText = documentation.text
        documentationNeedsReview = documentation.status === 'needs_review'
      }
      this.handleState('loading', false)
      const stepEvents = (this._aiTaskEvents || []).filter((event) => event?.taskId === taskId)
      // A task-entry request is an action request, not ordinary chat. If the
      // model answers in prose without emitting a tool call, do not report a
      // false success: preserve a stable diagnostic code for QA to separate
      // model/tool-following behavior from IDE execution failures.
      const requiresWorkspaceAction = !!taskEntry && taskEntry.requiresWorkspaceActions !== false && !pendingTask
      const actionRequiredButNoTool = requiresWorkspaceAction && !attemptStepEvents.some((event) => event?.type === 'step.finished')
      // Replace the progress bubble with the final transcript (same bubble, no
      // duplicate). Keep the owned diagnostic separate from provider text so
      // it follows the interface language, including after history is restored.
      this._setToolProgress(finalText || '(no reply)', key)
      if (actionRequiredButNoTool) this._setResponseNotice('taskNotExecuted', key, 'taskNoticeId')
      if (responseNoticeId) this._setResponseNotice(responseNoticeId, key)
      this.setState({ loadingCompleted: false })
      this.storageChatList(this.state.chatList)
      const resumedFallbackStatus = pendingTask
        ? ([AI_TASK_STATUS.FAILED, AI_TASK_STATUS.WAITING_FOR_USER, AI_TASK_STATUS.UNCERTAIN].includes(pendingTask.task.status)
          ? pendingTask.task.status
          : AI_TASK_STATUS.WAITING_FOR_USER)
        : AI_TASK_STATUS.SUCCEEDED
      let nextTaskStatus = deriveAITaskStatusFromEvents(attemptStepEvents, resumedFallbackStatus, {
        requireToolStep: requiresWorkspaceAction,
        unresolvedChainWrite: runtime.chainWriteUncertain
      })
      let workflowResult = null
      const workflow = getGoldenWorkflowForEntry(taskEntry?.entryId)
      if (workflow) {
        const evaluation = evaluateGoldenWorkflowRun({ workflowId: workflow.id, stepEvents, taskStatus: nextTaskStatus })
        // An incomplete workflow is normally resumable, but a fresh action
        // task with no tool call is a model/tool-following failure and must
        // remain failed rather than becoming waiting_for_user.
        nextTaskStatus = actionRequiredButNoTool ? AI_TASK_STATUS.FAILED : evaluation.taskStatus
        workflowResult = evaluation.workflowResult
      }
      if (documentationNeedsReview && nextTaskStatus === AI_TASK_STATUS.SUCCEEDED) nextTaskStatus = AI_TASK_STATUS.WAITING_FOR_USER
      if (['tokenLimit', 'toolTurnLimit'].includes(responseNoticeId) && nextTaskStatus === AI_TASK_STATUS.SUCCEEDED) nextTaskStatus = AI_TASK_STATUS.WAITING_FOR_USER
      this._activeAiTask = transitionTaskStatus(this._activeAiTask, nextTaskStatus)
      const taskEventType = nextTaskStatus === AI_TASK_STATUS.WAITING_FOR_USER ? 'task.waiting_for_user' : 'task.finished'
      this._recordAiTaskEvent({
        type: taskEventType,
        task: this._activeAiTask,
        at: this._activeAiTask.updatedAt,
        ...(actionRequiredButNoTool ? { errorCode: AI_TASK_ERROR_CODE.MODEL_DID_NOT_CALL_TOOL } : {})
      })
      this._recordGoldenWorkflowResult(taskEntry, this._activeAiTask, taskId, workflowResult)
      this._pendingAiTask = nextTaskStatus === AI_TASK_STATUS.WAITING_FOR_USER
        ? { task: this._activeAiTask, taskEntry, chainWriteUncertain: runtime.chainWriteUncertain, stepIdHighWater: nextStepId.highWater() }
        : null
    } catch (e) {
      this.handleState('loading', false)
      this.setState({ loadingCompleted: false })
      if (e?.name === 'AbortError' || this._aiAbort?.signal?.aborted) {
        // Keep model/tool text unchanged; store the stop marker separately.
        this._setResponseNotice('stopped', key, 'responseNoticeId', requestConfig.gptv)
        this.setState({ loadingCompleted: false })
        const stoppedStatus = this._activeAiTaskUncertain ? AI_TASK_STATUS.UNCERTAIN : AI_TASK_STATUS.CANCELLED
        this._activeAiTask = transitionTaskStatus(this._activeAiTask, stoppedStatus)
        this._pendingAiTask = null
        this._recordAiTaskEvent({ type: 'task.finished', task: this._activeAiTask, at: this._activeAiTask.updatedAt })
        this._recordGoldenWorkflowResult(taskEntry, this._activeAiTask, taskId)
      } else {
        const safeError = sanitizeAIError(e)
        console.error('workspace-actions chat error:', safeError)
        this.handleErrorMessage(safeError)
        const failedStatus = this._activeAiTaskUncertain ? AI_TASK_STATUS.UNCERTAIN : AI_TASK_STATUS.FAILED
        this._activeAiTask = transitionTaskStatus(this._activeAiTask, failedStatus)
        this._pendingAiTask = null
        this._recordAiTaskEvent({ type: 'task.finished', task: this._activeAiTask, at: this._activeAiTask.updatedAt, error: safeError.message })
        this._recordGoldenWorkflowResult(taskEntry, this._activeAiTask, taskId)
      }
    } finally {
      // A failed/cancelled summary request cannot undo an already approved
      // write. Keep the authoritative outcome visible on every exit path.
      this.setState((state) => ({ chatList: state.chatList.map((item) => item.chatKey === key ? { ...item, toolOutcomeNotice: completedWriteNotice(attemptStepEvents) } : item) }), () => this.storageChatList(this.state.chatList))
      const writeLock = this._getAiWriteLock()
      const owned = writeLock.snapshot()
      if (owned?.taskId === taskId) {
        if (this._activeAiTaskUncertain) {
          writeLock.preserveUntilExpiry(taskId, 3 * 60 * 1000)
          const preserved = writeLock.snapshot()
          this._recordAiTaskEvent({ type: 'task.write_lock_preserved', taskId, status: AI_TASK_STATUS.UNCERTAIN, at: Date.now(), expiresAt: preserved?.expiresAt })
        } else {
          writeLock.release(taskId)
          this._recordAiTaskEvent({ type: 'task.write_lock_released', taskId, status: this._activeAiTask?.status, at: Date.now() })
        }
      }
      this._activeAgentRunId = null
    }
  }

  _recordAiTaskEvent = (event) => {
    const normalizedEvent = {
      ...event,
      ...(this._agentWorkspaceSessionId && !event?.sessionId ? { sessionId: this._agentWorkspaceSessionId } : {}),
      ...(this._activeAgentRunId && !event?.runId ? { runId: this._activeAgentRunId } : {})
    }
    const safeEvent = normalizedEvent?.error != null
      ? { ...normalizedEvent, error: sanitizeAIError(normalizedEvent.error).message }
      : normalizedEvent
    this._aiTaskEvents = [...(this._aiTaskEvents || []), safeEvent].slice(-500)
    if (safeEvent?.status === AI_TASK_STATUS.UNCERTAIN || safeEvent?.task?.status === AI_TASK_STATUS.UNCERTAIN) {
      this._activeAiTaskUncertain = true
    }
    try { this.props.plugin?.events?.emit('aiTaskEvent', safeEvent) } catch (_) { /* task observers are best-effort */ }
    if (this._aiTaskStore) {
      this._aiTaskStore.recordEvent(safeEvent).then((snapshot) => {
        if (this._isMounted) this.setState({ aiTaskHistory: snapshot.tasks })
      }).catch((error) => console.debug('[ai] task history write failed:', error))
    }
    if (this._agentWorkspaceStore) {
      this._agentWorkspaceStore.recordEvent(safeEvent).catch((error) => console.debug('[ai] Agent Workspace event write failed:', error))
    }
    if (this._aiTaskMetrics) {
      this._aiTaskMetrics.recordEvent(safeEvent).then((snapshot) => {
        if (this._isMounted) this.setState({ aiLocalMetrics: snapshot })
      }).catch((error) => console.debug('[ai] local metrics write failed:', error))
    }
  }

  _recordLocalMetricEvent = (event) => {
    if (!this._aiTaskMetrics) return
    this._aiTaskMetrics.recordEvent(event).then((snapshot) => {
      if (this._isMounted) this.setState({ aiLocalMetrics: snapshot })
    }).catch((error) => console.debug('[ai] local metrics write failed:', error))
  }

  _usesOfficialBankOfAI = (config = this._captureAiRequestConfig()) =>
    config.aiModelVendor === BANK_OF_AI_VENDOR && isOfficialBankOfAIBaseUrl(config.baseUrl)

  _createProviderRequestObserver = (config, mode) => {
    const reportUsage = createAIUsageObserver(config, mode)
    return (event) => {
      reportUsage(event)
      this._recordAIUsage(event, config)
      this._recordBankOfAIProviderRequest(event, config)
    }
  }

  _recordBankOfAIProviderRequest = ({ status, durationMs, error } = {}, config) => {
    if (!this._usesOfficialBankOfAI(config)) return
    const normalizedStatus = status === 'succeeded' || status === 'cancelled' ? status : 'failed'
    this._recordLocalMetricEvent({
      type: 'integration.request.finished',
      integration: 'bankofai',
      status: normalizedStatus,
      durationMs: Number.isFinite(durationMs) ? durationMs : 0,
      ...(normalizedStatus === 'failed' ? { errorCode: classifyBankOfAIErrorCode(error) } : {})
    })
  }

  _recordBankOfAIToolCall = (config) => {
    if (!this._usesOfficialBankOfAI(config)) return
    this._recordLocalMetricEvent({ type: 'integration.tool.called', integration: 'bankofai' })
  }

  _recordGoldenWorkflowResult = (taskEntry, task, taskId, evaluatedResult = null) => {
    const workflow = getGoldenWorkflowForEntry(taskEntry?.entryId)
    if (!workflow || !task || !taskId) return
    try {
      const stepEvents = (this._aiTaskEvents || []).filter((event) => event?.taskId === taskId)
      const workflowResult = evaluatedResult || createGoldenWorkflowResult({ workflowId: workflow.id, stepEvents, taskStatus: task.status })
      this._recordAiTaskEvent({ type: 'task.workflow_result', taskId, workflowResult, at: Date.now() })
    } catch (error) {
      console.debug('[ai] Golden Workflow result unavailable:', error)
    }
  }

  _continueAiTask = async (record) => {
    const task = record?.task
    if (!task?.goal || this.state.loading || this.state.loadingCompleted) return
    const notice = this._taskWorkspaceNotice(task, await this._wsName())
    if (notice) {
      this.setState({ reminder: notice })
      return
    }
    const taskEntry = restoreAITaskEntry(task)
    const restoredEvents = Array.isArray(record?.events) ? record.events : []
    this._aiTaskEvents = [
      ...(this._aiTaskEvents || []).filter((event) => event?.taskId !== task.taskId),
      ...restoredEvents
    ].slice(-500)
    this._pendingAiTask = { task, taskEntry, steps: Array.isArray(record?.steps) ? record.steps : [], chainWriteUncertain: hasUnresolvedChainWrite(record?.steps) }
    this.setState({ value: task.goal })
    setTimeout(() => this.textAreaRef?.focus(), 0)
  }

  _exportAiTaskDiagnostic = (record, format, { includeEventLog = false } = {}) => {
    try {
      const report = createAITaskDiagnostic(record, {
        appVersion: this.props.plugin?.profile?.version || 'unknown',
        includeEventLog
      })
      const contents = serializeAITaskDiagnostic(report, format)
      const mimeType = format === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8'
      const href = URL.createObjectURL(new Blob([contents], { type: mimeType }))
      const link = document.createElement('a')
      link.href = href
      link.download = aiTaskDiagnosticFilename(report, format)
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(href), 0)
      try { gtag('event', 'click', { event_category: 'ai_user_action', event_label: `export_task_diagnostic_${format}` }) } catch (_) { /* analytics are best-effort */ }
    } catch (error) {
      console.debug('[ai] task diagnostic export failed:', error)
      this.setState({ reminder: 'Task diagnostic export failed. Try again.' })
    }
  }

  _startDeploymentNextStep = (entryId) => {
    const deployment = this.state.deploymentNextStep
    if (!deployment || this.state.loading || this.state.loadingCompleted) return
    if (deployment.contextEpoch != null && typeof window !== 'undefined') {
      const published = window.__tronideLastDeployment
      const sameContext = published &&
        published.contractAddress === deployment.contractAddress &&
        published.timestamp === deployment.timestamp &&
        published.contextEpoch === deployment.contextEpoch &&
        published.workspace === deployment.workspace
      if (!sameContext) {
        this.setState({
          deploymentNextStep: null,
          reminder: 'The deployment workspace or network changed. Deploy again in the active context before starting a next step.'
        })
        return
      }
    }
    this.submitInjectedTask({
      entryId,
      source: 'deploy',
      context: deployment,
      runtimeContext: { tronLinkDetected: true }
    })
  }

  _dismissDeploymentNextStep = () => {
    if (typeof window !== 'undefined') delete window.__tronideLastDeployment
    this.setState({ deploymentNextStep: null })
  }

  apiKeyHandle = (e) => {
    this._bumpAiRequestConfigRevision()
    this.setState({
      apiKey: e, modelCapabilities: null
    })
  }

  contextHandle = (e) => {
    this.setState({
      context: e
    })
  }

  collapseHandle = () => {
    this.setState({ activeKey: [] })
  }

  enableStreamingHandle = (checked) => {
    this._bumpAiRequestConfigRevision()
    this.setState({ enableStreaming: checked })
  }

  onClose = () => {
    const { plugin } = this.props
    plugin && plugin.call('aiPanel', 'hide')
    gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'hide_ai' })
  }

  getAiModelVendor = (vendor) => {
    this._bumpAiRequestConfigRevision()
    this.setState({ aiModelVendor: vendor, modelCapabilities: null })
  }

  endpointTypeHandle = (endpointType) => {
    this._bumpAiRequestConfigRevision()
    this.setState({ aiEndpointType: endpointType, modelCapabilities: null })
  }

  aiRouteCandidateAdd = () => {
    const candidate = createAIRouteCandidate(this._captureAiRequestConfig())
    if (!candidate) return
    this._bumpAiRequestConfigRevision()
    const candidates = [...(this._aiRouteCandidates || [])]
    const index = candidates.findIndex(item => aiRouteCandidateId(item) === aiRouteCandidateId(candidate))
    if (index >= 0) candidates[index] = candidate
    else candidates.push(candidate)
    this._aiRouteCandidates = candidates
    this.setState({ aiRouteCandidates: candidates.map(aiRouteCandidateMetadata), aiRoute: null })
  }

  aiRouteCandidateRemove = (id) => {
    this._bumpAiRequestConfigRevision()
    this._aiRouteCandidates = (this._aiRouteCandidates || []).filter(item => aiRouteCandidateId(item) !== id)
    this.setState({ aiRouteCandidates: this._aiRouteCandidates.map(aiRouteCandidateMetadata), aiRoute: null })
  }

  clearAIRouteCandidates = () => {
    this._aiRouteCandidates = []
    this._bumpAiRequestConfigRevision()
    if (this._isMounted) this.setState({ aiRouteCandidates: [], aiRoute: null })
  }

  aiRouteModeHandle = (mode) => {
    this._bumpAiRequestConfigRevision()
    this.setState({ aiRouteMode: mode === AI_ROUTE_MODE.AUTO ? AI_ROUTE_MODE.AUTO : AI_ROUTE_MODE.MANUAL, aiRoute: null })
  }

  aiRouteScopeHandle = (scope) => {
    this._bumpAiRequestConfigRevision()
    this.setState({ aiRouteScope: Object.values(AI_ROUTE_SCOPE).includes(scope) ? scope : AI_ROUTE_SCOPE.SELECTED_PROVIDER, aiRoute: null })
  }

  aiBudgetSettingsHandle = (settings) => {
    const normalized = writeAIBudgetSettings(settings)
    const ledger = this._aiBudget?.ledger || emptyAIUsageLedger()
    this._aiBudget = new AISessionBudget(normalized)
    this._aiBudget.ledger = ledger
    this.setState({ aiBudgetSettings: normalized, aiUsage: this._aiBudget.snapshot() })
  }

  reviewCopyHandle = async () => {
    if (this.state.reviewCopyInProgress) return
    const label = window.prompt('Name prefix for the editable source-only copy (1-40 letters/numbers):', 'review')
    if (label === null) return
    this.setState({ reviewCopyInProgress: true, reminder: 'Preparing an editable workspace copy…' })
    try {
      const result = await this.props.plugin?.call('filePanel', 'copyReviewWorkspace', label)
      if (this._isMounted) this.setState({ reminder: result?.message || 'Workspace copy returned no result; check the workspace list before retrying.' })
    } catch (error) {
      if (this._isMounted) this.setState({ reminder: error?.message || 'Workspace copy failed; the original remains protected.' })
    } finally {
      if (this._isMounted) this.setState({ reviewCopyInProgress: false })
    }
  }

  reviewModeHandle = async (enabled) => {
    try {
      const reviewMode = await this.props.plugin?.call('fileManager', 'setReviewMode', enabled === true)
      if (reviewMode) this.setState({ reviewMode: { ...reviewMode } })
    } catch (error) {
      this.setState({ reminder: error?.message || 'Review mode could not be changed.' })
    }
  }

  render () {
    const {
      chatList,
      value,
      loading,
      isActiveElement,
      loadingCompleted,
      modal,
      showToast,
      gptv,
      activeKey,
      enableStreaming,
      deploymentNextStep,
      reminder,
      reviewMode
    } = this.state
    const {
      isExperience,
      codeLimit
    } = this.props

    return (
      <div className="chat-wapper" id="chat-wrapper-id">
        {this.chatHistoryUnavailable() && (
          <div className="ai-request-notice alert alert-warning" role="status" data-id="aiChatLoadStatus">
            <I18nText message={this.state.chatHistoryDeleting ? 'Deleting chat history…' : this.state.chatHistoryLoading ? 'Loading chat history…' : 'Chat history could not be loaded. Retry before sending a message to keep saved conversations safe.'} />
            {this.state.chatHistoryLoadFailed && <button type="button" className="btn btn-sm btn-link" onClick={this.loadChatHistory}><I18nText message="Retry" /></button>}
          </div>
        )}
        {this.state.chatSaveFailed && (
          <div className="ai-request-notice alert alert-warning" role="alert" data-id="aiChatSaveError">
            <I18nText message="Chat history could not be saved in this browser. Download it from Chat history actions before closing or reloading." />
          </div>
        )}
        {reminder && (
          <div className="ai-request-notice alert alert-warning" role="alert" data-id="aiRequestNotice">
            <I18nText message={reminder} />
          </div>
        )}
        <div className="chat-content-outerlayer-wrapper">
          <div className="ai-topset-wrapper">
            <Collapse
              bordered={false}
              activeKey={activeKey}
              onChange={(keys) => { this.setState({ activeKey: keys }); gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'toggle_ai_config' }) }}
              items={[
                {
                  key: '1',
                  label: <span className="ai-title"><I18nText message={'TRON IDE AI Assistant'} /></span>,
                  children: <ChatSet modelCapabilitiesHandle={this.modelCapabilitiesHandle} enableStreaming={enableStreaming} enableStreamingHandle={this.enableStreamingHandle} enableWorkspaceActions={this.state.enableWorkspaceActions} workspaceActionsHandle={this.workspaceActionsHandle} enableLocalMetrics={this.state.enableLocalMetrics} localMetrics={this.state.aiLocalMetrics} localMetricsHandle={this.localMetricsHandle} clearLocalMetricsHandle={this.clearLocalMetricsHandle} collapseHandle={this.collapseHandle} gptvHandle={this.gptvHandle} apiKeyHandle={this.apiKeyHandle} baseUrlHandle={this.baseUrlHandle} contextHandle={this.contextHandle} getAiModelVendor={this.getAiModelVendor} endpointTypeHandle={this.endpointTypeHandle} panelVisible={this.props.aiPanelvisible} routeCandidates={this.state.aiRouteCandidates} routeCandidateAddHandle={this.aiRouteCandidateAdd} routeCandidateRemoveHandle={this.aiRouteCandidateRemove} clearRouteCandidatesHandle={this.clearAIRouteCandidates} routeMode={this.state.aiRouteMode} routeScope={this.state.aiRouteScope} route={this.state.aiRoute} routeModeHandle={this.aiRouteModeHandle} routeScopeHandle={this.aiRouteScopeHandle} budgetSettings={this.state.aiBudgetSettings} usage={this.state.aiUsage} budgetSettingsHandle={this.aiBudgetSettingsHandle} resetSessionBudgetHandle={this.resetAISessionBudget} reviewMode={reviewMode} reviewModeHandle={this.reviewModeHandle} reviewCopyHandle={this.reviewCopyHandle} reviewCopyInProgress={this.state.reviewCopyInProgress}/>
                }
              ]}
            />
            {
              chatList.length ? <ChatHistoryRecord chatList={chatList} clearHistoryRecord={this.handleClearChatListHistory} onNewChat={this.setNewSession} busy={loading || loadingCompleted || this.chatHistoryUnavailable()} /> : null
            }
            <span className="close-btn" onClick={this.onClose}>
              <Tooltip title={'Hide TRON IDE AI Assistant plugin'}
                align={{
                  offset: [-12, -10],
                  targetOffset: [0, 0]
                }}
              >
                <IconComponent className="tron-icon" icon="#icon-shouqi" />
              </Tooltip>
            </span>
          </div>
          <div className="chat-content-out">
            {this.state.aiTaskHistory.length > 0 ? (
              <AITaskHistoryBoundary
                currentWorkspace={reviewMode?.provider === 'localhost' ? ' - connect to localhost - ' : reviewMode?.workspace}
                history={this.state.aiTaskHistory}
                onContinue={this._continueAiTask}
                onExport={this._exportAiTaskDiagnostic}
              />
            ) : null}
            <div
              className="chat-content-wrapper"
              ref={(ref) => {
                this.chatContentWrapperRef = ref
              }}
              onScroll={this.handleScrollEvent}
            >
              <AIDeploymentNextSteps
                deployment={deploymentNextStep}
                busy={loading || loadingCompleted}
                onStart={this._startDeploymentNextStep}
                onDismiss={this._dismissDeploymentNextStep}
              />
              {chatList.length ? (
                <ChatItemsList
                  list={chatList}
                  loadingCompleted={loadingCompleted}
                  toReAnswer={this.toReAnswer}
                  setNewSession={this.setNewSession}
                />
              ) : (
                <>
                  <ChatGreetItemRender gptv={gptv} />
                </>
              )}
            </div>
          </div>
        </div>
        <div className="chat-input-wrapper">
          <div
            className={`textarea-wrapper ${
              isExperience ? 'textarea-disabled is-experience' : ''
            } ${isActiveElement ? 'textarea-focus' : ''}`}
          >
            {value.length >= codeLimit && <div id="aiInputLimit" className="small text-warning px-3 pt-2" role="status"><I18nText message="Limit reached: {limit} characters. Extra text is not added." values={{ limit: codeLimit }} /></div>}
            <div className="can-scroll">
              <I18nElement as={TextArea} i18nAttrs={['placeholder', 'aria-label']}
                aria-label="Message to AI assistant"
                ref={ref => { this.textAreaRef = ref }}
                placeholder={isExperience
                  ? 'Select an example question'
                  : 'Enter any question you are interested in'}
                autoSize
                aria-describedby={value.length >= codeLimit ? 'aiInputLimit' : undefined}
                value={value}
                onChange={(e) => {
                  // A real keystroke starts a fresh draft — leave history mode.
                  this._historyIdx = null
                  this.setState({ value: e?.target?.value.slice(0, codeLimit) })
                }}
                onKeyDown={this.onTextAreaKeyDown}
                onPressEnter={this.onTextAreaPressEnter}
                disabled={isExperience}
                onFocus={() => {
                  this.setState({ isActiveElement: true })
                }}
                onBlur={() => {
                  this.setState({ isActiveElement: false })
                }}
              />
            </div>
            <I18nElement as="button" i18nAttrs={['title', 'aria-label']}
              type="button"
              className={`submit-btn flex-center ${
                (loading || loadingCompleted) ? 'ai-busy-stop' : ((!value.trim() || isExperience) ? 'disabled' : '')
              }`}
              data-id={(loading || loadingCompleted) ? 'aiStopButton' : 'aiSendButton'}
              title={(loading || loadingCompleted) ? 'Stop (Esc)' : undefined}
              aria-label={(loading || loadingCompleted) ? 'Stop AI response' : 'Send message'}
              disabled={!(loading || loadingCompleted) && (!value.trim() || isExperience || this.chatHistoryUnavailable())}
              onClick={() => {
                // While the AI is working, the send button becomes a Stop button.
                if (loading || loadingCompleted) { this.stopAi(); return }
                gtag('event', 'click', { event_category: 'ai_user_action', event_label: 'ai_question' })
                if (this.state.activeKey?.length) this.collapseHandle()
                if (!isExperience) this.onSubmit(value)
              }}
            >
              { (loading || loadingCompleted)
                ? <span className="ai-stop-glyph" aria-hidden="true"></span>
                : <IconComponent className="tron-icon" icon="#icon-icon-fasong" /> }
            </I18nElement>
          </div>
        </div>
        {modal}
        {showToast && <Toast content={'Oldest chats were removed to make room for new ones.'} />}
      </div>
    )
  }
}

export default Chat
