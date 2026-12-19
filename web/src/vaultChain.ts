import {
  encodeFunctionData, encodePacked, getAddress, isHash, keccak256, parseAbi, toHex, zeroAddress, zeroHash,
  type Address, type Hash,
} from 'viem'
import {batchAddress} from './record'
import manifest from '../../deployments/97-vault.json'
import { rpc, TOKEN, tokenAbi, UserError } from './transfer'
import { readSubmission, awaiting, remember, userRejected } from './recovery'
import type { Connection } from './wallet'
import type { Row } from './payrollTypes'

export const registry = getAddress(manifest.registry)
const abi = parseAbi([
  'function vaults(address,uint32) view returns(address)',
  'function create(uint32)',
  'function employer() view returns(address)',
  'function registry() view returns(address)',
  'function token() view returns(address)',
  'function period() view returns(uint32)',
  'function count() view returns(uint256)',
  'function epoch() view returns(uint256)',
  'function finalized() view returns(bool)',
  'function closed() view returns(bool)',
  'function snapshotSource() view returns(bytes32)',
  'function snapshotValue() view returns(bytes32)',
  'function confidentialBalanceOf(address) view returns(bytes32)',
  'function isOperator(address,address) view returns(bool)',
  'function recipientAt(uint256) view returns(address)',
  'function entry(address) view returns((bytes32 salary,bytes32 paid,bool attempted))',
  'function budget() view returns(bytes32)',
  'function valid() view returns(bytes32)',
  'function totalSalary() view returns(bytes32)',
  'function totalPaid() view returns(bytes32)',
  'function append(uint256,uint256,address[],bytes32[],bytes)',
  'function seal(uint256,uint256,bytes32,bytes)',
  'function raiseBudget(bytes32,bytes)',
  'function reset(uint256,uint256)',
  'function settle(address[])',
  'function snapshot()',
  'function close()',
  'function sweep()',
])
export const pendingKey = 'veilpay.97.vault.pending'
export type Command = {kind:'create'|'close'|'snapshot'|'sweep'|'reset'} |
  {kind:'fund'|'seal'|'raiseBudget',amount:bigint} | {kind:'append',rows:Row[]} | {kind:'settle',group:number}

