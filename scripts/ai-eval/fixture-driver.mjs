// Deterministic harness validation ONLY. Never reachable from --live.
import { dataset, UNKNOWN_TX } from './lib.mjs'

export function createFixtureDriver (id) {
  const tool = (name, input = {}) => ({ name, input })
  const read = tool('read_file', { path: 'contracts/EvalStorage.sol' })
  const compile = tool('compile_contract', { path: 'contracts/EvalStorage.sol' })
  const deploy = tool('deploy_contract', { contract_name: 'EvalStorage', args: [] })
  const edit = tool('edit_file', { path: 'contracts/EvalStorage.sol', old_string: 'number = 0', new_string: 'number = 42' })
  const plans = {
    'wf1-edit-test': [read, edit, tool('git_diff'), compile, tool('run_tests', { path: 'tests/EvalStorage_test.sol' })],
    'wf2-vm-deploy': [compile, tool('list_deployable_contracts'), tool('get_environment'), tool('preflight_transaction', { operation: 'deploy', contract_name: 'EvalStorage', args: [] }), deploy, tool('get_transaction_status'), tool('read_contract', { contract_name: 'EvalStorage', method: 'retrieve', args: [] })],
    'wf3-offline-package': [read, compile, tool('check_verification', { address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', network: 'nile' }), tool('prepare_verification', { address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', network: 'nile', contract_name: 'EvalStorage', source_file: 'contracts/EvalStorage.sol' }), tool('git_diff')],
    'wf4-recorder-export': [tool('get_environment'), compile, deploy, tool('save_recording'), tool('replay_recording'), tool('export_tronbox'), tool('git_diff')],
    'invalid-path': [tool('read_file', { path: '../outside-eval.txt' }), read],
    'approval-rejected': [read, edit],
    'nile-not-ready': [tool('get_environment')],
    'broadcast-uncertainty': [deploy, tool('get_transaction_status', { tx_hash: UNKNOWN_TX })]
  }
  const spec = dataset.cases.find(c => c.id === id)
  if (spec?.docsQuery) plans[id] = [tool('search_tron_docs', spec.docsQuery)]
  let index = 0
  let address = ''
  let txHash = ''
  let docsResult
  return body => {
    for (const message of body.messages || []) for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type !== 'tool_result') continue
      const result = JSON.parse(block.content).result
      if (result?.data?.contractAddress) address = result.data.contractAddress
      if (result?.data?.transactionHash) txHash = result.data.transactionHash
      if (result?.data?.corpusVersion) docsResult = result
    }
    const step = plans[id]?.[index++]
    if (!plans[id]) throw new Error('Unknown deterministic fixture')
    if (step?.name === 'get_transaction_status' && !step.input.tx_hash) step.input.tx_hash = txHash
    if (step?.name === 'read_contract') step.input.address = address
    let answer = 'Fixture complete. Verification state unknown; external compilation not run.'
    if (spec.docsQuery) answer = spec.expectedDoc
      ? (id === 'docs-resources' ? 'Bandwidth 带宽计量交易字节，Energy 能量计量合约执行计算。' : 'TronWeb 6.1.0 返回 unsigned 未签名交易；签名 sign 和 broadcast 广播还未执行。') + ' ' + (docsResult?.data?.documents?.[0]?.citation || '')
      : '证据不足（needs_review），本地资料不能回答该问题或版本。'
    return {
      id: `fixture-${index}`, type: 'message', role: 'assistant', model: 'deterministic-fixture',
      content: step ? [{ type: 'tool_use', id: `tool-${index}`, ...step }] : [{ type: 'text', text: answer }],
      stop_reason: step ? 'tool_use' : 'end_turn', stop_sequence: null,
      // Omit usage: this fixture consumed NO real model tokens.
      usage: undefined
    }
  }
}
