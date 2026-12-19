import { useSyncExternalStore, useLayoutEffect, useRef, useState } from 'react'
import { getAddress, isAddress, isHash, zeroAddress, zeroHash, type Hash } from 'viem'
import { ShieldCheck } from 'lucide-react'
import { amount, monthInput, currentMonth, periodFor, readVaultRoster, csvHeader, csvTemplate } from './payrollForm'
import { parseAmount, UserError } from './transfer'
import { addressUrl, txUrl, short } from './record'
import { createPortal, flushSync } from 'react-dom'
import { userRejected } from './recovery'
import type { Connection, WalletState } from './wallet'
import { canSeal, verifiedAppend, vaultYear, fresh, subscribePending, pendingSubmission, signingActive, releasePending, confirmVault, readVault, registry, reveal, sendVault, type Command, type Vault, type Clear } from './vaultChain'
import manifest from '../../deployments/97-vault.json'
import './vault.css'

const example=manifest.runs.find(r=>r.size===10)!
export default function VaultPage({wallet}:{wallet:WalletState}){
  return <div className="v2">
    <div className="v2-head">
      <span className="caption">V2 · BSC Testnet 97</span>
      <h1 tabIndex={-1}>Monthly vault</h1>
      <p>One budget across groups of three. Fund a separate vault each month without granting access to your treasury.</p>
    </div>
    {wallet.connection?<Console key={wallet.connection.account} connection={wallet.connection}/>:
      <section className="v2-card"><h2>Open a payroll or find your payslip</h2>
        <p>Use a disposable wallet and test tokens only. No operator approval required.</p>
        <button className="btn" disabled={wallet.busy} onClick={wallet.connect}>{wallet.wrongChain?'Switch to BSC Testnet':'Connect test wallet'}</button>
      </section>}
    <section className="v2-card v2-proof">
      <span className="caption">Recorded testnet run · 202810</span>
      <h2>10 recipients. Four groups. One budget.</h2>
      <p>In this synthetic test, an invalid budget blocked all ten payments. After a budget increase, seven were paid. A top-up covered the other three. A final retry paid zero extra.</p>
      <p>Verified by private decryption. Public receipts show calls and encrypted handles only.</p>
      <div className="v2-flex">{['blocked0','first0','catchup9','retry9'].map((k,i)=>
        <a key={k} href={txUrl(example.transactions.find(t=>t.label===k)!.hash as Hash)} target="_blank" rel="noreferrer">{['Budget check','First group','Last catch-up','Final retry'][i]} ↗</a>)}</div>
    </section>
  </div>
}

export function nextRows(csv:string,s:Vault){
  const rows=readVaultRoster(csv,s.owner).map(e=>({recipient:getAddress(e.address),salary:parseAmount(e.salary)}))
  if(rows.length+s.rows.length>100)throw new UserError('A vault can contain at most 100 people.')
  const existing=new Set([...s.rows.map(r=>r.recipient),registry,s.address])
  if(rows.some(r=>existing.has(r.recipient)))throw new UserError('Remove recipients already added and any vault or registry address.')
  return rows
}

