import { describe, expect, it } from 'vitest'
import { toEventSelector, pad, zeroAddress, zeroHash, type TransactionReceipt } from 'viem'
import { formatAmount, parseAmount, recipientAddress, readTransfer, TOKEN, walletRole } from './transfer'

const sender = '0x1111111111111111111111111111111111111111'
const recipient = '0x2222222222222222222222222222222222222222'
const handle = ('0x' + 'ab'.repeat(32)) as `0x${string}`
type ReceiptLog = TransactionReceipt['logs'][number]
const log: ReceiptLog = {
  address: TOKEN, blockHash: zeroHash, blockNumber: 10n, data: '0x',
  logIndex: 0, transactionHash: zeroHash, transactionIndex: 0, removed: false,
  topics: [toEventSelector('ConfidentialTransfer(address,address,bytes32)'),pad(sender),pad(recipient),handle],
}
const receipt = {status:'success' as const, transactionHash: zeroHash, blockNumber: 10n, logs: [log]}

describe('six decimal ERC-7984 inputs', () => {
  it('uses exact units through uint64 max', () => {
    expect(parseAmount('0.000001')).toBe(1n)
    expect(parseAmount('18446744073709.551615')).toBe(2n**64n - 1n)
  })
  it('formats token amounts with at least two decimals while preserving full six-decimal precision', () => {
    expect(formatAmount(0n)).toBe('0.00')
    expect(formatAmount(1n)).toBe('0.000001')
    expect(formatAmount(10n)).toBe('0.00001')
    expect(formatAmount(100_000n)).toBe('0.10')
    expect(formatAmount(400_000n)).toBe('0.40')
    expect(formatAmount(1_000_000n)).toBe('1.00')
    expect(formatAmount(8_750_000n)).toBe('8.75')
    expect(formatAmount(12_345_678n)).toBe('12.345678')
    expect(formatAmount(2n ** 64n - 1n)).toBe('18446744073709.551615')
    for (const value of [1n, 10n, 400_000n, 1_000_000n, 8_750_000n, 12_345_678n, 2n ** 64n - 1n]) {
      expect(parseAmount(formatAmount(value))).toBe(value)
    }
  })
  it.each(['','0','-1','1e4','0.0000001','18446744073709.551616'])('rejects %s', input => {
    expect(() => parseAmount(input)).toThrow()
  })
  it.each([sender,zeroAddress,'0x123'])('rejects invalid destination %s', input => {
    expect(() => recipientAddress(input,sender)).toThrow()
  })
})
describe('public receipts', () => {
  it('decodes a transfer and identifies both parties', () => {
    const transfer = readTransfer(receipt)
    expect(transfer.handle).toBe(handle)
    expect(walletRole(transfer,sender)).toBe('Sender')
    expect(walletRole(transfer,recipient)).toBe('Recipient')
    expect(walletRole(transfer,TOKEN)).toBe('Observer')
  })
  it('rejects reverted, missing, foreign, incomplete, mismatched and ambiguous events', () => {
    expect(() => readTransfer({...receipt,status:'reverted'})).toThrow()
    for (const status of [null, undefined, 'unknown']) expect(() => readTransfer({...receipt,status:status as unknown as 'success'})).toThrow(/Incomplete/)
    expect(() => readTransfer({...receipt,blockNumber:0n})).toThrow(/Incomplete/)
    expect(() => readTransfer({...receipt,blockNumber:null as unknown as bigint})).toThrow(/Incomplete/)
    expect(() => readTransfer({...receipt,transactionHash:'0x1234' as `0x${string}`})).toThrow(/Incomplete/)
    expect(() => readTransfer(receipt, handle)).toThrow(/mismatched/)
    expect(readTransfer(receipt, zeroHash).hash).toBe(zeroHash)
    for (const logs of [[],[{...log,address:sender as typeof sender}],[log,log]]) {
      expect(() => readTransfer({...receipt,logs})).toThrow()
    }
  })
})
