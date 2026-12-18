import { expect, test, type Page } from '@playwright/test'
import { encodeAbiParameters, numberToHex, pad, toEventSelector, toFunctionSelector } from 'viem'
import { readFileSync } from 'node:fs'

const deployment = JSON.parse(readFileSync(new URL('../../deployments/97-batch.json', import.meta.url), 'utf8'))
const sender = '0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec'
const roster = [
  '0x9829C37967C42DFdC022402d889B2bdAFA099dfF',
  '0xC94300182710525711C4826C444f73B0D196BB6A',
  '0xf365AAD85002dC128F464E39F960325d9dE8B54C',
] as const
const word = (n: number) => numberToHex(n, { size: 32 })
const rpcUrl = 'https://bsc-testnet.bnbchain.org/**'

async function publicRpc(page: Page, incomplete = false) {
  await page.route(rpcUrl, async route => {
    const { id, method, params } = route.request().postDataJSON()
    let result
    if (method === 'eth_chainId') result = '0x61'
    else if (method === 'eth_call') {
      if (params[0].data.startsWith(toFunctionSelector('getRun(address,uint32)'))) {
        result = encodeAbiParameters([{ type: 'address[]' }, { type: 'bool' }], [roster, true])
      } else if (params[0].to.toLowerCase() === deployment.token.toLowerCase()) result = word(10)
      else result = encodeAbiParameters(Array(4).fill({ type: 'bytes32' }), [word(11), word(12), word(13), word(14)])
    } else if (method === 'eth_getTransactionReceipt') {
      const retry = params[0] === deployment.transactions.retry
      result = {
        from: sender, to: deployment.address, transactionHash: params[0], gasUsed: incomplete ? undefined : numberToHex(retry ? 1782721 : 2037657),
        blockNumber: numberToHex(retry ? 148938768 : 148938727), status: '0x1',
        logs: roster.flatMap((address, index) => {
          const handle = word(index + (retry ? 4 : 1))
          return [
            { address: deployment.token, data: '0x', topics: [toEventSelector('ConfidentialTransfer(address,address,bytes32)'), pad(sender), pad(address), handle] },
            { address: deployment.address, data: handle, topics: [toEventSelector('SettlementAttempted(address,uint32,address,bytes32)'), pad(sender), word(202612), pad(address)] },
          ]
        }),
      }
    } else throw Error('Unexpected public request ' + method)
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })
}

async function wallet(page: Page, initialChain = '0x61', scenario?: 'reject' | 'change' | 'addChain') {
  await page.addInitScript(({ initialChain, scenario }) => {
    let chain = initialChain
    let added = false
    const requests: string[] = []
    const events = new Map<string, () => void>()
    const address = '0x0000000000000000000000000000000000001234'
    Object.assign(window, { requests, ethereum: {
      on: (event: string, callback: () => void) => events.set(event, callback),
      removeListener: (event: string) => events.delete(event),
      request: async ({ method, params }: { method: string, params: [{ chainId: string }] }) => {
        requests.push(method)
        if (method === 'eth_requestAccounts') {
          if (scenario === 'reject') throw Object.assign(Error('Rejected'), { code: 4001 })
          events.get('accountsChanged')?.()
          return [address]
        }
        if (method === 'eth_accounts') {
          if (scenario === 'change') queueMicrotask(() => events.get('accountsChanged')?.())
          return [address]
        }
        if (method === 'eth_chainId') return (Reflect.get(window, 'manualChain') as string | undefined) ?? chain
        if (method === 'wallet_switchEthereumChain') {
          if (Reflect.get(window, 'failSwitch')) throw Object.assign(Error('Unsupported'), { code: -32601 })
          if (Reflect.get(window, 'rejectSwitch')) throw Object.assign(Error('Rejected'), { code: 4001 })
          if (scenario === 'addChain' && !added) throw Object.assign(Error('Unrecognized chain'), { code: 4902 })
          chain = params[0].chainId
          events.get('chainChanged')?.()
          return null
        }
        if (method === 'wallet_addEthereumChain') {
          added = true
          return null
        }
        throw Error('Unexpected wallet method')
      },
    } })
    for (const name of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(name, () => events.get(name)?.())
    }
  }, { initialChain, scenario })
}

