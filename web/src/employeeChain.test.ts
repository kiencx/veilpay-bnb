import { beforeEach, expect, it, vi } from 'vitest'
import { NotEntitledError } from '@zama-fhe/sdk'
import { numberToHex, zeroAddress, zeroHash, type EIP1193Provider } from 'viem'
import deployment from '../../deployments/97-batch.json'
import { createEmployeeClient, type Entry } from './employeeChain'
import { batchAddress, record } from './record'

const fake = vi.hoisted(() => ({
  readContract: vi.fn(), getBlockNumber: vi.fn(), getChainId: vi.fn(), getLogs: vi.fn(),
  verifyWallet: vi.fn(), decryptValues: vi.fn(), close: vi.fn(),
}))
vi.mock('viem', async load => ({ ...await load<typeof import('viem')>(), createPublicClient: () => fake }))
vi.mock('@zama-fhe/sdk', () => ({ NotEntitledError: class extends Error {} }))
vi.mock('./zama', () => ({
  createWalletContext: () => ({ verifyWallet: fake.verifyWallet, close: fake.close, sdk: { decryption: fake } }),
}))

const { employer, period, recipients: [account, coworker] } = record
const salary = numberToHex(1, { size: 32 })
const paid = numberToHex(2, { size: 32 })
const head = BigInt(deployment.startBlock) + 2345n
const entry: Entry = { employer, period, salary, paid, recipient: account, block: head }
const event = { address: batchAddress, args: { employer, period, recipient: account },
  blockNumber: record.block, transactionHash: deployment.transactions.settle }
const client = () => createEmployeeClient({ provider: {} as EIP1193Provider, account, active: () => true })

beforeEach(() => {
  vi.resetAllMocks()
  fake.getBlockNumber.mockResolvedValue(head)
  fake.getChainId.mockResolvedValue(97)
  fake.readContract.mockImplementation(({ functionName }) => {
    if (functionName === 'getRun') return [[account, coworker], true]
    if (functionName === 'getEntry') return { salary, paid }
    throw Error('Unexpected contract read')
  })
  fake.decryptValues.mockResolvedValue({ [salary]: 12345678n, [paid]: 12345677n })
})

it('only decrypts the two live handles of the connected recipient on the grouped contract', async () => {
  const session = client()
  expect(await session.load(employer, period)).toEqual(entry)
  expect(await session.decrypt(entry)).toEqual({ salary: 12345678n, paid: 12345677n, outstanding: 1n, block: head })
  expect(fake.decryptValues).toHaveBeenCalledExactlyOnceWith([salary, paid].map(encryptedValue =>
    ({ contractAddress: batchAddress, encryptedValue })))
  for (const [call] of fake.readContract.mock.calls) {
    expect(call.address).toBe(batchAddress)
    expect(call.blockNumber).toBe(head)
    expect(call.args).toEqual(call.functionName === 'getRun' ? [employer, period] : [employer, period, account])
  }
})

it('does not fetch entry handles for a missing, unrelated or editable roster', async () => {
  const session = client()
  fake.readContract.mockResolvedValueOnce([[], false]).mockResolvedValueOnce([[coworker], true])
    .mockResolvedValueOnce([[account], false])
  expect(await session.load(employer, period)).toBeNull()
  expect(await session.load(employer, period)).toBeNull()
  expect(await session.load(employer, period)).toBe('draft')
  expect(fake.readContract).toHaveBeenCalledTimes(3)
  expect(fake.decryptValues).not.toHaveBeenCalled()
})

it('rejects invalid lookups, wrong chains, forged entries and uninitialized ciphertext before asking for a permit', async () => {
  const session = client()
  await expect(session.load(account, period)).rejects.toThrow()
  await expect(session.load(employer, 202613)).rejects.toThrow()
  fake.getChainId.mockResolvedValueOnce(56)
  await expect(session.load(employer, period)).rejects.toThrow(/network/)
  expect(fake.readContract).not.toHaveBeenCalled()
  await expect(session.decrypt({ ...entry, recipient: coworker })).rejects.toThrow(/changed/)
  await expect(session.decrypt({ ...entry, salary: paid })).rejects.toThrow(/changed/)
  fake.readContract.mockResolvedValueOnce([[account], true]).mockResolvedValueOnce({ salary, paid: zeroHash })
  await expect(session.decrypt(entry)).rejects.toThrow(/Incomplete/)
  expect(fake.decryptValues).not.toHaveBeenCalled()
})

it('discards results when a payment or wallet changes while decryption is pending', async () => {
  const session = client()
  fake.decryptValues.mockImplementationOnce(async () => {
    fake.readContract.mockResolvedValueOnce([[account], true])
      .mockResolvedValueOnce({ salary, paid: numberToHex(3, { size: 32 }) })
    return { [salary]: 6n, [paid]: 5n }
  })
  await expect(session.decrypt(entry)).rejects.toThrow(/changed/)
  fake.decryptValues.mockImplementationOnce(async () => {
    fake.verifyWallet.mockRejectedValueOnce(Error('disconnected'))
    return { [salary]: 6n, [paid]: 5n }
  })
  await expect(session.decrypt(entry)).rejects.toThrow(/disconnected/)
})

