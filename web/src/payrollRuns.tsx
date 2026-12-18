import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronRight, EyeOff, KeyRound, LoaderCircle,
  Pencil, RefreshCw, Search, ShieldAlert, ShieldCheck,
} from 'lucide-react'
import type { Address, Hash } from 'viem'
import deployment from '../../deployments/97-batch.json'
import { amount, budgetCheck, canPay, currentMonth, monthName, paymentProgress, periodFor } from './payrollForm'
import { detailPath, payroll } from './payrollRoutes'
import type { Action, PayrollClient, PrivateRun, PublicRun } from './payrollTypes'
import { number, txUrl } from './record'
import { parseAmount, UserError } from './transfer'
import { AddressText, Avatar, SourceBadge, StatusPill } from './ui'

type Page = { from: bigint, to: bigint, latest: bigint, events: Awaited<ReturnType<PayrollClient['history']>> }
const start = BigInt(deployment.startBlock)
const pageSize = 1000n

async function readPage(client: PayrollClient, latest?: bigint, to?: bigint): Promise<Page> {
  const head = latest ?? await client.block()
  const upper = to ?? head
  const lower = upper - pageSize + 1n
  const from = lower < start ? start : lower
  return { from, to: upper, latest: head, events: await client.history(from, upper) }
}

type RunState = 'checking' | 'draft' | 'locked' | 'unverified'

// Public run state for each listed period, read from the contract. Payment status is never inferred from events.
function useRunStates(client: PayrollClient, page?: Page) {
  const [states, setStates] = useState<{ page: Page, values: Record<number, RunState> }>()
  useEffect(() => {
    if (!page) return
    let active = true
    const settle = (period: number, state: RunState) => {
      if (active) setStates(value => ({ page, values: { ...(value?.page === page ? value.values : {}), [period]: state } }))
    }
    for (const { period } of page.events) {
      client.load(period).then(run => settle(period, run ? (run.locked ? 'locked' : 'draft') : 'unverified'),
        () => settle(period, 'unverified'))
    }
    return () => { active = false }
  }, [client, page])
  return states && states.page === page ? states.values : {}
}

function RunStatePill({ state }: { state: RunState }) {
  if (state === 'locked') return <StatusPill tone="locked">Locked</StatusPill>
  if (state === 'draft') return <StatusPill tone="draft">Created · draft</StatusPill>
  if (state === 'unverified') return <StatusPill tone="unverified">Unverified</StatusPill>
  return <span className="pay-run-checking"><LoaderCircle className="spinner" /> Checking state…</span>
}

