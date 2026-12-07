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

import { getOpenaiChatByInstantiation, googleGenAIHandle, anthropicAIHandle } from './../../../services/toolsApi.js'
import { OPENAI_COMPATIBLE_VENDORS } from './../../../services/aiToolProtocolAdapters.js'
import { AI_ENDPOINT_TYPE, BANK_OF_AI_VENDOR, sanitizeAIError } from './../../../services/aiProviderConfig.js'
import { anthropicResponseText, openAIResponseText, geminiResponseText, hasAssistantResponse, responseWasTruncated } from './../../../services/aiResponseValidation.js'
import { withAIRequestErrorDisplay } from './../../../services/aiRequestPolicy.js'
import { createAIResponseError } from './../../../services/aiResponseErrors.js'
import { extractAIRequestCost, extractAIUsage, mergeAIUsage } from './../../../services/ai-model-routing.js'

// Imperative request factory used by the class-based Chat, not a React Hook.
const createChatStream = ({
  setLoading = () => {},
  setLoadingCompleted = () => {},
  setError = () => {},
  setStreamData = () => {},
  setResponseNotice = () => {},
  handleOffline = () => {}
}) => {
  const openSDKList = OPENAI_COMPATIBLE_VENDORS
  const fetchStreamData = async (params) => {
    let requestStartedAt = null
    const onProviderRequestStarted = () => { requestStartedAt = Date.now() }
    let requestReported = false
    let providerUsage = null
    let providerCost = null
    const reportRequest = (status, error) => {
      if (requestReported || requestStartedAt === null) return
      requestReported = true
      if (typeof params?.onProviderRequest !== 'function') return
      try { params.onProviderRequest({ status, durationMs: Math.max(0, Date.now() - requestStartedAt), ...(providerUsage ? { usage: providerUsage } : {}), ...(providerCost ? { cost: providerCost } : {}), ...(error ? { error } : {}) }) } catch (_) { /* metrics cannot break chat */ }
    }
    setLoading(true)
    setLoadingCompleted(true)

    try {
      if (params?.signal?.aborted) { const error = new Error('aborted'); error.name = 'AbortError'; throw error }
      let res
      const vendor = params?.aiModelVendor
      const _stream = params?.stream
      await params?.beforeProviderRequest?.()
      if (params?.signal?.aborted) { const error = new Error('aborted'); error.name = 'AbortError'; throw error }
      const usesAnthropicProtocol = vendor === 'Anthropic' || (vendor === BANK_OF_AI_VENDOR && params?.endpointType === AI_ENDPOINT_TYPE.ANTHROPIC)
      if (usesAnthropicProtocol) {
        res = await anthropicAIHandle({
          ...params, onProviderRequestStarted
        })
      } else if (openSDKList.includes(vendor)) {
        res = await getOpenaiChatByInstantiation({
          ...params,
          onProviderRequestStarted,
          stream: _stream
        })
      } else if (vendor === 'Google') {
        res = await googleGenAIHandle({
          ...params, onProviderRequestStarted
        })
      }
      setLoading(false)

      if (handleOffline && handleOffline(res)) {
        setLoadingCompleted(false)
        reportRequest('failed', new Error('offline'))
        return { status: 'failed' }
      }

      if (!res) {
        setLoadingCompleted(false)
        throw createAIResponseError('noResponse')
      } else if (res?.error?.message) {
        if (typeof res?.error?.message === 'string') {
          const safeError = withAIRequestErrorDisplay(res.error, sanitizeAIError(res.error))
          setError(safeError)
          reportRequest('failed', safeError)
        }
        setLoadingCompleted(false)
        if (typeof res?.error?.message !== 'string') reportRequest('failed', sanitizeAIError(res?.error))
        return { status: 'failed' }
      }

      let assistantMessage = ''
      let noticeId
      const protocol = usesAnthropicProtocol ? 'anthropic' : vendor === 'Google' ? 'google' : 'openai'
      providerUsage = extractAIUsage(res, protocol)
      providerCost = extractAIRequestCost(res)

      if (_stream) {
        let streamEnded = false
        const openBlocks = new Set()
        for await (const chunk of res) {
          if (params?.signal?.aborted) break
          if (chunk?.error) throw chunk.error
          providerUsage = mergeAIUsage(providerUsage, extractAIUsage(chunk, protocol))
          providerCost = extractAIRequestCost(chunk) || providerCost
          if (responseWasTruncated(chunk, protocol)) noticeId = 'tokenLimit'
          let content
          if (usesAnthropicProtocol) {
            if (chunk.type === 'content_block_start') {
              openBlocks.add(chunk.index)
              if (chunk.content_block?.type === 'text') content = chunk.content_block.text
            }
            if (chunk.type === 'content_block_stop') openBlocks.delete(chunk.index)
            if (chunk.type === 'message_stop') streamEnded = true
            if (chunk.type === 'content_block_delta' && chunk.delta?.type === 'text_delta') content = chunk.delta.text
          } else if (openSDKList.includes(vendor)) {
            const choice = chunk.choices?.[0]
            if (choice?.finish_reason) streamEnded = true
            content = choice?.delta?.content || choice?.delta?.refusal
          } else if (vendor === 'Google') {
            if (chunk.candidates?.[0]?.finishReason) streamEnded = true
            content = geminiResponseText(chunk)
          }
          if (typeof content === 'string' && content) {
            assistantMessage += content
            setStreamData(content, params?.model)
          }
        }
        // An Esc mid-stream keeps the partial text — mark it as interrupted so
        // the cut-off doesn't read like a finished (truncated-looking) answer.
        if (params?.signal?.aborted) {
          noticeId = 'stopped'
        } else {
          // SDK iterators can finish cleanly on a truncated HTTP body. EOF is
          // not a protocol terminal event, and headers are not a valid reply.
          if (!streamEnded || openBlocks.size) throw createAIResponseError('incompleteResponse')
          if (!assistantMessage.trim()) throw createAIResponseError('invalidAssistantMessage')
        }
      } else {
        if (responseWasTruncated(res, protocol)) noticeId = 'tokenLimit'
        if (!hasAssistantResponse(res, protocol)) throw createAIResponseError('invalidAssistantMessage')
        if (usesAnthropicProtocol) {
          setStreamData(anthropicResponseText(res), params?.model)
        } else if (openSDKList.includes(vendor)) {
          setStreamData(openAIResponseText(res), params?.model)
        } else if (vendor === 'Google') {
          setStreamData(geminiResponseText(res), params?.model)
        }
      }

      if (noticeId) setResponseNotice(noticeId)
      setLoadingCompleted(false)
      reportRequest(params?.signal?.aborted ? 'cancelled' : 'succeeded')
      return { status: params?.signal?.aborted ? 'cancelled' : 'succeeded', ...(noticeId ? { noticeId } : {}) }
    } catch (e) {
      setLoading(false)
      setLoadingCompleted(false)
      // Abort is a user action, not an error. SDKs vary on the name
      // (AbortError / APIUserAbortError), so also trust the signal. Still tell
      // the user it stopped — silence here looked like a hang that "fixed
      // itself" (the request may have died before the first chunk arrived).
      if (params?.signal?.aborted || /abort/i.test(e?.name || '') || e?.name === 'AbortError') {
        setResponseNotice('stopped')
        reportRequest('cancelled', e)
        return { status: 'cancelled', noticeId: 'stopped' }
      }
      const safeError = withAIRequestErrorDisplay(e, sanitizeAIError(e))
      console.error('fetchStreamData error:', safeError)
      setError(safeError)
      reportRequest('failed', safeError)
      return { status: 'failed' }
    }
  }

  return {
    fetchStreamData
  }
}

export default createChatStream
