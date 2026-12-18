import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { ArrowRight, Check, Download, FileSpreadsheet, FileUp, LockKeyhole, Plus, Trash2, TriangleAlert, Users } from 'lucide-react'
import type { Address } from 'viem'
import {
  amount, budgetCheck, csvTemplate, emptyEmployee, monthName, newForm, PayrollFieldError, periodFor, prepareDraft, readRoster,
  total, validateRoster, type Employee, type Form, type PayrollField,
} from './payrollForm'
import { batchAddress } from './record'
import { detailPath, newPayroll } from './payrollRoutes'
import type { Action } from './payrollTypes'
import { parseAmount, TOKEN, UserError } from './transfer'
import { AddressText, StatusPill } from './ui'

export type EditorState = { form: Form, setForm: (form: Form) => void }
type Props = EditorState & {
  account: Address, rosterOnly: boolean, busy: boolean, blocked: boolean,
  navigate: (path: string) => void, review: (action: Action) => void,
}

function localTotal(rows: Employee[]) {
  try { return rows.reduce((sum, row) => sum + parseAmount(row.salary), 0n) }
  catch { return undefined }
}

type EditorError = { field?: PayrollField | 'csv', message: string }

function passes(check: () => unknown) {
  try { check(); return true }
  catch { return false }
}

// Step headings for New payroll: Month & budget → Roster → Review. Completion is a local hint only.
function StepTitle({ n, done, id, children }: { n: number, done?: boolean, id: string, children: ReactNode }) {
  return <h2 id={id} className="pay-step-title">
    <span className={'pay-step-num' + (done ? ' done' : '')} aria-hidden="true">{done ? <Check /> : n}</span>
    <span className="sr-only">Step {n}{done ? ', complete' : ''}: </span>{children}
  </h2>
}

// True while the input is too narrow to show its whole value (a 42-character address on a phone).
function useClipped(input: RefObject<HTMLInputElement | null>, value: unknown, enabled: boolean) {
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = input.current
    if (!enabled || !el) return
    let live = true
    const measure = () => { if (live) setClipped(el.value !== '' && el.scrollWidth > el.clientWidth) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    void document.fonts?.ready.then(measure)
    return () => { live = false; observer.disconnect() }
  }, [input, value, enabled])
  return enabled && clipped
}

function Field({ field, label, error, echo = false, ...input }: ComponentProps<'input'> & {
  field: PayrollField, label: ReactNode, error?: EditorError, echo?: boolean,
}) {
  const invalid = error?.field === field
  const id = 'pay-' + field
  const ref = useRef<HTMLInputElement>(null)
  const clipped = useClipped(ref, input.value, echo)
  return <div className="pay-field">
    <label>{label}
      <input {...input} ref={ref} id={id} aria-invalid={invalid || undefined} aria-describedby={invalid ? id + '-error' : undefined} />
    </label>
    {/* Visual copy of a value the field cuts off, wrapped in even lines. The input already gives it to assistive tech. */}
    {clipped && <div className="pay-address-full" aria-hidden="true">{input.value}</div>}
    {invalid && <div role="alert" id={id + '-error'} className="pay-field-error">{error.message}</div>}
  </div>
}

