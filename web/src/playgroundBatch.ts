import { isAddressEqual, isHash, parseAbi, zeroHash, type Address, type Hash } from 'viem'
import deployment from '../../deployments/97-batch.json'
import { batchAbi } from './batch'
import { batchAddress, record } from './record'
import { chain, DECIMALS, rpc, UserError } from './transfer'

const startBlock = BigInt(deployment.startBlock)
const entryAbi = parseAbi([
  'function getEntry(address employer,uint32 period,address recipient) view returns ((bytes32 salary,bytes32 paid))',
])

export const recipientLabels = ['Employee A', 'Employee B', 'Employee C'] as const
export type Perspective = 'employer' | 'employee' | 'observer'
export type WalletBatchRole =
  | { kind: 'disconnected' }
  | { kind: 'employer' }
  | { kind: 'employee', index: number, recipient: Address }
  | { kind: 'observer' }

export type PlaygroundEntry = {
  label: typeof recipientLabels[number]
  recipient: Address
  salary: Hash
  paid: Hash
}

export type PlaygroundRun = {
  block: bigint
  employer: Address
  period: number
  summary: { budget: Hash, totalSalary: Hash, totalPaid: Hash, budgetValid: Hash }
  entries: PlaygroundEntry[]
}

export type DecryptedBatchView =
  | {
    kind: 'employer'
    block: bigint
    budget: bigint
    totalSalary: bigint
    totalPaid: bigint
    budgetValid: boolean
    rows: Record<Address, { salary: bigint, paid: bigint }>
  }
  | {
    kind: 'employee'
    block: bigint
    recipient: Address
    salary: bigint
    paid: bigint
  }
  | {
    kind: 'denied'
    block: bigint
    handle: Hash
    testedAs: 'observer' | 'employee'
  }

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new UserError(message)
}

export function classifyWalletRole(account?: Address): WalletBatchRole {
  if (!account) return { kind: 'disconnected' }
  if (isAddressEqual(account, record.employer)) return { kind: 'employer' }
  const index = record.recipients.findIndex(address => isAddressEqual(address, account))
  if (index >= 0) return { kind: 'employee', index, recipient: record.recipients[index] }
  return { kind: 'observer' }
}

export function describeRecordedRunRole(role: WalletBatchRole, periodLabel: string) {
  if (role.kind === 'disconnected') {
    return {
      badge: '',
      status: `No wallet connected. The tabs above preview each role’s view of the recorded ${periodLabel} run; connect a wallet to verify live Zama ACL enforcement.`,
    }
  }
  if (role.kind === 'employer') {
    return {
      badge: 'Your wallet (this run)',
      status: `the employer of the recorded ${periodLabel} run`,
    }
  }
  if (role.kind === 'employee') {
    return {
      badge: 'Your wallet (this run)',
      status: `Employee ${String.fromCharCode(65 + role.index)} in the recorded ${periodLabel} run`,
    }
  }
  return {
    badge: 'Observer for this run',
    status: `not a participant in the recorded ${periodLabel} run (observer access for this run, even if this wallet created other payroll months)`,
  }
}

export async function loadPlaygroundRun(): Promise<PlaygroundRun> {
  const [id, block] = await Promise.all([rpc.getChainId(), rpc.getBlockNumber({ cacheTime: 0 })])
  check(id === chain.id && block >= startBlock, 'Check your network connection to BSC Testnet (chain 97).')
  const params = { address: batchAddress, blockNumber: block }
  const [[roster, locked], summary, ...rawEntries] = await Promise.all([
    rpc.readContract({ ...params, abi: batchAbi, functionName: 'getRun', args: [record.employer, record.period] }),
    rpc.readContract({ ...params, abi: batchAbi, functionName: 'getEncryptedSummary', args: [record.employer, record.period] }),
    ...record.recipients.map(recipient => rpc.readContract({
      ...params, abi: entryAbi, functionName: 'getEntry', args: [record.employer, record.period, recipient],
    })),
  ])
  check(locked && roster.length === record.recipients.length &&
    roster.every((address, i) => isAddressEqual(address, record.recipients[i])),
  'Unexpected recorded payroll state on BSC Testnet.')
  const summaryHandles = [summary.budget, summary.totalSalary, summary.totalPaid, summary.budgetValid]
  check(summaryHandles.every(h => isHash(h) && h !== zeroHash), 'Incomplete encrypted summary handles.')
  const entries: PlaygroundEntry[] = rawEntries.map(({ salary, paid }, index) => {
    check(isHash(salary) && isHash(paid) && salary !== zeroHash && paid !== zeroHash && salary !== paid,
      'Incomplete encrypted employee handles.')
    return { label: recipientLabels[index], recipient: record.recipients[index], salary, paid }
  })
  const allHandles = [...summaryHandles, ...entries.flatMap(entry => [entry.salary, entry.paid])]
  check(new Set(allHandles).size === allHandles.length, 'Incomplete encrypted payroll handles.')
  return { block, employer: record.employer, period: record.period, summary, entries }
}

