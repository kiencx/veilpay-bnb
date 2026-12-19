import {beforeEach,describe,expect,it,vi} from 'vitest'
import {decodeFunctionData,getAddress,zeroHash,type EIP1193Provider,type Hash} from 'viem'
import {TOKEN, tokenAbi} from './transfer'
import {pendingKey,readVault,registry,sendVault,reveal} from './vaultChain'
import {readVaultRoster,readRoster,csvHeader} from './payrollForm'
import deployment from '../../deployments/97-vault.json'

const fake=vi.hoisted(()=>({
  waitForTransactionReceipt:vi.fn(),getBlockNumber:vi.fn(),getCode:vi.fn(),getChainId:vi.fn(),readContract:vi.fn(),multicall:vi.fn(),
  encrypt:vi.fn(),estimateGas:vi.fn(),dispatch:vi.fn(),decryptValues:vi.fn(),
}))
vi.mock('./transfer',async load=>({...await load<typeof import('./transfer')>(),rpc:fake}))
vi.mock('./zama',()=>({createWalletContext:()=>({verifyWallet:vi.fn(),close:vi.fn(),dispatch:fake.dispatch,
  sdk:{encrypt:fake.encrypt,decryption:{decryptValues:fake.decryptValues}}})}))
vi.mock('../../deployments/97-vault.json',async load=>{
  const d=await load<{default:typeof deployment}>()
  const {keccak256}=await import('viem')
  return {default:{...d.default,runtimeHash:keccak256('0x1234')}}
})
const account=getAddress(deployment.employer),address=getAddress(deployment.runs[0].vault)
const c={account,active:()=>true,provider:{} as EIP1193Provider}
const h=(n:number):Hash=>'0x'+String(n).padStart(64,'0') as Hash
const who=getAddress('0x0000000000000000000000000000000000000001')
const fields=[account,registry,TOKEN,202801,1n,0n,false,true,h(1),h(2),h(3),h(4),zeroHash,zeroHash,h(7),false,false,false]
const load=async()=> (await readVault(account,202801,account))!
const store=new Map<string,string>()
beforeEach(()=>{
  vi.resetAllMocks()
  store.clear()
  vi.stubGlobal('sessionStorage',{getItem:(k:string)=>store.get(k),setItem:(k:string,v:string)=>store.set(k,v),removeItem:(k:string)=>store.delete(k)})
  fake.getBlockNumber.mockResolvedValue(12n)
  fake.getChainId.mockResolvedValue(97)
  fake.getCode.mockResolvedValue('0x1234')
  fake.readContract.mockResolvedValue(address)
  fake.multicall.mockImplementation(({contracts})=>{
    if(contracts.length>1)return fields
    return contracts[0].functionName==='recipientAt'?[who]:[{salary:h(5),paid:h(6),attempted:true}]
  })
  fake.encrypt.mockResolvedValue({encryptedValues:[h(8)],inputProof:'0xabcd'})
  fake.dispatch.mockResolvedValue(h(9))
  fake.estimateGas.mockResolvedValue(1000000n)
})
describe('monthly vault',()=>{
  it('leaves the V1 roster cap in place and checks duplicate addresses across V2 groups',()=>{
    const csv=csvHeader+'\n'+Array.from({length:10},(_,i)=>',0x'+String(i+1).padStart(40,'0')+',1').join('\n')
    expect(()=>readRoster(csv,account)).toThrow()
    expect(readVaultRoster(csv,account)).toHaveLength(10)
    expect(()=>readVaultRoster(csv+'\n'+csv.split('\n')[1],account)).toThrow(/already/)
  })
  it('verifies factory code and monthly identity before sending',async()=>{
    fake.getCode.mockResolvedValueOnce('0xab')
    await expect(load()).rejects.toThrow()
    fake.multicall.mockResolvedValueOnce([account,registry,TOKEN,202802,...fields.slice(4)])
    await expect(load()).rejects.toThrow()
    fake.multicall.mockResolvedValueOnce([...fields.slice(0,-2),true,false])
    await expect(load()).rejects.toThrow(/operator/)
  })
  it('deposits directly into the mapped vault and blocks another dispatch',async()=>{
    const s=await load()
    await sendVault(c,s.period,s,{kind:'fund',amount:10n})
    expect(fake.encrypt.mock.calls[0][0].contractAddress).toBe(TOKEN)
    const tx=fake.dispatch.mock.calls[0][0]
    expect(tx.to).toBe(TOKEN)
    expect(decodeFunctionData({abi:tokenAbi,data:tx.data}).args[0]).toBe(address)
    await expect(sendVault(c,s.period,s,{kind:'fund',amount:10n})).rejects.toThrow(/pending/)
    expect(fake.dispatch).toHaveBeenCalledTimes(1)
  })
  it('preserves unknown wallet outcomes but permits explicit rejection',async()=>{
    const s=await load()
    for(const code of [4001,-1]){
      fake.dispatch.mockRejectedValueOnce({code})
      await expect(sendVault(c,s.period,s,{kind:'close'})).rejects.toBeDefined()
      expect(store.has(pendingKey)).toBe(code!==4001)
    }
  })
  it('refuses stale deposits and stale decrypted data',async()=>{
    const s=await load()
    fake.multicall.mockResolvedValueOnce([...fields.slice(0,14),h(19),false,false,false])
    await expect(sendVault(c,s.period,s,{kind:'fund',amount:1n})).rejects.toThrow(/changed/)
    expect(fake.dispatch).not.toHaveBeenCalled()
    fake.decryptValues.mockResolvedValue({})
    fake.getBlockNumber.mockResolvedValueOnce(11n)
    await expect(reveal(c,s)).rejects.toThrow()
  })
})