export function PayrollEditor({ account, form, setForm, rosterOnly, busy, blocked, navigate, review }: Props) {
  const [error, setError] = useState<EditorError>()
  const [reading, setReading] = useState(false)
  const filePicker = useRef<HTMLInputElement>(null)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    if (!error?.field) return
    const target = document.getElementById('pay-' + error.field)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center' })
  }, [error])
  const { employees, original } = form
  const salary = localTotal(employees)
  const disabled = busy || reading
  const budget = (() => { try { return parseAmount(form.budget) } catch { return undefined } })()
  const periodDone = !rosterOnly && budget !== undefined && passes(() => periodFor(form.month))
  const rosterDone = passes(() => validateRoster(employees, account))
  const guard = !rosterOnly && salary !== undefined && budget !== undefined ? budgetCheck({ budget, totalSalary: salary }) : undefined
  const steps = [['Month & budget', periodDone], ['Roster', rosterDone], ['Review', false]] as const
  const current = steps.findIndex(([, done]) => !done)

  function update(patch: Partial<Form>) {
    setForm({ ...form, ...patch })
    setError(undefined)
  }
  function changeRow(index: number, patch: Partial<Employee>) {
    update({ employees: employees.map((row, i) => i === index ? { ...row, ...patch } : row) })
  }
  async function importFile(file: File) {
    setError(undefined)
    setReading(true)
    try {
      if (file.size > 8192) throw new UserError('Use a CSV file smaller than 8 KB.')
      const rows = readRoster(await file.text(), account)
      if (alive.current) update({ employees: rows })
    } catch (reason) {
      if (alive.current) setError({
        field: 'csv', message: reason instanceof UserError ? reason.message : 'Couldn’t read this file. Try the CSV template.',
      })
    } finally {
      if (alive.current) setReading(false)
    }
  }
  function next() {
    if (disabled || (!rosterOnly && blocked)) return
    try {
      if (rosterOnly) {
        validateRoster(employees, account)
        navigate(newPayroll)
      } else {
        const draft = prepareDraft(form, account)
        review(original ? { kind: 'update', draft, run: original } : { kind: 'create', draft })
      }
    } catch (reason) {
      setError({
        field: reason instanceof PayrollFieldError ? reason.field : undefined,
        message: reason instanceof UserError ? reason.message : 'Check the payroll fields and try again.',
      })
    }
  }

  return <form noValidate autoComplete="off" onSubmit={event => { event.preventDefault(); next() }} className="pay-editor">
    {!rosterOnly && <ol className="pay-steps" aria-label="Payroll steps">
      {steps.map(([label, done], index) => <li key={label} className={done ? 'done' : undefined}
        aria-current={index === current ? 'step' : undefined}>
        <span className="pay-step-num" aria-hidden="true">{done ? <Check /> : index + 1}</span>
        {label}{done && <span className="sr-only"> (complete)</span>}
      </li>)}
    </ol>}
    {!rosterOnly && <section className="surface pay-period" aria-labelledby="pay-step-period">
      <div><StepTitle n={1} done={periodDone} id="pay-step-period">Month &amp; budget</StepTitle>
        <p>One run per wallet each month. The budget is encrypted with the salaries and caps the total.</p></div>
      <Field field="month" label="Payroll month" error={error} type="month" min="1000-01" max="9999-12"
        required disabled={disabled || !!original} value={form.month} onChange={e => update({ month: e.target.value })} />
      <Field field="budget" label="Confidential budget · cUSDCMock" error={error} inputMode="decimal" required
        maxLength={27} placeholder="0.00" value={form.budget} disabled={disabled} onChange={e => update({ budget: e.target.value })} />
    </section>}
    <section className="surface pay-roster" aria-labelledby="pay-step-roster">
      <div className="section-title">
        {rosterOnly ? <h2 id="pay-step-roster"><Users /> Employees <span className="pay-count">{employees.length} / 3</span></h2>
          : <StepTitle n={2} done={rosterDone} id="pay-step-roster">Roster <span className="pay-count">{employees.length} / 3</span></StepTitle>}
      </div>
      {/* CSV guidance sits next to the Import button: what the file needs and that a valid one replaces the list. */}
      <div className="pay-csv" role="group" aria-labelledby="pay-csv-title" aria-describedby="pay-csv-help">
        <div className="pay-csv-copy">
          <h3 id="pay-csv-title"><FileSpreadsheet /> Import from CSV</h3>
          <p id="pay-csv-help">Columns <code>name,address,salary</code>, one to three rows, under 8 KB. <strong>A valid file replaces
            the whole list below.</strong> A file with errors changes nothing. The template’s example row is rejected until you
            replace its placeholder address.</p>
        </div>
        <div className="header-actions pay-csv-actions">
          <a className="text-link" download="veilpay-employees.csv"
            href={'data:text/csv;charset=utf-8,' + encodeURIComponent(csvTemplate)}><Download /> CSV template</a>
          <button id="pay-csv" type="button" className="btn pale" disabled={disabled} onClick={() => filePicker.current?.click()}
            aria-describedby={error?.field === 'csv' ? 'pay-csv-error' : undefined}>
            <FileUp /> {reading ? 'Reading…' : 'Import CSV'}
          </button>
          <input type="file" hidden accept=".csv,text/csv" ref={filePicker} aria-label="Employee CSV"
            onChange={e => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file && !disabled) void importFile(file)
            }} />
        </div>
        {error?.field === 'csv' && <p role="alert" id="pay-csv-error" className="alert">{error.message}</p>}
      </div>
      <p className="pay-roster-hint">Or edit people directly. Use one to three test wallets. Names stay in this tab and clear when you leave payroll or disconnect.</p>
      {employees.map((row, index) => <fieldset className="pay-row" key={index} disabled={disabled}>
        <legend>Employee {index + 1}</legend>
        <span className="pay-row-num" aria-hidden="true">{index + 1}</span>
        <Field field={`name-${index}`} label={<>Name <span>(optional)</span></>} error={error}
          value={row.name} placeholder="Name" maxLength={64} spellCheck={false} onChange={e => changeRow(index, { name: e.target.value })} />
        <Field field={`address-${index}`} label="Recipient address" error={error} className="pay-address" required echo
          spellCheck={false} autoCapitalize="off" placeholder="0x…" value={row.address} onChange={e => changeRow(index, { address: e.target.value })} />
        <Field field={`salary-${index}`} label="Salary · cUSDCMock" error={error} inputMode="decimal" required
          maxLength={27} placeholder="0.00" value={row.salary} onChange={e => changeRow(index, { salary: e.target.value })} />
        {employees.length > 1 && <button type="button" className="icon-btn" aria-label={'Remove employee ' + (index + 1)}
          onClick={() => update({ employees: employees.filter((_, i) => index !== i) })}><Trash2 /></button>}
      </fieldset>)}
      <div className="pay-row-foot">
        {employees.length < 3 ? <button type="button" disabled={disabled} className="text-link"
          onClick={() => update({ employees: [...employees, emptyEmployee()] })}><Plus /> Add employee</button>
          : <span>Maximum of three employees reached</span>}
        <span>Up to six decimal places</span>
      </div>
    </section>
    {error && !error.field && <p role="alert" className="alert">{error.message}</p>}
    <section className="surface pay-summary" aria-labelledby={rosterOnly ? undefined : 'pay-step-review'}
      aria-label={rosterOnly ? 'Roster summary' : undefined}>
      {!rosterOnly && <div className="pay-summary-head">
        <StepTitle n={3} id="pay-step-review">Review</StepTitle>
        <p>Check the totals. The next screen shows every address before anything is encrypted or signed.</p>
      </div>}
      <dl className="pay-facts">
        <div><dt>People</dt><dd>{employees.length} <small>of 3 max</small></dd></div>
        <div><dt>{rosterOnly ? 'Total salary' : 'Total requested'}</dt>
          <dd><strong>{salary === undefined ? '—' : amount(salary)} <small>cUSDCMock</small></strong></dd></div>
        {!rosterOnly && <div><dt>Budget</dt><dd>{budget === undefined ? '—' : amount(budget)} <small>cUSDCMock</small></dd></div>}
      </dl>
      {guard && (guard.kind === 'over'
        ? <StatusPill tone="shortfall">Over budget by {amount(guard.excess)} cUSDCMock</StatusPill>
        : guard.kind === 'within' && <StatusPill tone="info">Within budget · {amount(guard.headroom)} cUSDCMock headroom</StatusPill>)}
      {!rosterOnly && !guard && <p className="pay-summary-hint">Enter valid salaries and a budget to check the headroom.</p>}
      <div className="header-actions">
        {original && <button type="button" className="text-link" disabled={disabled} onClick={() => {
          setForm(newForm())
          navigate(detailPath(original.period))
        }}>Discard edits</button>}
        <button type="submit" className="btn" disabled={disabled || (!rosterOnly && blocked)}>
          {rosterOnly ? 'Continue to payroll' : 'Review payroll'} <ArrowRight />
        </button>
      </div>
    </section>
    <p className="pay-note"><LockKeyhole /> {rosterOnly ? 'This roster only fills the current draft. Nothing has been submitted.' :
      'Amounts are encrypted in your browser after review. Wallet addresses and the payroll month are public.'}</p>
  </form>
}

