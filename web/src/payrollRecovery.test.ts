import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { zeroHash } from 'viem'
import type { PayrollClient } from './payrollTypes'
import { clearPending, getPending, sendPayroll } from './payrollRecovery'
import { awaiting } from './recovery'

const action = { kind: 'revoke' } as const
const mock = (send: PayrollClient['send']) => ({ send }) as PayrollClient
const active = () => true
let stored = ''
beforeEach(() => {
  stored = ''
  vi.stubGlobal('sessionStorage', {
    setItem: (_key: string, value: string) => { stored = value },
    removeItem: () => { stored = '' },
    getItem: () => stored,
  })
})
afterEach(() => {
  clearPending(getPending().value)
  vi.unstubAllGlobals()
})

it('keeps the wallet marker through account changes and the hash after a late reply', async () => {
  let connected = true
  const client = mock(async (_, ready) => {
    ready()
    connected = false
    expect(stored).toBe(awaiting)
    expect(clearPending(awaiting)).toBe(false)
    return zeroHash
  })
  await sendPayroll(client, action, () => connected, () => {})
  expect(stored).toBe(zeroHash)
  expect(getPending().value).toBe(zeroHash)
  expect(clearPending(awaiting)).toBe(false)
  await expect(sendPayroll(client, action, active, () => {})).rejects.toThrow(/previous/)
})
it('blocks a lost response and only clears an explicit rejection', async () => {
  const client = (reason: unknown) => mock(async (_, ready) => { ready(); throw reason })
  await expect(sendPayroll(client({code:4001}), action, active, () => {})).rejects.toBeDefined()
  expect(stored).toBe('')
  await expect(sendPayroll(client(Error('lost')), action, active, () => {})).rejects.toThrow()
  expect(stored).toBe(awaiting)
  expect(clearPending(awaiting)).toBe(true)
})
it('never dispatches if disconnected or recovery storage is unavailable', async () => {
  const dispatch = vi.fn()
  const client = mock(async (_, ready) => { ready(); dispatch(); return zeroHash })
  await expect(sendPayroll(client, action, () => false, () => {})).rejects.toThrow(/session/)
  vi.stubGlobal('sessionStorage', undefined)
  await expect(sendPayroll(client, action, active, () => {})).rejects.toThrow(/storage/)
  expect(dispatch).not.toHaveBeenCalled()
})

it('does not erase a newer transaction when acknowledging an old hash', async () => {
  const newer = '0x' + 'b'.repeat(64)
  const client = mock(async (_, ready) => { ready(); return zeroHash })
  await sendPayroll(client, action, active, () => {})
  stored = newer
  expect(clearPending(zeroHash)).toBe(false)
  expect(stored).toBe(newer)
  expect(getPending().value).toBe(newer)
})

it('does not overwrite a newer hash with a delayed signing result', async () => {
  const newer = '0x' + 'c'.repeat(64)
  const client = mock(async (_, ready) => { ready(); stored = newer; return zeroHash })
  await expect(sendPayroll(client, action, active, () => {})).rejects.toThrow()
  expect(stored).toBe(newer)
  expect(getPending().value).toBe(newer)
})

it('retains the submitted hash when the signing marker disappears', async () => {
  const client = mock(async (_, ready) => { ready(); stored = ''; return zeroHash })
  await sendPayroll(client, action, active, () => {})
  expect(stored).toBe(zeroHash)
  expect(getPending().value).toBe(zeroHash)
  await expect(sendPayroll(client, action, active, () => {})).rejects.toThrow(/previous/)
})

it('keeps the in-memory hash when storage becomes unreadable after dispatch', async () => {
  const storage = sessionStorage
  const client = mock(async (_, ready) => {
    ready()
    vi.stubGlobal('sessionStorage', undefined)
    return zeroHash
  })
  await expect(sendPayroll(client, action, active, () => {})).rejects.toThrow(/storage/)
  vi.stubGlobal('sessionStorage', storage)
  expect(getPending().value).toBe(zeroHash)
  await expect(sendPayroll(client, action, active, () => {})).rejects.toThrow(/previous/)
})