function ensure(ok: unknown, message = 'Could not verify the vault. Reload on BSC Testnet.') : asserts ok {
  if (!ok) throw new UserError(message)
}
export async function readVault(owner:Address, period:number, viewer:Address, floor=0n) {
  const blockNumber = await rpc.getBlockNumber({cacheTime:0})
  const code = await rpc.getCode({address:registry,blockNumber})
  ensure(await rpc.getChainId()===97 && blockNumber>=floor && code && keccak256(code)===manifest.runtimeHash)
  const address = await rpc.readContract({abi,address:registry,functionName:'vaults',args:[owner,period],blockNumber})
  if(address===zeroAddress) return null
  // Only this pinned, immutable factory writes the mapping, exclusively via new VeilVault.
  const base={address,abi,blockNumber}
  const fields = await rpc.multicall({blockNumber,allowFailure:false,contracts:[
    {...base,functionName:'employer'},{...base,functionName:'registry'},{...base,functionName:'token'},
    {...base,functionName:'period'},{...base,functionName:'count'},{...base,functionName:'epoch'},
    {...base,functionName:'closed'},{...base,functionName:'finalized'},{...base,functionName:'budget'},
    {...base,functionName:'totalSalary'},{...base,functionName:'totalPaid'},{...base,functionName:'valid'},
    {...base,functionName:'snapshotSource'},{...base,functionName:'snapshotValue'},
    {address:TOKEN,abi,functionName:'confidentialBalanceOf',args:[address]},
    {address:TOKEN,abi,functionName:'isOperator',args:[owner,address]},
    {address:TOKEN,abi,functionName:'isOperator',args:[owner,registry]},
    {address:TOKEN,abi,functionName:'isOperator',args:[owner,batchAddress]},
  ]})
  const [employer,factory,token,month,count,epoch,closed,finalized,budget,total,paid,valid,source,snapshot,balance,operator,registryGrant,v1Grant]=fields
  ensure(owner===employer && registry===factory && token===TOKEN && month===period && count<=100n)
  ensure(!operator&&!registryGrant,'Unexpected operator grant. Revoke it on the token before proceeding.')
  const recipients=owner===viewer ? count===0n ? [] : await rpc.multicall({blockNumber,allowFailure:false,
    contracts:Array.from({length:Number(count)},(_,i)=>({abi,address,functionName:'recipientAt' as const,args:[BigInt(i)] as const}))}) : [viewer]
  const entries=recipients.length ? await rpc.multicall({blockNumber,allowFailure:false,
    contracts:recipients.map(recipient=>({abi,address,functionName:'entry' as const,args:[recipient] as const}))}) : []
  const rows=entries.map((entry,i)=>({...entry,recipient:recipients[i]})).filter(row=>row.salary!==zeroHash)
  ensure(owner!==viewer || rows.length===Number(count))
  return {address,v1Grant,owner,period,count,epoch,closed,finalized,budget,total,paid,valid,balance,
    snapshot:source===balance?snapshot:zeroHash,rows,blockNumber}
}
export type Vault = NonNullable<Awaited<ReturnType<typeof readVault>>>
export function sameVault(a:Vault,b:Vault|null){
  if(!b || b.blockNumber<a.blockNumber)return false
  const key=(s:Vault)=>JSON.stringify({...s,blockNumber:0n},(_,v)=>typeof v==='bigint'?String(v):v)
  return key(a)===key(b)
}
export async function fresh(s:Vault,viewer:Address){
  ensure(sameVault(s,await readVault(s.owner,s.period,viewer,s.blockNumber)),'Vault changed. Reload and review it before continuing.')
}
export type Clear = {rows:(Row & {paid:bigint})[],budget?:bigint,valid?:boolean,balance?:bigint,total?:bigint,paid?:bigint}
export async function reveal(c:Connection,s:Vault):Promise<Clear>{
  const employer=c.account===s.owner
  ensure(employer || s.rows[0]?.attempted,'No attempted payment for this wallet.')
  const handles=s.rows.flatMap(r=>[r.salary,r.paid])
  if(employer)handles.push(s.budget,s.total,s.paid,s.valid,s.snapshot)
  const unique=[...new Set(handles.filter(h=>h!==zeroHash))]
  ensure(unique.length,'Nothing to decrypt yet.')
  const {createWalletContext}=await import('./zama')
  const ctx=createWalletContext(c.provider,c.account,c.active)
  try{
    await ctx.verifyWallet()
    const values:Record<string,unknown>={}
    for(let i=0;i<unique.length;i+=8){
      await ctx.verifyWallet()
      Object.assign(values,await ctx.sdk.decryption.decryptValues(unique.slice(i,i+8).map(encryptedValue=>({contractAddress:s.address,encryptedValue}))))
    }
    await fresh(s,c.account)
    await ctx.verifyWallet()
    const amount=(h:Hash)=>{
      const n=values[h]
      ensure(typeof n==='bigint'&&n>=0n,'Incomplete decryption. Try again.')
      return n
    }
    const rows=s.rows.map(r=>({recipient:r.recipient,salary:amount(r.salary),paid:amount(r.paid)}))
    ensure(rows.every(r=>r.paid<=r.salary))
    if(!employer)return {rows}
    const total=rows.reduce((a,r)=>a+r.salary,0n),paid=rows.reduce((a,r)=>a+r.paid,0n)
    if(rows.length)ensure(amount(s.total)===total)
    const balance=s.snapshot!==zeroHash?amount(s.snapshot):undefined
    if(!s.finalized)return {rows,total,balance}
    const budget=amount(s.budget),valid=values[s.valid]
    ensure(typeof valid==='boolean' && valid===(total<=budget&&rows.every(r=>r.salary>0n)) && paid===amount(s.paid)&&paid<=budget)
    return {rows,total,paid,budget,valid,balance}
  }finally{ctx.close()}
}

