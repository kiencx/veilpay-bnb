import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowUpRight, BookOpen, Check, ChevronRight, CircleAlert, Coins, FileText, FlaskConical,
  Landmark, LayoutDashboard, LoaderCircle, LockKeyhole, Menu, ReceiptText, RefreshCw, ShieldCheck,
  Users, Wallet, X, Plus, CalendarDays, FileLock2, Eye, Search, CircleX, Network as Network2, Puzzle,
} from 'lucide-react'
import { zeroHash, type Address } from 'viem'
import { loadBatch, type Batch } from './batch'
import { batchAddress, contractUrl, number, periodName, record, short, transactions, txUrl } from './record'
import { AddressText, Avatar, Brand, Network, SourceBadge, WalletButton } from './ui'
import { useFocusRescue } from './focusRescue'
import { useWallet, type WalletState } from './wallet'
import { useWalletWaitHint } from './useWalletWaitHint'
import { EmployeePortal } from './employee'
import { Payroll } from './payroll'
import { detailPeriod, docs, employee, employees, employerPage, newPayroll, pageTitle, payroll, treasury } from './payrollRoutes'

const VaultPage = lazy(() => import('./vaultPage'))

function WalletAlert({ wallet, icon }: { wallet: WalletState, icon?: boolean }) {
  const waitHint = useWalletWaitHint(wallet.awaitingWallet ? 'Confirm wallet request' : '')
  if (waitHint) return <p className="checked" role="status"><LoaderCircle className="spinner" /> {waitHint}</p>
  if (wallet.message) return <p className="alert" role="alert">
    {icon && <CircleAlert />}
    <span>{wallet.message} {wallet.canReselect && <button type="button" className="text-link" onClick={wallet.changeWallet}>Change wallet</button>}</span>
  </p>
  if (wallet.info) return <p className="checked" role="status"><ShieldCheck /> {wallet.info}</p>
  return null
}

// Remedies stay visible next to the button. The one matching the current wallet message is highlighted.
const remedies = [
  { match: /cancelled/i, Icon: CircleX, title: 'Request rejected',
    text: 'For a rejected connection, select Connect wallet and review the new request.' },
  { match: /no account selected|check your wallet connection/i, Icon: LockKeyhole, title: 'Wallet locked or no popup',
    text: 'Unlock your wallet extension and try again. If no popup appears, click the extension icon in the browser toolbar.' },
  { match: /wrong network/i, network: true, Icon: Network2, title: 'Wrong network',
    text: 'Select Switch to BSC Testnet to use chain 97.' },
  { match: /injected wallet/i, Icon: Puzzle, title: 'No wallet found',
    text: 'Install a wallet extension such as MetaMask, or open this page in a browser that has one. You can still continue without a wallet.' },
]

function Connect({ wallet }: { wallet: WalletState }) {
  const message = wallet.wrongChain ? 'Wrong network' : wallet.message ?? ''
  return <main className="connect">
    <Brand />
    <div className="connect-layout">
      <section className="connect-card" aria-labelledby="connect-title">
        <span className="wallet-mark"><Wallet /></span>
        <h1 id="connect-title" tabIndex={-1}>Connect a test wallet</h1>
        <p className="connect-lead">Connecting grants no permission to move funds. It only shares your public address and network with this page.</p>
        <ul className="connect-facts">
          <li><Eye /><span><strong>Shared:</strong> your address and network, to find your payroll runs and payslips.</span></li>
          <li><ShieldCheck /><span><strong>Not shared:</strong> any right to move tokens. Every transaction, operator grant and decryption permit asks you separately in your wallet.</span></li>
          <li><RefreshCw /><span><strong>Memory only:</strong> reloading clears private amounts and asks you to reconnect.</span></li>
        </ul>
        <div className="chain-note"><Network /><span>Test accounts only</span></div>
        <WalletButton wallet={wallet} />
        <WalletAlert wallet={wallet} />
        <a className="text-link" href="/app">Continue without a wallet <ChevronRight /></a>
      </section>
      <section className="connect-help" aria-labelledby="connect-help-title">
        <h2 id="connect-help-title">If connecting fails</h2>
        <ul>{remedies.map(({ match, Icon, title, text, network }) =>
          <li key={title} className={match.test(message) ? 'is-current' : undefined}>
            <Icon /><span><strong>{title}</strong>{text}{network && wallet.canReselect && ' Or select Change wallet to pick another extension.'}</span>
          </li>)}
        </ul>
        <p>If several wallets are installed, VeilPay asks which one to use and contacts only that one.</p>
      </section>
    </div>
    <a href="/"><ArrowLeft /> Back home</a>
  </main>
}