export function PayrollHistory({ client, navigate }: { client: PayrollClient, navigate: (path: string) => void }) {
  const [month, setMonth] = useState(currentMonth)
  const [error, setError] = useState('')
  const [range, setRange] = useState<{ latest?: bigint, to?: bigint }>({})
  const [page, setPage] = useState<Page | 'error'>()
  useEffect(() => {
    let active = true
    readPage(client, range.latest, range.to).then(value => {
      if (active) setPage(value)
    }, () => { if (active) setPage('error') })
    return () => { active = false }
  }, [client, range])
  const states = useRunStates(client, page === 'error' ? undefined : page)
  function open(latest?: bigint, to?: bigint) {
    setPage(undefined)
    setRange({ latest, to })
  }
  return <section className="surface pay-history" aria-labelledby="pay-history-title">
    <div className="section-title">
      <div><h2 id="pay-history-title">My payroll runs</h2>
        <p>Runs this wallet created as employer. Open a month and decrypt it to see what was paid.</p></div>
    </div>
    <form className="pay-lookup" onSubmit={event => {
      event.preventDefault()
      try { navigate(detailPath(periodFor(month))) }
      catch { setError('Choose a valid payroll month.') }
    }}>
      <div><h3>Find a period</h3><p>Look up any month directly on the contract, even outside the blocks below.</p></div>
      <label>Payroll month<input required type="month" min="1000-01" max="9999-12" value={month}
        aria-invalid={error ? true : undefined} aria-describedby={error ? 'pay-lookup-error' : undefined}
        onChange={e => { setMonth(e.target.value); setError('') }} /></label>
      <button className="btn"><Search /> Load month</button>
      {error && <p role="alert" id="pay-lookup-error" className="alert">{error}</p>}
    </form>
    <div className="pay-history-range">
      <p>{page && page !== 'error' ? <>Creation events for this wallet in blocks {number(page.from)}–{number(page.to)}.</>
        : 'Creation events for this wallet, newest blocks first.'}</p>
      <button className="text-link" disabled={!page} onClick={() => open()}><RefreshCw /> Latest blocks</button>
    </div>
    {!page ? <p className="pay-history-wait" role="status"><LoaderCircle className="spinner" /> Checking creation events…</p> :
      page === 'error' ? <div className="pay-line" role="alert">
        History unavailable. Try a direct month lookup above.
        <button className="text-link" onClick={() => open(range.latest, range.to)}>Try again</button>
      </div> : <>
        {page.events.length ? <ul className="pay-runs">{page.events.map(event => <li key={event.hash} className="pay-run-row">
          <div className="pay-run-name">
            <strong>{monthName(event.period)}</strong>
            <span>Employer · this wallet</span>
          </div>
          <RunStatePill state={states[event.period] ?? 'checking'} />
          <a className="text-link pay-run-tx" href={txUrl(event.hash)} target="_blank" rel="noreferrer">
            Created at block {number(event.block)} <ArrowUpRight />
          </a>
          <a className="btn pale pay-run-open" href={detailPath(event.period)} aria-label={'Open ' + monthName(event.period)}>
            Open <ChevronRight /></a>
        </li>)}</ul> : <div className="empty"><Search /><p>No runs created in this range.</p></div>}
        {page.events.length > 0 && <p className="pay-run-legend">
          <strong>Created · draft</strong> nothing paid yet, the roster can still change. <strong>Locked</strong> settlement
          started; decrypt the month to see what was paid. <strong>Unverified</strong> the contract could not be read; open the month to check.
        </p>}
        <div className="pay-line pay-history-pages">
          <button className="btn pale" disabled={page.from === start}
            onClick={() => open(page.latest, page.from - 1n)}><ArrowLeft /> Older blocks</button>
          <button className="btn pale" disabled={page.to === page.latest}
            onClick={() => open(page.latest, page.to + pageSize)}>Newer blocks <ArrowRight /></button>
        </div>
      </>}
  </section>
}

export type RunControls = {
  client: PayrollClient, busy: boolean, blocked: boolean, operator?: boolean | 'error',
  review: (action: Action) => void, edit: (run: PrivateRun) => void,
  authorize: (task: () => Promise<void>) => void,
}

// A decrypt that started after a confirmed receipt in this tab. The page uses it to replace its reminder.
export type Recheck = { hash: Hash, run: PrivateRun }

// One fixed mask for every hidden amount, so the placeholder never hints at the number of digits.
const MASK = '••••••'
function Masked() {
  return <span className="pay-mask"><span aria-hidden="true">{MASK}</span><span className="sr-only">Encrypted</span></span>
}

const payPills = {
  empty: ['unpaid', 'Unpaid'], unpaid: ['unpaid', 'Unpaid'], partial: ['partial', 'Partially paid'],
  paid: ['paid', 'Paid in full'], overpaid: ['error', 'Check amounts'],
} as const

type Totals = Pick<PrivateRun, 'totalPaid' | 'totalSalary'> & { rows: Pick<PrivateRun['rows'][number], 'salary' | 'paid'>[] }

