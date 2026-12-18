import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createWalletClient, custom, getAddress, type Address, type EIP1193Provider } from 'viem'
import { focusedControl, useWalletFocus } from './focusRescue'
import { chooseProvider, hasWalletChoice } from './providers'
import { chainNotAdded, userRejected } from './recovery'
import { chain } from './transfer'
import { LOCAL_DISCONNECT_NOTICE } from './walletHint'

export type Connection = { account: Address, provider: EIP1193Provider, active: () => boolean }

type State = {
  connection?: Connection
  account?: Address
  busy?: boolean
  awaitingWallet?: boolean
  switchProvider?: EIP1193Provider
  message?: string
  info?: string
}

export function useWallet(onConnected: () => void) {
  const [state, setState] = useState<State>({})
  const stop = useRef(() => {})
  // The control that started the pending attempt: the picker and the busy state take focus from it.
  const opener = useRef<HTMLElement | null>(undefined)
  useEffect(() => () => stop.current(), [])
  useWalletFocus(state.busy, Boolean(state.connection), opener)

  function disconnect() {
    stop.current()
    setState({ info: LOCAL_DISCONNECT_NOTICE })
  }

  async function connect(switchProvider?: EIP1193Provider) {
    if (state.busy) return
    opener.current = focusedControl()
    stop.current()
    let active = true
    stop.current = () => { active = false }
    setState({ ...state, info: undefined, busy: true })
    // A network retry must target the same wallet that granted account access.
    const provider = switchProvider ?? await chooseProvider()
    if (!active) return
    if (provider === 'cancelled') {
      setState(state)
      return
    }
    if (!provider?.on || !provider.removeListener || !provider.request) {
      setState({ message: 'Open this page in a browser with an injected wallet such as MetaMask.' })
      return
    }
    setState({ switchProvider, busy: true, awaitingWallet: true })
    const client = createWalletClient({ chain, transport: custom(provider, { retryCount: 0 }) })
    // The initial permission grant or network switch can itself fire change events.
    // Read the live account and chain afterwards, then invalidate any pending reads.
    let requesting = true
    function changed() {
      if (!requesting) lost()
    }
    function lost() {
      if (!active) return
      stop.current()
      setState({ message: 'Wallet changed or disconnected. Reconnect to check your account and network.' })
    }
    function hide() {
      // A page restored from the back/forward cache must not reveal the old wallet's values.
      flushSync(lost)
    }
    stop.current = () => {
      active = false
      window.removeEventListener('pagehide', hide)
      provider.removeListener('accountsChanged', changed)
      provider.removeListener('chainChanged', changed)
      provider.removeListener('disconnect', lost)
    }
    try {
      window.addEventListener('pagehide', hide)
      provider.on('accountsChanged', changed)
      provider.on('chainChanged', changed)
      provider.on('disconnect', lost)
      if (switchProvider) {
        if (await client.getChainId() !== chain.id) {
          if (!active) return
          try {
            await client.switchChain({ id: chain.id })
          } catch (reason) {
            if (!active) return
            if (!chainNotAdded(reason)) throw reason
            await client.addChain({ chain })
            if (!active) return
            if (await client.getChainId() !== chain.id) {
              if (!active) return
              await client.switchChain({ id: chain.id })
            }
          }
        }
      } else await client.requestAddresses()
      if (!active) return
      requesting = false
      const [[address], id] = await Promise.all([client.getAddresses(), client.getChainId()])
      if (!active) return
      if (id !== chain.id) {
        stop.current()
        setState({ switchProvider: provider, message: 'Wrong network. Switch to BSC Testnet (chain 97) to continue.' })
      } else if (!address) {
        stop.current()
        setState({ message: 'No account selected. Choose a disposable test account and reconnect.' })
      } else {
        const account = getAddress(address)
        setState({ account, connection: { account, provider, active: () => active } })
        onConnected()
      }
    } catch (reason) {
      if (!active) return
      stop.current()
      setState({
        switchProvider,
        message: userRejected(reason)
          ? 'Wallet request cancelled. You can try again.'
          : 'Check your wallet connection and select BSC Testnet (chain 97), then try again.',
      })
    }
  }

  const wrongChain = Boolean(state.switchProvider)
  return { ...state, wrongChain, canReselect: wrongChain && hasWalletChoice(), connect: () => connect(state.switchProvider), changeWallet: () => connect(), disconnect }
}

export type WalletState = ReturnType<typeof useWallet>
