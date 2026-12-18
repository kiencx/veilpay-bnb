import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUpRight, CalendarDays, Check, CircleAlert, LoaderCircle, LockKeyhole, Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import type { Hash } from 'viem'
import { PayrollEditor, Review, type EditorState } from './payrollEditor'
import { amount, editForm, formatOperatorStatus, monthName, newForm, paymentProgress } from './payrollForm'
import { clearPending, getPending, sendPayroll, subscribe } from './payrollRecovery'
import { detailPath, detailPeriod, employees, newPayroll, pageTitle, payroll, treasury } from './payrollRoutes'
import { PayrollHistory, RunDetails, type Recheck } from './payrollRuns'
import type { Action, PayrollClient } from './payrollTypes'
import { short, txUrl } from './record'
import { awaiting, userRejected } from './recovery'
import { UserError } from './transfer'
import { TreasuryView } from './treasury'
import type { Connection, WalletState } from './wallet'
import { useWalletWaitHint } from './useWalletWaitHint'
import './payroll.css'

type Route = { path: string, navigate: (path: string) => void }
type Outcome = { hash: Hash, reverted: boolean, recovered: boolean, path: string, kind?: Action['kind'] }
type Session = Route & EditorState & {
  busy: string, setBusy: (label: string) => void, lockedRef: {current: boolean},
  connection: Connection, outcome?: Outcome, setOutcome: (result?: Outcome) => void,
}

function Explorer({ hash }: { hash: Hash }) {
  return <a className="text-link" target="_blank" rel="noreferrer" href={txUrl(hash)}>
    <code>{short(hash)}</code> BscScan <ArrowUpRight />
  </a>
}

const workspaceCaption = (path: string) => path === treasury ? 'Wallet & treasury' : 'Payroll workspace'

export function Payroll({ wallet, path, navigate }: Route & { wallet: WalletState }) {
  const pending = useSyncExternalStore(subscribe, getPending)
  if (!wallet.connection) return <div className="pay">
    <div className="page-title"><div><span className="caption">{workspaceCaption(path)}</span><h1 tabIndex={-1}>{pageTitle(path)}</h1></div></div>
    <section className="surface pay-connect">
      <span className="wallet-mark"><LockKeyhole /></span>
      <h2>Connect your test wallet</h2>
      <p>{path === treasury
        ? 'Connect a test wallet on BSC Testnet to check its tBNB, USDCMock, confidential cUSDCMock balance and operator access. Sessions stay in memory only—reloading clears private amounts and asks you to reconnect.'
        : 'Use a dedicated employer account on BSC Testnet. Sessions stay in memory only—reloading clears private amounts and asks you to reconnect. Every transaction needs a separate confirmation.'}</p>
      <button disabled={wallet.busy} className="btn" onClick={wallet.connect}>
        {wallet.busy ? 'Checking wallet…' : wallet.wrongChain ? 'Switch network' : path === treasury ? 'Connect test wallet' : 'Connect employer wallet'}
      </button>
      <p>Use test assets only. Addresses, months and transaction times are public.</p>
      {path === treasury && <a className="text-link" href="/fund.html">Get test tokens <ArrowUpRight /></a>}
    </section>
    {pending.value && <div className="surface pay-line">Reconnect to check the previous transaction.
      {pending.value !== awaiting && <Explorer hash={pending.value} />}</div>}
  </div>
  return <Employer key={wallet.connection.account} connection={wallet.connection} path={path} navigate={navigate} />
}

function Employer(props: Route & { connection: Connection }) {
  const [form, setForm] = useState(newForm)
  // Wallet jobs belong to the session, even when another month replaces the view.
  const [busy, setBusy] = useState('')
  const lockedRef = useRef(false)
  const [outcome, setOutcome] = useState<Outcome>()
  const [attempt, setAttempt] = useState(0)
  const [client, setClient] = useState<PayrollClient | 'error'>()
  const { connection, path } = props
  const period = detailPeriod(path)
  useEffect(() => {
    let active = true
    let session: PayrollClient | undefined
    import('./payrollChain').then(({createPayrollClient}) => {
      if (!active || !connection.active()) return
      session = createPayrollClient(connection.provider, connection.account, connection.active)
      setClient(session)
    }).catch(() => { if (active) setClient('error') })
    return () => { active = false; session?.close() }
  }, [connection, attempt])

  // The heading stays mounted while the tools load: focus lands on it right after the wallet connects.
  return <div className="pay">
    <div className="page-title">
      <div><span className="caption">{workspaceCaption(path)}</span>
        <h1 tabIndex={-1}>{period ? monthName(period) : path === newPayroll && form.original ? 'Edit payroll' : pageTitle(path)}</h1>
        <p>Test assets only · cUSDCMock</p></div>
      {path === payroll ? <a className="btn" href={newPayroll}><Plus /> New payroll</a>
        : <a className="btn pale" href={payroll}><CalendarDays /> Payroll history</a>}
    </div>
    {!client ? <div className="surface pending" role="status"><LoaderCircle className="spinner" /> Loading payroll tools…</div>
      : client === 'error' ? <div className="surface pending" role="alert">Couldn’t load payroll tools.
        <button className="btn pale" onClick={() => { setClient(undefined); setAttempt(n => n + 1) }}>Try again</button></div>
      : <PayrollPage busy={busy} setBusy={setBusy} lockedRef={lockedRef} key={path} {...props} form={form} setForm={setForm}
        outcome={outcome} setOutcome={setOutcome} client={client} />}
  </div>
}

