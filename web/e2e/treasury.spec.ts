import { expect, test, type Page } from '@playwright/test'
import { encodeAbiParameters, encodeFunctionData, numberToHex, pad, parseAbi, toEventSelector, zeroHash } from 'viem'
import { readFileSync } from 'node:fs'

const deployment = JSON.parse(readFileSync(new URL('../../deployments/97-batch.json', import.meta.url), 'utf8'))
const underlying = '0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc'
const account = '0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec'
const recipient = '0x9829C37967C42DFdC022402d889B2bdAFA099dfF'
const baseHead = deployment.startBlock + 400
const revokeHash = '0x' + 'c'.repeat(64)
const grantHash = '0x' + 'd'.repeat(64)
const maxUntilHash = '0x' + 'e'.repeat(64)
const operatorSetTopic = toEventSelector('OperatorSet(address,address,uint48)')
const operatorSetLog = (until: number) => ({
  address: deployment.token,
  topics: [operatorSetTopic, pad(account), pad(deployment.address)],
  data: encodeAbiParameters([{ type: 'uint48' }], [until]),
  blockNumber: numberToHex(baseHead),
  transactionHash: revokeHash,
  transactionIndex: '0x0',
  blockHash: '0x' + '1'.repeat(64),
  logIndex: '0x0',
  removed: false,
})
const word = (n: number) => numberToHex(n, { size: 32 })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const storage = (page: Page) => page.evaluate(() => [JSON.stringify(sessionStorage), JSON.stringify(localStorage)])

const abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
  'function isOperator(address,address) view returns (bool)',
  'function setOperator(address,uint48)',
])

type State = {
  chain: string
  head: number
  bnb: bigint
  usdc: bigint
  handle: `0x${string}`
  operator: boolean
  operatorChecks: number
  grantUntil?: number
  sent: { to: string, data: string }[]
}

