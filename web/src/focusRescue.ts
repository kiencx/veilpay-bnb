import { useEffect, type RefObject } from 'react'

// A region that can take focus (tabIndex=-1) when the control inside it is disabled or replaced.
export const FOCUS_ANCHOR = '[data-focus-anchor]'

// The element the rescue below focused, while nothing else has taken focus since: the user did not choose it.
let rescued: Element | null = null

// Where focus goes after the focused control stopped being focusable. A control that is still there and
// enabled means the user moved focus away on purpose: leave it. Otherwise the nearest surviving region
// that held the control, then the page's first region.
export function rescueTarget<T>(lost: { connected: boolean, disabled: boolean }, anchors: readonly T[],
  usable: (anchor: T) => boolean, fallback: T | null): T | null {
  if (lost.connected && !lost.disabled) return null
  return anchors.find(usable) ?? fallback
}

// Never leave keyboard and screen-reader users on <body> (next Tab: the skip link) after a dialog,
// a Decrypt or a Reload replaces the control they used.
export function useFocusRescue(main: HTMLElement | null) {
  useEffect(() => {
    if (!main) return
    let lost: HTMLElement | undefined
    let anchors: HTMLElement[] = []
    let timer = 0
    const remember = ({ target }: FocusEvent) => {
      if (target !== rescued) rescued = null
      lost = undefined
      if (!(target instanceof HTMLElement) || !main.contains(target)) return
      lost = target
      anchors = []
      for (let node = target.parentElement; node && node !== main; node = node.parentElement) {
        if (node.matches(FOCUS_ANCHOR)) anchors.push(node)
      }
    }
    const check = () => {
      timer = 0
      const active = document.activeElement
      if (!lost || (active && active !== document.body)) return
      const target = rescueTarget({ connected: lost.isConnected, disabled: lost.matches(':disabled') }, anchors,
        anchor => anchor.isConnected && main.contains(anchor), main.querySelector<HTMLElement>(FOCUS_ANCHOR) ?? main)
      lost = undefined
      if (!target) return
      rescued = target
      target.focus({ preventScroll: true })
    }
    const schedule = () => { timer ||= window.setTimeout(check) }
    const observer = new MutationObserver(schedule)
    observer.observe(main, { childList: true, subtree: true })
    document.addEventListener('focusin', remember)
    document.addEventListener('focusout', schedule)
    return () => {
      observer.disconnect()
      document.removeEventListener('focusin', remember)
      document.removeEventListener('focusout', schedule)
      clearTimeout(timer)
    }
  }, [main])
}

// The focused element when a wallet connection attempt starts, unless focus is on the page itself.
export function focusedControl() {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

// Where focus goes when a wallet connection attempt ends. Only when nobody chose another place meanwhile (`free`):
// focus is on nothing, still on the control that started the attempt (the opener), or where the rescue put it.
// A failed or cancelled attempt returns to the opener, enabled again, for a retry. Once connected, controls
// outside the page content turn into Disconnect, so the opener only counts if it is in the content
// (for example now Request Decryption); otherwise the page heading.
export function walletFocusTarget<T>(free: boolean, connected: boolean, opener: T | null, usable: (control: T) => boolean,
  inContent: (control: T) => boolean, heading: T | null): T | null {
  if (!free) return null
  if (opener && usable(opener) && (!connected || inContent(opener))) return opener
  return heading
}

const shown = (node: HTMLElement) => node.isConnected && node.getClientRects().length > 0

export function settleWalletFocus(opener: HTMLElement | null, connected: boolean) {
  const active = document.activeElement
  const free = !active || active === document.body || active === document.documentElement || active === opener || active === rescued
  const main = document.querySelector('main')
  const heading = main?.querySelector<HTMLElement>('h1')
  walletFocusTarget(free, connected, opener, control => shown(control) && !control.matches(':disabled'),
    control => Boolean(main?.contains(control)), heading && shown(heading) ? heading : null)?.focus()
}

// The wallet picker closes while its opener is disabled (busy), so the browser's own focus return fails and
// focus falls to <body>; a successful connection then removes or relabels the opener. Each attempt stores its
// opener (null without one) before it sets busy. Focus settles after the result has rendered, never on a timer.
export function useWalletFocus(busy: unknown, connected: boolean, openerRef: RefObject<HTMLElement | null | undefined>) {
  useEffect(() => {
    if (busy || openerRef.current === undefined) return
    const opener = openerRef.current
    openerRef.current = undefined
    settleWalletFocus(opener, connected)
  }, [busy, connected, openerRef])
}