import {canSeal,verifiedAppend,confirmVault,releasePending,signingActive,vaultYear} from './vaultChain'
import {zeroAddress} from 'viem'
it('checks aggregate limits, confirmed append order and year discovery',async()=>{
  const s=await load()
  const added=[{recipient:account,salary:1n}]
  const after={...s,count:2n,rows:[...s.rows,{...s.rows[0],recipient:account}]}
  expect(verifiedAppend(s,after,added)).toBe(true)
  expect(verifiedAppend(s,{...after,epoch:2n},added)).toBe(false)
  expect(verifiedAppend(s,{...after,rows:after.rows.slice().reverse()},added)).toBe(false)
  expect(verifiedAppend(s,null,added)).toBe(false)
  const rows=[{...added[0],paid:0n}]
  expect(canSeal({rows,total:2n**64n})).toBe(false)
  expect(canSeal({rows,total:2n**64n-1n})).toBe(true)
  expect(canSeal({rows:[{...rows[0],salary:0n}],total:1n})).toBe(false)
  fake.multicall.mockResolvedValueOnce(Array.from({length:12},(_,i)=>i===9?address:zeroAddress))
  expect(await vaultYear(account,2028)).toEqual([202810])
})
it('retains exclusive signing control across remounts and scopes receipt recovery',async()=>{
  const s=await load()
  let finish!:(hash:Hash)=>void
  fake.dispatch.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  const sent=sendVault(c,s.period,s,{kind:'fund',amount:1n})
  await vi.waitFor(()=>expect(signingActive()).toBe(true))
  expect(()=>releasePending(store.get(pendingKey)!)).toThrow()
  await expect(sendVault(c,s.period,s,{kind:'fund',amount:1n})).rejects.toThrow()
  finish(h(9))
  const hash=await sent
  const valid={transactionHash:hash,blockNumber:15n,from:account,to:TOKEN,status:'success'}
  fake.waitForTransactionReceipt.mockResolvedValue(valid)
  await expect(confirmVault(hash,c,202802)).rejects.toThrow()
  for(const patch of [{status:null},{from:who},{to:address},{blockNumber:0n},{transactionHash:h(3)}]){
    fake.waitForTransactionReceipt.mockResolvedValueOnce({...valid,...patch})
    await expect(confirmVault(hash,c,s.period)).rejects.toThrow()
    expect(store.get(pendingKey)).toBe(hash)
  }
  await confirmVault(hash,c,s.period)
  expect(store.has(pendingKey)).toBe(false)
})
