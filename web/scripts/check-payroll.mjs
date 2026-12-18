// Replay the public evidence for the Phase 0 payroll prototype. No wallet needed.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createPublicClient, decodeFunctionData, encodeDeployData, getAddress,
  getContractAddress, http, isHash, keccak256, pad, parseAbi, parseEventLogs, zeroHash } from 'viem'

const [deployment, grant, pay, retry, revoke] = process.argv.slice(2)
assert.ok(deployment && isHash(deployment), 'Pass the deployment hash, optionally followed by grant, pay, retry and revoke hashes')
const artifact = JSON.parse(await readFile(new URL('../../contracts/out/VeilPayroll.sol/VeilPayroll.json', import.meta.url)))
const token = getAddress('0xbd875fbc6048461f703691793049da082cef9e78')
const sender = getAddress('0x5b6c894182bd49138f3fbb7eae796d83e86e48ec')
const recipient = getAddress('0x9829c37967c42dfdc022402d889b2bdafa099dff')
const contract = getContractAddress({from:sender,nonce:4n})
const c = createPublicClient({transport:http('https://bsc-testnet.bnbchain.org')})
assert.equal(await c.getChainId(),97)
const abi = parseAbi([
  'function isOperator(address,address) view returns (bool)',
  'event OperatorSet(address indexed holder,address indexed operator,uint48 until)',
  'function setOperator(address,uint48)',
  'event ConfidentialTransfer(address indexed from,address indexed to,bytes32 indexed amount)',
])
async function verify(hash, to, nonce) {
  const [tx,r] = await Promise.all([c.getTransaction({hash}),c.getTransactionReceipt({hash})])
  assert.equal(r.status,'success')
  assert.equal(tx.blockHash,r.blockHash)
  assert.equal(r.blockHash,(await c.getBlock({blockNumber:r.blockNumber})).hash)
  assert.equal(getAddress(tx.from),sender)
  assert.equal(tx.to && getAddress(tx.to),to)
  assert.equal(tx.nonce,nonce)
  assert.equal(tx.value,0n)
  return {tx,r}
}
const {tx,r} = await verify(deployment,null,4)
assert.equal(getAddress(r.contractAddress),contract)
assert.equal(keccak256(tx.input),keccak256(encodeDeployData({
  abi:artifact.abi,bytecode:artifact.bytecode.object,args:[token],
})))
let runtime = artifact.deployedBytecode.object
for (const {start,length} of Object.values(artifact.deployedBytecode.immutableReferences).flat()) {
  assert.equal(length,32)
  const pos = 2+start*2
  runtime = runtime.slice(0,pos)+pad(token).slice(2)+runtime.slice(pos+length*2)
}
const runtimeHash = keccak256(runtime)
assert.equal(keccak256(await c.getCode({address:contract})),runtimeHash)
assert.equal(getAddress(await c.readContract({address:contract,abi:artifact.abi,functionName:'token'})),token)
console.log({contract,runtimeHash,block:String(r.blockNumber)})
async function operator(blockNumber) {
  return c.readContract({address:token,abi,functionName:'isOperator',args:[sender,contract],blockNumber})
}
if (process.argv.length > 3) {
  assert.equal(process.argv.length,7)
  for (const [hash,nonce,expected] of [[grant,5,true],[revoke,8,false]]) {
    const {tx,r} = await verify(hash,token,nonce)
    const call = decodeFunctionData({abi,data:tx.input})
    assert.equal(call.functionName,'setOperator')
    assert.equal(getAddress(call.args[0]),contract)
    const expiry = BigInt(call.args[1])
    const timestamp = (await c.getBlock({blockNumber:r.blockNumber})).timestamp
    assert.ok(expected ? expiry > timestamp && expiry <= timestamp + 600n : expiry === 0n)
    const events = parseEventLogs({abi,eventName:'OperatorSet',logs:r.logs.filter(l=>getAddress(l.address)===token)})
    assert.equal(events.length,1)
    const {holder,operator:target,until} = events[0].args
    assert.equal(getAddress(holder),sender)
    assert.equal(getAddress(target),contract)
    assert.equal(BigInt(until),expiry)
  }
  for (const [hash,nonce,name] of [[pay,6,'pay'],[retry,7,'retry']]) {
    const {tx,r} = await verify(hash,contract,nonce)
    const call = decodeFunctionData({abi:artifact.abi,data:tx.input})
    assert.equal(call.functionName,name)
    assert.equal(Number(call.args[0]),202612)
    assert.equal(getAddress(call.args[1]),recipient)
    const event = (address,abi,eventName) => {
      const entries = parseEventLogs({abi,eventName,logs:r.logs.filter(l=>getAddress(l.address)===address)})
      assert.equal(entries.length,1)
      return entries[0].args
    }
    const settlement = event(contract,artifact.abi,'SettlementAttempted')
    const moved = event(token,abi,'ConfidentialTransfer')
    assert.equal(getAddress(settlement.employer),sender)
    assert.equal(getAddress(settlement.recipient),recipient)
    assert.equal(Number(settlement.period),202612)
    assert.equal(getAddress(moved.from),sender)
    assert.equal(getAddress(moved.to),recipient)
    assert.equal(moved.amount,settlement.actual)
    assert.notEqual(moved.amount,zeroHash)
  }
  assert.equal(await operator(),false)
  console.log('Grant, pay, retry and revocation verified. Amounts require private verification.')
}
