import type { Address } from 'viem'
import { batchAddress } from './record'
import { formatAmount, parseAmount, recipientAddress, TOKEN, UserError } from './transfer'
import type { Draft, PrivateRun, PublicRun, Row } from './payrollTypes'

export type Employee = { name: string, address: string, salary: string }
export type Form = { month: string, budget: string, employees: Employee[], original?: PublicRun }
export type PayrollField = 'month' | 'budget' | `${keyof Employee}-${number}`
export class PayrollFieldError extends UserError {
  constructor(readonly field: PayrollField, message: string) { super(message) }
}

function checkField<T>(field: PayrollField, prefix: string, validate: () => T) {
  try { return validate() }
  catch (error) {
    if (error instanceof UserError) throw new PayrollFieldError(field, prefix + error.message)
    throw error
  }
}

export const emptyEmployee = (): Employee => ({ name: '', address: '', salary: '' })
export const amount = formatAmount
export const total = (rows: Row[]) => rows.reduce((sum, row) => sum + row.salary, 0n)
export const monthInput = (period: number) => String(period).slice(0, 4) + '-' + String(period).slice(4)
export const monthName = (period: number) => new Date(Date.UTC(Math.floor(period / 100), period % 100 - 1))
  .toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export function currentMonth() {
  const date = new Date()
  return monthInput(date.getFullYear() * 100 + date.getMonth() + 1)
}

export function periodFor(month: string) {
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new PayrollFieldError('month', 'Select a valid month between 1000 and 9999.')
  return Number(month.replace('-', ''))
}

export function newForm(): Form {
  return { month: currentMonth(), employees: [emptyEmployee()], budget: '' }
}

export function editForm(run: PrivateRun): Form {
  // Do not retain the decrypted object behind the public draft reference.
  const { block, period, locked, recipients, fingerprint } = run
  return {
    month: monthInput(period), budget: amount(run.budget), original: { block, period, locked, recipients, fingerprint },
    employees: run.rows.map(row => ({ name: '', address: row.recipient, salary: amount(row.salary) })),
  }
}

function validateEmployee({ address, salary, name }: Employee, account: Address, seen: Set<Address>, index: number, firstRow: number): Row {
  const prefix = 'Row ' + (index + firstRow) + ' · '
  const recipient = checkField(`address-${index}`, prefix, () => {
    const recipient = recipientAddress(address, account)
    if (recipient === TOKEN || recipient === batchAddress) throw new UserError('Use a wallet instead of the token or payroll contract.')
    if (seen.has(recipient)) throw new UserError('This address already appears in the roster.')
    return recipient
  })
  seen.add(recipient)
  if (name.length > 64 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new PayrollFieldError(`name-${index}`, prefix + 'Use a name up to 64 characters without control characters.')
  }
  return { recipient, salary: checkField(`salary-${index}`, prefix, () => parseAmount(salary)) }
}

const budgetLimit = 2n ** 64n
function checkTotal(sum: bigint, index: number, firstRow: number) {
  if (sum >= budgetLimit) {
    throw new PayrollFieldError(`salary-${index}`, 'Row ' + (index + firstRow) + ' · The total exceeds the largest possible budget of 18446744073709.551615 cUSDCMock.')
  }
}

export function validateRoster(employees: Employee[], account: Address, firstRow = 1) {
  if (employees.length < 1 || employees.length > 3) throw new UserError('Include one to three employees.')
  const seen = new Set<Address>()
  const rows = employees.map((employee, index) => validateEmployee(employee, account, seen, index, firstRow))
  let sum = 0n
  for (const [index, row] of rows.entries()) {
    sum += row.salary
    checkTotal(sum, index, firstRow)
  }
  return rows
}

export function prepareDraft(form: Form, account: Address): Draft {
  const period = periodFor(form.month)
  if (form.original && (form.original.locked || period !== form.original.period)) throw new UserError('Reload this draft before editing.')
  const rows = validateRoster(form.employees, account)
  return { period, rows, budget: checkField('budget', 'Budget · ', () => parseAmount(form.budget)) }
}

// One record per line. Quoted commas and doubled quotes are supported in names.
export const csvHeader = 'name,address,salary'
export const csvTemplate = csvHeader + '\r\nExample (replace before import),0xREPLACE_WITH_TEST_WALLET_ADDRESS,0.10\r\n'
export function readRoster(text: string, account: Address): Employee[] {
  return parseRosterCsv(text, account, 3)
}

export function readVaultRoster(text: string, account: Address): Employee[] {
  return parseRosterCsv(text, account, 100)
}

