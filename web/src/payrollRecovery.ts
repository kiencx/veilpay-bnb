import { isHash } from 'viem'
import { awaiting, readSubmission, remember, userRejected, type Submission } from './recovery'
import type { Action, PayrollClient } from './payrollTypes'
import { UserError } from './transfer'

// A wallet may finish sending *after* the original React tree unmounts. Keep only
// this public submission state shared, never the wallet, draft or signed proof.
const key = 'veilpay.97.payroll'
const listeners = new Set<() => void>()
let pending = { value: readSubmission(key), signing: false }
// The same tab may change the marker while this document is in the back/forward
// cache. A signing callback from before navigation no longer owns the marker.
let generation = 0
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { generation++ })
  window.addEventListener('pageshow', event => {
    if (event.persisted) publish(readSubmission(key))
  })
}

export const getPending = () => pending
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publish(value: Submission, signing = false) {
  pending = { value, signing }
  listeners.forEach(listener => listener())
}

function persist(value: Submission) {
  try { remember(key, value) }
  catch { throw new UserError('Enable session storage to track pending transactions, then try again.') }
}

function stillStored(expected: Submission) {
  let value
  try { value = sessionStorage.getItem(key) || '' }
  catch { throw new UserError('Enable session storage to check the previous transaction.') }
  // Missing storage cannot invalidate a live in-memory transaction.
  if (!value || value === expected) return true
  if (!isHash(value) && value !== awaiting) throw new UserError('Invalid pending transaction. Check wallet activity.')
  publish(value)
  return false
}

export function clearPending(expected: Submission) {
  if (!expected || pending.signing || pending.value !== expected || !stillStored(expected)) return false
  persist('')
  publish('')
  return true
}

export async function sendPayroll(client: PayrollClient, action: Action, active: () => boolean, signing: () => void) {
  const page = generation
  let sent = false
  try {
    const hash = await client.send(action, () => {
      if (generation !== page || !active()) throw new UserError('The wallet session ended.')
      if (pending.value || !stillStored('')) throw new UserError('Check the previous transaction before signing again.')
      persist(awaiting)
      publish(awaiting, true)
      sent = true
      signing()
    })
    if (!sent || !isHash(hash)) throw new UserError('No valid hash returned. Check your wallet activity.')
    if (generation !== page || !pending.signing) {
      throw new UserError('A different transaction is pending. Check wallet activity before continuing.')
    }
    // Retain the wallet result even when checking storage throws.
    publish(hash)
    if (!stillStored(awaiting)) {
      throw new UserError('A different transaction is pending. Check wallet activity before continuing.')
    }
    // Even if storage becomes unavailable after dispatch, retain the hash on
    // screen. The previous awaiting marker still protects against a reload.
    persist(hash)
    return hash
  } catch (reason) {
    if (sent && generation === page && pending.signing) {
      publish(awaiting)
      if (userRejected(reason)) clearPending(awaiting)
    }
    throw reason
  }
}
