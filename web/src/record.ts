import { getAddress, isHash } from 'viem'
import deployment from '../../deployments/97-batch.json'
import { chain, EXPLORER, TOKEN } from './transfer'

if (deployment.chainId !== chain.id || deployment.token !== TOKEN) throw Error('Unexpected deployment network or token')
export const batchAddress = getAddress(deployment.address)
export const underlyingAddress = getAddress('0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc')
export const transactions = deployment.transactions
export const addressUrl = (address: string) => EXPLORER + '/address/' + address
export const contractUrl = addressUrl(batchAddress)
export const tokenUrl = addressUrl(TOKEN)
export const underlyingUrl = addressUrl(underlyingAddress)
export const txUrl = (hash: string) => EXPLORER + '/tx/' + hash
export const short = (hex: string) => hex.slice(0, 6) + '…' + hex.slice(-4)
export const number = (value: bigint | number) => value.toLocaleString('en-US')

// Public fields of the archived SettlementAttempted events, available even offline.
// The dashboard independently checks them against the chain and the locked roster.
export const record = {
  employer: '0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec',
  period: 202612,
  block: 148938727n,
  recipients: [
    '0x9829C37967C42DFdC022402d889B2bdAFA099dfF',
    '0xC94300182710525711C4826C444f73B0D196BB6A',
    '0xf365AAD85002dC128F464E39F960325d9dE8B54C',
  ],
} as const
export const periodName = new Date(Date.UTC(Math.floor(record.period / 100), record.period % 100 - 1))
  .toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export function hashFor(stage: keyof typeof transactions) {
  const hash = transactions[stage]
  if (!isHash(hash)) throw Error('Invalid transaction hash')
  return hash
}