for (const width of [390, 768, 1440]) {
  test('direct how-it-works link at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 })
    await page.goto('/#how')
    await expect(page.getByRole('heading', { name: 'What stays private?' })).toBeInViewport()
  })

  test('landing, dashboard and receipt navigation at ' + width, async ({ page }) => {
    await page.setViewportSize({width, height: 850})
    await publicRpc(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: /Pay your team/ })).toBeVisible()
    await expect(page.getByRole('link', { name: 'BscScan' })).toHaveAttribute('href', 'https://testnet.bscscan.com/tx/' + deployment.transactions.settle)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width < 960) {
      await page.getByRole('button', { name: 'Open menu' }).click()
      await expect(page.getByRole('link', { name: 'How it works' })).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await page.getByRole('link', { name: 'Open dashboard' }).click()
    await expect(page.getByText(/Contract and receipts checked/)).toBeVisible()
    await expect(page.locator('tbody tr')).toHaveCount(3)
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByText('Block 148,938,768')).toBeVisible()
    await page.locator('tbody summary').first().click()
    await expect(page.getByText(word(4))).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width < 960) await page.getByRole('button', { name: 'Open menu' }).click()
    await page.getByRole('link', { name: 'Transactions', exact: true }).click()
    await expect(page.locator('#transactions a')).toHaveCount(7)
    await expect(page).toHaveURL(/#transactions$/)
    await expect(page.getByRole('dialog')).not.toBeVisible()
  })
}

