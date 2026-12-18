import { beforeEach, expect, it, vi } from 'vitest'
import { decodeFunctionData, encodeAbiParameters, pad, parseAbi, toEventSelector, zeroHash, type Address, type EIP1193Provider, type Hash } from 'viem'
import deployment from '../../deployments/97-batch.json'
import { createPayrollClient, validateDraft } from './payrollChain'
import { formatOperatorStatus, MAX_OPERATOR_UNTIL } from './payrollForm'
import { batchAddress, record, underlyingAddress } from './record'
import { TOKEN } from './transfer'
import { formatBnb } from './treasury'

const startBlock = BigInt(deployment.startBlock)
const fake = vi.hoisted(()=>({
  isolatedActive: () => true as boolean, getTransactionReceipt:vi.fn(),verifyWallet:vi.fn(), decryptValues:vi.fn(), sendTransaction:vi.fn(),
  readContract:vi.fn(), estimateGas:vi.fn(), getCode:vi.fn(), encrypt:vi.fn(),
  getChainId:vi.fn(), getBlockNumber:vi.fn(), getBalance:vi.fn(), getLogs:vi.fn(),
  NotEntitledError: class extends Error {},
}))
vi.mock('viem', async load => ({
  ...await load<typeof import('viem')>(),
  createPublicClient: () => fake,
}))
vi.mock('@zama-fhe/sdk',()=>({NotEntitledError: fake.NotEntitledError}))
vi.mock('./zama',()=>({
  createWalletContext:(_p:unknown,_a:unknown,active:()=>boolean)=>{ fake.isolatedActive = active; return {
    verifyWallet:fake.verifyWallet, sdk:{decryption:{decryptValues:fake.decryptValues},encrypt:fake.encrypt},
    dispatch:(tx:unknown,before:()=>void)=>{ before(); return fake.sendTransaction(tx) }, close:vi.fn(),
  }},
}))
vi.mock('./transfer',async (load)=>{
  const original = await load<typeof import('./transfer')>()
  return {...original, rpc:{...fake,getBlock:async()=>({timestamp:1000n})}}
})
vi.mock('../../deployments/97-batch.json',async load=>{
  const {default:dep}=await load<{default:typeof import('../../deployments/97-batch.json')}>()
  const {keccak256}=await import('viem')
  return {default:{...dep,runtimeHash:keccak256('0x1234')}}
})
const {employer,period,recipients:[a,b]}=record
const rows=[{recipient:a,salary:2n},{recipient:b,salary:3n}]
const draft={period,rows,budget:5n}
const provider={} as EIP1193Provider
function h(n:number):Hash {return `0x${n.toString(16).padStart(64,'0')}`}
let paidHandle:Hash
beforeEach(()=>{
  vi.resetAllMocks()
  paidHandle=h(6)
  fake.getCode.mockResolvedValue('0x1234')
  fake.getChainId.mockResolvedValue(97)
  fake.getBlockNumber.mockResolvedValue(startBlock + 50n)
  fake.getBalance.mockResolvedValue(99646014200000000n)
  fake.estimateGas.mockResolvedValue(100000n)
  fake.sendTransaction.mockResolvedValue(h(10))
  fake.readContract.mockImplementation(({functionName,args,address})=>{
    if(functionName==='getRun') return [[a,b],false]
    if(functionName==='isOperator')return true
    if(functionName==='balanceOf' && address===underlyingAddress) return 10_000_000n
    if(functionName==='confidentialBalanceOf' && address===TOKEN) return h(99)
    if(functionName==='getEncryptedSummary')return {budget:h(1),totalSalary:h(2),totalPaid:h(3),budgetValid:h(4)}
    if(functionName==='getEntry')return args[2]===a?{salary:h(5),paid:paidHandle}:{salary:h(7),paid:h(8)}
    throw Error('Unexpected read')
  })
  fake.decryptValues.mockResolvedValue({[h(1)]:5n,[h(2)]:5n,[h(3)]:2n,[h(4)]:true,[h(5)]:2n,[h(6)]:2n,[h(7)]:3n,[h(8)]:0n})
})
it('checks period, aggregate uint64 limit, duplicates and reserved addresses',()=>{
  validateDraft(employer,draft)
  expect(()=>validateDraft(employer,{...draft,period:202613})).toThrow()
  expect(()=>validateDraft(employer,{...draft,rows:[rows[0],{recipient:b,salary:2n**64n-1n}]})).toThrow()
  for(const recipient of [a,employer,TOKEN,batchAddress] as const) {
    expect(()=>validateDraft(employer,{...draft,rows:[rows[0],{recipient,salary:1n}]})).toThrow()
  }
})
it('binds a fresh proof to the grouped contract and submits no plaintext amounts',async()=>{
  const client=createPayrollClient(provider,employer)
  fake.readContract.mockResolvedValueOnce([[],false])
  fake.encrypt.mockResolvedValue({encryptedValues:[h(1),h(2),h(3)],inputProof:'0xab'})
  const before=vi.fn()
  await client.send({kind:'create',draft},before)
  expect(fake.encrypt).toHaveBeenCalledWith({userAddress:employer,contractAddress:batchAddress,values:[2n,3n,5n].map(value=>({type:'euint64',value}))})
  const {to,data}=fake.sendTransaction.mock.calls[0][0]
  expect(before).toHaveBeenCalledOnce()
  expect(to).toBe(batchAddress)
  expect(decodeFunctionData({abi:parseAbi(['function createRun(uint32,address[],bytes32[],bytes32,bytes)']),data}).args)
    .toEqual([period,[a,b],[h(1),h(2)],h(3),'0xab'])
})
it('rejects a stale roster, ciphertext changes and repeated paid rows',async()=>{
  const client=createPayrollClient(provider,employer)
  const run=await client.decrypt((await client.load(period))!)
  const settle=(recipients:Address[])=>client.send({kind:'settle',run,recipients},vi.fn())
  await expect(settle([a])).rejects.toThrow(/unpaid/)
  await expect(settle([b,b])).rejects.toThrow(/unpaid/)
  paidHandle=h(12)
  await expect(settle([b])).rejects.toThrow(/changed/)
  expect(fake.sendTransaction).not.toHaveBeenCalled()
})
it('fails closed for inconsistent private totals',async()=>{
  const client=createPayrollClient(provider,employer)
  fake.decryptValues.mockResolvedValueOnce({[h(1)]:5n,[h(2)]:5n,[h(3)]:1n,[h(4)]:true,[h(5)]:2n,[h(6)]:2n,[h(7)]:3n,[h(8)]:0n})
  await expect(client.decrypt((await client.load(period))!)).rejects.toThrow(/Inconsistent/)
  // Reject negative paid / out-of-range uint64 decrypted values
  fake.decryptValues.mockResolvedValueOnce({[h(1)]:10n,[h(2)]:5n,[h(3)]:-2n,[h(4)]:true,[h(5)]:2n,[h(6)]:-2n,[h(7)]:3n,[h(8)]:0n})
  await expect(client.decrypt((await client.load(period))!)).rejects.toThrow(/verify every amount/)
  fake.decryptValues.mockResolvedValueOnce({[h(1)]:2n**64n,[h(2)]:5n,[h(3)]:2n,[h(4)]:true,[h(5)]:2n,[h(6)]:2n,[h(7)]:3n,[h(8)]:0n})
  await expect(client.decrypt((await client.load(period))!)).rejects.toThrow(/verify every amount/)
  // Reject aliased handles (e.g., paid === salary)
  paidHandle = h(5)
  await expect(client.load(period)).rejects.toThrow(/Incomplete payroll state/)
})

