import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import {
  ArrowUpRight, CircleAlert, CircleCheck, Copy, Eye, EyeOff, FileSearch, History, KeyRound,
  LoaderCircle, LockKeyhole, LogOut, ShieldCheck, Wallet,
} from 'lucide-react'
import { createWalletClient, custom, isHash, type EIP1193Provider, type Hash } from 'viem'
import {
  loadPlaygroundRun, type DecryptedBatchView, type PlaygroundRun,
} from './playgroundBatch'
import { DemoSimulation, ThreeRolePlayground } from './playgroundPanels'
import {
  chain, EXPLORER, formatAmount, inspectTransfer, parseAmount, readTransfer, recipientAddress,
  rpc, TOKEN, UserError, walletRole, type Transfer,
} from './transfer'
import type { Session } from './zama'
import { focusedControl, useWalletFocus } from './focusRescue'
import { chooseProvider } from './providers'
import { LOCAL_DISCONNECT_NOTICE } from './walletHint'
import { useWalletWaitHint } from './useWalletWaitHint'
import { SourceBadge, StatusPill } from './ui'
import '@fontsource-variable/manrope'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './tokens.css'
import './style.css'

const short = (hex: string) => hex.slice(0, 7) + '…' + hex.slice(-5)
const display = (amount: bigint) => formatAmount(amount) + ' cUSDCMock'
// Phase 0 direct ConfidentialTransfer (block 148932991, docs/TESTNET_EVIDENCE.md): one transfer, public receipt.
const sampleTransfer = '0x64d278c7aff30bc080afd115f3ee198af1ed7ed61ddc9d89882e34bead8a14d3'
const sections = [
  { id: 'demo', label: 'Demo' },
  { id: 'proof', label: 'Proof' },
  { id: 'lab', label: 'Transfer lab' },
] as const
// Where a message belongs: next to the control that started the task.
type Scope = 'page' | 'proof' | 'send' | 'inspect' | 'load'
type Problem = { scope: Scope, text: string }

import { awaiting, chainNotAdded, paymentKey, readSubmission, readSubmissionStrict, remember, replacementGuard, userRejected, type Submission } from './recovery'