it('distinguishes an explicit denial from a generic relayer error or malformed amounts', async () => {
  const session = client()
  fake.decryptValues.mockRejectedValueOnce(Object.create(NotEntitledError.prototype))
  await expect(session.decrypt(entry)).rejects.toThrow(/Access denied/)
  fake.decryptValues.mockImplementationOnce(async () => {
    fake.verifyWallet.mockRejectedValueOnce(Error('wallet changed'))
    throw Object.create(NotEntitledError.prototype)
  })
  await expect(session.decrypt(entry)).rejects.toThrow('wallet changed')
  fake.decryptValues.mockRejectedValueOnce(Error('timeout'))
  await expect(session.decrypt(entry)).rejects.toThrow('timeout')
  for (const [expected, actual] of [[1n, 2n], [2n ** 64n, 0n], [1n, -1n], [3n, undefined], [true, 0n]]) {
    fake.decryptValues.mockResolvedValueOnce({ [salary]: expected, [paid]: actual })
    await expect(session.decrypt(entry)).rejects.toThrow(/verify both/)
  }
})

it('uses bounded recipient-only EntryLocked pages with frozen head, zero boundary gaps, and direct jump to deployment', async () => {
  const session = client()
  const deepHead = BigInt(deployment.startBlock) + 5345n
  fake.getBlockNumber.mockResolvedValue(deepHead)
  fake.getLogs.mockResolvedValue([])
  const latest = await session.history('latest')
  expect(latest).toMatchObject({
    head: deepHead, from: deepHead - 2999n, to: deepHead, events: [], hasOlder: true, hasNewer: false,
  })
  // Advance live chain head and prove Older/Newer stay frozen to cursor.head without calling eth_blockNumber again
  const blockCallsAfterLatest = fake.getBlockNumber.mock.calls.length
  fake.getBlockNumber.mockResolvedValue(deepHead + 500n)
  const older = await session.history({ direction: 'older', before: latest.from, head: latest.head })
  expect(older).toMatchObject({
    head: deepHead, from: latest.from - 1000n, to: latest.from - 1n, hasOlder: true, hasNewer: true,
  })
  const newer = await session.history({ direction: 'newer', after: older.to, head: older.head })
  expect(newer).toMatchObject({
    head: deepHead, from: older.to + 1n, to: older.to + 1000n, hasOlder: true, hasNewer: true,
  })
  expect(fake.getBlockNumber).toHaveBeenCalledTimes(blockCallsAfterLatest)
  // Clamping at start (older) and frozen head (newer)
  const clampedOlder = await session.history({ direction: 'older', before: BigInt(deployment.startBlock) + 250n, head: deepHead })
  expect(clampedOlder).toMatchObject({
    head: deepHead, from: BigInt(deployment.startBlock), to: BigInt(deployment.startBlock) + 249n, hasOlder: false, hasNewer: true,
  })
  const clampedNewer = await session.history({ direction: 'newer', after: deepHead - 250n, head: deepHead })
  expect(clampedNewer).toMatchObject({
    head: deepHead, from: deepHead - 249n, to: deepHead, hasOlder: true, hasNewer: false,
  })
  fake.getLogs.mockResolvedValueOnce([event])
  const first = await session.history('first')
  expect(first).toMatchObject({
    head: deepHead + 500n, from: BigInt(deployment.startBlock), to: BigInt(deployment.startBlock) + 999n,
    hasOlder: false, hasNewer: true,
  })
  expect(first.events).toEqual([{ employer, period, block: record.block, hash: event.transactionHash }])
  // Single-block head === start for both latest and first
  fake.getBlockNumber.mockResolvedValue(BigInt(deployment.startBlock))
  expect(await session.history('latest')).toMatchObject({
    head: BigInt(deployment.startBlock), from: BigInt(deployment.startBlock), to: BigInt(deployment.startBlock),
    hasOlder: false, hasNewer: false,
  })
  expect(await session.history('first')).toMatchObject({
    head: BigInt(deployment.startBlock), from: BigInt(deployment.startBlock), to: BigInt(deployment.startBlock),
    hasOlder: false, hasNewer: false,
  })
  fake.getBlockNumber.mockResolvedValue(deepHead)
  for (const [call] of fake.getLogs.mock.calls) {
    expect(call).toMatchObject({ address: batchAddress, args: { recipient: account }, event: { name: 'EntryLocked' }, strict: true })
    expect(call.toBlock - call.fromBlock).toBeLessThan(1000n)
  }
  await expect(session.history({ direction: 'older', before: BigInt(deployment.startBlock), head: deepHead })).rejects.toThrow()
  await expect(session.history({ direction: 'older', before: deepHead + 1n, head: deepHead })).rejects.toThrow()
  await expect(session.history({ direction: 'newer', after: deepHead, head: deepHead })).rejects.toThrow()
  await expect(session.history({ direction: 'newer', after: BigInt(deployment.startBlock) - 1n, head: deepHead })).rejects.toThrow()
  for (const args of [
    { ...event.args, recipient: coworker },
    { ...event.args, employer: zeroAddress },
    { ...event.args, employer: account },
    { ...event.args, period: 0 },
    { ...event.args, period: 202613 },
  ]) {
    fake.getLogs.mockResolvedValueOnce([{ ...event, args }])
    await expect(session.history('first')).rejects.toThrow(/verify payroll history/)
  }
})

