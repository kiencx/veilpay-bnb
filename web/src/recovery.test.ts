import { expect, it, vi } from 'vitest'
import { awaiting, chainNotAdded, readSubmission, readSubmissionStrict, replacementGuard, userRejected } from './recovery'

const h1 = ('0x' + '11'.repeat(32)) as `0x${string}`
const h2 = ('0x' + '22'.repeat(32)) as `0x${string}`
const h3 = ('0x' + '33'.repeat(32)) as `0x${string}`

it('distinguishes wallet rejections and 4902 missing chains from ambiguous transport failures', () => {
  expect(userRejected({cause:{cause:{code:4001}}})).toBe(true)
  expect(userRejected(Error('response lost'))).toBe(false)
  expect(chainNotAdded({cause:{cause:{code:4902}}})).toBe(true)
  expect(chainNotAdded({code:4001})).toBe(false)
})
it.each(['repriced','cancelled','replaced'])('tracks the mined hash for %s', reason => {
  const hashes: string[] = []
  const guard = replacementGuard(hash => hashes.push(hash))
  guard.onReplaced({reason,transaction:{hash:h1}})
  expect(guard.changed()).toBe(reason !== 'repriced')
  expect(hashes).toEqual([h1])
})

it('rejects malformed replacement hashes without overwriting storage', () => {
  const hashes: string[] = []
  const guard = replacementGuard(hash => hashes.push(hash))
  guard.onReplaced({reason:'repriced',transaction:{hash:'0x1234' as `0x${string}`}})
  expect(guard.changed()).toBe(true)
  expect(hashes).toEqual([])
})

it('a delayed speed-up for A cannot overwrite the recovery hash for B', () => {
  let pending: string = h1
  const a = replacementGuard(hash => { pending = hash }, () => pending === h1)
  pending = h2
  a.onReplaced({reason:'repriced',transaction:{hash:h3}})
  expect(pending).toBe(h2)
})

it('readSubmissionStrict propagates storage errors while validating awaiting and 32-byte hashes', () => {
  const store = new Map<string, string>()
  let broken = false
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => {
      if (broken) throw new Error('SecurityError')
      return store.get(key) ?? null
    },
  })
  try {
    expect(readSubmissionStrict('k')).toBe('')
    store.set('k', awaiting)
    expect(readSubmissionStrict('k')).toBe(awaiting)
    store.set('k', h1)
    expect(readSubmissionStrict('k')).toBe(h1)
    store.set('k', '0x1234')
    expect(readSubmissionStrict('k')).toBe('')
    broken = true
    expect(() => readSubmissionStrict('k')).toThrow('SecurityError')
    expect(readSubmission('k')).toBe('')
  } finally {
    vi.unstubAllGlobals()
  }
})