function sameRunHandles(a: PlaygroundRun, b: PlaygroundRun) {
  return b.block >= a.block &&
    a.summary.budget === b.summary.budget &&
    a.summary.totalSalary === b.summary.totalSalary &&
    a.summary.totalPaid === b.summary.totalPaid &&
    a.summary.budgetValid === b.summary.budgetValid &&
    a.entries.length === b.entries.length &&
    a.entries.every((row, i) => row.recipient === b.entries[i].recipient &&
      row.salary === b.entries[i].salary && row.paid === b.entries[i].paid)
}

export function employerHandles(run: PlaygroundRun): Hash[] {
  return [
    run.summary.budget, run.summary.totalSalary, run.summary.totalPaid, run.summary.budgetValid,
    ...run.entries.flatMap(entry => [entry.salary, entry.paid]),
  ]
}

export function verifyEmployerDecryption(run: PlaygroundRun, fresh: PlaygroundRun, values: Record<Hash, bigint | boolean>): DecryptedBatchView {
  check(sameRunHandles(run, fresh), 'Payroll state changed while decrypting. Refresh and try again.')
  const asAmount = (handle: Hash, max: bigint) => {
    const value = values[handle]
    check(typeof value === 'bigint' && value >= 0n && value < max, 'Could not verify every decrypted amount.')
    return value
  }
  const budget = asAmount(run.summary.budget, 2n ** 64n)
  const totalSalary = asAmount(run.summary.totalSalary, 2n ** 128n)
  const totalPaid = asAmount(run.summary.totalPaid, 2n ** 128n)
  const budgetValid = values[run.summary.budgetValid]
  check(typeof budgetValid === 'boolean', 'Could not verify the encrypted budget check.')
  const rows = {} as Record<Address, { salary: bigint, paid: bigint }>
  let sumSalary = 0n
  let sumPaid = 0n
  let allPositive = true
  for (const entry of run.entries) {
    const salary = asAmount(entry.salary, 2n ** 64n)
    const paid = asAmount(entry.paid, 2n ** 64n)
    check(paid <= salary, 'Inconsistent decrypted employee totals.')
    sumSalary += salary
    sumPaid += paid
    if (salary === 0n) allPositive = false
    rows[entry.recipient] = { salary, paid }
  }
  check(sumSalary === totalSalary && sumPaid === totalPaid && totalPaid <= budget &&
    budgetValid === (allPositive && totalSalary <= budget),
  'Inconsistent decrypted payroll summary.')
  return { kind: 'employer', block: fresh.block, budget, totalSalary, totalPaid, budgetValid, rows }
}

export function verifyEmployeeDecryption(
  run: PlaygroundRun, fresh: PlaygroundRun, recipient: Address, values: Record<Hash, bigint | boolean>,
): DecryptedBatchView {
  check(sameRunHandles(run, fresh), 'Payroll state changed while decrypting. Refresh and try again.')
  const entry = run.entries.find(row => isAddressEqual(row.recipient, recipient))
  check(entry, 'Connected wallet is not a recipient in this payroll run.')
  const salary = values[entry.salary]
  const paid = values[entry.paid]
  check(typeof salary === 'bigint' && typeof paid === 'bigint' && salary < 2n ** 64n && paid >= 0n && paid <= salary,
    'Could not verify both employee amounts.')
  return { kind: 'employee', block: fresh.block, recipient: entry.recipient, salary, paid }
}

export function verifyUnauthorizedDenial(
  run: PlaygroundRun, fresh: PlaygroundRun, handle: Hash, testedAs: 'observer' | 'employee', result: Record<Hash, bigint | boolean> | 'denied',
): DecryptedBatchView {
  check(sameRunHandles(run, fresh), 'Payroll state changed during ACL verification. Refresh and try again.')
  if (result !== 'denied') {
    throw new UserError('Privacy check failed. An unauthorized wallet decrypted a protected handle.')
  }
  return { kind: 'denied', block: fresh.block, handle, testedAs }
}

// Synthetic Budget Guard demo. Pure and local: no wallet, RPC, WASM or transaction.
// Mirrors VeilPayrollBatch.settle: valid = every salary > 0 and total <= budget; each recipient is
// requested salary - paid (or 0 when invalid); a confidential transfer the balance cannot cover moves 0.
export type SimulationInput = {
  budget: bigint
  balance: bigint
  salaries: readonly bigint[]
  paidBefore: readonly bigint[]
}
export type SimulationRow = {
  salary: bigint
  paidBefore: bigint
  requested: bigint
  transferred: bigint
  paid: bigint
  owed: bigint
}
export type SimulationResult = {
  budgetValid: boolean
  rows: SimulationRow[]
  totalSalary: bigint
  totalTransferred: bigint
  totalPaid: bigint
  totalOwed: bigint
  balanceAfter: bigint
  /** Whole percent of total salary paid so far, rounded down (99.99% never shows as 100%). */
  percentPaid: number
}

