import { expect, it } from 'vitest'
import { zeroAddress, zeroHash } from 'viem'
import { batchAddress } from './record'
import { TOKEN } from './transfer'
import {
  amount, budgetCheck, canPay, csvHeader, csvTemplate, editForm, monthInput, periodFor, prepareDraft, readRoster, validateRoster, paymentProgress,
} from './payrollForm'
import type { PrivateRun } from './payrollTypes'

const owner = '0x1111111111111111111111111111111111111111'
const address = '0xA858e04ddC7c2653b2197fa8dCFC4Cf97aA5eBE6'.toLowerCase() as `0x${string}`
const other = '0x2222222222222222222222222222222222222222'
const employee = { name: 'Sample', address, salary: '0.000001' }

it('accepts only contract months', () => {
  for (const p of [100001, 202612, 999912]) expect(periodFor(monthInput(p))).toBe(p)
  for (const m of ['', '0999-12', '1000-00', '2026-13', '2026-1', '202612', '10000-01']) expect(() => periodFor(m)).toThrow()
})
it('preserves exact six-decimal amounts, formats at least two decimals, excludes labels and allows a draft above its cap', () => {
  const draft = prepareDraft({ employees: [{ ...employee, salary: '18446744073709.551615' }], month: '2026-12', budget: '1' }, owner)
  expect(draft.rows[0].salary).toBe(2n ** 64n - 1n)
  expect(amount(draft.rows[0].salary)).toBe('18446744073709.551615')
  expect(amount(0n)).toBe('0.00')
  expect(amount(1n)).toBe('0.000001')
  expect(amount(10n)).toBe('0.00001')
  expect(amount(400_000n)).toBe('0.40')
  expect(amount(1_000_000n)).toBe('1.00')
  expect(amount(8_750_000n)).toBe('8.75')
  expect(amount(12_345_678n)).toBe('12.345678')
  expect(draft.rows[0]).not.toHaveProperty('name')
  expect(draft.budget).toBe(1_000_000n)
})
it('rejects a combined salary that can never fit in a budget', () => {
  expect(() => validateRoster([employee, { ...employee, address: other, salary: '18446744073709.551615' }], owner)).toThrow(/total/)
})
it('reads CRLF, BOM, quotes and escaped commas in a CSV and validates the entire roster', () => {
  expect(readRoster('\ufeff' + csvHeader + '\r\n"Lee, ""Jay""",' + address + ',0.000001\r\n', owner))
    .toEqual([{ ...employee, name: 'Lee, "Jay"' }])
  const row = '\nSample,' + address + ',1'
  const normalized = validateRoster([employee], owner)[0].recipient
  expect(() => readRoster(csvHeader + row + '\nOther,' + normalized + ',2', owner)).toThrow(/Row 3.*already/)
  for (const text of [csvHeader, 'other' + row, csvHeader + row.repeat(4), csvHeader + row + ',extra',
    csvHeader + '\n"missing quote,' + address + ',3', csvHeader + row + '.0000001']) {
    expect(() => readRoster(text, owner)).toThrow()
  }
  // An invalid record must not hide malformed or duplicate records later in the same import.
  const mixed = [csvHeader, 'too,few', 'Second,' + address + ',-1', 'Third,' + normalized + ',1'].join('\r\n')
  expect(() => readRoster(mixed, owner)).toThrow(/Row 2 .*three CSV fields.*\nRow 3 .*positive.*\nRow 4 .*already/)
  const overflow = [csvHeader, 'A,' + address + ',1', 'B,' + other + ',18446744073709.551615'].join('\n')
  expect(() => readRoster(overflow, owner)).toThrow(/Row 3 .*total/)
  expect(() => readRoster(overflow + '\nC,0x123,1', owner)).toThrow(/Row 3 .*total.*\nRow 4 .*address/)
  const gap = overflow.replace('\nB,', '\ntoo,few\nB,')
  expect(() => readRoster(gap, owner)).toThrow(/Row 3 .*three CSV fields.*\nRow 4 .*total/)
  const templateLines = csvTemplate.trimEnd().split('\r\n')
  expect(templateLines).toHaveLength(2)
  expect(templateLines[0]).toBe(csvHeader)
  expect(() => readRoster(csvTemplate, owner)).toThrow(/Row 2/)
  expect(readRoster(csvTemplate.replace('0xREPLACE_WITH_TEST_WALLET_ADDRESS', address), owner)).toEqual([
    { name: 'Example (replace before import)', address, salary: '0.10' },
  ])
})
it.each([owner, zeroAddress, batchAddress, TOKEN, 'abc'])('blocks reserved or invalid address %s', bad => {
  expect(() => validateRoster([{ ...employee, address: bad }], owner)).toThrow(/Row 1/)
})
it('requires a positive, reconciled and privately verified unpaid obligation', () => {
  const run: PrivateRun = {
    block: 1n, period: 202612, recipients: [other], locked: false, fingerprint: zeroHash, budget: 10n, valid: true,
    rows: [{ recipient: other, salary: 10n, paid: 5n }], totalSalary: 10n, totalPaid: 5n,
  }
  expect(canPay(run)).toBe(true)
  for (const change of [{valid:false}, {totalPaid:10n}, {budget:9n}, {totalSalary:0n}, {rows:[...run.rows,{recipient:address,salary:0n,paid:0n}]}]) {
    expect(canPay({ ...run, ...change })).toBe(false)
  }
  const form = editForm(run)
  expect(form.original).not.toHaveProperty('budget')
  expect(prepareDraft(form, owner).rows).toEqual([{ recipient: other, salary: 10n }])
  expect(() => prepareDraft({ ...form, month: '2027-01' }, owner)).toThrow()
})

