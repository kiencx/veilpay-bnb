import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight, ArrowUpRight, Check, ChevronRight, CircleAlert, Coins, EyeOff, Fuel,
  KeyRound, Landmark, LoaderCircle, LockKeyhole, RefreshCw, ShieldCheck,
} from 'lucide-react'
import { formatEther, zeroHash } from 'viem'
import { amount, formatOperatorStatus } from './payrollForm'
import { payroll } from './payrollRoutes'
import type { Action, PayrollClient, TreasuryBalance, TreasurySnapshot } from './payrollTypes'
import {
  addressUrl, batchAddress, contractUrl, number, short, tokenUrl, underlyingAddress, underlyingUrl,
} from './record'
import { TOKEN } from './transfer'
import { Avatar, SourceBadge } from './ui'
import type { Connection } from './wallet'
import './treasury.css'

export function formatBnb(wei: bigint) {
  if (wei === 0n) return '0'
  if (wei < 10n ** 12n) return '< 0.000001'
  const [whole, frac] = formatEther(wei).split('.')
  if (!frac) return whole
  const trimmed = frac.slice(0, 6).replace(/0+$/, '')
  return trimmed ? whole + '.' + trimmed : whole
}

export type TreasuryProps = {
  client: PayrollClient
  connection: Connection
  operator?: boolean | 'error'
  operatorUntil?: number
  nowSec: number
  busy: boolean
  blocked: boolean
  checkOperator: () => void
  review: (action: Action) => void
  refresh: () => void
  authorize: (task: () => Promise<void>, label?: string) => void
}

