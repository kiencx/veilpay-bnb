import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Building2, Check, ChevronRight, CircleAlert, CircleCheck, Eye, EyeOff,
  KeyRound, Layers3, LoaderCircle, LockKeyhole, RefreshCw, RotateCcw, ShieldAlert, ShieldCheck, TriangleAlert, UserCheck,
} from 'lucide-react'
import type { Address, Hash } from 'viem'
import {
  classifyWalletRole, describeRecordedRunRole, employerHandles, loadPlaygroundRun, simulationScenarios,
  verifyEmployeeDecryption, verifyEmployerDecryption, verifyUnauthorizedDenial,
  simulationEmployees, type DecryptedBatchView, type Perspective, type PlaygroundRun, type SimulationScenario,
} from './playgroundBatch'
import { batchAddress, contractUrl, number, periodName, record, short, transactions, txUrl } from './record'
import { formatAmount, UserError } from './transfer'
import { SourceBadge, StatusPill } from './ui'
import type { Session } from './zama'

const fmt = (value: bigint) => formatAmount(value) + ' cUSDCMock'
const perspectives: Perspective[] = ['employer', 'employee', 'observer']
const scenarioKeys: SimulationScenario[] = ['over-budget', 'shortfall', 'retry']

function moveTab<T>(
  event: KeyboardEvent,
  items: readonly T[],
  currentIndex: number,
  onSelect: (item: T) => void,
  refs: { current: (HTMLButtonElement | null)[] },
) {
  let next = -1
  if (event.key === 'ArrowRight') next = (currentIndex + 1) % items.length
  else if (event.key === 'ArrowLeft') next = (currentIndex - 1 + items.length) % items.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = items.length - 1
  if (next < 0) return
  event.preventDefault()
  onSelect(items[next])
  refs.current[next]?.focus()
}

function Handle({ value }: { value: Hash }) {
  return <details className="pg-handle">
    <summary><LockKeyhole /> Encrypted <ChevronRight /></summary>
    <code>{value}</code>
  </details>
}

