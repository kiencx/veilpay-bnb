import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowRight, ArrowUpRight, Check, ChevronRight, Eye, FileLock2, FlaskConical, Layers3,
  LockKeyhole, Menu, ShieldCheck, Wallet, X,
} from 'lucide-react'
import { addressUrl, batchAddress, contractUrl, number, periodName, record, short, transactions, txUrl, underlyingAddress } from './record'
import { TOKEN } from './transfer'
import { Avatar, Brand, Network } from './ui'
import { Workspace } from './workspace'
import { docs, employee, employerPage } from './payrollRoutes'
import '@fontsource-variable/manrope'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './tokens.css'
import './site.css'

function Header({ current }: { current?: string }) {
  const [open, setOpen] = useState(false)
  return <header className="site-header" onKeyDown={event => {
    if (event.key === 'Escape') {
      setOpen(false)
      document.getElementById('menu')?.focus()
    }
  }}>
    <div className="frame">
      <Brand />
      <button id="menu" className="icon-btn" aria-expanded={open} aria-controls="links"
        onClick={() => setOpen(!open)} aria-label={open ? 'Close menu' : 'Open menu'}>{open ? <X /> : <Menu />}</button>
      <nav id="links" aria-label="Main" className={open ? 'open' : ''} onClick={() => setOpen(false)}>
        <a href={current === docs ? '/#how' : '#how'}>How it works</a>
        <a href="/playground">Privacy playground</a>
        <a href={docs} aria-current={current === docs ? 'page' : undefined}>Docs</a>
        <a href={contractUrl} target="_blank" rel="noreferrer">Contract <ArrowUpRight /></a>
      </nav>
      <a className="btn pale" href="/connect"><Wallet /> Connect wallet</a>
    </div>
  </header>
}

function Receipt() {
  return <figure className="receipt-art" aria-label="Recorded payroll receipt on BSC Testnet">
    <svg className="guilloche" viewBox="0 0 840 700" fill="none" aria-hidden="true">
      {Array.from({ length: 46 }, (_, i) => <path key={i}
        d={'M350 320 Q105 320 90 ' + (440 + i * 3) + 'C' + (220 - i * 4) + ' ' + (580 - i * 10) +
          ' ' + (640 + i * 5) + ' ' + (95 - i) + ' ' + (763 - i * 3) + ' ' + (175 + i * 6) +
          'S' + (465 - i * 2) + ' ' + (697 - i * 2) + ' ' + (250 - i * 3) + ' ' + (628 - i * 5) +
          'S' + (65 + i * 4) + ' ' + (11 + i * 4) + ' 586 ' + (90 + i * 3) + ' Q700 130 420 320'}
        stroke="currentColor" strokeWidth=".85" />)}
    </svg>
    <div className="receipt">
      <div className="receipt-top">
        <div><span className="caption">Payroll run</span><h2>{periodName}</h2></div>
        <span className="seal"><LockKeyhole /> Encrypted</span>
      </div>
      <div className="receipt-body">
        <div className="receipt-line labels"><span>Recipient</span><span>Amount · cUSDCMock</span></div>
        {record.recipients.map(address => <div className="receipt-line" key={address}>
          <span title={address}><Avatar address={address} /><code>{short(address)}</code></span>
          <span className="mask"><span aria-hidden="true">••••••</span><LockKeyhole aria-label="Encrypted amount" /></span>
        </div>)}
      </div>
      <figcaption className="receipt-ticket">
        <div><span><Check /> Testnet receipt</span><code>Block {number(record.block)}</code></div>
        <a href={txUrl(transactions.settle)} rel="noreferrer" target="_blank">BscScan <ArrowUpRight /></a>
      </figcaption>
    </div>
  </figure>
}

