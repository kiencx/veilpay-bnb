import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const deployment = JSON.parse(readFileSync(new URL('../../deployments/97-batch.json', import.meta.url), 'utf8'))
const bscscan = 'https://testnet.bscscan.com/tx/'
// Phase 0 direct ConfidentialTransfer recorded in docs/TESTNET_EVIDENCE.md (block 148932991)
const sampleHash = '0x64d278c7aff30bc080afd115f3ee198af1ed7ed61ddc9d89882e34bead8a14d3'

// No wallet, no network: every external request is aborted, and any wallet call is recorded.
async function offline(page: Page) {
  const external: string[] = []
  await page.addInitScript(() => {
    const calls: string[] = []
    Object.assign(window, {
      walletCalls: calls,
      ethereum: { on() {}, removeListener() {}, request: async ({ method }: { method: string }) => { calls.push(method); return [] } },
    })
  })
  await page.route(url => !url.href.startsWith('http://127.0.0.1:4189'), route => {
    external.push(route.request().url())
    return route.abort()
  })
  return external
}

const register = (page: Page) => page.locator('#pg-sim-panel .pg-register-table')
const row = (page: Page, name: string) => register(page).locator('tbody tr').filter({ hasText: name })
const cells = (page: Page, name: string) => row(page, name).locator('td')

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`/playground#demo works without wallet or RPC: Budget → Shortfall → Retry → Restart at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    const external = await offline(page)
    await page.goto('/playground#demo')

    // Lands on the simulation with its primary action visible before any scrolling
    const cta = page.locator('.pg-cta')
    await expect(cta).toHaveText(/Try a 100.00 budget/)
    await expect(cta).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('tab', { name: 'Budget', exact: true })).toBeInViewport()
    await expect(page.locator('#demo').getByText('Simulation · synthetic amounts · no transaction')).toBeVisible()

    // 1. Budget 99 blocks a 100 total: nothing paid
    const status = page.locator('#pg-sim-panel [role="status"]')
    await expect(status).toContainText('Blocked by budget guard · 1.00 over')
    await expect(status).toContainText('0% paid')
    await expect(page.locator('.pg-inputs dd').first()).toHaveText('99.00')
    await expect(register(page).locator('tfoot')).toContainText('+0.00')
    await expect(page.locator('.pg-back')).toHaveCount(0)

    // 2. Shortfall: budget 100, balance 75 → A and B paid, C owed 25
    await cta.click()
    await expect(page.getByRole('tab', { name: 'Shortfall', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(status).toContainText('Partially paid · 25.00 owed')
    await expect(status).toContainText('75% paid')
    await expect(page.locator('.pg-inputs dd').nth(1)).toHaveText('75.00')
    await expect(cells(page, 'Alice')).toHaveText(['40.00', '+40.00', '40.00', '0.00'])
    await expect(cells(page, 'Bob')).toHaveText(['35.00', '+35.00', '35.00', '0.00'])
    await expect(cells(page, 'Charlie')).toHaveText(['25.00', '+0.00', '0.00', '25.00'])
    await expect(register(page).locator('tr.is-owed')).toHaveCount(1)
    await expect(register(page).locator('tr.is-owed')).toContainText('Charlie')
    await expect(cta).toHaveText(/Add 25.00 and retry/)
    await expect(cta).toBeFocused()

    // Step back, then forward again
    await page.locator('.pg-back').click()
    await expect(status).toContainText('0% paid')
    await expect(cta).toBeFocused()
    await cta.click()

    // 3. Retry after +25: only C changes (A and B +0.00), 100% paid
    await cta.click()
    await expect(status).toContainText('Paid in full · 0.00 owed')
    await expect(status).toContainText('100% paid')
    await expect(cells(page, 'Alice')).toHaveText(['40.00', '+0.00', '40.00', '0.00'])
    await expect(cells(page, 'Bob')).toHaveText(['35.00', '+0.00', '35.00', '0.00'])
    await expect(cells(page, 'Charlie')).toHaveText(['25.00', '+25.00', '25.00', '0.00'])
    await expect(register(page).locator('tr.is-changed')).toHaveCount(1)
    await expect(register(page).locator('tr.is-changed')).toContainText('Charlie')
    await expect(register(page).locator('tfoot td')).toHaveText(['100.00', '+25.00', '100.00', '0.00'])

    // One Restart returns to the first step
    await expect(page.getByRole('button', { name: /Restart demo/ })).toHaveCount(1)
    await cta.click()
    await expect(page.getByRole('tab', { name: 'Budget', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(status).toContainText('0% paid')

    // Recorded receipts stay reachable with every RPC request failing
    await expect(page.getByRole('alert')).toContainText('Couldn’t read live batch handles')
    await expect(page.getByRole('link', { name: /Settlement transaction/ })).toHaveAttribute('href', bscscan + deployment.transactions.settle)
    await expect(page.getByRole('link', { name: /Whole-batch retry transaction/ })).toHaveAttribute('href', bscscan + deployment.transactions.retry)
    await page.getByRole('link', { name: /See testnet evidence/ }).click()
    await expect(page).toHaveURL(/#proof$/)
    await expect(page.locator('#proof')).toBeFocused()
    await expect(page.getByRole('link', { name: /Settlement transaction/ })).toBeInViewport()
    await expect(page.getByRole('link', { name: /Whole-batch retry transaction/ })).toBeVisible()

    // No wallet prompt, no Zama SDK/WASM, nothing private persisted; no horizontal overflow
    expect(await page.evaluate(() => Reflect.get(window, 'walletCalls'))).toEqual([])
    expect(external.filter(url => !url.startsWith('https://bsc-testnet.bnbchain.org'))).toEqual([])
    expect(await page.evaluate(() => performance.getEntriesByType('resource').map(r => r.name)
      .filter(name => /zama|wasm|tfhe|relayer/i.test(name)))).toEqual([])
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width)
  })
}

test('in-page navigation uses anchors that keep Back and move focus, and mobile tables stack without hidden columns', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await offline(page)
  await page.goto('/playground')
  const jump = page.getByRole('navigation', { name: 'On this page' })
  await jump.getByRole('link', { name: 'Proof' }).click()
  await expect(page).toHaveURL(/#proof$/)
  await expect(page.locator('#proof')).toBeFocused()
  await expect(jump.getByRole('link', { name: 'Proof' })).toHaveAttribute('aria-current', 'location')
  await jump.getByRole('link', { name: 'Transfer lab' }).click()
  await expect(page.locator('#lab')).toBeFocused()
  await expect(page.getByRole('heading', { name: /Direct confidential transfer/ })).toBeInViewport()
  await page.goBack()
  await expect(page).toHaveURL(/#proof$/)
  await expect(page.locator('#proof')).toBeFocused()
  await expect(page.getByRole('heading', { name: /Three-role privacy comparison/ })).toBeInViewport()
  await jump.getByRole('link', { name: 'Demo' }).click()
  await expect(page.locator('#demo')).toBeFocused()

  // Retry register: one block per person with labelled Salary / Attempt / Paid / Owed, no clipped column
  await page.getByRole('tab', { name: 'Retry', exact: true }).click()
  const table = register(page)
  expect(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  for (const name of ['Alice', 'Bob', 'Charlie']) {
    for (const cell of await cells(page, name).all()) {
      await expect(cell).toBeVisible()
      const box = await cell.boundingBox()
      expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    }
  }
  expect(await cells(page, 'Charlie').first().evaluate(el => getComputedStyle(el, '::before').content)).toBe('"Salary"')
  expect(await cells(page, 'Charlie').last().evaluate(el => getComputedStyle(el, '::before').content)).toBe('"Owed"')

  // Permissions: grouped per role below 600px, wide matrix hidden; every role group fits the screen
  await expect(page.locator('.pg-acl-wide')).toBeHidden()
  for (const role of ['Employer', 'Employee', 'Public Observer']) {
    const group = page.getByRole('region', { name: role + ' permissions' })
    await expect(group).toBeVisible()
    await expect(group.locator('li')).toHaveCount(4)
    expect(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  }
  await expect(page.getByRole('region', { name: 'Employee permissions' }).locator('li').first()).toContainText('Own only')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('.pg-acl-wide')).toBeVisible()
  await expect(page.locator('.pg-acl-narrow')).toBeHidden()
})

test('demo motion is limited to the changed row and result, and is off under reduced motion', async ({ page }) => {
  await offline(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/playground#demo')
  await page.getByRole('tab', { name: 'Retry', exact: true }).click()
  const changed = register(page).locator('tr.is-changed th')
  expect(await changed.evaluate(el => getComputedStyle(el).animationName)).toBe('none')
  expect(await page.locator('.pg-result-body').evaluate(el => getComputedStyle(el).animationName)).toBe('none')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByRole('tab', { name: 'Shortfall', exact: true }).click()
  await page.getByRole('tab', { name: 'Retry', exact: true }).click()
  expect(await changed.evaluate(el => getComputedStyle(el).animationName)).toBe('pg-flash')
  const duration = await changed.evaluate(el => parseFloat(getComputedStyle(el).animationDuration) * 1000)
  expect(duration).toBeGreaterThanOrEqual(160)
  expect(duration).toBeLessThanOrEqual(220)
  // Unchanged rows and amounts are never animated
  expect(await row(page, 'Alice').locator('td').first().evaluate(el => getComputedStyle(el).animationName)).toBe('none')
})

for (const width of [390, 1440]) {
  test(`invalid hash shows its error at the field with focus at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await offline(page)
    await page.goto('/playground')
    const input = page.locator('#tx')
    await input.fill('0xinvalid')
    await page.getByRole('button', { name: 'Load', exact: true }).click()
    const message = page.locator('#tx-error')
    await expect(message).toHaveText(/Paste a full transaction hash starting with 0x/)
    await expect(input).toBeFocused()
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveAttribute('aria-describedby', /\btx-error\b/)
    await expect(message).toBeInViewport()
    await expect(input).toBeInViewport()
    await expect(page.locator('#inspect-receipt #tx-error')).toHaveCount(1)
    const [inputBox, messageBox] = [await input.boundingBox(), await message.boundingBox()]
    expect(messageBox!.y - (inputBox!.y + inputBox!.height)).toBeLessThan(40)
    // No page-level alert far away from the field
    await expect(page.locator('.pg-notices-page [role="alert"]')).toHaveCount(0)
    // Editing the hash clears the error
    await input.fill('0xinvalid2')
    await expect(message).toHaveCount(0)
    await expect(input).not.toHaveAttribute('aria-invalid', 'true')
    // An offline receipt read temporarily disables the trigger, dropping native focus.
    const sample = page.getByRole('button', { name: 'Load sample direct transfer' })
    await sample.press('Enter')
    await expect(message).toBeVisible()
    await expect(input).toBeEnabled()
    await expect(input).toBeFocused()
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    await page.route('https://bsc-testnet.bnbchain.org/**', async route => {
      await pending
      const { id } = route.request().postDataJSON()
      await route.fulfill({ json: { jsonrpc: '2.0', id, result: null } })
    })
    await input.press('Enter')
    await expect(input).toBeDisabled()
    const demoLink = page.locator('.pg-jump a[href="#demo"]')
    await demoLink.click()
    // Wait for the hashchange handler to finish moving focus before continuing in the demo.
    await expect(demoLink).toHaveAttribute('aria-current', 'location')
    await expect(page.locator('#demo')).toBeFocused()
    const primary = page.locator('.pg-cta')
    await primary.focus()
    release()
    await expect(message).toBeVisible()
    await expect(primary).toBeFocused()
    await expect(primary).toBeInViewport()
  })
}

