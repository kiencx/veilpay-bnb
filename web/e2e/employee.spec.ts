import { expect, test, type Page } from '@playwright/test'
import { encodeAbiParameters, encodeFunctionData, numberToHex, pad, parseAbi, toEventSelector } from 'viem'
import { readFileSync } from 'node:fs'

const deployment = JSON.parse(readFileSync(new URL('../../deployments/97-batch.json', import.meta.url), 'utf8'))
const employer = '0x1111111111111111111111111111111111111111'
const account = '0x2222222222222222222222222222222222222222'
const other = '0x3333333333333333333333333333333333333333'
const head = deployment.startBlock + 5345
const word = (n: number) => numberToHex(n, { size: 32 })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

// Keep the real wallet guard, RPC codecs, contract adapter and screens. Only decryption,
// injected wallet and public RPC responses are simulated. No funds or signing needed.
async function fixture(page: Page, options: {
  head?: number
  entryBlock?: number
  entryPeriod?: number
  failOnLogCall?: number
  pauseOnFirstLog?: boolean
  // Extra EntryLocked events from the same employer, as [block, period], oldest first like the RPC.
  entries?: Array<[number, number]>
} = {}) {
  const currentHead = options.head ?? head
  const entryBlock = options.entryBlock ?? deployment.startBlock + 175
  const entryPeriod = options.entryPeriod ?? 202612
  const flags = {
    historyFailure: false,
    changed: false,
    logCalls: [] as Array<{ from: number, to: number }>,
    releaseFirstLog: undefined as (() => void) | undefined,
  }
  await page.addInitScript(({ account, contract, salary, paid }) => {
    const requests: string[] = []
    const events = new Map<string, () => void>()
    Object.assign(window, { requests, account, contract, salary, paid,
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        removeListener: (event: string) => events.delete(event),
        request: async ({ method }: { method: string }) => {
          requests.push(method)
          if (['eth_accounts', 'eth_requestAccounts'].includes(method)) return [Reflect.get(window, 'account')]
          if (method === 'eth_chainId') return '0x61'
          throw Error('Unexpected wallet request')
        },
      },
      print: () => Reflect.set(window, 'printed', document.body.innerText),
    })
    for (const event of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(event, () => events.get(event)?.())
    }
  }, { account, contract: deployment.address, salary: word(1), paid: word(2) })
  await page.route('**/assets/zama-*.js', route => {
    const real = JSON.stringify(route.request().url() + '?original')
    return route.fulfill({ contentType: 'text/javascript', body: `
      import { createWalletContext as original } from ${real}
      export * from ${real}
      export function createWalletContext(...args) {
        const context = original(...args)
        const verifyWallet = async () => {
          try { return await context.verifyWallet() }
          catch (err) { window.__verifyRejects = (window.__verifyRejects || 0) + 1; throw err }
        }
        return { ...context, verifyWallet, sdk: {decryption: { async decryptValues(inputs) {
          if (inputs.length !== 2 || inputs.some((value, i) => value.contractAddress !== window.contract ||
            value.encryptedValue !== [window.salary,window.paid][i])) throw Error("Wrong ciphertext")
          if (window.reject) throw {code:4001}
          if (window.delay) await new Promise(resolve => window.resume = resolve)
          return { [window.salary]: 12345678n, [window.paid]: window.fullPay ? 12345678n : 10000000n }
        }}} }
      }` })
  })
  await page.route('https://bsc-testnet-rpc.publicnode.com/**', async route => {
    const { id, method, params } = route.request().postDataJSON()
    let result
    if (method === 'eth_chainId') result = '0x61'
    else if (method === 'eth_blockNumber') result = numberToHex(currentHead)
    else if (method === 'eth_getLogs') {
      const [{ fromBlock, toBlock, topics, address }] = params
      flags.logCalls.push({ from: Number(fromBlock), to: Number(toBlock) })
      if (options.pauseOnFirstLog && flags.logCalls.length === 1) {
        await new Promise<void>(resolve => { flags.releaseFirstLog = resolve })
      }
      if (flags.historyFailure || options.failOnLogCall === flags.logCalls.length) {
        return route.fulfill({ json: { jsonrpc: '2.0', id, error: { code: -32602, message: 'No history' } } })
      }
      expect(address.toLowerCase()).toBe(deployment.address.toLowerCase())
      expect(topics).toEqual([toEventSelector('EntryLocked(address,uint32,address)'), null, null, pad(account)])
      result = (options.entries ?? [[entryBlock, entryPeriod]])
        .filter(([block]) => Number(fromBlock) <= block && Number(toBlock) >= block).map(([block, period]) => ({
          address, topics: [topics[0], pad(employer), word(period), pad(account)], data: '0x',
          transactionHash: deployment.transactions.settle, blockNumber: numberToHex(block), removed: false,
        }))
    } else throw Error('Unexpected indexer request')
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })
  await page.route('https://bsc-testnet.bnbchain.org/**', async route => {
    const { id, method, params } = route.request().postDataJSON()
    let result
    if (method === 'eth_chainId') result = '0x61'
    else if (method === 'eth_blockNumber') result = numberToHex(currentHead)
    else if (method === 'eth_call') {
      const [{ data, to }, block] = params
      expect(to.toLowerCase()).toBe(deployment.address.toLowerCase())
      expect(block).toBe(numberToHex(currentHead))
      const abi = parseAbi(['function getRun(address,uint32)', 'function getEntry(address,uint32,address)'])
      const run = (period: number) => encodeFunctionData({ abi, functionName: 'getRun', args: [employer, period] })
      if (data === run(202612) || data === run(202611) || data === run(202610)) {
        result = encodeAbiParameters([{ type: 'address[]' }, { type: 'bool' }], [
          data === run(202611) ? [other] : [other, account], data !== run(202610),
        ])
      } else {
        expect(data).toBe(encodeFunctionData({ abi, functionName: 'getEntry', args: [employer, 202612, account] }))
        result = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [word(1), word(flags.changed ? 3 : 2)])
      }
    } else throw Error('Unexpected RPC request')
    await route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })
  return flags
}

