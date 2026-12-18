import {expect,it,vi} from 'vitest'
import {numberToHex,zeroHash,type EIP1193Provider} from 'viem'
import {createSession,createWalletContext} from './zama'
import {record,batchAddress} from './record'

const sdkFake = vi.hoisted(() => ({
  decryptValues: vi.fn(),
  balanceOf: vi.fn(),
  NotEntitledError: class extends Error {},
}))
vi.mock('@zama-fhe/sdk',()=>({
  MemoryStorage:class {},
  ZamaSDK:class {
    decryption = { decryptValues: sdkFake.decryptValues }
    createToken() { return { balanceOf: sdkFake.balanceOf } }
    terminate(){}
  },
  NotEntitledError: sdkFake.NotEntitledError,
}))
vi.mock('@zama-fhe/sdk/viem',()=>({createConfig:vi.fn()}))
vi.mock('@zama-fhe/sdk/web',()=>({web:vi.fn()}))

const tx={to:batchAddress,data:'0x1234',gas:'0x5678'} as const
it('never dispatches or marks an intent if the wallet disconnects during final chain verification',async()=>{
  let resolve!: (v:string)=>void
  const delayed=new Promise<string>(r=>{resolve=r})
  const request=vi.fn(async({method}:{method:string})=>method==='eth_chainId'?delayed:[record.employer])
  const ctx=createWalletContext({request} as unknown as EIP1193Provider,record.employer)
  const before=vi.fn()
  const pending=ctx.verifyWallet().then(()=>ctx.dispatch(tx,before))
  await vi.waitFor(()=>expect(request).toHaveBeenCalledTimes(2))
  ctx.close()
  resolve('0x61')
  await expect(pending).rejects.toThrow()
  expect(before).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledTimes(2)
})
it('dispatches exactly once in the same turn as marking, and closes the SDK transport',async()=>{
  const request=vi.fn().mockResolvedValue('0x01')
  let live=true
  const ctx=createWalletContext({request} as unknown as EIP1193Provider,record.employer,()=>live)
  const before=vi.fn()
  const result=ctx.dispatch(tx,before)
  expect(before).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledWith({method:'eth_sendTransaction',params:[{...tx,from:record.employer,chainId:'0x61',value:'0x0'}]})
  live=false
  await result
  expect(()=>ctx.dispatch(tx,before)).toThrow()
  await expect(ctx.walletClient.getChainId()).rejects.toThrow()
  expect(request).toHaveBeenCalledOnce()
  ctx.close()
})
it('decryptBatchHandles scopes handles to VeilPayrollBatch, distinguishes NotEntitledError and validates outputs', async () => {
  const h1 = numberToHex(1, { size: 32 })
  const h2 = numberToHex(2, { size: 32 })
  const request = vi.fn(async ({ method }: { method: string }): Promise<string | string[]> =>
    method === 'eth_chainId' ? '0x61' : [record.employer])
  const session = createSession({ request } as unknown as EIP1193Provider, record.employer)

  await expect(session.decryptBatchHandles([])).rejects.toThrow(/Incomplete/)
  await expect(session.decryptBatchHandles([zeroHash])).rejects.toThrow(/Incomplete/)

  sdkFake.decryptValues.mockResolvedValueOnce({ [h1]: 400_000n, [h2]: true })
  expect(await session.decryptBatchHandles([h1, h2, h1])).toEqual({ [h1]: 400_000n, [h2]: true })
  expect(sdkFake.decryptValues).toHaveBeenLastCalledWith([
    { contractAddress: batchAddress, encryptedValue: h1 },
    { contractAddress: batchAddress, encryptedValue: h2 },
  ])

  sdkFake.decryptValues.mockRejectedValueOnce(Object.create(sdkFake.NotEntitledError.prototype))
  expect(await session.decryptBatchHandles([h1])).toBe('denied')

  // Wallet changing chain or closing during a pending NotEntitledError must throw instead of returning 'denied'
  sdkFake.decryptValues.mockImplementationOnce(async () => {
    request.mockImplementationOnce(async ({ method }: { method: string }) => method === 'eth_chainId' ? '0x38' : [record.employer])
    throw Object.create(sdkFake.NotEntitledError.prototype)
  })
  await expect(session.decryptBatchHandles([h1])).rejects.toThrow(/Wallet changed/)

  sdkFake.decryptValues.mockRejectedValueOnce(Error('timeout'))
  await expect(session.decryptBatchHandles([h1])).rejects.toThrow('timeout')

  sdkFake.decryptValues.mockResolvedValueOnce({ [h1]: 2n ** 128n })
  await expect(session.decryptBatchHandles([h1])).rejects.toThrow(/verify every decrypted value/)

  sdkFake.decryptValues.mockImplementationOnce(async () => {
    session.close()
    throw Object.create(sdkFake.NotEntitledError.prototype)
  })
  await expect(session.decryptBatchHandles([h1])).rejects.toThrow(/Wallet disconnected/)
})
it('balance() and direct transfer decrypt() re-verify wallet after relayer response and check uint64 bounds', async () => {
  const h1 = numberToHex(11, { size: 32 })
  const observer = '0x4444444444444444444444444444444444444444' as const
  const transfer = { hash: h1, block: 100n, from: record.employer, to: record.recipients[0], handle: h1 }
  let chain = '0x61'
  const request = vi.fn(async ({ method }: { method: string }): Promise<string | string[]> =>
    method === 'eth_chainId' ? chain : [observer])
  const session = createSession({ request } as unknown as EIP1193Provider, observer)

  sdkFake.balanceOf.mockResolvedValueOnce(5_000_000n)
  expect(await session.balance()).toBe(5_000_000n)
  sdkFake.balanceOf.mockResolvedValueOnce(2n ** 64n)
  await expect(session.balance()).rejects.toThrow(/verify your balance/)
  sdkFake.balanceOf.mockImplementationOnce(async () => { chain = '0x38'; return 1n })
  await expect(session.balance()).rejects.toThrow(/Wallet changed/)

  chain = '0x61'
  sdkFake.decryptValues.mockImplementationOnce(async () => {
    chain = '0x38'
    throw Object.create(sdkFake.NotEntitledError.prototype)
  })
  await expect(session.decrypt(transfer)).rejects.toThrow(/Wallet changed/)
  chain = '0x61'
  sdkFake.decryptValues.mockRejectedValueOnce(Object.create(sdkFake.NotEntitledError.prototype))
  expect(await session.decrypt(transfer)).toBe('denied')
  session.close()
})
