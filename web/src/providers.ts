import type { EIP1193Provider } from 'viem'
import './providers.css'

type Announcement = {
  info: { uuid: string, name: string, rdns: string }
  provider: EIP1193Provider
}

// EIP-6963 wallets can announce at startup or in response to a discovery request.
// Keep this list in the document only. Wallet flags and names do not prove identity.
const wallets: Announcement[] = []
window.addEventListener('eip6963:announceProvider', event => {
  const detail = (event as CustomEvent<Announcement>).detail
  if (!detail?.info) return
  const { info: { uuid, name, rdns }, provider } = detail
  if (![uuid, name, rdns].every(value => typeof value === 'string' && value.trim())) return
  if (typeof provider?.request !== 'function' || typeof provider.on !== 'function' || typeof provider.removeListener !== 'function') return
  if (wallets.some(wallet => wallet.info.uuid === uuid || wallet.provider === provider)) return
  wallets.push({ info: { uuid, name, rdns }, provider })
})
function discover() {
  window.dispatchEvent(new Event('eip6963:requestProvider'))
}
discover()

export function hasWalletChoice() {
  return wallets.length > 1
}

export async function chooseProvider(signal?: AbortSignal): Promise<EIP1193Provider | 'cancelled' | undefined> {
  discover()
  if (!wallets.length) return (window as Window & { ethereum?: EIP1193Provider }).ethereum
  if (!hasWalletChoice()) return wallets[0].provider

  // The funding page and React apps share one native, keyboard-accessible picker.
  return new Promise(resolve => {
    const trigger = document.activeElement
    const dialog = document.createElement('dialog')
    dialog.className = 'wallet-picker'
    const heading = document.createElement('h2')
    heading.textContent = 'Choose a wallet'
    heading.id = 'wallet-picker-heading'
    dialog.setAttribute('aria-labelledby', heading.id)
    // Plain text only. Names and rdns come from the announcing extension and are not proof of identity.
    const note = document.createElement('p')
    note.textContent = 'Only the wallet you pick is contacted. Connecting shares your address and network, not permission to move funds.'
    dialog.append(heading, note)
    function cancel() {
      finish('cancelled')
    }
    function finish(result: EIP1193Provider | 'cancelled') {
      window.removeEventListener('pagehide', cancel)
      signal?.removeEventListener("abort", cancel)
      dialog.close()
      dialog.remove()
      resolve(result)
      // React re-enables the trigger after the cancelled picker resolves.
      if (result === 'cancelled' && trigger instanceof HTMLElement) {
        requestAnimationFrame(() => {
          if (document.activeElement === document.body && trigger.isConnected) trigger.focus()
        })
      }
    }
    for (const { info, provider } of wallets) {
      const button = document.createElement('button')
      button.textContent = info.name
      const domain = document.createElement('span')
      domain.textContent = 'Announced as ' + info.rdns
      button.append(domain)
      button.onclick = () => finish(provider)
      dialog.append(button)
    }
    const dismiss = document.createElement('button')
    dismiss.textContent = 'Cancel'
    dismiss.onclick = cancel
    dialog.append(dismiss)
    dialog.oncancel = cancel
    window.addEventListener('pagehide', cancel)
    signal?.addEventListener("abort", cancel)
    document.body.append(dialog)
    dialog.showModal()
  })
}