function Sidebar({ path, close }: { path: string, close?: () => void }) {
  const current = detailPeriod(path) ? payroll : path
  const prefix = path === '/app' ? '' : '/app'
  return <div className="sidebar">
    <div className="side-brand"><Brand />{close && <button className="icon-btn" aria-label="Close menu" onClick={close}><X /></button>}</div>
    <nav aria-label="Workspace" onClick={close}>
      <span className="caption">Workspace</span>
      <a href={prefix || '#overview'}><LayoutDashboard /> Overview</a>
      <a href={newPayroll} aria-current={current === newPayroll ? 'page' : undefined}><Plus /> New payroll</a>
      <a href={employees} aria-current={current === employees ? 'page' : undefined}><Users /> Employees</a>
      <a href={payroll} aria-current={current === payroll ? 'page' : undefined}><CalendarDays /> Payroll history</a>
      <a href="/app/vault" aria-current={current === '/app/vault' ? 'page' : undefined}><ShieldCheck /> Monthly vault</a>
      <a href={treasury} aria-current={current === treasury ? 'page' : undefined}><Landmark /> Treasury</a>
      <a href={employee} aria-current={current === employee ? 'page' : undefined}><FileLock2 /> Employee portal</a>
      <span className="caption">Recorded test run</span>
      <a href={prefix + '#ledger'}><FileText /> Payroll ledger</a>
      <a href={prefix + '#transactions'}><ReceiptText /> Transactions</a>
      <span className="caption">Test tools</span>
      <a href="/playground"><FlaskConical /> Privacy playground</a>
      <a href="/fund.html"><Coins /> Get test tokens</a>
      <a href={docs}><BookOpen /> Documentation</a>
    </nav>
    <a className="side-bottom" href={contractUrl} rel="noreferrer" target="_blank">Batch contract <ArrowUpRight /></a>
  </div>
}

function Masked({ handle }: { handle: string }) {
  return <details className="handle">
    <summary><LockKeyhole /> Encrypted <ChevronRight /></summary>
    <code>{handle}</code>
  </details>
}

function Ledger({ batch, account }: { batch: Batch, account?: Address }) {
  const [stage, setStage] = useState<'settle' | 'retry'>('settle')
  const [mine, setMine] = useState(false)
  const attempt = batch[stage]
  const entries = attempt.entries.filter(({recipient}) => !mine || account === record.employer || account === recipient)
  return <section className="surface ledger" id="ledger">
    <div className="section-title">
      <h2>Payroll ledger</h2>
      <div className="segmented" role="group" aria-label="Receipt">
        <button aria-pressed={stage === 'settle'} onClick={() => setStage('settle')}>Settlement</button>
        <button aria-pressed={stage === 'retry'} onClick={() => setStage('retry')}>Retry</button>
      </div>
    </div>
    {account && <label className="filter"><input type="checkbox" checked={mine} onChange={event => setMine(event.target.checked)} />
      Only entries for my wallet</label>}
    {entries.length > 0 ? <table>
      <thead><tr><th>Recipient</th><th>Actual payment</th></tr></thead>
      <tbody>{entries.map(({ recipient, handle }) => <tr key={recipient}>
        <th scope="row"><span className="account"><Avatar address={recipient} /><code title={recipient}>{short(recipient)}</code></span></th>
        <td><Masked handle={handle} /></td>
      </tr>)}</tbody>
    </table> : <div className="empty" role="status">
      <Users /><p>This wallet has no entries in the recorded run.</p>
      <button className="text-link" onClick={() => setMine(false)}>Show all recipients</button>
    </div>}
    <div className="receipt-details">
      <span>Block {number(attempt.block)}</span>
      <a className="text-link" href={txUrl(attempt.hash)} target="_blank" rel="noreferrer">View receipt <ArrowUpRight /></a>
    </div>
    <p>Expand an encrypted field to inspect its public handle. A receipt alone can’t confirm how much moved.</p>
  </section>
}