export function simulateSettlement({ budget, balance, salaries, paidBefore }: SimulationInput): SimulationResult {
  if (salaries.length === 0 || salaries.length !== paidBefore.length || budget < 0n || balance < 0n) {
    throw new UserError('Invalid simulation input.')
  }
  const totalSalary = salaries.reduce((sum, salary) => sum + salary, 0n)
  const budgetValid = salaries.every(salary => salary > 0n) && totalSalary <= budget
  let available = balance
  const rows = salaries.map((salary, index) => {
    const before = paidBefore[index]
    if (before < 0n || before > salary) throw new UserError('Invalid simulation input.')
    const requested = budgetValid ? salary - before : 0n
    const transferred = requested <= available ? requested : 0n
    available -= transferred
    const paid = before + transferred
    return { salary, paidBefore: before, requested, transferred, paid, owed: salary - paid }
  })
  const totalPaid = rows.reduce((sum, row) => sum + row.paid, 0n)
  return {
    budgetValid,
    rows,
    totalSalary,
    totalTransferred: rows.reduce((sum, row) => sum + row.transferred, 0n),
    totalPaid,
    totalOwed: totalSalary - totalPaid,
    balanceAfter: available,
    percentPaid: totalSalary === 0n ? 0 : Number(totalPaid * 100n / totalSalary),
  }
}

const unit = 10n ** BigInt(DECIMALS)
export const simulationEmployees = ['Alice', 'Bob', 'Charlie'] as const
const salaries = [40n * unit, 35n * unit, 25n * unit]
const nothingPaid = salaries.map(() => 0n)
const overBudgetInput = { budget: 99n * unit, balance: 100n * unit, salaries, paidBefore: nothingPaid }
const shortfallInput = { budget: 100n * unit, balance: 75n * unit, salaries, paidBefore: nothingPaid }
const shortfallResult = simulateSettlement(shortfallInput)
// The shortfall attempt spent all 75.00; the employer then adds 25.00 and retries the same roster.
const retryInput = { budget: 100n * unit, balance: shortfallResult.balanceAfter + 25n * unit, salaries, paidBefore: shortfallResult.rows.map(row => row.paid) }

export type SimulationScenario = 'over-budget' | 'shortfall' | 'retry'
export type SimulationStep = {
  tab: string
  input: SimulationInput
  result: SimulationResult
  tone: 'error' | 'shortfall' | 'paid'
  status: string
  reason: string
  note: string
  formula: string
  action: string
  /** Row to emphasise: the one still owed, or the only one this retry changed. */
  focusRow?: { index: number, kind: 'owed' | 'changed' }
}
export const simulationScenarios: Record<SimulationScenario, SimulationStep> = {
  'over-budget': {
    tab: 'Budget',
    input: overBudgetInput,
    result: simulateSettlement(overBudgetInput),
    tone: 'error',
    status: 'Blocked by budget guard · 1.00 over',
    reason: 'Salaries total 100.00 but the encrypted budget is 99.00. The encrypted check fails, so every transfer request becomes 0, even with 100.00 available.',
    note: 'No one is paid. Observers on-chain can’t see the budget or why nothing moved; only the employer can decrypt the check.',
    formula: 'valid = FHE.le(total 100, budget 99) → false · request = FHE.select(valid, salary − paid, 0) → 0',
    action: 'Try a 100.00 budget',
  },
  shortfall: {
    tab: 'Shortfall',
    input: shortfallInput,
    result: shortfallResult,
    tone: 'shortfall',
    status: 'Partially paid · 25.00 owed',
    reason: 'The 100.00 budget covers all three salaries, but the balance is only 75.00. Alice and Bob are paid in full. Charlie’s transfer moves nothing.',
    note: 'Charlie is still owed 25.00. The contract keeps the encrypted paid amount, so a retry requests only what remains unpaid.',
    formula: 'request = FHE.select(valid, FHE.sub(salary, paid), 0) → 40, 35, 25 · sent = confidentialTransferFrom(request) → 40, 35, 0',
    action: 'Add 25.00 and retry',
    focusRow: { index: 2, kind: 'owed' },
  },
  retry: {
    tab: 'Retry',
    input: retryInput,
    result: simulateSettlement(retryInput),
    tone: 'paid',
    status: 'Paid in full · 0.00 owed',
    reason: 'After a 25.00 top-up, the same roster is retried. Alice and Bob receive +0.00. Only Charlie receives 25.00, so no one is paid twice.',
    note: 'Paid is cumulative. This attempt added 0.00, 0.00 and 25.00.',
    formula: 'request = FHE.select(valid, FHE.sub(salary, paid), 0) → 0, 0, 25 · paid = FHE.add(paid, sent) → 40, 35, 25',
    action: 'Restart demo',
    focusRow: { index: 2, kind: 'changed' },
  },
}