async function open(page: Page) {
  await page.goto('/employee')
  await button(page, 'Connect employee wallet').click()
  await expect(page.getByText(/No entries in this range/)).toBeVisible()
}
async function lookup(page: Page, month = '2026-12') {
  await page.getByLabel('Employer address').fill(employer)
  await page.getByLabel('Payroll month').fill(month)
  await button(page, 'Find payslip').click()
}
for (const width of [390, 768, 1440]) {
  test('payslip discovery, decryption and privacy at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 })
    await fixture(page)
    await open(page)
    await expect(button(page, 'Newer blocks')).toBeDisabled()
    await expect(page.getByText(/148,940,898–148,943,897/)).toBeVisible()
    await button(page, 'Older blocks').click()
    await expect(page.getByText(/148,939,898–148,940,897/)).toBeVisible()
    await button(page, 'Newer blocks').click()
    await expect(page.getByText(/148,940,898–148,941,897/)).toBeVisible()
    await button(page, 'First blocks').click()
    await expect(button(page, 'Older blocks')).toBeDisabled()
    await expect(page.getByRole('link', { name: 'Block 148,938,727' })).toHaveAttribute('href',
      'https://testnet.bscscan.com/tx/' + deployment.transactions.settle)
    await button(page, 'December 2026').click()
    await expect(page.getByLabel('Employer address')).toHaveValue(employer)
    await expect(page.getByText('Encrypted', {exact:true})).toHaveCount(3)
    await expect(button(page, 'Print or save PDF')).toHaveCount(0)
    await button(page, 'Decrypt payslip').click()
    await expect(page.getByText('Partially paid')).toBeVisible()
    for (const value of ['12.345678', '10.00', '2.345678']) await expect(page.getByText(value, {exact:true})).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.evaluate(() => [JSON.stringify(sessionStorage), JSON.stringify(localStorage)])).toEqual(['{}', '{}'])
    await expect(page).toHaveURL('/employee')
    await button(page, 'Hide amounts').click()
    await expect(page.getByText('12.345678')).toHaveCount(0)
    await button(page, 'Decrypt payslip').click()
    await expect(page.getByText('12.345678')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new Event('chainChanged')))
    await expect(page.getByRole('alert')).toContainText('Wallet changed')
    await expect(page.getByText('12.345678')).toHaveCount(0)
    expect(new Set(await page.evaluate(() => Reflect.get(window, 'requests')))).toEqual(
      new Set(['eth_accounts','eth_chainId','eth_requestAccounts']))
  })
}
test('direct lookup handles draft, missing entry, rejected permit and failed event history', async ({ page }) => {
  const flags = await fixture(page)
  flags.historyFailure = true
  await page.goto('/')
  const portalLink = page.getByRole('link', { name: 'Open employee portal' })
  expect((await portalLink.locator('svg').boundingBox())?.width).toBeLessThan(24)
  await portalLink.click()
  await button(page, 'Connect wallet').click()
  await expect(page.getByText(/History unavailable/)).toBeVisible()
  flags.historyFailure = false
  await button(page, 'Try again').click()
  await expect(page.getByText(/No entries in this range/)).toBeVisible()
  await lookup(page, '2026-10')
  await expect(page.getByText('Payroll is still a draft')).toBeVisible()
  await expect(button(page, 'Decrypt payslip')).toHaveCount(0)
  await lookup(page, '2026-11')
  await expect(page.getByText('No matching entry')).toBeVisible()
  await expect(button(page, 'Decrypt payslip')).toHaveCount(0)
  await lookup(page)
  await page.evaluate(() => Reflect.set(window, 'reject', true))
  await button(page, 'Decrypt payslip').click()
  await expect(page.getByRole('alert')).toContainText('cancelled')
  await page.evaluate(() => Reflect.set(window, 'reject', false))
  await button(page, 'Decrypt payslip').click()
  await expect(page.getByText('12.345678')).toBeVisible()
  await page.getByLabel('Payroll month').fill('2026-10')
  await expect(page.getByText('12.345678')).toHaveCount(0)
})
test('printing requires a fresh wallet and payment check and hides ordinary browser print output', async ({ page }) => {
  const flags = await fixture(page)
  await open(page)
  await lookup(page)
  await button(page, 'Decrypt payslip').click()
  await expect(page.getByText('12.345678')).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('#root')).toBeHidden()
  await page.evaluate(() => (document.querySelector('.employee-result .pay-private button') as HTMLButtonElement).click())
  await page.waitForFunction(() => Reflect.get(window, 'printed'))
  const printed = await page.evaluate(() => Reflect.get(window, 'printed'))
  for (const text of [account, employer, '12.345678', '2.345678', 'December 2026', deployment.address]) expect(printed).toContain(text)
  expect(printed).not.toContain('Find payslip')
  await expect(page.locator('.employee-print')).toHaveCount(0)
  await page.emulateMedia({ media: 'screen' })
  await page.evaluate(() => Reflect.deleteProperty(window, 'printed'))
  flags.changed = true
  await button(page, 'Print or save PDF').click()
  await expect(page.getByRole('alert')).toContainText('Payroll changed')
  await expect(page.getByText('12.345678')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'printed'))).toBeUndefined()
})
test('late decryption cannot survive account changes, navigation or browser Back', async ({ page }) => {
  await fixture(page)
  // Isolate the employer adapter when this test briefly visits /app/payroll and navigates back.
  await page.route('**/assets/payrollChain-*.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export function createPayrollClient() {
      return { close() {}, operator: async () => false, block: async () => ${head}n, history: async () => [] }
    }`,
  }))
  await open(page)
  for (const change of ['account', 'route']) {
    await lookup(page)
    await page.evaluate(() => { Reflect.deleteProperty(window, 'resume'); Reflect.set(window, 'delay', true) })
    await button(page, 'Decrypt payslip').click()
    await page.waitForFunction(() => Reflect.get(window, 'resume'))
    await expect(button(page, 'Decrypt payslip')).toBeDisabled()
    if (change === 'account') {
      await page.evaluate(() => window.dispatchEvent(new Event('accountsChanged')))
      await button(page, 'Connect employee wallet').click()
    } else {
      await page.getByRole('link', { name: 'Payroll history' }).click()
      await expect(page).toHaveURL('/app/payroll')
      await page.goBack()
    }
    await expect(page.getByLabel('Employer address')).toHaveValue('')
    await page.evaluate(() => Reflect.get(window, 'resume')())
    await expect(page.getByText(/No entries in this range/)).toBeVisible()
    await button(page, 'First blocks').click()
    await expect(page.getByRole('link', { name: 'Block 148,938,727' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText('12.345678')).toHaveCount(0)
  }
})

test('Latest blocks finds entry at head - 600 on 1000k + 5 boundary immediately', async ({ page }) => {
  const boundaryHead = deployment.startBlock + 82005
  const recentBlock = boundaryHead - 600
  const flags = await fixture(page, { head: boundaryHead, entryBlock: recentBlock, entryPeriod: 202702, pauseOnFirstLog: true })
  await page.goto('/employee')
  await button(page, 'Connect employee wallet').click()
  await expect.poll(() => Boolean(flags.releaseFirstLog)).toBe(true)
  const month = page.getByLabel('Payroll month')
  await month.fill('2027-01')
  await month.focus()
  flags.releaseFirstLog?.()
  await expect(button(page, 'February 2027')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Block ' + recentBlock.toLocaleString('en-US') })).toBeVisible()
  await expect(page.getByText(`Blocks ${(boundaryHead - 999).toLocaleString('en-US')}–${boundaryHead.toLocaleString('en-US')}`)).toBeVisible()
  await expect(month).toBeFocused()
  await expect(month).toHaveValue('2027-01')
  expect(flags.logCalls).toEqual([{ from: boundaryHead - 999, to: boundaryHead }])
})

test('Latest blocks auto-backscans exact Claude QA scenario (149021008 -> 149019289) with frozen head paging', async ({ page }) => {
  const claudeHead = 149021008
  const claudeEntry = 149019289
  const flags = await fixture(page, { head: claudeHead, entryBlock: claudeEntry, entryPeriod: 202702 })
  await page.goto('/employee')
  await button(page, 'Connect employee wallet').click()
  await expect(button(page, 'February 2027')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Block 149,019,289' })).toBeVisible()
  await expect(page.getByText('Blocks 149,019,009–149,021,008')).toBeVisible()
  await expect(button(page, 'Newer blocks')).toBeDisabled()
  await button(page, 'Older blocks').click()
  await expect(page.getByText('Blocks 149,018,009–149,019,008')).toBeVisible()
  await button(page, 'Newer blocks').click()
  await expect(page.getByText('Blocks 149,019,009–149,020,008')).toBeVisible()
  await expect(button(page, 'February 2027')).toBeVisible()
  expect(flags.logCalls).toEqual([
    { from: 149020009, to: 149021008 },
    { from: 149019009, to: 149020008 },
    { from: 149018009, to: 149019008 },
    { from: 149019009, to: 149020008 },
  ])
})

test('mid-backscan RPC error shows alert and wallet change during history load aborts without extra pages', async ({ page }) => {
  const claudeHead = 149021008
  await fixture(page, { head: claudeHead, entryBlock: 149019289, entryPeriod: 202702, failOnLogCall: 2 })
  await page.goto('/employee')
  await button(page, 'Connect employee wallet').click()
  await expect(page.getByRole('alert')).toContainText('History unavailable')
  await expect(page.getByText(/No entries in this range/)).toHaveCount(0)

  // Now verify wallet change during pending history load aborts before page 2
  const fresh = await page.context().newPage()
  const abortFlags = await fixture(fresh, {
    head: claudeHead, entryBlock: 149019289, entryPeriod: 202702, pauseOnFirstLog: true,
  })
  await fresh.goto('/employee')
  await button(fresh, 'Connect employee wallet').click()
  await expect(fresh.getByText(/Checking locked entries/)).toBeVisible()
  await expect.poll(() => Boolean(abortFlags.releaseFirstLog)).toBe(true)
  const firstLogResponse = fresh.waitForResponse(res =>
    res.url().startsWith('https://bsc-testnet-rpc.publicnode.com') && res.request().postDataJSON()?.method === 'eth_getLogs',
  )
  await fresh.evaluate(() => window.dispatchEvent(new Event('accountsChanged')))
  await expect(fresh.getByRole('alert')).toContainText('Wallet changed')
  abortFlags.releaseFirstLog?.()
  const res = await firstLogResponse
  await res.finished()
  await fresh.waitForFunction(() => Number(Reflect.get(window, '__verifyRejects')) > 0)
  expect(abortFlags.logCalls).toHaveLength(1)
  await expect(fresh.getByText('February 2027')).toHaveCount(0)
  await fresh.close()
})

// Focus must land on a meaningful element, never on <body> (next Tab: the skip link) and never on the skip link.
async function focusKept(page: Page, selector?: string) {
  await expect.poll(() => page.evaluate(() => {
    const active = document.activeElement
    return !!active && active !== document.body && !active.matches('.skip-link')
  })).toBe(true)
  await expect(page.locator('.skip-link')).not.toBeInViewport()
  if (selector) await expect(page.locator(selector)).toBeFocused()
}

for (const width of [390, 1440]) {
  test('found payslips lead the page newest first; Decrypt, Hide and Reload keep focus at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await fixture(page, { entries: [[head - 900, 202612], [head - 800, 202701], [head - 600, 202702]] })
    await page.goto('/employee')
    await button(page, 'Connect employee wallet').click()
    const list = page.getByRole('region', { name: 'Your payslips' })
    await expect(list.locator('.employee-found li')).toHaveCount(3)
    expect((await list.locator('.employee-found li > button').allTextContents()).map(text => text.trim())).toEqual(['February 2027', 'January 2027', 'December 2026'])
    await expect(page.getByText(/Blocks 148,942,898–148,943,897/)).toBeVisible()
    // The list comes first; direct lookup and paging stay available.
    const lookupForm = page.getByRole('region', { name: 'Look up another month' })
    await expect(lookupForm.getByLabel('Employer address')).toBeEditable()
    const y = (locator: ReturnType<Page['locator']>) => locator.evaluate(node => node.getBoundingClientRect().top)
    expect(await y(list)).toBeLessThan(await y(lookupForm))
    for (const name of ['First blocks', 'Latest blocks', 'Older blocks']) await expect(button(page, name)).toBeEnabled()
    await button(page, 'December 2026').click()
    await expect(button(page, 'December 2026')).toHaveAttribute('aria-current', 'true')
    const badgeLines = await button(page, 'December 2026').evaluate(node => {
      const badge = getComputedStyle(node, '::after')
      return parseFloat(badge.height) / parseFloat(badge.lineHeight)
    })
    expect(badgeLines).toBeLessThan(1.2)
    await expect(page.locator('.pay-hero')).toContainText('your wallet and your employer’s wallet')
    await expect(page.getByLabel('Employer address')).toHaveValue(employer)
    await focusKept(page, '.employee-result')
    // The result sits between the list and the lookup form.
    const result = page.locator('.employee-result')
    expect(await y(result)).toBeLessThan(await y(lookupForm))
    await expect(button(page, 'Print or save PDF')).toHaveCount(0)
    await button(page, 'Decrypt payslip').click()
    const hero = page.locator('.employee-result .pay-hero')
    await expect(hero.getByText('2.345678', { exact: true })).toBeVisible()
    await expect(hero.getByText('10.00', { exact: true })).toBeVisible()
    await expect(hero.getByText('Owed')).toBeVisible()
    await expect(page.getByText('Partially paid', { exact: true })).toBeVisible()
    await focusKept(page, '.employee-result .pay-hero')
    // Hide sits with the amounts; Print is a separate action below.
    await expect(hero.getByRole('button', { name: 'Hide amounts' })).toBeVisible()
    await expect(hero.getByRole('button', { name: 'Print or save PDF' })).toHaveCount(0)
    await expect(page.locator('.employee-result .pay-private').getByRole('button', { name: 'Print or save PDF' })).toBeVisible()
    await button(page, 'Hide amounts').click()
    await expect(page.getByText('12.345678')).toHaveCount(0)
    await expect(page.getByText('Encrypted', { exact: true })).toHaveCount(3)
    await expect(button(page, 'Print or save PDF')).toHaveCount(0)
    await focusKept(page)
    await button(page, 'Decrypt payslip').click()
    await expect(page.getByText('12.345678')).toBeVisible()
    await button(page, 'Reload month').click()
    await expect(button(page, 'Decrypt payslip')).toBeVisible()
    await expect(page.getByText('12.345678')).toHaveCount(0)
    await focusKept(page, '.employee-result')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.evaluate(() => [JSON.stringify(sessionStorage), JSON.stringify(localStorage)])).toEqual(['{}', '{}'])
  })
}

test('without entries in the latest range the lookup comes first and the scanned range is shown', async ({ page }) => {
  await fixture(page)
  await open(page)
  const lookupForm = page.getByRole('region', { name: 'Find a payslip' })
  const list = page.getByRole('region', { name: 'Your payslips' })
  const y = (locator: ReturnType<Page['locator']>) => locator.evaluate(node => node.getBoundingClientRect().top)
  expect(await y(lookupForm)).toBeLessThan(await y(list))
  await expect(list.getByText(/Blocks 148,940,898–148,943,897/)).toBeVisible()
  // Finding older entries by paging never moves the list above the lookup the user may be using.
  await button(page, 'First blocks').click()
  await expect(button(page, 'December 2026')).toBeVisible()
  expect(await y(lookupForm)).toBeLessThan(await y(list))
})

test('employer and recipient addresses on a decrypted payslip wrap evenly at 375px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await fixture(page)
  await open(page)
  await lookup(page)
  await button(page, 'Decrypt payslip').click()
  await expect(page.getByText('12.345678', { exact: true }).first()).toBeVisible()
  const identities = page.locator('.employee-identities code')
  await expect(identities).toHaveCount(2)
  for (const code of await identities.all()) {
    const lines = await code.evaluate(node => {
      const range = document.createRange()
      range.selectNodeContents(node.firstChild!)
      return [...range.getClientRects()].map(rect => rect.width).filter(width => width > 0)
    })
    if (lines.length > 1) expect(Math.min(...lines) / Math.max(...lines)).toBeGreaterThan(0.5)
  }
})

// Handoff 4 X-01 (simulated): a fully paid, decrypted payslip at 390 x 844 shows only the connected wallet's entry, fits, and re-masks.
test('a decrypted paid-in-full payslip at 390x844 shows only this wallet, fits, prints and re-masks', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await fixture(page)
  await page.addInitScript(() => Reflect.set(window, 'fullPay', true))
  await open(page)
  await lookup(page)
  await button(page, 'Decrypt payslip').click()
  const result = page.locator('.employee-result')
  const hero = result.locator('.pay-hero')
  await expect(result.getByText('Paid in full', { exact: true })).toBeVisible()
  // Salary = Paid, Owed 0.
  await expect(hero.locator('.pay-hero-amount').first()).toHaveText(/^12\.345678\s*\/\s*12\.345678\s*cUSDCMock$/)
  await expect(hero.locator('.pay-hero-owed')).toContainText('Owed')
  await expect(hero.locator('.pay-hero-owed .pay-hero-amount')).toHaveText(/^0(\.00)?$/)
  await expect(hero.getByText('100% paid')).toBeVisible()
  await expect(result.locator('.employee-block')).toHaveText(/Checked at block \d{3},\d{3},\d{3}/)
  // Only the connected wallet's row: the other recipient on the same run never appears.
  await expect(page.locator('body')).not.toContainText(other)
  await expect(result.locator('.employee-identities code')).toHaveText([employer, account])
  for (const code of await result.locator('.employee-identities code').all()) {
    const fit = await code.evaluate(node => {
      const r = node.getBoundingClientRect()
      return { left: r.left, right: r.right, scroll: node.scrollWidth, client: node.clientWidth }
    })
    expect(fit.left).toBeGreaterThanOrEqual(0)
    expect(fit.right).toBeLessThanOrEqual(390)
    expect(fit.scroll).toBeLessThanOrEqual(fit.client)
  }
  const print = result.getByRole('button', { name: 'Print or save PDF' })
  await print.scrollIntoViewIfNeeded()
  await expect(print).toBeInViewport({ ratio: 1 })
  const metrics = await page.evaluate(() => ({ innerWidth, innerHeight,
    clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }))
  console.log('X-01 simulated payslip at 390x844: ' + JSON.stringify(metrics))
  expect(metrics).toMatchObject({ innerWidth: 390, innerHeight: 844 })
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth)
  expect(await page.evaluate(() => [JSON.stringify(sessionStorage), JSON.stringify(localStorage)])).toEqual(['{}', '{}'])
  await expect(page).toHaveURL('/employee')
  // Hide amounts re-masks every figure and removes Print.
  await hero.getByRole('button', { name: 'Hide amounts' }).click()
  await expect(page.getByText('12.345678')).toHaveCount(0)
  await expect(page.getByText('Encrypted', { exact: true })).toHaveCount(3)
  await expect(result.getByText('Paid in full', { exact: true })).toHaveCount(0)
  await expect(print).toHaveCount(0)
  await expect(button(page, 'Decrypt payslip')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
})

test('at 720x450 the keyboard reaches Find payslip, Decrypt, Hide and Print with visible, uncovered focus', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 450 })
  await fixture(page)
  await page.addInitScript(() => Reflect.set(window, 'fullPay', true))
  await open(page)
  // Focus is visible (keyboard ring) and the control is on screen and not under another element.
  async function reachable(name: string) {
    const target = button(page, name)
    for (let i = 0; i < 40 && !(await target.evaluate(el => el === document.activeElement).catch(() => false)); i++) {
      await page.keyboard.press('Tab')
    }
    await expect(target).toBeFocused()
    await expect(target).toBeInViewport({ ratio: 1 })
    const state = await target.evaluate(el => {
      const r = el.getBoundingClientRect()
      // Centre, top and bottom edges and both ends (inside the rounded corners).
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
      const hits = [[x, y], [x, r.top + 2], [x, r.bottom - 2], [r.left + 12, y], [r.right - 12, y]]
        .map(([px, py]) => { const hit = document.elementFromPoint(px, py); return !!hit && (hit === el || el.contains(hit)) })
      return { visible: el.matches(':focus-visible'), outline: getComputedStyle(el).outlineStyle, hits }
    })
    expect(state.visible).toBe(true)
    expect(state.outline).not.toBe('none')
    expect(state.hits).toEqual([true, true, true, true, true])
    return target
  }
  const employerField = page.getByLabel('Employer address')
  await employerField.focus()
  await page.keyboard.type(employer)
  await page.getByLabel('Payroll month').fill('2026-12')
  await page.getByLabel('Payroll month').focus()
  await (await reachable('Find payslip')).press('Enter')
  await expect(button(page, 'Decrypt payslip')).toBeVisible()
  await (await reachable('Decrypt payslip')).press('Enter')
  await expect(page.getByText('Paid in full', { exact: true })).toBeVisible()
  await reachable('Hide amounts')
  await reachable('Print or save PDF')
  await page.keyboard.press('Shift+Tab')
  // Back to Hide, which still works from the keyboard.
  for (let i = 0; i < 10 && !(await button(page, 'Hide amounts').evaluate(el => el === document.activeElement)); i++) await page.keyboard.press('Shift+Tab')
  await expect(button(page, 'Hide amounts')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('12.345678')).toHaveCount(0)
  await expect(button(page, 'Print or save PDF')).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
})
