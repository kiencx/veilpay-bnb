import {
  createPublicClient, formatUnits, getAddress, http, isAddress, isAddressEqual, isHash,
  parseAbi, parseEventLogs, parseUnits, zeroAddress, zeroHash,
  type Address, type Hash, type TransactionReceipt,
} from 'viem'
import { bscTestnet } from 'viem/chains'

export const TOKEN = '0xbD875FBC6048461f703691793049Da082CeF9e78'
export const DECIMALS = 6
export const EXPLORER = bscTestnet.blockExplorers.default.url
export const chain = bscTestnet
export const rpc = createPublicClient({ chain, transport: http('https://bsc-testnet.bnbchain.org') })
export const tokenAbi = parseAbi([
  'function confidentialTransfer(address to, bytes32 encryptedAmount, bytes inputProof) returns (bytes32)',
  'event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)',
])

export class UserError extends Error {}

export function recipientAddress(input: string, sender: Address) {
  const address = input.trim()
  if (!isAddress(address) || isAddressEqual(address, zeroAddress) || isAddressEqual(address, sender)) {
    throw new UserError('Enter another test wallet’s address. Check the spelling and capitalization.')
  }
  return getAddress(address)
}

export function parseAmount(input: string) {
  const text = input.trim()
  if (!/^\d{1,20}(\.\d{1,6})?$/.test(text)) {
    throw new UserError('Enter a positive decimal amount with up to six decimal places.')
  }
  const amount = parseUnits(text, DECIMALS)
  if (amount === 0n || amount >= 2n ** 64n) {
    throw new UserError('Enter an amount from 0.000001 to 18446744073709.551615.')
  }
  return amount
}

export function formatAmount(value: bigint) {
  const raw = formatUnits(value, DECIMALS)
  const dot = raw.indexOf('.')
  if (dot === -1) return raw + '.00'
  const frac = raw.length - dot - 1
  return frac < 2 ? raw + '0'.repeat(2 - frac) : raw
}

type Receipt = Pick<TransactionReceipt, 'logs' | 'status' | 'blockNumber' | 'transactionHash'>

export function readTransfer(receipt: Receipt, expectedHash?: Hash) {
  if (
    !isHash(receipt.transactionHash) ||
    typeof receipt.blockNumber !== 'bigint' ||
    receipt.blockNumber <= 0n ||
    (receipt.status !== 'success' && receipt.status !== 'reverted') ||
    (expectedHash && receipt.transactionHash.toLowerCase() !== expectedHash.toLowerCase())
  ) {
    throw new UserError('Incomplete or mismatched transaction receipt. Check BscScan before continuing.')
  }
  if (receipt.status !== 'success') throw new UserError('Transaction reverted. No transfer was recorded.')
  const events = parseEventLogs({
    abi: tokenAbi,
    logs: receipt.logs.filter(log => isAddressEqual(log.address, TOKEN)),
    eventName: 'ConfidentialTransfer',
  })
  if (events.length !== 1) {
    throw new UserError('Choose a transaction containing exactly one cUSDCMock transfer.')
  }
  const { from, to, amount: handle } = events[0].args
  if (from === zeroAddress || to === zeroAddress || isAddressEqual(from, to) || handle === zeroHash) {
    throw new UserError('Choose a transfer between two wallets with an encrypted amount.')
  }
  return { hash: receipt.transactionHash, block: receipt.blockNumber, from, to, handle }
}

export type Transfer = ReturnType<typeof readTransfer>

export async function inspectTransfer(input: string) {
  const hash = input.trim()
  if (!isHash(hash)) throw new UserError('Paste a full transaction hash starting with 0x.')
  if (await rpc.getChainId() !== chain.id) throw new UserError('Check your network connection to BSC Testnet (chain 97).')
  return readTransfer(await rpc.getTransactionReceipt({ hash }), hash)
}

export function walletRole(transfer: Transfer, account: Address) {
  if (isAddressEqual(transfer.from, account)) return 'Sender'
  if (isAddressEqual(transfer.to, account)) return 'Recipient'
  return 'Observer'
}