it('validates untrusted PublicNode history logs and enforces wallet verification', async () => {
  const client = createPayrollClient(provider, employer)
  const from = startBlock
  const to = startBlock + 999n
  const validLog = {
    address: batchAddress,
    args: { employer, period },
    blockNumber: startBlock + 10n,
    transactionHash: h(42),
    removed: false,
  }
  await expect(client.history(startBlock - 1n, to)).rejects.toThrow(/1,000 blocks/)
  fake.getLogs.mockResolvedValueOnce([validLog])
  expect(await client.history(from, to)).toEqual([{ period, hash: h(42), block: startBlock + 10n }])
  expect(fake.verifyWallet).toHaveBeenCalledTimes(2)

  for (const bad of [
    { ...validLog, removed: true },
    { ...validLog, address: TOKEN },
    { ...validLog, args: { employer: a, period } },
    { ...validLog, args: { employer, period: 202613 } },
    { ...validLog, transactionHash: '0x1234' },
    { ...validLog, blockNumber: to + 1n },
  ]) {
    fake.getLogs.mockResolvedValueOnce([bad])
    await expect(client.history(from, to)).rejects.toThrow()
  }
})
it('only grants ten minutes and still permits revoke when the batch code changes',async()=>{
  const client=createPayrollClient(provider,employer)
  await client.send({kind:'grant'},vi.fn())
  fake.getCode.mockResolvedValue(undefined)
  await expect(client.send({kind:'grant'},vi.fn())).rejects.toThrow(/deployment/)
  await client.send({kind:'revoke'},vi.fn())
  for(const [i,expiry] of [1600,0].entries()){
    const {to,data}=fake.sendTransaction.mock.calls[i][0]
    expect(to).toBe(TOKEN)
    expect(decodeFunctionData({abi:parseAbi(['function setOperator(address,uint48)']),data}).args).toEqual([batchAddress,expiry])
  }
})
it('keeps unrelated or malformed receipts unresolved', async()=>{
  const client=createPayrollClient(provider,employer)
  const receipt={transactionHash:h(17),from:employer,to:batchAddress,status:'success',blockNumber:21n}
  for(const wrong of [{transactionHash:h(19)},{status:'unknown'},{blockNumber:null},{from:a},{to:b}]){
    fake.getTransactionReceipt.mockResolvedValueOnce({...receipt,...wrong})
    await expect(client.receipt(h(17))).rejects.toThrow()
  }
  fake.getTransactionReceipt.mockResolvedValueOnce(receipt)
  expect(await client.receipt(h(17))).toBe('success')
  const run = (await client.load(period))!
  fake.getBlockNumber.mockResolvedValueOnce(20n)
  await expect(client.load(period)).rejects.toThrow(/behind/)
  fake.getBlockNumber.mockResolvedValueOnce(20n)
  await expect(client.decrypt(run)).rejects.toThrow(/behind/)
  fake.getBlockNumber.mockResolvedValueOnce(21n)
  expect((await client.load(period))?.block).toBe(21n)
  expect((await client.decrypt(run)).block).toBe(startBlock + 50n)
})
it('drops decrypted results after close during the final snapshot',async()=>{
  const client=createPayrollClient(provider,employer)
  const run=(await client.load(period))!
  fake.decryptValues.mockImplementationOnce(async()=>{
    fake.readContract.mockImplementationOnce(()=>{
      client.close()
      fake.verifyWallet.mockRejectedValue(new Error('closed'))
      return [[a,b],false]
    })
    return {[h(1)]:5n,[h(2)]:5n,[h(3)]:2n,[h(4)]:true,[h(5)]:2n,[h(6)]:2n,[h(7)]:3n,[h(8)]:0n}
  })
  await expect(client.decrypt(run)).rejects.toThrow('closed')
})

