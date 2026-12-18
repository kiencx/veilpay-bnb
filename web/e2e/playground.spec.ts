import { expect, test, type Page } from '@playwright/test'
import { encodeAbiParameters, encodeFunctionData, numberToHex, parseAbi } from 'viem'
import { readFileSync } from 'node:fs'

const deployment = JSON.parse(readFileSync(new URL('../../deployments/97-batch.json', import.meta.url), 'utf8'))
const employer = '0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec'
const roster = [
  '0x9829C37967C42DFdC022402d889B2bdAFA099dfF',
  '0xC94300182710525711C4826C444f73B0D196BB6A',
  '0xf365AAD85002dC128F464E39F960325d9dE8B54C',
] as const
const otherEmployer = '0x5555555555555555555555555555555555555555'
const observer = '0x4444444444444444444444444444444444444444'
const baseHead = deployment.startBlock + 500
const word = (n: number) => numberToHex(n, { size: 32 })
const storage = (page: Page) => page.evaluate(() => [JSON.stringify(sessionStorage), JSON.stringify(localStorage)])

const abi = parseAbi([
  'function getRun(address,uint32) view returns (address[],bool)',
  'function getEncryptedSummary(address,uint32) view returns ((bytes32,bytes32,bytes32,bytes32))',
  'function getEntry(address,uint32,address) view returns ((bytes32,bytes32))',
])

function defaultHandles() {
  return {
    budget: word(1), totalSalary: word(2), totalPaid: word(3), budgetValid: word(4),
    aSal: word(5), aPaid: word(6), bSal: word(7), bPaid: word(8), cSal: word(9), cPaid: word(10),
  }
}

async function playgroundFixture(page: Page, initialAccount: string) {
  const state = { head: baseHead, handles: defaultHandles(), failRpc: false, rpcCalls: 0 }
  await page.addInitScript(({ initialAccount, batch, handles, employer, roster }) => {
    const events = new Map<string, () => void>()
    Object.assign(window, {
      account: initialAccount, batch, handles, employer, roster,
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        removeListener: (event: string) => events.delete(event),
        request: async ({ method }: { method: string }) => {
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [Reflect.get(window, 'account')]
          if (method === 'eth_chainId') return '0x61'
          throw Error('Unexpected wallet request: ' + method)
        },
      },
    })
    for (const event of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(event, () => events.get(event)?.())
    }
  }, { initialAccount, batch: deployment.address, handles: state.handles, employer, roster })

  // Exercise the REAL zama.ts createSession & decryptBatchHandles logic; mock only sdk.decryption.decryptValues.
  await page.route('**/assets/zama-*.js', route => {
    const real = JSON.stringify(route.request().url() + '?original')
    return route.fulfill({
      contentType: 'text/javascript',
      body: `
        import * as original from ${real}
        export * from ${real}
        const Denied = Object.values(original).find(v => typeof v === 'function' && v.prototype instanceof Error)
        export function createSession(ethereum, account) {
          const ctx = original.createWalletContext(ethereum, account)
          const wrapped = {
            ...ctx,
            sdk: {
              ...ctx.sdk,
              decryption: {
                async decryptValues(inputs) {
                  if (!inputs.length || inputs.some(i => i.contractAddress.toLowerCase() !== window.batch.toLowerCase())) {
                    throw Error('Unexpected batch contract address')
                  }
                  if (window.rejectDecrypt) throw { code: 4001 }
                  if (window.genericError) throw Error('Relayer timeout')
                  if (window.delayDecrypt) await new Promise(resolve => window.resumeDecrypt = resolve)
                  const h = window.handles
                  const all = {
                    [h.budget]: 1000000n, [h.totalSalary]: 1000000n, [h.totalPaid]: 1000000n, [h.budgetValid]: true,
                    [h.aSal]: 400000n, [h.aPaid]: 400000n, [h.bSal]: 350000n, [h.bPaid]: 350000n, [h.cSal]: 250000n, [h.cPaid]: 250000n,
                  }
                  const acct = account.toLowerCase()
                  const isEmp = acct === window.employer.toLowerCase()
                  const empIdx = window.roster.findIndex(r => r.toLowerCase() === acct)
                  const allowed = new Set(
                    isEmp ? Object.values(h) :
                    empIdx === 0 ? [h.aSal, h.aPaid] :
                    empIdx === 1 ? [h.bSal, h.bPaid] :
                    empIdx === 2 ? [h.cSal, h.cPaid] : []
                  )
                  if (inputs.some(i => !allowed.has(i.encryptedValue))) {
                    if (!Denied) throw Error('Missing NotEntitledError')
                    throw Object.create(Denied.prototype)
                  }
                  const out = {}
                  for (const { encryptedValue } of inputs) out[encryptedValue] = all[encryptedValue]
                  return out
                },
              },
            },
          }
          const session = original.createSession(ethereum, account, wrapped)
          return {
            ...session,
            async decryptBatchHandles(handles) {
              window.decryptSettled = false
              window.decryptRejected = false
              try { return await session.decryptBatchHandles(handles) }
              catch (error) { window.decryptRejected = true; throw error }
              finally { window.decryptSettled = true }
            },
          }
        }`,
    })
  })

  await page.route('https://bsc-testnet.bnbchain.org/**', async route => {
    state.rpcCalls += 1
    const { id, method, params } = route.request().postDataJSON()
    if (state.failRpc) {
      return route.fulfill({ json: { jsonrpc: '2.0', id, error: { code: -32000, message: 'RPC down' } } })
    }
    let result: unknown
    if (method === 'eth_chainId') result = '0x61'
    else if (method === 'eth_blockNumber') result = numberToHex(state.head)
    else if (method === 'eth_call') {
      const [{ to, data }, block] = params
      expect(to.toLowerCase()).toBe(deployment.address.toLowerCase())
      expect(block).toBe(numberToHex(state.head))
      const getRun = encodeFunctionData({ abi, functionName: 'getRun', args: [employer, 202612] })
      const getSummary = encodeFunctionData({ abi, functionName: 'getEncryptedSummary', args: [employer, 202612] })
      const entryFor = (r: `0x${string}`) => encodeFunctionData({ abi, functionName: 'getEntry', args: [employer, 202612, r] })
      if (data === getRun) result = encodeAbiParameters([{ type: 'address[]' }, { type: 'bool' }], [roster, true])
      else if (data === getSummary) result = encodeAbiParameters(Array(4).fill({ type: 'bytes32' }), [state.handles.budget, state.handles.totalSalary, state.handles.totalPaid, state.handles.budgetValid])
      else if (data === entryFor(roster[0])) result = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [state.handles.aSal, state.handles.aPaid])
      else if (data === entryFor(roster[1])) result = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [state.handles.bSal, state.handles.bPaid])
      else if (data === entryFor(roster[2])) result = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [state.handles.cSal, state.handles.cPaid])
      else throw Error('Unexpected eth_call data ' + data)
    } else throw Error('Unexpected RPC method ' + method)
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })
  return state
}