export function ThreeRolePlayground({
  wallet, busy, runState, onRunLoaded, onRefreshRun, onConnect, onRunTask, decrypted, setDecrypted, status,
}: {
  wallet?: Session
  busy: boolean
  runState: PlaygroundRun | 'error' | undefined
  onRunLoaded: (run: PlaygroundRun) => void
  onRefreshRun: () => void
  onConnect: () => void
  onRunTask: (label: string, task: (current: () => boolean) => Promise<void>) => void
  decrypted?: DecryptedBatchView
  setDecrypted: (value?: DecryptedBatchView) => void
  /** Busy and error messages raised by this section, rendered next to its actions. */
  status?: ReactNode
}) {
  const [perspective, setPerspective] = useState<Perspective>('observer')
  const [selectedEmployee, setSelectedEmployee] = useState(0)
  const roleTabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const actualRole = classifyWalletRole(wallet?.account)

  const isActualEmployer = actualRole.kind === 'employer'
  const isActualEmployee = actualRole.kind === 'employee'
  const viewingOwnEmployee = isActualEmployee && actualRole.index === selectedEmployee

  function selectPerspective(next: Perspective) {
    if (busy) return
    setPerspective(next)
    setDecrypted(undefined)
  }

  function selectEmployee(index: number) {
    if (busy) return
    setSelectedEmployee(index)
    setDecrypted(undefined)
  }

  function triggerDecryption() {
    if (!wallet || busy) return
    if (isActualEmployer && perspective !== 'employer') return
    setDecrypted(undefined)
    onRunTask('Requesting Zama ACL check. Sign a decryption permit if prompted…', async current => {
      try {
        const freshBefore = await loadPlaygroundRun()
        if (!current()) return
        if (perspective === 'employer' && isActualEmployer) {
          const values = await wallet.decryptBatchHandles(employerHandles(freshBefore))
          if (!current()) return
          if (values === 'denied') throw new UserError('Access denied for this employer wallet. Retry after finality.')
          const freshAfter = await loadPlaygroundRun()
          if (!current()) return
          const verified = verifyEmployerDecryption(freshBefore, freshAfter, values)
          onRunLoaded(freshAfter)
          setDecrypted(verified)
          return
        }
        if (perspective === 'employee' && viewingOwnEmployee && actualRole.kind === 'employee') {
          const entry = freshBefore.entries[actualRole.index]
          const values = await wallet.decryptBatchHandles([entry.salary, entry.paid])
          if (!current()) return
          if (values === 'denied') throw new UserError('Access denied for your employee entry. Retry after finality.')
          const freshAfter = await loadPlaygroundRun()
          if (!current()) return
          const verified = verifyEmployeeDecryption(freshBefore, freshAfter, actualRole.recipient, values)
          onRunLoaded(freshAfter)
          setDecrypted(verified)
          return
        }
        const probeHandle = perspective === 'employee' && isActualEmployee && !viewingOwnEmployee
          ? freshBefore.entries[selectedEmployee].salary
          : freshBefore.summary.budget
        const testedAs = isActualEmployee ? 'employee' : 'observer'
        const result = await wallet.decryptBatchHandles([probeHandle])
        if (!current()) return
        const freshAfter = await loadPlaygroundRun()
        if (!current()) return
        const verified = verifyUnauthorizedDenial(freshBefore, freshAfter, probeHandle, testedAs, result)
        onRunLoaded(freshAfter)
        setDecrypted(verified)
      } catch (reason) {
        if (current()) setDecrypted(undefined)
        throw reason
      }
    })
  }

  const canDecryptCurrentView = (perspective === 'employer' && isActualEmployer) ||
    (perspective === 'employee' && viewingOwnEmployee)
  const viewingActualRole = canDecryptCurrentView || (perspective === 'observer' && actualRole.kind === 'observer')
  const canProbeAclDenial = !!wallet && !canDecryptCurrentView && !(isActualEmployer && perspective !== 'employer')
  const showingDecrypted = decrypted !== undefined && (
    decrypted.kind === 'denied' ||
    (decrypted.kind === 'employer' && perspective === 'employer') ||
    (decrypted.kind === 'employee' && perspective === 'employee' && decrypted.recipient === record.recipients[selectedEmployee])
  )

  const roleInfo = describeRecordedRunRole(actualRole, periodName)
  const previewLabel = perspective === 'employer'
    ? 'Employer'
    : perspective === 'employee'
      ? `Employee ${String.fromCharCode(65 + selectedEmployee)}`
      : 'Public Observer'

  const roleCards: { id: Perspective, title: string, icon: typeof Building2, actor: string, desc: string, matches: boolean }[] = [
    {
      id: 'employer', title: 'Employer', icon: Building2, actor: short(record.employer),
      desc: 'Recorded employer: sees budget guard, totals, and every employee’s salary & actual payment for this run.',
      matches: isActualEmployer,
    },
    {
      id: 'employee', title: 'Employee', icon: UserCheck, actor: '3 recorded recipients',
      desc: 'Recorded recipients: see only their own salary & actual payment for this run. Coworkers and budget stay locked.',
      matches: isActualEmployee,
    },
    {
      id: 'observer', title: 'Public Observer', icon: Eye, actor: 'Any address outside this run',
      desc: 'Any non-participant wallet (including other employers) sees public addresses, gas, and handles only. Decryption is denied by ACL.',
      matches: actualRole.kind === 'observer',
    },
  ]

  function renderCell(
    handle: Hash,
    recipient: Address,
    field: 'salary' | 'paid',
    rowIndex: number,
  ) {
    if (perspective === 'employer' && decrypted?.kind === 'employer') {
      return <strong className="pg-amount">{fmt(decrypted.rows[recipient][field])}</strong>
    }
    if (perspective === 'employee') {
      if (rowIndex !== selectedEmployee) {
        return <span className="pg-restricted"><LockKeyhole /> Peer · ACL restricted</span>
      }
      if (decrypted?.kind === 'employee' && decrypted.recipient === recipient) {
        return <strong className="pg-amount">{fmt(decrypted[field])}</strong>
      }
    }
    return <Handle value={handle} />
  }

  return <section id="proof" className="pg-showcase pg-anchor" aria-labelledby="pg-roles-title" tabIndex={-1}>
    <div className="pg-head">
      <div>
        <SourceBadge source="recorded">Recorded testnet run · Dec 2026</SourceBadge>
        <h2 id="pg-roles-title"><Layers3 /> Three-role privacy comparison</h2>
        <p>Inspect the exact same deployed <code>VeilPayrollBatch</code> run from three perspectives. Switching tabs changes presentation only. Real decryption is enforced by your wallet and Zama’s on-chain ACL.</p>
      </div>
      <div className="pg-head-actions">
        <button type="button" disabled={busy || runState === undefined} onClick={onRefreshRun}>
          <RefreshCw className={runState === undefined ? 'spinner' : ''} /> Refresh chain
        </button>
      </div>
    </div>

    <RecordedEvidence />

    <div className="pg-role-grid" role="tablist" aria-label="Privacy perspective">
      {roleCards.map(({ id, title, icon: Icon, actor, desc, matches }, index) => (
        <button key={id} ref={el => { roleTabRefs.current[index] = el }}
          id={'pg-role-tab-' + id} type="button" role="tab"
          aria-selected={perspective === id} aria-controls="pg-role-panel"
          tabIndex={perspective === id ? 0 : -1} disabled={busy}
          className={'pg-role-card' + (perspective === id ? ' active' : '')}
          onKeyDown={event => moveTab(event, perspectives, index, selectPerspective, roleTabRefs)}
          onClick={() => selectPerspective(id)}>
          <span className="pg-role-top">
            <span><Icon /> {title}</span>
            {matches && roleInfo.badge && <em className="pg-badge live">{roleInfo.badge}</em>}
          </span>
          <code>{actor}</code>
          <span className="pg-role-desc">{desc}</span>
        </button>
      ))}
    </div>

    <div id="pg-role-panel" role="tabpanel" aria-labelledby={'pg-role-tab-' + perspective}>
      {perspective === 'employee' && (
        <div className="pg-emp-picker" role="group" aria-label="Select employee perspective">
          <span>Previewing as:</span>
          {record.recipients.map((addr, idx) => (
            <button key={addr} type="button" aria-pressed={selectedEmployee === idx} disabled={busy}
              className={selectedEmployee === idx ? 'active' : ''}
              onClick={() => selectEmployee(idx)}>
              Employee {String.fromCharCode(65 + idx)} · <code>{short(addr)}</code>
            </button>
          ))}
        </div>
      )}

      <div className="pg-note" role="status">
        {canDecryptCurrentView ? <ShieldCheck /> : <ShieldAlert />}
        <span>
          {wallet && <><SourceBadge source="connected">Connected wallet · live</SourceBadge>{' '}</>}
          <strong>Preview tab: {previewLabel}</strong>
          {!wallet ? (
            <> · {roleInfo.status}</>
          ) : (
            <>
              {viewingActualRole ? '' : ' (comparison only)'}.{' '}
              <strong>Actual wallet permission ({periodName} recorded run):</strong>{' '}
              <code>{short(wallet.account)}</code> is {roleInfo.status}.
              {actualRole.kind === 'observer' && (
                <> To inspect your own payroll months, open <a className="link" href="/app/payroll">Payroll history</a>.</>
              )}
              {canProbeAclDenial ? ' You can test live ACL enforcement below to confirm Zama rejects unauthorized decryption.' : ''}
            </>
          )}
        </span>
      </div>

      {runState === undefined ? (
        <div className="pg-loading" role="status"><LoaderCircle className="spinner" /> Reading live VeilPayrollBatch handles from BSC Testnet…</div>
      ) : runState === 'error' ? (
        <div className="notice danger pg-rpc-error" role="alert">
          <CircleAlert />
          <span>Couldn’t read live batch handles from BSC Testnet RPC. You can still inspect the recorded settlement and retry receipts on BscScan above.</span>
          <button type="button" className="link" onClick={onRefreshRun}>Try again</button>
        </div>
      ) : <>
        <div className="pg-summary-bar">
          {perspective === 'employer' ? (
            <>
              <div>
                <span>Confidential budget</span>
                {decrypted?.kind === 'employer' ? <strong>{fmt(decrypted.budget)}</strong> : <Handle value={runState.summary.budget} />}
              </div>
              <div>
                <span>Total salary</span>
                {decrypted?.kind === 'employer' ? <strong>{fmt(decrypted.totalSalary)}</strong> : <Handle value={runState.summary.totalSalary} />}
              </div>
              <div>
                <span>Total paid</span>
                {decrypted?.kind === 'employer' ? <strong>{fmt(decrypted.totalPaid)}</strong> : <Handle value={runState.summary.totalPaid} />}
              </div>
              <div>
                <span>Budget guard (ebool)</span>
                {decrypted?.kind === 'employer' ? <strong><Check /> {decrypted.budgetValid ? 'Within budget' : 'Blocked'}</strong>
                  : <Handle value={runState.summary.budgetValid} />}
              </div>
            </>
          ) : (
            <div className="pg-summary-locked">
              <span>Employer budget, total salary &amp; budget guard</span>
              <strong><LockKeyhole /> ACL Restricted · Employer only</strong>
              <Handle value={runState.summary.budget} />
            </div>
          )}
        </div>

        <div className="pg-table-wrap">
          <table className="pg-table pg-stack">
            <thead>
              <tr>
                <th>Recipient</th>
                <th>Salary</th>
                <th>Actual Payment</th>
              </tr>
            </thead>
            <tbody>
              {runState.entries.map((entry, idx) => (
                <tr key={entry.recipient} className={perspective === 'employee' && idx === selectedEmployee ? 'highlight' : ''}>
                  <td>
                    <strong>{entry.label}</strong>
                    <code title={entry.recipient}>{short(entry.recipient)}</code>
                  </td>
                  <td data-label="Salary">{renderCell(entry.salary, entry.recipient, 'salary', idx)}</td>
                  <td data-label="Actual payment">{renderCell(entry.paid, entry.recipient, 'paid', idx)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="pg-action-bar">
          <div className="pg-action-meta">
            <span>Verified on-chain at block {number(decrypted?.block ?? runState.block)} · Chain 97</span>
            {showingDecrypted && decrypted?.kind !== 'denied' && <SourceBadge source="connected">Decrypted live by your wallet</SourceBadge>}
          </div>
          <div className="pg-action-btns">
            {showingDecrypted && (
              <button type="button" disabled={busy} onClick={() => setDecrypted(undefined)}>
                <EyeOff /> Hide results
              </button>
            )}
            {!wallet ? (
              <button type="button" className="pg-btn-teal" disabled={busy} onClick={onConnect}>
                <KeyRound /> Connect wallet to request decryption
              </button>
            ) : canDecryptCurrentView ? (
              <button type="button" className="pg-btn-teal" disabled={busy} onClick={triggerDecryption}>
                <KeyRound /> Request Decryption
              </button>
            ) : canProbeAclDenial ? (
              <button type="button" className="pg-btn-teal" disabled={busy} onClick={triggerDecryption}>
                <ShieldCheck /> {isActualEmployee ? 'Test Cross-Role ACL Denial' : 'Test Observer Access'}
              </button>
            ) : (
              <button type="button" disabled={busy} onClick={() => selectPerspective('employer')}>
                Switch to Employer view to decrypt
              </button>
            )}
          </div>
        </div>

        {decrypted?.kind === 'denied' && (
          <div className="notice" role="status">
            <ShieldCheck />
            <span>
              <strong>Access denied by Zama ACL</strong> ({decrypted.testedAs === 'employee'
                ? 'recorded employee wallet tested unauthorized handle'
                : 'non-participant wallet tested handle'} <code>{short(decrypted.handle)}</code> at block {number(decrypted.block)} for the recorded {periodName} run). Plaintext remains protected.
            </span>
          </div>
        )}
      </>}
      {status}
    </div>

    <AclMatrix />
  </section>
}

/** Archived public evidence. Static (from deployments/97-batch.json), so it stays usable when RPC fails. */
export function RecordedEvidence() {
  return <div className="pg-evidence">
    <p>
      <strong>Archived period 202612 · 3 recipients.</strong> The batch was settled, then the whole batch was retried
      after full payment. A receipt shows that a transaction happened; it does not prove an amount.
    </p>
    <ul aria-label="Recorded BscScan receipts">
      <li><a href={txUrl(transactions.settle)} target="_blank" rel="noreferrer">Settlement transaction <ArrowUpRight /></a>
        <span>Block {number(record.block)}</span></li>
      <li><a href={txUrl(transactions.retry)} target="_blank" rel="noreferrer">Whole-batch retry transaction <ArrowUpRight /></a>
        <span>After full payment</span></li>
      <li><a href={contractUrl} target="_blank" rel="noreferrer">VeilPayrollBatch contract <ArrowUpRight /></a>
        <span><code>{short(batchAddress)}</code></span></li>
    </ul>
  </div>
}

type Access = 'yes' | 'own' | 'no' | 'public'
const accessText: Record<Access, string> = { yes: 'Yes', own: 'Own only', no: 'No access', public: 'Public' }
const aclRows: { field: string, employer: Access, employee: Access, observer: Access }[] = [
  { field: 'Own salary & actual payment', employer: 'yes', employee: 'own', observer: 'no' },
  { field: 'Coworkers’ salaries & payments', employer: 'yes', employee: 'no', observer: 'no' },
  { field: 'Payroll budget, totals & guard result', employer: 'yes', employee: 'no', observer: 'no' },
  { field: 'Wallet addresses, timestamps, gas, tx hashes, ciphertext handles', employer: 'public', employee: 'public', observer: 'public' },
]
const aclRoles = [
  { key: 'employer', label: 'Employer' },
  { key: 'employee', label: 'Employee' },
  { key: 'observer', label: 'Public Observer' },
] as const

function AccessTag({ access }: { access: Access }) {
  return <span className={'pg-access ' + access}>
    {access === 'no' ? <LockKeyhole aria-hidden="true" /> : access === 'public' ? <Eye aria-hidden="true" /> : <Check aria-hidden="true" />}
    {accessText[access]}
  </span>
}

/** Who can decrypt what. A table on wide screens, one group per role on narrow screens (same data). */
function AclMatrix() {
  return <div className="pg-acl-wrap">
    <h3>On-chain privacy &amp; ACL matrix</h3>
    <p>Policy enforced by the contract’s Zama ACL grants. Test it live with a connected wallet above.</p>
    <div className="pg-table-wrap pg-acl-wide">
      <table className="pg-table pg-acl-table">
        <thead>
          <tr>
            <th scope="col">Data field</th>
            {aclRoles.map(role => <th scope="col" key={role.key}>{role.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {aclRows.map(row => <tr key={row.field}>
            <th scope="row">{row.field}</th>
            {aclRoles.map(role => <td key={role.key}><AccessTag access={row[role.key]} /></td>)}
          </tr>)}
        </tbody>
      </table>
    </div>
    <div className="pg-acl-narrow">
      {aclRoles.map(role => <section key={role.key} aria-label={role.label + ' permissions'}>
        <h4>{role.label}</h4>
        <ul>
          {aclRows.map(row => <li key={row.field}><span>{row.field}</span><AccessTag access={row[role.key]} /></li>)}
        </ul>
      </section>)}
    </div>
  </div>
}

/**
 * Headline no-wallet demo: three synthetic steps driven by simulateSettlement.
 * Local state only; nothing is persisted, signed or sent.
 */
export function DemoSimulation() {
  const [scenario, setScenario] = useState<SimulationScenario>('over-budget')
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const primaryRef = useRef<HTMLButtonElement>(null)
  const index = scenarioKeys.indexOf(scenario)
  const step = simulationScenarios[scenario]
  const { input, result } = step
  const last = index === scenarioKeys.length - 1
  const fmtPlain = (value: bigint) => formatAmount(value)

  function back() {
    if (index === 0) return
    setScenario(scenarioKeys[index - 1])
    // Back disappears on the first step; keep focus on the step's main action.
    if (index === 1) primaryRef.current?.focus()
  }

  return <section id="demo" className="pg-demo pg-anchor" aria-labelledby="pg-demo-title" tabIndex={-1}>
    <div className="pg-demo-head">
      <div>
        <span className="pg-kicker">Interactive demo · No wallet needed</span>
        <h2 id="pg-demo-title">Pay once, even on retry.</h2>
        <p>Three salaries total 100.00 cUSDCMock. See what happens when the budget or the balance falls short.</p>
      </div>
    </div>

    <div className="pg-demo-bar">
    <div className="pg-steps" role="tablist" aria-label="Demo step">
      {scenarioKeys.map((key, i) => (
        <button key={key} ref={el => { tabRefs.current[i] = el }}
          id={'pg-sim-tab-' + key} type="button" role="tab"
          aria-selected={scenario === key} aria-controls="pg-sim-panel"
          tabIndex={scenario === key ? 0 : -1}
          className={scenario === key ? 'active' : ''}
          onKeyDown={event => moveTab(event, scenarioKeys, i, setScenario, tabRefs)}
          onClick={() => setScenario(key)}>
          <span aria-hidden="true">{i + 1}</span>{simulationScenarios[key].tab}
        </button>
      ))}
    </div>
    <SourceBadge source="simulation">Simulation · synthetic amounts · no transaction</SourceBadge>
    </div>

    <div id="pg-sim-panel" role="tabpanel" aria-labelledby={'pg-sim-tab-' + scenario} className="pg-demo-grid">
      <div className={'pg-result tone-' + step.tone}>
        <div role="status" aria-atomic="true">
          <div key={scenario} className="pg-result-body">
            <StatusPill tone={step.tone}>{step.status}</StatusPill>
            <strong className="pg-percent">{result.percentPaid}% paid</strong>
            <div className="pg-progress" aria-hidden="true"><span style={{ width: result.percentPaid + '%' }} /></div>
            <p className="pg-result-sum num">
              {fmtPlain(result.totalPaid)} of {fmtPlain(result.totalSalary)} paid · {fmtPlain(result.totalOwed)} owed
            </p>
            <p className="pg-reason">{step.reason}</p>
          </div>
        </div>
        <div className="pg-result-actions">
          <button ref={primaryRef} type="button" className="pg-cta"
            onClick={() => setScenario(scenarioKeys[(index + 1) % scenarioKeys.length])}>
            {step.action} {last ? <RotateCcw /> : <ArrowRight />}
          </button>
          {index > 0 && <button type="button" className="pg-back" onClick={back}>
            <ArrowLeft /> Back to {simulationScenarios[scenarioKeys[index - 1]].tab.toLowerCase()}
          </button>}
        </div>
      </div>

      <div className="pg-register">
        <div className="pg-register-head">
          <h3>Payroll register</h3>
          <span>cUSDCMock</span>
        </div>
        <dl className="pg-inputs">
          <div className={input.budget < result.totalSalary ? 'bad' : ''}><dt>Encrypted budget</dt><dd className="num">{fmtPlain(input.budget)}</dd></div>
          <div><dt>Balance before</dt><dd className="num">{fmtPlain(input.balance)}</dd></div>
          <div className={result.budgetValid ? 'ok' : 'bad'}>
            <dt>Budget check</dt>
            <dd>{result.budgetValid ? <><Check aria-hidden="true" /> Passes</> : <><CircleAlert aria-hidden="true" /> Fails</>}</dd>
          </div>
        </dl>
        <table className="pg-register-table pg-stack">
          <caption className="sr-only">Synthetic payroll register for this step, amounts in cUSDCMock</caption>
          <thead>
            <tr>
              <th scope="col">Employee</th>
              <th scope="col">Salary</th>
              <th scope="col">This attempt</th>
              <th scope="col">Paid</th>
              <th scope="col">Owed</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, i) => {
              const name = simulationEmployees[i]
              const mark = step.focusRow?.index === i ? step.focusRow.kind : undefined
              return <tr key={name} className={mark === 'changed' ? 'is-changed' : mark === 'owed' ? 'is-owed' : undefined}>
                <th scope="row"><span className="pg-initial" aria-hidden="true">{name[0]}</span>{name}</th>
                <td data-label="Salary" className="num-end">{fmtPlain(row.salary)}</td>
                <td data-label="Attempt" className={'num-end pg-delta' + (row.transferred > 0n ? ' plus' : '')}>
                  {mark === 'changed' && <CircleCheck aria-hidden="true" />}+{fmtPlain(row.transferred)}
                </td>
                <td data-label="Paid" className="num-end">{fmtPlain(row.paid)}</td>
                <td data-label="Owed" className={'num-end pg-owed' + (row.owed > 0n ? ' due' : '')}>
                  {mark === 'owed' && <TriangleAlert aria-hidden="true" />}{fmtPlain(row.owed)}
                </td>
              </tr>
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td data-label="Salary" className="num-end">{fmtPlain(result.totalSalary)}</td>
              <td data-label="Attempt" className="num-end">+{fmtPlain(result.totalTransferred)}</td>
              <td data-label="Paid" className="num-end">{fmtPlain(result.totalPaid)}</td>
              <td data-label="Owed" className="num-end">{fmtPlain(result.totalOwed)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="pg-register-note">{step.note}</p>
        <details className="pg-formula">
          <summary>What the contract computes <ChevronRight aria-hidden="true" /></summary>
          <code>{step.formula}</code>
        </details>
      </div>
    </div>

    <div className="pg-demo-foot">
      <p>Illustrative amounts only. Each step is a separate example and no transaction is sent. In the live app, only authorized wallets can decrypt amounts.</p>
      <a className="link" href="#proof">See testnet evidence <ArrowDown /></a>
    </div>
  </section>
}

