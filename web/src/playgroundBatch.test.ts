import { beforeEach, expect, it, vi } from 'vitest'
import { numberToHex, zeroHash, type Hash } from 'viem'
import deployment from '../../deployments/97-batch.json'
import {
  classifyWalletRole, describeRecordedRunRole, employerHandles, loadPlaygroundRun, verifyEmployeeDecryption,
  simulateSettlement, simulationScenarios, verifyEmployerDecryption, verifyUnauthorizedDenial,
} from './playgroundBatch'
import { batchAddress, record } from './record'

const startBlock = BigInt(deployment.startBlock)
const head = startBlock + 300n
const h = (n: number): Hash => numberToHex(n, { size: 32 })

const fake = vi.hoisted(() => ({
  getChainId: vi.fn(), getBlockNumber: vi.fn(), readContract: vi.fn(),
}))
vi.mock('./transfer', async load => {
  const original = await load<typeof import('./transfer')>()
  return { ...original, rpc: fake }
})

const [empA, empB, empC] = record.recipients
const observer = '0x4444444444444444444444444444444444444444' as const

beforeEach(() => {
  vi.resetAllMocks()
  fake.getChainId.mockResolvedValue(97)
  fake.getBlockNumber.mockResolvedValue(head)
  fake.readContract.mockImplementation(({ functionName, args }) => {
    if (functionName === 'getRun') return [[empA, empB, empC], true]
    if (functionName === 'getEncryptedSummary') {
      return { budget: h(1), totalSalary: h(2), totalPaid: h(3), budgetValid: h(4) }
    }
    if (functionName === 'getEntry') {
      if (args[2] === empA) return { salary: h(5), paid: h(6) }
      if (args[2] === empB) return { salary: h(7), paid: h(8) }
      if (args[2] === empC) return { salary: h(9), paid: h(10) }
    }
    throw Error('Unexpected contract read')
  })
})

it('classifies disconnected, employer, each employee and observer roles accurately and scopes copy to the recorded run', () => {
  expect(classifyWalletRole(undefined)).toEqual({ kind: 'disconnected' })
  expect(classifyWalletRole(record.employer.toLowerCase() as typeof record.employer)).toEqual({ kind: 'employer' })
  expect(classifyWalletRole(empA)).toEqual({ kind: 'employee', index: 0, recipient: empA })
  expect(classifyWalletRole(empC.toLowerCase() as typeof empC)).toEqual({ kind: 'employee', index: 2, recipient: empC })
  expect(classifyWalletRole(observer)).toEqual({ kind: 'observer' })

  const disconnected = describeRecordedRunRole({ kind: 'disconnected' }, 'December 2026')
  expect(disconnected.badge).toBe('')
  expect(disconnected.status).toContain('tabs above')
  expect(disconnected.status).toContain('recorded December 2026 run')

  const empRole = describeRecordedRunRole({ kind: 'employer' }, 'December 2026')
  expect(empRole.badge).toBe('Your wallet (this run)')
  expect(empRole.status).toContain('employer of the recorded December 2026 run')

  const recipientRole = describeRecordedRunRole({ kind: 'employee', index: 1, recipient: empB }, 'December 2026')
  expect(recipientRole.badge).toBe('Your wallet (this run)')
  expect(recipientRole.status).toContain('Employee B in the recorded December 2026 run')

  const nonParticipant = describeRecordedRunRole({ kind: 'observer' }, 'December 2026')
  expect(nonParticipant.badge).toBe('Observer for this run')
  expect(nonParticipant.status).toContain('not a participant in the recorded December 2026 run')
  expect(nonParticipant.status).toContain('other payroll months')
  expect(nonParticipant.status).not.toMatch(/is a public observer/i)
})