const confirmations = {
  create: ['Review payroll', 'Encrypt and create'],
  update: ['Review draft changes', 'Encrypt and update'],
  increase: ['Review budget increase', 'Encrypt and raise budget'],
  grant: ['Grant operator access', 'Confirm grant'],
  revoke: ['Revoke operator access', 'Confirm revoke'],
  settle: ['Review settlement', 'Confirm settlement'],
}

function Fact({ label, children }: { label: string, children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}

export function Review({ action, account, confirm, cancel }: {
  action: Action, account: Address, confirm: () => void, cancel: () => void,
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  // Layout effect: close() must run while the dialog is still in the document, or the browser
  // skips its native focus return to the opener and focus falls to <body>.
  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    // Start at the title so long reviews open at the top on small screens. Escape and focus return are native.
    heading.current?.focus({ preventScroll: true })
    modal.scrollTop = 0
    return () => modal.close()
  }, [])
  const [title, submit] = confirmations[action.kind]
  const period = 'draft' in action ? action.draft.period : 'run' in action ? action.run.period : null
  return <dialog className="pay-dialog" aria-labelledby="pay-review-title" ref={dialog} onCancel={cancel}>
    <span className="caption">Chain 97{period && ' · ' + monthName(period)}</span>
    <h2 id="pay-review-title" tabIndex={-1} ref={heading}>{title}</h2>
    {'draft' in action && <>
      <dl className="pay-facts compact">
        <Fact label="People">{action.draft.rows.length}</Fact>
        <Fact label="Total requested">{amount(total(action.draft.rows))} <small>cUSDCMock</small></Fact>
        <Fact label="Budget">{amount(action.draft.budget)} <small>cUSDCMock</small></Fact>
      </dl>
      {total(action.draft.rows) > action.draft.budget && <p className="pay-warning">Over budget. Raise the budget or edit the draft before settlement.</p>}
      <ol className="pay-transfers">{action.draft.rows.map(row => <li key={row.recipient}>
        <AddressText value={row.recipient} /><strong>{amount(row.salary)}</strong>
      </li>)}</ol>
      <p>{action.kind === 'create' ? 'Creates an encrypted draft.' : 'Replaces the full roster, salaries and budget.'} This transaction pays no one.</p>
    </>}
    {action.kind === 'increase' && <p>Set the new budget to <strong>{amount(action.budget)} cUSDCMock</strong>. This is the full ceiling. Previous payments stay recorded.</p>}
    {action.kind === 'grant' && <>
      <p className="pay-dialog-lead">Let the payroll contract move cUSDCMock from this wallet so settlement can pay your team.</p>
      <dl className="pay-facts compact stacked">
        <Fact label="Token">cUSDCMock <AddressText value={TOKEN} /></Fact>
        <Fact label="Contract">Payroll batch contract (VeilPayrollBatch) <code className="pay-dialog-address">{batchAddress}</code></Fact>
        <Fact label="Time limit">Up to 10 minutes after confirmation</Fact>
        <Fact label="Scope">Every payroll period and run from this wallet, not only this month</Fact>
        <Fact label="Amount cap">None</Fact>
      </dl>
      <p className="pay-warning"><TriangleAlert /> No amount cap. Until access expires or you revoke it, the contract can move any
        amount of this wallet’s cUSDCMock. VeilPay only uses it during settlement. Revoke access when you finish.</p>
    </>}
    {action.kind === 'revoke' && <>
      <p>Remove this contract’s access to your cUSDCMock for all periods. You can grant access again later.</p>
      <code className="pay-dialog-address">{batchAddress}</code>
    </>}
    {action.kind === 'settle' && <SettleSummary action={action} />}
    <p>Employer wallet</p><code className="pay-dialog-address">{account}</code>
    <p>Confirm one transaction in your test wallet. Gas is paid in tBNB.</p>
    <div className="header-actions">
      <button className="btn pale" onClick={cancel}>Cancel</button>
      <button className="btn" onClick={confirm}>{submit}</button>
    </div>
  </dialog>
}