async function fixture(page: Page, overrides: Partial<State> = {}) {
  const state: State = {
    chain: '0x61',
    head: baseHead,
    bnb: 99_646_014_200_000_000n,
    usdc: 10_000_000n,
    handle: word(99),
    operator: true,
    operatorChecks: 0,
    sent: [],
    ...overrides,
  }

  await page.addInitScript(({ account, token, handle, initialChain }) => {
    let chain = initialChain
    const events = new Map<string, () => void>()
    const requests: string[] = []
    Object.assign(window, {
      account, token, handle, requests,
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        removeListener: (event: string) => events.delete(event),
        request: async ({ method, params }: { method: string, params?: unknown[] }) => {
          requests.push(method)
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') {
            return Reflect.get(window, 'walletLocked') ? [] : [Reflect.get(window, 'account')]
          }
          if (method === 'eth_chainId') return chain
          if (method === 'wallet_switchEthereumChain') {
            chain = (params as [{ chainId: string }])[0].chainId
            events.get('chainChanged')?.()
            return null
          }
          if (method === 'eth_sendTransaction') {
            const failure = Reflect.get(window, 'txFailure')
            if (failure === 'reject') throw Object.assign(Error('Rejected'), { code: 4001 })
            if (failure === 'lost') throw Error('Wallet closed')
            const tx = (params as [{ to: string, data: string }])[0]
            return Reflect.get(window, 'dispatchTx')(tx)
          }
          throw Error('Unexpected wallet request: ' + method)
        },
      },
    })
    for (const event of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(event, () => events.get(event)?.())
    }
  }, { account, token: deployment.token, handle: state.handle, initialChain: state.chain })

  await page.exposeFunction('dispatchTx', (tx: { to: string, data: string }) => {
    state.sent.push(tx)
    const expectedData = encodeFunctionData({ abi, functionName: 'setOperator', args: [deployment.address, 0] })
    expect(tx.to.toLowerCase()).toBe(deployment.token.toLowerCase())
    expect(tx.data.toLowerCase()).toBe(expectedData.toLowerCase())
    state.operator = false
    state.bnb -= 30_000_000_000_000n
    state.head += 1
    return revokeHash
  })

  await page.route('**/assets/zama-*.js', route => {
    const real = JSON.stringify(route.request().url() + '?original')
    return route.fulfill({
      contentType: 'text/javascript',
      body: `
        import * as original from ${real}
        export * from ${real}
        const Denied = Object.values(original).find(v => typeof v === 'function' && v.prototype instanceof Error)
        export function createWalletContext(...args) {
          const context = original.createWalletContext(...args)
          return { ...context, sdk: { decryption: { async decryptValues(inputs) {
            if (inputs.length !== 1 || inputs[0].contractAddress.toLowerCase() !== window.token.toLowerCase() ||
                inputs[0].encryptedValue !== window.handle) throw Error('Wrong balance handle')
            if (window.rejectDecrypt) throw { code: 4001 }
            if (window.denyDecrypt) {
              if (!Denied) throw Error('Missing NotEntitledError')
              throw Object.create(Denied.prototype)
            }
            if (window.delayDecrypt) await new Promise(resolve => window.resumeDecrypt = resolve)
            return { [window.handle]: 8750000n }
          } } } }
        }`,
    })
  })

  await page.route('https://bsc-testnet-rpc.publicnode.com/**', async route => {
    const { id, method } = route.request().postDataJSON()
    const result = method === 'eth_chainId' ? '0x61' : method === 'eth_blockNumber' ? numberToHex(state.head) : []
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })

  await page.route('https://bsc-testnet.bnbchain.org/**', async route => {
    const { id, method, params } = route.request().postDataJSON()
    let result: unknown
    if (method === 'eth_chainId') result = '0x61'
    else if (method === 'eth_blockNumber') result = numberToHex(state.head)
    else if (method === 'eth_getBalance') {
      expect(params[0].toLowerCase()).toBe(account.toLowerCase())
      expect(params[1]).toBe(numberToHex(state.head))
      result = numberToHex(state.bnb)
    } else if (method === 'eth_call') {
      const [{ to, data }, block] = params
      const target = to.toLowerCase()
      if (target === underlying.toLowerCase()) {
        expect(block).toBe(numberToHex(state.head))
        expect(data).toBe(encodeFunctionData({ abi, functionName: 'balanceOf', args: [account] }))
        result = encodeAbiParameters([{ type: 'uint256' }], [state.usdc])
      } else if (target === deployment.token.toLowerCase()) {
        const confData = encodeFunctionData({ abi, functionName: 'confidentialBalanceOf', args: [account] })
        const opData = encodeFunctionData({ abi, functionName: 'isOperator', args: [account, deployment.address] })
        if (data === confData) {
          expect(block).toBe(numberToHex(state.head))
          result = encodeAbiParameters([{ type: 'bytes32' }], [state.handle])
        } else {
          expect(data).toBe(opData)
          state.operatorChecks++
          result = encodeAbiParameters([{ type: 'bool' }], [state.operator])
        }
      } else throw Error('Unexpected eth_call target ' + to)
    } else if (method === 'eth_estimateGas') {
      expect(params[0].to.toLowerCase()).toBe(deployment.token.toLowerCase())
      result = numberToHex(45000)
    } else if (method === 'eth_getTransactionReceipt') {
      const txHash = params[0]
      const logs = txHash === grantHash && state.grantUntil !== undefined
        ? [{ ...operatorSetLog(state.grantUntil), transactionHash: grantHash, blockNumber: numberToHex(state.head) }]
        : txHash === maxUntilHash
          ? [{ ...operatorSetLog(2 ** 48 - 1), transactionHash: maxUntilHash, blockNumber: numberToHex(state.head) }]
          : txHash === revokeHash
            ? [{ ...operatorSetLog(0), transactionHash: revokeHash, blockNumber: numberToHex(state.head) }]
            : []
      expect([revokeHash, grantHash, maxUntilHash]).toContain(txHash)
      result = {
        transactionHash: txHash, from: account, to: deployment.token,
        blockNumber: numberToHex(state.head), status: '0x1', gasUsed: numberToHex(29262), logs,
      }
    } else throw Error('Unexpected RPC method ' + method)
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })

  return state
}

