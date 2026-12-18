import { test, expect } from '@playwright/test'
import { encodeFunctionData, numberToHex, parseAbi } from 'viem'

test('without an injected wallet, no mint or approval is possible', async ({ page }) => {
  await page.goto('/fund.html')
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Install')
  for (const id of ['mint','approve','wrap']) await expect(page.locator('#' + id)).toBeDisabled()
})

for (const [id, balance, allowance, enabled, expectedBalance] of [
  ['0x38',0,0,'none',''],
  ['0x61',0,0,'mint','0.00 USDCMock · Wrapper allowance 0.00'],
  ['0x61',10000000,0,'approve','10.00 USDCMock · Wrapper allowance 0.00'],
  ['0x61',10000000,10000000,'wrap','10.00 USDCMock · Wrapper allowance 10.00'],
] as const) {
  test('read-only wallet fixture enables ' + enabled, async ({page}) => {
    await page.addInitScript(({id,balance,allowance}) => {
      const events = new Map<string, () => void>()
      Object.assign(window, {ethereum: {
        on: (event: string, handler: () => void) => events.set(event, handler),
        request: async ({method,params}: {method:string,params:Array<{data:string}>}) => {
          if (method === 'eth_chainId') return id
          if (method === 'eth_requestAccounts') events.get('accountsChanged')?.()
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['0x0000000000000000000000000000000000001234']
          if (method === 'eth_call') return '0x' + (params[0].data.startsWith('0x70a08231') ? balance : allowance).toString(16).padStart(64,'0')
          throw Error('Unexpected RPC')
        }
      }})
      window.addEventListener('test-wallet-change', () => events.get('accountsChanged')?.())
    }, {id,balance,allowance})
    await page.goto('/fund.html')
    await page.click('#connect')
    await expect(page.getByRole('status')).toContainText(enabled === 'none' ? '97' : 'Wallet ready')
    if (expectedBalance) await expect(page.locator('#balance')).toHaveText(expectedBalance)
    for (const op of ['mint','approve','wrap']) await expect(page.locator('#' + op)).toBeEnabled({enabled:op === enabled})
    await page.evaluate(() => window.dispatchEvent(new Event('test-wallet-change')))
    await expect(page.locator('#balance')).toBeEmpty()
    await expect(page.locator('#wrap')).toBeDisabled()
  })
}