function parseRosterCsv(text: string, account: Address, limit: 3 | 100): Employee[] {
  const [header, ...lines] = text.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/)
  if (header.trim().toLowerCase() !== csvHeader) throw new UserError('Use the CSV template with columns name,address,salary.')
  if (lines.length < 1 || lines.length > limit) throw new UserError(limit === 3 ? 'Include one to three employees below the CSV header.' : 'Include 1 to 100 employees below the CSV header.')
  const employees: Employee[] = []
  const seen = new Set<Address>()
  let sum = 0n
  const errors: string[] = []
  for (const [i, line] of lines.entries()) {
    const match = line.match(/^("(?:[^"]|"")*"|[^",]*),("[^",]*"|[^",]*),("[^",]*"|[^",]*)$/)
    if (!match) {
      errors.push('Row ' + (i + 2) + ' · Expected three CSV fields on one line.')
      continue
    }
    const [name, address, salary] = match.slice(1).map(text => text.replace(/^"|"$/g, '').replaceAll('""', '"').trim())
    const employee = { name, address, salary }
    try {
      const row = validateEmployee(employee, account, seen, i, 2)
      // Report the first definite overflow, keeping original line numbers even across invalid rows.
      if (sum < budgetLimit) {
        sum += row.salary
        checkTotal(sum, i, 2)
      }
      employees.push(employee)
    } catch (error) {
      if (!(error instanceof PayrollFieldError)) throw error
      errors.push(error.message)
    }
  }
  if (errors.length) throw new UserError(errors.join('\n'))
  return employees
}

export function canPay(run: PrivateRun) {
  return run.valid && run.rows.length > 0 && run.rows.every(row => row.salary > 0n && row.paid >= 0n && row.paid <= row.salary)
    && total(run.rows) === run.totalSalary && run.totalSalary <= run.budget
    && run.rows.reduce((sum, row) => sum + row.paid, 0n) === run.totalPaid && run.totalPaid < run.totalSalary
}

// Payment progress is actual paid against total salary only. The budget never scales this ratio.
export type PayState = 'empty' | 'unpaid' | 'partial' | 'paid' | 'overpaid'
export type PaymentProgress = {
  state: PayState, tenths: number, fill: number, label: string, outstanding: bigint,
}

export function paymentProgress({ totalSalary, totalPaid }: { totalSalary: bigint, totalPaid: bigint }): PaymentProgress {
  const paid = totalPaid > 0n ? totalPaid : 0n
  if (totalSalary <= 0n) {
    return paid > 0n ? { state: 'overpaid', tenths: 1000, fill: 100, label: '>100%', outstanding: 0n }
      : { state: 'empty', tenths: 0, fill: 0, label: '—', outstanding: 0n }
  }
  if (paid > totalSalary) return { state: 'overpaid', tenths: 1000, fill: 100, label: '>100%', outstanding: 0n }
  if (paid === totalSalary) return { state: 'paid', tenths: 1000, fill: 100, label: '100%', outstanding: 0n }
  // Floor in BigInt so a partial payment never rounds up to 100%. tenths is in [0, 999] here.
  const tenths = Number(paid * 1000n / totalSalary)
  const label = paid > 0n && tenths === 0 ? '<0.1%' : (tenths % 10 ? (tenths / 10).toFixed(1) : String(tenths / 10)) + '%'
  return { state: paid > 0n ? 'partial' : 'unpaid', tenths, fill: tenths / 10, label, outstanding: totalSalary - paid }
}

// The encrypted budget guard: a separate yes/no check, reported on its own line.
export type BudgetCheck =
  | { kind: 'missing' }
  | { kind: 'over', excess: bigint }
  | { kind: 'invalid' }
  | { kind: 'within', headroom: bigint }

export function budgetCheck({ budget, totalSalary, valid }: { budget?: bigint, totalSalary: bigint, valid?: boolean }): BudgetCheck {
  if (budget === undefined || budget < 0n) return { kind: 'missing' }
  if (totalSalary > budget) return { kind: 'over', excess: totalSalary - budget }
  if (valid === false) return { kind: 'invalid' }
  return { kind: 'within', headroom: budget - totalSalary }
}

export const MAX_OPERATOR_UNTIL = 253_402_300_799

export function formatOperatorStatus(
  operator: boolean | 'error' | undefined,
  receiptUntil: number | undefined,
  nowSec: number,
  scope: 'payroll' | 'treasury',
) {
  if (operator === undefined) return 'Checking access…'
  if (operator === 'error') return 'Couldn’t verify access. Try checking again.'
  if (!operator) {
    return scope === 'treasury'
      ? 'Inactive. Grant a 10-minute approval from a verified payroll run when you are ready to settle.'
      : 'Inactive. You can grant access after checking a payroll.'
  }
  const target = scope === 'treasury' ? 'VeilPayrollBatch' : 'the payroll contract'
  const revoke = scope === 'treasury' ? 'Revoke access once settlement finishes.' : 'Revoke access when you finish.'
  let status = `Active for ${target} at last check.`
  // isOperator returns only a boolean. A grant in another tab can supersede this receipt.
  if (typeof receiptUntil === 'number' && Number.isInteger(receiptUntil) && receiptUntil > 0 && receiptUntil <= MAX_OPERATOR_UNTIL) {
    const date = new Date(receiptUntil * 1000)
    const time = String(date.getUTCHours()).padStart(2, '0') + ':' + String(date.getUTCMinutes()).padStart(2, '0') + ' UTC'
    status += ` The last grant receipt seen in this tab listed an expiry of ${time}.`
    if (receiptUntil <= nowSec) status += ' That time has passed on this device.'
    status += ' The current expiry is unknown.'
  }
  return `${status} ${revoke}`
}
