import { isAddressEqual, parseAbi, parseEventLogs, zeroHash, type TransactionReceipt } from 'viem'
import { chain, rpc, TOKEN, tokenAbi } from './transfer'
import { batchAddress, hashFor, record } from './record'

export const batchAbi = parseAbi([
  'event SettlementAttempted(address indexed employer, uint32 indexed period, address indexed recipient, bytes32 actual)',
  'function getRun(address employer, uint32 period) view returns (address[] recipients, bool settlementStarted)',
  'function getEncryptedSummary(address employer, uint32 period) view returns ((bytes32 budget, bytes32 totalSalary, bytes32 totalPaid, bytes32 budgetValid))',
])

type Receipt = Pick<TransactionReceipt, 'status' | 'to' | 'from' | 'transactionHash' | 'blockNumber' | 'gasUsed' | 'logs'>
export function readAttempt(receipt: Receipt, stage: 'settle' | 'retry') {
  const { status, from, to, transactionHash, blockNumber, gasUsed, logs } = receipt
  // Incomplete RPC receipts can have null gas or block fields at runtime.
  if (typeof gasUsed !== 'bigint' || gasUsed <= 0n || typeof blockNumber !== 'bigint' ||
      status !== 'success' || !to || !isAddressEqual(to, batchAddress) ||
      !isAddressEqual(from, record.employer) || transactionHash !== hashFor(stage) ||
      (stage === 'settle' ? blockNumber !== record.block : blockNumber <= record.block)) {
    throw Error('Unexpected payroll receipt')
  }
  const attempts = parseEventLogs({
    abi: batchAbi, eventName: 'SettlementAttempted',
    logs: logs.filter(log => isAddressEqual(log.address, batchAddress)),
  })
  const transfers = parseEventLogs({
    abi: tokenAbi, eventName: 'ConfidentialTransfer',
    logs: logs.filter(log => isAddressEqual(log.address, TOKEN)),
  })
  if (attempts.length !== record.recipients.length || attempts.length !== transfers.length) {
    throw Error('Incomplete payroll receipt')
  }
  const entries = attempts.map(({args}, index) => {
    const move = transfers[index].args
    const { employer, period, recipient, actual } = args
    if (employer !== record.employer || period !== record.period || recipient !== record.recipients[index] ||
        actual === zeroHash || move.from !== employer || move.to !== recipient || move.amount !== actual) {
      throw Error('Settlement and token events disagree')
    }
    return { recipient, handle: actual }
  })
  return { hash: transactionHash, block: blockNumber, gasUsed, entries }
}

export async function loadBatch() {
  if (await rpc.getChainId() !== chain.id) throw Error('Wrong public network')
  const contract = { address: batchAddress, abi: batchAbi, args: [record.employer, record.period] } as const
  const [first, second, [roster, locked], summary, treasury] = await Promise.all([
    rpc.getTransactionReceipt({ hash: hashFor('settle') }),
    rpc.getTransactionReceipt({ hash: hashFor('retry') }),
    rpc.readContract({ ...contract, functionName: 'getRun' }),
    rpc.readContract({ ...contract, functionName: 'getEncryptedSummary' }),
    rpc.readContract({
      address: TOKEN, abi: parseAbi(['function confidentialBalanceOf(address account) view returns (bytes32)']),
      functionName: 'confidentialBalanceOf', args: [record.employer],
    }),
  ])
  if (!locked || roster.length !== record.recipients.length ||
      roster.some((account, index) => account !== record.recipients[index]) ||
      Object.values(summary).includes(zeroHash)) throw Error('Unexpected payroll state')
  const settle = readAttempt(first, 'settle')
  const retry = readAttempt(second, 'retry')
  return { settle, retry, summary, treasury }
}

export type Batch = Awaited<ReturnType<typeof loadBatch>>