// The navy result panel shared by the employer run and the employee payslip. It stays mounted across
// Decrypt and Hide, so focus can rest on it while its control is swapped.
export function PaidHero({ run, action, owed = 'Outstanding', source, who = 'this employer wallet' }: {
  run?: Totals, action?: ReactNode, owed?: string, source?: string, who?: string,
}) {
  const progress = run && paymentProgress(run)
  const people = run?.rows.length ?? 0
  const settled = run?.rows.filter(row => row.salary > 0n && row.paid >= row.salary).length ?? 0
  return <div className={'pay-hero ' + (progress?.state ?? 'masked')} role="group" aria-label="Payment summary"
    tabIndex={-1} data-focus-anchor>
    <div className="pay-hero-figures">
      <div>
        <span className="pay-hero-label">Paid / Salary</span>
        <p className="pay-hero-amount">
          <strong>{run ? amount(run.totalPaid) : <Masked />}</strong>
          <span className="pay-hero-of"> / {run ? <span>{amount(run.totalSalary)}</span> : <Masked />}</span> <small>cUSDCMock</small>
        </p>
      </div>
      <div className="pay-hero-owed">
        <span className="pay-hero-label">{owed}</span>
        <p className="pay-hero-amount"><strong>{progress ? amount(progress.outstanding) : <Masked />}</strong></p>
      </div>
    </div>
    {progress ? <div className="pay-meter" role="progressbar" aria-label="Paid of total salary" aria-valuemin={0}
      aria-valuemax={100} aria-valuenow={progress.fill} aria-valuetext={progress.label + ' paid'}>
      <span className="pay-meter-fill" style={{ width: progress.fill + '%' }} data-fill={progress.fill} />
    </div> : <div className="pay-meter" aria-hidden="true" />}
    <div className="pay-hero-foot">
      {progress ? <p>
        <strong>{progress.state === 'overpaid' ? 'Paid exceeds salary. Reload the month before acting.' : progress.label + ' paid'}</strong>
        <span>{source ?? `${settled} of ${people} ${people === 1 ? 'person' : 'people'} fully paid`} · from decrypted payroll records</span>
      </p> : <p><strong>Amounts are encrypted</strong>
        <span>Only {who} can decrypt them. Sign a private decryption permit if prompted. This check costs no gas.</span></p>}
      {action}
    </div>
  </div>
}

function BudgetLine({ run }: { run?: PrivateRun }) {
  if (!run) return <div className="pay-budget masked">
    <span className="pay-budget-title"><ShieldCheck /> Encrypted budget check</span>
    <strong>Result hidden until you decrypt</strong>
    <span className="pay-budget-meta">Budget <Masked /></span>
  </div>
  const check = budgetCheck(run)
  return <div className={'pay-budget ' + check.kind} role="group" aria-label="Encrypted budget check">
    <span className="pay-budget-title">{check.kind === 'within' ? <ShieldCheck /> : <ShieldAlert />} Encrypted budget check</span>
    <strong>{check.kind === 'over' ? `Over budget by ${amount(check.excess)} cUSDCMock` :
      check.kind === 'invalid' ? 'Invalid · a salary is zero or the total is too large' :
      check.kind === 'missing' ? 'Budget unavailable · reload the month' :
      `Within budget · ${amount(check.headroom)} cUSDCMock headroom`}</strong>
    <span className="pay-budget-meta">Budget {amount(run.budget)}</span>
  </div>
}

function LedgerHead() {
  return <div className="pay-ledger-head" aria-hidden="true">
    <span>Recipient</span><span>Salary</span><span>Paid</span><span>Owed</span>
  </div>
}

function Figures({ row }: { row?: PrivateRun['rows'][number] }) {
  const owed = row && (row.salary > row.paid ? row.salary - row.paid : 0n)
  return <div className="pay-figures">
    <div><span className="pay-cell-label">Salary</span><strong>{row ? amount(row.salary) : <Masked />}</strong></div>
    <div><span className="pay-cell-label">Paid</span><strong>{row ? amount(row.paid) : <Masked />}</strong></div>
    <div className={owed ? 'is-owed' : undefined}><span className="pay-cell-label">Owed</span>
      <strong>{owed === undefined ? <Masked /> : owed === 0n ? <><Check /> 0.00</> : amount(owed)}</strong></div>
  </div>
}

