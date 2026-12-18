import { useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  ArrowLeft, ArrowRight, ArrowUpRight, ChevronsLeft, CircleAlert, EyeOff, FileLock2,
  KeyRound, LoaderCircle, LockKeyhole, Printer, RefreshCw, Search,
} from 'lucide-react'
import type { Amounts, Cursor, EmployeeClient, Entry, EntryHistory } from './employeeChain'
import { amount, currentMonth, monthInput, monthName, periodFor } from './payrollForm'
import { batchAddress, number, short, txUrl } from './record'
import { userRejected } from './recovery'
import { UserError } from './transfer'
import { PaidHero } from './payrollRuns'
import { AddressText, Avatar, SourceBadge, StatusPill } from './ui'
import type { Connection, WalletState } from './wallet'
import { useWalletWaitHint } from './useWalletWaitHint'
import './employee.css'

export function EmployeePortal({ wallet }: { wallet: WalletState }) {
  return <div className="pay employee-portal">
    <div className="page-title"><div>
      <span className="caption">Personal payroll</span><h1 tabIndex={-1}>Employee portal</h1>
      <p>Check your salary and payments in cUSDCMock on BSC Testnet.</p>
    </div></div>
    {wallet.connection ? <EmployeeSession key={wallet.connection.account} connection={wallet.connection} /> :
      <section className="surface pay-connect">
        <span className="wallet-mark"><FileLock2 /></span>
        <h2>Find your private payslips</h2>
        <p>Connect the test wallet your employer used for payroll. Sessions stay in memory only—reloading clears decrypted amounts and asks you to reconnect.</p>
        <button className="btn" disabled={wallet.busy} onClick={wallet.connect}>
          {wallet.busy ? 'Checking wallet…' : wallet.wrongChain ? 'Switch network' : 'Connect employee wallet'}
        </button>
        <p>No gas or test tokens required. Decryption may prompt you to sign a permit.</p>
      </section>}
  </div>
}

function EmployeeSession({ connection }: { connection: Connection }) {
  const [client, setClient] = useState<EmployeeClient | 'error'>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    let session: EmployeeClient | undefined
    import('./employeeChain').then(({ createEmployeeClient }) => {
      if (!active || !connection.active()) return
      session = createEmployeeClient(connection)
      setClient(session)
    }).catch(() => { if (active) setClient('error') })
    return () => { active = false; session?.close() }
  }, [connection, attempt])
  if (!client) return <div className="surface pending" role="status"><LoaderCircle className="spinner" /> Loading employee tools…</div>
  if (client === 'error') return <div className="surface pending" role="alert">Couldn’t load employee tools.
    <button className="btn pale" onClick={() => { setClient(undefined); setAttempt(value => value + 1) }}>Try again</button></div>
  return <Payslips client={client} connection={connection} />
}

// History of EntryLocked events for this wallet. Owned by the page so the list can move to the top
// once entries are found without losing its range.
function useHistory(client: EmployeeClient, connection: Connection) {
  const [cursor, setCursor] = useState<{ value: Cursor }>({ value: 'latest' })
  const [page, setPage] = useState<EntryHistory | { error: string }>()
  useEffect(() => {
    const controller = new AbortController()
    client.history(cursor.value, controller.signal).then(
      value => { if (!controller.signal.aborted && connection.active()) setPage(value) },
      reason => {
        if (!controller.signal.aborted && connection.active()) {
          setPage({ error: reason instanceof UserError ? reason.message : 'History unavailable. You can still look up a month directly.' })
        }
      },
    )
    return () => { controller.abort() }
  }, [client, connection, cursor])
  return { page, cursor: cursor.value, open(value: Cursor) {
    setPage(undefined)
    setCursor({ value })
  } }
}