it('loads pinned chain-97 handles and rejects tampered or incomplete batch state', async () => {
  const run = await loadPlaygroundRun()
  expect(run.block).toBe(head)
  expect(run.entries).toHaveLength(3)
  expect(employerHandles(run)).toEqual([h(1), h(2), h(3), h(4), h(5), h(6), h(7), h(8), h(9), h(10)])
  for (const [call] of fake.readContract.mock.calls) {
    expect(call.address).toBe(batchAddress)
    expect(call.blockNumber).toBe(head)
  }

  fake.getChainId.mockResolvedValueOnce(56)
  await expect(loadPlaygroundRun()).rejects.toThrow(/network/)

  fake.readContract.mockResolvedValueOnce([[empA, empB, empC], false])
  await expect(loadPlaygroundRun()).rejects.toThrow(/Unexpected recorded payroll state/)

  fake.readContract.mockImplementationOnce(() => [[empA, empB, empC], true])
    .mockImplementationOnce(() => ({ budget: zeroHash, totalSalary: h(2), totalPaid: h(3), budgetValid: h(4) }))
  await expect(loadPlaygroundRun()).rejects.toThrow(/Incomplete encrypted summary/)

  fake.readContract.mockImplementation(({ functionName, args }) => {
    if (functionName === 'getRun') return [[empA, empB, empC], true]
    if (functionName === 'getEncryptedSummary') return { budget: h(1), totalSalary: h(2), totalPaid: h(3), budgetValid: h(4) }
    if (functionName === 'getEntry' && args[2] === empA) return { salary: h(5), paid: h(5) }
    return { salary: h(7), paid: h(8) }
  })
  await expect(loadPlaygroundRun()).rejects.toThrow(/Incomplete encrypted employee/)

  // Aliased summary handles (e.g., totalPaid === totalSalary) must fail closed
  fake.readContract.mockImplementation(({ functionName, args }) => {
    if (functionName === 'getRun') return [[empA, empB, empC], true]
    if (functionName === 'getEncryptedSummary') return { budget: h(1), totalSalary: h(2), totalPaid: h(2), budgetValid: h(4) }
    if (functionName === 'getEntry') {
      if (args[2] === empA) return { salary: h(5), paid: h(6) }
      if (args[2] === empB) return { salary: h(7), paid: h(8) }
      return { salary: h(9), paid: h(10) }
    }
    throw Error('Unexpected read')
  })
  await expect(loadPlaygroundRun()).rejects.toThrow(/Incomplete encrypted payroll handles/)
})

it('verifies employer and employee decryptions and enforces fail-closed unauthorized ACL checks', async () => {
  const run = await loadPlaygroundRun()
  const validValues = {
    [h(1)]: 1_000_000n, [h(2)]: 1_000_000n, [h(3)]: 1_000_000n, [h(4)]: true,
    [h(5)]: 400_000n, [h(6)]: 400_000n,
    [h(7)]: 350_000n, [h(8)]: 350_000n,
    [h(9)]: 250_000n, [h(10)]: 250_000n,
  }
  const employerView = verifyEmployerDecryption(run, run, validValues)
  expect(employerView).toMatchObject({ kind: 'employer', budget: 1_000_000n, totalPaid: 1_000_000n, budgetValid: true })

  // Inconsistent totals fail closed
  expect(() => verifyEmployerDecryption(run, run, { ...validValues, [h(3)]: 999_999n })).toThrow(/Inconsistent/)
  expect(() => verifyEmployerDecryption(run, run, { ...validValues, [h(4)]: false })).toThrow(/Inconsistent/)
  expect(() => verifyEmployerDecryption(run, { ...run, block: head - 1n }, validValues)).toThrow(/changed/)
  expect(() => verifyEmployerDecryption(run, { ...run, block: head + 1n, summary: { ...run.summary, budget: h(99) } }, validValues)).toThrow(/changed/)

  // Employee decrypts only own pair
  expect(verifyEmployeeDecryption(run, run, empB, { [h(7)]: 350_000n, [h(8)]: 350_000n }))
    .toEqual({ kind: 'employee', block: head, recipient: empB, salary: 350_000n, paid: 350_000n })
  expect(() => verifyEmployeeDecryption(run, run, observer, { [h(7)]: 350_000n, [h(8)]: 350_000n })).toThrow(/not a recipient/)
  expect(() => verifyEmployeeDecryption(run, run, empB, { [h(7)]: 350_000n, [h(8)]: 400_000n })).toThrow(/Could not verify/)
  expect(() => verifyEmployeeDecryption(
    run,
    { ...run, block: head + 1n, entries: run.entries.map((row, i) => i === 1 ? { ...row, paid: h(88) } : row) },
    empB,
    { [h(7)]: 350_000n, [h(8)]: 350_000n },
  )).toThrow(/changed/)

  // Unauthorized check passes ONLY on explicit 'denied' with unchanged handles
  expect(verifyUnauthorizedDenial(run, run, h(1), 'observer', 'denied'))
    .toEqual({ kind: 'denied', block: head, handle: h(1), testedAs: 'observer' })
  expect(() => verifyUnauthorizedDenial(run, { ...run, block: head + 1n, summary: { ...run.summary, budget: h(77) } }, h(1), 'observer', 'denied')).toThrow(/changed/)
  expect(() => verifyUnauthorizedDenial(run, run, h(1), 'observer', { [h(1)]: 1_000_000n })).toThrow(/Privacy check failed/)
})

