import type { ReactNode } from 'react'
import {
  Archive, Circle, CircleCheck, CircleDashed, CircleHelp, CircleX, FlaskConical, Info, LoaderCircle, LockKeyhole, LogOut, PencilLine,
  TriangleAlert, Wallet,
} from 'lucide-react'
import { short } from './record'
import type { WalletState } from './wallet'
import './ui.css'

export function Brand() {
  return <a className="brand" href="/" aria-label="VeilPay home">
    <img src="/veil.svg" alt="" width="41" height="41" />VeilPay
  </a>
}

export function Network() {
  return <span className="network"><i aria-hidden="true" /> BSC Testnet <span>· 97</span></span>
}

export function WalletButton({ wallet }: { wallet: WalletState }) {
  if (wallet.account) return <button className="btn pale" onClick={wallet.disconnect}
    aria-label={'Disconnect ' + wallet.account}
    title={'Disconnect ' + wallet.account + ' in this tab (manage site permissions in your wallet)'}>
    <code>{short(wallet.account)}</code> <LogOut />
  </button>
  return <button className="btn" onClick={wallet.connect} disabled={wallet.busy}>
    {wallet.busy ? <><LoaderCircle className="spinner" /> Checking wallet…</>
      : <><Wallet /> {wallet.wrongChain ? 'Switch to BSC Testnet' : 'Connect wallet'}</>}
  </button>
}

// Payment state. Colour is never the only signal: every tone carries an icon and visible text.
const statusIcons = {
  paid: CircleCheck, partial: CircleDashed, shortfall: TriangleAlert, error: CircleX, info: Info,
  draft: PencilLine, locked: LockKeyhole, unpaid: Circle, unverified: CircleHelp,
}
export type StatusTone = keyof typeof statusIcons

export function StatusPill({ tone, children }: { tone: StatusTone, children: ReactNode }) {
  const Icon = statusIcons[tone]
  return <span className={'pill pill-' + tone}><Icon />{children}</span>
}

// Data-source honesty: synthetic local example, archived testnet evidence or the live connected wallet.
const sources = {
  simulation: { Icon: FlaskConical, label: 'Simulation' },
  recorded: { Icon: Archive, label: 'Recorded testnet run' },
  connected: { Icon: Wallet, label: 'Connected wallet' },
}
export type DataSource = keyof typeof sources

export function SourceBadge({ source, children }: { source: DataSource, children?: ReactNode }) {
  const { Icon, label } = sources[source]
  return <span className={'pill pill-' + source}><Icon />{children ?? label}</span>
}

// A public address: full value for assistive tech, copy and hover; a short form where space is tight.
export function AddressText({ value }: { value: string }) {
  return <code className="addr" title={value}>
    <span className="addr-full">{value}</span><span className="addr-short" aria-hidden="true">{short(value)}</span>
  </code>
}

// A compact geometric identicon for each public recipient.
export function Avatar({ address }: { address: string }) {
  const seed = parseInt(address.slice(2, 6), 16)
  return <svg className="avatar" viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" fill="currentColor" opacity=".12" />
    {Array.from({ length: 15 }, (_, i) => {
      const x = 6 + i % 3 * 4
      const y = 6 + Math.floor(i / 3) * 4
      return (seed & (1 << i)) !== 0 && <path key={i} fill="currentColor"
        d={'M' + x + ' ' + y + 'h4v4h-4zM' + (28 - x) + ' ' + y + 'h4v4h-4z'} />
    })}
  </svg>
}
