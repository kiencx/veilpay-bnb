import { useEffect, type ReactNode } from 'react'
import {
  ArrowRight, ArrowUpRight, BookOpen, Coins, FileLock2, FlaskConical, Globe, KeyRound,
  Layers3, LockKeyhole, ShieldAlert, ShieldCheck, TriangleAlert, UserRound, Wallet,
} from 'lucide-react'
import prototypeDeployment from '../../deployments/97.json'
import { docs, employee, newPayroll } from './payrollRoutes'
import {
  addressUrl, batchAddress, contractUrl, number, record, short,
  tokenUrl, transactions, txUrl, underlyingAddress, underlyingUrl,
} from './record'
import { TOKEN } from './transfer'
import { Brand, Network } from './ui'
import './docs.css'

const protoAddress = prototypeDeployment.address
// Every section is reachable from the table of contents in one click, and directly by hash (#contracts is a public deep link).
const toc = [
  ['architecture', 'How it works'],
  ['privacy-model', 'Privacy matrix'],
  ['risks', 'Risks and limits'],
  ['contracts', 'Contract registry'],
  ['walkthrough', 'Testnet guide'],
] as const

// Four-step flow, drawn in HTML/CSS. Each step says where it runs.
const flow = [
  { Icon: LockKeyhole, where: 'Browser', title: 'Encrypt', text: 'Salaries and the budget are encrypted before they leave the page.' },
  { Icon: ShieldCheck, where: 'Payroll contract', title: 'Check budget', text: 'The contract compares the encrypted total with the encrypted budget.' },
  { Icon: Coins, where: 'cUSDCMock', title: 'Settle and retry', text: 'Pays what is still owed, in order. A retry never pays twice.' },
  { Icon: KeyRound, where: 'Each wallet', title: 'Decrypt own amounts', text: 'The employer and each employee decrypt only what they are allowed to see.' },
]

type Access = 'decrypt' | 'own' | 'denied' | 'public'
const accessLabels: Record<Access, string> = {
  decrypt: 'Can decrypt', own: 'Own entry only, after lock', denied: 'Denied (NotEntitledError)', public: 'Public on-chain',
}
const accessIcons = { decrypt: KeyRound, own: UserRound, denied: LockKeyhole, public: Globe }
const roles = [
  { key: 'employer', name: 'Employer', Icon: Wallet, note: 'The wallet that created the run.' },
  { key: 'employee', name: 'Employee', Icon: UserRound, note: 'A recipient on the run. Sees only their own entry.' },
  { key: 'observer', name: 'Public observer', Icon: Globe, note: 'Any other wallet or BscScan visitor.' },
] as const
const matrix: { data: string, access: Record<typeof roles[number]['key'], Access> }[] = [
  { data: 'Draft salaries, before the first settlement', access: { employer: 'decrypt', employee: 'denied', observer: 'denied' } },
  { data: 'Individual salary and actual payment', access: { employer: 'decrypt', employee: 'own', observer: 'denied' } },
  { data: 'Coworkers’ salaries and payments', access: { employer: 'decrypt', employee: 'denied', observer: 'denied' } },
  { data: 'Budget, totals and budget check', access: { employer: 'decrypt', employee: 'denied', observer: 'denied' } },
  { data: 'Wallet addresses, month, timing, gas, handles', access: { employer: 'public', employee: 'public', observer: 'public' } },
]

function AccessCell({ value }: { value: Access }) {
  const Icon = accessIcons[value]
  return <span className={'docs-access ' + value}><Icon aria-hidden="true" />{accessLabels[value]}</span>
}

function Section({ id, caption, title, Icon, children }: {
  id: string, caption: string, title: ReactNode, Icon: typeof Layers3, children: ReactNode,
}) {
  return <section className="surface docs-section" id={id} aria-labelledby={id + '-title'}>
    <span className="caption">{caption}</span>
    <h2 id={id + '-title'}><Icon /> {title}</h2>
    {children}
  </section>
}

