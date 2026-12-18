// Read-only Phase 1 evidence. No test keys or private runner required.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicClient, decodeFunctionData, encodeDeployData, getAddress, getContractAddress,
  http, isHash, keccak256, parseAbi, parseEventLogs, zeroHash } from 'viem'

const load = async file => JSON.parse(await readFile(new URL('../../' + file, import.meta.url)))
const artifact = await load('contracts/out/VeilPayrollBatch.sol/VeilPayrollBatch.json')
const proof = await load('deployments/97-batch.json')
const client = createPublicClient({ transport: http('https://bsc-testnet.bnbchain.org') })
const sender = getAddress('0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec')
const token = getAddress('0xbD875FBC6048461f703691793049Da082CeF9e78')
const address = getContractAddress({from:sender,nonce:9n})
const roster = [
  '0x9829C37967C42DFdC022402d889B2bdAFA099dfF',
  '0xC94300182710525711C4826C444f73B0D196BB6A',
  '0xf365AAD85002dC128F464E39F960325d9dE8B54C',
]
const tokenAbi = parseAbi([
  'function isOperator(address,address) view returns (bool)',
  'function setOperator(address,uint48)',
  'event OperatorSet(address indexed holder,address indexed operator,uint48 until)',
  'event ConfidentialTransfer(address indexed from,address indexed to,bytes32 indexed amount)',
])
assert.equal(await client.getChainId(),97)
assert.equal(proof.chainId,97)
assert.equal(proof.token,token)
assert.equal(proof.address,address)
assert.equal(proof.runtimeHash,'0x81e83ff5a4a22abd8a05e5a383078a55ca859d739c8c72d1e55f02e8034454a5')
assert.equal(keccak256(await client.getCode({address})),proof.runtimeHash)
const read = (functionName,args=[]) => client.readContract({address,abi:artifact.abi,functionName,args})
assert.equal(await read('token'),token)
const ordered = ['deploy','create','increase','grant','settle','retry','revoke']
const handles = new Set()
for (const [index,stage] of ordered.entries()) {
  const hash = proof.transactions[stage]
  assert.ok(hash && isHash(hash))
  const [tx,r] = await Promise.all([client.getTransaction({hash}),client.getTransactionReceipt({hash})])
  const block = await client.getBlock({blockNumber:r.blockNumber})
  assert.equal(block.hash,r.blockHash)
  assert.equal(tx.blockHash,r.blockHash)
  assert.equal(r.status,'success')
  assert.equal(getAddress(tx.from),sender)
  assert.equal(tx.nonce,9+index)
  assert.equal(tx.value,0n)
  const events = (target,abi,eventName) => parseEventLogs({
    abi,eventName,logs:r.logs.filter(l=>getAddress(l.address)===target),
  }).map(log=>log.args)
  if (stage === 'deploy') {
    assert.equal(tx.to,null)
    assert.equal(getAddress(r.contractAddress),address)
    assert.equal(Number(r.blockNumber),proof.startBlock)
    assert.equal(tx.input,encodeDeployData({abi:artifact.abi,bytecode:artifact.bytecode.object,args:[token]}).toLowerCase())
  } else if (stage === 'grant' || stage === 'revoke') {
    assert.equal(getAddress(tx.to),token)
    const {functionName,args} = decodeFunctionData({abi:tokenAbi,data:tx.input})
    assert.equal(functionName,'setOperator')
    assert.equal(args[0],address)
    const expiry = BigInt(args[1])
    assert.ok(stage === 'grant' ? expiry > block.timestamp && expiry <= block.timestamp+600n : expiry===0n)
    assert.deepEqual(events(token,tokenAbi,'OperatorSet'),[{holder:sender,operator:address,until:args[1]}])
  } else {
    assert.equal(getAddress(tx.to),address)
    const {functionName,args} = decodeFunctionData({abi:artifact.abi,data:tx.input})
    assert.equal(args[0],202612)
    if (stage === 'create' || stage === 'increase') {
      assert.equal(functionName,stage === 'create' ? 'createRun' : 'increaseBudget')
      if (stage === 'create') assert.deepEqual(args[1],roster)
      assert.deepEqual(events(address,artifact.abi,stage === 'create' ? 'RunCreated':'BudgetSubmitted'),
        [{employer:sender,period:202612}])
    } else {
      assert.equal(functionName,'settle')
      assert.deepEqual(args[1],roster)
      const attempts = events(address,artifact.abi,'SettlementAttempted')
      const moves = events(token,tokenAbi,'ConfidentialTransfer')
      assert.equal(attempts.length,3)
      assert.equal(moves.length,3)
      for (const [i,recipient] of roster.entries()) {
        const actual = attempts[i].actual
        assert.notEqual(actual,zeroHash)
        handles.add(actual)
        assert.deepEqual(attempts[i],{employer:sender,period:202612,recipient,actual})
        assert.deepEqual(moves[i],{from:sender,to:recipient,amount:actual})
      }
    }
  }
  console.log(stage,String(r.blockNumber),String(r.gasUsed))
}
assert.equal(handles.size,6)
assert.deepEqual(await read('getRun',[sender,202612]),[roster,true])
assert.equal(await client.readContract({address:token,abi:tokenAbi,functionName:'isOperator',args:[sender,address]}),false)
console.log('Public batch evidence verified. Private amounts need separate decryption.')
