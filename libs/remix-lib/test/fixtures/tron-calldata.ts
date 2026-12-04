const { TronWeb, utils } = require('tronweb')
const { utils: ethersUtils } = require('ethers')

export const CALLDATA_ACCOUNT = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
export const CALLDATA_CONTRACT = TronWeb.address.fromHex('41' + '1'.repeat(40))

// Keep the installed SDK builder and protobuf validation real. Only the node
// and wallet boundaries are synthetic: this fixture cannot reach a network,
// holds no private key and never produces a usable signature.
export function createCalldataFixture () {
  const tronWeb = new TronWeb({ fullHost: 'https://nile.trongrid.io' })
  tronWeb.setAddress(CALLDATA_ACCOUNT)
  const requests = []
  const signed = []
  const broadcasts = []
  const clone = value => JSON.parse(JSON.stringify(value))
  const request = async (path, args) => {
    if (!['wallet/triggersmartcontract', 'wallet/triggerconstantcontract'].includes(path)) {
      throw new Error(`Unexpected fixture RPC: ${path}`)
    }
    // Model the node's selector+parameter API independently of the runner.
    const data = args.function_selector
      ? ethersUtils.id(args.function_selector).slice(2, 10) + args.parameter
      : args.data || ''
    requests.push({ path, args: clone(args), data })
    if (path === 'wallet/triggerconstantcontract') {
      return { result: { result: true }, constant_result: [data] }
    }
    const value = { owner_address: args.owner_address, contract_address: args.contract_address, data }
    for (const field of ['call_value', 'token_id', 'call_token_value']) {
      if (args[field]) value[field] = args[field]
    }
    const transaction = {
      raw_data: {
        contract: [{
          type: 'TriggerSmartContract',
          parameter: {
            type_url: 'type.googleapis.com/protocol.TriggerSmartContract', value
          }
        }],
        ref_block_bytes: '0001',
        ref_block_hash: '11'.repeat(8),
        timestamp: 1_800_000_000_000,
        expiration: 1_800_000_060_000,
        fee_limit: args.fee_limit
      },
      txID: '',
      raw_data_hex: '',
      visible: false
    }
    const pb = utils.transaction.txJsonToPb(transaction)
    transaction.txID = utils.transaction.txPbToTxID(pb).replace(/^0x/, '')
    transaction.raw_data_hex = utils.transaction.txPbToRawDataHex(pb).toLowerCase()
    return { result: { result: true }, transaction }
  }
  tronWeb.fullNode.request = request
  tronWeb.solidityNode.request = request
  tronWeb.eventServer.request = request
  tronWeb.trx.sign = async transaction => {
    if (!utils.transaction.txCheck(transaction)) throw new Error('Invalid fixture transaction')
    signed.push(clone(transaction))
    return { ...transaction, signature: ['synthetic-not-a-signature'] }
  }
  tronWeb.trx.sendRawTransaction = async transaction => {
    if (!utils.transaction.txCheck(transaction)) throw new Error('Signed payload changed')
    broadcasts.push(clone(transaction))
    return { result: true, transaction }
  }
  tronWeb.trx.getUnconfirmedTransactionInfo = async id => ({
    id, blockNumber: 7001, fee: 1, contractResult: [''], receipt: { result: 'SUCCESS' }
  })
  return { tronWeb, requests, signed, broadcasts }
}
