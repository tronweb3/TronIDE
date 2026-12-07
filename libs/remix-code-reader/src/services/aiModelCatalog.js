/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import { AI_ENDPOINT_TYPE, BANK_OF_AI_ENABLED, BANK_OF_AI_VENDOR, BANK_OF_AI_KEY_URL, DEFAULT_AI_MODEL, DEFAULT_AI_ENDPOINT_TYPE, DEFAULT_ANTHROPIC_MODEL, LOCAL_AI_DEFAULT_BASE_URL, LOCAL_AI_VENDOR, bankOfAIModelFallbacks } from './aiProviderConfig.js'
import { OPENAI_COMPATIBLE_VENDORS } from './aiToolProtocolAdapters.js'

// Curated presets are suggestions, not a claim of account access or tested capabilities.
// Model IDs are provider-owned; add compatible new releases here, not in React.
export const aiModelVendor = {
  ...(BANK_OF_AI_ENABLED ? {
    [BANK_OF_AI_VENDOR]: {
      defaultValue: DEFAULT_AI_MODEL,
      findMyAPIKeyUrl: BANK_OF_AI_KEY_URL,
      models: bankOfAIModelFallbacks[DEFAULT_AI_ENDPOINT_TYPE]
    }
  } : {}),
  Anthropic: {
    defaultValue: DEFAULT_ANTHROPIC_MODEL,
    findMyAPIKeyUrl: 'https://console.anthropic.com/settings/keys',
    models: [{
      value: 'claude-opus-5-5',
      label: 'Claude Opus 5.5'
    }, {
      value: 'claude-opus-5',
      label: 'Claude Opus 5'
    }, {
      value: 'claude-opus-4-8',
      label: 'Claude Opus 4.8'
    }, {
      value: 'claude-opus-4-7',
      label: 'Claude Opus 4.7'
    }, {
      value: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5'
    }, {
      value: 'claude-sonnet-5',
      label: 'Claude Sonnet 5'
    }, {
      value: 'claude-sonnet-4-6',
      label: 'Claude Sonnet 4.6'
    }, {
      value: 'claude-haiku-4-5-20251001',
      label: 'Claude Haiku 4.5'
    }]
  },
  OpenAI: {
    defaultValue: 'gpt-5.6-sol',
    findMyAPIKeyUrl: 'https://help.openai.com/en/articles/4936850-where-do-i-find-my-secret-api-key',
    models: [{
      value: 'gpt-5.6-sol',
      label: 'GPT-5.6 Sol'
    }, {
      value: 'gpt-5.6-terra',
      label: 'GPT-5.6 Terra'
    }, {
      value: 'gpt-5.6-luna',
      label: 'GPT-5.6 Luna'
    }, {
      value: 'gpt-5.5',
      label: 'GPT-5.5'
    }, {
      value: 'gpt-5.4',
      label: 'GPT-5.4'
    }, {
      value: 'gpt-5',
      label: 'GPT-5'
    }, {
      value: 'gpt-5-mini',
      label: 'GPT-5 mini'
    }, {
      value: 'gpt-4.1',
      label: 'GPT-4.1'
    }, {
      value: 'o4-mini',
      label: 'o4-mini'
    }, {
      value: 'gpt-4o',
      label: 'GPT-4o'
    }, {
      value: 'gpt-4',
      label: 'GPT-4'
    }, {
      value: 'gpt-3.5-turbo',
      label: 'GPT-3.5'
    }]
  },
  Google: {
    defaultValue: '',
    findMyAPIKeyUrl: 'https://aistudio.google.com/app/api-keys',
    models: [{
      // TODO: confirm the real Gemini 3.0 Pro model id against Google GenAI docs once published
      value: 'gemini-3.0-pro',
      label: 'Gemini 3.0 Pro'
    }, {
      value: 'gemini-2.5-pro',
      label: 'Gemini 2.5 Pro'
    }, {
      value: 'gemini-2.5-flash',
      label: 'Gemini 2.5 Flash'
    }, {
      value: 'gemini-2.5-flash-lite',
      label: 'Gemini 2.5 Flash Lite'
    }
    // {
    //   value:'gemini-2.0-flash',
    //   label:'Gemini 2.0 Flash',
    // }
    ]
  },
  xAI: {
    defaultValue: '',
    findMyAPIKeyUrl: 'https://console.x.ai',
    models: [{
      value: 'grok-4',
      label: 'Grok 4'
    }, {
      value: 'grok-4-fast-reasoning',
      label: 'Grok 4 Fast'
    }, {
      value: 'grok-code-fast-1',
      label: 'Grok Code Fast 1'
    }]
  },
  DeepSeek: {
    defaultValue: 'deepseek-chat',
    findMyAPIKeyUrl: 'https://platform.deepseek.com/api_keys',
    models: [{
      value: 'deepseek-reasoner',
      label: 'DeepSeek Reasoner'
    }, {
      value: 'deepseek-chat',
      label: 'DeepSeek Chat'
    }]
  },
  Qwen: {
    defaultValue: '',
    findMyAPIKeyUrl: 'https://www.alibabacloud.com/help/zh/model-studio/first-api-call-to-qwen#5058e161041ps',
    models: [{
      // TODO: confirm the real Qwen 3.7 model id against DashScope docs once published
      value: 'qwen3.7',
      label: 'Qwen 3.7'
    }, {
      value: 'qwen3-max',
      label: 'Qwen3 Max'
    }, {
      value: 'qwen3-coder-plus',
      label: 'Qwen3 Coder Plus'
    }, {
      value: 'qwen3-coder-flash',
      label: 'Qwen3 Coder Flash'
    }]
  },
  'OpenAI-compatible': {
    defaultValue: 'gpt-4o-mini',
    findMyAPIKeyUrl: '',
    models: [{
      value: 'gpt-4o-mini',
      label: 'Gateway default (gpt-4o-mini)'
    }]
  },
  [LOCAL_AI_VENDOR]: {
    defaultValue: 'llama3.2',
    findMyAPIKeyUrl: '',
    models: [{
      value: 'llama3.2',
      label: 'Llama 3.2 · local Ollama'
    }, {
      value: 'qwen2.5-coder',
      label: 'Qwen2.5 Coder · local Ollama'
    }, {
      value: 'deepseek-coder-v2',
      label: 'DeepSeek Coder V2 · local Ollama'
    }],
    localOnly: true,
    defaultBaseUrl: LOCAL_AI_DEFAULT_BASE_URL
  }
}

export const aiModelName = Object.freeze(Object.fromEntries(Object.values(aiModelVendor).flatMap(provider => provider.models.map(model => [model.value, model.displayName || model.label]))))
export const PRESET_MODEL_IDS = Object.freeze(Object.keys(aiModelName))
export const CUSTOM_MODEL_OPTION = '__tronide_custom_model__'
export const isValidAIModelId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(value) && !/^(?:sk-|glpat-|Bearer$)/i.test(value)
export const formatAIModelName = id => Object.prototype.hasOwnProperty.call(aiModelName, id) ? aiModelName[id] : (isValidAIModelId(id) ? id : '')
export const modelProtocol = (vendor, endpointType = DEFAULT_AI_ENDPOINT_TYPE) => {
  if (vendor === 'Anthropic' || (vendor === BANK_OF_AI_VENDOR && endpointType === AI_ENDPOINT_TYPE.ANTHROPIC)) return 'anthropic'
  if (vendor === 'Google') return 'google'
  return OPENAI_COMPATIBLE_VENDORS.includes(vendor) && (vendor !== BANK_OF_AI_VENDOR || endpointType === AI_ENDPOINT_TYPE.OPENAI) ? 'openai' : null
}