it('reads pinned treasury balances on chain 97 and decrypts only the verified cUSDCMock handle', async () => {
  const client = createPayrollClient(provider, employer)
  const snap = await client.treasury()
  expect(snap).toEqual({ block: startBlock + 50n, bnb: 99646014200000000n, usdc: 10_000_000n, handle: h(99) })
  expect(fake.getBalance).toHaveBeenCalledWith({ address: employer, blockNumber: startBlock + 50n })
  expect(fake.readContract).toHaveBeenCalledWith(expect.objectContaining({
    address: underlyingAddress, functionName: 'balanceOf', args: [employer], blockNumber: startBlock + 50n,
  }))
  expect(fake.readContract).toHaveBeenCalledWith(expect.objectContaining({
    address: TOKEN, functionName: 'confidentialBalanceOf', args: [employer], blockNumber: startBlock + 50n,
  }))
  fake.decryptValues.mockResolvedValueOnce({ [h(99)]: 8_500_000n })
  expect(await client.decryptBalance(snap)).toEqual({
    balance: 8_500_000n, block: startBlock + 50n, bnb: 99646014200000000n, usdc: 10_000_000n, handle: h(99),
  })
  expect(fake.decryptValues).toHaveBeenCalledExactlyOnceWith([{ contractAddress: TOKEN, encryptedValue: h(99) }])

  // Public balances advancing during decryption are returned alongside the newer block
  fake.decryptValues.mockImplementationOnce(async () => {
    fake.getBlockNumber.mockResolvedValueOnce(startBlock + 55n)
    fake.getBalance.mockResolvedValueOnce(150_000_000_000_000_000n)
    fake.readContract.mockImplementation(({ functionName, address }) => {
      if (functionName === 'balanceOf' && address === underlyingAddress) return 25_000_000n
      if (functionName === 'confidentialBalanceOf' && address === TOKEN) return h(99)
      throw Error('Unexpected read')
    })
    return { [h(99)]: 8_500_000n }
  })
  expect(await client.decryptBalance(snap)).toEqual({
    balance: 8_500_000n, block: startBlock + 55n, bnb: 150_000_000_000_000_000n, usdc: 25_000_000n, handle: h(99),
  })
})