function SettleSummary({ action }: { action: Extract<Action, { kind: 'settle' }> }) {
  const { run, recipients } = action
  const rows = recipients.map(recipient => run.rows.find(r => r.recipient === recipient)!)
  const requested = rows.reduce((sum, row) => sum + row.salary - row.paid, 0n)
  const skipped = run.rows.length - rows.length
  return <>
    <dl className="pay-facts compact">
      <Fact label="Recipients">{rows.length} of {run.rows.length} selected</Fact>
      <Fact label="Total requested">{amount(requested)} <small>cUSDCMock</small></Fact>
    </dl>
    {!run.locked ? <p className="pay-warning pay-lock-warning"><TriangleAlert /> <span><strong>The first settlement locks the whole roster.</strong> All
      {' '}{run.rows.length} recipients and salaries become final{skipped ? `, including ${skipped} not selected` : ''}, even if a transfer moves 0 tokens.</span></p>
      : <p className="pay-dialog-lead">The roster is already locked. This retry requests only the unpaid portion for the selected wallets.</p>}
    <h3 className="pay-dialog-sub">Transfer order</h3>
    <ol className="pay-transfers">{rows.map(row => <li key={row.recipient}>
      <AddressText value={row.recipient} /><strong>{amount(row.salary - row.paid)}</strong>
    </li>)}</ol>
    <p>Transfers run in this order. If your cUSDCMock balance cannot cover one, it moves 0 and that person stays owed.
      A receipt does not show amounts. Decrypt the run again afterwards to check what each person received.</p>
  </>
}
