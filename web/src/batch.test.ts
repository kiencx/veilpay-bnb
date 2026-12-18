import { describe, expect, it } from 'vitest'
import { numberToHex, pad, toEventSelector, zeroHash, type TransactionReceipt } from 'viem'
import { readAttempt } from './batch'
import { batchAddress, hashFor, record } from './record'
import { TOKEN } from './transfer'

const base = {
  transactionHash: hashFor('settle'), blockNumber: record.block, blockHash: zeroHash,
  transactionIndex: 0, removed: false,
}
const logs: TransactionReceipt['logs'] = []
for (const [i, recipient] of record.recipients.entries()) {
  const handle = numberToHex(i + 1, { size: 32 })
  logs.push({
    ...base, logIndex: i * 2, address: TOKEN, data: '0x',
    topics: [toEventSelector('ConfidentialTransfer(address,address,bytes32)'), pad(record.employer), pad(recipient), handle],
  }, {
    ...base, logIndex: i * 2 + 1, address: batchAddress, data: handle,
    topics: [toEventSelector('SettlementAttempted(address,uint32,address,bytes32)'), pad(record.employer),
      numberToHex(record.period, { size: 32 }), pad(recipient)],
  })
}
const receipt = { ...base, status: 'success' as const, from: record.employer, to: batchAddress, gasUsed: 10n, logs }

describe('recorded run receipts', () => {
  it('pairs each attempt with the matching token event', () => {
    const result = readAttempt(receipt, 'settle')
    expect(result.entries.map(entry => entry.recipient)).toEqual(record.recipients)
    expect(result.entries[2].handle).toEqual(logs[5].data)
  })
  it('rejects a mismatched receipt identity or unsuccessful status', () => {
    expect(() => readAttempt(receipt, 'retry')).toThrow()
    expect(() => readAttempt({ ...receipt, gasUsed: 0n }, 'settle')).toThrow()
    expect(() => readAttempt({ ...receipt, status: 'reverted' }, 'settle')).toThrow()
    expect(() => readAttempt({ ...receipt, from: TOKEN }, 'settle')).toThrow()
    expect(() => readAttempt({ ...receipt, to: TOKEN }, 'settle')).toThrow()
    expect(() => readAttempt({ ...receipt, blockNumber: record.block + 1n }, 'settle')).toThrow()
  })
  it('rejects partial, foreign or inconsistent logs', () => {
    for (const events of [
      logs.slice(1), [...logs, logs[0]], [{ ...logs[0], address: batchAddress }, ...logs.slice(1)],
      [logs[0], { ...logs[1], data: zeroHash }, ...logs.slice(2)],
      [logs[0], { ...logs[1], data: logs[3].data }, ...logs.slice(2)],
      [logs[2], logs[3], logs[0], logs[1], ...logs.slice(4)],
    ]) expect(() => readAttempt({ ...receipt, logs: events }, 'settle')).toThrow()
  })
})