function Payslips({ client, connection }: { client: EmployeeClient, connection: Connection }) {
  const [address, setAddress] = useState('')
  const [month, setMonth] = useState(currentMonth)
  const [entry, setEntry] = useState<Entry | 'draft' | null>()
  const [values, setValues] = useState<Amounts>()
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const history = useHistory(client, connection)
  // Decided once, from the first history page: found payslips lead the page, otherwise the lookup does.
  // Never reorders a lookup the user has already started.
  const [listFirst, setListFirst] = useState<boolean>()
  const page = history.page
  if (listFirst === undefined && page && 'events' in page) setListFirst(page.events.length > 0 && !address && entry === undefined)
  const locked = useRef(false)
  const mounted = useRef(false)
  const result = useRef<HTMLDivElement>(null)
  const active = () => mounted.current && connection.active()
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => { if (entry !== undefined) result.current?.focus() }, [entry])

  function reset() {
    setValues(undefined)
    setEntry(undefined)
    setError('')
  }

  async function request(label: string, task: () => Promise<void>) {
    if (locked.current || !active()) return
    locked.current = true
    setError('')
    setBusy(label)
    try {
      await task()
    } catch (reason) {
      if (!active()) return
      setValues(undefined)
      setError(userRejected(reason) ? 'Wallet request cancelled. You can try again.' :
        reason instanceof UserError ? reason.message : 'Request failed. Check your wallet, network and Zama service, then try again.')
    } finally {
      locked.current = false
      if (active()) setBusy('')
    }
  }

  function lookup(employer: string, selected: string) {
    void request('Checking your entry on BSC Testnet…', async () => {
      reset()
      setAddress(employer)
      setMonth(selected)
      const next = await client.load(employer, periodFor(selected))
      if (active()) setEntry(next)
    })
  }

  function print(entry: Entry, values: Amounts) {
    void request('Rechecking wallet and payments…', async () => {
      await client.recheck({ ...entry, block: values.block })
      if (!active()) return
      // Only this explicit action mounts a printable copy, for the duration of the print dialog.
      flushSync(() => setPrinting(true))
      try { window.print() }
      finally { setPrinting(false) }
    })
  }

  const waitHint = useWalletWaitHint(busy)
  const list = <EntryList history={history} lookup={lookup} busy={!!busy} current={entry} />
  const form = <section className="surface" tabIndex={-1} data-focus-anchor aria-labelledby="employee-lookup-title">
    <div className="section-title">
      <h2 id="employee-lookup-title">{listFirst ? 'Look up another month' : 'Find a payslip'}</h2>
      <span className="account employee-account"><Avatar address={connection.account} />
        <code title={connection.account}>{short(connection.account)}</code></span>
    </div>
    <form className="employee-lookup" autoComplete="off" onFocusCapture={() => setListFirst(previous => previous ?? false)} onSubmit={event => {
      event.preventDefault()
      lookup(address, month)
    }}>
      <label>Employer address
        <input className="pay-address" required value={address} placeholder="0x…" spellCheck={false} disabled={!!busy}
          onChange={event => { reset(); setAddress(event.target.value) }} />
      </label>
      <label>Payroll month
        <input type="month" min="1000-01" max="9999-12" required value={month} disabled={!!busy}
          onChange={event => { reset(); setMonth(event.target.value) }} />
      </label>
      <button className="btn" disabled={!!busy}><Search /> Find payslip</button>
    </form>
  </section>
  const pill = values && (values.salary === 0n ? ['shortfall', 'Zero salary recorded'] as const :
    values.outstanding === 0n ? ['paid', 'Paid in full'] as const : values.paid === 0n ? ['unpaid', 'Unpaid'] as const : ['partial', 'Partially paid'] as const)

  return <>
    {listFirst && list}
    {!listFirst && form}
    {busy && <div className="pay-progress" role="status"><LoaderCircle className="spinner" /> <span>{busy}{waitHint ? ' ' + waitHint : ''}</span></div>}
    {error && <div className="alert" role="alert"><CircleAlert /> {error}</div>}
    <div className="employee-slot" tabIndex={-1} data-focus-anchor>
      {entry !== undefined && <div className="surface employee-result" tabIndex={-1} ref={result} data-focus-anchor>
        {entry === null ? <div className="empty" role="status"><Search /><h2>No matching entry</h2>
          <p>Check the employer address, month and connected recipient wallet.</p></div> :
          entry === 'draft' ? <div className="empty" role="status"><LockKeyhole /><h2>Payroll is still a draft</h2>
            <p>Your employer must start settlement before you can decrypt this payslip.</p></div> :
          <>
            <div className="section-title pay-run-head">
              <div>
                <div className="pay-pills" role="status"><SourceBadge source="connected" />
                  {pill && <StatusPill tone={pill[0]}>{pill[1]}</StatusPill>}</div>
                <h2>{monthName(entry.period)} payslip</h2>
              </div>
              <button className="btn pale" disabled={!!busy} onClick={() => lookup(entry.employer, month)}>
                <RefreshCw /> Reload month</button>
            </div>
            <PaidHero run={values && { totalPaid: values.paid, totalSalary: values.salary, rows: [values] }} owed="Owed"
              who="your wallet and your employer’s wallet" source="Your entry" action={values ?
                <button className="text-link" onClick={() => setValues(undefined)} disabled={!!busy}><EyeOff /> Hide amounts</button> :
                <button className="btn" disabled={!!busy} onClick={() => void request('Checking private amounts. Sign a permit if prompted…', async () => {
                  const verified = await client.decrypt(entry)
                  if (active()) setValues(verified)
                })}><KeyRound /> Decrypt payslip</button>} />
            <Identities entry={entry} values={values} />
            {values && <div className="pay-private">
              <div><h3>Keep your copy private</h3>
                <p>Printed and saved payslips contain unencrypted amounts and wallet addresses.</p></div>
              <button className="btn" disabled={!!busy} onClick={() => print(entry, values)}><Printer /> Print or save PDF</button>
            </div>}
            {printing && values && createPortal(<article className="employee-print">
              <span className="caption">VeilPay · Private payslip</span>
              <h1>{monthName(entry.period)}</h1>
              <Identities entry={entry} values={values} />
              <dl className="employee-amounts">
                {([['Salary', values.salary], ['Paid', values.paid], ['Outstanding', values.outstanding]] as const).map(([name, value]) =>
                  <div key={name}><dt>{name}</dt><dd>{amount(value)}</dd></div>)}
              </dl>
              {pill && <p>{pill[1]}</p>}
              <p>BSC Testnet · Chain 97 · Test assets only</p><code>Contract {batchAddress}</code>
            </article>, document.body)}
          </>}
      </div>}
    </div>
    {listFirst && form}
    {!listFirst && list}
  </>
}