it('rejects wrong network, uninitialized handle, changed balance, ACL denial and invalid decrypted values on treasury', async () => {
  const client = createPayrollClient(provider, employer)
  fake.getChainId.mockResolvedValueOnce(56)
  await expect(client.treasury()).rejects.toThrow(/network/)
  fake.getBlockNumber.mockResolvedValueOnce(startBlock - 1n)
  await expect(client.treasury()).rejects.toThrow(/network/)

  await expect(client.decryptBalance({ block: startBlock + 50n, handle: zeroHash })).rejects.toThrow(/No confidential balance/)
  await expect(client.decryptBalance({ block: startBlock + 50n, handle: h(77) })).rejects.toThrow(/changed/)
  expect(fake.decryptValues).not.toHaveBeenCalled()

  fake.decryptValues.mockRejectedValueOnce(Object.create(fake.NotEntitledError.prototype))
  await expect(client.decryptBalance({ block: startBlock + 50n, handle: h(99) })).rejects.toThrow(/Access denied/)
  fake.decryptValues.mockImplementationOnce(async () => {
    fake.verifyWallet.mockRejectedValueOnce(Error('wallet changed'))
    throw Object.create(fake.NotEntitledError.prototype)
  })
  await expect(client.decryptBalance({ block: startBlock + 50n, handle: h(99) })).rejects.toThrow('wallet changed')

  fake.decryptValues.mockRejectedValueOnce(Error('relayer timeout'))
  await expect(client.decryptBalance({ block: startBlock + 50n, handle: h(99) })).rejects.toThrow('relayer timeout')

  for (const invalid of [-1n, 2n ** 64n, undefined, true]) {
    fake.decryptValues.mockResolvedValueOnce({ [h(99)]: invalid })
    await expect(client.decryptBalance({ block: startBlock + 50n, handle: h(99) })).rejects.toThrow(/verify your confidential balance/)
  }

  // Handle mutates mid-decryption -> discarded
  fake.decryptValues.mockImplementationOnce(async () => {
    fake.readContract.mockImplementation(({ functionName, address }) => {
      if (functionName === 'balanceOf' && address === underlyingAddress) return 10_000_000n
      if (functionName === 'confidentialBalanceOf' && address === TOKEN) return h(100)
      throw Error('Unexpected read')
    })
    return { [h(99)]: 8_500_000n }
  })
  await expect(client.decryptBalance({ block: startBlock + 50n, handle: h(99) })).rejects.toThrow(/changed while decrypting/)
})

it('formats tBNB without rounding dust to zero', () => {
  expect(formatBnb(0n)).toBe('0')
  expect(formatBnb(1n)).toBe('< 0.000001')
  expect(formatBnb(999_999_999_999n)).toBe('< 0.000001')
  expect(formatBnb(1_000_000_000_000n)).toBe('0.000001')
  expect(formatBnb(99_646_014_200_000_000n)).toBe('0.099646')
  expect(formatBnb(1_250_000_000_000_000_000n)).toBe('1.25')
  expect(formatBnb(2_000_000_000_000_000_000n)).toBe('2')
})

it('blocks a delayed treasury permit after closing the employer session', async () => {
  const client = createPayrollClient(provider, employer, () => true)
  const snap = await client.treasury()
  fake.decryptValues.mockImplementationOnce(async () => {
    expect(fake.isolatedActive()).toBe(true)
    client.close()
    if (fake.isolatedActive()) throw Error('stale wallet access')
    throw Error('closed')
  })
  await expect(client.decryptBalance(snap)).rejects.toThrow('closed')
})

function makeLog(holder: Address, op: Address, until: number, address: Address = TOKEN, removed = false) {
  return {
    address,
    topics: [toEventSelector('OperatorSet(address,address,uint48)'), pad(holder), pad(op)],
    data: encodeAbiParameters([{ type: 'uint48' }], [until]),
    removed,
  }
}