function PayrollPage({ busy, setBusy, lockedRef, client, connection, path, navigate, form, setForm, outcome, setOutcome }: Session & { client: PayrollClient }) {
  const period = detailPeriod(path)
  const hold = useSyncExternalStore(subscribe, getPending)
  const [review, setReview] = useState<Action>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [operator, setOperator] = useState<boolean | 'error'>()
  const [operatorUntil, setOperatorUntil] = useState<number>()
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000))
  const [check, setCheck] = useState(0)
  const [checked, setChecked] = useState<Hash>()
  const [resolved, setResolved] = useState(false)
  // Only a decrypt started after this tab's confirmed receipt may replace the reminder. Never inferred from the receipt.
  const [recheck, setRecheck] = useState<Recheck>()
  const mounted = useRef(false)
  // Focus target after a dialog closes into a transaction: the busy, error and receipt messages below.
  const status = useRef<HTMLDivElement>(null)
  const active = () => mounted.current && connection.active()
  const blocked = !!busy || !!hold.value
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    let current = true
    client.operator().then(value => {
      if (current) {
        setOperator(value)
        setOperatorUntil(value ? client.operatorUntil?.() : undefined)
        setNowSec(Math.floor(Date.now() / 1000))
      }
    }, () => {
      if (current) {
        setOperator('error')
        setOperatorUntil(undefined)
      }
    })
    return () => { current = false }
  }, [client, check])
  useEffect(() => {
    if (operator !== true || operatorUntil === undefined) return
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000)
    return () => window.clearInterval(timer)
  }, [operator, operatorUntil])

  function checkOperator() {
    setOperator(undefined)
    setCheck(value => value + 1)
  }

  function reload() {
    setRevision(value => value + 1)
    setError('')
    checkOperator()
  }

  async function request(label: string, task: () => Promise<void>) {
    if (lockedRef.current || !active()) return
    lockedRef.current = true
    setError('')
    setBusy(label)
    try {
      await task()
    } catch (reason) {
      if (active()) setError(userRejected(reason) ? 'Wallet request cancelled. You can try again.' :
        reason instanceof UserError ? reason.message : 'Request failed. Check your wallet, network and Zama service before trying again.')
    } finally {
      lockedRef.current = false
      setBusy('')
    }
  }

  async function receipt(hash: Hash, action?: Action) {
    const attempts = action ? 8 : 1
    for (let i = 0; i < attempts; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 1800))
      if (!active() || getPending().value !== hash) return
      let status
      try { status = await client.receipt(hash) }
      finally { if (active()) setChecked(hash) }
      if (!active() || getPending().value !== hash) return
      if (status !== 'success' && status !== 'reverted') continue
      if (!clearPending(hash)) return
      const destination = status === 'success' && action && 'draft' in action ? detailPath(action.draft.period) : path
      setOutcome({ hash, recovered: !action, reverted: status === 'reverted', path: destination, kind: action?.kind })
      if (status === 'success' && action && 'draft' in action) {
        setForm(newForm())
        navigate(detailPath(action.draft.period))
      } else if ((action?.kind === 'grant' || action?.kind === 'revoke') && path !== treasury) checkOperator()
      else reload()
      return
    }
    throw new UserError('Receipt not available yet. Check BscScan or try again shortly.')
  }

  function send(action: Action) {
    if (blocked || getPending().value) return
    flushSync(() => {
      setReview(undefined)
      setOutcome(undefined)
      setResolved(false)
      setChecked(undefined)
    })
    // The dialog has closed and its opener is about to be disabled or replaced.
    status.current?.focus()
    const encrypted = 'draft' in action || action.kind === 'increase'
    void request(encrypted ? 'Encrypting amounts in this browser and checking the transaction…' : 'Checking the transaction on chain 97…', async () => {
      const hash = await sendPayroll(client, action, active, () => {
        if (action.kind === 'settle' || action.kind === 'increase' || (action.kind === 'revoke' && path === treasury)) {
          setRevision(value => value + 1)
        }
        setBusy('Confirm the transaction in your test wallet…')
      }).catch(reason => {
        if (active() && action.kind === 'settle') checkOperator()
        throw reason
      })
      if (!active()) return
      setBusy('Waiting for a receipt on BSC Testnet…')
      await receipt(hash, action)
    })
  }

  const pending = hold.value
  const waitHint = useWalletWaitHint(busy)
  const runReceipt = outcome?.path === path && !outcome.reverted && !outcome.recovered &&
    outcome.kind !== 'grant' && outcome.kind !== 'revoke' ? outcome.hash : undefined
  const rechecked = runReceipt && recheck?.hash === runReceipt ? recheck.run : undefined
  return <>
    {busy && <div className="pay-progress" role="status"><LoaderCircle className="spinner" /> <span>{busy}{waitHint ? ' ' + waitHint : ''}</span></div>}
    <div className="pay-status" ref={status} tabIndex={-1} data-focus-anchor>
      {error && <div className="alert" role="alert"><CircleAlert /> {error}</div>}
      {outcome?.path === path && !pending && <div className={outcome.reverted ? 'pay-warning' : 'pay-verified'} role="status">
        {outcome.recovered ? <>{outcome.reverted ? 'Previous transaction reverted.' : 'Previous transaction confirmed.'} Month unverified. Check the original run in payroll history.</>
          : outcome.reverted ? 'Transaction reverted. Check the current state before retrying.' :
          outcome.kind === 'revoke' ? 'Receipt confirmed. Operator access revoked.' :
          outcome.kind === 'grant' ? 'Receipt confirmed. Operator access is checked again below.' :
          rechecked ? <>Receipt confirmed. Cumulative payroll at block {String(rechecked.block)}: {amount(rechecked.totalPaid)} of {amount(rechecked.totalSalary)} cUSDCMock
            paid, {amount(paymentProgress(rechecked).outstanding)} outstanding.</> :
          'Receipt confirmed. A receipt shows the transaction ran, not the amounts. Decrypt the run to verify any payments.'} <Explorer hash={outcome.hash} />
      </div>}
      {pending && <section className="surface pay-recovery">
        <div className="section-title"><h2>Check the previous transaction</h2>
          {pending !== awaiting && <Explorer hash={pending} />}</div>
        {hold.signing ? <p>Waiting for your wallet’s response. Do not submit again.</p> : <>
          <p>{pending === awaiting ? 'The wallet did not return a hash. Check wallet activity for a submitted transaction.' :
            'Check the original receipt before signing another transaction.'} Verify the current payroll month and operator access.</p>
          {pending !== awaiting && <button className="btn pale" disabled={!!busy} onClick={() => void request('Checking receipt…', () => receipt(pending))}>
            <RefreshCw /> Check receipt</button>}
          {!busy && (pending === awaiting || pending === checked) && <details>
            <summary>Wallet request cancelled, dropped or replaced?</summary>
            <label className="filter"><input type="checkbox" checked={resolved} onChange={e => setResolved(e.target.checked)} />
              I checked wallet activity and chain state. No transaction is pending.</label>
            <button className="btn pale" disabled={!resolved} onClick={() => void request('Clearing the hold…', async () => {
              if (clearPending(pending)) { setResolved(false); reload() }
            })}>Clear hold</button>
          </details>}
        </>}
      </section>}
    </div>
    <div className="pay-view" tabIndex={-1} data-focus-anchor>
      {period ? <RunDetails key={revision} period={period} client={client} operator={operator} busy={!!busy} blocked={blocked}
        review={setReview} refresh={reload} edit={run => { setForm(editForm(run)); navigate(newPayroll) }}
        receipt={runReceipt} onRecheck={setRecheck}
        authorize={task => void request('Checking private amounts. Sign a decryption permit if prompted…', task)} /> :
        path === treasury ? <TreasuryView key={revision} client={client} connection={connection} operator={operator}
          operatorUntil={operatorUntil} nowSec={nowSec}
          busy={!!busy} blocked={blocked} checkOperator={checkOperator} review={setReview} refresh={reload}
          authorize={(task, label) => void request(label ?? 'Checking private balance. Sign a decryption permit if prompted…', task)} /> :
        path === payroll ? <PayrollHistory key={revision} client={client} navigate={navigate} /> :
        <PayrollEditor account={connection.account} form={form} setForm={setForm} rosterOnly={path === employees}
          busy={!!busy} blocked={blocked} navigate={navigate} review={setReview} />}
    </div>
    {path !== treasury && <section className="surface pay-operator" id="pay-operator">
      <div><h2><ShieldCheck /> Operator access</h2>
        <p role="status">{formatOperatorStatus(operator, operatorUntil, nowSec, 'payroll')}</p></div>
      <div className="header-actions">
        <button className="text-link" disabled={!!busy || operator === undefined} onClick={checkOperator}><RefreshCw /> Check access</button>
        {operator !== false && <button className="btn pale" disabled={blocked}
          onClick={() => setReview({kind:'revoke'})}><Check /> Revoke access</button>}
      </div>
    </section>}
    {review && <Review action={review} account={connection.account} cancel={() => setReview(undefined)} confirm={() => send(review)} />}
  </>
}
