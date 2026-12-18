// Public replay of the signed Chrome rehearsal. Only wallet holders can verify amounts.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicClient, decodeFunctionData, getAddress, http, keccak256, parseAbi, parseEventLogs } from 'viem'

const { address, token, runtimeHash } = JSON.parse(await readFile(new URL('../../deployments/97-batch.json', import.meta.url)))
const employer = '0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec'
const recipients = [
  '0x9829C37967C42DFdC022402d889B2bdAFA099dfF',
  '0x30EB52d305119a1FFaD28b03ec05D7675bc46924',
  '0xAeBe6e9D5B587d702A3474B4Ff707dc52998e90E',
]
const steps = [
  ['createRun','0x28964399e9f54c380da8757f760ed62e4de26067d0a53aab441012279c66c359', recipients],
  ['setOperator','0x88fb905bf8dc6ee0188a4266dd8887781214a25ef29a1bd78a692464ef9b7604'],
  ['settle','0x09390bae5fb7a4f86fa4d8f62d4449b1d23164b2386079f795084ca75e468c8b', recipients.slice(0,2)],
  ['settle','0x2e2427ab598815d898935d374960a31a58f9c4d51fc2f05c4943986cf00da210', recipients.slice(2)],
  ['setOperator','0x834708c5b34d2e4c6835544934f861b80cc3776d4828f2c32f36888fe1066610'],
]
const abi = parseAbi([
  'function createRun(uint32,address[],bytes32[],bytes32,bytes)',
  'function settle(uint32,address[])',
  'function setOperator(address,uint48)',
  'function isOperator(address,address) view returns (bool)',
  'event SettlementAttempted(address indexed employer,uint32 indexed period,address indexed recipient,bytes32 actual)',
  'event ConfidentialTransfer(address indexed from,address indexed to,bytes32 indexed amount)',
])
const rpc = createPublicClient({ transport: http('https://bsc-testnet.bnbchain.org') })
assert.equal(await rpc.getChainId(),97)
assert.equal(keccak256(await rpc.getCode({address})),runtimeHash)
let previous = 0n
let cost = 0n
for (const [index,[method,hash,targets]] of steps.entries()) {
  const [tx,r] = await Promise.all([rpc.getTransaction({hash}), rpc.getTransactionReceipt({hash})])
  assert.equal(tx.hash,hash)
  assert.equal(r.transactionHash,hash)
  assert.equal(getAddress(tx.from),employer)
  assert.equal(getAddress(tx.to),targets ? address : token)
  assert.equal(tx.value,0n)
  assert.equal(r.status,'success')
  assert.ok(r.blockNumber > previous)
  previous = r.blockNumber
  cost += r.gasUsed * r.effectiveGasPrice
  const {functionName,args} = decodeFunctionData({abi,data:tx.input})
  assert.equal(functionName,method)
  if (!targets) {
    assert.equal(args[0],address)
    const timestamp = (await rpc.getBlock({blockNumber:previous})).timestamp
    const until = BigInt(args[1])
    assert.ok(index === 1 ? until > timestamp && until <= timestamp + 600n : until === 0n)
  } else {
    assert.equal(args[0],202701)
    assert.deepEqual(args[1],targets)
    if (method === 'settle') {
      const events = (contract,eventName) => parseEventLogs({abi,eventName,logs:r.logs.filter(l=>getAddress(l.address)===contract)}).map(l=>l.args)
      const attempts = events(address,'SettlementAttempted')
      const transfers = events(token,'ConfidentialTransfer')
      assert.deepEqual(attempts.map(a=>[a.employer,a.period,a.recipient]), targets.map(t=>[employer,202701,t]))
      assert.deepEqual(transfers.map(t=>[t.from,t.to,t.amount]), attempts.map(a=>[employer,a.recipient,a.actual]))
    }
  }
  console.log(method,hash,String(previous))
}
assert.equal(await rpc.readContract({address:token,abi,functionName:'isOperator',args:[employer,address]}),false)
console.log('Public replay passed. Current operator inactive. Total fee in wei:',String(cost))