function Landing() {
  useEffect(() => {
    // On a direct visit the browser can resolve the hash before React mounts.
    if (location.hash === '#how') document.getElementById('how')?.scrollIntoView()
  }, [])
  return <>
    <a className="skip-link" href="#main-content">Skip to main content</a>
    <Header />
    <main id="main-content" tabIndex={-1}>
      <section className="hero">
        <div className="frame">
          <div className="pitch">
            <h1>Pay your team.<br /><em>Keep salaries private.</em></h1>
            <p>Payroll on BNB Chain with salaries encrypted in the browser. The contract checks the budget and pays only what is still owed. Only the employer and each employee can read their amounts.</p>
            <div className="actions">
              <a className="btn hero-cta" href="/playground#demo">
                <FlaskConical /> Try the demo <span className="cta-note">No wallet needed</span> <ArrowRight />
              </a>
              <a className="btn pale" href="/app">Open dashboard <ArrowRight /></a>
            </div>
            <ul className="hero-tags" aria-label="Technology and network">
              <li className="tag-fhe"><LockKeyhole aria-hidden="true" /> Zama FHE</li>
              <li><Network /></li>
            </ul>
            <div className="hero-public">
              <Eye aria-hidden="true" />
              <div>
                <p>Amounts stay encrypted. Wallet addresses, payment timing and gas stay public on-chain.</p>
                <a className="text-link" href="#how">What stays private? <ChevronRight /></a>
              </div>
            </div>
          </div>
          <Receipt />
        </div>
      </section>
      <section className="frame how" id="how">
        <span className="caption">How it works</span>
        <h2>What stays private?</h2>
        <ol>
          <li><FileLock2 /><h3>Encrypted salaries</h3>
            <p>Zama encrypts the amounts before they reach the blockchain. Wallet addresses and payment timing remain public.</p></li>
          <li><Layers3 /><h3>Private budget checks</h3>
            <p>The payroll contract compares the encrypted total with the budget. Only the employer can read the result.</p></li>
          <li><ShieldCheck /><h3>Personal verification</h3>
            <p>After the roster locks, each recipient can decrypt their own salary and actual payment. A receipt alone can’t confirm the amount.</p>
            <a className="text-link" href={employee}>Open employee portal <ChevronRight /></a></li>
        </ol>
        <a className="text-link" href="/app#transactions">Explore the test run <ChevronRight /></a>
      </section>
    </main>
    <footer className="frame site-footer"><Brand /><span>BSC Testnet only · Use test assets</span>
      <div className="footer-links">
        <a href={docs}>Docs</a>
        <a href="/fund.html">Get test tokens <ArrowUpRight /></a>
      </div>
    </footer>
  </>
}

// If the documentation chunk cannot load, the contract registry stays readable from data already in this bundle.
function DocsFallback() {
  return <>
    <Header current={docs} />
    <main id="main-content" tabIndex={-1} className="frame docs-fallback">
      <h1>Documentation</h1>
      <p role="alert">The full documentation couldn’t load. Check your connection and reload. The deployed testnet contracts are below.</p>
      <ul>{([['VeilPayrollBatch', batchAddress], ['cUSDCMock', TOKEN], ['USDCMock', underlyingAddress]] as const).map(([name, address]) =>
        <li key={address}><span>{name}</span>
          <a className="text-link" href={addressUrl(address)} target="_blank" rel="noreferrer"><code>{address}</code> <ArrowUpRight /></a></li>)}
      </ul>
      <a className="btn pale" href={docs}>Reload documentation</a>
    </main>
  </>
}

export function renderSite(path: string) {
  const workspace = path === '/app/vault' || path === '/app' || path === '/connect' || path === employee || employerPage(path)
  const home = path === '/' || path === '/index.html'
  const documentation = path === docs
  if (documentation) document.title = 'Documentation · VeilPay'
  else if (!home && !workspace) document.title = 'Page not found · VeilPay'
  const root = createRoot(document.getElementById('root')!)
  // The long documentation page is its own chunk, so the landing and workspace load less.
  if (documentation) void import('./docsPage').then(({ DocsPage }) =>
    root.render(<StrictMode><DocsPage header={<Header current={docs} />} /></StrictMode>),
  () => root.render(<StrictMode><DocsFallback /></StrictMode>))
  else root.render(<StrictMode>
    {workspace ? <Workspace initialPath={path} /> :
      home ? <Landing /> :
      <main className="missing"><Brand /><h1>Page not found</h1><a className="btn" href="/">Return home</a></main>}
  </StrictMode>)
}
