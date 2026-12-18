import { MemoryStorage, NotEntitledError, ZamaSDK } from '@zama-fhe/sdk'
import { bscTestnet } from '@zama-fhe/sdk/chains'
import { createConfig } from '@zama-fhe/sdk/viem'
import { web } from '@zama-fhe/sdk/web'
import workerUrl from '@zama-fhe/sdk/encrypt.worker.js?url'
import { createWalletClient, custom, isAddressEqual, isHash, zeroHash, type Address, type EIP1193Provider, type Hash } from 'viem'
import { batchAddress } from './record'
import { chain, rpc, TOKEN, tokenAbi, UserError, walletRole, type Transfer } from './transfer'

export function createWalletContext(ethereum: EIP1193Provider, account: Address, connected = () => true) {
  let active = true
  const guarded = {
    request(args: Parameters<EIP1193Provider['request']>[0]) {
      if (!active || !connected()) throw new UserError('Wallet disconnected. Reconnect before signing.')
      return ethereum.request(args)
    },
  }
  const walletClient = createWalletClient({ account, chain, transport: custom(guarded, { retryCount: 0 }) })
  const sdk = new ZamaSDK(createConfig({
    chains: [bscTestnet],
    publicClient: rpc,
    walletClient,
    relayers: { [bscTestnet.id]: web({ offloadWorker: workerUrl }) },
    storage: new MemoryStorage(),
    permitStorage: new MemoryStorage(),
    telemetry: 'off',
  }))

  async function verifyWallet() {
    const [id, [address]] = await Promise.all([walletClient.getChainId(), walletClient.getAddresses()])
    if (!active || !connected() || id !== chain.id || !address || !isAddressEqual(address, account)) {
      throw new UserError('Wallet changed. Reconnect on BSC testnet.')
    }
  }

  return {
    walletClient, sdk, verifyWallet,
    dispatch(tx: {to: Address, data: `0x${string}`, gas: `0x${string}`}, beforeWallet: () => void) {
      if (!active || !connected()) throw new UserError('Wallet disconnected. Reconnect before signing.')
      beforeWallet()
      return ethereum.request({method:'eth_sendTransaction', params:[{
        ...tx, from:account, chainId:'0x61', value:'0x0',
      }]})
    },
    close() {
      if (!active) return
      active = false
      sdk.terminate()
    },
  }
}

export function createSession(
  ethereum: EIP1193Provider,
  account: Address,
  context = createWalletContext(ethereum, account),
) {
  const { walletClient, sdk, verifyWallet, close } = context
  return {
    account, close,
    async balance() {
      await verifyWallet()
      const value = await sdk.createToken(TOKEN).balanceOf(account)
      await verifyWallet()
      if (typeof value !== 'bigint' || value < 0n || value >= 2n ** 64n) {
        throw new UserError('Could not verify your balance. Retry decryption.')
      }
      return value
    },
    async send(to: Address, value: bigint, onEncrypted: () => void) {
      await verifyWallet()
      const { encryptedValues, inputProof } = await sdk.encrypt({
        contractAddress: TOKEN,
        userAddress: account,
        values: [{ type: 'euint64', value }],
      })
      // A proof can take a while. Recheck the live wallet before asking it to send.
      await verifyWallet()
      onEncrypted()
      return walletClient.writeContract({
        abi: tokenAbi,
        address: TOKEN,
        functionName: 'confidentialTransfer',
        args: [to, encryptedValues[0], inputProof],
      })
    },
    async decrypt(transfer: Transfer) {
      await verifyWallet()
      try {
        const values = await sdk.decryption.decryptValues([
          { contractAddress: TOKEN, encryptedValue: transfer.handle },
        ])
        await verifyWallet()
        const value = values[transfer.handle]
        if (typeof value !== 'bigint' || value < 0n || value >= 2n ** 64n) {
          throw new UserError('No amount was returned. Retry decryption.')
        }
        if (walletRole(transfer, account) === 'Observer') {
          throw new UserError('Privacy check failed. This observer could decrypt the amount.')
        }
        return value
      } catch (error) {
        if (!(error instanceof NotEntitledError)) throw error
        await verifyWallet()
        if (walletRole(transfer, account) === 'Observer') return 'denied' as const
        throw new UserError('Access denied for this participant. Check the wallet and retry after finality.')
      }
    },
    async decryptBatchHandles(handles: readonly Hash[]) {
      if (!handles.length || handles.some(h => !isHash(h) || h === zeroHash)) {
        throw new UserError('Incomplete ciphertext handles. Refresh the payroll run and try again.')
      }
      const unique = [...new Set(handles)]
      await verifyWallet()
      try {
        const values = await sdk.decryption.decryptValues(
          unique.map(encryptedValue => ({ contractAddress: batchAddress, encryptedValue })),
        )
        await verifyWallet()
        const result: Record<Hash, bigint | boolean> = {}
        for (const handle of unique) {
          const value = values[handle]
          if (typeof value !== 'boolean' && (typeof value !== 'bigint' || value < 0n || value >= 2n ** 128n)) {
            throw new UserError('Could not verify every decrypted value. Refresh and try again.')
          }
          result[handle] = value
        }
        return result
      } catch (error) {
        if (error instanceof NotEntitledError) {
          await verifyWallet()
          return 'denied' as const
        }
        throw error
      }
    },
  }
}

export type Session = ReturnType<typeof createSession>