for (const size of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
  test(`landing CTAs lead to the no-wallet demo and keep title, network and primary CTA above the fold at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size)
    await publicRpc(page)
    await page.goto('/')
    const demo = page.getByRole('link', { name: /Try the demo/ })
    await expect(demo).toHaveAttribute('href', '/playground#demo')
    await expect(demo).toContainText('No wallet needed')
    // The small "No wallet needed" note keeps ≥4.5:1 contrast on the teal button (it was 4.497:1).
    const noteContrast = await demo.locator('.cta-note').evaluate(note => {
      const rgba = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number)
      const [r, g, b, a = 1] = rgba(getComputedStyle(note).color)
      const [br, bg, bb] = rgba(getComputedStyle(note.parentElement!).backgroundColor)
      const mix = [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)]
      const lum = (c: number[]) => c.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      const [hi, lo] = [lum(mix), lum([br, bg, bb])].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    })
    expect(noteContrast).toBeGreaterThanOrEqual(4.5)
    await expect(page.getByRole('link', { name: 'Open dashboard' })).toHaveAttribute('href', '/app')
    // Title, network label and primary CTA visible without scrolling
    await expect(page.getByRole('heading', { level: 1, name: /Pay your team/ })).toBeInViewport({ ratio: 1 })
    const tags = page.getByRole('list', { name: 'Technology and network' })
    await expect(tags.getByText('BSC Testnet')).toBeInViewport({ ratio: 1 })
    await expect(tags.getByText('Zama FHE')).toBeInViewport({ ratio: 1 })
    await expect(demo).toBeInViewport({ ratio: 1 })
    await expect(page.getByText(/Wallet addresses, payment timing and gas stay public/)).toBeVisible()
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    // Playground and Connect paths stay available; landing never loads the Zama SDK or WASM
    if (size.width < 960) await page.getByRole('button', { name: 'Open menu' }).click()
    await expect(page.getByRole('link', { name: 'Privacy playground' })).toHaveAttribute('href', '/playground')
    if (size.width < 960) await page.keyboard.press('Escape')
    await expect(page.getByRole('link', { name: 'Connect wallet' })).toHaveAttribute('href', '/connect')
    expect(await page.evaluate(() => performance.getEntriesByType('resource').map(r => r.name)
      .filter(name => /zama|wasm|tfhe|relayer/i.test(name)))).toEqual([])
    await page.getByRole('link', { name: /What stays private/ }).click()
    await expect(page.getByRole('heading', { name: 'What stays private?' })).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width)
    // The demo itself needs no RPC: fail every public request before following the CTA
    await page.unroute(rpcUrl)
    await page.route(rpcUrl, route => route.abort())
    await page.goto('/')
    await demo.click()
    await expect(page).toHaveURL(/\/playground#demo$/)
    await expect(page.locator('.pg-cta')).toBeInViewport({ ratio: 1 })
  })
}

test('a failed network check retains recorded links and can be retried', async ({ page }) => {
  await publicRpc(page)
  await page.route(rpcUrl, async route => {
    const { id } = route.request().postDataJSON()
    await route.fulfill({ json: { jsonrpc: '2.0', id, result: '0x38' } })
  }, { times: 1 })
  await page.goto('/app')
  await expect(page.getByRole('alert')).toContainText('Couldn’t verify')
  await expect(page.locator('#transactions a')).toHaveCount(7)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(3)
})

test('no provider or rejected connection leaves the dashboard public', async ({ page }) => {
  await page.goto('/connect')
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('injected wallet')
  await wallet(page, '0x61', 'reject')
  await page.reload()
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('cancelled')
  await publicRpc(page)
  await page.getByRole('link', { name: 'Continue without a wallet' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(3)
})

test('wallet requires chain 97 and resets filtered entries on wallet changes', async ({ page }) => {
  await publicRpc(page)
  await wallet(page, '0x38')
  await page.goto('/connect')
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await expect(page.getByRole('button', { name: /Disconnect/ })).not.toBeVisible()
  await page.getByRole('button', { name: 'Switch to BSC Testnet' }).click()
  await expect(page).toHaveURL(/\/app$/)
  await expect(page.locator('.overview-note')).toContainText('Showing the public recorded December 2026 test run.')
  await expect(page.locator('.overview-note').getByRole('link', { name: 'Payroll history' })).toHaveAttribute('href', '/app/payroll')
  await expect(page.locator('.overview-note').getByRole('link', { name: 'Employee portal' })).toHaveAttribute('href', '/employee')
  await page.getByRole('checkbox').check()
  await expect(page.getByText('This wallet has no entries in the recorded run.')).toBeVisible()
  for (const name of ['accountsChanged', 'chainChanged', 'disconnect']) {
    await page.evaluate(name => window.dispatchEvent(new Event(name)), name)
    await expect(page.getByRole('alert')).toContainText('Wallet changed')
    await expect(page.getByRole('checkbox')).not.toBeVisible()
    await expect(page.locator('tbody tr')).toHaveCount(3)
    await page.getByRole('button', { name: 'Connect wallet' }).click()
    await expect(page.getByRole('button', { name: /Disconnect/ })).toBeVisible()
  }
  const disconnectBtn = page.getByRole('button', { name: /Disconnect/ })
  await expect(disconnectBtn).toHaveAttribute('title', /in this tab/)
  await disconnectBtn.click()
  await expect(page.locator('.overview-note')).toHaveCount(0)
  await expect(page.getByRole('checkbox')).not.toBeVisible()
  await expect(page.getByText(/Disconnected in this tab\. Site permissions stay managed in your wallet extension\./)).toBeVisible()
  const requests = await page.evaluate(() => (window as Window & { requests?: string[] }).requests)
  expect(new Set(requests)).toEqual(new Set(['eth_requestAccounts', 'eth_accounts', 'eth_chainId', 'wallet_switchEthereumChain']))
  // Reload stays memory-only: zero auto wallet RPCs and empty storage (BUG-005)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible()
  expect(await page.evaluate(() => (window as Window & { requests?: string[] }).requests)).toEqual([])
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})

test('an incomplete receipt leaves the retry and archived links accessible', async ({ page }) => {
  await publicRpc(page, true)
  await page.goto('/app')
  await expect(page.getByRole('alert')).toContainText('Couldn’t verify')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.locator('#transactions a')).toHaveCount(7)
})

  test('account change during final checks invalidates late wallet results', async ({ page }) => {
  await wallet(page, '0x61', 'change')
  await page.goto('/connect')
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('Wallet changed')
  await expect(page).toHaveURL(/\/connect$/)
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeEnabled()
})

for (const width of [390, 768, 1440]) {
  test('documentation page, contract registry, skip link and dashboard onboarding at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 })
    await publicRpc(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: /Pay your team/ })).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused()
    await page.keyboard.press('Enter')
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('main-content')

    await page.goto('/docs#contracts')
    await expect(page).toHaveTitle('Documentation · VeilPay')
    await expect(page.getByRole('heading', { name: /Deployed testnet contracts/ })).toBeInViewport()
    for (const addr of [
      deployment.address,
      deployment.token,
      '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC',
      '0xca014197cbC3A30f9f3ac126163b0E9d56511fC7',
    ]) {
      await expect(page.getByRole('link', { name: new RegExp(addr, 'i') })).toBeVisible()
    }
    await expect(page.getByText(/Explicit metadata disclosure/)).toBeVisible()
    await expect(page.getByText(/not undergone an external security audit/i)).toBeVisible()
    await page.getByRole('link', { name: 'Skip to main content' }).focus()
    await page.keyboard.press('Enter')
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('main-content')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

    await page.getByRole('link', { name: 'Open dashboard' }).click()
    await expect(page.getByRole('heading', { name: 'Explore VeilPay by role' })).toBeVisible()
    await page.getByRole('link', { name: 'Skip to main content' }).focus()
    await page.keyboard.press('Enter')
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('main-content')
    if (width >= 960) {
      await expect(page.locator('aside').getByRole('link', { name: 'Overview' })).toHaveCSS('background-color', 'rgb(18, 51, 52)')
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    // Phase D: the employee role card's entry point is the 'Find my payslip' link (was the whole card link).
    await page.getByRole('link', { name: 'Find my payslip' }).click()
    await expect(page).toHaveURL('/employee')
  })
}

test('wallet handles EIP-1193 4902 addChain fallback and preserves wrongChain on rejected switch', async ({ page }) => {
  await publicRpc(page)
  await wallet(page, '0x38', 'addChain')
  await page.goto('/connect')
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await page.evaluate(() => Reflect.set(window, 'rejectSwitch', true))
  await page.getByRole('button', { name: 'Switch to BSC Testnet' }).click()
  await expect(page.getByRole('alert')).toContainText('cancelled')
  const remedy = page.locator('.connect-help .is-current')
  await expect(remedy).toContainText('Switch to BSC Testnet')
  await expect(remedy).not.toContainText('Change wallet')
  await expect(page.locator('.connect-help')).not.toContainText('Nothing was shared')
  await expect(page.getByRole('button', { name: 'Switch to BSC Testnet' })).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'rejectSwitch', false))
  await page.getByRole('button', { name: 'Switch to BSC Testnet' }).click()
  await expect(page).toHaveURL(/\/app$/)
  const requests = await page.evaluate(() => (window as Window & { requests?: string[] }).requests)
  expect(requests).toContain('wallet_addEthereumChain')
})

test('wallet recovers after unsupported switchChain when user manually switches to chain 97', async ({ page }) => {
  await publicRpc(page)
  await wallet(page, '0x38')
  await page.goto('/connect')
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await page.evaluate(() => Reflect.set(window, 'failSwitch', true))
  await page.getByRole('button', { name: 'Switch to BSC Testnet' }).click()
  await expect(page.getByRole('alert')).toContainText('select BSC Testnet')
  await expect(page.getByRole('button', { name: 'Switch to BSC Testnet' })).toBeVisible()
  // User manually switches wallet to BSC Testnet (0x61) while wallet_switchEthereumChain still throws -32601
  await page.evaluate(() => Reflect.set(window, 'manualChain', '0x61'))
  await page.getByRole('button', { name: 'Switch to BSC Testnet' }).click()
  await expect(page).toHaveURL(/\/app$/)
  await expect(page.getByRole('button', { name: /Disconnect/ })).toBeVisible()
})

test('locked wallet fails closed on connect and mid-session lock clears connected state (TC02-06)', async ({ page }) => {
  await publicRpc(page)
  await page.addInitScript(() => {
    const events = new Map<string, () => void>()
    const address = '0x0000000000000000000000000000000000001234'
    Object.assign(window, {
      locked: true,
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        removeListener: (event: string) => events.delete(event),
        request: async ({ method }: { method: string }) => {
          if (method === 'eth_chainId') return '0x61'
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') {
            return Reflect.get(window, 'locked') ? [] : [address]
          }
          throw Error('Unexpected wallet request: ' + method)
        },
      },
    })
    window.addEventListener('lock-wallet', () => {
      Reflect.set(window, 'locked', true)
      events.get('accountsChanged')?.()
    })
  })
  await page.goto('/connect')
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('No account selected')
  await expect(page).toHaveURL(/\/connect$/)

  // Unlock wallet -> connect succeeds -> lock mid-session clears connected controls immediately
  await page.evaluate(() => Reflect.set(window, 'locked', false))
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page).toHaveURL(/\/app$/)
  await expect(page.locator('.overview-note')).toBeVisible()
  await expect(page.getByRole('checkbox')).toBeVisible()

  await page.evaluate(() => window.dispatchEvent(new Event('lock-wallet')))
  await expect(page.getByRole('alert')).toContainText('Wallet changed or disconnected')
  await expect(page.locator('.overview-note')).toHaveCount(0)
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible()

  // Attempting to reconnect while still locked remains fail-closed
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(page.getByRole('alert')).toContainText('No account selected')
})

test('closing and reopening a tab starts cleanly disconnected with empty storage and no pending holds (TC12-07)', async ({ context }) => {
  const first = await context.newPage()
  await publicRpc(first)
  await wallet(first, '0x61')
  await first.goto('/connect')
  await first.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(first).toHaveURL(/\/app$/)
  await expect(first.getByText(/Contract and receipts checked/)).toBeVisible()
  await first.evaluate(() => {
    sessionStorage.setItem('veilpay.97.pending', '0x' + 'ab'.repeat(32))
    sessionStorage.setItem('veilpay.97.payroll', 'awaiting-wallet')
  })
  await first.close()

  const reopened = await context.newPage()
  await publicRpc(reopened)
  await wallet(reopened, '0x61')
  await reopened.goto('/app')
  await expect(reopened.getByText(/Contract and receipts checked/)).toBeVisible()
  await expect(reopened.getByRole('button', { name: 'Connect wallet' })).toBeVisible()
  await expect(reopened.locator('.overview-note')).toHaveCount(0)
  expect(await reopened.evaluate(() => (window as Window & { requests?: string[] }).requests)).toEqual([])
  expect(await reopened.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])

  await reopened.route(rpcUrl, async route => {
    const { id, method, params } = route.request().postDataJSON()
    let result: unknown
    if (method === 'eth_chainId') result = '0x61'
    else if (method === 'eth_blockNumber') result = numberToHex(deployment.startBlock + 400)
    else if (method === 'eth_call') {
      const data: string = params[0].data
      if (data.startsWith(toFunctionSelector('getRun(address,uint32)'))) {
        result = encodeAbiParameters([{ type: 'address[]' }, { type: 'bool' }], [roster, true])
      } else if (data.startsWith(toFunctionSelector('getEntry(address,uint32,address)'))) {
        const idx = roster.findIndex(r => data.toLowerCase().endsWith(r.slice(2).toLowerCase()))
        result = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [word(21 + idx * 2), word(22 + idx * 2)])
      } else if (params[0].to.toLowerCase() === deployment.token.toLowerCase()) result = word(10)
      else result = encodeAbiParameters(Array(4).fill({ type: 'bytes32' }), [word(11), word(12), word(13), word(14)])
    } else return route.fallback()
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })
  await reopened.goto('/playground')
  await expect(reopened.getByText(/Verified on-chain at block/)).toBeVisible()
  await expect(reopened.getByRole('button', { name: 'Connect wallet', exact: true })).toBeVisible()
  await expect(reopened.locator('#tx')).toHaveValue('')
  await expect(reopened.locator('.recovery')).toHaveCount(0)
  expect(await reopened.evaluate(() => (window as Window & { requests?: string[] }).requests)).toEqual([])
  expect(await reopened.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})

test('all 12 routes render without horizontal overflow on small 375px mobile viewport in public and connected views (TC13-02)', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await publicRpc(page)
  await page.route(rpcUrl, async route => {
    const { id, method, params } = route.request().postDataJSON()
    if (method === 'eth_blockNumber') {
      return route.fulfill({ json: { jsonrpc: '2.0', id, result: numberToHex(deployment.startBlock + 400) } })
    }
    if (method === 'eth_getBalance') {
      return route.fulfill({ json: { jsonrpc: '2.0', id, result: numberToHex(99_646_014_200_000_000n) } })
    }
    if (method === 'eth_call') {
      const target = params[0].to.toLowerCase()
      const data: string = params[0].data
      if (target === '0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc') {
        return route.fulfill({ json: { jsonrpc: '2.0', id, result: encodeAbiParameters([{ type: 'uint256' }], [10_000_000n]) } })
      }
      if (target === deployment.token.toLowerCase() && data.startsWith(toFunctionSelector('isOperator(address,address)'))) {
        return route.fulfill({ json: { jsonrpc: '2.0', id, result: encodeAbiParameters([{ type: 'bool' }], [true]) } })
      }
      if (data.startsWith(toFunctionSelector('getEntry(address,uint32,address)'))) {
        const idx = roster.findIndex(r => data.toLowerCase().endsWith(r.slice(2).toLowerCase()))
        return route.fulfill({
          json: { jsonrpc: '2.0', id, result: encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [word(21 + idx * 2), word(22 + idx * 2)]) },
        })
      }
    }
    return route.fallback()
  })
  await page.route('https://bsc-testnet-rpc.publicnode.com/**', async route => {
    const { id, method } = route.request().postDataJSON()
    const result = method === 'eth_chainId' ? '0x61' : method === 'eth_blockNumber' ? numberToHex(deployment.startBlock + 400) : []
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })

  // 1. Public & disconnected pass across all 12 routes (awaiting real async mount on every route)
  for (const route of [
    '/', '/connect', '/app', '/app/employees', '/app/payroll/new', '/app/payroll',
    '/app/payroll/202612', '/app/treasury', '/employee', '/playground', '/fund.html', '/docs',
  ]) {
    await page.goto(route)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    if (route === '/app') await expect(page.getByText(/Contract and receipts checked/)).toBeVisible()
    if (route === '/playground') await expect(page.getByText(/Verified on-chain at block/)).toBeVisible()
    if (route === '/docs') await expect(page.getByRole('heading', { name: /Deployed testnet contracts/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `Public route ${route} overflowed 375px`).toBeLessThanOrEqual(375)
  }

  // 2. Connected pass across all 6 authenticated workspace routes (real forms, tables, payroll detail, treasury, employee portal)
  await wallet(page, '0x61')
  await page.goto('/app/employees')
  await page.getByRole('button', { name: 'Connect employer wallet', exact: true }).click()
  await expect(page.getByLabel('Recipient address')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'Connected /app/employees overflowed 375px').toBeLessThanOrEqual(375)

  const openMenuAndClick = async (name: string) => {
    await page.getByRole('button', { name: 'Open menu', exact: true }).click()
    await page.getByRole('dialog', { name: 'Menu' }).getByRole('link', { name, exact: true }).click()
  }

  await openMenuAndClick('New payroll')
  await expect(page.getByLabel('Confidential budget · cUSDCMock')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'Connected /app/payroll/new overflowed 375px').toBeLessThanOrEqual(375)

  await openMenuAndClick('Payroll history')
  await expect(page.getByText(/No runs created/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'Connected /app/payroll overflowed 375px').toBeLessThanOrEqual(375)

  await page.getByLabel('Payroll month').fill('2026-12')
  await page.getByRole('button', { name: 'Load month', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Decrypt payroll', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'Connected /app/payroll/202612 overflowed 375px').toBeLessThanOrEqual(375)

  await openMenuAndClick('Treasury')
  await expect(page.getByText('0.099646 tBNB')).toBeVisible()
  await expect(page.getByText('10.00 USDCMock', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'Connected /app/treasury overflowed 375px').toBeLessThanOrEqual(375)

  await openMenuAndClick('Employee portal')
  await expect(page.getByText(/No entries in this range/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'Connected /employee overflowed 375px').toBeLessThanOrEqual(375)
})

for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`overview puts role entry points above the archived run and labels it at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await publicRpc(page)
    await wallet(page, '0x61')
    await page.goto('/app')
    await expect(page.getByText(/Contract and receipts checked/)).toBeVisible()
    const roles = page.getByRole('region', { name: 'Explore VeilPay by role' })
    const entry = [
      ['Create payroll', '/app/payroll/new'], ['Payroll history', '/app/payroll'],
      ['Find my payslip', '/employee'], ['See what is public', '/playground#proof'],
    ]
    for (const [name, href] of entry) await expect(roles.getByRole('link', { name, exact: true })).toHaveAttribute('href', href)
    const top = (selector: string) => page.locator(selector).evaluate(node => node.getBoundingClientRect().top)
    const gas = await top('.analytics')
    for (const name of ['Create payroll', 'Find my payslip', 'See what is public']) {
      expect(await roles.getByRole('link', { name, exact: true }).evaluate(node => node.getBoundingClientRect().top)).toBeLessThan(gas)
    }
    expect(await top('.onboard')).toBeLessThan(await top('#ledger'))
    // The archived run says what it is, with its own month and addresses, apart from the connected wallet.
    const archive = page.getByRole('region', { name: 'December 2026 payroll run' })
    await expect(archive.getByText('Recorded testnet run · archived')).toBeVisible()
    await expect(archive.locator('.archive-facts')).toContainText(sender)
    await expect(archive.locator('.archive-facts')).toContainText(deployment.address)
    await expect(archive.getByRole('button', { name: 'Refresh' })).toBeEnabled()
    await expect(archive.locator('#transactions a')).toHaveCount(7)
    await expect(archive.getByRole('heading', { name: 'Gas usage' })).toBeVisible()
    await expect(page.locator('.overview-note')).toHaveCount(0)
    await page.getByRole('button', { name: 'Connect wallet' }).click()
    const note = page.locator('.overview-note')
    await expect(note).toContainText('Connected wallet')
    await expect(note.getByRole('link', { name: 'My payroll history' })).toHaveAttribute('href', '/app/payroll')
    await expect(note.getByRole('link', { name: 'Treasury' })).toHaveAttribute('href', '/app/treasury')
    await expect(note).toContainText('Nothing is decrypted here.')
    expect(await top('.overview-note')).toBeLessThan(await top('.onboard'))
    // No decryption, no wallet request beyond connecting.
    expect(new Set(await page.evaluate(() => (window as Window & { requests?: string[] }).requests)))
      .toEqual(new Set(['eth_requestAccounts', 'eth_accounts', 'eth_chainId']))
    // Refresh keeps focus on the archived region, never on <body> or the skip link.
    await archive.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.getByText(/Contract and receipts checked/)).toBeVisible()
    await expect.poll(() => page.evaluate(() => {
      const active = document.activeElement
      return !!active && active !== document.body && !active.matches('.skip-link') && !!active.closest('.archive')
    })).toBe(true)
    await expect(page.locator('.skip-link')).not.toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width)
  })
}