for (const width of [390, 768, 1440]) {
  test('treasury balances, wrong network guard, private balance decryption and revoke at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    const state = await fixture(page, { chain: '0x38' })
    await page.goto('/app/treasury')
    await expect(page.locator('.page-title .caption')).toHaveText('Wallet & treasury')
    await expect(page.getByText('Employer workspace')).toHaveCount(0)
    await expect(page.getByRole('link', { name: /Get test tokens/ }).first()).toHaveAttribute('href', '/fund.html')
    await button(page, 'Connect test wallet').click()
    await expect(page.getByRole('alert')).toContainText('Wrong network')
    await button(page, 'Switch network').click()

    await expect(page.locator('.page-title .caption')).toHaveText('Wallet & treasury')
    await expect(page.getByText('Employer workspace')).toHaveCount(0)
    await expect(page.getByText('0.099646 tBNB')).toBeVisible()
    await expect(page.getByText('10.00 USDCMock', { exact: true })).toBeVisible()
    await expect(page.getByText('Encrypted', { exact: true })).toBeVisible()
    await expect(page.getByText(/Active for VeilPayrollBatch/)).toBeVisible()
    await page.locator('.treasury-card summary').click()
    await expect(page.getByText(word(99))).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

    await button(page, 'Decrypt balance').click()
    await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()
    await page.emulateMedia({ media: 'print' })
    await expect(page.locator('#root')).toBeHidden()
    await page.emulateMedia({ media: 'screen' })
    expect(await storage(page)).toEqual(['{}', '{}'])

    // Refresh clears decrypted plaintext balance
    await button(page, 'Refresh balances').click()
    await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
    await expect(page.getByText('Encrypted', { exact: true })).toBeVisible()

    // Decrypt again, then test Hide balance and Decrypt before revoking
    await button(page, 'Decrypt balance').click()
    await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()
    await button(page, 'Hide balance').click()
    await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)

    await button(page, 'Decrypt balance').click()
    await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()

    // Cancel revoke signature first, then confirm revoke while decrypted balance was visible
    await page.evaluate(() => Reflect.set(window, 'txFailure', 'reject'))
    await button(page, 'Revoke access').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await button(page, 'Confirm revoke').click()
    await expect(page.getByRole('alert')).toContainText('cancelled')
    await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
    expect(state.operator).toBe(true)
    expect(await storage(page)).toEqual(['{}', '{}'])

    await button(page, 'Decrypt balance').click()
    await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()
    await page.evaluate(() => Reflect.deleteProperty(window, 'txFailure'))
    await button(page, 'Revoke access').click()
    await button(page, 'Confirm revoke').click()
    await expect(page.getByText(/Operator access revoked/)).toBeVisible()
    await expect(page.getByText(/Inactive\./)).toBeVisible()
    await expect(page.getByText('0.099616 tBNB')).toBeVisible()
    await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
    expect(state.sent).toHaveLength(1)
    expect(await storage(page)).toEqual(['{}', '{}'])
  })
}

test('zero gas warning, uninitialized cUSDCMock handle and funding links', async ({ page }) => {
  await fixture(page, { bnb: 0n, usdc: 0n, handle: zeroHash, operator: false })
  await page.goto('/app/treasury')
  await button(page, 'Connect test wallet').click()
  await expect(page.getByText('0.00 cUSDCMock', { exact: true })).toBeVisible()
  await expect(page.getByText(/No tBNB for gas/)).toBeVisible()
  await expect(page.getByText(/No encrypted balance handle initialized/)).toBeVisible()
  await expect(button(page, 'Decrypt balance')).toHaveCount(0)
  await expect(button(page, 'Revoke access')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Get test tokens/ }).first()).toHaveAttribute('href', '/fund.html')
})

test('lost revoke response wipes balance, disables revoke under hold and clears after reconciliation', async ({ page }) => {
  await fixture(page)
  await page.goto('/app/treasury')
  await button(page, 'Connect test wallet').click()
  await button(page, 'Decrypt balance').click()
  await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()

  await page.evaluate(() => Reflect.set(window, 'txFailure', 'lost'))
  await button(page, 'Revoke access').click()
  await button(page, 'Confirm revoke').click()
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
  await expect(page.getByText('Check the previous transaction')).toBeVisible()
  await expect(button(page, 'Revoke access')).toBeDisabled()
  expect(await storage(page)).toEqual([JSON.stringify({ 'veilpay.97.payroll': 'awaiting-wallet' }), '{}'])

  await page.locator('.pay-recovery summary').click()
  await page.getByRole('checkbox').check()
  await button(page, 'Clear hold').click()
  await expect(button(page, 'Revoke access')).toBeEnabled()
  expect(await storage(page)).toEqual(['{}', '{}'])
})

