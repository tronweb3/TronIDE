import tape from 'tape'
import { EventManager } from '../src/eventManager'
import { InternalCallTree } from '../src/solidity-decoder/internalCallTree'
import { solidityLocals } from '../src/solidity-decoder/localDecoder'
import { SolidityProxy } from '../src/solidity-decoder/solidityProxy'
import { TraceManager } from '../src/trace/traceManager'

const fixture = require('./resources/storage-abi-trace.json')

tape('real ABI decoding trace never interprets calldata offsets as Solidity parameters', async (t) => {
  const events = new EventManager()
  const traceManager = new TraceManager({ web3: {} })
  traceManager.trace = fixture.trace
  traceManager.tx = { input: fixture.input }
  const address = '0x' + '1'.repeat(40)
  traceManager.getCurrentCalledAddressAt = () => address
  traceManager.getCallDataAt = () => [fixture.input]
  const contract = fixture.contracts['contracts/1_Storage.sol'].Storage
  const proxy = new SolidityProxy({
    getCurrentCalledAddressAt: () => address,
    getCode: async () => ({ bytecode: '0x' + contract.evm.deployedBytecode.object })
  })
  proxy.reset(fixture)
  const tree = new InternalCallTree(events, traceManager, proxy, {}, { includeLocalVariables: true, debugWithGeneratedSources: false })
  // Retain the actual compiler source-map result while avoiding a transport or
  // code-disassembly dependency in this focused call-tree/locals regression.
  tree.extractSourceLocation = async (step) => fixture.trace[step].source
  await new Promise<void>((resolve, reject) => {
    tree.event.register('callTreeReady', () => resolve())
    tree.event.register('callTreeBuildFailed', reject)
    events.trigger('newTraceLoaded', [fixture.trace])
  })

  const wrong = []
  const abiSteps = []
  const bodySteps = []
  for (let step = 0; step < fixture.trace.length; step++) {
    const scope = tree.findScope(step)
    const locals: any = await solidityLocals(step, tree, traceManager.getStackAt(step), [], {}, [fixture.input], { start: Number.MAX_SAFE_INTEGER }, null)
    if (locals.num) {
      if (locals.num.value !== '42') wrong.push({ step, value: locals.num.value })
      if (scope.isAbiDecoding) abiSteps.push(step)
      else bodySteps.push(step)
    }
  }
  t.deepEqual(wrong, [], 'every displayed num is 42, including after the first ABI-decoder instruction')
  t.ok(abiSteps.length > 1, 'calldata remains available for the full ABI-decoding scope')
  t.ok(bodySteps.length > 1, 'the real function body still exposes live parameter values')

  const bodyStep = bodySteps[1]
  const scope = tree.findScope(bodyStep)
  const stack = traceManager.getStackAt(bodyStep)
  stack[stack.length - 1 - scope.locals.num.stackDepth] = '0x2b'
  const mutated: any = await solidityLocals(bodyStep, tree, stack, [], {}, [fixture.input], { start: Number.MAX_SAFE_INTEGER }, null)
  t.equal(mutated.num.value, '43', 'after entering the body, reassignment is read from the live stack rather than frozen calldata')
  const lastStep = fixture.trace.length - 1
  const afterReturn = await solidityLocals(lastStep, tree, traceManager.getStackAt(lastStep), [], {}, [fixture.input], { start: Number.MAX_SAFE_INTEGER }, null)
  t.deepEqual(afterReturn, {}, 'returning from the function clears out-of-scope locals')
  t.end()
})