export function DocsPage({ header }: { header: React.ReactNode }) {
  useEffect(() => {
    const id = location.hash.slice(1)
    if (toc.some(([key]) => key === id)) document.getElementById(id)?.scrollIntoView()
  }, [])
  return <>
    <a className="skip-link" href="#main-content">Skip to main content</a>
    {header}
    <main id="main-content" tabIndex={-1} className="frame docs-page">
      <section className="docs-hero">
        <span className="eyebrow"><Network /></span>
        <h1>Confidential Payroll Architecture &amp; Privacy Model</h1>
        <p>
          VeilPay runs confidential ERC-7984 payroll on BNB Smart Chain Testnet (chain 97) powered by Zama FHEVM.
          Salaries, budgets, cumulative paid amounts, and budget checks stay encrypted on-chain; only authorized
          wallets can decrypt their scoped handles.
        </p>
        <div className="actions">
          <a className="btn" href="/app">Open dashboard <ArrowRight /></a>
          <a className="btn pale" href="/playground"><FlaskConical /> Privacy playground</a>
        </div>
      </section>

      <div className="docs-layout">
        <nav className="docs-toc" aria-label="On this page">
          <span className="caption">On this page</span>
          <ol>{toc.map(([id, label]) => <li key={id}><a href={'#' + id}>{label}</a></li>)}</ol>
        </nav>

        <div className="docs-content">
          <Section id="architecture" caption="Architecture" title="Four-stage homomorphic payroll flow" Icon={Layers3}>
            <ol className="docs-flow" aria-label="Payroll flow in four steps">
              {flow.map(({ Icon, where, title, text }, index) => <li key={title}>
                <span className="docs-flow-num" aria-hidden="true">{index + 1}</span>
                <Icon className="docs-flow-icon" aria-hidden="true" />
                <span className="docs-flow-where">{where}</span>
                <strong>{title}</strong>
                <span className="docs-flow-text">{text}</span>
              </li>)}
            </ol>
            <details className="docs-details" open>
              <summary>Technical detail for each step</summary>
              <ol className="docs-steps">
                <li>
                  <strong>1. Client-side FHE encryption</strong>
                  <p>
                    Salaries (up to 3 recipients per batch) and the confidential budget are encrypted in the browser
                    using <code>@zama-fhe/sdk</code> WASM with a single zero-knowledge input proof bound to the caller
                    and <code>VeilPayrollBatch</code>. Names and CSV files stay strictly in browser memory.
                  </p>
                </li>
                <li>
                  <strong>2. Encrypted Budget Guard</strong>
                  <p>
                    <code>VeilPayrollBatch</code> widens encrypted salaries into <code>euint128</code> to prevent
                    overflow, checks every salary is strictly positive, and computes <code>budgetValid = FHE.and(allPositive, FHE.le(totalSalary, budget))</code>.
                    Only the employer holds ACL permission for the budget, totals, and validity flag.
                  </p>
                </li>
                <li>
                  <strong>3. Retry-protected ERC-7984 settlement</strong>
                  <p>
                    On settlement, the contract computes <code>remaining = FHE.sub(salary, paid)</code> and{' '}
                    <code>requested = FHE.select(budgetValid, remaining, 0)</code>, calls{' '}
                    <code>confidentialTransferFrom</code> with a 10-minute operator grant, and accumulates the actual
                    amount transferred into encrypted <code>paid</code> and <code>totalPaid</code>. Retrying an already-paid
                    employee moves 0 tokens.
                  </p>
                </li>
                <li>
                  <strong>4. Wallet-scoped decryption &amp; verification</strong>
                  <p>
                    Once settlement starts, each recipient receives immutable ACL access to their own <code>salary</code>{' '}
                    and cumulative <code>paid</code> handles, plus the actual amount for each attempt targeting them. Public observers can audit receipts, addresses, gas, and handles on
                    BscScan, and can test real ACL denial (<code>NotEntitledError</code>) on the Playground.
                  </p>
                </li>
              </ol>
            </details>
          </Section>

          <Section id="privacy-model" caption="Confidentiality & threat boundaries" title="What stays private vs. what is public" Icon={LockKeyhole}>
            <p className="docs-lead">Who can decrypt each value on the payroll contract. Denied means Zama’s ACL refuses the
              decryption with <code>NotEntitledError</code>; a cancelled signature or an RPC failure proves nothing.</p>
            <div className="docs-matrix-table">
              <table className="docs-table">
                <caption className="sr-only">Role permission matrix</caption>
                <thead>
                  <tr><th scope="col">Data</th>{roles.map(role => <th scope="col" key={role.key}>{role.name}</th>)}</tr>
                </thead>
                <tbody>{matrix.map(row => <tr key={row.data}>
                  <th scope="row">{row.data}</th>
                  {roles.map(role => <td key={role.key}><AccessCell value={row.access[role.key]} /></td>)}
                </tr>)}</tbody>
              </table>
            </div>
            {/* Small screens: the same matrix grouped per role. */}
            <div className="docs-matrix-roles">{roles.map(({ key, name, Icon, note }) =>
              <section key={key} className="docs-role" aria-labelledby={'docs-role-' + key}>
                <h3 id={'docs-role-' + key}><Icon aria-hidden="true" /> {name}</h3>
                <p>{note}</p>
                <dl>{matrix.map(row => <div key={row.data}>
                  <dt>{row.data}</dt><dd><AccessCell value={row.access[key]} /></dd>
                </div>)}</dl>
              </section>)}
            </div>
            <div className="docs-callout">
              <ShieldAlert />
              <div>
                <strong>Explicit metadata disclosure</strong>
                <p>
                  VeilPay provides confidential amounts, not wallet anonymity. Sender and recipient addresses, payroll
                  months, batch sizes, public wrap/mint transactions, gas usage, and encrypted handle identifiers remain
                  visible on BscScan. Plaintext values are never stored in <code>localStorage</code>,{' '}
                  <code>sessionStorage</code>, URLs, or telemetry, and are cleared immediately on wallet/network changes
                  or page hide.
                </p>
              </div>
            </div>
          </Section>

          <Section id="risks" caption="Before you rely on it" title="Risks and limits" Icon={TriangleAlert}>
            <ul className="docs-risks">
              <li><strong>Operator access has no amount cap.</strong> Settlement needs <code>setOperator</code> on cUSDCMock for up to
                10 minutes. Until it expires or is revoked, the payroll contract can move any amount of the employer’s cUSDCMock.
                Revoke it after settling.</li>
              <li><strong>Decryption rights are permanent.</strong> Once a run locks, each recipient’s access to their own handles cannot be
                withdrawn.</li>
              <li><strong>Metadata can still leak patterns.</strong> Repeated monthly payments between the same addresses, batch sizes and
                public wrap amounts are visible.</li>
              <li><strong>Depends on Zama’s testnet services.</strong> Encryption proofs and user decryption need the BSC Testnet FHEVM
                relayer and coprocessor to be available.</li>
              <li><strong>Small batches only.</strong> One to three recipients per run, one run per employer wallet each month.</li>
              <li><strong>Testnet prototype.</strong> Hackathon prototype on BSC Testnet (chain 97) using disposable test assets only. Smart
                contracts have not undergone an external security audit and are not intended for mainnet funds. Brand name VeilPay
                is provisional pending public trademark review.</li>
            </ul>
          </Section>

          <Section id="contracts" caption="BSC Testnet · Chain 97" title="Deployed testnet contracts & recorded run" Icon={ShieldCheck}>
            <p className="docs-meta-top">
              <code>VeilPayrollBatch</code> and <code>VeilPayroll</code> are checked locally against expected runtime bytecode hashes in <code>deployments/97-batch.json</code> and <code>deployments/97.json</code> (not BscScan source verification); <code>cUSDCMock</code> and <code>USDCMock</code> are Zama’s pre-deployed BSC Testnet test tokens.
            </p>
            <div className="docs-registry">
              <div>
                <span>VeilPayrollBatch (grouped 1–3 recipients)</span>
                <a className="text-link" href={contractUrl} target="_blank" rel="noreferrer">
                  <code>{batchAddress}</code> <ArrowUpRight />
                </a>
              </div>
              <div>
                <span>cUSDCMock (Zama ERC-7984 confidential wrapper)</span>
                <a className="text-link" href={tokenUrl} target="_blank" rel="noreferrer">
                  <code>{TOKEN}</code> <ArrowUpRight />
                </a>
              </div>
              <div>
                <span>USDCMock (public test ERC-20)</span>
                <a className="text-link" href={underlyingUrl} target="_blank" rel="noreferrer">
                  <code>{underlyingAddress}</code> <ArrowUpRight />
                </a>
              </div>
              <div>
                <span>VeilPayroll (Phase 0 single-recipient prototype)</span>
                <a className="text-link" href={addressUrl(protoAddress)} target="_blank" rel="noreferrer">
                  <code>{protoAddress}</code> <ArrowUpRight />
                </a>
              </div>
            </div>
            <p className="docs-meta">
              Recorded December 2026 test run by disposable employer <code>{short(record.employer)}</code> at settlement
              block {number(record.block)} ·{' '}
              <a className="text-link" href={txUrl(transactions.settle)} target="_blank" rel="noreferrer">
                Settlement tx <ArrowUpRight />
              </a>{' · '}
              <a className="text-link" href={txUrl(transactions.retry)} target="_blank" rel="noreferrer">
                Retry tx <ArrowUpRight />
              </a>{' · '}
              <a className="text-link" href={txUrl(transactions.revoke)} target="_blank" rel="noreferrer">
                Revoke tx <ArrowUpRight />
              </a>
            </p>
          </Section>

          <Section id="walkthrough" caption="Testnet guide" title="Try VeilPay on BSC Testnet (chain 97)" Icon={BookOpen}>
            <div className="docs-links-grid">
              <a className="docs-card" href="/fund.html">
                <Coins />
                <strong>1. Prepare test tokens</strong>
                <span>Mint public USDCMock and wrap into cUSDCMock with a disposable test wallet.</span>
              </a>
              <a className="docs-card" href={newPayroll}>
                <Layers3 />
                <strong>2. Run employer payroll</strong>
                <span>Import CSV, set encrypted budget, approve 10-min operator, settle, retry, and revoke.</span>
              </a>
              <a className="docs-card" href={employee}>
                <FileLock2 />
                <strong>3. Verify as employee</strong>
                <span>Discover locked entries, decrypt only your own salary &amp; payment, and save PDF payslip.</span>
              </a>
              <a className="docs-card" href="/playground">
                <FlaskConical />
                <strong>4. Test observer ACL</strong>
                <span>Compare all three roles side-by-side and observe Zama ACL denial with any other wallet.</span>
              </a>
            </div>
          </Section>
        </div>
      </div>
    </main>
    <footer className="frame site-footer">
      <Brand />
      <span>BSC Testnet only · Use test assets</span>
      <div className="footer-links">
        <a href={docs} aria-current="page">Docs</a>
        <a href="/fund.html">Get test tokens <ArrowUpRight /></a>
      </div>
    </footer>
  </>
}