test('sidebar navigation preserves employer draft while clearing treasury plaintext', async ({ page }) => {
  await fixture(page)
  await page.goto('/app/payroll/new')
  await button(page, 'Connect employer wallet').click()
  await page.getByLabel('Confidential budget').fill('100')
  await page.getByLabel('Recipient address').fill(recipient)
  await page.getByLabel('Salary · cUSDCMock').fill('40')

  await page.getByRole('link', { name: 'Treasury', exact: true }).click()
  await expect(page).toHaveURL('/app/treasury')
  await button(page, 'Decrypt balance').click()
  await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()

  await page.getByRole('link', { name: 'New payroll', exact: true }).click()
  await expect(page).toHaveURL('/app/payroll/new')
  await expect(page.getByLabel('Confidential budget')).toHaveValue('100')
  await expect(page.getByLabel('Recipient address')).toHaveValue(recipient)

  await page.getByRole('link', { name: 'Treasury', exact: true }).click()
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
  await expect(page.getByText('Encrypted', { exact: true })).toBeVisible()
})

test('rejected permit, ACL denial, bfcache pagehide, account/chain change and navigation discard late treasury balance', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/app/treasury')
  await button(page, 'Connect test wallet').click()
  await expect(page.getByText('0.099646 tBNB')).toBeVisible()

  await page.evaluate(() => Reflect.set(window, 'rejectDecrypt', true))
  await button(page, 'Decrypt balance').click()
  await expect(page.getByRole('alert')).toContainText('cancelled')
  await page.evaluate(() => Reflect.set(window, 'rejectDecrypt', false))

  await page.evaluate(() => Reflect.set(window, 'denyDecrypt', true))
  await button(page, 'Decrypt balance').click()
  await expect(page.getByRole('alert')).toContainText('Access denied for this balance')
  await page.evaluate(() => Reflect.set(window, 'denyDecrypt', false))

  await button(page, 'Decrypt balance').click()
  await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('Wallet changed')

  await button(page, 'Connect test wallet').click()
  await button(page, 'Decrypt balance').click()
  await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('chainChanged')))
  await expect(page.getByRole('alert')).toContainText('Wallet changed')
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)

  await button(page, 'Connect test wallet').click()
  await expect(page.getByText('0.099646 tBNB')).toBeVisible()
  await page.evaluate(() => { Reflect.deleteProperty(window, 'resumeDecrypt'); Reflect.set(window, 'delayDecrypt', true) })
  await button(page, 'Decrypt balance').click()
  await page.waitForFunction(() => Reflect.get(window, 'resumeDecrypt'))
  await expect(button(page, 'Decrypt balance')).toBeDisabled()
  await page.getByRole('link', { name: 'Payroll history' }).first().click()
  await expect(page).toHaveURL('/app/payroll')
  await page.goBack()
  await expect(page).toHaveURL('/app/treasury')
  await page.evaluate(() => Reflect.get(window, 'resumeDecrypt')())
  await expect(page.getByText('0.099646 tBNB')).toBeVisible()
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)

  // Balance handle changes mid-decryption -> discarded with alert
  await page.evaluate(() => { Reflect.deleteProperty(window, 'resumeDecrypt'); Reflect.set(window, 'delayDecrypt', true) })
  await button(page, 'Decrypt balance').click()
  await page.waitForFunction(() => Reflect.get(window, 'resumeDecrypt'))
  state.handle = word(101)
  await page.evaluate(() => Reflect.get(window, 'resumeDecrypt')())
  await expect(page.getByRole('alert')).toContainText('changed while decrypting')
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
})

