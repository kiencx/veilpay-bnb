// Public evidence only. No signatures, keys or private values.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicClient, http, keccak256, getAddress, parseAbi, parseEventLogs, decodeFunctionData } from 'viem'

const load = async path => JSON.parse(await readFile(new URL('../../' + path,import.meta.url)))
const d = await load('deployments/97-vault.json')
const rpc = createPublicClient({transport:http('https://bsc-testnet.bnbchain.org')})
assert.equal(await rpc.getChainId(),97)
assert.equal(d.chainId,97)
assert.deepEqual(d.runs.map(run=>run.size).sort((a,b)=>a-b),[1,3,5,10])
assert.equal(d.registry,'0x51dF0Ffb47c7343E109E312115659506a3A4abF8')
assert.equal(d.token,'0xbD875FBC6048461f703691793049Da082CeF9e78')
assert.equal(keccak256(await rpc.getCode({address:d.registry})),d.runtimeHash)
const abi = parseAbi([
  'function vaults(address,uint32) view returns(address)',
  'function create(uint32)',
  'function count() view returns(uint256)',
  'function closed() view returns(bool)',
  'function employer() view returns(address)',
  'function period() view returns(uint32)',
  'function registry() view returns(address)',
  'function token() view returns(address)',
  'function isOperator(address,address) view returns(bool)',
  'function append(uint256,uint256,address[],bytes32[],bytes)',
  'function seal(uint256,uint256,bytes32,bytes)',
  'function confidentialTransfer(address,bytes32,bytes)',
  'function settle(address[])',
  'function snapshot()',
  'function raiseBudget(bytes32,bytes)',
  'function sweep()',
  'function close()',
  'event ConfidentialTransfer(address indexed from,address indexed to,bytes32 indexed amount)',
  'event Attempt(address indexed recipient,bytes32 actual)',
])
const read = (address,functionName,...args) => rpc.readContract({abi,address,functionName,args})
const seen = new Set()
async function verify(row,to) {
  assert(!seen.has(row.hash))
  seen.add(row.hash)
  const [receipt,tx] = await Promise.all([rpc.getTransactionReceipt({hash:row.hash}),rpc.getTransaction({hash:row.hash})])
  assert.equal(receipt.status,'success')
  assert.equal(receipt.blockHash,tx.blockHash)
  assert.equal(Number(receipt.blockNumber),row.block)
  assert.equal(Number(receipt.gasUsed),row.gas)
  assert.equal(getAddress(tx.from),d.employer)
  assert.equal(tx.value,0n)
  if (!to) {
    assert.equal(getAddress(receipt.contractAddress),d.registry)
    return
  }
  assert.equal(getAddress(tx.to),to)
  const {functionName,args} = decodeFunctionData({abi,data:tx.input})
  assert.equal(functionName,row.action)
  return {args,receipt,nonce:tx.nonce}
}
await verify(d.deployment)
assert.equal(await read(d.token,'isOperator',d.employer,d.registry),false)
for (const run of d.runs) {
  const {vault,period,size} = run
  assert.equal(await read(d.registry,'vaults',d.employer,period),vault)
  assert.equal(keccak256(await rpc.getCode({address:vault})),run.runtimeHash)
  for (const [field,expected] of Object.entries({employer:d.employer,period,token:d.token,registry:d.registry,closed:true,count:BigInt(size)})) {
    assert.equal(await read(vault,field),expected)
  }
  assert.equal(await read(d.token,'isOperator',d.employer,vault),false)
  const starts = Array.from({length:Math.ceil(size / 3)},(_,i)=>i*3)
  const group = label => starts.map(i=>label+i)
  const labels = ['create',...group('append'),'seal','fund',
    ...(size===10?[...group('blocked'),'raise']:[]),...group('first'),
    ...(size===10?['topup',...group('catchup')]:[]),...group('retry'),'snapshot','close','sweep','empty']
  assert.deepEqual(run.transactions.map(t=>t.label),labels)
  const roster = []
  let previousNonce = -1
  for (const row of run.transactions) {
    const {args,receipt,nonce} = await verify(row,row.action==='create'?d.registry:row.action==='confidentialTransfer'?d.token:vault)
    assert(nonce>previousNonce,'Unexpected transaction order at '+row.label)
    previousNonce=nonce
    const stage=row.label.replace(/\d+$/,'')
    const offset=Number(row.label.slice(stage.length))
    const name=({fund:'confidentialTransfer',topup:'confidentialTransfer',empty:'snapshot',raise:'raiseBudget',
      first:'settle',retry:'settle',catchup:'settle',blocked:'settle'})[stage] ?? stage
    assert.equal(row.action,name)
    if (row.action==='seal') assert.deepEqual(args.slice(0,2),[0n,BigInt(size)])
    if (row.action==='create') assert.equal(args[0],period)
    if (row.action==='confidentialTransfer') assert.equal(args[0],vault)
    if (row.action==='append') {
      assert.equal(Number(args[1]),roster.length)
      assert.equal(Number(args[1]),offset)
      assert.equal(args[2].length,Math.min(size-offset,3))
      roster.push(...args[2])
    }
    if (row.action==='settle') {
      const attempts = parseEventLogs({abi,logs:receipt.logs.filter(l=>getAddress(l.address)===vault),eventName:'Attempt'})
      const transfers = parseEventLogs({abi,logs:receipt.logs.filter(l=>getAddress(l.address)===d.token),eventName:'ConfidentialTransfer'})
      assert.deepEqual(transfers.map(t=>[t.args.from,t.args.to,t.args.amount]),attempts.map(t=>[vault,t.args.recipient,t.args.actual]))
      assert.deepEqual(attempts.map(e=>e.args.recipient),args[0])
      assert.deepEqual(args[0],roster.slice(offset,offset+3))
    }
  }
  assert.equal(new Set(roster).size,size)
  assert.equal(roster.length,size)
  console.log(period,size,'recipients',run.transactions.length,'transactions verified')
}
console.log(seen.size,'successful receipts including registry deployment. Amounts require private decryption.')
