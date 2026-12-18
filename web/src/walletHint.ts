export const WALLET_HINT_DELAY_MS = 10_000
export const WALLET_WAIT_HINT =
  'Don’t see a wallet popup? Click your wallet extension icon in the browser toolbar to review or cancel the request.'
export const LOCAL_DISCONNECT_NOTICE =
  'Disconnected in this tab. Site permissions stay managed in your wallet extension.'

export function isWalletPromptStatus(label: string) {
  return /\b(confirm|sign|authorize|review the request)\b/i.test(label)
}