it('measures actual paid against total salary only, with BigInt-exact floor ratios', () => {
  // Salary 100, budget 200, paid 100 is 100% paid. The budget never scales the bar.
  expect(paymentProgress({ totalSalary: 100n, totalPaid: 100n })).toEqual({ state: 'paid', tenths: 1000, fill: 100, label: '100%', outstanding: 0n })
  expect(budgetCheck({ budget: 200n, totalSalary: 100n, valid: true })).toEqual({ kind: 'within', headroom: 100n })
  // Zero paid never fills.
  expect(paymentProgress({ totalSalary: 100n, totalPaid: 0n })).toEqual({ state: 'unpaid', tenths: 0, fill: 0, label: '0%', outstanding: 100n })
  // Partially paid, including the recorded 75 of 100 retry shape.
  expect(paymentProgress({ totalSalary: 100n, totalPaid: 75n })).toEqual({ state: 'partial', tenths: 750, fill: 75, label: '75%', outstanding: 25n })
  expect(paymentProgress({ totalSalary: 3n, totalPaid: 1n })).toMatchObject({ state: 'partial', fill: 33.3, label: '33.3%', outstanding: 2n })
  expect(paymentProgress({ totalSalary: 3n, totalPaid: 2n })).toMatchObject({ fill: 66.6, label: '66.6%' })
  // Small amounts: one base unit of 10,001 is visible as partial without claiming a whole tenth.
  expect(paymentProgress({ totalSalary: 10_001n, totalPaid: 1n })).toMatchObject({ state: 'partial', tenths: 0, fill: 0, label: '<0.1%' })
  expect(paymentProgress({ totalSalary: 1n, totalPaid: 1n }).state).toBe('paid')
  // A partial payment never rounds up to 100%.
  expect(paymentProgress({ totalSalary: 10_000n, totalPaid: 9_999n })).toMatchObject({ state: 'partial', fill: 99.9, label: '99.9%', outstanding: 1n })
  // Total 0: nothing to measure, nothing filled.
  expect(paymentProgress({ totalSalary: 0n, totalPaid: 0n })).toEqual({ state: 'empty', tenths: 0, fill: 0, label: '—', outstanding: 0n })
  // Over-paid guard: clamp the bar, flag it, never report negative outstanding.
  expect(paymentProgress({ totalSalary: 100n, totalPaid: 101n })).toEqual({ state: 'overpaid', tenths: 1000, fill: 100, label: '>100%', outstanding: 0n })
  expect(paymentProgress({ totalSalary: 0n, totalPaid: 5n }).state).toBe('overpaid')
  expect(paymentProgress({ totalSalary: 100n, totalPaid: -5n })).toMatchObject({ state: 'unpaid', fill: 0 })
  // uint128 totals stay exact.
  const max = 2n ** 64n - 1n
  expect(paymentProgress({ totalSalary: max, totalPaid: max / 2n }).fill).toBe(49.9)
  expect(paymentProgress({ totalSalary: max - 1n, totalPaid: (max - 1n) / 2n }).fill).toBe(50)
  expect(paymentProgress({ totalSalary: max, totalPaid: max - 1n })).toMatchObject({ fill: 99.9, outstanding: 1n })
  expect(paymentProgress({ totalSalary: max * 3n, totalPaid: max })).toMatchObject({ fill: 33.3, outstanding: max * 2n })
})

it('reports the encrypted budget check on its own: within, over, invalid and missing', () => {
  expect(budgetCheck({ budget: 99n, totalSalary: 100n, valid: false })).toEqual({ kind: 'over', excess: 1n })
  expect(budgetCheck({ budget: 100n, totalSalary: 50n, valid: false })).toEqual({ kind: 'invalid' })
  expect(budgetCheck({ budget: 0n, totalSalary: 0n, valid: true })).toEqual({ kind: 'within', headroom: 0n })
  expect(budgetCheck({ budget: 100n, totalSalary: 100n, valid: true })).toEqual({ kind: 'within', headroom: 0n })
  expect(budgetCheck({ budget: 120n, totalSalary: 100n, valid: true })).toEqual({ kind: 'within', headroom: 20n })
  expect(budgetCheck({ budget: undefined, totalSalary: 100n, valid: true })).toEqual({ kind: 'missing' })
  expect(budgetCheck({ budget: -1n, totalSalary: 100n })).toEqual({ kind: 'missing' })
  // Local draft values have no encrypted validity flag yet.
  expect(budgetCheck({ budget: 10n, totalSalary: 7n })).toEqual({ kind: 'within', headroom: 3n })
  const max = 2n ** 64n - 1n
  expect(budgetCheck({ budget: max, totalSalary: max * 3n, valid: false })).toEqual({ kind: 'over', excess: max * 2n })
  // The budget check and the paid ratio are independent: over budget with nothing paid is still 0%.
  expect(paymentProgress({ totalSalary: max * 3n, totalPaid: 0n }).fill).toBe(0)
})