// One request feeds every archived region; each region still says in text what it is waiting for.
function Run({ batch, account, retry }: { batch?: Batch | 'error', account?: Address, retry: () => void }) {
  const data = batch === 'error' ? undefined : batch
  const wait = <strong className="region-wait">{batch ? 'Unavailable' : 'Checking…'}</strong>
  const max = data ? Math.max(Number(data.settle.gasUsed), Number(data.retry.gasUsed)) : 1
  return <>
    <div className="metrics surface" aria-busy={!batch}>
      <div><span>Employer treasury</span>{!data ? wait : data.treasury === zeroHash ? <strong>No handle</strong> : <Masked handle={data.treasury} />}</div>
      <div><span>Monthly payroll</span>{data ? <Masked handle={data.summary.totalSalary} /> : wait}</div>
      <div><span>Recipients</span>{data ? <strong><Users /> {data.settle.entries.length}</strong> : wait}</div>
      <div><span>Budget check</span>{data ? <Masked handle={data.summary.budgetValid} /> : wait}</div>
    </div>
    <div className="dashboard-grid">
      {data ? <Ledger batch={data} account={account} key={account} /> : <section className="surface ledger" id="ledger">
        <h2>Payroll ledger</h2>
        {batch ? <div className="pending" role="alert">
          <CircleAlert /> Couldn’t verify the payroll run. Check your connection or inspect the recorded transactions below.
          <button className="btn pale" onClick={retry}>Try again</button>
        </div> : <div className="pending" role="status"><LoaderCircle className="spinner" /> Checking receipts on BSC Testnet…</div>}
      </section>}
      <section className="surface analytics" aria-busy={!batch}>
        <h2>Gas usage</h2>
        <p>Transaction costs in gas units</p>
        {data ? ([['Settlement', data.settle], ['Retry', data.retry]] as const).map(([label, attempt]) =>
          <div className="bar" key={label}>
            <div>{label} <code>{number(attempt.gasUsed)}</code></div>
            <div aria-hidden="true"><i style={{ width: Number(attempt.gasUsed) * 100 / max + '%' }} /></div>
          </div>) : <p className="region-wait">{batch ? 'Gas data unavailable.' : 'Reading gas from receipts…'}</p>}
        <div className="privacy"><ShieldCheck /><span><strong>Private amounts</strong>Addresses, block times and encrypted handles are public.</span></div>
      </section>
    </div>
  </>
}

const labels = {
  deploy: 'Deploy contract', create: 'Create run', increase: 'Update budget', grant: 'Approve operator',
  settle: 'Attempt settlement', retry: 'Retry settlement', revoke: 'Revoke operator',
}

function History() {
  return <section className="surface history" id="transactions">
    <h2>Recorded transactions</h2>
    <p>All seven transactions in this test run. Open a hash to inspect it on BscScan.</p>
    <ol>{Object.entries(transactions).map(([stage, hash], index) => <li key={hash}>
      <a href={txUrl(hash)} target="_blank" rel="noreferrer">
        <span><code>0{index + 1}</code> {labels[stage as keyof typeof labels]}</span>
        <span><code>{short(hash)}</code><ArrowUpRight /></span>
      </a>
    </li>)}</ol>
  </section>
}