it('keeps the last grant receipt in this tab separate from a fresh access check after an external renewal', async () => {
  const client = createPayrollClient(provider, employer)
  const grantUntil = Date.UTC(2026, 11, 17, 10, 10) / 1000
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(20), from: employer, to: TOKEN, status: 'success', blockNumber: 30n,
    logs: [makeLog(employer, batchAddress, grantUntil)],
  })
  await client.receipt(h(20))

  // The wallet revoked and regranted until 10:16 elsewhere. isOperator only returns a boolean.
  for (const now of [grantUntil - 60, grantUntil, grantUntil + 60]) {
    const active = await client.operator()
    expect(active).toBe(true)
    for (const scope of ['payroll', 'treasury'] as const) {
      const status = formatOperatorStatus(active, client.operatorUntil?.(), now, scope)
      expect(status).toContain('at last check.')
      expect(status).toContain('The last grant receipt seen in this tab listed an expiry of 10:10 UTC.')
      expect(status).toContain('The current expiry is unknown.')
      expect(status.includes('That time has passed on this device.')).toBe(now >= grantUntil)
      expect(status).not.toMatch(/Active[^.]*until|10:16/)
    }
  }
  expect(fake.readContract).toHaveBeenCalledTimes(3)
  expect(fake.readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: 'isOperator', args: [employer, batchAddress] }))

  const run = await client.decrypt((await client.load(period))!)
  fake.readContract.mockResolvedValueOnce(false)
  await expect(client.send({ kind: 'settle', run, recipients: [b] }, vi.fn())).rejects.toThrow(/Operator access expired/)
  expect(fake.sendTransaction).not.toHaveBeenCalled()
  expect(client.operatorUntil?.()).toBeUndefined()
})

