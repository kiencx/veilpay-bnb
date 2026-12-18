import { awaiting, fundingKey, readSubmission, readSubmissionStrict, remember, replacementGuard, userRejected, type Submission } from './recovery'
import { createWalletClient, custom, isHash, parseAbi, publicActions, type EIP1193Provider } from 'viem'
import { bscTestnet } from 'viem/chains'
import { chooseProvider } from './providers'
import { formatAmount } from './transfer'
import { WALLET_HINT_DELAY_MS, WALLET_WAIT_HINT } from './walletHint'
import '@fontsource-variable/manrope'
import '@fontsource-variable/inter'
import './tokens.css'
import './fund.css'

let selected: EIP1193Provider | undefined
let stopWatching = () => {}
const token = '0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc'
const wrapper = '0xbd875fbc6048461f703691793049da082cef9e78'
const abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function mint(address,uint256)',
  'function approve(address,uint256) returns (bool)',
  'function wrap(address,uint256)',
])
const units = 10000000n
const status = document.querySelector('#status')!
const tx = document.querySelector<HTMLAnchorElement>('#tx')!
const account = document.querySelector('#account')!
// Plain-language states use the body font; only a real address is shown in mono and wraps evenly.
function showAccount(text: string, address = false) {
  account.textContent = text
  account.classList.toggle('address', address)
}
const balance = document.querySelector('#balance')!
const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!
const operations = ['connect','mint','approve','wrap'] as const
let version = 0
let busy = false
let requesting = false
let pending = readSubmission(fundingKey)

// Stepper: Mint → Approve → Wrap. Display only. Buttons keep their own enable rules below.
// State comes from public balances read in this tab, never from storage or the URL.
type Step = 'mint' | 'approve' | 'wrap'
let funds: { amount: bigint, allowance: bigint } | undefined
let working: Step | undefined
let submitted: Step | undefined
let wrapped = false
const next = document.querySelector('#next')!
const stateLabels = { wallet: 'Needs wallet', ready: 'Next', waiting: 'Waiting', done: 'Done', pending: 'Pending', hold: 'On hold' }
function stepState(step: Step): keyof typeof stateLabels {
  if (working === step || (pending && submitted === step)) return 'pending'
  if (!funds) return pending ? 'hold' : 'wallet'
  const { amount, allowance } = funds
  if (step === 'mint') return amount >= units ? 'done' : 'ready'
  if (step === 'approve') return allowance === units ? 'done' : amount >= units ? 'ready' : 'waiting'
  return amount >= units && allowance === units ? 'ready' : wrapped ? 'done' : 'waiting'
}
function paint() {
  const states = (['mint', 'approve', 'wrap'] as const).map(step => {
    const state = stepState(step)
    const item = document.querySelector<HTMLElement>('#step-' + step)!
    item.dataset.state = state
    item.querySelector('.state')!.textContent = state === 'waiting' ? 'After step ' + (step === 'approve' ? 1 : 2) : stateLabels[state]
    return state
  })
  next.textContent = busy ? 'Waiting for your wallet or the network…'
    : pending === awaiting ? 'Next: check your wallet history for an unresolved request.'
    : pending ? 'Next: check the pending transaction below before doing anything else.'
    : !funds ? 'Next: select Connect or refresh to check a test wallet on BSC Testnet (97).'
    : states[2] === 'ready' ? 'Next: wrap 10 USDCMock into confidential cUSDCMock.'
    : states[1] === 'ready' ? 'Next: approve the wrapper for exactly 10 USDCMock.'
    : wrapped ? 'Wrapped 10 cUSDCMock in this tab. Next: decrypt it in Treasury, or mint again to prepare more.'
    : states[0] === 'ready' ? 'Next: mint 10 USDCMock.' : ''
}
function showRecovery() {
  document.querySelector<HTMLElement>('#recovery')!.hidden = !pending || busy
  if (pending || busy) {
    for (const id of operations) button(id).disabled = true
  } else {
    button('connect').disabled = false
  }
  if (pending === awaiting) {
    tx.textContent = ''
    tx.removeAttribute('href')
  } else if (pending) {
    tx.href = 'https://testnet.bscscan.com/tx/' + pending
    tx.textContent = 'Latest transaction ↗ ' + pending
  }
  if (!pending) submitted = undefined
  paint()
}
function record(value: typeof awaiting | '') {
  if (value === awaiting) {
    let live: Submission
    try {
      live = readSubmissionStrict(fundingKey)
    } catch {
      throw Error('Session storage unavailable. Enable it before submitting a transaction.')
    }
    if (live) {
      pending = live
      showRecovery()
      throw Error('Check the previous funding transaction before trying again.')
    }
    remember(fundingKey, value)
    pending = value
    showRecovery()
  } else {
    remember(fundingKey, value)
    pending = value
    showRecovery()
  }
}
button('reconciled').onclick = () => {
  if (busy) return
  let live: Submission
  try {
    live = readSubmissionStrict(fundingKey)
  } catch {
    status.textContent = 'Enable session storage to continue.'
    return
  }
  if (live !== pending) {
    pending = live
    showRecovery()
    return
  }
  try {
    record('')
  } catch {
    status.textContent = 'Enable session storage to continue.'
    return
  }
  reset()
}
window.addEventListener('pageshow', event => {
  if (!event.persisted) return
  try {
    pending = readSubmissionStrict(fundingKey)
  } catch {
    status.textContent = 'Enable session storage to continue.'
  }
  showRecovery()
})
showRecovery()
let picker = new AbortController()
let hintTimer: number | undefined
function clearWaitHint() {
  if (hintTimer !== undefined) {
    window.clearTimeout(hintTimer)
    hintTimer = undefined
  }
}
function startWaitHint(current: number, baseMessage: string) {
  clearWaitHint()
  status.textContent = baseMessage
  hintTimer = window.setTimeout(() => {
    hintTimer = undefined
    if (current === version && busy) {
      status.textContent = baseMessage + ' ' + WALLET_WAIT_HINT
      const rect = status.getBoundingClientRect()
      if (rect.top < window.innerHeight && rect.bottom > 0) status.scrollIntoView({ block: 'nearest' })
    }
  }, WALLET_HINT_DELAY_MS)
}
function reset() {
  clearWaitHint()
  picker.abort()
  picker = new AbortController()
  stopWatching()
  requesting = false
  busy = false
  version++
  showAccount('Refresh wallet')
  balance.textContent = ''
  funds = undefined
  working = undefined
  wrapped = false
  status.textContent = 'Wallet changed. Check any pending transaction before continuing.'
  for (const id of operations) button(id).disabled = Boolean(pending) || id !== 'connect'
  showRecovery()
}
function watch(provider: EIP1193Provider) {
  selected = provider
  function disconnected() {
    if (selected === provider) reset()
  }
  function changed() {
    if (!requesting) disconnected()
  }
  stopWatching = () => {
    selected = undefined
    provider.removeListener?.('accountsChanged', changed)
    provider.removeListener?.('chainChanged', changed)
    provider.removeListener?.('disconnect', disconnected)
    stopWatching = () => {}
  }
  provider.on('accountsChanged', changed)
  provider.on('chainChanged', changed)
  provider.on('disconnect', disconnected)
}
window.addEventListener('pagehide', reset)