function Dashboard({ wallet }: { wallet: WalletState }) {
  const [batch, setBatch] = useState<Batch | 'error'>()
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      active = false
      setBatch('error')
    }, 15_000)
    loadBatch().then(data => {
      if (active) setBatch(data)
    }, () => {
      if (active) setBatch('error')
    }).finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer) }
  }, [generation])
  useEffect(() => {
    // The first render precedes the asynchronous receipt checks.
    if (batch && (location.hash === '#transactions' || location.hash === '#ledger')) {
      document.getElementById(location.hash.slice(1))?.scrollIntoView()
    }
  }, [batch])
  function refresh() {
    setBatch(undefined)
    setGeneration(value => value + 1)
  }
  return <>
    <div className="page-title">
      <div>
        <span className="caption">Workspace</span>
        <h1 tabIndex={-1}>Payroll overview</h1>
        <p>Start with your role. The archived {periodName} test run below is public evidence, not your wallet’s data.</p>
      </div>
    </div>
    {wallet.account && <p className="overview-note">
      <SourceBadge source="connected" /> <code title={wallet.account}>{short(wallet.account)}</code>
      <span>Open <a className="text-link" href={payroll}>My payroll history</a>, <a className="text-link" href={treasury}>Treasury</a> or <a
        className="text-link" href={employee}>Employee portal</a> for this wallet. Showing the public recorded {periodName} test run. Nothing is decrypted here.</span>
    </p>}
    <section className="surface onboard" aria-labelledby="onboard-title">
      <div className="section-title">
        <div>
          <span className="caption">Start here</span>
          <h2 id="onboard-title">Explore VeilPay by role</h2>
        </div>
        <a className="text-link" href={docs}>Read privacy docs <ChevronRight /></a>
      </div>
      <div className="onboard-grid">
        <div className="onboard-card">
          <Landmark />
          <strong>Employer</strong>
          <span>Encrypt salaries and a budget, grant a 10-minute operator, then settle and retry.</span>
          <p className="onboard-actions"><a className="btn" href={newPayroll}><Plus /> Create payroll</a>
            <a className="text-link" href={payroll}>Payroll history</a></p>
        </div>
        <div className="onboard-card">
          <FileLock2 />
          <strong>Employee</strong>
          <span>Find your locked payslip, decrypt only your own amounts and print or save a PDF.</span>
          <p className="onboard-actions"><a className="btn pale" href={employee}><Search /> Find my payslip</a></p>
        </div>
        <div className="onboard-card">
          <Eye />
          <strong>Observer</strong>
          <span>Addresses, months, timing and gas are public. Amounts are not. Compare all three roles.</span>
          <p className="onboard-actions"><a className="btn pale" href="/playground#proof">See what is public <ChevronRight /></a></p>
        </div>
      </div>
    </section>
    <section className="archive" aria-labelledby="archive-title" tabIndex={-1} data-focus-anchor>
      <div className="archive-head">
        <div>
          <SourceBadge source="recorded">Recorded testnet run · archived</SourceBadge>
          <h2 id="archive-title">{periodName} payroll run</h2>
          <dl className="archive-facts">
            <div><dt>Employer</dt><dd><AddressText value={record.employer} /></dd></div>
            <div><dt>Contract</dt><dd><AddressText value={batchAddress} /></dd></div>
          </dl>
          <p>cUSDCMock on BSC Testnet. Public data only, not your connected wallet.</p>
        </div>
        <button className="btn pale" disabled={!batch} onClick={refresh}>
          <RefreshCw className={!batch ? 'spinner' : ''} /> Refresh
        </button>
      </div>
      {batch && batch !== 'error' && <div className="checked" role="status"><Check /> Contract and receipts checked on chain 97</div>}
      <Run batch={batch} account={wallet.account} retry={refresh} />
      <History />
    </section>
  </>
}

export function Workspace({ initialPath }: { initialPath: string }) {
  const drawer = useRef<HTMLDialogElement>(null)
  const [path, setPath] = useState(initialPath)
  const [main, setMain] = useState<HTMLElement | null>(null)
  useFocusRescue(main)
  const wallet = useWallet(() => {
    if (path === '/connect') navigate('/app', true)
  })
  function navigate(next: string, replace = false) {
    if (replace) history.replaceState(null, '', next)
    else if (next !== location.pathname + location.hash) history.pushState(null, '', next)
    setPath(next)
    window.scrollTo(0, 0)
  }
  useEffect(() => {
    const change = () => setPath(location.pathname.replace(/\/+$/, ''))
    window.addEventListener('popstate', change)
    return () => window.removeEventListener('popstate', change)
  }, [])
  useEffect(() => {
    document.title = pageTitle(path) + ' · VeilPay'
  }, [path])
  if (path === '/connect') return <Connect wallet={wallet} />
  const employer = employerPage(path)
  return <div className="workspace" id={path === '/app' ? 'overview' : undefined} onClick={event => {
    // Keep the connected wallet and an in-memory roster across workspace links only.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = event.target instanceof Element && event.target.closest('a')
    if (!link || link.target || link.download || link.origin !== location.origin || link.hash || link.search) return
    if (link.pathname === '/app/vault' || link.pathname === '/app' || link.pathname === employee || employerPage(link.pathname)) {
      event.preventDefault()
      navigate(link.pathname)
    }
  }}>
    <a className="skip-link" href="#main-content">Skip to main content</a>
    <aside><Sidebar path={path} /></aside>
    <dialog className="drawer" ref={drawer} aria-label="Menu"><Sidebar path={path} close={() => drawer.current?.close()} /></dialog>
    <div className="workspace-page">
      <header>
        <button className="icon-btn" aria-label="Open menu" onClick={() => drawer.current?.showModal()}><Menu /></button>
        <Network /><WalletButton wallet={wallet} />
      </header>
      <main id="main-content" tabIndex={-1} ref={setMain}>
        <WalletAlert wallet={wallet} icon />
        {path === '/app/vault' ? <Suspense fallback={<p role="status">Loading vault…</p>}><VaultPage wallet={wallet} /></Suspense> :
          path === employee ? <EmployeePortal wallet={wallet} /> :
          employer ? <Payroll path={path} navigate={navigate} wallet={wallet} /> : <Dashboard wallet={wallet} />}
      </main>
    </div>
  </div>
}