export function TreasuryView({
  client, connection, operator, operatorUntil, nowSec, busy, blocked, checkOperator, review, refresh, authorize,
}: TreasuryProps) {
  const [snapshot, setSnapshot] = useState<TreasurySnapshot | 'error'>()
  const [decrypted, setDecrypted] = useState<TreasuryBalance>()
  const mounted = useRef(false)
  const active = () => mounted.current && connection.active()

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    let current = true
    client.treasury().then(
      data => { if (current && connection.active()) setSnapshot(data) },
      () => { if (current && connection.active()) setSnapshot('error') },
    )
    return () => { current = false }
  }, [client, connection])

  const ready = snapshot !== undefined && snapshot !== 'error' ? snapshot : undefined
  const decrypt = () => {
    if (!ready) return
    authorize(async () => {
      try {
        const value = await client.decryptBalance(ready)
        if (active()) {
          setSnapshot({ block: value.block, bnb: value.bnb, usdc: value.usdc, handle: value.handle })
          setDecrypted(value)
        }
      } catch (reason) {
        if (active()) setDecrypted(undefined)
        throw reason
      }
    }, 'Checking private balance. Sign a decryption permit if prompted…')
  }
  const empty = ready?.handle === zeroHash

  return <>
    {/* Payroll funds first: the confidential balance and the operator access that can move it. */}
    <section className="surface treasury-private" aria-labelledby="treasury-private-title">
      <div className="section-title">
        <div>
          <h2 id="treasury-private-title"><Landmark /> Payroll balance · cUSDCMock</h2>
          <div className="treasury-wallet">
            <SourceBadge source="connected" />
            <span className="account"><Avatar address={connection.account} />
              <code title={connection.account}>{short(connection.account)}</code></span>
            <a className="text-link" href={addressUrl(connection.account)} target="_blank" rel="noreferrer">
              BscScan <ArrowUpRight />
            </a>
          </div>
        </div>
        <div className="header-actions">
          <button className="btn pale" disabled={busy || snapshot === undefined} onClick={refresh}>
            <RefreshCw className={snapshot === undefined ? 'spinner' : ''} /> Refresh balances
          </button>
        </div>
      </div>

      {snapshot === undefined ? (
        <div className="pending" role="status"><LoaderCircle className="spinner" /> Checking balances on BSC Testnet…</div>
      ) : snapshot === 'error' ? (
        <div className="pending" role="alert">
          <CircleAlert /> Couldn’t load treasury balances. Check your wallet and connection.
          <button className="btn pale" onClick={refresh}>Try again</button>
        </div>
      ) : <>
        <div className={'pay-hero treasury-hero treasury-card' + (decrypted || empty ? '' : ' masked')}
          role="group" aria-label="Confidential balance" tabIndex={-1} data-focus-anchor>
          <div className="treasury-hero-main">
            <span className="pay-hero-label">Confidential balance</span>
            {empty ? <strong className="treasury-amount">{amount(0n)} <small>cUSDCMock</small></strong>
              : decrypted ? <strong className="treasury-amount">{amount(decrypted.balance)} <small>cUSDCMock</small></strong>
              : <strong className="treasury-amount treasury-locked"><LockKeyhole /> Encrypted</strong>}
            <p>{empty ? 'No encrypted balance handle initialized for this wallet yet.'
              : decrypted ? 'Shown in this tab only. Hidden when you leave, refresh or switch wallets.'
              : 'Only this wallet can decrypt it. Each check asks for a fresh permit and costs no gas.'}</p>
          </div>
          <div className="treasury-hero-action">
            {empty ? <a className="btn" href="/fund.html"><Coins /> Get test tokens <ArrowUpRight /></a>
              : decrypted ? <button className="btn" disabled={busy} onClick={() => setDecrypted(undefined)}>
                <EyeOff /> Hide balance
              </button>
              : <button className="btn" disabled={busy} onClick={decrypt}><KeyRound /> Decrypt balance</button>}
          </div>
          {!empty && !decrypted && <details className="handle">
            <summary>Ciphertext handle <ChevronRight /></summary>
            <code>{snapshot.handle}</code>
          </details>}
        </div>

        {empty ? <p className="treasury-next">Mint public USDCMock and wrap it into confidential cUSDCMock before settling payroll.</p>
          : decrypted && <div className="pay-verified treasury-warning" role="status">
            <ShieldCheck /> Private balance verified at block {number(decrypted.block)}. Cleared when you leave or switch wallets.
          </div>}
        <p className="treasury-foot">Checked at block {number(decrypted?.block ?? snapshot.block)} · BSC Testnet · Test assets only</p>
      </>}
    </section>

    <section className="surface treasury-operator" aria-labelledby="treasury-operator-title">
      <div className="section-title">
        <div>
          <h2 id="treasury-operator-title"><ShieldCheck /> Payroll operator access</h2>
          <p role="status">{formatOperatorStatus(operator, operatorUntil, nowSec, 'treasury')}</p>
        </div>
        <div className="header-actions">
          <button className="text-link" disabled={busy || operator === undefined} onClick={checkOperator}>
            <RefreshCw /> Check access
          </button>
          {operator !== false ? (
            <button className="btn pale" disabled={blocked} onClick={() => review({ kind: 'revoke' })}>
              <Check /> Revoke access
            </button>
          ) : (
            <a className="btn pale" href={payroll}>Payroll history <ArrowRight /></a>
          )}
        </div>
      </div>
      <div className="pay-line treasury-operator-meta">
        <span>Payroll contract</span>
        <a className="text-link" href={contractUrl} target="_blank" rel="noreferrer">
          <code>{batchAddress}</code> <ArrowUpRight />
        </a>
      </div>
      <p className="treasury-foot">VeilPay requests 10 minutes of operator access with no amount cap. Revoking sets expiry to zero immediately.</p>
    </section>

    <section className="surface" aria-labelledby="treasury-public-title">
      <div className="section-title">
        <div>
          <h2 id="treasury-public-title"><Fuel /> Gas and public test tokens</h2>
          <p>Public balances anyone can see on BscScan. Use disposable test wallets only.</p>
        </div>
        <a className="btn pale" href="/fund.html"><Coins /> Get test tokens <ArrowUpRight /></a>
      </div>
      {!ready ? <p className="treasury-next">{snapshot === undefined ? 'Reading public balances…' : 'Public balances unavailable. Try Refresh balances above.'}</p> : <>
        <div className="treasury-grid">
          <div className="treasury-public">
            <span>Gas · tBNB</span>
            <strong title={formatEther(ready.bnb) + ' tBNB'}>{formatBnb(ready.bnb)} <small>tBNB</small></strong>
            <p>Pays gas for every transaction: create, grant, settle and revoke. Reading and decrypting cost no gas.</p>
          </div>
          <div className="treasury-public">
            <span>Unwrapped · USDCMock</span>
            <strong>{amount(ready.usdc)} <small>USDCMock</small></strong>
            <p>Public ERC-20. Wrap it into cUSDCMock on the funding page before settling payroll. Wrapping is public, not a salary payment.</p>
          </div>
        </div>
        {ready.bnb === 0n && <div className="pay-warning treasury-warning" role="status">
          <Fuel /> No tBNB for gas. Reading and decryption cost no gas, but revoking access or executing payroll requires test BNB on chain 97.
        </div>}
      </>}
      <div className="treasury-contracts">
        <div className="pay-line">
          <span>Confidential token (cUSDCMock)</span>
          <a className="text-link" href={tokenUrl} target="_blank" rel="noreferrer"><code>{TOKEN}</code> <ArrowUpRight /></a>
        </div>
        <div className="pay-line">
          <span>Underlying token (USDCMock)</span>
          <a className="text-link" href={underlyingUrl} target="_blank" rel="noreferrer"><code>{underlyingAddress}</code> <ArrowUpRight /></a>
        </div>
      </div>
    </section>
  </>
}