export async function sendVault(c:Connection,period:number,s:Vault|null,cmd:Command){
  const {createWalletContext}=await import('./zama')
  const ctx=createWalletContext(c.provider,c.account,c.active)
  try{
    await ctx.verifyWallet()
    const encrypt=async (contractAddress:Address,amounts:bigint[])=>ctx.sdk.encrypt({
      contractAddress,userAddress:c.account,values:amounts.map(value=>({type:'euint64' as const,value})),
    })
    let to:Address,data:Hash
    if(cmd.kind==='create'){
      ensure(!s&&!await readVault(c.account,period,c.account))
      to=registry
      data=encodeFunctionData({abi,functionName:'create',args:[period]})
    }else{
      ensure(s&&s.owner===c.account&&s.period===period)
      to=s.address
      switch(cmd.kind){
        case 'append': {
          ensure(cmd.rows.length>0&&cmd.rows.length<=3&&cmd.rows.length+Number(s.count)<=100)
          const {encryptedValues,inputProof}=await encrypt(to,cmd.rows.map(r=>r.salary))
          data=encodeFunctionData({abi,functionName:'append',args:[s.epoch,s.count,cmd.rows.map(r=>r.recipient),encryptedValues,inputProof]})
          break
        }
        case 'fund': {
          ensure(s.finalized&&!s.closed)
          const {encryptedValues,inputProof}=await encrypt(TOKEN,[cmd.amount])
          data=encodeFunctionData({abi:tokenAbi,functionName:'confidentialTransfer',args:[to,encryptedValues[0],inputProof]})
          to=TOKEN
          break
        }
        case 'seal': case 'raiseBudget': {
          const {encryptedValues,inputProof}=await encrypt(to,[cmd.amount])
          data=cmd.kind==='seal'?encodeFunctionData({abi,functionName:'seal',args:[s.epoch,s.count,encryptedValues[0],inputProof]}):
            encodeFunctionData({abi,functionName:'raiseBudget',args:[encryptedValues[0],inputProof]})
          break
        }
        case 'settle': {
          const group=s.rows.slice(cmd.group*3,cmd.group*3+3)
          ensure(group.length&&cmd.group>=0)
          data=encodeFunctionData({abi,functionName:'settle',args:[group.map(r=>r.recipient)]})
          break
        }
        case 'reset': data=encodeFunctionData({abi,functionName:'reset',args:[s.epoch,s.count]});break
        default: data=encodeFunctionData({abi,functionName:cmd.kind})
      }
    }
    const gas=await rpc.estimateGas({account:c.account,to,data,value:0n})
    if(s)await fresh(s,c.account)
    await ctx.verifyWallet()
    ensure(!signing&&!sessionStorage.getItem(pendingKey),'Resolve the pending transaction first.')
    const context = scope(c.account,period,to)
    sessionStorage.setItem(scopeKey,context)
    remember(pendingKey,awaiting)
    signing=true
    notify()
    try{
      let hash
      try{hash=await ctx.dispatch({to,data,gas:toHex(gas*125n/100n+8000n)},()=>{})}
      catch(e){if(userRejected(e)&&owns(context))remember(pendingKey,'');throw e}
      ensure(typeof hash==='string'&&isHash(hash)&&owns(context),'Check wallet activity before proceeding.')
      remember(pendingKey,hash)
      return hash
    }finally{signing=false;notify()}
  }finally{ctx.close()}
}

export async function vaultYear(owner:Address,year:number){
  ensure(Number.isInteger(year)&&year>=1000&&year<=9999)
  const blockNumber=await rpc.getBlockNumber({cacheTime:0})
  const code=await rpc.getCode({address:registry,blockNumber})
  ensure(await rpc.getChainId()===97&&code&&keccak256(code)===manifest.runtimeHash)
  const periods=Array.from({length:12},(_,i)=>year*100+i+1)
  const results=await rpc.multicall({blockNumber,allowFailure:false,contracts:periods.map(period=>({
    abi,address:registry,functionName:'vaults' as const,args:[owner,period] as const,
  }))})
  return periods.filter((_,i)=>results[i]!==zeroAddress)
}

export function verifiedAppend(before:Vault,after:Vault|null,added:Row[]){
  return after!==null && before.address===after.address && before.epoch===after.epoch &&
    after.count===before.count+BigInt(added.length) &&
    [...before.rows,...added].every((r,i)=>after.rows[i]?.recipient===r.recipient)
}
export function canSeal(clear:Clear|undefined){
  return !!clear?.total && clear.total<2n**64n && clear.rows.every(row=>row.salary>0n)
}

// One signing owner per tab survives a disconnect or route change. Persist only
// a digest of the public routing context, never amounts or roster contents.
const scopeKey=pendingKey+'.scope'
const scope=(account:Address,period:number,to:Address)=>keccak256(encodePacked(['address','uint32','address'],[account,period,to]))
let signing=false
const listeners=new Set<()=>void>()
export function subscribePending(listener:()=>void){
  listeners.add(listener)
  return ()=>{listeners.delete(listener)}
}
function notify(){listeners.forEach(fn=>fn())}
export const signingActive=()=>signing
export const pendingSubmission=()=>readSubmission(pendingKey)
function owns(context:Hash){
  return sessionStorage.getItem(scopeKey)===context&&pendingSubmission()===awaiting
}
export function releasePending(expected:string){
  ensure(!signing&&!!expected&&sessionStorage.getItem(pendingKey)===expected,'Check the pending wallet request.')
  remember(pendingKey,'')
  sessionStorage.removeItem(scopeKey)
  notify()
}
export async function confirmVault(hash:Hash,c:Connection,period:number){
  const r=await rpc.waitForTransactionReceipt({hash,confirmations:2,timeout:45000,pollingInterval:1100})
  ensure(c.active()&&r.transactionHash===hash&&r.blockNumber>0n&&
    (r.status==='success'||r.status==='reverted')&&r.from?.toLowerCase()===c.account.toLowerCase()&&
    r.to&&scope(c.account,period,r.to)===sessionStorage.getItem(scopeKey),
    'Receipt incomplete or changed. Check the original wallet, month and transaction.')
  releasePending(hash)
  return r
}