async function run(op: typeof operations[number]) {
  if (busy || pending) return
  busy = true
  const current = version
  const shownAccount = account.textContent
  try {
    const provider = op === 'connect' ? await chooseProvider(picker.signal) : selected
    if (current !== version || provider === 'cancelled') return
    if (op !== 'connect') working = op
    for (const id of operations) button(id).disabled = true
    status.textContent = 'Checking wallet…'
    if (op === 'connect') {
      stopWatching()
      showAccount('No wallet connected')
      balance.textContent = ''
      funds = undefined
      wrapped = false
    }
    paint()
    status.scrollIntoView({ block: 'nearest' })
    if (!provider?.on || !provider.request) throw Error('Install an injected wallet such as MetaMask.')
    if (op === 'connect') watch(provider)
    // viem may await a chain check between writeContract and the wallet prompt.
    const client = createWalletClient({ chain: bscTestnet, transport: custom({
      request(args: Parameters<EIP1193Provider['request']>[0]) {
        if (current !== version) throw Error('Wallet session ended.')
        return provider.request(args)
      },
    }, { retryCount: 0 }) }).extend(publicActions)
    if (op === 'connect') {
      requesting = true
      startWaitHint(current, 'Confirm connection in your wallet…')
      try { await client.requestAddresses() }
      finally {
        if (current === version) {
          clearWaitHint()
          requesting = false
        }
      }
      if (current !== version) return
      status.textContent = 'Checking wallet…'
    }
    const [address] = await client.getAddresses()
    if (!address || await client.getChainId() !== 97) throw Error('Connect to BSC Testnet (97) and refresh.')
    if (current !== version) return
    if (op !== 'connect') {
      if (address !== shownAccount) throw Error('Account changed. Refresh before continuing.')
      const call = op === 'wrap'
        ? { address: wrapper, functionName: 'wrap', args: [address, units] } as const
        : op === 'approve'
          ? { address: token, functionName: 'approve', args: [wrapper, units] } as const
          : { address: token, functionName: 'mint', args: [address, units] } as const
      await client.simulateContract({ ...call, abi, account: address })
      if (current !== version) return
      let sent = false
      let tracked: Submission = awaiting
      submitted = op
      record(awaiting)
      sent = true
      startWaitHint(current, 'Review the request in your wallet.')
      const hash = await client.writeContract({ ...call, abi, account: address }).catch(reason => {
        if (sent && userRejected(reason) && current === version) {
          try {
            if (readSubmissionStrict(fundingKey) === awaiting) record('')
          } catch { /* keep pending hold if storage became unreadable */ }
        }
        throw reason
      }).finally(() => {
        if (current === version) clearWaitHint()
      })
      if (current !== version) return
      if (!sent || !isHash(hash)) throw Error('No valid transaction hash returned. Check wallet history before continuing.')
      let latest: Submission
      try {
        latest = readSubmissionStrict(fundingKey)
      } catch {
        pending = hash
        showRecovery()
        throw Error('Transaction submitted, but session storage is unavailable. Check the explorer before continuing.')
      }
      if (latest && latest !== awaiting) {
        pending = latest
        showRecovery()
        throw Error('A different funding transaction is pending. Check wallet history before continuing.')
      }
      tracked = hash
      pending = hash
      showRecovery()
      try {
        remember(fundingKey, hash)
      } catch {
        throw Error('Transaction submitted, but session storage is unavailable. Check the explorer before continuing.')
      }
      if (current !== version) return
      status.textContent = 'Waiting for confirmation…'
      const guard = replacementGuard(next => {
        tracked = next
        pending = next
        showRecovery()
        try { remember(fundingKey, next) } catch { /* keep in-memory hold */ }
      }, () => {
        if (current !== version) return false
        try {
          const live = readSubmissionStrict(fundingKey)
          return live === tracked || live === ''
        } catch {
          return true
        }
      })
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 90000, onReplaced: guard.onReplaced })
      if (current !== version) return
      if (guard.changed()) throw Error('Transaction cancelled or replaced. Review the explorer before continuing.')
      if (
        receipt.transactionHash !== tracked ||
        typeof receipt.blockNumber !== 'bigint' ||
        receipt.blockNumber <= 0n ||
        (receipt.status !== 'success' && receipt.status !== 'reverted')
      ) {
        throw Error('Incomplete receipt. Check the explorer before trying again.')
      }
      try {
        const live = readSubmissionStrict(fundingKey)
        if (live === tracked) record('')
        else if (!live) {
          pending = ''
          showRecovery()
        } else {
          pending = live
          showRecovery()
        }
      } catch {
        throw Error(receipt.status === 'success'
          ? 'Transaction confirmed, but session storage is unavailable. Enable session storage before continuing.'
          : 'Transaction reverted, and session storage is unavailable. Check the explorer before continuing.')
      }
      if (receipt.status !== 'success') throw Error('Transaction reverted. Check the explorer.')
    }
    const [amount, allowance] = await Promise.all([
      client.readContract({address: token, abi, functionName:'balanceOf', args:[address]}),
      client.readContract({address: token, abi, functionName:'allowance', args:[address,wrapper]}),
    ])
    if (current !== version) return
    showAccount(address, true)
    balance.textContent = formatAmount(amount) + ' USDCMock · Wrapper allowance ' + formatAmount(allowance)
    funds = { amount, allowance }
    if (op === 'wrap') wrapped = true
    button('mint').disabled = amount >= units
    button('approve').disabled = amount < units || allowance === units
    button('wrap').disabled = amount < units || allowance !== units
    status.textContent = op === 'connect' ? 'Wallet ready.' : op === 'wrap' ? 'Wrap confirmed. Return to the transfer lab.' : 'Confirmed. Continue to the next step.'
  } catch (error) {
    if (current === version) {
      if (op === 'connect') stopWatching()
      // Action buttons stay disabled after a failure until the wallet is checked again.
      funds = undefined
      status.textContent = userRejected(error) ? 'Wallet request cancelled. You can try again.'
        : error instanceof Error && error.constructor === Error ? error.message : 'Wallet request or network check failed. Check the explorer before refreshing.'
    }
  } finally {
    if (current === version) {
      clearWaitHint()
      busy = false
      working = undefined
      showRecovery()
    }
  }
}
for (const op of operations) button(op).onclick = () => void run(op)