it('simulates the budget guard, a treasury shortfall and a retry that pays only what remains (BigInt exact)', () => {
  const u = 1_000_000n
  const { 'over-budget': budget, shortfall, retry } = simulationScenarios
  // Default synthetic roster 40 / 35 / 25 = 100
  for (const step of [budget, shortfall, retry]) {
    expect(step.input.salaries).toEqual([40n * u, 35n * u, 25n * u])
    expect(step.result.totalSalary).toBe(100n * u)
  }

  // Budget 99 < total 100: guard fails, nothing moves although the balance would cover it
  expect(budget.input).toMatchObject({ budget: 99n * u, balance: 100n * u })
  expect(budget.result.budgetValid).toBe(false)
  expect(budget.result.rows.map(r => r.transferred)).toEqual([0n, 0n, 0n])
  expect(budget.result.rows.map(r => r.owed)).toEqual([40n * u, 35n * u, 25n * u])
  expect(budget.result).toMatchObject({ totalPaid: 0n, percentPaid: 0, balanceAfter: 100n * u })

  // Budget 100, balance 75: A and B paid in roster order, C's transfer moves 0 and stays owed 25
  expect(shortfall.input).toMatchObject({ budget: 100n * u, balance: 75n * u })
  expect(shortfall.result.budgetValid).toBe(true)
  expect(shortfall.result.rows.map(r => r.transferred)).toEqual([40n * u, 35n * u, 0n])
  expect(shortfall.result.rows.map(r => r.owed)).toEqual([0n, 0n, 25n * u])
  expect(shortfall.result).toMatchObject({ totalPaid: 75n * u, totalOwed: 25n * u, percentPaid: 75, balanceAfter: 0n })
  expect(shortfall.focusRow).toEqual({ index: 2, kind: 'owed' })

  // Top up 25 and retry the whole roster: requests are salary - paid, so only C changes
  expect(retry.input.balance).toBe(25n * u)
  expect(retry.input.paidBefore).toEqual(shortfall.result.rows.map(r => r.paid))
  expect(retry.result.rows.map(r => r.requested)).toEqual([0n, 0n, 25n * u])
  expect(retry.result.rows.map(r => r.transferred)).toEqual([0n, 0n, 25n * u])
  expect(retry.result.rows.map(r => r.paid)).toEqual([40n * u, 35n * u, 25n * u])
  expect(retry.result).toMatchObject({ totalPaid: 100n * u, totalOwed: 0n, totalTransferred: 25n * u, percentPaid: 100 })
  expect(retry.focusRow).toEqual({ index: 2, kind: 'changed' })

  // Retrying again after full payment requests and moves nothing (no double pay)
  const again = simulateSettlement({ ...retry.input, balance: 1_000n * u, paidBefore: retry.result.rows.map(r => r.paid) })
  expect(again.rows.map(r => r.transferred)).toEqual([0n, 0n, 0n])
  expect(again.totalPaid).toBe(100n * u)

  // Exact boundaries: budget equal to total passes; a zero salary invalidates the batch; percent rounds down
  expect(simulateSettlement({ budget: 100n * u, balance: 0n, salaries: [100n * u], paidBefore: [0n] }).budgetValid).toBe(true)
  expect(simulateSettlement({ budget: 100n * u, balance: 100n * u, salaries: [0n, 1n], paidBefore: [0n, 0n] }).budgetValid).toBe(false)
  const almost = simulateSettlement({ budget: 10_000n, balance: 9_999n, salaries: [9_999n, 1n], paidBefore: [0n, 0n] })
  expect(almost.percentPaid).toBe(99)
  expect(almost.totalOwed).toBe(1n)

  // Malformed input fails closed
  expect(() => simulateSettlement({ budget: 1n, balance: 1n, salaries: [], paidBefore: [] })).toThrow(/Invalid simulation/)
  expect(() => simulateSettlement({ budget: 1n, balance: 1n, salaries: [1n], paidBefore: [] })).toThrow(/Invalid simulation/)
  expect(() => simulateSettlement({ budget: 1n, balance: 1n, salaries: [1n], paidBefore: [2n] })).toThrow(/Invalid simulation/)
  expect(() => simulateSettlement({ budget: -1n, balance: 1n, salaries: [1n], paidBefore: [0n] })).toThrow(/Invalid simulation/)
})