function Identities({ entry, values }: { entry: Entry, values?: Amounts }) {
  return <>
    <dl className="employee-identities">
      <dt>Employer</dt><dd><code>{entry.employer}</code></dd>
      <dt>Recipient</dt><dd><code>{entry.recipient}</code></dd>
    </dl>
    <p className="employee-block">cUSDCMock · Checked at block {number(values?.block ?? entry.block)}</p>
  </>
}

function EntryList({ history: { page, cursor, open }, lookup, busy, current }: {
  history: ReturnType<typeof useHistory>, lookup: (employer: string, month: string) => void, busy: boolean,
  current?: Entry | 'draft' | null,
}) {
  return <section className="surface employee-history" tabIndex={-1} data-focus-anchor aria-labelledby="employee-history-title">
    <div className="section-title">
      <div>
        <h2 id="employee-history-title">Your payslips</h2>
        <p>Locked entries for this wallet, newest first. Choose a month to open it.</p>
      </div>
      <div className="header-actions">
        <button className="text-link" disabled={!page} onClick={() => open('first')}><ChevronsLeft /> First blocks</button>
        <button className="text-link" disabled={!page} onClick={() => open('latest')}><RefreshCw /> Latest blocks</button>
      </div>
    </div>
    {!page ? <p role="status"><LoaderCircle className="spinner" /> Checking locked entries for your wallet…</p> :
      'error' in page ? <div className="pay-line" role="alert">{page.error}
        <button className="text-link" onClick={() => open(cursor)}>Try again</button></div> : <>
        <p className="employee-range">Blocks {number(page.from)}–{number(page.to)} · A locked entry gives you access to your payslip. Decrypt to confirm payment.</p>
        {page.events.length ? <ul className="employee-found">{page.events.map(event =>
          <li className="pay-line" key={event.hash + event.employer + event.period}>
            <button className="text-link" disabled={busy} onClick={() => lookup(event.employer, monthInput(event.period))}
              aria-current={typeof current === 'object' && current?.period === event.period &&
                current.employer.toLowerCase() === event.employer.toLowerCase() || undefined}>
              {monthName(event.period)} <ArrowRight /></button>
            <span className="employee-employer">Employer <AddressText value={event.employer} /></span>
            <a className="text-link" href={txUrl(event.hash)} target="_blank" rel="noreferrer">Block {number(event.block)} <ArrowUpRight /></a>
          </li>)}</ul> : <div className="empty" role="status"><FileLock2 /><p>No entries in this range. Try another block range or look up a month.</p></div>}
        <div className="pay-line">
          <button className="btn pale" disabled={!page.hasOlder}
            onClick={() => open({ direction: 'older', before: page.from, head: page.head })}><ArrowLeft /> Older blocks</button>
          <button className="btn pale" disabled={!page.hasNewer}
            onClick={() => open({ direction: 'newer', after: page.to, head: page.head })}>Newer blocks <ArrowRight /></button>
        </div>
      </>}
  </section>
}
