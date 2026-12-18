import type { Address, Hash } from 'viem'

export type Row = { recipient: Address, salary: bigint }
export type Draft = { period: number, rows: Row[], budget: bigint }
export type PublicRun = { block: bigint, period: number, locked: boolean, recipients: Address[], fingerprint: Hash }
export type PrivateRun = PublicRun & {
  rows: (Row & { paid: bigint })[], budget: bigint, valid: boolean,
  totalSalary: bigint, totalPaid: bigint
}
export type Action =
  | { kind: 'create', draft: Draft }
  | { kind: 'update', draft: Draft, run: PublicRun }
  | { kind: 'increase', run: PublicRun, budget: bigint }
  | { kind: 'grant' | 'revoke' }
  | { kind: 'settle', run: PrivateRun, recipients: Address[] }
export type TreasurySnapshot = { block: bigint, bnb: bigint, usdc: bigint, handle: Hash }
export type TreasuryBalance = TreasurySnapshot & { balance: bigint }
export type PayrollClient = {
  close(): void
  load(period: number): Promise<PublicRun | null>
  decrypt(run: PublicRun): Promise<PrivateRun>
  treasury(): Promise<TreasurySnapshot>
  decryptBalance(snapshot: Pick<TreasurySnapshot, 'block' | 'handle'>): Promise<TreasuryBalance>
  operator(): Promise<boolean>
  operatorUntil?: () => number | undefined
  send(action: Action, beforeWallet: () => void): Promise<Hash>
  receipt(hash: Hash): Promise<'success' | 'reverted' | 'pending'>
  history(from: bigint, to: bigint): Promise<{period:number, hash: Hash, block:bigint}[]>
  block(): Promise<bigint>
}