test('funding recovery keeps the submitted hash across reload', async ({page}) => {
  const hash = '0x' + 'ab'.repeat(32)
  await page.goto('/fund.html')
  await page.evaluate(value => sessionStorage.setItem('veilpay.97.funding',value),hash)
  await page.reload()
  await expect(page.locator('#tx')).toContainText(hash)
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.locator('#tx').evaluate(link => link.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await expect(page.locator('#connect')).toBeDisabled()
  await page.locator('#reconciled').click()
  await expect(page.locator('#connect')).toBeEnabled()
})

test('an unknown funding outcome does not point to a previous transaction', async ({page}) => {
  const hash = '0x' + 'ab'.repeat(32)
  await page.addInitScript((hash) => {
    sessionStorage.setItem('veilpay.97.funding',hash)
    Object.assign(window,{ethereum:{
      on: () => {},
      request: async ({method}: {method:string}) => {
        if (method === 'eth_chainId') return '0x61'
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x0000000000000000000000000000000000001234']
        if (method === 'eth_call') return '0x' + '0'.repeat(64)
        throw new Error('mock wallet response lost')
      }
    }})
  },hash)
  await page.goto('/fund.html')
  await expect(page.locator('#tx')).toContainText(hash)
  await page.click('#reconciled')
  await page.click('#connect')
  await page.click('#mint')
  await expect(page.locator('#reconciled')).toBeVisible()
  await expect(page.locator('#tx')).toBeEmpty()
  await expect(page.locator('#tx')).not.toHaveAttribute('href')
})

test('bfcache restore syncs funding hash and never deletes a newer pending hash', async ({ page }) => {
  const oldHash = '0x' + 'aa'.repeat(32)
  const newHash = '0x' + 'bb'.repeat(32)
  await page.goto('/fund.html')
  await page.evaluate(value => sessionStorage.setItem('veilpay.97.funding', value), oldHash)
  await page.reload()
  await expect(page.locator('#tx')).toContainText(oldHash)
  await page.evaluate(value => sessionStorage.setItem('veilpay.97.funding', value), newHash)
  await page.click('#reconciled')
  await expect(page.locator('#tx')).toContainText(newHash)
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBe(newHash)
  const thirdHash = '0x' + 'cc'.repeat(32)
  await page.evaluate(value => {
    sessionStorage.setItem('veilpay.97.funding', value)
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  }, thirdHash)
  await expect(page.locator('#tx')).toContainText(thirdHash)
})

test('superseded funding prompt after pagehide or wallet change preserves awaiting-wallet, validates hashes/receipts and avoids deadlock', async ({ page }) => {
  const staleHash = '0x' + 'ee'.repeat(32)
  const goodHash = '0x' + '11'.repeat(32)
  await page.addInitScript(() => {
    const events = new Map<string, () => void>()
    const prompts: { resolve: (v: string) => void, reject: (e: unknown) => void }[] = []
    Object.assign(window, {
      prompts,
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        request: async ({ method }: { method: string }) => {
          if (method === 'eth_chainId') return '0x61'
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x0000000000000000000000000000000000001234']
          if (method === 'eth_call') return '0x' + '0'.repeat(64)
          if (method === 'eth_estimateGas') return '0x5208'
          if (method === 'eth_sendTransaction') {
            if (Reflect.get(window, 'badHash')) return '0x1234'
            if (Reflect.get(window, 'incompleteReceipt')) return Reflect.get(window, 'goodHash')
            return new Promise<string>((resolve, reject) => { prompts.push({ resolve, reject }) })
          }
          if (method === 'eth_getTransactionReceipt') {
            return {
              transactionHash: Reflect.get(window, 'goodHash'),
              blockNumber: null,
              status: '0x1',
              logs: [],
            }
          }
          throw Error('Unexpected RPC ' + method)
        },
      },
    })
    for (const name of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(name, () => events.get(name)?.())
    }
  })

  // 1. accountsChanged during in-flight tx must not deadlock UI; recovery stays usable without reload
  await page.goto('/fund.html')
  await page.click('#connect')
  await expect(page.locator('#mint')).toBeEnabled()
  await page.click('#mint')
  await page.waitForFunction(() => (Reflect.get(window, 'prompts') as unknown[]).length === 1)
  await page.evaluate(() => window.dispatchEvent(new Event('accountsChanged')))
  await expect(page.locator('#recovery')).toBeVisible()
  await expect(page.locator('#reconciled')).toBeEnabled()
  await page.click('#reconciled')
  await expect(page.locator('#connect')).toBeEnabled()

  // 2. Malformed hash from wallet keeps awaiting-wallet recovery hold intact
  await page.evaluate(() => Reflect.set(window, 'badHash', true))
  await page.click('#connect')
  await page.click('#mint')
  await expect(page.locator('#recovery')).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBe('awaiting-wallet')
  await expect(page.locator('#tx')).not.toHaveAttribute('href')
  await page.click('#reconciled')
  await page.evaluate(() => Reflect.set(window, 'badHash', false))

  // 3. Incomplete receipt (blockNumber: null) must keep the submitted hash hold active
  await page.evaluate(h => { Reflect.set(window, 'goodHash', h); Reflect.set(window, 'incompleteReceipt', true) }, goodHash)
  await page.click('#connect')
  await page.click('#mint')
  await expect(page.locator('#recovery')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Incomplete receipt')
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBe(goodHash)
  await page.click('#reconciled')
  await page.evaluate(() => Reflect.set(window, 'incompleteReceipt', false))

  // 4. Superseded prompt #2 after pagehide cannot erase a newer awaiting-wallet marker
  await page.click('#connect')
  await page.click('#mint')
  await page.waitForFunction(() => (Reflect.get(window, 'prompts') as unknown[]).length === 2)
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    sessionStorage.setItem('veilpay.97.funding', 'awaiting-wallet')
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(page.locator('#mint')).toBeDisabled()
  await page.evaluate(async () => {
    (Reflect.get(window, 'prompts') as { reject: (e: unknown) => void }[])[1].reject({ code: 4001 })
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBe('awaiting-wallet')

  // 5. Superseded prompt #3 late resolution cannot overwrite a newer awaiting-wallet marker
  await page.click('#reconciled')
  await page.click('#connect')
  await page.click('#mint')
  await page.waitForFunction(() => (Reflect.get(window, 'prompts') as unknown[]).length === 3)
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    sessionStorage.setItem('veilpay.97.funding', 'awaiting-wallet')
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await page.evaluate(async h => {
    (Reflect.get(window, 'prompts') as { resolve: (v: string) => void }[])[2].resolve(h)
    await Promise.resolve()
    await Promise.resolve()
  }, staleHash)
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBe('awaiting-wallet')
  await expect(page.locator('#tx')).toBeEmpty()

  // 6. Storage cleared during open wallet prompt still records newly broadcast tx; storage failure fails closed
  await page.click('#reconciled')
  await page.click('#connect')
  await page.click('#mint')
  await page.waitForFunction(() => (Reflect.get(window, 'prompts') as unknown[]).length === 4)
  await page.evaluate(h => {
    sessionStorage.removeItem('veilpay.97.funding')
    ;(Reflect.get(window, 'prompts') as { resolve: (v: string) => void }[])[3].resolve(h)
  }, goodHash)
  await expect(page.locator('#recovery')).toBeVisible()
  await expect(page.locator('#tx')).toContainText(goodHash)
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBe(goodHash)
  await page.evaluate(() => {
    Object.defineProperty(Storage.prototype, 'getItem', {
      configurable: true,
      value: () => { throw new DOMException('Blocked', 'SecurityError') },
    })
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(page.locator('#recovery')).toBeVisible()
  await expect(page.locator('#tx')).toContainText(goodHash)
  await page.click('#reconciled')
  await expect(page.locator('#recovery')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Enable session storage to continue.')
  await expect(page.locator('#connect')).toBeDisabled()
})

test('funding blocks stale dispatch during the final wallet network check', async ({page}) => {
  await page.addInitScript(() => {
    let change = () => {}
    let calls = 0
    Object.assign(window, {ethereum: {
      on(event:string, listener:()=>void) { if (event === 'accountsChanged') change = listener },
      async request({method}:{method:string}) {
        if (method === 'eth_chainId') {
          if (calls >= 3) { change(); document.body.dataset.changed = 'yes' }
          return '0x61'
        }
        if (method === 'eth_call') { calls++; return '0x' + '0'.repeat(64) }
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x0000000000000000000000000000000000001234']
        if (method.includes('sendTransaction')) document.body.dataset.sent = 'yes'
        throw Error(method)
      }
    }})
  })
  await page.goto('/fund.html')
  await page.click('#connect')
  await page.click('#mint')
  await expect(page.locator('body')).toHaveAttribute('data-changed','yes')
  expect(await page.locator('body').getAttribute('data-sent')).toBeNull()
})

test('funding displays wallet extension reminder after 10 seconds while waiting for wallet confirmation and clears on rejection', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.clock.install()
  await page.addInitScript(() => {
    const prompts: { reject: (e: unknown) => void }[] = []
    Object.assign(window, {
      prompts,
      ethereum: {
        on: () => {},
        request: async ({ method }: { method: string }) => {
          if (method === 'eth_chainId') return Reflect.get(window, 'wrongFundingChain') ? '0x38' : '0x61'
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x0000000000000000000000000000000000001234']
          if (method === 'eth_call') return '0x' + '0'.repeat(64)
          if (method === 'eth_estimateGas') return '0x5208'
          if (method === 'eth_sendTransaction') return new Promise((_, reject) => { prompts.push({ reject }) })
          throw Error('Unexpected RPC ' + method)
        },
      },
    })
  })
  await page.goto('/fund.html')
  await page.evaluate(() => Reflect.set(window, 'wrongFundingChain', true))
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Connect to BSC Testnet')
  await expect(page.getByRole('status')).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => Reflect.set(window, 'wrongFundingChain', false))
  await page.click('#connect')
  await expect(page.locator('#mint')).toBeEnabled()
  await page.click('#mint')
  await page.waitForFunction(() => (Reflect.get(window, 'prompts') as unknown[]).length === 1)
  await expect(page.locator('#next')).toContainText('Waiting for your wallet')
  await expect(page.locator('#tx')).toBeEmpty()
  await page.clock.runFor(5_000)
  await expect(page.getByRole('status')).not.toContainText('wallet extension icon')
  await page.clock.runFor(5_000)
  await expect(page.getByRole('status')).toContainText('wallet extension icon')
  await expect(page.getByRole('status')).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => (Reflect.get(window, 'prompts') as { reject: (e: unknown) => void }[])[0].reject({ code: 4001 }))
  await expect(page.locator('#connect')).toBeEnabled()
  await expect(page.getByRole('status')).not.toContainText('wallet extension icon')
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBeNull()
})

test('funding executes complete Mint -> Approve -> Wrap sequence with exact calldata and clean storage (TC04-04)', async ({ page }) => {
  const account = '0x0000000000000000000000000000000000001234' as const
  const token = '0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc' as const
  const wrapper = '0xbd875fbc6048461f703691793049da082cef9e78' as const
  const units = 10_000_000n
  const abi = parseAbi([
    'function mint(address,uint256)',
    'function approve(address,uint256) returns (bool)',
    'function wrap(address,uint256)',
  ])
  const expectedCalls = [
    { to: token, data: encodeFunctionData({ abi, functionName: 'mint', args: [account, units] }), hash: '0x' + '11'.repeat(32) },
    { to: token, data: encodeFunctionData({ abi, functionName: 'approve', args: [wrapper, units] }), hash: '0x' + '22'.repeat(32) },
    { to: wrapper, data: encodeFunctionData({ abi, functionName: 'wrap', args: [account, units] }), hash: '0x' + '33'.repeat(32) },
  ]
  const sent: { to: string, data: string }[] = []
  let balance = 0n
  let allowance = 0n

  await page.exposeFunction('handleFundRpc', (method: string, params: unknown[]) => {
    if (method === 'eth_call') {
      const [{ data }] = params as [{ data: string }]
      const value = data.startsWith('0x70a08231') ? balance : allowance
      return numberToHex(value, { size: 32 })
    }
    if (method === 'eth_sendTransaction') {
      const [tx] = params as [{ to: string, data: string }]
      const step = expectedCalls[sent.length]
      expect(step, 'Unexpected extra funding transaction').toBeDefined()
      expect(tx.to.toLowerCase()).toBe(step.to)
      expect(tx.data.toLowerCase()).toBe(step.data.toLowerCase())
      sent.push(tx)
      if (sent.length === 1) balance = units
      if (sent.length === 2) allowance = units
      if (sent.length === 3) { balance = 0n; allowance = 0n }
      return step.hash
    }
    if (method === 'eth_getTransactionReceipt') {
      const [hash] = params as [string]
      const index = expectedCalls.findIndex(c => c.hash === hash)
      expect(index).toBeGreaterThanOrEqual(0)
      return {
        transactionHash: hash, from: account, to: expectedCalls[index].to,
        blockNumber: numberToHex(100 + index), status: '0x1', logs: [],
      }
    }
    throw Error('Unexpected RPC ' + method)
  })

  await page.addInitScript(acct => {
    Object.assign(window, {
      ethereum: {
        on: () => {},
        request: async ({ method, params }: { method: string, params?: unknown[] }) => {
          if (method === 'eth_chainId') return '0x61'
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [acct]
          if (method === 'eth_estimateGas') return '0x15f90'
          if (method === 'eth_blockNumber') return '0x64'
          return Reflect.get(window, 'handleFundRpc')(method, params ?? [])
        },
      },
    })
  }, account)

  await page.goto('/fund.html')
  await page.click('#connect')
  await expect(page.locator('#balance')).toHaveText('0.00 USDCMock · Wrapper allowance 0.00')
  await expect(page.locator('#mint')).toBeEnabled()
  await expect(page.locator('#approve')).toBeDisabled()
  await expect(page.locator('#wrap')).toBeDisabled()

  await page.click('#mint')
  await expect(page.locator('#balance')).toHaveText('10.00 USDCMock · Wrapper allowance 0.00')
  await expect(page.locator('#status')).toContainText('Confirmed. Continue to the next step.')
  await expect(page.locator('#mint')).toBeDisabled()
  await expect(page.locator('#approve')).toBeEnabled()
  await expect(page.locator('#wrap')).toBeDisabled()
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBeNull()

  await page.click('#approve')
  await expect(page.locator('#balance')).toHaveText('10.00 USDCMock · Wrapper allowance 10.00')
  await expect(page.locator('#approve')).toBeDisabled()
  await expect(page.locator('#wrap')).toBeEnabled()
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.funding'))).toBeNull()

  await page.click('#wrap')
  await expect(page.locator('#status')).toContainText('Wrap confirmed. Return to the transfer lab.')
  await expect(page.locator('#balance')).toHaveText('0.00 USDCMock · Wrapper allowance 0.00')
  await expect(page.locator('#wrap')).toBeDisabled()
  await expect(page.locator('#mint')).toBeEnabled()
  expect(sent).toHaveLength(3)
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})

test('funding handles rejected connect (4001), locked wallet connect, and mid-session lock fail-closed (TC02-03, TC02-06)', async ({ page }) => {
  await page.addInitScript(() => {
    const events = new Map<string, () => void>()
    Object.assign(window, {
      fundConnectMode: 'reject',
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        removeListener: (event: string) => events.delete(event),
        request: async ({ method }: { method: string }) => {
          if (method === 'eth_chainId') return '0x61'
          if (method === 'eth_requestAccounts') {
            const mode = Reflect.get(window, 'fundConnectMode')
            if (mode === 'reject') throw Object.assign(Error('Rejected'), { code: 4001 })
            if (mode === 'locked') return []
            return ['0x0000000000000000000000000000000000001234']
          }
          if (method === 'eth_accounts') {
            return Reflect.get(window, 'fundConnectMode') === 'locked' ? [] : ['0x0000000000000000000000000000000000001234']
          }
          if (method === 'eth_call') return '0x' + '0'.repeat(64)
          throw Error('Unexpected RPC ' + method)
        },
      },
    })
    window.addEventListener('fund-lock', () => {
      Reflect.set(window, 'fundConnectMode', 'locked')
      events.get('accountsChanged')?.()
    })
  })
  await page.goto('/fund.html')

  // 1. User rejects connect with 4001
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Wallet request cancelled.')
  await expect(page.locator('#connect')).toBeEnabled()
  for (const op of ['mint', 'approve', 'wrap']) await expect(page.locator('#' + op)).toBeDisabled()

  // 2. Locked wallet exposes no account
  await page.evaluate(() => Reflect.set(window, 'fundConnectMode', 'locked'))
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Connect to BSC Testnet (97) and refresh.')
  for (const op of ['mint', 'approve', 'wrap']) await expect(page.locator('#' + op)).toBeDisabled()

  // 3. Unlock -> connect -> lock mid-session clears balance and disables operations
  await page.evaluate(() => Reflect.set(window, 'fundConnectMode', 'ok'))
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Wallet ready.')
  await expect(page.locator('#mint')).toBeEnabled()

  await page.evaluate(() => window.dispatchEvent(new Event('fund-lock')))
  await expect(page.locator('#balance')).toBeEmpty()
  for (const op of ['mint', 'approve', 'wrap']) await expect(page.locator('#' + op)).toBeDisabled()

  // 4. Reconnect while locked remains fail-closed
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Connect to BSC Testnet (97) and refresh.')
  for (const op of ['mint', 'approve', 'wrap']) await expect(page.locator('#' + op)).toBeDisabled()
})

// Phase E: the three public steps are a stepper with state, next step and the way back. The page stays React-free and Zama-free.
test('funding stepper shows step states, next step, public-not-salary copy, back links and loads no React or Zama', async ({ page }) => {
  const scripts: { url: string, body: string }[] = []
  page.on('response', async response => {
    if (response.request().resourceType() === 'script') scripts.push({ url: response.url(), body: await response.text().catch(() => '') })
  })
  await page.addInitScript(() => {
    const events = new Map<string, () => void>()
    Object.assign(window, { ethereum: {
      on: (event: string, handler: () => void) => events.set(event, handler),
      request: async ({ method, params }: { method: string, params: Array<{ data: string }> }) => {
        if (method === 'eth_chainId') return '0x61'
        if (method === 'eth_requestAccounts') events.get('accountsChanged')?.()
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['0x0000000000000000000000000000000000001234']
        if (method === 'eth_call') return '0x' + (params[0].data.startsWith('0x70a08231') ? 10000000 : 0).toString(16).padStart(64, '0')
        throw Error('Unexpected RPC')
      },
    } })
  })
  await page.goto('/fund.html')
  await expect(page.locator('main')).toContainText('not salary transfers')
  await expect(page.getByRole('link', { name: '← Treasury', exact: true })).toHaveAttribute('href', '/app/treasury')
  await expect(page.getByRole('link', { name: 'Payroll', exact: true })).toHaveAttribute('href', '/app/payroll')
  await expect(page.getByRole('link', { name: /Transfer lab/ })).toHaveAttribute('href', '/playground#lab')
  const steps = page.getByRole('list', { name: 'Funding steps' }).getByRole('listitem')
  await expect(steps).toHaveCount(3)
  for (const id of ['mint', 'approve', 'wrap']) await expect(page.locator('#step-' + id)).toHaveAttribute('data-state', 'wallet')
  await expect(steps.nth(0)).toContainText('Needs wallet')
  await expect(page.locator('#next')).toContainText('Connect or refresh')
  await expect(page.locator('main')).toContainText('paid in test BNB (tBNB)')
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Wallet ready')
  await expect(page.locator('#balance')).toHaveText('10.00 USDCMock · Wrapper allowance 0.00')
  await expect(page.locator('#step-mint')).toHaveAttribute('data-state', 'done')
  await expect(page.locator('#step-mint')).toContainText('Done')
  await expect(page.locator('#step-approve')).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('#step-approve')).toContainText('Next')
  await expect(page.locator('#step-wrap')).toHaveAttribute('data-state', 'waiting')
  await expect(page.locator('#step-wrap')).toContainText('After step 2')
  await expect(page.locator('#next')).toHaveText('Next: approve the wrapper for exactly 10 USDCMock.')
  await expect(page.locator('#approve')).toBeEnabled()
  // Exactly one live region, so the stepper never competes with status messages.
  await expect(page.getByRole('status')).toHaveCount(1)
  // A wallet change resets the stepper to "needs wallet".
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
  await expect(page.locator('#step-mint')).toHaveAttribute('data-state', 'wallet')
  // Nothing sensitive in the URL, and only the funding bundle ran: no React, no Zama SDK.
  expect(new URL(page.url()).search + new URL(page.url()).hash).toBe('')
  expect(scripts.length).toBeGreaterThan(0)
  for (const { url, body } of scripts) {
    expect(url).not.toMatch(/\/assets\/(zama|site|main|workspace|docsPage|jetbrains-mono|payrollChain|employeeChain)-/)
    expect(body).not.toContain('react.transitional.element')
    expect(body).not.toMatch(/relayer|tfhe/i)
  }
})

test('wallet card: plain states in the body font, a full address in mono wrapped into even lines at 375px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.addInitScript(() => {
    Object.assign(window, { ethereum: { on() {}, removeListener() {}, request: async ({ method }: { method: string }) => {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x' + '9'.repeat(40)]
      if (method === 'eth_chainId') return '0x61'
      if (method === 'eth_call') return '0x' + '0'.repeat(64)
      throw Error('Unexpected RPC')
    } } })
  })
  await page.goto('/fund.html')
  const account = page.locator('#account')
  const mono = () => account.evaluate(e => /mono/i.test(getComputedStyle(e).fontFamily))
  await expect(account).toHaveText('No wallet connected')
  expect(await mono()).toBe(false)
  await page.click('#connect')
  await expect(page.getByRole('status')).toContainText('Wallet ready')
  await expect(account).toHaveText('0x' + '9'.repeat(40))
  expect(await mono()).toBe(true)
  // Line widths of the address text: if it wraps, the shortest line is at least half the longest (no stray tail).
  const lines = await account.evaluate(e => {
    const range = document.createRange()
    range.selectNodeContents(e.firstChild!)
    return [...range.getClientRects()].map(r => r.width).filter(w => w > 0)
  })
  if (lines.length > 1) expect(Math.min(...lines) / Math.max(...lines)).toBeGreaterThan(0.5)
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
  await expect(account).toHaveText('Refresh wallet')
  expect(await mono()).toBe(false)
})