export function RunDetails({ period, refresh, receipt, onRecheck, ...controls }: RunControls & {
  period: number, refresh: () => void, receipt?: Hash, onRecheck?: (value?: Recheck) => void,
}) {
  const [run, setRun] = useState<PublicRun | null | 'error'>()
  const [unlocked, setUnlocked] = useState<{ run: PrivateRun, after?: Hash }>()
  const { client, busy, authorize } = controls
  useEffect(() => {
    let active = true
    client.load(period).then(data => { if (active) setRun(data) }, () => { if (active) setRun('error') })
    return () => { active = false }
  }, [client, period])
  useEffect(() => {
    if (!unlocked?.after || !onRecheck) return
    onRecheck({ hash: unlocked.after, run: unlocked.run })
    return () => onRecheck(undefined)
  }, [unlocked, onRecheck])
  if (run === undefined) return <div className="surface pending" role="status"><LoaderCircle className="spinner" /> Reading the payroll contract…</div>
  if (run === 'error') return <div className="surface pending" role="alert">Couldn’t load this month. Check your wallet and connection.
    <button className="btn pale" onClick={refresh}>Try again</button></div>
  if (run === null) return <section className="surface empty"><h2>No payroll for this month</h2>
    <p>Check the selected employer or choose another month.</p>
    <div className="header-actions">
      <a className="text-link" href={payroll}>Find another run</a>
      <button className="btn pale" onClick={refresh}><RefreshCw /> Reload month</button>
    </div>
  </section>
  const progress = unlocked && paymentProgress(unlocked.run)
  const count = run.recipients.length
  return <>
    <section className="surface pay-run" tabIndex={-1} data-focus-anchor aria-labelledby="pay-run-title">
      <div className="section-title pay-run-head">
        <div>
          <div className="pay-pills">
            <StatusPill tone={run.locked ? 'locked' : 'draft'}>{run.locked ? 'Locked' : 'Draft'}</StatusPill>
            {progress && <StatusPill tone={payPills[progress.state][0]}>{payPills[progress.state][1]}</StatusPill>}
            <SourceBadge source="connected" />
          </div>
          <h2 id="pay-run-title">{run.locked ? 'Roster locked' : 'Editable draft'}</h2>
          <p>{count} recipient{count !== 1 && 's'} · cUSDCMock · {run.locked
            ? 'Recipients and salaries are final.' : 'Nothing is paid until the first settlement.'}</p>
          {unlocked && <p>Payroll checked at block {number(unlocked.run.block)}.</p>}
        </div>
        <div className="header-actions">
          {unlocked && <button className="text-link" onClick={() => setUnlocked(undefined)}><EyeOff /> Hide amounts</button>}
          <button className="btn pale" disabled={busy} onClick={refresh}><RefreshCw /> Reload month</button>
        </div>
      </div>
      <PaidHero run={unlocked?.run} action={!unlocked && <button className="btn" disabled={busy} onClick={() => {
        const after = receipt
        authorize(async () => { setUnlocked({ run: await client.decrypt(run), after }) })
      }}><KeyRound /> Decrypt payroll</button>} />
      {!unlocked ? <>
        <BudgetLine />
        <div className="pay-ledger">
          <LedgerHead />
          {run.recipients.map(recipient => <div key={recipient} className="pay-payment">
            <span className="account"><Avatar address={recipient} /><AddressText value={recipient} /></span>
            <Figures />
          </div>)}
        </div>
      </> : <PrivateDetails run={unlocked.run} controls={controls} />}
    </section>
  </>
}

