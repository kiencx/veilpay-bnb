import { expect, it } from 'vitest'
import { isWalletPromptStatus, LOCAL_DISCONNECT_NOTICE, WALLET_HINT_DELAY_MS, WALLET_WAIT_HINT } from './walletHint'

it('identifies wallet confirmation and signing statuses without triggering on local encryption or receipt polling', () => {
  expect(WALLET_HINT_DELAY_MS).toBe(10_000)
  expect(WALLET_WAIT_HINT).toMatch(/wallet extension icon/i)
  expect(LOCAL_DISCONNECT_NOTICE).toMatch(/this tab.*wallet extension/i)

  for (const waiting of [
    'Confirm the transaction in your test wallet…',
    'Confirm the encrypted transfer in your wallet…',
    'Confirm connection in your wallet…',
    'Checking private amounts. Sign a decryption permit if prompted…',
    'Checking private amounts. Sign a permit if prompted…',
    'Requesting Zama ACL check. Sign a decryption permit if prompted…',
    'Authorize private balance access in your wallet…',
    'Review the request in your wallet.',
  ]) {
    expect(isWalletPromptStatus(waiting)).toBe(true)
  }

  for (const nonWaiting of [
    '',
    'Connecting wallet…',
    'Checking wallet…',
    'Encrypting amounts in this browser and checking the transaction…',
    'Waiting for a receipt on BSC Testnet…',
    'Submitted. Waiting for a BSC testnet receipt…',
    'Reading the public receipt…',
    'Checking your entry on BSC Testnet…',
  ]) {
    expect(isWalletPromptStatus(nonWaiting)).toBe(false)
  }
})