function Console({connection:c}:{connection:Connection}){
  const [month,setMonth]=useState(currentMonth)
  const [employer,setEmployer]=useState('')
  const [state,setState]=useState<Vault|null>()
  const [clear,setClear]=useState<Clear>()
  const [csv,setCsv]=useState(csvHeader+'\n')
  const [history,setHistory]=useState<number[]>()
  const [cap,setCap]=useState('')
  const [deposit,setDeposit]=useState('')
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const pending=useSyncExternalStore(subscribePending,pendingSubmission)
  const signing=useSyncExternalStore(subscribePending,signingActive)
  const [printing,setPrinting]=useState(false)
  const [receipt,setReceipt]=useState<Hash>()
  const active=useRef(false)
  const working=useRef(false)
  const floor=useRef(0n)
  useLayoutEffect(()=>{active.current=true;return()=>{active.current=false}},[])
  const live=()=>active.current&&c.active()
  const own=state?.owner===c.account
  const locked=Boolean(busy||pending)
  function reset(){
    setHistory(undefined);setState(undefined);setClear(undefined);setCsv(csvHeader+'\n');setCap('');setDeposit('')
    setError('');setNotice('');setReceipt(undefined)
  }
  async function job(label:string,fn:()=>Promise<void>){
    if(working.current||!live())return
    working.current=true;setBusy(label);setError('');setNotice('')
    try{await fn()}
    catch(e){
      if(live())setError(e instanceof UserError?e.message:userRejected(e)?'Wallet request cancelled.':'Request incomplete. Check wallet activity and the network before trying again.')
    }finally{
      working.current=false
      if(live())setBusy('')
    }
  }
  async function load(){
    const owner=employer.trim()||c.account
    if(!isAddress(owner)||owner===zeroAddress)throw new UserError('Enter a valid employer address.')
    setClear(undefined);setState(undefined)
    const result=await readVault(getAddress(owner),periodFor(month),c.account,floor.current)
    if(live()){
      setState(result)
      // A previously empty year can acquire a vault during create or recovery.
      if(result)setHistory(previous=>previous && !previous.includes(result.period)
        ? [...previous,result.period].sort((a,b)=>a-b) : previous)
    }
    return result
  }
  async function reconcile(hash:Hash){
    const selected=getAddress(employer.trim()||c.account)
    if(selected!==c.account)throw new UserError('Return to the original employer wallet and month.')
    const r=await confirmVault(hash,{...c,active:live},periodFor(month))
    if(!live())return
    floor.current=r.blockNumber
    setReceipt(hash)
    setNotice(r.status==='success'?'Transaction confirmed. Decrypt to verify amounts.':'Transaction reverted. Review the vault before retrying.')
    const result=await load()
    return r.status==='success'?result:null
  }
  function send(cmd:Command,message:string){
    if(locked||!window.confirm(message+'\n\nBSC Testnet 97 · test tokens only'))return
    void job('Preparing transaction and waiting for wallet confirmation…',async()=>{
      const hash=await sendVault({...c,active:live},periodFor(month),state??null,cmd)
      if(!live())return
      setReceipt(hash);setClear(undefined);setState(undefined)
      setDeposit('');setCap('')
      setBusy('Waiting for two confirmations…')
      const result=await reconcile(hash)
      if(cmd.kind==='append'&&state&&result&&live()){
        if(!verifiedAppend(state,result,cmd.rows)) throw new UserError('Roster changed. Compare the confirmed entries with your CSV before continuing.')
        setCsv(csvHeader+'\n'+preview.slice(cmd.rows.length).map(r=>','+r.recipient+','+amount(r.salary)).join('\n'))
      }
    })
  }
  let preview:ReturnType<typeof nextRows>=[]
  let problem=''
  if(state&&own&&!state.finalized&&!state.closed&&csv.trim()!==csvHeader){
    try{preview=nextRows(csv,state)}catch(e){problem=e instanceof UserError?e.message:'Check the CSV.'}
  }
  function withAmount(kind:'seal'|'raiseBudget'|'fund'){
    try{
      const value=parseAmount(kind==='fund'?deposit:cap)
      if(kind==='seal'&&!canSeal(clear))throw new UserError('Reset this draft. Salaries must be positive and the total must fit the maximum budget.')
      if(kind==='raiseBudget'&&(clear?.budget===undefined||value<=clear.budget))throw new UserError('Enter a higher absolute cap.')
      const message=kind==='fund'?'Transfer '+amount(value)+' cUSDCMock to '+state?.address+' for '+month+'? This deposit can be repeated. Check prior deposits first.':
        kind==='seal'?'Freeze all '+state?.count+' recipients for '+month+' with a budget of '+amount(value)+'? The roster cannot be edited afterwards.':
        'Increase the absolute monthly cap to '+amount(value)+'?'
      send({kind,amount:value},message)
    }catch(e){setError(e instanceof UserError?e.message:'Check the amount.')}
  }
  return <>
    <section className="v2-card">
      <h2>Find a month</h2>
      <p>Leave the employer blank for your own vault. Employees enter their employer’s address.</p>
      <div className="v2-flex">
        <label>Payroll month<input disabled={!!busy} type="month" value={month} onChange={e=>{reset();setMonth(e.target.value)}}/></label>
        <label className="v2-wide">Employer address<input disabled={!!busy} placeholder="Your connected account" value={employer} onChange={e=>{reset();setEmployer(e.target.value)}}/></label>
        <button disabled={!!busy} className="btn" onClick={()=>void job('Checking the registry…',async()=>{await load()})}>Load month</button>
      </div>
      <button className="btn pale" disabled={!!busy} onClick={()=>void job('Checking the selected year…',async()=>{
        const owner=employer.trim()||c.account
        if(!isAddress(owner)||owner===zeroAddress)throw new UserError('Enter a valid employer address.')
        const months=await vaultYear(getAddress(owner),Math.floor(periodFor(month)/100))
        if(live())setHistory(months)
      })}>Find vaults this year</button>
      {history&&<div className="v2-flex">{!history.length?'No vaults for this employer in the selected year.':history.map(m=><button key={m} className="btn pale" disabled={!!busy} onClick={()=>{reset();setMonth(monthInput(m));setNotice('Month selected. Choose Load month.')}}>{monthInput(m)}</button>)}</div>}
      <div role="status">{busy||notice}</div>
      {error&&<p role="alert">{error}</p>}
      {receipt&&<a key={receipt} href={txUrl(receipt)} target="_blank" rel="noreferrer">View transaction ↗</a>}
      {pending&&<div className="v2-warning">A previous request is unresolved. Inspect wallet activity before making another deposit.
        {isHash(pending)&&<button className="btn pale" disabled={!!busy||signing} onClick={()=>void job('Checking receipt…',async()=>{await reconcile(pending)})}>Check receipt</button>}
        <button className="btn pale" disabled={!!busy||signing} onClick={()=>{
          if(window.confirm('Only clear after independently confirming the final wallet status. This does not cancel a transaction.')&&pendingSubmission()===pending&&!signingActive()){
            releasePending(pending);reset()
          }
        }}>I checked wallet activity</button>
      </div>}
      {state===null&&<div><p>No vault found for this month.</p>
        {(!employer.trim()||employer.trim().toLowerCase()===c.account.toLowerCase())&&<button className="btn" disabled={locked} onClick={()=>send({kind:'create'},'Create a separate vault for '+month+'? Only one vault per month is allowed, even after closing.')}>Create monthly vault</button>}</div>}
    </section>
    {state&&<>
      <section className="v2-card">
        <span className="caption">{state.closed?'Closed':state.finalized?'Sealed':'Draft'} · {month}</span>
        <h2>{own?state.count+' recipients':'My payslip'}</h2>
        <a href={addressUrl(state.address)} target="_blank" rel="noreferrer">{state.address} ↗</a>
        <p><ShieldCheck size={16}/> No operator access for the V2 vault or registry. Checked at block {String(state.blockNumber)}.</p>
        {own&&<p>Separate V1 operator grant: {state.v1Grant?'active':'inactive'}. <a href="/app/treasury">Review or revoke in Treasury</a></p>}
        {!own&&!state.rows[0]?.attempted?<p>No payment attempt for this account in this vault.</p>:<>
          <div className="v2-flex">
            <button className="btn pale" disabled={!!busy} onClick={()=>clear?setClear(undefined):void job('Authorizing private decryption…',async()=>{
              const values=await reveal({...c,active:live},state)
              if(live())setClear(values)
            })}>{clear?'Hide amounts':own?'Decrypt vault':'Decrypt my payslip'}</button>
            {!own&&clear&&<button className="btn pale" disabled={!!busy} onClick={()=>void job('Verifying payslip…',async()=>{
              await fresh(state,c.account)
              if(!live())return
              flushSync(()=>setPrinting(true))
              try{window.print()}finally{setPrinting(false)}
            })}>Print payslip</button>}
          </div>
          {printing&&!own&&clear&&createPortal(<article className="vault-print">
            <h1>VeilPay · {month}</h1>
            <p>BSC Testnet 97 · cUSDCMock · block {String(state.blockNumber)}</p>
            <p>Employer {state.owner}</p><p>Employee {c.account}</p><p>Vault {state.address}</p>
            <p>Salary {amount(clear.rows[0].salary)} · Paid {amount(clear.rows[0].paid)} · Owed {amount(clear.rows[0].salary-clear.rows[0].paid)}</p>
          </article>,document.body)}
          {own&&clear&&<p>Total {amount(clear.total!)} · Paid {amount(clear.paid??0n)} {clear.budget!==undefined&&<> · Budget {amount(clear.budget)} · {clear.valid?'Within budget':'Blocked by budget'}</>}</p>}
          {state.rows.map((row,i)=>{
            const value=clear?.rows[i]
            return <div className="v2-row" key={row.recipient}><span>{i+1}. {row.recipient}</span>
              <strong>{value?'Salary '+amount(value.salary)+' · Paid '+amount(value.paid)+' · Owed '+amount(value.salary-value.paid):row.attempted?'Attempted · encrypted':'Not attempted'}</strong></div>
          })}
          {state.closed&&<p>Closed permanently. Outstanding amounts cannot be paid from this vault.</p>}
        </>}
      </section>
      {own&&!state.closed&&!state.finalized&&<section className="v2-card">
        <h2>Add recipients</h2>
        <p>Import only people not already listed. Groups of three require separate confirmations. Names stay in this tab.</p>
        <a href={'data:text/csv;charset=utf-8,'+encodeURIComponent(csvTemplate)} download="vault-roster.csv">Download CSV template</a>
        <label>Import CSV<input type="file" accept=".csv,text/csv" disabled={locked} onChange={e=>{
          const file=e.target.files?.[0];e.target.value=''
          if(file)void job('Reading CSV…',async()=>{
            if(file.size>65536)throw new UserError('Choose a CSV under 64 KB.')
            const text=await file.text()
            if(live())setCsv(text)
          })
        }}/></label>
        <label>Roster CSV<textarea rows={5} disabled={locked} value={csv} onChange={e=>setCsv(e.target.value)}/></label>
        {problem&&<p role="alert">{problem}</p>}
        {!!preview.length&&<p>{preview.length} remaining · {Math.ceil(preview.length/3)} append signatures. After sealing, allow {Math.ceil((preview.length+state.rows.length)/3)} settlement signatures per pass.</p>}
        {preview.slice(0,3).map(r=><p key={r.recipient}>{r.recipient} · {amount(r.salary)}</p>)}
        <div className="v2-flex">
          <button disabled={locked||!preview.length} className="btn" onClick={()=>send({kind:'append',rows:preview.slice(0,3)},'Encrypt and append these '+Math.min(3,preview.length)+' recipients to '+month+'?')}>Append next group</button>
          <button disabled={locked||!state.rows.length} className="btn pale" onClick={()=>send({kind:'reset'},'Discard this entire draft? Deposited tokens stay in the vault.')}>Reset draft</button>
        </div>
      </section>}
      {own&&!state.closed&&!!state.rows.length&&<section className="v2-card">
        <h2>{state.finalized?'Increase budget':'Seal the roster'}</h2>
        {clear&&!state.finalized&&!canSeal(clear)&&<p role="alert">Reset this draft. A salary is zero or the total exceeds the maximum budget.</p>}
        <p>Decrypt the roster first. The budget applies to every group combined. A low budget blocks all groups.</p>
        <div className="v2-flex"><label>Monthly budget (cUSDCMock)<input value={cap} disabled={locked} inputMode="decimal" onChange={e=>setCap(e.target.value)}/></label>
          <button className="btn" disabled={locked||!clear||(!state.finalized&&(!canSeal(clear)||csv.trim()!==csvHeader))} onClick={()=>withAmount(state.finalized?'raiseBudget':'seal')}>{state.finalized?'Raise cap':'Seal and set budget'}</button>
        </div>
      </section>}
      {own&&state.finalized&&!state.closed&&<section className="v2-card">
        <h2>Direct deposit</h2>
        <p>Use cUSDCMock from your treasury. Excess deposits remain exposed until swept. Funding twice transfers twice.</p>
        <div className="v2-flex"><label>Deposit amount<input disabled={locked} value={deposit} inputMode="decimal" onChange={e=>setDeposit(e.target.value)}/></label>
          <button className="btn" disabled={locked} onClick={()=>withAmount('fund')}>Fund vault</button></div>
        <h2>Settle by group</h2>
        <p>Each attempt costs gas. Decrypt after settlement to check what moved. A retry requests only the unpaid remainder.</p>
        {Array.from({length:Math.ceil(state.rows.length/3)},(_,group)=>{
          const first=group*3,rows=state.rows.slice(first,first+3)
          return <div key={group} className="v2-row"><span>Group {group+1} · rows {first+1}–{first+rows.length}</span>
            <button className="btn pale" disabled={locked||!clear?.valid||clear.rows.slice(first,first+3).every(r=>r.salary===r.paid)}
              onClick={()=>send({kind:'settle',group},'Settle group '+(group+1)+' for '+month+'? '+rows.map(r=>short(r.recipient)).join(', '))}>
              {rows.some(r=>r.attempted)?'Retry':'Settle'} group {group+1}</button></div>
        })}
      </section>}
      {own&&<section className="v2-card">
        <h2>Vault balance</h2>
        <p>{clear?.balance!==undefined?amount(clear.balance)+' cUSDCMock':state.balance===zeroHash?'No balance handle':state.snapshot===zeroHash?'Record a fresh encrypted snapshot, then decrypt.':'Decrypt to view the recorded balance.'}</p>
        <div className="v2-flex">
          <button className="btn pale" disabled={locked||state.balance===zeroHash} onClick={()=>send({kind:'snapshot'},'Record an encrypted snapshot for your wallet?')}>Record snapshot</button>
          {state.closed?<button className="btn" disabled={locked||state.balance===zeroHash} onClick={()=>send({kind:'sweep'},'Return the remaining balance to the employer?')}>Sweep to treasury</button>:
            <button className="btn pale" disabled={locked} onClick={()=>send({kind:'close'},'Permanently close '+month+'? Unpaid employees can no longer be paid from this vault. You cannot reopen this month. Sweep separately after closing.')}>Close permanently</button>}
        </div>
      </section>}
    </>}
  </>
}