for (const width of [390, 768, 1440]) {
  test('three-role comparison, interactive budget guard, keyboard tabs and zero overflow at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    const state = await playgroundFixture(page, observer)
    await page.goto('/playground')
    await expect(page.getByRole('heading', { name: /Three-role privacy comparison/ })).toBeVisible()
    await expect(page.getByText(/Verified on-chain at block/)).toBeVisible()
    await expect(page.getByText('ACL Restricted · Employer only')).toBeVisible()
    await page.locator('.pg-table summary').first().click()
    await expect(page.getByText(state.handles.aSal)).toBeVisible()
    // A wrapped handle never leaves a short tail line (shortest line ≥ half the longest).
    const lines = await page.getByText(state.handles.aSal).evaluate(node => {
      const range = document.createRange()
      range.selectNodeContents(node.firstChild!)
      return [...range.getClientRects()].map(rect => rect.width).filter(w => w > 0)
    })
    if (lines.length > 1) expect(Math.min(...lines) / Math.max(...lines)).toBeGreaterThan(0.5)

    // Keyboard arrow navigation on the demo step tablist (Budget guard → Shortfall → Retry)
    const demo = page.locator('#pg-sim-panel')
    const firstTab = page.getByRole('tab', { name: 'Budget', exact: true })
    await expect(demo.locator('.pg-inputs')).toContainText('Fails')
    await expect(demo.getByText('0% paid', { exact: true })).toBeVisible()
    await firstTab.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByRole('tab', { name: 'Shortfall', exact: true })).toBeFocused()
    await expect(demo.locator('.pg-inputs')).toContainText('Passes')
    await expect(demo.locator('.pg-inputs dd').nth(1)).toHaveText('75.00')
    await page.keyboard.press('ArrowRight')
    await expect(demo.getByText(/Only Charlie receives 25.00, so no one is paid twice/)).toBeVisible()
    await expect(demo.locator('.pg-inputs dd').nth(1)).toHaveText('25.00')
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
    await expect(page.getByRole('tab', { name: /Public Observer/ }).locator('.pg-badge')).toHaveText('Observer for this run')
    expect(await page.locator('.pg-badge').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(12)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('employer, employee and observer roles enforce genuine ACL boundaries, wipe on tab switch/disconnect/bfcache and clear stale alerts', async ({ page }) => {
  await playgroundFixture(page, employer)
  await page.goto('/playground')
  // Disconnected state clearly distinguishes preview tabs from wallet ACL
  await expect(page.getByText(/No wallet connected.*recorded December 2026 run/)).toBeVisible()
  await expect(page.locator('.pg-badge')).toHaveCount(0)
  await page.getByRole('tab', { name: /Employer/ }).click()
  await expect(page.getByRole('button', { name: 'Connect wallet to request decryption', exact: true })).toBeVisible()
  await page.getByRole('tab', { name: /Public Observer/ }).click()
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()

  // Employer starting on Public Observer tab sees switch button, recorded-run role attribution, and not ACL probe
  await expect(page.getByText(/Preview tab: Public Observer \(comparison only\)/)).toBeVisible()
  await expect(page.getByText(/is the employer of the recorded December 2026 run/)).toBeVisible()
  await expect(page.getByRole('tab', { name: /Employer/ }).locator('.pg-badge')).toHaveText('Your wallet (this run)')
  await expect(page.getByRole('button', { name: 'Switch to Employer view to decrypt', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Switch to Employer view to decrypt', exact: true }).click()
  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await expect(page.getByText('0.40 cUSDCMock').first()).toBeVisible()
  await expect(page.getByText('0.35 cUSDCMock').first()).toBeVisible()
  await expect(page.getByText('0.25 cUSDCMock').first()).toBeVisible()
  await expect(page.getByText('Within budget')).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('#root')).toBeHidden()
  await page.emulateMedia({ media: 'screen' })
  expect(await storage(page)).toEqual(['{}', '{}'])

  // Switching perspective clears decrypted plaintext and Hide results
  await page.getByRole('tab', { name: /Public Observer/ }).click()
  await expect(page.getByText('0.40 cUSDCMock')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Hide results', exact: true })).toHaveCount(0)

  // Re-decrypt, test Hide results, then test Disconnect and bfcache pagehide
  await page.getByRole('tab', { name: /Employer/ }).click()
  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await expect(page.getByText('0.40 cUSDCMock').first()).toBeVisible()
  await page.getByRole('button', { name: 'Hide results', exact: true }).click()
  await expect(page.getByText('0.40 cUSDCMock')).toHaveCount(0)

  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await expect(page.getByText('0.40 cUSDCMock').first()).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await expect(page.getByText('0.40 cUSDCMock')).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('Wallet changed')

  // Employee A: sees own row only, aria-pressed on picker, denied on peer Employee B
  await page.evaluate(acct => Reflect.set(window, 'account', acct), roster[0])
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByRole('tab', { name: /Employee/ }).click()
  await expect(page.getByRole('tab', { name: /Employee/ }).locator('.pg-badge')).toHaveText('Your wallet (this run)')
  await expect(page.getByText(/Employee A in the recorded December 2026 run/)).toBeVisible()
  await expect(page.getByRole('button', { name: /Employee A/ })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await expect(page.getByText('0.40 cUSDCMock').first()).toBeVisible()
  await expect(page.getByText('Peer · ACL restricted')).toHaveCount(4)
  await expect(page.getByText('ACL Restricted · Employer only')).toBeVisible()

  await page.getByRole('button', { name: /Employee B/ }).click()
  await expect(page.getByText('0.40 cUSDCMock')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Employee B/ })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Test Cross-Role ACL Denial', exact: true }).click()
  await expect(page.getByText('Access denied by Zama ACL')).toBeVisible()

  // Disconnect clears everything and reports tab-scoped disconnect without revoking site permissions
  await page.getByRole('button', { name: /Disconnect/ }).click()
  await expect(page.getByText('Access denied by Zama ACL')).toHaveCount(0)
  await expect(page.getByText(/Disconnected in this tab\. Site permissions stay managed in your wallet extension\./)).toBeVisible()
  await expect(page.getByText(/No wallet connected.*recorded December 2026 run/)).toBeVisible()

  // Another employer (wallet outside recorded Dec 2026 run): never labeled generically "is a public observer",
  // explains observer scope for this recorded run, links to /app/payroll, and switching to Employer tab never grants access
  await page.evaluate(acct => Reflect.set(window, 'account', acct), otherEmployer)
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByRole('tab', { name: /Employer/ }).click()
  await expect(page.getByRole('tab', { name: /Public Observer/ }).locator('.pg-badge')).toHaveText('Observer for this run')
  await expect(page.getByText(/Preview tab: Employer \(comparison only\)/)).toBeVisible()
  await expect(page.getByText(/not a participant in the recorded December 2026 run.*other payroll months/)).toBeVisible()
  await expect(page.getByText(/is a public observer/i)).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Payroll history' })).toHaveAttribute('href', '/app/payroll')
  await page.getByRole('button', { name: 'Test Observer Access', exact: true }).click()
  await expect(page.getByText('Access denied by Zama ACL')).toBeVisible()
  await page.getByRole('button', { name: /Disconnect/ }).click()

  // Public Observer: verify real ACL denial, then verify subsequent cancellation & generic error clear stale denial banner
  await page.evaluate(acct => Reflect.set(window, 'account', acct), observer)
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByRole('tab', { name: /Public Observer/ }).click()
  await expect(page.locator('.pg-note')).toContainText('Preview tab: Public Observer.')
  await expect(page.locator('.pg-note')).not.toContainText('(comparison only)')
  await expect(page.getByText(/not a participant in the recorded December 2026 run/)).toBeVisible()
  await expect(page.getByText(/is a public observer/i)).toHaveCount(0)
  await page.getByRole('button', { name: 'Test Observer Access', exact: true }).click()
  await expect(page.getByText('Access denied by Zama ACL')).toBeVisible()

  await page.evaluate(() => Reflect.set(window, 'rejectDecrypt', true))
  await page.getByRole('button', { name: 'Test Observer Access', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Wallet request cancelled')
  await expect(page.getByText('Access denied by Zama ACL')).toHaveCount(0)

  await page.evaluate(() => Reflect.set(window, 'rejectDecrypt', false))
  await page.getByRole('button', { name: 'Test Observer Access', exact: true }).click()
  await expect(page.getByText('Access denied by Zama ACL')).toBeVisible()

  await page.evaluate(() => Reflect.set(window, 'genericError', true))
  await page.getByRole('button', { name: 'Test Observer Access', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('No access decision was verified')
  await expect(page.getByText('Access denied by Zama ACL')).toHaveCount(0)
  expect(await storage(page)).toEqual(['{}', '{}'])
})

test('RPC retry, in-flight busy tab lock, mid-decryption handle mutation, chainChanged and Refresh chain clear errors', async ({ page }) => {
  const state = await playgroundFixture(page, employer)
  state.failRpc = true
  await page.goto('/playground')
  await expect(page.getByRole('alert')).toContainText('Couldn’t read live batch handles')
  state.failRpc = false
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByText(/Verified on-chain at block/)).toBeVisible()

  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByRole('tab', { name: /Employer/ }).click()

  // Handle mutates mid-decryption -> discarded with alert, Refresh chain clears alert
  await page.evaluate(() => { Reflect.deleteProperty(window, 'resumeDecrypt'); Reflect.set(window, 'delayDecrypt', true) })
  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await page.waitForFunction(() => Reflect.get(window, 'resumeDecrypt'))
  await expect(page.getByRole('tab', { name: /Public Observer/ })).toBeDisabled()
  state.head += 1
  state.handles.budget = word(77)
  await page.evaluate(() => Reflect.get(window, 'resumeDecrypt')())
  await expect(page.getByRole('alert')).toContainText('Payroll state changed')
  await expect(page.getByText('0.40 cUSDCMock')).toHaveCount(0)

  // Refresh chain clears the error alert and loads updated handles
  await page.getByRole('button', { name: 'Refresh chain', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)

  // Late decryption discarded on chainChanged
  await page.evaluate(() => {
    Reflect.deleteProperty(window, 'resumeDecrypt')
    Reflect.set(window, 'handles', { ...Reflect.get(window, 'handles'), budget: '0x' + '0'.repeat(62) + '4d' })
    Reflect.set(window, 'delayDecrypt', true)
  })
  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await page.waitForFunction(() => Reflect.get(window, 'resumeDecrypt'))
  await page.evaluate(() => window.dispatchEvent(new Event('chainChanged')))
  await expect(page.getByRole('alert')).toContainText('Wallet changed')
  const callsBefore = state.rpcCalls
  await page.evaluate(() => Reflect.get(window, 'resumeDecrypt')())
  await page.waitForFunction(() => Reflect.get(window, 'decryptSettled'))
  expect(await page.evaluate(() => Reflect.get(window, 'decryptRejected'))).toBe(true)
  expect(state.rpcCalls).toBe(callsBefore)
  await expect(page.getByRole('alert')).toContainText('Wallet changed')
  await expect(page.getByText('0.40 cUSDCMock')).toHaveCount(0)
})

test('wallet-wait extension hint appears after 10 seconds while awaiting a wallet prompt and resets cleanly', async ({ page }) => {
  await page.clock.install()
  await playgroundFixture(page, employer)
  await page.goto('/playground')
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByRole('tab', { name: /Employer/ }).click()

  // First delayed prompt: no hint at 5s, hint appears at 10s, disappears on completion
  await page.evaluate(() => { Reflect.deleteProperty(window, 'resumeDecrypt'); Reflect.set(window, 'delayDecrypt', true) })
  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await page.waitForFunction(() => Reflect.get(window, 'resumeDecrypt'))
  await page.clock.runFor(5_000)
  await expect(page.getByText(/Click your wallet extension icon/)).toHaveCount(0)
  await page.clock.runFor(5_000)
  await expect(page.getByText(/Click your wallet extension icon/)).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'resumeDecrypt')())
  await expect(page.getByText('0.40 cUSDCMock').first()).toBeVisible()
  await expect(page.getByText(/Click your wallet extension icon/)).toHaveCount(0)

  // Second delayed prompt with identical label must wait a fresh 10 seconds (no stale immediate hint)
  await page.getByRole('button', { name: 'Hide results', exact: true }).click()
  await page.evaluate(() => { Reflect.deleteProperty(window, 'resumeDecrypt'); Reflect.set(window, 'delayDecrypt', true) })
  await page.getByRole('button', { name: 'Request Decryption', exact: true }).click()
  await page.waitForFunction(() => Reflect.get(window, 'resumeDecrypt'))
  await page.clock.runFor(5_000)
  await expect(page.getByText(/Click your wallet extension icon/)).toHaveCount(0)
  await page.clock.runFor(5_000)
  await expect(page.getByText(/Click your wallet extension icon/)).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'resumeDecrypt')())
  await expect(page.getByText('0.40 cUSDCMock').first()).toBeVisible()
})

// BUG-R01: the proof panel's connect control turns into Request Decryption. After a keyboard choice in the
// two-wallet picker, focus stays on that control instead of falling to <body>; the other wallet is never contacted.
test('BUG-R01 choosing MetaMask with Enter from the proof panel keeps focus on that control, now Request Decryption', async ({ page }) => {
  await playgroundFixture(page, employer)
  await page.addInitScript(() => {
    const other = { on() {}, removeListener() {}, request: async () => { throw Error('Unexpected request to the other wallet') } }
    window.addEventListener('eip6963:requestProvider', () => {
      const announce = (detail: unknown) => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }))
      announce({ info: { name: 'Binance Wallet', rdns: 'com.binance', uuid: 'binance' }, provider: other })
      announce({ info: { name: 'MetaMask', rdns: 'io.metamask', uuid: 'metamask' }, provider: Reflect.get(window, 'ethereum') })
    })
  })
  await page.goto('/playground')
  await page.getByRole('tab', { name: /Employer/ }).click()
  await page.getByRole('button', { name: 'Connect wallet to request decryption', exact: true }).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Choose a wallet' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: /MetaMask/ })).toBeFocused()
  await page.keyboard.press('Enter')
  const decrypt = page.getByRole('button', { name: 'Request Decryption', exact: true })
  await expect(decrypt).toBeFocused()
  await page.waitForTimeout(1500)
  await expect(decrypt).toBeFocused()
  await expect(page.getByRole('alert')).toHaveCount(0)
})