it('scans a full 1000-block window on latest (head = start + 1000k + 5, entry at head - 600), auto-backscans Claude QA case (149021008 -> 149019289), and handles errors or wallet changes mid-scan', async () => {
  const session = client()
  const boundaryHead = BigInt(deployment.startBlock) + 82005n
  const recentBlock = boundaryHead - 600n
  fake.getBlockNumber.mockResolvedValueOnce(boundaryHead)
  fake.getLogs.mockImplementationOnce(({ fromBlock, toBlock }) =>
    fromBlock <= recentBlock && toBlock >= recentBlock
      ? [{ ...event, blockNumber: recentBlock, args: { ...event.args, period: 202702 } }]
      : [],
  )
  const near = await session.history('latest')
  expect(near.to - near.from + 1n).toBe(1000n)
  expect(near.from).toBe(boundaryHead - 999n)
  expect(near.to).toBe(boundaryHead)
  expect(near.events).toEqual([{ employer, period: 202702, block: recentBlock, hash: event.transactionHash }])
  expect(fake.getLogs).toHaveBeenCalledTimes(1)

  // Exact Claude MetaMask QA case: head 149021008, EntryLocked 149019289 (1719 blocks behind head)
  const claudeHead = 149021008n
  const claudeEntry = 149019289n
  fake.getLogs.mockClear()
  fake.getBlockNumber.mockResolvedValueOnce(claudeHead)
  fake.getLogs.mockImplementation(({ fromBlock, toBlock }) =>
    fromBlock <= claudeEntry && toBlock >= claudeEntry
      ? [{ ...event, blockNumber: claudeEntry, args: { ...event.args, period: 202702 } }]
      : [],
  )
  const claude = await session.history('latest')
  expect(fake.getLogs).toHaveBeenCalledTimes(2)
  expect(claude.to).toBe(claudeHead)
  expect(claude.from).toBe(claudeHead - 1999n)
  expect(claude.hasOlder).toBe(true)
  expect(claude.hasNewer).toBe(false)
  expect(claude.events).toEqual([{ employer, period: 202702, block: claudeEntry, hash: event.transactionHash }])

  // Mid-backscan RPC failure must reject instead of returning an empty page
  fake.getLogs.mockReset()
  fake.getBlockNumber.mockResolvedValueOnce(claudeHead)
  fake.getLogs.mockResolvedValueOnce([]).mockRejectedValueOnce(Error('rpc limit'))
  await expect(session.history('latest')).rejects.toThrow('rpc limit')

  // Wallet change between auto-backscan pages must abort immediately without querying page 2
  fake.getLogs.mockReset()
  fake.getBlockNumber.mockResolvedValueOnce(claudeHead)
  fake.getLogs.mockImplementationOnce(async () => {
    fake.verifyWallet.mockRejectedValueOnce(Error('wallet changed'))
    return []
  })
  await expect(session.history('latest')).rejects.toThrow('wallet changed')
  expect(fake.getLogs).toHaveBeenCalledTimes(1)

  // AbortSignal cancellation mid-backscan must abort without querying page 2
  fake.getLogs.mockReset()
  fake.getBlockNumber.mockResolvedValueOnce(claudeHead)
  const controller = new AbortController()
  fake.getLogs.mockImplementationOnce(async () => {
    controller.abort()
    return []
  })
  await expect(session.history('latest', controller.signal)).rejects.toThrow('Aborted')
  expect(fake.getLogs).toHaveBeenCalledTimes(1)

  // Stop at deployment start when fewer than 3000 blocks exist since start
  fake.getLogs.mockReset()
  const shortHead = BigInt(deployment.startBlock) + 1200n
  fake.getBlockNumber.mockResolvedValueOnce(shortHead)
  fake.getLogs.mockResolvedValue([])
  const shortScan = await session.history('latest')
  expect(fake.getLogs).toHaveBeenCalledTimes(2)
  expect(shortScan).toMatchObject({
    head: shortHead, from: BigInt(deployment.startBlock), to: shortHead, hasOlder: false, hasNewer: false,
  })
})