// Phase E: /docs has a linked table of contents, a four-step flow, a role matrix (grouped per role on mobile),
// risks and the full contract registry. It needs no external data, and still lists contracts if its chunk fails.
for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`docs contents reach the registry and privacy matrix in one click at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.route('https://bsc-testnet.bnbchain.org/**', route => route.abort())
    await page.route('https://bsc-testnet-rpc.publicnode.com/**', route => route.abort())
    await page.goto('/docs')
    const toc = page.getByRole('navigation', { name: 'On this page' })
    await expect(toc.getByRole('link')).toHaveCount(5)
    await expect(toc.getByRole('link', { name: 'Contract registry' })).toBeInViewport()
    await expect(page.getByRole('list', { name: 'Payroll flow in four steps' }).getByRole('listitem')).toHaveCount(4)
    await toc.getByRole('link', { name: 'Contract registry' }).click()
    await expect(page).toHaveURL(/\/docs#contracts$/)
    await expect(page.getByRole('heading', { name: /Deployed testnet contracts/ })).toBeInViewport()
    for (const addr of [deployment.address, deployment.token, '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC', '0xca014197cbC3A30f9f3ac126163b0E9d56511fC7']) {
      await expect(page.getByRole('link', { name: new RegExp(addr, 'i') })).toHaveAttribute('href', new RegExp('/address/' + addr + '$', 'i'))
    }
    await page.goto('/docs')
    await toc.getByRole('link', { name: 'Privacy matrix' }).click()
    await expect(page).toHaveURL(/\/docs#privacy-model$/)
    await expect(page.getByRole('heading', { name: 'What stays private vs. what is public' })).toBeInViewport()
    await expect(page.getByRole('heading', { name: 'Risks and limits' })).toBeAttached()
    await expect(page.getByText(/no amount cap/i).first()).toBeAttached()
    const roleGroups = ['Employer', 'Employee', 'Public observer'].map(name => page.getByRole('region', { name, exact: true }))
    if (size.width < 740) {
      await expect(page.getByRole('table', { name: 'Role permission matrix' })).toBeHidden()
      let previous = 0
      for (const group of roleGroups) {
        await expect(group).toBeVisible()
        const box = (await group.boundingBox())!
        expect(box.y).toBeGreaterThanOrEqual(previous)
        previous = box.y + box.height
      }
      await expect(roleGroups[1]).toContainText('Own entry only, after lock')
      await expect(roleGroups[2]).toContainText('Denied (NotEntitledError)')
    } else {
      await expect(page.getByRole('table', { name: 'Role permission matrix' })).toBeVisible()
      for (const group of roleGroups) await expect(group).toBeHidden()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width)
  })
}

test('docs keep the contract registry readable when the documentation chunk fails', async ({ page }) => {
  await page.route('**/assets/docsPage-*.js', route => route.abort())
  await page.goto('/docs')
  await expect(page.getByRole('heading', { name: 'Documentation', level: 1 })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('couldn’t load')
  for (const addr of [deployment.address, deployment.token, '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC']) {
    await expect(page.getByRole('link', { name: new RegExp(addr, 'i') })).toBeVisible()
  }
})

// Line widths of every visible full address (40 hex) or handle/hash (64 hex) that wraps: the shortest line must be
// at least half the longest, so nothing leaves a stray 1–6 character tail on its own line.
async function addressTails(page: Page) {
  return page.evaluate(() => {
    for (const details of document.querySelectorAll('details')) details.open = true
    const tails: string[] = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim()
      if (!/^0x([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(text) || !node.parentElement?.offsetParent) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const lines: number[] = []
      const tops: number[] = []
      for (const rect of range.getClientRects()) {
        if (!rect.width) continue
        const index = tops.findIndex(top => Math.abs(top - rect.top) < 3)
        if (index < 0) { tops.push(rect.top); lines.push(rect.width) } else lines[index] += rect.width
      }
      if (lines.length > 1 && Math.min(...lines) / Math.max(...lines) < 0.5) tails.push(text.slice(0, 10) + ' ' + lines.map(Math.round).join('/'))
    }
    return tails
  })
}

for (const size of [{ width: 375, height: 812 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  test(`full addresses and ciphertext handles wrap evenly on the dashboard and docs at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await publicRpc(page)
    await page.goto('/app')
    await expect(page.getByText(/Contract and receipts checked/)).toBeVisible()
    await expect(page.locator('.handle code').first()).toBeAttached()
    expect(await addressTails(page)).toEqual([])
    await page.goto('/docs#contracts')
    await expect(page.locator('.docs-registry code').first()).toBeVisible()
    expect(await addressTails(page)).toEqual([])
  })
}