function PrivateDetails({ run, controls }: { run: PrivateRun, controls: RunControls }) {
  const { blocked, busy, review, edit, operator } = controls
  const [selected, setSelected] = useState<Address[]>(() => run.rows.filter(r => r.paid < r.salary).map(r => r.recipient))
  const [ceiling, setCeiling] = useState('')
  const [error, setError] = useState('')
  const [errorTick, setErrorTick] = useState(0)
  const budgetInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!error) return
    budgetInput.current?.focus({ preventScroll: true })
    budgetInput.current?.scrollIntoView({ block: 'center' })
  }, [error, errorTick])
  const ready = canPay(run)
  const paid = run.valid && run.totalPaid === run.totalSalary
  const payable = run.rows.filter(row => selected.includes(row.recipient) && row.paid < row.salary)
  const request = payable.reduce((sum, row) => sum + row.salary - row.paid, 0n)
  return <>
    <BudgetLine run={run} />
    {!run.valid && <div className="pay-warning">
      {run.rows.some(row => row.salary === 0n) || run.totalSalary >= 2n ** 64n ?
        'Settlement blocked. A salary is zero or the total exceeds the maximum budget.' :
        'Settlement blocked. The salary total exceeds the budget.'}
    </div>}
    <div className="pay-ledger">
      <LedgerHead />
      {run.rows.map(row => <div key={row.recipient} className={'pay-payment' + (row.salary > row.paid ? ' is-owed' : '')}>
        <label className="account">
          {ready && (row.salary > row.paid ? <input type="checkbox" aria-label={'Select ' + row.recipient}
            checked={selected.includes(row.recipient)} disabled={blocked}
            onChange={e => setSelected(e.target.checked ? [...selected, row.recipient] : selected.filter(r => r !== row.recipient))} />
            : <span className="pay-check-slot" aria-hidden="true" />)}
          <Avatar address={row.recipient} /><AddressText value={row.recipient} />
        </label>
        <Figures row={row} />
      </div>)}
    </div>
    {ready && <div className="pay-private pay-settle">
      <div><h3>{payable.length} of {run.rows.length} selected · {amount(request)} cUSDCMock</h3>
        <p>{run.locked ? 'Retry requests only the unpaid portion for selected wallets.' :
          'The first attempt locks the full roster, including unselected wallets.'}</p>
        {operator === false && <p className="pay-settle-note"><KeyRound /> Settling needs operator access first:
          up to 10 minutes, for every period, with no amount cap. Revoke it when you finish.</p>}
      </div>
      {operator === true ? <button className="btn" disabled={blocked || !payable.length}
        onClick={() => review({kind:'settle', run, recipients:payable.map(row => row.recipient)})}>
        {run.locked ? 'Retry settlement' : 'Settle payroll'} <ArrowRight /></button>
        : operator === false ? <button className="btn" disabled={blocked || !payable.length}
          onClick={() => review({kind:'grant'})}><KeyRound /> Grant access · 10 min</button>
          : <p>Verify operator access below before settling.</p>}
    </div>}
    {paid && operator && <p className="pay-note">You can revoke operator access below.</p>}
    {(!run.locked || !paid) && <div className="pay-row-foot">
      {!run.locked && <button className="btn pale" disabled={busy} onClick={() => edit(run)}><Pencil /> Edit draft</button>}
      {!paid && <form noValidate autoComplete="off" className="pay-raise" onSubmit={event => {
        event.preventDefault()
        try {
          const budget = parseAmount(ceiling)
          if (budget <= run.budget) throw new UserError('Enter a budget above the current ceiling.')
          setError('')
          review({kind:'increase', run, budget})
        } catch (reason) {
          setError(reason instanceof UserError ? reason.message : 'Check the new budget.')
          setErrorTick(value => value + 1)
        }
      }}>
        <div className="pay-field">
          <label>New total budget
            <input ref={budgetInput} id="pay-raise-budget" inputMode="decimal" maxLength={27} required value={ceiling}
              disabled={blocked} placeholder="cUSDCMock" aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'pay-raise-budget-error' : undefined}
              onChange={e => { setError(''); setCeiling(e.target.value) }} />
          </label>
          {error && <div role="alert" id="pay-raise-budget-error" className="pay-field-error">{error}</div>}
        </div>
        <button className="btn pale" disabled={blocked}>Raise budget</button>
      </form>}
    </div>}
  </>
}
