import { NotEntitledError } from '@zama-fhe/sdk'
import { createPublicClient, http, isAddressEqual, isHash, parseAbi, parseAbiItem, zeroAddress, zeroHash, type Address, type Hash } from 'viem'
import deployment from '../../deployments/97-batch.json'
import { batchAbi } from './batch'
import { batchAddress } from './record'
import { chain, recipientAddress, rpc, UserError } from './transfer'
import type { Connection } from './wallet'
import { createWalletContext } from './zama'

const indexer = createPublicClient({ chain, transport: http('https://bsc-testnet-rpc.publicnode.com') })
const locked = parseAbiItem('event EntryLocked(address indexed employer, uint32 indexed period, address indexed recipient)')
const entryAbi = parseAbi([
  'function getEntry(address employer,uint32 period,address recipient) view returns ((bytes32 salary,bytes32 paid))',
])
const start = BigInt(deployment.startBlock)
const pageSize = 1000n
const maxLatestPages = 3

export type Entry = { employer: Address, period: number, recipient: Address, block: bigint, salary: Hash, paid: Hash }
export type Cursor =
  | 'latest'
  | 'first'
  | { direction: 'older', before: bigint, head: bigint }
  | { direction: 'newer', after: bigint, head: bigint }
export type EmployeeClient = ReturnType<typeof createEmployeeClient>
export type EntryHistory = Awaited<ReturnType<EmployeeClient['history']>>
export type Amounts = Awaited<ReturnType<EmployeeClient['decrypt']>>

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new UserError(message)
}
function validPeriod(period: number) {
  return Number.isInteger(period) && period >= 100001 && period <= 999912 &&
    period % 100 >= 1 && period % 100 <= 12
}

export function createEmployeeClient({ provider, account, active }: Connection) {
  const { verifyWallet, sdk, close } = createWalletContext(provider, account, active)

  async function load(address: string, period: number): Promise<Entry | 'draft' | null> {
    const employer = recipientAddress(address, account)
    check(validPeriod(period), 'Choose a valid payroll month.')
    await verifyWallet()
    const [id, block] = await Promise.all([rpc.getChainId(), rpc.getBlockNumber({ cacheTime: 0 })])
    check(id === chain.id && block >= start, 'Check your network and reload this month.')
    const params = { address: batchAddress, blockNumber: block }
    const [recipients, started] = await rpc.readContract({
      ...params, abi: batchAbi, functionName: 'getRun', args: [employer, period],
    })
    if (!recipients.some(recipient => isAddressEqual(recipient, account))) return null
    if (!started) return 'draft'
    // Never read the employer's summary or another employee's entry.
    const { salary, paid } = await rpc.readContract({
      ...params, abi: entryAbi, functionName: 'getEntry', args: [employer, period, account],
    })
    check(isHash(salary) && isHash(paid) && salary !== zeroHash && paid !== zeroHash && salary !== paid,
      'Incomplete encrypted amounts. Reload this month.')
    await verifyWallet()
    return { employer, recipient: account, block, period, salary, paid }
  }

  async function recheck(entry: Entry) {
    const latest = await load(entry.employer, entry.period)
    check(latest && latest !== 'draft' && latest.block >= entry.block && latest.recipient === entry.recipient &&
      latest.salary === entry.salary && latest.paid === entry.paid, 'Payroll changed. Reload this month and decrypt again.')
    return latest
  }

  async function readWindow(from: bigint, to: bigint, signal?: AbortSignal) {
    if (signal?.aborted) throw Error('Aborted')
    await verifyWallet()
    if (signal?.aborted) throw Error('Aborted')
    const logs = await indexer.getLogs({
      address: batchAddress, event: locked, args: { recipient: account }, fromBlock: from, toBlock: to, strict: true,
    })
    await verifyWallet()
    if (signal?.aborted) throw Error('Aborted')
    return logs.map(({ address, args, blockNumber, transactionHash, removed }) => {
      check(!removed && isAddressEqual(address, batchAddress) && isAddressEqual(args.recipient, account) &&
        !isAddressEqual(args.employer, zeroAddress) && !isAddressEqual(args.employer, account) &&
        validPeriod(args.period) && isHash(transactionHash) && typeof blockNumber === 'bigint' &&
        blockNumber >= from && blockNumber <= to,
      'Couldn’t verify payroll history. Try a direct lookup.')
      return { employer: args.employer, period: args.period, block: blockNumber, hash: transactionHash }
    }).reverse()
  }

  return {
    close, load, recheck,
    async decrypt(entry: Entry) {
      const current = await recheck(entry)
      // Use the two handles from the fresh, wallet-bound read, never caller-supplied handles.
      const inputs = [current.salary, current.paid].map(encryptedValue => ({ contractAddress: batchAddress, encryptedValue }))
      const values = await sdk.decryption.decryptValues(inputs).catch(async error => {
        await verifyWallet()
        if (error instanceof NotEntitledError) throw new UserError('Access denied. Check your recipient wallet or retry after finality.')
        throw error
      })
      const salary = values[current.salary]
      const paid = values[current.paid]
      check(typeof salary === 'bigint' && typeof paid === 'bigint' && salary < 2n ** 64n && paid >= 0n && paid <= salary,
        'Couldn’t verify both amounts. Reload and try again.')
      const { block } = await recheck(current)
      return { salary, paid, outstanding: salary - paid, block }
    },
    async history(cursor: Cursor, signal?: AbortSignal) {
      if (signal?.aborted) throw Error('Aborted')
      await verifyWallet()
      if (signal?.aborted) throw Error('Aborted')
      check(await indexer.getChainId() === chain.id, 'Unexpected history network.')
      if (signal?.aborted) throw Error('Aborted')
      // Freeze head while paging in either direction so Older/Newer never skip or repeat boundary blocks.
      const head = typeof cursor === 'object' ? cursor.head : await indexer.getBlockNumber({ cacheTime: 0 })
      check(head >= start, 'Refresh payroll history.')
      if (cursor === 'latest') {
        let to = head
        let from = head
        let events: Awaited<ReturnType<typeof readWindow>> = []
        for (let step = 0; step < maxLatestPages; step++) {
          from = to >= start + pageSize - 1n ? to - pageSize + 1n : start
          events = await readWindow(from, to, signal)
          if (events.length || from === start) break
          to = from - 1n
        }
        await verifyWallet()
        if (signal?.aborted) throw Error('Aborted')
        return { head, from, to: head, events, hasOlder: from > start, hasNewer: false }
      }
      let from: bigint
      let to: bigint
      if (cursor === 'first') {
        from = start
        to = start + pageSize - 1n < head ? start + pageSize - 1n : head
      } else if (cursor.direction === 'older') {
        check(cursor.before > start && cursor.before <= head, 'Refresh payroll history.')
        to = cursor.before - 1n
        from = to >= start + pageSize - 1n ? to - pageSize + 1n : start
      } else {
        check(cursor.after >= start && cursor.after < head, 'Refresh payroll history.')
        from = cursor.after + 1n
        to = from + pageSize - 1n < head ? from + pageSize - 1n : head
      }
      const events = await readWindow(from, to, signal)
      await verifyWallet()
      if (signal?.aborted) throw Error('Aborted')
      return { head, from, to, events, hasOlder: from > start, hasNewer: to < head }
    },
  }
}
