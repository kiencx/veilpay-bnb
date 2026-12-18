import { describe, expect, it } from 'vitest'
import { rescueTarget, walletFocusTarget } from './focusRescue'

const usable = (anchor: { name: string, connected: boolean }) => anchor.connected
const page = { name: 'page', connected: true }

describe('rescueTarget', () => {
  it('leaves focus alone when the control is still there and enabled (the user moved away)', () => {
    expect(rescueTarget({ connected: true, disabled: false }, [{ name: 'hero', connected: true }], usable, page)).toBeNull()
  })
  it('moves focus to the nearest surviving region of a disabled control', () => {
    const anchors = [{ name: 'hero', connected: true }, { name: 'run', connected: true }]
    expect(rescueTarget({ connected: true, disabled: true }, anchors, usable, page)?.name).toBe('hero')
  })
  it('skips regions that were removed with a replaced control', () => {
    const anchors = [{ name: 'run', connected: false }, { name: 'view', connected: true }]
    expect(rescueTarget({ connected: false, disabled: false }, anchors, usable, page)?.name).toBe('view')
  })
  it('falls back to the page region when every recorded region is gone, e.g. a closed dialog', () => {
    expect(rescueTarget({ connected: false, disabled: false }, [{ name: 'dialog', connected: false }], usable, page)).toBe(page)
    expect(rescueTarget({ connected: false, disabled: false }, [], usable, null)).toBeNull()
  })
})

describe('walletFocusTarget', () => {
  type Control = { name: string, usable: boolean, inContent: boolean }
  const usable = (control: Control) => control.usable
  const inContent = (control: Control) => control.inContent
  const header = { name: 'header button', usable: true, inContent: false }
  const heading = { name: 'page heading', usable: true, inContent: true }
  it('leaves focus alone when the user moved it while the wallet was open', () => {
    expect(walletFocusTarget(false, true, header, usable, inContent, heading)).toBeNull()
    expect(walletFocusTarget(false, false, header, usable, inContent, heading)).toBeNull()
  })
  it('returns to the enabled opener after a rejected, cancelled or wrong-network attempt', () => {
    expect(walletFocusTarget(true, false, header, usable, inContent, heading)).toBe(header)
  })
  it('falls back to the page heading when the opener is gone or never existed', () => {
    expect(walletFocusTarget(true, false, { ...header, usable: false }, usable, inContent, heading)).toBe(heading)
    expect(walletFocusTarget(true, false, null, usable, inContent, heading)).toBe(heading)
  })
  it('lands on the page heading once connected from a header control, which now reads Disconnect', () => {
    expect(walletFocusTarget(true, true, header, usable, inContent, heading)).toBe(heading)
  })
  it('keeps a content control that survived the connection, now its next action', () => {
    const action = { name: 'Request Decryption', usable: true, inContent: true }
    expect(walletFocusTarget(true, true, action, usable, inContent, heading)).toBe(action)
  })
  it('moves nothing when there is neither a usable opener nor a heading', () => {
    expect(walletFocusTarget(true, true, null, usable, inContent, null)).toBeNull()
  })
})