test('Check access after an external renewal keeps the original receipt historical in Treasury and Payroll', async ({ page }) => {
  const start = Date.UTC(2026, 11, 17, 10)
  await page.clock.install({ time: start })
  const state = await fixture(page, { grantUntil: start / 1000 + 600 })
  await page.goto('/app/treasury')
  await page.evaluate(hash => sessionStorage.setItem('veilpay.97.payroll', hash), grantHash)
  await page.reload()
  await button(page, 'Connect test wallet').click()
  await button(page, 'Check receipt').click()
  await expect(page.getByText(/Previous transaction confirmed/)).toBeVisible()
  const check = button(page, 'Check access')
  await expect(check).toBeEnabled()

  // A second tab revokes and regrants at 10:06. Only the resulting boolean reaches this tab.
  const renewedUntil = start + 16 * 60_000
  async function recheckAfter(minutes: number) {
    await page.clock.fastForward(minutes * 60_000)
    state.operator = await page.evaluate(() => Date.now()) < renewedUntil
    const prior = state.operatorChecks
    await check.click()
    await expect.poll(() => state.operatorChecks).toBe(prior + 1)
    await expect(check).toBeEnabled()
  }

  await recheckAfter(6)
  const receipt = 'The last grant receipt seen in this tab listed an expiry of 10:10 UTC.'
  await expect(page.getByText(`Active for VeilPayrollBatch at last check. ${receipt} The current expiry is unknown.`)).toBeVisible()
  await expect(button(page, 'Revoke access')).toBeEnabled()

  await page.getByRole('link', { name: 'New payroll', exact: true }).click()
  await expect(page.getByText(`Active for the payroll contract at last check. ${receipt}`)).toBeVisible()
  await recheckAfter(5)
  await expect(page.getByText(`Active for the payroll contract at last check. ${receipt} That time has passed on this device.`)).toBeVisible()
  await expect(page.getByText(/Active[^.]*until|10:16 UTC/)).toHaveCount(0)
  await expect(button(page, 'Revoke access')).toBeEnabled()

  await recheckAfter(6)
  await expect(page.getByText(/Inactive\. You can grant access/)).toBeVisible()
  await expect(page.getByText(receipt)).toHaveCount(0)
  await expect(button(page, 'Revoke access')).toHaveCount(0)
  expect(state.sent).toHaveLength(0)
})

test('real payrollChain parses confirmed OperatorSet grant, indefinite uint48 max without crashing, and revoke receipts on treasury', async ({ page }) => {
  const futureUntil = Math.floor(Date.now() / 1000) + 600
  const date = new Date(futureUntil * 1000)
  const expectedTime = String(date.getUTCHours()).padStart(2, '0') + ':' + String(date.getUTCMinutes()).padStart(2, '0') + ' UTC'
  const state = await fixture(page, { operator: true, grantUntil: futureUntil })

  // 1. Real OperatorSet(account, batchAddress, futureUntil) receipt populates verified UTC expiry
  await page.goto('/app/treasury')
  await page.evaluate(hash => sessionStorage.setItem('veilpay.97.payroll', hash), grantHash)
  await page.reload()
  await button(page, 'Connect test wallet').click()
  await button(page, 'Check receipt').click()
  const receipt = page.getByText(`Active for VeilPayrollBatch at last check. The last grant receipt seen in this tab listed an expiry of ${expectedTime}.`)
  await expect(receipt).toBeVisible()

  // 2. Real OperatorSet with indefinite uint48 max (2^48 - 1) never crashes React and keeps Revoke access usable
  await page.evaluate(hash => sessionStorage.setItem('veilpay.97.payroll', hash), maxUntilHash)
  await page.reload()
  await button(page, 'Connect test wallet').click()
  await button(page, 'Check receipt').click()
  await expect(page.getByText('Active for VeilPayrollBatch at last check. Revoke access once settlement finishes.')).toBeVisible()
  await expect(button(page, 'Revoke access')).toBeEnabled()

  // 3. Re-establish verified expiry then revoke with real OperatorSet(..., 0) log -> clears expiry and transitions to Inactive
  await page.evaluate(hash => sessionStorage.setItem('veilpay.97.payroll', hash), grantHash)
  await page.reload()
  await button(page, 'Connect test wallet').click()
  await button(page, 'Check receipt').click()
  await expect(receipt).toBeVisible()

  await button(page, 'Revoke access').click()
  await button(page, 'Confirm revoke').click()
  await expect(page.getByText(/Operator access revoked/)).toBeVisible()
  await expect(page.getByText(/Inactive\. Grant a 10-minute approval/)).toBeVisible()
  expect(state.operator).toBe(false)
  expect(state.sent).toHaveLength(1)
})

test('locking wallet mid-session on treasury immediately wipes decrypted balance and blocks reconnect until unlocked (TC02-06)', async ({ page }) => {
  await fixture(page)
  await page.goto('/app/treasury')
  await button(page, 'Connect test wallet').click()
  await button(page, 'Decrypt balance').click()
  await expect(page.getByText('8.75 cUSDCMock')).toBeVisible()

  await page.evaluate(() => {
    Reflect.set(window, 'walletLocked', true)
    window.dispatchEvent(new Event('accountsChanged'))
  })
  await expect(page.getByRole('alert')).toContainText('Wallet changed or disconnected')
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)

  await button(page, 'Connect test wallet').click()
  await expect(page.getByRole('alert')).toContainText('No account selected')
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
  expect(await storage(page)).toEqual(['{}', '{}'])

  // Unlocking allows clean reconnect with confidential balance staying encrypted (no auto-decrypt)
  await page.evaluate(() => Reflect.set(window, 'walletLocked', false))
  await button(page, 'Connect test wallet').click()
  await expect(page.getByText('0.099646 tBNB')).toBeVisible()
  await expect(page.getByText('Encrypted', { exact: true })).toBeVisible()
  await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
  expect(await storage(page)).toEqual(['{}', '{}'])
})

