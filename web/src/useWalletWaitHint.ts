import { useEffect, useState } from 'react'
import { isWalletPromptStatus, WALLET_HINT_DELAY_MS, WALLET_WAIT_HINT } from './walletHint'

export function useWalletWaitHint(label: string, delayMs = WALLET_HINT_DELAY_MS) {
  const waiting = isWalletPromptStatus(label)
  const [shownFor, setShownFor] = useState<string | null>(null)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setShownFor(label), delayMs)
    return () => {
      window.clearTimeout(timer)
      setShownFor(null)
    }
  }, [waiting, label, delayMs])
  return waiting && shownFor === label ? WALLET_WAIT_HINT : ''
}