test('Load sample direct transfer fills the Phase 0 hash and reads its public receipt', async ({ page }) => {
  const { toEventSelector, pad, numberToHex } = await import('viem')
  const from = '0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec'
  const to = '0x9829C37967C42DFdC022402d889B2bdAFA099dfF'
  const handle = '0x' + '77'.repeat(32)
  const asked: string[] = []
  await page.route('https://bsc-testnet.bnbchain.org/**', route => {
    const { id, method, params } = route.request().postDataJSON()
    if (method === 'eth_chainId') return route.fulfill({ json: { id, jsonrpc: '2.0', result: '0x61' } })
    if (method === 'eth_getTransactionReceipt') {
      asked.push(params[0])
      return route.fulfill({
        json: {
          id, jsonrpc: '2.0', result: {
            transactionHash: sampleHash, blockNumber: numberToHex(148932991), status: '0x1',
            logs: [{ address: '0xbD875FBC6048461f703691793049Da082CeF9e78', data: '0x',
              topics: [toEventSelector('ConfidentialTransfer(address,address,bytes32)'), pad(from), pad(to), handle] }],
          },
        },
      })
    }
    return route.fulfill({ json: { id, jsonrpc: '2.0', error: { code: -32000, message: 'mocked' } } })
  })
  await page.goto('/playground#lab')
  await page.getByRole('button', { name: 'Load sample direct transfer' }).click()
  await expect(page.locator('#tx')).toHaveValue(sampleHash)
  await expect(page.locator('#tx-hint')).toContainText('recorded Phase 0 direct transfer')
  await expect(page.getByText('Block 148932991', { exact: true })).toBeVisible()
  expect(await page.locator('.meta > a').evaluate(link => link.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  await expect(page.locator('#inspect-receipt dd').nth(2)).toHaveText(handle)
  expect(asked).toEqual([sampleHash])
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`a direct visit to /playground#demo focuses the demo so the keyboard reaches its primary action in two Tabs at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await offline(page)
    await page.goto('/playground#demo')
    const cta = page.locator('.pg-cta')
    await expect(cta).toBeInViewport({ ratio: 1 })
    // Before: focus stayed on <body>, and nine Tabs crossed the site header before the demo.
    await expect(page.locator('#demo')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('tab', { name: 'Budget', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(cta).toBeFocused()
    await expect(cta).toHaveText(/Try a 100.00 budget/)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('tab', { name: 'Shortfall', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(cta).toBeFocused()
    await expect(cta).toHaveText(/Add 25.00 and retry/)
    await page.keyboard.press('Enter')
    await expect(page.locator('#pg-sim-panel [role="status"]')).toContainText('Paid in full')
    // The section itself draws no focus ring; the controls inside do.
    expect(await page.locator('#demo').evaluate(node => getComputedStyle(node).outlineStyle)).toBe('none')
  })
}

test('the sticky in-page nav never covers controls reached with Shift+Tab on mobile, desktop and short screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await offline(page)
  await page.goto('/playground')
  const nav = page.getByRole('navigation', { name: 'On this page' })
  const budget = page.getByRole('tab', { name: 'Budget', exact: true })
  // Park the Budget tab just under the sticky nav, focus the control after it, then move back with Shift+Tab.
  await budget.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 24))
  await page.locator('.pg-cta').evaluate(node => (node as HTMLElement).focus({ preventScroll: true }))
  const navBox = await nav.evaluate(node => node.getBoundingClientRect().bottom)
  expect(await budget.evaluate(node => node.getBoundingClientRect().top)).toBeLessThan(navBox)
  await page.keyboard.press('Shift+Tab')
  await expect(budget).toBeFocused()
  const navBottom = await nav.evaluate(node => node.getBoundingClientRect().bottom)
  expect(await budget.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThanOrEqual(navBottom)

  await page.setViewportSize({ width: 1366, height: 768 })
  const settlement = page.getByRole('link', { name: 'Settlement transaction', exact: true })
  const retry = page.getByRole('link', { name: 'Whole-batch retry transaction' })
  await retry.focus()
  await settlement.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 40))
  await page.keyboard.press('Shift+Tab')
  await expect(settlement).toBeFocused()
  // Recreate focus restoration without native scrolling while the sticky bar covers half the link.
  await retry.focus()
  await settlement.evaluate(node => {
    window.scrollBy(0, node.getBoundingClientRect().top - 40)
    const link = node as HTMLElement
    link.focus({ preventScroll: true })
  })
  await expect.poll(() => settlement.evaluate(node => node.getBoundingClientRect().top -
    document.querySelector('.pg-jump')!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0)

  for (const [width, height] of [[720, 450], [640, 400], [720, 501]]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.keyboard.press('End')
    await page.locator('footer a').last().focus()
    await page.keyboard.press('Shift+Tab')
    const sample = page.getByRole('button', { name: 'Load sample direct transfer' })
    await expect(sample).toBeFocused()
    // End may finish its native scroll after the initial focus frame.
    await page.evaluate(async () => {
      for (let frame = 0; frame < 25; frame++) await new Promise(requestAnimationFrame)
    })
    await expect(sample).toBeInViewport({ ratio: 1 })
    expect(await sample.evaluate(node => node.getBoundingClientRect().top -
      document.querySelector('.pg-jump')!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0)
  }
})