function App() {
  const [wallet, setWallet] = useState<Session & { provider: EIP1193Provider }>()
  const [recipient, setRecipient] = useState('')
  const [amount, setAmount] = useState('')
  const [balance, setBalance] = useState<bigint>()
  const [pending, setPending] = useState<Submission>(() => readSubmission(paymentKey))
  const [hash, setRawHash] = useState<string>(pending === awaiting ? '' : pending)
  const [submitting, setSubmitting] = useState(false)
  const [transfer, setTransfer] = useState<Transfer>()
  const [sentReceipt, setSentReceipt] = useState<{ hash: Hash, block: bigint }>()
  const [result, setResult] = useState<bigint | 'denied'>()
  const [runState, setRunState] = useState<PlaygroundRun | 'error'>()
  const [runGeneration, setRunGeneration] = useState(0)
  const [decryptedBatch, setDecryptedBatch] = useState<DecryptedBatchView>()
  const [busy, setBusy] = useState('')
  const [busyScope, setBusyScope] = useState<Scope>('page')
  const [problem, setProblem] = useState<Problem>()
  const [section, setSection] = useState(() => location.hash.slice(1))
  const hashInput = useRef<HTMLInputElement>(null)
  const [info, setInfo] = useState('')
  const [copied, setCopied] = useState(false)
  // The control that started a pending wallet connection: the picker and the busy state take focus from it.
  const opener = useRef<HTMLElement | null>(undefined)
  useWalletFocus(busy, Boolean(wallet), opener)
  const setError = useCallback((text: string, scope: Scope = 'page') => {
    setProblem(text ? { scope, text } : undefined)
  }, [])
  const setHash = useCallback((value: string) => {
    setRawHash(value)
    setProblem(current => current?.scope === 'load' ? undefined : current)
    setTransfer(undefined)
    setSentReceipt(undefined)
    setResult(undefined)
    setCopied(false)
  }, [])
  const generation = useRef(0)

  useEffect(() => {
    function onPageHide() {
      generation.current++
      setSubmitting(false)
      setSentReceipt(undefined)
      setBusy('')
    }
    function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted) return
      try {
        const latest = readSubmissionStrict(paymentKey)
        setPending(latest)
        setHash(latest === awaiting ? '' : latest)
      } catch {
        setError('Enable session storage to continue.', 'inspect')
      }
    }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [setHash, setError])

  // Keep an inline hash error in view next to its field (the sticky in-page nav can cover the top edge).
  const loadError = problem?.scope === 'load'
  useEffect(() => {
    const input = hashInput.current
    if (!loadError || busy || !input) return
    // Disabled controls lose focus during RPC. Respect navigation away while waiting.
    if (document.activeElement === document.body) input.focus()
    if (document.activeElement === input) document.getElementById('tx-error')?.scrollIntoView({ block: 'nearest' })
  }, [loadError, problem, busy])

  // In-page navigation: native anchors keep Back/Forward; move focus to the section that was opened.
  useEffect(() => {
    function show() {
      const id = location.hash.slice(1)
      setSection(id)
      const target = sections.some(item => item.id === id) ? document.getElementById(id) : null
      if (!target) return
      target.scrollIntoView()
      target.focus({ preventScroll: true })
    }
    // A direct visit (e.g. /playground#demo from the landing CTA) also moves focus to that section, so the
    // first Tab reaches its controls instead of the site header. Sections have no focus ring (.pg-anchor:focus).
    show()
    window.addEventListener('hashchange', show)
    return () => window.removeEventListener('hashchange', show)
  }, [])

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      active = false
      setRunState('error')
    }, 15_000)
    loadPlaygroundRun().then(
      data => { if (active) setRunState(data) },
      () => { if (active) setRunState('error') },
    ).finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer) }
  }, [runGeneration])

  const reset = useCallback(() => {
    generation.current++
    wallet?.close()
    setWallet(undefined)
    setAmount('')
    setRecipient('')
    setBalance(undefined)
    setSentReceipt(undefined)
    setResult(undefined)
    setDecryptedBatch(undefined)
    setSubmitting(false)
    setBusy('')
    setError('')
    setInfo('')
  }, [wallet, setError])

  function disconnect() {
    reset()
    setInfo(LOCAL_DISCONNECT_NOTICE)
  }

  useEffect(() => {
    if (!wallet) return
    const { provider } = wallet
    function onChange() {
      reset()
      setError('Wallet changed. Reconnect to continue. Private amounts have been cleared.')
    }
    function onHide() {
      flushSync(onChange)
    }
    window.addEventListener('pagehide', onHide)
    provider.on('accountsChanged', onChange)
    provider.on('chainChanged', onChange)
    provider.on('disconnect', onChange)
    return () => {
      window.removeEventListener('pagehide', onHide)
      provider.removeListener('accountsChanged', onChange)
      provider.removeListener('chainChanged', onChange)
      provider.removeListener('disconnect', onChange)
      wallet.close()
    }
  }, [wallet, reset, setError])

  // Ignore completions from an old wallet or chain, including delayed decrypts.
  async function run(label: string, task: (current: () => boolean) => Promise<void>, scope: Scope = 'page') {
    if (busy) return
    const ticket = ++generation.current
    const current = () => generation.current === ticket
    setBusy(label)
    setBusyScope(scope)
    setError('')
    setInfo('')
    try {
      await task(current)
    } catch (reason) {
      if (!current()) return
      const rejected = userRejected(reason) || (reason instanceof Error && /reject|denied transaction|cancelled/i.test(reason.message))
      setError(reason instanceof UserError ? reason.message : rejected
        ? 'Wallet request cancelled.'
        : 'Request failed. Check your wallet, network and Zama service. No access decision was verified.', scope)
    } finally {
      if (current()) setBusy('')
    }
  }

  function connect(scope: Scope = 'page') {
    if (busy) return
    opener.current = focusedControl()
    void run('Connecting wallet…', async current => {
      const provider = await chooseProvider()
      if (!current() || provider === 'cancelled') return
      if (!provider?.on || !provider.removeListener || !provider.request) {
        throw new UserError('Open this page in a browser with an injected wallet such as MetaMask.')
      }
      setBusy('Confirm connection in your wallet…')
      const client = createWalletClient({ chain, transport: custom(provider, { retryCount: 0 }) })
      await client.requestAddresses()
      if (!current()) return
      if (await client.getChainId() !== chain.id) {
        if (!current()) return
        try {
          await client.switchChain({ id: chain.id })
        } catch (error) {
          if (!current()) return
          if (!chainNotAdded(error)) throw error
          await client.addChain({ chain })
          if (!current()) return
          if (await client.getChainId() !== chain.id) {
            if (!current()) return
            await client.switchChain({ id: chain.id })
          }
        }
      }
      if (!current()) return
      setBusy('Connecting wallet…')
      const { createSession } = await import('./zama')
      if (!current()) return
      const [account] = await client.getAddresses()
      if (!account || await client.getChainId() !== chain.id) throw new UserError('Select a test account on BSC testnet (97).')
      if (current()) setWallet({ ...createSession(provider, account), provider })
    }, scope)
  }

  function send() {
    if (!wallet || pending || submitting) return
    void run('Encrypting in this browser. The first key download may take a minute…', async current => {
      const to = recipientAddress(recipient, wallet.account)
      const value = parseAmount(amount)
      setSentReceipt(undefined)
      setResult(undefined)
      setSubmitting(true)
      function record(value: typeof awaiting | '') {
        if (value === awaiting) {
          let live: Submission
          try {
            live = readSubmissionStrict(paymentKey)
          } catch {
            throw new UserError('Session storage unavailable. Enable it before submitting a transaction.')
          }
          if (live) {
            setPending(live)
            setHash(live === awaiting ? '' : live)
            throw new UserError('Review the previous transfer before sending again.')
          }
          try {
            remember(paymentKey, value)
          } catch {
            throw new UserError('Session storage unavailable. Enable it before submitting a transaction.')
          }
          setPending(value)
        } else {
          remember(paymentKey, value)
          setPending(value)
        }
      }
      let sent = false
      const tx = await wallet.send(to, value, () => {
        if (!current()) throw new UserError('The wallet session ended.')
        record(awaiting)
        sent = true
        setBusy('Confirm the encrypted transfer in your wallet…')
      }).catch(reason => {
        if (sent && userRejected(reason) && current()) {
          try {
            if (readSubmissionStrict(paymentKey) === awaiting) record('')
          } catch { /* keep pending hold if storage became unreadable */ }
        }
        throw reason
      }).finally(() => { if (current()) setSubmitting(false) })
      if (!current()) return
      if (!sent || !isHash(tx)) throw new UserError('No valid hash returned. Check your wallet activity.')
      let latest: Submission
      try {
        latest = readSubmissionStrict(paymentKey)
      } catch {
        setPending(tx)
        setAmount('')
        setBalance(undefined)
        setHash(tx)
        throw new UserError('Transaction submitted, but session storage is unavailable. Check the hash in BscScan before sending again.')
      }
      if (latest && latest !== awaiting) {
        setPending(latest)
        setAmount('')
        setBalance(undefined)
        setHash(latest)
        throw new UserError('A different transfer is pending. Check wallet history before continuing.')
      }
      setPending(tx)
      setAmount('')
      setBalance(undefined)
      setHash(tx)
      try {
        remember(paymentKey, tx)
      } catch {
        throw new UserError('Transaction submitted, but session storage is unavailable. Check the hash in BscScan before sending again.')
      }
      setBusy('Submitted. Waiting for a BSC testnet receipt…')
      try {
        let tracked: Hash = tx
        const guard = replacementGuard(next => {
          tracked = next
          setPending(next)
          if (current()) setHash(next)
          try { remember(paymentKey, next) } catch { /* keep in-memory hold */ }
        }, () => {
          if (!current()) return false
          try {
            const live = readSubmissionStrict(paymentKey)
            return live === tracked || live === ''
          } catch {
            return true
          }
        })
        const receipt = await rpc.waitForTransactionReceipt({ hash: tx, timeout: 90_000, onReplaced: guard.onReplaced })
        if (!current()) return
        if (guard.changed()) throw new UserError('Transfer cancelled or replaced. Check wallet history before trying again.')
        const parsed = readTransfer(receipt, tracked)
        setHash(parsed.hash)
        setTransfer(parsed)
        setSentReceipt({ hash: parsed.hash, block: parsed.block })
      } catch (reason) {
        if (reason instanceof UserError) throw reason
        throw new UserError('Transaction submitted. Check its hash in BscScan or load the receipt before sending again.')
      }
    }, 'send')
  }

  function load(value: string) {
    const input = value.trim()
    if (!isHash(input)) {
      // Validate locally so the message, aria-invalid and focus stay on the hash field.
      setTransfer(undefined)
      setResult(undefined)
      setError('Paste a full transaction hash starting with 0x (66 characters).', 'load')
      hashInput.current?.focus()
      return
    }
    void run('Reading the public receipt…', async current => {
      setTransfer(undefined)
      setSentReceipt(undefined)
      setResult(undefined)
      try {
        const info = await inspectTransfer(input)
        if (current()) setTransfer(info)
      } catch (reason) {
        if (reason instanceof UserError) throw reason
        throw new UserError('Receipt unavailable. Check the BSC testnet hash and retry after confirmation.')
      }
    }, 'load')
  }

  const role = transfer && wallet ? walletRole(transfer, wallet.account) : undefined
  const locked = Boolean(busy)
  const waitHint = useWalletWaitHint(busy)
  const loadProblem = problem?.scope === 'load' ? problem.text : ''
  const isSample = hash.trim().toLowerCase() === sampleTransfer
  // Busy, info and error messages for one area of the page. Load errors render inline at the hash field instead.
  const notices = (scope: Scope) => <div aria-live="polite" className={'pg-notices pg-notices-' + scope}>
    {busy && busyScope === scope && <p className="notice"><LoaderCircle className="spinner" /> <span>{busy}{waitHint ? ' ' + waitHint : ''}</span></p>}
    {scope === 'page' && info && !busy && !problem && <p role="status" className="notice">{info}</p>}
    {scope !== 'load' && problem?.scope === scope && <p role="alert" className="notice danger">{problem.text}</p>}
  </div>
  return <>
    <header>
      <nav aria-label="Wallet">
        <a href="/" className="brand"><img src="/veil.svg" alt="" width="34" height="34" />VeilPay</a>
        <span className="network"><i />BSC Testnet · 97</span>
        {wallet ? <button className="wallet" onClick={disconnect}
          title={'Disconnect ' + wallet.account + ' in this tab (manage site permissions in your wallet)'}
          aria-label={'Disconnect ' + wallet.account}>
          {short(wallet.account)} <LogOut />
        </button> : <button className="wallet" onClick={() => connect()} disabled={locked}><Wallet /> Connect wallet</button>}
      </nav>
    </header>
    <main onFocusCapture={event => {
      const target = event.target
      if (!target.matches('.pg-anchor :focus-visible')) return
      // Native End scrolling can finish after focus has already moved with Shift+Tab.
      function revealFocus() {
        if (document.activeElement !== target) return
        const bar = document.querySelector('.pg-jump')?.getBoundingClientRect()
        const box = target.getBoundingClientRect()
        const inset = bar && box.left < bar.right && box.right > bar.left ? Math.max(0, bar.bottom) : 0
        if (box.top < inset || box.bottom > window.innerHeight) {
          target.scrollIntoView({ block: 'center', behavior: 'instant' })
        }
      }
      requestAnimationFrame(revealFocus)
      // Watch only the current keyboard scroll, never a subsequent user gesture.
      const guard = new AbortController()
      const cancel = () => guard.abort()
      for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart']) {
        window.addEventListener(type, cancel, { signal: guard.signal, passive: true })
      }
      document.addEventListener('scrollend', revealFocus, { signal: guard.signal })
      window.setTimeout(cancel, 600)
    }}>
      <p className="label"><a href="/app">Dashboard</a> &nbsp;/&nbsp; <a href="/employee">Employee portal</a> &nbsp;/&nbsp; Privacy playground</p>
      <h1 tabIndex={-1}>Privacy playground</h1>
      <p className="intro">Run the payroll demo without a wallet, check the recorded testnet run from three roles, or send a direct cUSDCMock transfer.</p>
      <nav className="pg-jump" aria-label="On this page">
        {sections.map(({ id, label }, index) => <a key={id} href={'#' + id}
          aria-current={section === id ? 'location' : undefined}><span aria-hidden="true">{index + 1}</span>{label}</a>)}
      </nav>
      {notices('page')}
      <DemoSimulation />
      <ThreeRolePlayground
        wallet={wallet}
        busy={locked}
        runState={runState}
        onRunLoaded={setRunState}
        onRefreshRun={() => { setError(''); setDecryptedBatch(undefined); setRunState(undefined); setRunGeneration(n => n + 1) }}
        onConnect={() => connect('proof')}
        onRunTask={(label, task) => void run(label, task, 'proof')}
        decrypted={decryptedBatch}
        setDecrypted={setDecryptedBatch}
        status={notices('proof')}
      />
      <section id="lab" className="pg-lab pg-anchor" aria-labelledby="pg-lab-title" tabIndex={-1}>
        <div className="pg-lab-head">
          <div className="pg-lab-tags">
            {wallet ? <SourceBadge source="connected">Connected wallet · live testnet</SourceBadge>
              : <StatusPill tone="info">No wallet connected · BSC Testnet</StatusPill>}
            <span className="pg-kicker">Standalone token lab · No duplicate protection</span>
          </div>
          <h2 id="pg-lab-title">Direct confidential transfer (ERC-7984)</h2>
          <p>Unlike <code>VeilPayrollBatch</code> (which tracks encrypted paid amounts and protects retries), this lab sends a direct one-off <code>cUSDCMock</code> transfer and inspects its single receipt.</p>
        </div>
        <div className="panels">
          <section>
            <h2><LockKeyhole /> Send a payment</h2>
            <div className="balance">
              <span>My balance</span>
              {balance !== undefined && <strong>{display(balance)}</strong>}
              <button className="link" disabled={!wallet || locked} onClick={() => {
                if (balance !== undefined) return setBalance(undefined)
                if (wallet) void run('Authorize private balance access in your wallet…', async current => {
                  const value = await wallet.balance()
                  if (current()) setBalance(value)
                }, 'send')
              }}>{balance === undefined ? <><Eye /> Reveal</> : <><EyeOff /> Hide</>}</button>
            </div>
            <form autoComplete="off" onSubmit={event => { event.preventDefault(); send() }}>
              <label htmlFor="recipient">Recipient address</label>
              <input id="recipient" value={recipient} onChange={e => setRecipient(e.target.value)} required
                disabled={!wallet || locked} placeholder="0x…" spellCheck={false} />
              <label htmlFor="amount">Amount</label>
              <div className="amount">
                <input id="amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)}
                  disabled={!wallet || locked} required placeholder="0.00" maxLength={27} />
                <span>cUSDCMock</span>
              </div>
              <button className="primary" disabled={locked || !wallet || Boolean(pending) || submitting}><LockKeyhole /> Encrypt and send</button>
            </form>
            {notices('send')}
            {sentReceipt && <div className="notice send-receipt" role="status">
              <CircleCheck />
              <span>
                Receipt confirmed · Block {String(sentReceipt.block)}. Decrypt in{' '}
                <a href="#inspect-receipt">Inspect a receipt</a> to verify the actual amount — a confirmed receipt can still mean zero tokens moved.
              </span>
            </div>}
            <p>{wallet ? 'Use a test wallet with tBNB for gas and cUSDCMock for payments.' : 'Connect a test wallet in the header to send. It needs tBNB for gas and cUSDCMock for payments.'}{' '}
              <a href="/fund.html">Get test tokens <ArrowUpRight /></a></p>
          </section>
          <section id="inspect-receipt">
            <h2><FileSearch /> Inspect a receipt</h2>
            {pending && <div className="recovery">
              <p>Review the previous transfer before sending again. Check its status and actual amount.</p>
              {pending === awaiting ? <p>Check your wallet history. The signing outcome is unknown.</p> :
                <a href={EXPLORER + '/tx/' + pending} target="_blank" rel="noreferrer">{pending}</a>}
              <div className="row">
                <button disabled={locked || pending === awaiting} onClick={() => {
                  setHash(pending)
                }}>Use hash</button>
                <button disabled={locked || submitting} onClick={() => {
                  let live: Submission
                  try {
                    live = readSubmissionStrict(paymentKey)
                  } catch {
                    return setError('Enable session storage to continue.', 'inspect')
                  }
                  if (live !== pending) {
                    setPending(live)
                    setHash(live === awaiting ? '' : live)
                    return
                  }
                  try { remember(paymentKey, '') } catch { return setError('Enable session storage to continue.', 'inspect') }
                  setPending('')
                  setSentReceipt(undefined)
                }}>I checked the receipt</button>
              </div>
            </div>}
            <form noValidate onSubmit={event => {
              event.preventDefault()
              load(hash)
            }}>
              <label htmlFor="tx">Transaction hash</label>
              <div className="row">
                <input id="tx" ref={hashInput} value={hash} placeholder="0x…" required spellCheck={false} disabled={locked}
                  aria-invalid={loadProblem ? true : undefined}
                  aria-describedby={loadProblem ? 'tx-error tx-hint' : 'tx-hint'}
                  onChange={e => setHash(e.target.value)} />
                <button disabled={locked}>Load</button>
              </div>
              {loadProblem && <p id="tx-error" role="alert" className="field-error"><CircleAlert aria-hidden="true" />{loadProblem}</p>}
              <p id="tx-hint" className="field-hint">{isSample
                ? 'Sample: the recorded Phase 0 direct transfer on BSC Testnet (17 Dec 2026, block 148,932,991).'
                : 'Paste a BSC Testnet transaction hash. Reading a public receipt needs no wallet.'}</p>
              <button type="button" className="link pg-sample" disabled={locked} onClick={() => {
                setHash(sampleTransfer)
                load(sampleTransfer)
              }}><History /> Load sample direct transfer</button>
            </form>
            {notices('load')}
            {transfer ? <>
              <div className="row meta">
                <a href={EXPLORER + '/tx/' + transfer.hash} target="_blank" rel="noreferrer">
                  Block {String(transfer.block)} <ArrowUpRight />
                </a>
                <button className="link" onClick={() => void navigator.clipboard.writeText(transfer.hash)
                  .then(() => setCopied(true)).catch(() => setError('Copy the transaction hash from the field above.', 'inspect'))}>
                  <Copy />{copied ? 'Copied' : 'Copy hash'}
                </button>
              </div>
              <dl>
                <dt>Sender</dt><dd>{transfer.from}</dd>
                <dt>Recipient</dt><dd>{transfer.to}</dd>
                <dt>Encrypted amount handle</dt><dd>{transfer.handle}</dd>
              </dl>
              <p>{role ? 'Connected as ' + role.toLowerCase() + '. ' : 'Connect a wallet to check access. '}
                A confirmed receipt can still mean zero tokens moved.</p>
              {result === undefined ? <button className="primary" disabled={!wallet || locked} onClick={() => {
                if (wallet) void run('Requesting access. Sign the decryption permit if prompted…', async current => {
                  const answer = await wallet.decrypt(transfer)
                  if (current()) setResult(answer)
                }, 'inspect')
              }}><KeyRound />{role === 'Observer' ? 'Test observer access' : 'Decrypt actual amount'}</button>
              : <div className="notice" role="status">
                {result === 'denied' ? <><ShieldCheck /> Observer access denied by Zama.</>
                  : <><strong>Transferred {display(result)}</strong><button className="link" onClick={() => setResult(undefined)}>Hide</button></>}
              </div>}
            </> : <div className="empty">
              <ShieldCheck />
              <h3>Public receipt, private amount</h3>
              <p>Send a payment, paste its hash or load the sample. Anyone can inspect the addresses and encrypted handle without a wallet.</p>
            </div>}
            {notices('inspect')}
          </section>
        </div>
      </section>
      <footer>
        <span><CircleCheck /> Test tokens only</span>
        <a href={EXPLORER + '/address/' + TOKEN} target="_blank" rel="noreferrer">cUSDCMock contract <ArrowUpRight /></a>
      </footer>
    </main>
  </>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