// Phase E: payroll funds first. The cUSDCMock balance and operator access sit above public gas and USDCMock.
for (const width of [390, 1440]) {
  test('treasury puts cUSDCMock and operator access above tBNB and USDCMock at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await fixture(page)
    await page.goto('/app/treasury')
    await button(page, 'Connect test wallet').click()
    await expect(page.getByText('0.099646 tBNB')).toBeVisible()
    const top = (name: string) => page.getByRole(name === 'balance' ? 'group' : 'region', {
      name: name === 'balance' ? 'Confidential balance' : name,
    }).evaluate(node => node.getBoundingClientRect().top)
    const gas = await page.getByText('0.099646 tBNB').evaluate(node => node.getBoundingClientRect().top)
    const usdc = await page.getByText('10.00 USDCMock', { exact: true }).evaluate(node => node.getBoundingClientRect().top)
    const balance = await top('balance')
    const operator = await top('Payroll operator access')
    expect(balance).toBeLessThan(operator)
    expect(operator).toBeLessThan(gas)
    expect(operator).toBeLessThan(usdc)
    const panel = page.getByRole('group', { name: 'Confidential balance' })
    await expect(panel.getByRole('button', { name: 'Decrypt balance', exact: true })).toBeVisible()
    const access = page.getByRole('region', { name: 'Payroll operator access' })
    await expect(access.getByRole('status')).toBeVisible()
    await expect(access.getByRole('button', { name: 'Check access', exact: true })).toBeVisible()
    await expect(access.getByRole('button', { name: 'Revoke access', exact: true })).toBeVisible()
    await expect(access).toContainText('Active for VeilPayrollBatch at last check.')
    // Gas and wrap guidance sit with the public balances and link to the funding page.
    const publicTokens = page.getByRole('region', { name: 'Gas and public test tokens' })
    await expect(publicTokens).toContainText('Reading and decrypting cost no gas.')
    await expect(publicTokens).toContainText('Wrap it into cUSDCMock on the funding page')
    await expect(publicTokens.getByRole('link', { name: /Get test tokens/ })).toHaveAttribute('href', '/fund.html')
    await panel.getByRole('button', { name: 'Decrypt balance', exact: true }).click()
    await expect(panel.getByText('8.75 cUSDCMock')).toBeVisible()
    await panel.getByRole('button', { name: 'Hide balance', exact: true }).click()
    await expect(page.getByText('8.75 cUSDCMock')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('Revoke stays visible when balances and the access check cannot be read', async ({ page }) => {
  await fixture(page)
  // Registered last, so it runs first: the public RPC answers chain and block but fails balances and isOperator.
  await page.route('https://bsc-testnet.bnbchain.org/**', async route => {
    const { id, method } = route.request().postDataJSON()
    if (method === 'eth_chainId' || method === 'eth_blockNumber') return route.fallback()
    await route.fulfill({ json: { jsonrpc: '2.0', id, error: { code: -32603, message: 'Unavailable' } } })
  })
  await page.goto('/app/treasury')
  await button(page, 'Connect test wallet').click()
  await expect(page.getByRole('alert')).toContainText('Couldn’t load treasury balances', { timeout: 20_000 })
  const access = page.getByRole('region', { name: 'Payroll operator access' })
  await expect(access).toContainText('Couldn’t verify access', { timeout: 20_000 })
  await expect(access.getByRole('button', { name: 'Revoke access', exact: true })).toBeEnabled()
  await expect(access.getByRole('button', { name: 'Check access', exact: true })).toBeEnabled()
  await expect(page.getByText('Public balances unavailable')).toBeVisible()
  await expect(page.getByText(/Active/)).toHaveCount(0)
  await access.getByRole('button', { name: 'Revoke access', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Revoke operator access')
})
