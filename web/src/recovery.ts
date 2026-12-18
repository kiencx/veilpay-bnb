import { isHash, type Hash } from 'viem'

export const awaiting = 'awaiting-wallet'
export type Submission = Hash | typeof awaiting | ''
export const paymentKey = 'veilpay.97.pending'
export const fundingKey = 'veilpay.97.funding'

export function readSubmissionStrict(key: string): Submission {
  const value = sessionStorage.getItem(key)
  return value && (value === awaiting || isHash(value)) ? value : ''
}

export function readSubmission(key: string): Submission {
  try {
    return readSubmissionStrict(key)
  } catch {
    return ''
  }
}

export function remember(key: string, value: Submission) {
  try {
    if (value) sessionStorage.setItem(key, value)
    else sessionStorage.removeItem(key)
  } catch {
    throw Error('Session storage unavailable. Enable it before submitting a transaction.')
  }
}

// EIP-1193 explicit rejection is safe to retry. Timeouts are inconclusive.
function hasErrorCode(error: unknown, code: number) {
  for (let depth = 0; depth < 10 && error && typeof error === 'object'; depth++) {
    if ('code' in error && error.code === code) return true
    error = 'cause' in error ? error.cause : undefined
  }
  return false
}
export const userRejected = (error: unknown) => hasErrorCode(error, 4001)
export const chainNotAdded = (error: unknown) => hasErrorCode(error, 4902)

// Viem compares destination, calldata and value before classifying a speed-up.
export function replacementGuard(record: (hash: Hash) => void, stillPending: () => boolean = () => true) {
  let changed = false
  return {
    onReplaced({reason, transaction}: {reason: string, transaction: {hash: Hash}}) {
      if (reason !== 'repriced') changed = true
      if (!isHash(transaction?.hash)) {
        changed = true
        return
      }
      if (stillPending()) record(transaction.hash)
    },
    changed: () => changed,
  }
}