it('parses verified OperatorSet expiry from cUSDCMock receipts and ignores unrelated/reverted/removed/out-of-range logs', async () => {
  let walletActive = true
  const client = createPayrollClient(provider, employer, () => walletActive)
  const grantUntil = 1797518820 // 2026-12-17T14:47:00Z
  expect(client.operatorUntil?.()).toBeUndefined()

  // Unrelated holder/operator/contract, removed log on fresh client, and reverted tx are ignored
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(21), from: employer, to: TOKEN, status: 'success', blockNumber: 30n,
    logs: [
      makeLog(a, batchAddress, grantUntil),
      makeLog(employer, a, grantUntil),
      makeLog(employer, batchAddress, grantUntil, batchAddress),
    ],
  })
  expect(await client.receipt(h(21))).toBe('success')
  expect(client.operatorUntil?.()).toBeUndefined()

  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(211), from: employer, to: TOKEN, status: 'success', blockNumber: 30n,
    logs: [makeLog(employer, batchAddress, grantUntil, TOKEN, true)],
  })
  expect(await client.receipt(h(211))).toBe('success')
  expect(client.operatorUntil?.()).toBeUndefined()

  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(212), from: employer, to: TOKEN, status: 'reverted', blockNumber: 30n,
    logs: [makeLog(employer, batchAddress, grantUntil)],
  })
  expect(await client.receipt(h(212))).toBe('reverted')
  expect(client.operatorUntil?.()).toBeUndefined()

  // Matching OperatorSet log records verified expiry
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(22), from: employer, to: TOKEN, status: 'success', blockNumber: 31n,
    logs: [makeLog(employer, batchAddress, grantUntil)],
  })
  expect(await client.receipt(h(22))).toBe('success')
  expect(client.operatorUntil?.()).toBe(grantUntil)
  expect(formatOperatorStatus(true, undefined, grantUntil, 'payroll')).toBe('Active for the payroll contract at last check. Revoke access when you finish.')

  // Boundary & extreme uint48 values never crash or corrupt formatting
  expect(formatOperatorStatus(true, MAX_OPERATOR_UNTIL, grantUntil, 'payroll')).toContain('listed an expiry of 23:59 UTC.')
  for (const outOfRange of [MAX_OPERATOR_UNTIL + 1, 2 ** 48 - 1]) {
    expect(formatOperatorStatus(true, outOfRange, grantUntil, 'payroll')).toBe('Active for the payroll contract at last check. Revoke access when you finish.')
    expect(formatOperatorStatus(true, outOfRange, grantUntil, 'treasury')).toBe('Active for VeilPayrollBatch at last check. Revoke access once settlement finishes.')
  }

  // Confirmed TOKEN receipts with removed, empty, malformed, or out-of-range uint48 logs fail closed and clear stale expiry
  const failClosedLogs: unknown[][] = [
    [makeLog(employer, batchAddress, grantUntil, TOKEN, true)],
    [],
    [{ ...makeLog(employer, batchAddress, grantUntil), data: '0x1234' }],
    [makeLog(employer, batchAddress, 2 ** 48 - 1)],
    [makeLog(employer, batchAddress, MAX_OPERATOR_UNTIL + 1)],
  ]
  for (const [index, logs] of failClosedLogs.entries()) {
    fake.getTransactionReceipt.mockResolvedValueOnce({
      transactionHash: h(220 + index), from: employer, to: TOKEN, status: 'success', blockNumber: 31n,
      logs: [makeLog(employer, batchAddress, grantUntil)],
    })
    await client.receipt(h(220 + index))
    expect(client.operatorUntil?.()).toBe(grantUntil)

    fake.getTransactionReceipt.mockResolvedValueOnce({
      transactionHash: h(230 + index), from: employer, to: TOKEN, status: 'success', blockNumber: 32n,
      logs,
    })
    expect(await client.receipt(h(230 + index))).toBe('success')
    expect(client.operatorUntil?.()).toBeUndefined()
  }

  // Revoke log (until = 0) clears expiry
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(229), from: employer, to: TOKEN, status: 'success', blockNumber: 32n,
    logs: [makeLog(employer, batchAddress, grantUntil)],
  })
  await client.receipt(h(229))
  expect(client.operatorUntil?.()).toBe(grantUntil)
  fake.getBlockNumber.mockResolvedValueOnce(32n)
  const beforeRevoke = (await client.load(period))!
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(23), from: employer, to: TOKEN, status: 'success', blockNumber: 33n,
    logs: [makeLog(employer, batchAddress, 0)],
  })
  expect(await client.receipt(h(23))).toBe('success')
  // A payroll read following the token revoke must not precede its receipt.
  fake.getBlockNumber.mockResolvedValueOnce(32n)
  await expect(client.load(period)).rejects.toThrow(/behind/)
  fake.getBlockNumber.mockResolvedValueOnce(32n)
  await expect(client.decrypt(beforeRevoke)).rejects.toThrow(/behind/)
  fake.getBlockNumber.mockResolvedValueOnce(33n)
  expect((await client.load(period))?.block).toBe(33n)
  fake.getBlockNumber.mockResolvedValueOnce(33n)
  expect((await client.decrypt(beforeRevoke)).block).toBe(33n)
  expect(client.operatorUntil?.()).toBeUndefined()

  // On-chain isOperator === false also clears cached expiry
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(24), from: employer, to: TOKEN, status: 'success', blockNumber: 33n,
    logs: [makeLog(employer, batchAddress, grantUntil)],
  })
  await client.receipt(h(24))
  expect(client.operatorUntil?.()).toBe(grantUntil)
  fake.readContract.mockResolvedValueOnce(false)
  expect(await client.operator()).toBe(false)
  expect(client.operatorUntil?.()).toBeUndefined()

  // Disconnected wallet or closed client clears operatorUntil and ignores late receipts
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(25), from: employer, to: TOKEN, status: 'success', blockNumber: 34n,
    logs: [makeLog(employer, batchAddress, grantUntil)],
  })
  await client.receipt(h(25))
  expect(client.operatorUntil?.()).toBe(grantUntil)
  walletActive = false
  expect(client.operatorUntil?.()).toBeUndefined()
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(26), from: employer, to: TOKEN, status: 'success', blockNumber: 35n,
    logs: [makeLog(employer, batchAddress, grantUntil + 60)],
  })
  expect(await client.receipt(h(26))).toBe('success')
  walletActive = true
  expect(client.operatorUntil?.()).toBe(grantUntil)

  client.close()
  expect(client.operatorUntil?.()).toBeUndefined()
  fake.getTransactionReceipt.mockResolvedValueOnce({
    transactionHash: h(27), from: employer, to: TOKEN, status: 'success', blockNumber: 36n,
    logs: [makeLog(employer, batchAddress, grantUntil + 120)],
  })
  expect(await client.receipt(h(27))).toBe('success')
  expect(client.operatorUntil?.()).toBeUndefined()
})
